const {place, actionLabel} = require('../../practice/callout');

Component({
  properties: {focus:String, flow:String, label:String, anchor:Object, avoid:Object},
  data: {placement:null, caption:''},
  observers: {'focus,flow,label,anchor,avoid':function() { this.refresh(); }},
  lifetimes: {
    ready() {
      this._page = getCurrentPages().slice(-1)[0];
      this._owner = this.selectOwnerComponent() || this._page;
      this.resume();
    },
    detached() { this.pause(); }
  },
  pageLifetimes: {
    show() { if (this._page) this.resume(); },
    hide() { this.pause(); },
    resize() { this.refresh(); }
  },
  methods: {
    resume() {
      this._visible = true;
      if (!this.data.anchor) this._page._practiceCallout = this;
      this.refresh();
    },
    pause() {
      this._visible = false;
      this._epoch = (this._epoch || 0) + 1;
      if (this._page?._practiceCallout === this) this._page._practiceCallout = null;
      clearTimeout(this._timer);
      clearTimeout(this._settle);
      this._timer = null;
      if (this.data.placement) this.setData({placement:null});
    },
    refresh() {
      if (!this._visible) return;
      this.schedule();
      // Read again after entry animations and native input layout settle.
      clearTimeout(this._settle);
      this._settle = setTimeout(() => this.schedule(), 260);
    },
    schedule() {
      if (!this._visible || this._timer != null) return;
      this._timer = setTimeout(() => { this._timer = null; this.measure(); }, 20);
    },
    measure() {
      const epoch = this._epoch = (this._epoch || 0) + 1;
      const {anchor, avoid, label, flow, focus} = this.data;
      const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
      const show = (targets, header, clip, card) => {
        if (!this._visible || this._epoch !== epoch) return;
        const top = Math.max(0, header?.bottom || 0);
        let placement = null, caption = '';
        for (const target of targets || []) {
          if (target.disabled || (clip && (target.bottom <= clip.top || target.top >= clip.bottom))) continue;
          caption = target.dataset?.guideLabel || label || actionLabel(focus, flow);
          placement = place(target, caption, win.windowWidth, win.windowHeight, top, card || avoid);
          if (placement) break;
        }
        const old = this.data.placement;
        if (old?.side !== placement?.side || old?.style !== placement?.style || old?.arrow !== placement?.arrow || this.data.caption !== caption)
          this.setData({placement, caption});
      };
      if (anchor) {
        this._owner.createSelectorQuery().select('.card').boundingClientRect(card => show([anchor], null, null, card)).exec();
        return;
      }
      const query = wx.createSelectorQuery().in(this._owner);
      query.selectAll('.guide-target').fields({rect:true,size:true,dataset:true,properties:['disabled']});
      if (focus === 'openSource') query.select('.panel-scroll').boundingClientRect();
      query.in(this._page).select('#flow-practice').boundingClientRect();
      query.exec(results => show(results[0],results[results.length-1],focus === 'openSource' ? results[1] : null));
    }
  }
});
