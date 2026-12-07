const chats = require('../../services/assistant-chats');
const { parseReply } = require('../../utils/assistant-markdown');
const MARGIN = 8;
const TAB_HEIGHT = 70;
const SOURCE_LABELS = {
  knowledge: '团队知识库', equipment: '设备台账', weekly: '周报', sharing: '每周分享', challenge: 'AI 挑战赛',
  finance: '我的报销', leave: '请假记录', approvals: '待审批事项', todos: '我的待办', announcements: '团队公告',
  messages: '我的消息', directory: '团队成员目录', profile: '个人资料', backups: '团队备份'
};
const PHASE_LABELS = { planning: '确定查询范围', generating: '生成回复', inspecting: '分析图片', reading: '读取文件', uploading: '上传文件' };
const turnViews = new WeakMap();

function durationLabel(ms, live = false) {
  const seconds = live ? Math.floor(ms / 1000) : Math.round(ms / 100) / 10;
  const minutes = Math.floor(seconds / 60);
  return minutes ? `${minutes} 分 ${Math.round((seconds % 60) * 10) / 10} 秒` : `${seconds} 秒`;
}

function stageLabel(phase, sources) {
  if (phase === 'searching') {
    const labels = (sources || []).map(source => SOURCE_LABELS[source]).filter(Boolean);
    return labels.length > 2 ? `查询 ${labels.length} 个来源` : labels.length ? `查询${labels.join('、')}` : '查询资料';
  }
  return PHASE_LABELS[phase] || '';
}

function presentTurn(turn) {
  const cached = turnViews.get(turn);
  if (cached) return cached;
  const markdown = parseReply(turn.reply);
  const steps = (turn.activity?.steps || []).map((step, index) => {
    const unavailable = { inspecting: '暂时无法读取图片', reading: '暂时无法读取文件' }[step.phase] || '暂时无法查询';
    const statuses = { unavailable, partial: '部分查询失败', empty: '未找到匹配记录' };
    const count = Number.isSafeInteger(step.matchCount) && step.matchCount > 0 ? `匹配 ${step.matchCount} 条设备记录` : '';
    return { key: index, label: stageLabel(step.phase, step.source ? [step.source] : []),
      duration: durationLabel(step.durationMs), detail: [statuses[step.status], count].filter(Boolean).join(' · ') };
  });
  const view = { ...turn, replyBlocks: markdown.blocks,
    duration: turn.activity ? durationLabel(turn.activity.durationMs) : '', ...(steps.length ? { steps } : {}) };
  turnViews.set(turn, view);
  return view;
}

