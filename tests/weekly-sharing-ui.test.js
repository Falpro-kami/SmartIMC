const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const sharing = require('../miniprogram/services/sharing');
function component(call, wx = {}, overrides = {}) {
  let definition;
  const context = { wx, Component: value => { definition = value; }, require: name => name.endsWith("/practice/component") ? require("../miniprogram/practice/component") : ({ ...sharing, call, subscribe: () => () => {}, subscribeMembers: () => () => {}, ...overrides }) };
  vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/components/weekly-sharing/index.js'), 'utf8'), context);
  const instance = { data: structuredClone(definition.data), properties: { initialTask: '' },
    setData(data) { for (const [key, value] of Object.entries(data)) { const parts = key.split('.'); let target = this.data; for (const part of parts.slice(0, -1)) target = target[part]; target[parts.at(-1)] = value; } } };
  for (const [name, method] of Object.entries(definition.methods)) instance[name] = method.bind(instance);
  for (const name of ['hide', 'show']) instance[name] = definition.pageLifetimes[name].bind(instance);
  return instance;
}
const task = canUpload => ({ id: 'sh_20261102', weekStart: '2026-11-02', endDate: '2026-11-08', status: 'pending', reviewState: 'none', reminderMs: Date.parse('2026-11-02T09:00:00+08:00'), canUpload });
test('月历按北京时间显示42天，正确处理跨年、闰年和权限范围之外的空日期', () => {
  const now = Date.parse('2026-11-02T00:30:00+08:00');
  const calendar = sharing.calendar('2026-11', [task(false)], '', now);
  assert.equal(calendar.days.length, 42); assert.equal(calendar.days[0].date, '2026-10-26');
  assert.equal(calendar.days[41].date, '2026-12-06');
  assert.equal(calendar.days.find(day => day.date === '2026-11-02').classes.includes('is-today'), true);
  assert.equal(calendar.days.find(day => day.date === '2026-11-09').hasTask, false);
  assert.equal(sharing.shiftMonth('2026-12', 1), '2027-01');
  assert.equal(sharing.shiftMonth('2027-01', -1), '2026-12');
  assert.equal(sharing.calendar('2028-02', [], '', now).days.some(day => day.date === '2028-02-29'), true);
});
test('不可见的日期不触发排班查询，点击已排班日期按周筛选且保留月历范围', async () => {
  const calls = [], row = task(false);
  const page = component(async (action, data) => { calls.push(data); return { tasks: [row], nextOffset: 1, hasMore: false, canManage: false, isReviewer: true }; });
  page.setData({ calendarMonth: '2026-11', calendar: sharing.calendar('2026-11', [row]) });
  await page.selectDay({ currentTarget: { dataset: { date: '2026-11-16' } } });
  assert.equal(calls.length, 0);
  await page.selectDay({ currentTarget: { dataset: { date: '2026-11-04' } } });
  assert.equal(calls.find(data => data.weekStart).weekStart, '2026-11-02');
  assert.equal(calls.find(data => data.month).month, '2026-11');
  assert.equal(page.data.selectedWeek, '2026-11-02');
});
test('公开内容没有排班元数据时仍可展示，不生成无效的首次提醒日期', () => {
  const shown = sharing.taskView({ id: 'sh_20261102', status: 'completed', reviewState: 'approved', canViewSchedule: false });
  assert.equal(shown.current, false); assert.equal(shown.reminderLabel, ''); assert.equal(shown.rangeLabel, '');
});
test('普通成员默认读取两周，历史分页保留顺序，排班详情独立于分享任务', async () => {
  const calls = [], urls = [];
  const page = component(async (action, data) => {
    calls.push({ action, ...data });
    const history = data.filter === 'history' || action === 'get';
    const start = history ? (data.offset ? '2026-10-19' : '2026-10-26') : '2026-11-02';
    const row = { id: 'sh_' + start.replace(/-/g, ''), weekStart: start, endDate: start, assigneeName: '值班同学', period: history ? 'history' : 'current' };
    return action === 'get' ? { task: row, scheduleOnly: true, isReviewer: false } :
      { tasks: [row], hasMore: history && !data.offset, nextOffset: 1, isReviewer: false };
  }, { navigateTo: ({ url }) => urls.push(url) });
  await page.load();
  assert.deepEqual(calls.map(c => c.action), ['list']);
  await page.changeFilter({ currentTarget: { dataset: { id: 'history' } } });
  await page.loadMore();
  assert.equal(page.data.error, '');
  assert.equal(calls.some(c => c.month), false);
  assert.deepEqual(Array.from(page.data.tasks, row => row.weekStart), ['2026-10-26', '2026-10-19']);
  page.openTask({ currentTarget: { dataset: { id: 'sh_20261026' } } });
  assert.match(urls[0], /view=schedule&task=sh_20261026/);
  page.properties.scheduleContext = true; page._taskId = 'sh_20261026';
  await page.load();
  assert.equal(calls.at(-1).scheduleOnly, true); assert.equal(page.data.memberScheduleDetail, true);
  assert.equal(page.data.selected.periodLabel, '历史值班');
  assert.equal(page.data.selected.statusLabel, undefined);
  assert.equal(page.data.selected.reviewLabel, undefined);
});

