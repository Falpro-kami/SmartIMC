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
  for (const id of ['report','expense','leave','library','drive','chat','device']) assert.ok(ids(base).includes(id));
  assert.ok(ids(steps('leader')).includes('approve'));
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
  let definition, page, switched, moduleNav;
  const saved = new Map(), marked = [];
  const result = { member:access.present(member()), accountCode:'guide-user', guidePending:true };
  const wx = {
    getStorageSync: k => saved.get(k), setStorageSync: (k,v) => saved.set(k,v),
    switchTab: args => { switched = args.url; args.complete(); }, showToast() {},
    navigateTo: args => { moduleNav = args; args.complete(); },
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
  view.finish(); assert.deepEqual(marked,[]);
  view.next(); assert.equal(moduleNav.url,'/pages/messages/index?practice=inbox');
  await view.refresh(); assert.equal(view.data.step.id,'inbox');
  moduleNav.events.practiceReturn({id:'inbox',advance:true});
  await view.refresh(); assert.equal(view.data.step.id,'notice');
  const remaining = stepsFor(result.member).slice(1,-1);
  for (const [i,step] of remaining.entries()) {
    if (view.data.tab !== step.tab) {
      assert.equal(switched,'/pages/'+step.tab+'/index');
      view=await mount(step.tab);
    }
    assert.equal(view.data.step.id,step.id);
    view.skip(); assert.deepEqual(marked,[],'skipping block '+i);
  }
  view.skip(); view.back(); assert.equal(view.data.step.id,'finish');
  assert.match(view.data.step.text,/使用导览/);
  view.next(); assert.equal(view.data.step,null);
  assert.deepEqual(marked,['guide-user']);
  result.guidePending = false;
  view = await mount('profile'); assert.equal(view.data.step,null);
  await view.refresh(true); assert.equal(switched,'/pages/index/index');
  view = await mount('index'); assert.equal(view.data.number,1);
  view.skip(); assert.equal(view.data.step.id,'notice');
});

test('每个流程在空业务库也有可操作的样例；权限与真实路由一致', async () => {
  const manager = access.present({...member(['super_admin','finance_admin','academic_admin','leader']), _id:require('../miniprogram/config/sharing').reviewerId});
  const scenarios = available(manager);
  let component;
  vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/components/flow-practice/index'),'utf8'), {
    Component: d => {component=d;}, wx:{setNavigationBarTitle(){}},
    require: name => name.endsWith('/access') ? {get: async () => ({member:manager})} : {available}
  });
  for (const flow of scenarios) {
    const [path,query] = flow.url.slice(1).split('?');
    const options = Object.fromEntries(new URLSearchParams(query));
    assert.equal(routeMatches(flow.id,path,options),true);
    assert.equal(routeMatches(flow.id,'pages/index/index',{}),false);
    const pageWxml = fs.readFileSync(require.resolve('../miniprogram/'+path+'.wxml'),'utf8');
    assert.match(pageWxml,/<flow-practice wx:if=/);
    const v = {...component.methods,data:{flowId:flow.id},setData(p){Object.assign(this.data,p);}};
    await v.load();
    for (const [i,screen] of flow.screens.entries()) {
      assert.equal(v.data.stage,i);
      if (screen.field?.options) {
        assert.equal(v.data.valid,false); v.advance(); assert.equal(v.data.stage,i);
        v.choose({currentTarget:{dataset:{value:screen.field.options.at(-1)}}});
      } else if (screen.field) {
        v.change({detail:{value:' '}}); assert.equal(v.data.valid,false);
        v.change({detail:{value:'演练输入'}});
      }
      assert.ok(Array.isArray(v.data.rows));
      v.advance();
    }
    assert.equal(v.data.receipt,flow.receipt);
    assert.equal(v.data.done,true);
  }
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
