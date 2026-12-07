const test = require('node:test');
const assert = require('node:assert/strict');
const createDatabase = require('./helpers/memory-db');
const createSharing = require('../cloudfunctions/weeklySharing/service');
const createReminders = require('../cloudfunctions/weeklySharing/reminders');
const policy = require('../cloudfunctions/weeklySharing/policy');
const access = require('../cloudfunctions/weeklySharing/access');
const createMessages = require('../cloudfunctions/memberAccess/messages');
const sharingApprovals = require('../cloudfunctions/memberAccess/sharing-approvals');
const sharingHome = require('../cloudfunctions/memberAccess/sharing-home');
const createHome = require('../cloudfunctions/memberAccess/home');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const uid = value => 'user_' + String(value).repeat(32);
const OWNER = uid(1), GAO = policy.REVIEWER_ID, OTHER = uid(3), ADMIN = uid(4), SUPER = uid(5);
const tid = 'sh_20261102', weekStart = '2026-11-02';
const timestamp = value => Date.parse(value + '+08:00');
function fixture(bytes = Buffer.from('%PDF-1.7\nprivate sharing content'), coverSize = 0) {
  let now = timestamp('2026-11-02T08:00:00');
  const member = roles => ({ teamId: 'IMC', status: 'active', roles, revision: 0 });
  const db = createDatabase({
    teamMembers: { [OWNER]: member([]), [GAO]: member(['academic_admin']), [OTHER]: member([]), [ADMIN]: member(['academic_admin']), [SUPER]: member(['super_admin']) },
    userProfiles: { [OWNER]: { name: '值班同学' }, [GAO]: { name: '高创' } },
    teamSync: { IMC: { home: 'h', messages: 'm', approvals: 'a', weekly: 'w', members: 'u' } }
  }, { rejectNullFieldUpdates: true });
  const files = new Map(), coverFiles = new Map(), coverPaths = new Set();
  const sampleImage = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX1sAAAAASUVORK5CYII=', 'base64');
  const image = coverSize ? Buffer.concat([sampleImage, Buffer.alloc(coverSize)]) : sampleImage;
  let copies = 0, onSlice;
  const storage = { read: async path => {
      if (path.startsWith('server-owned-')) return files.get(path);
      return coverPaths.has(path) ? image : bytes;
    },
    openStream: async path => require('node:stream').Readable.from([coverPaths.has(path) ? image : bytes]),
    freeze: async (buffer, ext, stem) => {
      const id = 'server-owned-' + (stem || ++copies);
      if (Buffer.isBuffer(buffer)) files.set(id, Buffer.from(buffer));
      else {
        const chunks = [];
        for await (const part of buffer) chunks.push(part);
        files.set(id, Buffer.concat(chunks));
      }
      return id;
    },
    slice: async (id, offset, length) => { if (onSlice) await onSlice(); return files.get(id).subarray(offset, offset + length); } };
  const cloud = { deleteFile: async ({ fileList }) => { fileList.forEach(key => files.delete(key)); } };
  const service = createSharing(db, cloud, access, () => now, storage);
  const call = (id, action, data = {}) => service.dispatch(id, { ...data, action });
  const get = (id = OWNER) => call(id, 'get', { taskId: tid });
  const schedule = () => call(GAO, 'saveTask', { weekStart, assigneeId: OWNER, reminderTime: '09:00', revision: 0 });
  const upload = async (owner = OWNER, name = 'secret-slides.pdf', forChange = false, taskId = tid) => {
    const prepared = await call(owner, 'prepareUpload', { taskId, name, size: bytes.length, forChange });
    const fileID = 'cloud://well-leopon-d5glrufc6e4fd4413.7765-well-leopon-d5glrufc6e4fd4413-1516940081/' + prepared.cloudPath;
    return (await call(owner, 'finishUpload', { fileId: prepared.id, fileID })).file;
  };
  const cover = async (owner = OWNER, forChange = false, taskId = tid) => {
    const key = taskId + ':' + owner;
    if (coverFiles.has(key)) return coverFiles.get(key);
    const prepared = await call(owner, 'prepareUpload', { taskId, name: 'cover.png', kind: 'cover', size: image.length, forChange });
    const fileID = 'cloud://well-leopon-d5glrufc6e4fd4413.7765-well-leopon-d5glrufc6e4fd4413-1516940081/' + prepared.cloudPath;
    coverPaths.add(fileID);
    const file = (await call(owner, 'finishUpload', { fileId: prepared.id, fileID })).file;
    coverFiles.set(key, file); return file;
  };
  const submit = async (file, requestId = 'a'.repeat(32), uploader = OWNER) => call(uploader, 'submit', { taskId: tid, revision: (await get(uploader)).task.revision,
    title: 'private-title', note: 'private-note', coverFileId: (await cover(uploader)).id, fileIds: [file.id], requestId });
  const review = async (decision, comment = '') => {
    const row = (await get(GAO)).task;
    return call(GAO, 'review', { taskId: tid, revision: row.revision, version: row.submission.version, decision, comment });
  };
  return { db, call, get, schedule, upload, cover, submit, review, clock: () => now, reminders: createReminders(db, () => now),
    setTime: value => { now = timestamp(value); }, revokeOnSlice: fn => { onSlice = fn; }, member };
}
const forbidden = promise => assert.rejects(promise, error => error.businessCode === 'FORBIDDEN');

test('领导跨周查看值班进度，未公开稿件和审批队列仍受限', async () => {
  const f = fixture();
  await f.schedule();
  await f.submit(await f.upload());
  f.setTime('2026-10-01T12:00:00');
  f.db.put('teamMembers',OTHER,f.member(['leader']));
  const list = await f.call(OTHER,'list');
  assert.equal(list.teamSchedule,true);
  assert.ok(list.tasks.some(task=>task.id===tid));
  const {task} = await f.call(OTHER,'get',{taskId:tid,scheduleOnly:true});
  assert.equal(task.reviewState,'pending');
  assert.equal(task.submission,undefined);
  assert.equal(task.canReview,false);
  await forbidden(f.call(OTHER,'list',{filter:'review'}));
  f.db.put('teamMembers',OTHER,f.member([]));
  await forbidden(f.call(OTHER,'get',{taskId:tid,scheduleOnly:true}));
});

