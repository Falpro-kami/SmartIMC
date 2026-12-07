const { createHash } = require('node:crypto');
const TABLE = 'teamAnnouncements';
const weeklyTodos = require('./weekly-home');
const sharingTodos = require('./sharing-home');
const sync = require('./sync');
function reject(code, message) { const error = new Error(message); error.businessCode = code; throw error; }
function document(result) { return Array.isArray(result.data) ? result.data[0] : result.data; }
module.exports = function home(db, access, approvals, leave, messages) {
  async function authorize(id, manage = false, store = db) {
    const member = document(await store.collection('teamMembers').doc(id).get());
    if (!member || member.teamId !== access.TEAM_ID || member.status !== 'active') reject('MEMBERSHIP_REQUIRED', '通过 IMC 成员审核后才能查看团队内容。');
    if (manage && !access.allowed(member, 'announcements.manage')) reject('FORBIDDEN', '仅系统管理员可以管理团队公告。');
    return member;
  }
  function present(row, body = false) {
    return { id: row._id, title: row.title, pinned: row.pinned === true,
      authorName: row.authorName || '-', publishedMs: row.publishedMs, revision: row.revision,
      ...(body ? { body: row.body } : {}) };
  }
  async function list(id, event) {
    const actor = await authorize(id);
    const offset = event.offset === undefined ? 0 : event.offset;
    if (!Number.isSafeInteger(offset) || offset < 0) reject('INVALID_INPUT', '分页参数不正确。');
    const result = await db.collection(TABLE).where({ teamId: access.TEAM_ID, status: 'published' })
      .orderBy('pinned', 'desc').orderBy('publishedMs', 'desc').orderBy('_id', 'desc').skip(offset).limit(21).get();
    const rows = result.data.slice(0, 20);
    const current = await authorize(id);
    return { ok: true, announcements: rows.map(row => present(row)), nextOffset: offset + rows.length,
      hasMore: result.data.length > 20, canManage: access.allowed(actor, 'announcements.manage') && access.allowed(current, 'announcements.manage') };
  }
  async function financeTodos() {
    const cmd = db.command;
    try {
      const { data } = await db.collection('financeClaims').where(cmd.and([
        { teamId: access.TEAM_ID },
        cmd.or([{ status: '等待核验' }, { status: cmd.exists(false), stage: 0, reviewState: 'review' }])
      ])).orderBy('createdMs', 'desc').orderBy('_id', 'desc').field({ _id: true, category: true, createdMs: true }).limit(20).get();
      return data.map(row => ({ id: row._id, financeClaimId: row._id, title: row.category || '报销申请',
        type: '财务报销', statusLabel: '待核验', createdMs: row.createdMs }));
    } catch (error) {
      console.error('Finance todos unavailable:', error.errCode || error.code || 'FINANCE_TODOS_FAILED');
      return [];
    }
  }
  async function dashboard(id, event = {}) {
    const actor = await authorize(id);
    if (actor.roles?.includes('leader')) {
      const [result, todos] = await Promise.all([list(id, {offset:0}), leave ? leave.todos(id) : []]);
      return {ok:true, todos, announcements:result.announcements.slice(0, 3), canManage:result.canManage};
    }
    let todos = [];
    if (access.allowed(actor, 'members.manage')) {
      let offset = 0;
      do {
        const pending = await approvals.list(id, { scope: 'pending', offset });
        if (!pending.ok) reject(pending.code, pending.message);
        todos.push(...pending.requests.map(row => ({ id: row.id, memberId: row.memberId,
          title: row.title, type: '成员入组申请', statusLabel: '待审批', createdMs: row.createdMs })));
        if (!pending.hasMore) break;
        offset = pending.nextOffset;
      } while (true);
    }
    const result = await list(id, { offset: 0 });
    if (!access.allowed(await authorize(id), 'members.manage')) todos = [];
    const weekly = await weeklyTodos(db, id);
    const sharing = await sharingTodos(db, access, id);
    const leaveTodos = leave ? await leave.todos(id) : [];
    const finance = (actor.roles || []).includes('finance_admin') ? await financeTodos() : [];
    const current = await authorize(id);
    return { ok: true, todos: current.roles?.includes('leader') ? leaveTodos : todos.concat(leaveTodos, weekly, sharing, (current.roles || []).includes('finance_admin') ? finance : []),
      announcements: result.announcements.slice(0, 3), canManage: result.canManage };
  }
  async function get(id, event) {
    await authorize(id);
    if (!/^ann_[a-f0-9]{32}$/.test(event.id || '')) reject('INVALID_INPUT', '公告参数不正确。');
    const row = document(await db.collection(TABLE).doc(event.id).get());
    if (!row || row.teamId !== access.TEAM_ID || row.status !== 'published') reject('NOT_FOUND', '公告不存在或已撤下。');
    const actor = await authorize(id);
    return { ok: true, announcement: present(row, true), canManage: access.allowed(actor, 'announcements.manage') };
  }
  async function recipients() {
    const ids = [];
    let after;
    for (;;) {
      const { data } = await db.collection('teamMembers').where({ teamId: access.TEAM_ID, status: 'active',
        ...(after ? { _id: db.command.gt(after) } : {}) }).orderBy('_id', 'asc').field({ _id: true, roles:true }).limit(100).get();
      ids.push(...data.filter(row => !row.roles?.includes('leader')).map(row => row._id));
      if (data.length < 100) return ids;
      after = data[data.length - 1]._id;
    }
  }
  async function drafts(id) {
    await authorize(id, true);
    const { data } = await db.collection(TABLE).where({ teamId: access.TEAM_ID, status:db.command.in(['releaseDraft','releasePending']) }).limit(100).get();
    await authorize(id, true);
    return { ok: true, pending:data.filter(row => row.status === 'releasePending').map(row => ({
      slot:row._id, version:row.version, sourceLabel: row.scope === 'frontend' ? '小程序' : row.scope.slice(6)
    })), drafts: data.filter(row => row.status === 'releaseDraft').sort((a,b) => b.updatedMs - a.updatedMs).map(row => ({
      id: row.announcementId, stream: row._id, token: row.token, version: row.version,
      sourceLabel: row.scope === 'frontend' ? '小程序' : '云端 ' + row.scope.slice(6),
      title: row.title, body: row.body, revision: 0, pinned: false, sendMail: false
    })) };
  }
  async function releaseDraft(transaction, event) {
    if (typeof event.stream !== 'string' || !/^release_(frontend|cloud_[a-zA-Z0-9_-]{1,64})$/.test(event.stream))
      reject('INVALID_INPUT', '草稿来源无效。');
    const ref = transaction.collection(TABLE).doc(event.stream);
    const row = document(await ref.get());
    if (!row || row.teamId !== access.TEAM_ID || row.status !== 'releaseDraft' ||
        row.token !== event.token || row.announcementId !== event.id)
      reject('CONFLICT', '版本草稿已更新或已处理，请返回列表重新打开。');
    return { ref, row };
  }
  async function discard(id, event) {
    await db.runTransaction(async tx => {
      await authorize(id, true, tx);
      const { ref } = await releaseDraft(tx, event);
      await ref.update({ data: { status: 'releaseDismissed' } });
    });
    return { ok: true };
  }
  async function save(id, event, withdraw = false) {
    await authorize(id, true);
    if (!/^ann_[a-f0-9]{32}$/.test(event.id || '') || !Number.isSafeInteger(event.revision) || event.revision < 0) reject('INVALID_INPUT', '公告参数不正确。');
    const title = typeof event.title === 'string' ? event.title.trim() : '';
    const body = typeof event.body === 'string' ? event.body.trim() : '';
    if (!withdraw && (!title || title.length > 80 || /[\r\n\u0000-\u001f]/.test(title) || !body || body.length > 10000 || typeof event.pinned !== 'boolean')) {
      reject('INVALID_INPUT', '标题需1至80字，正文需1至10000字。');
    }
    const audience = event.revision === 0 && !withdraw ? await recipients() : null;
    await db.runTransaction(async transaction => {
      await authorize(id, true, transaction);
      const ref = transaction.collection(TABLE).doc(event.id);
      const previous = document(await ref.get());
      let release = previous?.release;
      if (event.stream !== undefined) {
        if (withdraw || event.revision !== 0 || previous || typeof event.sendMail !== 'boolean')
          reject('CONFLICT', '此版本无法重复发布，请刷新公告列表。');
        const draft = await releaseDraft(transaction, event);
        release = { stream: event.stream, version: draft.row.version, commit: draft.row.commit, sendMail: event.sendMail };
        await draft.ref.update({data: { status: 'releaseAnnounced', baseline: draft.row.commit }});
      }
      const profile = document(await transaction.collection('userProfiles').doc(id).get());
      if (previous && (previous.teamId !== access.TEAM_ID || previous.status !== 'published')) reject('NOT_FOUND', '公告不存在或已撤下。');
      if ((!previous && (event.revision !== 0 || withdraw)) || (previous && previous.revision !== event.revision)) reject('CONFLICT', '公告已更新，请重新打开后操作。');
      if (!withdraw && (!profile || !profile.name)) reject('PROFILE_REQUIRED', '请先完善姓名。');
      const now = Date.now();
      if (withdraw) await ref.update({ data: { status: 'withdrawn', revision: previous.revision + 1, updatedBy: id, updatedMs: now } });
      else await ref.set({ data: { teamId: access.TEAM_ID, status: 'published', title, body, pinned: event.pinned,
        authorName: profile.name, createdBy: previous ? previous.createdBy : id, updatedBy: id,
        createdMs: previous ? previous.createdMs : now, publishedMs: previous ? previous.publishedMs : now,
        updatedMs: now, revision: event.revision + 1, ...(release ? { release } : {}) } });
      const messageId = 'msg_' + createHash('sha256').update('announcement:' + event.id).digest('hex').slice(0, 32);
      const notice = { title: '团队公告 · ' + (withdraw ? previous.title : title), body };
      if (!previous) {
        await messages.put(transaction, { _id: messageId, teamId: access.TEAM_ID, recipientKey: audience,
          kind: 'announcement', subjectId: event.id, ...notice, createdMs: now, state: 'open', readBy: [],
          ...(release && !release.sendMail ? {mailDone:true} : {}) });
      } else {
        const messageRef = transaction.collection('teamMessages').doc(messageId);
        const message = document(await messageRef.get());
        if (message?.kind === 'announcement' && message.subjectId === event.id) {
          await messageRef.update({ data: withdraw
            ? { title: '团队公告已撤下', body: previous.title, state: 'resolved', mailDone: true,
              mailDue: Number.MAX_SAFE_INTEGER, mailPending: [], mailToken: '' }
            : notice });
          await sync.bump(transaction, ['messages']);
        }
      }
      await sync.bump(transaction, ['home']);
    });
    return { ok: true, id: event.id };
  }
  return { dashboard, list, get, save, drafts, discard, withdraw: (id, event) => save(id, event, true) };
};
