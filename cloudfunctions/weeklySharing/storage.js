const { randomUUID } = require('node:crypto');
const https = require('node:https');
const MAX = 20 * 1024 * 1024; // In-memory reads for challenge files and legacy image rendering.
module.exports = (cloud, get = https.get) => {
  async function fileUrl(fileID) {
    const result = await cloud.getTempFileURL({ fileList: [fileID] });
    const file = (result.fileList || []).find(item => item.fileID === fileID && item.status === 0 && /^https:\/\//.test(item.tempFileURL));
    if (!file) throw new Error('File cannot be read');
    return file.tempFileURL;
  }
  async function bytes(fileID, offset, length, total) {
    const url = await fileUrl(fileID);
    return new Promise((resolve, reject) => {
      const last = offset + length - 1;
      const request = get(url, { headers: { Range: 'bytes=' + offset + '-' + last } }, response => {
        const chunks = []; let received = 0;
        const partial = total !== undefined;
        if (partial ? response.statusCode !== 206 || response.headers['content-range'] !== 'bytes ' + offset + '-' + last + '/' + total : ![200, 206].includes(response.statusCode)) {
          response.resume(); reject(new Error('Invalid file range')); return;
        }
        if (Number(response.headers['content-length']) > length) { response.destroy(); reject(new Error('File exceeds size limit')); return; }
        response.on('error', reject);
        response.on('aborted', () => reject(new Error('Incomplete file transfer')));
        response.on('data', chunk => {
          received += chunk.length;
          if (received > length) { response.destroy(); reject(new Error('File exceeds size limit')); return; }
          chunks.push(Buffer.from(chunk));
        });
        response.on('end', () => {
          if (partial && received !== length || !partial && response.statusCode === 206 && Number(String(response.headers['content-range']).split('/').pop()) !== received) {
            reject(new Error('Incomplete file transfer')); return;
          }
          resolve(Buffer.concat(chunks));
        });
      });
      request.on('error', reject);
      request.setTimeout(20000, () => request.destroy(new Error('File transfer timeout')));
    });
  }
  return {
    async openStream(fileID, size) {
      const url = await fileUrl(fileID);
      return new Promise((resolve, reject) => {
        const request = get(url, {}, response => {
          if (response.statusCode !== 200 || Number(response.headers['content-length']) !== size) {
            response.destroy(); reject(new Error('云端文件大小与上传记录不一致。')); return;
          }
          resolve(response);
        });
        request.on('error', reject);
        request.setTimeout(20000, () => request.destroy(new Error('文件传输超时。')));
      });
    },
    read: fileID => bytes(fileID, 0, MAX),
    async freeze(buffer, ext, stem = randomUUID()) {
      const cloudPath = 'sharing-files/' + stem + '.' + ext;
      const { fileID } = await cloud.uploadFile({ cloudPath, fileContent: buffer });
      if (typeof fileID !== 'string' || !fileID.startsWith('cloud://') || !fileID.endsWith('/' + cloudPath)) {
        throw new Error('云存储未确认原件上传。');
      }
      return fileID;
    },
    slice: (fileID, offset, length, total) => bytes(fileID, offset, length, total)
  };
};
