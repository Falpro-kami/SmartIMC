const test = require('node:test');
const assert = require('node:assert/strict');
const memory = require('./helpers/memory-db');
const {calendar, scheduler, nextTime, reportTime} = require('../cloudfunctions/weeklySharing/schedule');
const base = Date.parse('2026-12-04T17:03:00+08:00'), HOUR = 3600000;
const period = {teamId: 'IMC', startDate: '2026-12-01', status: 'open', deadlineMs: base, missingAtMs: base + 3 * HOUR, publishedMs: base - 24 * HOUR};
test('周报三个提醒窗口及跨年北京时间', () => {
  assert.equal(calendar(Date.parse('2027-01-01T00:00:00+08:00')), '0 0 0 1 1 * 2027');
  assert.equal(reportTime(period, base - 3 * HOUR), base - 2 * HOUR);
  assert.equal(reportTime({...period,autoReminderDone:'due:'+base},base - HOUR), base + 2 * HOUR);
  assert.equal(reportTime(period,base + 3 * HOUR), base + 3 * HOUR);
  assert.equal(reportTime(period,base + 27 * HOUR), Number.MAX_SAFE_INTEGER);
});
test('旧数据直接安排、并发改期、重复请求、失败恢复及取消', async () => {
  const db = memory(), timers = new Set(), ops = [];
  const save = t => db.put('weeklyPeriods','p',{teamId:'IMC',status:'scheduled',publishAtMs:t});
  const first = base+HOUR, changed = base+2*HOUR;
  let inside, fail = false;
  const ctl = {async list(){ return [...timers]; },
    async create(n,name){ if(fail)throw Error('temporary failure');timers.add(name);ops.push('create');if(inside)await inside(); },
    async remove(n,t){timers.delete(t);ops.push('delete');}};
  const refresh = scheduler(db,ctl,()=>base);
  save(first);
  inside = async () => { inside=null; save(changed); assert.equal((await refresh('report')).queued,true); };
  await refresh('report');
  assert.deepEqual([...timers],['imc-due-'+changed]);
  const before=ops.length;await refresh('report');assert.equal(ops.length,before);
  save(first);fail=true;await assert.rejects(refresh('report'));assert.deepEqual([...timers],['imc-due-'+changed]);
  fail=false;await refresh('report');assert.deepEqual([...timers],['imc-due-'+first]);
  db.put('weeklyPeriods','p',{teamId:'IMC',status:'cancelled'});await refresh('report');assert.equal(timers.size,0);
});
test('分享、知识索引重试及重置从各自状态恢复',async()=>{
  const db=memory();db.put('sharingTasks','archived',{teamId:'IMC',nextReminderMs:Number.MAX_SAFE_INTEGER});
  db.put('sharingTasks','task',{teamId:'IMC',nextReminderMs:base});
  db.put('teamSecurity','knowledge-index-work',{nextAt:base,until:base+30000});
  assert.equal(await nextTime(db,'index',base),base+30000);
  assert.equal(await nextTime(db,'sharing',base),base);
  db.put('teamSecurity','business-reset',{readyAt:base+65000,until:0});
  assert.equal(await nextTime(db,'reset',base),base+65000);
  assert.equal(await nextTime(db,'sharing',base),Number.MAX_SAFE_INTEGER);
});

test('到期处理失败时退避，新计划核对保留退避时间，成功后释放', async () => {
  const db = memory(), timers = new Set();
  db.put('sharingTasks', 'due', {teamId:'IMC', nextReminderMs:base});
  const refresh = scheduler(db, {
    list: async () => [...timers], create: async (_, name) => timers.add(name),
    remove: async (_, name) => timers.delete(name)
  }, () => base);
  await refresh('sharing', 'failed');
  await refresh('sharing');
  assert.deepEqual([...timers], ['imc-due-' + (base + 60000)]);
  await refresh('sharing', 'failed');
  assert.deepEqual([...timers], ['imc-due-' + (base + 120000)]);
  db.put('sharingTasks','due',{teamId:'IMC', nextReminderMs:Number.MAX_SAFE_INTEGER});
  await refresh('sharing','done');
  assert.equal(timers.size, 0);
  assert.deepEqual(db.rows('teamSecurity'), []);
});
