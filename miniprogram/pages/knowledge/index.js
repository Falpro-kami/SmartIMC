const knowledge = require('../../services/knowledge');
const root = knowledge.ROOT;
function searchFrom(value) {
  if (typeof value !== 'string') return '';
  try { value = decodeURIComponent(value); } catch (_) { /* Use the supplied search text. */ }
  return value.trim().slice(0, 160);
}
const emptyForm = () => ({ title: '', summary: '', category: '', files: [] });
const filters = [{ name: '全部', value: '' }, ...knowledge.CATEGORIES.map(name => ({ name, value: name }))];
const articleCategories = knowledge.CATEGORIES.filter(name => name !== '团队云盘');
const months = Array.from({ length: 24 }, (_, i) => {
  const now = new Date(Date.now() + 8 * 3600000);
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)).toISOString().slice(0, 7);
});
const titleFor = { list: '知识库', detail: '资料详情', edit: '编辑条目', create: '新建条目', trash: '回收站', rank: '贡献榜', versions: '版本记录', suggestions: '处理建议', finance: '报销记录' };
const errorText = error => String(error?.message || error?.errMsg || '请重试').replace(/https?:\/\/[^\s]+/gi, '云存储地址');
const showError = error => wx.showToast({ title: errorText(error), icon: 'none' });
const confirm = (title, content) => knowledge.api('showModal', { title, content }).then(result => result.confirm);
const retrievalLabels = { extracting: '分片处理中', vectorizing: '向量索引中', ready: '可检索', partial: '部分可检索',
  preview: '附件仅预览', summary: '简介可检索', failed: '处理失败' };
const graphLabels = { waiting: '等待分片', pending: '提取中', updating: '已入图 · 更新中', ready: '已入图', empty: '未发现关系', failed: '处理失败' };
const processing = entry => ({
  retrievalStatus: entry.retrievalStatus, graphStatus: entry.graphStatus,
  retrievalLabel: retrievalLabels[entry.retrievalStatus] || '状态未返回',
  graphLabel: graphLabels[entry.graphStatus] || '状态未返回'
});
const processingPending = entry => ['extracting', 'vectorizing'].includes(entry.retrievalStatus) ||
  ['pending', 'updating'].includes(entry.graphStatus);

