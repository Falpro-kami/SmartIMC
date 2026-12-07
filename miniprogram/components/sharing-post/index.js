const { weeklyCovers } = require('../../services/home-previews');
const sharing = require('../../services/sharing');
Component({
  properties: { practiceFlow: String, post: { type: Object, value: null, observer: 'changed' } },
  data: { image: '', ratio: 112 },
  lifetimes: {
    ready() {
      this._observer = this.createIntersectionObserver();
      this._observer.relativeToViewport({ top: 24, bottom: 48 }).observe('.post', entry => {
        this._visible = entry.intersectionRatio > 0;
        if (this._visible) this.loadCover();
      });
    },
    detached() { this._ended = true; this._observer?.disconnect(); }
  },
  methods: {
    changed(post) {
      const key = post?.id + ':' + post?.cover?.id;
      if (key === this._key) return;
      this._key = key;
      this.setData({ image: '', ratio: 112 });
      if (this._visible) this.loadCover();
    },
    async loadCover() {
      if (this.data.practiceFlow) return;
      const post = this.data.post, key = this._key, scope = sharing.identityScope();
      if (!post?.cover || this._ended) return;
      try {
        const image = weeklyCovers.peek(post.id, post.cover) || await weeklyCovers.load(post.id, post.cover);
        if (!this._ended && this._key === key && sharing.identityScope() === scope) this.setData({ image });
      } catch (_) { /* The title still opens the article if a cover cannot load. */ }
    },
    resize(event) {
      const { width, height } = event.detail;
      if (width && height) this.setData({ ratio: Math.max(65, Math.min(152, Math.round(100 * height / width))) });
    },
    open() {
      if (this.data.practiceFlow) return this.triggerEvent('practiceopen');
      wx.navigateTo({ url: '/pages/module/index?id=weekly-sharing&task=' + this.data.post.id });
    }
  }
});
