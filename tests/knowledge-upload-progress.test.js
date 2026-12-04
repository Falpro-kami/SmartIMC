const test = require('node:test');
const assert = require('node:assert/strict');
const meter = require('../miniprogram/services/upload-progress');
const copy = require('../cloudfunctions/adminData/drive-copy');
const database = require('./helpers/memory-db');

test('多文件上传按总字节计量，传完后单独显示校验和入库阶段', () => {
  let now=0, view;
  const progress=meter([{name:'a',size:1024},{name:'b',size:3072}], v=>{view=v;},()=>now);
  progress.start(0,false); progress.update('正在上传',0);now=1000;progress.update('正在上传',512);progress.draw();
  assert.equal(view.speed,'512 B/s');assert.equal(view.percent,12);
  now=2000;progress.draw();assert.equal(view.speed,'0 B/s');
  progress.start(1,false);progress.update('正在上传',1536);progress.draw();
  assert.equal(view.percent,62);assert.equal(view.total,'4.0 KB');assert.equal(view.position,'2/2');
  progress.update('正在校验文件',3072);assert.equal(view.percent,100);assert.equal(view.speed,'');
  progress.start(1,true);assert.equal(view.percent,100);
});

test('归档直接复制对象，校验大小，重复确认复用已完成副本', async () => {
  const ownerId='user_'+'1'.repeat(32), fileId='kf_'+'a'.repeat(32);
  const row={ownerId,drive:true,ext:'rar',path:'knowledge-uploads/'+ownerId+'/'+fileId+'.rar',size:51495673};
  const db=database({knowledgeFiles:{[fileId]:row}});
  let copied=0;
  const info={headers:{etag:'"abc"','content-length':String(row.size)}};
  const cos={headObject({Key},cb){if(Key===row.path || copied) cb(null,info);else cb({statusCode:404});},
    sliceCopyFile(options,cb){assert.equal(options.Key,'knowledge-files/'+fileId+'.rar');
      assert.equal(options.Headers['x-cos-meta-fileid'],'metadata');copied++;cb(null,{});} };
  const storage={environment:{lazyInit:async()=>{}},getStorageConfig:()=>({env:'env',bucket:'bucket',region:'region'}),
    getUploadMetadata:async()=>({cosFileId:'metadata'}),getCos:()=>cos};
  await assert.rejects(copy(db,storage,'env',fileId,'user_'+'2'.repeat(32)));
  assert.equal((await copy(db,storage,'env',fileId,ownerId)).ok,true);
  assert.equal((await copy(db,storage,'env',fileId,ownerId)).ok,true);
  assert.equal(copied,1);
});
