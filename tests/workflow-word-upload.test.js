const test = require('node:test');
const assert = require('node:assert/strict');
const dbFactory = require('./helpers/memory-db');
const access = require('../cloudfunctions/memberAccess/access');
const list = require('../cloudfunctions/memberAccess/workflow-approvals');
const word = require('../miniprogram/utils/weekly-word');
const { unzipSync, strFromU8 } = require('../miniprogram/utils/vendor/fflate');
const { chooseDocuments } = require('../miniprogram/services/uploads');
test('财务申请、本人待处理和实际经办记录隔离', async () => {
  const member = roles => ({ teamId: 'IMC', status: 'active', roles });
  const claim = (ownerId, stage) => ({ teamId: 'IMC', ownerId, stage, createdMs: 10 });
  const audit = actorId => ({ teamId: 'IMC', claimId: 'other', actorId, action: 'desk_progress', stage: 1, createdMs: 20 });
  const db = dbFactory({ teamMembers: { me: member(['finance_admin']), other: member([]), admin: member(['super_admin']) },
    financeClaims: { own: claim('me', 0), other: claim('other', 0), paid: claim('other', 5), alien: { ...claim('other', 0), teamId: 'else' } },
    financeAudit: { mine: audit('me'), theirs: audit('other') } });
  const query = (id, scope) => list(db, access, id, { scope, source: 'finance' });
  assert.deepEqual((await query('me', 'mine')).requests.map(r => r.id), ['own']);
  assert.deepEqual((await query('me', 'pending')).requests.map(r => r.id), ['other']);
  assert.deepEqual((await query('me', 'done')).requests.map(r => r.id), ['mine']);
  assert.equal((await query('other', 'pending')).code, 'FORBIDDEN');
  assert.equal((await query('admin', 'pending')).code, 'FORBIDDEN');
});
test('Word 导出保留成员、中文、附件名称、数字零与嵌入图片', async () => {
  const field = (id, type) => ({ id, type, required: true, label: id });
  const result = await word({ owner: '测试成员', dateLabel: '2026-11-27', period: { title: '本周' },
    schema: { sections: [{ title: '进展', fields: [field('说明', 'text'), field('计数', 'number'), field('材料', 'attachment')] }] },
    version: { files: [{ id: 'f', name: '原件.pdf' }, { id: 'i', ext: 'png' }], answers: {
      '说明': { ops: [{ insert: 'A&B\n' }, { insert: { image: 'imc-image:i' } }] }, '计数': 0, '材料': ['f'] } },
    loadImage: async () => ({ data: Uint8Array.from([1,2,3]), width: 20, height: 10 }) });
  const files = unzipSync(new Uint8Array(result));
  const xml = strFromU8(files['word/document.xml']);
  for (const value of ['测试成员', 'A&amp;B', '>0<', '原件.pdf', 'r:embed="img1"']) assert.ok(xml.includes(value));
  assert.ok(files['word/media/1.png']);
  assert.ok(strFromU8(files['word/_rels/document.xml.rels']).includes('media/1.png'));
});
test('原生文件入口按平台和宿主能力显示来源，桌面直达选择器', async t => {
  const original = global.wx;
  t.after(() => { global.wx = original; });
  let platform = 'android', index = 1, sheet = [], last = '';
  const file = { path: '/example.pdf', size: 10, name: 'example.pdf' };
  global.wx = { getDeviceInfo: () => ({ platform }), showActionSheet: opts => { sheet = opts.itemList; opts.success({ tapIndex: index }); },
    chooseMedia: opts => opts.success({ tempFiles: [{ tempFilePath: '/temp', size: 20 }] }),
    getImageInfo: opts => opts.success({ type: 'jpeg' }),
    chooseMessageFile: opts => { last = 'chat'; opts.success({ tempFiles: [file] }); },
    chooseExternalFile: opts => { last = 'disk'; opts.success({ tempFiles: [file] }); } };
  assert.match((await chooseDocuments())[0].name, /\.jpg$/);
  assert.deepEqual(sheet, ['微信聊天', '手机相册', '手机文件']);
  index = 2;
  await chooseDocuments();
  assert.equal(last, 'disk');
  delete wx.chooseExternalFile;
  index = 0;
  await chooseDocuments();
  assert.deepEqual(sheet, ['微信聊天', '手机相册', '手机文件']);
  const sharingExtensions = require('../miniprogram/services/sharing').attachmentExtensions;
  Object.assign(file, { type: 'image', name: '聊天照片.tmp' });
  assert.equal((await chooseDocuments({ extensions: sharingExtensions }))[0].name, '聊天照片.jpg');
  index = 1;
  assert.match((await chooseDocuments({ extensions: sharingExtensions }))[0].name, /\.jpg$/);
  platform = 'windows'; sheet = [];
  await chooseDocuments();
  assert.deepEqual(sheet, []); assert.equal(last, 'chat');
});
