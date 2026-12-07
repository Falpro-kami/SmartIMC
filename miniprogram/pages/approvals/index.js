const access = require('../../services/access');
const sharingConfig = require('../../config/sharing');
const EMPTY = { mine: '暂无申请记录', pending: '暂无待审批事项', done: '暂无已审批记录' };
function dateLabel(value) {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const pad = number => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
Page(require('../../utils/member-page')({
  data: { loading: true, error: '', requests: [], canReviewMembers: false,
    activeTab: 'mine', emptyText: EMPTY.mine,
    tabs: [{ id: 'mine', label: '我的申请' }, { id: 'pending', label: '待我审批' }, { id: 'done', label: '我已审批' }] },
  onLoad(options = {}) {
    if (this.data.tabs.some(tab => tab.id === options.scope)) this.setData({ activeTab: options.scope, emptyText: EMPTY[options.scope] });
  },
  onShow() {
    if (!this._unsubscribeLive && access.subscribeChanges) this._unsubscribeLive = access.subscribeChanges('home', () => {
      this.loadApprovals(true);
    });
    return this.loadApprovals();
  },
  onHide() { if (this._unsubscribeLive) this._unsubscribeLive(); this._unsubscribeLive = null; this._epoch = (this._epoch || 0) + 1; },
  onUnload() { this._unloaded = true; this.onHide(); },
  switchTab(event) {
    const tab = event.currentTarget.dataset.id;
    if (!this.data.tabs.some(item => item.id === tab) || tab === this.data.activeTab) return;
    this.setData({ activeTab: tab, emptyText: EMPTY[tab] });
    return this.loadApprovals();
  },
  async loadApprovals(force = false) {
    const epoch = this._epoch = (this._epoch || 0) + 1;
    const tab = this.data.activeTab;
    const active = () => !this._unloaded && epoch === this._epoch;
    this.setData({ loading: true, requests: [], error: '' });
    try {
      const { member } = await access.get();
      if (!active()) return;
      const roles = member?.roles || [];
      const canReviewMembers = access.can(member, 'members.manage');
      const sources = [];
      if (tab === 'mine' || canReviewMembers) sources.push('members');
      if (tab === 'mine' || roles.includes('leader')) sources.push('leave');
      const academic = roles.includes('academic_admin');
      if (tab === 'mine' || academic) sources.push('sharing');
      if (tab === 'mine' || roles.includes('finance_admin')) sources.push('finance');
      if (tab === 'mine') sources.push('weekly');
      if (tab === 'mine' || academic && member.id === sharingConfig.reviewerId) sources.push('challenge');
      const rows = new Map();
      let failed=false;
      const paint=()=>{
        if(active() && !failed) this.setData({canReviewMembers,loading:false,
          requests:[...rows.values()].sort((a,b)=>b.createdMs-a.createdMs || a.key.localeCompare(b.key))});
      };
      await Promise.all(sources.map(async source => {
        let offset = 0;
        while (active() && !failed) {
          const page = await access.approvals(tab, offset, force === true, source);
          for (const row of page.requests) {
            const key=source+':'+row.id;
            rows.set(key,{...row,key,dateLabel:dateLabel(row.createdMs)});
          }
          if (page.requests.length) paint();
          if (!page.hasMore) break;
          if (!Number.isSafeInteger(page.nextOffset) || page.nextOffset <= offset) throw new Error('审批列表分页异常，请重试。');
          offset = page.nextOffset;
        }
      })).catch(error=>{failed=true;throw error;});
      paint();
    } catch (error) {
      if (active()) this.setData({ error: error.message, requests: [] });
    } finally { if (active()) this.setData({ loading: false }); }
  },
  openApproval(event) {
    const request = this.data.requests.find(item => item.key === event.currentTarget.dataset.id);
    if (request?.financeClaimId) return wx.navigateTo({ url: '/pages/module/index?id=finance&claim=' + encodeURIComponent(request.financeClaimId) });
    if (request?.periodId) return wx.navigateTo({ url: '/pages/module/index?id=weekly&period=' + encodeURIComponent(request.periodId) });
    if (request?.eventId) return wx.navigateTo({ url: '/pages/module/index?id=ai-challenge&event=' + encodeURIComponent(request.eventId) });
    if (request && /^lv_[a-f0-9]{32}$/.test(request.leaveId || '')) {
      wx.navigateTo({ url: '/pages/leave/index?id=' + request.leaveId }); return;
    }
    if (request && /^sh_20\d{6}(?:_[a-f0-9]{32})?$/.test(request.sharingTaskId || '')) {
      wx.navigateTo({ url: '/pages/module/index?id=weekly-sharing&task=' + request.sharingTaskId }); return;
    }
    if (this.data.activeTab !== 'pending' || !this.data.canReviewMembers || !request || !request.memberId) return;
    wx.navigateTo({ url: '/pages/members/index?id=' + encodeURIComponent(request.memberId),
      fail() { wx.showToast({ title: '页面打开失败，请重试', icon: 'none' }); } });
  }
}));
