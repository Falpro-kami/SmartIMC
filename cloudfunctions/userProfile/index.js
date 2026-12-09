const cloud = require('wx-server-sdk');
const { createHash } = require('node:crypto');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database({ throwOnNotFound: false });
const APP_ID = 'wx875c04f31134c779';
const ENV_ID = 'well-leopon-d5glrufc6e4fd4413';
const GRADES = ['研零', '研一', '研二', '研三'];

async function isLeader(store, id) {
  const { data } = await store.collection('teamMembers').doc(id).get();
  const member = Array.isArray(data) ? data[0] : data;
  return member?.teamId === 'IMC' && member.roles?.includes('leader') === true;
}

function present(record, leader) {
  return record ? { name: record.name, avatarFileId: record.avatarFileId || '',
    phone: record.phone || '', email: record.email || '', grade: !leader && GRADES.includes(record.grade) ? record.grade : '',
    presence: record.presence || '' } : null;
}

exports.main = async (event = {}) => {
  const context = cloud.getWXContext();
  if (context.APPID !== APP_ID || !context.OPENID) {
    return { ok: false, code: 'AUTH_REQUIRED', message: '请在实验室小程序中完善个人资料。' };
  }
  const id = 'user_' + createHash('sha256').update(APP_ID + ':' + context.OPENID).digest('hex').slice(0, 32);
  const avatarPrefix = 'avatars/' + id + '/';
  if (!['get', 'save', 'setPresence'].includes(event.action)) {
    return { ok: false, code: 'INVALID_ACTION', message: '不支持的资料操作。' };
  }
  try {
    const collection = db.collection('userProfiles');
    if (event.action === 'get') {
      const [response, leader] = await Promise.all([collection.where({ _id: id }).limit(1).get(), isLeader(db, id)]);
      return { ok: true, profile: present(response.data[0], leader), isLeader: leader, avatarPrefix };
    }
    const write = async patch => {
      const result = await db.runTransaction(async tx => {
        const ref = tx.collection('userProfiles').doc(id);
        const { data } = await ref.get();
        const previous = Array.isArray(data) ? data[0] : data;
        if (!previous && event.action === 'setPresence') return { ok: false, code: 'PROFILE_REQUIRED', message: '请先完善姓名，再设置状态。' };
        const leader = await isLeader(tx, id);
        const values = { ...patch, updatedAt: db.serverDate() };
        // Older clients still send grade when editing unrelated contact fields.
        if (leader) delete values.grade;
        else if (Object.prototype.hasOwnProperty.call(values, 'grade') && values.grade !== '' && !GRADES.includes(values.grade)) {
          return { ok: false, code: 'INVALID_GRADE', message: '请选择有效的年级。' };
        }
        if (previous) await ref.update({ data: values });
        else await ref.set({ data: values });
        return { ok: true, profile: present({ ...previous, ...values }, leader), isLeader: leader, avatarPrefix };
      });
      return result.result || result;
    };
    if (event.action === 'setPresence') {
      if (!['在位', '出差', '下班'].includes(event.presence)) return { ok: false, code: 'INVALID_STATUS', message: '请选择有效的工作状态。' };
      return await write({ presence: event.presence });
    }
    const contacts = {};
    if (Object.prototype.hasOwnProperty.call(event, 'grade')) {
      contacts.grade = event.grade;
    }
    for (const key of ['phone', 'email']) {
      if (!Object.prototype.hasOwnProperty.call(event, key)) continue;
      const value = typeof event[key] === 'string' ? event[key].trim() : null;
      const valid = key === 'phone' ? /^\+?[0-9 ()-]{6,25}$/.test(value) && value.replace(/\D/g, '').length >= 6 :
        typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
      if (value !== '' && !valid) return { ok: false, code: 'INVALID_CONTACT', message: key === 'phone' ? '请检查电话号码。' : '请检查邮箱地址。' };
      contacts[key] = value;
    }
    const name = typeof event.name === 'string' ? event.name.trim() : '';
    if (!name || name.length > 32 || /[\u0000-\u001f\u007f]/.test(name)) {
      return { ok: false, code: 'INVALID_NAME', message: '请填写姓名，最多32个字。' };
    }
    const avatarFileId = typeof event.avatarFileId === 'string' ? event.avatarFileId : '';
    if (avatarFileId) {
      const file = /^cloud:\/\/([^/]+)\/(.+)$/.exec(avatarFileId);
      if (!file || !file[1].startsWith(ENV_ID + '.') || !file[2].startsWith(avatarPrefix) ||
          file[2].includes('..') || !/^avatars\/user_[a-f0-9]{32}\/[a-zA-Z0-9_-]+\.(jpg|png|jpeg)$/.test(file[2])) {
        return { ok: false, code: 'INVALID_AVATAR', message: '头像不属于当前用户，请重新选择。' };
      }
    }
    // The key and writable fields are determined here; caller-supplied roles/team/identities are ignored.
    return await write({ name, avatarFileId, ...contacts });
  } catch (error) {
    console.error('User profile operation failed:', error.errCode || error.code || 'PROFILE_FAILED');
    return { ok: false, code: 'PROFILE_FAILED', message: '个人资料暂时无法保存或读取，请稍后重试。' };
  }
};
