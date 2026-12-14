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
  },setInterval,clearInterval,clearTimeout});
  return {...definition,_memberActive:true,data:{...definition.data},setData(p){Object.assign(this.data,p);}};
}
test('模拟器优先使用磁盘保存，即便模拟设备标识是 iOS', async()=>{
  const calls=[];
  const p=page({getDeviceInfo:()=>({platform:'ios'}),getSystemInfoSync:()=>({platform:'devtools'}),saveFileToDisk(){},showToast(){}},
    {localDownload:async()=>({path:'/saved/archive.rar',saved:true}),api:async name=>calls.push(name),fs:async name=>calls.push(name)});
  await p.openFile(file.id,true,file,'entry');
  assert.deepEqual(calls,['saveFileToDisk']);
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
  p._uploadBatch={files:[file],drive:true,publishImmediately:true,index:0,transfer:{}};
  p.setData=patch=>{Object.assign(p.data,patch);if(patch.transferProgress)views.push(patch.transferProgress.phase);};
  await p.runUploads();
  assert.deepEqual(views,['准备上传','正在上传','正在校验文件','正在加入云盘','上传完成']);
  assert.equal(p.data.transferProgress.percent,100);
});

test('编辑云盘移除原附件后重试上传大压缩包，只在保存时更新原条目', async () => {
  const actions = [];
  const next = { ...file, id: 'replacement', name: '实验数据.7z', size: 150 * 1024 * 1024 };
  const p = page({showToast(){},navigateBack(){}}, {
    async selectFiles(count, drive) { assert.equal(drive, true); return [next]; },
    async upload(input, drive, state) {
      assert.equal(drive, true);
      if (!state.prepared) { state.prepared = true; throw Error('offline'); }
      return input;
    },
    fileView: item => item,
    async call(action, data) { actions.push({action, data}); return {}; }
  });
  p.setData = patch => {
    for (const [key, value] of Object.entries(patch)) {
      if (key === 'form.files') p.data.form.files = value;
      else p.data[key] = value;
    }
  };
  p.data.entry = {id:'entry', category:'团队云盘', revision:3};
  p.data.form = {...p.data.entry,title:'实验记录',summary:'实验记录',files:[file]};
  p.removeFile({currentTarget:{dataset:{id:file.id}}});
  await p.save();
  assert.match(p.data.error, /替换文件/);
  await p.addFiles();
  assert.match(p.data.uploadError, /offline/);
  await p.retryUpload();
  assert.equal(p.data.form.files[0].id, next.id);
  assert.equal(actions.length, 0);
  await p.save();
  assert.equal(actions.length, 1);
  assert.equal(actions[0].action, 'save');
  assert.equal(actions[0].data.id, 'entry');
  assert.equal(actions[0].data.revision, 3);
  assert.equal(actions[0].data.fileIds.join(), next.id);
});

test('云盘直连下载报告实际字节，微信拦截直连时改走逐块下载', async t => {
  const service = require('../miniprogram/services/knowledge');
  const original = global.wx;
  t.after(() => { global.wx = original; });
  for (const blocked of [false,true]) {
    const calls = [], received = [], chunks = [];
    global.wx = {
      env:{USER_DATA_PATH:'/cache'}, base64ToArrayBuffer:s=>Uint8Array.from(Buffer.from(s,'base64')).buffer,
      cloud:{callFunction:async ({data})=>{
        calls.push([data.offset, !!data.chunk]);
        if (!data.chunk) return {result:{ok:true, url:'https://example.invalid/signed', total:4}};
        const bytes = data.offset ? 'cd' : 'ab';
        return {result:{ok:true,total:4,nextOffset:data.offset+2,data:Buffer.from(bytes).toString('base64')}};
      }},
      downloadFile(options) {
        return {onProgressUpdate(handler) {
          if (blocked) return options.fail({errMsg:'url not in domain list'});
          handler({totalBytesWritten:2}); options.success({statusCode:200,tempFilePath:'/tmp/archive'});
        }};
      },
      getFileSystemManager:()=>({stat:o=>o.success({stats:{size:4}}),writeFile:o=>o.success({}),
        appendFile:o=>{chunks.push(Buffer.from(o.data).toString());o.success({});}})
    };
    const path = await service.download('entry',{...file,size:4,ext:'rar'}, {update:(phase,n)=>received.push([phase,n])});
    if (blocked) {
      assert.match(path,/\.rar$/);
      assert.deepEqual(calls,[[0,false],[0,true],[2,true]]);
      assert.equal(chunks.join(''),'abcd');
      assert.deepEqual(received.slice(-2),[['分块下载中',2],['分块下载中',4]]);
    } else {
      assert.equal(path,'/tmp/archive');
      assert.deepEqual(calls,[[0,false]]);
      assert.ok(received.some(([phase,n])=>phase==='正在下载' && n===2));
    }
  }
});

test('下载完后原生保存要求重新点击，可复用已下载文件', async()=>{
  let saves=0, downloads=0, cleaned=0;
  const p=page({getDeviceInfo:()=>({platform:'windows'}),saveFileToDisk(){},showToast(){}},
    {localDownload:async()=>{downloads++;return {path:'/saved/file',saved:true};},api:async()=>{
      if (++saves===1) throw Error('requires user gesture');
    },fs:async()=>{cleaned++;}});
  await p.openFile(file.id,true,file,'entry');
  assert.equal(p.data.saveLabel,'保存到电脑');
  assert.equal(cleaned,0);
  await p.saveDownloaded();
  assert.equal(downloads,1);
  assert.equal(cleaned,0);
  assert.equal(p.data.saveLabel,'');
});

