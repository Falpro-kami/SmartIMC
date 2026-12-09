const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {createRequire} = require('node:module');
const {demos, demoFlow} = require('../miniprogram/utils/quick-guide');
const wrap = require('../miniprogram/utils/member-page');
const root = path.resolve(__dirname, '../miniprogram');

function loadPage(route, wx, stack) {
  const file = path.join(root, route + '.js');
  let page;
  vm.runInNewContext(fs.readFileSync(file,'utf8'), {
    require:createRequire(file), getCurrentPages:()=>stack, wx, setTimeout, clearTimeout,
    Page:definition => {
      page = {...definition,route,data:structuredClone(definition.data),
        setData(patch) { Object.assign(this.data,patch); }};
    }
  });
  return page;
}

test('申请和待审核页可直接进入演示，姓名与头像草稿不提交、不传入演示', () => {
  const file = path.join(root,'components/membership-gate/index.js');
  for (const phase of ['apply','pending']) {
    let gate, target, privacyOpened = false;
    const wx = {
      getWindowInfo: () => ({}),
      getPrivacySetting: ({success}) => success({privacyContractName:'隐私指引'}),
      openPrivacyContract: () => {privacyOpened = true;},
      navigateTo: ({url,complete}) => {target=url; complete();}
    };
    const service = {subscribe(fn){fn({phase});},load:async()=>({}),submit(){assert.fail('误提交申请');}};
    vm.runInNewContext(fs.readFileSync(file,'utf8'),{wx,require:()=>service,Component(def){
      gate = {...def.methods,...def.lifetimes,data:def.data,setData(patch){Object.assign(this.data,patch);}};
    }});
    gate.attached();
    assert.ok(gate.data.privacyAvailable);
    gate.showPrivacy();
    assert.ok(privacyOpened);
    gate.setData({name:'示例姓名',draftAvatar:'local.png'});
    gate.openDemo();
    assert.equal(target,'/pages/demo/index');
    assert.equal(gate.data.name,'示例姓名');
    assert.equal(gate.data.draftAvatar,'local.png');
    gate.detached();
  }
});

test('访客从目录逐项打开原生页面，跳转详情后可继续或返回，演示不读写真实业务',async t => {
  const previous = {wx:global.wx,getCurrentPages:global.getCurrentPages};
  t.after(()=>Object.assign(global,previous));
  const stack = [{route:'pages/index/index'}];
  global.getCurrentPages = () => stack;
  let target;
  const wx = global.wx = {
    nextTick:fn=>fn(), setNavigationBarTitle(){}, showToast(){}, getStorageSync:()=>true,
    navigateTo:({url})=>{ target=url; },
    navigateBack({delta=1,complete} = {}) {
      for (let i=0;i<delta;i++) {
        const current = stack.pop();
        current.onHide?.();
        current.onUnload?.();
      }
      stack.at(-1).onShow?.();
      complete?.();
    }
  };
  const hub = loadPage('pages/demo/index',wx,stack);
  stack.push(hub);
  hub.onShow();
  async function visit(url) {
    const [route,query] = url.slice(1).split('?');
    const page = loadPage(route,wx,stack);
    stack.push(page);
    page.onLoad(Object.fromEntries(new URLSearchParams(query)));
    await page.onShow();
    assert.equal(page.data.practiceReady,true,url);
    return page;
  }
  assert.equal(demos.length,12);
  hub.choose({currentTarget:{dataset:{id:demos[0].id}}});
  for (const item of demos) {
    assert.ok(fs.existsSync(path.join(root,item.icon)),item.icon);
    const page = await visit(target);
    assert.equal(page.data.practiceFlow,item.id);
    assert.ok(page._practiceInbox || page._rehearsal);
    if (item.id === 'inbox') {
      assert.equal(page.data.visibleMessages.length,3);
      await visit((await page._practiceInbox.openMessage('report')).url);
    }
    if (item.id === 'device') {
      page.openDetail({currentTarget:{dataset:{}}});
      const nested = await visit(target);
      assert.equal(nested.data.record.equipmentNumberLabel,'DEMO-008');
    }
    if (item.id === 'drive') {
      page.uploadDriveFiles();
      const record = page.data.driveFiles[0];
      assert.ok(record.id);
      page.downloadDriveFile();
      assert.equal(page.data.localFiles[record.id],true);
      page.open({currentTarget:{dataset:{id:record.entryId}}});
      page.previewFile();
      assert.equal(page.data.fileTitle,record.name);
    }
    hub.move('next');
  }
  assert.equal(stack.at(-1),hub);
  hub.launch(2);
  await visit(target);
  hub.move('previous');
  assert.equal((await visit(target)).data.practiceFlow,'inbox');
  hub.move('end');
  assert.equal(stack.at(-1),hub);
  hub.exit();
  assert.equal(stack.length,1);
});

test('访客不得通过伪造流程、管理页、业务参数或独立深链激活成员页面',async () => {
  for (const id of ['backup','members','verify','report-publish','approve','contest-manage','share-review','expiry']) {
    assert.equal(demoFlow(id,'pages/module/index',{practice:id,id:'data-backup'}),undefined);
  }
  assert.equal(demoFlow('report','pages/module/index',{practice:'report',id:'data-backup'}),undefined);
  assert.equal(demoFlow('library','pages/knowledge/index',{practice:'drive'}),undefined);
  assert.equal(demoFlow('library','pages/equipment/detail',{practice:'device',nested:'1'}),undefined);
  const state = {approved:false,phase:'apply'};
  const service = {current:()=>state,ensure:async()=>state,subscribe:fn=>{fn(state);return ()=>{};}};
  const page = {...wrap({data:{},onLoad(){assert.fail('unexpected live hook');}},service),
    route:'pages/module/index',setData(patch){Object.assign(this.data,patch);}};
  page.onLoad({id:'weekly',practice:'report',demo:'1'});
  await page.onShow();
  assert.equal(page.data.membershipAllowed,false);
  assert.ok(!page.data.practiceReady);
  page.onUnload();
});
