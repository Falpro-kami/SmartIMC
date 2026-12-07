const access = require('../../services/access');
const { stepsFor } = require('../../utils/quick-guide');

// The three tabs have separate page instances. Keep one cursor while switching tabs.
let tour = null;
const finished = new Set();
const keyFor = id => 'imc:quick-guide:' + id;
const routeFor = tab => 'pages/' + tab + '/index';
function currentPage() { const pages = getCurrentPages(); return pages[pages.length - 1]; }

Component({
  properties: { tab: String, active: { type: Boolean, observer() { if (this._ready) this.refresh(); } } },
  data: { step: null, ring: '', position: 'lower', number: 0, total: 0 },
  lifetimes: {
    ready() { this._ready = true; this.refresh(); },
    detached() { this._ready = false; this._epoch++; clearTimeout(this._timer); }
  },
  pageLifetimes: { resize() { this.align(); } },
  methods: {
    noop() {},
    visible() { return this._ready && this.data.active && currentPage()?.route === routeFor(this.data.tab); },
    async refresh(replay = false) {
      const epoch = this._epoch = (this._epoch || 0) + 1;
      clearTimeout(this._timer);
      if (!this.visible()) { if (this.data.step) this.setData({ step: null }); return; }
      let result;
      try { result = await access.get(); }
      catch (_) { if (replay && this.visible()) wx.showToast({ title: '无法读取身份，请重试', icon: 'none' }); return; }
      if (epoch !== this._epoch || !this.visible()) return;
      const id = result.accountCode, steps = stepsFor(result.member);
      if (!id || !steps.length) { tour = null; this.setData({ step: null }); return; }
      if (tour && tour.id !== id) tour = null;
      if (replay || !tour) {
        if (!replay) {
          if (!result.guidePending) return;
          let seen = finished.has(id);
          try { seen = seen || !!wx.getStorageSync(keyFor(id)); } catch (_) {}
          if (seen) { access.finishGuide(id).catch(() => {}); return; }
        }
        tour = { id, steps, index: 0 };
      } else {
        const selected = tour.steps[tour.index];
        tour.steps = steps;
        const index = steps.findIndex(step => step.tab === selected.tab && step.target === selected.target);
        tour.index = index < 0 ? 0 : index;
      }
      this.go(tour.index);
    },
    replay() { this.refresh(true); },
    align() {
      if (!this.data.step || !this.visible()) return;
      clearTimeout(this._timer);
      this.measure(this.data.step, ++this._epoch, 0);
    },
    go(index) {
      if (!tour || this._switching || !this.visible()) return;
      const previous = tour.index, tab = tour.steps[index].tab;
      tour.index = index;
      if (tab === this.data.tab) { this.showStep(); return; }
      this._switching = true;
      const session = tour;
      wx.switchTab({ url: '/' + routeFor(tab), fail: () => {
        if (tour !== session) return;
        tour.index = previous;
        if (tour.steps[previous].tab !== this.data.tab) tour = null;
        wx.showToast({ title: '页面切换失败，请重试', icon: 'none' });
      }, complete: () => { this._switching = false; } });
    },
    showStep() {
      if (!tour || !this.visible()) return;
      const epoch = ++this._epoch, step = tour.steps[tour.index];
      clearTimeout(this._timer);
      this.setData({ step, number: tour.index + 1, total: tour.steps.length, ring: '', position: 'lower' },
        () => this.measure(step, epoch, 0));
    },
    measure(step, epoch, attempt) {
      if (epoch !== this._epoch || !this.visible()) return;
      const page = currentPage(), header = step.target === 'messages';
      const owner = header ? page.selectComponent('#guide-header') : page;
      const retry = () => {
        if (attempt < 8) this._timer = setTimeout(() => this.measure(step, epoch, attempt + 1), 90);
      };
      if (!owner) { retry(); return; }
      const q = header ? owner.createSelectorQuery() : wx.createSelectorQuery();
      q.select(header ? '.notification-button' : '#guide-' + step.target).boundingClientRect();
      if (!header) q.select('#guide-header').boundingClientRect();
      q.selectViewport().scrollOffset();
      q.exec(values => {
        if (epoch !== this._epoch || !this.visible()) return;
        const rect = values[0];
        if (!rect || !rect.height) { retry(); return; }
        const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
        const height = win.windowHeight, sticky = header ? 0 : Math.max(0, values[1]?.bottom || 0);
        if (!header && attempt < 2 && (rect.top < sticky + 6 || rect.bottom > height - 74)) {
          const scroll = values[2]?.scrollTop || 0;
          wx.pageScrollTo({ scrollTop: Math.max(0, scroll + rect.top - sticky - 16), duration: 0, complete: retry });
          return;
        }
        const top = Math.max(rect.top - 3, sticky), bottom = Math.min(rect.bottom + 3, height);
        if (bottom <= top) { retry(); return; }
        this.setData({ ring: 'left:' + Math.max(3, rect.left - 3) + 'px;top:' + top + 'px;width:' +
          Math.min(rect.width + 6, win.windowWidth - 6) + 'px;height:' + (bottom - top) + 'px;',
          position: top - 64 > height - bottom ? 'upper' : 'lower' });
      });
    },
    back() { if (tour && tour.index > 0) this.go(tour.index - 1); },
    next() {
      if (!tour || this._switching) return;
      if (tour.index === tour.steps.length - 1) this.finish();
      else this.go(tour.index + 1);
    },
    skip() { this.finish(); wx.showToast({ title: '可在「我的 → 使用导览」重看', icon: 'none' }); },
    finish() {
      if (!tour) return;
      const id = tour.id;
      tour = null;
      this._epoch++;
      clearTimeout(this._timer);
      finished.add(id);
      try { wx.setStorageSync(keyFor(id), true); } catch (_) {}
      this.setData({ step: null, ring: '' });
      access.finishGuide(id).catch(() => {});
    }
  }
});
