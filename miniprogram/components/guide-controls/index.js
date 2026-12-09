const { controller } = require('../../utils/guide-navigation');
Component({
  properties: { number: Number, highlightNext: Boolean },
  data: { position: 1 },
  lifetimes: {
    ready() {
      const step = controller()?.currentStep();
      this.setData({position:step?.number || 1, demo:!!step?.demo, last:!!step?.last});
    }
  },
  methods: {
    move(event) { controller()?.move(event.currentTarget.dataset.direction); }
  }
});