Component(require('../../practice/component')('assistant-panel', {
  properties: { floating: Boolean, closing: Boolean, leftDocked: Boolean, headerBottom: Number,
    anchorX: Number, anchorY: Number, anchorWidth: Number, anchorHeight: Number },
  data: { panelStyle: '', history: false, threadList: [], loadingList: false, listError: '', moreThreads: false,
    turns: [], pending: '', pendingLabel: '', pendingDuration: '', expandedTurnId: '', partialReply: '', partialBlocks: [],
    draft: '', draftImage: '',
    pendingImage: '', draftFile: null, pendingFile: null, attachmentMenu: false, choosingImage: false,
    error: '', loadingChat: false, ready: false, moreTurns: false,
    promptLimit: chats.PROMPT_LIMIT, canSend: false, scrollTarget: '', endId: '' },
  observers: { 'floating, leftDocked, headerBottom, anchorX, anchorY, anchorWidth, anchorHeight': function() { this.place(); } },
  lifetimes: {
    attached() {
      this.place();
      this._unsubscribe = chats.subscribe(state => {
        this._latestState = state;
        if (!this._pageHidden) this.render(state);
      });
    },
    ready() {
      if (!this.data.floating) return;
      this.place();
      this.createSelectorQuery().select('.assistant-panel').boundingClientRect(rect => {
        if (rect?.height > 0 && rect.width > 0) {
          this.setData({ revealed:true });
          this.triggerEvent('panelready');
        }
      }).exec();
    },
    detached() {
      if (this._unsubscribe) this._unsubscribe();
      this._latestState = null;
      clearInterval(this._pendingTimer);
      this._pendingTimer = null;
    }
  },
  pageLifetimes: {
    resize() { this.place(); },
    hide() {
      this._pageHidden = true;
      this._keyboard = 0;
      clearInterval(this._pendingTimer);
      this._pendingTimer = null;
    },
    show() {
      if (!this._pageHidden) return;
      this._pageHidden = false;
      this.place();
      if (this._latestState) this.render(this._latestState);
    }
  },
  methods: {
    place() {
      const keyboard = this._keyboard || 0;
      if (!this.data.floating) { this.setData({ panelStyle: `bottom:${keyboard}px` }); return; }
      if (!keyboard || !this._viewport) this._viewport = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
      const { windowWidth, windowHeight, safeArea, statusBarHeight } = this._viewport;
      const safeLeft = safeArea?.left || 0;
      const safeRight = Math.min(windowWidth, safeArea?.right || windowWidth);
      const safeBottom = Math.min(windowHeight, safeArea?.bottom || windowHeight);
      const bottom = Math.max(windowHeight - safeBottom + TAB_HEIGHT + MARGIN, keyboard + MARGIN);
      const top = Math.max((statusBarHeight || 0) + 44, keyboard ? 0 : this.data.headerBottom) + MARGIN;
      const width = Math.min(440, safeRight - safeLeft - 2 * MARGIN);
      const left = this.data.leftDocked ? safeLeft + MARGIN : safeRight - MARGIN - width;
      const height = Math.max(120, Math.min(580, windowHeight - top - bottom));
      const panelTop = windowHeight - bottom - height;
      const { anchorX, anchorY, anchorWidth, anchorHeight } = this.data;
      const anchorStyle = anchorWidth > 0 && anchorHeight > 0 && width > 0
        ? `--from-x:${anchorX - left}px;--from-y:${anchorY - panelTop}px;--from-w:${anchorWidth / width};--from-h:${anchorHeight / height};`
        : '';
      this.setData({ panelStyle: `${anchorStyle}left:${left}px;right:auto;bottom:${bottom}px;width:${width}px;height:${height}px` });
    },
    render({ current, list, cursor, listing, listError, deleting }) {
      const turnsChanged = !this._turnViews || this._turnsSource !== current?.turns;
      if (turnsChanged) {
        this._turnsSource = current?.turns;
        this._turnViews = (this._turnsSource || []).map(presentTurn);
      }
      const turns = this._turnViews;
      const firstId = turns[0]?.id;
      const previousFirst = this._firstId;
      const partialReply = current?.partialReply || '';
      const partialChanged = this._partialText !== partialReply;
      if (partialChanged) {
        this._partialText = partialReply;
        this._partialMarkdown = parseReply(partialReply, true);
      }
      const streamPosition = current?.pending ? `reply-${partialReply.length}` : 'done';
      const endId = current ? `end-${current.id}-${turns[turns.length - 1]?.sequence || 0}-${streamPosition}` : '';
      let scrollTarget = this.data.scrollTarget;
      if (endId !== this.data.endId) scrollTarget = endId;
      else if (previousFirst && firstId !== previousFirst) scrollTarget = `turn-${previousFirst}`;
      this._firstId = firstId;
      const chatChanged = this._chatId !== current?.id;
      const expandedTurnId = !chatChanged && this.data.expandedTurnId && turns.some(turn => turn.id === this.data.expandedTurnId && turn.steps?.length)
        ? this.data.expandedTurnId : '';
      this._chatId = current?.id;
      this._pendingSince = current?.pendingSince || 0;
      const patch = { expandedTurnId, pending: current?.pending || '', partialReply, draft: current?.draft || '', error: current?.error || '',
        draftImage: current?.imagePath || '', pendingImage: current?.pendingImage || '', choosingImage: !!current?.choosingImage,
        draftFile: current?.file || null, pendingFile: current?.pendingFile || null,
        pendingLabel: stageLabel(current?.phase, current?.searchingSources) || (partialReply ? '生成回复' : '处理请求'),
        pendingDuration: this._pendingSince ? durationLabel(Math.max(0, Date.now() - this._pendingSince), true) : '',
        ready: !!current?.loaded, loadingChat: !!current?.loading, moreTurns: !!current?.before,
        canSend: !!(current?.loaded && !current.pending && !current.choosingImage &&
          (current.draft.trim() || current.imagePath || current.file)), endId, scrollTarget,
        loadingList: listing, listError, moreThreads: !!cursor };
      if (turnsChanged) patch.turns = turns;
      if (partialChanged) patch.partialBlocks = this._partialMarkdown.blocks;
      const deletionChanged = !this._deleting || deleting.size !== this._deleting.size ||
        [...deleting].some(id => !this._deleting.has(id));
      if (list !== this._listSource || chatChanged || deletionChanged) {
        this._listSource = list;
        this._deleting = new Set(deleting);
        patch.threadList = list.map(thread => ({ ...thread, selected: thread.id === current?.id,
          deleting: deleting.has(thread.id), date: this.dateLabel(thread.updatedMs) }));
      }
      for (const key of Object.keys(patch)) {
        if (patch[key] === this.data[key]) delete patch[key];
      }
      if (Object.keys(patch).length) this.setData(patch);
      if (this._pendingSince && !this._pendingTimer) {
        this._pendingTimer = setInterval(() => {
          const pendingDuration = durationLabel(Math.max(0, Date.now() - this._pendingSince), true);
          if (this.data.pendingDuration !== pendingDuration) this.setData({ pendingDuration });
        }, 1000);
      } else if (!this._pendingSince && this._pendingTimer) {
        clearInterval(this._pendingTimer);
        this._pendingTimer = null;
      }
    },
    dateLabel(timestamp) {
      const date = new Date(timestamp);
      const pad = n => String(n).padStart(2, '0');
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    },
    toggleHistory() {
      const history = !this.data.history;
      this.setData({ history, attachmentMenu: false, scrollTarget: history ? '' : this.data.endId });
      if (history) { this.dismissKeyboard(); chats.loadList(); }
    },
    newChat() {
      this.setData({ history: false, attachmentMenu: false });
      chats.newChat();
    },
    openChat(event) {
      this.setData({ history: false, scrollTarget: this.data.endId });
      chats.select(event.currentTarget.dataset.id);
    },
    toggleActivity(event) {
      const id = event.currentTarget.dataset.id;
      this.setData({ expandedTurnId: this.data.expandedTurnId === id ? '' : id });
    },
    openSource(event) {
      const url = event.currentTarget.dataset.url;
      if (typeof url !== 'string' || !/^\/pages\/(?:knowledge\/index|equipment\/(?:index|detail)|profile\/edit|module\/index|leave\/index|approvals\/index|messages\/index|team-members\/index)(?:\?|$)/.test(url)) return;
      this.dismissKeyboard();
      wx.navigateTo({ url, fail() { wx.showToast({ title: '来源页面打开失败', icon: 'none' }); } });
    },
    deleteChat(event) {
      const chatId = event.currentTarget.dataset.id;
      wx.showModal({ title: '删除这条对话？', content: '删除后无法恢复。', confirmText: '删除', confirmColor: '#ad4037',
        success({ confirm }) {
          if (confirm) chats.removeChat(chatId).catch(error => wx.showToast({ title: error.message || '删除失败，请重试', icon: 'none' }));
        } });
    },
    retryList() { chats.loadList(); },
    moreThreads() { chats.loadList(true); },
    retryChat() { chats.loadTurns(); },
    moreTurns() { chats.loadTurns(undefined, true); },
    input(event) { chats.input(event.detail.value); },
    toggleAttachments() {
      const attachmentMenu = !this.data.attachmentMenu;
      if (attachmentMenu) this.dismissKeyboard();
      this.setData({ attachmentMenu });
    },
    async pickAttachment(event) {
      const source = event.currentTarget.dataset.source;
      if (!['album', 'camera', 'file'].includes(source)) return;
      this.setData({ attachmentMenu: false });
      this.triggerEvent('attachmentpicker', { active: true });
      try { return await (source === 'file' ? chats.chooseFile() : chats.chooseImage(source)); }
      finally { this.triggerEvent('attachmentpicker', { active: false }); }
    },
    removeAttachment() { chats.removeAttachment(); },
    previewImage(event) {
      const src = event.currentTarget.dataset.src;
      if (src) wx.previewImage({ current: src, urls: [src] });
    },
    send() { if (this.data.attachmentMenu) this.setData({ attachmentMenu: false }); return chats.send(); },
    keyboardChange(event) {
      this._keyboard = Math.max(0, event.detail.height || 0);
      if (this._keyboard && this.data.attachmentMenu) this.setData({ attachmentMenu: false });
      this.place();
      if (this._keyboard) this.setData({ scrollTarget: this.data.endId });
    },
    dismissKeyboard() {
      if (this._keyboard && wx.hideKeyboard) wx.hideKeyboard({ fail() {} });
      this._keyboard = 0;
      this.place();
    },
    collapse() { this.dismissKeyboard(); this.triggerEvent('collapse'); }
  }
}));
