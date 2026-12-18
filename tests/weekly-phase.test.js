const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const service = require('../cloudfunctions/weeklyReport/service');
const access = require('../cloudfunctions/weeklyReport/access');
const dbMemory = require('./helpers/memory-db');
const weekly = require('../miniprogram/services/weekly');
const phase = require('../miniprogram/utils/weekly-phase');
const pid = 'wp_'+'a'.repeat(32);
const sample = {teamId:'IMC', startDate:'2026-12-11', endDate:'2026-12-13', deadlineMs:1797004740000,
  missingAtMs:1797177540000, allowLateSubmit:true, allowLateEdit:false, status:'open', revision:1};
const {deadlineMs:late,missingAtMs:end} = sample;
test('第2周按北京时间精确切换，缺交时间优先于自然日，管理状态优先于时间',()=>{
  assert.equal(fs.readFileSync(require.resolve('../cloudfunctions/weeklyReport/weekly-phase'),'utf8'),
    fs.readFileSync(require.resolve('../miniprogram/utils/weekly-phase'),'utf8'));
  for (const [now,expected,label,group] of [
    [Date.parse('2026-12-10T23:59:59+08:00'),'upcoming','未开始','upcoming'],
    [late-1,'open','开放中','current'],[late,'late','晚交中','current'],
    [end-1,'late','晚交中','current'],[end,'expired','已截止','history'],
    [end+86400000,'expired','已截止','history']
  ]) {
    for(const rights of [{},{canManage:true},{isLeader:true,canReadTeam:true}]) {
      const [g]=weekly.listLayout([sample],rights,now);
      assert.equal(g.id,group);
      assert.equal(g.rows[0].phase,expected);
      assert.equal(g.rows[0].periodLabel,label);
    }
  }
  for(const status of ['closed','archived','scheduled','cancelled','deleted'])
    assert.equal(phase({...sample,status},end+1),status);
  assert.equal(phase({...sample,supersededBy:'new'},end+1),'closed');
  assert.equal(phase({...sample,missingAtMs:0},late),'open');
  assert.equal(phase({...sample,missingAtMs:0},late+1),'expired');
  assert.equal(phase({...sample,missingAtMs:end+86400000},end+100000),'late');
  assert.equal(weekly.nextBoundary([{...sample,clockOffsetMs:60000}],late-120000),late-60000);
});
test('云端状态、成员统计及补交权限一致，读取不改记录，补交提醒同日去重',async()=>{
  let now=late-1;
  const member='user_'+'1'.repeat(32),admin='user_'+'2'.repeat(32);
  const db=dbMemory({teamMembers:{
    [member]:{teamId:'IMC',status:'active',roles:[]},
    [admin]:{teamId:'IMC',status:'active',roles:['weekly_admin']}
  },weeklyPeriods:{[pid]:{...sample,roster:[{id:member,name:'示例成员'}]}}, teamSync:{IMC:{}}});
  const report=service(db,{},access,()=>now,{});
  const read=(id,action)=>report.dispatch(id,{action,periodId:pid});
  const original=db.rows('weeklyPeriods');
  for(const [at,state] of [[late-1,'open'],[late,'late'],[end,'expired']]) {
    now=at;
    const card=(await read(member,'list')).periods[0];
    assert.equal(card.phase,state);
    assert.equal(card.phaseAsOfMs,at);
    assert.equal((await read(member,'get')).period.phase,state);
    assert.equal((await read(admin,'team')).period.phase,state);
    assert.equal((await read(admin,'configuration')).period.phase,state);
    assert.equal(card.submissionSummary.missing,state==='expired'?1:0);
    if (at===end) {
      assert.equal(weekly.listEntry(card).label,'补交周报');
      assert.equal(card.canEdit,true);
    }
  }
  assert.deepEqual(db.rows('weeklyPeriods'),original);
  assert.equal(db.rows('teamMessages').length,0);
  await assert.rejects(read(member,'remind'),{businessCode:'FORBIDDEN'});
  assert.equal((await read(admin,'remind')).count,1);
  assert.equal((await read(admin,'remind')).duplicate,true);
  assert.equal(db.rows('teamMessages').length,1);
  assert.equal(db.rows('teamMessages')[0].title,'周报补交提醒');
});
test('页面停留跨越两个时点自动换标，表单未保存时不覆盖输入',t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:late-1000});
  let def;
  const old=global.Component;
  global.Component=value=>{def=value;};
  try { require('../miniprogram/components/weekly-reports/index'); } finally {global.Component=old;}
  const page={...def.methods, _visible:true, _formDirty:true,
    data:{mode:'detail',selected:weekly.periodView(sample),answers:{work:'保留草稿'}},
    setData(patch){Object.assign(this.data,patch);}};
  page.watchBoundaries([sample]);
  t.mock.timers.tick(1300);
  assert.equal(page.data.selected.periodLabel,'晚交中');
  t.mock.timers.tick(end-late);
  assert.equal(page.data.selected.periodLabel,'已截止');
  assert.equal(page.data.selected.remindLabel,'提醒补交');
  assert.equal(page.data.answers.work,'保留草稿');
  page.stopLive();
});
