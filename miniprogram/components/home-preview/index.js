const previews = require('../../services/home-previews');
Component({
  properties: { motionEnabled:{type:Boolean, value:true} },
  data: { slides: previews.slides(), current: 0, autoplay: true, error: '' },
  lifetimes: {
    attached() { this._visible = true; this.startLive(); this.restoreSlides(); this.load(); },
    detached() { this._detached = true; this._epoch = (this._epoch || 0) + 1; this.stopLive(); }
  },
  pageLifetimes: {
    show() { this._visible = true; this.setData({ autoplay: true }); this.startLive(); this.restoreSlides(); if (this._initialized) this.load(); },
    hide() { this._visible = false; this._epoch = (this._epoch || 0) + 1; this.setData({ autoplay: false }); this.stopLive(); }
  },
  methods: {
    startLive() {
      this.checkIdentity();
      if (!this._unsubscribe) this._unsubscribe = previews.subscribe(() => this.load(true));
      if (!this._unsubscribeMembers) this._unsubscribeMembers = previews.subscribeMembers(() => {
        this.checkIdentity(); this.load(true);
      });
    },
    checkIdentity() {
      const scope = previews.identityScope();
      previews.challengeCovers.synchronize(); previews.weeklyCovers.synchronize();
      if (this._scope !== undefined && this._scope !== scope) {
        this._epoch = (this._epoch || 0) + 1;
        this._items = null; previews.forget(); this.setData({ slides: previews.slides(), current: 0 });
      }
      this._scope = scope;
    },
    stopLive() {
      if (this._unsubscribe) this._unsubscribe();
      if (this._unsubscribeMembers) this._unsubscribeMembers();
      this._unsubscribe = this._unsubscribeMembers = null;
    },
    restoreSlides() {
      const saved = previews.restore();
      if (saved) this.present(saved.items, saved.currentId, '');
    },
    present(items, currentId, error) {
      const slides = previews.slides(items);
      for (const row of slides) if (row.cover) {
        const covers = row.type === 'challenge' ? previews.challengeCovers : previews.weeklyCovers;
        row.image = covers.peek(row.id, row.cover) || row.image;
      }
      const current = Math.max(0, slides.findIndex(row => row.id === currentId));
      this._items = items;
      const patch = {};
      if (JSON.stringify(slides) !== JSON.stringify(this.data.slides)) patch.slides = slides;
      if (this.data.current !== current) patch.current = current;
      if (this.data.error !== error) patch.error = error;
      if (Object.keys(patch).length) this.setData(patch);
      previews.remember(items, slides[current]?.id);
    },
    async load(force = false) {
      const epoch = this._epoch = (this._epoch || 0) + 1;
      try {
        const result = await previews.load(force === true);
        if (this._detached || !this._visible || epoch !== this._epoch) return;
        this.present(result.items, this.data.slides[this.data.current]?.id, result.warning || '');
        this._initialized = true; this.loadVisibleCovers();
      } catch (error) {
        if (!this._detached && this._visible && epoch === this._epoch) {
          this._items = null; previews.forget(); this.setData({ slides: previews.slides(), current: 0, error: error.message || '分享预览暂时无法加载。' });
          this._initialized = true;
        }
      }
    },
    async loadCover(row) {
      if (!row || !row.cover || this._detached || !this._visible) return;
      this._pending = this._pending || new Set();
      if (this._pending.has(row.cover.id)) return;
      const shared = row.type === 'challenge';
      const existing = shared ? previews.challengeCovers.peek(row.id, row.cover) : previews.weeklyCovers.peek(row.id, row.cover);
      if (existing && row.image === existing) return;
      const pending = this._pending, epoch = this._epoch; pending.add(row.cover.id);
      try {
        const path = existing || await previews.download(row.id, row.cover, row.type);
        if (this._detached || !this._visible || epoch !== this._epoch) { return; }
        const index = this.data.slides.findIndex(item => item.id === row.id && item.cover && item.cover.id === row.cover.id);
        if (index >= 0) this.setData({ ['slides[' + index + '].image']: path });
      } catch (_) { /* The local illustration keeps the card readable if the cover cannot load. */ }
      finally {
        pending.delete(row.cover.id);
        if (!this._detached && this._visible && epoch !== this._epoch) this.loadVisibleCovers();
      }
    },
    loadVisibleCovers() {
      const { slides, current } = this.data;
      this.loadCover(slides[current]); this.loadCover(slides[(current + 1) % slides.length]);
    },
    changeSlide(event) {
      if (!this._visible || event.detail.source === '') return;
      const current = event.detail.current;
      if (!Number.isInteger(current) || current < 0 || current >= this.data.slides.length) return;
      this.setData({ current }); if (this._items) previews.remember(this._items, this.data.slides[current].id); this.loadVisibleCovers();
    },
    retry() { return this.load(true); },
    openSlide(event) {
      const row = this.data.slides.find(item => item.id === event.currentTarget.dataset.id);
      if (!row) return;
      if (row.type === 'challenge') wx.navigateTo({ url: '/pages/module/index?id=ai-challenge' + (/^ce_[a-f0-9]{32}$/.test(row.id) ? '&event=' + row.id : '') });
      else if (row.empty) wx.navigateTo({ url: '/pages/module/index?id=weekly-sharing' });
      else if (/^sh_20\d{6}(?:_[a-f0-9]{32})?$/.test(row.id)) wx.navigateTo({ url: '/pages/module/index?id=weekly-sharing&task=' + row.id });
    }
  }
});
