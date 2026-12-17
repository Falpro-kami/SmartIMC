const home = require('./home');
let busy = false;

// One check per foreground visit, including entry through a detail link.
// Only an explicit acknowledgement consumes this member's popup.
async function check(app, membership, api = home) {
  const visit = app?.noticeVisit;
  if (!visit || busy || visit.checked) return;
  busy = true;
  visit.checked = true;
  const active = () => app.noticeVisit === visit && membership.current().approved;
  const seen = new Set();
  try {
    while (active()) {
      const { update } = await api.pendingUpdate();
      if (!active() || !update || seen.has(update.id)) break;
      const page = typeof getCurrentPages === 'function' && getCurrentPages().slice(-1)[0];
      if (page?.data?.practiceFlow) { visit.checked = false; break; }
      seen.add(update.id);
      const body = Array.from(update.body);
      const long = body.length > 240 || update.body.split('\n').length > 8;
      const summary = long ? Array.from(update.body.split('\n').slice(0,8).join('\n')).slice(0,240).join('') + '…' : update.body;
      const result = await wx.showModal({
        title: '更新公告', content: update.title + '\n\n' + summary,
        showCancel: long, cancelText: '我知道了', confirmText: long ? '查看全文' : '我知道了'
      });
      if (!(result.confirm || (long && result.cancel)) || !membership.current().approved) break;
      if (long && result.confirm) {
        await wx.navigateTo({url:'/pages/module/index?id=announcements&announcement='+encodeURIComponent(update.id)});
        await api.acknowledgeUpdate(update.id);
        visit.checked = false;
        break;
      }
      await api.acknowledgeUpdate(update.id);
    }
  } catch (_) {
    // A transient outage must neither block entry nor mark a notice as read.
    visit.checked = false;
  } finally {
    busy = false;
    if (app.noticeVisit && app.noticeVisit !== visit && membership.current().approved)
      check(app, membership, api);
  }
}
module.exports = { check };
