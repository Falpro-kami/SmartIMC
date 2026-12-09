const membership = require('./membership');
const uploads = require('./uploads');
const PROMPT_LIMIT = 1600;
const IMAGE_LIMIT = 2 * 1024 * 1024;
const FILE_LIMIT = 12 * 1024 * 1024;
const FILE_TYPES = ['docx', 'pdf', 'txt', 'md', 'xlsx', 'csv', 'pptx'];
const STREAM_POLL_MS = 750;
const listeners = new Set();
let epoch = 0;
let current = null;
let list = [];
let cursor = '';
let listing = false;
let listError = '';
const chats = new Map();
const deleting = new Set();
const removed = new Set();

function id() {
  const randomPart = () => Math.random().toString(36).slice(2, 12).padEnd(10, '0');
  return `${Date.now().toString(36)}-${randomPart()}-${randomPart()}`;
}

function notify() { for (const listener of listeners) listener({ current, list, cursor, listing, listError, deleting }); }

function clearHistory() {
  epoch++;
  current = null;
  chats.clear();
  deleting.clear();
  removed.clear();
  list = [];
  cursor = '';
  listing = false;
  listError = '';
  notify();
}
membership.subscribe(state => { if (!state.approved && state.phase !== 'checking') clearHistory(); });

async function call(action, options = {}) {
  const { result } = await wx.cloud.callFunction({ name: 'imcAssistant', data: { action, ...options }, config: { timeout: 50000 } })
    .catch(() => { throw new Error('暂时无法连接IMC助手，请重试。'); });
  if (!result?.ok) throw Object.assign(new Error(result?.message || 'IMC助手暂时不可用，请重试。'), { code: result?.code });
  return result;
}

function chatState(chatId, loaded = false) {
  return { id: chatId, turns: [], loaded, loading: false, draft: '', pending: '', partialReply: '', error: '', before: 0, requestId: '',
    pendingSince: 0, phase: '', searchingSources: [], streamRevision: 0, imagePath: '', pendingImage: '', choosingImage: false,
    file: null, pendingFile: null, uploadedFile: null };
}

function newChat(draft = '') {
  const previous = current;
  current = chatState(id(), true);
  current.draft = draft.slice(0, PROMPT_LIMIT);
  chats.set(current.id, current);
  if (previous && !previous.turns.length && !previous.pending && !previous.draft && !previous.imagePath && !previous.file) chats.delete(previous.id);
  notify();
}

function subscribe(listener) {
  listeners.add(listener);
  if (!current) newChat();
  else if (current.turns.length && !current.pending && !current.loading) refreshHistory(current);
  else listener({ current, list, cursor, listing, listError, deleting });
  return () => listeners.delete(listener);
}

function refreshHistory(chat) {
  chat.turns = [];
  chat.loaded = false;
  chat.before = 0;
  return loadTurns(chat);
}

async function loadList(more = false) {
  if (listing || (more && !cursor)) return;
  const version = epoch;
  const original = new Set(list);
  listing = true;
  listError = '';
  notify();
  try {
    const result = await call('list', more ? { cursor } : {});
    if (version !== epoch) return;
    const head = more ? list : list.filter(item => !original.has(item));
    const rows = new Map(head.map(item => [item.id, item]));
    for (const item of result.threads) if (!removed.has(item.id) && !rows.has(item.id)) rows.set(item.id, item);
    list = [...rows.values()];
    cursor = result.nextCursor;
  } catch (_) {
    if (version === epoch) listError = '对话历史加载失败，请重试。';
  } finally {
    if (version === epoch) { listing = false; notify(); }
  }
}

async function loadTurns(chat = current, more = false) {
  if (!chat || chat.loading || (more && !chat.before)) return;
  const version = epoch;
  chat.loading = true;
  chat.error = '';
  notify();
  try {
    const result = await call('history', { chatId: chat.id, ...(more ? { before: chat.before } : {}) });
    if (version !== epoch) return;
    const turns = [...chat.turns, ...result.turns];
    chat.turns = [...new Map(turns.map(turn => [turn.id, turn])).values()].sort((a, b) => a.sequence - b.sequence);
    chat.before = result.nextBefore;
    chat.loaded = true;
  } catch (_) {
    if (version === epoch) chat.error = '对话加载失败，请重试。';
  } finally {
    if (version === epoch) { chat.loading = false; notify(); }
  }
}

