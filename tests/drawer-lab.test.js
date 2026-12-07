const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../miniprogram/components/drawer-lab/index'), 'utf8');

function room(directory) {
  let component;
  vm.runInNewContext(source, {require:() => ({directory}), Component:value => { component = value; }, clearTimeout});
  return {...component.methods, detach:component.lifetimes.detached, data:{...component.data},
    setData(patch) { Object.assign(this.data,patch); }};
}

test('侧栏汇总全部成员页，每种已设置状态都有人物，点人物能看到姓名和状态', async () => {
  const member = (id,presence) => ({id,name:'同学' + id,presence});
  const lab = room(async offset => offset
    ? {members:[member('a','在位'),member('e','在位'),member('f','出差'),member('g','下班'),member('h','')]}
    : {members:['a','b','c','d'].map(id => member(id,'在位')),hasMore:true,nextOffset:4});
  await lab.refresh();
  assert.deepEqual(Array.from(lab.data.counts,r => r.count),[5,1,1]);
  assert.deepEqual(Array.from(lab.data.counts,r => r.preview),['同学a、同学b、同学c 等5人','同学f','同学g']);
  assert.equal(lab.data.unset,1);
  assert.equal(lab.data.figures.length,4);
  assert.deepEqual(Array.from(lab.data.figures, r => [r.id,r.pose]),[['a','desk'],['f','trip'],['g','off'],['b','desk']]);
  const tap = {currentTarget:{dataset:{id:'f'}}};
  lab.pickPerson(tap);
  const selected = lab.data.figures.find(r => r.id === lab.data.selectedId);
  assert.equal(selected.name,'同学f');
  assert.equal(selected.presence,'出差');
  lab.pickPerson(tap);
  assert.equal(lab.data.selectedId,'');
});

test('全员离开工位时仍呈现出差与下班形象，状态清空后移除小人和名牌', async () => {
  const members = [{id:'t',name:'小林',presence:'出差'},{id:'o',name:'小周',presence:'下班'}];
  const lab = room(async () => ({members}));
  await lab.refresh();
  assert.deepEqual(Array.from(lab.data.figures, r => r.presence),['出差','下班']);
  lab.pickPerson({currentTarget:{dataset:{id:'o'}}});
  members.forEach(person => {person.presence = '';});
  await lab.refresh();
  assert.equal(lab.data.figures.length,0);
  assert.equal(lab.data.selectedId,'');
  assert.equal(lab.data.unset,2);
});

test('读取被拒绝时清除成员，关闭侧栏后忽略未完成的请求', async () => {
  let finish;
  let allowed = true;
  const lab = room(() => {
    if (!allowed) throw Error('MEMBERSHIP_REQUIRED');
    return new Promise(resolve => { finish = resolve; });
  });
  const first = lab.refresh();
  allowed = false;
  await lab.refresh();
  finish({members:[{id:'a',presence:'在位'}]});
  await first;
  assert.equal(lab.data.error,true);
  assert.equal(lab.data.counts,null);
  allowed = true;
  const pending = lab.refresh();
  lab.detach();
  finish({members:[]});
  await pending;
  assert.equal(lab.data.counts,null);
});
