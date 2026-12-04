const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../miniprogram/pages/knowledge/index'), 'utf8');
const file = {id:'kf_test', name:'机器人手册.rar', size:51495673, drive:true};
function page(wx, service) {
  let definition;
  vm.runInNewContext(source, {wx, Page(x){definition=x;}, require(name){
    if (name.includes('member-page')) return x=>x;
    if (name.includes('upload-progress')) return require('../miniprogram/services/upload-progress');
    return {...service, CATEGORIES:['团队云盘'], EXTENSIONS:[]};
  },setInterval,clearInterval});
  return {...definition,_memberActive:true,data:{...definition.data},setData(p){Object.assign(this.data,p);}};
}
test('模拟器优先使用磁盘保存，即便模拟设备标识是 iOS', async()=>{
  const calls=[];
  const p=page({getDeviceInfo:()=>({platform:'ios'}),getSystemInfoSync:()=>({platform:'devtools'}),saveFileToDisk(){},showToast(){}},
    {download:async()=>'/temp/archive.rar',api:async name=>calls.push(name),fs:async name=>calls.push(name)});
  await p.openFile(file.id,true,file,'entry');
  assert.deepEqual(calls,['saveFileToDisk','unlink']);
});
test('模拟器不支持保存时，确认后获取新授权链接；取消时不写剪贴板', async()=>{
  for(const confirm of [false,true]){
    const calls=[];
    const p=page({getDeviceInfo:()=>({platform:'devtools'}),canIUse:()=>false},{
      api:async name=>{calls.push(name);return {confirm};},
      driveURL:async(id,f)=>{assert.equal(id,'entry');assert.equal(f,file);calls.push('authorize');return 'https://example.invalid/download';}
    });
    await p.openFile(file.id,true,file,'entry');
    assert.deepEqual(calls,confirm?['showModal','authorize','setClipboardData']:['showModal']);
  }
});
test('快速上传也能看到进度卡，入库后保留完成状态',async()=>{
  const views=[];
  const p=page({showToast(){}},{upload:async(f,d,s,update)=>{update('正在上传',123);update('正在校验文件',f.size);return file;},call:async()=>({ok:true})});
  p.load=async()=>{};
  p._uploadBatch={files:[file],drive:true,index:0,transfer:{}};
  p.setData=patch=>{Object.assign(p.data,patch);if(patch.transferProgress)views.push(patch.transferProgress.phase);};
  await p.runUploads();
  assert.deepEqual(views,['准备上传','正在上传','正在校验文件','正在加入云盘','上传完成']);
  assert.equal(p.data.transferProgress.percent,100);
});
