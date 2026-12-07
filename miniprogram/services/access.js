const config = require('../config/cloud');
const cache = require('./session-cache');
const unreadListeners = new Set();
let unread = null, unreadCount = null, unreadAt = 0, unreadRequest = null, unreadVersion = 0;
let scope = '';
let identity = null;
let identityRequest = null;
let identityEpoch = 0;
async function call(data) {
  if (!getApp().globalData.cloudReady) throw new Error('云开发尚未准备好，请重新打开小程序。');
  const response = await wx.cloud.callFunction({ name: config.accessFunction, data });
  const result = response.result;
  if (!result || !result.ok) {
    const error = new Error(result && result.message || '成员服务返回异常，请重试。');
    error.code = result && result.code;
    throw error;
  }
  return result;
}
function can(member, permission) {
  return !!(member && member.status === 'active' && Array.isArray(member.permissions) &&
    (member.permissions.includes('*') || member.permissions.includes(permission)));
}
function get(force = false) {
  if (!force && identity) return Promise.resolve(identity);
  if (identityRequest) return identityRequest;
  const epoch = identityEpoch;
  const version = ++unreadVersion;
  identityRequest = call({ action: 'get' }).then(result => {
    if (epoch === identityEpoch) {
      const nextScope = JSON.stringify([result.accountCode, result.member && result.member.status, result.member && result.member.revision, result.member && result.member.roles]);
      const changed = scope && scope !== nextScope;
      if (changed) cache.changeViewer();
      const keepUnread = !changed && (version !== unreadVersion || typeof result.hasUnread !== 'boolean');
      scope = nextScope; identity = { ...result, hasUnread: keepUnread && unread !== null ? unread : result.hasUnread, unreadCount: keepUnread && unreadCount !== null ? unreadCount : result.unreadCount };
      if (version === unreadVersion && typeof result.hasUnread === 'boolean') publishUnread(result.hasUnread, result.unreadCount);
      if (changed && cache.publish) cache.publish(['members']);
    }
    return result;
  })
    .finally(() => { identityRequest = null; });
  return identityRequest;
}
async function mutate(data) {
  const result = await call(data);
  identityEpoch++;
  unreadVersion++;
  const reading = ['readMessage', 'readAllMessages', 'deleteMessages'].includes(data.action);
  if (reading) cache.invalidate('access:messages');
  else {
    identity = data.action === 'apply' ? result : null;
    cache.clear();
  }
  if (typeof result.hasUnread === 'boolean') publishUnread(result.hasUnread, result.unreadCount);
  else unreadAt = 0;
  if (cache.publish) cache.publish(reading ? ['messages'] : ['home', 'messages', 'approvals', 'members', 'weekly']);
  return result;
}
function publishUnread(value, count) {
  unreadCount = Number.isSafeInteger(count) && count >= 0 ? Math.min(count, 100) : value ? Math.max(unreadCount || 0, 1) : 0;
  unread = unreadCount > 0; unreadAt = Date.now();
  if (identity) identity = { ...identity, hasUnread: unread, unreadCount };
  unreadListeners.forEach(listener => listener(unread, unreadCount));
  return unread;
}
function notifications(force = false) {
  if (!force && unread !== null && Date.now() - unreadAt < 5000) return Promise.resolve(unread);
  if (unreadRequest) return unreadRequest;
  const epoch = identityEpoch;
  const version = ++unreadVersion;
  unreadRequest = call({ action: 'notificationState' }).then(result => {
    if (epoch === identityEpoch && version === unreadVersion) return publishUnread(result.hasUnread === true, result.unreadCount);
    return unread;
  }).finally(() => { unreadRequest = null; });
  return unreadRequest;
}
function subscribeUnread(listener) { unreadListeners.add(listener); if (unread !== null) listener(unread, unreadCount); return () => unreadListeners.delete(listener); }
function refreshUnread() {
  unreadAt = 0; unreadVersion++;
  // A push received during an older read must get a second, post-commit read.
  return unreadRequest ? unreadRequest.catch(() => {}).then(() => notifications(true)) : notifications(true);
}
function refreshIdentity() {
  return identityRequest ? identityRequest.catch(() => {}).then(() => get(true)) : get(true);
}
function read(action, data, force = false) { return cache.load('access:' + action + ':' + JSON.stringify(data), () => call({ ...data, action }), 30000, force); }
module.exports = { get, refreshIdentity, identityScope: () => scope, apply: () => mutate({ action: 'apply' }),
  async finishGuide(id) {
    await call({ action: 'finishGuide' });
    if (identity?.accountCode === id) identity.guidePending = false;
  },
  sync: action => call({ action }),
  subscribeChanges: (channel, listener) => cache.subscribe(channel, listener),
  notifications, refreshUnread, subscribeUnread, notificationCurrent: () => unread, notificationCountCurrent: () => unreadCount,
  leave: (data,force=false) => data.action==='leaveList' && !data.offset ?
    read('leaveList',data,force) : call(data),
  async changeLeave(data) {
    const result = await call(data);
    cache.publish(['home', 'approvals', 'messages']);
    refreshUnread().catch(() => {});
    return result;
  },
  peek: (action, data) => cache.peek('access:' + action + ':' + JSON.stringify(data)),
  approvals: (scope, offset, force, source = 'members') => read('approvals', { scope, offset, source }, force),
  directory: (offset, force) => read('directory', { offset }, force),
  messages: async (offset,force=false) => { const epoch = identityEpoch, version = ++unreadVersion;
    const result = offset ? await call({action:'messages',offset}) :
      await cache.load('access:messages:first',()=>call({action:'messages',offset:0}),8000,force);
    if (epoch === identityEpoch && version === unreadVersion && typeof result.hasUnread === 'boolean') publishUnread(result.hasUnread, result.unreadCount);
    return result; },
  readMessage: id => mutate({ action: 'readMessage', id }),
  deleteMessages: ids => mutate({ action: 'deleteMessages', ids }),
  readAllMessages: (readBeforeMs, afterId, ids) => mutate({ action: 'readAllMessages',
    ...(readBeforeMs === undefined ? {} : { readBeforeMs }), ...(afterId ? { afterId } : {}), ...(ids ? { ids } : {}) }),
  openMessage: id => call({ action: 'openMessage', id }),
  list: (offset, force) => read('list', { offset }, force),
  member: id => call({ action: 'member', id }),
  set: member => mutate({ action: 'set', id: member.id, status: member.status, roles: member.roles, revision: member.revision }), can };
