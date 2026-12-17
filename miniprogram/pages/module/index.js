const adminData = require('../../services/admin-data');
const SETTINGS_VIEWS = { settings: '', privacy: 'privacy', feedback: 'feedback', 'account-data': 'account', about: 'about' };
const MODULES = {
  announcements: { title: '团队公告', announcementsMode: true },
  finance: { title: '财务报销', financeMode: true },
  weekly: { title: '周报', weeklyMode: true },
  activities: { title: '文娱活动', icon: 'activities', description: '实验室活动与报名信息将在这里展示' },
  'ai-challenge': { title: 'AI挑战赛', challengeMode: true },
  knowledge: { title: '团队知识库', icon: 'knowledge' },
  'weekly-sharing': { title: '每周分享', sharingMode: true },
  'my-equipment': { title: '我的设备', uiIcon: 'monitor' },
  'my-submissions': { title: '我的提交', uiIcon: 'file' },
  'my-favorites': { title: '我的收藏', uiIcon: 'star' },
  'data-backup': { title: '数据备份', adminMode: 'backup' },
  'service-expiry': { title: '到期提醒', adminMode: 'expiry' }
};
Page(require('../../utils/member-page')({
  data: { title: '', icon: '', uiIcon: 'folder', description: '', settingsTarget: '', settingsRedirectError: false, weeklyMode: false, weeklyPeriod: '', weeklyView: 'detail', weeklyOwner: '', weeklyTemplate: '', weeklyChooseTemplate: false, announcementsMode: false, announcementId: '', composeAnnouncement: false, adminMode: '', adminLoading: false, adminError: '',
    billing: null, expiryLabel: '-', expiryWarning: false, backups: [], password: '', passwordConfirm: '', creating: false, downloading: '', progress: 0, exportedId: '' },
  practiceTitle(options) { return MODULES[options.id]?.title; },
  onLoad(options = {}) {
    if (options.id === 'knowledge') {
      this.setData({ settingsTarget: '/pages/knowledge/index' });
      this.openSettingsRedirect();
      return;
    }
    if (options.id === 'leave') {
      this.setData({ settingsTarget: '/pages/leave/index' });
      this.openSettingsRedirect();
      return;
    }
    if (Object.prototype.hasOwnProperty.call(SETTINGS_VIEWS, options.id)) {
      this.setData({ settingsTarget: '/pages/settings/index' + (SETTINGS_VIEWS[options.id] ? '?view=' + SETTINGS_VIEWS[options.id] : '') });
      this.openSettingsRedirect();
      return;
    }
    const module = Object.prototype.hasOwnProperty.call(MODULES, options.id) ? MODULES[options.id] : null;
    if (!module) { this.setData({ title: '页面不存在', description: '请返回工作台选择功能' }); return; }
    const weeklyView = ['publish', 'templates', 'template-edit', 'template-preview', 'period-form'].includes(options.view) ? options.view : /^wp_[a-f0-9]{32}$/.test(options.period || '') && ['team', 'settings', 'submission-preview'].includes(options.view) ? options.view : 'detail';
    const weeklyPeriod = !['publish', 'templates', 'template-edit', 'template-preview', 'period-form'].includes(weeklyView) && /^wp_[a-f0-9]{32}$/.test(options.period || '') ? options.period : '';
    const weeklyOwner = weeklyPeriod && weeklyView === 'detail' && /^user_[a-f0-9]{32}$/.test(options.owner || '') ? options.owner : '';
    const weeklyTemplate = weeklyView === 'template-edit' && /^wt_[a-f0-9]{32}$/.test(options.template || '') ? options.template : weeklyView === 'template-edit' ? 'new' : '';
    const weeklyChooseTemplate = weeklyView === 'templates' && options.choose === '1';
    this.setData({ ...module, ...(module.financeMode ? { financeClaim: /^fc_[a-f0-9]{32}$/.test(options.claim || '') ? options.claim : '' } : {}), ...(module.weeklyMode ? { weeklyPeriod, weeklyView, weeklyOwner, weeklyTemplate, weeklyChooseTemplate } : {}), ...(module.announcementsMode ? {
      announcementId: /^ann_[a-f0-9]{32}$/.test(options.announcement || '') ? options.announcement : '', composeAnnouncement: options.compose === '1' || options.compose === 'update', composeUpdate: options.compose === 'update'
    } : {}), ...(module.sharingMode ? { sharingSchedule: options.view === 'schedule', sharingTask: /^sh_20\d{6}(?:_[a-f0-9]{32})?$/.test(options.task || '') ? options.task : '' } : {}), ...(module.challengeMode ? { challengeTab: options.view === 'cancellations' ? 'cancellations' : 'overview', challengeEvent: /^ce_[a-f0-9]{32}$/.test(options.event || '') ? options.event : '' } : {}) });
    const weeklyTitle = { publish: '发布周报', settings: '周期设置', templates: '表单模板', 'template-edit': weeklyTemplate === 'new' ? '新建模板' : '编辑模板', 'template-preview': '周报预览', 'submission-preview': '周报预览', 'period-form': '编辑本期表单' }[weeklyView];
    wx.setNavigationBarTitle({ title: module.weeklyMode ? weeklyTitle || (weeklyPeriod ? weeklyView === 'team' ? '团队提交' : weeklyOwner ? '成员周报' : '周报详情' : module.title) : module.title });
    if (module.adminMode) this.loadAdminData();
  },
  onUnload() { this._unloaded = true; this._downloads = {}; },
  onShow() { if (this.data.adminMode && !this.data.creating && !this.data.downloading) return this.loadAdminData(); },
  onReachBottom() { if (this.data.sharingMode) this.selectComponent('#sharing-feed')?.more(); },
  async onPullDownRefresh() { try {
    const weekly = this.data.weeklyMode && this.selectComponent('#weekly-panel');
    if (weekly) await weekly.refresh(true);
    else if (this.data.sharingMode) { const sharing = this.selectComponent('#sharing-feed') || this.selectComponent('#sharing-panel'); if (sharing) await sharing.refresh(); }
    else if (this.data.challengeMode) { const challenge = this.selectComponent('#challenge-panel'); if (challenge) await challenge.refresh(); }
    else if (this.data.financeMode) { const finance = this.selectComponent('#finance-panel'); if (finance) await finance.refresh(); }
    else if (this.data.adminMode) await this.loadAdminData(true);
  } finally { wx.stopPullDownRefresh(); } },
  openSettingsRedirect() {
    if (!this.data.settingsTarget) return;
    this.setData({ settingsRedirectError: false });
    wx.redirectTo({ url: this.data.settingsTarget, fail: () => { if (!this._unloaded) this.setData({ settingsRedirectError: true }); } });
  },
  async loadAdminData(force = false) {
    if (!this.data.adminMode || this.data.adminLoading) return;
    const cached = adminData.peek && adminData.peek(this.data.adminMode);
    if (cached) this.renderAdmin(cached);
    this.setData({ adminLoading: !cached && !this.data.billing, adminError: '' });
    try {
      const result = this.data.adminMode==='backup' ? await adminData.backups(force===true) : await adminData.status(force === true);
      if (this._unloaded) return;
      this.renderAdmin(result);
    } catch (error) { if (!this._unloaded) this.setData({ adminError: error.message }); }
    finally { if (!this._unloaded) this.setData({ adminLoading: false }); }
  },
  renderAdmin(result) { this.setData({adminReady:true,pendingBackup:result.pending || null,backups:result.backups.map(adminData.present),
    ...(result.billing?{billing:result.billing,expiryLabel:adminData.expiryLabel(result.billing),
      expiryWarning:result.billing.daysRemaining!==null && result.billing.daysRemaining<=14}:{})}); },
  onBackupPassword(event) { this.setData({ password: event.detail.value }); },
  onBackupPasswordConfirm(event) { this.setData({ passwordConfirm: event.detail.value }); },
  onImportPassword(event) { this.setData({ importPassword: event.detail.value }); },
  async importBackup() {
    if (this.data.importing || this.data.creating || this.data.downloading) return;
    const password = this.data.importPassword || '';
    if (password.length < 12) return wx.showToast({ title: '请输入原备份密码', icon: 'none' });
    this.setData({ importing: true, importPassword: '', importStatus: '等待选择备份' });
    try {
      const result = await adminData.importBackup(password, plan => new Promise((resolve, reject) => {
        if (this._unloaded) return resolve(false);
        wx.showModal({ title: '导入加密备份', content: `包含 ${plan.documents} 条记录和 ${plan.files} 个附件。仅补回缺失项，保留已有数据。`,
          success: item => resolve(item.confirm), fail: reject });
      }), (done, total, phase) => { if (!this._unloaded) this.setData({ importStatus: phase ? phase+' '+Math.floor(done/total*100)+'%' : `已处理 ${done} / ${total}` }); });
      if (!this._unloaded) this.setData({ importStatus: result ? `导入完成，新增 ${result.added} 项，保留 ${result.skipped} 项。` : '' });
    } catch (error) {
      if (!this._unloaded) this.setData({ importStatus: /cancel/i.test(error.errMsg || '') ? '' : (error.message || '导入中断，可重新选择备份继续。') });
    } finally { if (!this._unloaded) this.setData({ importing: false }); }
  },
  async createBackup() {
    if (this.data.importing || this.data.creating || this.data.downloading || !this.data.adminReady) return;
    const password = this.data.password;
    if (password.length < 12 || password.length > 128) { wx.showToast({ title: '密码需12至128个字符', icon: 'none' }); return; }
    if (!this.data.pendingBackup && password !== this.data.passwordConfirm) { wx.showToast({ title: '两次输入的密码不一致', icon: 'none' }); return; }
    this.setData({ creating: true, password: '', passwordConfirm: '', adminError: '' });
    try {
      const result = await adminData.create(password, state => {
        if (!this._unloaded) this.setData({createStatus:state.phase==='verify'?'正在复核备份':state.phase==='files'?'正在备份附件':'已读取 '+state.documents+' 条记录'});
      },this.data.pendingBackup);
      if (this._unloaded) return;
      this.setData({ pendingBackup:null,backups: [adminData.present(result.backup)].concat(this.data.backups).slice(0, 10) });
      wx.showToast({ title: '备份已创建', icon: 'success' });
    } catch (error) { if (!this._unloaded) {wx.showToast({ title: error.message, icon: 'none' }); await this.loadAdminData(true);} }
    finally { if (!this._unloaded) this.setData({ creating: false,createStatus:'' }); }
  },
  async discardBackup(){
    if(this.data.creating || !this.data.pendingBackup) return;
    const {confirm}=await wx.showModal({title:'取消未完成的备份？',content:'已完成的备份仍可下载。'});
    if(!confirm || this._unloaded) return;
    try {await adminData.discard(this.data.pendingBackup.id); await this.loadAdminData(true);}
    catch(error){wx.showToast({title:error.message,icon:'none'});}
  },
  async downloadBackup(event) {
    if (this.data.downloading || this.data.creating || this.data.importing) return;
    const record = this.data.backups.find(item => item.id === event.currentTarget.dataset.id);
    if (!record) return;
    this.setData({ downloading: record.id, progress: 0 });
    try {
      const file = await adminData.download(record, progress => { if (!this._unloaded) this.setData({ progress }); });
      if (this._unloaded) return;
      this._downloads = this._downloads || {};
      this._downloads[record.id] = file;
      this.setData({ exportedId: record.id });
      wx.showToast({ title: '备份已下载', icon: 'success' });
    } catch (error) { if (!this._unloaded) wx.showToast({ title: error.message || '下载失败，请重试', icon: 'none' }); }
    finally { if (!this._unloaded) this.setData({ downloading: '' }); }
  },
  exportBackup(event) {
    const file = this._downloads && this._downloads[event.currentTarget.dataset.id];
    if (!file) return;
    if (typeof wx.shareFileMessage === 'function') {
      wx.shareFileMessage({ ...file, fail: error => { if (!/cancel/i.test(error.errMsg || '')) wx.showToast({ title: '导出失败，请重试', icon: 'none' }); } });
    } else require('../../services/uploads').exportFile(file.filePath,file.fileName).catch(()=>wx.showToast({title:'保存失败，请重试',icon:'none'}));
  }
}));
