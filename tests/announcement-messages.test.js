const test = require('node:test');
const assert = require('node:assert/strict');
const database = require('./helpers/memory-db');
const access = require('../cloudfunctions/memberAccess/access');
const inbox = require('../cloudfunctions/memberAccess/messages');
const home = require('../cloudfunctions/memberAccess/home');
const delivery = require('../cloudfunctions/messageMail/delivery');
const post = { id: 'ann_' + 'a'.repeat(32), revision: 0, title: '实验室开放安排', body: '本周三开放。', pinned: false };

test('密钥失效保留版本，轮换后管理员立即生成，重复打开不会重复调用模型', async t => {
  const service = require('../cloudfunctions/imcAssistant/release-text');
  const {db,announcements} = setup();
  const slot = 'release_frontend';
  db.put('teamAnnouncements',slot,{status:'releasePending',teamId:'IMC',input:'更新说明',token:'receipt',scope:'frontend',version:'1.2'});
  assert.equal((await service(db,{slot})).ok,false);
  assert.equal((await service(db,{slot},'member')).ok,false);
  const oldKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'expired-test';
  t.after(() => { if (oldKey === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = oldKey; });
  const provider = t.mock.method(global,'fetch',async () => process.env.DEEPSEEK_API_KEY === 'expired-test'
    ? {ok:false,status:402} : {ok:true,json:async () => ({choices:[{finish_reason:'stop',message:{content:'{"title":"更新","body":"说明"}'}}]})});
  assert.equal((await service(db,{slot,token:'receipt'})).ready,false);
  assert.equal((await announcements.drafts('admin')).pending.length,1);
  assert.equal((await service(db,{slot},'admin')).ready,false);
  assert.equal(provider.mock.callCount(),1);
  process.env.DEEPSEEK_API_KEY = 'new-test';
  const attempts = await Promise.all([service(db,{slot},'admin'),service(db,{slot},'admin')]);
  assert.ok(attempts.some(result => result.ready));
  assert.equal((await service(db,{slot},'admin')).ready,true);
  assert.equal(provider.mock.callCount(),2);
  assert.equal((await announcements.drafts('admin')).drafts[0].title,'更新');
  assert.equal(db.rows('teamMessages').length,0);
});

function setup() {
  const active = { teamId: 'IMC', status: 'active', roles: [] };
  const db = database({ teamSync: { IMC: {} }, teamMembers: {
    admin: { ...active, roles: ['super_admin'] }, member: active, pending: { ...active, status: 'pending' },
    disabled: { ...active, status: 'disabled' }, outsider: { ...active, teamId: 'OTHER' }
  }, userProfiles: { admin: { name: '管理员' }, member: { email: 'member@example.org' } } });
  const messages = inbox(db, access);
  return { db, messages, announcements: home(db, access, null, null, messages) };
}

test('更新草稿隔离、过期保护、原子发布与两种投递渠道', async () => {
  for (const sendMail of [false, true]) {
    const {db, announcements, messages} = setup();
    const stream = 'release_frontend';
    const draft = {teamId:'IMC', status:'releaseDraft', scope:'frontend', announcementId:post.id,
      token:'first', version:'1.2', commit:'abc', title:post.title, body:post.body};
    db.put('teamAnnouncements', stream, draft);
    assert.equal((await announcements.list('member', {})).announcements.length, 0);
    await assert.rejects(announcements.drafts('member'), {businessCode:'FORBIDDEN'});
    await assert.rejects(announcements.get('member', {id:post.id}), {businessCode:'NOT_FOUND'});
    const [item] = (await announcements.drafts('admin')).drafts;
    assert.equal(item.sendMail, false);
    await assert.rejects(announcements.discard('member', item), {businessCode:'FORBIDDEN'});
    await assert.rejects(announcements.save('admin', {...item,token:'obsolete'}), {businessCode:'CONFLICT'});
    db.failNextWrite('teamMessages');
    await assert.rejects(announcements.save('admin', item));
    assert.equal((await announcements.drafts('admin')).drafts.length, 1);
    assert.equal(db.rows('teamMessages').length, 0);
    await announcements.save('admin', {...item,sendMail});
    await assert.rejects(announcements.save('admin', {...item,sendMail}), {businessCode:'CONFLICT'});
    assert.equal((await announcements.drafts('admin')).drafts.length, 0);
    assert.equal(db.rows('teamAnnouncements').find(r => r._id === stream).baseline, 'abc');
    const [notice] = db.rows('teamMessages');
    assert.equal((await messages.list('member', {})).unreadCount, 1);
    const sent = [];
    await delivery(db, async (...args) => sent.push(args))(0,null,[notice._id]);
    assert.equal(sent.length, sendMail ? 1 : 0);
    await announcements.save('admin', {...post,revision:1,body:'修订'});
    assert.equal(db.rows('teamAnnouncements').find(r => r._id === post.id).release.sendMail, sendMail);
    db.put('teamAnnouncements', stream, {...draft, token:'second', baseline:'abc'});
    await announcements.discard('admin', {...item, token:'second'});
    assert.equal(db.rows('teamAnnouncements').find(r => r._id === stream).baseline, 'abc');
    assert.equal(db.rows('teamMessages').length, 1);
  }
});

test('首次发布向有效成员创建未读公告，邮件与详情使用同一条消息', async () => {
  const { db, messages, announcements } = setup();
  await announcements.save('admin', post);
  const [notice] = db.rows('teamMessages');
  assert.deepEqual(notice.recipientKey, ['admin', 'member']);
  const listed = await messages.list('member', {});
  assert.equal(listed.unreadCount, 1);
  assert.equal(listed.messages[0].body, post.body);
  assert.equal((await messages.open('member', { id: notice._id })).url, '/pages/module/index?id=announcements&announcement=' + post.id);
  const sent = [];
  await delivery(db, async (...args) => sent.push(args), () => notice.mailDue + 1)(0, null, [notice._id]);
  assert.deepEqual(sent.map(args => args.slice(0, 3)), [['member@example.org', notice.title, post.body]]);
  await messages.read('member', { id: notice._id });
  await announcements.save('admin', { ...post, revision: 1, pinned: true, body: '改为周四开放。' });
  const [edited] = db.rows('teamMessages');
  assert.equal(edited.body, '改为周四开放。');
  assert.equal(edited.mailDone, true);
  assert.equal((await messages.list('member', {})).unreadCount, 0);
  await announcements.withdraw('admin', { id: post.id, revision: 2 });
  assert.equal((await messages.open('member', { id: notice._id })).url, '');
  assert.equal(db.rows('teamMessages').length, 1);
});

test('公告和消息同时提交，失败可重试，翻页和重复发布不会漏发或重发', async () => {
  const { db, announcements } = setup();
  for (let n = 0; n < 100; n++) db.put('teamMembers', 'u' + n, { teamId: 'IMC', status: 'active' });
  await assert.rejects(announcements.save('member', post), { businessCode: 'FORBIDDEN' });
  db.failNextWrite('teamMessages');
  await assert.rejects(announcements.save('admin', post));
  assert.equal(db.rows('teamAnnouncements').length, 0);
  await announcements.save('admin', post);
  await assert.rejects(announcements.save('admin', post), { businessCode: 'CONFLICT' });
  const notices = db.rows('teamMessages');
  assert.equal(notices.length, 1);
  assert.equal(new Set(notices[0].recipientKey).size, 102);
  await announcements.withdraw('admin', { id: post.id, revision: 1 });
  assert.equal(db.rows('teamMessages')[0].mailDone, true);
});
