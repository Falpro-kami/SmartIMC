const test = require('node:test');
const assert = require('node:assert/strict');
const database = require('./helpers/memory-db');
const knowledge = require('../cloudfunctions/imcAssistant/knowledge');
const business = require('../cloudfunctions/imcAssistant/business-sources');
const retrieval = require('../cloudfunctions/imcAssistant/retrieval');
const { countTokens, systemPrompt, fitEvidence, OUTPUT_TOKENS } = require('../cloudfunctions/imcAssistant/context-budget');

const active = { teamId: 'IMC', status: 'active', roles: [] };
test('领导检索团队进度仅返回摘要，撤销角色后旧引用失效', async () => {
  const snapshot = {teamId:'IMC',revision:1};
  const db = database({
    financeClaims:{f:{...snapshot,ownerId:'other',ownerName:'甲',category:'物料',amount:12,status:'已签字',description:'private'}},
    leaveRequests:{l:{...snapshot,ownerId:'other',ownerName:'甲',reviewerId:'else',status:'approved',startMs:1000,endMs:2000,reason:'private'}},
    challengeEvents:{e:{...snapshot,status:'published',name:'比赛',startMs:1,endMs:2000}},
    challengeTeams:{g:{...snapshot,eventId:'e',name:'一队',memberNames:['甲'],work:{file:{name:'private'}}}}
  });
  const service = business(db), leader = {...active,_id:'lead',roles:['leader']};
  for (const [source,kind] of [['finance','finance'],['leave','leaveSchedule'],['challenge','challengeTeamProgress']]) {
    const item = (await service.lookup(leader,{source,scope:'team'})).find(r=>r.kind===kind);
    assert.ok(item,source);
    assert.doesNotMatch(item.text,/private/);
    assert.equal(await service.canReadCitation(leader,item),true);
    assert.equal(await service.canReadCitation({...leader,roles:[]},item),false);
  }
});
test('云盘接收超出普通附件限制的任意格式，移动分区保留附件和版本校验', async t => {
  const prefix = require('../cloudfunctions/imcAssistant/knowledge-files').storagePrefix;
  const size = 101 * 1024 ** 2;
  const cloud = { getTempFileURL: async () => ({fileList:[{status:0, tempFileURL:'https://example.invalid/file'}]}), callFunction: async ({name, data}) => {
    assert.equal(name, 'adminData');
    assert.equal(data.action, 'copyDriveUpload');
    assert.equal(data.ownerId, 'owner');
    return {result:{ok:true, fileID: prefix + 'knowledge-files/' + data.fileId + '.raw', fingerprint: 'cos:test:' + size}};
  }, deleteFile: async () => {} };
  const service = knowledge(database(seed()), cloud);
  const payload = { name: '实验数据.raw', size, drive: true };
  const { file, cloudPath } = await service.dispatch('owner', 'prepare', payload);
  await assert.rejects(service.dispatch('owner', 'prepare', { ...payload, drive: false }), { businessCode: 'INVALID_FILE' });
  await assert.rejects(service.dispatch('owner', 'prepare', { ...payload, size: 0 }), { businessCode: 'INVALID_FILE' });
  const upload = { fileId: file.id, fileID: prefix + cloudPath };
  await assert.rejects(service.dispatch('editor', 'finish', upload), { businessCode: 'INVALID_FILE' });
  const saved = await service.dispatch('owner', 'finish', upload);
  assert.equal(saved.file.indexState, 'attachment');
  const { entry } = await service.dispatch('owner', 'save', { ...article, fileIds: [file.id] });
  const move = { ...entry, category: '项目与复盘', fileIds: [file.id] };
  const moved = (await service.dispatch('editor', 'save', move)).entry;
  assert.equal(moved.category, move.category);
  assert.equal(moved.files[0].drive, true);
  assert.equal(moved.files[0].id, file.id);
  await assert.rejects(service.dispatch('owner', 'save', move), { businessCode: 'CONFLICT' });
  const download = { id: entry.id, fileId: file.id, offset: 0 };
  const metadata = await service.dispatch('editor', 'download', {...download,localCopy:true});
  assert.deepEqual(Object.keys(metadata).sort(), ['memberId','ok','total','version']);
  assert.equal(metadata.memberId,'editor');
  assert.match(metadata.version,/^[a-f0-9]{32}$/);
  await assert.rejects(service.dispatch('removed','download',{...download,localCopy:true}),{businessCode:'ACCESS_DENIED'});
  assert.equal((await service.dispatch('editor', 'download', download)).total, size);
  await assert.rejects(service.dispatch('removed', 'download', download), { businessCode: 'ACCESS_DENIED' });
  let failRange = false;
  t.mock.method(global, 'fetch', async (_url, options) => {
    assert.equal(options.headers.Range, 'bytes=' + (size-3) + '-' + (size-1));
    return new Response('end', {status:206, headers:{'content-length':'3',
      'content-range':failRange ? 'bytes 0-2/3' : 'bytes ' + (size-3) + '-' + (size-1) + '/' + size}});
  });
  const last = {...download, offset:size-3, chunk:true};
  assert.deepEqual(await service.dispatch('editor','download',last), {ok:true,data:'ZW5k',nextOffset:size,total:size});
  failRange = true;
  await assert.rejects(service.dispatch('editor','download',last), {businessCode:'FILE_UNAVAILABLE'});
  await assert.rejects(service.dispatch('removed','download',last), {businessCode:'ACCESS_DENIED'});
});
const seed = () => ({ teamMembers: { owner: active, editor: active, leader: { ...active, roles: ['leader'] }, removed: { ...active, status: 'removed' } },
  userProfiles: { owner: { name: '资料作者' }, editor: { name: '协作成员' } } });
