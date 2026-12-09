const { randomUUID } = require('node:crypto');
const { promisify } = require('node:util');

// Only resources owned by application features may be reset in this environment.
const TABLES = [
  'weeklyPeriods', 'sharingTasks', 'challengeEvents', 'teamAnnouncements', 'equipment',
  'weeklyTemplates', 'weeklyReports', 'weeklyVersions', 'weeklyFiles', 'weeklyAudit',
  'sharingFiles', 'sharingAudit', 'challengeTeams', 'challengeFiles', 'challengeClaims', 'challengeSettings', 'challengeAudit',
  'leaveRequests', 'leaveLocks', 'leaveAudit', 'financeClaims', 'financeFiles', 'financeWeeks', 'financeArchives', 'financeAudit',
  'assistantThreads', 'assistantTurns', 'assistantQuota', 'knowledgeEntries', 'knowledgeVersions', 'knowledgeChunks',
  'knowledgeFiles', 'knowledgeCredits', 'knowledgeSuggestions', 'workbenchUsage', 'teamMessages', 'mobileUploads', 'adminBackups'
];
const FOLDERS = ['weekly/', 'weekly-files/', 'sharing-uploads/', 'sharing-files/', 'challenge-uploads/', 'challenge-files/',
  'finance-uploads/', 'finance-files/', 'assistant-images/', 'assistant-files/', 'assistant-uploads/',
  'knowledge-uploads/', 'knowledge-files/', 'equipment/', 'equipment-images/', 'admin-backups/'];
const CONTROL = 'business-reset';
const SYNC = ['home', 'messages', 'approvals', 'members', 'weekly'];
const DRAIN_MS = 65000; // Business functions have at most 60 seconds in cloudbaserc.json.
const data = result => Array.isArray(result.data) ? result.data[0] : result.data;
function reject(code, message) { throw Object.assign(new Error(message), { businessCode: code }); }

