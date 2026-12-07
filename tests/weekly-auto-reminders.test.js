const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const database = require('./helpers/memory-db');
const access = require('../cloudfunctions/weeklyPublish/access');
const reminders = require('../cloudfunctions/weeklyPublish/reminders');

const HOUR = 3600000;
const late = Date.parse('2026-11-29T18:00:00+08:00'), missing = late + 8 * HOUR;
const id = 'wp_' + '1'.repeat(32);
const memberIds = Array.from({ length: 20 }, (_, i) => 'user_' + String(i).padStart(32, '0'));
function fixture(overrides = {}) {
  const period = { status: 'open', teamId: 'IMC', title: '本周周报', publishedMs: late - 7 * HOUR,
    startDate: '2026-11-23', deadlineMs: late, missingAtMs: missing,
    roster: memberIds.map((id, i) => ({ id, exempt: i === 0 ? '免交' : '' })), ...overrides };
  const db = database({ teamSync: { IMC: {} }, weeklyPeriods: { [id]: period },
    teamMembers: Object.fromEntries(memberIds.map((member, i) => [member, { teamId: 'IMC', status: i === 1 ? 'removed' : 'active', roles: [] }])) });
  const report = (i, status) => db.put('weeklyReports', 'wr_' + createHash('sha256').update(id + ':' + memberIds[i]).digest('hex').slice(0, 32),
    { ownerId: memberIds[i], periodId: id, teamId: 'IMC', status });
  const run = now => reminders(db, access, () => now)();
  const recipients = title => db.rows('teamMessages').filter(row => row.title === title).flatMap(row => row.recipientKey).sort();
  return { db, report, run, recipients };
}

test('成为领导后，即使仍在旧应交名单中也不再收到任何阶段的催交通知', async () => {
  const {db,run} = fixture();
  db.put('teamMembers',memberIds[4],{teamId:'IMC',status:'active',roles:['leader']});
  for (const now of [late-2*HOUR,missing-HOUR,missing]) await run(now);
  assert.ok(db.rows('teamMessages').length > 0);
  assert.ok(db.rows('teamMessages').every(row => !row.recipientKey.includes(memberIds[4])));
});

test('三个催交节点只提醒仍未提交的有效成员，同一分钟并发执行或重试不重复发送', async () => {
  const { db, report, run, recipients } = fixture();
  report(2, 'submitted'); report(3, 'draft');
  assert.equal(await run(late - 2 * HOUR - 1), 0);
  await Promise.all([run(late - 2 * HOUR), run(late - 2 * HOUR)]);
  assert.deepEqual(recipients('周报提交时间提醒'), memberIds.slice(3));
  const message = db.rows('teamMessages')[0];
  assert.equal(message.subjectId, id);
  assert.equal(message.kind, 'weekly');
  await db.collection('teamMessages').doc(message._id).update({ data: { readBy: [memberIds[3]] } });
  assert.equal(await run(late - HOUR), 0);
  assert.deepEqual(db.rows('teamMessages')[0].readBy, [memberIds[3]]);
  report(3, 'submitted');
  assert.equal(await run(missing - HOUR - 1), 0);
  assert.equal(await run(missing - HOUR), 16);
  assert.deepEqual(recipients('周报即将计为缺交'), memberIds.slice(4));
  report(4, 'submitted');
  assert.equal(await run(missing), 15);
  assert.deepEqual(recipients('周报缺交提醒'), memberIds.slice(5));
  assert.equal(await run(missing + HOUR), 0);
});

test('错过时点只发当前阶段；短窗口、旧周期和已停止的周期按各自规则处理', async () => {
  const short = fixture({ missingAtMs: late + HOUR / 2 });
  await short.run(late);
  assert.equal(short.recipients('周报即将计为缺交').length, 18);
  assert.equal(short.recipients('周报提交时间提醒').length, 0);
  for (const overrides of [{ status: 'closed' }, { status: 'archived' }, { status: 'cancelled' }, { status: 'scheduled' },
    { supersededBy: 'new' }, { teamId: 'other' }, { publishedMs: late - HOUR }]) {
    assert.equal(await fixture(overrides).run(late - HOUR), 0);
  }
  assert.equal(await fixture().run(missing + 24 * HOUR), 0);
  assert.equal(await fixture({ missingAtMs: 0 }).run(late - HOUR), 18);
  assert.equal(await fixture({ missingAtMs: 0 }).run(missing), 0);
});

test('消息与游标一起提交，写入失败后可以重新执行', async () => {
  const { db, run, recipients } = fixture();
  db.failNextWrite('weeklyAudit');
  await assert.rejects(run(missing));
  assert.equal(db.rows('teamMessages').length, 0);
  assert.equal(await run(missing), 18);
  assert.equal(recipients('周报缺交提醒').length, 18);
});
