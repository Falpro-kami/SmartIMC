const weeklyTitle = require('./weekly-title');
const policy = require('./sharing-policy');
const stages = ['等待核验', '已核验', '已制单', '已签字', '已提交财务处', '已到账'];
const financeDecisions = ['desk_progress', 'verify', 'request_materials', 'advance', 'report_week'];
module.exports = async function workflowApprovals(db, access, id, { source, scope, offset = 0 }) {
  if (!['pending', 'mine', 'done'].includes(scope) || !Number.isSafeInteger(offset) || offset < 0)
    return { ok: false, code: 'INVALID_INPUT', message: '列表参数无效。' };
  const mine = scope === 'mine', done = scope === 'done';
  const allowed = member => policy.active(member) && (mine ||
    (source === 'finance' && member.roles?.includes('finance_admin')) ||
    (source === 'challenge' && policy.reviewer(member)));
  const forbidden = { ok: false, code: 'FORBIDDEN', message: '当前身份无法读取这些流程。' };
  if (!allowed(await access.readMember(db, id))) return forbidden;
  const filter = { teamId: access.TEAM_ID };
  let table, order = 'createdMs';
  if (source === 'finance') {
    table = done ? 'financeAudit' : 'financeClaims';
    if (done) Object.assign(filter, { actorId: id, action: db.command.in(financeDecisions) });
    else if (mine) filter.ownerId = id;
    else filter.ownerId = db.command.neq(id);
  } else if (source === 'weekly') {
    table = 'weeklyReports';
    Object.assign(filter, { ownerId: id, status: 'submitted' });
    order = 'submittedMs';
  } else if (scope === 'pending') {
    table = 'challengeEvents';
    filter.endMs = db.command.lte(Date.now());
    order = 'endMs';
  } else {
    table = 'challengeAudit';
    Object.assign(filter, { actorId: id, action: done ? 'results.publish' : db.command.in(['team.register', 'work.submit']) });
  }
  const fields = { _id: true, createdMs: true, submittedMs: true, endMs: true, status: true, stage: true, reviewState: true,
    category: true, ownerName: true, periodId: true, claimId: true, eventId: true, action: true, name: true, workCount: true, 'results.revision': true, 'results.publishedMs': true };
  const { data } = await db.collection(table).where(filter).field(fields).orderBy(order, 'desc').orderBy('_id', 'desc').skip(offset).limit(51).get();
  const page = data.slice(0, 50);
  async function related(name, ids, columns) {
    const unique = [...new Set(ids)];
    const records = [];
    for (let i = 0; i < unique.length; i += 20) {
      const result = await db.collection(name).where({ teamId: access.TEAM_ID, _id: db.command.in(unique.slice(i, i + 20)) }).field(columns).limit(20).get();
      records.push(...result.data);
    }
    return new Map(records.map(row => [row._id, row]));
  }
  const requests = [];
  if (source === 'finance') {
    const claims = done ? await related('financeClaims', page.map(row => row.claimId), { _id: true, ownerName: true, category: true }) : null;
    for (const row of page) {
      const claim = done ? claims.get(row.claimId) : row;
      if (!claim) continue;
      const status = done ? (row.action === 'request_materials' ? '已退回补件' : stages[row.stage] || '已处理') :
        stages.includes(claim.status) ? claim.status : claim.reviewState === 'needs' ? '待补件' : stages[claim.stage] || stages[0];
      if (scope === 'pending' && ['已到账', '待补件'].includes(status)) continue;
      requests.push({ id: row._id, financeClaimId: claim._id, title: [claim.ownerName, claim.category || '报销申请'].filter(Boolean).join(' · '),
        type: '财务报销', statusLabel: status, statusTone: done || status === '已到账' ? 'success' : 'pending', createdMs: row.createdMs });
    }
  } else if (source === 'weekly') {
    const periods = await related('weeklyPeriods', page.map(row => row.periodId), { _id: true, title: true, startDate: true, status: true });
    for (const row of page) {
      const period = periods.get(row.periodId);
      if (period && period.status !== 'deleted') requests.push({ id: row._id, periodId: period._id, title: weeklyTitle(period.startDate, period.title), type: '周报提交', statusLabel: '已提交', statusTone: 'success', createdMs: row.submittedMs });
    }
  } else {
    const pending = scope === 'pending';
    const events = pending ? null : await related('challengeEvents', page.map(row => row.eventId), { _id: true, name: true });
    for (const row of page) {
      const event = pending ? row : events.get(row.eventId);
      if (!event || pending && (!event.workCount || event.results)) continue;
      const signUp = row.action === 'team.register';
      requests.push({ id: row._id, eventId: event._id, title: event.name, type: signUp ? 'AI 挑战赛报名' : 'AI 挑战赛作品',
        statusLabel: pending ? '待公布成绩' : done ? '成绩已公布' : signUp ? '已报名' : '已提交', statusTone: pending ? 'pending' : 'success', createdMs: row[order] });
    }
  }
  if (!allowed(await access.readMember(db, id))) return forbidden;
  return { ok: true, requests, nextOffset: offset + page.length, hasMore: data.length > 50 };
};
