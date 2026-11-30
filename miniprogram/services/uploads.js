const invoke = (name, options) => new Promise((resolve, reject) => {
  wx[name]({ ...options, success: resolve, fail: reject });
});

const imageExtensions = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'heic'];
function desktop() {
  const platform = wx.getDeviceInfo?.().platform || wx.getSystemInfoSync?.().platform || '';
  return ['windows', 'mac', 'linux', 'devtools'].includes(platform.toLowerCase());
}
async function chooseDocuments({ count = 1, extensions } = {}) {
  const external = typeof wx.chooseExternalFile === 'function' && (!wx.canIUse || wx.canIUse('chooseExternalFile'));
  const images = !extensions || extensions.some(ext => imageExtensions.includes(ext));
  let source = external ? 'disk' : 'chat';
  if (!desktop()) {
    const sources = [['chat', '微信聊天'], ...(images ? [['album', '手机相册']] : []), ...(external ? [['disk', '手机文件']] : [])];
    source = sources.length === 1 ? sources[0][0] : sources[(await invoke('showActionSheet', { itemList: sources.map(item => item[1]) })).tapIndex][0];
  }
  let tempFiles;
  if (source === 'album') {
    const picked = await chooseImages({ count: Math.min(count, 9), sourceType: ['album'], sizeType: ['original'] });
    tempFiles = await Promise.all(picked.map(async (file, index) => {
      const info = await invoke('getImageInfo', { src: file.path });
      const ext = info.type === 'jpeg' ? 'jpg' : info.type;
      return { ...file, name: '图片-' + Date.now() + '-' + (index + 1) + '.' + ext };
    }));
  } else {
    const options = { count, type: images ? 'all' : 'file', ...(!images && extensions ? { extension: extensions } : {}) };
    const method = source === 'disk' ? 'chooseExternalFile' : 'chooseMessageFile';
    ({ tempFiles = [] } = await invoke(method, options));
  }
  return tempFiles.slice(0, count).map(file => {
    const path = file.path || file.tempFilePath;
    const name = file.name;
    const ext = typeof name === 'string' && /\.([^.]+)$/.exec(name)?.[1].toLowerCase();
    if (!path || !Number.isSafeInteger(file.size) || file.size < 1 || (!name || extensions && !extensions.includes(ext))) {
      throw new Error(extensions ? '请选择有效的文件，支持 ' + extensions.join('、') + '。' : '请选择有效文件。');
    }
    return { path, name, size: file.size };
  });
}

async function chooseImages({ count = 1, sourceType = ['album', 'camera'], sizeType = ['compressed'] } = {}) {
  const { tempFiles = [] } = await invoke('chooseMedia', { count, mediaType: ['image'], sourceType, sizeType });
  return tempFiles.map(file => ({ path: file.tempFilePath, size: file.size }));
}

async function upload(cloudPath, filePath) {
  const { fileID } = await wx.cloud.uploadFile({ cloudPath, filePath });
  if (!fileID) throw new Error('文件上传失败，请重试。');
  return fileID;
}

async function exportFile(filePath, fileName) {
  if (desktop() && typeof wx.saveFileToDisk === 'function') return invoke('saveFileToDisk', { filePath });
  if (typeof wx.shareFileMessage === 'function') return invoke('shareFileMessage', { filePath, fileName });
  throw new Error('当前微信版本不支持导出文件，请更新微信后重试。');
}

module.exports = { chooseDocuments, chooseImages, upload, exportFile };
