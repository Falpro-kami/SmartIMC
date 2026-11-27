const p = require('./challenge-policy');
const { reject } = p;
const version = value => Number.isSafeInteger(value) && value >= 0;
const token = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
const text = value => typeof value === 'string' ? value.trim() : '';
module.exports = function registration({ db, clock, read, actor, event, get, settings, notify, resolveNotice, audit }) {
  async function context(tx, id, data, operation) {
    const member = await actor(id, tx, operation === 'registrationReview');
    if (operation === 'cancellationReview' && !p.cancellationReviewer(member)) reject('FORBIDDEN', '仅学术管理员可以审批取消报名。');
    if (!p.teamId(data.groupId) || !version(data.revision)) reject('INVALID_INPUT', '请选择报名组并刷新状态。');
    const row = await event(tx, data.eventId), team = await read(tx, 'challengeTeams', data.groupId);
    if (!team || team.teamId !== 'IMC' || team.eventId !== row._id) reject('NOT_FOUND', '报名组不存在。');
    if (operation === 'request' && team.leaderId !== id) reject('FORBIDDEN', '仅组长可以取消报名。');
    return { row, team };
  }
  async function changed(tx, row) {
    await tx.collection('challengeEvents').doc(row._id).update({ data: { registrationRevision: (row.registrationRevision || 0) + 1 } });
  }
  async function cancel(tx, row, team, id, request) {
    const keys = team.participantIds.map(value => p.claimId(row._id, 'member', value)).concat(p.claimId(row._id, 'name', p.normalized(team.name)));
    for (const key of keys) {
      const claim = await read(tx, 'challengeClaims', key);
      if (claim?.groupId === team._id) await tx.collection('challengeClaims').doc(key).set({ data: { teamId: 'IMC', eventId: row._id, groupId: '' } });
    }
    await tx.collection('challengeTeams').doc(team._id).update({ data: { registrationState: 'cancelled', cancellation: db.command.set(request),
      revision: team.revision + 1, cancelledMs: clock(), cancelledBy: id, updatedMs: clock() } });
    await tx.collection('challengeEvents').doc(row._id).update({ data: { groupCount: Math.max(0, (row.groupCount || 0) - 1),
      workCount: Math.max(0, (row.workCount || 0) - (team.work ? 1 : 0)), registrationRevision: (row.registrationRevision || 0) + 1 } });
    await resolveNotice(tx, row._id, 'registration-review:' + team._id + ':' + (team.registrationVersion || 0));
    const config = await settings(tx);
    await notify(tx, row._id, 'cancelled:' + request.requestId, [...team.participantIds, p.GAO, config.teacherId], 'AI挑战赛报名已取消', row.name + '的本组报名已取消，请打开赛事查看。');
    await audit(tx, row._id, id, 'team.cancel', { groupId: team._id, reason: request.reason, requestId: request.requestId });
  }
  async function reviewRegistration(id, data) {
    const comment = text(data.comment);
    if (!['approved', 'rejected'].includes(data.decision) || comment.length > 500) reject('INVALID_INPUT', '请选择审核结果，意见不超过500字。');
    await db.runTransaction(async tx => {
      const { row, team } = await context(tx, id, data, 'registrationReview'), previous = team.registrationReview;
      if (previous?.revision === data.revision && previous.decision === data.decision && previous.comment === comment) return;
      if (row.results) reject('LOCKED', '成绩已公布，不能更改报名审核。');
      if (team.revision !== data.revision || p.registrationState(team) !== 'pending' || team.cancellation?.state === 'pending') reject('CONFLICT', '报名状态已更新，请刷新。');
      await tx.collection('challengeTeams').doc(team._id).update({ data: { registrationState: data.decision, revision: team.revision + 1,
        registrationReview: db.command.set({ revision: data.revision, decision: data.decision, comment, reviewedBy: id, reviewedMs: clock() }) } });
      await changed(tx, row);
      await resolveNotice(tx, row._id, 'registration-review:' + team._id + ':' + (team.registrationVersion || 0));
      await notify(tx, row._id, 'registration-decision:' + team._id + ':' + data.revision, team.participantIds,
        data.decision === 'approved' ? 'AI挑战赛报名审核通过' : 'AI挑战赛报名审核未通过', row.name + '的报名审核已处理，请打开赛事查看结果。');
      await audit(tx, row._id, id, 'team.review', { groupId: team._id, decision: data.decision, comment });
    });
    return get(id, data);
  }
  async function cancelRegistration(id, data) {
    const reason = text(data.reason);
    if (!reason || reason.length > 500 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(reason) || !token(data.requestId)) reject('INVALID_INPUT', '请填写1至500字取消理由。');
    await db.runTransaction(async tx => {
      const { row, team } = await context(tx, id, data, 'request'), previous = team.cancellation;
      if (previous?.requestId === data.requestId) {
        if (previous.reason !== reason) reject('CONFLICT', '同一取消请求不能更改理由。');
        return;
      }
      if (row.results) reject('LOCKED', '成绩已公布，不能取消报名。');
      if (p.cancelled(team) || team.revision !== data.revision || previous?.state === 'pending') reject('CONFLICT', '报名或取消申请已更新，请刷新。');
      const request = { state: 'pending', reason, requestId: data.requestId, requestedBy: id,
        requestedMs: clock(), reviewedBy: '', reviewedMs: 0, reviewComment: '' };
      await tx.collection('challengeTeams').doc(team._id).update({ data: { cancellation: db.command.set(request), revision: team.revision + 1, updatedMs: clock() } });
      await changed(tx, row);
      await notify(tx, row._id, 'cancel-review:' + data.requestId, 'role:academic_admin', 'AI挑战赛取消报名待审批', row.name + '有组长申请取消报名，请查看理由并审批。');
      await notify(tx, row._id, 'cancel-requested:' + data.requestId, team.participantIds, 'AI挑战赛取消申请已提交', row.name + '的取消报名申请已提交，等待学术管理员审批。');
      await audit(tx, row._id, id, 'team.cancel.request', { groupId: team._id, reason, requestId: data.requestId });
    });
    return get(id, data);
  }
  async function reviewCancellation(id, data) {
    const comment = text(data.comment);
    if (!['approved', 'rejected'].includes(data.decision) || !token(data.requestId) || comment.length > 500) reject('INVALID_INPUT', '取消审批参数不正确。');
    await db.runTransaction(async tx => {
      const { row, team } = await context(tx, id, data, 'cancellationReview'), request = team.cancellation;
      if (request?.requestId === data.requestId && request.state === data.decision && request.reviewedRevision === data.revision && request.reviewComment === comment) return;
      if (row.results) reject('LOCKED', '成绩已公布，不能更改报名。');
      if (team.revision !== data.revision || request?.state !== 'pending' || request.requestId !== data.requestId || p.cancelled(team)) reject('CONFLICT', '取消申请已更新，请刷新。');
      const result = { ...request, state: data.decision, reviewedBy: id, reviewedMs: clock(), reviewComment: comment, reviewedRevision: data.revision };
      if (data.decision === 'approved') await cancel(tx, row, team, id, result);
      else {
        await tx.collection('challengeTeams').doc(team._id).update({ data: { cancellation: db.command.set(result), revision: team.revision + 1, updatedMs: clock() } });
        await changed(tx, row);
        await notify(tx, row._id, 'cancel-rejected:' + request.requestId, team.participantIds, 'AI挑战赛取消申请未通过', row.name + '的取消申请未通过，原报名继续有效。');
      }
      await resolveNotice(tx, row._id, 'cancel-review:' + request.requestId);
      await audit(tx, row._id, id, 'team.cancel.review', { groupId: team._id, decision: data.decision, comment, requestId: request.requestId });
    });
    return get(id, data);
  }
  return { reviewRegistration, cancelRegistration, reviewCancellation };
};
