const cloud = require('wx-server-sdk');
const access = require('./access');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database({ throwOnNotFound: false });
const publishDue = require('./publisher')(db, access);
const remindDue = require('./reminders')(db, access);
exports.main = async event => {
  const context = cloud.getWXContext();
  // Timer-only worker. A caller cannot bypass membership by forging Type/TriggerName in an event.
  if (context.OPENID || (context.APPID && context.APPID !== access.APP_ID) || !event || event.Type !== 'Timer' || event.TriggerName !== 'weekly-publish-minute') {
    return { ok: false, code: 'TRIGGER_ONLY' };
  }
  // The existing reset check also reads the durable index signal, in one query.
  const { data } = await db.collection('teamSecurity').where({
    _id: db.command.in(['business-reset', 'knowledge-index-work'])
  }).limit(2).get();
  const reset = data.find(row => row._id === 'business-reset');
  if (reset) {
    if (Math.max(reset.readyAt, reset.until) <= Date.now()) {
      await cloud.callFunction({ name: 'adminData', data: { action: 'resumeReset', token: reset.token } });
    }
    return { ok: false, code: 'RESET_ACTIVE', message: '系统正在重置，请稍后再试。' };
  }
  const job = data.find(row => row._id === 'knowledge-index-work');
  const wake = job && Math.max(job.nextAt, job.until) <= Date.now()
    ? cloud.callFunction({ name: 'imcAssistant', data: { action: 'resumeIndex' } })
      .catch(() => console.warn('Knowledge worker wake deferred'))
    : null;
  const result = await publishDue();
  const reminded = await remindDue();
  await wake;
  return { ...result, reminded };
};