test('关闭页面并重新加载服务后，附件和云盘使用落盘副本，撤权后拒绝打开', async t => {
  const tmp = require('node:os').tmpdir(), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(tmp,'imc-knowledge-cache-'));
  const original = global.wx;
  t.after(() => { global.wx = original; fs.rmSync(dir,{recursive:true,force:true}); });
  const api = fn => options => {
    try { options.success(fn(options)); } catch (error) { options.fail(error); }
  };
  const system = {
    stat:api(o=>({stats:fs.statSync(o.path)})),
    writeFile:api(o=>fs.writeFileSync(o.filePath,o.data)),
    appendFile:api(o=>fs.appendFileSync(o.filePath,Buffer.from(o.data))),
    rename:api(o=>fs.renameSync(o.oldPath,o.newPath)),
    saveFile:api(o=>fs.renameSync(o.tempFilePath,o.filePath)),
    unlink:api(o=>fs.unlinkSync(o.filePath)),
    readdir:api(o=>({files:fs.readdirSync(o.dirPath)}))
  };
  const memberId = 'user_'+'c'.repeat(32);
  let bytes = 0, allowed = true, version = 'a'.repeat(32), drive;
  global.wx = { env:{USER_DATA_PATH:dir}, getFileSystemManager:()=>system,
    base64ToArrayBuffer:()=>Uint8Array.of(97,98,99).buffer,
    cloud:{callFunction:async ({data})=>{
      if (!allowed) return {result:{ok:false,code:'ACCESS_DENIED',message:'已离组'}};
      if (data.localCopy) return {result:{ok:true,memberId,total:3,version}};
      if (drive) return {result:{ok:true,url:'https://example.invalid/item',total:3}};
      bytes += 3;
      return {result:{ok:true,total:3,nextOffset:3,data:'YWJj'}};
    }},
    downloadFile(options) {
      // The direct transfer returns a temporary path outside USER_DATA_PATH.
      const temp = fs.mkdtempSync(path.join(tmp,'imc-download-'));
      t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
      const name = path.join(temp,'wx-temp');
      fs.writeFileSync(name,'abc'); bytes+=3;
      options.success({statusCode:200,tempFilePath:name});
      return {};
    }
  };
  const modulePath = require.resolve('../miniprogram/services/knowledge');
  const fresh = () => { delete require.cache[modulePath]; return require(modulePath); };
  for (drive of [false,true]) {
    allowed = true;
    const item = {id:'kf_'+(drive?'1':'2').repeat(32),size:3,ext:drive?'rar':'txt',drive};
    const get = () => fresh().localDownload('entry',item,{active:()=>true});
    const before = bytes;
    const copy = await get();
    assert.equal(copy.saved,true);
    assert.equal(fs.readFileSync(copy.path,'utf8'),'abc');
    assert.equal((await get()).path,copy.path);
    assert.equal(bytes,before+3);
    allowed=false;
    await assert.rejects(get(),{code:'ACCESS_DENIED'});
    allowed=true;
    fs.truncateSync(copy.path,1);
    await get();
    assert.equal(bytes,before+6);
    version = version === 'a'.repeat(32) ? 'b'.repeat(32) : 'a'.repeat(32);
    assert.notEqual((await get()).path,copy.path);
    assert.equal(bytes,before+9);
  }
  const cache = require('../miniprogram/services/local-cache');
  assert.equal((await cache.snapshot()).count,4);
  await cache.clear();
  assert.deepEqual(fs.readdirSync(dir),[]);
});

test('手机关闭文档并退出页面后可重新预览，取消转发也能从原云盘行再次导出', async()=>{
  const doc = {...file,ext:'pdf',name:'说明.pdf'}, calls=[];
  const wx={getDeviceInfo:()=>({platform:'ios'}),shareFileMessage(){},showToast(){}};
  let cancel=true;
  const service={localDownload:async()=>({path:'/persistent/doc.pdf',saved:true}),api:async(name,options)=>{
    calls.push([name, options.filePath]);
    if(name==='shareFileMessage' && cancel) {cancel=false;throw Error('cancel');}
  },fs:async()=>assert.fail('关闭页面不应删除已保存的副本')};
  const first=page(wx,service);
  await first.openFile(doc.id,false,doc,'entry');
  first.onHide(); first.onUnload();
  const next=page(wx,service);
  next.data.driveFiles=[{...doc,key:'entry/doc',entryId:'entry'}];
  next.data.localFiles={[doc.id]:true};
  const evt={currentTarget:{dataset:{key:'entry/doc',id:'entry'}}};
  await next.open(evt);
  await next.downloadDriveFile(evt);
  assert.equal(next.data.saveLabel,'发送到聊天');
  await next.saveDownloaded();
  assert.deepEqual(calls.map(row=>row[0]),['openDocument','openDocument','shareFileMessage','shareFileMessage']);
  assert.ok(calls.every(row=>row[1]==='/persistent/doc.pdf'));
});
