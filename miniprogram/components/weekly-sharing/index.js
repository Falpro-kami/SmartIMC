const sharing = require('../../services/sharing');
const uploads = require('../../services/uploads');
Component(require('../../practice/component')('weekly-sharing', {
  properties: { scheduleContext: { type: Boolean, value: false }, initialTask: { type: String, value: '' } },
  data: { mode: 'list', loading: true, busy: false, error: '', actionError: '', tasks: [], selected: null, canManage: false, isReviewer: false,
    filter: 'all', mine: false, hasMore: false, filters: [{ id: 'all', label: '全部' }, { id: 'pending', label: '待完成' }, { id: 'completed', label: '已完成' }, { id: 'incomplete', label: '未完成' }, { id: 'archived', label: '已归档' }],
    calendarMonth: sharing.monthKey(), calendarWeeks: [], selectedWeek: '', weekdays: ['一', '二', '三', '四', '五', '六', '日'], calendar: sharing.calendar(sharing.monthKey(), []),
    editingChange: false, form: null, members: [], selectedMemberIds: [], roster: null, importMessage: '', files: [], cover: null, coverPath: '', title: '', note: '', comment: '', downloadId: '', progress: 0 },
  lifetimes: {
    attached() { this._visible = true; this._taskId = this.properties.initialTask; this.startLive(); this.load(); },
    detached() { this._detached = true; this._epoch = (this._epoch || 0) + 1; this.stopLive(); this.clearLocal(); }
  },
  pageLifetimes: {
    show() { this._visible = true; const changed = this.startLive(); if (changed) this.load(); else if (this._initialized) this.refresh(); },
    hide() { this._visible = false; this._epoch = (this._epoch || 0) + 1; this.stopLive(); }
  },
  methods: {
    startLive() {
      if (!this._unsubscribe) {
        const onChange = () => this.checkIdentity() ? this.load() : this.refresh();
        this._unsubscribe = sharing.subscribe(onChange);
        this._unsubscribeMembers = sharing.subscribeMembers(onChange);
      }
      return this.checkIdentity();
    },
    checkIdentity() {
      const scope = sharing.identityScope();
      const changed = this._identityScope !== undefined && this._identityScope !== scope;
      this._identityScope = scope;
      if (changed) {
        this._epoch = (this._epoch || 0) + 1;
        this.clearDetail();
        this.setData({ filter: 'all', mine: false, selectedWeek: '' });
      }
      return changed;
    },
    clearDetail() {
      this._dirty = false; this._requestId = null; this._coverKey = '';
      this.setData({ selected: null, memberScheduleDetail: false, editingChange: false, tasks: [], calendarWeeks: [], calendar: sharing.calendar(this.data.calendarMonth, []),
        files: [], cover: null, coverPath: '', title: '', note: '', comment: '', canManage: false, isReviewer: false, teamSchedule:false });
      this.clearLocal();
    },
    canEditContent() {
      const task = this.data.selected;
      return this.data.editingChange ? task?.canRequestChange : task?.canUpload;
    },
    canContinueUpload(taskId, scope) {
      return !this._detached && sharing.identityScope() === scope && this.canEditContent() && this.data.selected.id === taskId;
    },
    stopLive() { if (this._unsubscribe) this._unsubscribe(); if (this._unsubscribeMembers) this._unsubscribeMembers(); this._unsubscribe = this._unsubscribeMembers = null; },
    async clearLocal() { const paths = this._localFiles || []; this._localFiles = []; for (const path of paths) await sharing.removeLocal(path); },
    async refresh() { if (!this.data.busy && !this.data.downloadId && !['schedule', 'roster'].includes(this.data.mode)) return this.load(); },
    async load(more = false) {
      more = more === true;
      const epoch = this._epoch = (this._epoch || 0) + 1;
      this.setData({ loading: !(this._dirty && this._initialized), error: '', actionError: '' });
      try {
        if (this._taskId && !more) {
          const result = await sharing.call('get', { taskId: this._taskId, scheduleOnly: !!this.properties.scheduleContext });
          if (this._detached || epoch !== this._epoch) return;
          this.renderDetail(result);
        } else {
          const query = { filter: this.data.filter, mine: this.data.mine };
          const result = await sharing.call('list', { ...query, ...(this.data.selectedWeek ? { weekStart: this.data.selectedWeek } : {}),
            offset: more ? this._offset || 0 : 0 });
          if (this._detached || epoch !== this._epoch) return;
          const calendarVisible = result.isReviewer || result.teamSchedule;
          const monthResult = calendarVisible && !more ? await sharing.call('list', { ...query, month: this.data.calendarMonth }) :
            { tasks: more && calendarVisible ? this.data.calendarWeeks : [] };
          if (this._detached || epoch !== this._epoch) return;
          this._offset = result.nextOffset;
          const calendarWeeks = monthResult.tasks || [];
          const tasks = (more ? this.data.tasks : []).concat(result.tasks.map(sharing.taskView));
          if (!calendarVisible && query.filter === 'all') tasks.sort((a, b) => a.id.localeCompare(b.id));
          this.setData({ mode: 'list', tasks: calendarVisible ? sharing.sortTasks(tasks) : tasks,
            calendarWeeks, calendar: sharing.calendar(this.data.calendarMonth, calendarWeeks, this.data.selectedWeek),
            teamSchedule: !!result.teamSchedule, hasMore: result.hasMore, canManage: result.canManage, isReviewer: result.isReviewer });
        }
        this._initialized = true;
      } catch (error) {
        if (!this._detached && epoch === this._epoch) {
          if (this._dirty && this.canContinueUpload(this._taskId, this._identityScope) && /^SHARING_/.test(error.code)) {
            this.setData({ actionError: error.message });
          } else {
            this.clearDetail();
            this.setData({ error: error.message });
          }
        }
      }
      finally { if (!this._detached && epoch === this._epoch) this.setData({ loading: false }); }
    },
    renderDetail(result) {
      const selected = sharing.taskView(result.task), submission = selected.submission;
      if (result.scheduleOnly) {
        this.clearDetail();
        this.setData({ mode: 'detail', selected, memberScheduleDetail: true, loading: false });
        return;
      }
      const sameTask = selected.id === this.data.selected?.id;
      const editingChange = this.data.editingChange && sameTask && selected.canRequestChange && selected.revision === this.data.selected.revision;
      const preserve = this._dirty && sameTask && (editingChange || !this.data.editingChange && selected.canUpload);
      const base = editingChange && selected.ownChange && selected.changeRequest?.state === 'rejected' ? selected.changeRequest : submission;
      const editable = editingChange || selected.canUpload;
      if (!preserve) { this._dirty = false; this._requestId = null; }
      this.setData({ mode: 'detail', memberScheduleDetail: false, selected, reading: selected.reviewState === 'approved' && !this.properties.scheduleContext, editingChange: !!editingChange, canManage: result.canManage, isReviewer: result.isReviewer, loading: false,
        ...(!preserve ? { files: editable && base ? base.files : [], cover: editable && base ? base.cover || null : null,
          title: editable && base ? base.title : '', note: editable && base ? base.note : '' } : {}), comment: '' });
      if (!preserve) this.loadCover(selected.id, base?.cover);
    },
    beginChange() {
      const selected = this.data.selected;
      if (this.data.busy || !selected?.canRequestChange) return;
      const base = selected.ownChange && selected.changeRequest?.state === 'rejected' ? selected.changeRequest : selected.submission;
      this._requestId = null;
      this.setData({ editingChange: true, files: base?.files || [], cover: base?.cover || null,
        title: base?.title || '', note: base?.note || '', actionError: '' });
      this.loadCover(selected.id, base?.cover);
    },
    async cancelChange() {
      if (this.data.busy || !this.data.editingChange) return;
      if (this._dirty && !(await wx.showModal({ title: '放弃本次修改？', content: '已编辑的改稿尚未提交。' })).confirm) return;
      this._dirty = false; this._requestId = null;
      this.setData({ editingChange: false });
      this.renderDetail({ task: this.data.selected, canManage: this.data.canManage, isReviewer: this.data.isReviewer });
    },
    async loadCover(taskId, cover) {
      const key = cover ? taskId + ':' + cover.id : '';
      if (key && this._coverKey === key && this.data.coverPath) return;
      this._coverKey = key; this.setData({ coverPath: '' });
      if (!cover) return;
      try {
        const path = await sharing.download(taskId, cover);
        if (this._detached || this._coverKey !== key) { await sharing.removeLocal(path); return; }
        this._localFiles = (this._localFiles || []).concat(path); this.setData({ coverPath: path });
      } catch (error) { if (!this._detached && this._coverKey === key) this.setData({ actionError: error.message || '封面读取失败，请重新打开。' }); }
    },
    async chooseCover() {
      if (this.data.busy || !this.canEditContent()) return;
      const taskId = this.data.selected.id, scope = sharing.identityScope();
      this.setData({ busy: true, actionError: '' });
      try {
        const image = await sharing.chooseCover();
        if (!this.canContinueUpload(taskId, scope)) return;
        const cover = await sharing.upload(image, taskId, 'cover', this.data.editingChange);
        if (!this.canContinueUpload(taskId, scope)) return;
        this._dirty = true; this._requestId = null; this._coverKey = taskId + ':' + cover.id;
        this.setData({ cover, coverPath: image.path });
      } catch (error) { if (!this._detached && !/cancel/.test(error.errMsg || '')) this.setData({ actionError: error.message || '封面上传失败，请重试。' }); }
      finally { if (!this._detached) this.setData({ busy: false }); }
    },
    changeFilter(event) { if (this.data.busy) return; this.setData({ filter: event.currentTarget.dataset.id, selectedWeek: '', tasks: [], hasMore: false }); return this.load(); },
    changeMonth(event) {
      if (this.data.busy) return;
      const calendarMonth = sharing.shiftMonth(this.data.calendarMonth, Number(event.currentTarget.dataset.step));
      this.setData({ calendarMonth, selectedWeek: '', calendar: sharing.calendar(calendarMonth, []) }); return this.load();
    },
    currentMonth() { this.setData({ calendarMonth: sharing.monthKey(), selectedWeek: '' }); return this.load(); },
    selectDay(event) {
      if (this.data.busy) return;
      const day = this.data.calendar.days.find(day => day.date === event.currentTarget.dataset.date);
      if (!day || !day.hasTask) return;
      this.setData({ selectedWeek: this.data.selectedWeek === day.weekStart ? '' : day.weekStart }); return this.load();
    },
    clearWeek() { this.setData({ selectedWeek: '' }); return this.load(); },
    toggleMine(event) { this.setData({ mine: event.detail.value }); this.load(); },
    loadMore() { if (!this.data.loading && this.data.hasMore && !this.data.busy) return this.load(true); },
    openSharingWork() {
      const selected = this.data.selected;
      if (this.data.memberScheduleDetail && selected?.openWork) wx.navigateTo({ url: '/pages/module/index?id=weekly-sharing&task=' + selected.id });
    },
    openTask(event) {
      const task = this.data.tasks.find(row => row.id === event.currentTarget.dataset.id);
      if (task) wx.navigateTo({ url: '/pages/module/index?id=weekly-sharing' + (task.kind === 'free' ? '' : '&view=schedule') + '&task=' + task.id });
    },
    backToList() {
      if (this.data.busy) return;
      const leave = () => { this._dirty = false; this._requestId = null; this._coverKey = ''; this._taskId = ''; this.setData({ mode: 'list', editingChange: false, form: null, selected: null, files: [], cover: null, coverPath: '', title: '', note: '' }); this.clearLocal(); this.load(); };
      if (this._dirty) wx.showModal({ title: '放弃本次编辑？', content: '尚未提交的修改将被清空。', success: result => { if (result.confirm) leave(); } });
      else leave();
    },
    async openSchedule() {
      if (!this.data.canManage || this.data.busy) return;
      const selected = this.data.mode !== 'list' && this.data.selected;
      if (selected && !selected.canEdit) return;
      const epoch = this._epoch = (this._epoch || 0) + 1;
      this._beforeSchedule = selected ? selected.id : '';
      const selectedMemberIds = selected ? selected.assigneeIds || [selected.assigneeId] : [];
      this.setData({ mode: 'schedule', loading: true, error: '', actionError: '', form: { taskId: selected ? selected.id : '', weekStart: selected ? selected.weekStart : sharing.monday(), reminderTime: selected ? selected.reminderLabel.slice(11) : '09:00', revision: selected ? selected.revision : 0 }, members: [], selectedMemberIds });
      try {
        const members = []; let offset = 0, result;
        do { result = await sharing.call('members', { offset }); members.push(...result.members); offset = result.nextOffset; } while (result.hasMore);
        if (!this._detached && epoch === this._epoch) this.setData({ members: members.map(member => ({ ...member, selected: selectedMemberIds.includes(member.id) })) });
      } catch (error) { if (!this._detached && epoch === this._epoch) this.setData({ error: error.message }); }
      finally { if (!this._detached && epoch === this._epoch) this.setData({ loading: false }); }
    },
    retry() { return this.data.mode === 'schedule' ? this.openSchedule() : this.data.mode === 'roster' ? this.openRoster() : this.load(); },
    cancelSchedule() { if (this.data.busy) return; this._taskId = this._beforeSchedule || ''; this.load(); },
    changeWeek(event) { this.setData({ 'form.weekStart': sharing.monday(event.detail.value) }); },
    changeMembers(event) {
      const ids = event.detail.value;
      if (ids.length > 2) { this.setData({ actionError: '每周请选择两名负责人。', members: this.data.members.map(member => ({ ...member, selected: this.data.selectedMemberIds.includes(member.id) })) }); return; }
      this.setData({ selectedMemberIds: ids, members: this.data.members.map(member => ({ ...member, selected: ids.includes(member.id) })) });
    },
    async saveSchedule() {
      if (this.data.busy || !this.data.form) return;
      if (this.data.selectedMemberIds.length !== 2) { this.setData({ actionError: '请选择两名值班负责人，共同完成一份分享。' }); return; }
      this.setData({ busy: true, actionError: '' });
      try {
        const result = await sharing.call('saveTask', { ...this.data.form, assigneeIds: this.data.selectedMemberIds });
        if (this._detached) return;
        this._taskId = result.task.id; this.renderDetail(result);
      } catch (error) { if (!this._detached) this.setData({ actionError: error.message }); }
      finally { if (!this._detached) this.setData({ busy: false }); }
    },
    async openRoster() {
      if (!this.data.canManage || this.data.busy) return;
      const epoch = this._epoch = (this._epoch || 0) + 1;
      this.setData({ mode: 'roster', loading: true, roster: null, error: '', actionError: '' });
      try {
        const result = await sharing.call('roster');
        if (!this._detached && epoch === this._epoch) this.setData({ roster: result });
      } catch (error) { if (!this._detached && epoch === this._epoch) this.setData({ error: error.message }); }
      finally { if (!this._detached && epoch === this._epoch) this.setData({ loading: false }); }
    },
    async importRoster() {
      if (!this.data.canManage || this.data.busy || !this.data.roster) return;
      this.setData({ busy: true, actionError: '' });
      try {
        const result = await sharing.call('importRoster', { sha256: this.data.roster.sha256 });
        if (this._detached) return;
        const unbound = result.unboundNames.length ? '；待绑定成员：' + result.unboundNames.join('、') : '';
        this.setData({ importMessage: '已导入' + result.created + '周，跳过已有' + result.skipped + '周' + unbound });
        this._taskId = ''; await this.load();
      } catch (error) { if (!this._detached) this.setData({ actionError: error.message }); }
      finally { if (!this._detached) this.setData({ busy: false }); }
    },
    changeTitle(event) { this._dirty = true; this._requestId = null; this.setData({ title: event.detail.value }); },
    changeNote(event) { this._dirty = true; this._requestId = null; this.setData({ note: event.detail.value }); },
    changeComment(event) { this.setData({ comment: event.detail.value }); },
    async changeArchive() {
      const selected = this.data.selected;
      if (this.data.busy || !selected || !(selected.canArchive || selected.canRestore)) return;
      const archived = !selected.archived;
      const choice = await wx.showModal({ title: archived ? '归档此任务？' : '恢复跟进？',
        content: archived ? '保留未完成记录，从首页待办和值班安排默认列表移除，并停止提醒。以后可以在已归档中恢复。' : '任务将重新显示在待办和值班安排中，可以继续安排补交。',
        confirmText: archived ? '归档' : '恢复跟进' });
      if (!choice.confirm || this._detached) return;
      this.setData({ busy: true, actionError: '' });
      try {
        const result = await sharing.call('setArchived', { taskId: selected.id, revision: selected.revision, archived });
        if (this._detached) return;
        this.renderDetail(result); wx.showToast({ title: archived ? '已归档' : '已恢复跟进', icon: 'success' });
      } catch (error) { if (!this._detached) this.setData({ actionError: error.message }); }
      finally { if (!this._detached) this.setData({ busy: false }); }
    },
    async chooseFiles() {
      if (this.data.busy || !this.canEditContent() || this.data.files.length >= 5) return;
      const taskId = this.data.selected.id, scope = sharing.identityScope();
      this.setData({ busy: true, actionError: '' });
      try {
        const chosen = await uploads.chooseDocuments({ count: 5 - this.data.files.length, extensions: sharing.attachmentExtensions });
        for (const file of chosen) {
          if (!this.canContinueUpload(taskId, scope)) return;
          const uploaded = await sharing.upload(file, taskId, 'document', this.data.editingChange);
          if (!this.canContinueUpload(taskId, scope)) return;
          this._dirty = true; this._requestId = null;
          this.setData({ files: this.data.files.concat(uploaded) });
        }
      } catch (error) { if (!this._detached && !/cancel/.test(error.errMsg || '')) this.setData({ actionError: error.message || '文件上传失败，请重试。' }); }
      finally { if (!this._detached) this.setData({ busy: false }); }
    },
    removeFile(event) { if (!this.data.busy) { this._dirty = true; this._requestId = null; this.setData({ files: this.data.files.filter(file => file.id !== event.currentTarget.dataset.id) }); } },
    async submit() {
      if (this.data.busy || !this.canEditContent()) return;
      if (!this.data.title.trim() || !this.data.cover || !this.data.files.length) { this.setData({ actionError: '请填写分享主题、上传封面和分享文件。' }); return; }
      this._requestId = this._requestId || sharing.newId();
      const taskId = this.data.selected.id, scope = sharing.identityScope();
      this.setData({ busy: true, actionError: '' });
      try {
        const result = await sharing.call(this.data.editingChange ? 'submitChange' : 'submit', { taskId, revision: this.data.selected.revision, requestId: this._requestId,
          title: this.data.title, note: this.data.note, coverFileId: this.data.cover.id, fileIds: this.data.files.map(file => file.id) });
        if (this._detached || sharing.identityScope() !== scope || this.data.selected?.id !== taskId) return;
        // A detail read started before submission can still return the old editable version.
        this._epoch = (this._epoch || 0) + 1;
        this._dirty = false; this._requestId = null; this.setData({ editingChange: false }); this.renderDetail(result);
        wx.showToast({ title: '已提交审批', icon: 'success' });
      } catch (error) { if (!this._detached) this.setData({ actionError: error.message }); }
      finally { if (!this._detached) this.setData({ busy: false }); }
    },
    async review(event) {
      const decision = event.currentTarget.dataset.decision;
      const selected = this.data.selected, changing = selected?.canReviewChange;
      if (this.data.busy || !(changing || selected?.canReview)) return;
      if (decision === 'rejected' && !this.data.comment.trim()) { this.setData({ actionError: '请填写驳回原因。' }); return; }
      this.setData({ busy: true, actionError: '' });
      try {
        const version = (changing ? selected.changeRequest : selected.submission).version;
        const result = await sharing.call(changing ? 'reviewChange' : 'review', { taskId: selected.id, revision: selected.revision, version, decision, comment: this.data.comment });
        if (this._detached) return;
        this._epoch = (this._epoch || 0) + 1; this.renderDetail(result); wx.showToast({ title: decision === 'approved' ? '审批通过' : '已驳回', icon: 'success' });
      } catch (error) { if (!this._detached) this.setData({ actionError: error.message }); }
      finally { if (!this._detached) this.setData({ busy: false }); }
    },
    async openFile(event) {
      if (this.data.downloadId || this.data.busy || !this.data.selected) return;
      const { id, change } = event.currentTarget.dataset;
      const submission = change ? this.data.selected.changeRequest : this.data.selected.submission;
      const file = submission && [...submission.files, submission.cover].find(row => row?.id === id);
      if (!file) return;
      const taskId = this.data.selected.id, epoch = this._epoch;
      this.setData({ downloadId: file.id, progress: 0, actionError: '' });
      try {
        const path = await sharing.download(taskId, file, progress => { if (!this._detached) this.setData({ progress }); });
        if (this._detached || this._epoch !== epoch || this.data.selected?.id !== taskId) { await sharing.removeLocal(path); return; }
        if (file.isArchive) {
          try { await uploads.exportFile(path, file.name); }
          finally { await sharing.removeLocal(path); }
        } else {
          this._localFiles = (this._localFiles || []).concat(path);
          if (file.isImage) await wx.previewImage({ current: path, urls: [path] });
          else await wx.openDocument({ filePath: path, fileType: file.ext, showMenu: true });
        }
      } catch (error) {
        if (!this._detached && !/cancel/i.test(error.errMsg || '')) this.setData({ actionError: error.message || '文件读取失败，请重试。' });
      }
      finally { if (!this._detached) this.setData({ downloadId: '' }); }
    }
  }
}));
