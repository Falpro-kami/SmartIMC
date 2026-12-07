const weeklyTitle = require('./weekly-title');
const { createHash } = require('node:crypto');
const sync = require('./sync');
const HOUR = 3600000;
const BATCH = 12;
const hash = text => createHash('sha256').update(text).digest('hex').slice(0, 32);
const doc = result => Array.isArray(result.data) ? result.data[0] : result.data;
const dateLabel = ms => new Date(ms + 8 * HOUR).toISOString().slice(0, 16).replace('T', ' ');

function phase(period, now) {
  if (period?.teamId !== 'IMC' || period.status !== 'open' || period.supersededBy ||
      Date.parse(period.startDate + 'T00:00:00+08:00') > now) return null;
  const late = period.deadlineMs, missing = period.missingAtMs;
  if (missing && now >= missing && now < missing + 24 * HOUR) {
    return { key: 'missing:' + missing, title: '周报缺交提醒', text: '本期已记为缺交。仍可从原周报入口补交，补交后保留缺交记录。' };
  }
  if (missing && now >= Math.max(late, missing - HOUR) && now < missing) {
    return { key: 'last:' + missing, title: '周报即将计为缺交', text: '本期已进入晚交时段。请在 ' + dateLabel(missing) + ' 前提交，届时仍未提交将记为缺交。' };
  }
  if (now >= late - 2 * HOUR && now < late) {
    // The initial publication already notifies members when a period opens inside this window.
    if (period.publishedMs >= late - 2 * HOUR) return null;
    return { key: 'due:' + late, title: '周报提交时间提醒', text: '请在 ' + dateLabel(late) + ' 前提交本期周报。' };
  }
  return null;
}

module.exports = function reminders(db, access, clock = Date.now) {
  // Persist the cursor together with each message. Overlapping timers, retries and a
  // function timeout can resume without losing a batch or notifying it twice.
  async function sendBatch(id, expected) {
    const result = await db.runTransaction(async tx => {
      const ref = tx.collection('weeklyPeriods').doc(id);
      const p = doc(await ref.get());
      const now = clock(), stage = phase(p, now);
      if (!stage || stage.key !== expected || p.autoReminderDone === expected) return { done: true, sent: 0 };
      const key = 'weekly:auto:' + id + ':' + stage.key;
      const progress = tx.collection('weeklyAudit').doc('wa_' + hash(key));
      const saved = doc(await progress.get());
      const ids = (saved?.done ? [] : p.roster.filter(person => !person.exempt && person.id > (saved?.cursor || ''))
        .map(person => person.id).sort()).slice(0, BATCH + 1);
      const batch = ids.slice(0, BATCH);
      const checked = await Promise.all(batch.map(async memberId => {
        const [member, report] = await Promise.all([tx.collection('teamMembers').doc(memberId).get(),
          tx.collection('weeklyReports').doc('wr_' + hash(id + ':' + memberId)).get()]);
        return access.allowed(doc(member), 'weekly.submit.own') && !doc(member)?.roles?.includes('leader') && doc(report)?.status !== 'submitted' ? memberId : null;
      }));
      const recipients = checked.filter(Boolean);
      if (recipients.length) {
        const messageId = 'msg_' + hash(key + ':' + (saved?.cursor || ''));
        await require('./message-event').write(tx, messageId, {
          teamId: 'IMC', kind: 'weekly', subjectId: id, recipientKey: recipients, title: stage.title,
          body: weeklyTitle(p.startDate, p.title) + '\n' + stage.text, createdMs: now, state: 'open', readBy: []
        });
        await sync.bump(tx, ['messages']);
      }
      const done = ids.length <= BATCH;
      if (!saved?.done) await progress.set({ data: { teamId: 'IMC', action: 'period.autoRemind', subjectId: id, phase: expected,
        createdMs: saved?.createdMs || now, updatedMs: now, done, cursor: batch.at(-1) || '', sent: (saved?.sent || 0) + recipients.length } });
      if (done) await ref.update({ data: { autoReminderDone: expected } });
      return { done, sent: recipients.length };
    });
    return result.result || result;
  }

  return async function run() {
    const now = clock(), candidates = new Map(), cmd = db.command;
    // Only inspect periods near one of the configured times, including a limited
    // catch-up window for the final notification if the timer was interrupted.
    for (const [field, from, to] of [['deadlineMs', now, now + 2 * HOUR], ['missingAtMs', now - 24 * HOUR, now + HOUR]]) {
      let after = '';
      for (;;) {
        const { data } = await db.collection('weeklyPeriods').where(cmd.and([
          { teamId: 'IMC', status: 'open', [field]: cmd.gte(from), ...(after ? { _id: cmd.gt(after) } : {}) },
          { [field]: cmd.lte(to) }
        ])).orderBy('_id', 'asc').field({ _id: true, teamId: true, status: true, startDate: true, deadlineMs: true,
          missingAtMs: true, publishedMs: true, supersededBy: true, autoReminderDone: true }).limit(100).get();
        for (const p of data) {
          const stage = phase(p, now);
          if (stage && p.autoReminderDone !== stage.key) candidates.set(p._id, stage.key);
        }
        if (data.length < 100) break;
        after = data.at(-1)._id;
      }
    }
    let sent = 0;
    for (const [id, stage] of candidates) {
      let result;
      do {
        result = await sendBatch(id, stage);
        sent += result.sent;
      } while (!result.done);
    }
    return sent;
  };
};
