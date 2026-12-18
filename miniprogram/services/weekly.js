const weeklyTitle = require('../utils/weekly-title');
const weeklyPhase = require('../utils/weekly-phase');
const config = require('../config/cloud');
const cache = require('./session-cache');
const localCache = require('./local-cache');
const uploads = require('./uploads');
const READS = ['list', 'get', 'roster', 'configuration', 'team', 'templates'];
const cacheKey = (action, data) => 'weekly:' + action + ':' + JSON.stringify(data);
async function request(action, data = {}) {
  if (!getApp().globalData.cloudReady) throw new Error('云开发尚未准备好，请重新打开小程序。');
  let response;
  try { response = await wx.cloud.callFunction({ name: config.weeklyFunction, data: { ...data, action }, config: { timeout: 60000 } }); }
  catch (_) { throw new Error('网络连接失败，请稍后重试。'); }
  const result = response.result;
  if (!result || !result.ok) {
    const error = new Error(result && result.message || '周报服务暂时不可用，请重试。');
    error.code = result && result.code;
    throw error;
  }
  if (['savePeriod', 'deletePeriod', 'saveDraft', 'submit', 'saveTemplate'].includes(action)) { cache.invalidate('weekly:'); cache.invalidate('home:'); }
  if (['savePeriod', 'deletePeriod', 'saveDraft', 'submit', 'remind', 'saveTemplate'].includes(action) && cache.publish) {
    cache.publish(['home', 'weekly', ...(['savePeriod', 'deletePeriod', 'remind'].includes(action) ? ['messages'] : [])]);
  }
  if (['savePeriod', 'deletePeriod', 'remind'].includes(action)) {
    const access = require('./access');
    if (access.notifications) access.notifications(true).catch(() => {});
  }
  return result;
}
function nextBoundary(periods, now) {
  let next = Infinity;
  for (const p of periods) {
    if (p.supersededBy || ['cancelled', 'deleted'].includes(p.status)) continue;
    const deadline = p.missingAtMs ? p.deadlineMs : p.deadlineMs + 1;
    const times = p.status === 'scheduled' ? [p.publishAtMs] :
      [Date.parse(p.startDate + 'T00:00:00+08:00'), deadline, p.missingAtMs];
    for (const t of times) {
      if (!t) continue;
      const local = t - (p.clockOffsetMs || 0);
      if (local > now && local < next) next = local;
    }
  }
  return next;
}
// A cached week can cross its deadline even during a short visit to another page.
function peek(action, data = {}) {
  const value = cache.peek(cacheKey(action, data), 30000);
  return value && !(value.refreshAt <= Date.now()) ? value : null;
}
function call(action, data = {}, force = false) {
  if (!READS.includes(action)) return request(action, data);
  const key = cacheKey(action, data);
  const cached = cache.peek(key);
  return cache.load(key, async () => {
    const started = Date.now();
    const result = await request(action, data);
    const periods = result.periods || (result.period ? [result.period] : []);
    // Anchor each response to the server clock. Keep the offset in the
    // in-memory view only, so a phone with an incorrect clock still switches.
    const received = Date.now();
    for (const p of periods) {
      if (Number.isFinite(p.phaseAsOfMs)) p.clockOffsetMs = p.phaseAsOfMs - received;
    }
    const next = nextBoundary(periods, started);
    if (Number.isFinite(next)) result.refreshAt = next;
    return result;
  }, 30000, force || cached?.refreshAt <= Date.now());
}
const newId = prefix => prefix + '_' + Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
function dateLabel(ms) {
  if (!ms) return '-';
  const date = new Date(ms + 8 * 3600000);
  return date.toISOString().slice(0, 16).replace('T', ' ');
}
const statusLabel = status => ({ unsubmitted: '未提交', draft: '草稿', submitted: '已提交', exempt: '免交', outside: '无需提交' }[status] || '-');
const fileView = f => ({ ...f, sizeLabel: f.size < 1024 * 1024 ? Math.ceil(f.size / 1024) + ' KB' : (f.size / 1024 / 1024).toFixed(1) + ' MB' });
function periodTitle(p) {
  const title = weeklyTitle(p.startDate, p.title);
  return { title, displayTitle: title, showDateRange: true };
}
const phaseLabels = { scheduled:'待发布', cancelled:'已取消发布', upcoming:'未开始', open:'开放中',
  late:'晚交中', expired:'已截止', closed:'已关闭', archived:'已归档', deleted:'已删除' };
function lifecycle(p, now) {
  const phase = weeklyPhase(p, now + (p.clockOffsetMs || 0));
  const remindLabel = phase === 'open' || phase === 'late' ? '催交' :
    phase === 'expired' && p.missingAtMs ? '提醒补交' :
    phase === 'expired' && p.allowLateSubmit ? '催交' : '';
  return { phase, periodLabel: phaseLabels[phase] || '-', remindLabel };
}
const periodView = p => ({ ...p, ...periodTitle(p), deadlineLabel: dateLabel(p.deadlineMs), missingLabel: dateLabel(p.missingAtMs), publishLabel: dateLabel(p.publishAtMs), statusLabel: p.status === 'scheduled' ? '待发布' : p.status === 'cancelled' ? '已取消' : p.timingLabel || statusLabel(p.ownStatus),
  ...lifecycle(p, Date.now()) });