test('归档取消不修改任务，确认后显示可恢复的归档详情', async () => {
  let confirm = false, calls = 0;
  const page = component(async (action, data) => {
    calls++; assert.equal(action, 'setArchived'); assert.equal(data.archived, true);
    return { task: { ...task(false), archived: true, archivedMs: Date.now(), canRestore: true }, canManage: true, isReviewer: true };
  }, { showModal: async () => ({ confirm }), showToast() {} });
  page.setData({ mode: 'detail', selected: { ...task(false), revision: 1, canArchive: true } });
  await page.changeArchive(); assert.equal(calls, 0);
  confirm = true; await page.changeArchive();
  assert.equal(calls, 1); assert.equal(page.data.selected.archived, true);
  assert.equal(page.data.selected.canRestore, true); assert.equal(page.data.busy, false);
});
test('自动刷新保留本人未提交输入，上传权限撤销时清除私有编辑内容', () => {
  const page = component(); page.renderDetail({ task: task(true) }); page._dirty = true;
  page.setData({ title: '未保存的主题', note: '草稿', files: [{ id: 'temporary-file' }], cover: { id: 'draft-cover' }, coverPath: 'local-cover' });
  page.renderDetail({ task: task(true), canManage: false, isReviewer: false });
  assert.equal(page.data.title, '未保存的主题'); assert.equal(page.data.files.length, 1);
  assert.equal(page.data.cover.id, 'draft-cover'); assert.equal(page.data.coverPath, 'local-cover');
  page.renderDetail({ task: task(false), canManage: false, isReviewer: false });
  assert.equal(page.data.title, ''); assert.equal(page.data.files.length, 0); assert.equal(page._dirty, false);
  assert.equal(page.data.cover, null); assert.equal(page.data.coverPath, '');
});

test('从选择器返回并重连后，上传封面和附件保留同一周的草稿并提交原文', async () => {
  const listeners = {}, submitted = [];
  const subscribe = key => listener => { listeners[key] = listener; return () => { delete listeners[key]; }; };
  const reconnect = async () => {
    page.hide(); page.show();
    await listeners.members();
    await listeners.weekly();
  };
  const file = { name: '本周分享.zip', size: 30, id: 'file1' };
  const page = component(async (action, data) => {
    if (action === 'submit') submitted.push(data);
    return { task: task(action === 'get') };
  }, { showToast() {} }, {
    identityScope: () => 'member-A', subscribe: subscribe('weekly'), subscribeMembers: subscribe('members'),
    chooseCover: async () => { await reconnect(); return { path: '/tmp/cover.jpg' }; },
    chooseDocuments: async () => { await reconnect(); return [file]; },
    upload: async (item, taskId, kind) => { await listeners.members(); return kind === 'cover' ? { id: 'cover1' } : item; }
  });
  page._taskId = task(true).id; page.startLive(); await page.load();
  page.changeTitle({ detail: { value: '本周分享标题' } });
  page.changeNote({ detail: { value: '第一段\n第二段' } });
  await page.chooseCover(); await page.chooseFiles(); await listeners.members();
  assert.equal(page.data.title, '本周分享标题'); assert.equal(page.data.note, '第一段\n第二段');
  assert.equal(page.data.cover.id, 'cover1'); assert.equal(page.data.files[0].id, file.id);
  await page.submit();
  assert.equal(submitted.length, 1); assert.equal(submitted[0].title, '本周分享标题');
  assert.equal(submitted[0].note, '第一段\n第二段'); assert.equal(submitted[0].coverFileId, 'cover1');
  assert.deepEqual(Array.from(submitted[0].fileIds), [file.id]);
});

