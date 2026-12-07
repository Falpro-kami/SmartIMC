const { createHash } = require('node:crypto');
const sync = require('./sync');
const sharingPolicy = require('./sharing-policy');
const collection = 'teamMessages';
const readBatchSize = 8;
const leaderKinds = ['leave', 'member_change'];
function key(value) { return 'msg_' + createHash('sha256').update(value).digest('hex').slice(0, 32); }
function document(result) { return Array.isArray(result.data) ? result.data[0] : result.data; }

module.exports = function messages(db, access) {
  function filter(id, member, unreadOnly = false) {
    if (member.roles?.includes('leader')) return { teamId: access.TEAM_ID, recipientKey: id, kind: db.command.in(leaderKinds),
      ...(unreadOnly ? { readBy: db.command.nin([id]) } : {}) };
    const recipients = [id];
    if (sharingPolicy.reviewer(member)) recipients.push('role:academic_admin');
    if (access.allowed(member, 'members.manage')) recipients.push('role:super_admin');
    // This is the existing message audience key, independent of member roles.
    if (sharingPolicy.manager(member)) recipients.push('role:sharing_reviewer');
    if ((member.roles || []).includes('finance_admin')) recipients.push('role:finance_admin');
    return { teamId: access.TEAM_ID, recipientKey: db.command.in(recipients),
      ...(unreadOnly ? { readBy: db.command.nin([id]) } : {}) };
  }
  // Filter personal deletions after the recipient query; older messages can have
  // a deletion marker without a corresponding read marker.
  async function unreadRows(id, member, limit, before, afterId) {
    // For a read-all operation, page over a stable recipient list. Its unread
    // predicate changes after each commit and must not drive the next page.
    const where = filter(id, member, before === undefined);
    if (before !== undefined) where.createdMs = db.command.lte(before);
    if (afterId) where._id = db.command.gt(afterId);
    const rows = [];
    for (let offset = 0; rows.length < limit; offset += 100) {
      const { data } = await db.collection(collection).where(where).orderBy('_id', 'asc').skip(offset)
        .field({ _id: true, deletedBy: true, readBy: true }).limit(100).get();
      for (const row of data) {
        if (!row.deletedBy?.includes(id) && !row.readBy?.includes(id)) rows.push(row);
        if (rows.length === limit) break;
      }
      if (data.length < 100) break;
    }
    return rows;
  }
  async function state(id, member) {
    const unreadCount = (await unreadRows(id, member, 100)).length;
    return { hasUnread: unreadCount > 0, unreadCount };
  }
  async function unread(id, member) { return (await state(id, member)).hasUnread; }
  async function optionalState(id, member, action) {
    try {
      const current = member || await access.readMember(db, id);
      return access.allowed(current, 'equipment.read') ? await state(id, current) : { hasUnread: false, unreadCount: 0 };
    }
    catch (error) {
      console.warn('Member unread count unavailable', action, error.errCode || error.code || error.name);
      return {};
    }
  }
  function addressedTo(message, id, member) {
    if (member?.roles?.includes('leader')) return message?.teamId === access.TEAM_ID && message.recipientKey === id && leaderKinds.includes(message.kind);
    return message && message.teamId === access.TEAM_ID && (message.recipientKey === id ||
      Array.isArray(message.recipientKey) && message.recipientKey.includes(id) ||
      message.recipientKey === 'role:academic_admin' && sharingPolicy.reviewer(member) ||
      message.recipientKey === 'role:super_admin' && access.allowed(member, 'members.manage') ||
      message.recipientKey === 'role:sharing_reviewer' && sharingPolicy.manager(member) ||
      message.recipientKey === 'role:finance_admin' && (member.roles || []).includes('finance_admin'));
  }
  function visible(message, id, member) {
    return addressedTo(message, id, member) && !message.deletedBy?.includes(id);
  }
  async function remove(id, event) {
    const ids = event.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 40 || new Set(ids).size !== ids.length ||
        ids.some(value => typeof value !== 'string' || !/^msg_[a-f0-9]{32}$/.test(value))) {
      return { ok: false, code: 'INVALID_INPUT', message: '请选择有效的消息。' };
    }
    const result = await db.runTransaction(async tx => {
      const member = document(await tx.collection('teamMembers').doc(id).get());
      if (!access.allowed(member, 'equipment.read')) return { ok: false, code: 'MEMBERSHIP_REQUIRED', message: '当前账号无法访问消息。' };
      const refs = ids.map(value => tx.collection(collection).doc(value));
      const rows = [];
      for (const ref of refs) rows.push(document(await ref.get()));
      if (rows.some(row => !addressedTo(row, id, member))) return { ok: false, code: 'FORBIDDEN', message: '部分消息已不可访问，请刷新后重试。' };
      const changed = refs.filter((_, i) => !rows[i].deletedBy?.includes(id));
      for (const ref of changed) await ref.update({ data: { deletedBy: db.command.addToSet(id), readBy: db.command.addToSet(id) } });
      if (changed.length) await sync.bump(tx, ['messages']);
      return { ok: true };
    });
    const response = result?.result || result;
    if (!response.ok) return response;
    // Deletion is already committed. A failing follow-up read must not turn it
    // into a failed deletion or cause the client to resubmit the batch.
    return { ok: true, ...await optionalState(id, null, 'deleteMessages') };
  }
  async function readAll(id, event) {
    const now = Date.now(), readBeforeMs = event.readBeforeMs === undefined ? now : event.readBeforeMs;
    if (!Number.isSafeInteger(readBeforeMs) || readBeforeMs < 0 || readBeforeMs > now) return { ok: false, code: 'INVALID_INPUT', message: '消息参数不正确。' };
    const member = await access.readMember(db, id);
    if (!access.allowed(member, 'equipment.read')) return { ok: false, code: 'MEMBERSHIP_REQUIRED', message: '通过 IMC 成员审核后才能访问。' };
    if (event.afterId !== undefined && (typeof event.afterId !== 'string' || !/^msg_[a-f0-9]{32}$/.test(event.afterId))) {
      return { ok: false, code: 'INVALID_INPUT', message: '消息分页参数不正确。' };
    }
    const knownIds = event.ids;
    if (knownIds !== undefined && (!Array.isArray(knownIds) || !knownIds.length || knownIds.length > readBatchSize ||
        new Set(knownIds).size !== knownIds.length || knownIds.some(value => typeof value !== 'string' || !/^msg_[a-f0-9]{32}$/.test(value)))) {
      return { ok: false, code: 'INVALID_INPUT', message: '消息参数不正确。' };
    }
    const rows = knownIds ? knownIds.map(_id => ({ _id })) : await unreadRows(id, member, readBatchSize + 1, readBeforeMs, event.afterId);
    const result = await db.runTransaction(async transaction => {
      const current = document(await transaction.collection('teamMembers').doc(id).get());
      if (!access.allowed(current, 'equipment.read')) return { ok: false, code: 'MEMBERSHIP_REQUIRED', message: '通过 IMC 成员审核后才能访问。' };
      const marked = [];
      for (const row of rows.slice(0, readBatchSize)) {
        const ref = transaction.collection(collection).doc(row._id);
        const message = document(await ref.get());
        if (!visible(message, id, current) || message.createdMs > readBeforeMs || (message.readBy || []).includes(id)) continue;
        await ref.update({ data: { readBy: db.command.addToSet(id) } });
        marked.push(message);
      }
      if (marked.length) await sync.bump(transaction, ['messages']);
      return { ok: true, readIds: marked.map(message => message._id) };
    });
    const response = result && result.result || result;
    if (!response.ok) return response;
    const hasMore = rows.length > readBatchSize;
    return { ok: true, readBeforeMs, readIds: response.readIds, hasMore,
      ...(hasMore ? { afterId: rows[readBatchSize - 1]._id } : {}),
      ...await optionalState(id, null, 'readAllMessages') };
  }
  function present(message, id) {
    const body = message.kind === 'member_change' && typeof message.body === 'string'
      ? message.body.replace(/超级管理员/g, '系统管理员') : message.body;
    return { id: message._id, title: message.title, body,
      createdMs: message.createdMs, read: (message.readBy || []).includes(id),
      resolved: message.state === 'resolved' };
  }
  async function list(id, event) {
    const offset = event.offset === undefined ? 0 : event.offset;
    if (!Number.isSafeInteger(offset) || offset < 0) return { ok: false, code: 'INVALID_INPUT', message: '分页参数不正确。' };
    const member = await access.readMember(db, id);
    const rows = [];
    let nextOffset = offset, hasMore = false;
    while (!hasMore) {
      const { data } = await db.collection(collection).where(filter(id, member))
        .orderBy('createdMs', 'desc').orderBy('_id', 'desc').skip(nextOffset).limit(100).get();
      for (const row of data) {
        if (!row.deletedBy?.includes(id)) {
          if (rows.length === 50) { hasMore = true; break; }
          rows.push(row);
        }
        nextOffset++;
      }
      if (data.length < 100) break;
    }
    return { ok: true, messages: rows.map(row => present(row, id)), nextOffset, hasMore,
      ...await optionalState(id, member, 'messages') };
  }
  async function read(id, event, markRead = true) {
    if (typeof event.id !== 'string' || !/^msg_[a-f0-9]{32}$/.test(event.id)) return { ok: false, code: 'INVALID_INPUT', message: '消息参数不正确。' };
    const result = await db.runTransaction(async transaction => {
      let url = '';
      const member = document(await transaction.collection('teamMembers').doc(id).get());
      if (!access.allowed(member, 'equipment.read')) return { ok: false, code: 'MEMBERSHIP_REQUIRED', message: '通过 IMC 成员审核后才能访问。' };
      const reference = transaction.collection(collection).doc(event.id);
      const message = document(await reference.get());
      const canManage = access.allowed(member, 'members.manage');
      if (!visible(message, id, member)) {
        return { ok: false, code: 'FORBIDDEN', message: '无法访问这条消息。' };
      }
      if (message.kind === 'member_application' && message.state === 'open' && canManage) {
        url = '/pages/members/index?id=' + encodeURIComponent(message.subjectId);
      }
      if (message.kind === 'announcement' && message.state === 'open' && /^ann_[a-f0-9]{32}$/.test(message.subjectId || '')) {
        url = '/pages/module/index?id=announcements&announcement=' + message.subjectId;
      }
      if (message.kind === 'weekly' && /^wp_[a-f0-9]{32}$/.test(message.subjectId || '')) {
        url = '/pages/module/index?id=weekly&period=' + message.subjectId;
      }
      if (message.kind === 'sharing' && /^sh_20\d{6}(?:_[a-f0-9]{32})?$/.test(message.subjectId || '')) {
        url = '/pages/module/index?id=weekly-sharing&task=' + message.subjectId;
      }
      if (message.kind === 'challenge' && /^ce_[a-f0-9]{32}$/.test(message.subjectId || '')) {
        url = '/pages/module/index?id=ai-challenge&event=' + message.subjectId + (message.recipientKey === 'role:academic_admin' ? '&view=cancellations' : '');
      }
      if (message.kind === 'leave' && /^lv_[a-f0-9]{32}$/.test(message.subjectId || '')) {
        const row = document(await transaction.collection('leaveRequests').doc(message.subjectId).get());
        if (row && row.teamId === access.TEAM_ID && (row.ownerId === id || row.reviewerId === id && (member.roles || []).includes('leader'))) {
          url = '/pages/leave/index?id=' + message.subjectId;
        }
      }
      if (message.kind === 'finance' && /^fc_[a-f0-9]{32}$/.test(message.subjectId || '')) {
        const row = document(await transaction.collection('financeClaims').doc(message.subjectId).get());
        if (row && row.teamId === access.TEAM_ID && (row.ownerId === id || (member.roles || []).includes('finance_admin'))) {
          url = '/pages/module/index?id=finance&claim=' + message.subjectId;
        }
      }
      if (markRead && !(message.readBy || []).includes(id)) {
        await reference.update({ data: { readBy: db.command.addToSet(id) } });
        await sync.bump(transaction, ['messages']);
      }
      return { ok: true, url };
    });
    // wx-server-sdk resolves the callback value directly; accept node-sdk's result wrapper as well.
    const response = result && result.result || result;
    if (response.ok && markRead) Object.assign(response, await optionalState(id, null, 'readMessage'));
    return response;
  }
  function applicationId(id, cycle = 0) { return key('application:' + id + (cycle ? ':' + cycle : '')); }
  function applicationData(id, name, createdMs = Date.now(), cycle = 0) {
    return { _id: applicationId(id, cycle), teamId: access.TEAM_ID, recipientKey: 'role:super_admin',
      kind: 'member_application', subjectId: id, title: cycle ? '重新入组申请' : '成员申请', body: name + (cycle ? '申请重新加入 IMC' : '申请加入 IMC'),
      createdMs, state: 'open', readBy: [] };
  }
  function changeData(auditId, id, before, after, createdMs = Date.now()) {
    let title = '身份已更新';
    let body = '当前身份：' + access.present({ ...after, teamId: access.TEAM_ID }).roleLabels.join('、');
    if (before.status === 'pending' && after.status === 'active') { title = '入组申请已通过'; body = '你已加入 IMC'; }
    else if (before.status === 'pending' && after.status === 'disabled') { title = '入组申请未通过'; body = '你的 IMC 入组申请未通过'; }
    else if (after.status === 'disabled') { title = '账号已停用'; body = '你的 IMC 成员账号已停用'; }
    else if (after.status === 'removed') { title = '已移出团队'; body = '你已被移出 IMC'; }
    else if (after.status === 'pending') { title = '成员状态已更新'; body = '你的 IMC 成员状态为待审核'; }
    else if (before.status === 'disabled' && after.status === 'active') { title = '账号已恢复'; body = '你的 IMC 成员账号已恢复'; }
    return { _id: key('change:' + auditId), teamId: access.TEAM_ID, recipientKey: id,
      kind: 'member_change', subjectId: id, title, body, createdMs, state: 'open', readBy: [] };
  }
  async function put(transaction, message) {
    const { _id, ...data } = message;
    await require('./message-event').write(transaction, _id, data);
    await sync.bump(transaction, ['messages']);
  }
  return { unread, state, optionalState, list, read, readAll, remove, open: (id, event) => read(id, event, false), applicationData, changeData, put,
    applicationId };
};
