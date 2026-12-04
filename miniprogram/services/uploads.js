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
    tempFiles = picked.map(file => ({ ...file, type: 'image' }));
  } else {
    const options = { count, type: images ? 'all' : 'file', ...(!images && extensions ? { extension: extensions } : {}) };
    const method = source === 'disk' ? 'chooseExternalFile' : 'chooseMessageFile';
    ({ tempFiles = [] } = await invoke(method, options));
  }
  return Promise.all(tempFiles.slice(0, count).map(async (file, index) => {
    const path = file.path || file.tempFilePath;
    let name = file.name;
    if (images && path && file.type === 'image' && (!name || !/\.[^.]+$/.test(name) || /\.tmp$/i.test(name))) {
      const { type } = await invoke('getImageInfo', { src: path });
      const base = name ? name.replace(/\.tmp$/i, '') : '图片-' + Date.now() + '-' + (index + 1);
      name = base + '.' + (type === 'jpeg' ? 'jpg' : type);
    }
    const ext = typeof name === 'string' && /\.([^.]+)$/.exec(name)?.[1].toLowerCase();
    if (!path || !Number.isSafeInteger(file.size) || file.size < 1 || (!name || extensions && !extensions.includes(ext))) {
      throw new Error(extensions ? '请选择有效的文件，支持 ' + extensions.join('、') + '。' : '请选择有效文件。');
    }
    return { path, name, size: file.size };
  }));
}

async function chooseImages({ count = 1, sourceType = ['album', 'camera'], sizeType = ['compressed'] } = {}) {
  const { tempFiles = [] } = await invoke('chooseMedia', { count, mediaType: ['image'], sourceType, sizeType });
  return tempFiles.map(file => ({ path: file.tempFilePath, size: file.size }));
}

async function upload(cloudPath, filePath, onProgress) {
  // Avatars are account data and may be uploaded before membership approval.
  const businessFile = !cloudPath.startsWith('avatars/');
  const generation = async () => (await require('./access').sync('syncState')).state.businessGeneration || '';
  const before = businessFile ? await generation() : '';
  const { fileID } = onProgress ? await new Promise((resolve, reject) => {
    const task = wx.cloud.uploadFile({ cloudPath, filePath, success: resolve, fail: reject });
    task?.onProgressUpdate?.(onProgress);
    task?.then?.(resolve, reject);
  }) : await wx.cloud.uploadFile({ cloudPath, filePath });
  if (!fileID) throw new Error('文件上传失败，请重试。');
  if (businessFile) {
    try {
      if (await generation() !== before) throw new Error('上传期间系统已重置，请重新选择文件。');
    } catch (error) {
      await wx.cloud.deleteFile({ fileList: [fileID] }).catch(() => {});
      throw error;
    }
  }
  return fileID;
}

async function exportFile(filePath, fileName) {
  if (desktop() && typeof wx.saveFileToDisk === 'function') return invoke('saveFileToDisk', { filePath });
  if (typeof wx.shareFileMessage === 'function') return invoke('shareFileMessage', { filePath, fileName });
  throw new Error('当前微信版本不支持导出文件，请更新微信后重试。');
}

module.exports = { chooseDocuments, chooseImages, upload, exportFile };