function select(chatId) {
  if (deleting.has(chatId) || !list.some(item => item.id === chatId)) return;
  if (!chats.has(chatId)) chats.set(chatId, chatState(chatId));
  current = chats.get(chatId);
  if (current.turns.length && !current.pending && !current.loading) return refreshHistory(current);
  if (!current.loaded) return loadTurns(current);
  notify();
}

function input(draft) {
  if (!current || current.pending) return;
  if (current.draft.trim() !== draft.trim()) resetUpload(current);
  current.draft = draft;
  current.error = '';
  notify();
}

function resetUpload(chat) {
  const uploaded = chat.uploadedFile;
  chat.requestId = '';
  chat.uploadedFile = null;
  if (uploaded) call(uploaded.file ? 'discardFile' : 'discardImage', uploaded).catch(() => {});
}

async function pickAttachment(select) {
  const chat = current;
  if (!chat?.loaded || chat.pending || chat.choosingImage) return;
  const active = () => chats.get(chat.id) === chat;
  chat.choosingImage = true;
  chat.error = '';
  notify();
  try {
    const choice = await select();
    if (!active()) return;
    if (choice) { resetUpload(chat); Object.assign(chat, { imagePath: '', file: null, ...choice }); }
  } catch (error) {
    if (active() && !/cancel/i.test(error.errMsg || '')) chat.error = error.message || '附件选择失败，请重试。';
  } finally {
    if (active()) { chat.choosingImage = false; notify(); }
  }
}

function chooseImage(source = 'album') {
  return pickAttachment(async () => {
    const [file] = await uploads.chooseImages({ sourceType: [source] });
    return prepareImage(file);
  });
}

async function prepareImage(file) {
  if (!file?.path) return null;
  if (file.size <= IMAGE_LIMIT) return { imagePath: file.path };
  if (!wx.compressImage) throw new Error('图片超过 2 MB，请选择更小的图片。');
  const { tempFilePath } = await wx.compressImage({ src: file.path, quality: 65 });
  const { stats } = await new Promise((resolve, reject) => wx.getFileSystemManager().stat({ path: tempFilePath, success: resolve, fail: reject }));
  if (stats.size > IMAGE_LIMIT) throw new Error('图片超过 2 MB，请选择更小的图片。');
  return { imagePath: tempFilePath };
}

function chooseFile() {
  return pickAttachment(async () => {
    const [file] = await uploads.chooseDocuments({ extensions: FILE_TYPES.concat('jpg','jpeg','png'), maxBytes:FILE_LIMIT });
    if (!file) return null;
    if (file.size > FILE_LIMIT) throw new Error('文件不能超过 12 MB。');
    if (/\.(jpg|jpeg|png)$/i.test(file.name)) return prepareImage(await uploads.localImage(file));
    return { file };
  });
}

function removeAttachment() {
  if (!current || current.pending) return;
  resetUpload(current);
  Object.assign(current, { imagePath: '', file: null, error: '' });
  notify();
}

async function removeChat(chatId) {
  if (deleting.has(chatId) || !list.some(item => item.id === chatId)) return;
  const version = epoch;
  deleting.add(chatId);
  notify();
  try {
    await call('delete', { chatId });
    if (version !== epoch) return;
    const chat = chats.get(chatId);
    if (chat) resetUpload(chat);
    removed.add(chatId);
    list = list.filter(thread => thread.id !== chatId);
    chats.delete(chatId);
    if (current?.id === chatId) newChat();
  } finally {
    if (version === epoch) { deleting.delete(chatId); notify(); }
  }
}

