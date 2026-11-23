const { randomUUID } = require('node:crypto');
const k = require('./knowledge-data');
const documents = require('./knowledge-files');
const visual = require('./knowledge-visual-files');
const { describe } = require('./vision');

const TYPES = new Set(['docx', 'pdf', 'txt', 'md', 'xlsx', 'csv', 'pptx']);
const LIMIT = 12 * 1024 * 1024;
const invalid = () => k.reject('INVALID_CHAT_FILE', '请选择 12 MB 以内的 Word、PDF、PPTX、Excel 或文本文件。');

function draft(memberId, threadId, turnId, event) {
  const name = k.clean(event?.name, 120).replace(/[\\/\u0000-\u001f]/g, '');
  const ext = name.split('.').pop().toLowerCase();
  const size = event?.size;
  if (!name || !TYPES.has(ext) || !Number.isSafeInteger(size) || size < 1 || size > LIMIT) invalid();
  const cloudPath = `assistant-uploads/${memberId}/${threadId}/${turnId}.${ext}`;
  return { name, size, ext, cloudPath, fileID: documents.storagePrefix + cloudPath };
}

async function readDocument(apiKey, file, bytes, question, page, signal) {
  let chunks = file.ext === 'pptx' || file.ext === 'pdf' && page ? [] : await documents.extract(file, bytes);
  if (file.ext === 'pptx' || file.ext === 'pdf' && (page || !chunks.length)) {
    const source = await visual.open(file, bytes);
    try {
      if (page > source.count) return [];
      const label = index => `${file.name} 第${index + 1}${file.ext === 'pptx' ? '张' : '页'}`;
      const indexes = page ? [page - 1] : file.ext === 'pptx' ? Array.from({ length: source.count }, (_, index) => index) : [0];
      const selected = [];
      for (const index of indexes) {
        signal?.throwIfAborted();
        const part = await source.read(index, { textOnly: !page, includeText: true });
        const snippet = part.images.length ? await describe(apiKey, part.images, question, signal) : '';
        selected.push(...k.split([part.text, snippet].filter(Boolean).join('\n'), label(index)));
      }
      if (!page && !selected.length && source.count && file.ext === 'pptx') {
        const first = await source.read(0);
        if (first.images.length) selected.push(...k.split(await describe(apiKey, first.images, question, signal), label(0)));
      }
      chunks = selected;
    } finally { await source.close(); }
  }
  const words = k.terms(question);
  return chunks.map((chunk, index) => {
    const tokens = new Set(k.terms(chunk.text));
    return { chunk, index, score: words.filter(word => tokens.has(word)).length };
  }).sort((a, b) => b.score - a.score || a.index - b.index).map(item => item.chunk);
}

module.exports = function createFiles(cloud) {
  async function load(fileID) {
    const { fileContent } = await cloud.downloadFile({ fileID });
    return Buffer.from(fileContent);
  }
  async function loadDraft(file) {
    let bytes;
    try { bytes = await load(file.fileID); }
    catch (_) { k.reject('CHAT_FILE_UPLOAD_MISSING', '文件尚未上传成功，请重试。'); }
    if (bytes.length !== file.size || !documents.allowedBytes(file.ext, bytes)) invalid();
    return bytes;
  }
  async function save(threadId, file, bytes) {
    const { fileID } = await cloud.uploadFile({ cloudPath: `assistant-files/${threadId}/${randomUUID()}.${file.ext}`, fileContent: bytes });
    if (!fileID) k.reject('CHAT_FILE_SAVE_FAILED', '文件保存失败，请重试。');
    return { fileID, name: file.name, size: file.size, ext: file.ext };
  }
  return { draft, load, loadDraft, save, readDocument };
};
