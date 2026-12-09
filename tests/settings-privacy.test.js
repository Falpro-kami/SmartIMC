const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

test('微信授权只显示相册写入状态，微信设置返回后更新，媒体选择和复制功能保留', async () => {
  const root = path.resolve(__dirname, '../miniprogram');
  const source = file => fs.readFileSync(path.join(root, file), 'utf8');
  const settings = source('pages/settings/index.js');
  assert.deepEqual([...new Set(settings.match(/scope\.\w+/g))], ['scope.writePhotosAlbum']);
  let page;
  const authSetting = {'scope.record':true, 'scope.userLocation':false, 'scope.camera':true};
  const wx = {
    getSetting: ({success}) => success({authSetting}),
    openSetting: ({success}) => success({authSetting}),
    getPrivacySetting: ({success}) => success({privacyContractName:'隐私保护指引'}),
    openPrivacyContract() {}
  };
  vm.runInNewContext(settings, {
    wx, require: name => name.endsWith('/member-page') ? def => def : {},
    Page(def) { page = {...def, setData(patch) {Object.assign(this.data, patch);}}; }
  });
  await page.loadPrivacy();
  assert.equal(page.data.authRows.length, 0);
  assert.equal(page.data.privacyContractAvailable, true);
  authSetting['scope.writePhotosAlbum'] = false;
  await page.loadPrivacy();
  assert.equal(page.data.authRows.length, 1);
  assert.equal(page.data.authRows[0].label, '保存到相册');
  assert.equal(page.data.authRows[0].value, '未允许');
  authSetting['scope.writePhotosAlbum'] = true;
  await page.openPermissions();
  assert.equal(page.data.authRows[0].value, '已允许');
  assert.match(source('services/uploads.js'), /'chooseMedia'/);
  assert.match(source('services/uploads.js'), /'chooseMessageFile'/);
  assert.match(source('pages/knowledge/index.js'), /'saveImageToPhotosAlbum'/);
  assert.match(settings, /'setClipboardData'/);
});
