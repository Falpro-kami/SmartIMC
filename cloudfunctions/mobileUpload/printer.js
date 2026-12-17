const crypto = require('node:crypto');
const post = require('./spark-http');
const valid = (ok, message='请检查文件和打印设置。') => {
  if (!ok) throw Object.assign(new Error(message), { safe:true });
};
async function printer(owner, e) {
  const key = process.env.SPARK_PRINT_KEY;
  valid(key?.length === 64, '打印服务尚未配置。');
  const {op, job, ext, size, bytes, offset, copies, sides} = e;
  const input = {owner, op, time:Date.now(), nonce:crypto.randomUUID()};
  if (op === 'start') {
    valid(typeof ext==='string' && /^(pdf|docx?|xlsx?|pptx?|png|jpe?g)$/.test(ext));
    valid(Number.isSafeInteger(size) && size>0 && size<=20971520);
    Object.assign(input, {job:crypto.randomBytes(16).toString('hex'), ext, size});
  } else if (op !== 'status') {
    valid(typeof job==='string' && /^[a-f0-9]{32}$/.test(job));
    input.job = job;
    if (op === 'chunk') {
      valid(Number.isSafeInteger(offset) && offset>=0 && offset<20971520 && offset%262144===0);
      valid(typeof bytes==='string' && bytes.length<=349528 && /^[a-zA-Z0-9+/]+={0,2}$/.test(bytes));
      Object.assign(input, {offset,bytes});
    } else if (op === 'preview') {
      valid(Number.isInteger(e.page) && e.page >= 1 && e.page <= 200, '页码超出范围。');
      input.page = e.page;
    } else if (op === 'submit') {
      valid(e.confirmed===true && Number.isInteger(copies) && copies>=1 && copies<=10 &&
        ['one-sided','two-sided-long-edge','two-sided-short-edge'].includes(sides));
      Object.assign(input,{copies,sides});
    } else valid(['prepare','result','cancel'].includes(op));
  }
  const body = JSON.stringify(input);
  const signature = crypto.createHmac('sha256', key).update(body).digest('hex');
  let result;
  try {
    const res = await post('/imc-print', {body, signal:AbortSignal.timeout(op==='prepare'?45000:(op==='submit'||op==='preview')?30000:18000),
      headers:{'content-type':'application/json','X-IMC-Signature':signature}});
    if (!res.ok) { await res.body.cancel(); throw Error('gateway'); }
    result = await res.json();
  } catch (_) {
    valid(false, op==='submit' ? '未能确认队列结果，请先检查打印机，避免重复打印。' : '打印服务暂时无法连接，请稍后刷新。');
  }
  valid(result?.ok, result?.message || '打印服务暂时不可用。');
  if (op === 'preview') {
    valid(result.page === input.page && typeof result.image === 'string' &&
      result.image.startsWith('/9j/') && result.image.length <= 380000, '预览内容无效。');
    return {page:result.page,image:result.image};
  }
  return result;
}
// Only the operator can request a read-only deployment probe outside WeChat.
async function check(e) {
  const key=process.env.SPARK_PRINT_KEY;
  if (!key || !Number.isSafeInteger(e.time) || Math.abs(e.time-Date.now())>90000 ||
      !/^[a-f0-9]{64}$/.test(e.signature || '') ||
      !crypto.timingSafeEqual(crypto.createHmac('sha256',key).update('printerCheck:'+e.time).digest(),Buffer.from(e.signature,'hex')))
    return {ok:false};
  return printer('operator',{op:'status'});
}
module.exports={printer,check};
