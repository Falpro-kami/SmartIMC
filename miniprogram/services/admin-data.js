const config = require('../config/cloud');
const cache = require('./session-cache');
async function call(data) {
  if (!getApp().globalData.cloudReady) throw new Error('云开发尚未准备好，请重新打开小程序。');
  const response = await wx.cloud.callFunction({ name: config.adminDataFunction, data, config: { timeout: 60000 } });
  const result = response.result;
  if (!result || !result.ok) {
    const error = new Error(result && result.message || '数据服务暂时不可用，请稍后重试。');
    error.code = result && result.code;
    throw error;
  }
  return result;
}
function expiryLabel(billing) {
  if (!billing || !Number.isFinite(billing.daysRemaining)) return '-';
  return billing.daysRemaining <= 0 ? '已到期' : '剩余 ' + billing.daysRemaining + ' 天';
}
function dateLabel(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '-';
  const pad = number => String(number).padStart(2, '0');
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
}
function present(record) { return { ...record, dateLabel: dateLabel(record.createdAt), sizeLabel: record.bytes < 1024 * 1024 ? Math.ceil(record.bytes / 1024) + ' KB' : (record.bytes / 1024 / 1024).toFixed(1) + ' MB' }; }
const fsCall = (name, options) => new Promise((resolve, reject) => wx.getFileSystemManager()[name]({ ...options, success: resolve, fail: reject }));
async function download(record, onProgress = () => {}) {
  if (!/^backup_[a-f0-9-]{36}$/.test(record.id || '') || !Number.isSafeInteger(record.bytes) || record.bytes < 1) throw new Error('备份信息不正确。');
  const fileName = 'IMC-' + record.id + '.imcbak';
  if (record.scopeVersion===6) {
    const {url,bytes}=await call({action:'fullUrl',id:record.id});
    const file=await new Promise((resolve,reject)=>{
      const task=wx.downloadFile({url,timeout:600000,success:resolve,fail:reject});
      task?.onProgressUpdate?.(event=>onProgress(event.progress));
    });
    if(file.statusCode!==200 || (await fsCall('stat',{path:file.tempFilePath})).stats.size!==bytes)
      throw new Error('备份下载不完整，请重试。');
    return {fileName,filePath:file.tempFilePath};
  }
  const filePath = wx.env.USER_DATA_PATH + '/' + fileName;
  await fsCall('writeFile', { filePath, data: '' });
  let offset = 0;
  try {
    while (offset < record.bytes) {
      const result = await call({ action: 'chunk', id: record.id, offset });
      const buffer = wx.base64ToArrayBuffer(result.data);
      if (result.total !== record.bytes || !Number.isSafeInteger(result.nextOffset) || result.nextOffset <= offset || result.nextOffset > record.bytes || buffer.byteLength !== result.nextOffset - offset || result.complete !== (result.nextOffset === record.bytes)) throw new Error('备份下载校验失败。');
      await fsCall('appendFile', { filePath, data: buffer });
      offset = result.nextOffset;
      onProgress(Math.round(offset / record.bytes * 100));
    }
    return { filePath, fileName };
  } catch (error) {
    try { await fsCall('unlink', { filePath }); } catch (_) {}
    throw error;
  }
}
async function steps(state,status,action,password,progress) {
  while (status.includes(state.status)) {
    progress?.(state);
    const request={action,id:state.id,step:state.step,password};
    try { state=await call(request); }
    catch(error) {
      if(error.code || !/timeout|network|连接|超时/i.test(error.errMsg || error.message || '')) throw error;
      state=await call(request);
    }
    if(state.step<=request.step) throw new Error('备份进度未更新，请重试。');
  }
  return state;
}
async function create(password,progress,pending) {
  const opened=pending || await call({action:'fullStart',password});
  try {
    const result=await steps(opened,['building'],'fullBuild',password,progress);
    return result;
  } finally { cache.invalidate('admin:'); }
}
async function importBackup(password, confirm, progress) {
  const uploads = require('./uploads');
  const [file] = await uploads.chooseDocuments({ count: 1, extensions: ['imcbak'] });
  if (!file) return;
  const { cloudPath } = await call({ action: 'prepareImport' });
  const fileID = await uploads.upload(cloudPath, file.path);
  let jobId;
  try {
    const request = { cloudPath, password };
    const opened=await call({...request,action:'fullOpen'});
    if(!opened.legacy) {
      jobId=opened.id;
      const checked=await steps(opened,['checking'],'fullCheck',password,s=>progress(s.offset,s.bytes,'校验'));
      if(!await confirm(checked)) return;
      const restored=await steps(checked,['checked','restoring'],'fullApply',password,s=>progress(s.offset,s.bytes,'恢复'));
      cache.clear();
      cache.publish(['home','weekly','messages','approvals','members']);
      return {added:restored.added,skipped:restored.files+restored.documents-restored.added};
    }
    const plan = await call({ ...request, action: 'inspectImport' });
    if (!await confirm(plan)) return;
    let offset = 0, added = 0;
    while (offset < plan.total) {
      const result = await call({ ...request, sha256: plan.sha256, action: 'applyImport', offset });
      if (result.total !== plan.total || !(result.next > offset && result.next <= plan.total)) throw new Error('导入进度校验失败。');
      added += result.added;
      offset = result.next;
      progress(offset, plan.total);
    }
    cache.invalidate('admin:');
    return { added, skipped: plan.total - added };
  } finally {
    if(jobId) await call({action:'fullDiscard',id:jobId}).catch(()=>{});
    await wx.cloud.deleteFile({ fileList: [fileID] }).catch(() => {});
  }
}
async function stepReset(token) {
  const result = await call({ action: 'stepReset', token });
  if (result.done) {
    cache.clear();
    require('./assistant-chats').clearHistory();
    cache.publish(['home', 'weekly', 'messages', 'approvals', 'members']);
    require('./access').refreshUnread().catch(() => {});
  }
  return result;
}
module.exports = { startReset: () => call({ action: 'startReset', confirmed: true }), stepReset, importBackup,
  peek: (mode) => cache.peek(mode==='backup'?'admin:backups':'admin:status'),
  backups:(force=false)=>cache.load('admin:backups',()=>call({action:'backupList'}),15000,force),
  discard:async id=>{await call({action:'fullDiscard',id});cache.invalidate('admin:');},
  status: (force = false) => cache.load('admin:status', () => call({ action: 'status' }), 60000, force), create, download,
  expiryLabel, present, dateLabel };