test('切换成员时清除原账号草稿，迟到的上传结果不能写入同一周的新草稿', async () => {
  let scope = 'member-A', memberNotice, start, finish;
  const started = new Promise(resolve => { start = resolve; });
  const transfer = new Promise(resolve => { finish = resolve; });
  const file = { name: '附件.pdf', size: 10 };
  const page = component(async () => ({ task: task(true) }), {}, {
    identityScope: () => scope, subscribeMembers: listener => { memberNotice = listener; return () => {}; },
    chooseDocuments: async () => [file], upload: () => { start(); return transfer; }
  });
  page._taskId = task(true).id; page.startLive(); await page.load();
  page.changeTitle({ detail: { value: '甲的标题' } });
  const uploading = page.chooseFiles(); await started;
  scope = 'member-B'; await memberNotice();
  finish({ id: '甲的附件' }); await uploading;
  assert.equal(page.data.title, ''); assert.equal(page.data.files.length, 0);
});

test('编辑期间后台读取超时可重试，权限被撤销时才清除私有内容', async () => {
  let failure;
  const page = component(async () => { if (failure) throw failure; return { task: task(true) }; });
  page._taskId = task(true).id; page.startLive(); await page.load();
  page.changeTitle({ detail: { value: '未提交' } }); page.changeNote({ detail: { value: '未提交的说明' } });
  failure = Object.assign(new Error('连接超时'), { code: 'SHARING_TIMEOUT' }); await page.load();
  failure = null; await page.retry();
  assert.equal(page.data.title, '未提交'); assert.equal(page.data.note, '未提交的说明');
  failure = Object.assign(new Error('无权查看'), { code: 'FORBIDDEN' }); await page.load();
  assert.equal(page.data.selected, null); assert.equal(page.data.title, ''); assert.equal(page.data.note, '');
});

test('选图取消或上传失败后重试，标题、说明和已选附件仍可提交', async () => {
  let attempt = 0, sent;
  const first = { id: 'pdf', name: '资料.pdf', size: 50 };
  const image = { id: 'png', name: '截图.png', size: 60 };
  const page = component(async (action, data) => {
    if (action === 'submit') sent = data;
    return { task: task(action === 'get') };
  }, { showToast() {} }, {
    chooseDocuments: async () => {
      if (++attempt === 1) throw { errMsg: 'chooseMedia:fail cancel' };
      return [image];
    },
    upload: async () => { if (attempt === 2) throw new Error('上传中断'); return image; }
  });
  page._taskId = task(true).id; page.startLive(); await page.load();
  page.changeTitle({ detail: { value: '实验记录' } }); page.changeNote({ detail: { value: '附实验图片' } });
  page.setData({ files: [first], cover: { id: 'cover' } });
  for (let i = 0; i < 3; i++) {
    await page.chooseFiles(); await page.refresh();
    assert.equal(page.data.title, '实验记录'); assert.equal(page.data.note, '附实验图片');
    assert.equal(page.data.files.length, i === 2 ? 2 : 1);
  }
  await page.submit();
  assert.deepEqual(Array.from(sent.fileIds), ['pdf', 'png']);
  assert.equal(sent.title, '实验记录'); assert.equal(sent.note, '附实验图片');
});

test('较早的详情刷新不会在成功提交后恢复空白上传表单', async () => {
  let resolveRead;
  const page = component(async action => action === 'get'
    ? new Promise(resolve => { resolveRead = resolve; })
    : { task: { ...task(false), reviewState: 'pending' } }, { showToast() {} });
  page._taskId = task(true).id;
  page.renderDetail({ task: task(true) });
  page.changeTitle({ detail: { value: '标题' } });
  page.setData({ files: [{ id: 'file' }], cover: { id: 'cover' } });
  const stale = page.load();
  await page.submit();
  resolveRead({ task: task(true) }); await stale;
  assert.equal(page.data.selected.reviewState, 'pending');
  assert.equal(page.data.selected.canUpload, false);
});

