const test = require('node:test');
const assert = require('node:assert/strict');
const database = require('./helpers/memory-db');
const access = require('../cloudfunctions/memberAccess/access');
const createMessages = require('../cloudfunctions/memberAccess/messages');
const id = n => 'msg_' + n.toString(16).padStart(32, '0');

test('启动时未读查询失败仍返回已验证身份，成员查询失败则不能放行', async () => {
  const filename = require.resolve('../cloudfunctions/memberAccess/index');
  const load = require('node:module').createRequire(filename);
  const context = { APPID: access.APP_ID, OPENID: 'startup-test' };
  const account = access.identity(context);
  const member = { _id: account, teamId: 'IMC', status: 'active', roles: [] };
  const db = database({ teamMembers: { [account]: member } });
  const cloud = { init() {}, database: () => db, getWXContext: () => context };
  const entry = {};
  require('node:vm').runInNewContext(require('node:fs').readFileSync(filename, 'utf8'), {
    exports: entry, require: name => name === 'wx-server-sdk' ? cloud : load(name), console: { warn() {}, error() {} }
  });
  let failed = 'teamMessages';
  const collection = db.collection.bind(db);
  db.collection = name => { if (name === failed) throw new Error('query unavailable'); return collection(name); };
  const result = await entry.main({ action: 'get' });
  assert.equal(result.ok, true);
  assert.equal(result.member.status, 'active');
  assert.equal(Object.hasOwn(result, 'unreadCount'), false);
  failed = 'teamMembers';
  assert.equal((await entry.main({ action: 'get' })).ok, false);
});

test('学术管理员能查看、打开和删除自己的挑战赛撤销审批通知', async () => {
  const member = { teamId: 'IMC', status: 'active', roles: [] };
  const eventId = 'ce_' + 'a'.repeat(32);
  const db = database({ teamSync: { IMC: {} }, teamMembers: { a: { ...member, roles: ['academic_admin'] }, b: member },
    teamMessages: { [id(1)]: { teamId: 'IMC', kind: 'challenge', subjectId: eventId, recipientKey: 'role:academic_admin', createdMs: 1 } } });
  const inbox = createMessages(db, access);
  assert.equal((await inbox.list('a', {})).messages.length, 1);
  assert.equal((await inbox.open('a', { id: id(1) })).url, '/pages/module/index?id=ai-challenge&event=' + eventId + '&view=cancellations');
  assert.equal((await inbox.remove('b', { ids: [id(1)] })).code, 'FORBIDDEN');
  assert.equal((await inbox.remove('a', { ids: [id(1)] })).ok, true);
});

test('连续的历史删除记录不会漏掉下一页或早期未读消息', async () => {
  const member = { teamId: 'IMC', status: 'active', roles: [] };
  const entries = Array.from({ length: 175 }, (_, n) => [id(n), {
    teamId: 'IMC', recipientKey: 'a', createdMs: n, readBy: [], ...(n >= 55 ? { deletedBy: ['a'] } : {})
  }]);
  const db = database({ teamMembers: { a: member }, teamMessages: Object.fromEntries(entries), teamSync: { IMC: {} } });
  const inbox = createMessages(db, access);
  const first = await inbox.list('a', {});
  const last = await inbox.list('a', { offset: first.nextOffset });
  assert.equal(first.hasMore, true);
  assert.equal(last.hasMore, false);
  assert.equal(first.unreadCount, 55);
  assert.deepEqual([...first.messages, ...last.messages].map(m => m.id), Array.from({ length: 55 }, (_, i) => id(54 - i)));
  const marked = [];
  let batch;
  do {
    batch = await inbox.readAll('a', { readBeforeMs: 54, afterId: batch?.afterId });
    assert.ok(batch.readIds.length > 0 && batch.readIds.length <= 8);
    marked.push(...batch.readIds);
  } while (batch.hasMore);
  assert.equal(new Set(marked).size, 55);
  assert.equal(batch.hasUnread, false);
});

test('旧客户端无游标也能读完指定时间前的消息，保留之后到达的未读', async () => {
  const rows = Object.fromEntries(Array.from({ length: 25 }, (_, n) => [id(n), {
    teamId: 'IMC', recipientKey: 'a', createdMs: n, readBy: []
  }]));
  const db = database({ teamMembers: { a: { teamId: 'IMC', status: 'active', roles: [] } }, teamMessages: rows, teamSync: { IMC: {} } });
  const inbox = createMessages(db, access);
  for (let i = 0; i < 3; i++) {
    const result = await inbox.readAll('a', { readBeforeMs: 23 });
    assert.equal(result.readIds.length, 8);
    assert.equal(result.hasMore, i < 2);
  }
  assert.deepEqual((await inbox.list('a', {})).messages.filter(row => !row.read).map(row => row.id), [id(24)]);
});

