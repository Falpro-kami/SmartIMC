const cloud = require('wx-server-sdk');
const access = require('./access');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database({ throwOnNotFound: false });
const service = require('./service')(db, cloud, access);
const reminders = require('./reminders')(db);
const runTimer = require('./timer')(db, reminders);
const main = async (event = {}) => {
  const context = cloud.getWXContext();
  const id = access.identity(context);
  try {
    const internal = !context.OPENID;
    const schedules = () => require('./schedule-service')(db);
    const mailRequest = event.action === 'dispatchMessageMail' || event.action === 'refreshSchedule' && event.lane === 'mail';
    const mailService = mailRequest && await require('./mail-auth').verify(db,event);
    if ((internal || mailService) && event.action === 'dispatchMessageMail') {
      if (!Array.isArray(event.ids) || !event.ids.length || event.ids.length > 100 ||
          event.ids.some(id => typeof id !== 'string' || !/^msg_[a-f0-9]{32}$/.test(id))) return {ok:false,code:'INVALID_INPUT'};
      return schedules().dispatchMail(event.ids);
    }
    if ((internal || mailService) && event.action === 'refreshSchedule') {
      return event.lane === 'all' ? await schedules().repair() : await schedules().refresh(event.lane, event.outcome);
    }
    if (internal && event.Type === 'Timer' && event.TriggerName === 'imc-schedule-repair') return await schedules().repair();
    if (internal && event.Type === 'Timer' && /^imc-due-\d+$/.test(event.TriggerName)) {
      let outcome = 'failed';
      try {
        if ((await db.collection('teamSecurity').where({_id: 'business-reset'}).limit(1).get()).data.length) return {ok: true};
        const result = await runTimer();
        outcome = 'done';
        return result;
      } finally { await schedules().refresh('sharing', outcome); }
    }
    if ((await db.collection('teamSecurity').where({ _id: 'business-reset' }).limit(1).get()).data.length) return { ok: false, code: 'RESET_ACTIVE', message: '系统正在重置，请稍后再试。' };
    // APPID identifies an application, not a signed-in member. Client calls
    // always retain their trusted OPENID and cannot enter the timer branch.
    if (!context.OPENID && event.Type === 'Timer' && event.TriggerName === 'weekly-sharing-reminders') return await runTimer();
    if (!id) return { ok: false, code: 'AUTH_REQUIRED', message: '请从 IMC 小程序中操作。' };
    const result = await service.dispatch(id, event);
    if (result.ok && ['saveTask', 'setArchived', 'submit', 'submitChange', 'review', 'reviewChange', 'importRoster'].includes(event.action)) {
      await schedules().refresh('sharing').catch(error => console.warn('Sharing schedule repair pending', error.code || error.message));
    }
    return result;
  } catch (error) {
    if (error.businessCode) return { ok: false, code: error.businessCode, message: error.message };
    console.error('Weekly sharing failed:', error.errCode || error.code || 'SHARING_FAILED');
    if (typeof event.action === 'string' && event.action.startsWith('challenge.') && require('./policy').manager(await access.readMember(db, id))) {
      const detail = String(error.message || error.code || error.name).replace(/https?:\/\/\S+/g, '[url]').replace(/(SecretKey|SecretId|SessionToken|AccessToken)[=: ]+\S+/gi, '$1=[hidden]').slice(0, 220);
      return { ok: false, code: 'CHALLENGE_SETUP_FAILED', message: '挑战赛操作失败：' + detail };
    }
    return typeof event.action === 'string' && event.action.startsWith('challenge.') ?
      { ok: false, code: 'CHALLENGE_FAILED', message: '挑战赛服务暂时不可用，请重试。' } :
      { ok: false, code: 'SHARING_FAILED', message: '每周分享服务暂时不可用，请重试。' };
  }
};

exports.main = require('./message-event').onMessages(cloud, main);
