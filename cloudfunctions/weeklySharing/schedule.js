const { randomUUID } = require('node:crypto');
const HOUR = 3600000;
const NEVER = Number.MAX_SAFE_INTEGER;
const TARGETS = { report: 'weeklyPublish', sharing: 'weeklySharing', index: 'imcAssistant', reset: 'adminData', mail: 'messageMail' };
const one = result => Array.isArray(result.data) ? result.data[0] : result.data;
const timerName = time => 'imc-due-' + time;

function calendar(time) {
  const local = new Date(time + 8 * HOUR);
  return [local.getUTCSeconds(), local.getUTCMinutes(), local.getUTCHours(), local.getUTCDate(),
    local.getUTCMonth() + 1, '*', local.getUTCFullYear()].join(' ');
}

function reportTime(p, now) {
  if (p.status === 'scheduled') return Math.max(p.publishAtMs, p.publishRetryAt || 0);
  if (p.status !== 'open' || p.supersededBy) return NEVER;
  const start = Date.parse(p.startDate + 'T00:00:00+08:00'), late = p.deadlineMs, missing = p.missingAtMs;
  const windows = [];
  if (!(p.publishedMs >= late - 2 * HOUR)) windows.push([late - 2 * HOUR, late, 'due:' + late]);
  if (missing) windows.push([Math.max(late, missing - HOUR), missing, 'last:' + missing],
    [missing, missing + 24 * HOUR, 'missing:' + missing]);
  return Math.min(NEVER, ...windows.filter(([from, end, key]) =>
    Math.max(from, start, now) < end && key !== p.autoReminderDone).map(([from]) => Math.max(from, start)));
}

async function nextTime(db, lane, now) {
  const security = db.collection('teamSecurity');
  const reset = one(await security.doc('business-reset').get());
  if (lane === 'reset') return reset ? Math.max(reset.readyAt, reset.until || 0) : NEVER;
  if (reset) return NEVER;
  if (lane === 'mail') {
    const job = one(await db.collection('teamMessages').where({mailDue:db.command.lt(NEVER)})
      .orderBy('mailDue','asc').field({mailDue:true}).limit(1).get());
    return job?.mailDue ?? NEVER;
  }
  if (lane === 'index') {
    const job = one(await security.doc('knowledge-index-work').get());
    return job ? Math.max(job.nextAt, job.until || 0) : NEVER;
  }
  if (lane === 'sharing') {
    const row = one(await db.collection('sharingTasks').where({ teamId: 'IMC', nextReminderMs: db.command.lt(NEVER) })
      .orderBy('nextReminderMs', 'asc').field({ nextReminderMs: true }).limit(1).get());
    return row?.nextReminderMs ?? NEVER;
  }
  const cmd = db.command;
  let first = NEVER;
  // Only active reminder windows and unpublished schedules can produce a future event.
  for (const filter of [{status: 'scheduled'}, {status: 'open', deadlineMs: cmd.gt(now)},
    {status: 'open', missingAtMs: cmd.gt(now - 24 * HOUR)}]) {
    for (let offset = 0; ; offset += 100) {
      const {data} = await db.collection('weeklyPeriods').where({teamId: 'IMC', ...filter}).orderBy('_id', 'asc')
        .skip(offset).limit(100).field({status: true, publishAtMs: true, publishRetryAt: true, startDate: true,
          deadlineMs: true, missingAtMs: true, autoReminderDone: true, publishedMs: true, supersededBy: true}).get();
      for (const p of data) first = Math.min(first, reportTime(p, now));
      if (data.length < 100) break;
    }
  }
  return first;
}

// Reconcile under a per-function lease. If a concurrent save lands during a cloud API
// call it marks the lease dirty, so the owner reads the committed business data again.
function scheduler(db, functions, clock = Date.now) {
  return async function refresh(lane, outcome) {
    if (!Object.hasOwn(TARGETS, lane)) throw Error('INVALID_SCHEDULE');
    const target = TARGETS[lane], key = 'schedule-' + lane, owner = randomUUID();
    const lock = tx => tx.collection('teamSecurity').doc(key);
    const claim = await db.runTransaction(async tx => {
      const ref = lock(tx), current = one(await ref.get());
      const failures = outcome === 'done' ? 0 : Math.min(6, (current?.failures || 0) + (outcome === 'failed' ? 1 : 0));
      const retryAt = outcome === 'failed' ? clock() + Math.min(3600000, 60000 * 2 ** (failures - 1)) :
        outcome === 'done' ? 0 : current?.retryAt || 0;
      if (current?.until > clock()) {
        await ref.update({data: {dirty: true, failures, retryAt}});
        return {owned: false};
      }
      await ref.set({data: {owner, until: clock() + 65000, dirty: false, failures, retryAt}});
      return {owned: true};
    });
    if (!(claim.result || claim).owned) return {ok: true, queued: true};
    try {
      for (;;) {
        const names = await functions.list(target);
        const existing = names.filter(n => /^imc-due-\d+$/.test(n));
        const state = one(await lock(db).get());
        if (state?.owner !== owner) return {ok: true, queued: true};
        const next = Math.max(await nextTime(db, lane, clock()), state.retryAt || 0);
        const time = Math.ceil(Math.max(next, clock() + 15000) / 1000) * 1000;
        const desired = next < NEVER ? timerName(time) : null;
        // An already armed near-term wake is sufficient for overdue work. Do not
        // keep postponing it while several concurrent writes are arriving.
        const keep = existing.find(n => Number(n.slice(8)) > clock() && Number(n.slice(8)) <= time && next <= clock() + 15000) || desired;
        if (keep && !existing.includes(keep)) {
          await functions.create(target, keep, calendar(time));
        }
        for (const name of existing) if (name !== keep) await functions.remove(target, name);
        const finish = await db.runTransaction(async tx => {
          const ref = lock(tx), current = one(await ref.get());
          if (current?.owner !== owner) return {again: false};
          if (current.dirty) {
            await ref.update({data: {dirty: false, until: clock() + 65000}});
            return {again: true};
          }
          if (current.failures && desired) await ref.update({data: {owner: '', until: 0}});
          else await ref.remove();
          return {again: false};
        });
        if (!(finish.result || finish).again) return {ok: true, trigger: keep};
      }
    } catch (error) {
      await db.runTransaction(async tx => {
        const ref = lock(tx);
        const current = one(await ref.get());
        if (current?.owner === owner) await ref.update({data: {owner: '', until: 0}});
      });
      throw error;
    }
  };
}
module.exports = { scheduler, nextTime, reportTime, calendar, TARGETS };
