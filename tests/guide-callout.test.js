const test = require('node:test');
const assert = require('node:assert/strict');
const {place, actionLabel, entryLabel} = require('../miniprogram/practice/callout');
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
