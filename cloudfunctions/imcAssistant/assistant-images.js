const { createHash, randomUUID } = require('node:crypto');
const { imageType, jpeg, describe } = require('./vision');
const { storagePrefix } = require('./knowledge-files');
const MAX_BYTES = 2 * 1024 * 1024;

function checkedImage(bytes) {
  if (!bytes.length || bytes.length > MAX_BYTES || !imageType(bytes)) return null;
  return { bytes, hash: createHash('sha256').update(bytes).digest('hex') };
}

function parse(input) {
  if (typeof input !== 'string' || !input || input.length > 4 * Math.ceil(MAX_BYTES / 3) ||
    input.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(input)) return null;
  return checkedImage(Buffer.from(input, 'base64'));
}

module.exports = function assistantImages(cloud) {
  async function save(threadId, bytes) {
    const { fileID } = await cloud.uploadFile({ cloudPath: `assistant-images/${threadId}/${randomUUID()}.jpg`, fileContent: bytes });
    if (!fileID) throw new Error('CHAT_IMAGE_UPLOAD_FAILED');
    return fileID;
  }

  async function load(fileID) {
    const { fileContent } = await cloud.downloadFile({ fileID });
    return Buffer.from(fileContent);
  }

  function draft(memberId, threadId, turnId) {
    const cloudPath = `assistant-uploads/${memberId}/${threadId}/${turnId}.img`;
    return { cloudPath, fileID: storagePrefix + cloudPath };
  }

  async function loadDraft(file) {
    let bytes;
    try { bytes = await load(file.fileID); }
    catch (_) { throw Object.assign(new Error('图片尚未上传成功，请重试。'), { businessCode: 'CHAT_IMAGE_UPLOAD_MISSING' }); }
    return checkedImage(bytes);
  }

  async function urls(fileList) {
    if (!fileList.length) return new Map();
    try {
      const result = await cloud.getTempFileURL({ fileList });
      return new Map((result.fileList || []).filter(item => item.status === 0 && item.tempFileURL)
        .map(item => [item.fileID, item.tempFileURL]));
    } catch (_) { return new Map(); }
  }

  async function remove(fileList) {
    if (!fileList.length) return;
    const result = await cloud.deleteFile({ fileList });
    if ((result.fileList || []).some(item => item.status !== 0 && item.status !== -503003)) {
      throw new Error('CHAT_IMAGE_DELETE_FAILED');
    }
  }

  return { parse, draft, loadDraft, normalize: jpeg, inspect: describe, save, load, urls, remove };
};
