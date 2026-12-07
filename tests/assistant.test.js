const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { runInNewContext } = require('node:vm');
const database = require('./helpers/memory-db');
const createService = require('../cloudfunctions/imcAssistant/service');
const createFiles = require('../cloudfunctions/imcAssistant/assistant-files');
const createImages = require('../cloudfunctions/imcAssistant/assistant-images');
const { storagePrefix } = require('../cloudfunctions/imcAssistant/knowledge-files');
const markdown = require('../miniprogram/utils/assistant-markdown');

const active = { teamId: 'IMC', status: 'active' };
const first = 'first-conversation-12345';
const second = 'second-conversation-12345';
const request = (chatId, number, prompt) => ({ action: 'send', chatId, requestId: `request-${String(number).padStart(18, '0')}`, prompt });

test('对话上下文与历史按当前对话和成员隔离', async () => {
  const db = database({ teamMembers: { member: active, other: active } });
  const model = [];
  const call = createService(db, async (_, messages) => { model.push(messages.map(message => message.content)); return '回复'; });
  await call('member', request(first, 1, '第一条私密消息'), 'test');
  await call('member', request(second, 2, '新对话'), 'test');
  await call('member', request(first, 3, '继续第一条'), 'test');
  assert.deepEqual(model, [['第一条私密消息'], ['新对话'], ['第一条私密消息', '回复', '继续第一条']]);
  assert.equal((await call('member', { action: 'list' })).threads.length, 2);
  assert.equal((await call('other', { action: 'list' })).threads.length, 0);
  assert.equal((await call('other', { action: 'history', chatId: first })).code, 'CHAT_NOT_FOUND');
  assert.deepEqual((await call('member', { action: 'history', chatId: first })).turns.map(turn => turn.prompt), ['第一条私密消息', '继续第一条']);
  db.put('teamMembers', 'member', { ...active, status: 'removed' });
  assert.equal((await call('member', { action: 'history', chatId: first })).code, 'ACCESS_DENIED');
});

test('对话保存完整历史，模型只收到最近五轮，重试同一请求不重复计费', async () => {
  const db = database({ teamMembers: { member: active } });
  const model = [];
  const call = createService(db, async (_, messages) => { model.push(messages); return '回复'; });
  for (let i = 1; i <= 13; i++) assert.equal((await call('member', request(first, i, `消息 ${i}`), 'test')).ok, true);
  const replay = await call('member', request(first, 13, '消息 13'), 'test');
  assert.equal(replay.turn.sequence, 13);
  assert.equal(model.length, 13);
  assert.equal(model.at(-1).length, 11);
  assert.equal(model.at(-1)[0].content, '消息 8');
  const latest = await call('member', { action: 'history', chatId: first });
  assert.deepEqual(latest.turns.map(turn => turn.sequence), Array.from({ length: 12 }, (_, i) => i + 2));
  const older = await call('member', { action: 'history', chatId: first, before: latest.nextBefore });
  assert.deepEqual(older.turns.map(turn => turn.sequence), [1]);
  assert.equal(db.rows('assistantQuota')[0].count, 13);
});

test('长对话压缩较早消息并按对话保存摘要，历史仍可回看', async () => {
  const db = database({ teamMembers: { member: active } });
  const inputs = [];
  const call = createService(db, async (_, messages, _onText, _member, _refs, _activity, context) => {
    inputs.push({ messages, memory: context.memory });
    return '回复';
  }, {}, undefined, {
    summarize: async (_, previous, turns) => [previous, ...turns.map(turn => turn.user)].filter(Boolean).join('；')
  });
  for (let i = 1; i <= 9; i++) assert.equal((await call('member', request(first, i, `事项 ${i}`), 'test')).ok, true);
  assert.equal(inputs[8].memory, '事项 1；事项 2；事项 3');
  assert.equal(inputs[8].messages[0].content, '事项 4');
  assert.equal((await call('member', { action: 'history', chatId: first })).turns[0].prompt, '事项 1');
  assert.equal(db.rows('assistantThreads')[0].memory.through, 3);
  await call('member', request(second, 10, '新对话'), 'test');
  assert.equal(inputs.at(-1).memory, '');
  await call('member', { action: 'delete', chatId: first });
  assert.ok(db.rows('assistantThreads').every(row => !row.memory));
});

