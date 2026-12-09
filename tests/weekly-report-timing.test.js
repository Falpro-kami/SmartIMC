const test = require('node:test');
const assert = require('node:assert/strict');
const database = require('./helpers/memory-db');
const access = require('../cloudfunctions/weeklyReport/access');
const service = require('../cloudfunctions/weeklyReport/service');
const publisher = require('../cloudfunctions/weeklyPublish/publisher');
const stamp = text => Date.parse(text + ':00+08:00');
const id = (prefix, n) => prefix + '_' + String(n).padStart(32, '0');

test('旧标题按实际周期显示，跨月、跨年以周四归属月份', () => {
  const weekly = require('../miniprogram/services/weekly');
  const formatters = ['weeklyReport', 'weeklyPublish', 'memberAccess', 'imcAssistant']
    .map(name => require('../cloudfunctions/' + name + '/weekly-title'));
  for (const [startDate, title] of [
    ['2026-11-23', '2026年11月第4周周报'], ['2026-11-30', '2026年12月第1周周报'],
    ['2026-12-01', '2026年12月第1周周报'], ['2026-12-07', '2026年12月第2周周报'],
    ['2027-01-03', '2026年12月第5周周报'], ['2027-01-04', '2027年1月第1周周报'],
    ['2025-12-29', '2026年1月第1周周报']
  ]) {
    const legacy = { startDate, endDate: startDate, status: 'scheduled', title: '2026-11-23 至 2026-11-29 周报' };
    assert.equal(weekly.periodView(legacy).title, title);
    assert.equal(weekly.listLayout([legacy], { canManage: true })[0].rows[0].displayTitle, title);
    for (const format of formatters) assert.equal(format(startDate), title);
  }
});

test('调整定时发布时间，保留两个节点的间隔，包括跨月跨日', t => {
  let definition;
  global.Component = value => { definition = value; };
  t.after(() => delete global.Component);
  require('../miniprogram/components/weekly-reports/index');
  const form = { scheduled: true, publishDate: '2026-11-23', publishTime: '22:00',
    deadlineDate: '2026-11-29', deadlineTime: '23:30', missingDate: '2026-11-30', missingTime: '08:00',
    startDate: '2026-11-23', endDate: '2026-11-29', title: '本期' };
  const page = { data: { form }, update(patch) { for (const [key, value] of Object.entries(patch)) form[key.slice(5)] = value; } };
  const change = (field, value) => definition.methods.formInput.call(page, { currentTarget: { dataset: { field } }, detail: { value } });
  change('publishDate', '2026-11-30');
  change('publishTime', '23:00');
  assert.deepEqual([form.deadlineDate, form.deadlineTime, form.missingDate, form.missingTime], ['2026-12-07', '00:30', '2026-12-07', '09:00']);
  assert.equal(form.startDate, '2026-11-30');
});

for (const scheduled of [false, true]) test((scheduled ? '定时' : '手动') + '发布的周报按首次提交统计，归档后补交仍属缺交', async () => {
  let now = stamp('2026-11-23T08:00');
  const users = [1, 2, 3, 4].map(n => id('user', n));
  const pid = id('wp', 1);
  const db = database({ teamSync: { IMC: {} }, teamMembers: Object.fromEntries(users.map(user => [user,
    { teamId: 'IMC', status: 'active', roles: user === users[0] ? ['weekly_admin'] : [] }])) });
  const weekly = service(db, {}, access, () => now, {});
  const call = (action, data = {}, user = users[0]) => weekly.dispatch(user, { action, periodId: pid, ...data });
  const config = { id: pid, revision: 0, title: '本期周报', status: scheduled ? 'scheduled' : 'open', publishAt: '2026-11-23T09:00',
    startDate: '2026-11-23', endDate: '2026-11-29', deadline: '2026-11-29T18:00', missingAt: '2026-11-30T09:00',
    allowLateSubmit: false, allowLateEdit: true, roster: users.map((user, i) => ({ id: user, exempt: i === 3 ? '出差' : '' })) };
  await assert.rejects(call('savePeriod', { ...config, missingAt: config.deadline }), { businessCode: 'INVALID_INPUT' });
  await call('savePeriod', config);
  if (scheduled) {
    now = stamp(config.publishAt) + 120000;
    await publisher(db, access, () => now)();
  }
  const submit = async (i, revision = 0) => {
    const fid = id('wf', i + 1);
    db.put('weeklyFiles', fid, { teamId: 'IMC', periodId: pid, ownerId: users[i], status: 'ready', name: '周报.pdf', size: 400, ext: 'pdf', sha256: 'fixture', fileID: 'file' });
    return call('submit', { fileIds: [fid], revision, requestId: id('ws', i + 10 * revision) }, users[i]);
  };
  now = stamp(config.deadline) - 1;
  await submit(0);
  now++;
  await submit(1);
  await submit(0, 1);
  const counts = async () => (await call('team')).counts;
  assert.deepEqual(await counts(), { onTime: 1, late: 1, missing: 0 });
  now = stamp(config.missingAt);
  assert.deepEqual(await counts(), { onTime: 1, late: 1, missing: 1 });
  const info = await call('configuration');
  await call('savePeriod', { ...config, status: 'archived', revision: info.period.revision });
  await submit(2);
  await assert.rejects(submit(3), { businessCode: 'NOT_REQUIRED' });
  const result = await call('team');
  assert.deepEqual(result.counts, { onTime: 1, late: 1, missing: 1 });
  const memberList = await call('list', {}, users[3]);
  const card = memberList.periods.find(p => p.id === pid);
  assert.deepEqual(card.submissionSummary, { required: 3, onTime: 1, late: 1, missing: 1 });
  assert.equal(memberList.canReadTeam, false);
  assert.equal(card.roster, undefined);
  assert.equal(card.rows, undefined);
  await assert.rejects(call('team', {}, users[3]), { businessCode: 'FORBIDDEN' });
  assert.equal(result.submitted, 3);
  assert.equal(result.rows[2].timingLabel, '缺交（已补交）');
  assert.match((await call('exportStats')).csv, /缺交（已补交）/);
});