const article = { title: '光谱设备操作手册', summary: '说明光谱仪校准与样本测量流程', category: '设备与实验', tags: ['光谱仪'],
  collaborative: true, html: '<h2>校准步骤</h2><p>开机后读取参考波长，然后校准设备。</p><script>恶意脚本</script>' };

test('成员共编、版本冲突、下架、恢复和积分联动', async () => {
  const db = database(seed());
  const service = knowledge(db, {});
  const { entry } = await service.dispatch('owner', 'save', article);
  assert.doesNotMatch(entry.html, /script|恶意脚本/);
  assert.equal((await service.dispatch('editor', 'list', { query: '光谱仪' })).entries[0].id, entry.id);
  await assert.rejects(service.dispatch('removed', 'detail', { id: entry.id }), error => error.businessCode === 'ACCESS_DENIED');
  const edit = { ...article, id: entry.id, revision: 1, collaborative: false, html: article.html + '<p>补充样品处理方法与实验记录。应核对暗电流和参比标准溶液。</p>' };
  const updated = (await service.dispatch('editor', 'save', edit)).entry;
  assert.equal(updated.collaborative, true);
  await assert.rejects(service.dispatch('owner', 'save', edit), error => error.businessCode === 'CONFLICT');
  await assert.rejects(service.dispatch('editor', 'trash', { id: entry.id, revision: 2 }), error => error.businessCode === 'FORBIDDEN');
  assert.equal((await service.dispatch('owner', 'leaderboard', {})).points, 5);
  assert.equal((await service.dispatch('editor', 'leaderboard', {})).points, 2);
  await service.dispatch('owner', 'rollback', { id: entry.id, revision: 2, version: 1 });
  assert.equal((await service.dispatch('editor', 'leaderboard', {})).points, 0);
  await service.indexPending();
  const before = await service.search('校准步骤', '', 3);
  assert.ok(before.some(item => item.location.includes('校准步骤')));
  await service.dispatch('owner', 'trash', { id: entry.id, revision: 3 });
  assert.equal((await service.search('光谱设备', '', 3)).length, 0);
  assert.equal(await service.canReadCitation(before[0]), false);
  assert.equal((await service.dispatch('owner', 'leaderboard', {})).points, 0);
  const { entry: restored } = await service.dispatch('owner', 'restore', { id: entry.id, revision: 4 });
  assert.equal(restored.status, 'published');
  assert.equal((await service.dispatch('owner', 'versions', { id: entry.id })).versions.length, 5);
  assert.equal((await service.dispatch('owner', 'leaderboard', {})).points, 5);
});

