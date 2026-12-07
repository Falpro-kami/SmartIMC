const home = require('../../services/home');
function newId() { return 'ann_' + Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join(''); }
Component(require('../../practice/component')('team-announcements', {
  properties: { initialId: { type: String, value: '' }, compose: { type: Boolean, value: false } },
  data: { mode: 'list', loading: true, saving: false, error: '', formError: '', announcements: [], hasMore: false,
    canManage: false, selected: null, draft: null },
  lifetimes: { attached() { this.loadAnnouncements(); }, detached() { this._detached = true; this._epoch = (this._epoch || 0) + 1; } },
  pageLifetimes: { show() { if (this._initialized && !this.data.saving) this.refresh(); } },
  methods: {
    async refresh() {
      if (this.data.mode === 'detail' && this.data.selected) return this.openDetail(this.data.selected.id);
      if (this.data.mode === 'edit') {
        const epoch = this._epoch = (this._epoch || 0) + 1;
        this.setData({ canManage: false });
        try {
          const result = await home.list(0);
          if (this._detached || epoch !== this._epoch) return;
          this.setData({ canManage: result.canManage });
          if (!result.canManage) this.setData({ mode: 'list', draft: null, announcements: result.announcements.map(home.present) });
        } catch (error) { if (!this._detached && epoch === this._epoch) this.setData({ mode: 'list', draft: null, selected: null, announcements: [], canManage: false, error: error.message }); }
        return;
      }
      return this.loadAnnouncements();
    },
    async loadAnnouncements() {
      if (this.data.saving) return;
      const epoch = this._epoch = (this._epoch || 0) + 1;
      this.setData({ loading: true, error: '', mode: 'list', announcements: [], selected: null, canManage: false, hasMore: false });
      try {
        const result = await home.list(0);
        if (this._detached || epoch !== this._epoch) return;
        this._offset = result.nextOffset;
        this.setData({ announcements: result.announcements.map(home.present), canManage: result.canManage, hasMore: result.hasMore });
        if (!this._initialized) {
          this._initialized = true;
          if (this.properties.initialId) { await this.openDetail(this.properties.initialId); return; }
          if (this.properties.compose && result.canManage) await this.newAnnouncement();
        }
      } catch (error) { if (!this._detached && epoch === this._epoch) this.setData({ error: error.message }); }
      finally { if (!this._detached && epoch === this._epoch) this.setData({ loading: false }); }
    },
    async loadMore() {
      if (this.data.loading || !this.data.hasMore) return;
      const epoch = this._epoch;
      this.setData({ loading: true });
      try {
        const result = await home.list(this._offset);
        if (this._detached || epoch !== this._epoch) return;
        if (result.nextOffset !== this._offset + result.announcements.length || (result.hasMore && result.nextOffset <= this._offset)) throw new Error('公告读取失败，请重试。');
        this._offset = result.nextOffset;
        const ids = new Set(this.data.announcements.map(item => item.id));
        this.setData({ announcements: this.data.announcements.concat(result.announcements.filter(item => !ids.has(item.id)).map(home.present)), canManage: result.canManage, hasMore: result.hasMore });
      } catch (error) {
        if (!this._detached && epoch === this._epoch) {
          this.setData({ announcements: [], canManage: false, error: error.message });
        }
      } finally { if (!this._detached && epoch === this._epoch) this.setData({ loading: false }); }
    },
    selectAnnouncement(event) { return this.openDetail(event.currentTarget.dataset.id); },
    async openDetail(id) {
      const epoch = this._epoch = (this._epoch || 0) + 1;
      this.setData({ mode: 'detail', loading: true, selected: null, error: '', canManage: false });
      try {
        const result = await home.get(id);
        if (!this._detached && epoch === this._epoch) this.setData({ selected: home.present(result.announcement), canManage: result.canManage });
      } catch (error) { if (!this._detached && epoch === this._epoch) this.setData({ error: error.message }); }
      finally { if (!this._detached && epoch === this._epoch) this.setData({ loading: false }); }
    },
    async newAnnouncement() {
      if (!this.data.canManage || this.data.saving) return;
      const epoch = this._epoch = (this._epoch || 0) + 1;
      this.setData({ mode: 'edit', loading:true, draft:null, releaseDrafts:[], pendingReleases:[], formError:'', error:'' });
      try {
        const { drafts, pending = [] } = await home.drafts();
        if (this._detached || epoch !== this._epoch) return;
        this.setData({releaseDrafts:drafts,pendingReleases:pending});
        this.chooseDraft();
        if (pending.length) this.preparePending(pending, epoch);
      } catch (error) {
        if (!this._detached && epoch === this._epoch) this.setData({ error:error.message });
      } finally { if (!this._detached && epoch === this._epoch) this.setData({loading:false}); }
    },
    async preparePending(pending, epoch) {
      const active = () => !this._detached && this.data.mode === 'edit' && this.data.canManage && this._epoch === epoch;
      for (const row of pending) {
        if (!active()) return;
        try {
          const {result} = await home.prepareDraft(row.slot);
          if (!result?.ready || !active()) continue;
          const latest = await home.drafts();
          if (!active()) return;
          const wasEmpty = !this.data.releaseDrafts.length;
          this.setData({releaseDrafts:latest.drafts,pendingReleases:latest.pending});
          if (wasEmpty && !this._editedDraft && !this.data.saving) this.chooseDraft();
        } catch (_) { /* Keep the version available on the next visit. */ }
      }
    },
    async chooseDraft(event) {
      if (this.data.saving || !this.data.canManage) return;
      if (event && this._editedDraft) {
        const {confirm} = await wx.showModal({title:'切换草稿？', content:'本次尚未发布的编辑将丢失。'});
        if (!confirm || this._detached || this.data.saving || !this.data.canManage) return;
      }
      this._editedDraft = false;
      const id = event?.currentTarget.dataset.id;
      const selected = id === undefined ? this.data.releaseDrafts[0] : this.data.releaseDrafts.find(row => row.id === id);
      this.setData({draft: selected ? {...selected} : {id:newId(), revision:0, title:'', body:'', pinned:false}, formError:''});
    },
    onMail(event) { this._editedDraft = true; this.setData({'draft.sendMail':event.detail.value}); },
    async discardRelease() {
      const draft = this.data.draft;
      if (!this.data.canManage || this.data.saving || !draft?.stream) return;
      const {confirm} = await wx.showModal({title:'丢弃版本草稿？', content:'成员不会收到这条更新。', confirmText:'丢弃'});
      if (!confirm || this._detached || draft.id !== this.data.draft?.id) return;
      this.setData({saving:true});
      try {
        await home.discard(draft);
        if (!this._detached) { this.setData({saving:false}); await this.loadAnnouncements(); }
      } catch (error) { if (!this._detached) this.setData({formError:error.message}); }
      finally { if (!this._detached) this.setData({saving:false}); }
    },
    editAnnouncement() {
      if (!this.data.canManage || !this.data.selected || this.data.saving) return;
      this.setData({ mode: 'edit', draft: { ...this.data.selected }, formError: '', error: '' });
    },
    onTitle(event) { this._editedDraft = true; this.setData({ 'draft.title': event.detail.value }); },
    onBody(event) { this._editedDraft = true; this.setData({ 'draft.body': event.detail.value }); },
    onPinned(event) { this._editedDraft = true; this.setData({ 'draft.pinned': event.detail.value }); },
    async saveAnnouncement() {
      if (!this.data.canManage || !this.data.draft || this.data.saving) return;
      const item = this.data.draft;
      if (!item.title.trim() || item.title.trim().length > 80 || !item.body.trim() || item.body.trim().length > 10000) {
        this.setData({ formError: '标题需1至80字，正文需1至10000字。' }); return;
      }
      this.setData({ saving: true, formError: '' });
      try {
        await home.save({ id: item.id, revision: item.revision, title: item.title, body: item.body, pinned: item.pinned,
          ...(item.stream ? {stream:item.stream, token:item.token, sendMail:item.sendMail} : {}) });
        if (this._detached) return;
        wx.showToast({ title: item.revision ? '公告已更新' : '公告已发布', icon: 'success' });
        this.setData({ draft: null });
        await this.openDetail(item.id);
      } catch (error) { if (!this._detached) this.setData({ formError: error.message }); }
      finally { if (!this._detached) this.setData({ saving: false }); }
    },
    async withdrawAnnouncement() {
      if (!this.data.canManage || !this.data.selected || this.data.saving) return;
      this.setData({ saving: true });
      try {
        const result = await wx.showModal({ title: '撤下公告', content: '确定撤下这条公告？', confirmText: '撤下', confirmColor: '#ad4037' });
        if (!result.confirm || this._detached) return;
        await home.withdraw(this.data.selected);
        if (this._detached) return;
        wx.showToast({ title: '公告已撤下', icon: 'success' });
        this.setData({ saving: false });
        await this.loadAnnouncements();
      } catch (error) { if (!this._detached) wx.showToast({ title: error.message, icon: 'none' }); }
      finally { if (!this._detached) this.setData({ saving: false }); }
    },
    async backToList() {
      if (this.data.saving) return;
      if (this.data.mode === 'edit') {
        const result = await wx.showModal({ title: '放弃编辑', content: '确定放弃本次编辑？', confirmText: '放弃' });
        if (!result.confirm || this._detached) return;
      }
      this.setData({ draft: null });
      return this.loadAnnouncements();
    }
  }
}));
