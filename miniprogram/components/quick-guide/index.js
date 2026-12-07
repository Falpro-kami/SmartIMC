const access = require('../../services/access');
const { stepsFor } = require('../../utils/quick-guide');
const {entryLabel} = require('../../practice/callout');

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
  pageLifetimes: { hide() { this.clearPresencePreview(); }, resize() { this.align(); } },
  methods: {
    noop() {},
    clearPresencePreview() {
      this._previewHeader?.clearPresencePreview();
      this._previewHeader = null;
      if (this.data.presencePreview) this.setData({presencePreview:''});
    },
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
        const index = steps.findIndex(step => step.id === selected.id);
        tour.index = index < 0 ? 0 : index;
      }
      if (this._practicingChat && currentPage().selectComponent('#assistant-bubble')?.data?.practiceFlow === 'chat') return;
      this._practicingChat = false;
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
      if (tour.steps[previous].id === 'presence' && previous !== index) {
        this.clearPresencePreview();
      }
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
      this.setData({ step, number: tour.index + 1, total: tour.steps.length, fallback:false, ring: '', calloutAnchor:null, position: 'lower' },
        () => this.measure(step, epoch, 0));
    },
    measure(step, epoch, attempt) {
      if (epoch !== this._epoch || !this.visible()) return;
      const page = currentPage(), header = ['messages', 'presence'].includes(step.target), bubble = step.target === 'assistant';
      const owner = header ? page.selectComponent('#guide-header') : bubble ? page.selectComponent('#assistant-bubble') : page;
      const retry = () => {
        if (attempt < 8) this._timer = setTimeout(() => this.measure(step, epoch, attempt + 1), 90);
        else if (step.id !== 'finish') this.setData({fallback:true});
      };
      if (!owner) { retry(); return; }
      const q = header || bubble ? owner.createSelectorQuery() : wx.createSelectorQuery();
      q.select(step.target === 'presence' ? '.presence-toggle' : header ? '.notification-button' : bubble ? '.assistant-bubble' : '#guide-' + step.target).boundingClientRect();
      if (!header) q.select('#guide-header').boundingClientRect();
      q.selectViewport().scrollOffset();
      q.exec(values => {
        if (epoch !== this._epoch || !this.visible()) return;
        const rect = values[0];
        if (!rect || !rect.height) { retry(); return; }
        const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
        const height = win.windowHeight, sticky = header || bubble ? 0 : Math.max(0, values[1]?.bottom || 0);
        if (!header && !bubble && attempt < 2 && (rect.top < sticky + 6 || rect.bottom > height - 74)) {
          const scroll = values[2]?.scrollTop || 0;
          wx.pageScrollTo({ scrollTop: Math.max(0, scroll + rect.top - sticky - 16), duration: 0, complete: retry });
          return;
        }
        const top = Math.max(rect.top - 3, sticky), bottom = Math.min(rect.bottom + 3, height);
        if (bottom <= top) { retry(); return; }
        const left = Math.max(3, rect.left - 3), right = Math.min(win.windowWidth - 3, rect.left + rect.width + 3);
        this.setData({ ring: 'left:' + left + 'px;top:' + top + 'px;width:' +
          (right - left) + 'px;height:' + (bottom - top) + 'px;',
          calloutAnchor:{left, right, top, bottom, width:right-left, height:bottom-top},
          calloutLabel:entryLabel(step.target),
          position: top - 64 > height - bottom ? 'upper' : 'lower' });
      });
    },
    async enter() {
      if (!tour || this._switching || this._opening || !this.visible()) return;
      const session = tour, step = session.steps[session.index];
      if (step.id === 'finish') return this.finish();
      if (step.id === 'presence') {
        const header = currentPage().selectComponent('#guide-header');
        if (!header) return;
        const selected = await header.previewPresence();
        if (selected && tour === session && this.currentStep()?.id === 'presence' && this.visible()) {
          this._previewHeader = header;
          header.setData({practicePresence:selected});
          this.setData({presencePreview:selected});
        }
        return;
      }
      if (step.id === 'chat') {
        const bubble = currentPage().selectComponent('#assistant-bubble');
        if (bubble?.openPractice) {
          this._practicingChat = true;
          this.setData({step:null, ring:''});
          bubble.openPractice(() => {
            this._practicingChat = false;
            if (tour === session && this.visible()) this.move('next');
          });
          return;
        }
      }
      this._opening = true;
      wx.navigateTo({ url: step.url + (step.url.includes('?') ? '&' : '?') + 'practice=' + step.id,
        fail: () => wx.showToast({ title: '打开失败，请重试', icon: 'none' }),
        complete: () => {
          this._opening = false;
          const pending = this._afterOpen;
          this._afterOpen = null;
          if (pending && pending.page === currentPage() && tour === session) this.move(pending.direction, step.id);
        } });
    },
    currentStep() {
      if (!tour) return null;
      return { id:tour.steps[tour.index].id, number:tour.index + 1 };
    },
    move(direction, expectedFlow) {
      const session = tour;
      if (!session || this._switching || (expectedFlow && expectedFlow !== this.currentStep().id)) return;
      if (this._opening) {
        if (!this.visible()) this._afterOpen = {direction, page:currentPage()};
        return;
      }
      const previous = session.index, last = session.steps.length - 1;
      if (previous === last) return;
      const index = {previous:previous-1, next:previous+1, end:last}[direction];
      if (!Number.isInteger(index) || index < 0 || index > last) return;
      if (this._practicingChat) {
        this._practicingChat = false;
        const tab = getCurrentPages().find(page => page.route === routeFor(this.data.tab));
        tab?.selectComponent('#assistant-bubble')?.endPractice();
      }
      if (this.visible()) return this.go(index);
      session.index = index;
      this._switching = true;
      const targetTab = session.steps[index].tab, pages = getCurrentPages();
      const callbacks = {
        fail:() => { if (tour === session) session.index = previous; wx.showToast({title:'切换流程失败，请重试',icon:'none'}); },
        complete:() => { this._switching = false; if (tour === session && session.index === index && this.visible()) this.showStep(); }
      };
      if (pages.length > 1 && pages[0].route === routeFor(targetTab)) {
        wx.navigateBack({delta:pages.length - 1, ...callbacks});
      } else {
        wx.switchTab({url:'/' + routeFor(targetTab), ...callbacks});
      }
    },
    finish() {
      if (!tour || !this.visible() || this.data.step?.id !== 'finish' || tour.steps[tour.index]?.id !== 'finish') return;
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
