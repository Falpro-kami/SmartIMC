const endpoint = 'https://well-leopon-d5glrufc6e4fd4413-1516940081.ap-shanghai.app.tcloudbase.com/imc-upload';
const prefix = 'imc-mobile://';
const cancel = () => Object.assign(new Error('已取消选择文件。'), {errMsg:'chooseFile:fail cancel'});
const invoke = (api,opts) => new Promise((resolve,reject) => wx[api]({...opts,success:resolve,fail:reject}));
async function call(action,data) {
  let result;
  try {
    ({result}=await wx.cloud.callFunction({name:'mobileUpload',data:{action,...data},config:{timeout:60000}}));
  } catch (_) { throw new Error('无法连接手机文件服务，请检查网络后重试。'); }
  if (!result?.ok) throw new Error(result?.message || '手机文件传输失败，请重试。');
  return result;
}

// Check only on return or explicit retry. Never poll in the background.
function waitForReturn() {
  if (!wx.onAppShow || !wx.offAppShow || !wx.onAppHide || !wx.offAppHide) return Promise.resolve(false);
  return new Promise(resolve => {
    const hide = () => clearTimeout(timer);
    const finish = returned => {
      clearTimeout(timer);
      wx.offAppShow(show);
      wx.offAppHide(hide);
      resolve(returned);
    };
    const show = () => finish(true);
    const timer = setTimeout(()=>finish(false),12000);
    wx.onAppShow(show);
    wx.onAppHide(hide);
  });
}
let pending = false;
async function choose({count,extensions,maxBytes}) {
  if (pending) throw new Error('请先完成上一批手机文件上传。');
  pending = true;
  const page = typeof getCurrentPages === 'function' && getCurrentPages().slice(-1)[0];
  const current = () => !page || (!page._memberUnloaded && getCurrentPages().slice(-1)[0] === page);
  let session, accepted = false;
  try {
    const prompt = await invoke('showModal',{title:'从手机文件上传',
      content:'复制链接后，切换到手机浏览器，粘贴链接并选择文件。上传完成后切回微信，原表单会接收文件。链接30分钟内有效，请勿转发。',
      confirmText:'复制链接',cancelText:'取消'});
    if (!prompt.confirm || !current()) throw cancel();
    session = await call('create',{count,extensions:extensions || [],maxBytes:maxBytes || 0});
    const url = endpoint+'?ticket='+session.token;
    let copy = true;
    while (current()) {
      if (copy) {
        await invoke('setClipboardData',{data:url}).catch(()=>{ throw new Error('复制失败，请检查微信剪切板权限。'); });
        if (!current()) throw cancel();
        wx.showToast({title:'链接已复制，请切换到浏览器粘贴',icon:'none',duration:3500});
      }
      const returned = copy && await waitForReturn();
      if (!current()) throw cancel();
      if (!returned && copy) {
        const next = await invoke('showModal',{title:'等待浏览器上传',content:'请用手机浏览器打开刚复制的链接。上传成功后回到这里接收文件。',
          confirmText:'接收文件',cancelText:'取消上传'});
        if (!next.confirm) throw cancel();
      }
      let status, reason;
      try { status = await call('status',{id:session.id}); }
      catch (err) { reason=err.message; }
      if (!current()) throw cancel();
      if (status?.ready && status.files?.length) {
        const files = status.files;
        const confirm = await invoke('showModal',{title:'确认接收 '+files.length+' 个文件',
          content:files.map(f=>f.name).join('\n')+'\n请确认这些文件由你本人上传。',confirmText:'接收',cancelText:'取消'});
        if (!confirm.confirm || !current()) throw cancel();
        accepted = true;
        return files.map((file,index)=>({...file,path:prefix+session.id+'/'+index}));
      }
      if (Date.now() >= session.expires || /过期|入组/.test(reason || '')) throw new Error(reason || '链接已过期，请重新选择。');
      const {tapIndex} = await invoke('showActionSheet',{itemList:[reason?'连接失败，重试':'已上传，重新检查','重新复制链接','取消上传']});
      if (tapIndex!==0 && tapIndex!==1) throw cancel();
      copy=tapIndex===1;
    }
    throw cancel();
  } finally {
    pending=false;
    if (session && !accepted) call('cancel',{id:session.id}).catch(()=>{});
  }
}
function reference(path) {
  const match = /^imc-mobile:\/\/([a-f0-9]{64})\/(\d+)$/.exec(path);
  if (!match) throw new Error('手机文件标识无效，请重新选择。');
  return {id:match[1],index:Number(match[2])};
}
async function transfer(path,cloudPath) {
  const result = await call('transfer',{...reference(path),path:cloudPath});
  if (!result.fileID) throw new Error('未能关联手机文件，请重试。');
  return result.fileID;
}
// Only image editors require a local path for wx.getImageInfo and compression.
async function localImage(file) {
  const ref = reference(file.path);
  const fs = wx.getFileSystemManager();
  const path = wx.env.USER_DATA_PATH+'/imc-photo-'+ref.id+'-'+ref.index+'.'+file.name.split('.').pop().toLowerCase();
  try {
    for (let offset=0;offset<file.size;) {
      const {bytes} = await call('image',{...ref,offset});
      const data = wx.base64ToArrayBuffer(bytes);
      if (!data.byteLength || offset+data.byteLength>file.size) throw new Error('图片传输不完整。');
      await new Promise((resolve,reject)=>fs[offset?'appendFile':'writeFile']({filePath:path,data,success:resolve,fail:reject}));
      offset+=data.byteLength;
    }
    require('./local-cache').remember(path);
    return {...file,path};
  } catch (error) {
    fs.unlink({filePath:path,fail(){}});
    throw error;
  }
}
module.exports = {choose,transfer,localImage,reference};