test('成员可以独立投稿，只有审批后的正文和附件对全队公开，投稿不占用值班', async () => {
  const f = fixture();
  const feed = (actor, extra = {}) => f.call(actor, 'feed', { includeFree: true, ...extra });
  assert.equal((await feed(OTHER)).canPost, true);
  assert.equal((await feed(OTHER)).uploadTask, '');
  const [first, retry] = await Promise.all([f.call(OTHER, 'createFree'), f.call(OTHER, 'createFree')]);
  const { taskId } = first;
  assert.equal(retry.taskId, taskId);
  assert.notEqual((await f.call(OWNER, 'createFree')).taskId, taskId);
  await assert.rejects(f.call(uid(9), 'createFree'), e => e.businessCode === 'MEMBERSHIP_REQUIRED');
  const get = actor => f.call(actor, 'get', { taskId });
  const todos = actor => sharingHome(f.db, access, actor, f.clock);
  const mine = sharingApprovals(f.db, access);
  assert.equal((await get(OTHER)).task.canUpload, true);
  await forbidden(get(OWNER)); await forbidden(get(GAO));
  await forbidden(f.upload(OWNER, '别人的草稿.pdf', false, taskId));
  await forbidden(f.call(GAO, 'setArchived', { taskId, archived: true, revision: 1 }));
  const file = await f.upload(OTHER, '研究笔记.pdf', false, taskId), cover = await f.cover(OTHER, false, taskId);
  const dl = actor => f.call(actor, 'downloadChunk', { taskId, fileId: file.id, offset: 0 });
  const send = revision => f.call(OTHER, 'submit', { taskId, title: '一种新方法', revision,
    requestId: String(revision).padStart(32, '0'), fileIds: [file.id], coverFileId: cover.id });
  const decide = async (actor, decision) => {
    const { task } = await get(actor);
    return f.call(actor, 'review', { taskId, decision, comment: decision === 'rejected' ? '请补充说明' : '', revision: task.revision, version: task.submission.version });
  };
  await send(1); await send(1);
  await forbidden(get(OWNER)); await forbidden(dl(OWNER)); await forbidden(decide(OTHER, 'approved'));
  assert.equal((await feed(OWNER)).items.length, 0);
  assert.equal((await f.call(OWNER, 'previews', { includeFree: true })).items.length, 0);
  assert.equal((await f.call(ADMIN, 'list', { filter: 'review' })).tasks[0].id, taskId);
  assert.equal((await todos(ADMIN))[0].sharingTaskId, taskId);
  assert.equal((await todos(OWNER)).length, 0);
  assert.equal((await mine(OTHER, { scope: 'mine' })).requests[0].title, '一种新方法');
  const messages = createMessages(f.db, access);
  const reviewMessage = f.db.rows('teamMessages').find(m => m.recipientKey === 'role:academic_admin');
  assert.equal((await messages.open(ADMIN, { id: reviewMessage._id })).url, '/pages/module/index?id=weekly-sharing&task=' + taskId);
  await decide(ADMIN, 'rejected');
  assert.equal((await get(OTHER)).task.canUpload, true);
  assert.equal((await feed(OWNER)).items.length, 0);
  await send((await get(OTHER)).task.revision);
  await decide(ADMIN, 'approved');
  assert.equal((await todos(ADMIN)).length, 0);
  assert.deepEqual((await feed(OWNER)).items.map(row => row.id), [taskId]);
  assert.equal((await feed(OWNER, { before: taskId })).items.length, 0);
  assert.equal((await f.call(OWNER, 'previews', { includeFree: true })).items[0].id, taskId);
  assert.equal((await f.call(OWNER, 'feed')).items.length, 0); // The old client only routes duty IDs.
  assert.equal((await dl(OWNER)).complete, true);
  assert.equal((await get(OTHER)).task.canRequestChange, true);
  assert.equal((await mine(ADMIN, { scope: 'done' })).requests[0].type, '自由分享');
  assert.notEqual((await f.call(OTHER, 'createFree')).taskId, taskId);
  await f.schedule(); assert.equal((await feed(OTHER)).uploadTask, tid);
  for (const actor of [OWNER, OTHER, ADMIN, GAO]) {
    assert.deepEqual((await f.call(actor, 'list')).tasks.map(row => row.id), [tid]);
  }
  f.setTime('2026-11-16T09:00:00');
  assert.deepEqual((await f.call(OTHER, 'list', { filter: 'history' })).tasks.map(row => row.id), [tid]);
  await f.reminders();
  assert.equal(f.db.rows('teamMessages').filter(m => m.subjectId === taskId).some(m => /值班|未完成/.test(m.title)), false);
});

test('本周值班已完成后，同一周仍可独立发布多篇自由分享', async () => {
  const f = fixture(); await f.schedule(); await f.submit(await f.upload()); await f.review('approved');
  const ids = [tid];
  for (const author of [OTHER, OTHER, OWNER]) {
    const { taskId } = await f.call(author, 'createFree');
    const file = await f.upload(author, '记录.pdf', false, taskId), cover = await f.cover(author, false, taskId);
    const { task } = await f.call(author, 'submit', { taskId, title: '投稿 ' + ids.length, revision: 1,
      requestId: 'b'.repeat(32), fileIds: [file.id], coverFileId: cover.id });
    await f.call(ADMIN, 'review', { taskId, revision: task.revision, version: 1, decision: 'approved' });
    ids.push(taskId);
  }
  const result = await f.call(OWNER, 'feed', { includeFree: true });
  assert.equal(result.canPost, true); assert.equal(result.uploadTask, '');
  assert.deepEqual(result.items.map(row => row.id).sort(), ids.sort());
  assert.equal((await f.get()).task.submission.title, 'private-title');
});

test('照片、截图、GIF 和 WebP 可作正文附件，审批后团队成员能下载原图', async () => {
  const jpeg = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AP7//2Q==';
  const samples = { JPG: jpeg, JPEG: jpeg,
    PNG: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR42mNgAAAAAgAB5Sfe/AAAAABJRU5ErkJggg==',
    GIF: 'R0lGODdhAQABAIEAAAAAAAAAAAAAAAAAACwAAAAAAQABAAAIBAABBAQAOw==',
    WebP: 'UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAUAmJaQAA3AA/v02aAA=' };
  for (const [ext, sample] of Object.entries(samples)) {
    const bytes = Buffer.from(sample, 'base64'), f = fixture(bytes);
    await f.schedule();
    const file = await f.upload(OTHER, '图.' + ext);
    await f.submit(file, 'a'.repeat(32), OTHER);
    const download = id => f.call(id, 'downloadChunk', { taskId: tid, fileId: file.id, offset: 0 });
    await forbidden(download(OWNER));
    assert.deepEqual(Buffer.from((await download(ADMIN)).data, 'base64'), bytes);
    await f.review('approved');
    assert.deepEqual(Buffer.from((await download(OWNER)).data, 'base64'), bytes);
  }
  const f = fixture(); await f.schedule();
  for (const ext of Object.keys(samples)) {
    await assert.rejects(f.upload(OWNER, '不是图片.' + ext), error => error.businessCode === 'INVALID_FILE');
  }
});

test('已发布 PNG 在旧版以单页 PDF 打开，新版和封面仍读取云端原图', async () => {
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR42mNgAAAAAgAB5Sfe/AAAAABJRU5ErkJggg==', 'base64');
  const f = fixture(bytes);
  await f.schedule();
  const runTransaction = f.db.runTransaction;
  f.db.runTransaction = async action => { await runTransaction(action); };
  const file = await f.upload(OTHER, '分享.PNG');
  const cover = await f.cover(OTHER);
  await f.submit(file, 'a'.repeat(32), OTHER);
  const previewId = 'sp_' + file.id.slice(3);
  const read = id => f.call(OWNER, 'downloadChunk', { taskId: tid, fileId: id, offset: 0 });
  await forbidden(read(previewId));
  await forbidden(read(file.id));
  await f.review('approved');
  const legacy = (await f.get(OWNER)).task.submission;
  const native = (await f.call(OWNER, 'get', { taskId: tid, imagePreview: 'native' })).task.submission;
  assert.deepEqual(native.files, [file]);
  assert.deepEqual(native.cover, cover);
  assert.deepEqual(legacy.cover, cover);
  assert.equal(legacy.files[0].id, previewId);
  assert.equal(legacy.files[0].name, '分享（预览）.pdf');
  assert.equal(legacy.files[0].ext, 'pdf');
  assert.deepEqual(Object.keys(legacy.files[0]).sort(), ['ext', 'id', 'name', 'size']);
  const attachment = await read(previewId);
  const pdfBytes = Buffer.from(attachment.data, 'base64');
  const { PDFDocument } = createRequire(require.resolve('../cloudfunctions/weeklySharing/service'))('pdf-lib');
  assert.equal(pdfBytes.length, legacy.files[0].size);
  assert.equal((await PDFDocument.load(pdfBytes)).getPageCount(), 1);
  assert.ok(pdfBytes.includes(Buffer.from('/Subtype /Image')));
  assert.deepEqual(Buffer.from((await read(file.id)).data, 'base64'), bytes);
  assert.deepEqual((await f.get(OWNER)).task.submission.files, legacy.files);
  assert.equal(f.db.rows('sharingFiles').filter(row => row.sourceId === file.id).length, 1);
  await assert.rejects(read('sp_' + cover.id.slice(3)), error => error.businessCode === 'NOT_FOUND');
  f.revokeOnSlice(() => f.db.put('teamMembers', OWNER, { teamId: 'IMC', status: 'removed', roles: [] }));
  await assert.rejects(read(previewId), error => error.businessCode === 'MEMBERSHIP_REQUIRED');
});