function watchReply(chat, params, active) {
  let stopped = false;
  let timer;
  async function update() {
    if (stopped || !active()) return;
    if (listeners.size && current === chat) {
      try {
        const result = await call('progress', params);
        if (!stopped && active()) {
          const restricted = result.activity === null;
          const streamRevision = Number.isSafeInteger(result.revision) ? result.revision : chat.streamRevision;
          const text = restricted ? '' : typeof result.text === 'string' &&
            (streamRevision !== chat.streamRevision || result.text.length > chat.partialReply.length) ? result.text : chat.partialReply;
          const phase = result.activity?.phase || (restricted ? '' : text ? 'generating' : chat.phase);
          const sources = result.activity === undefined ? chat.searchingSources : result.activity?.sources || [];
          if (text !== chat.partialReply || phase !== chat.phase || streamRevision !== chat.streamRevision || sources.join(',') !== chat.searchingSources.join(',')) {
            Object.assign(chat, { partialReply: text, phase, searchingSources: sources, streamRevision });
            notify();
          }
        }
      } catch (_) { /* The send request reports the final result or error. */ }
    }
    if (!stopped && active()) timer = setTimeout(update, STREAM_POLL_MS);
  }
  timer = setTimeout(update, STREAM_POLL_MS);
  return () => { stopped = true; clearTimeout(timer); };
}

async function send() {
  const chat = current;
  const prompt = chat?.draft.trim();
  const imagePath = chat?.imagePath || '';
  const file = chat?.file;
  if (!chat?.loaded || chat.pending || chat.choosingImage || (!prompt && !imagePath && !file) || prompt.length > PROMPT_LIMIT) return;
  const version = epoch;
  const active = () => version === epoch && chats.get(chat.id) === chat;
  chat.requestId = chat.requestId || id();
  chat.pending = prompt || (file ? '文件' : '图片');
  chat.pendingImage = imagePath;
  chat.pendingFile = file;
  chat.imagePath = '';
  chat.file = null;
  chat.pendingSince = Date.now();
  chat.phase = (file || imagePath) && !chat.uploadedFile ? 'uploading' : 'generating';
  chat.streamRevision = 0;
  chat.searchingSources = [];
  chat.partialReply = '';
  chat.draft = '';
  chat.error = '';
  notify();
  const params = { chatId: chat.id, requestId: chat.requestId };
  let stop = () => {};
  try {
    if ((file || imagePath) && !chat.uploadedFile) {
      const upload = file ? { ...params, file: { name: file.name, size: file.size } } : params;
      const prepared = await call(file ? 'prepareFile' : 'prepareImage', upload);
      if (!active()) return;
      await uploads.upload(prepared.cloudPath, file ? file.path : imagePath);
      if (!active()) { call(file ? 'discardFile' : 'discardImage', upload).catch(() => {}); return; }
      chat.uploadedFile = upload;
    }
    if (!active()) return;
    if (chat.phase === 'uploading') { chat.phase = 'generating'; notify(); }
    stop = watchReply(chat, params, active);
    const result = await call('send', { ...params, prompt, stream: true, ...(imagePath ? { imageUploaded: true } : {}),
      ...(file ? { file: chat.uploadedFile.file } : {}) });
    if (!active()) return;
    if (!chat.turns.some(turn => turn.id === result.turn.id)) chat.turns = [...chat.turns, result.turn].sort((a, b) => a.sequence - b.sequence);
    list = [result.thread, ...list.filter(item => item.id !== chat.id)];
    chat.requestId = '';
    chat.uploadedFile = null;
  } catch (error) {
    if (!active()) return;
    chat.draft = prompt;
    chat.imagePath = imagePath;
    chat.file = file;
    if (['CHAT_FILE_UPLOAD_MISSING', 'CHAT_IMAGE_UPLOAD_MISSING'].includes(error.code)) chat.uploadedFile = null;
    chat.error = error.message || '消息发送失败，请重试。';
  } finally {
    stop();
    if (active()) {
      Object.assign(chat, { pending: '', pendingImage: '', pendingFile: null, partialReply: '', pendingSince: 0, phase: '', searchingSources: [] });
      notify();
    }
  }
}

module.exports = { clearHistory, PROMPT_LIMIT, subscribe, newChat, select, removeChat, input, chooseImage, chooseFile, removeAttachment, send, loadList, loadTurns };
