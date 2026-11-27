const config = require('../config/cloud');
const cache = require('./session-cache');
const sharing = require('./sharing');
const access = require('./access');
async function call(action, data = {}) {
  if (!getApp().globalData.cloudReady) throw new Error('云开发尚未准备好，请重新打开小程序。');
  let response;
  try { response = await wx.cloud.callFunction({ name: config.sharingFunction, data: { ...data, action: 'challenge.' + action }, config: { timeout: 60000 } }); }
  catch (cause) { const error = new Error('挑战赛服务暂时不可用，请稍后重试。'); error.code = cause.errCode; throw error; }
  const result = response.result;
  if (!result?.ok) { const error = new Error(result?.message || '挑战赛读取失败，请重试。'); error.code = result?.code; throw error; }
  if (['save', 'register', 'submit', 'publishResults', 'bindTeacher', 'reviewRegistration', 'cancelRegistration', 'reviewCancellation'].includes(action)) cache.publish(['home', 'weekly', 'messages']);
  return result;
}
const dateLabel = ms => sharing.dateLabel(ms);
const documents = ['doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx', 'pdf'];
const archives = ['zip', 'rar', '7z', 'tar', 'gz', 'gzip', 'tgz', 'bz2', 'bzip2', 'tbz', 'tbz2', 'xz', 'txz', 'zst', 'zstd', 'tzst', 'lz4', 'cab'];
const extensionsFor = kind => kind === 'scores' ? ['csv'] : kind === 'work' ? documents.concat(archives) : documents;
function fileView(file) {
  const ext = String(file.ext || file.name?.split('.').pop() || '').toLowerCase();
  return { ...sharing.fileView(file), ext, typeLabel: ext.toUpperCase(), previewable: documents.includes(ext) };
}
function eventView(row) {
  return { ...row, startLabel: dateLabel(row.startMs), endLabel: dateLabel(row.endMs),
    phaseLabel: { open: '进行中', upcoming: '未开始', closed: '已截止' }[row.phase],
    cover: row.cover ? sharing.fileView(row.cover) : null, intro: row.intro ? fileView(row.intro) : null,
    results: row.results ? { ...row.results, file: fileView(row.results.file) } : null };
}
const teamView = row => ({ ...row, membersLabel: row.memberNames.join('、') || '无其他成员',
  registrationLabel: { pending: '待审核', approved: '已通过', rejected: '未通过', cancelled: '已取消' }[row.registrationState || 'pending'],
  registrationTone: row.registrationState === 'rejected' || row.registrationState === 'cancelled' ? 'muted' : row.registrationState === 'approved' ? 'submitted' : '',
  work: row.work ? { ...row.work, file: fileView(row.work.file), uploadedLabel: dateLabel(row.work.uploadedMs) } : null });