test('非上传人的值班负责人提交改稿，待办、私有文件、驳回重提和正式版本随审批更新', async () => {
  const f = fixture(); await f.schedule();
  const original = await f.upload(OTHER);
  await f.submit(original, 'a'.repeat(32), OTHER); await f.review('approved');
  const published = (await f.get(OTHER)).task.submission;
  const todos = id => sharingHome(f.db, access, id, f.clock);
  const approvals = sharingApprovals(f.db, access);
  const read = (id, fileId) => f.call(id, 'downloadChunk', { taskId: tid, fileId, offset: 0 });
  const current = async id => (await f.get(id)).task;
  assert.equal((await current(OWNER)).canRequestChange, true);
  assert.equal((await current(OTHER)).canRequestChange, false);
  const newFile = await f.upload(OWNER, '改稿.pdf', true), newCover = await f.cover(OWNER, true);
  const request = { taskId: tid, title: '修改后的主题', note: '新说明', coverFileId: published.cover.id,
    fileIds: [original.id, newFile.id], requestId: 'b'.repeat(32), revision: (await current(OWNER)).revision };
  await forbidden(f.call(OTHER, 'submitChange', request));
  await f.call(OWNER, 'submitChange', request); await f.call(OWNER, 'submitChange', request);
  const draft = (await current(ADMIN)).changeRequest;
  assert.equal(draft.state, 'pending'); assert.equal(draft.title, request.title);
  assert.equal((await current(OTHER)).changeRequest, undefined);
  assert.deepEqual((await current(OTHER)).submission, published);
  assert.equal((await current(OTHER)).status, 'completed');
  assert.equal((await f.call(OTHER, 'previews')).items[0].title, published.title);
  await assert.rejects(read(OTHER, newFile.id), e => e.businessCode === 'NOT_FOUND');
  assert.equal((await read(ADMIN, newFile.id)).complete, true);
  assert.equal((await read(OWNER, newFile.id)).complete, true);
  assert.equal((await todos(ADMIN)).length, 1);
  assert.equal((await todos(OTHER)).length, 0);
  assert.equal((await approvals(ADMIN, { scope: 'pending' })).requests[0].type, '每周分享修改');
  assert.equal((await approvals(OWNER, { scope: 'mine' })).requests[0].statusLabel, '待审批');
  assert.equal((await f.call(GAO, 'list', { filter: 'review' })).tasks[0].reviewTitle, request.title);
  const decision = { taskId: tid, version: draft.version, revision: (await current(ADMIN)).revision, decision: 'rejected', comment: '请换封面' };
  await forbidden(f.call(OTHER, 'reviewChange', decision));
  await f.call(ADMIN, 'reviewChange', decision);
  assert.equal((await current(OWNER)).changeRequest.reviewComment, decision.comment);
  assert.deepEqual((await current(OTHER)).submission, published);
  assert.equal((await todos(ADMIN)).length, 0);
  const updated = { ...request, coverFileId: newCover.id, fileIds: [newFile.id], requestId: 'c'.repeat(32), revision: (await current(OWNER)).revision };
  await f.call(OWNER, 'submitChange', updated);
  await assert.rejects(f.call(ADMIN, 'reviewChange', decision), e => e.businessCode === 'CONFLICT');
  const pending = await current(ADMIN);
  const approval = { taskId: tid, version: pending.changeRequest.version, revision: pending.revision, decision: 'approved' };
  f.db.failNextWrite('sharingAudit');
  await assert.rejects(f.call(ADMIN, 'reviewChange', approval));
  assert.deepEqual((await current(OTHER)).submission, published);
  await f.call(ADMIN, 'reviewChange', approval); await f.call(ADMIN, 'reviewChange', approval);
  assert.equal((await current(OTHER)).submission.title, request.title);
  assert.equal((await read(OTHER, newFile.id)).complete, true);
  await assert.rejects(read(OTHER, original.id), e => e.businessCode === 'NOT_FOUND');
  const preview = (await f.call(OTHER, 'previews')).items[0];
  assert.equal(preview.cover.id, newCover.id); assert.equal(preview.version, approval.version);
  assert.equal((await todos(ADMIN)).length, 0);
  assert.equal(f.db.rows('sharingAudit').filter(row => row.action === 'approved' && row.change).length, 1);
  assert.ok(f.db.rows('teamMessages').some(row => row.title === '分享修改已通过' && row.recipientKey === OWNER));
});

test('首次审核期间的改稿不能引用搭档私有文件，驳回改稿后原稿仍可审批', async () => {
  const f = fixture(); await f.schedule(); const original = await f.upload(OTHER);
  await f.submit(original, 'a'.repeat(32), OTHER);
  const previous = (await f.get(GAO)).task;
  const proposed = await f.upload(OWNER, '独立改稿.pdf', true), cover = await f.cover(OWNER, true);
  const req = { taskId: tid, revision: previous.revision, requestId: 'd'.repeat(32), title: '改稿', coverFileId: cover.id, fileIds: [original.id] };
  await forbidden(f.call(OWNER, 'submitChange', req));
  await forbidden(f.call(OWNER, 'submitChange', { ...req, fileIds: [proposed.id], coverFileId: previous.submission.cover.id }));
  await f.call(OWNER, 'submitChange', { ...req, fileIds: [proposed.id] });
  const own = (await f.get(OWNER)).task;
  assert.equal(own.submission, undefined); assert.equal(own.changeRequest.title, req.title);
  assert.equal((await f.call(OWNER, 'downloadChunk', { taskId: tid, fileId: proposed.id, offset: 0 })).complete, true);
  assert.equal((await f.get(OTHER)).task.changeRequest, undefined);
  assert.equal((await f.call(OTHER, 'previews')).items.length, 0);
  await assert.rejects(f.review('approved'), e => e.businessCode === 'CONFLICT');
  await f.call(ADMIN, 'reviewChange', { taskId: tid, revision: own.revision, version: own.changeRequest.version, decision: 'rejected', comment: '沿用原稿' });
  await f.review('approved');
  assert.equal((await f.call(OTHER, 'previews')).items[0].title, previous.submission.title);
});

test('超出旧限额的单个文件、合计与封面可上传，审批后其他成员读回原件', async () => {
  const bytes = Buffer.alloc(51 * 1024 * 1024 + 1, 90);
  bytes.write('%PDF-1.7');
  const f = fixture(bytes, 3 * 1024 * 1024);
  await f.schedule();
  const file = await f.upload(), cover = await f.cover();
  assert.ok(cover.size > 2 * 1024 * 1024);
  await f.submit(file);
  const chunk = (id, offset) => f.call(OTHER, 'downloadChunk', { taskId: tid, fileId: id, offset });
  await forbidden(chunk(file.id, 0));
  await f.review('approved');
  const last = await chunk(file.id, bytes.length - 17);
  assert.equal(last.total, bytes.length);
  assert.deepEqual(Buffer.from(last.data, 'base64'), bytes.subarray(-17));
  assert.equal(last.sha1, require('node:crypto').createHash('sha1').update(bytes).digest('hex'));
  assert.equal((await chunk(cover.id, cover.size - 1)).total, cover.size);
});

test('团队分享流按周连续翻页，只返回正式内容，限制在职成员访问', async () => {
  const f = fixture(); await f.schedule(); const file = await f.upload();
  const feed = (id, before) => f.call(id, 'feed', { before });
  assert.equal((await feed(OTHER)).uploadTask, tid);
  await f.submit(file); assert.equal((await feed(OTHER)).items.length, 0);
  await f.review('approved');
  const row = f.db.rows('sharingTasks')[0];
  for (let i = 1; i <= 16; i++) {
    const date = new Date(row.startMs - i * 7 * policy.DAY + 8 * 3600000).toISOString().slice(0,10);
    f.db.put('sharingTasks', 'sh_' + date.replace(/-/g, ''), { ...row, weekStart: date, archived: i === 4,
      reviewState: i === 8 ? 'pending' : 'approved', changeRequest: { title: '保密改稿' } });
  }
  const first = await feed(OTHER), second = await feed(OTHER, first.next);
  assert.equal(first.uploadTask, ''); assert.equal(first.items.length, 12);
  assert.equal(second.items.length, 3); assert.equal(second.next, '');
  const ids = [...first.items, ...second.items].map(item => item.id);
  assert.equal(new Set(ids).size, 15); assert.deepEqual(ids, ids.slice().sort().reverse());
  assert.deepEqual(Object.keys(second.items[0]).sort(), ['cover', 'excerpt', 'id', 'publishedMs', 'title']);
  assert.equal(JSON.stringify(second).includes('保密改稿'), false);
  f.db.put('teamMembers', OTHER, { teamId: 'IMC', status: 'removed', roles: [] });
  await assert.rejects(feed(OTHER), e => e.businessCode === 'MEMBERSHIP_REQUIRED');
});

