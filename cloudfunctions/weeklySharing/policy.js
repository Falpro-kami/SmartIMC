const DAY = 86400000;
const NEVER = Number.MAX_SAFE_INTEGER;
const REVIEWER_ID = 'user_1db996e0b87233a509a73b4bd6434874';
const active = member => !!member && member.teamId === 'IMC' && member.status === 'active';
const leader = member => active(member) && (member.roles || []).includes('leader');
const reviewer = member => active(member) && (member.roles || []).includes('academic_admin');
const manager = member => reviewer(member) && (member._id || member.id) === REVIEWER_ID;
function reject(code, message) { const error = new Error(message); error.businessCode = code; throw error; }
function week(value) {
  if (typeof value !== 'string' || !/^20\d{2}-\d{2}-\d{2}$/.test(value)) reject('INVALID_INPUT', '请选择值班周的周一。');
  const startMs = Date.parse(value + 'T00:00:00+08:00');
  if (!Number.isFinite(startMs) || new Date(startMs + 8 * 3600000).toISOString().slice(0, 10) !== value || new Date(startMs + 8 * 3600000).getUTCDay() !== 1) reject('INVALID_INPUT', '值班周必须从周一开始。');
  return { startMs, midweekMs: startMs + 3 * DAY, endMs: startMs + 7 * DAY };
}
const approved = task => !!task.submission && task.submission.state === 'approved';
const assignedIds = task => Array.isArray(task.assigneeIds) ? task.assigneeIds : task.assigneeId ? [task.assigneeId] : [];
const assignedNames = task => Array.isArray(task.assigneeNames) ? task.assigneeNames : [task.assigneeName || '-'];
function weekWindow(now) {
  const local = new Date(now + 8 * 3600000);
  const startMs = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - ((local.getUTCDay() + 6) % 7) * DAY - 8 * 3600000;
  return { startMs, nextStartMs: startMs + 7 * DAY };
}
const canViewSchedule = (task, id, member, now) => {
  if (!active(member) || task.kind === 'free') return false;
  const window = weekWindow(now);
  return leader(member) || manager(member) || task.startMs === window.startMs || task.startMs === window.nextStartMs ||
    assignedIds(task).includes(id) && (reviewer(member) || task.startMs < window.startMs);
};
function scheduleSummary(task, now) {
  const { startMs } = weekWindow(now);
  return { id: task._id, weekStart: task.weekStart, endDate: new Date(task.endMs - 1 + 8 * 3600000).toISOString().slice(0, 10),
    assigneeName: assignedNames(task).join('、'), period: task.startMs < startMs ? 'history' : task.startMs === startMs ? 'current' : 'next' };
}
const pendingChange = task => task.changeRequest?.state === 'pending';
const needsUpdate = task => !pendingChange(task) && (!task.submission || task.submission.state === 'rejected');
const status = (task, now) => approved(task) ? 'completed' : now >= task.endMs ? 'incomplete' : 'pending';
const canRead = (task, id, member) => active(member) && !!task.submission && (approved(task) || task.submission.ownerId === id || reviewer(member));
const canRequestChange = (task, id, member) => active(member) && !task.archived && !!task.submission &&
  (task.kind === 'free' ? task.authorId === id : assignedIds(task).includes(id)) && !pendingChange(task);
const canReadChange = (task, id, member) => active(member) && !!task.changeRequest &&
  (task.changeRequest.ownerId === id || reviewer(member));
function canUpload(task, id, member, now) {
  if (!active(member) || task.archived || pendingChange(task) || now < task.startMs) return false;
  if (task.kind === 'free') return task.authorId === id && needsUpdate(task);
  if (task.submission) return task.submission.state === 'rejected' && task.submission.ownerId === id;
  return now < task.endMs || assignedIds(task).includes(id);
}
function nextReminder(task, now) {
  if (task.kind === 'free' || task.archived || approved(task) || task.endNotified) return NEVER;
  if (now >= task.endMs) return task.endMs;
  if (needsUpdate(task)) {
    if (!task.midweekNotified && now >= task.midweekMs) return task.midweekMs;
    if (!task.initialNotified) return task.reminderMs;
    if (!task.midweekNotified) return task.midweekMs;
  }
  return task.endMs;
}
const fileView = file => ({ id: file.id || file._id, name: file.name, size: file.size, ext: file.ext });
function submissionView(submission) {
  return { ownerId: submission.ownerId, title: submission.title, note: submission.note,
    files: submission.files.map(fileView), version: submission.version, state: submission.state,
    cover: submission.cover ? fileView(submission.cover) : null, submittedMs: submission.submittedMs,
    reviewedMs: submission.reviewedMs || 0, reviewComment: submission.reviewComment || '' };
}
function present(task, id, member, now, detail = false) {
  const readable = canRead(task, id, member), scheduleVisible = canViewSchedule(task, id, member, now);
  return { id: task._id, kind: task.kind || 'duty', canViewSchedule: scheduleVisible,
    ...(scheduleVisible ? { weekStart: task.weekStart, endDate: new Date(task.endMs - 1 + 8 * 3600000).toISOString().slice(0, 10),
    assigneeId: task.assigneeId || '', assigneeName: assignedNames(task).join('、'), assigneeIds: assignedIds(task), assigneeNames: assignedNames(task),
    unboundNames: task.unboundNames || [], reminderMs: task.reminderMs } : {}), revision: task.revision,
    status: status(task, now), reviewState: task.submission ? task.submission.state : 'none', archived: task.archived === true,
    archivedMs: task.archivedMs || 0,
    canRead: readable, canUpload: canUpload(task, id, member, now), canEdit: task.kind !== 'free' && manager(member) && !task.archived && !task.submission,
    canArchive: manager(member) && !task.archived && now >= task.endMs && needsUpdate(task),
    canRestore: manager(member) && task.archived === true,
    canReview: reviewer(member) && task.submission?.state === 'pending' && !pendingChange(task),
    canRequestChange: canRequestChange(task, id, member),
    canReviewChange: reviewer(member) && pendingChange(task),
    changePending: pendingChange(task) && (assignedIds(task).includes(id) || canReadChange(task, id, member)),
    ...(detail && readable ? { submission: submissionView(task.submission) } : {}),
    ...(detail && canReadChange(task, id, member) && task.changeRequest.state !== 'approved'
      ? { changeRequest: submissionView(task.changeRequest), ownChange: task.changeRequest.ownerId === id } : {}) };
}
module.exports = { DAY, NEVER, REVIEWER_ID, active, leader, reviewer, manager, reject, week, weekWindow, canViewSchedule, scheduleSummary, assignedIds, assignedNames, approved, needsUpdate, status, canRead, canUpload, pendingChange, canRequestChange, canReadChange, nextReminder, fileView, present };
