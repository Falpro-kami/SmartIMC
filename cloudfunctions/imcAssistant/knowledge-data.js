const { createHash } = require('node:crypto');

const TEAM = 'IMC';
const TABLE = {
  entries: 'knowledgeEntries', versions: 'knowledgeVersions', files: 'knowledgeFiles',
  chunks: 'knowledgeChunks', credits: 'knowledgeCredits', suggestions: 'knowledgeSuggestions'
};
const CATEGORIES = ['设备与实验', '制度与流程', '项目与复盘', '学习与分享', '工具与代码', '团队云盘'];
const DAY = 86400000;
const beijing = (now = Date.now()) => new Date(now + 8 * 3600000).toISOString();
const hash = value => createHash('sha256').update(value).digest('hex').slice(0, 32);
const entryId = value => typeof value === 'string' && /^kb_[a-f0-9]{32}$/.test(value);
const fileId = value => typeof value === 'string' && /^kf_[a-f0-9]{32}$/.test(value);
const document = result => Array.isArray(result.data) ? result.data[0] : result.data;
const read = async (db, table, id) => document(await db.collection(table).doc(id).get());
const clean = (value, limit = 500) => typeof value === 'string' ? value.normalize('NFKC').trim().slice(0, limit) : '';
const reject = (code, message) => { throw Object.assign(new Error(message), { businessCode: code }); };
const live = row => row?.teamId === TEAM && row.status === 'published';
const driveResource = (row, file) => file.drive === true || row.category === '团队云盘';
const member = async (db, id) => {
  const row = await read(db, 'teamMembers', id);
  if (row?.teamId !== TEAM || row.status !== 'active') reject('ACCESS_DENIED', '加入IMC团队后可访问团队知识库。');
  return row;
};
const maintain = row => row.roles?.includes('super_admin') || row.roles?.includes('academic_admin');
const owner = (row, actor) => row.ownerId === actor._id || maintain(actor);
const editor = (row, actor) => owner(row, actor) || row.collaborative === true;

function terms(text) {
  const matches = clean(text, 6000).toLowerCase().match(/[\p{Script=Han}]+|[a-z0-9]+(?:[._-][a-z0-9]+)*/gu) || [];
  return [...new Set(matches.flatMap(value => /\p{Script=Han}/u.test(value) && value.length > 1
    ? Array.from({ length: value.length - 1 }, (_, i) => value.slice(i, i + 2)) : [value]))];
}

function textOf(html) {
  return html.replace(/<h[1-6]>/gi, '\n## ').replace(/<\/(?:p|h[1-6]|li|div|blockquote)>|<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&(?:lt|gt|amp|nbsp|quot|#39);/g, item => ({ '&lt;': '<', '&gt;': '>', '&amp;': '&', '&nbsp;': ' ', '&quot;': '"', '&#39;': "'" }[item])).trim();
}

function split(text, label) {
  const rows = [];
  let block = '';
  let heading = label;
  const push = () => { if (block.trim()) rows.push({ label: heading, text: block.trim() }); block = ''; };
  for (const line of String(text || '').split(/\r?\n/)) {
    if (/^#{1,6}\s/.test(line)) { push(); heading = [label, clean(line.replace(/^#+\s*/, ''), 65)].filter(Boolean).join(' · '); }
    for (const part of line.match(/[\s\S]{1,620}/g) || ['']) {
      if (block.length + part.length > 700) push();
      block += part + '\n';
    }
  }
  push();
  return rows;
}

async function all(db, table, filter, limit = 1000, fields) {
  const rows = [];
  for (let skip = 0; skip < limit; skip += 100) {
    const batchSize = Math.min(100, limit - skip);
    let query = db.collection(table).where(filter).orderBy('_id', 'asc').skip(skip).limit(batchSize);
    if (fields) query = query.field(fields);
    const { data: batch } = await query.get();
    rows.push(...batch);
    if (batch.length < batchSize) break;
  }
  return rows;
}

module.exports = { TEAM, TABLE, CATEGORIES, DAY, beijing, hash, entryId, fileId, read, clean, reject, live, driveResource, member, maintain, owner, editor, terms, textOf, split, all };
