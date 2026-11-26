// Copied into each independently deployed cloud function that reads weekly reports.
function timing(period, person, report, now) {
  if (!person || person.exempt || !['open', 'closed', 'archived'].includes(period.status)) return '';
  if (report?.status === 'submitted') {
    const first = report.firstSubmittedMs || report.submittedMs;
    if (period.missingAtMs && first >= period.missingAtMs) return 'missing';
    return (period.missingAtMs ? first >= period.deadlineMs : first ? first > period.deadlineMs : report.late) ? 'late' : 'onTime';
  }
  if (period.missingAtMs && now >= period.missingAtMs) return 'missing';
  return period.missingAtMs && now >= period.deadlineMs ? 'latePending' : '';
}
function timingLabel(bucket, submitted) {
  return { missing: submitted ? '缺交（已补交）' : '缺交', late: '晚交', onTime: '按时提交', latePending: '待补交' }[bucket] || '';
}
module.exports = { timing, timingLabel };
