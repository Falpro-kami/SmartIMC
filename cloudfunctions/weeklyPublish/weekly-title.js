// Thursday belongs to the month containing the majority of this Monday–Sunday week.
module.exports = function weeklyTitle(startDate, fallback = '周报') {
  if (typeof startDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(startDate)) return fallback;
  const thursday = new Date(startDate + 'T00:00:00Z');
  if (!Number.isFinite(thursday.getTime()) || thursday.toISOString().slice(0, 10) !== startDate) return fallback;
  const weekday = thursday.getUTCDay() || 7;
  thursday.setUTCDate(thursday.getUTCDate() + 4 - weekday);
  const number = Math.ceil(thursday.getUTCDate() / 7);
  return thursday.getUTCFullYear() + '年' + (thursday.getUTCMonth() + 1) + '月第' + number + '周周报';
};
