Component({
  properties: {flowId:String, hint:String, nested:Boolean},
  methods: {
    skipAll() { require('../../utils/skip-guide')(); },
    leave() {
      if (this._leaving) return;
      if (this.data.nested) return wx.navigateBack();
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
