const config = require('../config/cloud');
const cache = require('./session-cache');
const { cloudError } = require('./sharing-errors');
const uploads = require('./uploads');
const access = require('./access');
async function call(action, data = {}) {
  if (!getApp().globalData.cloudReady) throw Object.assign(new Error('云开发尚未准备好，请稍后重试。'), { code: 'SHARING_UNAVAILABLE' });
  let response;
  try { response = await wx.cloud.callFunction({ name: config.sharingFunction, data: { ...data, action, imagePreview: 'native' }, config: { timeout: 60000 } }); }
  catch (cause) { const error = cloudError(cause); console.error('Weekly sharing call failed', action, error.code, error.sourceCode); throw error; }
  const result = response?.result;
  if (!result || !result.ok) { const error = new Error(result && result.message || '每周分享服务暂时不可用。'); error.code = result?.code || 'SHARING_FAILED'; throw error; }
  if (['saveTask', 'setArchived', 'submit', 'submitChange', 'review', 'reviewChange', 'importRoster'].includes(action)) cache.publish(['home', 'weekly', 'approvals', 'messages']);
  return result;
}
const newId = () => {
  const bytes = new Uint8Array(16);
  // request IDs are only for deduplicating retries; authorization always comes from the server.
  for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
};
function dateLabel(ms) { return new Date(ms + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' '); }
function monday(value) {
  const day = value ? new Date(value + 'T00:00:00+08:00').getTime() : Date.now();
  const local = new Date(day + 8 * 3600000), offset = (local.getUTCDay() + 6) % 7;
  return new Date(local.getTime() - offset * 86400000).toISOString().slice(0, 10);
}
const monthKey = (now = Date.now()) => new Date(now + 8 * 3600000).toISOString().slice(0, 7);
function shiftMonth(month, step) {
  const [year, number] = month.split('-').map(Number);
  const next = new Date(Date.UTC(year, number - 1 + step, 1)).toISOString().slice(0, 7);
  return /^20\d{2}-/.test(next) ? next : month;
}
function calendar(month, tasks, selectedWeek = '', now = Date.now()) {
  const firstDate = month + '-01', firstMonday = Date.parse(monday(firstDate) + 'T00:00:00+08:00');
  const today = new Date(now + 8 * 3600000).toISOString().slice(0, 10), current = monday(today);
  const weeks = new Map(tasks.map(task => [task.weekStart, task]));
  const days = Array.from({ length: 42 }, (_, index) => {
    const date = new Date(firstMonday + index * 86400000 + 8 * 3600000).toISOString().slice(0, 10);
    const weekStart = monday(date), task = weeks.get(weekStart), active = weekStart === (selectedWeek || current);
    return { date, day: Number(date.slice(8)), weekStart, hasTask: !!task, showDot: !!task && index % 7 === 0,
      classes: [date.slice(0, 7) !== month ? 'outside-month' : '', date === today ? 'is-today' : '', active ? 'in-week' : '',
        active && index % 7 === 0 ? 'range-start' : '', active && index % 7 === 6 ? 'range-end' : ''].filter(Boolean).join(' '),
      dotClass: task && task.status || '' };
  });
  return { label: month.slice(0, 4) + ' 年 ' + Number(month.slice(5)) + ' 月', days, isCurrentMonth: month === monthKey(now) };
}
const archives = ['rar', '7z', 'zip'];
const images = ['jpg', 'jpeg', 'png', 'gif', 'webp'];
const documents = ['pdf', 'doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx'];
const attachmentExtensions = documents.concat(archives, images);
function fileView(file) {
  const candidates = [file.ext, /[.]([a-z0-9]+)$/i.exec(String(file.name || '').trim())?.[1]]
    .map(value => String(value || '').trim().replace(/^[.]/, '').toLowerCase()).filter(Boolean);
  const ext = candidates.find(value => attachmentExtensions.includes(value)) || candidates[0] || '';
  return { ...file, ext, isImage: images.includes(ext), isArchive: archives.includes(ext),
    sizeLabel: file.size < 1024 * 1024 ? Math.ceil(file.size / 1024) + ' KB' : (file.size / 1024 / 1024).toFixed(1) + ' MB' };
}
const submissionView = submission => ({ ...submission, cover: submission.cover ? fileView(submission.cover) : null, files: submission.files.map(fileView),
  submittedLabel: dateLabel(submission.submittedMs), reviewedLabel: submission.reviewedMs ? dateLabel(submission.reviewedMs) : '' });
