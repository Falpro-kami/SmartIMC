const { randomBytes, randomUUID } = require('node:crypto');
const frame = require('./archive-frame');
const format = require('./export-format');
const { revive, folder } = require('./restore');
const { fail } = frame;
const excluded = new Set(['mobileUploads', 'adminBackups', 'teamSecurity', 'teamSync', 'teamSyncAccess']);
const doc = (result) => (Array.isArray(result.data) ? result.data[0] : result.data);
const archivePath = (id) => 'admin-backups/' + id + '.imcbak';
const planPath = (id) => 'admin-backups/' + id + '.plan';
const digest = (value) => format.sha256(Buffer.from(JSON.stringify(value)));

module.exports = function fullBackup({ db, envId, authorize, storage, tableNames, now = Date.now }) {
  const jobs = db.collection('adminBackups');
  async function rootKey() {
    return db.runTransaction(async (tx) => {
      const ref = tx.collection('teamSecurity').doc('archive-encryption-v6');
      const row = doc(await ref.get());
      if (row) return row.secret;
      const secret = randomBytes(32).toString('hex');
      await ref.set({ data: { secret } });
      return secret;
    });
  }
  const publicState = (row) => ({
    ok: true,
    id: row.id,
    step: row.step,
    status: row.status,
    documents: row.documentCount,
    files: row.fileCount,
    bytes: row.bytes,
    offset: row.position || 0,
    added: row.added || 0,
    phase: row.phase,
    ...(row.status === 'ready'
      ? {
          backup: {
            id: row.id,
            status: 'ready',
            createdAt: row.createdAt,
            bytes: row.bytes,
            collectionCount: row.collectionCount,
            documentCount: row.documentCount,
            fileCount: row.fileCount,
            scopeVersion: 6,
            canExport: true
          }
        }
      : {})
  });
  async function start(actor, e) {
    const id = 'backup_' + randomUUID(),
      salt = randomBytes(16);
    const key = frame.key(await rootKey(), e.password, salt, envId);
    const files = await storage.list(),
      tables = (await tableNames()).filter((n) => !excluded.has(n));
    for (const file of files) {
      format.safeName(file.key);
      if (!Number.isSafeInteger(file.size) || file.size < 0 || !file.etag) fail('云存储文件清单不完整。');
    }
    const plan = { files, tables };
    const encoded = frame.encode(plan, key, salt, 0, true);
    const upload = await storage.begin(archivePath(id));
    const row = {
      id,
      actor,
      status: 'building',
      scopeVersion: 6,
      createdAt: now(),
      step: 0,
      phase: 'files',
      planBytes: encoded.length,
      planHash: digest(plan),
      salt: salt.toString('hex'),
      check: digest(key.toString('hex')),
      fileIndex: 0,
      fileOffset: 0,
      tableIndex: 0,
      after: null,
      scanHash: '',
      originalHash: '',
      previous: '',
      parts: [],
      upload,
      bytes: 0,
      documentCount: 0,
      fileCount: files.length,
      collectionCount: tables.length
    };
    try {
      await storage.put(planPath(id), encoded);
      await db.runTransaction(async (tx) => {
        await authorize(actor, tx);
        if (doc(await tx.collection('teamSecurity').doc('business-reset').get())) fail('系统正在重置。');
        const lock = tx.collection('adminBackups').doc('active_' + actor);
        const active = doc(await lock.get());
        if (active?.id) fail('已有未完成的备份，请刷新后继续或取消。');
        await lock.set({ data: { id } });
        await tx.collection('adminBackups').doc(id).set({ data: row });
      });
    } catch (err) {
      await storage.abort(archivePath(id), upload);
      await storage.remove(planPath(id));
      throw err;
    }
    return publicState(row);
  }
  async function advance(actor, e, work) {
    if (!/^(backup_|import_)[a-f0-9-]{36}$/.test(e.id || '') || !Number.isSafeInteger(e.step)) fail('任务编号无效。');
    const lease = randomUUID();
    const state = await db.runTransaction(async (tx) => {
      await authorize(actor, tx);
      if (doc(await tx.collection('teamSecurity').doc('business-reset').get())) fail('系统正在重置。');
      const ref = tx.collection('adminBackups').doc(e.id),
        row = doc(await ref.get());
      if (!row || row.actor !== actor) fail('找不到本人的备份任务。');
      if (row.step !== e.step || ['ready', 'restored'].includes(row.status)) return { reply: publicState(row) };
      if (row.until > now()) fail('此任务正在处理，请稍后继续。');
      await ref.update({ data: { lease, until: now() + 90000 } });
      delete row._id;
      return { row };
    });
    if (state.reply) return state.reply;
    const row = state.row;
    try {
      const key = frame.key(await rootKey(), e.password, Buffer.from(row.salt, 'hex'), envId);
      if (digest(key.toString('hex')) !== row.check) fail('备份密码不匹配。');
      await work(row, key);
      await db.runTransaction(async (tx) => {
        await authorize(actor, tx);
        const ref = tx.collection('adminBackups').doc(e.id);
        if (
          doc(await ref.get())?.lease !== lease ||
          doc(await tx.collection('teamSecurity').doc('business-reset').get())
        )
          fail('任务状态已变化。');
        if (row.status === 'ready')
          await tx
            .collection('adminBackups')
            .doc('active_' + actor)
            .remove();
        if (row.status === 'restored') {
          const token = randomUUID();
          await tx
            .collection('teamSync')
            .doc('IMC')
            .update({
              data: {
                home: token,
                messages: token,
                members: token,
                weekly: token,
                approvals: token,
                businessGeneration: token
              }
            });
        }
        await ref.set({ data: { ...row, step: ++row.step, lease: '', until: 0 } });
      });
      if (row.status === 'ready') await storage.remove(planPath(row.id)).catch(() => {});
      return publicState(row);
    } catch (err) {
      await db
        .runTransaction(async (tx) => {
          const ref = tx.collection('adminBackups').doc(e.id);
          if (doc(await ref.get())?.lease === lease) await ref.update({ data: { lease: '', until: 0 } });
        })
        .catch(() => {});
      throw err;
    }
  }
  async function build(row, key) {
    if (row.status !== 'building') fail('任务类型不匹配。');
    const packed = await storage.range(planPath(row.id), 0, row.planBytes);
    const h = packed.subarray(0, frame.HEADER);
    const plan = frame.decode(h, packed.subarray(frame.HEADER), key);
    const ops = [];
    let size = 0,
      done = false;
    const deadline = now() + 5000;
    do {
      if (row.phase === 'files') {
        const f = plan.files[row.fileIndex];
        if (!f) {
          row.phase = 'records';
          continue;
        }
        const length = Math.min(f.size - row.fileOffset, frame.SLICE);
        const data = await storage.range(f.key, row.fileOffset, length, f.etag);
        ops.push({ file: f.key, offset: row.fileOffset, size: f.size, data: data.toString('base64') });
        row.fileOffset += length;
        size += length + 256;
        if (row.fileOffset === f.size) {
          row.fileOffset = 0;
          row.fileIndex++;
        }
      } else {
        const table = plan.tables[row.tableIndex];
        if (!table) {
          if (row.phase === 'records') {
            row.originalHash = row.scanHash;
            row.scanHash = '';
            row.tableIndex = 0;
            row.after = null;
            row.phase = 'verify';
            continue;
          }
          const current = { files: await storage.list(), tables: (await tableNames()).filter((n) => !excluded.has(n)) };
          if (row.scanHash !== row.originalHash || digest(current) !== row.planHash)
            fail('备份期间业务数据发生变化，请重新创建。');
          done = true;
          break;
        }
        const collection = db.collection(table);
        const query = row.after == null ? collection : collection.where({ _id: db.command.gt(row.after) });
        const { data } = await query.orderBy('_id', 'asc').limit(10).get();
        const rows = [];
        let count = 0;
        for (const item of data) {
          const json = format.json(item);
          row.scanHash = digest([row.scanHash, table, format.sha256(Buffer.from(json))]);
          row.after = item._id;
          count++;
          if (row.phase === 'records') {
            rows.push(JSON.parse(json));
            size += Buffer.byteLength(json);
            row.documentCount++;
            if (size >= frame.SLICE) break;
          }
        }
        if (rows.length) ops.push({ table, rows });
        if (data.length < 10 && count === data.length) {
          row.after = null;
          row.tableIndex++;
        }
      }
    } while (size < frame.SLICE && now() < deadline);
    if (!ops.length && !done) return;
    const seq = row.parts.length + 1;
    const data = frame.encode(
      { ops, previous: row.previous, done, documents: row.documentCount, files: row.fileCount },
      key,
      Buffer.from(row.salt, 'hex'),
      seq,
      done
    );
    const dest = archivePath(row.id);
    // Completion can precede the final database checkpoint on a network retry.
    if (!done || !(await storage.head(dest))) {
      row.parts.push(await storage.part(dest, row.upload, seq, data));
      if (done) await storage.complete(dest, row.upload, row.parts);
    }
    row.bytes += data.length;
    row.previous = format.sha256(data.subarray(0, frame.HEADER));
    if (done) {
      const stat = await storage.head(dest);
      if (stat?.size !== row.bytes) fail('备份文件长度校验失败。');
      row.status = 'ready';
      row.parts = [];
      row.phase = 'done';
    }
  }
  async function readFrame(row, key) {
    const h = await storage.range(row.path, row.position, frame.HEADER, row.etag),
      info = frame.header(h);
    if (info.salt.toString('hex') !== row.salt || info.seq !== row.seq || row.position + info.bytes > row.bytes)
      fail('备份分段不连续。');
    const data = await storage.range(row.path, row.position + frame.HEADER, info.bytes - frame.HEADER, row.etag);
    if (data.subarray(info.length).some((byte) => byte !== 0)) fail('备份分段已损坏。');
    const value = frame.decode(h, data.subarray(0, info.length), key);
    if (value.previous !== row.previous || value.done !== (row.position + info.bytes === row.bytes))
      fail('备份不完整或顺序错误。');
    return { value, bytes: info.bytes, hash: format.sha256(h) };
  }
  async function open(actor, e) {
    if (
      typeof e.cloudPath !== 'string' ||
      !e.cloudPath.startsWith(folder(actor)) ||
      !/^[a-f0-9-]{36}\.imcbak$/.test(e.cloudPath.slice(folder(actor).length))
    )
      fail('请选择本次上传的文件。');
    const stat = await storage.head(e.cloudPath);
    if (!stat || stat.size < frame.HEADER) fail('备份文件不存在或不完整。');
    const h = await storage.range(e.cloudPath, 0, frame.HEADER, stat.etag);
    if (!h.subarray(0, 8).equals(frame.MAGIC)) return { ok: true, legacy: true };
    const { salt } = frame.header(h),
      key = frame.key(await rootKey(), e.password, salt, envId);
    const row = {
      id: 'import_' + randomUUID(),
      actor,
      path: e.cloudPath,
      etag: stat.etag,
      bytes: stat.size,
      status: 'checking',
      step: 0,
      position: 0,
      seq: 1,
      previous: '',
      salt: salt.toString('hex'),
      check: digest(key.toString('hex')),
      documentCount: 0,
      fileCount: 0,
      added: 0
    };
    await readFrame(row, key);
    await jobs.doc(row.id).set({ data: row });
    return publicState(row);
  }
  async function addRows(actor, table, rows) {
    if (excluded.has(table)) fail('备份中含有保留集合。');
    return db.runTransaction(async (tx) => {
      await authorize(actor, tx);
      if (doc(await tx.collection('teamSecurity').doc('business-reset').get())) fail('系统正在重置。');
      const missing = [];
      for (const row of rows) {
        const { _id, ...fields } = row,
          ref = tx.collection(table).doc(_id);
        if (!doc(await ref.get())) {
          if (table === 'teamMessages')
            Object.assign(fields, { mailDone: true, mailPending: [], mailDue: Number.MAX_SAFE_INTEGER, mailToken: '' });
          missing.push({ ref, data: revive(fields) });
        }
      }
      for (const { ref, data } of missing) await ref.set({ data });
      return missing.length;
    });
  }
  async function addFile(row, op) {
    if (op.offset === 0) {
      const skip = !!(await storage.head(op.file));
      row.currentFile = {
        path: op.file,
        skip,
        upload: !skip && op.size > 0 ? await storage.begin(op.file) : '',
        parts: []
      };
    }
    const f = row.currentFile;
    if (!f || f.path !== op.file) fail('附件分段不匹配。');
    const data = Buffer.from(op.data, 'base64'),
      last = op.offset + data.length === op.size;
    if (op.offset && !f.skip && (await storage.head(op.file))) {
      await storage.abort(op.file, f.upload);
      f.skip = true;
    }
    if (!f.skip) {
      if (op.size === 0) {
        if (await storage.empty(op.file)) row.added++;
      } else {
        f.parts.push(await storage.part(op.file, f.upload, f.parts.length + 1, data));
        if (last && (await storage.complete(op.file, f.upload, f.parts))) row.added++;
      }
    }
    if (last) row.currentFile = null;
  }
  async function read(row, key, apply) {
    if (!['checking', 'checked', 'restoring'].includes(row.status) || (row.status === 'checking') === apply)
      fail('请先校验并确认导入。');
    const { value, bytes, hash } = await readFrame(row, key);
    for (const op of value.ops) {
      if (op.table) {
        if (apply) row.added += await addRows(row.actor, op.table, op.rows);
      } else {
        format.safeName(op.file);
        if (op.file.startsWith('admin-backups/')) fail('附件路径无效。');
        if (apply) await addFile(row, op);
      }
    }
    row.position += bytes;
    row.previous = hash;
    row.seq++;
    if (value.done) {
      row.documentCount = value.documents;
      row.fileCount = value.files;
      row.status = apply ? 'restored' : 'checked';
      if (!apply) {
        row.position = 0;
        row.previous = '';
        row.seq = 1;
      }
    } else if (apply) row.status = 'restoring';
  }
  return async (actor, e) => {
    if (e.action === 'fullDiscard') {
      if (!/^(backup_|import_)[a-f0-9-]{36}$/.test(e.id || '')) fail('任务编号无效。');
      const old = await db.runTransaction(async (tx) => {
        await authorize(actor, tx);
        const ref = tx.collection('adminBackups').doc(e.id),
          row = doc(await ref.get());
        if (!row || row.actor !== actor || row.status === 'ready') return null;
        if (row.until > now()) fail('正在处理当前分段，请稍后再取消。');
        if (row.status === 'building')
          await tx
            .collection('adminBackups')
            .doc('active_' + actor)
            .remove();
        await ref.remove();
        return row;
      });
      if (old?.status === 'building') {
        await storage.abort(archivePath(old.id), old.upload);
        await storage.remove(planPath(old.id)).catch(() => {});
      }
      if (old?.currentFile?.upload) await storage.abort(old.currentFile.path, old.currentFile.upload);
      return { ok: true };
    }
    if (e.action === 'fullStart') return start(actor, e);
    if (e.action === 'fullOpen') return open(actor, e);
    if (e.action === 'fullUrl') {
      const row = doc(await jobs.doc(e.id).get());
      if (row?.status !== 'ready' || row.scopeVersion !== 6) fail('备份尚未就绪。');
      return { ok: true, url: await storage.url(archivePath(row.id)), bytes: row.bytes };
    }
    if (e.action === 'fullBuild') return advance(actor, e, build);
    if (['fullCheck', 'fullApply'].includes(e.action))
      return advance(actor, e, (row, key) => read(row, key, e.action === 'fullApply'));
    fail('未知备份操作。');
  };
};
