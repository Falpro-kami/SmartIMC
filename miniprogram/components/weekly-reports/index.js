const weeklyTitle = require('../../utils/weekly-title');
const weekly = require('../../services/weekly');
const uploads = require('../../services/uploads');
const formModel = require('../../utils/weekly-form');
const profiles = require('../../services/profile');
function scheduledChange(form, field, value) {
  const next = { ...form, [field]: value };
  const stamp = (day, time) => Date.parse(day + 'T' + time + ':00+08:00');
  const delta = stamp(next.publishDate, next.publishTime) - stamp(form.publishDate, form.publishTime);
  const shifted = {};
  for (const key of ['deadline', 'missing']) {
    const label = weekly.dateLabel(stamp(form[key + 'Date'], form[key + 'Time']) + delta);
    shifted['form.' + key + 'Date'] = label.slice(0, 10);
    shifted['form.' + key + 'Time'] = label.slice(11);
  }
  if (field === 'publishDate') {
    const start = weekly.dateLabel(stamp(form.startDate, '00:00') + delta).slice(0, 10);
    const end = weekly.dateLabel(stamp(form.endDate, '00:00') + delta).slice(0, 10);
    shifted['form.startDate'] = start;
    shifted['form.endDate'] = end;
    shifted['form.title'] = weeklyTitle(start);
  }
  return shifted;
}
Component(require('../../practice/component')('weekly-reports', {
  properties: { initialPeriod: { type: String, value: '' }, initialView: { type: String, value: 'detail' }, initialOwner: { type: String, value: '' }, initialTemplate: String, chooseTemplate: Boolean },
  data: { mode: 'list', loading: true, busy: false, previewing: false, error: '', actionError: '', saveState: '', periods: [], listGroups: [], hasMore: false,
    isLeader: false, canManage: false, canReadTeam: false, canRemind: false, canExport: false, selected: null, report: null, own: true,
    files: [], answers: {}, selectedFields: [], inheritedFields: [], sourcePeriodId: '', memoryWarning: '', imageURLs: {}, templatesOpen: false, choosingTemplate: false, periodTemplate: null, preview: null, previewMode: 'outline', previewKind: 'template', formUploading: false, rows: [], filteredRows: [], filter: 'all', total: 0, submitted: 0, form: null, members: [], memberQuery: '', shownMembers: [] },
  lifetimes: { attached() { this.startLive(); this.initialize(); }, detached() { clearTimeout(this._draftTimer); this.flushForm(); this._detached = true; this.stopLive(); if (this._previewChannel && this._previewChannel.off) this._previewChannel.off(this._previewEvent, this._previewListener); this._epoch = (this._epoch || 0) + 1; } },
  pageLifetimes: {
    show() { this.startLive(); if (!this._initializing && !this.data.busy && !this._choosing && !this._nativeFile && !this._unsaved && !this._formDirty && !this._formPending && !this._formSave && this.data.mode !== 'form') {
      const force = this._livePending === true; this._livePending = false;
      if (this._initialized) this.refresh(force, true); else this.initialize(force);
    } },
    hide() { clearTimeout(this._draftTimer); this.flushForm(); if (this._initializing) this._initialInterrupted = true; this.stopLive(); this._epoch = (this._epoch || 0) + 1; }
  },
  methods: {
    async initialize(force = false) {
      if (this._initializing || this._detached) return;
      this._initializing = true;
      this._initialInterrupted = false;
      const epoch = this._epoch = (this._epoch || 0) + 1;
      try {
        const periodId = this.properties.initialPeriod;
        const view = this.properties.initialView;
        if (view === 'submission-preview') {
          this._initialized = true;
          this.update({ mode: 'preview', previewKind: 'submission', previewMode: 'reading', loading: false, error: '请从本人周报填写页面打开预览。' });
          this.receivePreview('weeklySubmissionPreview', value => {
            if (value && value.periodId === periodId && typeof value.memberName === 'string' && Array.isArray(value.files)) this.update({ preview: value, selected: { id: periodId }, error: '' });
          });
          return;
        }
        if (['publish', 'settings', 'templates', 'template-edit', 'template-preview', 'period-form'].includes(view)) {
          const rights = await weekly.call('list', { offset: 0 }, force);
          if (this._detached || epoch !== this._epoch) return;
          this.update(this.rights(rights));
          if (!this.data.canManage) throw new Error('没有周报管理权限。');
          if (view === 'template-preview' || view === 'period-form') {
            this._initialized = true;
            this.update({ mode: 'preview', loading: false, error: view === 'period-form' ? '请从周期设置打开本期表单。' : '请从模板编辑页面打开预览。' });
            this.receivePreview(view === 'period-form' ? 'weeklyPeriodForm' : 'weeklyTemplatePreview', value => { if (value && value.schema && Array.isArray(value.schema.sections)) this.update(view === 'period-form' ? { periodTemplate: value, templatesOpen: true, mode: 'templates', error: '' } : { preview: value, error: '' }); });
            return;
          }
          if (view === 'templates' || view === 'template-edit') {
            this._initialized = true;
            this.update({ mode: 'templates', templatesOpen: true, choosingTemplate: this.properties.chooseTemplate, loading: false });
            return;
          }
          if (periodId) this.update({ selected: { id: periodId } });
          return await this.editPeriod(view === 'settings');
        }
        if (!periodId) return await this.loadList(false, force);
        this._initialized = true;
        if (this.properties.initialView !== 'team') return await this.openPeriod(periodId, this.properties.initialOwner || '', force);
        this.update({ mode: 'team', loading: true, error: '' });
        const result = await weekly.call('get', { periodId, skipPrefill: true }, force);
        if (this._detached || epoch !== this._epoch) return;
        this.update({ ...this.rights(result), selected: weekly.periodView(result.period) });
        if (!this.data.canReadTeam) throw new Error('没有查看团队周报的权限。');
        await this.loadTeam(force);
      } catch (error) { if (!this._detached && epoch === this._epoch) this.update({ error: error.message, loading: false }); }
      finally {
        this._initializing = false;
        if (this._initialInterrupted && this._visible && !this._detached) { this._initialInterrupted = false; this.refresh(false, true); }
        else this.refreshLive();
      }
    },
    navigateWeekly(periodId = '', view = 'detail', ownerId = '', replace = false) {
      if (this.data.busy || this._navigating || this._detached ||
        (periodId && !/^wp_[a-f0-9]{32}$/.test(periodId)) || (ownerId && !/^user_[a-f0-9]{32}$/.test(ownerId))) return;
      const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
      const matches = page => {
        const options = page.options || {};
        return page.route === 'pages/module/index' && options.id === 'weekly' && (options.period || '') === periodId &&
          (!periodId ? !['publish', 'templates', 'template-edit', 'settings', 'template-preview', 'period-form', 'submission-preview'].includes(options.view) : ((options.view || 'detail') === view && (view === 'team' || (options.owner || '') === ownerId)));
      };
      let delta = 0;
      for (let i = pages.length - 2; i >= 0; i--) if (matches(pages[i])) { delta = pages.length - 1 - i; break; }
      this._navigating = true;
      const callbacks = {
        fail: () => { if (this._detached) wx.showToast({ title: '页面打开失败，请重试', icon: 'none' }); else this.update({ actionError: '页面打开失败，请重试。' }); },
        complete: () => { this._navigating = false; }
      };
      if (delta) return wx.navigateBack({ delta, ...callbacks });
      if (!periodId && pages.length && matches(pages[pages.length - 1])) { this._navigating = false; return this.loadList(); }
      const url = '/pages/module/index?id=weekly' + (periodId ? '&period=' + periodId + (view === 'team' ? '&view=team' : ownerId ? '&owner=' + ownerId : '') : '');
      // A notification may open a period without a list ancestor. Replace the flow's
      // first weekly page so "周报列表" cannot lead back into a stale member detail.
      if (replace && !periodId) {
        let root = pages.length - 1;
        while (root > 0 && pages[root - 1].route === 'pages/module/index' && (pages[root - 1].options || {}).id === 'weekly') root--;
        if (root < pages.length - 1) return wx.navigateBack({ delta: pages.length - 1 - root,
          success: () => wx.redirectTo({ url, ...callbacks }), fail: callbacks.fail,
          complete: result => { if (/fail/.test(result.errMsg || '')) callbacks.complete(); }
        });
      }
      return replace ? wx.redirectTo({ url, ...callbacks }) : wx.navigateTo({ url, ...callbacks });
    },
    startLive() {
      this._visible = true;
      if (this._initialized && !this._detached) this.advancePhase();
      if (!this._unsubscribeLive && weekly.subscribe) this._unsubscribeLive = weekly.subscribe(() => { this._livePending = true; this.refreshLive(); });
    },
    stopLive() { this._visible = false; clearTimeout(this._timingTimer); if (this._unsubscribeLive) this._unsubscribeLive(); this._unsubscribeLive = null; },
    advancePhase() {
      if (!weekly.nextBoundary || !weekly.periodView) return;
      const {mode, periods, selected} = this.data;
      if (mode === 'list' && periods?.length) {
        const rows = periods.map(weekly.periodView);
        if (rows.some((row,i) => row.phase !== periods[i].phase)) this.update({ periods:rows });
        this.watchBoundaries(rows);
      } else if ((mode === 'detail' || mode === 'team') && selected?.status) {
        const period = weekly.periodView(selected);
        if (period.phase !== selected.phase) this.update({ selected:period });
        this.watchBoundaries([period]);
      }
    },
    watchBoundaries(periods) {
      clearTimeout(this._timingTimer);
      if (!this._visible || this._detached) return;
      const now = Date.now();
      const next = weekly.nextBoundary(periods, now);
      if (Number.isFinite(next)) this._timingTimer = setTimeout(() => {
        if (!this._visible || this._detached) return;
        // The label must advance even if a dirty form defers a full refresh.
        this.advancePhase();
        this._livePending = true;
        this.refreshLive();
      }, Math.min(next - now + 250, 2147483647));
    },
    async refreshLive() {
      if (!this._livePending || this._initializing || this._liveLoading || this._detached || !this._unsubscribeLive || this.data.loading || this.data.busy || this._previewing || this._choosing || this._nativeFile || this._unsaved || this._formDirty || this._formPending || this._formSave || this.data.mode === 'form') return;
      this._livePending = false;
      this._liveLoading = true;
      try { await this.refresh(true, true); }
      finally { this._liveLoading = false; this.refreshLive(); }
    },
    update(data) { if (!this._detached) {
      if (weekly.listLayout && ['periods', 'isLeader', 'canManage', 'canReadTeam'].some(key => Object.prototype.hasOwnProperty.call(data, key))) data.listGroups = weekly.listLayout(data.periods || this.data.periods, { ...this.data, ...data });
      this.setData(data); if (data.busy === false || data.loading === false) this.refreshLive();
    } },
    async refresh(force = false, quiet = false) {
      if (this._initializing) return;
      if (['publish', 'settings', 'templates', 'template-edit', 'template-preview', 'period-form', 'submission-preview'].includes(this.properties.initialView)) {
        if (!this._initialized) return this.initialize(force === true);
        if (this.properties.initialView === 'templates' && force && this.selectComponent) { const child = this.selectComponent('#template-panel'); if (child) return child.load(); }
        return;
      }
      if (this.properties.initialPeriod && (!this.data.selected || this.properties.initialView === 'team' && !this.data.canReadTeam)) return this.initialize(force === true);
      if (this.data.mode === 'form') return;
      if (this.data.mode === 'team' && this.data.selected) return this.loadTeam(force === true, quiet);
      if (this.data.mode === 'detail' && this.data.selected) return this.openPeriod(this.data.selected.id, this._ownerId, force === true, quiet);
      return this.loadList(false, force === true, quiet);
    },
    async loadList(more = false, force = false, quiet = false) {
      if (this.data.busy || (more && (this.data.loading || !this.data.hasMore))) return;
      const retainedOffset = this._offset || 0;
      const epoch = this._epoch = (this._epoch || 0) + 1;
      const cached = !more && weekly.peek && weekly.peek('list', { offset: 0 });
      if (cached && (!quiet || !this.data.periods.length)) { this._offset = cached.nextOffset; this.update({ ...this.rights(cached), periods: cached.periods.map(weekly.periodView), hasMore: cached.hasMore }); }
      this.update({ mode: 'list', appending: more, loading: more || (!quiet && !cached && !this.data.periods.length), error: '', actionError: '' });
      try {
        let result = await weekly.call('list', { offset: more ? this._offset : 0 }, force);
        if (quiet && !more) {
          const target = retainedOffset, rows = result.periods.slice();
          while (result.hasMore && result.nextOffset < target) {
            result = await weekly.call('list', { offset: result.nextOffset }, force);
            if (this._detached || epoch !== this._epoch) return;
            rows.push(...result.periods);
          }
          result = { ...result, periods: Array.from(new Map(rows.map(row => [row.id, row])).values()) };
        }
        if (this._detached || epoch !== this._epoch) return;
        this._offset = result.nextOffset;
        const combined = (more ? this.data.periods : []).concat(result.periods.map(weekly.periodView));
        const periods = Array.from(new Map(combined.map(row => [row.id, row])).values());
        this.update({ ...this.rights(result), periods, hasMore: result.hasMore });
        this.watchBoundaries(periods);
        if (!this._initialized) {
          this._initialized = true;
        }
      } catch (error) { if (epoch === this._epoch && (!quiet || ['MEMBERSHIP_REQUIRED', 'FORBIDDEN'].includes(error.code))) this.update({ error: error.message, periods: [], canManage: false }); }
      finally { if (epoch === this._epoch) this.update({ loading: false, appending: false }); }
    },
    rights(r) { return { isLeader: r.isLeader === true, canManage: !!r.canManage, canReadTeam: !!r.canReadTeam, canRemind: !!r.canRemind, canExport: !!r.canExport }; },
    loadMore() { return this.loadList(true); },
    choosePeriod(e) { return this.navigateWeekly(e.currentTarget.dataset.id); },
    enterPeriod(e) {
      const p = this.data.periods.find(p => p.id === e.currentTarget.dataset.id);
      if (!p) return;
      const entry = weekly.listEntry(p, this.data);
      if (entry.action === 'settings') return this.navigateEditor('settings', '', null, p.id);
      return this.navigateWeekly(p.id, entry.action === 'team' ? 'team' : 'detail');
    },
    teamFromList(e) { if (this.data.canReadTeam && this.data.periods.some(p => p.id === e.currentTarget.dataset.id)) return this.navigateWeekly(e.currentTarget.dataset.id, 'team'); },
    async periodMenu(e) {
      if (!this.data.canManage || this.data.busy || this._menuOpen) return;
      const p = this.data.periods.find(p => p.id === e.currentTarget.dataset.id);
      if (!p) return;
      this._menuOpen = true;
      try {
        const items = p.supersededBy ? ['删除周报'] : ['周期设置', '删除周报'];
        const choice = await wx.showActionSheet({ itemList: items });
        if (this._detached || !this.data.canManage) return;
        if (items[choice.tapIndex] === '周期设置') return this.navigateEditor('settings', '', null, p.id);
        if (items[choice.tapIndex] === '删除周报') return this.deletePeriod(e);
      } catch (error) { if (!/cancel/i.test(error.errMsg || '')) this.update({ actionError: error.message || '操作菜单打开失败，请重试。' }); }
      finally { this._menuOpen = false; }
    },
    openTeam() { if (this.data.selected && this.data.canReadTeam) return this.navigateWeekly(this.data.selected.id, 'team'); },
    async openPeriod(periodId, ownerId = '', force = false, quiet = false) {
      if (this.data.busy) return;
      const epoch = this._epoch = (this._epoch || 0) + 1;
      this._ownerId = ownerId;
      this._unsaved = null;
      const generation = this._formGeneration;
      const query = { periodId, ...(ownerId ? { ownerId } : {}) }, cached = weekly.peek && weekly.peek('get', query);
      if (cached && !quiet) this.accept(cached);
      if (!quiet) this.update({ mode: 'detail', loading: !cached, error: '', actionError: '', ...(cached ? {} : { selected: null, report: null, files: [] }), saveState: '' });
      try {
        const result = await weekly.call('get', query, force);
        if (epoch === this._epoch && !this._detached) {
          if (this.data.selected?.id === periodId && (result.report?.revision || 0) < (this.data.report?.revision || 0)) return;
          if (generation !== this._formGeneration || this._formDirty || this._formPending || this._formSave || this._formUploading || this.data.busy) return;
          if (quiet && (this.data.busy || this._choosing || this._nativeFile || this._unsaved || this._formDirty || this._formPending || this._formSave || this.data.mode !== 'detail')) { this._livePending = true; return; }
          this.accept(result);
        }
      } catch (error) { if (epoch === this._epoch && (!quiet || ['MEMBERSHIP_REQUIRED', 'FORBIDDEN'].includes(error.code))) this.update({ error: error.message }); }
      finally { if (epoch === this._epoch) this.update({ loading: false }); }
    },
    accept(result) {
      if (typeof wx.setNavigationBarTitle === 'function') wx.setNavigationBarTitle({ title: result.own && !result.isLeader && !(result.member && result.member.roles || []).includes('leader') && result.period.canEdit ? '填写周报' : '周报详情' });
      this.watchBoundaries([result.period]);
      this._draftRevision = result.report ? result.report.revision : 0;
      const previous = result.own && result.period.canEdit && !result.report ? result.prefill : null;
      const values = result.report || previous || {};
      const sourcePeriodId = previous?.sourcePeriodId || (result.report?.status === 'draft' && this.data.selected?.id === result.period.id ? this.data.sourcePeriodId : '');
      this.update({ ...this.rights(result), selected: weekly.periodView(result.period), report: result.report, own: result.own, ownerName: result.ownerName,
        inheritedFields: result.inheritedFields || [], sourcePeriodId, memoryWarning: result.memoryWarning || '',
        answers: values.answers || {}, imageURLs: { ...(sourcePeriodId && result.report ? this.data.imageURLs : {}), ...result.imageURLs },
        selectedFields: formModel.selected(result.period.schema, values.answers || {}, values.selectedFields),
        files: (values.files || []).map(weekly.fileView), submittedLabel: weekly.dateLabel(result.report && result.report.submittedMs) });
    },
    async addFiles() {
      if (this.data.busy || !this.data.own || !this.data.selected.canEdit || this._unsaved) return;
      if (this.data.files.length >= 5) { this.update({ actionError: '最多上传5个文件。' }); return; }
      this._choosing = true;
      try {
        const chosen = await uploads.chooseDocuments({ count: 5 - this.data.files.length, extensions: ['doc', 'docx', 'pdf'], maxBytes:5 * 1024 * 1024 });
        if (this._detached) return;
        this.update({ busy: true, actionError: '', saveState: '正在上传…' });
        for (const file of chosen) {
          if (file.size > 5 * 1024 * 1024 || !/\.(pdf|docx?)$/i.test(file.name || '')) throw new Error('支持 Word、PDF 文档，单个文件不超过5MB。');
          if (this.data.files.reduce((n, f) => n + f.size, 0) + file.size > 10 * 1024 * 1024) throw new Error('每份周报附件合计不超过10MB。');
          const periodId = this.data.selected.id, revision = this.data.report ? this.data.report.revision : 0;
          const uploaded = await weekly.upload(file, periodId, '', 'attachment', this.data.selected.formKey);
          const files = this.data.files.concat(uploaded);
          this._unsaved = { periodId, revision, formKey: this.data.selected.formKey, fileIds: files.map(f => f.id), requestId: weekly.newId('wd') };
          this.update({ files, saveState: '正在自动保存…' });
          // Finish the cloud save even when the user leaves during upload.
          const result = await weekly.call('saveDraft', this._unsaved);
          this._unsaved = null;
          this.accept(result);
          this.update({ saveState: '已自动保存' });
          if (this._detached) break;
        }
      } catch (error) { if (!/cancel/i.test(error.errMsg || '')) this.update({ actionError: error.message || '文件上传失败，请重试。', saveState: this._unsaved ? '自动保存失败' : '' }); }
      finally { this._choosing = false; this.update({ busy: false }); }
    },
    async removeFile(e) {
      if (this.data.busy || this._unsaved || !this.data.own || !this.data.selected.canEdit) return;
      const files = this.data.files.filter(f => f.id !== e.currentTarget.dataset.id);
      this._unsaved = { periodId: this.data.selected.id, revision: this.data.report ? this.data.report.revision : 0, formKey: this.data.selected.formKey, fileIds: files.map(f => f.id), requestId: weekly.newId('wd') };
      this.update({ files });
      return this.retrySave();
    },
    async retrySave() {
      if (this.data.selected && this.data.selected.schema) return this.flushForm();
      if (!this._unsaved || this.data.busy) return;
      this.update({ busy: true, actionError: '', saveState: '正在自动保存…' });
      try {
        const result = await weekly.call('saveDraft', this._unsaved);
        this._unsaved = null;
        this.accept(result);
        this.update({ saveState: '已自动保存' });
      } catch (error) { this.update({ actionError: error.message, saveState: '自动保存失败' }); }
      finally { this.update({ busy: false }); }
    },
    async finishDraft() {
      while (this._formSave || this._formPending || this._formDirty) {
        if (this._detached || this.data.busy || this._formUploading || !this.data.own || !this.data.selected?.schema) return false;
        if (!await this.flushForm()) return false;
      }
      return !this._detached && !this._formUploading && !this.data.busy;
    },
    async submit() {
      if (this.data.busy || this._previewing || this._unsaved || this._formUploading || !this.data.own || !this.data.selected.canEdit || (!this.data.selected.schema && !this.data.files.length)) return;
      clearTimeout(this._draftTimer);
      if (this._submitting) return;
      this._submitting = true;
      try {
        if (!await this.finishDraft() || this._previewing || !this.data.selected.canEdit) return;
      } finally { this._submitting = false; }
      this.update({ busy: true, actionError: '' });
      try {
        const revision = this.data.report ? this.data.report.revision : 0;
        if (!this._submitToken || this._submitRevision !== revision) { this._submitToken = weekly.newId('ws'); this._submitRevision = revision; }
        const result = await weekly.call('submit', { periodId: this.data.selected.id, revision, formKey: this.data.selected.formKey, fileIds: this.data.files.map(f => f.id), ...(this.data.selected.schema ? { answers: this.data.answers, selectedFields: this.data.selectedFields, sourcePeriodId: this.data.sourcePeriodId } : {}), requestId: this._submitToken });
        this.accept(result);
        this.update({ saveState: '' });
        if (!this._detached) wx.showToast({ title: '周报已提交', icon: 'success' });
      } catch (error) { this.update({ actionError: error.message }); }
      finally { this.update({ busy: false }); }
    },
    answersChange(e) {
      if (this.data.busy || !this.data.own || !this.data.selected.canEdit) return;
      this._formDirty = true; this._formGeneration = (this._formGeneration || 0) + 1;
      const inheritedFields = this.data.inheritedFields.filter(id => JSON.stringify(e.detail.answers[id]) === JSON.stringify(this.data.answers[id]));
      this.update({ inheritedFields, answers: e.detail.answers, selectedFields: formModel.selected(this.data.selected.schema, e.detail.answers, e.detail.selectedFields), saveState: '正在自动保存…', actionError: '' });
      clearTimeout(this._draftTimer);
      this._draftTimer = setTimeout(() => this.flushForm(), 700);
    },
    formUpload(e) { this._uploads = Math.max(0, (this._uploads || 0) + (e.detail.value ? 1 : -1)); this._formUploading = this._uploads > 0; this._choosing = this._formUploading; this.update({ formUploading: this._formUploading }); if (!this._formUploading && this._formDirty) this.flushForm(); },
    flushForm() {
      if (this._formSave) return this._formSave;
      if (!this.data.selected || !this.data.selected.schema || !this.data.own || this._formUploading || this.data.busy || (!this._formDirty && !this._formPending)) return Promise.resolve(true);
      if (!this._formPending) {
        this._formPending = { periodId: this.data.selected.id, revision: this._draftRevision || 0, formKey: this.data.selected.formKey, answers: JSON.parse(JSON.stringify(this.data.answers)), selectedFields: this.data.selectedFields.slice(), inheritedFields: this.data.inheritedFields.slice(), sourcePeriodId: this.data.sourcePeriodId, requestId: weekly.newId('wd') };
        this._savingGeneration = this._formGeneration; this._formDirty = false;
      }
      this.update({ saveState: '正在自动保存…', actionError: '' });
      let failed = false;
      this._formSave = weekly.call('saveDraft', this._formPending).then(result => {
        this._draftRevision = result.report.revision; this._formPending = null;
        if (this._savingGeneration === this._formGeneration) { this.accept(result); this.update({ saveState: '已自动保存' }); }
        else this.update({ report: result.report, saveState: '正在自动保存…' });
        return true;
      }).catch(error => { failed = true; if (['INVALID_FORM', 'FILE_LIMIT', 'INVALID_INPUT'].includes(error.code)) { this._formPending = null; this._formDirty = true; } this.update({ saveState: '自动保存失败', actionError: error.message }); return false; })
        .finally(() => { this._formSave = null; if (this._formDirty && !failed) this.flushForm(); else this.refreshLive(); });
      return this._formSave;
    },
    fieldFile(e) { return this.useFile({ currentTarget: { dataset: e.detail } }); },
    receivePreview(name, accept) {
      const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [], page = pages[pages.length - 1];
      const channel = page && page.getOpenerEventChannel && page.getOpenerEventChannel();
      this._previewEvent = name; this._previewChannel = channel;
      this._previewListener = value => { if (!this._detached) accept(value); };
      if (channel && channel.on) channel.on(name, this._previewListener);
    },
    async previewSubmission() {
      if (this._submitting || this.data.busy || this._navigating || this._detached || this.data.formUploading || this._previewing || !this.data.own || !this.data.selected || this.data.isLeader && !(this.data.selected.required && this.data.selected.missingAtMs)) return;
      this._previewing = true;
      this.update({ previewing: true });
      clearTimeout(this._draftTimer);
      try {
        if (!await this.finishDraft()) return;
        if (this._unsaved) throw new Error('请先重试自动保存，再预览周报。');
        if (this._detached || this.data.busy) return;
        const preview = JSON.parse(JSON.stringify({ periodId: this.data.selected.id, schema: this.data.selected.schema || null, memberName: this.data.ownerName || '-',
          answers: this.data.answers, selectedFields: this.data.selectedFields, files: this.data.files, imageURLs: this.data.imageURLs }));
        this._navigating = true;
        wx.navigateTo({ url: '/pages/module/index?id=weekly&view=submission-preview&period=' + this.data.selected.id,
          success: result => { if (result.eventChannel) result.eventChannel.emit('weeklySubmissionPreview', preview); },
          fail: () => this.update({ actionError: '预览打开失败，请重试。' }), complete: () => { this._navigating = false; } });
      } catch (error) { this.update({ actionError: error.message }); }
      finally { this._previewing = false; this.update({ previewing: false }); }
    },
    navigateEditor(view, templateId = '', preview = null, contextPeriod = '') {
      if (!this.data.canManage || this.data.busy || this._navigating || this._detached || !['publish', 'settings', 'templates', 'template-edit', 'template-preview', 'period-form'].includes(view)) return;
      if (view === 'template-edit' && templateId !== 'new' && !/^wt_[a-f0-9]{32}$/.test(templateId)) return;
      const periodId = view === 'settings' && (contextPeriod || this.data.selected && this.data.selected.id);
      if (view === 'settings' && !/^wp_[a-f0-9]{32}$/.test(periodId || '')) return;
      const choose = view === 'templates' && this.data.mode === 'form';
      const url = '/pages/module/index?id=weekly&view=' + view + (periodId ? '&period=' + periodId : '') + (templateId ? '&template=' + templateId : '') + (choose ? '&choose=1' : '');
      this._navigating = true;
      return wx.navigateTo({ url, success: result => { if (preview && result.eventChannel) result.eventChannel.emit(view === 'period-form' ? 'weeklyPeriodForm' : 'weeklyTemplatePreview', preview); }, events: { weeklyTemplateSelected: template => {
        if (!this._detached && this.data.form && this.data.canManage) this.update({ 'form.schema': template.schema, 'form.templateName': template.name, 'form.templateId': template.id || '' });
      } }, fail: () => this.update({ actionError: '页面打开失败，请重试。' }), complete: () => { this._navigating = false; } });
    },
    manageTemplates() { return this.navigateEditor('templates'); },
    editPeriodForm() { if (this.data.form) return this.navigateEditor('period-form', '', { id: this.data.form.templateId || '', name: this.data.form.templateName || '本期表单', schema: this.data.form.schema || formModel.defaults() }); },
    openEdition(e) { if (this.data.selected && [this.data.selected.previousPeriodId, this.data.selected.supersededBy].includes(e.currentTarget.dataset.id)) return this.navigateWeekly(e.currentTarget.dataset.id); },
    editTemplate(e) { return this.navigateEditor('template-edit', e.detail.id); },
    async previewTemplate(e) {
      if (this._previewing || this._navigating || this.data.busy || !this.data.canManage) return;
      this._previewing = true;
      try { const result = await profiles.load(); return this.navigateEditor('template-preview', '', { ...e.detail, memberName: result.profile && result.profile.name || '-', answers: {}, files: [], imageURLs: {}, selectedFields: [] }); }
      catch (error) { this.update({ actionError: error.message || '姓名读取失败，请重试。' }); }
      finally { this._previewing = false; }
    },
    previewMode(e) { this.update({ previewMode: e.currentTarget.dataset.mode === 'reading' ? 'reading' : 'outline' }); },
    closeTemplates() {
      const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
      if (pages.length > 1) return wx.navigateBack();
      return this.navigateWeekly('', 'detail', '', true);
    },
    selectTemplate(e) {
      const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [], page = pages[pages.length - 1];
      const channel = page && page.getOpenerEventChannel && page.getOpenerEventChannel();
      if (!(this.properties.chooseTemplate || this.properties.initialView === 'period-form') || !channel || !channel.emit) { this.update({ actionError: '请从发布周报或周期设置页面选择表单。' }); return; }
      channel.emit('weeklyTemplateSelected', e.detail);
      return this.closeTemplates();
    },
    async exportWord() {
      const report = this.data.report;
      if (!this.data.own || report?.status !== 'submitted' || this.data.busy || this._formUploading) return;
      this._nativeFile = true;
      this.update({ busy: true, actionError: '' });
      try {
        const file = await weekly.exportWord(this.data.selected, this.data.ownerName, report);
        if (!this._detached) await wx.openDocument({ filePath: file.filePath, fileType: file.ext, showMenu: true });
      } catch (error) {
        if (!/cancel/i.test(error.errMsg || '')) this.update({ actionError: error.message || '导出失败，请重新尝试。' });
      } finally { this._nativeFile = false; this.update({ busy: false }); }
    },
    async useFile(e) {
      if (this.data.busy) return;
      this._nativeFile = true;
      this.update({ busy: true, actionError: '' });
      try {
        const file = await weekly.download(e.currentTarget.dataset.id, e.currentTarget.dataset.version);
        if (this._detached) return;
        if (e.currentTarget.dataset.share) {
          if (typeof wx.shareFileMessage !== 'function') throw new Error('请在新版手机微信中导出文件。');
          await wx.shareFileMessage({ filePath: file.filePath, fileName: file.fileName });
        } else if (['jpg', 'jpeg', 'png'].includes(file.ext)) await wx.previewImage({ urls: [file.filePath] });
        else await wx.openDocument({ filePath: file.filePath, fileType: file.ext, showMenu: true });
      } catch (error) { if (!/cancel/i.test(error.errMsg || '')) this.update({ actionError: error.message || '文件暂时无法打开，请下载后查看。' }); }
      finally { this._nativeFile = false; this.update({ busy: false }); }
    },
    async loadTeam(force = false, quiet = false) {
      if (this.data.busy || !this.data.selected || !this.data.canReadTeam) return;
      const periodId = this.data.selected.id, epoch = this._epoch = (this._epoch || 0) + 1;
      const cached = weekly.peek && weekly.peek('team', { periodId });
      if (cached) this.acceptTeam(cached);
      this.update({ mode: 'team', loading: quiet ? false : !cached, error: '', actionError: '' });
      try {
        const result = await weekly.call('team', { periodId }, force === true);
        if (epoch !== this._epoch) return;
        this.acceptTeam(result);
      } catch (error) { if (epoch === this._epoch && (!quiet || ['MEMBERSHIP_REQUIRED', 'FORBIDDEN'].includes(error.code))) this.update({ error: error.message }); }
      finally { if (epoch === this._epoch) this.update({ loading: false }); }
    },
    acceptTeam(result) { const previous = new Map(this.data.rows.map(r => [r.id, r])); const rows = result.rows.map(r => { const old = previous.get(r.id); return { ...r, ...(old && old.version === r.version && old.status === r.status ? { expanded: old.expanded || false, detail: old.detail || null } : {}), statusLabel: r.timingLabel || weekly.statusLabel(r.status), dateLabel: weekly.dateLabel(r.submittedMs) }; });
      this.update({ selected: weekly.periodView(result.period), rows, total: result.total, counts: result.counts || null, submitted: result.submitted }); this.applyFilter();
      this.watchBoundaries([result.period]);
    },
    async toggleTeamContent(e) {
      const row = this.data.rows.find(r => r.id === e.currentTarget.dataset.id);
      if (!row || row.status !== 'submitted' || this.data.busy) return;
      if (row.expanded) { this.update({ rows: this.data.rows.map(r => r.id === row.id ? { ...r, expanded: false } : r) }); this.applyFilter(); return; }
      this.update({ busy: true, actionError: '' });
      try {
        const result = await weekly.call('get', { periodId: this.data.selected.id, ownerId: row.id, submittedOnly: true });
        this.update({ rows: this.data.rows.map(r => r.id === row.id ? { ...r, expanded: true, detail: result } : r) }); this.applyFilter();
      } catch (error) { this.update({ actionError: error.message }); }
      finally { this.update({ busy: false }); }
    },
    setFilter(e) { this.update({ filter: e.currentTarget.dataset.value }); this.applyFilter(); },
    applyFilter() { this.update({ filteredRows: this.data.rows.filter(r => this.data.filter === 'all' || (this.data.filter === 'pending' ? ['draft', 'unsubmitted'].includes(r.status) : r.status === this.data.filter || r.timing === this.data.filter)) }); },
    openTeamReport(e) { const row = this.data.rows.find(r => r.id === e.currentTarget.dataset.id); if (row && row.status === 'submitted' && this.data.selected && this.data.canReadTeam) return this.navigateWeekly(this.data.selected.id, 'detail', row.id); },
    async remind() {
      if (this.data.busy || !this.data.canRemind || !this.data.selected) return;
      this.update({ busy: true, actionError: '' });
      try {
        const makeup = this.data.selected.phase === 'expired' && this.data.selected.missingAtMs;
        const confirm = await wx.showModal({ title: makeup ? '提醒补交' : '催交周报',
          content: makeup ? '提醒缺交成员补交周报？补交后仍计入缺交。' : '向本周期尚未提交的成员发送消息提醒？', confirmText: '发送' });
        if (!confirm.confirm || this._detached) return;
        const result = await weekly.call('remind', { periodId: this.data.selected.id });
        if (!this._detached) wx.showToast({ title: result.duplicate ? '今天已催交，请勿重复发送' : result.count ? '提醒已发送' : '暂无需要催交的成员', icon: 'none' });
      } catch (error) { this.update({ actionError: error.message }); }
      finally { this.update({ busy: false }); }
    },
    async exportStats() {
      if (this.data.busy || !this.data.canExport) return;
      this._nativeFile = true;
      this.update({ busy: true, actionError: '' });
      try {
        const file = await weekly.exportStats(this.data.selected.id);
        if (this._detached) return;
        if (typeof wx.shareFileMessage === 'function') await wx.shareFileMessage(file);
        else if (typeof wx.saveFileToDisk === 'function') await wx.saveFileToDisk({ filePath: file.filePath });
        else throw new Error('请在新版手机微信中导出统计。');
      } catch (error) { if (!/cancel/i.test(error.errMsg || '')) this.update({ actionError: error.message || '导出失败，请重试。' }); }
      finally { this._nativeFile = false; this.update({ busy: false }); }
    },
    newPeriod() { return this.navigateEditor('publish'); },
    editCurrentPeriod() { return this.navigateEditor('settings'); },
    async deletePeriod(e) {
      if (this.data.busy || !this.data.canManage) return;
      const id = e.currentTarget.dataset.id, p = this.data.periods.find(p => p.id === id) || (this.data.selected && this.data.selected.id === id ? this.data.selected : null);
      if (!p || p.status === 'deleted') return;
      this.update({ busy: true, actionError: '' });
      try {
        const edition = p.edition > 1 || p.supersededBy ? '（第' + (p.edition || 1) + '版）' : '';
        const choice = await wx.showModal({ title: '删除周报', content: '确认删除“' + p.title + '”' + edition + '？删除后不再显示在列表和待办中，已有草稿、提交和文件保留。' + (edition ? '其他版本不受影响。' : ''), confirmText: '删除', confirmColor: '#ad4037' });
        if (!choice.confirm || this._detached) return;
        await weekly.call('deletePeriod', { periodId: p.id, revision: p.revision, confirmDelete: true });
        if (this._detached) return;
        this.update({ busy: false });
        if (this.data.mode === 'list') await this.loadList(false, true);
        else return this.navigateWeekly('', 'detail', '', true);
      } catch (error) { this.update({ actionError: error.message }); }
      finally { this.update({ busy: false }); }
    },
    async editPeriod(existing) {
      if (this.data.busy || !this.data.canManage) return;
      const epoch = this._epoch = (this._epoch || 0) + 1;
      const currentId = this.data.selected && this.data.selected.id;
      this.update({ busy: true, actionError: '' });
      try {
        const roster = await weekly.call('roster');
        if (this._detached || epoch !== this._epoch) return;
        let form;
        if (existing) {
          const result = await weekly.call('configuration', { periodId: currentId });
          if (this._detached || epoch !== this._epoch) return;
          const p = result.period, deadline = weekly.dateLabel(p.deadlineMs);
          const publish = weekly.dateLabel(p.publishAtMs);
          form = { ...p, title: weeklyTitle(p.startDate, p.title), scheduled: p.status === 'scheduled', canSchedule: ['scheduled', 'cancelled'].includes(p.status), publishDate: p.publishAtMs ? publish.slice(0, 10) : new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10), publishTime: p.publishAtMs ? publish.slice(11) : '18:00',
            dual: !!p.missingAtMs, missingDate: weekly.dateLabel(p.missingAtMs || p.deadlineMs + 86400000).slice(0, 10),
            missingTime: weekly.dateLabel(p.missingAtMs || p.deadlineMs + 86400000).slice(11),
            deadlineDate: deadline.slice(0, 10), deadlineTime: deadline.slice(11), statusIndex: Math.max(0, ['open', 'closed', 'archived'].indexOf(p.status)) };
          const known = new Set(roster.members.map(m => m.id));
          roster.members.push(...p.roster.filter(m => !known.has(m.id)));
        } else {
          const today = new Date(Date.now() + 8 * 3600000);
          const monday = today.getTime() - ((today.getUTCDay() + 6) % 7) * 86400000;
          const date = new Date(monday).toISOString().slice(0, 10), end = new Date(monday + 6 * 86400000).toISOString().slice(0, 10);
          form = { id: weekly.newId('wp'), revision: 0, title: weeklyTitle(date), startDate: date, endDate: end, deadlineDate: end,
            dual: true, missingDate: new Date(monday + 7 * 86400000).toISOString().slice(0, 10), missingTime: '18:00',
            schema: formModel.defaults(), templateName: '默认表单',
            deadlineTime: '18:00', status: 'open', statusIndex: 0, scheduled: false, repeatWeekly: false, canSchedule: true, publishDate: new Date(today.getTime() + 10 * 60000).toISOString().slice(0, 10),
            publishTime: new Date(today.getTime() + 10 * 60000).toISOString().slice(11, 16), allowLateSubmit: true, allowLateEdit: false, roster: [] };
        }
        const members = roster.members.map(m => { const selected = form.roster.find(r => r.id === m.id); return { ...m, selected: existing ? !!selected : true, exempt: selected && selected.exempt || '' }; });
        this._initialized = true;
        this.update({ mode: 'form', loading: false, form, members, memberQuery: '', shownMembers: members, error: '', actionError: '' });
      } catch (error) { this.update({ loading: false, actionError: error.message, ...(!this._initialized ? { error: error.message } : {}) }); }
      finally { this.update({ busy: false }); }
    },
    formInput(e) {
      const field = e.currentTarget.dataset.field, value = e.detail.value;
      if (!['startDate', 'endDate', 'deadlineDate', 'deadlineTime', 'missingDate', 'missingTime', 'publishDate', 'publishTime', 'allowLateSubmit', 'allowLateEdit', 'dual', 'repeatWeekly'].includes(field)) return;
      const shift = this.data.form.scheduled && ['publishDate', 'publishTime'].includes(field);
      this.update({ ...(shift ? scheduledChange(this.data.form, field, value) : {}), ...(field === 'startDate' ? { 'form.title': weeklyTitle(value) } : {}), ['form.' + field]: value });
    },
    scheduleInput(e) { this.update({ 'form.scheduled': e.detail.value, 'form.status': e.detail.value ? 'scheduled' : 'open' }); },
    statusInput(e) { const index = Number(e.detail.value); if (index >= 0 && index < 3) this.update({ 'form.statusIndex': index, 'form.status': ['open', 'closed', 'archived'][index] }); },
    searchMembers(e) { this.update({ memberQuery: e.detail.value }); this.filterMembers(); },
    filterMembers() { this.update({ shownMembers: this.data.members.filter(m => m.name.includes(this.data.memberQuery.trim())) }); },
    toggleMember(e) { const id = e.currentTarget.dataset.id; this.update({ members: this.data.members.map(m => m.id === id ? { ...m, selected: !m.selected } : m) }); this.filterMembers(); },
    exemptionInput(e) { const id = e.currentTarget.dataset.id; this.update({ members: this.data.members.map(m => m.id === id ? { ...m, exempt: e.detail.value } : m) }); this.filterMembers(); },
    async cancelScheduled() {
      if (this.data.busy || !this.data.form || this.data.form.status !== 'scheduled') return;
      const result = await wx.showModal({ title: '取消定时发布', content: this.data.form.repeatWeekly ? '取消本期及后续每周发布？已发布的周报会保留。' : '确定取消这份周报的定时发布？', confirmText: '取消发布', confirmColor: '#ad4037' });
      if (result.confirm) return this.savePeriod('cancelled');
    },
    async savePeriod(override) {
      if (this.data.busy || !this.data.form || !this.data.canManage) return;
      const f = this.data.form;
      this.update({ busy: true, actionError: '' });
      try {
        if (f.dual && f.missingDate + 'T' + f.missingTime <= f.deadlineDate + 'T' + f.deadlineTime) throw new Error('缺交时间必须晚于晚交时间。');
        const payload = { id: f.id, revision: f.revision, title: f.title, startDate: f.startDate, endDate: f.endDate,
          ...(f.dual ? { missingAt: f.missingDate + 'T' + f.missingTime } : {}),
          deadline: f.deadlineDate + 'T' + f.deadlineTime, status: override === 'cancelled' ? 'cancelled' : f.status, allowLateSubmit: f.allowLateSubmit, allowLateEdit: f.allowLateEdit,
          publishAt: f.scheduled ? f.publishDate + 'T' + f.publishTime : '',
          repeatWeekly: f.scheduled && override !== 'cancelled' && !!f.repeatWeekly,
          schema: f.schema || null, templateId: f.templateId || '', templateName: f.templateName || '',
          roster: this.data.members.filter(m => m.selected).map(m => ({ id: m.id, exempt: m.exempt })) };
        let result;
        try { result = await weekly.call('savePeriod', payload); }
        catch (error) {
          if (error.code !== 'REVISION_REQUIRED' || this._detached) throw error;
          const choice = await wx.showModal({ title: '发布修订版', content: '已有成员填写或上传文件。旧版将停止填写，原草稿、提交和文件保留；成员需按新版重新填写提交。', confirmText: '发布修订版' });
          if (!choice.confirm || this._detached) return;
          result = await weekly.call('savePeriod', { ...payload, confirmRevision: true });
        }
        this.update({ busy: false, form: ['publish', 'settings'].includes(this.properties.initialView) ? { ...f, revision: f.revision + 1 } : null });
        if (['publish', 'settings'].includes(this.properties.initialView)) {
          if (!this._detached) this.navigateWeekly(result.id, 'detail', '', true);
        } else if (!this.properties.initialPeriod) {
          await this.loadList(false, true);
          if (!this._detached) this.navigateWeekly(result.id);
        } else await this.openPeriod(result.id, this.properties.initialOwner || this._ownerId || '');
      } catch (error) { this.update({ actionError: error.message }); }
      finally { this.update({ busy: false }); }
    },
    async backToList() {
      if (this.data.busy) return;
      if (this._unsaved || this.data.mode === 'form') {
        const confirm = await wx.showModal({ title: '返回周报列表', content: this._unsaved ? '附件尚未保存成功，确定离开？' : '本次周期设置尚未发布，确定离开？', confirmText: '离开' });
        if (!confirm.confirm) return;
      }
      if (this.data.mode === 'detail' && this.data.selected?.schema && !await this.finishDraft()) return;
      this._unsaved = null;
      return this.navigateWeekly('', 'detail', '', true);
    }
  }
}));
