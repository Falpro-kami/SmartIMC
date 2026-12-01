const policy = require('./sharing-policy');
module.exports = async function sharingHome(db, access, id, clock = Date.now) {
  const actor = await access.readMember(db, id);
  if (!policy.active(actor)) return [];
  const now = clock(), rows = [];
  const filter = { teamId: 'IMC', archived: db.command.neq(true), reviewState: db.command.neq('approved'), startMs: db.command.lte(now) };
  const duties = policy.manager(actor) ? filter : policy.reviewer(actor)
    ? db.command.and([filter, db.command.or([{ assigneeIds: id }, { reviewState: 'pending' }])])
    : { ...filter, assigneeIds: id };
  const query = policy.reviewer(actor) ? db.command.or([duties, { teamId: 'IMC', kind: 'free', reviewState: 'pending', archived: db.command.neq(true) }, { teamId: 'IMC', archived: db.command.neq(true), 'changeRequest.state': 'pending' }]) : duties;
  for (let offset = 0; ; offset += 100) {
    const result = await db.collection('sharingTasks').where(query).orderBy('weekStart', 'desc').orderBy('_id', 'desc').skip(offset).limit(100).get();
    rows.push(...result.data);
    if (result.data.length < 100) break;
  }
  const member = await access.readMember(db, id);
  if (!policy.active(member)) return [];
  return rows.flatMap(row => {
    if (row.archived) return [];
    if (row.kind === 'free') {
      const pending = row.changeRequest?.state === 'pending' ? row.changeRequest : row.submission;
      if (!policy.reviewer(member) || pending?.state !== 'pending') return [];
      return [{ id: row._id, sharingTaskId: row._id, title: pending.title, type: '分享审批',
        statusLabel: '待审批', createdMs: pending.submittedMs }];
    }
    if (policy.reviewer(member) && row.changeRequest?.state === 'pending') {
      return [{ id: row._id, sharingTaskId: row._id, title: row.weekStart + ' 每周分享修改', type: '分享审批',
        statusLabel: '待审批', createdMs: row.changeRequest.submittedMs }];
    }
    if (row.reviewState === 'approved') return [];
    const reviewing = policy.reviewer(member) && row.reviewState === 'pending';
    if (!reviewing && !policy.assignedIds(row).includes(id) && !(policy.manager(member) && row.endMs <= now)) return [];
    return [{ id: row._id, sharingTaskId: row._id, title: row.weekStart + ' 每周分享', type: reviewing ? '分享审批' : '分享值班',
      statusLabel: row.reviewState === 'pending' ? '待审批' : policy.status(row, now) === 'incomplete' ? '未完成' : '待完成', createdMs: row.startMs }];
  });
};