test('上传文件仅供所属对话读取，重试使用已保存结果，删除对话时清理原文件', async () => {
  const db = database({ teamMembers: { member: active, other: active } });
  const storage = new Map();
  const cloud = {
    async uploadFile({ cloudPath, fileContent }) { const fileID = storagePrefix + cloudPath; storage.set(fileID, fileContent); return { fileID }; },
    async downloadFile({ fileID }) { if (!storage.has(fileID)) throw new Error('missing'); return { fileContent: storage.get(fileID) }; },
    async deleteFile({ fileList }) { return { fileList: fileList.map(fileID => ({ status: storage.delete(fileID) ? 0 : -503003 })) }; }
  };
  let generations = 0;
  const call = createService(db, async (_, _messages, _onText, _member, _refs, _activity, { files }) => {
    generations++;
    const results = await files.read(0, '编号');
    return results[0].text;
  }, {}, createImages(cloud), { files: createFiles(cloud) });
  const bytes = Buffer.from('文件编号 FILE-18');
  const event = { ...request(first, 1, ''), file: { name: '测试.txt', size: bytes.length } };
  const owner = await call('member', { ...event, action: 'prepareFile' });
  const other = await call('other', { ...event, action: 'prepareFile' });
  assert.notEqual(owner.cloudPath, other.cloudPath);
  await cloud.uploadFile({ cloudPath: owner.cloudPath, fileContent: bytes });
  await assert.rejects(call('other', event, 'test'), { businessCode: 'CHAT_FILE_UPLOAD_MISSING' });
  const result = await call('member', event, 'test');
  assert.equal(result.turn.reply, '文件编号 FILE-18');
  assert.deepEqual(result.turn.file, { name: '测试.txt', size: bytes.length, ext: 'txt' });
  assert.equal(storage.has(storagePrefix + owner.cloudPath), false);
  assert.deepEqual((await call('member', event, 'test')).turn, result.turn);
  assert.equal(generations, 1);
  await call('member', { action: 'delete', chatId: first });
  assert.equal(storage.size, 0);
});

test('聊天图片走云存储，同一请求可重试且临时文件按成员隔离', async () => {
  const db = database({ teamMembers: { member: active, other: active } });
  const storage = new Map();
  const cloud = {
    async uploadFile({ cloudPath, fileContent }) { const fileID = storagePrefix + cloudPath; storage.set(fileID, fileContent); return { fileID }; },
    async downloadFile({ fileID }) { if (!storage.has(fileID)) throw new Error('missing'); return { fileContent: storage.get(fileID) }; },
    async deleteFile({ fileList }) { return { fileList: fileList.map(fileID => ({ status: storage.delete(fileID) ? 0 : -503003 })) }; }
  };
  const bytes = Buffer.from('89504e470d0a1a0a', 'hex');
  const images = { ...createImages(cloud), normalize: async data => data, inspect: async (_, [image]) => image.toString('hex') };
  let calls = 0;
  const chat = createService(db, async (_, _messages, _text, _member, _refs, _activity, { vision }) => {
    calls++;
    return vision.inspect(0, '识别图片');
  }, {}, images);
  const event = { ...request(first, 1, ''), imageUploaded: true };
  const prepare = member => chat(member, { ...event, action: 'prepareImage' });
  const owner = await prepare('member');
  assert.notEqual((await prepare('other')).cloudPath, owner.cloudPath);
  const draft = await cloud.uploadFile({ cloudPath: owner.cloudPath, fileContent: bytes });
  await assert.rejects(chat('other', event, 'test'), { businessCode: 'CHAT_IMAGE_UPLOAD_MISSING' });
  const result = await chat('member', event, 'test');
  assert.equal(result.turn.reply, bytes.toString('hex'));
  assert.equal(storage.has(draft.fileID), false);
  assert.equal((await chat('member', event, 'test')).turn.id, result.turn.id);
  assert.equal(calls, 1);
  const legacy = await chat('member', { ...request(first, 2, '旧版客户端'), imageData: bytes.toString('base64') }, 'test');
  assert.equal(legacy.turn.reply, bytes.toString('hex'));
  await chat('member', { action: 'delete', chatId: first });
  assert.equal(storage.size, 0);
});

