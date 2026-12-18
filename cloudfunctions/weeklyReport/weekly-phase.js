// status is the administrator's setting. phase is a read-time value, never
// persisted: changing a deadline can reopen the correct window immediately.
module.exports = function weeklyPhase(period, now) {
  if (period.status !== 'open') return period.status;
  if (period.supersededBy) return 'closed';
  if (now < Date.parse(period.startDate + 'T00:00:00+08:00')) return 'upcoming';
  if (period.missingAtMs) {
    if (now >= period.missingAtMs) return 'expired';
    if (now >= period.deadlineMs) return 'late';
  } else if (period.deadlineMs && now > period.deadlineMs) {
    // Legacy periods treat a submission exactly at the deadline as on time.
    return 'expired';
  }
  return 'open';
};
