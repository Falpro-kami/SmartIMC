const { createHash } = require('node:crypto');
const cloud = require('wx-server-sdk');
const createService = require('./service');

const APP_ID = 'wx875c04f31134c779';
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database({ throwOnNotFound: false });
const knowledge = require('./knowledge')(db, cloud);
const visualIndex = require('./knowledge-visual-index')(db, cloud);
const useSpark = process.env.IMC_CHAT_PROVIDER === 'spark';
const model = { useSpark, reply: (...args) => require('./model').reply(...args) };
const retrieval = require('./retrieval')(db, knowledge, model);
const chat = createService(db, retrieval.answer, retrieval, require('./assistant-images')(cloud), {
  files: require('./assistant-files')(cloud), visionKey: process.env.DEEPSEEK_API_KEY?.trim() || '',
  summarize: (...args) => require('./model').summarize(...args)
});

const work = require('./index-work');
async function processBatch() {
  let failed = false;
  const started = Date.now();
  const result = await knowledge.indexPending();
  const graphJob = knowledge.indexGraph(process.env.DEEPSEEK_API_KEY?.trim(), started + 36000)
    .catch(error => { failed = true; console.warn('IMC knowledge graph indexing unavailable', Number(error.status) || 'INDEX_FAILED'); return 0; });
  if (Date.now() - started < 12000) {
    try { result.visualIndexed = await visualIndex.run(process.env.DEEPSEEK_API_KEY?.trim(), started + 29000); }
    catch (_) { failed = true; console.warn('IMC knowledge visual indexing unavailable'); }
  }
  if (Date.now() - started < 30000) {
    try { result.vectorsIndexed = await knowledge.indexVectors(); }
    catch (_) { failed = true; console.warn('IMC knowledge vector indexing unavailable'); }
  }
  result.graphIndexed = await graphJob;
  if (result.processed || result.graphIndexed) console.info('IMC knowledge index completed', JSON.stringify(result));
  return { failed, nextAt: await nextBatchAt() };
}

// Probe only after work, never during idle minute ticks. A missing due time
// is runnable (old records); a future one is a stage lease or retry delay.
async function nextBatchAt() {
  const base = { teamId: 'IMC', status: 'published' };
  const indexed = { ...base, indexStatus: 'indexed' };
  const neq = value => db.command.neq(value);
  const stages = [
    [{ ...base, indexStatus: 'pending' }, 'indexMs'],
    [{ ...indexed, driveIndexSchema: neq(1) }],
    [{ ...indexed, vectorVersion: neq(require('./knowledge-vectors').version) }, 'vectorDue'],
    [{ ...indexed, visionVersion: neq(require('./knowledge-visual-index').version) }, 'visionDue']
  ];
  if (process.env.DEEPSEEK_API_KEY?.trim()) stages.push(
    [{ ...indexed, graphWaiting: neq(true), graphVersion: neq(require('./knowledge-graph').version) }, 'graphDue']);
  const due = await Promise.all(stages.map(async ([filter, field]) => {
    const entries = db.collection('knowledgeEntries').where(filter);
    const { data } = await (field ? entries.orderBy(field, 'asc') : entries).limit(1).field(field ? { _id: true, [field]: true } : { _id: true }).get();
    return data.length ? Number(data[0][field]) || 0 : Infinity;
  }));
  const first = Math.min(...due);
  return Number.isFinite(first) ? first : null;
}

exports.main = async (event = {}) => {
  const { APPID, OPENID } = cloud.getWXContext();
  async function index(sweep = false) {
    try { return await work.run(db, processBatch, sweep); }
    finally { await require('./schedule-wake')(cloud, 'index'); }
  }
  if (!OPENID && event.Type === 'Timer' && event.TriggerName === 'imc-knowledge-index') return index(true);
  if (!OPENID && event.Type === 'Timer' && /^imc-due-\d+$/.test(event.TriggerName)) return index();
  if (!OPENID && event.action === 'resumeIndex') return index();
  if (!OPENID && event.action === 'sparkCheck' && useSpark) {
    const key = process.env.SPARK_API_KEY?.trim();
    if (!key || !Number.isSafeInteger(event.time) || Math.abs(Date.now() - event.time) > 60000 ||
        event.signature !== require('node:crypto').createHmac('sha256', key).update('sparkCheck:' + event.time).digest('hex')) {
      return { ok: false, code: 'AUTH_REQUIRED' };
    }
    return require('./spark').check(key);
  }
  if ((await db.collection('teamSecurity').where({ _id: 'business-reset' }).limit(1).get()).data.length) return { ok: false, code: 'RESET_ACTIVE', message: '系统正在重置，请稍后再试。' };
  // Operator recovery is limited to an existing upload explicitly approved for publication.
  if (!OPENID && event.action === 'recoverDriveUpload') {
    const data = require('./knowledge-data');
    const row = data.fileId(event.fileId) && await data.read(db, data.TABLE.files, event.fileId);
    if (!row?.drive || row.recoverForPublication !== true) return {ok:false, code:'NOT_PENDING'};
    const file = {fileId: row._id, fileID: require('./knowledge-files').storagePrefix + row.path};
    await knowledge.dispatch(row.ownerId, 'finish', file);
    const result = await knowledge.dispatch(row.ownerId, 'publishDriveFile', file);
    await db.collection(data.TABLE.files).doc(row._id).update({data:{recoverForPublication:db.command.remove()}});
    await require('./schedule-wake')(cloud, 'index');
    return {ok:true, id:result.entry.id};
  }
  if (APPID !== APP_ID || !OPENID) return { ok: false, code: 'AUTH_REQUIRED', message: '请从 IMC 小程序中操作。' };
  const id = 'user_' + createHash('sha256').update(`${APPID}:${OPENID}`).digest('hex').slice(0, 32);
  try {
    if (event.action === 'knowledge.runPending') {
      await require('./knowledge-data').member(db, id);
      return await index();
    }
    if (event?.action === 'knowledge.finance') return { ok: true, fields: await retrieval.financeDetail(id, event.id) };
    if (typeof event?.action === 'string' && event.action.startsWith('knowledge.')) {
      const action = event.action.slice(10);
      const result = await knowledge.dispatch(id, action, event);
      if (result.ok && ['save', 'publishDriveFile', 'restore', 'rollback'].includes(action)) await require('./schedule-wake')(cloud, 'index');
      return result;
    }
    const key = useSpark ? process.env.SPARK_API_KEY : process.env.DEEPSEEK_API_KEY;
    return await chat(id, event || {}, key?.trim());
  } catch (error) {
    if (error.providerPhase) console.error('IMC assistant provider failure', error.providerPhase, error.businessCode, error.providerStatus);
    if (error.businessCode) return { ok: false, code: error.businessCode, message: error.message };
    // Provider and SDK errors can contain the request body or credentials.
    const status = Number.isInteger(error.status) ? error.status : 0;
    console.error('IMC assistant failed', status || 'INTERNAL');
    return { ok: false, code: 'ASSISTANT_FAILED', message: 'IMC助手暂时无法回复，请稍后重试。' };
  }
};