test('每周分享接受 RAR、7Z 和 ZIP 原件，审核前后按成员权限下载', async () => {
  // Each archive contains one file named "a" with the contents "IMC".
  const samples = {
    RAR: 'UmFyIRoHAQAzkrXlCgEFBgAFAQGAgAByuT74EQICgwAEgwAgP04IKoAAAAFhSU1DHXdWUQMFBAA=',
    '7z': 'N3q8ryccAAMyTfbdDQAAAAAAAABaAAAAAAAAAMP+gSUAJJNEeUC7///3PEAAAQQGAAEJDQAHCwEAASMDAQEFXQAAgAAMAwAICgE/TggqAAAFAREFAGEAAAAUCgEAXSj4BHGA3QESCgEAXSj4BHGA3QETCgEALI1fBXGA3QEVBgEAIIC2gQAA',
    Zip: 'UEsDBBQAAAAAAD1Sfl0/TggqAwAAAAMAAAABAAAAYUlNQ1BLAQIUABQAAAAAAD1Sfl0/TggqAwAAAAMAAAABAAAAAAAAAAAAAACAAQAAAABhUEsFBgAAAAABAAEALwAAACIAAAAAAA=='
  };
  for (const [extension, sample] of Object.entries(samples)) {
    const bytes = Buffer.from(sample, 'base64'), f = fixture(bytes);
    await f.schedule();
    const file = await f.upload(OTHER, '本周材料.' + extension);
    assert.equal(file.ext, extension.toLowerCase());
    await f.submit(file, 'a'.repeat(32), OTHER);
    const download = id => f.call(id, 'downloadChunk', { taskId: tid, fileId: file.id, offset: 0 });
    await forbidden(download(OWNER));
    assert.deepEqual(Buffer.from((await download(ADMIN)).data, 'base64'), bytes);
    await f.review('approved');
    assert.deepEqual(Buffer.from((await download(OWNER)).data, 'base64'), bytes);
  }
});

test('分享附件校验压缩包格式，取消文件字节数上限', async () => {
  const f = fixture();
  await f.schedule();
  const invalid = promise => assert.rejects(promise, error => error.businessCode === 'INVALID_FILE');
  for (const extension of ['rar', '7z', 'zip']) await invalid(f.upload(OWNER, '文档.' + extension));
  await invalid(f.upload(OWNER, '材料.tar'));
  await invalid(f.call(OWNER, 'prepareUpload', { taskId: tid, name: '封面.zip', size: 100, kind: 'cover' }));
  assert.ok((await f.call(OWNER, 'prepareUpload', { taskId: tid, name: '材料.zip', size: 60 * 1024 * 1024 })).id);
});

test('首页仅展示已审批分享的标题和封面，未公开内容对所有角色都不进入轮播', async () => {
  const f = fixture(); await f.schedule(); const file = await f.upload(), cover = await f.cover();
  await f.submit(file);
  for (const id of [OWNER, GAO, OTHER, SUPER]) assert.equal((await f.call(id, 'previews')).items.length, 0);
  assert.equal((await f.get(OTHER)).task.submission, undefined);
  await forbidden(f.call(OTHER, 'downloadChunk', { taskId: tid, fileId: cover.id, offset: 0 }));
  assert.equal((await f.call(GAO, 'downloadChunk', { taskId: tid, fileId: cover.id, offset: 0 })).complete, true);
  await f.review('rejected', '完善内容');
  assert.equal((await f.call(OWNER, 'previews')).items.length, 0);
  await f.submit(file, 'b'.repeat(32)); await f.review('approved');
  f.setTime('2026-12-01T09:00:00');
  const items = (await f.call(OTHER, 'previews')).items;
  assert.equal(items.length, 1); assert.equal(items[0].title, 'private-title'); assert.equal(items[0].cover.id, cover.id);
  assert.equal(items[0].type, 'sharing');
  for (const key of ['assigneeIds', 'assigneeName', 'weekStart', 'note', 'fileID', 'path', 'sha256']) assert.equal(items[0][key], undefined);
  for (const key of ['fileID', 'path', 'sha256']) assert.equal(items[0].cover[key], undefined);
  assert.equal((await f.call(OTHER, 'downloadChunk', { taskId: tid, fileId: cover.id, offset: 0 })).file.ext, 'png');
  assert.equal((await f.get(OTHER)).task.canViewSchedule, false);
});

test('封面必须是本任务上传人的图片，不能拿搭档封面或图片充当附件', async () => {
  const f = fixture();
  await f.call(GAO, 'saveTask', { weekStart, assigneeIds: [OWNER, OTHER], reminderTime: '09:00', revision: 0 });
  const file = await f.upload(), own = await f.cover(), partner = await f.cover(OTHER);
  const data = { taskId: tid, title: '主题', note: '', revision: 1, fileIds: [file.id], requestId: 'a'.repeat(32) };
  await assert.rejects(f.call(OWNER, 'submit', data), error => error.businessCode === 'INVALID_INPUT');
  await forbidden(f.call(OWNER, 'submit', { ...data, coverFileId: partner.id }));
  await forbidden(f.call(OWNER, 'submit', { ...data, coverFileId: file.id }));
  await forbidden(f.call(OWNER, 'submit', { ...data, coverFileId: own.id, fileIds: [own.id] }));
  const stored = f.db.rows('sharingFiles').find(row => row._id === own.id);
  f.db.put('sharingFiles', own.id, { ...stored, taskId: 'sh_20261109' });
  await forbidden(f.call(OWNER, 'submit', { ...data, coverFileId: own.id }));
});

test('封面上传校验格式与大小，并支持非负责人并复核成员资格', async () => {
  const f = fixture(); await f.schedule();
  assert.ok((await f.call(GAO, 'prepareUpload', { taskId: tid, kind: 'cover', name: 'cover.png', size: 68 })).id);
  for (const data of [{ name: 'cover.svg', size: 50 }, { name: 'cover.pdf', size: 50 }]) {
    await assert.rejects(f.call(OWNER, 'prepareUpload', { taskId: tid, kind: 'cover', ...data }), error => error.businessCode === 'INVALID_FILE');
  }
  assert.ok((await f.call(OWNER, 'prepareUpload', { taskId: tid, kind: 'cover', name: 'cover.png', size: 4 * 1024 * 1024 })).id);
  const malformed = await f.call(OWNER, 'prepareUpload', { taskId: tid, kind: 'cover', name: 'fake.jpg', size: Buffer.byteLength('%PDF-1.7\nprivate sharing content') });
  await assert.rejects(f.call(OWNER, 'finishUpload', { fileId: malformed.id, fileID: 'cloud://well-leopon-d5glrufc6e4fd4413.7765-well-leopon-d5glrufc6e4fd4413-1516940081/' + malformed.cloudPath }), error => error.businessCode === 'INVALID_FILE');
  const file = await f.upload(), cover = await f.cover(); await f.submit(file); await f.review('approved');
  f.revokeOnSlice(() => f.db.put('teamMembers', OTHER, { teamId: 'IMC', status: 'removed', roles: [] }));
  await assert.rejects(f.call(OTHER, 'downloadChunk', { taskId: tid, fileId: cover.id, offset: 0 }), error => error.businessCode === 'MEMBERSHIP_REQUIRED');
  await assert.rejects(f.call(OTHER, 'previews'), error => error.businessCode === 'MEMBERSHIP_REQUIRED');
});

test('轮播只取最近四条已通过内容，旧内容无封面仍可读取且不返回排班信息', async () => {
  const f = fixture(); await f.schedule(); const file = await f.upload(); await f.submit(file); await f.review('approved');
  const base = f.db.rows('sharingTasks')[0];
  for (let i = 0; i < 7; i++) {
    const weekStart = new Date(Date.parse('2026-11-09T00:00:00Z') + i * 7 * policy.DAY).toISOString().slice(0, 10);
    f.db.put('sharingTasks', 'sh_' + weekStart.replace(/-/g, ''), { ...base, weekStart, ...policy.week(weekStart), updatedMs: i,
      submission: { ...base.submission, title: '历史分享' + i, cover: null }, archived: i === 6 });
  }
  const result = await f.call(OTHER, 'previews');
  assert.equal(result.items.length, 4); assert.equal(result.items[0].title, '历史分享5');
  assert.equal(result.items[0].cover, null);
});

