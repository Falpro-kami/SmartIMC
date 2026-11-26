const documents = ['doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx', 'pdf'];
// Match the outer container only. Submitted archives are stored intact.
const headers = {
  zip: ['504b0304', '504b0506', '504b0708'],
  rar: ['526172211a0700', '526172211a070100'],
  '7z': ['377abcaf271c'],
  gz: ['1f8b08'], bz2: ['425a68'], xz: ['fd377a585a00'],
  zst: ['28b52ffd'], lz4: ['04224d18'], cab: ['4d534346']
};
const aliases = { tgz: 'gz', gzip: 'gz', tbz: 'bz2', tbz2: 'bz2', bzip2: 'bz2', txz: 'xz', tzst: 'zst', zstd: 'zst' };
const archives = [...Object.keys(headers), ...Object.keys(aliases), 'tar'];

function signature(bytes, ext) {
  const format = aliases[ext] || ext;
  if (headers[format]) return headers[format].some(hex => bytes.subarray(0, hex.length / 2).toString('hex') === hex);
  if (ext === 'tar') {
    if (bytes.length < 512) return false;
    // POSIX/GNU and older tar headers all carry an octal checksum here.
    const checksum = bytes.toString('ascii', 148, 156).replace(/[\0 ]/g, '');
    if (!/^[0-7]+$/.test(checksum)) return bytes.length >= 1024 && bytes.subarray(0, 1024).every(b => b === 0);
    let sum = 8 * 32;
    for (let i = 0; i < 512; i++) if (i < 148 || i >= 156) sum += bytes[i];
    return parseInt(checksum, 8) === sum;
  }
  if (ext === 'pdf') return bytes.toString('ascii', 0, 5) === '%PDF-';
  if (['docx', 'pptx', 'xlsx'].includes(ext)) return bytes.subarray(0, 4).toString('hex') === '504b0304';
  return ['doc', 'ppt', 'xls'].includes(ext) && bytes.subarray(0, 8).toString('hex') === 'd0cf11e0a1b11ae1';
}
module.exports = { documents, works: documents.concat(archives), signature };
