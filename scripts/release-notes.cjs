// Post-deployment hook. Only operator CloudBase credentials can write the draft slot.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const root = path.resolve(__dirname, '..');
const table = 'teamAnnouncements';
const git = (...args) => execFileSync('git', ['-c', 'safe.directory=' + root.replaceAll('\\','/'), ...args],
  {cwd:root, encoding:'utf8', windowsHide:true}).trim();
function tcbCLI() {
  if (process.env.TCB_CLI_PATH) return process.env.TCB_CLI_PATH;
  const cache = path.join(process.env.LOCALAPPDATA || '', 'npm-cache', '_npx');
  for (const dir of fs.existsSync(cache) ? fs.readdirSync(cache) : []) {
    const cli = path.join(cache, dir, 'node_modules/@cloudbase/cli/dist/standalone/cli.js');
    if (fs.existsSync(cli)) return cli;
  }
  throw Error('设置 TCB_CLI_PATH，指向已登录的 CloudBase CLI 的 cli.js。');
}
function command(args) {
  const env = require('../cloudbaserc.json').envId;
  const output = execFileSync(process.execPath, [tcbCLI(), ...args,'-e',env,'--json'],
    {encoding:'utf8', windowsHide:true, cwd:root, stdio:['ignore','pipe','pipe']});
  const json = JSON.parse(output.slice(output.search(/^\s*\{/m)));
  if (json.error || !json.data) throw Error('CloudBase 命令失败。');
  return json.data;
}
function query(statement, type = 'QUERY', collection = table) {
  const payload = [{TableName:collection, CommandType:type, Command:JSON.stringify(statement)}];
  const rows = command(['db','nosql','execute','--command',JSON.stringify(payload)]).results?.[0];
  if (!Array.isArray(rows) || rows[0]?.writeErrors?.length) throw Error('云端草稿读取或条件写入失败，请重试。');
  return rows;
}
const find = id => query({find:table, filter:{_id:id}, limit:1})[0];
const publicText = text => text.replace(/(?:sk-|ghp_|AKID)[a-zA-Z0-9_-]{12,}/gi,'[已隐藏]')
  .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi,'[邮箱]').replace(/\b1[3-9]\d{9}\b/g,'[电话]');
function evidence(base, commit, scope, description) {
  const dir = scope === 'frontend' ? 'miniprogram' : 'cloudfunctions/' + scope.slice(6);
  const range = base + '..' + commit;
  const files = git('diff','--name-only',range,'--',dir);
  const commits = git('log','--format=%s',range,'--',dir);
  // Send only visible text from templates, never source code, env files or business records.
  const labels = scope === 'frontend' ? git('diff','--unified=0',range,'--','miniprogram/**/*.wxml')
    .split('\n').filter(line => line.startsWith('+') && !line.startsWith('+++'))
    .flatMap(line => [...line.matchAll(/>([^<>{}\n]{2,80})</g)].map(match => match[1])).slice(0,60) : [];
  return publicText(JSON.stringify({description, commits:commits.slice(0,6000), files:files.slice(0,6000), labels}));
}
function prepare(slot, token, queueOnly) {
  if (queueOnly) return '版本记录已保存，等待管理员打开发布公告时生成';
  try {
    const result = command(['fn','invoke','imcAssistant','-d',JSON.stringify({action:'releaseDraftText',slot,token})]);
    const reply = JSON.parse(result.RetMsg);
    if (reply.ok && reply.ready) return '更新公告草稿已生成';
  } catch (_) { /* The durable slot is retried from the review screen. */ }
  return '版本记录已保存，待生成草稿';
}
async function processReceipt(event, queueOnly = false) {
  const {scope, version, commit, initialBase, description, stamp} = event;
  if (!/^(frontend|cloud_[A-Za-z0-9_-]{1,64})$/.test(scope) || !/^[\w.-]{1,64}$/.test(version) ||
      ![commit,initialBase].every(id => /^[a-f0-9]{40}$/.test(id)) || !Number.isSafeInteger(stamp)) throw Error('发布回执无效。');
  if (scope.startsWith('cloud_')) {
    const params = {FunctionName:scope.slice(6), Namespace:require('../cloudbaserc.json').envId, ShowCode:'FALSE'};
    const deadline = Date.now() + 240000;
    for (;;) {
      const status = command(['api','scf','GetFunction','--body',JSON.stringify(params),'-r','ap-shanghai']).Status;
      if (status === 'Active') break;
      if (!['Creating','Updating'].includes(status) || Date.now() >= deadline) throw Error('云函数尚未就绪：' + status);
      await new Promise(resolve => setTimeout(resolve,4000));
    }
  }
  const slot = 'release_' + scope;
  const announcementId = 'ann_' + crypto.createHash('sha256').update(slot + ':' + version).digest('hex').slice(0,32);
  const old = find(slot);
  if (old?.commit === commit && old?.version === version && old.status === 'releasePending') return prepare(slot,old.token,queueOnly);
  if (find(announcementId) || old?.commit === commit && old?.version === version ||
      Number(old?.eventMs?.$numberLong ?? old?.eventMs ?? 0) > stamp) return '版本已处理或已有更新的发布回执';
  const base = old?.baseline || old?.initialBase || initialBase;
  const input = evidence(base, commit, scope, description);
  const token = crypto.randomUUID();
  const row = {input, title:'', body:'', lease:'', leaseUntil:0, retryAt:0, token, commit, announcementId, teamId:'IMC', status:'releasePending', scope, version,
    initialBase:base, updatedMs:Date.now(), eventMs:stamp};
  // Compare both token and state: a concurrent review can publish or discard the same token.
  const filter = old ? {_id:slot, token:old.token, status:old.status} : {_id:slot, token:{$exists:false}};
  query({update:table, updates:[{q:filter,u:{$set:row},upsert:!old}]},'UPDATE');
  if (find(slot)?.token !== token) throw Error('发布状态已变化，请重试生成草稿。');
  return prepare(slot,token,queueOnly);
}
if (require.main === module) processReceipt(JSON.parse(fs.readFileSync(process.argv[2],'utf8').replace(/^\uFEFF/,'')),process.argv.includes('--queue-only'))
  .then(console.log).catch(error => {
    // A failed CLI exception can contain command arguments. Keep console diagnostics limited.
    console.error(error.cmd ? '云开发 CLI 执行失败，请检查登录状态后重试。' : error.message);
    process.exitCode = 1;
  });
module.exports = {evidence, processReceipt};