test('负责人改稿沿用已发布内容，选文件后保留输入并提交到修改审批入口', async () => {
  const original = { title: '原分享', note: '原说明', submittedMs: Date.now(), version: 1, files: [{ id: 'f', name: '旧.pdf', ext: 'pdf', size: 3 }], cover: { id: 'c' } };
  const row = { ...task(false), canRequestChange: true, revision: 3, submission: original };
  let submitted, reviewed;
  const page = component(async (action, data) => {
    if (action === 'submitChange') submitted = data;
    if (action === 'reviewChange') reviewed = data;
    return { task: { ...row, canRequestChange: false, canReviewChange: true, changeRequest: { ...original, version: 2, state: 'pending' } } };
  }, { showToast() {} }, { download: async () => '/cover' });
  page.renderDetail({ task: row }); page.beginChange();
  assert.equal(page.data.title, original.title); assert.equal(page.data.files[0].id, 'f');
  page.changeTitle({ detail: { value: '新分享' } });
  page.renderDetail({ task: row });
  assert.equal(page.data.editingChange, true); assert.equal(page.data.title, '新分享');
  await page.submit();
  assert.equal(submitted.title, '新分享'); assert.equal(submitted.coverFileId, 'c');
  assert.deepEqual(Array.from(submitted.fileIds), ['f']);
  assert.equal(page.data.editingChange, false);
  await page.review({ currentTarget: { dataset: { decision: 'approved' } } });
  assert.equal(reviewed.version, 2);
});

test('负责人上传封面后提交携带封面ID，没有封面不能提交', async () => {
  const calls = [];
  const page = component(async (action, data) => { calls.push({ action, data }); return { task: task(false) }; }, { showToast() {} }, {
    chooseCover: async () => ({ path: '/tmp/photo.jpg', size: 500, name: 'cover.jpg' }),
    upload: async (file, id, kind) => { assert.equal(id, 'sh_20261102'); assert.equal(kind, 'cover'); return { id: 'sf_' + 'c'.repeat(32) }; }
  });
  page.renderDetail({ task: { ...task(true), revision: 1 } });
  page.setData({ title: '分享主题', files: [{ id: 'sf_' + 'd'.repeat(32) }] });
  await page.submit(); assert.equal(calls.length, 0);
  await page.chooseCover(); assert.equal(page.data.coverPath, '/tmp/photo.jpg');
  await page.submit(); assert.equal(calls.length, 1); assert.equal(calls[0].data.coverFileId, 'sf_' + 'c'.repeat(32));
});
test('分享附件可混选图片、压缩包和文档，并按类型预览或导出', async () => {
  const archives = ['rar', '7z', 'zip'].map(ext => ({ id: ext, ext, name: '分享材料.' + ext, size: 120 }));
  const doc = { id: 'pdf', ext: 'pdf', name: '说明.pdf', size: 100 };
  const image = { id: 'image', ext: 'png', name: '截图.PNG', size: 105 };
  const files = [...archives, image, doc];
  const exported = [], opened = [], pictures = [], removed = [];
  const page = component(async () => {}, { openDocument: async ({ fileType }) => opened.push(fileType),
    previewImage: async ({ current, urls }) => { assert.equal(urls[0], current); pictures.push(current); } }, {
    chooseDocuments: async ({ extensions }) => {
      for (const ext of [...files.map(file => file.ext), 'jpg', 'jpeg', 'gif', 'webp']) assert.ok(extensions.includes(ext));
      assert.ok(!extensions.includes('tar'));
      return files;
    },
    upload: async file => file,
    download: async (_, file) => '/tmp/' + file.id,
    removeLocal: async path => removed.push(path),
    exportFile: async (path, name) => exported.push([path, name])
  });
  page.renderDetail({ task: task(true) });
  await page.chooseFiles();
  assert.equal(page.data.files.length, 5);
  page.renderDetail({ task: { ...task(false), submission: { files, submittedMs: Date.now() } } });
  for (const file of files) await page.openFile({ currentTarget: { dataset: { id: file.id } } });
  assert.deepEqual(exported, archives.map(f => ['/tmp/' + f.id, f.name]));
  assert.deepEqual(removed, archives.map(f => '/tmp/' + f.id));
  assert.deepEqual(opened, ['pdf']);
  assert.deepEqual(pictures, ['/tmp/image']);
  assert.equal(page.data.actionError, '');
});