test('同一对话并发提交只生成一个回复，模型失败后可以重试', async () => {
  const db = database({ teamMembers: { member: active } });
  let finish, entered;
  const reachedModel = new Promise(resolve => { entered = resolve; });
  const pendingModel = new Promise(resolve => { finish = resolve; });
  let replies = 0;
  const call = createService(db, async () => {
    replies++;
    if (replies === 1) { entered(); return pendingModel; }
    if (replies === 2) throw new Error('模型暂时失败');
    return '恢复';
  });
  const pending = call('member', request(first, 1, '第一次'), 'test');
  await reachedModel;
  assert.equal((await call('member', request(first, 2, '并发'), 'test')).code, 'CHAT_BUSY');
  finish('成功');
  assert.equal((await pending).turn.sequence, 1);
  await assert.rejects(call('member', request(first, 2, '失败后重试'), 'test'), /模型暂时失败/);
  assert.equal((await call('member', request(first, 2, '失败后重试'), 'test')).turn.sequence, 2);
  assert.equal(db.rows('assistantTurns').length, 2);
});

test('模型完成前可读取已生成的片段，片段只属于本人和当前请求', async () => {
  const db = database({ teamMembers: { member: active, other: active } });
  let startReply, signalSearch;
  const searching = new Promise(resolve => { signalSearch = resolve; });
  const searched = new Promise(resolve => { startReply = resolve; });
  let release, signal;
  const partialWritten = new Promise(resolve => { signal = resolve; });
  const waiting = new Promise(resolve => { release = resolve; });
  const steps = [{ phase: 'searching', source: 'equipment', durationMs: 50, status: 'done', matchCount: 128 },
    { phase: 'generating', durationMs: 75 }];
  const call = createService(db, async (_, messages, onText, _memberId, _refs, onActivity) => {
    assert.equal(messages[0].content, '开始');
    await onActivity({ phase: 'searching', sources: ['equipment'] });
    signalSearch();
    await searched;
    await onActivity({ phase: 'generating' });
    await onText('第一段');
    signal();
    await waiting;
    await onText('第二段');
    return { text: '第一段第二段', steps };
  });
  const event = { ...request(first, 1, '开始'), stream: true };
  const sending = call('member', event, 'test');
  const progress = { action: 'progress', chatId: first, requestId: event.requestId };
  await searching;
  assert.deepEqual(await call('member', progress), { ok: true, text: '', revision: 1, activity: { phase: 'searching', sources: ['equipment'] } });
  assert.deepEqual(await call('other', progress), { ok: true, text: '' });
  assert.deepEqual(await call('member', { ...progress, requestId: request(first, 2, '').requestId }), { ok: true, text: '' });
  startReply();
  await partialWritten;
  assert.deepEqual(await call('member', progress), { ok: true, text: '第一段', revision: 1, activity: { phase: 'generating', sources: [] } });
  assert.equal(db.rows('assistantTurns').length, 0);
  release();
  const { turn } = await sending;
  assert.equal(turn.reply, '第一段第二段');
  assert.ok(turn.activity.durationMs >= 0);
  assert.deepEqual(turn.activity.steps, steps);
  assert.deepEqual((await call('member', { action: 'history', chatId: first })).turns[0], turn);
  assert.deepEqual((await call('member', event, 'test')).turn, turn);
  assert.deepEqual(await call('member', progress), { ok: true, text: '' });
});

test('临时进度写入失败后仍保存回复，授权快照写入失败时不返回流式正文', async () => {
  const db = database({ teamMembers: { member: active } });
  const event = { ...request(first, 1, '开始'), stream: true };
  const call = createService(db, async (_, _messages, onText, _memberId, _refs, onActivity) => {
    db.failNextWrite('assistantThreads');
    await onActivity({ phase: 'searching', sources: ['equipment'] });
    db.failNextWrite('assistantThreads');
    const refs = [{ kind: 'equipment', id: 'one' }];
    await onText('', refs);
    await onText('第一段');
    const progress = await call('member', { action: 'progress', chatId: first, requestId: event.requestId });
    assert.equal(progress.text, '');
    return { text: '最终回复', refs, steps: [{ phase: 'generating', durationMs: 70 }] };
  });
  const result = await call('member', event, 'test');
  assert.equal(result.turn.reply, '最终回复');
  assert.equal(result.turn.activity.steps[0].phase, 'generating');
});

