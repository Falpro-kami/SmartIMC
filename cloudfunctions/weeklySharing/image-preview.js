const { createHash } = require('node:crypto');
const { dimensions } = require('./cover');
const policy = require('./policy');

const isPreviewId = id => typeof id === 'string' && /^sp_[a-f0-9]{32}$/.test(id);
const supported = file => ['png', 'jpg', 'jpeg'].includes(file.ext);
const previewId = file => 'sp_' + file.id.slice(3);
const digest = (bytes, algorithm) => createHash(algorithm).update(bytes).digest('hex');

module.exports = function imagePreviews(db, storage) {
  async function cached(taskId, original) {
    const { data } = await db.collection('sharingFiles').doc(previewId(original)).get();
    const row = Array.isArray(data) ? data[0] : data;
    if (row?.teamId === 'IMC' && row.taskId === taskId && row.sourceId === original.id &&
        row.sourceHash === original.sha256 && row.fileID && row.size > 0) return row;
    return null;
  }

  async function ensure(taskId, original) {
    const existing = await cached(taskId, original);
    if (existing) return existing;
    const bytes = await storage.read(original.fileID);
    if (bytes.length !== original.size || digest(bytes, 'sha256') !== original.sha256) throw new Error('分享原图校验失败。');
    const size = dimensions(bytes, original.ext);
    // PNG conversion expands pixels in memory. The original remains available at full resolution.
    if (!size || !size.every(n => n > 0) || original.ext === 'png' && size[0] * size[1] > 20000000) {
      throw new Error('原图尺寸不适合生成兼容预览。');
    }
    const { PDFDocument } = require('pdf-lib');
    const pdf = await PDFDocument.create({ updateMetadata: false });
    const image = original.ext === 'png' ? await pdf.embedPng(bytes) : await pdf.embedJpg(bytes);
    const scale = Math.min(1, 1440 / Math.max(image.width, image.height));
    const width = image.width * scale, height = image.height * scale;
    pdf.addPage([width, height]).drawImage(image, { x: 0, y: 0, width, height });
    const content = Buffer.from(await pdf.save({ useObjectStreams: false }));
    const id = previewId(original);
    // Concurrent readers generate the same private object; neither can delete the other's copy.
    const fileID = await storage.freeze(content, 'pdf', id + '-' + original.sha256 + '-v1');
    const preview = { id, teamId: 'IMC', taskId, sourceId: original.id, sourceHash: original.sha256,
      name: original.name.replace(/\.(png|jpe?g)$/i, '') + '（预览）.pdf', ext: 'pdf', size: content.length,
      fileID, sha1: digest(content, 'sha1'), sha256: digest(content, 'sha256') };
    await db.collection('sharingFiles').doc(id).set({ data: preview });
    return preview;
  }

  async function forOldViewer(task) {
    const files = [];
    for (const original of task.submission.files) {
      let file = original;
      if (supported(original)) {
        try { file = await ensure(task._id, original); }
        catch (error) {
          // A missing or unsupported historical image must not hide the other attachments.
          console.warn('Weekly sharing PDF preview unavailable', original.id, error.code || error.name);
        }
      }
      files.push(policy.fileView(file));
    }
    return files;
  }
  return { cached, forOldViewer };
};
module.exports.isPreviewId = isPreviewId;
module.exports.supported = supported;
