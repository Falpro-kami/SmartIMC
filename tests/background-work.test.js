const test = require('node:test');
const assert = require('node:assert/strict');
const database = require('./helpers/memory-db');
const work = require('../cloudfunctions/imcAssistant/index-work');

test('知识库写入与入队一起回滚，空闲或重置中不启动任务', async () => {
  const db = database();
  await assert.rejects(db.runTransaction(async tx => { await work.enqueue(tx); throw Error('rollback'); }));
  const unexpected = () => assert.fail('unexpected work');
  await work.run(db, unexpected);
  assert.deepEqual(db.rows('teamSecurity'), []);
  await db.runTransaction(work.enqueue);
  db.put('teamSecurity', 'business-reset', { token: 'test' });
  await work.run(db, unexpected, true);
});

test('并发唤起只运行一次，处理中发布的新版本继续排队', async () => {
  const db = database();
  await db.runTransaction(work.enqueue);
  let release, started;
  const running = new Promise(resolve => { started = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  const first = work.run(db, async () => { started(); await held; return { nextAt: null }; });
  await running;
  await db.runTransaction(work.enqueue);
  await work.run(db, () => assert.fail('duplicate worker'));
  release();
  await first;
  assert.equal(db.rows('teamSecurity')[0].nextAt, 0);
  await work.run(db, async () => ({ nextAt: null }));
  assert.deepEqual(db.rows('teamSecurity'), []);
});

test('失败退避、到期续做、每小时补漏及租约回收', async () => {
  const db = database();
  let clock = 100;
  const run = (fn, sweep = false) => work.run(db, fn, sweep, () => clock);
  await assert.rejects(run(() => { throw Error('index failed'); }, true));
  let row = db.rows('teamSecurity')[0];
  assert.ok(row.nextAt > clock);
  await run(() => assert.fail('retry too early'));
  clock = row.nextAt;
  await run(async () => ({ nextAt: clock + 180000 }));
  row = db.rows('teamSecurity')[0];
  db.put('teamSecurity', row._id, { ...row, lease: 'lost', until: row.nextAt + 100 });
  clock = row.nextAt;
  await run(() => assert.fail('lease still held'));
  clock += 101;
  await run(async () => ({ nextAt: null }));
  assert.deepEqual(db.rows('teamSecurity'), []);
});

test('周报任务只处理发布和催交，并重新安排下次唤醒', async () => {
  const db = database(), calls = [];
  const cloud = { init() {}, database: () => db, getWXContext: () => ({}) };
  const entry = {};
  require('node:vm').runInNewContext(require('node:fs').readFileSync(require.resolve('../cloudfunctions/weeklyPublish/index'), 'utf8'), {
    exports: entry, console, require: name => ({ 'wx-server-sdk': cloud, './access': {},
      './message-event':require('../cloudfunctions/weeklyPublish/message-event'),
      './publisher': () => async () => ({ok: true}), './reminders': () => async () => 2,
      './schedule-wake': async (_, lane) => calls.push(lane) })[name]
  });
  const tick = () => entry.main({ Type: 'Timer', TriggerName: 'imc-due-123' });
  assert.equal((await tick()).reminded, 2);
  db.put('teamSecurity', 'business-reset', {token: 'test'});
  assert.equal((await tick()).code, 'RESET_ACTIVE');
  assert.deepEqual(calls, ['report','report']);
});
