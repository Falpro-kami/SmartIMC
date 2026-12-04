const { randomUUID } = require('node:crypto');
const key = 'knowledge-index-work';
const row = result => Array.isArray(result.data) ? result.data[0] : result.data;
const ref = tx => tx.collection('teamSecurity').doc(key);

// Called inside the same transaction that publishes a revision. Preserve an
// existing lease so a burst of uploads cannot start concurrent workers.
async function enqueue(tx) {
  const work = ref(tx), patch = { generation: randomUUID(), nextAt: 0, failures: 0 };
  if (row(await work.get())) await work.update({ data: patch });
  else await work.set({ data: { ...patch, lease: '', until: 0 } });
}

async function run(db, processBatch, sweep = false, now = Date.now) {
  const lease = randomUUID();
  const claimed = await db.runTransaction(async tx => {
    if (row(await tx.collection('teamSecurity').doc('business-reset').get())) return null;
    const work = ref(tx), current = row(await work.get());
    if ((!current && !sweep) || current?.until > now() || (!sweep && current?.nextAt > now())) return null;
    const job = { generation: current?.generation || randomUUID(), failures: current?.failures || 0,
      lease, until: now() + 65000, nextAt: 0 };
    await work.set({ data: job });
    return job;
  });
  const job = claimed?.result || claimed;
  if (!job?.generation) return { ok: true };
  let nextAt, failed = true;
  try {
    const result = await processBatch();
    nextAt = result.nextAt;
    failed = result.failed;
  } finally {
    await db.runTransaction(async tx => {
      const work = ref(tx), current = row(await work.get());
      if (current?.lease !== lease) return;
      if (current.generation !== job.generation) {
        await work.update({ data: { until: 0, lease: '' } });
      } else if (failed || nextAt != null) {
        const failures = failed ? Math.min(6, job.failures + 1) : 0;
        await work.update({ data: { lease: '', until: 0, failures,
          nextAt: failed ? now() + Math.min(3600000, 60000 * 2 ** failures) : nextAt } });
      } else await work.remove();
    });
  }
  return { ok: true };
}
module.exports = { enqueue, run };
