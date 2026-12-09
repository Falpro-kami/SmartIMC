const test = require('node:test');
const assert = require('node:assert/strict');
const dbFactory = require('./helpers/memory-db');
const access = require('../cloudfunctions/weeklyReport/access');
const service = require('../cloudfunctions/weeklyReport/service');
const memory = require('../cloudfunctions/weeklyReport/memory');
const id = (type, n) => type + '_' + String(n).padStart(32, '0');
const a = id('user', 1), b = id('user', 2), admin = id('user', 3);
const old = id('wp', 1), next = id('wp', 2), image = id('wf', 1);
const schema = { sections: [{ id: 'work', title: '工作', fields: [
  { id: 'body', type: 'text', required: false, label: '进展', maxLength: 500 },
  { id: 'stage', type: 'single', required: true, label: '阶段', options: ['完成','开始'] },
  { id: 'tasks', type: 'multiple', required: false, label: '任务', options: ['甲','乙'] },
  { id: 'doc', type: 'attachment', required: false, label: '附件', maxCount: 5, maxSizeMB: 5 }
] }] };
const period = { teamId: 'IMC', status: 'open', startDate: '2026-12-01', endDate: '2026-12-06',
  deadlineMs: Date.parse('2027-01-01'), roster: [a,b].map(id => ({ id, name: id })), templateId: id('wt', 1), templateName: '工作', schema };
const answers = { stage: '完成', tasks: ['甲','乙'], body: { ops: [{ insert: '进展', attributes: { bold: true } },
  { insert: { image: 'imc-image:' + image } }, { insert: '\n' }] } };
