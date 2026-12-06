const test = require('node:test');
const assert = require('node:assert/strict');
const database = require('./helpers/memory-db');
const delivery = require('../cloudfunctions/messageMail/delivery');
const access = require('../cloudfunctions/memberAccess/access');
const policy = require('../cloudfunctions/memberAccess/sharing-policy');
const inbox = require('../cloudfunctions/memberAccess/messages');

test('单成员启用覆盖个人、多人和角色消息，仅投递本人且跳过启用前的消息', async () => {
  const db = database(), sent = [];
  for (const id of ['pilot','other']) {
    db.put('teamMembers',id,{teamId:'IMC', status:'active',roles:['super_admin']});
    db.put('userProfiles',id,{email:id+'@example.org'});
  }
  for (const [id,key,time] of [['direct','pilot',10],['group',['other','pilot'],10],['role','role:super_admin',11],
    ['ineligible','role:finance_admin',11],['private','other',11],['old','pilot',9]]) {
    db.put('teamMessages',id,{teamId:'IMC',recipientKey:key,title:id,createdMs:time});
  }
  const run = delivery(db,async (email,title) => sent.push(email+':'+title),() => 20);
  await Promise.all([run(10,'pilot'),run(10,'pilot')]);
  assert.deepEqual(sent.sort(),['pilot@example.org:direct','pilot@example.org:group','pilot@example.org:role']);
  assert.equal(db.rows('teamMessages').find(m => m._id === 'private').mailDone,undefined);
});

test('各业务使用同一消息记录，邮件收件人与消息中心一致', async () => {
  const people = {one:[], two:[], finance:['finance_admin'], leader:['leader'], sys:['super_admin'],
    academic:['academic_admin'], [policy.REVIEWER_ID]:['academic_admin']};
  const db = database();
  for (const [id,roles] of Object.entries(people)) {
    db.put('teamMembers',id,{teamId:'IMC',status:'active',roles});
    db.put('userProfiles',id,{email:id+'@example.org'});
  }
  const kinds = ['weekly','leave','finance','member_application','challenge','sharing','member_change','future'];
  const keys = [['one','two','one'],'leader','role:finance_admin','role:super_admin','role:academic_admin',
    'role:sharing_reviewer','two','one'];
  kinds.forEach((kind,i) => db.put('teamMessages','msg'+i,{kind,title:kind,body:kind+'正文',createdMs:10,
    teamId:'IMC', recipientKey:keys[i],deletedBy:i === 0 ? ['two'] : []}));
  const sent = [];
  const run = delivery(db,async (email,title,body) => {
    assert.equal(body,title+'正文'); sent.push(email+':'+title);
  },() => 20);
  await Promise.all([run(5),run(5)]);
  await run(5);
  const expected = [];
  for (const id of Object.keys(people)) {
    for (const message of (await inbox(db,access).list(id,{})).messages) expected.push(id+'@example.org:'+message.title);
  }
  assert.deepEqual(sent.sort(),expected.sort());
});

test('启动前的历史消息、无邮箱及被撤权成员跳过，临时失败可重试', async () => {
  let now = 20, attempts = 0;
  const db = database();
  for (const id of ['one','two','three']) db.put('teamMembers',id,{teamId:'IMC',status:id==='three'?'removed':'active',roles:[]});
  for (const id of ['one','three']) db.put('userProfiles',id,{email:id+'@example.org'});
  for (const [id,time] of [['old',1],['new',10]]) db.put('teamMessages',id,{teamId:'IMC',createdMs:time,
    title:id,body:id,recipientKey:['one','two','three']});
  const run = delivery(db,async (to,title) => {
    assert.equal(to,'one@example.org'); assert.equal(title,'new');
    if (!attempts++) throw Error('temporary error');
  },() => now);
  await run(5); await run(5);
  assert.equal(attempts,1);
  now += 180000;
  await run(5); await run(5);
  assert.equal(attempts,2);
});