test('附件行索引保留工作表行号，服务端计算筛选后的表格合计', async () => {
  const db = database(seed());
  const fid = 'kf_' + '1'.repeat(32);
  db.put('knowledgeFiles', fid, { status: 'ready', ownerId: 'owner', name: '耗材清单.csv', ext: 'csv', size: 200, sha256: 'test-file', fileID: 'test' });
  const service = knowledge(db, { downloadFile: async () => ({ fileContent: Buffer.from('类别,金额\n耗材,12.5\n工具,9\n耗材,2.5') }) });
  const { entry } = await service.dispatch('owner', 'save', { ...article, fileIds: [fid] });
  await service.indexPending();
  const hits = await service.search('耗材清单', '', 5);
  assert.ok(hits.some(item => /第[234]行/.test(item.location)));
  const [result] = await service.aggregate({ file: '耗材清单', operation: 'sum', column: '金额', filterColumn: '类别', equals: '耗材' });
  assert.equal(result.id, entry.id);
  assert.deepEqual(JSON.parse(result.text), { 文件: '耗材清单.csv', 工作表: '全部工作表', 匹配行数: 2, 合计字段: '金额', 合计: 15, 有效数字行数: 2 });
  await assert.rejects(service.dispatch('editor', 'save', { ...article, fileIds: [fid] }), error => error.businessCode === 'FORBIDDEN');
});

test('模型自行选择来源，领导看到未提交名单，普通成员只看到自己的状态，降权后历史重新校验', async () => {
  const periodId = 'wp_' + '1'.repeat(32);
  const claim = 'fc_' + '1'.repeat(32);
  const db = database({ ...seed(), weeklyPeriods: { [periodId]: { teamId: 'IMC', status: 'open', title: '本周周报',
    startDate: '2026-11-09', endDate: '2026-11-15', roster: [{ id: 'owner', name: '已交甲' }, { id: 'editor', name: '未交乙' }, { id: 'exempt', name: '免交丙', exempt: '已免交' }] } },
  weeklyReports: { report: { teamId: 'IMC', ownerId: 'owner', periodId, status: 'submitted' } },
  financeClaims: { [claim]: { teamId: 'IMC', ownerId: 'owner', category: '材料费', stage: 2, cents: 1550 } } });
  const kb = knowledge(db, {});
  const model = { reply: async (_, __, ___, { search }) => JSON.parse(await search([
    { source: 'weekly', scope: 'team', from: '2026-11-09', to: '2026-11-15' }
  ])).results[0].text + ' [1]' };
  const agent = retrieval(db, kb, model);
  const ask = [{ role: 'user', content: '有没有人还缺本期报告' }];
  const full = await agent.answer('test', ask, null, 'leader');
  assert.match(full.text, /未提交.*未交乙/);
  assert.match(full.text, /免交.*免交丙/);
  assert.match(full.sources[0].url, /view=team/);
  const own = await agent.answer('test', ask, null, 'owner');
  assert.match(own.text, /本人状态.*已提交/);
  assert.doesNotMatch(own.text, /未交乙|免交丙/);
  db.put('teamMembers', 'leader', active);
  assert.deepEqual((await agent.historyTurn('leader', { reply: full.text, refs: full.refs, sources: full.sources })).sources, []);
  const adapter = business(db);
  const [finance] = await adapter.lookup({ ...active, _id: 'owner' }, { source: 'finance', scope: 'team' });
  assert.match(finance.text, /15.5/);
  await assert.rejects(adapter.financeDetail({ ...active, _id: 'editor' }, claim), error => error.businessCode === 'NOT_FOUND');
});