test('封面图片尺寸有上限，拒绝伪装格式与超大像素图片', () => {
  const covers = require('../cloudfunctions/weeklySharing/cover');
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX1sAAAAASUVORK5CYII=', 'base64');
  assert.equal(covers.valid(image, 'png'), true); assert.equal(covers.valid(image, 'jpg'), false);
  const huge = Buffer.from(image); huge.writeUInt32BE(8193, 16); assert.equal(covers.valid(huge, 'png'), false);
  huge.writeUInt32BE(8000, 16); huge.writeUInt32BE(8000, 20); assert.equal(covers.valid(huge, 'png'), false);
  assert.equal(covers.valid(Buffer.from('<svg/>'), 'png'), false);
});

function seedScopedWeeks(f) {
  const base = f.db.rows('sharingTasks')[0];
  for (let i = -1; i < 30; i++) {
    const value = new Date(Date.parse('2026-11-02T00:00:00Z') + i * 7 * policy.DAY).toISOString().slice(0, 10);
    f.db.put('sharingTasks', 'sh_' + value.replace(/-/g, ''), { ...base, weekStart: value, ...policy.week(value),
      assigneeId: i === 0 || i === 15 ? OWNER : OTHER, assigneeIds: [i === 0 || i === 15 ? OWNER : OTHER] });
  }
}
test('普通成员只看到本周和下周，学术管理员的管理范围按角色保留', async () => {
  const f = fixture(); await f.schedule(); seedScopedWeeks(f);
  const own = await f.call(OWNER, 'list', {});
  assert.equal(own.tasks.length, 2); assert.equal(own.hasMore, false);
  assert.deepEqual(own.tasks.map(row => row.weekStart), ['2026-11-09', '2026-11-02']);
  for (const id of [ADMIN, SUPER]) assert.equal((await f.call(id, 'list', {})).tasks.length, 2);
  const all = await f.call(GAO, 'list', {});
  assert.equal(all.tasks.length, 20); assert.equal(all.hasMore, true);
  assert.equal((await f.call(GAO, 'list', { offset: 20 })).tasks.length, 11);
  await forbidden(f.call(SUPER, 'get', { taskId: 'sh_20261116' }));
});
test('指定月份、周次和直达链接不能提前展示本人后续排班', async () => {
  const f = fixture(); await f.schedule(); seedScopedWeeks(f);
  assert.equal((await f.call(OWNER, 'list', { weekStart: '2026-11-16' })).tasks.length, 0);
  assert.equal((await f.call(OWNER, 'list', { month: '2027-02' })).tasks.length, 0);
  await forbidden(f.call(OWNER, 'get', { taskId: 'sh_20270215', scheduleOnly: true }));
  await forbidden(f.call(OWNER, 'get', { taskId: 'sh_20270215' }));
  assert.equal((await f.call(ADMIN, 'list', { month: '2027-02' })).tasks.length, 0);
  assert.equal((await f.call(GAO, 'list', { month: '2027-02' })).tasks.length, 6);
  assert.equal((await f.call(OWNER, 'list', { mine: true })).tasks.length, 1);
  await assert.rejects(f.call(OWNER, 'list', { month: '2026-13' }), error => error.businessCode === 'INVALID_INPUT');
});
test('普通成员可翻页查看全队历史，归档、审核及完成状态不影响排班摘要或泄露私有内容', async () => {
  const f = fixture(); await f.schedule();
  const file = await f.upload(); await f.submit(file);
  const base = f.db.rows('sharingTasks')[0];
  for (let index = 1; index <= 25; index++) {
    const start = base.startMs - index * 7 * policy.DAY;
    const weekStart = new Date(start + 8 * 3600000).toISOString().slice(0, 10);
    f.db.put('sharingTasks', 'sh_' + weekStart.replace(/-/g, ''), { ...base, weekStart, ...policy.week(weekStart),
      archived: index % 2 === 0, reviewState: index % 3 === 0 ? 'approved' : 'pending' });
  }
  const history = offset => f.call(OTHER, 'list', { filter: 'history', offset });
  const first = await history(0), second = await history(first.nextOffset);
  assert.equal(first.tasks.length, 20); assert.equal(first.hasMore, true);
  assert.equal(second.tasks.length, 5); assert.equal(second.hasMore, false);
  assert.deepEqual((await f.call(ADMIN, 'list', { filter: 'history' })).tasks, first.tasks);
  const all = first.tasks.concat(second.tasks);
  assert.equal(new Set(all.map(row => row.id)).size, 25);
  assert.deepEqual(all.map(row => row.id), all.map(row => row.id).sort().reverse());
  for (const row of all) {
    assert.deepEqual(Object.keys(row).sort(), ['assigneeName', 'endDate', 'id', 'period', 'weekStart']);
    assert.equal(row.period, 'history');
  }
  const { task: summary, scheduleOnly } = await f.call(OTHER, 'get', { taskId: first.tasks[1].id, scheduleOnly: true });
  assert.equal(scheduleOnly, true); assert.deepEqual(summary, { ...first.tasks[1], openWork: false });
  await forbidden(f.call(OTHER, 'get', { taskId: first.tasks[1].id }));
  await forbidden(f.call(OTHER, 'downloadChunk', { taskId: first.tasks[1].id, fileId: file.id, offset: 0 }));
  const current = (await f.call(OTHER, 'list')).tasks;
  for (const filter of ['pending', 'completed', 'incomplete']) assert.deepEqual((await f.call(OTHER, 'list', { filter })).tasks, current);
  f.setTime('2026-11-09T00:00:00');
  assert.equal((await history(0)).tasks[0].id, tid);
  f.db.put('teamMembers', OTHER, { ...f.member([]), status: 'removed' });
  await assert.rejects(history(0), error => error.businessCode === 'MEMBERSHIP_REQUIRED');
});

test('排班周范围在北京时间周一零点更新，跨年时保持正确', () => {
  assert.equal(new Date(policy.weekWindow(timestamp('2026-11-08T23:59:59')).startMs + 8 * 3600000).toISOString().slice(0, 10), '2026-11-02');
  assert.equal(new Date(policy.weekWindow(timestamp('2026-11-09T00:00:00')).startMs + 8 * 3600000).toISOString().slice(0, 10), '2026-11-09');
  const member = { ...fixture().member([]), _id: OWNER };
  const next = { ...policy.week('2027-01-04'), assigneeIds: [OTHER] };
  assert.equal(policy.canViewSchedule(next, OWNER, member, timestamp('2027-01-03T23:59:59')), true);
  assert.equal(policy.canViewSchedule({ ...policy.week('2027-01-11'), assigneeIds: [OTHER] }, OWNER, member, timestamp('2027-01-03T23:59:59')), false);
});
test('公开分享仍可通过内容链接查看，隐藏范围之外的排班人员与提醒数据', async () => {
  const f = fixture(); await f.schedule(); const file = await f.upload(); await f.submit(file); await f.review('approved');
  f.setTime('2026-11-09T09:00:00');
  const shared = await f.get(OTHER);
  assert.equal(shared.task.submission.title, 'private-title');
  assert.equal(shared.task.canViewSchedule, false);
  for (const key of ['weekStart', 'endDate', 'assigneeId', 'assigneeIds', 'assigneeName', 'assigneeNames', 'reminderMs']) assert.equal(shared.task[key], undefined);
  assert.equal((await f.call(OTHER, 'list', {})).tasks.length, 0);
  assert.equal((await f.call(OTHER, 'downloadChunk', { taskId: tid, fileId: file.id, offset: 0 })).complete, true);
});

test('高创可调整未提交的历史排班并安排补交，已发逾期提醒不重复发送', async () => {
  const f = fixture(); await f.schedule();
  f.setTime('2026-11-09T09:00:00'); await f.reminders();
  assert.equal((await f.get(GAO)).task.canEdit, true);
  await forbidden(f.get(OTHER));
  const revision = (await f.get()).task.revision;
  await f.call(GAO, 'saveTask', { taskId: tid, weekStart, assigneeIds: [OWNER, OTHER], reminderTime: '09:00', revision });
  await f.reminders();
  assert.equal(f.db.rows('teamMessages').filter(row => row.title === '每周分享未完成').length, 1);
  const file = await f.upload(); await f.submit(file); await f.review('approved');
  assert.equal((await f.get()).task.status, 'completed');
});

