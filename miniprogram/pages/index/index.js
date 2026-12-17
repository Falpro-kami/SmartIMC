const home = require('../../services/home');
const sharingReview = row => /^sh_20\d{6}(?:_[a-f0-9]{32})?$/.test(row.sharingTaskId || '') && row.type === '分享审批' && row.statusLabel === '待审批';
Page(require('../../utils/member-page')({
  tabArrivalEnd(event) {
    if (event.target.id === event.currentTarget.id && event.detail.animationName === 'imc-tab-arrive') this.selectComponent('#quick-guide')?.align();
  },
  assistantHeaderLayout(event) {
    this.selectComponent('#assistant-bubble')?.setHeaderBottom(event.detail.bottom);
    this.selectComponent('#quick-guide')?.align();
  },
  data: { loading: true, error: '', todos: [], allTodos: [], expandedTodos: false, announcements: [], canManage: false },
  onShow() {
    this.setData({ tabInView: true, todosSeen:false, noticesSeen:false });
    const tabBar = typeof this.getTabBar === 'function' && this.getTabBar();
    if (tabBar) tabBar.setData({ selected: 0 });
    if (!this._unsubscribeLive && home.subscribe) this._unsubscribeLive = home.subscribe(() => this.loadHome(true, true));
    return this.loadHome();
  },
  onHide() {
    this._sections?.disconnect();
    this._sections = null;
    if (!this._unloaded) this.setData({ tabInView: false });
    if (this._unsubscribeLive) this._unsubscribeLive();
    this._unsubscribeLive = null;
    this._epoch = (this._epoch || 0) + 1;
  },
  onUnload() { this._unloaded = true; this.onHide(); },
  watchSections() {
    if (this._sections || !this.data.tabInView || !this.data.motionEnabled || this.data.loading || this.data.error ||
        (this.data.todosSeen && this.data.noticesSeen)) return;
    if (!this.createIntersectionObserver) return this.setData({todosSeen:true, noticesSeen:true});
    const observer = this.createIntersectionObserver({observeAll:true, thresholds:[0, 0.01]});
    this._sections = observer;
    observer.relativeToViewport({bottom:-70}).observe('.home-section', result => {
      if (this._sections !== observer || result.intersectionRatio <= 0) return;
      const key = { 'home-todos':'todosSeen', 'home-notices':'noticesSeen' }[result.id];
      if (!key || this.data[key]) return;
      this.setData({[key]:true});
      if (this.data.todosSeen && this.data.noticesSeen) {
        observer.disconnect();
        this._sections = null;
      }
    });
  },
  async loadHome(force = false, quiet = false) {
    const epoch = this._epoch = (this._epoch || 0) + 1;
    const cached = home.peek && home.peek();
    if (cached) this.renderHome(cached);
    this.setData({ loading: !cached && !this._loaded, error: '' }, () => this.watchSections());
    try {
      const result = await home.dashboard(force === true);
      if (this._unloaded || epoch !== this._epoch) return;
      this.renderHome(result);
    } catch (error) {
      if (!this._unloaded && epoch === this._epoch && (!quiet || error.code === 'MEMBERSHIP_REQUIRED')) {
        this._sections?.disconnect();
        this._sections = null;
        this.setData({ error: error.message, todos: [], allTodos: [], announcements: [], canManage: false });
      }
    }
    finally { if (!this._unloaded && epoch === this._epoch) this.setData({ loading: false }, () => this.watchSections()); }
  },
  renderHome(result) { const rows = result.todos.map(home.present);
    const allTodos = rows.filter(sharingReview).concat(rows.filter(row => !sharingReview(row))); this._loaded = true;
    this.setData({ allTodos, todos: this.data.expandedTodos ? allTodos : allTodos.slice(0, 5), announcements: result.announcements.map(home.present), canManage: result.canManage }); },
  async onPullDownRefresh() { try {
    const preview = this.selectComponent('#home-preview');
    await Promise.all([this.loadHome(true), preview ? preview.load(true) : Promise.resolve()]);
  } finally { wx.stopPullDownRefresh(); } },
  openTodo(event) {
    const todo = this.data.todos.find(item => item.id === event.currentTarget.dataset.id);
    if (todo && /^user_[a-f0-9]{32}$/.test(todo.memberId)) wx.navigateTo({ url: '/pages/members/index?id=' + encodeURIComponent(todo.memberId) });
    else if (todo && /^wp_[a-f0-9]{32}$/.test(todo.periodId)) wx.navigateTo({ url: '/pages/module/index?id=weekly&period=' + todo.periodId });
    else if (todo && /^sh_20\d{6}(?:_[a-f0-9]{32})?$/.test(todo.sharingTaskId)) wx.navigateTo({ url: '/pages/module/index?id=weekly-sharing&task=' + todo.sharingTaskId });
    else if (todo && /^lv_[a-f0-9]{32}$/.test(todo.leaveId)) wx.navigateTo({ url: '/pages/leave/index?id=' + todo.leaveId });
    else if (todo && /^fc_[a-f0-9]{32}$/.test(todo.financeClaimId)) wx.navigateTo({ url: '/pages/module/index?id=finance&claim=' + todo.financeClaimId });
  },
  toggleTodos() { const expandedTodos = !this.data.expandedTodos; this.setData({ expandedTodos, todos: expandedTodos ? this.data.allTodos : this.data.allTodos.slice(0, 5) }); },
  openApprovals() { wx.navigateTo({ url: '/pages/approvals/index?scope=pending' }); },
  openAnnouncements() { wx.navigateTo({ url: '/pages/module/index?id=announcements' }); },
  openAnnouncement(event) {
    const item = this.data.announcements.find(row => row.id === event.currentTarget.dataset.id);
    if (item) wx.navigateTo({ url: '/pages/module/index?id=announcements&announcement=' + encodeURIComponent(item.id) });
  },
  publishUpdate() { if (this.data.canManage) wx.navigateTo({ url: '/pages/module/index?id=announcements&compose=update' }); },
  publishAnnouncement() { if (this.data.canManage) wx.navigateTo({ url: '/pages/module/index?id=announcements&compose=1' }); }
}));
