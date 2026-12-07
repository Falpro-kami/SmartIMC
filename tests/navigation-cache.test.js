const test = require('node:test');
const assert = require('node:assert/strict');
const cache = require('../miniprogram/services/session-cache');

test('入口预读与页面共用一次请求，退出身份后迟到的旧请求不能显示或写入缓存', async () => {
  let release,
    reads = 0;
  const read = () => {
    reads++;
    return new Promise((resolve) => {
      release = resolve;
    });
  };
  const started = cache.load('knowledge:test', read, 15000);
  const opened = cache.load('knowledge:test', read, 15000);
  await Promise.resolve();
  assert.equal(reads, 1);
  cache.changeViewer();
  release(['old member']);
  await Promise.all([
    assert.rejects(started, { code: 'IDENTITY_CHANGED' }),
    assert.rejects(opened, { code: 'IDENTITY_CHANGED' })
  ]);
  assert.equal(cache.peek('knowledge:test'), null);
  await cache.load('finance:initial', async () => ['new member'], 15000);
  cache.publish(['approvals']);
  assert.equal(cache.peek('finance:initial'), null);
});
