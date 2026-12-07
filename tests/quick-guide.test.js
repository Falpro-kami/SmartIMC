const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const access = require('../cloudfunctions/memberAccess/access');
const { stepsFor } = require('../miniprogram/utils/quick-guide');
const database = require('./helpers/memory-db');
const member = (roles = [], status = 'active') => ({ teamId: 'IMC', status, roles });

test('导览使用业务实际权限，多角色合并，未入组或停用无导览', () => {
  const steps = (...roles) => stepsFor(access.present(member(roles)));
  const base = steps();
  assert.deepEqual(base.map(s => s.target), ['messages','weekly','approvals','knowledge','profile','replay']);
  assert.match(steps('leader')[2].text, /请假/);
  assert.match(steps('weekly_admin')[1].text, /循环计划/);
  assert.ok(steps('five_s_admin').some(s => s.target === 'lab-equipment'));
  assert.deepEqual(steps('academic_admin','finance_admin','super_admin').map(s => s.target),
    ['messages','weekly','approvals','finance','weekly-sharing','knowledge','profile','members','replay']);
  assert.ok(!steps('super_admin').some(s => s.target === 'finance'));
  for (const status of ['pending','disabled','removed']) assert.deepEqual(stepsFor(access.present(member([],status))), []);
});

test('真实成员接口在入组审批后开启导览，仅本人能标记完成，权限变动不重复开启', async () => {
  const filename = require.resolve('../cloudfunctions/memberAccess/index');
  const load = createRequire(filename);
  const ctx = { APPID: access.APP_ID, OPENID: 'guide-admin' };
  const admin = access.identity(ctx), target = access.identity({ ...ctx, OPENID: 'guide-new' });
  const db = database({ teamSync: { IMC: {} }, teamMembers: { [admin]: member(['super_admin']), [target]: member([], 'pending') },
    teamSecurity: { IMC: { superAdminIds: [admin] }, 'message-mail-service': {key:'test-key'} } });
  const cloud = { init() {}, database: () => db, getWXContext: () => ctx, callFunction: async () => ({result:{ok:true}}) };
  const entry = {};
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports: entry, require: n => n === 'wx-server-sdk' ? cloud : load(n), console });
  const get = () => entry.main({action:'get'});
  assert.equal((await get()).guidePending, false);
  ctx.OPENID = 'guide-new';
  assert.equal((await entry.main({action:'finishGuide'})).code, 'MEMBERSHIP_REQUIRED');
  ctx.OPENID = 'guide-admin';
  const change = revision => entry.main({action:'set',id:target,status:'active',roles:[],revision});
  assert.equal((await change(0)).ok, true);
  await entry.main({action:'finishGuide',id:target});
  ctx.OPENID = 'guide-new';
  assert.equal((await get()).guidePending, true);
  assert.equal((await entry.main({action:'finishGuide'})).ok, true);
  ctx.OPENID = 'guide-admin';
  assert.equal((await change(1)).ok, true);
  ctx.OPENID = 'guide-new';
  assert.equal((await get()).guidePending, false);
});

test('跨页聚焦、返回、完成、重看及跳过复用同一导览', async () => {
  let definition, page, switched;
  const saved = new Map(), marked = [];
  const result = { member:access.present(member()), accountCode:'guide-user', guidePending:true };
  const wx = {
    getStorageSync: k => saved.get(k), setStorageSync: (k,v) => saved.set(k,v),
    switchTab: args => { switched = args.url; args.complete(); }, showToast() {},
    getWindowInfo: () => ({windowWidth:390,windowHeight:780}),
    createSelectorQuery() {
      return { in() {return this;}, select() {return this;}, boundingClientRect() {return this;},
        selectViewport() {return this;}, scrollOffset() {return this;},
        exec(cb) {cb([{left:20,top:250,width:100,height:50,bottom:300},{bottom:160},{scrollTop:0}]);} };
    }
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/components/quick-guide/index'),'utf8'), {
    wx, Component: value => { definition = value; }, getCurrentPages: () => [page], clearTimeout, setTimeout,
    require: n => n.endsWith('/access') ? { get: async () => result, finishGuide:async id => marked.push(id) } : {stepsFor}
  });
  const mount = async tab => {
    page = { route:'pages/'+tab+'/index', selectComponent: () => ({createSelectorQuery: () => wx.createSelectorQuery()}) };
    const view = { ...definition.methods, data:{...definition.data,active:true,tab}, _ready:true,
      setData(patch,done) {Object.assign(this.data,patch); if (done) done();} };
    await view.refresh(); return view;
  };
  let view = await mount('index');
  assert.equal(view.data.step.target, 'messages');
  assert.ok(view.data.ring);
  view.next(); assert.equal(switched,'/pages/workbench/index');
  view = await mount('workbench');
  assert.equal(view.data.step.target,'weekly');
  view.next(); view.back(); assert.equal(view.data.step.target,'weekly');
  view.next(); view.next(); view.next();
  view = await mount('profile'); view.next();
  assert.match(view.data.step.text,/使用导览/);
  view.next(); assert.equal(view.data.step,null);
  assert.deepEqual(marked,['guide-user']);
  result.guidePending = false;
  view = await mount('profile'); assert.equal(view.data.step,null);
  await view.refresh(true); assert.equal(switched,'/pages/index/index');
  view = await mount('index'); assert.equal(view.data.number,1);
  view.skip(); assert.equal(view.data.step,null);
});
