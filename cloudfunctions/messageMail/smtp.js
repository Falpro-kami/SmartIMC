const { createHash } = require('node:crypto');
const hash = value => createHash('sha256').update(value).digest('hex').slice(0, 32);
const validAddress = value => typeof value === 'string' && value.length <= 254 &&
  /^[^\s@,;<>:"()\\]+@[^\s@,;<>:"()\\]+\.[^\s@,;<>:"()\\]+$/.test(value);

function smtp(env) {
  if (!validAddress(env.SMTP_USER) || !env.SMTP_PASS) return null;
  const transport = require('nodemailer').createTransport({
    host: 'smtp.qq.com', port: 465, secure: true,
    auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
    connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 10000
  });
  return (to, subject, text, id) => transport.sendMail({
    from: {name: '智慧IMC', address: env.SMTP_USER}, to: {address: to, name: ''},
    subject, text, messageId: '<' + hash(id) + '@' + env.SMTP_USER.split('@')[1] + '>'
  });
}

module.exports = {smtp, validAddress};