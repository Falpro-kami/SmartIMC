const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const access = require('../cloudfunctions/memberAccess/access');
const { stepsFor } = require('../miniprogram/utils/quick-guide');
const { available, routeMatches } = require('../miniprogram/utils/quick-guide');
const database = require('./helpers/memory-db');
const member = (roles = [], status = 'active') => ({ teamId: 'IMC', status, roles });

test('导览使用业务实际权限，多角色合并，未入组或停用无导览', () => {
  const steps = (...roles) => stepsFor(access.present(member(roles)));
  const base = steps();
  const ids = list => list.map(s => s.id);
  assert.deepEqual(ids(steps('culture_sports_commissioner')), ids(base));
  assert.deepEqual(access.permissions(member(['weekly_admin', 'culture_sports_commissioner'])), access.permissions(member(['weekly_admin'])));
  for (const id of ['report','expense','leave','library','drive','chat','device']) assert.ok(ids(base).includes(id));
  assert.ok(ids(steps('leader')).includes('approve'));
  assert.doesNotMatch(steps('leader','weekly_admin').find(s=>s.id==='contact').text,/年级/);
  assert.match(base.find(s=>s.id==='contact').text,/年级/);
  assert.ok(ids(steps('weekly_admin')).includes('report-publish'));
  assert.ok(steps('five_s_admin').some(s => s.target === 'lab-equipment'));
  const combined = ids(steps('academic_admin','finance_admin','super_admin'));
  for (const id of ['share-review','verify','members','backup','report-publish']) assert.ok(combined.includes(id));
  assert.equal(new Set(combined).size, combined.length);
  assert.ok(!ids(steps('super_admin')).includes('verify'));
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
  const change = (revision, roles = []) => entry.main({action:'set',id:target,status:'active',roles,revision});
  assert.equal((await change(0)).ok, true);
  await entry.main({action:'finishGuide',id:target});
  ctx.OPENID = 'guide-new';
  assert.equal((await get()).guidePending, true);
  assert.equal((await entry.main({action:'finishGuide'})).ok, true);
  ctx.OPENID = 'guide-admin';
  assert.equal((await change(1, ['culture_sports_commissioner'])).ok, true);
  ctx.OPENID = 'guide-new';
  const updated = await get();
  assert.equal(updated.guidePending, false);
  assert.deepEqual(updated.member.roleLabels, ['文体委员']);
  assert.deepEqual(updated.member.permissions, access.permissions(member()));
  assert.equal((await change(2, ['super_admin'])).code, 'FORBIDDEN');
});

