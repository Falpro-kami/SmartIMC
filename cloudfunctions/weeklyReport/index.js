const cloud = require('wx-server-sdk');
const access = require('./access');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database({ throwOnNotFound: false });
const service = require('./service')(db, cloud, access);
const main = async (event = {}) => {
  const id = access.identity(cloud.getWXContext());
  if (!id) return { ok: false, code: 'AUTH_REQUIRED', message: '请从 IMC 小程序中操作。' };
  try {
    if ((await db.collection('teamSecurity').where({ _id: 'business-reset' }).limit(1).get()).data.length) return { ok: false, code: 'RESET_ACTIVE', message: '系统正在重置，请稍后再试。' };
    const result = await service.dispatch(id, event);
    if (result.ok && ['savePeriod', 'deletePeriod'].includes(event.action)) await require('./schedule-wake')(cloud, 'report');
    return result;
  }
  catch (error) {
    if (error.businessCode) return { ok: false, code: error.businessCode, message: error.message };
    console.error('Weekly report failed:', error.errCode || error.code || 'WEEKLY_FAILED');
    return { ok: false, code: 'WEEKLY_FAILED', message: '周报服务暂时不可用，请重试。' };
  }
};

exports.main = require('./message-event').onMessages(cloud, main);
