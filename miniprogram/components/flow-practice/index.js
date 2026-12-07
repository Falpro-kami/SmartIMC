const {controller} = require('../../utils/guide-navigation');
Component({
  properties: {flowId:String, hint:String, nested:Boolean},
  data: {contextHint:''},
  lifetimes: {ready() {
    if (!this.data.nested) return;
    const root = controller()?.currentStep()?.id;
    if (root === 'inbox') this.setData({contextHint:'已打开这条消息对应的事项。看完详情，点「下一流程」继续。'});
    if (root === 'chat') this.setData({contextHint:'这里是回答引用的设备记录。核对位置后，点「下一流程」继续。'});
  }}
});
