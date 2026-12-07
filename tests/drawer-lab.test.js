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

test('侧栏汇总全部成员页，房间只显示在位成员，点人物能看到名字', async () => {
  const member = (id,presence) => ({id,name:'同学' + id,presence});
  const lab = room(async offset => offset
    ? {members:[member('a','在位'),member('e','在位'),member('f','出差'),member('g','下班'),member('h','')]}
    : {members:['a','b','c','d'].map(id => member(id,'在位')),hasMore:true,nextOffset:4});
  await lab.refresh();
  assert.deepEqual(Array.from(lab.data.counts,r => r.count),[5,1,1]);
  assert.deepEqual(Array.from(lab.data.counts,r => r.preview),['同学a、同学b、同学c 等5人','同学f','同学g']);
  assert.equal(lab.data.unset,1);
  assert.equal(lab.data.figures.length,4);
  const tap = {currentTarget:{dataset:{id:'a'}}};
  lab.pickPerson(tap);
  assert.equal(lab.data.figures.find(r => r.id === lab.data.selectedId).name,'同学a');
  lab.pickPerson(tap);
  assert.equal(lab.data.selectedId,'');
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
