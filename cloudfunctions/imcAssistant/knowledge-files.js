const { createHash, randomUUID } = require('node:crypto');
const k = require('./knowledge-data');
const { visualOnly } = require('./knowledge-visual-files');
const { Readable, Transform } = require('node:stream');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const LIMIT = 12 * 1024 * 1024;
// Whole-document parsers materialize archives/pages in memory inside the index worker.
const fitsParser = file => file.size <= 32 * 1024 * 1024;
const textTypes = new Set(['txt', 'md', 'csv', 'tsv', 'json', 'jsonl', 'log', 'yaml', 'yml', 'xml']);
const canExtract = ext => textTypes.has(ext) || ['docx', 'xlsx', 'pdf'].includes(ext);
const stagedText = file => file.drive && textTypes.has(file.ext) && file.size > (file.ext === 'csv' ? 32 * 1024 * 1024 : 512 * 1024);
const FILE_TYPES = new Set(['docx', 'doc', 'pdf', 'md', 'txt', 'xlsx', 'csv', 'ppt', 'pptx', 'png', 'jpg', 'jpeg']);
const PREFIX = 'cloud://well-leopon-d5glrufc6e4fd4413.7765-well-leopon-d5glrufc6e4fd4413-1516940081/';
const BINARY = new Set(['doc', 'ppt', 'pptx', 'png', 'jpg', 'jpeg']);
const publicFile = file => ({ id: file._id || file.id, name: file.name, ...(file.drive ? { drive: true } : {}), size: file.size, ext: file.ext, indexState: file.indexState || 'pending' });

function csvRows(text) {
  const rows = [];
  let cells = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"' && quoted && text[i + 1] === '"') { cell += '"'; i++; }
    else if (char === '"' && (quoted || !cell)) quoted = !quoted;
    else if (!quoted && (char === ',' || char === '\n')) {
      cells.push(cell);
      cell = '';
      if (char === '\n') { rows.push(cells); cells = []; }
    } else if (char !== '\r' || quoted) cell += char;
  }
  if (quoted) throw new Error('Unclosed CSV field');
  if (cells.length || cell) rows.push([...cells, cell]);
  return rows;
}

function tableSections(rows, name, sheet) {
  const header = rows[0] || [];
  return rows.slice(1).flatMap((row, i) => {
    const cells = row.flatMap((value, index) => value == null || String(value).trim() === '' ? [] : [[
      k.clean(String(header[index] || `第${index + 1}列`), 60), k.clean(value instanceof Date ? value.toISOString().slice(0, 10) : String(value), 240)
    ]]);
    const text = cells.map(([column, value]) => `${column}=${value}`).join(' ｜ ');
    if (!text) return [];
    return k.split(text, `${name} 第${i + 2}行`).map((fragment, j) => j ? fragment : { ...fragment, cells, sheet });
  });
}

function checkArchive(bytes) {
  const entries = new (require('adm-zip'))(bytes).getEntries();
  if (!entries.length || entries.length > 2500 || entries.reduce((size, item) => size + item.header.size, 0) > 60 * 1024 * 1024) {
    throw new Error('Archive exceeds processing bounds');
  }
}

async function extract(file, bytes) {
  const name = file.name;
  if (BINARY.has(file.ext)) return [];
  if (file.ext === 'pdf') {
    const pdf = await import('unpdf');
    const document = await pdf.getDocumentProxy(new Uint8Array(bytes));
    try {
      const { text } = await pdf.extractText(document, { mergePages: false });
      return text.flatMap((page, index) => k.split(page, `${name} 第${index + 1}页`));
    } finally { await document.destroy(); }
  }
  if (file.ext === 'docx') {
    checkArchive(bytes);
    const mammoth = require('mammoth');
    const result = await mammoth.convertToHtml({ buffer: bytes }, { convertImage: mammoth.images.imgElement(async () => ({ src: '' })) });
    return k.split(k.textOf(result.value), name);
  }
  if (file.ext === 'xlsx') {
    checkArchive(bytes);
    const { default: readExcelFile } = await import('read-excel-file/node');
    const sheets = await readExcelFile(bytes);
    return sheets.flatMap(({ sheet, data }) => tableSections(data, `${name} · ${sheet}`, sheet));
  }
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch (_) { text = new TextDecoder('gb18030', { fatal: true }).decode(bytes); }
  return file.ext === 'csv' ? tableSections(csvRows(text), name, 'CSV') : k.split(text, name);
}

