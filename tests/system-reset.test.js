const test = require('node:test');
const assert = require('node:assert/strict');
const database = require('./helpers/memory-db');
const resetService = require('../cloudfunctions/adminData/reset');

test('我的页面只允许系统管理员确认，取消或重复点击均不会启动清理', async () => {
  let page, answer, modalCalls = 0, starts = 0, steps = 0;
  const admin = { async startReset() { starts++; return { token: 'test', waitMs: 0 }; },
    async stepReset() { steps++; return { done: true }; } };
  const wx = { showModal() { modalCalls++; return new Promise(resolve => { answer = resolve; }); }, showToast() {} };
  require('node:vm').runInNewContext(require('node:fs').readFileSync(require.resolve('../miniprogram/pages/profile/index'), 'utf8'), {
    Page: definition => { page = definition; }, wx, require: name => name.endsWith('/admin-data') ? admin :
      name.endsWith('/member-page') ? value => value : {}
  });
  page.setData = patch => Object.assign(page.data, patch);
  page.loadAccess = () => {};
  await page.resetSystem();
  assert.equal(modalCalls, 0);
  page.data.canReset = true;
  const canceled = page.resetSystem();
  await page.resetSystem();
  assert.equal(modalCalls, 1);
  answer({ confirm: false });
  await canceled;
  assert.equal(starts, 0);
  const confirmed = page.resetSystem();
  answer({ confirm: true });
  await confirmed;
  assert.equal(starts, 1);
  assert.equal(steps, 1);
});

function fixture() {
  let clock = 0, failStorage = false;
  const roles = ['super_admin'];
  const db = database({ teamSecurity: { IMC: { superAdminIds: ['admin'] } }, teamMembers: {
    admin: { teamId: 'IMC', status: 'active', roles }, stale: { teamId: 'IMC', status: 'active', roles } },
    userProfiles: { admin: { avatarFileId: 'portrait' } }, teamSync: { IMC: {} },
    weeklyPeriods: Object.fromEntries(Array.from({ length: 205 }, (_, n) => ['p' + n, { scheduled: true }])),
    adminBackups: { backup: { status: 'ready' } }, mobileUploads: { temporary: {state:'ready'} }, knowledgeChunks: { vector: {} },
    teamAnnouncements: { post: {} }, challengeEvents: { contest: {} }, financeClaims: { claim: {} }, otherApp: { keep: {} } });
  const tables = ['teamSecurity', 'teamMembers', 'userProfiles', 'teamSync', 'weeklyPeriods', 'adminBackups',
    'mobileUploads', 'knowledgeChunks', 'teamAnnouncements', 'challengeEvents', 'financeClaims', 'otherApp'];
  const keys = new Set(['avatars/picture', 'admin-backups/mobile/example/0', 'admin-backups/old.imcbak', 'weekly-files/a', 'otherApp/data',
    ...Array.from({ length: 65 }, (_, i) => 'knowledge-files/' + i)]);
  const storage = { environment: { async lazyInit() {} }, getStorageConfig: () => ({ env: 'test', bucket: 'bucket', region: 'test', basePath: '/shared/team/' }),
    getCos: () => ({ getBucket(options, callback) {
      assert.ok(options.Prefix.startsWith('shared/team/'));
      const Contents = [...keys].map(key => ({ Key: 'shared/team/' + key })).filter(file => file.Key.startsWith(options.Prefix)).slice(0, options.MaxKeys);
      callback(null, { Contents });
    } }),
    async deleteFile(batch) {
      keys.delete(batch[0]);
      if (failStorage) { failStorage = false; throw Error('partial storage failure'); }
      batch.forEach(key => keys.delete(key));
    } };
  const api = async action => action === 'DescribeEnvs' ? { EnvList: [{ EnvId: 'test', Databases: [{ InstanceId: 'db' }] }] } :
    { Tables: tables.map(TableName => ({ TableName })) };
  return { db, keys, service: resetService({ db, envId: 'test', now: () => clock, resources: async () => ({ api, manager: { storage } }) }),
    drain() { clock += 66000; }, fail() { failStorage = true; } };
}

test('确认和双重管理员校验先于删除，等待期间旧请求可结束，重试复用任务', async () => {
  const f = fixture();
  await assert.rejects(f.service.start('admin', {}), { businessCode: 'CONFIRM_REQUIRED' });
  await assert.rejects(f.service.start('stale', { confirmed: true }), { businessCode: 'FORBIDDEN' });
  const plan = await f.service.start('admin', { confirmed: true });
  assert.equal((await f.service.start('admin', { confirmed: true })).token, plan.token);
  await assert.rejects(f.service.step('admin', 'wrong'), { businessCode: 'RESET_CHANGED' });
  assert.ok((await f.service.step('admin', plan.token)).waitMs > 0);
  f.drain();
  f.db.put('teamMembers', 'admin', { teamId: 'IMC', status: 'active', roles: [] });
  await assert.rejects(f.service.step(null, plan.token, true), { businessCode: 'FORBIDDEN' });
  assert.equal(f.db.rows('weeklyPeriods').length, 205);
});

test('重置跨批次清除业务、备份和附件，部分失败后后台续做，保留账号与其他应用的数据', async () => {
  const f = fixture();
  const { token } = await f.service.start('admin', { confirmed: true });
  f.drain(); f.fail();
  let failures = 0, done = false;
  for (let i = 0; i < 15 && !done; i++) {
    try { done = (await f.service.step(null, token, true)).done; }
    catch (error) { assert.match(error.message, /partial storage/); failures++; }
  }
  assert.ok(done);
  assert.equal(failures, 1);
  for (const name of ['weeklyPeriods', 'adminBackups', 'mobileUploads', 'knowledgeChunks', 'teamAnnouncements', 'challengeEvents', 'financeClaims']) assert.equal(f.db.rows(name).length, 0);
  assert.deepEqual([...f.keys].sort(), ['avatars/picture', 'otherApp/data']);
  assert.equal(f.db.rows('teamMembers').length, 2);
  assert.deepEqual(f.db.rows('teamSecurity').map(row => row._id), ['IMC']);
  assert.equal(f.db.rows('userProfiles')[0].avatarFileId, 'portrait');
  assert.equal(f.db.rows('otherApp').length, 1);
  assert.ok(f.db.rows('teamSync')[0].businessGeneration);
  f.db.put('weeklyPeriods', 'new', {});
  assert.equal((await f.service.step('admin', token)).done, true);
  assert.equal(f.db.rows('weeklyPeriods').length, 1);
});
