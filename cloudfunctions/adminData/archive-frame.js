// Each independently authenticated frame is also one COS multipart-upload part.
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const MAGIC = Buffer.from('IMCBAK06');
const HEADER = 64;
const SLICE = 4 * 1024 * 1024;
const MAX = 48 * 1024 * 1024;
function fail(message) {
  throw Object.assign(new Error(message), { businessCode: 'ARCHIVE_ERROR' });
}
function key(secret, password, salt, env) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 128)
    fail('请输入12至128位的原备份密码。');
  const binding = crypto.createHmac('sha256', secret).update(env).update(salt).digest();
  return crypto.scryptSync(password, binding, 32);
}
function encode(value, secretKey, salt, seq, last) {
  const compressed = zlib.gzipSync(Buffer.from(JSON.stringify(value)), { level: 1 });
  const size = HEADER + compressed.length;
  const bytes = last ? size : Math.max(1024 * 1024, size);
  const head = Buffer.alloc(HEADER);
  MAGIC.copy(head);
  salt.copy(head, 8);
  head.writeUInt32BE(seq, 24);
  head.writeUInt32BE(compressed.length, 28);
  head.writeUInt32BE(bytes, 32);
  const iv = crypto.randomBytes(12);
  iv.copy(head, 36);
  const cipher = crypto.createCipheriv('aes-256-gcm', secretKey, iv);
  cipher.setAAD(head.subarray(0, 48));
  const body = Buffer.concat([cipher.update(compressed), cipher.final()]);
  cipher.getAuthTag().copy(head, 48);
  return Buffer.concat([head, body, Buffer.alloc(bytes - size)]);
}
function header(h) {
  if (h.length !== HEADER || !h.subarray(0, 8).equals(MAGIC)) fail('备份文件格式不正确。');
  const length = h.readUInt32BE(28),
    bytes = h.readUInt32BE(32);
  if (!length || bytes < length + HEADER || bytes > MAX || (bytes !== length + HEADER && bytes !== 1024 * 1024))
    fail('备份分段长度无效。');
  return { salt: h.subarray(8, 24), seq: h.readUInt32BE(24), bytes, length };
}
function decode(h, body, secretKey) {
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', secretKey, h.subarray(36, 48));
    decipher.setAAD(h.subarray(0, 48));
    decipher.setAuthTag(h.subarray(48));
    const compressed = Buffer.concat([decipher.update(body), decipher.final()]);
    return JSON.parse(zlib.gunzipSync(compressed, { maxOutputLength: MAX }));
  } catch (_) {
    fail('备份密码不正确、文件已损坏，或来源环境不匹配。');
  }
}
module.exports = { MAGIC, HEADER, SLICE, key, encode, header, decode, fail };
