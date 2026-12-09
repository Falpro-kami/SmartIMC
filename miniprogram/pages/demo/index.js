const { demoGroups, demos } = require('../../utils/quick-guide');
Page({
  data: { groups:demoGroups },
  onShow() {
    const next = this._next;
    this._next = undefined;
    this._index = undefined;
    if (next !== undefined) wx.nextTick(() => this.launch(next));
  },
  choose(event) {
    this.launch(demos.findIndex(item => item.id === event.currentTarget.dataset.id));
  },
  launch(index) {
    const item = demos[index];
    if (!item || this._index !== undefined || getCurrentPages().slice(-1)[0] !== this) return;
    this._index = index;
    wx.navigateTo({
      url:item.url + (item.url.includes('?') ? '&' : '?') + 'practice=' + item.id,
      fail:() => {
        this._index = undefined;
        wx.showToast({title:'演示打开失败，请重试',icon:'none'});
      }
    });
  },
  currentStep() {
    const item = demos[this._index];
    if (item) return {id:item.id, number:this._index + 1, demo:true, last:this._index === demos.length - 1};
  },
  move(direction, expectedFlow) {
    const step = this.currentStep();
    if (!step || this._moving || (expectedFlow && expectedFlow !== step.id)) return;
    const pages = getCurrentPages();
    const delta = pages.length - 1 - pages.indexOf(this);
    if (delta < 1 || delta >= pages.length) return;
    const index = direction === 'end' ? -1 : this._index + (direction === 'previous' ? -1 : 1);
    this._next = demos[index] ? index : undefined;
    this._moving = true;
    wx.navigateBack({delta, fail:() => { this._next = undefined; }, complete:() => { this._moving = false; }});
  },
  exit() {
    if (getCurrentPages().length > 1) wx.navigateBack();
    else wx.switchTab({url:'/pages/index/index'});
  }
});
