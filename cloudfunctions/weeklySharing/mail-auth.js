// Bind internal mail requests to their action, payload and a short validity window.
const {createHmac, timingSafeEqual} = require('node:crypto');
async function signature(db, event, time) {
  const {data} = await db.collection('teamSecurity').doc('message-mail-service').get();
  const key = (Array.isArray(data) ? data[0] : data)?.key;
  if (!key) throw Error('MAIL_SERVICE_KEY_MISSING');
  const content = [event.action,event.ids || [],event.lane || '',event.outcome || '',time];
  return createHmac('sha256',key).update(JSON.stringify(content)).digest('hex');
}
exports.sign = async (db,event) => {
  const time = Date.now();
  return {...event,time,proof:await signature(db,event,time)};
};
exports.verify = async (db,event) => {
  if (!Number.isSafeInteger(event.time) || Math.abs(Date.now()-event.time)>120000 ||
      typeof event.proof !== 'string' || !/^[a-f0-9]{64}$/.test(event.proof)) return false;
  return timingSafeEqual(Buffer.from(event.proof,'hex'),Buffer.from(await signature(db,event,event.time),'hex'));
};
