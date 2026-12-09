const profiles = require('../../services/profile');
const team = require('../../config/team');
Page(require('../../utils/member-page')({
  data: { loading: true, error: '', name: '', avatar: '', draftAvatar: '', initials: '人', teamName: team.name, saving: false,
    grades: ['研零', '研一', '研二', '研三'], grade: '' },
  onLoad() {
    this.setData({phoneFiles:!require('../../services/uploads').desktop()});
    this.loadProfile();
  },
  async chooseAvatarFile() {
    if (this.data.loading || this.data.saving || this.data.practiceFlow) return;
    this.setData({loading:true,error:''});
    try {
      const [file] = await require('../../services/uploads').diskImages();
      const info = await wx.getImageInfo({src:file.path});
      if (!['png','jpg','jpeg'].includes(info.type)) throw new Error('请选择 JPG 或 PNG 图片。');
      if (!this._unloaded) this.setData({draftAvatar:file.path});
    } catch (error) {
      if (!this._unloaded && !/cancel/i.test(error.errMsg || '')) this.setData({error:error.message || '图片读取失败，请重试。'});
    } finally { if (!this._unloaded) this.setData({loading:false}); }
  },
  onUnload() { this._unloaded = true; },
  async loadProfile() {
    this.setData({ loading: true, error: '' });
    try {
      const result = await profiles.load(true);
      if (this._unloaded) return;
      const profile = result.profile;
      this.setData({ name: profile ? profile.name : '', isLeader: !!result.isLeader, grade: result.isLeader ? '' : profile?.grade || '', phone: profile?.phone || '', email: profile?.email || '', showEmailGuide: !profile?.email, avatar: profile && profile.avatarFileId || '',
        initials: profile ? Array.from(profile.name).slice(-2).join('') : '人' });
    } catch (error) { if (!this._unloaded) this.setData({ error: error.message || '个人资料读取失败，请重试' }); }
    finally { if (!this._unloaded) this.setData({ loading: false }); }
  },
  onNameInput(event) { this.setData({ name: event.detail.value, error: '' }); },
  chooseGrade(event) {
    const grade = event.currentTarget.dataset.grade;
    if (this.data.isLeader || this.data.practiceFlow || this.data.loading || this.data.saving || !this.data.grades.includes(grade)) return;
    this.setData({ grade: this.data.grade === grade ? '' : grade, error: '' });
  },
  onContactInput(event) { this.setData({ [event.currentTarget.dataset.key]: event.detail.value, error: '' }); },
  onChooseAvatar(event) {
    if (!this.data.saving && event.detail.avatarUrl) this.setData({ draftAvatar: event.detail.avatarUrl, error: '' });
  },
  avatarFailed() { this.setData({ avatar: '', draftAvatar: '' }); },
  async saveProfile() {
    if (this.data.saving || this.data.loading) return;
    const name = this.data.name.trim();
    if (!name) { this.setData({ error: '请先填写姓名' }); return; }
    this.setData({ saving: true, error: '' });
    try {
      const result = await profiles.save({ name, avatarPath: this.data.draftAvatar, phone: this.data.phone, email: this.data.email, ...(this.data.isLeader ? {} : { grade: this.data.grade }) });
      if (this._unloaded) return;
      this.setData({ name: result.profile.name, isLeader: !!result.isLeader, grade: result.profile.grade || '', avatar: result.profile.avatarFileId || '', draftAvatar: '', showEmailGuide: !result.profile.email,
        initials: Array.from(result.profile.name).slice(-2).join('') });
      wx.showToast({ title: '资料已保存', icon: 'success' });
    } catch (error) { if (!this._unloaded) this.setData({ error: error.message || '保存失败，请重试' }); }
    finally { if (!this._unloaded) this.setData({ saving: false }); }
  }
}));
