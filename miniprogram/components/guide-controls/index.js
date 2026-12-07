const { controller } = require('../../utils/guide-navigation');
Component({
  properties: { number: Number, highlightNext: Boolean },
  data: { position: 1 },
  lifetimes: {
    ready() { this.setData({position: controller()?.currentStep()?.number || 1}); }
  },
  methods: {
    move(event) { controller()?.move(event.currentTarget.dataset.direction); }
  }
});
