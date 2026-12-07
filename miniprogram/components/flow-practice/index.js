const access = require('../../services/access');
const { available } = require('../../utils/quick-guide');

Component({
  properties: { flowId: String },
  data: { loading:true, stage:0, total:0, answers:[], value:'', valid:false },
  lifetimes: {
    ready() { this.load(); },
    detached() { this._closed = true; }
  },
  methods: {
    async load() {
      this.setData({loading:true, error:''});
      try {
        const {member} = await access.get();
        if (this._closed) return;
        const item = available(member).find(f => f.id === this.data.flowId);
        if (!item) { this.setData({loading:false, error:'当前身份没有此流程的体验权限。'}); return; }
        this._flow = item;
        this._fields = {};
        wx.setNavigationBarTitle({title:item.title});
        this.setData({loading:false, title:item.title, total:item.screens.length});
        this.show(0);
      } catch (_) {
        if (!this._closed) this.setData({loading:false, error:'暂时无法确认成员身份，请重试。'});
      }
    },
    show(index) {
      const flow = this._flow, screen = flow.screens[index];
      const answers = Object.entries(this._fields).filter(([label]) => label !== screen?.field?.label);
      if (!screen) {
        this.setData({done:true, receipt:flow.receipt, answers, stage:index});
        return;
      }
      const field = screen.field || null, value = field ? this._fields[field.label] ?? field.initial ?? '' : '';
      const rows = typeof screen.rows === 'function' ? screen.rows(this._fields) : screen.rows;
      this.setData({stage:index, done:false, heading:screen.heading, hint:screen.hint, action:screen.action,
        field, value, rows, answers, valid:!field || !!value.trim()});
    },
    change(e) { const value = e.detail.value; this.setData({value,valid:!!value.trim()}); },
    choose(e) {
      const value = e.currentTarget.dataset.value;
      if (this.data.field?.options?.includes(value)) this.setData({value, valid:true});
    },
    advance() {
      if (!this._flow || this.data.done || !this.data.valid) return;
      if (this.data.field) this._fields[this.data.field.label] = this.data.value.trim();
      this.show(this.data.stage + 1);
    },
    previous() { if (this.data.stage > 0) this.show(this.data.stage - 1); },
    leave() {
      if (this._leaving) return;
      this._leaving = true;
      const pages = getCurrentPages(), channel = pages[pages.length-1]?.getOpenerEventChannel?.();
      const id = this.data.flowId;
      channel?.emit('practiceReturn',{id,advance:true});
      wx.navigateBack({ fail: () => {
        channel?.emit('practiceReturn',{id,advance:false});
        wx.showToast({title:'返回失败，请重试',icon:'none'});
      }, complete: () => { this._leaving = false; } });
    }
  }
});
