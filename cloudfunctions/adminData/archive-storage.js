const { promisify } = require('node:util');
const { fail } = require('./archive-frame');

module.exports = async function archiveStorage(storage, env) {
  await storage.environment.lazyInit();
  const config = storage.getStorageConfig(),
    cos = storage.getCos();
  if (config.env !== env) fail('备份存储环境不匹配。');
  const root = (config.basePath || '').replace(/^\/+|\/+$/g, '');
  const call = (method, key, options = {}) =>
    promisify(cos[method]).call(cos, {
      Bucket: config.bucket,
      Region: config.region,
      Key: root ? root + '/' + key : key,
      ...options
    });
  async function head(key) {
    try {
      const { headers } = await call('headObject', key);
      return { size: Number(headers['content-length']), etag: headers.etag };
    } catch (err) {
      if (err.statusCode !== 404) throw err;
      return null;
    }
  }
  async function begin(key) {
    const { cosFileId } = await storage.getUploadMetadata(key);
    const result = await call('multipartInit', key, { Headers: { 'x-cos-meta-fileid': cosFileId } });
    return result.UploadId;
  }
  async function complete(key, upload, parts) {
    try {
      await call('multipartComplete', key, {
        UploadId: upload,
        Parts: parts,
        Headers: { 'x-cos-forbid-overwrite': 'true' }
      });
      return true;
    } catch (err) {
      if (err.code !== 'FileAlreadyExists' && err.code !== 'NoSuchUpload') throw err;
      if (!(await head(key))) throw err;
      return false;
    }
  }
  return {
    head,
    begin,
    complete,
    list: async () =>
      (await storage.listDirectoryFiles(''))
        .filter((f) => !f.Key.startsWith('admin-backups/') && !f.Key.endsWith('/'))
        .map((f) => ({ key: f.Key, size: Number(f.Size), etag: f.ETag }))
        .sort((a, b) => a.key.localeCompare(b.key)),
    range: async (key, start, length, etag) => {
      if (!length) return Buffer.alloc(0);
      const { Body } = await call('getObject', key, {
        Range: 'bytes=' + start + '-' + (start + length - 1),
        IfMatch: etag
      });
      if (Body.length !== length) fail('文件在备份或导入过程中发生变化。');
      return Body;
    },
    part: async (key, upload, number, body) => {
      const result = await call('multipartUpload', key, { UploadId: upload, PartNumber: number, Body: body });
      return { PartNumber: number, ETag: result.ETag };
    },
    abort: (key, upload) =>
      call('multipartAbort', key, { UploadId: upload }).catch((err) => {
        if (err.code !== 'NoSuchUpload' && err.statusCode !== 404) throw err;
      }),
    put: (key, body) => call('putObject', key, { Body: body }),
    empty: async (key) => {
      const { cosFileId } = await storage.getUploadMetadata(key);
      try {
        await call('putObject', key, {
          Body: Buffer.alloc(0),
          Headers: { 'x-cos-meta-fileid': cosFileId, 'x-cos-forbid-overwrite': 'true' }
        });
        return true;
      } catch (err) {
        if (err.code !== 'FileAlreadyExists') throw err;
        return false;
      }
    },
    remove: (key) => call('deleteObject', key),
    url: async (key) => (await storage.getTemporaryUrl([{ cloudPath: key, maxAge: 600 }]))[0].url
  };
};