async function upload(file, eventId, kind) {
  const prepared = await call('prepareUpload', { eventId, kind, name: file.name, size: file.size });
  const uploaded = await wx.cloud.uploadFile({ cloudPath: prepared.cloudPath, filePath: file.path });
  return sharing.fileView((await call('finishUpload', { fileId: prepared.id, fileID: uploaded.fileID })).file);
}
const fsCall = (method, data) => new Promise((resolve, reject) => wx.getFileSystemManager()[method]({ ...data, success: resolve, fail: reject }));
async function download(eventId, file, groupId = '', progress, filePath) {
  if (!filePath) {
    const name = (file.name || 'file.' + file.ext).replace(/[\x00-\x1f<>:"/\\|?*]/g, '_');
    filePath = wx.env.USER_DATA_PATH + '/challenge-' + sharing.newId() + '-' + name;
  }
  let offset = 0, sha1;
  try {
    while (offset < file.size) {
      const result = await call('downloadChunk', { eventId, fileId: file.id, groupId, offset });
      const next = result.nextOffset, length = next - offset;
      if (result.total !== file.size || !Number.isSafeInteger(next) || length <= 0 || next > file.size ||
          typeof result.data !== 'string' || result.data.length !== 4 * Math.ceil(length / 3) ||
          result.complete !== (next === file.size)) throw new Error('文件传输不完整，请重新下载。');
      // Decode each separately padded chunk using the native filesystem on this device.
      await fsCall(offset ? 'appendFile' : 'writeFile', { filePath, data: result.data, encoding: 'base64' });
      offset = next; sha1 = result.sha1;
      if (progress) progress(Math.floor(offset * 100 / file.size));
    }
    const local = await fsCall('getFileInfo', { filePath, digestAlgorithm: 'sha1' });
    if (local.size !== file.size || (sha1 && local.digest !== sha1)) throw new Error('下载的文件与云端原件不一致，请重试。');
    return filePath;
  } catch (error) { await sharing.removeLocal(filePath); throw error; }
}
// Native viewers can still be reading after the page is hidden or destroyed.
const introRequests = new Map();
async function downloadIntro(eventId, file, progress) {
  const scope = access.identityScope(), key = JSON.stringify([scope, eventId, file.id]);
  if (introRequests.has(key)) return introRequests.get(key);
  const request = (async () => {
    const fs = wx.getFileSystemManager(), dir = wx.env.USER_DATA_PATH + '/challenge-intros';
    try { fs.accessSync(dir); } catch (_) { fs.mkdirSync(dir, true); }
    const ext = fileView(file).ext;
    if (!/^cf_[a-f0-9]{32}$/.test(file.id) || !documents.includes(ext)) throw new Error('赛事附件信息不完整，请刷新赛事。');
    const path = dir + '/' + sharing.newId() + '.' + ext;
    // Retain recent handoffs across page lifecycles, and bound the document storage.
    const old = fs.readdirSync(dir).filter(name => /^[a-f0-9]{32}\.(docx?|pptx?|xlsx?|pdf)$/.test(name))
      .map(name => ({ name, time: fs.statSync(dir + '/' + name).lastModifiedTime }))
      .sort((a, b) => b.time - a.time);
    for (const item of old.slice(2)) {
      if (!activeIntroPaths.has(dir + '/' + item.name)) await sharing.removeLocal(dir + '/' + item.name);
    }
    activeIntroPaths.add(path);
    try {
      await download(eventId, file, '', progress, path);
      if (scope !== access.identityScope()) { await sharing.removeLocal(path); throw new Error('成员身份已变化，请重新打开赛事。'); }
      return path;
    } finally { activeIntroPaths.delete(path); }
  })();
  introRequests.set(key, request);
  try { return await request; } finally { introRequests.delete(key); }
}
const activeIntroPaths = new Set();
async function chooseFile(kind) {
  if (kind === 'cover') return sharing.chooseCover();
  const result = await wx.chooseMessageFile({ count: 1, type: 'file', extension: extensionsFor(kind) });
  const file = result.tempFiles[0], max = kind === 'scores' ? 256 * 1024 : 20 * 1024 * 1024;
  if (!file || file.size > max) throw new Error(kind === 'scores' ? 'CSV大小不超过256KB。' : '文件大小不超过20MB。');
  return { path: file.path, name: file.name, size: file.size };
}
function exportFile(filePath, fileName) {
  const platform = wx.getDeviceInfo ? wx.getDeviceInfo().platform : wx.getSystemInfoSync().platform;
  if (['windows', 'mac', 'devtools'].includes(platform) && typeof wx.saveFileToDisk === 'function') {
    return new Promise((resolve, reject) => wx.saveFileToDisk({ filePath, success: resolve, fail: reject }));
  }
  return new Promise((resolve, reject) => wx.shareFileMessage({ filePath, fileName, success: resolve, fail: reject }));
}
const covers = require('./challenge-covers')({ identityScope: access.identityScope, download, removeLocal: sharing.removeLocal });
module.exports = { covers, exportFile, extensionsFor, fileView, call, eventView, teamView, upload, download, downloadIntro, chooseFile, dateLabel, newId: sharing.newId, removeLocal: sharing.removeLocal,
  identityScope: access.identityScope,
  subscribe: sharing.subscribe, subscribeMembers: sharing.subscribeMembers };
