const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const covers = require('./cover');
const { signature } = require('./challenge-formats');
const { reject } = require('./policy');

function validate(bytes, file) {
  const valid = covers.attachmentExtensions.includes(file.ext)
    ? covers.validAttachment(bytes, file.ext, file.size) : signature(bytes, file.ext);
  if (!valid) reject('INVALID_FILE', '文件内容与格式不匹配。');
}

// JPEG metadata may span many APP segments before its frame header.
async function header(handle, file) {
  const read = async (offset, length) => {
    const buffer = Buffer.alloc(Math.min(length, file.size - offset));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
    return buffer.subarray(0, bytesRead);
  };
  const first = await read(0, 512);
  if (!['jpg', 'jpeg'].includes(file.ext) || first.readUInt16BE(0) !== 0xffd8) return first;
  let offset = 2;
  while (offset + 4 <= file.size) {
    const segment = await read(offset, 4);
    if (segment[0] !== 255 || segment[1] === 217 || segment[1] === 218) break;
    if (segment[1] === 255) { offset++; continue; }
    const length = segment.readUInt16BE(2);
    if (length < 2 || offset + length + 2 > file.size) break;
    if ([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(segment[1])) {
      return Buffer.concat([first.subarray(0, 2), await read(offset, length + 2)]);
    }
    offset += length + 2;
  }
  return first;
}

module.exports = async function archiveUpload(storage, source, file) {
  const sha1 = createHash('sha1'), sha256 = createHash('sha256');
  let fileID;
  // The threshold selects a transfer method. Both paths preserve the complete original.
  if (file.size <= 8 * 1024 * 1024) {
    const bytes = await storage.read(source);
    if (bytes.length !== file.size) reject('INVALID_FILE', '文件内容与上传大小不匹配。');
    validate(bytes, file);
    sha1.update(bytes); sha256.update(bytes);
    fileID = await storage.freeze(bytes, file.ext);
  } else {
    const temp = path.join(os.tmpdir(), 'sharing-' + randomUUID());
    try {
      let received = 0;
      const input = await storage.openStream(source, file.size);
      await pipeline(input, new Transform({ transform(chunk, encoding, done) {
        received += chunk.length;
        if (received > file.size) return done(new Error('云端文件大小与上传记录不一致。'));
        sha1.update(chunk); sha256.update(chunk); done(null, chunk);
      } }), fs.createWriteStream(temp, { flags: 'wx', mode: 0o600 }));
      if (received !== file.size) reject('INVALID_FILE', '文件传输不完整，请重试。');
      const handle = await fs.promises.open(temp, 'r');
      try { validate(await header(handle, file), file); } finally { await handle.close(); }
      const stream = fs.createReadStream(temp);
      try { fileID = await storage.freeze(stream, file.ext); } finally { stream.destroy(); }
    } finally { await fs.promises.rm(temp, { force: true }); }
  }
  return { fileID, sha1: sha1.digest('hex'), sha256: sha256.digest('hex') };
};