module.exports = function resetService({ db, resources, envId, now = Date.now }) {
  const control = database => database.collection('teamSecurity').doc(CONTROL);
  async function admin(tx, id) {
    const member = data(await tx.collection('teamMembers').doc(id).get());
    const security = data(await tx.collection('teamSecurity').doc('IMC').get());
    if (member?.teamId !== 'IMC' || member.status !== 'active' || !member.roles?.includes('super_admin') ||
        !security?.superAdminIds?.includes(id)) reject('FORBIDDEN', '仅当前系统管理员可以重置系统。');
  }
  async function start(id, event) {
    if (event.confirmed !== true) reject('CONFIRM_REQUIRED', '请先确认永久清除业务数据。');
    // Resolve installed tables before taking the system into maintenance.
    const { api } = await resources();
    const { EnvList } = await api('DescribeEnvs');
    const tag = EnvList?.find(item => item.EnvId === envId)?.Databases?.[0]?.InstanceId;
    if (!tag) throw new Error('RESET_ENV_UNAVAILABLE');
    const installed = new Set();
    for (let offset = 0; ; offset += 100) {
      const { Tables } = await api('ListTables', { Tag: tag, MgoOffset: offset, MgoLimit: 100 });
      if (!Array.isArray(Tables)) throw new Error('RESET_TABLE_LIST_FAILED');
      Tables.forEach(item => installed.add(item.TableName));
      if (Tables.length < 100) break;
    }
    if (!installed.has('teamSecurity') || !installed.has('teamMembers')) throw new Error('RESET_WRONG_DATABASE');
    let job;
    await db.runTransaction(async tx => {
      await admin(tx, id);
      const ref = control(tx);
      job = data(await ref.get());
      if (job) {
        if (job.actor !== id) await ref.update({ data: { actor: id } });
        return;
      }
      job = { token: randomUUID(), actor: id, readyAt: now() + DRAIN_MS, index: 0,
        tables: TABLES.filter(name => installed.has(name)), lease: '', until: 0 };
      await ref.set({ data: job });
    });
    return { ok: true, token: job.token, waitMs: Math.max(0, job.readyAt - now()) };
  }
  async function step(id, token, timer = false) {
    const initial = data(await control(db).get());
    if (!initial) return { ok: true, done: true };
    if (token !== initial.token) reject('RESET_CHANGED', '重置任务已变更，请重新打开。');
    const lease = randomUUID();
    let job, waitMs;
    await db.runTransaction(async tx => {
      const ref = control(tx);
      job = data(await ref.get());
      if (!job || job.token !== initial.token) { job = null; return; }
      await admin(tx, timer ? job.actor : id);
      waitMs = Math.max(job.readyAt, job.until) - now();
      if (waitMs > 0) return;
      await ref.update({ data: { lease, until: now() + DRAIN_MS } });
    });
    if (!job) return { ok: true, done: true };
    if (waitMs > 0) return { ok: true, done: false, waitMs: Math.min(waitMs, 5000) };
    const total = job.tables.length + FOLDERS.length;
    let index = job.index;
    const deadline = now() + 8000;
    try {
      for (let batch = 0; batch < 12 && index < total && now() < deadline; batch++) {
        if (index < job.tables.length) {
          const name = job.tables[index];
          if (!TABLES.includes(name)) throw new Error('RESET_UNEXPECTED_TABLE');
          const table = db.collection(name);
          const fields=name==='adminBackups'?{_id:true,id:true,status:true,upload:true,currentFile:true}:{_id:true};
          const { data: rows } = await table.field(fields).limit(100).get();
          if(name==='adminBackups'){
            const pending=rows.filter(row=>row.status==='building' && row.upload || row.currentFile?.upload);
            if(pending.length){
              const {manager}=await resources();
              const storage=await require('./archive-storage')(manager.storage,envId);
              for(const row of pending) {
                if(row.status==='building') await storage.abort('admin-backups/'+row.id+'.imcbak',row.upload);
                if(row.currentFile?.upload) await storage.abort(row.currentFile.path,row.currentFile.upload);
              }
            }
          }
          if (rows.length) await table.where({ _id: db.command.in(rows.map(row => row._id)) }).remove();
          else index++;
        } else {
          const folder = FOLDERS[index - job.tables.length];
          const { manager } = await resources();
          const storage = manager.storage;
          await storage.environment.lazyInit();
          const { bucket, region, basePath = '', env } = storage.getStorageConfig();
          if (env !== envId) throw new Error('RESET_WRONG_BUCKET');
          const base = basePath.replace(/^\/+|\/+$/g, '');
          const root = base ? base + '/' : '';
          const prefix = root + folder;
          const cos = storage.getCos();
          const page = await promisify(cos.getBucket).call(cos, { Bucket: bucket, Region: region, Prefix: prefix, MaxKeys: 50 });
          if (!Array.isArray(page.Contents) || page.Contents.some(file => !file.Key?.startsWith(prefix))) throw new Error('RESET_UNEXPECTED_FILE');
          const keys = page.Contents.map(file => file.Key.slice(root.length));
          if (keys.length) await storage.deleteFile(keys);
          else index++;
        }
      }
    } finally {
      // Only the worker holding this lease can checkpoint or release maintenance.
      await db.runTransaction(async tx => {
        const ref = control(tx);
        const current = data(await ref.get());
        if (current?.lease !== lease) throw new Error('RESET_LEASE_LOST');
        if (index === total) {
          const revision = randomUUID();
          const pending = tx.collection('teamSecurity').doc('knowledge-index-work');
          const hasWork = data(await pending.get());
          await tx.collection('teamSync').doc('IMC').update({ data: { ...Object.fromEntries(SYNC.map(name => [name, revision])), businessGeneration: revision } });
          if (hasWork) await pending.remove();
          await ref.remove();
        } else await ref.update({ data: { index, lease: '', until: 0 } });
      });
    }
    return { ok: true, done: index === total, waitMs: 0 };
  }
  return { start, step };
};
