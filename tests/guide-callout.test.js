const test = require('node:test');
const assert = require('node:assert/strict');
const {place, actionLabel, entryLabel} = require('../miniprogram/practice/callout');
const coaching = require('../miniprogram/practice/coaching');
const box = (left, top, width, height) => ({left,top,width,height,right:left+width,bottom:top+height});

test('控件四周放置动作提示，避开导览卡、固定页头和视窗边缘', () => {
  const layout = (rect, header, card) => place(rect, '点击上传', 320, 520, header, card)?.side;
  assert.equal(layout(box(12,150,40,32)), 'right');
  assert.equal(layout(box(260,150,40,32)), 'left');
  assert.equal(layout(box(10,150,300,32)), 'above');
  assert.equal(layout(box(10,150,300,32),140), 'below');
  assert.equal(layout(box(12,150,40,32),0,box(55,148,130,40)), 'above');
  assert.equal(layout(box(12,20,40,32),90), undefined);
  assert.equal(layout(box(12,540,40,32)), undefined);
  assert.equal(place(box(0,0,0,0),'点击上传',320,520), null);
});

test('同一控件根据实际业务显示操作文案', () => {
  assert.equal(entryLabel('messages'), '点这里看消息');
  assert.equal(actionLabel('open','drive'), '点开云盘文件');
  assert.equal(actionLabel('uploadDriveFiles','drive'), '点击上传');
  assert.equal(actionLabel('saveAnnouncement','notice-publish'), '点击发布');
  assert.equal(actionLabel('','directory'), '');
});

test('阅读步骤突出下一流程，返回可操作步骤后撤掉提示', () => {
  const events = [];
  const view = {data:{mode:'list'}, setData(patch){Object.assign(this.data,patch);},
    triggerEvent(_, detail){events.push(detail);}};
  for (const mode of ['list','detail','list']) {
    view.data.mode = mode;
    coaching.update(view,'team-announcements','notice');
  }
  assert.deepEqual(events.map(event => event.highlightNext), [false,true,false]);
  coaching.update(view,'pages/profile/edit','contact');
  assert.equal(view.data.practiceHighlightNext,true);
  assert.equal(view.data.practiceFocus,'contactFields');
});