test('模型暂时繁忙时在本轮内重试，已输出的回复出现故障时保留错误并停止重试', async () => {
  let streams = 0;
  const busy = () => Object.assign(new Error('Provider overloaded'), { status: 503 });
  const agent = { async *stream() { if (++streams === 1) throw busy(); yield ['messages', [{ content: '已输出' }]]; throw busy(); } };
  const modelPath = require.resolve('../cloudfunctions/imcAssistant/model');
  const requireModel = createRequire(modelPath);
  const stubs = {
    '@langchain/core/messages': { SystemMessage: class { concat() { return this; } }, isAIMessageChunk: () => true },
    '@langchain/openai': { ChatOpenAI: class {} },
    deepagents: { createDeepAgent: () => agent, registerHarnessProfile() {} },
    langchain: { createMiddleware: value => value, tool: (_handler, options) => options },
    'node:timers/promises': { setTimeout: async () => {} }
  };
  const module = { exports: {} };
  runInNewContext(readFileSync(modelPath, 'utf8'), {
    process: { env: {} }, AbortSignal, module, require: name => stubs[name] || requireModel(name)
  });
  const messages = [{ role: 'user', content: '查设备' }];
  const partial = [];
  await assert.rejects(module.exports.reply('test', messages, chunk => partial.push(chunk)), { businessCode: 'ASSISTANT_BUSY' });
  assert.deepEqual(partial, ['已输出']);
  assert.equal(streams, 2);
  for (const [status, code] of [[401, 'AUTH'], [402, 'BALANCE'], [403, 'FORBIDDEN']]) {
    let calls = 0;
    agent.stream = async function* () { calls++; throw Object.assign(new Error('Provider rejected request'), { status }); };
    await assert.rejects(module.exports.reply('test', messages, () => {}), { businessCode: 'ASSISTANT_PROVIDER_' + code, providerStatus: status });
    assert.equal(calls, 1);
  }
});

test('删除清理整条历史，不影响其他对话，迟到的回复和重试无法恢复已删除对话', async () => {
  const db = database({ teamMembers: { member: active, other: active } });
  let release, signal;
  const started = new Promise(resolve => { signal = resolve; });
  const waiting = new Promise(resolve => { release = resolve; });
  const call = createService(db, async (_, messages) => {
    if (messages.at(-1).content === '晚到') { signal(); await waiting; }
    return '回复';
  });
  await call('member', request(first, 1, '第一条'), 'test');
  await call('member', request(second, 2, '其他对话'), 'test');
  const late = request(first, 3, '晚到');
  const sending = call('member', late, 'test');
  await started;
  const remove = { action: 'delete', chatId: first };
  assert.equal((await call('other', remove)).code, 'CHAT_NOT_FOUND');
  assert.equal((await call('member', remove)).ok, true);
  assert.equal((await call('member', remove)).ok, true);
  release();
  assert.equal((await sending).code, 'CHAT_NOT_FOUND');
  assert.equal((await call('member', late, 'test')).code, 'CHAT_NOT_FOUND');
  assert.equal((await call('member', { action: 'history', chatId: first })).code, 'CHAT_NOT_FOUND');
  assert.deepEqual((await call('member', { action: 'list' })).threads.map(thread => thread.id), [second]);
  assert.deepEqual(db.rows('assistantTurns').map(turn => turn.prompt), ['其他对话']);
});

function createBubble(platform = {}) {
  let component;
  const saved = { visible: true, side: 'right', position: 0 };
  const preferences = { current: () => saved, update: patch => Object.assign(saved, patch) };
  const wx = {
    getWindowInfo: () => ({ windowWidth: 390, windowHeight: 844, statusBarHeight: 47, safeArea: { left: 0, right: 390, bottom: 810 } }),
    getMenuButtonBoundingClientRect: () => ({ bottom: 85 }),
    navigateTo() {},
    ...platform.wx
  };
  const source = readFileSync(require.resolve('../miniprogram/components/assistant-bubble/index.js'), 'utf8');
  runInNewContext(source, { wx, setTimeout: platform.setTimeout || setTimeout, clearTimeout: platform.clearTimeout || clearTimeout,
    require: () => preferences, Component: value => { component = value; } });
  const bubble = { ...component.methods, data: { ...component.data }, pageHide: component.pageLifetimes.hide,
    setData(patch, callback) { Object.assign(this.data, patch); callback?.(); } };
  component.lifetimes.attached.call(bubble);
  bubble.setHeaderBottom(180);
  return bubble;
}

const touch = (pageX, pageY) => ({ identifier: 1, pageX, pageY });