test('每周重复按北京时间跨年顺延，重试只发布一次，可修改下一期或停止循环', async () => {
  const admin = id('user', 1), period = id('wp', 1);
  let now = stamp('2026-12-27T18:00');
  const db = database({ teamSync: { IMC: {} }, teamMembers: {
    [admin]: { teamId: 'IMC', status: 'active', roles: ['weekly_admin'] }
  } });
  const weekly = service(db, {}, access, () => now, {});
  const publish = publisher(db, access, () => now);
  const save = config => weekly.dispatch(admin, { action: 'savePeriod', ...config });
  const config = { id: period, title: '2026-12-28 至 2027-01-03 周报', revision: 0,
    startDate: '2026-12-28', endDate: '2027-01-03', publishAt: '2026-12-28T09:00',
    deadline: '2027-01-03T18:00', missingAt: '2027-01-04T08:30', status: 'scheduled',
    allowLateEdit: true, allowLateSubmit: true, roster: [{ id: admin, exempt: '' }], repeatWeekly: true,
    templateId: id('wt', 5), templateName: '实验进展', schema: require('../miniprogram/utils/weekly-form').defaults() };
  await save(config);
  now = stamp(config.publishAt) + 90000;
  db.failNextWrite('weeklyAudit');
  await assert.rejects(publish());
  assert.deepEqual(db.rows('weeklyPeriods').map(p => p.status), ['scheduled']);
  await Promise.all([publish(), publish()]);
  const periods = () => db.rows('weeklyPeriods');
  const next = periods().find(p => p.status === 'scheduled');
  assert.equal(periods().length, 2);
  assert.equal(db.rows('teamMessages').length, 1);
  assert.equal(next.rootPeriodId, next._id);
  assert.equal(next.templateId, config.templateId);
  assert.equal(next.hasActivity, false);
  assert.equal(next.title, '2027年1月第1周周报');
  assert.deepEqual([next.publishAtMs, next.deadlineMs, next.missingAtMs],
    ['2027-01-04T09:00', '2027-01-10T18:00', '2027-01-11T08:30'].map(stamp));
  const second = { ...config, id: next._id, revision: next.revision, title: '组会周报',
    startDate: next.startDate, endDate: next.endDate, publishAt: '2027-01-04T09:00',
    deadline: '2027-01-10T18:00', missingAt: '2027-01-11T08:30' };
  delete second.repeatWeekly; // A previously released client edits the pending period.
  await save(second);
  now = stamp('2027-01-19T10:00');
  await publish();
  const third = periods().find(p => p.status === 'scheduled');
  assert.equal(third.title, '2027年1月第4周周报');
  assert.equal(third.publishAtMs, stamp('2027-01-25T09:00'));
  const stop = { ...second, id: third._id, revision: third.revision, startDate: third.startDate,
    endDate: third.endDate, publishAt: '2027-01-25T09:00', deadline: '2027-01-31T18:00',
    missingAt: '2027-02-01T08:30', repeatWeekly: false };
  await save(stop);
  now = third.publishAtMs;
  await publish();
  assert.deepEqual(periods().map(p => p.status), ['open', 'open', 'open']);
});