test('仅高创可归档逾期任务：保留未完成、移出待办及默认列表，支持幂等恢复', async () => {
  const f = fixture(); await f.schedule();
  const archive = (id = GAO, archived = true, revision = 1) => f.call(id, 'setArchived', { taskId: tid, revision, archived });
  await assert.rejects(archive(), error => error.businessCode === 'LOCKED');
  f.setTime('2026-11-09T09:00:00'); await f.reminders();
  const sharingHome = require('../cloudfunctions/memberAccess/sharing-home');
  const home = id => sharingHome(f.db, access, id, () => timestamp('2026-11-09T09:00:00'));
  assert.equal((await home(GAO)).length, 1);
  for (const id of [OWNER, OTHER, ADMIN, SUPER]) await forbidden(archive(id));
  await assert.rejects(archive(GAO, true, 9), error => error.businessCode === 'CONFLICT');
  const result = await archive(); await archive();
  assert.equal(result.task.status, 'incomplete');
  assert.equal(result.task.archived, true);
  assert.equal(result.task.canRestore, true);
  assert.equal((await f.get()).task.canUpload, false);
  assert.equal((await home(GAO)).length, 0);
  assert.equal((await home(OWNER)).length, 0);
  assert.equal((await f.call(OWNER, 'list', { filter: 'all' })).tasks.length, 0);
  assert.equal((await f.call(OWNER, 'list', { filter: 'archived' })).tasks.length, 1);
  assert.equal(f.db.rows('teamMessages').filter(row => row.state === 'open').length, 0);
  assert.equal(f.db.rows('sharingTasks')[0].nextReminderMs, policy.NEVER);
  assert.equal(f.db.rows('sharingAudit').filter(row => row.action === 'archive').length, 1);
  await forbidden(f.upload());
  await assert.rejects(f.call(GAO, 'saveTask', { taskId: tid, weekStart, assigneeId: OWNER, reminderTime: '09:00', revision: 2 }), error => error.businessCode === 'ARCHIVED');
  await archive(GAO, false, 2); await archive(GAO, false, 2);
  assert.equal((await f.get()).task.canUpload, true);
  assert.equal((await home(GAO)).length, 1);
  assert.equal(f.db.rows('sharingAudit').filter(row => row.action === 'restore').length, 1);
});

test('归档不能跳过审批，驳回后归档仍保持私密内容隔离', async () => {
  const f = fixture(); await f.schedule(); const file = await f.upload(); await f.submit(file);
  f.setTime('2026-11-09T09:00:00');
  const archive = () => f.call(GAO, 'setArchived', { taskId: tid, revision: f.db.rows('sharingTasks')[0].revision, archived: true });
  await assert.rejects(archive(), error => error.businessCode === 'LOCKED');
  await f.review('rejected', '需要补充'); await archive();
  assert.equal((await f.get(OWNER)).task.submission.title, 'private-title');
  await forbidden(f.get(OTHER));
  assert.equal((await f.get(OWNER)).task.canUpload, false);
  const approved = fixture(); await approved.schedule(); const approvedFile = await approved.upload(); await approved.submit(approvedFile); await approved.review('approved');
  approved.setTime('2026-11-09T09:00:00');
  await assert.rejects(approved.call(GAO, 'setArchived', { taskId: tid, revision: (await approved.get()).task.revision, archived: true }), error => error.businessCode === 'LOCKED');
});

test('归档审计写入失败时回滚任务、提醒及待办状态', async () => {
  const f = fixture(); await f.schedule(); f.setTime('2026-11-09T09:00:00'); await f.reminders();
  f.db.failNextWrite('sharingAudit');
  await assert.rejects(f.call(GAO, 'setArchived', { taskId: tid, revision: 1, archived: true }));
  assert.equal((await f.get(GAO)).task.archived, false);
  assert.equal((await f.get()).task.canUpload, true);
  assert.equal(f.db.rows('teamMessages')[0].state, 'open');
});
test('只有高创角色可维护值班表，日期必须是北京时间周一', async () => {
  const f = fixture();
  for (const id of [OWNER, OTHER, ADMIN, SUPER]) await forbidden(f.call(id, 'saveTask', { weekStart, assigneeId: OWNER, reminderTime: '09:00', revision: 0 }));
  await assert.rejects(f.call(GAO, 'saveTask', { weekStart: '2026-11-03', assigneeId: OWNER, reminderTime: '09:00', revision: 0 }), error => error.businessCode === 'INVALID_INPUT');
  await f.schedule();
  await assert.rejects(f.schedule(), error => error.businessCode === 'CONFLICT');
});
test('审批前的详情和文件只允许上传人和学术管理员读取，审批通过后公开', async () => {
  const f = fixture(); await f.schedule(); const file = await f.upload(); await f.submit(file);
  for (const id of [OTHER, SUPER]) {
    const result = await f.get(id);
    assert.equal(result.task.canRead, false);
    assert.equal(result.task.submission, undefined);
    assert.doesNotMatch(JSON.stringify(result), /private-title|private-note|secret-slides|server-owned/);
    await forbidden(f.call(id, 'downloadChunk', { taskId: tid, fileId: file.id, offset: 0 }));
    await forbidden(f.call(id, 'review', { taskId: tid, revision: result.task.revision, version: 1, decision: 'approved' }));
  }
  for (const id of [OWNER, GAO, ADMIN]) {
    const result = await f.get(id);
    assert.equal(result.task.submission.title, 'private-title');
    assert.doesNotMatch(JSON.stringify(result), /server-owned/);
    const chunk = await f.call(id, 'downloadChunk', { taskId: tid, fileId: file.id, offset: 0 });
    assert.match(Buffer.from(chunk.data, 'base64').toString(), /private sharing content/);
  }
  await f.review('approved');
  assert.equal((await f.get(OTHER)).task.status, 'completed');
  assert.equal((await f.get(OTHER)).task.submission.title, 'private-title');
  await f.call(OTHER, 'downloadChunk', { taskId: tid, fileId: file.id, offset: 0 });
  await forbidden(f.upload());
});
test('提交和审批可安全重试，驳回后重新提交必须重新审批且拒绝旧版本', async () => {
  const f = fixture(); await f.schedule(); const file = await f.upload(); await f.submit(file);
  const first = (await f.get()).task;
  await f.submit(file);
  assert.equal((await f.get()).task.revision, first.revision);
  assert.equal(f.db.rows('teamMessages').filter(row => /待审批/.test(row.title)).length, 1);
  await f.review('rejected', '请补充内容');
  assert.equal((await f.get()).task.canUpload, true);
  await f.submit(file, 'b'.repeat(32));
  await assert.rejects(f.call(GAO, 'review', { taskId: tid, revision: first.revision, version: 1, decision: 'approved' }), error => error.businessCode === 'CONFLICT');
  const current = (await f.get(GAO)).task;
  const request = { taskId: tid, revision: current.revision, version: 2, decision: 'approved', comment: '' };
  await Promise.all([f.call(GAO, 'review', request), f.call(GAO, 'review', request)]);
  assert.equal(f.db.rows('sharingAudit').filter(row => row.action === 'approved').length, 1);
  assert.equal((await f.get()).task.status, 'completed');
});
test('非负责人可提交本周分享，仅值班人员收到催更，跨周驳回仍由原上传人重提', async () => {
  const f = fixture();
  await f.schedule();
  f.setTime('2026-11-01T23:59:59');
  await forbidden(f.upload(OTHER));
  f.setTime('2026-11-02T09:00:00');
  await f.reminders();
  const inbox = createMessages(f.db, access);
  assert.equal((await inbox.list(OWNER, {})).messages.length, 1);
  assert.equal((await inbox.list(OTHER, {})).messages.length, 0);
  const file = await f.upload(OTHER);
  const pending = (await f.submit(file, 'a'.repeat(32), OTHER)).task;
  assert.equal(pending.submission.ownerId, OTHER);
  assert.deepEqual(pending.assigneeIds, [OWNER]);
  assert.equal((await f.get(OWNER)).task.canRead, false);
  assert.equal((await f.call(OWNER, 'previews')).items.length, 0);
  assert.equal((await inbox.list(ADMIN, {})).messages[0].title, '每周分享待审批');
  f.setTime('2026-11-09T00:00:00');
  await f.reminders();
  assert.equal((await inbox.list(OWNER, {})).messages.length, 1);
  assert.equal((await f.call(ADMIN, 'list')).tasks.length, 0);
  const queue = (await f.call(ADMIN, 'list', { filter: 'review' })).tasks;
  assert.equal(queue.length, 1);
  assert.equal(queue[0].reviewTitle, 'private-title');
  assert.equal(queue[0].assigneeIds, undefined);
  assert.equal((await f.get(ADMIN)).canManage, false);
  await f.call(ADMIN, 'review', { taskId: tid, revision: pending.revision, version: 1, decision: 'rejected', comment: '补充附件' });
  assert.equal((await f.get(OTHER)).task.canUpload, true);
  assert.equal((await f.get(OWNER)).task.canUpload, false);
  const next = (await f.submit(file, 'b'.repeat(32), OTHER)).task;
  await f.call(ADMIN, 'review', { taskId: tid, revision: next.revision, version: 2, decision: 'approved' });
  assert.equal((await f.get(OWNER)).task.status, 'completed');
  assert.equal((await f.call(OWNER, 'previews')).items[0].title, 'private-title');
  assert.deepEqual((await f.call(ADMIN, 'list', { filter: 'review' })).tasks, []);
});

