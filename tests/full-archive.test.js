const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const database = require('./helpers/memory-db');
const fullBackup = require('../cloudfunctions/adminData/full-backup');
const { prepare } = require('../cloudfunctions/adminData/restore');
const { sha256 } = require('../cloudfunctions/adminData/export-format');

function store(objects) {
  const uploads = new Map();
  return {
    async list() {
      return [...objects]
        .filter(([key]) => !key.startsWith('admin-backups/'))
        .map(([key, b]) => ({ key, size: b.length, etag: sha256(b) }));
    },
    async head(key) {
      const b = objects.get(key);
      return b && { size: b.length, etag: sha256(b) };
    },
    async range(key, offset, size, etag) {
      const b = objects.get(key);
      if (etag) assert.equal(sha256(b), etag);
      return b.subarray(offset, offset + size);
    },
    async begin() {
      const id = crypto.randomUUID();
      uploads.set(id, new Map());
      return id;
    },
    async part(_, id, number, b) {
      uploads.get(id).set(number, b);
      return { PartNumber: number, ETag: sha256(b) };
    },
    async complete(key, id, parts) {
      if (objects.has(key)) return false;
      const buffers = parts.map((p) => uploads.get(id).get(p.PartNumber));
      buffers.slice(0, -1).forEach((b) => assert.ok(b.length >= 1024 * 1024));
      objects.set(key, Buffer.concat(buffers));
      uploads.delete(id);
      return true;
    },
    async abort(_, id) {
      uploads.delete(id);
    },
    async remove(key) {
      objects.delete(key);
    },
    async put(key, b) {
      objects.set(key, b);
    },
    async empty(key) {
      objects.set(key, Buffer.alloc(0));
      return true;
    }
  };
}
test('财务、私密记录和超过49 MB的附件导出后在无登记记录的同环境恢复，重试不覆盖或补发邮件', async () => {
  const tables = [
    'adminBackups',
    'teamSecurity',
    'financeClaims',
    'assistantTurns',
    'knowledgeFiles',
    'teamMessages',
    'leaveRequests',
    'challengeTeams',
    'sharingTasks'
  ];
  const db = database({
    teamSync: { IMC: {} },
    financeClaims: { invoice: { amount: 135 } },
    assistantTurns: { chat: { content: 'PRIVATE-TEXT' } },
    knowledgeFiles: { rar: { name: '手册.rar' } },
    teamMessages: { finance: { kind: 'finance', mailDone: false } },
    leaveRequests: { leave: { reason: 'private' } },
    challengeTeams: { a: { team: 'A' } },
    sharingTasks: { share: { name: 'share' } }
  });
  const rar = crypto.randomBytes(49 * 1024 * 1024 + 1),
    file = 'knowledge-files/manual.rar';
  const objects = new Map([
    [file, rar],
    ['finance-files/invoice.pdf', Buffer.from('PRIVATE-INVOICE')]
  ]);
  const storage = store(objects);
  const call = fullBackup({
    db,
    envId: 'imc-test',
    storage,
    tableNames: async () => tables,
    authorize: async (actor) => assert.equal(actor, 'admin')
  });
  const password = 'test-password-1234';
  const run = (action, params = {}) => call('admin', { action, password, ...params });
  let s = await run('fullStart');
  while (s.status === 'building') {
    const request = { id: s.id, step: s.step };
    s = await run('fullBuild', request);
    assert.equal((await run('fullBuild', request)).step, s.step);
  }
  const archive = objects.get('admin-backups/' + s.id + '.imcbak');
  assert.ok(archive.length > 49 * 1024 * 1024);
  assert.ok(!archive.includes(Buffer.from('PRIVATE-TEXT')));
  // Reproduce the business reset boundary, including loss of online backups/registrations.
  for (const table of tables.filter((t) => t !== 'teamSecurity')) await db.collection(table).where({}).remove();
  objects.clear();
  db.put('financeClaims', 'invoice', { amount: 246 });
  const path = prepare('admin').cloudPath;
  objects.set(path, archive);
  await assert.rejects(run('fullOpen', { cloudPath: path, password: 'incorrect-password' }), /密码/);
  const damaged = Buffer.from(archive);
  damaged[damaged.length - 1] ^= 1;
  objects.set(path, damaged);
  async function check() {
    let s = await run('fullOpen', { cloudPath: path });
    while (s.status === 'checking') s = await run('fullCheck', { id: s.id, step: s.step });
    return s;
  }
  await assert.rejects(check());
  assert.equal(db.rows('assistantTurns').length, 0);
  objects.set(path, archive);
  s = await check();
  assert.equal(s.documents, 7);
  assert.equal(s.files, 2);
  while (s.status !== 'restored') s = await run('fullApply', { id: s.id, step: s.step });
  assert.equal(s.added, 8);
  assert.equal(db.rows('financeClaims')[0].amount, 246);
  assert.equal(db.rows('assistantTurns')[0].content, 'PRIVATE-TEXT');
  assert.equal(db.rows('teamMessages')[0].mailDone, true);
  assert.ok(objects.get(file).equals(rar));
});
