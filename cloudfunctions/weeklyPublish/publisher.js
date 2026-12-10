const weeklyTitle = require('./weekly-title');
const { createHash } = require('node:crypto');
const sync = require('./sync');
const key = (prefix, value) => prefix + createHash('sha256').update(value).digest('hex').slice(0, 32);
const doc = result => Array.isArray(result.data) ? result.data[0] : result.data;
const WEEK = 7 * 86400000;

function nextWeeklyPeriod(p, now) {
  const shift = (Math.floor((now - p.publishAtMs) / WEEK) + 1) * WEEK;
  const moveDate = date => new Date(Date.parse(date + 'T00:00:00Z') + shift).toISOString().slice(0, 10);
  const startDate = moveDate(p.startDate), endDate = moveDate(p.endDate);
  const id = key('wp_', 'repeat:' + p._id + ':' + (p.publishAtMs + shift));
  return { id, data: {
    teamId: p.teamId, title: weeklyTitle(startDate),
    startDate, endDate, publishAtMs: p.publishAtMs + shift, deadlineMs: p.deadlineMs + shift,
    missingAtMs: p.missingAtMs ? p.missingAtMs + shift : 0,
    repeatWeekly: true, status: 'scheduled', publishError: '', publishedMs: 0,
    roster: p.roster, schema: p.schema || null, templateName: p.templateName || '', templateId: p.templateId || '',
    allowLateSubmit: p.allowLateSubmit, allowLateEdit: p.allowLateEdit,
    edition: 1, rootPeriodId: id, previousPeriodId: '', hasActivity: false, schemaRevision: 1,
    revision: 1, createdMs: now, updatedMs: now, updatedBy: p.updatedBy
  } };
}
module.exports = function publisher(db, access, clock = Date.now) {
  return async function publishDue() {
    const now = clock(), rows = [];
    for (let offset = 0; ; offset += 100) {
      const batch = (await db.collection('weeklyPeriods').where({ teamId: 'IMC', status: 'scheduled', publishAtMs: db.command.lte(now) })
        .orderBy('publishAtMs', 'asc').orderBy('_id', 'asc').skip(offset).limit(100).get()).data;
      rows.push(...batch); if (batch.length < 100) break;
    }
    let published = 0, blocked = 0;
    for (const candidate of rows) {
      const value = await db.runTransaction(async tx => {
        const ref = tx.collection('weeklyPeriods').doc(candidate._id), p = doc(await ref.get());
        if (!p || p.teamId !== 'IMC' || p.status !== 'scheduled' || p.publishAtMs > now || p.publishRetryAt > now) return 'skipped';
        const actor = doc(await tx.collection('teamMembers').doc(p.updatedBy).get());
        if (!access.allowed(actor, 'weekly.manage')) {
          await ref.update({ data: { publishError: '发布人已失去周报管理权限', publishRetryAt: now + 3600000 } });
          return 'blocked';
        }
        const messageId = key('msg_', 'weekly:' + p._id + ':scheduled-publish');
        const existingMessage = doc(await tx.collection('teamMessages').doc(messageId).get());
        const recipients = [];
        for (const person of p.roster.filter(r => !r.exempt)) {
          const member = doc(await tx.collection('teamMembers').doc(person.id).get());
          if (member?.roles?.includes('leader')) person.exempt = '领导免交';
          else if (access.allowed(member, 'weekly.submit.own')) recipients.push(person.id);
          else person.exempt = '成员已离组或停用';
        }
        if (!existingMessage && recipients.length) await require('./message-event').write(tx, messageId, {
          teamId: 'IMC', kind: 'weekly', recipientKey: recipients, subjectId: p._id, title: '周报待提交', body: weeklyTitle(p.startDate, p.title),
          createdMs: now, state: 'open', readBy: []
        });
        if (p.repeatWeekly === true) {
          const next = nextWeeklyPeriod(p, now);
          await tx.collection('weeklyPeriods').doc(next.id).set({ data: next.data });
        }
        await ref.update({ data: { status: 'open', roster:p.roster, title: weeklyTitle(p.startDate, p.title), repeatWeekly: false, publishedMs: now, publishError: '', updatedMs: now, revision: p.revision + 1 } });
        await tx.collection('weeklyAudit').doc(key('wa_', 'scheduled-publish:' + p._id)).set({ data: {
          teamId: 'IMC', actorId: p.updatedBy, action: 'period.scheduledPublish', subjectId: p._id, createdMs: now, scheduledMs: p.publishAtMs
        } });
        await sync.bump(tx, ['home', 'weekly', 'messages']);
        return 'published';
      });
      const outcome = value && value.result || value;
      if (outcome === 'published') published++; else if (outcome === 'blocked') blocked++;
    }
    return { ok: true, published, blocked };
  };
};
