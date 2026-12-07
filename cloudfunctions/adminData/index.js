const cloud = require('wx-server-sdk');
const access = require('./access');
const { createService } = require('./service');
const ENV = 'well-leopon-d5glrufc6e4fd4413';
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database({ throwOnNotFound: false });
exports.main = async (event = {}) => {
  const context = cloud.getWXContext();
  const id = access.identity(context);
  const timed = !context.OPENID && event.Type === 'Timer' && /^imc-due-\d+$/.test(event.TriggerName);
  const worker = !context.OPENID && (timed || event.action === 'resumeReset');
  const driveCopy = !context.OPENID && event.action === 'copyDriveUpload';
  if (!id && !worker && !driveCopy) return { ok: false, code: 'AUTH_REQUIRED', message: '请从 IMC 小程序中操作。' };
  let resourcePromise;
  const resources = () => resourcePromise || (resourcePromise = Promise.resolve().then(() => {
    const CloudBase = require('@cloudbase/manager-node');
    const manager = new CloudBase({ envId: ENV, region: 'ap-shanghai', timeout: 15000 });
    return { manager, api: (Action, body = {}) => manager.commonService('tcb').call({ Action, Param: { EnvId: ENV, ...body } }) };
  }));
  try {
    if (driveCopy) return await require('./drive-copy')(db, (await resources()).manager.storage, ENV, event.fileId, event.ownerId);
    if (worker) {
      let lane = 'reset', outcome = 'failed';
      try {
        const stored = timed ? (await db.collection('teamSecurity').doc('business-reset').get()).data : null;
        const token = timed ? (Array.isArray(stored) ? stored[0] : stored)?.token : event.token;
        if (timed && !token) return {ok: true, done: true};
        const result = await require('./reset')({ db, resources, envId: ENV }).step(null, token, true);
        outcome = 'done';
        if (result.done) lane = 'all';
        return result;
      } finally { await require('./schedule-wake')(cloud, lane, outcome); }
    }
    const result = await createService({ db, cloud, access, resources, envId: ENV })(id, event);
    if (result.ok && event.action === 'startReset') await require('./schedule-wake')(cloud, 'reset');
    if (result.ok && (event.action === 'applyImport' || (event.action === 'fullApply' && result.status === 'restored') || (event.action === 'stepReset' && result.done))) await require('./schedule-wake')(cloud, 'all');
    return result;
  } catch (error) {
    if (error.businessCode) return { ok: false, code: error.businessCode, message: error.message };
    console.error('Admin data operation failed:', error.code || 'ADMIN_DATA_FAILED');
    if (driveCopy) return { ok: false, code: 'DRIVE_COPY_FAILED', message: '云端文件归档失败，可重试入库。' };
    if (worker || ['startReset', 'stepReset'].includes(event.action)) return { ok: false, code: 'RESET_FAILED', message: '重置暂时中断，请重新进入重置系统以继续。' };
    return { ok: false, code: 'ADMIN_DATA_FAILED', message: '备份或到期信息暂时不可用，请稍后重试。' };
  }
};
