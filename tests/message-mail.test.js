const test = require('node:test');
const assert = require('node:assert/strict');
const database = require('./helpers/memory-db');
const delivery = require('../cloudfunctions/messageMail/delivery');
const access = require('../cloudfunctions/memberAccess/access');
const policy = require('../cloudfunctions/memberAccess/sharing-policy');
const inbox = require('../cloudfunctions/memberAccess/messages');

test('领导的消息列表、红点、深链与邮件仅限本人请假及身份变更，即使旧消息已排队', async () => {
  const db = database(), sent = [], member = {_id:'chief',teamId:'IMC',status:'active',roles:['leader','finance_admin']};
  db.put('teamMembers','chief',member);
  db.put('userProfiles','chief',{email:'chief@example.org'});
  const kinds = [['weekly',['chief']],['announcement',['chief']],['finance','role:finance_admin'],
    ['sharing','chief'],['challenge','chief'],['leave','chief'],['member_change','chief'],['leave','other']];
  const ids = kinds.map(([kind,recipientKey],i) => {
    const key = 'msg_' + i.toString(16).padStart(32,'0');
    db.put('teamMessages',key,{kind,recipientKey,teamId:'IMC',title:kind,createdMs:100+i,readBy:[],mailDue:0});
    return key;
  });
  const svc = inbox(db,access), result = await svc.list('chief',{});
  assert.deepEqual(result.messages.map(row=>row.title),['member_change','leave']);
  assert.equal(result.unreadCount,2);
  assert.equal((await svc.read('chief',{id:ids[2]})).code,'FORBIDDEN');
  const run = delivery(db,async (email,title)=>sent.push(title),()=>1000);
  for (const id of ids) await run(1,null,[id]);
  await run(1,null,ids);
  assert.deepEqual(sent,['leave','member_change']);
});

test('新消息提交后按 ID 唤醒，成功不再安排任务；失败只重试待投递记录', async () => {
  const db = database(), events = require('../cloudfunctions/memberAccess/message-event');
  const {nextTime} = require('../cloudfunctions/weeklySharing/schedule');
  const id = 'msg_' + 'a'.repeat(32);
  const row = {teamId:'IMC',recipientKey:['pilot','other'],title:'提醒',body:'正文',createdMs:Date.now()};
  for (const key of row.recipientKey) {
    db.put('userProfiles',key,{email:key+'@example.org'});
    db.put('teamMembers',key,{teamId:'IMC', status:'active', roles:[]});
  }
  let now = Date.now()+1000, fail = true, calls = 0;
  const run = delivery(db,async to => {
    assert.equal(to,'pilot@example.org');
    if (fail) throw Error('temporary failure');
  },() => now);
  db.put('teamSecurity','message-mail-service',{key:'unit-test-key'});
  const cloud = {database:() => db,callFunction:async ({data}) => {
    calls++;
    assert.equal(await require('../cloudfunctions/weeklySharing/mail-auth').verify(db,data),true);
    assert.equal(await require('../cloudfunctions/weeklySharing/mail-auth').verify(db,{...data,ids:[]}),false);
    assert.deepEqual(data.ids,[id]);
    assert.equal(db.rows('teamMessages').length,1);
    return {result:await run(1,'pilot',data.ids)};
  }};
  await events.onMessages(cloud,async () => {})();
  assert.equal(calls,0);
  await events.onMessages(cloud,() => db.runTransaction(tx => events.write(tx,id,row)))();
  assert.equal(calls,1);
  const retry = await nextTime(db,'mail',now);
  assert.ok(retry > now && retry < Number.MAX_SAFE_INTEGER);
  fail = false;
  now = retry;
  await run(1,'pilot',true);
  assert.equal(db.rows('teamMessages')[0].mailAcceptedCount,1);
  assert.equal(await nextTime(db,'mail',now),Number.MAX_SAFE_INTEGER);
});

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
