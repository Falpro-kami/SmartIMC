const membership = require('../services/membership');
const motion = require('../services/motion-preference');
function syncMotion(page, enabled) {
  const motionStyle = enabled ? (page._memberVisible === false ? '--imc-loop-state:paused;' : '') : motion.offStyle;
  if (page.data.motionEnabled !== enabled || page.data.motionStyle !== motionStyle) {
    page.setData({ motionEnabled:enabled, motionStyle });
  }
}
function wrap(definition, service = membership) {
  const wrapped = { ...definition, data: { ...definition.data, membershipAllowed: false } };
  const activate = page => {
    if (!page._memberVisible || page._memberActive || page._memberUnloaded) return;
    page._memberActive = true;
    page.setData({ membershipAllowed: true });
    if (page.data.practiceFlow) return require('../practice/page').activate(page, definition);
    if (typeof getApp === 'function' && service === membership)
      require('../services/update-notice').check(getApp()?.globalData, service);
    if (!page._memberLoaded) {
      page._memberLoaded = true;
      page._memberEverLoaded = true;
      if (definition.onLoad) definition.onLoad.call(page, page._memberOptions || {});
    }
    return definition.onShow && definition.onShow.call(page);
  };
  wrapped.onLoad = function(options) {
    this._unsubscribeMotion = motion.subscribe(enabled => syncMotion(this, enabled));
    this._memberOptions = options;
    if (options?.practice) {
      this.setData({practiceFlow:options.practice});
    }
  };
  wrapped.onShow = function() {
    this._memberVisible = true;
    syncMotion(this, motion.current());
    this._memberActive = false;
    if (this.data.practiceFlow && typeof getCurrentPages === 'function') {
      const step = require('./guide-navigation').controller()?.currentStep();
      if (step?.demo) {
        const flow = require('./quick-guide').demoFlow(step.id, this.route, this._memberOptions);
        if (flow) {
          // Only this page's rehearsal template is visible. Never activate membership or live hooks.
          this._memberActive = true;
          this.setData({membershipAllowed:true});
          return require('../practice/page').activate(this, definition, flow);
        }
      }
    }
    this._memberChecking = !service.current().approved;
    this.setData({ membershipAllowed: service.current().approved });
    if (!this._memberUnsubscribe) this._memberUnsubscribe = service.subscribe(state => {
      if (this._memberUnloaded) return;
      this._memberAllowed = state.approved;
      if (!state.approved) {
        if (state.phase !== 'checking') this._memberLoaded = false;
        this.setData({ membershipAllowed: false });
        if (this._memberActive && (!this.data.practiceFlow || this._practiceInbox) && definition.onHide) definition.onHide.call(this);
        this._memberActive = false;
      } else if (this._memberVisible && !this._memberChecking) activate(this);
    });
    return service.ensure().then(state => { this._memberChecking = false; return state.approved && this._memberAllowed ? activate(this) : undefined; });
  };
  wrapped.onHide = function() {
    this._memberVisible = false;
    syncMotion(this, motion.current());
    if (this._memberActive && (!this.data.practiceFlow || this._practiceInbox) && definition.onHide) definition.onHide.call(this);
    this._memberActive = false;
  };
  wrapped.onUnload = function() {
    this._memberUnloaded = true;
    this._unsubscribeMotion?.();
    if (this._memberUnsubscribe) this._memberUnsubscribe();
    if ((this._memberEverLoaded || this._practiceInbox) && definition.onUnload) definition.onUnload.call(this);
  };
  for (const [name, method] of Object.entries(definition)) {
    if (typeof method !== 'function' || !['onReachBottom', 'onPullDownRefresh', 'onShareAppMessage', 'onReady'].includes(name)) continue;
    wrapped[name] = function(...args) {
      if (this.data.practiceFlow && name === 'onPullDownRefresh') return wx.stopPullDownRefresh();
      if (this.data.membershipAllowed && this._memberActive && !this.data.practiceFlow) return method.apply(this, args);
    };
  }
  for (const [name, handler] of Object.entries(definition)) {
    if (typeof handler !== 'function' || wrapped[name] !== handler || ['onLoad','onShow','onHide','onUnload'].includes(name)) continue;
    wrapped[name] = function (...args) {
      if (!this.data.practiceFlow || this._practiceInbox) return handler.apply(this, args);
      if (this.data.practiceReady) return require('../practice/page').interact(this, name, args[0]);
    };
  }
  wrapped.onPracticeGuide = function(event) {
    if (this.data.practiceFlow && event.detail?.hint)
      this.setData({practiceHint:event.detail.hint, practiceHighlightNext:!!event.detail.highlightNext});
  };
  wrapped.onPageScroll = function(event) {
    this._practiceCallout?.schedule();
    if (!this.data.practiceFlow) return definition.onPageScroll?.call(this, event);
  };
  return wrapped;
}
module.exports = wrap;