test('填写页自动勾选，改选不会清除灰字，改正文后恢复正常且不改动原快照', async t => {
  let component;
  global.Component = value => { component = value; };
  global.wx = {};
  t.after(() => { delete global.Component; delete global.wx; });
  require('../miniprogram/components/weekly-reports/index');
  const page = { ...component.methods, data: structuredClone(component.data), update(patch) { Object.assign(this.data, patch); } };
  t.after(() => clearTimeout(page._draftTimer));
  const { call } = await setup();
  const result = await call('get');
  page.accept(result);
  assert.deepEqual(page.data.selectedFields, ['body','tasks']);
  assert.equal(page.data.sourcePeriodId, old);
  const change = answers => page.answersChange({ detail: { answers, selectedFields: page.data.selectedFields } });
  change({ ...page.data.answers, stage: '开始' });
  assert.deepEqual(page.data.inheritedFields, ['body']);
  change({ ...page.data.answers, body: { ops: [{ insert: '新内容' }] } });
  assert.deepEqual(page.data.inheritedFields, []);
  assert.equal(result.prefill.answers.body.ops[0].insert, '进展');
});
async function setup() {
  const db = dbFactory({ teamSync: { IMC: {} }, teamMembers: Object.fromEntries([a,b,admin].map(key =>
    [key, { teamId: 'IMC', status: 'active', roles: key === admin ? ['weekly_admin'] : [] }])),
    weeklyPeriods: { [old]: period, [next]: { ...period, startDate: '2026-12-08', endDate: '2026-12-13' } },
    weeklyFiles: { [image]: { teamId: 'IMC', ownerId: a, periodId: old, fieldId: 'body', kind: 'image',
      status: 'ready', ext: 'png', fileID: 'cloud://frozen', name: 'test.png', size: 256, sha256: 'test' } } });
  const api = service(db, { getTempFileURL: async ({ fileList }) => ({ fileList: fileList.map(fileID =>
    ({ status: 0, fileID, tempFileURL: 'https://example.org/img' })) }) }, access, () => Date.parse('2026-12-10'), {});
  const call = (action, params = {}, user = a) => api.dispatch(user, { action, periodId: next, ...params });
  await call('submit', { periodId: old, requestId: id('ws',1), revision: 0, answers, selectedFields: ['body','tasks'] });
  await call('saveDraft', { periodId: old, requestId: id('wd',1), revision: 1, answers: { stage: '开始' }, selectedFields: [] });
  return { db, call };
}
test('同模板只读上期已提交快照，直接提交保留配图，重复提交不增加文件', async () => {
  const { db, call } = await setup();
  const result = await call('get'), p = result.prefill;
  assert.equal(result.report, null);
  assert.deepEqual(result.inheritedFields, ['body']);
  assert.deepEqual(p.selectedFields, ['body','tasks']);
  assert.deepEqual(p.answers.tasks, ['甲','乙']);
  assert.equal(p.answers.stage, '完成');
  assert.deepEqual(p.answers.body.ops[0], answers.body.ops[0]);
  const alias = p.files[0].id;
  assert.notEqual(alias, image);
  assert.equal(p.answers.body.ops[1].insert.image, 'imc-image:' + alias);
  assert.equal(result.imageURLs[alias], 'https://example.org/img');
  assert.equal(db.rows('weeklyFiles').length, 1);
  const payload = { ...p, revision: 0, requestId: id('ws',2) };
  const saved = await call('submit', payload);
  await call('submit', payload);
  assert.deepEqual(saved.report.answers, p.answers);
  assert.deepEqual(saved.inheritedFields, []);
  assert.equal(db.rows('weeklyFiles').length, 2);
  assert.equal((await call('download', { fileId: alias }, admin)).url, 'https://example.org/img');
  assert.equal((await call('get', { ownerId: a }, admin)).prefill, null);
});
test('本期草稿优先，去掉图片、清空选项后不再回填，原图仍在', async () => {
  const { call } = await setup();
  const { prefill } = await call('get');
  await call('saveDraft', { ...prefill, revision: 0, requestId: id('wd', 2) });
  const reopened = await call('get');
  assert.deepEqual(reopened.inheritedFields, ['body']);
  assert.deepEqual(reopened.report.answers, prefill.answers);
  await call('saveDraft', { answers: {}, selectedFields: [], revision: 1, requestId: id('wd', 3) });
  const cleared = await call('get');
  assert.deepEqual(cleared.report.answers, {});
  assert.equal(cleared.prefill, null);
  assert.equal((await call('download', { fileId: image })).url, 'https://example.org/img');
});
test('同名不同模板、其他成员、伪造跨期图片均隔离', async () => {
  const { call, db } = await setup();
  const { prefill } = await call('get');
  assert.equal((await call('get', {}, b)).prefill, null);
  await assert.rejects(call('get', { ownerId: a }, b), { businessCode: 'FORBIDDEN' });
  const payload = { ...prefill, revision: 0, requestId: id('ws', 3) };
  await assert.rejects(call('submit', payload, b), { businessCode: 'FORBIDDEN' });
  await assert.rejects(call('submit', { ...payload, answers }), { businessCode: 'FORBIDDEN' });
  db.put('weeklyPeriods', next, { ...period, startDate: '2026-12-08', templateId: id('wt', 2) });
  assert.equal((await call('get')).prefill, null);
  await assert.rejects(call('submit', payload), { businessCode: 'FORBIDDEN' });
});
test('老快照按名称和结构匹配，模板调整剔除失效选项、附件、过长正文', () => {
  const current = { ...period, _id: next, startDate: '2026-12-08', schema: structuredClone(schema) };
  const prior = { ...period, _id: old };
  assert.ok(memory.matches(current, { ...prior, templateId: '' }));
  assert.ok(!memory.matches(current, { ...prior, templateId: '', templateName: '其他' }));
  assert.ok(!memory.matches(current, { ...prior, startDate: '2026-12-09' }));
  current.schema.sections[0].fields[2].options = ['甲'];
  current.schema.sections[0].fields[0].maxLength = 1;
  const p = memory.build(current, prior, { teamId: 'IMC', status: 'submitted', periodId: old, ownerId: a,
    answers: { ...answers, doc: [id('wf',3)] }, selectedFields: ['body','tasks','doc'] }, a);
  assert.deepEqual(p.answers, { stage: '完成', tasks: ['甲'] });
  assert.deepEqual(p.inheritedFields, []);
});