const taskView = task => ({ ...task,
  periodLabel: { current: '本周值班', next: '下周值班', history: '历史值班' }[task.period],
  current: !!task.weekStart && task.weekStart <= new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10) && task.endDate >= new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10),
  monthLabel: task.weekStart ? Number(task.weekStart.slice(5, 7)) + '月' : '', dayLabel: task.weekStart ? task.weekStart.slice(8) : '',
  rangeLabel: task.weekStart && task.endDate ? (task.weekStart.slice(0, 4) !== new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 4) ? task.weekStart.slice(0, 4) + ' · ' : '') + task.weekStart.slice(5).replace('-', '.') + ' — ' + task.endDate.slice(5).replace('-', '.') : '',
  statusLabel: { pending: '待完成', completed: '已完成', incomplete: '未完成' }[task.status],
  reviewLabel: { none: '待上传', pending: '待审批', approved: '已通过', rejected: '需修改' }[task.reviewState],
  reminderLabel: task.reminderMs ? dateLabel(task.reminderMs) : '',
  archivedLabel: task.archivedMs ? dateLabel(task.archivedMs) : '',
  ...(task.submission ? { submission: submissionView(task.submission) } : {}),
  ...(task.changeRequest ? { changeRequest: submissionView(task.changeRequest) } : {}) });
function sortTasks(tasks) {
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const group = task => task.current ? 0 : task.weekStart > today ? 1 : 2;
  return tasks.slice().sort((a, b) => group(a) - group(b) || (group(a) === 1 ? a.weekStart.localeCompare(b.weekStart) : b.id.localeCompare(a.id)));
}
async function upload(file, taskId, kind = 'document', forChange = false) {
  const prepared = await call('prepareUpload', { taskId, name: file.name, size: file.size, kind, forChange });
  const fileID = await uploads.upload(prepared.cloudPath, file.path);
  const result = await call('finishUpload', { fileId: prepared.id, fileID });
  return fileView(result.file);
}
const fsCall = (method, data) => new Promise((resolve, reject) => wx.getFileSystemManager()[method]({ ...data, success: resolve, fail: reject }));
async function chooseCover(maxBytes) {
  const [file] = await uploads.chooseImages({ sizeType: [maxBytes ? 'compressed' : 'original'] });
  if (!file) throw Object.assign(new Error('未选择封面。'), { errMsg: 'cancel' });
  let { path } = file;
  const info = await wx.getImageInfo({ src: path });
  const ext = info.type === 'png' ? 'png' : ['jpg', 'jpeg'].includes(info.type) ? 'jpg' : '';
  if (!ext) throw new Error('请选择 JPG 或 PNG 封面。');
  if (maxBytes && ext === 'jpg') {
    try { const compressed = await wx.compressImage({ src: path, quality: 65 }); path = compressed.tempFilePath; } catch (_) {}
  }
  const result = await fsCall('stat', { path });
  if (maxBytes && result.stats.size > maxBytes) throw new Error('封面大小不超过2MB，请选择更小的图片。');
  return { path, size: result.stats.size, name: 'cover.' + ext };
}
function download(taskId, file, onProgress, filePath) {
  const path = filePath || wx.env.USER_DATA_PATH + '/sharing-' + newId() + '.' + (fileView(file).ext || 'bin');
  return downloadChunks(path, file.size, offset => call('downloadChunk', { taskId, fileId: file.id, offset }), onProgress);
}
async function downloadChunks(filePath, size, readChunk, progress) {
  let offset = 0, sha1;
  try {
    while (offset < size) {
      const result = await readChunk(offset);
      const next = result.nextOffset, length = next - offset;
      if (result.total !== size || !Number.isSafeInteger(next) || length <= 0 || next > size ||
          typeof result.data !== 'string' || result.data.length !== 4 * Math.ceil(length / 3) ||
          result.complete !== (next === size)) throw new Error('文件传输不完整，请重新下载。');
      // Decode each separately padded chunk using the native filesystem on this device.
      await fsCall(offset ? 'appendFile' : 'writeFile', { filePath, data: result.data, encoding: 'base64' });
      offset = next; sha1 = result.sha1;
      if (progress) progress(Math.floor(offset * 100 / size));
    }
    const local = await fsCall('getFileInfo', { filePath, digestAlgorithm: 'sha1' });
    if (local.size !== size || (sha1 && local.digest !== sha1)) throw new Error('下载的文件与云端原件不一致，请重试。');
    return filePath;
  } catch (error) { await removeLocal(filePath); throw error; }
}
async function removeLocal(filePath) { try { await fsCall('unlink', { filePath }); } catch (_) {} }
module.exports = { call, newId, dateLabel, monday, monthKey, shiftMonth, calendar, attachmentExtensions, fileView, taskView, sortTasks, chooseCover, upload, download, downloadChunks, removeLocal,
  identityScope: access.identityScope, subscribe: listener => cache.subscribe('weekly', listener), subscribeMembers: listener => cache.subscribe('members', listener) };
