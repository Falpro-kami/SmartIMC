const test = require('node:test');
const assert = require('node:assert/strict');
const monitor = require('../miniprogram/services/printer-monitor');
const print = require('../miniprogram/services/printer');
const ready = {state:'idle', ready:true, toner:90, count:0, paper:true, accepting:true};
const settle = () => new Promise(resolve => setImmediate(resolve));
function harness(t, read) {
  t.mock.timers.enable({apis:['setTimeout']});
  const events = {};
  const app = {
    onAppHide:fn=>{ events.hide = fn; }, onAppShow:fn=>{ events.show = fn; },
    offAppHide:fn=>{ assert.equal(events.hide,fn);delete events.hide; },
    offAppShow:fn=>{ assert.equal(events.show,fn);delete events.show; }
  };
  const view = {data:{},writes:0,setData(patch){this.writes++;Object.assign(this.data,patch);}};
  const call=t.mock.fn(read);
  const instance=monitor(view,{call,describe:print.describe},app);
  return {events,view,instance,calls:()=>call.mock.callCount(),tick:async n=>{t.mock.timers.tick(n);await settle();}};
}
test('空闲状态相同不重绘，忙时加快检查，离开页面或小程序退后台停止轮询',async t=>{
  let device=ready;
  const {events,view,instance,calls,tick}=harness(t,async op=>{assert.equal(op,'status');return {device};});
  await instance.show();
  await tick(44999);
  assert.equal(calls(),1);
  await tick(1);
  assert.equal(calls(),2);
  assert.equal(view.writes,1);
  device={...ready,ready:false,state:'processing',count:2};
  await tick(45000);
  assert.equal(view.data.device.label,'忙碌');
  await tick(12000);
  assert.equal(calls(),4);
  assert.equal(view.writes,2);
  events.hide();
  await tick(120000);
  instance.refresh();
  assert.equal(calls(),4);
  events.show();
  await settle();
  assert.equal(calls(),5);
  instance.hide();
  events.hide(); events.show();
  await tick(120000);
  assert.equal(calls(),5);
  await instance.show();
  assert.equal(calls(),6);
  instance.destroy();
  await tick(120000);
  assert.deepEqual(events,{});
  assert.equal(calls(),6);
});
test('轮询不重叠，离开后的响应丢弃，快速返回只补查一次',async t=>{
  const pending=[];
  const {view,instance,calls,tick}=harness(t,()=>new Promise(done=>pending.push(done)));
  instance.show();
  instance.refresh();
  instance.hide();
  instance.show();
  assert.equal(calls(),1);
  pending.shift()({device:ready});
  await settle();
  assert.equal(calls(),2);
  assert.equal(view.writes,0);
  instance.hide();
  pending.shift()({device:ready});
  await tick(150000);
  assert.equal(calls(),2);
  assert.equal(view.writes,0);
  instance.destroy();
});
test('短暂传输失败保留卡片，连续失败提示断线，设备实际离线立即显示',async t=>{
  const readings=[ready,null,null,ready,{state:'offline',ready:false}];
  const {view,instance,tick}=harness(t,async()=>{
    const device=readings.shift();
    if(!device)throw Error('network');
    return {device};
  });
  await instance.show();
  await tick(45000);
  assert.equal(view.writes,1);
  await tick(5000);
  assert.equal(view.data.device.label,'未连接');
  await tick(30000);
  assert.equal(view.data.device.ready,true);
  await instance.refresh();
  assert.equal(view.data.device.label,'离线');
  instance.destroy();
});
function page(){
  let definition;
  const previous=global.Page;
  global.Page=d=>{definition=d;};
  try{
    const file=require.resolve('../miniprogram/pages/print/index');
    delete require.cache[file];require(file);
    return {...definition,data:{...definition.data,pages:7},_job:'temporary',_visible:true,
      setData(change){Object.assign(this.data,change);}};
  } finally {global.Page=previous;}
}
test('预览翻页忽略迟到的旧图，最多缓存三页，移除文件不再显示旧图',async t=>{
  const view=page();
  view.dropPreview();
  let delayed;
  const calls=t.mock.method(print,'call',async(op,{page,job})=>{
    assert.equal(job,'temporary');
    if(op==='cancel')return {};
    assert.equal(op,'preview');
    if(page===1)await new Promise(resolve=>{delayed=resolve;});
    return {page,image:'demo'+page};
  });
  const first=view.loadPreview(1);
  await view.loadPreview(2);
  delayed();await first;
  assert.match(view.data.previewSrc,/demo2$/);
  view.enlarge();
  assert.equal(view.data.enlarged,true);
  view.closePreview();
  await view.loadPreview(2);
  assert.equal(calls.mock.callCount(),2);
  for(const n of [3,4,5])await view.loadPreview(n);
  assert.equal(view._images.size,3);
  const last=view.loadPreview(1);
  view.clearFile();
  delayed();await last;
  assert.equal(view.data.previewSrc,'');
  assert.equal(view._images.size,0);
  assert.equal(view.data.pages,0);
});
test('云端只允许有效任务编号与整数页码，浏览器不能直接访问预览',async t=>{
  const {printer}=require('../cloudfunctions/mobileUpload/printer');
  const saved=process.env.SPARK_PRINT_KEY;
  process.env.SPARK_PRINT_KEY='0'.repeat(64);
  t.after(()=>{if(saved===undefined)delete process.env.SPARK_PRINT_KEY;else process.env.SPARK_PRINT_KEY=saved;});
  for(const page of [0,-1,0.2,'3',201,null]) {
    await assert.rejects(printer('alice',{op:'preview',page,job:'1'.repeat(32)}),/页码/);
  }
  await assert.rejects(printer('alice',{op:'preview',page:1,job:'../'}),/打印设置/);
  const service=require('../cloudfunctions/mobileUpload/service').service(require('./helpers/memory-db')(),{},{});
  await assert.rejects(service.run(null,{action:'printer',op:'preview',page:1,job:'1'.repeat(32)},true));
});
