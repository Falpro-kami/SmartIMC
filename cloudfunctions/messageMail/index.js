const cloud = require('wx-server-sdk');
const delivery = require('./delivery');
const {smtp} = require('./smtp');
cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});

exports.main = async (event = {}) => {
  const ctx = cloud.getWXContext();
  if (ctx.OPENID || ctx.FROM_OPENID || (ctx.APPID && ctx.APPID !== 'wx875c04f31134c779')) return {ok:false, code:'FORBIDDEN'};
  const send = smtp(process.env);
  if (!send) return {ok:false, code:'MAIL_NOT_CONFIGURED'};
  if (event.action === 'test' && !ctx.APPID && !ctx.FROM_APPID) {
    // Operator-only smoke test, delivered to the configured sender's own mailbox.
    await send(process.env.SMTP_USER,'智慧IMC 邮件通知测试','这是一封小程序消息中心的测试邮件。', 'test-' + Date.now());
    return {ok:true};
  }
  if (event.Type !== 'Timer' || event.TriggerName !== 'imc-message-mail') return {ok:false, code:'TRIGGER_ONLY'};
  const db = cloud.database({throwOnNotFound:false});
  const {data} = await db.collection('teamSecurity').doc('message-mail-pilot').get();
  const pilot = Array.isArray(data) ? data[0] : data;
  if (pilot) {
    if (!/^user_[a-f0-9]{32}$/.test(pilot.memberId) || !Number.isSafeInteger(pilot.startMs) || pilot.startMs <= 0) {
      return {ok:false, code:'INVALID_PILOT'};
    }
    return {...await delivery(db,send)(pilot.startMs,pilot.memberId), scope:'member'};
  }
  const since = Date.parse(process.env.MAIL_START_AT || '');
  if (!Number.isFinite(since)) return {ok:true, status:'TEST_ONLY'};
  return delivery(db,send)(since);
};
