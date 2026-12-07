const {controller} = require('../../utils/guide-navigation');
Component({
  properties: {flowId:String, hint:String, nested:Boolean, highlightNext:Boolean},
  data: {contextHint:''},
  observers: {nested() { this.updateContext(); }},
  lifetimes: {ready() { this.updateContext(); }},
  methods: {
    updateContext() {
      const root = this.data.nested && controller()?.currentStep()?.id;
      const hint = root === 'inbox' ? '已打开这条消息对应的事项。看完详情，点「下一流程」继续。'
        : root === 'chat' ? '这里是回答引用的设备记录。核对位置后，点「下一流程」继续。' : '';
      if (hint !== this.data.contextHint) this.setData({contextHint:hint});
    }
  }
});