function allowedBytes(ext, bytes) {
  if (['docx', 'xlsx', 'pptx'].includes(ext)) return bytes.subarray(0, 2).toString() === 'PK';
  if (ext === 'pdf') return bytes.subarray(0, 1024).includes(Buffer.from('%PDF-'));
  if (ext === 'png') return bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
  if (ext === 'jpg' || ext === 'jpeg') return bytes.subarray(0, 3).toString('hex') === 'ffd8ff';
  if (ext === 'doc' || ext === 'ppt') return bytes.subarray(0, 8).toString('hex') === 'd0cf11e0a1b11ae1';
  return !bytes.includes(0);
}

module.exports = function files(db, cloud) {
  async function prepare(actor, event) {
    const name = k.clean(event.name, 120).replace(/[\\/\u0000-\u001f]/g, '');
    const drive = event.drive === true;
    const ext = /\.([a-z0-9]{1,16})$/i.exec(name)?.[1].toLowerCase() || 'bin';
    if (!name || !Number.isSafeInteger(event.size) || event.size < 1) {
      k.reject('INVALID_FILE', '请选择名称有效的非空文件。');
    }
    if (!drive && (!FILE_TYPES.has(ext) || event.size > LIMIT)) {
      k.reject('INVALID_FILE', '附件格式不支持或超过12 MB。');
    }
    const id = 'kf_' + k.hash(randomUUID());
    const path = `knowledge-uploads/${actor._id}/${id}.${ext}`;
    await db.collection(k.TABLE.files).doc(id).set({ data: { ownerId: actor._id, name, size: event.size, ext, path, drive,
      status: 'uploading', indexState: 'pending', createdMs: Date.now() } });
    return { file: { id, name, size: event.size, ext }, cloudPath: path };
  }

  async function signedURL(fileID) {
    const result = await cloud.getTempFileURL({ fileList: [{ fileID, maxAge: 300 }] });
    const file = result.fileList?.[0];
    if (file?.status !== 0 || !file.tempFileURL?.startsWith('https://')) k.reject('FILE_UNAVAILABLE', '文件暂时无法读取。');
    return file.tempFileURL;
  }

  async function finishDrive(actor, row) {
    const response = await fetch(await signedURL(PREFIX + row.path));
    if (!response.ok || Number(response.headers.get('content-length')) !== row.size) {
      await response.body?.cancel();
      k.reject('INVALID_FILE', '上传的文件大小发生变化。');
    }
    let bytes = 0;
    const hash = createHash('sha256');
    const meter = new Transform({ transform(chunk, encoding, next) {
      bytes += chunk.length;
      if (bytes > row.size) return next(new Error('FILE_TOO_LARGE'));
      hash.update(chunk);
      next(null, chunk);
    } });
    const source = Readable.fromWeb(response.body);
    const cloudPath = `knowledge-files/${row._id}-${randomUUID()}.${row.ext}`;
    const temp = path.join(os.tmpdir(), randomUUID() + '.drive');
    let uploaded;
    let redundant = false;
    try {
      await pipeline(source, meter, fs.createWriteStream(temp, { flags: 'wx', mode: 0o600 }));
      if (bytes !== row.size) k.reject('INVALID_FILE', '文件传输不完整。');
      const input = fs.createReadStream(temp);
      try { uploaded = await cloud.uploadFile({ cloudPath, fileContent: input }); }
      finally { input.destroy(); }
      if (!uploaded.fileID || bytes !== row.size) k.reject('INVALID_FILE', '文件传输不完整。');
      const sha256 = hash.digest('hex');
      const file = await db.runTransaction(async tx => {
        await k.member(tx, actor._id);
        const current = await k.read(tx, k.TABLE.files, row._id);
        if (!current || current.ownerId !== actor._id) k.reject('INVALID_FILE', '附件不可用。');
        if (current.status === 'ready') return current;
        const fields = { status: 'ready', indexState: canExtract(row.ext) || visualOnly(row.ext) ? 'pending' : 'attachment', sha256, fileID: uploaded.fileID };
        await tx.collection(k.TABLE.files).doc(row._id).update({ data: fields });
        return { ...current, ...fields };
      });
      redundant = file.fileID !== uploaded.fileID;
      await cloud.deleteFile({ fileList: [PREFIX + row.path] }).catch(() => {});
      return { file: publicFile(file) };
    } finally {
      source.destroy();
      meter.destroy();
      await fs.promises.rm(temp, { force: true });
      if (redundant) await cloud.deleteFile({ fileList: [uploaded.fileID] }).catch(() => {});
    }
  }

  async function finish(actor, event) {
    const row = k.fileId(event.fileId) && await k.read(db, k.TABLE.files, event.fileId);
    if (!row || row.ownerId !== actor._id || event.fileID !== PREFIX + row.path) k.reject('INVALID_FILE', '无法验证附件归属。');
    if (row.status === 'ready') return { file: publicFile(row) };
    if (row.drive) return finishDrive(actor, row);
    const { fileContent } = await cloud.downloadFile({ fileID: PREFIX + row.path });
    if (fileContent.length !== row.size || !allowedBytes(row.ext, fileContent)) k.reject('INVALID_FILE', '文件大小或实际格式与所选类型不符。');
    const cloudPath = `knowledge-files/${row._id}.${row.ext}`;
    const result = await cloud.uploadFile({ cloudPath, fileContent });
    if (!result.fileID) k.reject('UPLOAD_FAILED', '附件保存失败，请重试。');
    await k.member(db, actor._id);
    const indexState = BINARY.has(row.ext) && !visualOnly(row.ext) ? 'attachment' : 'pending';
    await db.collection(k.TABLE.files).doc(row._id).update({ data: { status: 'ready', fileID: result.fileID,
      sha256: createHash('sha256').update(fileContent).digest('hex'), indexState } });
    await cloud.deleteFile({ fileList: [PREFIX + row.path] }).catch(() => {});
    return { file: publicFile({ ...row, indexState }) };
  }

  async function download(actor, event) {
    const row = k.entryId(event.id) && await k.read(db, k.TABLE.entries, event.id);
    if (!k.live(row) || !row.files.some(file => file.id === event.fileId)) k.reject('NOT_FOUND', '附件不存在或已下架。');
    const file = await k.read(db, k.TABLE.files, event.fileId);
    if (!file || file.status !== 'ready' || !file.fileID || !Number.isSafeInteger(event.offset) || event.offset < 0 || event.offset >= file.size) {
      k.reject('NOT_FOUND', '附件不可用。');
    }
    if (file.drive) {
      await k.member(db, actor._id);
      return { url: await signedURL(file.fileID), total: file.size };
    }
    const { fileContent } = await cloud.downloadFile({ fileID: file.fileID });
    const current = await k.read(db, k.TABLE.entries, event.id);
    await k.member(db, actor._id);
    if (!k.live(current) || current.revision !== row.revision) k.reject('NOT_FOUND', '附件所在条目已变更，请重新打开。');
    const nextOffset = Math.min(file.size, event.offset + 512 * 1024);
    return { data: fileContent.subarray(event.offset, nextOffset).toString('base64'), nextOffset, total: file.size };
  }

  async function extractForIndex(file) {
    if (!canExtract(file.ext)) return { fragments: [], partial: false };
    if (file.drive && (!fitsParser(file) || stagedText(file))) return { fragments: [], partial: false };
    const { fileContent } = await cloud.downloadFile({ fileID: file.fileID });
    if (file.drive && !allowedBytes(file.ext, fileContent)) throw new Error('Invalid file content');
    return { fragments: await extract(file, fileContent), partial: false };
  }

  async function openText(file, progress) {
    const url = await signedURL(file.fileID);
    const unitSize = 64 * 1024;
    const count = Math.ceil(file.size / unitSize);
    return { count, close: async () => {}, async read(unit) {
      const start = unit * unitSize, end = Math.min(start + unitSize, file.size) - 1;
      const response = await fetch(url, { headers: { Range: 'bytes=' + start + '-' + end } });
      if (response.status !== 206 || response.headers.get('content-range') !== `bytes ${start}-${end}/${file.size}`) {
        await response.body?.cancel();
        throw new Error('Cloud storage did not return the requested range');
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length !== end - start + 1 || bytes.includes(0)) throw new Error('Invalid text range');
      const input = Buffer.concat([Buffer.from(progress.carry || '', 'base64'), bytes]);
      // Save an incomplete UTF-8/GB18030 character at the boundary for the next timer run.
      for (const encoding of progress.encoding ? [progress.encoding] : ['utf-8', 'gb18030']) {
        for (let tail = 0; tail <= (unit + 1 === count ? 0 : 3); tail++) {
          let text;
          try { text = new TextDecoder(encoding, { fatal: true }).decode(input.subarray(0, input.length - tail)); }
          catch (_) { continue; }
          return { text, images: [], checkpoint: { encoding: progress.encoding || (/[^\x00-\x7f]/.test(text) ? encoding : ''),
            carry: input.subarray(input.length - tail).toString('base64') } };
        }
      }
      throw new Error('Unsupported text encoding');
    } };
  }
  return { prepare, finish, download, extractForIndex, signedURL, openText };
};
module.exports.stagedText = stagedText;
module.exports.fitsParser = fitsParser;
module.exports.canExtract = canExtract;
module.exports.extract = extract;
module.exports.publicFile = publicFile;
module.exports.allowedBytes = allowedBytes;
module.exports.storagePrefix = PREFIX;
