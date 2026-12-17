const { chooseDocuments } = require('./uploads');
const { reference } = require('./mobile-upload');
const extensions = ['pdf','doc','docx','xlsx','xls','ppt','pptx','jpg','jpeg','png'];
const maxBytes = 20*1024*1024;
const sides = ['one-sided','two-sided-long-edge','two-sided-short-edge'];

async function call(op, options = {}) {
  const data = { action:'printer', op, ...options };
  const {result} = await wx.cloud.callFunction({name:'mobileUpload', data, config:{timeout:58000}});
  if (!result?.ok) throw new Error(result?.message || '未能连接打印服务。');
  return result;
}
function describe(d) {
  const offline = d.state==='offline';
  const busy = d.busy || d.state==='processing' || d.count>0;
  const notes = [];
  if (!d.paper) notes.push('请检查 A4 纸');
  if (!d.accepting) notes.push('已暂停接收任务');
  if (d.toner===0) notes.push('墨粉用尽');
  for (const reason of d.reasons || []) {
    const tips = {jam:'卡纸', 'door-open':'机门未关', 'cover-open':'盖板未关', 'toner-low':'墨粉不足',
      'media-low':'纸张不足', 'media-empty':'缺纸', 'media-needed':'需要装纸', 'output-area-full':'出纸盘已满',
      paused:'暂停运行', 'toner-empty':'墨粉用尽', 'marker-supply-low':'墨粉不足'};
    const hint = Object.keys(tips).find(key=>reason.includes(key));
    notes.push(hint ? tips[hint] : reason);
  }
  return { ...d, offline, tone:d.ready?'ready':busy?'busy':'warning',
    label:offline?'离线':d.ready?'空闲':busy?'忙碌':'暂停',
    detail:offline?'无法读取打印机，请检查电源和网络':Array.from(new Set(notes)).join(' · ') ||
      (d.ready?'可以打印':busy?'请等待当前任务结束':'请检查设备面板') };
}
async function pick() {
  const [file] = await chooseDocuments({count:1, extensions, maxBytes});
  if (!file) return;
  if (file.size>maxBytes) throw new Error('请选择不超过 20 MB 的文件。');
  return {...file, sizeLabel:file.size<1048576 ? Math.ceil(file.size/1024)+' KB' : (file.size/1048576).toFixed(1)+' MB'};
}
function read(file, offset, length) {
  return new Promise((resolve,reject)=>wx.getFileSystemManager().readFile({
    filePath:file.path, position:offset, length, encoding:'base64',
    success:r=>resolve(r.data),fail:()=>reject(new Error('无法读取所选文件，请重新选择。'))
  }));
}
async function upload(file, update, alive) {
  const {job} = await call('start',{size:file.size,ext:file.name.split('.').pop().toLowerCase()});
  try {
    const mobile = file.path.startsWith('imc-mobile://') ? reference(file.path) : null;
    for (let offset=0;offset<file.size;) {
      if (!alive()) throw new Error('已停止上传。');
      const length = Math.min(262144,file.size-offset);
      const part = {job,offset,...(mobile ? {...mobile,action:'printChunk'} : {bytes:await read(file,offset,length)})};
      // Repeating an identical range is safe. Never resubmit a print action.
      const response = await call('chunk',part).catch(error=>{
        if (!alive()) throw error;
        return call('chunk',part);
      });
      if (response.offset !== offset+length) throw new Error('文件传输不完整，请重新选择。');
      offset = response.offset;
      update(Math.floor(offset/file.size*100),offset);
    }
    const {pages} = await call('prepare',{job});
    if (!alive()) throw new Error('已离开打印页面。');
    return {job,pages};
  } catch (error) {
    call('cancel',{job}).catch(()=>{});
    throw error;
  }
}
module.exports = {call, describe, sides, pick, upload};
