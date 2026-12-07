const preferences = require('../../services/assistant-preferences');
const WIDTH = 94;
const HEIGHT = 44;
const MARGIN = 8;
const TAB_HEIGHT = 70;
const DRAG_THRESHOLD = 8;
const clamp = (value, lower, upper) => Math.min(upper, Math.max(lower, value));

function point(touch) {
  const x = touch.clientX ?? touch.pageX;
  const y = touch.clientY ?? touch.pageY;
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

Component({
  data: { visible: false, opened: false, leftDocked: false, headerBottom: 0, dragging: false, x: 0, y: 0, width: WIDTH, height: HEIGHT },
  lifetimes: {
    attached() { this.place(); },
    detached() { this._gesture = null; clearTimeout(this._openTimer); clearTimeout(this._closeTimer); }
  },
  pageLifetimes: {
    show() { this.place(); },
    hide() { if (!this._attachmentPickerOpen && !this.data.practiceFlow) this.closeChat(); this.cancelDrag(); },
    resize() { this.cancelDrag(); }
  },
  methods: {
    place() {
      const { windowWidth, windowHeight, safeArea, statusBarHeight } = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
      const menu = wx.getMenuButtonBoundingClientRect && wx.getMenuButtonBoundingClientRect();
      const minX = (safeArea && safeArea.left || 0) + MARGIN;
      const maxX = Math.max(minX, Math.min(windowWidth, safeArea && safeArea.right || windowWidth) - MARGIN - WIDTH);
      const navBottom = Math.max(menu && menu.bottom || 0, (statusBarHeight || 0) + 44);
      const minY = (this.data.headerBottom || navBottom + 110) + MARGIN;
      const maxY = Math.min(windowHeight, safeArea && safeArea.bottom || windowHeight) - TAB_HEIGHT - HEIGHT - MARGIN;
      this._bounds = { minX, maxX, minY, maxY };
      const state = preferences.current();
      const gesture = this._gesture;
      const dragging = !!gesture?.moved && maxY >= minY;
      if (dragging) {
        gesture.left = clamp(gesture.left, minX, maxX);
        gesture.top = clamp(gesture.top, minY, maxY);
      }
      const dockedX = state.side === 'left' ? minX : maxX;
      const placement = { visible: state.visible && maxY >= minY, leftDocked: state.side === 'left', dragging,
        x: dragging ? gesture.left : dockedX,
        y: dragging ? gesture.top : Math.round(minY + state.position * (maxY - minY)) };
      if (Object.keys(placement).some(key => this.data[key] !== placement[key])) this.setData(placement);
    },
    setHeaderBottom(bottom) {
      const headerBottom = Math.ceil(bottom);
      if (!Number.isFinite(headerBottom) || headerBottom <= 0 || headerBottom === this.data.headerBottom) return;
      this.setData({ headerBottom }, () => this.place());
    },
    startDrag(event) {
      if (event.touches?.length !== 1 || this._gesture) return;
      const touch = event.touches[0];
      const start = point(touch);
      if (!start) return;
      this._suppressTapUntil = 0;
      this._gesture = { id: touch.identifier, ...start, originX: this.data.x, originY: this.data.y, moved: false };
    },
    trackDrag(gesture, touch) {
      const next = point(touch);
      if (!next) return;
      const dx = next.x - gesture.x;
      const dy = next.y - gesture.y;
      if (!gesture.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      gesture.moved = true;
      const { minX, maxX, minY, maxY } = this._bounds;
      gesture.left = clamp(gesture.originX + dx, minX, maxX);
      gesture.top = clamp(gesture.originY + dy, minY, maxY);
    },
    moveDrag(event) {
      const gesture = this._gesture;
      const touch = gesture && event.touches?.find(item => item.identifier === gesture.id);
      if (!touch) return;
      this.trackDrag(gesture, touch);
      if (gesture.moved && !gesture.writing) this.renderDrag(gesture);
    },
    renderDrag(gesture) {
      if (this._gesture !== gesture || (this.data.dragging && this.data.x === gesture.left && this.data.y === gesture.top)) return;
      gesture.writing = true;
      const { left, top } = gesture;
      this.setData({ dragging:true, x:left, y:top }, () => {
        gesture.writing = false;
        if (left !== gesture.left || top !== gesture.top) this.renderDrag(gesture);
      });
    },
    endDrag(event) {
      const gesture = this._gesture;
      if (!gesture) return;
      const touch = event.changedTouches?.find(item => item.identifier === gesture.id);
      if (!touch && event.touches?.some(item => item.identifier === gesture.id)) return;
      this._gesture = null;
      if (touch) this.trackDrag(gesture, touch);
      if (!gesture.moved) { this.openChat(); return; }
      this._suppressTapUntil = Date.now() + 350;
      const { minX, maxX, minY, maxY } = this._bounds;
      preferences.update({ side: gesture.left < (minX + maxX) / 2 ? 'left' : 'right',
        position: maxY > minY ? (gesture.top - minY) / (maxY - minY) : preferences.current().position });
      this.place();
    },
    cancelDrag() {
      if (this._gesture?.moved) this._suppressTapUntil = Date.now() + 350;
      this._gesture = null;
      this.place();
    },
    openPractice(done) {
      this._practiceDone = done;
      this.setData({practiceFlow:'chat',opened:true,closing:false,dragging:false});
    },
    openChat() {
      if (!this.data.visible || this.data.opened || this._gesture?.moved || this._suppressTapUntil > Date.now()) return;
      this._gesture = null;
      this._openTimer = setTimeout(() => {
        if (!this.data.opened) return;
        this.closeChat();
        wx.navigateTo({ url: '/pages/assistant/index',
          fail: () => wx.showToast({ title: '助手暂时无法打开，请重试', icon: 'none' }) });
      }, 1800);
      this.setData({ opened: true, dragging: false });
    },
    panelReady() { clearTimeout(this._openTimer); },
    attachmentPicker(event) { this._attachmentPickerOpen = event.detail.active; },
    collapsePanel() {
      if (!this.data.opened || this.data.closing) return;
      clearTimeout(this._openTimer);
      this.setData({ closing: true });
      this._closeTimer = setTimeout(() => this.closeChat(), require('../../services/motion-preference').current() ? 355 : 0);
    },
    endPractice() {
      this._practiceDone = null;
      this.closeChat();
    },
    closeChat() {
      clearTimeout(this._closeTimer);
      clearTimeout(this._openTimer);
      if (this.data.opened) this.setData({ opened: false, closing: false, practiceFlow:'' });
      const done = this._practiceDone;
      this._practiceDone = null;
      if (done) done();
    }
  }
});
