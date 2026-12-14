const k = require('./knowledge-data');

// Bundled model: https://huggingface.co/Xenova/bge-small-zh-v1.5/tree/7a21cfa835a0d8cba006e36210e7843b232a1107
const VERSION = 'bge-small-zh-v1.5-q8';
const DIMENSIONS = 512;
const VECTOR_PAGE = 12;
const SEMANTIC_RESULTS = 24;
const QUERY_INSTRUCTION = '为这个句子生成表示以用于检索相关文章：';
let extractor;

async function embed(texts) {
  extractor ||= import('@huggingface/transformers').then(({ env, pipeline }) => {
    env.allowRemoteModels = false;
    env.localModelPath = __dirname + '/';
    return pipeline('feature-extraction', 'embedding-model', { dtype: 'q8', device: 'cpu', local_files_only: true,
      session_options: { intraOpNumThreads: 1, interOpNumThreads: 1 } });
  }).catch(error => {
    extractor = undefined;
    throw error;
  });
  const output = await (await extractor)(texts, { pooling: 'cls', normalize: true });
  if (output.dims.length !== 2 || output.dims[0] !== texts.length || output.dims[1] !== DIMENSIONS) throw new Error('Unexpected embedding dimensions');
  return Array.from({ length: texts.length }, (_, index) => output.data.subarray(index * DIMENSIONS, (index + 1) * DIMENSIONS));
}

function serialize(vector) {
  return Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength).toString('base64');
}

function similarity(query, stored) {
  const bytes = Buffer.from(stored, 'base64');
  if (bytes.length !== DIMENSIONS * 4) return -Infinity;
  let score = 0;
  for (let i = 0; i < DIMENSIONS; i++) score += query[i] * bytes.readFloatLE(i * 4);
  return score;
}

const chunkKey = ({ row, chunk }) => `${row._id}:${chunk.label}:${k.hash(chunk.text)}`;

function mergeRanks(lexical, semantic) {
  if (!semantic.length) return lexical;
  const fused = new Map();
  for (const results of [lexical, semantic]) results.forEach((item, rank) => {
    const key = chunkKey(item);
    const previous = fused.get(key);
    fused.set(key, { item, score: (previous?.score || 0) + 1 / (60 + rank + 1) });
  });
  return [...fused.values()].sort((a, b) => b.score - a.score).map(result => result.item);
}

module.exports = function knowledgeVectors(db, makeEmbedding = embed) {
  const entries = db.collection(k.TABLE.entries);
  const chunks = db.collection(k.TABLE.chunks);

  async function indexPending() {
    const now = Date.now();
    const { data: [row] } = await entries.where(db.command.and([
      { teamId: k.TEAM, status: 'published', indexStatus: 'indexed', vectorVersion: db.command.neq(VERSION) },
      db.command.or([{ vectorDue: db.command.exists(false) }, { vectorDue: db.command.lte(now) }])
    ])).orderBy('updatedMs', 'asc').limit(1).get();
    if (!row) return 0;
    const guard = { _id: row._id, revision: row.revision, status: 'published',
      graphInput: row.graphInput ?? db.command.exists(false) };
    const attempts = (row.vectorAttempts || 0) + 1;
    const { stats } = await entries.where(guard).update({ data: {
      vectorAttempts: attempts, vectorDue: now + (attempts >= 3 ? 3600000 : 120000)
    } });
    if (!stats.updated) return 0;
    const batchSize = 3;
    const { data: pending } = await chunks.where({ entryId: row._id, revision: row.revision, vectorVersion: db.command.neq(VERSION) })
      .orderBy('_id', 'asc').limit(batchSize + 1).get();
    const blocks = pending.slice(0, batchSize);
    for (const block of blocks) {
      const fragments = block.fragments || [];
      const vectors = [];
      for (let i = 0; i < fragments.length; i += 4) {
        const texts = fragments.slice(i, i + 4).map(fragment => `${row.title}\n${fragment.label}\n${fragment.text}`);
        vectors.push(...(await makeEmbedding(texts)).map(serialize));
      }
      await chunks.where({ _id: block._id, revision: row.revision }).update({ data: {
        vectors, teamId: k.TEAM, vectorVersion: VERSION
      } });
    }
    await entries.where(guard).update({ data: { vectorAttempts: 0, vectorDue: 0,
      ...(pending.length <= batchSize ? { vectorVersion: VERSION } : {}) } });
    return blocks.length;
  }

  async function search(query, category) {
    const cleaned = k.clean(query, 500);
    if (!cleaned) return [];
    const criteria = { teamId: k.TEAM, vectorVersion: VERSION, ...(category ? { category } : {}) };
    const candidates = [];
    let cursor = '';
    let queryVector;
    for (;;) {
      const { data: blocks } = await chunks.where({ ...criteria, ...(cursor ? { _id: db.command.gt(cursor) } : {}) })
        .field({ _id: true, entryId: true, revision: true, fragments: true, vectors: true })
        .orderBy('_id', 'asc').limit(VECTOR_PAGE).get();
      if (!blocks.length) break;
      if (!queryVector) [queryVector] = await makeEmbedding([QUERY_INSTRUCTION + cleaned]);
      const ids = [...new Set(blocks.map(block => block.entryId))];
      const { data: live } = await entries.where({ _id: db.command.in(ids), teamId: k.TEAM, status: 'published' })
        .field({ _id: true, title: true, revision: true, updatedMs: true, files: true, category: true, indexStatus: true }).limit(ids.length).get();
      const visible = new Map(live.map(row => [row._id, row]));
      for (const block of blocks) {
        const row = visible.get(block.entryId);
        if (!row || row.revision !== block.revision) continue;
        block.fragments.forEach((chunk, index) => {
          const stored = block.vectors?.[index];
          if (!stored) return;
          const score = similarity(queryVector, stored);
          if (Number.isFinite(score)) candidates.push({ row, chunk, score });
        });
      }
      candidates.sort((a, b) => b.score - a.score || b.row.updatedMs - a.row.updatedMs);
      candidates.splice(SEMANTIC_RESULTS);
      if (blocks.length < VECTOR_PAGE) break;
      cursor = blocks.at(-1)._id;
    }
    return candidates;
  }

  return { indexPending, search };
};

module.exports.version = VERSION;
module.exports.mergeRanks = mergeRanks;
module.exports.ready = row => row.vectorVersion === VERSION;