test('跨页聚焦、返回、完成、重看及跳过复用同一导览', async () => {
  let definition, page, switched, moduleNav, stack, backDelta;
  const saved = new Map(), marked = [];
  const result = { member:access.present(member()), accountCode:'guide-user', guidePending:true };
  const wx = {
    getStorageSync: k => saved.get(k), setStorageSync: (k,v) => saved.set(k,v),
    switchTab: args => { switched = args.url; args.complete(); }, showToast() {},
    navigateTo: args => { moduleNav = args; args.complete(); },
    navigateBack: args => { backDelta = args.delta; args.complete(); },
    getWindowInfo: () => ({windowWidth:390,windowHeight:780}),
    createSelectorQuery() {
      return { in() {return this;}, select() {return this;}, boundingClientRect() {return this;},
        selectViewport() {return this;}, scrollOffset() {return this;},
        exec(cb) {cb([{left:20,top:250,width:100,height:50,bottom:300},{bottom:160},{scrollTop:0}]);} };
    }
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/components/quick-guide/index'),'utf8'), {
    wx, Component: value => { definition = value; }, getCurrentPages: () => stack || [page], clearTimeout, setTimeout,
    require: n => n.endsWith('/access') ? { get: async () => result, finishGuide:async id => marked.push(id) } : n.endsWith('/callout') ? require('../miniprogram/practice/callout') : {stepsFor}
  });
  const mount = async tab => {
    stack = null;
    page = { route:'pages/'+tab+'/index', selectComponent: () => ({createSelectorQuery: () => wx.createSelectorQuery()}) };
    const view = { ...definition.methods, data:{...definition.data,active:true,tab}, _ready:true,
      setData(patch,done) {Object.assign(this.data,patch); if (done) done();} };
    await view.refresh(); return view;
  };
  let view = await mount('index');
  assert.equal(view.data.step.target, 'messages');
  assert.ok(view.data.ring);
  view.finish(); assert.deepEqual(marked,[]);
  view.move('previous'); assert.equal(view.data.step.id,'inbox');
  view.enter(); assert.equal(moduleNav.url,'/pages/messages/index?practice=inbox');
  await view.refresh(); assert.equal(view.data.step.id,'inbox');
  view.move('next');
  await view.refresh(); assert.equal(view.data.step.id,'notice');
  view.move('next'); assert.equal(view.data.step.id, 'presence');
  let selection, preview;
  const header = {createSelectorQuery: () => wx.createSelectorQuery(), previewPresence: async () => selection,
    setData: patch => {preview = patch.practicePresence;}, clearPresencePreview: () => {preview = '';}};
  page.selectComponent = () => header;
  await view.enter(); assert.equal(view.currentStep().id, 'presence'); assert.equal(preview, undefined);
  selection = '出差'; await view.enter(); assert.equal(preview, '出差'); assert.equal(view.data.presencePreview, '出差');
  view.move('previous'); assert.equal(preview, ''); assert.equal(view.currentStep().id, 'notice');
  const remaining = stepsFor(result.member).slice(1,-1);
  for (const [i,step] of remaining.entries()) {
    if (view.data.tab !== step.tab) {
      assert.equal(switched,'/pages/'+step.tab+'/index');
      view=await mount(step.tab);
    }
    assert.equal(view.data.step.id,step.id);
    view.move('next'); assert.deepEqual(marked,[],'skipping block '+i);
  }
  view.move('next'); view.move('previous'); assert.equal(view.data.step.id,'finish');
  assert.match(view.data.step.text,/使用导览/);
  view.finish(); assert.equal(view.data.step,null);
  assert.deepEqual(marked,['guide-user']);
  result.guidePending = false;
  view = await mount('profile'); assert.equal(view.data.step,null);
  await view.refresh(true); assert.equal(switched,'/pages/index/index');
  view = await mount('index'); assert.equal(view.data.number,1);
  view.move('next'); assert.equal(view.data.step.id,'notice');
  view.move('end'); assert.equal(switched,'/pages/profile/index');
  view = await mount('profile'); assert.equal(view.data.step.id,'finish');
  view.move('end'); assert.equal(view.data.step.id,'finish');
  assert.deepEqual(marked,['guide-user']);
  await view.refresh(true);
  view = await mount('index');
  const tab = page;
  tab.selectComponent = id => id === '#quick-guide' ? view : null;
  page = {route:'pages/module/index'};
  stack = [tab, {route:'pages/messages/index'}, page];
  global.getCurrentPages = () => stack || [page];
  try {
    const navigation = require('../miniprogram/utils/guide-navigation');
    navigation.controller().move('next', 'report'); // Nested report belongs to inbox.
    assert.equal(view.currentStep().id, 'inbox');
    navigation.controller().move('next');
    assert.equal(backDelta,2);
    assert.equal(view.currentStep().id, 'notice');
    navigation.controller().move('previous');
    assert.equal(view.currentStep().id, 'inbox');
    navigation.controller().move('end');
    assert.equal(switched,'/pages/profile/index');
    view = await mount('profile');
    assert.equal(view.data.step.id,'finish');
    assert.deepEqual(marked,['guide-user']);
  } finally { delete global.getCurrentPages; }
});

test('导览深链只加载样例，普通业务入口继续走原有加载流程', async () => {
  const state={approved:true};
  const wrap=require('../miniprogram/utils/member-page');
  const service={current:()=>state,ensure:async()=>state,subscribe:fn=>{fn(state);return ()=>{};}};
  for (const practice of ['report',undefined]) {
    let calls=0;
    const p={...wrap({onLoad(){calls++;},onShow(){calls++;},onHide(){calls++;},onUnload(){calls++;}},service),
      route:'pages/module/index',setData(data){Object.assign(this.data,data);}};
    p.onLoad({id:'weekly',practice}); await p.onShow(); p.onHide(); p.onUnload();
    assert.equal(calls,practice ? 0 : 4);
  }
});
