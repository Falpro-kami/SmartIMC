const cloud = require('wx-server-sdk');
const access = require('./access');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database({ throwOnNotFound: false });
const publishDue = require('./publisher')(db, access);
const remindDue = require('./reminders')(db, access);
const main = async event => {
  const context = cloud.getWXContext();
  if (context.OPENID || (context.APPID && context.APPID !== access.APP_ID) || event?.Type !== 'Timer' ||
      !(/^imc-due-\d+$/.test(event.TriggerName) || event.TriggerName === 'weekly-publish-minute')) {
    return { ok: false, code: 'TRIGGER_ONLY' };
  }
  let outcome = 'failed';
  try {
    if ((await db.collection('teamSecurity').where({ _id: 'business-reset' }).limit(1).get()).data.length) return { ok: false, code: 'RESET_ACTIVE' };
    const result = { ...await publishDue(), reminded: await remindDue() };
    outcome = 'done';
    return result;
  } finally {
    await require('./schedule-wake')(cloud, 'report', outcome);
  }
};

exports.main = require('./message-event').onMessages(cloud, main);
