const profiles = require('../../services/profile');
const team = require('../../config/team');
const access = require('../../services/access');
const membership = require('../../services/membership');

Component({
  properties: {
    title: { type: String, value: '' }
  },
  observers: { 'roleTags, error, statusBarHeight, navHeight, missingFields, phone, email, loading': function() { this.reportLayout(); } },
  data: {
    top: 32, statusBarHeight: 24, navHeight: 44, titleWidth: 120,
    identityWidth: 230, loading: true, error: '', name: '正在识别',
    avatar: '', initials: '人', teamName: team.name, grade: '', presence: '', phone: '', email: '', missingFields: '',
    drawerOpen: false, roleTags: [], hasUnread: false, unreadCount: 0, unreadLabel: ''
  },
  lifetimes: {
    attached() {
      const info = wx.getWindowInfo();
      const menu = wx.getMenuButtonBoundingClientRect();
      const statusBarHeight = info.statusBarHeight || 20;
      const capsuleLeft = menu.left || info.windowWidth - 96;
      const capsuleTop = menu.top || statusBarHeight + 6;
      this.setData({
        top: statusBarHeight + 8, statusBarHeight,
        navHeight: Math.max(44, (capsuleTop - statusBarHeight) * 2 + (menu.height || 32)),
        titleWidth: Math.max(72, (capsuleLeft - info.windowWidth / 2 - 12) * 2),
        identityWidth: Math.max(160, capsuleLeft - 32)
      });
      this._unsubscribe = profiles.subscribe(result => this.renderProfile(result));
      if (access.subscribeUnread) this._unsubscribeUnread = access.subscribeUnread((value, count) => this.renderUnread(value, count));
      if (access.subscribeChanges) this._unsubscribeChanges = access.subscribeChanges('members', () => { if (this._visible) this.loadIdentity(); });
      this.loadProfile();
      this.startNotifications();
    },
    ready() { this._ready = true; this.reportLayout(); },
    detached() { this._detached = true; clearTimeout(this._drawerTimer); this.stopNotifications(); if (this._unsubscribe) this._unsubscribe(); if (this._unsubscribeUnread) this._unsubscribeUnread(); if (this._unsubscribeChanges) this._unsubscribeChanges(); }
  },
  pageLifetimes: { show() { this.loadProfile(); this.startNotifications(); this.reportLayout(); },
    hide() { this.closeDrawer(); this.stopNotifications(); }, resize() { this.reportLayout(); } },
  methods: {
    reportLayout() {
      if (!this._ready || this._detached || this._layoutQueued) return;
      this._layoutQueued = true;
      wx.nextTick(() => {
        if (this._detached) return;
        this.createSelectorQuery().select('.user-header').boundingClientRect(rect => {
          this._layoutQueued = false;
          if (rect?.bottom > 0 && !this._detached) this.triggerEvent('layout', { bottom: rect.bottom });
        }).exec();
      });
    },
    renderUnread(value, count) {
      if (this._detached) return;
      const unreadCount = Number.isSafeInteger(count) && count >= 0 ? count : value ? Math.max(this.data.unreadCount || 0, 1) : 0;
      if (this.data.unreadCount === unreadCount && this.data.hasUnread === (unreadCount > 0)) return;
      this.setData({ hasUnread: unreadCount > 0, unreadCount, unreadLabel: unreadCount > 99 ? '99+' : unreadCount ? String(unreadCount) : '' });
    },
    startNotifications() {
      this._visible = true;
      const loading = this.loadIdentity();
      if (access.notifications) access.notifications().then(value => { if (typeof value === 'boolean') this.renderUnread(value, access.notificationCountCurrent && access.notificationCountCurrent()); }).catch(() => {});
      return loading;
    },
    stopNotifications() { this._visible = false; },
    async loadIdentity(force = false) {
      if (this._identityLoading || this._detached) return;
      this._identityLoading = true;
      try {
        const result = await access.get(force);
        if (force) this._lastIdentityCheck = Date.now();
        if (this._detached) return;
        membership.accept(result);
        const member = result.member;
        const leader = !!member?.roles?.includes('leader');
        if (this._leader !== leader) {
          this._leader = leader;
          if (this._profileResult) this.renderProfile(this._profileResult);
        }
        let roleTags = [];
        if (member && member.status === 'active') {
          roleTags = (result.roleOptions || []).filter(role => member.roles.includes(role.value));
          if (!roleTags.length) roleTags = [{ value: 'member', label: '成员' }];
        } else if (member) roleTags = [{ value: 'inactive', label: { pending: '待审核', disabled: '已停用', removed: '已移出' }[member.status] || '-' }];
        const currentUnread = access.notificationCurrent ? access.notificationCurrent() : result.hasUnread;
        const previous = this.data.roleTags || [];
        if (roleTags.length !== previous.length || roleTags.some((role, index) =>
          previous[index].value !== role.value || previous[index].label !== role.label)) this.setData({ roleTags });
        this.renderUnread(currentUnread === true, access.notificationCountCurrent ? access.notificationCountCurrent() : result.unreadCount);
      } catch (_) { /* Keep the last server-confirmed identity; avoid extra header explanatory text. */ }
      finally { this._identityLoading = false; }
    },
    openMessages() {
      if (this._navigating) return;
      this._navigating = true;
      access.messages?.(0).catch(()=>{});
      wx.navigateTo({ url: '/pages/messages/index',
        fail() { wx.showToast({ title: '页面打开失败，请重试', icon: 'none' }); },
        complete: () => { this._navigating = false; } });
    },
    editProfile() { wx.navigateTo({ url: '/pages/profile/edit' }); },
    choosePresence() { return this.pickPresence(false); },
    previewPresence() { return this.pickPresence(true); },
    clearPresencePreview() { if (this.data.practicePresence) this.setData({practicePresence:''}); },
    async pickPresence(practice) {
      if (this._choosingPresence || (!practice && this.data.loading)) return;
      this._choosingPresence = true;
      const options = ['在位', '出差', '下班'];
      try {
        const current = (practice && this.data.practicePresence) || this.data.presence;
        const { tapIndex } = await wx.showActionSheet({ itemList: options.map(s => s === current ? s + '（当前）' : s) });
        if (practice) return options[tapIndex];
        if (options[tapIndex] && options[tapIndex] !== this.data.presence) await profiles.setPresence(options[tapIndex]);
      } catch (error) {
        if (!/cancel/i.test(error.errMsg || '')) wx.showToast({ title: error.message || '状态保存失败，请重试', icon: 'none' });
      } finally { this._choosingPresence = false; }
    },
    renderProfile(result) {
      if (this._detached) return;
      this._profileResult = result;
      const isLeader = this._leader ?? (result.isLeader === true);
      const profile = result.profile;
      const fileId = profile?.avatarFileId || '';
      const changed = this._avatarFileId !== fileId;
      this._avatarFileId = fileId;
      const avatar = fileId ? profiles.cachedAvatar(fileId) : '';
      const phone = profile?.phone || '', email = profile?.email || '';
      const patch = { name: profile ? profile.name : '-', isLeader, grade: isLeader ? '' : profile?.grade || '', phone, email, presence: profile?.presence || '',
        missingFields: [!isLeader && !profile?.grade && '年级', !fileId && '头像', !phone && '电话', !email && '邮箱'].filter(Boolean).join('、'),
        initials: profile ? Array.from(profile.name).slice(-2).join('') : '人',
        loading: false, error: '' };
      if (changed || (avatar && this.data.avatar !== avatar)) patch.avatar = avatar;
      for (const key of Object.keys(patch)) {
        if (patch[key] === this.data[key]) delete patch[key];
      }
      if (Object.keys(patch).length) this.setData(patch);
      if (fileId && !this.data.avatar) this.loadAvatar(fileId);
    },
    async loadAvatar(fileId) {
      if (this._avatarLoading === fileId) return;
      this._avatarLoading = fileId;
      try {
        const path = await profiles.loadAvatar(fileId);
        if (!this._detached && this._avatarFileId === fileId && this.data.avatar !== path) this.setData({ avatar: path });
      } catch (_) {
        if (!this._detached && this._avatarFileId === fileId && !this.data.avatar) this.setData({ avatar: fileId });
      } finally {
        if (this._avatarLoading === fileId) this._avatarLoading = '';
      }
    },
    async loadProfile(force = false) {
      if (this._detached) return;
      try { const result = await profiles.load(force); this.renderProfile(result); }
      catch (error) {
        if (!this._detached) this.setData({ loading: false, error: '个人资料读取失败，点击重试', name: '-' });
      }
    },
    openDrawer() { clearTimeout(this._drawerTimer); this.setData({drawerOpen:true,drawerClosing:false}); },
    closeDrawer() {
      if (!this.data.drawerOpen || this.data.drawerClosing) return;
      this.setData({drawerClosing:true});
      this._drawerTimer=setTimeout(()=>this.setData({drawerOpen:false,drawerClosing:false}),require('../../services/motion-preference').current() ? 275 : 0);
    },
    retryProfile() { this.loadProfile(true); },
    openTeamMembers() {
      if (this._navigating) return;
      this._navigating = true;
      this.closeDrawer();
      wx.navigateTo({ url: '/pages/team-members/index',
        fail() { wx.showToast({ title: '页面打开失败，请重试', icon: 'none' }); },
        complete: () => { this._navigating = false; } });
    },
    avatarFailed(event) {
      const failed = event.currentTarget.dataset.src;
      if (failed !== this.data.avatar) return;
      const fileId = this._avatarFileId;
      this.setData({ avatar: '' });
      if (!fileId || failed === fileId) return;
      profiles.discardAvatar(fileId, failed);
      if (this._recoveredAvatar === fileId) return;
      this._recoveredAvatar = fileId;
      this.loadAvatar(fileId);
    },
    stopTap() {}
  }
});