Page(require('../../utils/member-page')({
  data: { mode: 'list', scope: 'all', query: '', searched: '', category: '', categories: articleCategories, filters, driveFiles: [],
    entries: [], entry: null, form: emptyForm(), attachmentFormats: knowledge.EXTENSIONS.join('、').toUpperCase(),
    loading: false, saving: false, uploading: false, downloading: '', localFiles:{}, error: '', more: false,
    months, month: months[0], ranking: [], points: 0, own: [], versions: [], selectedVersion: null, suggestions: [], fileText: '', fileTitle: '', sourceFields: [] },
  onLoad(options = {}) {
    const requested = options.mode;
    const valid = requested === 'finance' ? /^fc_[a-f0-9]{32}$/ : /^kb_[a-f0-9]{32}$/;
    const id = valid.test(options.id || '') ? options.id : '';
    this._id = id;
    const mode = ['create', 'trash', 'rank'].includes(requested) ? requested : id ? ['edit', 'versions', 'suggestions', 'finance'].includes(requested) ? requested : 'detail' : 'list';
    const query = mode === 'list' ? searchFrom(options.query) : '';
    const requestedCategory = searchFrom(options.category);
    const category = mode === 'create' && articleCategories.includes(requestedCategory) ? requestedCategory : '';
    this.setData({ mode, query, searched: query, ...(category ? { 'form.category': category } : {}) });
    wx.setNavigationBarTitle({ title: titleFor[mode] });
  },
  onShow() {
    if (this.data.mode === 'create' || (this.data.mode === 'edit' && this.data.entry)) return;
    this.refreshLocalFiles();
    return this.load();
  },
  async refreshLocalFiles() {
    const seq = this._localSeq = (this._localSeq || 0) + 1;
    try {
      const localFiles = await knowledge.localFiles();
      if (seq === this._localSeq && this._memberActive && !this._unloaded) this.setData({localFiles});
    } catch (_) { /* The file itself is checked again when tapped. */ }
  },
  onHide() {
    clearTimeout(this._indexTimer); this._token = (this._token || 0) + 1;
    if (this._transfer) { this._transfer.cancelled = true; this._transfer.abort?.(); }
    this._pendingSave = null;
    if (this.data.saveLabel) this.setData({saveLabel:''});
    if (!this.data.membershipAllowed) {
      this.setData({saveLabel:'', downloadProgress:null, localFiles:{}, fileText:'', fileTitle:''});
    }
  },
  onUnload() {
    clearTimeout(this._indexTimer);
    clearInterval(this._uploadTimer);
    clearInterval(this._downloadTimer);
    if (this._transfer) { this._transfer.cancelled = true; this._transfer.abort?.(); }
    this._unloaded = true;
    for (const path of this._downloads || []) knowledge.fs('unlink', { filePath: path }).catch(() => {});
  },
  async onPullDownRefresh() { try { await this.load(false,true); } finally { wx.stopPullDownRefresh(); } },
  onReachBottom() { if (this.data.more && !this.data.loading) return this.load(true); },
  async load(more = false, force = false) {
    const mode = this.data.mode;
    if (mode === 'create' || mode === 'edit' && this.data.entry) return;
    clearTimeout(this._indexTimer);
    const token = this._token = (this._token || 0) + 1;
    const offset = more ? this._offset : 0;
    const current = () => !this._unloaded && this._token === token;
    const drive = mode==='list' && this.data.category==='团队云盘';
    const params = drive ? {query:this.data.searched,offset} :
      {view:mode==='trash'?'trash':this.data.scope,query:this.data.searched,category:this.data.category,offset};
    const warm = (mode==='list' || mode==='trash') && knowledge.peekList?.(drive?'driveList':'list',params);
    this.setData({ loading: !warm, error: '' });
    try {
      if (mode === 'list' && this.data.category === '团队云盘') {
        const result = await knowledge.call('driveList', params,force);
        if (!current()) return;
        this._offset = result.nextOffset;
        const files = result.files.map(knowledge.fileView);
        this.setData({ driveFiles: more ? this.data.driveFiles.concat(files) : files, more: result.more });
      } else if (mode === 'list' || mode === 'trash') {
        const result = await knowledge.call('list', params,force);
        if (!current()) return;
        this._offset = result.nextOffset;
        const items = result.entries.map(item => ({ ...item, ...processing(item), updated: knowledge.date(item.updatedMs).slice(0, 10),
          fileTypes: (item.fileTypes || []).map((label, position) => ({ label, position })) }));
        this.setData({ entries: more ? this.data.entries.concat(items) : items, more: result.more });
        if (mode === 'list') this.scheduleStatusRefresh();
      } else if (mode === 'rank') {
        const result = await knowledge.call('leaderboard', { month: this.data.month });
        if (current()) this.setData({ ranking: result.ranking, points: result.points, own: result.own.map(item => ({ ...item, date: knowledge.date(item.createdMs) })) });
      } else if (mode === 'versions') {
        const [result, detail] = await Promise.all([knowledge.call('versions', { id: this._id, offset }), knowledge.call('detail', { id: this._id })]);
        if (!current()) return;
        this._offset = result.nextOffset;
        const items = result.versions.map(item => ({ ...item, date: knowledge.date(item.updatedMs) }));
        this.setData({ entry: detail.entry, versions: more ? this.data.versions.concat(items) : items, more: result.more });
      } else if (mode === 'finance') {
        const result = await knowledge.call('finance', { id: this._id });
        if (current()) this.setData({ sourceFields: result.fields });
      } else if (mode === 'suggestions') {
        const result = await knowledge.call('suggestions', { id: this._id });
        if (current()) this.setData({ suggestions: result.suggestions });
      } else {
        const { entry } = await knowledge.call('detail', { id: this._id });
        if (!current()) return;
        entry.files = entry.files.map(knowledge.fileView);
        const categories = entry.category === '团队云盘' ? [entry.category] :
          articleCategories.includes(entry.category) ? articleCategories : [...articleCategories, entry.category];
        this.setData({ entry, entryUpdated: knowledge.date(entry.updatedMs).slice(0, 10), ...(mode === 'edit' ? { form: { ...entry }, categories } : {}) });
        if (mode === 'detail' && processingPending(entry)) {
          this._indexTimer = setTimeout(() => this.refreshDetailStatus(entry.revision), 20000);
        }
      }
    } catch (error) {
      if (current()) this.setData({ error: error.message, ...(mode === 'detail' ? { entry: null, fileTitle: '', fileText: '' } : {}),
        ...(mode === 'finance' ? { sourceFields: [] } : {}), ...(mode === 'versions' ? { versions: [], selectedVersion: null } : {}) });
    }
    finally { if (current()) this.setData({ loading: false }); }
  },
  scheduleStatusRefresh() {
    const ids = this.data.entries.filter(processingPending).slice(0, 20).map(item => item.id);
    if (ids.length) this._indexTimer = setTimeout(() => this.refreshListStatuses(ids), 20000);
  },
  async refreshListStatuses(ids) {
    const token = this._token;
    const current = () => this._memberActive && !this._unloaded && token === this._token;
    if (!current()) return;
    try {
      const { entries } = await knowledge.call('processingStatus', { ids });
      if (!current()) return;
      const byId = new Map(entries.map(item => [item.id, item]));
      if (this.data.entries.some(item => ids.includes(item.id) && byId.get(item.id)?.revision !== item.revision)) return this.load(false,true);
      const patches = {};
      this.data.entries.forEach((item, i) => {
        const updated = byId.get(item.id);
        if (!updated || updated.graphStatus === item.graphStatus && updated.retrievalStatus === item.retrievalStatus) return;
        for (const [key, value] of Object.entries(processing(updated))) patches[`entries[${i}].${key}`] = value;
      });
      if (Object.keys(patches).length) this.setData(patches);
    } catch (error) {
      if (!current()) return;
      if (error.code === 'ACCESS_DENIED') return this.load(false,true);
    }
    this.scheduleStatusRefresh();
  },
  async refreshDetailStatus(revision) {
    const token = this._token;
    const current = () => this._memberActive && !this._unloaded && token === this._token;
    if (!current()) return;
    try {
      const { entry } = await knowledge.call('detail', { id: this._id });
      if (!current()) return;
      if (entry.revision !== revision || entry.status !== 'published') return this.load();
      this.setData({ 'entry.graphStatus': entry.graphStatus, 'entry.retrievalStatus': entry.retrievalStatus,
        'entry.files': entry.files.map(knowledge.fileView) });
      if (!processingPending(entry)) return;
    } catch (error) {
      if (!current()) return;
      if (['ACCESS_DENIED', 'NOT_FOUND'].includes(error.code)) return this.load();
    }
    this._indexTimer = setTimeout(() => this.refreshDetailStatus(revision), 20000);
  },
  refresh() { this.load(); },
  loadMore() { if (!this.data.loading) this.load(true); },
  queryInput(event) { this.setData({ query: event.detail.value }); },
  search() { this.setData({ searched: this.data.query.trim(), entries: [], driveFiles: [], more: false }); return this.load(); },
  chooseFilter(event) {
    const category = event.currentTarget.dataset.category || '';
    if (category === this.data.category && this.data.scope === 'all') return;
    this.setData({ category, scope: 'all', entries: [], driveFiles: [], more: false });
    return this.load();
  },
  chooseMonth(event) { this.setData({ month: months[Number(event.detail.value)] }); this.load(); },
  async libraryMenu() {
    const personal = this.data.scope === 'mine';
    try {
      const { tapIndex } = await knowledge.api('showActionSheet', {
        itemList: ['知识图谱', personal ? '全部条目' : '我的条目', '贡献榜', '回收站']
      });
      if (tapIndex === 0) wx.navigateTo({ url: '/pages/knowledge/graph' });
      if (tapIndex === 1) {
        this.setData({ scope: personal ? 'all' : 'mine', category: '', entries: [], more: false });
        return this.load();
      }
      if (tapIndex === 2 || tapIndex === 3) wx.navigateTo({ url: root + '?mode=' + (tapIndex === 2 ? 'rank' : 'trash') });
    } catch (error) { if (!/cancel/i.test(error.errMsg || '')) showError(error); }
  },
  async detailMenu() {
    const entry = this.data.entry;
    if (!entry) return;
    const actions = [
      ...(entry.canManage ? [
        { label: '版本记录', run: () => wx.navigateTo({ url: root + '?mode=versions&id=' + entry.id }) },
        { label: '处理建议', run: () => wx.navigateTo({ url: root + '?mode=suggestions&id=' + entry.id }) }
      ] : []),
      { label: '提交纠错', run: () => this.suggest('correction') },
      entry.canManage ? { label: '移入回收站', run: () => this.applyChange('trash') } :
        { label: '建议下架', run: () => this.suggest('takedown') }
    ];
    try {
      const { tapIndex } = await knowledge.api('showActionSheet', { itemList: actions.map(item => item.label) });
      await actions[tapIndex]?.run();
    } catch (error) { if (!/cancel/i.test(error.errMsg || '')) showError(error); }
  },
  askAssistant() {
    wx.navigateTo({ url: '/pages/assistant/index?prompt=' + encodeURIComponent('请总结《' + this.data.entry.title + '》') });
  },
  open(event) {
    if (event.currentTarget.dataset.key) {
      const file = this.data.driveFiles.find(item => item.key === event.currentTarget.dataset.key);
      if (file && this.data.localFiles[file.id]) return this.openFile(file.id, false, file, file.entryId);
    }
    const { id, mode } = event.currentTarget.dataset;
    const params = [id ? `id=${id}` : '', mode ? `mode=${mode}` : '', mode === 'create' && this.data.category ? 'category=' + encodeURIComponent(this.data.category) : ''].filter(Boolean).join('&');
    wx.navigateTo({ url: `${root}${params ? '?' + params : ''}` });
  },
  formInput(event) { this.setData({ [`form.${event.currentTarget.dataset.field}`]: event.detail.value }); },
  chooseCategory(event) { this.setData({ 'form.category': this.data.categories[Number(event.detail.value)] }); },
  async moveEntry(event) {
    const entry = this.data.entry;
    const category = this.data.categories[Number(event.detail.value)];
    if (!entry?.canEdit || !category || category === entry.category || this.data.saving) return;
    this.setData({ saving: true });
    try {
      await knowledge.call('save', { ...entry, category, fileIds: entry.files.map(file => file.id) });
      await this.load();
      wx.showToast({ title: '条目已移动', icon: 'success' });
    } catch (error) { showError(error); }
    finally { if (!this._unloaded) this.setData({ saving: false }); }
  },
  uploadDriveFiles() { if (this.data.category === '团队云盘') return this.selectUpload(true); },
  addFiles() { return this.selectUpload(false); },
  async selectUpload(publishImmediately) {
    if (this.data.uploading || this.data.saving) return;
    const drive = publishImmediately || this.data.entry?.category === '团队云盘';
    const count = publishImmediately ? 9 : 6 - this.data.form.files.length;
    if (!count) { showError(new Error('每条知识最多附6个文件。')); return; }
    this.setData({uploading: true, error: ''});
    try {
      const files = await knowledge.selectFiles(count, drive);
      if (!files.length || this._unloaded) return;
      this._uploadBatch = {files, drive, publishImmediately, index: 0, transfer: {}};
      await this.runUploads();
    } catch (error) {
      if (!this._unloaded && !/cancel/i.test(error.errMsg || error.message || '')) showError(error);
    } finally { if (!this._unloaded) this.setData({uploading: false}); }
  },
  async retryUpload() {
    if (!this._uploadBatch || this.data.uploading || this.data.saving) return;
    this.setData({uploading: true});
    try { await this.runUploads(); }
    finally { if (!this._unloaded) this.setData({uploading: false}); }
  },
  async runUploads() {
    const batch = this._uploadBatch;
    const meter = require('../../services/upload-progress')(batch.files, progress => {
      if (!this._unloaded) this.setData({transferProgress: progress});
    });
    this.setData({uploadError: ''});
    this._uploadTimer = setInterval(() => { if (!this._unloaded) meter.draw(); }, 350);
    try {
      for (; batch.index < batch.files.length; batch.index++) {
        if (this._unloaded) return;
        const file = batch.files[batch.index];
        meter.start(batch.index, !!batch.transfer.fileID);
        const uploaded = await knowledge.upload(file, batch.drive, batch.transfer, meter.update);
        if (batch.publishImmediately) {
          meter.update('正在加入云盘', file.size);
          await knowledge.call('publishDriveFile', {fileId: uploaded.id});
        } else if (!this._unloaded) {
          this.setData({'form.files': [...this.data.form.files, knowledge.fileView(uploaded)]});
        }
        batch.transfer = {};
      }
      this._uploadBatch = null;
      if (!this._unloaded) {
        meter.update('上传完成', batch.files[batch.files.length - 1].size);
        wx.showToast({title: '已上传 ' + batch.files.length + ' 个文件', icon: 'success'});
      }
    } catch (error) {
      if (!this._unloaded) {
        meter.draw();
        const reason = error.message || error.errMsg || '请检查网络后重试。';
        this.setData({uploadError: this.data.transferProgress.phase + '失败 · ' + reason});
      }
    } finally {
      clearInterval(this._uploadTimer);
      if (batch.publishImmediately && batch.index && !this._unloaded) await this.load();
    }
  },
  removeFile(event) { this.setData({ 'form.files': this.data.form.files.filter(file => file.id !== event.currentTarget.dataset.id) }); },
  async save() {
    if (this.data.saving || this.data.uploading) return;
    const { form, entry } = this.data;
    if (entry?.category === '团队云盘' && !form.files.length) {
      this.setData({ error: '请上传替换文件后再保存。' });
      return;
    }
    if (!form.title.trim() || !form.summary.trim() || !form.category) {
      this.setData({ error: '请填写标题、简介并选择分类。' });
      return;
    }
    this.setData({ saving: true, error: '' });
    try {
      const result = await knowledge.call('save', { ...(entry ? { id: entry.id, revision: entry.revision } : {}),
        title: form.title, summary: form.summary, category: form.category, collaborative: entry?.collaborative ?? true,
        tags: entry?.tags || [], html: entry?.html || '', fileIds: form.files.map(file => file.id) });
      if (this._unloaded) return;
      if (entry) wx.navigateBack();
      else wx.redirectTo({ url: `${root}?id=${result.entry.id}` });
    } catch (error) { if (!this._unloaded) this.setData({ error: error.message }); }
    finally { if (!this._unloaded) this.setData({ saving: false }); }
  },
  change(event) { return this.applyChange(event.currentTarget.dataset.action); },
  async applyChange(action) {
    if (this.data.saving || !['trash', 'restore', 'rollback'].includes(action)) return;
    const label = { trash: '移入回收站', restore: '恢复条目', rollback: '恢复历史版本' }[action];
    if (!await confirm(label, action === 'trash' ? '资料会退出搜索和助手引用，仍可从回收站恢复。' : '恢复后将重新更新搜索内容。')) return;
    this.setData({ saving: true });
    try {
      const { entry, selectedVersion } = this.data;
      await knowledge.call(action, { id: entry.id, revision: entry.revision, version: selectedVersion?.revision });
      if (!this._unloaded) { this.setData({ selectedVersion: null }); await this.load(); }
    } catch (error) { showError(error); }
    finally { if (!this._unloaded) this.setData({ saving: false }); }
  },
  openVersion(event) { this.setData({ selectedVersion: this.data.versions.find(item => item.revision === event.currentTarget.dataset.revision) }); },
  closeVersion() { this.setData({ selectedVersion: null }); },
  async suggest(kind) {
    try {
      const result = await knowledge.api('showModal', { title: kind === 'correction' ? '提交纠错' : '建议下架', editable: true, placeholderText: '请输入说明' });
      if (!result.confirm || !result.content?.trim()) return;
      await knowledge.call('suggest', { id: this._id, kind, note: result.content });
      wx.showToast({ title: '建议已提交', icon: 'success' });
    } catch (error) { showError(error); }
  },
  async decide(event) {
    if (this.data.saving) return;
    const { id, decision } = event.currentTarget.dataset;
    const item = this.data.suggestions.find(suggestion => suggestion.id === id);
    if (!item || !await confirm(decision === 'accept' ? '采纳这条建议？' : '驳回这条建议？',
      decision === 'accept' && item.kind === 'takedown' ? '采纳后会把条目移入回收站。' : '将保存这条处理结果。')) return;
    this.setData({ saving: true });
    try { await knowledge.call('decide', { suggestionId: id, decision }); await this.load(); }
    catch (error) { showError(error); }
    finally { if (!this._unloaded) this.setData({ saving: false }); }
  },
  previewFile(event) { return this.openFile(event.currentTarget.dataset.id, false); },
  downloadFile(event) { return this.openFile(event.currentTarget.dataset.id, true); },
  downloadDriveFile(event) {
    const file = this.data.driveFiles.find(item => item.key === event.currentTarget.dataset.key);
    if (file) return this.openFile(file.id, true, file, file.entryId);
  },
  async saveDownloaded() {
    const pending = this._pendingSave;
    if (!pending || this.data.downloading || !this._memberActive) return;
    if (Date.now() > pending.until) return this.openFile(pending.file.id, true, pending.file, pending.entryId);
    this.setData({downloading:pending.file.id});
    try {
      await knowledge.api(pending.method, pending.options);
      this._pendingSave = null;
      if (!this._unloaded) this.setData({saveLabel:'', 'downloadProgress.phase':pending.saved ? '已下载到本机' : '导出完成'});
    } catch (error) {
      if (!this._unloaded && this._memberActive && !/cancel|取消/i.test(errorText(error))) {
        if (pending.file.drive) await this.offerDownloadLink(pending.entryId, pending.file, '导出文件', error);
        else showError(error);
      }
    } finally { if (!this._unloaded) this.setData({downloading:''}); }
  },
  async offerDownloadLink(entryId, file, stage, error) {
    try {
      const answer = await knowledge.api('showModal', {title: stage + '失败', confirmText: '复制链接',
        content: errorText(error).slice(0,150) + '\n可复制临时下载链接，在浏览器中保存文件。'});
      if (answer.confirm && !this._unloaded && this._memberActive) {
        const url = await knowledge.driveURL(entryId, file);
        if (!this._unloaded && this._memberActive) await knowledge.api('setClipboardData', {data: url});
      }
    } catch (fallbackError) { if (!this._unloaded) showError(fallbackError); }
  },
  async openFile(id, download, file = this.data.entry?.files.find(item => item.id === id), entryId = this._id) {
    if (!file || this.data.downloading || !this._memberActive) return;
    const drive = file.drive || this.data.category === '团队云盘' || this.data.entry?.category === '团队云盘';
    const platforms = [wx.getDeviceInfo?.().platform, wx.getSystemInfoSync?.().platform];
    const desktop = platforms.some(value => ['devtools','windows','mac','linux'].includes(String(value).toLowerCase()));
    const image = ['png','jpg','jpeg','gif','webp'].includes(file.ext);
    const textFile = ['txt','md','csv'].includes(file.ext);
    const document = ['pdf','doc','docx','xls','xlsx','ppt','pptx'].includes(file.ext);
    const exportFile = download || !(image || textFile || document);
    const method = desktop ? 'saveFileToDisk' : image && !drive ? 'saveImageToPhotosAlbum' : 'shareFileMessage';
    const label = desktop ? '保存到电脑' : method === 'saveImageToPhotosAlbum' ? '保存到相册' : '发送到聊天';
    this._pendingSave = null;
    this.setData({downloading:id, saveLabel:'', downloadProgress:null});
    const transfer = this._transfer = {};
    transfer.active = () => !transfer.cancelled && !this._unloaded && this._memberActive;
    const meter = require('../../services/upload-progress')([file], progress => {
      if (transfer.active()) this.setData({downloadProgress:progress});
    });
    let started = false;
    transfer.update = (phase, bytes) => {
      if (!started) {
        started = true;
        meter.start(0, false, phase);
        this._downloadTimer = setInterval(() => { if (transfer.active()) meter.draw(); }, 350);
      }
      meter.update(phase, bytes);
    };
    transfer.restart = () => meter.start(0, false, '分块下载中');
    let stage = '下载文件';
    try {
      if (exportFile && typeof wx[method] !== 'function') throw new Error('当前微信环境暂不支持' + label + '。');
      const {path, saved} = await knowledge.localDownload(entryId, file, transfer);
      if (!saved) (this._downloads ||= new Set()).add(path);
      if (!transfer.active()) {
        if (!saved) await knowledge.fs('unlink', {filePath:path}).catch(() => {});
        return;
      }
      this._localSeq = (this._localSeq || 0) + 1;
      this.setData({['localFiles.' + id]:saved});
      this._transfer = null;
      clearInterval(this._downloadTimer);
      meter.start(0, true, saved ? '已下载到本机 · 可在此再次打开或导出' : '仅本次可用 · 请导出保存或清理本机空间');
      if (exportFile) {
        stage = label;
        const options = {filePath:path, ...(method === 'shareFileMessage' ? {fileName:file.name} : {})};
        const pending = {method, options, file, entryId, saved, until:Date.now() + 60000};
        this._pendingSave = pending;
        try { await knowledge.api(method, options); }
        catch (error) {
          if (!this._unloaded && this._memberActive && this.data.membershipAllowed !== false) {
            this._pendingSave = pending;
            this.setData({saveLabel:label});
          }
          return;
        }
        this._pendingSave = null;
        if (!this._unloaded && desktop) wx.showToast({title:'文件已保存到电脑',icon:'success'});
      } else if (image) await knowledge.api('previewImage', {urls:[path]});
      else if (textFile) {
        stage = '读取文本';
        const result = await knowledge.fs('readFile', {filePath:path, encoding:'utf8', position:0, length:Math.min(file.size, 240000)});
        if (!this._unloaded && this._memberActive) this.setData({fileText:result.data.slice(0,60000), fileTitle:file.name});
      } else {
        stage = '打开文档';
        await knowledge.api('openDocument', {filePath:path, fileType:file.ext, showMenu:true});
      }
    } catch (error) {
      if (this._unloaded || !this._memberActive || transfer.cancelled || /cancel|取消/i.test(errorText(error))) return;
      if (started) this.setData({'downloadProgress.phase':stage + '失败','downloadProgress.speed':''});
      if (drive && !error.code && stage === '下载文件') await this.offerDownloadLink(entryId, file, stage, error);
      else showError(error);
    } finally {
      clearInterval(this._downloadTimer);
      this._transfer = null;
      if (!this._unloaded) this.setData({downloading:'', ...(transfer.cancelled ? {downloadProgress:null} : {})});
    }
  },
  closeFile() { this.setData({ fileTitle: '', fileText: '' }); }
}));
