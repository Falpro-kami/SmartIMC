const test = require('node:test');
const assert = require('node:assert/strict');
const { createService } = require('../cloudfunctions/adminData/service');
const format = require('../cloudfunctions/adminData/export-format');
const createDatabase = require('./helpers/memory-db');
const ID = 'user_' + '5'.repeat(32), ENV = 'test-env';
test('备份导出后导入，校验密码、来源、权限，补回缺失附件和日期记录并支持重试', async () => {
  const password = 'test-only-password';
  const db = createDatabase({ records: { first: { title: '原值' }, second: { date: new Date(12345) } } });
  const objects = new Map([['a.txt', Buffer.from('备份附件')]]);
  const cos = {
    headObject({ Key }, done) { done(objects.has(Key) ? null : { statusCode: 404 }, {}); },
    putObject({ Key, Body, Headers }, done) {
      assert.equal(Headers['x-cos-forbid-overwrite'], 'true');
      objects.set(Key, Body); done(null, {});
    }
  };
  const bucket = 'bucket', prefix = 'cloud://' + ENV + '.' + bucket + '/';
  const storage = { listDirectoryFiles: async dir => [...objects].filter(([key]) => key.startsWith(dir))
    .map(([Key, data]) => ({ Key, Size: data.length, ETag: format.sha256(data) })),
    getStorageConfig: () => ({ bucket, region: 'test' }), getCos: () => cos, getUploadMetadata: async () => ({ cosFileId: 'meta' }) };
  const api = async action => action === 'DescribeEnvs' ? { EnvList: [{ EnvId: ENV, Status: 'NORMAL', Databases: [{ InstanceId: 'db' }], Storages: [{ Bucket: bucket }] }] }
    : action === 'ListTables' ? { Tables: [{ TableName: 'records' }] } : {};
  const cloud = { uploadFile: async ({ cloudPath, fileContent }) => { objects.set(cloudPath, fileContent); return { fileID: prefix + cloudPath }; },
    downloadFile: async ({ fileID }) => ({ fileContent: objects.get(fileID.slice(prefix.length)) }) };
  const access = { TEAM_ID: 'IMC', readMember: async (_, id) => ({ teamId: 'IMC', status: 'active', roles: id === ID ? ['super_admin'] : [] }) };
  const call = createService({ db, cloud, access, resources: async () => ({ api, manager: { storage } }), envId: ENV });
  const { backup } = await call(ID, { action: 'create', password });
  const exported = await call(ID, { action: 'chunk', id: backup.id, offset: 0 });
  const { cloudPath } = await call(ID, { action: 'prepareImport' });
  const request = { action: 'inspectImport', cloudPath, password };
  objects.set(cloudPath, Buffer.from('伪造备份'));
  await assert.rejects(call(ID, request), { businessCode: 'UNTRUSTED_BACKUP' });
  objects.set(cloudPath, Buffer.from(exported.data, 'base64'));
  await assert.rejects(call(ID, { ...request, password: 'wrong-password' }), { businessCode: 'INVALID_ARCHIVE' });
  await assert.rejects(call('other', request), { businessCode: 'FORBIDDEN' });
  const plan = await call(ID, request);
  assert.equal(plan.total, 3);
  objects.delete('a.txt');
  db.put('records', 'first', { title: '新值' });
  await db.collection('records').where({ _id: 'second' }).remove();
  const apply = offset => call(ID, { ...request, action: 'applyImport', sha256: plan.sha256, offset });
  assert.equal((await apply(0)).added, 1);
  assert.equal((await apply(1)).added, 1);
  assert.equal((await apply(0)).added, 0);
  assert.equal((await apply(1)).added, 0);
  assert.equal(objects.get('a.txt').toString(), '备份附件');
  assert.deepEqual(db.rows('records').map(row => row.title || row.date.getTime()), ['新值', 12345]);
});
test('超级管理员备份排除财务记录、发票、通知和其他私密业务数据', async () => {
  const db = createDatabase({ teamMembers: { [ID]: { teamId: 'IMC', status: 'active', roles: ['super_admin'] } },
    publicData: { one: { title: '普通数据' } }, challengeFiles: { secret: { name: '私密作品' } }, sharingTasks: { hidden: { title: '未审批分享' } },
    leaveRequests: { hidden: { reason: '私密事由' } }, leaveAudit: { hidden: { note: '私密审批意见' } }, leaveLocks: { hidden: { version: 'lock' } },
    assistantThreads: { hidden: { title: '私密对话' } }, assistantTurns: { hidden: { prompt: '私密对话内容' } }, assistantQuota: { hidden: { count: 1 } },
    financeClaims: { hidden: { description: '私密发票' } }, teamMessages: { hidden: { kind: 'finance', body: '私密报销进度' }, visible: { kind: 'weekly' } } });
  const secretNames = ['challengeFiles', 'sharingTasks', 'leaveRequests', 'leaveAudit', 'leaveLocks', 'assistantThreads', 'assistantTurns', 'assistantQuota',
    'financeClaims', 'financeFiles', 'financeWeeks', 'financeArchives', 'financeAudit'], fetched = []; let archive;
  const access = { TEAM_ID: 'IMC', readMember: async (store, id) => (await store.collection('teamMembers').doc(id).get()).data };
  const resources = async () => ({ api: async action => {
    if (action === 'DescribeEnvs') return { EnvList: [{ EnvId: ENV, Status: 'NORMAL', Databases: [{ InstanceId: 'db' }], Storages: [{ Bucket: 'bucket' }] }] };
    if (action === 'ListTables') return { Tables: ['publicData', 'teamMessages', ...secretNames].map(TableName => ({ TableName })) };
    if (action === 'DescribeStorageSafeRule') return { AclTag: 'PRIVATE' };
    return {};
  }, manager: { storage: { listDirectoryFiles: async () => ['public.txt', 'sharing-files/work.pdf', 'sharing-uploads/user/temp.pdf',
    'challenge-files/private.pdf', 'finance-files/invoice.pdf', 'finance-uploads/draft.pdf', 'assistant-uploads/draft.img',
    'assistant-images/photo.jpg', 'assistant-files/document.pdf'].map(Key => ({ Key, Size: 1, ETag: 'etag' })) } } });
  const cloud = { downloadFile: async ({ fileID }) => { fetched.push(fileID); return { fileContent: Buffer.from('a') }; }, uploadFile: async ({ cloudPath, fileContent }) => { archive = fileContent; return { fileID: 'cloud://test/' + cloudPath }; } };
  const call = createService({ db, cloud, access, resources, envId: ENV, now: () => 1000000000 });
  const result = await call(ID, { action: 'create', password: 'correct-password-long' });
  assert.equal(result.ok, true); assert.equal(result.backup.canExport, true);
  assert.equal(fetched.length, 1); assert.ok(fetched[0].endsWith('/public.txt'));
  const decoded = format.decode(archive, 'correct-password-long');
  assert.deepEqual(decoded.collections.map(row => row.name), ['publicData', 'teamMessages']); assert.equal(decoded.files.length, 1);
  assert.deepEqual(decoded.collections.find(row => row.name === 'teamMessages').documents.map(row => row.kind), ['weekly']);
  assert.equal(JSON.stringify(decoded.collections).includes('私密'), false); assert.equal(decoded.scope.version, 5);
  for (const name of secretNames) assert.ok(decoded.scope.excludedCollections.includes(name));
});
test('未隔离私密数据的旧备份不能通过下载接口导出', async () => {
  const id = 'backup_12345678-1234-1234-1234-123456789abc';
  const db = createDatabase({ adminBackups: { [id]: { status: 'ready', scopeVersion: 4, bytes: 100, fileID: 'cloud://x/admin-backups/' + id + '.imcbak' } } });
  let read = false;
  const call = createService({ db, cloud: { downloadFile: async () => { read = true; } }, access: { TEAM_ID: 'IMC', readMember: async () => ({ teamId: 'IMC', status: 'active', roles: ['super_admin'] }) }, resources: async () => ({}), envId: ENV });
  await assert.rejects(call(ID, { action: 'chunk', id, offset: 0 }), error => error.businessCode === 'BACKUP_SCOPE_CHANGED');
  assert.equal(read, false);
});
