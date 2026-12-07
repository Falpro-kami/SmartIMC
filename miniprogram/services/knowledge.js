const localCache = require('./local-cache');
const uploads = require('./uploads');
const cache = require('./session-cache');
const ROOT = '/pages/knowledge/index';
const CATEGORIES = ['设备与实验', '制度与流程', '项目与复盘', '学习与分享', '工具与代码', '团队云盘'];
const EXTENSIONS = ['doc', 'docx', 'pdf', 'md', 'txt', 'xlsx', 'csv', 'ppt', 'pptx', 'png', 'jpg', 'jpeg'];
const fs = (name, data) => new Promise((resolve, reject) => wx.getFileSystemManager()[name]({ ...data, success: resolve, fail: reject }));
const api = (name, data) => new Promise((resolve, reject) => wx[name]({ ...data, success: resolve, fail: reject }));
const date = ms => ms ? new Date(ms + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ') : '';

const listKey = (action,data) => 'knowledge:'+action+':'+JSON.stringify(data);
function call(action,data={},force=false) {
  if ((action==='list' || action==='driveList') && !data.offset && !data.query)
    return cache.load(listKey(action,data),()=>request(action,data),15000,force);
  return request(action,data);
}
function peekList(action,data) { return !data.offset && !data.query && cache.peek(listKey(action,data),15000); }
async function request(action, data) {
  const response = await wx.cloud.callFunction({ name: 'imcAssistant', data: { ...data, action: `knowledge.${action}` }, config: { timeout: 50000 } })
    .catch(() => { throw new Error('团队知识库暂时无法连接，请重试。'); });
  if (!response.result?.ok) throw Object.assign(new Error(response.result?.message || '知识库操作失败，请重试。'), { code: response.result?.code });
  if (!['list','driveList','detail','processingStatus','versions','leaderboard','suggestions','download','graph','graphDetails','finance','runPending'].includes(action)) cache.invalidate('knowledge:');
  if (['save', 'publishDriveFile', 'restore', 'rollback'].includes(action)) {
    // Best effort immediate wake. The server has already persisted the work.
    call('runPending').catch(() => {});
  }
  return response.result;
}

function selectFiles(count, drive = false) {
  return uploads.chooseDocuments({ count, extensions: drive ? undefined : EXTENSIONS });
}

async function upload(file, drive = false, state = {}, update = () => {}) {
  if (!state.prepared) state.prepared = await call('prepare', {name: file.name, size: file.size, drive});
  if (!state.fileID) {
    update('正在上传', 0);
    state.fileID = await uploads.upload(state.prepared.cloudPath, file.path, event => {
      const bytes = event.totalBytesSent;
      if (Number.isFinite(bytes)) update('正在上传', Math.min(bytes, file.size));
      else if (Number.isFinite(event.progress)) update('正在上传', Math.floor(file.size * event.progress / 100));
    });
  }
  update('正在校验文件', file.size);
  if (!state.finished) state.finished = (await call('finish', {fileId: state.prepared.file.id, fileID: state.fileID})).file;
  return state.finished;
}

async function driveURL(id, file) {
  const {url, total} = await call('download', {id, fileId: file.id, offset: 0});
  if (!/^https:\/\//.test(url) || total !== file.size) throw new Error('文件信息已变化，请刷新云盘后重试。');
  return url;
}

async function download(id, file) {
  if (file.drive) {
    const url = await driveURL(id, file);
    // Let WeChat allocate a temporary download. Persistent USER_DATA_PATH shares
    // a quota with other saved files and can fill up after just a few archives.
    const result = await api('downloadFile', {url, timeout: 600000});
    const path = result.tempFilePath;
    try {
      if (result.statusCode !== 200) throw new Error('云存储返回 HTTP ' + result.statusCode);
      if (!path || (await fs('stat', {path})).stats.size !== file.size) throw new Error('文件下载不完整，请重试。');
      return path;
    } catch (error) {
      if (path) await fs('unlink', {filePath: path}).catch(() => {});
      throw error;
    }
  }
  const suffix = Math.random().toString(36).slice(2, 10).padEnd(8, '0');
  const path = `${wx.env.USER_DATA_PATH}/knowledge-${file.id}-${suffix}.${file.ext}`;
  return localCache.withFile(path, async () => {
    let offset = 0;
    try {
      await fs('writeFile', { filePath: path, data: '' });
      while (offset < file.size) {
        const part = await call('download', { id, fileId: file.id, offset });
        const bytes = wx.base64ToArrayBuffer(part.data);
        if (part.total !== file.size || part.nextOffset <= offset || part.nextOffset > file.size || bytes.byteLength !== part.nextOffset - offset) throw new Error('附件读取校验失败。');
        await fs('appendFile', { filePath: path, data: bytes });
        offset = part.nextOffset;
      }
      return path;
    } catch (error) {
      await fs('unlink', { filePath: path }).catch(() => {});
      throw error;
    }
  });
}

const fileView = file => ({ ...file, sizeLabel: file.size >= 1048576 ? `${(file.size / 1048576).toFixed(1)} MB` : `${Math.ceil(file.size / 1024)} KB`,
  indexLabel: { indexed: '正文可检索', partial: '部分内容可检索', failed: '正文提取失败', pending: '等待提取',
    attachment: file.fileInfoIndexed ? '仅文件信息可检索' : file.drive ? '云盘文件' : '仅附件预览' }[file.indexState] || '' });

module.exports = { ROOT, CATEGORIES, EXTENSIONS, call, peekList, date, selectFiles, upload, download, driveURL, fileView, fs, api };
