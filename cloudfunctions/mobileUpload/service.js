const {randomBytes,createHash} = require('node:crypto');
const hash = value => createHash('sha256').update(value).digest('hex');
const random = () => randomBytes(32).toString('hex');
const table = 'mobileUploads';
const read = async (db, name, key) => {
  const {data} = await db.collection(name).doc(key).get();
  return Array.isArray(data) ? data[0] : data;
};
function check(condition, message = '上传链接无效或已过期，请回到小程序重新选择。') {
  if (!condition) throw Object.assign(new Error(message), {safe:true});
}
function filesFor(row, files) {
  check(Array.isArray(files) && files.length && files.length <= row.count, '所选文件数量不符合要求。');
  return files.map(f => {
    const name = typeof f?.name === 'string' && f.name.trim();
    check(name && name.length <= 160 && !/[\\/\x00-\x1f]/.test(name) && !['.','..'].includes(name), '请检查文件名，最长160字。');
    check(Number.isSafeInteger(f.size) && f.size > 0 && (!row.maxBytes || f.size <= row.maxBytes), '文件为空或超过当前业务的大小限制。');
    check(!row.extensions.length || (name.includes('.') && row.extensions.includes(name.split('.').pop().toLowerCase())), '文件类型不符合要求。');
    return {name,size:f.size};
  });
}
async function destination(db, member, file, path) {
  const id = member._id;
  check(typeof path === 'string' && path.length < 280 && /^[a-zA-Z0-9_/-]+\.[A-Za-z0-9]+$/.test(path));
  const parts = path.split('/');
  if (parts[0] === 'admin-backups') {
    check(member.roles?.includes('super_admin') && path.startsWith('admin-backups/imports/'+hash(id)+'/') &&
      parts.length === 4 && /^[a-f0-9-]{36}\.imcbak$/.test(parts[3]) && /\.imcbak$/i.test(file.name));
    return;
  }
  check(parts[1] === id);
  if (parts[0] === 'assistant-uploads') {
    check(parts.length === 4 && /^[a-f0-9]{32}$/.test(parts[2]) && /^[a-f0-9]{32}\.(docx|pdf|txt|md|xlsx|csv|pptx)$/.test(parts[3]) &&
      file.name.toLowerCase().endsWith('.'+parts[3].split('.')[1]) && file.size <= 12*1024*1024);
    return;
  }
  const fid = parts.at(-1).split('.')[0];
  const name = {wf:'weeklyFiles',sf:'sharingFiles',cf:'challengeFiles',ff:'financeFiles',kf:'knowledgeFiles'}[fid.slice(0,2)];
  check(name && /^(wf|sf|cf|ff|kf)_[a-f0-9]{32}$/.test(fid));
  const record = await read(db,name,fid);
  check(record && (record.ownerId || record.actorId) === id && record.path === path && record.size === file.size &&
    (record.status || record.state) === 'uploading','文件与业务申请不匹配，请重新选择。');
}
function service(db, access, storage, now = Date.now) {
  const records = db.collection(table);
  async function auth(owner) {
    check(owner && !await read(db,'teamSecurity','business-reset'),'当前无法上传，请稍后重试。');
    const member = await access.readMember(db,owner);
    check(access.allowed(member,'equipment.read'),'仅已入组成员可使用手机文件上传。');
    const generation = (await read(db,'teamSync','IMC'))?.businessGeneration || '';
    return {member,generation};
  }
  async function run(owner, e, web = false) {
    if (!web && e.action === 'printer') {
      const {generation} = await auth(owner);
      return require('./printer').printer(hash(JSON.stringify([owner,generation])), e);
    }
    if (!web && e.action === 'create') {
      const {generation} = await auth(owner);
      const {count,extensions = [],maxBytes = 0} = e;
      check(Number.isInteger(count) && count > 0 && count <= 100 && Number.isSafeInteger(maxBytes) && maxBytes >= 0 &&
        Array.isArray(extensions) && extensions.length <= 100 && extensions.every(x => typeof x==='string' && /^[a-z0-9]{1,16}$/.test(x)), '请选择有效的文件类型和数量。');
      const token = random(), id = hash(token), expires = now()+30*60*1000;
      await records.doc(id).set({data:{owner,generation,count,extensions,maxBytes,expires,state:'new',files:[]}});
      return {token,id,expires};
    }
    if (web) check(typeof e.token === 'string' && /^[a-f0-9]{64}$/.test(e.token));
    const id = web ? hash(e.token) : e.id;
    check(typeof id === 'string' && /^[a-f0-9]{64}$/.test(id));
    const row = await read(db,table,id);
    check(row && row.expires > now() && row.state !== 'cancelled' && (web || row.owner === owner));
    const {member,generation} = await auth(row.owner);
    check(row.generation === generation);
    const update = async (state,data) => {
      const result = await records.where({_id:id,state}).update({data});
      check(result.stats.updated === 1);
    };
    if (web) {
      check(typeof e.nonce === 'string' && /^[a-f0-9]{32}$/.test(e.nonce));
      const browser = hash(e.nonce);
      check(!row.browser || row.browser === browser,'此链接已在其他页面使用，请重新获取。');
      if (e.action === 'info') {
        check(row.state === 'new');
        return {count:row.count,extensions:row.extensions,maxBytes:row.maxBytes,expires:row.expires};
      }
      if (e.action === 'start') {
        const files = filesFor(row,e.files);
        if (row.state === 'new') await update('new',{browser,files,state:'uploading'});
        else check(row.state === 'uploading' && files.length === row.files.length && files.every((f,i)=>f.name===row.files[i].name && f.size===row.files[i].size));
        return {urls:await Promise.all(files.map((f,i)=>storage.sign(id,i,f.size,row.expires-now())))};
      }
      check(e.action === 'finish' && row.browser === browser && ['uploading','ready'].includes(row.state));
      if (row.state === 'uploading') {
        await Promise.all(row.files.map((f,i)=>storage.verify(id,i,f.size)));
        await update('uploading',{state:'ready'});
      }
      return {};
    }
    if (e.action === 'cancel') {
      await update(row.state,{state:'cancelled'});
      return {};
    }
    if (e.action === 'status') return {ready:row.state==='ready', files:row.state==='ready'?row.files:[]};
    const index = e.index;
    check(row.state==='ready' && Number.isInteger(index) && row.files[index]);
    const file = row.files[index];
    if (e.action === 'printChunk') {
      check(file.size<=20971520 && /\.(pdf|docx?|xlsx?|pptx?|jpe?g|png)$/i.test(file.name)
        && Number.isSafeInteger(e.offset) && e.offset>=0 && e.offset<file.size && e.offset%262144===0);
      const bytes = await storage.chunk(id,index,e.offset,file.size);
      return require('./printer').printer(hash(JSON.stringify([owner,generation])), {op:'chunk',job:e.job,offset:e.offset,bytes});
    }
    if (e.action === 'image') {
      check(/\.(jpe?g|png)$/i.test(file.name) && Number.isSafeInteger(e.offset) && e.offset>=0 && e.offset<file.size);
      return {bytes:await storage.chunk(id,index,e.offset,file.size)};
    }
    check(e.action==='transfer');
    await destination(db,member,file,e.path);
    const field = 'target'+index;
    if (!row[field]) {
      const result = await records.where({_id:id,state:'ready',[field]:db.command.exists(false)}).update({data:{[field]:e.path}});
      check(result.stats.updated === 1);
    } else check(row[field]===e.path,'该文件已关联其他记录，请重新选择。');
    return {fileID:await storage.copy(id,index,file.size,e.path)};
  }
  async function clean() {
    const until = now()+45000;
    let removed = 0;
    do {
      const rows = (await records.where({expires:db.command.lt(now()-3600000)}).limit(50).get()).data;
      for (let i=0;i<rows.length;i+=5) {
        await Promise.all(rows.slice(i,i+5).map(async row=>{
          await storage.remove(row._id,row.files.length);
          await records.doc(row._id).remove();
          removed++;
        }));
        if (now()>=until) return {removed};
      }
      if (rows.length<50) break;
    } while (now()<until);
    return {removed};
  }
  return {run,clean};
}
module.exports = {service,filesFor,destination};
