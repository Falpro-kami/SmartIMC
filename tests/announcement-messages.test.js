const test = require('node:test');
const assert = require('node:assert/strict');
const database = require('./helpers/memory-db');
const access = require('../cloudfunctions/memberAccess/access');
const inbox = require('../cloudfunctions/memberAccess/messages');
const home = require('../cloudfunctions/memberAccess/home');
const delivery = require('../cloudfunctions/messageMail/delivery');
const post = { id: 'ann_' + 'a'.repeat(32), revision: 0, title: '实验室开放安排', body: '本周三开放。', pinned: false };

function setup() {
  const active = { teamId: 'IMC', status: 'active', roles: [] };
  const db = database({ teamSync: { IMC: {} }, teamMembers: {
    admin: { ...active, roles: ['super_admin'] }, member: active, pending: { ...active, status: 'pending' },
    disabled: { ...active, status: 'disabled' }, outsider: { ...active, teamId: 'OTHER' }
  }, userProfiles: { admin: { name: '管理员' }, member: { email: 'member@example.org' } } });
  const messages = inbox(db, access);
  return { db, messages, announcements: home(db, access, null, null, messages) };
}

test('更新弹窗仅系统管理员可发布，按人确认，编辑保留进度，撤下立即生效',async()=>{
  const {db,announcements:a}=setup();
  db.put('teamMembers','viewer',{teamId:'IMC',roles:['leader'],status:'active'});
  await assert.rejects(a.save('member',{...post,isUpdate:true}),{businessCode:'FORBIDDEN'});
  await a.save('admin',{...post,isUpdate:true});
  const [msg]=db.rows('teamMessages');
  assert.match(msg.title,/^更新公告/);
  assert.ok(!msg.recipientKey.includes('viewer'));
  for (const who of ['admin','member','viewer']) {
    const {update}=await a.pendingUpdate(who);
    assert.equal(update.id,post.id);
    assert.equal(update.body,post.body);
    assert.equal(update.updatePending,undefined);
  }
  await assert.rejects(a.pendingUpdate('disabled'));
  await assert.rejects(a.acknowledgeUpdate('pending',post));
  await Promise.all([a.acknowledgeUpdate('member',post),a.acknowledgeUpdate('member',post)]);
  await a.save('admin',{...post,revision:1,title:'修正'});
  assert.equal((await a.pendingUpdate('member')).update,null);
  assert.equal((await a.pendingUpdate('admin')).update.title,'修正');
  assert.equal(db.rows('teamMessages').length,1);
  await a.withdraw('admin',{id:post.id,revision:2});
  assert.equal((await a.pendingUpdate('viewer')).update,null);
});
test('普通公告不弹窗，不能通过编辑升级为更新公告',async()=>{
  const {announcements:a}=setup();
  await a.save('admin',post);
  await a.save('admin',{...post,revision:1,isUpdate:true});
  assert.equal((await a.pendingUpdate('member')).update,null);
});
test('停用自动公告后旧版仍能手写，历史草稿保留且不能触发投递', async () => {
  const {db, announcements} = setup();
  const stream = 'release_frontend';
  db.put('teamAnnouncements', stream, {teamId:'IMC', status:'releaseDraft', announcementId:post.id, token:'old'});
  db.put('teamAnnouncements', 'release_cloud_test', {teamId:'IMC', status:'releasePending'});
  const before = db.rows('teamAnnouncements');
  assert.deepEqual(await announcements.drafts('admin'), {ok:true, drafts:[], pending:[]});
  await assert.rejects(announcements.drafts('member'));
  await assert.rejects(announcements.save('admin', {...post,stream,token:'old',sendMail:true}), {businessCode:'CONFLICT'});
  assert.deepEqual(db.rows('teamAnnouncements'), before);
  assert.equal(db.rows('teamMessages').length, 0);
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
