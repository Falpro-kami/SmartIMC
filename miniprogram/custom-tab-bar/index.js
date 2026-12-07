const motion = require('../services/motion-preference');
const tabs = require('../config/tabs');
const membership = require('../services/membership');

let previousTab = -1;

Component({
  data: { selected: 0, list: tabs, authorized: false },
  lifetimes: { attached() { this._unsubscribeMotion = motion.subscribe(enabled => this.setData({motionStyle:enabled ? '' : motion.offStyle})); this.syncRoute(); this._unsubscribe = membership.subscribe(state => this.setData({ authorized: state.approved })); }, detached() { this._unsubscribeMotion?.(); if (this._unsubscribe) this._unsubscribe(); } },
  pageLifetimes: { show() { this.syncRoute(); }, hide() { this.setData({ moving:false }); } },
  methods: {
    syncRoute() {
      const pages = getCurrentPages();
      const current = pages[pages.length - 1];
      const selected = current ? tabs.findIndex(tab => tab.pagePath === current.route) : -1;
      if (selected < 0) return;
      if (previousTab >= 0 && previousTab !== selected) {
        const delta = previousTab - selected;
        current.setData({ tabOffset:delta < 0 ? 32 : -32 });
        this.setData({ selected, moving:true, offset:delta * 100 / tabs.length });
      } else {
        this.setData({ selected });
      }
      previousTab = selected;
    },
    switchTab(event) {
      if (!this.data.authorized) return;
      const index = Number(event.currentTarget.dataset.index);
      if (!Number.isInteger(index) || !tabs[index] || index === this.data.selected || this._switching) return;
      this._switching = true;
      wx.switchTab({
        url: '/' + tabs[index].pagePath,
        fail() { wx.showToast({ title: '页面切换失败，请重试', icon: 'none' }); },
        complete: () => { this._switching = false; }
      });
    }
  }
});