test('下载过程中撤销成员权限会中止传输', async () => {
  const f = fixture(); await f.schedule(); const file = await f.upload(); await f.submit(file); await f.review('approved');
  f.revokeOnSlice(() => f.db.put('teamMembers', OTHER, { teamId: 'IMC', status: 'disabled', roles: [] }));
  await assert.rejects(f.call(OTHER, 'downloadChunk', { taskId: tid, fileId: file.id, offset: 0 }), error => error.businessCode === 'MEMBERSHIP_REQUIRED');
});
test('周一提醒、周三24点再次提醒和周结束通知均按北京时间执行且不重复', async () => {
  const f = fixture(); await f.schedule();
  await f.reminders(); assert.equal(f.db.rows('teamMessages').length, 0);
  f.setTime('2026-11-02T09:00:00'); await f.reminders(); await f.reminders(); assert.equal(f.db.rows('teamMessages').length, 1);
  f.setTime('2026-11-04T23:59:59'); await f.reminders(); assert.equal(f.db.rows('teamMessages').length, 1);
  f.setTime('2026-11-05T00:00:00'); await f.reminders(); await f.reminders(); assert.equal(f.db.rows('teamMessages').length, 2);
  f.setTime('2026-11-08T23:59:59'); assert.equal((await f.get()).task.status, 'pending');
  f.setTime('2026-11-09T00:00:00'); assert.equal((await f.get()).task.status, 'incomplete');
  await f.reminders(); await f.reminders();
  const messages = f.db.rows('teamMessages');
  assert.equal(messages.length, 3); assert.equal(messages[2].recipientKey, 'role:sharing_reviewer');
  assert.match(messages[2].title, /未完成/);
});
test('已上传待审批任务不发送缺更提醒，只有通过后才显示已完成', async () => {
  const f = fixture(); await f.schedule(); const file = await f.upload(); await f.submit(file);
  f.setTime('2026-11-05T00:00:00'); await f.reminders();
  assert.equal(f.db.rows('teamMessages').length, 1);
  assert.equal((await f.get()).task.status, 'pending');
  f.setTime('2026-11-09T00:00:00'); await f.reminders();
  assert.equal(f.db.rows('teamMessages').length, 1);
  assert.equal((await f.get()).task.status, 'incomplete');
  assert.equal((await f.get()).task.reviewState, 'pending');
  await f.review('approved'); await f.reminders(); assert.equal((await f.get()).task.status, 'completed');
});
test('错过定时执行会补发当前阶段提醒，写入失败回滚后可重试', async () => {
  const f = fixture(); await f.schedule(); f.setTime('2026-11-05T06:00:00');
  f.db.failNextWrite('teamSync');
  await assert.rejects(f.reminders());
  assert.equal(f.db.rows('teamMessages').length, 0);
  await f.reminders(); await f.reminders();
  assert.equal(f.db.rows('teamMessages').length, 1);
  assert.match(f.db.rows('teamMessages')[0].title, /更新提醒/);
});
test('成员、审批人和管理员看到的审批及消息范围各自隔离', async () => {
  const f = fixture(); await f.schedule(); const file = await f.upload(); await f.submit(file);
  const list = sharingApprovals(f.db, access), messages = createMessages(f.db, access);
  assert.equal((await list(GAO, { scope: 'pending' })).requests.length, 1);
  assert.equal((await list(SUPER, { scope: 'pending' })).ok, false);
  assert.equal((await list(OTHER, { scope: 'mine' })).requests.length, 0);
  assert.equal((await list(OWNER, { scope: 'mine' })).requests.length, 1);
  assert.equal((await messages.list(GAO, {})).messages.length, 1);
  assert.equal((await messages.list(SUPER, {})).messages.length, 0);
  const messageId = f.db.rows('teamMessages')[0]._id;
  assert.equal((await messages.open(SUPER, { id: messageId })).ok, false);
  assert.equal((await messages.open(GAO, { id: messageId })).url, '/pages/module/index?id=weekly-sharing&task=' + tid);
  await f.review('approved');
  assert.equal((await list(GAO, { scope: 'done' })).requests[0].statusLabel, '已通过');
});

test('负责人提交后学术管理员获得首页分享审批待办，提交重试不重复，审批通过自动撤下', async () => {
  const f = fixture(); await f.schedule(); const file = await f.upload();
  const todos = id => sharingHome(f.db, access, id, f.clock);
  assert.equal((await todos(GAO)).length, 0);
  const before = f.db.rows('teamSync')[0].home;
  await f.submit(file); await f.submit(file);
  assert.notEqual(f.db.rows('teamSync')[0].home, before);
  const result = await todos(GAO);
  assert.equal(result.length, 1); assert.equal(result[0].sharingTaskId, tid);
  assert.equal(result[0].type, '分享审批'); assert.equal(result[0].statusLabel, '待审批');
  assert.equal(JSON.stringify(result).includes('private-title'), false);
  assert.equal(JSON.stringify(result).includes('secret-slides.pdf'), false);
  assert.deepEqual(await todos(ADMIN), result);
  for (const id of [OWNER, OTHER, SUPER]) assert.equal((await todos(id)).some(row => row.type === '分享审批'), false);
  const dashboard = createHome(f.db, access, { list: async () => { throw new Error('高创无需成员审批权限'); } });
  assert.equal((await dashboard.dashboard(GAO)).todos.filter(row => row.sharingTaskId === tid && row.type === '分享审批').length, 1);
  const pendingCursor = f.db.rows('teamSync')[0].home;
  await f.review('approved');
  assert.notEqual(f.db.rows('teamSync')[0].home, pendingCursor);
  assert.equal((await todos(GAO)).length, 0);
  assert.equal((await dashboard.dashboard(GAO)).todos.some(row => row.sharingTaskId === tid), false);
});

test('驳回移除分享审批待办，负责人重新提交后恢复；逾期跟进不冒充待审批', async () => {
  const f = fixture(); await f.schedule(); const file = await f.upload(); await f.submit(file);
  const todos = id => sharingHome(f.db, access, id, f.clock);
  await f.review('rejected', '补充内容');
  assert.equal((await todos(GAO)).length, 0);
  assert.equal((await todos(OWNER))[0].statusLabel, '待完成');
  await f.submit(file, 'b'.repeat(32));
  assert.equal((await todos(GAO)).filter(row => row.type === '分享审批').length, 1);
  f.setTime('2026-11-09T09:00:00');
  assert.equal((await todos(GAO))[0].statusLabel, '待审批');
  await f.review('rejected', '补交');
  const overdue = await todos(GAO);
  assert.equal(overdue[0].type, '分享值班'); assert.equal(overdue[0].statusLabel, '未完成');
  assert.equal(overdue.some(row => row.type === '分享审批'), false);
});