test('未读计数独立失败时仍可打开消息并确认已提交的删除', async () => {
  const member = { teamId: 'IMC', status: 'active', roles: [] };
  const db = database({ teamMembers: { a: member }, teamMessages: {
    [id(1)]: { teamId: 'IMC', recipientKey: 'a', createdMs: 1, readBy: [] }
  }, teamSync: { IMC: {} } });
  const collection = db.collection;
  db.collection = name => {
    const table = collection(name);
    if (name !== 'teamMessages') return table;
    return { ...table, where(condition) {
      if (condition.readBy) throw new Error('Injected count query failure');
      return table.where(condition);
    } };
  };
  const inbox = createMessages(db, access);
  assert.equal((await inbox.list('a', {})).messages[0].id, id(1));
  assert.deepEqual(await inbox.remove('a', { ids: [id(1)] }), { ok: true });
  assert.deepEqual((await inbox.list('a', {})).messages, []);
  assert.deepEqual(db.rows('teamMessages')[0].readBy, ['a']);
});

test('按页面已知消息标记已读时逐条检查接收人、删除状态与时间', async () => {
  const row = { teamId: 'IMC', recipientKey: 'a', createdMs: 1, readBy: [] };
  const db = database({ teamMembers: { a: { teamId: 'IMC', status: 'active', roles: [] } }, teamSync: { IMC: {} },
    teamMessages: { [id(1)]: row, [id(2)]: { ...row, recipientKey: 'b' }, [id(3)]: { ...row, createdMs: 2 },
      [id(4)]: { ...row, deletedBy: ['a'] } } });
  const inbox = createMessages(db, access);
  assert.deepEqual((await inbox.readAll('a', { ids: [1, 2, 3, 4].map(id), readBeforeMs: 1 })).readIds, [id(1)]);
  assert.deepEqual((await inbox.readAll('a', { ids: [id(1)], readBeforeMs: 1 })).readIds, []);
});

test('删除消息按收件人隔离，支持重试并即时更新角标', async () => {
  const member = { teamId: 'IMC', status: 'active', roles: [] };
  const shared = { teamId: 'IMC', recipientKey: ['a', 'b'], kind: 'weekly', title: '周报', createdMs: 1, readBy: [] };
  const db = database({ teamSync: { IMC: {} }, teamMembers: { a: member, b: member },
    teamMessages: { [id(1)]: shared, [id(2)]: { ...shared, recipientKey: 'a', readBy: ['a'] }, [id(3)]: { ...shared, recipientKey: 'b' } } });
  const messages = createMessages(db, access);
  const remove = ids => messages.remove('a', { ids });
  assert.equal((await remove([id(1), id(3)])).code, 'FORBIDDEN');
  db.failNextWrite('teamSync');
  await assert.rejects(remove([id(1), id(2)]));
  assert.equal((await messages.list('a', {})).messages.length, 2);
  for (let i = 0; i < 2; i++) assert.deepEqual(await remove([id(1), id(2)]), { ok: true, hasUnread: false, unreadCount: 0 });
  assert.deepEqual((await messages.list('a', {})).messages, []);
  assert.equal((await messages.open('a', { id: id(1) })).code, 'FORBIDDEN');
  assert.deepEqual((await messages.readAll('a', {})).readIds, []);
  assert.equal((await messages.list('b', {})).unreadCount, 2);
  assert.equal(db.rows('teamMessages').length, 3);
  assert.deepEqual(db.rows('teamMessages')[0].deletedBy, ['a']);
});

test('多选不会展开或标记已读，取消删除保留选择，跨页可分批重试', async t => {
  const api = require('../miniprogram/services/access');
  let page, choice = false, batches = 0;
  const original = api.deleteMessages;
  t.after(() => { api.deleteMessages = original; delete global.Page; delete global.wx; });
  global.Page = value => { page = value; };
  global.wx = { showModal: async () => ({ confirm: choice }), showToast() {} };
  require('../miniprogram/pages/messages/index');
  page.setData = data => Object.assign(page.data, data);
  page._visible = true;
  page.loadMessages = () => {};
  page.updateView({ messages: Array.from({ length: 42 }, (_, i) => ({ id: id(i), createdMs: i, title: '通知' })) });
  page.toggleSelection();
  page.toggleMessage({ currentTarget: { dataset: { id: id(1) } } });
  assert.equal(page.data.selectedCount, 1);
  assert.equal(page.data.messages[1].expanded, false);
  assert.equal(page.data.messages[1].read, false);
  await page.deleteSelected();
  assert.equal(page.data.selectedCount, 1);
  page.toggleAllVisible();
  assert.equal(page.data.selectedCount, 42);
  choice = true;
  api.deleteMessages = async ids => {
    batches++;
    if (batches === 2) throw new Error('network');
    return { hasUnread: batches === 1, unreadCount: batches === 1 ? 2 : 0 };
  };
  await page.deleteSelected();
  assert.equal(page.data.selectedCount, 34);
  await page.deleteSelected();
  assert.equal(page.data.selecting, false);
  assert.equal(page.data.messages.length, 0);
  assert.equal(batches, 7);
});