test('学术管理员可在助手中审核队列查到历史分享，撤权后不能再读私密引用', async () => {
  const taskId = 'sh_20250106';
  const db = database({ sharingTasks: { [taskId]: { teamId: 'IMC', weekStart: '2025-01-06', startMs: 1736092800000,
    assigneeIds: ['owner'], assigneeNames: ['值班同学'], revision: 2, reviewState: 'pending',
    submission: { state: 'pending', ownerId: 'owner', title: '未公开主题' } } } });
  const adapter = business(db), reviewer = { ...active, _id: 'editor', roles: ['academic_admin'] };
  const [item] = await adapter.lookup(reviewer, { source: 'approvals' });
  assert.equal(item.title, '未公开主题');
  assert.doesNotMatch(item.text, /值班同学|2025-01-06/);
  assert.equal(await adapter.canReadCitation(reviewer, item), true);
  assert.equal(await adapter.canReadCitation({ ...reviewer, roles: [] }, item), false);
});

test('助手按日期和财务角色检索报销，历史引用随角色撤销失效', async () => {
  const id = number => 'fc_' + String(number).padStart(32, '0');
  const createdMs = Date.parse('2026-11-13T00:00:00+08:00');
  const row = { teamId: 'IMC', ownerId: 'editor', category: '材料费', amount: 125, status: '已制单', stage: 0, createdMs,
    files: [{ name: '发票.pdf', fileID: 'private-file' }], description: '私密备注' };
  const db = database({ ...seed(), financeClaims: { [id(1)]: row, [id(2)]: { ...row, ownerId: 'owner', createdMs: createdMs - 1 },
    [id(3)]: { ...row, status: '已到账' }, [id(4)]: { ...row, teamId: 'other' } } });
  const adapter = business(db);
  const officer = { ...active, _id: 'owner', roles: ['finance_admin'] };
  const query = { source: 'finance', scope: 'team', pendingOnly: true, from: '2026-11-13', to: '2026-11-13' };
  const results = await adapter.lookup(officer, query);
  assert.equal(results.length, 1);
  assert.match(results[0].text, /协作成员.*团队/);
  assert.match(results[0].text, /125.*已制单/);
  assert.doesNotMatch(results[0].text, /发票|private-file|私密备注/);
  assert.equal(results[0].url, '/pages/module/index?id=finance&claim=' + id(1));
  assert.equal(await adapter.canReadCitation(officer, results[0]), true);
  const superAdmin = { ...officer, roles: ['super_admin'] };
  assert.equal(await adapter.canReadCitation(superAdmin, results[0]), false);
  assert.deepEqual(await adapter.lookup(superAdmin, query), []);
  const [own] = await adapter.lookup({ ...active, _id: 'editor' }, query);
  assert.equal(own.scope, 'mine');
  assert.equal(await adapter.canReadCitation({ ...active, _id: 'editor' }, own), true);
});