function listEntry(p, rights = {}) {
  const planned = ['scheduled', 'cancelled'].includes(p.status);
  if (planned && rights.canManage) return { action: 'settings', label: '周期设置' };
  if (rights.isLeader && rights.canReadTeam) return { action: 'team', label: '查看团队提交' };
  if (!rights.isLeader && p.canEdit) return { action: 'detail', label: p.ownStatus === 'submitted' ? '修改周报' : p.timing === 'missing' ? '补交周报' : p.ownStatus === 'draft' ? '继续填写' : '填写周报' };
  if (rights.canReadTeam && p.ownStatus === 'outside') return { action: 'team', label: '查看团队提交' };
  return { action: 'detail', label: p.ownStatus === 'submitted' ? '查看周报' : '查看详情' };
}
function listLayout(periods = [], rights = {}, now = Date.now()) {
  const groups = [{ id: 'current', label: '本期周报', rows: [] }, { id: 'planned', label: '发布计划', rows: [] }, { id: 'upcoming', label: '即将开始', rows: [] }, { id: 'history', label: '历史周报', rows: [] }];
  for (const p of periods) {
    if (p.status === 'deleted' || ['scheduled', 'cancelled'].includes(p.status) && !rights.canManage) continue;
    const planned = ['scheduled', 'cancelled'].includes(p.status);
    const state = lifecycle(p, now);
    const current = state.phase === 'open' || state.phase === 'late';
    const upcoming = state.phase === 'upcoming';
    const entry = listEntry(p, rights), group = groups[planned ? 1 : current ? 0 : upcoming ? 2 : 3];
    const deadline = dateLabel(p.deadlineMs);
    const sameDay = deadline.slice(0, 10) === p.startDate;
    group.rows.push({ ...p, ...periodTitle(p), ...state, entryLabel: entry.label, entryAction: entry.action,
      secondaryTeam: !!rights.canReadTeam && !planned && entry.action !== 'team',
      showOwnStatus: !rights.isLeader && !planned,
      ownBadgeClass: p.ownStatus === 'submitted' ? 'success' : p.canEdit ? 'accent-badge' : '',
      windowStart: p.startDate + ' 00:00',
      windowEnd: sameDay ? deadline.slice(11) : deadline.slice(0, 4) === p.startDate.slice(0, 4) ? deadline.slice(5) : deadline,
      missingCutoff: p.missingAtMs ? dateLabel(p.missingAtMs) : '未设置',
      current, planned });
  }
  return groups.filter(group => group.rows.length);
}
async function upload(file, periodId, fieldId = '', kind = 'attachment', formKey) {
  const prepared = await call('prepareUpload', { periodId, name: file.name, size: file.size, fieldId, kind, ...(formKey ? { formKey } : {}) });
  const fileID = await uploads.upload(prepared.cloudPath, file.path);
  const result = await call('finishUpload', { fileId: prepared.id, fileID });
  return fileView(result.file);
}
const fsCall = (method, params) => new Promise((resolve, reject) => wx.getFileSystemManager()[method]({ ...params, success: resolve, fail: reject }));
async function download(fileId, versionId) {
  const result = await call('download', { fileId, versionId: versionId || '' });
  try {
    const response = await wx.downloadFile({ url: result.url });
    if (response.statusCode !== 200) throw new Error('文件下载失败');
    localCache.remember(response.tempFilePath);
    return { filePath: response.tempFilePath, fileName: result.file.name, ext: result.file.ext };
  } catch (_) { /* Cloud-function transfer also works when downloadFile domains have not been configured. */ }
  const filePath = wx.env.USER_DATA_PATH + '/weekly-' + fileId + '.' + result.file.ext;
  return localCache.withFile(filePath, async () => {
    let offset = 0;
    await fsCall('writeFile', { filePath, data: '' });
    try {
      while (offset < result.file.size) {
        const chunk = await call('downloadChunk', { fileId, versionId: versionId || '', offset });
        const bytes = wx.base64ToArrayBuffer(chunk.data);
        if (chunk.total !== result.file.size || !Number.isSafeInteger(chunk.nextOffset) || chunk.nextOffset <= offset || chunk.nextOffset > result.file.size ||
          bytes.byteLength !== chunk.nextOffset - offset || chunk.complete !== (chunk.nextOffset === result.file.size)) throw new Error('文件下载校验失败，请重试。');
        await fsCall('appendFile', { filePath, data: bytes });
        offset = chunk.nextOffset;
      }
      return { filePath, fileName: result.file.name, ext: result.file.ext };
    } catch (error) {
      try { await fsCall('unlink', { filePath }); } catch (_) {}
      throw error;
    }
  });
}
async function exportWord(period, owner, selected) {
  const { version, schema } = await call('getVersion', { versionId: selected.id });
  if (!schema && version.files.length === 1 && ['doc', 'docx'].includes(version.files[0].ext))
    return download(version.files[0].id, selected.id);
  const data = await require('../utils/weekly-word')({ period, owner, version, schema, dateLabel: dateLabel(version.submittedMs || selected.submittedMs),
    async loadImage(file) {
      const { filePath } = await download(file.id, selected.id);
      const [bytes, dimensions] = await Promise.all([fsCall('readFile', { filePath }), wx.getImageInfo({ src: filePath })]);
      return { data: bytes.data, width: dimensions.width, height: dimensions.height };
    } });
  const filePath = wx.env.USER_DATA_PATH + '/周报-' + period.startDate + '-' + selected.id + '.docx';
  return localCache.withFile(filePath, async () => {
    await fsCall('writeFile', { filePath, data });
    return { filePath, ext: 'docx' };
  });
}
async function exportStats(periodId) {
  const result = await call('exportStats', { periodId });
  const filePath = wx.env.USER_DATA_PATH + '/weekly-statistics.csv';
  return localCache.withFile(filePath, async () => {
    await fsCall('writeFile', { filePath, data: result.csv, encoding: 'utf8' });
    return { filePath, fileName: result.name };
  });
}
module.exports = { call, subscribe: listener => cache.subscribe('weekly', listener), peek, nextBoundary, upload, download, exportWord, exportStats, newId, dateLabel, statusLabel, fileView, periodView, listEntry, listLayout };