test('绑定重试按钮的事件对象不会触发分页或切错详情页', async () => {
  const calls = [], page = component(async (action, data) => { calls.push(action); return { task: task(false), canManage: false, isReviewer: false }; });
  page._taskId = 'sh_20261102';
  await page.load({ type: 'tap' });
  assert.deepEqual(calls, ['get']); assert.equal(page.data.mode, 'detail');
});
test('旧的列表请求不会覆盖后来打开的页面', async () => {
  let resolveFirst, calls = 0;
  const page = component(async () => { calls++; if (calls === 1) return new Promise(resolve => { resolveFirst = resolve; }); return { tasks: [], nextOffset: 0, hasMore: false, canManage: false, isReviewer: false }; });
  const first = page.load(); await Promise.resolve();
  await page.load();
  resolveFirst({ tasks: [{ ...task(false), id: 'stale' }], nextOffset: 1, hasMore: false, canManage: true, isReviewer: true });
  await first;
  assert.equal(page.data.tasks.length, 0); assert.equal(page.data.canManage, false);
});
test('周跨月、跨年及北京时间周日起止日期正确', () => {
  assert.equal(sharing.monday('2026-11-08'), '2026-11-02');
  assert.equal(sharing.monday('2027-01-01'), '2026-12-28');
  assert.equal(sharing.dateLabel(Date.parse('2026-11-04T16:00:00Z')), '2026-11-05 00:00');
});

test('广场没有可上传的值班任务时仍能发分享，连续点击只打开一份投稿', async () => {
  let component, finish, calls = 0;
  const visits = [], taskId = 'sh_20261201_' + 'a'.repeat(32);
  const api = { identityScope: () => 'member', call(action) {
    if (action === 'feed') return Promise.resolve({ canPost: true, items: [], uploadTask: '', next: '' });
    assert.equal(action, 'createFree'); calls++; return new Promise(resolve => { finish = resolve; });
  } };
  vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/components/sharing-feed/index.js'), 'utf8'), {
    require: name => name.endsWith("/practice/component") ? require("../miniprogram/practice/component") : api, Component: value => { component = value; }, wx: { navigateTo: ({ url }) => visits.push(url) }
  });
  const page = { ...component.methods, _scope: 'member', data: { ...component.data }, setData(data) { Object.assign(this.data, data); } };
  await page.refresh(); assert.equal(page.data.canPost, true); assert.equal(page.data.uploadTask, '');
  const opening = page.createPost(); await page.createPost(); assert.equal(calls, 1);
  finish({ taskId }); await opening;
  assert.deepEqual(visits, ['/pages/module/index?id=weekly-sharing&task=' + taskId]);
  assert.equal(page.data.creating, false);
});

test('消息和审批的任务链接在分享组件首次创建时已传入任务，避免落回列表', () => {
  let definition;
  vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/pages/module/index.js'), 'utf8'), {
    Page: value => { definition = value; },
    require: name => name.includes('member-page') ? value => value : {},
    wx: { setNavigationBarTitle() {} }
  });
  for (const suppliedTask of ['sh_20261102', 'sh_20261102_' + 'a'.repeat(32), 'invalid']) {
    let initialTask;
    const page = { data: {}, setData(update) {
      const wasSharing = this.data.sharingMode;
      Object.assign(this.data, update);
      if (!wasSharing && this.data.sharingMode) initialTask = this.data.sharingTask;
    } };
    definition.onLoad.call(page, { id: 'weekly-sharing', task: suppliedTask });
    assert.equal(initialTask, suppliedTask.startsWith('sh_') ? suppliedTask : '');
  }
});