test('撤销高创审批角色后不再返回分享审批待办，包括查询期间撤权', async () => {
  const f = fixture(); await f.schedule(); const file = await f.upload(); await f.submit(file);
  let reads = 0;
  const changingAccess = { ...access, readMember: async (db, id) => {
    if (++reads === 2) db.put('teamMembers', GAO, f.member([]));
    return access.readMember(db, id);
  } };
  assert.equal((await sharingHome(f.db, changingAccess, GAO, f.clock)).length, 0);
  assert.equal((await sharingHome(f.db, access, GAO, f.clock)).length, 0);
});
test('禁止跨任务附件与伪造上传路径；值班修改受版本控制', async () => {
  const f = fixture(); await f.schedule();
  const prepared = await f.call(OWNER, 'prepareUpload', { taskId: tid, name: 'test.pdf', size: 10 });
  await forbidden(f.call(OTHER, 'finishUpload', { fileId: prepared.id, fileID: 'forged' }));
  await forbidden(f.call(OWNER, 'finishUpload', { fileId: prepared.id, fileID: 'forged' }));
  await assert.rejects(f.call(OWNER, 'submit', { taskId: tid, revision: 1, title: 'title', note: '', coverFileId: (await f.cover()).id, fileIds: [prepared.id], requestId: 'c'.repeat(32) }), error => error.businessCode === 'FORBIDDEN');
  const existing = f.db.rows('sharingTasks')[0];
  f.db.put('sharingTasks', tid, { ...existing, submission: null });
  await f.call(GAO, 'saveTask', { taskId: tid, weekStart, assigneeId: OTHER, reminderTime: '09:30', revision: 1 });
  assert.ok((await f.upload()).id);
  const stale = { taskId: tid, weekStart, assigneeId: OWNER, reminderTime: '09:00', revision: 1 };
  await assert.rejects(f.call(GAO, 'saveTask', stale), error => error.businessCode === 'CONFLICT');
  f.setTime('2026-11-09T00:00:00');
  await forbidden(f.upload());
});
test('过滤按任务状态分页且列表不暴露私密内容', async () => {
  const f = fixture(); await f.schedule(); const file = await f.upload(); await f.submit(file);
  const pending = await f.call(GAO, 'list', { filter: 'pending' });
  assert.equal(pending.tasks.length, 1);
  assert.equal(pending.tasks[0].submission, undefined);
  assert.equal((await f.call(GAO, 'list', { filter: 'completed' })).tasks.length, 0);
  await f.review('approved');
  assert.equal((await f.call(GAO, 'list', { filter: 'completed' })).tasks.length, 1);
  assert.equal((await f.call(GAO, 'list', { filter: 'pending' })).tasks.length, 0);
  assert.equal(policy.manager(f.member(['academic_admin'])), false);
});
test('成员管理拒绝旧角色，学术管理员可审核，仅高创可维护排班', async () => {
  const f = fixture();
  f.db.put('teamSecurity', 'IMC', { superAdminIds: [SUPER], sharingReviewerId: GAO });
  const filename = require.resolve('../cloudfunctions/memberAccess/index');
  const localRequire = createRequire(filename), exports = {};
  const sdk = { init() {}, database: () => f.db, getWXContext: () => ({}) };
  const requireWithFixtures = name => name === 'wx-server-sdk' ? sdk : name === './access' ? { ...access, identity: () => SUPER } : localRequire(name);
  new Function('require', 'exports', fs.readFileSync(filename, 'utf8'))(requireWithFixtures, exports);
  const assign = (id, roles, revision) => exports.main({ action: 'set', id, roles, revision, status: 'active' });
  assert.equal((await assign(OTHER, ['sharing_reviewer'], 0)).code, 'INVALID_INPUT');
  assert.equal((await assign(GAO, ['sharing_reviewer'], 0)).code, 'INVALID_INPUT');
  assert.equal((await assign(GAO, [], 0)).ok, true);
  assert.equal(policy.reviewer(f.db.rows('teamMembers').find(row => row._id === GAO)), false);
  assert.equal((await assign(OTHER, ['academic_admin'], 0)).ok, true);
  assert.equal(policy.reviewer(f.db.rows('teamMembers').find(row => row._id === OTHER)), true);
  assert.equal((await assign(GAO, ['academic_admin'], 1)).ok, true);
  assert.equal(policy.reviewer(f.db.rows('teamMembers').find(row => row._id === GAO)), true);
  assert.equal(policy.reviewer({ ...f.member(['sharing_reviewer']), _id: GAO }), false);
  assert.equal(f.db.rows('teamSecurity')[0].sharingReviewerId, GAO);
});
test('双人共同值班：两人收到提醒、仅一份提交，未审批内容对搭档保密', async () => {
  const f = fixture();
  await f.call(GAO, 'saveTask', { weekStart, assigneeIds: [OWNER, OTHER], reminderTime: '09:00', revision: 0 });
  assert.equal((await f.get(OTHER)).task.canUpload, true);
  assert.equal((await f.call(OTHER, 'list', { mine: true })).tasks.length, 1);
  f.setTime('2026-11-02T09:00:00'); await f.reminders();
  const recipients = f.db.rows('teamMessages')[0].recipientKey;
  assert.deepEqual(recipients, [OWNER, OTHER]);
  const file = await f.upload(); await f.submit(file);
  assert.equal((await f.get(OTHER)).task.submission, undefined);
  assert.equal((await f.get(OTHER)).task.canUpload, false);
  await f.review('rejected', '请补充');
  assert.equal((await f.get(OTHER)).task.canUpload, false);
  assert.equal((await f.get(OWNER)).task.canUpload, true);
  await f.submit(file, 'b'.repeat(32)); await f.review('approved');
  assert.equal((await f.get(OTHER)).task.status, 'completed');
});
test('双人同时提交时仅首份提交成功，避免覆盖搭档文件', async () => {
  const f = fixture();
  await f.call(GAO, 'saveTask', { weekStart, assigneeIds: [OWNER, OTHER], reminderTime: '09:00', revision: 0 });
  const file1 = await f.upload(), file2 = await f.upload(OTHER);
  const cover1 = await f.cover(), cover2 = await f.cover(OTHER);
  const submit = (id, file, requestId) => f.call(id, 'submit', { taskId: tid, revision: 1, title: '分享', note: '', coverFileId: id === OWNER ? cover1.id : cover2.id, fileIds: [file.id], requestId });
  const results = await Promise.allSettled([submit(OWNER, file1, 'a'.repeat(32)), submit(OTHER, file2, 'b'.repeat(32))]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(f.db.rows('sharingAudit').filter(row => row.action === 'submit').length, 1);
});
test('仅高创可导入14周排班，缺少账号保留待绑定且重复导入不覆盖', async () => {
  const f = fixture();
  f.db.put('userProfiles', OWNER, { name: '敖家俊' }); f.db.put('userProfiles', OTHER, { name: '罗杰文' });
  for (const id of [OWNER, OTHER, ADMIN, SUPER]) await forbidden(f.call(id, 'roster'));
  const plan = await f.call(GAO, 'roster'); assert.equal(plan.weeks.length, 14);
  const result = await f.call(GAO, 'importRoster', { sha256: plan.sha256 });
  assert.equal(result.created, 14); assert.ok(result.unboundNames.includes('李潇'));
  assert.deepEqual((await f.get()).task.assigneeIds, [OWNER, OTHER]);
  assert.equal((await f.get(OTHER)).task.canUpload, true);
  const historical = f.db.rows('sharingTasks').find(row => row._id === 'sh_20261026');
  assert.equal(historical.endNotified, true); assert.equal(historical.nextReminderMs, policy.NEVER);
  const repeated = await f.call(GAO, 'importRoster', { sha256: plan.sha256 });
  assert.equal(repeated.created, 0); assert.equal(repeated.skipped, 14);
  assert.equal(f.db.rows('sharingTasks').length, 14);
});
test('高创绑定在同一事务中保留系统管理员配置、补齐审计并刷新权限', async () => {
  const f = fixture(), bind = require('../cloudfunctions/weeklySharing/reviewer-binding');
  f.db.put('teamSecurity', 'IMC', { superAdminIds: [SUPER] });
  await forbidden(bind(f.db, SUPER));
  await forbidden(bind(f.db, ADMIN));
  await bind(f.db, GAO); await bind(f.db, GAO);
  assert.equal(f.db.rows('teamSecurity')[0].sharingReviewerId, GAO);
  assert.deepEqual(f.db.rows('teamSecurity')[0].superAdminIds, [SUPER]);
  assert.equal(f.db.rows('memberAudit').length, 1);
});
