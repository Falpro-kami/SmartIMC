const localCache = require('./local-cache');
const uploads = require('./uploads');
const ROOT = '/pages/knowledge/index';
const CATEGORIES = ['设备与实验', '制度与流程', '项目与复盘', '学习与分享', '工具与代码', '团队云盘'];
const EXTENSIONS = ['doc', 'docx', 'pdf', 'md', 'txt', 'xlsx', 'csv', 'ppt', 'pptx', 'png', 'jpg', 'jpeg'];
const fs = (name, data) => new Promise((resolve, reject) => wx.getFileSystemManager()[name]({ ...data, success: resolve, fail: reject }));
const api = (name, data) => new Promise((resolve, reject) => wx[name]({ ...data, success: resolve, fail: reject }));
const date = ms => ms ? new Date(ms + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ') : '';

async function call(action, data = {}) {
  const response = await wx.cloud.callFunction({ name: 'imcAssistant', data: { ...data, action: `knowledge.${action}` }, config: { timeout: 50000 } })
    .catch(() => { throw new Error('团队知识库暂时无法连接，请重试。'); });
  if (!response.result?.ok) throw Object.assign(new Error(response.result?.message || '知识库操作失败，请重试。'), { code: response.result?.code });
  return response.result;
}

async function selectFiles(count, photos, drive = false) {
  if (photos) {
    const files = await uploads.chooseImages({ count });
    return Promise.all(files.map(async file => {
      const { path } = file;
      const { type } = await api('getImageInfo', { src: path });
      const ext = type === 'png' ? 'png' : ['jpeg', 'jpg'].includes(type) ? 'jpg' : '';
      if (!ext) throw new Error('请选择 JPG 或 PNG 图片。');
      return { name: `图片-${Date.now()}.${ext}`, size: file.size, path };
    }));
  }
  return uploads.chooseDocuments({ count, extensions: drive ? undefined : EXTENSIONS });
}

async function upload(file, drive = false) {
  const prepared = await call('prepare', { name: file.name, size: file.size, drive });
  const fileID = await uploads.upload(prepared.cloudPath, file.path);
  return (await call('finish', { fileId: prepared.file.id, fileID })).file;
}

async function download(id, file) {
  const suffix = Math.random().toString(36).slice(2, 10).padEnd(8, '0');
  const path = `${wx.env.USER_DATA_PATH}/knowledge-${file.id}-${suffix}.${file.ext}`;
  return localCache.withFile(path, async () => {
    if (file.drive) {
      try {
        const { url } = await call('download', { id, fileId: file.id, offset: 0 });
        const result = await api('downloadFile', { url, filePath: path });
        if (result.statusCode !== 200 || (await fs('stat', { path })).stats.size !== file.size) throw new Error('云盘文件下载不完整。');
        return path;
      } catch (error) {
        await fs('unlink', { filePath: path }).catch(() => {});
        throw error;
      }
    }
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

module.exports = { ROOT, CATEGORIES, call, date, selectFiles, upload, download, fileView, fs, api };
