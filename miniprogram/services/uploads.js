const invoke = (name, options) => new Promise((resolve, reject) => {
  wx[name]({ ...options, success: resolve, fail: reject });
});

async function chooseDocuments({ count = 1, extensions }) {
  let method = 'chooseMessageFile';
  if (typeof wx.chooseExternalFile === 'function') {
    const { tapIndex } = await invoke('showActionSheet', { itemList: ['从本机文件选择', '从微信聊天选择'] });
    if (tapIndex === 0) method = 'chooseExternalFile';
  }
  const options = { count, type: !extensions && method === 'chooseMessageFile' ? 'all' : 'file', ...(extensions ? { extension: extensions } : {}) };
  const { tempFiles = [] } = await invoke(method, options).catch(error => {
    if (method !== 'chooseExternalFile' || !/not supported|not implemented|function not exist|api not found/i.test(error?.errMsg || '')) throw error;
    return invoke('chooseMessageFile', { ...options, type: extensions ? 'file' : 'all' });
  });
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

module.exports = { chooseDocuments, chooseImages, upload };
