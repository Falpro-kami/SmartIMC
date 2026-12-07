const sharing = require('../../services/sharing');
const moduleUrl = '/pages/module/index?id=weekly-sharing';

Component(require('../../practice/component')('sharing-feed', {
  data: { canPost: false, creating: false, postError: '', columns: [[], []], next: '', uploadTask: '', loading: true, error: '', count: 0 },
  lifetimes: {
    attached() {
      this._scope = sharing.identityScope();
      this._visible = true;
      const invalidate = () => {
        if (this._scope !== sharing.identityScope()) this.reset();
        if (this._visible) this.refresh(); else this._stale = true;
      };
      this._unsub = [sharing.subscribe(invalidate), sharing.subscribeMembers(invalidate)];
      this.refresh();
    },
    detached() { this._ended = true; this._generation++; this._unsub?.forEach(stop => stop()); }
  },
  pageLifetimes: {
    hide() { this._visible = false; },
    show() {
      this._visible = true;
      if (this._scope !== sharing.identityScope()) { this.reset(); this.refresh(); }
      else if (this._stale) this.refresh();
    }
  },
  methods: {
    openPracticePost() {},
    reset() {
      this._scope = sharing.identityScope();
      this._generation = (this._generation || 0) + 1;
      this.setData({ canPost: false, creating: false, postError: '', columns: [[], []], next: '', count: 0, uploadTask: '', error: '' });
    },
    refresh() { return this.load(false); },
    more() { if (this.data.next && !this.data.loading) return this.load(true); },
    async load(more) {
      const scope = this._scope, generation = this._generation = (this._generation || 0) + 1;
      this._stale = false;
      this.setData({ loading: true, error: '' });
      try {
        const result = await sharing.call('feed', { includeFree: true, ...(more ? { before: this.data.next } : {}) });
        if (this._ended || generation !== this._generation || scope !== sharing.identityScope()) return;
        const columns = more ? this.data.columns.map(column => column.slice()) : [[], []];
        let count = more ? this.data.count : 0;
        for (const row of result.items) {
          columns[count % 2].push({ ...row, date: row.publishedMs ? sharing.dateLabel(row.publishedMs).slice(0, 10).replace(/-/g, '.') : '' });
          count++;
        }
        this.setData({ columns, count, next: result.next, uploadTask: result.uploadTask, canPost: result.canPost === true, loading: false });
      } catch (error) {
        if (this._ended || generation !== this._generation) return;
        if (!more || ['MEMBERSHIP_REQUIRED','FORBIDDEN','AUTH_REQUIRED'].includes(error.code)) this.reset();
        this.setData({ loading: false, error: error.message || '分享加载失败，请重试。' });
      }
    },
    retry() { return this.data.next ? this.more() : this.refresh(); },
    async createPost() {
      if (!this.data.canPost || this.data.creating) return;
      const scope = this._scope;
      this.setData({ creating: true, postError: '' });
      try {
        const { taskId } = await sharing.call('createFree');
        if (this._ended || scope !== sharing.identityScope()) return;
        await wx.navigateTo({ url: moduleUrl + '&task=' + taskId });
      } catch (error) {
        if (!this._ended && scope === sharing.identityScope()) this.setData({ postError: error.message || '未能打开发分享页面，请重试。' });
      } finally {
        if (!this._ended && scope === sharing.identityScope()) this.setData({ creating: false });
      }
    },
    schedule() { wx.navigateTo({ url: moduleUrl + '&view=schedule' }); },
    upload() { if (this.data.uploadTask) wx.navigateTo({ url: moduleUrl + '&task=' + this.data.uploadTask }); }
  }
}));
