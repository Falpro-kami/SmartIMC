const { createHash } = require('node:crypto');
const cloud = require('wx-server-sdk');
const createService = require('./service');

const APP_ID = 'wx875c04f31134c779';
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database({ throwOnNotFound: false });
const knowledge = require('./knowledge')(db, cloud);
const visualIndex = require('./knowledge-visual-index')(db, cloud);
const model = { reply: (...args) => require('./model').reply(...args) };
const retrieval = require('./retrieval')(db, knowledge, model);
const chat = createService(db, retrieval.answer, retrieval, require('./assistant-images')(cloud), {
  files: require('./assistant-files')(cloud),
  summarize: (...args) => require('./model').summarize(...args)
});

exports.main = async (event = {}) => {
  const { APPID, OPENID } = cloud.getWXContext();
  if ((await db.collection('teamSecurity').where({ _id: 'business-reset' }).limit(1).get()).data.length) return { ok: false, code: 'RESET_ACTIVE', message: '系统正在重置，请稍后再试。' };
  if (!OPENID && event?.Type === 'Timer' && event.TriggerName === 'imc-knowledge-index') {
    const started = Date.now();
    const result = await knowledge.indexPending();
    const graphJob = knowledge.indexGraph(process.env.DEEPSEEK_API_KEY?.trim(), started + 36000)
      .catch(error => { console.warn('IMC knowledge graph indexing unavailable', Number(error.status) || 'INDEX_FAILED'); return 0; });
    if (Date.now() - started < 12000) {
      try { result.visualIndexed = await visualIndex.run(process.env.DEEPSEEK_API_KEY?.trim(), started + 29000); }
      catch (_) { console.warn('IMC knowledge visual indexing unavailable'); }
    }
    if (Date.now() - started < 30000) {
      try { result.vectorsIndexed = await knowledge.indexVectors(); }
      catch (_) { console.warn('IMC knowledge vector indexing unavailable'); }
    }
    result.graphIndexed = await graphJob;
    if (result.processed || result.graphIndexed) console.info('IMC knowledge index completed', JSON.stringify(result));
    return result;
  }
  if (APPID !== APP_ID || !OPENID) return { ok: false, code: 'AUTH_REQUIRED', message: '请从 IMC 小程序中操作。' };
  const id = 'user_' + createHash('sha256').update(`${APPID}:${OPENID}`).digest('hex').slice(0, 32);
  try {
    if (event?.action === 'knowledge.finance') return { ok: true, fields: await retrieval.financeDetail(id, event.id) };
    if (typeof event?.action === 'string' && event.action.startsWith('knowledge.')) return await knowledge.dispatch(id, event.action.slice(10), event);
    return await chat(id, event || {}, process.env.DEEPSEEK_API_KEY?.trim());
  } catch (error) {
    if (error.providerPhase) console.error('IMC assistant provider failure', error.providerPhase, error.businessCode, error.providerStatus);
    if (error.businessCode) return { ok: false, code: error.businessCode, message: error.message };
    // Provider and SDK errors can contain the request body or credentials.
    const status = Number.isInteger(error.status) ? error.status : 0;
    console.error('IMC assistant failed', status || 'INTERNAL');
    return { ok: false, code: 'ASSISTANT_FAILED', message: 'IMC助手暂时无法回复，请稍后重试。' };
  }
};
