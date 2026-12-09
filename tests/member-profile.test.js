const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const database = require('./helpers/memory-db');

test('入组头像可跳过，选好后取消重选仍提交原图', async () => {
  let gate, input;
  vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/components/membership-gate/index'), 'utf8'), {
    Component: definition => { gate = definition; },
    require: () => ({ submit: async value => { input = value; } })
  });
  const view = { data: { ...gate.data, phase: 'apply', name: '测试' }, setData(patch) { Object.assign(this.data, patch); } };
  await gate.methods.submitApplication.call(view);
  assert.equal(input.avatarPath, '');
  gate.methods.chooseAvatar.call(view, { detail: { avatarUrl: 'wxfile://avatar' } });
  gate.methods.chooseAvatar.call(view, { detail: {} });
  await gate.methods.submitApplication.call(view);
  assert.equal(input.avatarPath, 'wxfile://avatar');
});

test('头像提示取决于本人保存的头像，下载期间保持隐藏', () => {
  let header;
  vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/components/user-header/index'), 'utf8'), {
    Component: definition => { header = definition; },
    require: () => ({ cachedAvatar: () => '' })
  });
  const view = { data: {}, setData(patch) { Object.assign(this.data, patch); }, loadAvatar() {} };
  const profile = { name: '测试', phone: '12345678', email: 'a@example.com' };
  header.methods.renderProfile.call(view, { profile });
  assert.equal(view.data.missingFields, '头像');
  assert.equal(view.data.grade, '');
  header.methods.renderProfile.call(view, { profile: {...profile,grade:'研零'} });
  assert.equal(view.data.grade, '研零');
  header.methods.renderProfile.call(view, { profile: { ...profile, avatarFileId: 'cloud://saved' } });
  assert.equal(view.data.grade, '');
  assert.equal(view.data.avatar, '');
  assert.equal(view.data.missingFields, '');
});

test('联系方式、状态和旧客户端更新可以共存，写入仅作用于本人', async () => {
  const db = database();
  let openid = 'first';
  const cloud = { init() {}, database: () => db, getWXContext: () => ({ APPID: 'wx875c04f31134c779', OPENID: openid }) };
  const entry = {};
  vm.runInNewContext(fs.readFileSync(require.resolve('../cloudfunctions/userProfile/index'), 'utf8'), {
    exports: entry, require: n => n === 'wx-server-sdk' ? cloud : require(n), console
  });
  const save = data => entry.main({ action: 'save', name: '测试成员', ...data });
  const status = presence => entry.main({ action: 'setPresence', presence });
  assert.equal((await status('在位')).code, 'PROFILE_REQUIRED');
  assert.equal((await save({ phone: '12345678901', email: 'a@example.com' })).profile.grade, '');
  for (const grade of ['研零','研一','研二','研三']) {
    assert.equal((await save({grade})).profile.grade, grade);
    assert.equal((await entry.main({action:'get'})).profile.grade, grade);
  }
  for (const grade of ['研四', 0, null, ['研一']]) assert.equal((await save({grade})).code, 'INVALID_GRADE');
  for (const value of ['在位', '出差', '下班']) assert.equal((await status(value)).profile.presence, value);
  assert.equal((await status('invalid')).code, 'INVALID_STATUS');
  const old = await save({ name: '改名' });
  assert.equal(old.profile.presence, '下班');
  assert.equal(old.profile.grade, '研三');
  assert.equal((await save({grade:''})).profile.grade, '');
  assert.equal(old.profile.email, 'a@example.com');
  assert.equal((await save({ email: 'bad' })).code, 'INVALID_CONTACT');
  assert.equal((await save({ phone: '' })).profile.phone, '');
  openid = 'second';
  assert.equal((await entry.main({ action: 'get' })).profile, null);
});

test('个人资料年级单选、取消和再次打开回显，导览不能写入', async () => {
  let page, saved = {name:'测试'};
  const profiles = {load:async()=>({profile:saved}),save:async value=>({profile:saved=value})};
  vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/pages/profile/edit'),'utf8'),{
    Page:def=>{page={...def,setData(patch){Object.assign(this.data,patch);}};},
    require:name=>name.endsWith('member-page') ? def=>def : name.endsWith('/profile') ? profiles : {},
    wx:{showToast(){}}
  });
  await page.loadProfile();
  const choose = grade=>page.chooseGrade({currentTarget:{dataset:{grade}}});
  assert.deepEqual(Array.from(page.data.grades),['研零','研一','研二','研三']);
  assert.equal(page.data.grade,'');
  choose('研零'); choose('研二');
  await page.saveProfile();
  assert.equal(saved.grade,'研二');
  page.data.grade='';
  await page.loadProfile();
  assert.equal(page.data.grade,'研二');
  choose('研二');
  assert.equal(page.data.grade,'');
  page.data.practiceFlow='contact';
  choose('研三');
  assert.equal(page.data.grade,'');
});
