const access = require('../../services/access');
const adminData = require('../../services/admin-data');
const PERSONAL_ENTRIES = [
  { id: 'my-equipment', title: '我的设备', icon: 'monitor' },
  { id: 'my-submissions', title: '我的提交', icon: 'file' },
  { id: 'my-favorites', title: '我的收藏', icon: 'star' }
];
function rowDelays(status, canManage, canReset) {
  const ids = ['profile', 'replay', ...PERSONAL_ENTRIES.map(entry => entry.id)];
  if (status === 'not_joined') ids.push('join');
  ids.push('directory');
  if (canManage) {
    ids.push('members', 'backup', 'expiry');
    if (canReset) ids.push('reset');
  }
  ids.push('settings');
  return Object.fromEntries(ids.map((id, index) => [id, index * 65]));
}
Page(require('../../utils/member-page')({
  assistantHeaderLayout(event) {
    this.selectComponent('#assistant-bubble')?.setHeaderBottom(event.detail.bottom);
    this.selectComponent('#quick-guide')?.align();
  },
  data: { loading: true, error: '', status: '', statusLabel: '', roleText: '', canManage: false, canReset: false, resetting: false, applying: false,
    personalEntries: PERSONAL_ENTRIES, rowDelays: rowDelays('', false, false), expiryLabel: '-', expiryWarning: false },
  onHide() { this.setData({ tabInView: false }); },
  onShow() {
    this.setData({ tabInView: true });
    const tabBar = typeof this.getTabBar === 'function' && this.getTabBar();
    if (tabBar) tabBar.setData({ selected: 2 });
    this.loadAccess();
  },
  onUnload() { this._unloaded = true; },
  async loadAccess() {
    const epoch = this._accessEpoch = (this._accessEpoch || 0) + 1;
    this.setData({ loading: !this._loaded, error: '' });
    try {
      const result = await access.get();
      if (this._unloaded || epoch !== this._accessEpoch) return;
      const member = result.member;
      const status = member ? member.status : 'not_joined';
      const canManage = access.can(member, 'members.manage');
      const canReset = status === 'active' && member.roles.includes('super_admin');
      this._loaded = true;
      this.setData({ status,
        statusLabel: { active: '已加入', pending: '待审核', disabled: '已停用', not_joined: '未加入' }[status] || '-',
        roleText: member && member.status === 'active' ? member.roleLabels.join('、') : '-',
        canManage, canReset, rowDelays:rowDelays(status, canManage, canReset) });
      if (this.data.canManage) this.loadAdminStatus(epoch);
    } catch (error) { if (!this._unloaded && epoch === this._accessEpoch) this.setData({ error: error.message, canManage: false, canReset: false, expiryLabel: '-', expiryWarning: false }); }
    finally { if (!this._unloaded && epoch === this._accessEpoch) this.setData({ loading: false }); }
  },
  async applyJoin() {
    if (this.data.applying) return;
    this.setData({ applying: true, error: '' });
    try { await access.apply(); await this.loadAccess(); }
    catch (error) { if (!this._unloaded) this.setData({ error: error.message }); }
    finally { if (!this._unloaded) this.setData({ applying: false }); }
  },
  openMembers() {
    if (this.data.canManage) wx.navigateTo({ url: '/pages/members/index' });
  },
  openProfile() {
    wx.navigateTo({ url: '/pages/profile/edit' });
  },
  replayGuide() { this.selectComponent('#quick-guide')?.replay(); },
  openPersonal(event) {
    const entry = PERSONAL_ENTRIES.find(item => item.id === event.currentTarget.dataset.id);
    if (entry) wx.navigateTo({ url: '/pages/module/index?id=' + entry.id });
  },
  openTeamMembers() {
    wx.navigateTo({ url: '/pages/team-members/index' });
  },
  openSettings() {
    wx.navigateTo({ url: '/pages/settings/index' });
  },
  async loadAdminStatus(epoch) {
    try {
      const result = await adminData.status();
      if (this._unloaded || epoch !== this._accessEpoch || !this.data.canManage) return;
      this.setData({ expiryLabel: adminData.expiryLabel(result.billing), expiryWarning: result.billing.daysRemaining !== null && result.billing.daysRemaining <= 14 });
    } catch (_) { /* The detailed page provides retry without blocking personal information. */ }
  },
  async resetSystem() {
    if (!this.data.canReset || this._confirmingReset || this.data.resetting) return;
    this._confirmingReset = true;
    try {
      const { confirm } = await wx.showModal({ title: '永久清除所有业务数据？',
        content: '公告、比赛、周报、设备、财务、知识库、助手对话等业务记录，以及云端附件和应用内备份都将永久删除。成员账号、头像和权限管理记录保留。此操作无法撤销。',
        confirmText: '确认重置', confirmColor: '#b42d35', cancelText: '取消' });
      if (!confirm || this._unloaded) return;
      this.setData({ resetting: true });
      const { token, waitMs } = await adminData.startReset();
      let delay = waitMs;
      while (!this._unloaded) {
        if (delay > 0) await new Promise(resolve => setTimeout(resolve, Math.min(delay, 5000)));
        if (this._unloaded) return;
        const result = await adminData.stepReset(token);
        if (result.done) {
          wx.showToast({ title: '业务数据已清空', icon: 'success' });
          this.loadAccess();
          return;
        }
        delay = result.waitMs || 0;
      }
    } catch (error) {
      if (!this._unloaded) wx.showModal({ title: '重置未确认完成', content: error.message || '请重新进入重置系统，继续处理。', showCancel: false });
    } finally {
      this._confirmingReset = false;
      if (!this._unloaded) this.setData({ resetting: false });
    }
  },
  openDataBackup() {
    if (this.data.canManage) wx.navigateTo({ url: '/pages/module/index?id=data-backup' });
  },
  openServiceExpiry() {
    if (this.data.canManage) wx.navigateTo({ url: '/pages/module/index?id=service-expiry' });
  }
}));
