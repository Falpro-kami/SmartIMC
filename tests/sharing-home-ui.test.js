const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const home = require('../miniprogram/services/home');
function page(service = {}, wx = {}) {
  let definition;
  vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/pages/index/index.js'), 'utf8'), {
    Page: value => { definition = value; },
    require: name => name.includes('member-page') ? value => value : { ...home, ...service }, wx
  });
  const instance = { data: structuredClone(definition.data), setData(values) { Object.assign(this.data, values); } };
  for (const [name, method] of Object.entries(definition)) if (typeof method === 'function') instance[name] = method.bind(instance);
  return instance;
}
const review = { id: 'sh_20261102', sharingTaskId: 'sh_20261102', title: '2026-11-02 每周分享', type: '分享审批', statusLabel: '待审批' };
const weekly = Array.from({ length: 6 }, (_, n) => ({ id: 'wp_' + String(n).repeat(32), periodId: 'wp_' + String(n).repeat(32), title: '周报' + n, type: '周报提交', statusLabel: '草稿' }));

test('高创的分享审批优先出现在首页前五条，点击直达该周分享审批详情', () => {
  let url;
  const p = page({}, { navigateTo: args => { url = args.url; } });
  p.renderHome({ todos: weekly.concat(review), announcements: [], canManage: false });
  assert.equal(p.data.todos.length, 5); assert.equal(p.data.todos[0].id, review.id);
  p.openTodo({ currentTarget: { dataset: { id: review.id } } });
  assert.equal(url, '/pages/module/index?id=weekly-sharing&task=' + review.sharingTaskId);
  p.toggleTodos(); assert.equal(p.data.todos.length, 7);
});

test('首页收到审批完成后的同步结果即撤下待审批项，保留其他待办与展开状态', async () => {
  const p = page({ peek: () => null, dashboard: async () => ({ todos: weekly, announcements: [], canManage: false }) });
  p.renderHome({ todos: weekly.concat(review), announcements: [], canManage: false }); p.toggleTodos();
  await p.loadHome(true, true);
  assert.equal(p.data.allTodos.some(row => row.id === review.id), false);
  assert.equal(p.data.todos.length, 6); assert.equal(p.data.expandedTodos, true);
});

test('成员自己的待审批分享仍是值班记录，不被当成高创的审批任务置顶', () => {
  const p = page();
  p.renderHome({ todos: weekly.concat({ ...review, type: '分享值班' }), announcements: [], canManage: false });
  assert.equal(p.data.todos.some(row => row.id === review.id), false);
  assert.equal(p.data.allTodos.at(-1).id, review.id);
});
