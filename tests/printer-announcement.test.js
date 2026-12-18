const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('./helpers/memory-db');
const access = require('../cloudfunctions/mobileUpload/access');
const {service} = require('../cloudfunctions/mobileUpload/service');
const bridge = require('../cloudfunctions/mobileUpload/printer');
const print = require('../miniprogram/services/printer');
const scenes = require('../miniprogram/practice/scenes');
const notice = require('../miniprogram/services/update-notice');

test('打印状态区分设备故障、队列和耗材',()=>{
  assert.equal(print.describe({state:'idle',ready:true,paper:true,accepting:true}).label,'空闲');
  assert.equal(print.describe({state:'processing'}).label,'忙碌');
  assert.match(print.describe({state:'stopped',reasons:['media-jam-error']}).detail,/卡纸/);
  assert.equal(print.describe({state:'offline'}).label,'离线');
});
test('打印限在组成员，禁止网页直接调用、越权读取，重置后旧任务失效',async t=>{
  const database=db({teamMembers:{alice:{teamId:'IMC',status:'active'},bob:{teamId:'IMC',status:'active'},pending:{teamId:'IMC',status:'pending'}}});
  const mock=t.mock.method(bridge,'printer',async owner=>owner);
  const app=service(database,access,{});
  const status={action:'printer',op:'status'};
  await assert.rejects(app.run('pending',status));
  await assert.rejects(app.run(null,status,true));
  await assert.rejects(app.run('bob',{action:'printChunk',id:'a'.repeat(64),index:0,offset:0}));
  assert.equal(mock.mock.callCount(),0);
  const a=await app.run('alice',status);
  assert.notEqual(a,await app.run('bob',{...status,owner:'alice'}));
  database.put('teamSync','IMC',{businessGeneration:'next'});
  assert.notEqual(a,await app.run('alice',status));
  database.put('teamSecurity','business-reset',{});
  await assert.rejects(app.run('alice',status));
});
test('本地文件按偏移上传，导览只用模拟数据，不触达打印服务',async()=>{
  const calls=[];
  global.wx={
    getFileSystemManager:()=>({readFile:({position,length,success})=>success({data:position+':'+length})}),
    cloud:{callFunction:async({data})=>{
      calls.push(data.op);
      if(data.op==='start') return {result:{ok:true,job:'temporary'}};
      if(data.op==='chunk') return {result:{ok:true,offset:data.bytes.split(':').map(Number).reduce((a,b)=>a+b)}};
      if(data.op==='prepare') return {result:{ok:true,pages:3}};
      throw Error('unexpected action');
    }},showToast(){}
  };
  try {
    const progress=[];
    const result=await print.upload({name:'demo.pdf',size:300000,path:'sample'},p=>progress.push(p),()=>true);
    assert.equal(result.pages,3);
    assert.deepEqual(progress,[87,100]);
    const view={data:{},setData(v){Object.assign(this.data,v);}};
    scenes.mount(view,'pages/print/index','print',false);
    assert.equal(view.data.practiceFocus,'choosePrint');
    scenes.interact(view,'choosePrint');
    assert.equal(view.data.practiceFocus,'enlarge');
    scenes.interact(view,'enlarge');
    assert.equal(view.data.practiceFocus,'closePreview');
    scenes.interact(view,'changePage',{currentTarget:{dataset:{delta:1}}});
    assert.equal(view.data.previewPage,2);
    scenes.interact(view,'closePreview');
    assert.equal(view.data.practiceFocus,'confirmPrint');
    scenes.interact(view,'confirmPrint');
    assert.equal(view.data.file,null);
    assert.deepEqual(calls,['start','chunk','chunk','prepare']);
  } finally { delete global.wx; }
});
test('前台检查去重，未确认不消耗更新，连续公告依次确认',async()=>{
  const queue=[{id:'1',title:'更新一',body:'正文'},{id:'2',title:'更新二',body:'正文'}];
  const app={noticeVisit:{}}, membership={current:()=>({approved:true})};
  let count=0;
  const api={pendingUpdate:async()=>({update:queue[0]}),acknowledgeUpdate:async id=>assert.equal(queue.shift().id,id)};
  global.wx={showModal:async()=>({confirm:++count>1})};
  try {
    await Promise.all([notice.check(app,membership,api),notice.check(app,membership,api)]);
    assert.equal(count,1);
    assert.equal(queue.length,2);
    app.noticeVisit={};
    await notice.check(app,membership,api);
    assert.equal(queue.length,0);
    assert.equal(count,3);
  } finally {delete global.wx;}
});

test('长更新可以查看全文，跳转到同一条公告详情再确认',async()=>{
  const app={noticeVisit:{}}, id='ann_'+'2'.repeat(32);
  const events=[];
  global.wx={
    showModal:async options=>{ assert.equal(options.confirmText,'查看全文'); assert.ok(options.content.length<270); return {confirm:true}; },
    navigateTo:async({url})=>events.push(url)
  };
  try {
    await notice.check(app,{current:()=>({approved:true})},{
      pendingUpdate:async()=>({update:{id,title:'长公告',body:'文'.repeat(600)}}),
      acknowledgeUpdate:async key=>events.push(key)
    });
    assert.deepEqual(events,['/pages/module/index?id=announcements&announcement='+id,id]);
  } finally {delete global.wx;}
});