test('设备汇总与完整台账明细进入证据，三位数引用指向实际设备', async () => {
  const deviceId = index => 'eq_' + String(index).padStart(24, '0');
  const equipment = Object.fromEntries(Array.from({ length: 128 }, (_, i) => [deviceId(i), {
    name: `测试设备${i + 1}`, equipmentNumber: String(i + 1), status: i < 90 ? '闲置' : '使用中'
  }]));
  const db = database({ ...seed(), equipment });
  const model = { reply: async (_, __, ___, { search }) => {
    const { results, matchedEvidence } = JSON.parse(await search([{ source: 'equipment' }]));
    assert.equal(matchedEvidence, 129);
    assert.equal(results.length, 129);
    assert.deepEqual(JSON.parse(results[0].text), { 匹配台账记录: 128, 台账总数: 128, 按状态汇总: { 闲置: 90, 使用中: 38 } });
    assert.equal(results[128].title, '测试设备128');
    const again = JSON.parse(await search([{ source: 'equipment' }, { source: 'profile' }]));
    assert.equal(again.previousEvidence, 129);
    assert.equal(again.results[0].id, 130);
    return '最后一台设备见[129]，总数见[1]，个人资料见[130]。';
  } };
  const agent = retrieval(db, knowledge(db, {}), model);
  const activity = [];
  const answer = await agent.answer('test', [{ role: 'user', content: '有哪些设备？' }], null, 'owner', [], state => activity.push(state));
  assert.deepEqual(answer.sources.map(({ number, id }) => [number, id]), [[129, deviceId(127)], [1, 'all'], [130, 'mine']]);
  assert.equal(answer.refs.find(ref => ref.kind === 'equipmentSet').ids.length, 128);
  assert.deepEqual(activity, [{ phase: 'generating' }, { phase: 'searching', sources: ['equipment'] }, { phase: 'generating' },
    { phase: 'searching', sources: ['equipment', 'profile'] }, { phase: 'generating' }]);
  assert.equal(answer.steps[0].matchCount, 128);
});

test('没有业务权限时，实时阶段和历史过程隐藏受限查询', async () => {
  const db = database({ ...seed(), teamMembers: { owner: { ...active, roles: ['super_admin'] } } });
  const model = { reply: async (_, __, ___, { search }) => { await search([{ source: 'backups' }]); return '回复'; } };
  const agent = retrieval(db, knowledge(db, {}), model);
  const ask = [{ role: 'user', content: '查团队备份' }];
  let searching;
  const answer = await agent.answer('test', ask, null, 'owner', [], state => {
    if (state.phase === 'searching') searching = state;
  });
  assert.deepEqual(searching.sources, ['backups']);
  assert.equal(answer.steps[0].source, 'backups');
  db.put('teamMembers', 'owner', active);
  assert.deepEqual((await agent.visibleActivity('owner', searching)).sources, []);
  const turn = await agent.historyTurn('owner', { reply: answer.text, refs: answer.refs, activity: { steps: answer.steps } });
  assert.ok(turn.activity.steps.every(step => step.source !== 'backups'));
  const phases = [];
  const denied = await agent.answer('test', ask, null, 'owner', [], state => phases.push(state.phase));
  assert.deepEqual(phases, ['generating', 'searching', 'generating']);
  assert.deepEqual(denied.steps.map(step => step.phase), ['generating']);
});

test('直接生成作文不触发检索，只保存生成阶段', async () => {
  const db = database(seed());
  const phases = [];
  const model = { reply: async () => '文章正文' };
  const agent = retrieval(db, {}, model);
  const result = await agent.answer('test', [{ role: 'user', content: '写一篇1000字文章' }], null, 'owner', [], state => phases.push(state.phase));
  assert.equal(result.text, '文章正文');
  assert.deepEqual(result.sources, []);
  assert.deepEqual(phases, ['generating']);
  assert.deepEqual(result.steps.map(step => step.phase), ['generating']);
});

test('证据按 DeepSeek 分词计入上下文并为系统指令、历史和回复预留空间', () => {
  const messages = [{ role: 'user', content: '请查看设备台账' }];
  const rows = Array.from({ length: 20 }, (_, i) => ({ title: `设备${i}`, text: '设备编号、状态和位置。'.repeat(8) }));
  const header = { today: '2026-11-12' };
  const window = OUTPUT_TOKENS + 500;
  const result = fitEvidence(header, rows, messages, window);
  const complete = JSON.parse(result.text);
  assert.ok(result.count > 0 && result.count < rows.length);
  assert.equal(result.count, complete.results.length);
  const fixed = OUTPUT_TOKENS + countTokens(messages[0].content) + 24;
  assert.ok(countTokens(systemPrompt(result.text)) + fixed <= window);
  complete.results.push({ id: result.count + 1, ...rows[result.count] });
  assert.ok(countTokens(systemPrompt(JSON.stringify(complete))) + fixed > window);
});
