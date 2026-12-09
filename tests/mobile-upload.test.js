const test = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const dbFactory = require('./helpers/memory-db');
const access = require('../cloudfunctions/mobileUpload/access');
const {service,destination} = require('../cloudfunctions/mobileUpload/service');
const uploads = require('../miniprogram/services/uploads');
const owner='user_'+'a'.repeat(32), other='user_'+'b'.repeat(32);
const member={_id:owner,teamId:'IMC',status:'active',roles:[]};
function fixture(){
  const db=dbFactory({teamMembers:{[owner]:member,[other]:{...member,_id:other}},teamSync:{IMC:{}}});
  const copies=[],removed=[];
  let now=Date.now();
  const api=service(db,access,{
    sign:async(id,i)=>'signed/'+id+'/'+i,verify:async()=>true,
    copy:async(id,i,size,path)=>{copies.push(path);return 'cloud://test/'+path;},
    remove:async id=>removed.push(id)
  },()=>now);
  return {db,...api,copies,removed,tick:n=>{now+=n;}};
}
const files=[{name:'报销.pdf',size:200}];
test('手机文件仅可由原账号接收，浏览器不能签第二批、越权转存或读取，超时清理',async()=>{
  const {db,run,tick,clean,removed}=fixture();
  await assert.rejects(run('',{action:'create',count:1}));
  const {id,token}=await run(owner,{action:'create',count:1,extensions:['pdf'],maxBytes:200});
  const web=(action,payload={})=>run(null,{token,nonce:'f'.repeat(32),action,...payload},true);
  assert.equal((await web('info')).count,1);
  for (const bad of [[],[...files,...files],[{name:'x.zip',size:2}],[{name:'../x.pdf',size:2}],[{name:'x.pdf',size:201}]]) {
    await assert.rejects(web('start',{files:bad}));
  }
  await web('start',{files});
  await assert.rejects(web('start',{files,nonce:'e'.repeat(32)}));
  assert.equal((await run(owner,{id,action:'status'})).ready,false);
  await web('finish');
  for (const action of ['status','create','transfer','image','start']) await assert.rejects(web(action,{files}));
  await assert.rejects(run(other,{action:'status',id}));
  assert.deepEqual((await run(owner,{action:'status',id})).files,files);
  db.put('teamSync','IMC',{businessGeneration:'reset'});
  await assert.rejects(run(owner,{action:'status',id}));
  db.put('teamSync','IMC',{});
  db.put('teamMembers',owner,{...member,status:'removed'});
  await assert.rejects(run(owner,{action:'status',id}));
  db.put('teamMembers',owner,member);
  tick(31*60000);
  await assert.rejects(run(owner,{action:'status',id}));
  tick(3600000);
  await clean();
  assert.deepEqual(removed,[id]);
  assert.equal(db.rows('mobileUploads').length,0);
});
test('跨业务转存校验原业务预约、账号、文件大小和角色',async()=>{
  const {db}=fixture();
  for (const [table,dir,prefix] of [['weeklyFiles','weekly','wf'],['financeFiles','finance-uploads','ff'],
    ['knowledgeFiles','knowledge-uploads','kf'],['sharingFiles','sharing-uploads','sf'],['challengeFiles','sharing-uploads','cf']]){
    const id=prefix+'_'+'f'.repeat(32);
    const path=dir+'/'+owner+'/'+(prefix==='wf'?'period/':'')+id+'.pdf';
    const record={path,size:200,...(prefix==='ff'?{actorId:owner,state:'uploading'}:{ownerId:owner,status:'uploading'})};
    db.put(table,id,record);
    await destination(db,member,files[0],path);
    await assert.rejects(destination(db,{...member,_id:other},files[0],path));
    await assert.rejects(destination(db,member,{size:201},path));
    await assert.rejects(destination(db,member,files[0],path.replace(dir,'knowledge-files')));
  }
  const path='admin-backups/imports/'+createHash('sha256').update(owner).digest('hex')+'/'+'a'.repeat(36)+'.imcbak';
  await assert.rejects(destination(db,member,{name:'a.imcbak'},path));
  await destination(db,{...member,roles:['super_admin']},{name:'a.imcbak'},path);
  await destination(db,member,files[0],'assistant-uploads/'+owner+'/'+'a'.repeat(32)+'/'+'b'.repeat(32)+'.pdf');
});
test('手机浏览器返回后接收，云盘按原预约转存，无需手机二次上传', async t=>{
  const {db,run,copies}=fixture();
  const before=global.wx;
  t.after(()=>{global.wx=before;});
  let link,show,hide,checked=0;
  global.wx={
    getDeviceInfo:()=>({platform:'ios'}),
    showActionSheet:opts=>opts.success({tapIndex:opts.itemList.indexOf('手机文件')}),
    showModal:opts=>opts.success({confirm:true}),showToast(){},
    setClipboardData:opts=>{link=new URL(opts.data); opts.success({});},
    onAppShow:fn=>{show=fn;},onAppHide:fn=>{hide=fn;},
    offAppShow:()=>{show=null;},offAppHide:()=>{hide=null;},
    cloud:{callFunction:async({data})=>{
      if(data.action==='status') checked++;
      return {result:{ok:true,...await run(owner,data)}};
    }}
  };
  const pending=uploads.chooseDocuments({count:9});
  await new Promise(resolve=>setImmediate(resolve));
  hide();
  const web={nonce:'c'.repeat(32),token:link.searchParams.get('ticket'),files:[{name:'资料.rar',size:50000000}]};
  for(const action of ['start','finish']) await run(null,{...web,action},true);
  show();
  const [result]=await pending;
  assert.equal(result.name,'资料.rar');assert.equal(checked,1);assert.equal(show,null);
  const key='kf_'+'0'.repeat(32),path='knowledge-uploads/'+owner+'/'+key+'.rar';
  db.put('knowledgeFiles',key,{ownerId:owner,size:result.size,status:'uploading',path});
  const accessService=require('../miniprogram/services/access');
  const sync=accessService.sync;
  t.after(()=>{accessService.sync=sync;});
  accessService.sync=async()=>({state:{}});
  assert.equal(await uploads.upload(path,result.path),'cloud://test/'+path);
  assert.deepEqual(copies,[path]);
  assert.equal(db.rows('teamMessages').length,0);
});
test('浏览器上传页脚本可解析，首次访问提示后保留凭证',()=>{
  const html=require('node:fs').readFileSync(require.resolve('../cloudfunctions/mobileUpload/upload.html'),'utf8');
  new (require('node:vm').Script)(html.split('<script>')[1].split('</script>')[0]);
  assert.match(html,/URLSearchParams\(location.search\)/);
});