test('连续拖动只保留最新位置，旧回调不会覆盖松手后的吸附位置', () => {
  const bubble = createBubble();
  const callbacks = [];
  const { x, y } = bubble.data;
  bubble.setData = function(patch, callback) {
    Object.assign(this.data, patch);
    if (callback) callbacks.push(callback);
  };
  bubble.startDrag({ touches: [touch(x, y)] });
  for (let offset = 10; offset < 110; offset++) {
    bubble.moveDrag({ touches: [touch(x - offset, y + offset)] });
  }
  assert.equal(callbacks.length, 1);
  callbacks.shift()();
  assert.equal(bubble.data.x, x - 109);
  assert.equal(bubble.data.y, y + 109);
  assert.equal(callbacks.length, 1);
  bubble.endDrag({ changedTouches: [touch(20, y + 120)] });
  callbacks.shift()();
  assert.equal(bubble.data.x, bubble._bounds.minX);
  assert.equal(bubble.data.dragging, false);
});

test('流式更新复用历史列表，页面隐藏期间停止渲染，返回后追上最新回复', () => {
  let component, notify;
  const writes = [];
  const chats = { subscribe(fn) { notify = fn; return () => {}; } };
  const source = readFileSync(require.resolve('../miniprogram/components/assistant-panel/index.js'), 'utf8');
  runInNewContext(source, { require: name => name.endsWith('/practice/component') ? require('../miniprogram/practice/component')
    : name.includes('assistant-markdown') ? markdown : chats, Component: value => { component = value; }, clearInterval });
  const panel = { ...component.methods, data: { ...component.data },
    setData(patch) { writes.push(patch); Object.assign(this.data, patch); } };
  component.lifetimes.attached.call(panel);
  const turns = Array.from({ length: 50 }, (_, i) => ({ id: String(i), sequence: i, reply: '历史正文' }));
  const state = { current: { id: 'chat', turns, pending: '提问' }, list: [{ id: 'chat', updatedMs: 0 }], deleting: new Set() };
  for (let i = 0; i < 100; i++) {
    state.current.partialReply = '回复' + i;
    notify(state);
  }
  assert.equal(writes.filter(patch => 'turns' in patch).length, 1);
  assert.equal(writes.filter(patch => 'threadList' in patch).length, 1);
  component.pageLifetimes.hide.call(panel);
  const before = writes.length;
  state.deleting.add('chat');
  state.current.partialReply = '最新回复';
  notify(state);
  assert.equal(writes.length, before);
  component.pageLifetimes.show.call(panel);
  assert.equal(panel.data.partialReply, '最新回复');
  assert.equal(panel.data.threadList[0].deleting, true);
  component.lifetimes.detached.call(panel);
});

test('系统附件选择器引起页面隐藏时，聊天浮窗保持打开', () => {
  const bubble = createBubble();
  bubble.openChat();
  bubble.attachmentPicker({ detail: { active: true } });
  bubble.pageHide();
  assert.equal(bubble.data.opened, true);
  bubble.attachmentPicker({ detail: { active: false } });
  bubble.pageHide();
  assert.equal(bubble.data.opened, false);
});

test('对话面板显示实时阶段，完成后保留可展开的耗时记录', () => {
  let component, tick, cleared;
  let now = 2500;
  const source = readFileSync(require.resolve('../miniprogram/components/assistant-panel/index.js'), 'utf8');
  runInNewContext(source, { require: name => name.endsWith('/practice/component') ? require('../miniprogram/practice/component') : name.includes('assistant-markdown') ? markdown : ({ PROMPT_LIMIT: 1600 }), Component: value => { component = value; },
    Date: { now: () => now }, setInterval: fn => { tick = fn; return 1; }, clearInterval: id => { cleared = id; } });
  const panel = { ...component.methods, data: { ...component.data }, setData(patch) { Object.assign(this.data, patch); } };
  const render = current => panel.render({ current, list: [], deleting: new Set() });
  const chat = { id: 'test', turns: [], pending: '设备情况', phase: 'searching', searchingSources: ['equipment'], pendingSince: 500 };
  render(chat);
  assert.equal(panel.data.pendingLabel, '查询设备台账');
  assert.equal(panel.data.pendingDuration, '2 秒');
  now = 3500;
  tick();
  assert.equal(panel.data.pendingDuration, '3 秒');
  render({ ...chat, partialReply: '```markdown\n# 流式标题\n' });
  assert.equal(panel.data.partialBlocks[0].nodes[0].children[0].text, '流式标题');
  const finished = { id: 'turn', reply: '```md\n## 历史标题\n```', activity: { durationMs: 6800,
    steps: [{ phase: 'searching', source: 'equipment', durationMs: 1200, matchCount: 128 }] } };
  render({ id: 'test', turns: [finished, { id: 'older-turn' }] });
  assert.equal(cleared, 1);
  assert.equal(panel.data.turns[0].duration, '6.8 秒');
  assert.equal(panel.data.turns[0].replyBlocks[0].nodes[0].children[0].text, '历史标题');
  assert.equal(panel.data.turns[0].steps[0].detail, '匹配 128 条设备记录');
  assert.equal(panel.data.turns[1].steps, undefined);
  assert.equal(panel.data.expandedTurnId, '');
  const toggle = { currentTarget: { dataset: { id: 'turn' } } };
  panel.toggleActivity(toggle);
  assert.equal(panel.data.expandedTurnId, 'turn');
  panel.toggleActivity(toggle);
  assert.equal(panel.data.expandedTurnId, '');
});

