const { promisify } = require('node:util');
const { randomUUID, createHash } = require('node:crypto');
const format = require('./export-format');

function reject(code, message) { throw Object.assign(new Error(message), { businessCode: code }); }
const folder = actor => 'admin-backups/imports/' + createHash('sha256').update(actor).digest('hex') + '/';
const prepare = actor => ({ ok: true, cloudPath: folder(actor) + randomUUID() + '.imcbak' });

async function addFile(storage, key, file, config) {
  const cos = storage.getCos();
  const params = { Bucket: config.bucket, Region: config.region,
    Key: [config.basePath, key].filter(Boolean).join('/').replace(/^\/+/, '').replace(/\/{2,}/g, '/') };
  try {
    await promisify(cos.headObject).call(cos, params);
    return false;
  } catch (error) { if (error.statusCode !== 404) throw error; }
  const metadata = await storage.getUploadMetadata(key);
  try {
    await promisify(cos.putObject).call(cos, { ...params, Body: Buffer.from(file.base64, 'base64'),
      Headers: { 'x-cos-forbid-overwrite': 'true', 'x-cos-meta-fileid': metadata.cosFileId } });
    return true;
  } catch (error) {
    if (error.code === 'FileAlreadyExists') return false;
    throw error;
  }
}

function revive(value) {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(revive);
  if (Object.keys(value).length === 1 && typeof value.$date === 'string') return new Date(value.$date);
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, revive(item)]));
}

async function restore({ actor, event, db, cloud, resources, envId, authorize, scope, privateTables, privatePrefixes }) {
  const key = event.cloudPath;
  if (typeof key !== 'string' || !key.startsWith(folder(actor)) || !/^[a-f0-9-]{36}\.imcbak$/.test(key.slice(folder(actor).length))) {
    reject('INVALID_INPUT', '请选择本次上传的备份文件。');
  }
  const { manager } = await resources();
  const storage = manager.storage;
  const files = await storage.listDirectoryFiles(key.slice(0, key.lastIndexOf('/') + 1));
  const stat = files.find(item => item.Key === key);
  if (!stat || !(Number(stat.Size) > 0 && Number(stat.Size) <= 64 * 1024 * 1024)) reject('INVALID_ARCHIVE', '备份不存在或过大。');
  const config = storage.getStorageConfig();
  const prefix = 'cloud://' + envId + '.' + config.bucket + '/';
  const { fileContent } = await cloud.downloadFile({ fileID: prefix + key });
  const sha256 = format.sha256(fileContent);
  const trusted = await db.collection('adminBackups').where({ sha256, status: 'ready', scopeVersion: scope }).limit(1).get();
  if (!trusted.data.length) reject('UNTRUSTED_BACKUP', '只可导入当前环境已登记且通过完整性校验的备份。');
  let archive;
  try { archive = format.decode(fileContent, event.password); }
  catch (_) { reject('INVALID_ARCHIVE', '备份密码错误或文件已损坏。'); }
  if (archive.envId !== envId || archive.scope?.version !== scope) reject('WRONG_SCOPE', '备份环境或范围不匹配。');
  const rows = [];
  for (const collection of archive.collections) {
    if (privateTables.has(collection.name) || collection.name === 'adminBackups') reject('WRONG_SCOPE', '包含不可导入的数据。');
    for (const row of collection.documents) {
      if (row._id == null || (collection.name === 'teamMessages' && row.kind === 'finance')) reject('WRONG_SCOPE', '记录不在恢复范围。');
      rows.push({ table: collection.name, row });
    }
  }
  for (const file of archive.files) {
    if (file.fileID !== prefix + file.key || ['admin-backups/', ...privatePrefixes].some(dir => file.key.startsWith(dir))) reject('WRONG_SCOPE', '附件路径不在恢复范围。');
  }
  const total = rows.length + archive.files.length;
  if (event.action === 'inspectImport') return { ok: true, sha256, documents: rows.length, files: archive.files.length, total };
  let next = event.offset;
  if (event.sha256 !== sha256 || !Number.isSafeInteger(next) || next < 0 || next > total) reject('INVALID_INPUT', '请重新校验备份。');
  let added = 0;
  if (next < archive.files.length) {
    await authorize(actor);
    const file = archive.files[next++];
    if (await addFile(storage, file.key, file, config)) added++;
  } else if (next < total) {
    const batch = rows.slice(next - archive.files.length, next - archive.files.length + 20);
    added = await db.runTransaction(async tx => {
      await authorize(actor, tx);
      const missing = [];
      for (const { table, row } of batch) {
        const ref = tx.collection(table).doc(row._id);
        const { data } = await ref.get();
        if (!data || (Array.isArray(data) && !data.length)) missing.push({ ref, row, table });
      }
      for (const { ref, row, table } of missing) {
        const { _id, ...fields } = row;
        if (table === 'teamMessages') {
          fields.mailDone = true;
          fields.mailDue = Number.MAX_SAFE_INTEGER;
          fields.mailPending = [];
          fields.mailToken = '';
        }
        await ref.set({ data: revive(fields) });
      }
      return missing.length;
    });
    next += batch.length;
  }
  return { ok: true, next, total, added };
}
module.exports = { prepare, restore, revive, folder };
