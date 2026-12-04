const {promisify} = require('node:util');

function reject(message) { throw Object.assign(new Error(message), {businessCode: 'DRIVE_COPY_FAILED'}); }

// Only the server can call this worker. Keys come from the member's reserved upload.
module.exports = async function copyDrive(db, storage, env, fileId, ownerId) {
  if (!/^kf_[a-f0-9]{32}$/.test(fileId) || !/^user_[a-f0-9]{32}$/.test(ownerId)) reject('云盘上传记录无效。');
  const {data} = await db.collection('knowledgeFiles').doc(fileId).get();
  const row = Array.isArray(data) ? data[0] : data;
  if (!row?.drive || row.ownerId !== ownerId || !/^[a-z0-9]{1,16}$/.test(row.ext) ||
      row.path !== `knowledge-uploads/${ownerId}/${fileId}.${row.ext}`) reject('无法确认文件归属。');
  await storage.environment.lazyInit();
  const config = storage.getStorageConfig();
  if (config.env !== env) reject('云盘环境不匹配。');
  const cos = storage.getCos(), location = {Bucket: config.bucket, Region: config.region};
  const key = path => [config.basePath, path].filter(Boolean).join('/').replace(/^\/+/, '').replace(/\/{2,}/g, '/');
  const target = `knowledge-files/${fileId}.${row.ext}`;
  const destination = {...location, Key: key(target)};
  const head = promisify(cos.headObject).bind(cos);
  let stat;
  try { stat = await head(destination); } catch (e) { if (e.statusCode !== 404) throw e; }
  if (!stat) {
    const source = {...location, Key: key(row.path)};
    let original;
    try { original = await head(source); } catch (e) {
      if (e.statusCode === 404) reject('云存储中没有完整文件，请重新上传。');
      throw e;
    }
    if (Number(original.headers['content-length']) !== row.size) reject('云端文件大小与所选文件不符，请重新上传。');
    const metadata = await storage.getUploadMetadata(target);
    if (!metadata.cosFileId) reject('无法登记存储对象，请重试。');
    const copy = { ...destination, CopySource: `${config.bucket}.cos.${config.region}.myqcloud.com/${source.Key}`,
      CopySliceSize: 5 * 1024 ** 3, Headers: {'x-cos-metadata-directive': 'Replaced',
        'x-cos-meta-fileid': metadata.cosFileId, 'x-cos-forbid-overwrite':'true', 'x-cos-copy-source-if-match': original.headers.etag} };
    try { await promisify(cos.sliceCopyFile).call(cos, copy); }
    catch (e) { if (e.code !== 'FileAlreadyExists') throw e; }
    stat = await head(destination);
  }
  if (!stat.headers.etag || Number(stat.headers['content-length']) !== row.size) reject('云端副本校验失败，请重试。');
  return {ok:true, fileID: `cloud://${env}.${config.bucket}/${target}`, fingerprint: 'cos:' + stat.headers.etag + ':' + row.size};
};