test('聊天 Markdown 标题和表格独立排版，原始 HTML 只显示为文本', () => {
  const sample = '# 一级标题\n\n## 二级标题\n\n| 名称 | 数量 |\n| --- | ---: |\n| **设备** | 2 |\n\n<script>alert(1)</script>';
  const result = markdown.parseReply(sample);
  assert.equal(result.hasTable, true);
  assert.equal(result.blocks[0].nodes[0].type, 'node');
  assert.equal(result.blocks[0].nodes[0].children[0].text, '一级标题');
  assert.notEqual(result.blocks[0].nodes[0].attrs.style, result.blocks[0].nodes[1].attrs.style);
  const table = result.blocks[1];
  assert.equal(table.rows[0].header, true);
  assert.equal(table.rows[1].cells[0].nodes[0].name, 'strong');
  assert.equal(table.rows[1].cells[1].align, 'right');
  assert.equal(result.blocks[2].nodes[0].children[0].type, 'text');
  assert.deepEqual(markdown.parseReply('```markdown\n' + sample + '\n```'), result);
  assert.equal(markdown.parseReply('```text\n# 原样显示\n```').blocks[0].nodes[0].name, 'pre');
});

test('气泡在轻触结束时打开面板，期间身份卡片重新布局也能打开', () => {
  const bubble = createBubble();
  bubble.startDrag({ touches: [touch(330, 208)] });
  bubble.setHeaderBottom(192);
  bubble.endDrag({ changedTouches: [touch(333, 209)] });
  assert.equal(bubble.data.opened, true);
  bubble.closeChat();
  assert.equal(bubble.data.opened, false);
});

test('轻触缺少 changedTouches 或被取消后收到 tap 时仍能打开助手', () => {
  const bubble = createBubble();
  bubble.startDrag({ touches: [touch(330, 208)] });
  bubble.endDrag({ touches: [], changedTouches: [] });
  assert.equal(bubble.data.opened, true);
  bubble.closeChat();
  bubble.startDrag({ touches: [touch(330, 208)] });
  bubble.cancelDrag();
  bubble.openChat();
  assert.equal(bubble.data.opened, true);
  bubble.closeChat();
});

test('悬浮窗就绪后取消备用跳转，未渲染时打开完整对话页', () => {
  let pending, path;
  const bubble = createBubble({
    wx: { navigateTo: ({ url }) => { path = url; } },
    setTimeout: callback => { pending = callback; return 1; },
    clearTimeout: () => { pending = null; }
  });
  bubble.openChat();
  assert.equal(typeof pending, 'function');
  bubble.panelReady();
  assert.equal(pending, null);
  assert.equal(path, undefined);
  bubble.closeChat();
  bubble.openChat();
  pending();
  assert.equal(path, '/pages/assistant/index');
  assert.equal(bubble.data.opened, false);
});

test('气泡拖动后吸边并避开身份卡片，拖动结束不会打开对话', () => {
  const bubble = createBubble();
  bubble.startDrag({ touches: [touch(330, 208)] });
  bubble.moveDrag({ touches: [touch(25, 50)] });
  bubble.setHeaderBottom(205);
  assert.equal(bubble.data.y, 213);
  bubble.endDrag({ changedTouches: [touch(25, 50)] });
  bubble.openChat();
  assert.equal(bubble.data.x, 8);
  assert.equal(bubble.data.y, 213);
  assert.equal(bubble.data.opened, false);
});
