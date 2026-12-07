const { randomUUID } = require('node:crypto');
const policy = require('./policy');
const notices = require('./notifications');
const sync = require('./sync');
const covers = require('./cover');
const imagePreviews = require('./image-preview');
const { reject } = policy;
const PREFIX = 'cloud://well-leopon-d5glrufc6e4fd4413.7765-well-leopon-d5glrufc6e4fd4413-1516940081/';
const archiveUpload = require('./archive-upload');
const { documents } = require('./challenge-formats');
const EXTENSIONS = documents.concat(['rar', '7z', 'zip'], covers.attachmentExtensions);
const document = result => Array.isArray(result.data) ? result.data[0] : result.data;
const validTask = id => typeof id === 'string' && /^sh_20\d{6}(?:_[a-f0-9]{32})?$/.test(id);
const validFile = id => typeof id === 'string' && /^sf_[a-f0-9]{32}$/.test(id);
module.exports = function sharing(db, cloud, access, clock = Date.now, storage = require('./storage')(cloud)) {
  const previewsForImages = imagePreviews(db, storage);
  const read = async (store, table, id) => document(await store.collection(table).doc(id).get());
  async function authorize(id, store = db) {
    const member = await read(store, 'teamMembers', id);
    if (!policy.active(member)) reject('MEMBERSHIP_REQUIRED', '通过 IMC 成员审核后才能访问。');
    return member;
  }
  async function task(store, id) {
    if (!validTask(id)) reject('INVALID_INPUT', '值班任务参数不正确。');
    const row = await read(store, 'sharingTasks', id);
    if (!row || row.teamId !== 'IMC') reject('NOT_FOUND', '值班任务不存在。');
    return row;
  }
  async function createFree(id) {
    let taskId;
    await db.runTransaction(async tx => {
      await authorize(id, tx);
      // Reopening the composer, including after a lost response, reuses the author's empty draft.
      const ref = tx.collection('sharingAudit').doc('draft_' + id);
      const last = document(await ref.get());
      const draft = last && await read(tx, 'sharingTasks', last.taskId);
      if (draft?.kind === 'free' && draft.authorId === id && !draft.submission) {
        taskId = draft._id;
        return;
      }
      const now = clock(), date = new Date(now + 8 * 3600000).toISOString().slice(0, 10);
      const weekStart = new Date(policy.weekWindow(now).startMs + 8 * 3600000).toISOString().slice(0, 10);
      taskId = 'sh_' + date.replace(/-/g, '') + '_' + randomUUID().replace(/-/g, '');
      await tx.collection('sharingTasks').doc(taskId).set({ data: {
        teamId: 'IMC', kind: 'free', authorId: id, weekStart, revision: 1, reviewState: 'none',
        archived: false, nextReminderMs: policy.NEVER, createdMs: now, updatedMs: now
      } });
      await ref.set({ data: { teamId: 'IMC', action: 'draft', actorId: id, taskId, createdMs: now } });
    });
    return { ok: true, taskId };
  }
  async function get(id, event) {
    const member = await authorize(id);
    const row = await task(db, event.taskId);
    if (row.kind === 'free' && event.scheduleOnly === true) reject('INVALID_INPUT', '自由分享没有值班安排。');
    if (event.scheduleOnly === true && !policy.reviewer(member) && !policy.leader(member)) {
      const now = clock(), week = policy.weekWindow(now);
      await authorize(id);
      if (row.startMs > week.nextStartMs) reject('FORBIDDEN', '该周排班尚未开放。');
      const openWork = row.startMs === week.startMs ||
        row.startMs < week.startMs && (policy.assignedIds(row).includes(id) || row.submission?.ownerId === id);
      return { ok: true, task: { ...policy.scheduleSummary(row, now), openWork },
        scheduleOnly: true, canManage: false, isReviewer: false };
    }
    let legacyFiles;
    if (event.imagePreview !== 'native' && policy.approved(row) && row.submission.files.some(imagePreviews.supported)) {
      legacyFiles = await previewsForImages.forOldViewer(row);
      if ((await task(db, row._id)).revision !== row.revision) reject('CONFLICT', '分享内容已更新，请重新打开。');
    }
    const currentMember = await authorize(id);
    if (event.scheduleOnly === true && !policy.reviewer(currentMember) && !policy.leader(currentMember)) reject('FORBIDDEN', '排班查看权限已变化，请刷新。');
    if (!policy.canViewSchedule(row, id, currentMember, clock()) && !policy.canRead(row, id, currentMember) &&
        !(row.kind === 'free' && row.authorId === id)) reject('FORBIDDEN', '你暂时无法查看这条分享。');
    const result = policy.present(row, id, currentMember, clock(), true);
    if (legacyFiles) result.submission.files = legacyFiles;
    return { ok: true, task: result, canManage: policy.manager(currentMember), isReviewer: policy.reviewer(currentMember) };
  }
  async function list(id, event) {
    const actor = await authorize(id), manages = policy.manager(actor);
    const offset = event.offset === undefined ? 0 : event.offset;
    if (!Number.isSafeInteger(offset) || offset < 0 || !['all', 'pending', 'completed', 'incomplete', 'review', 'archived', 'history'].includes(event.filter || 'all')) reject('INVALID_INPUT', '任务筛选参数不正确。');
    const overview = policy.leader(actor), ordinary = !policy.reviewer(actor) && !overview;
    const history = event.filter === 'history' || ordinary && event.filter === 'archived';
    const reviewQueue = event.filter === 'review';
    const filter = { teamId: 'IMC' }, now = clock();
    if (!reviewQueue) filter.kind = db.command.neq('free');
    if (!history) filter.archived = event.filter === 'archived' ? true : db.command.neq(true);
    if (event.weekStart !== undefined) { policy.week(event.weekStart); filter.weekStart = event.weekStart; }
    if (event.month !== undefined) {
      if (typeof event.month !== 'string' || !/^20\d{2}-(0[1-9]|1[0-2])$/.test(event.month)) reject('INVALID_INPUT', '月份参数不正确。');
      const first = Date.parse(event.month + '-01T00:00:00+08:00');
      const starts = [];
      for (let i = 0, start = policy.weekWindow(first).startMs; i < 6; i++) starts.push(start + i * 7 * policy.DAY);
      filter.startMs = db.command.in(starts);
    }
    if (!ordinary && event.filter === 'completed') filter.reviewState = 'approved';
    if (reviewQueue && !policy.reviewer(actor)) reject('FORBIDDEN', '仅学术管理员可查看待审批的分享。');
    if (!ordinary && ['pending', 'incomplete'].includes(event.filter)) {
      filter.reviewState = db.command.neq('approved');
      filter.endMs = event.filter === 'pending' ? db.command.gt(now) : db.command.lte(now);
    }
    const window = policy.weekWindow(now);
    const near = { startMs: db.command.in([window.startMs, window.nextStartMs]) };
    const assigned = db.command.or([{ assigneeIds: id }, { assigneeIds: db.command.exists(false), assigneeId: id }]);
    const conditions = [filter];
    if (event.mine === true) conditions.push(assigned);
    if (reviewQueue) conditions.push(db.command.or([{ reviewState: 'pending' }, { 'changeRequest.state': 'pending' }]));
    else if (history) conditions.push({ startMs: db.command.lt(window.startMs) });
    else if (ordinary) conditions.push(near);
    else if (!manages && !overview) conditions.push(db.command.or([near, assigned]));
    const scopedFilter = conditions.length === 1 ? filter : db.command.and(conditions);
    const result = await db.collection('sharingTasks').where(scopedFilter).orderBy('weekStart', 'desc').orderBy('_id', 'desc').skip(offset).limit(21).get();
    const member = await authorize(id), rows = result.data.slice(0, 20);
    if (policy.leader(member) !== overview || policy.manager(member) !== manages || policy.reviewer(member) !== policy.reviewer(actor)) reject('FORBIDDEN', '排班查看权限已变化，请重新加载。');
    return { ok: true, tasks: rows.map(row => ordinary || history ? policy.scheduleSummary(row, now) : ({ ...policy.present(row, id, member, now),
      ...(reviewQueue ? { reviewTitle: policy.pendingChange(row) ? row.changeRequest.title : row.submission?.title } : {}) })),
      canManage: policy.manager(member), teamSchedule: overview, isReviewer: policy.reviewer(member), nextOffset: offset + rows.length, hasMore: result.data.length > 20 };
  }
  async function members(id, event) {
    if (!policy.manager(await authorize(id))) reject('FORBIDDEN', '没有维护值班表的权限。');
    const offset = event.offset === undefined ? 0 : event.offset;
    if (!Number.isSafeInteger(offset) || offset < 0) reject('INVALID_INPUT', '成员参数不正确。');
    const result = await db.collection('teamMembers').where({ teamId: 'IMC', status: 'active' }).orderBy('_id', 'asc').skip(offset).limit(51).get();
    const rows = result.data.slice(0, 50);
    const profiles = rows.length ? (await db.collection('userProfiles').where({ _id: db.command.in(rows.map(row => row._id)) }).limit(50).get()).data : [];
    const names = new Map(profiles.map(row => [row._id, row.name || '-']));
    if (!policy.manager(await authorize(id))) reject('FORBIDDEN', '值班表管理权限已变化。');
    return { ok: true, members: rows.filter(row => !policy.leader(row)).map(row => ({ id: row._id, name: names.get(row._id) || '-' })), nextOffset: offset + rows.length, hasMore: result.data.length > 50 };
  }
  async function feed(id, event) {
    await authorize(id);
    if (event.before !== undefined && !validTask(event.before)) reject('INVALID_INPUT', '分享分页参数不正确。');
    const filter = { teamId: 'IMC', archived: db.command.neq(true), reviewState: 'approved', 'submission.state': 'approved' };
    if (event.includeFree !== true) filter.kind = db.command.neq('free');
    if (event.before) filter._id = db.command.lt(event.before);
    const result = await db.collection('sharingTasks').where(filter).orderBy('_id', 'desc').limit(13).get();
    const now = clock(), monday = new Date(policy.weekWindow(now).startMs + 8 * 3600000).toISOString().slice(0, 10);
    const current = await read(db, 'sharingTasks', 'sh_' + monday.replace(/-/g, ''));
    const member = await authorize(id);
    const rows = result.data.slice(0, 12);
    return { ok: true, items: rows.map(row => ({ id: row._id, title: row.submission.title,
      excerpt: (row.submission.note || '').slice(0, 90), publishedMs: row.submission.reviewedMs || row.submission.submittedMs,
      cover: row.submission.cover ? policy.fileView(row.submission.cover) : null })),
      next: result.data.length > rows.length ? rows[rows.length - 1]._id : '',
      canPost: true, uploadTask: current?.teamId === 'IMC' && policy.canUpload(current, id, member, now) ? current._id : '' };
  }
  async function previews(id, event) {
    await authorize(id);
    const result = await db.collection('sharingTasks').where({ teamId: 'IMC', archived: db.command.neq(true), reviewState: 'approved',
      ...(event.includeFree === true ? {} : { kind: db.command.neq('free') }) })
      .orderBy('weekStart', 'desc').orderBy('_id', 'desc').limit(4).get();
    await authorize(id);
    return { ok: true, items: result.data.filter(policy.approved).map(row => ({
      id: row._id, type: 'sharing', title: row.submission.title, publishedMs: row.submission.reviewedMs,
      version: row.submission.version, cover: row.submission.cover ? policy.fileView(row.submission.cover) : null
    })) };
  }
  async function saveTask(id, event) {
    const dates = policy.week(event.weekStart), tid = 'sh_' + event.weekStart.replace(/-/g, '');
    const ids = Array.isArray(event.assigneeIds) ? event.assigneeIds : [event.assigneeId];
    if (!Number.isSafeInteger(event.revision) || event.revision < 0 || (event.taskId && event.taskId !== tid) || !ids.length || ids.length > 2 || new Set(ids).size !== ids.length || ids.some(value => !/^user_[a-f0-9]{32}$/.test(value || '')) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(event.reminderTime || '')) reject('INVALID_INPUT', '请完整填写值班周、1至2名负责人和提醒时间。');
    const [hour, minute] = event.reminderTime.split(':').map(Number), reminderMs = dates.startMs + (hour * 60 + minute) * 60000;
    await db.runTransaction(async tx => {
      const actor = await authorize(id, tx);
      if (!policy.manager(actor)) reject('FORBIDDEN', '没有维护值班表的权限。');
      const names = [];
      for (const assigneeId of ids) {
        const assignee = await read(tx, 'teamMembers', assigneeId), profile = await read(tx, 'userProfiles', assigneeId);
        if (!policy.active(assignee)) reject('INVALID_INPUT', '负责人必须是已审核通过的团队成员。');
        if (policy.leader(assignee)) reject('INVALID_INPUT', '领导不参与分享值班，请选择其他成员。');
        names.push(profile && profile.name || '-');
      }
      const previous = await read(tx, 'sharingTasks', tid);
      if (previous && previous.teamId !== 'IMC') reject('FORBIDDEN', '无法修改此任务。');
      if ((previous ? previous.revision : 0) !== event.revision) reject('CONFLICT', '本周值班表已更新，请重新打开。');
      if (previous && previous.archived) reject('ARCHIVED', '请先恢复跟进，再调整值班安排。');
      if (previous && previous.submission) reject('LOCKED', '已上传内容的任务不能更换负责人或提醒时间。');
      if (!previous && clock() >= dates.endMs) reject('CLOSED', '不能新建已结束周的值班表。');
      const reassigned = previous && JSON.stringify(policy.assignedIds(previous).slice().sort()) !== JSON.stringify(ids.slice().sort());
      const data = { teamId: 'IMC', weekStart: event.weekStart, ...dates, reminderMs, assigneeId: ids[0], assigneeIds: ids,
        assigneeName: names.join('、'), assigneeNames: names, unboundNames: [], revision: event.revision + 1, reviewState: 'none', submission: null,
        initialNotified: !!(previous && !reassigned && previous.initialNotified), midweekNotified: !!(previous && !reassigned && previous.midweekNotified), endNotified: !!(previous && previous.endNotified),
        assignmentVersion: previous ? (previous.assignmentVersion || 1) + (reassigned ? 1 : 0) : 1,
        createdMs: previous ? previous.createdMs : clock(), updatedMs: clock(), updatedBy: id };
      data.nextReminderMs = policy.nextReminder(data, clock());
      await tx.collection('sharingTasks').doc(tid).set({ data });
      if (reassigned && policy.assignedIds(previous).length) await notices.send(tx, { _id: tid }, 'reassigned:' + data.assignmentVersion, policy.assignedIds(previous), '每周分享值班已调整', event.weekStart + ' 当周的值班负责人已调整。', clock());
      await tx.collection('sharingAudit').doc(randomUUID()).set({ data: { teamId: 'IMC', taskId: tid, actorId: id, action: 'schedule', assigneeIds: ids, revision: data.revision, createdMs: clock() } });
      await sync.bump(tx, ['home', 'weekly', 'messages', 'approvals']);
    });
    return get(id, { taskId: tid });
  }
  async function setArchived(id, event) {
    if (typeof event.archived !== 'boolean' || !Number.isSafeInteger(event.revision) || event.revision < 1) reject('INVALID_INPUT', '归档参数不正确。');
    await db.runTransaction(async tx => {
      const actor = await authorize(id, tx);
      if (!policy.manager(actor)) reject('FORBIDDEN', '仅高创可以归档或恢复值班任务。');
      const row = await task(tx, event.taskId);
      if (row.kind === 'free') reject('FORBIDDEN', '自由分享不能作为值班任务归档。');
      if ((row.archived === true) === event.archived) return;
      if (row.revision !== event.revision) reject('CONFLICT', '任务已更新，请重新打开后处理。');
      if (event.archived && (clock() < row.endMs || !policy.needsUpdate(row))) reject('LOCKED', '仅已结束且未提交或需修改的任务可以归档，待审批内容请先完成审批。');
      const next = { ...row, archived: event.archived };
      await tx.collection('sharingTasks').doc(row._id).update({ data: { archived: event.archived,
        archivedMs: event.archived ? clock() : 0, archivedBy: event.archived ? id : '', revision: row.revision + 1,
        updatedMs: clock(), updatedBy: id, nextReminderMs: policy.nextReminder(next, clock()) } });
      if (event.archived) {
        for (const message of ['missing', 'initial:' + row.assignmentVersion, 'midweek:' + row.assignmentVersion, 'inactive:' + row.assignmentVersion]) await notices.resolve(tx, row, message);
      }
      await tx.collection('sharingAudit').doc(randomUUID()).set({ data: { teamId: 'IMC', taskId: row._id, actorId: id,
        action: event.archived ? 'archive' : 'restore', revision: row.revision + 1, createdMs: clock() } });
      await sync.bump(tx, ['home', 'weekly', 'messages', 'approvals']);
    });
    return get(id, event);
  }
  async function uploadable(store, id, tid, forChange) {
    const member = await authorize(id, store), row = await task(store, tid);
    const allowed = forChange ? policy.canRequestChange(row, id, member) : policy.canUpload(row, id, member, clock());
    if (!allowed) reject('FORBIDDEN', '当前任务无法上传，请刷新查看任务状态。');
    return row;
  }
  async function prepareUpload(id, event) {
    const name = typeof event.name === 'string' ? event.name.trim() : '', ext = name.split('.').pop().toLowerCase();
    const kind = event.kind === undefined ? 'document' : event.kind;
    if (!['document', 'cover'].includes(kind)) reject('INVALID_FILE', '请选择分享文件或封面图片。');
    const isCover = kind === 'cover';
    if (!name || name.length > 120 || /[\x00-\x1f/\\]/.test(name) || !(isCover ? covers.EXTENSIONS : EXTENSIONS).includes(ext) || !Number.isSafeInteger(event.size) || event.size < 1) reject('INVALID_FILE', isCover ? '封面支持 JPG、PNG。' : '支持 JPG、JPEG、PNG、GIF、WebP 图片，PDF、Word、PPT、Excel 文档和 RAR、7Z、ZIP 压缩包。');
    const fid = 'sf_' + randomUUID().replace(/-/g, ''), path = 'sharing-uploads/' + id + '/' + fid + '.' + ext;
    await db.runTransaction(async tx => {
      const row = await uploadable(tx, id, event.taskId, event.forChange === true);
      await tx.collection('sharingFiles').doc(fid).set({ data: { teamId: 'IMC', taskId: row._id, ownerId: id,
        name, ext, size: event.size, kind, path, forChange: event.forChange === true, status: 'uploading', createdMs: clock() } });
    });
    return { ok: true, id: fid, cloudPath: path };
  }
  async function finishUpload(id, event) {
    await authorize(id);
    if (!validFile(event.fileId)) reject('INVALID_INPUT', '附件参数不正确。');
    const file = await read(db, 'sharingFiles', event.fileId);
    if (!file || file.teamId !== 'IMC' || file.ownerId !== id || PREFIX + file.path !== event.fileID) reject('FORBIDDEN', '无法使用这份附件。');
    await uploadable(db, id, file.taskId, file.forChange);
    if (file.status === 'ready') return { ok: true, file: policy.fileView(file) };
    if (clock() - file.createdMs > policy.DAY) reject('EXPIRED', '上传已过期，请重新选择文件。');
    const { sha256, sha1, fileID } = await archiveUpload(storage, PREFIX + file.path, file);
    let transactionError;
    try {
      await db.runTransaction(async tx => {
        await uploadable(tx, id, file.taskId, file.forChange);
        const current = await read(tx, 'sharingFiles', file._id);
        if (!current || current.ownerId !== id || current.path !== file.path) reject('CONFLICT', '附件已变更，请重新上传。');
        if (current.status === 'ready') return;
        await tx.collection('sharingFiles').doc(file._id).update({ data: { status: 'ready', fileID, sha256, sha1 } });
      });
    } catch (error) { transactionError = error; }
    // The SDK can commit without returning the callback value, or lose its acknowledgement.
    const stored = await read(db, 'sharingFiles', file._id);
    if (stored?.status !== 'ready' || stored.fileID !== fileID) {
      await cloud.deleteFile({ fileList: [fileID] }).catch(() => {});
      if (transactionError) throw transactionError;
      if (stored?.status !== 'ready' || !stored.fileID) reject('CONFLICT', '云端附件尚未就绪，请重新上传。');
    }
    await cloud.deleteFile({ fileList: [PREFIX + file.path] }).catch(() => {});
    return { ok: true, file: policy.fileView(file) };
  }
  async function submit(id, event) {
    const changing = event.action === 'submitChange';
    const title = typeof event.title === 'string' ? event.title.trim() : '', note = typeof event.note === 'string' ? event.note.trim() : '';
    if (!title || title.length > 80 || /[\x00-\x1f]/.test(title) || note.length > 3000 || !validFile(event.coverFileId) || !Number.isSafeInteger(event.revision) || !/^[a-f0-9]{32}$/.test(event.requestId || '') || !Array.isArray(event.fileIds) || !event.fileIds.length || event.fileIds.length > 5 || event.fileIds.some(fid => !validFile(fid)) || new Set(event.fileIds).size !== event.fileIds.length) reject('INVALID_INPUT', '请填写分享主题、上传封面及1至5个分享文件。');
    await db.runTransaction(async tx => {
      const member = await authorize(id, tx), row = await task(tx, event.taskId);
      const last = changing ? row.changeRequest : row.submission;
      if (last?.ownerId === id && (changing ? last.requestId : row.lastSubmitRequest) === event.requestId) return;
      const allowed = changing ? policy.canRequestChange(row, id, member) : policy.canUpload(row, id, member, clock());
      if (!allowed) reject('FORBIDDEN', '当前任务不能提交。');
      if (row.revision !== event.revision) reject('CONFLICT', '任务已更新，请重新打开后提交。');

      // A duty partner can retain files from the version they are allowed to read.
      const base = changing && policy.canRead(row, id, member) ? row.submission : null;
      async function attachment(fid, isCover) {
        const kept = isCover ? base?.cover : base?.files.find(file => file.id === fid);
        if (kept && kept.id === fid) return kept;
        const file = await read(tx, 'sharingFiles', fid);
        if (!file || file.teamId !== 'IMC' || file.taskId !== row._id || file.ownerId !== id ||
            file.status !== 'ready' || !file.fileID || (file.kind === 'cover') !== isCover) {
          reject('FORBIDDEN', '附件未完成上传或不属于本次任务。');
        }
        return { ...policy.fileView(file), fileID: file.fileID, sha256: file.sha256, ...(file.sha1 ? { sha1: file.sha1 } : {}) };
      }
      const cover = await attachment(event.coverFileId, true), files = [];
      for (const fid of event.fileIds) files.push(await attachment(fid, false));
      const version = Math.max(row.submission?.version || 0, row.changeRequest?.version || 0) + 1;
      const submittedMs = clock();
      const submission = { ownerId: id, title, note, files, cover, version, state: 'pending', submittedMs,
        reviewedMs: 0, reviewedBy: '', reviewComment: '' };
      const fields = changing ? { changeRequest: db.command.set({ ...submission, requestId: event.requestId }),
        nextReminderMs: policy.nextReminder({ ...row, changeRequest: submission }, submittedMs) } :
        { submission: db.command.set(submission), reviewState: 'pending', lastSubmitRequest: event.requestId,
          changeRequest: null, nextReminderMs: policy.nextReminder({ ...row, submission }, submittedMs) };
      await tx.collection('sharingTasks').doc(row._id).update({ data: { ...fields, revision: row.revision + 1, updatedMs: submittedMs } });
      await tx.collection('sharingAudit').doc(row._id + '_' + version + '_submit').set({ data: { teamId: 'IMC', taskId: row._id,
        actorId: id, action: 'submit', change: changing, version, createdMs: submittedMs } });
      const subject = row.kind === 'free' ? '自由分享' : '每周分享';
      await notices.send(tx, row, 'review:' + version, 'role:academic_admin', subject + (changing ? '修改待审批' : '待审批'),
        row.kind === 'free' ? '请审核《' + title + '》。' : row.weekStart + (changing ? ' 当周负责人已提交修改，请审核改稿。' : ' 当周的分享已提交，请查看并审批。'), submittedMs);
      await sync.bump(tx, ['home', 'weekly', 'messages', 'approvals']);
    });
    return get(id, event);
  }
  async function review(id, event) {
    const changing = event.action === 'reviewChange';
    const comment = typeof event.comment === 'string' ? event.comment.trim() : '';
    if (!['approved', 'rejected'].includes(event.decision) || !Number.isSafeInteger(event.revision) || !Number.isSafeInteger(event.version) || comment.length > 500 || (event.decision === 'rejected' && !comment)) reject('INVALID_INPUT', '驳回时请填写原因，审批意见不超过500字。');
    await db.runTransaction(async tx => {
      if (!policy.reviewer(await authorize(id, tx))) reject('FORBIDDEN', '仅学术管理员可审核每周分享。');
      const row = await task(tx, event.taskId), previous = changing ? row.changeRequest : row.submission;
      if (!changing && policy.pendingChange(row)) reject('CONFLICT', '请先处理负责人的内容修改申请。');
      if (!previous || previous.version !== event.version) reject('CONFLICT', '提交版本已变化，请重新打开。');
      if (previous.state === event.decision && previous.reviewedBy === id && previous.reviewComment === comment) return;
      if (row.revision !== event.revision || previous.state !== 'pending') reject('CONFLICT', '任务已被处理，请刷新后查看。');
      const submission = { ...previous, state: event.decision, reviewComment: comment, reviewedBy: id, reviewedMs: clock() };
      const publish = !changing || event.decision === 'approved';
      const fields = changing ? { changeRequest: db.command.set(submission) } : {};
      if (publish) {
        fields.submission = db.command.set(submission);
        fields.reviewState = event.decision;
      }
      fields.nextReminderMs = policy.nextReminder({ ...row, submission: publish ? submission : row.submission,
        changeRequest: changing ? submission : row.changeRequest }, clock());
      await tx.collection('sharingTasks').doc(row._id).update({ data: { ...fields, revision: row.revision + 1, updatedMs: clock() } });
      await tx.collection('sharingAudit').doc(row._id + '_' + previous.version + '_review').set({ data: { teamId: 'IMC', taskId: row._id, actorId: id,
        ownerId: previous.ownerId, ...(row.kind === 'free' ? { kind: 'free', title: previous.title } : {}), action: event.decision, change: changing, version: previous.version, comment, createdMs: clock() } });
      await notices.resolve(tx, row, 'review:' + previous.version);
      if (changing && publish && row.submission.state === 'pending') {
        await notices.resolve(tx, row, 'review:' + row.submission.version);
        if (previous.ownerId !== row.submission.ownerId) await notices.send(tx, row, 'superseded:' + previous.version,
          row.submission.ownerId, '每周分享已发布', row.weekStart + ' 当周分享已按负责人提交的改稿发布。', clock());
      }
      const title = changing ? (publish ? '分享修改已通过' : '分享修改已驳回') : (event.decision === 'approved' ? '每周分享已通过' : '每周分享需修改');
      const body = event.decision === 'approved' ? ' 当周的分享已公开，任务已完成。' : ' 的申请未通过，请查看审批意见。';
      await notices.send(tx, row, 'decision:' + previous.version, previous.ownerId,
        row.kind === 'free' && !changing ? (event.decision === 'approved' ? '自由分享已通过' : '自由分享需修改') : title,
        row.kind === 'free' ? '《' + previous.title + '》' + (event.decision === 'approved' ? '已发布到分享广场。' : '未通过，请查看审批意见。') : row.weekStart + body, clock());
      await sync.bump(tx, ['home', 'weekly', 'messages', 'approvals']);
    });
    return get(id, event);
  }
  async function authorizedFile(id, event) {
    const member = await authorize(id), row = await task(db, event.taskId);
    const change = policy.canReadChange(row, id, member) && row.changeRequest.state !== 'approved' ? row.changeRequest : null;
    const proposed = change && [...change.files, change.cover].find(file => file?.id === event.fileId);
    if (proposed) return proposed;
    if (!policy.canRead(row, id, member)) reject('FORBIDDEN', '审批通过前，仅上传人和分享审批人可以查看内容。');
    if (imagePreviews.isPreviewId(event.fileId)) {
      const original = row.submission.files.find(file => file.id === 'sf_' + event.fileId.slice(3));
      const preview = original && policy.approved(row) && imagePreviews.supported(original) && await previewsForImages.cached(row._id, original);
      if (!preview) reject('NOT_FOUND', '图片预览已失效，请重新打开分享。');
      return preview;
    }
    const file = [...row.submission.files, ...(row.submission.cover ? [row.submission.cover] : [])].find(item => item.id === event.fileId);
    if (!file) reject('NOT_FOUND', '文件不存在或已不属于当前提交版本。');
    return file;
  }
  async function downloadChunk(id, event) {
    if (!(validFile(event.fileId) || imagePreviews.isPreviewId(event.fileId)) || !Number.isSafeInteger(event.offset) || event.offset < 0) reject('INVALID_INPUT', '下载参数不正确。');
    const file = await authorizedFile(id, event), length = Math.min(128 * 1024, file.size - event.offset);
    if (length <= 0) reject('INVALID_INPUT', '下载位置不正确。');
    const bytes = await storage.slice(file.fileID, event.offset, length, file.size);
    const current = await authorizedFile(id, event);
    if (current.sha256 !== file.sha256) reject('CONFLICT', '文件版本已变化，请重新下载。');
    // Never expose a file ID or bearer URL; every chunk checks the current membership and approval.
    return { ok: true, data: bytes.toString('base64'), nextOffset: event.offset + length, total: file.size,
      complete: event.offset + length === file.size, ...(event.offset + length === file.size && file.sha1 ? { sha1: file.sha1 } : {}), file: policy.fileView(file) };
  }
  async function dispatch(id, event) {
    if (typeof event.action === 'string' && event.action.startsWith('challenge.')) return require('./challenge-service')(db, cloud, access, clock, storage).dispatch(id, { ...event, action: event.action.slice(10) });
    const handlers = { get, createFree, list, previews, feed, members, saveTask, setArchived, prepareUpload, finishUpload, submit, submitChange: submit, review, reviewChange: review, downloadChunk,
      roster: (actor, data) => require('./roster')(db, authorize, clock).preview(actor, data),
      importRoster: (actor, data) => require('./roster')(db, authorize, clock).import(actor, data) };
    handlers.initialize = async actor => {
      if (!policy.manager(await authorize(actor))) reject('FORBIDDEN', '仅高创可以初始化每周分享。');
      return require('./setup')(db, actor);
    };
    handlers.configure = async actor => {
      if (!policy.manager(await authorize(actor))) reject('FORBIDDEN', '仅高创可以配置每周分享服务。');
      return require('./setup').configure();
    };
    handlers.status = async actor => {
      if (!policy.manager(await authorize(actor))) reject('FORBIDDEN', '仅高创可以查看每周分享运行状态。');
      return require('./setup').inspect(db);
    };
    if (!Object.prototype.hasOwnProperty.call(handlers, event.action)) reject('INVALID_ACTION', '不支持的每周分享操作。');
    return handlers[event.action](id, event);
  }
  return { dispatch };
};
