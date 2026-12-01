const cloud = require('wx-server-sdk');
const access = require('./access');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database({ throwOnNotFound: false });
const publishDue = require('./publisher')(db, access);
const remindDue = require('./reminders')(db, access);
exports.main = async event => {
  const context = cloud.getWXContext();
  // Timer-only worker. A caller cannot bypass membership by forging Type/TriggerName in an event.
  if (context.OPENID || context.APPID || !event || event.Type !== 'Timer' || event.TriggerName !== 'weekly-publish-minute') {
    return { ok: false, code: 'TRIGGER_ONLY' };
  }
  if ((await db.collection('teamSecurity').where({ _id: 'business-reset' }).limit(1).get()).data.length) return { ok: false, code: 'RESET_ACTIVE', message: '系统正在重置，请稍后再试。' };
  const result = await publishDue();
  return { ...result, reminded: await remindDue() };
};
