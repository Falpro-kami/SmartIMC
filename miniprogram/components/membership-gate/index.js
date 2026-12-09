const membership = require('../../services/membership');
const profiles = require('../../services/profile');
Component({
  data: { phase: 'checking', error: '', name: '', avatar: '', draftAvatar: '', saving: false, top: 84 },
  lifetimes: {
    attached() {
      this.setData({ top: (wx.getWindowInfo().statusBarHeight || 20) + 64 });
      if (typeof wx.openPrivacyContract === 'function') wx.getPrivacySetting?.({
        success:result => {
          if (!this._detached && result.privacyContractName) this.setData({privacyAvailable:true});
        }
      });
      this._unsubscribe = membership.subscribe(state => {
        if (this._detached) return;
        this.setData({ phase: state.phase, error: state.error || '' });
        if (['apply', 'removed'].includes(state.phase) && !this._profileRequested) this.loadProfile();
      });
    },
    detached() { this._detached = true; if (this._unsubscribe) this._unsubscribe(); }
  },
  methods: {
    showPrivacy() {
      wx.openPrivacyContract({fail:() => wx.showToast({title:'隐私保护指引暂时无法打开',icon:'none'})});
    },
    openDemo() {
      if (this.data.saving || this._openingDemo) return;
      this._openingDemo = true;
      wx.navigateTo({url:'/pages/demo/index', complete:() => { this._openingDemo = false; },
        fail:() => wx.showToast({title:'演示打开失败，请重试',icon:'none'})});
    },
    async loadProfile() {
      this._profileRequested = true;
      try {
        const result = await profiles.load(true);
        if (!this._detached && ['apply', 'removed'].includes(this.data.phase) && result.profile) this.setData({ ...(!this._nameEdited ? { name: result.profile.name } : {}), avatar: result.profile.avatarFileId || '' });
      } catch (error) { if (!this._detached) this.setData({ error: error.message }); }
    },
    changeName(event) { if (!this.data.saving) { this._nameEdited = true; this.setData({ name: event.detail.value, error: '' }); } },
    chooseAvatar(event) { if (!this.data.saving && event.detail.avatarUrl) this.setData({ draftAvatar: event.detail.avatarUrl, error: '' }); },
    avatarFailed() { this.setData({ avatar: '', draftAvatar: '' }); },
    async submitApplication() {
      if (this.data.saving || !['apply', 'removed'].includes(this.data.phase)) return;
      const name = this.data.name.trim();
      if (!name) { this.setData({ error: '请填写姓名' }); return; }
      this.setData({ saving: true, error: '' });
      try { await membership.submit({ name, avatarPath: this.data.draftAvatar }); }
      catch (error) { if (!this._detached) this.setData({ error: error.message || '申请提交失败，请重试。' }); }
      finally { if (!this._detached) this.setData({ saving: false }); }
    },
    checkStatus() { if (!this.data.saving) return membership.check(); }
  }
});
