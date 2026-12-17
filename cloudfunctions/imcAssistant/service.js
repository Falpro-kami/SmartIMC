const { createHash, randomUUID } = require('node:crypto');
const prepareMemory = require('./conversation-memory');
const THREADS = 'assistantThreads';
const TURNS = 'assistantTurns';
const DAILY_LIMIT = 15;
const HISTORY_LIMIT = 11;
const CONTEXT_TURNS = (HISTORY_LIMIT - 1) / 2;
const PAGE_SIZE = 20;
const TURN_PAGE_SIZE = 12;
const LEASE_MS = 55000;
const STREAM_WRITE_MS = 650;
const PROMPT_LIMIT = 1600;
const REPLY_LIMIT = 6400;
const CHINA_OFFSET_MS = 8 * 60 * 60 * 1000;

function validHistory(messages) {
  return Array.isArray(messages) && messages.length > 0 && messages.length <= HISTORY_LIMIT && messages.length % 2 === 1 &&
    messages.every((message, index) => {
      const user = index % 2 === 0;
      return message && message.role === (user ? 'user' : 'assistant') && typeof message.content === 'string' &&
        message.content.length <= (user ? PROMPT_LIMIT : REPLY_LIMIT) && !!message.content.trim();
    });
}

function document(result) {
  return Array.isArray(result.data) ? result.data[0] : result.data;
}

function failure(code, message) { return { ok: false, code, message }; }
const denied = () => failure('ACCESS_DENIED', '加入IMC团队后可使用IMC助手。');
const missing = () => failure('CHAT_NOT_FOUND', '找不到这条对话。');
const badInput = () => failure('INVALID_MESSAGES', '消息为空或超过长度限制。');
const busy = () => failure('CHAT_BUSY', '这条对话正在生成回复，请稍后重试。');
const validId = value => typeof value === 'string' && /^[a-z0-9-]{20,64}$/.test(value);
const keyFor = (first, second) => createHash('sha256').update(`${first}:${second}`).digest('hex').slice(0, 32);
const presentThread = row => ({ id: row.chatId, title: row.title, updatedMs: row.updatedMs });
const presentTurn = row => ({ id: row._id, sequence: row.sequence, prompt: row.prompt, reply: row.reply, sources: row.sources || [],
  ...(row.activity ? { activity: row.activity } : {}) });
const clearedLease = { lease: '', leaseUntil: 0, streamRequestId: '', streamText: '', streamRefs: [], streamActivity: null, streamRevision: 0 };
const answerText = answer => typeof answer === 'string' ? answer : answer.text;

async function activeMember(db, memberId) {
  const member = document(await db.collection('teamMembers').doc(memberId).get());
  return !!(member && member.teamId === 'IMC' && member.status === 'active');
}

async function reserveQuota(db, memberId, apiKey) {
  if (!apiKey) return failure('ASSISTANT_NOT_CONFIGURED', 'IMC助手尚未启用，请联系管理员。');
  const day = new Date(Date.now() + CHINA_OFFSET_MS).toISOString().slice(0, 10);
  const ref = db.collection('assistantQuota').doc(memberId);
  const usage = document(await ref.get());
  const count = usage && usage.day === day ? usage.count : 0;
  if (count >= DAILY_LIMIT) return failure('DAILY_LIMIT', '今天的IMC助手对话次数已用完，明天可以继续。');
  await ref.set({ data: { day, count: count + 1 } });
  return null;
}

module.exports = function createService(db, reply, guard = {}, images, { files, summarize, visionKey } = {}) {
  const authorizedTurn = (memberId, turn) => guard.historyTurn ? guard.historyTurn(memberId, turn) : turn;
  async function exposeTurns(rows) {
    const urls = images ? await images.urls(rows.map(row => row.image?.fileID).filter(Boolean)) : new Map();
    return rows.map(row => ({ ...presentTurn(row), ...(row.image ? { image: { url: urls.get(row.image.fileID) || '' } } : {}),
      ...(row.file ? { file: { name: row.file.name, size: row.file.size, ext: row.file.ext } } : {}) }));
  }
  async function legacy(memberId, messages, apiKey) {
    if (!validHistory(messages)) return badInput();
    const rejected = await db.runTransaction(async tx => {
      if (!await activeMember(tx, memberId)) return denied();
      return reserveQuota(tx, memberId, apiKey);
    });
    if (rejected) return rejected;
    const answer = await reply(apiKey, messages.map(({ role, content }) => ({ role, content: content.trim() })), undefined, memberId);
    return { ok: true, reply: answerText(answer).slice(0, REPLY_LIMIT) };
  }

  async function list(memberId, cursor) {
    if (cursor && (typeof cursor !== 'string' || !/^\d{13}-[a-f0-9]{32}$/.test(cursor))) return missing();
    const visible = { ownerId: memberId, sortKey: db.command.gt('') };
    const filter = cursor ? db.command.and([visible, { sortKey: db.command.lt(cursor) }]) : visible;
    const { data } = await db.collection(THREADS).where(filter).orderBy('sortKey', 'desc').limit(PAGE_SIZE + 1).get();
    const rows = data.slice(0, PAGE_SIZE);
    return { ok: true, threads: rows.map(presentThread), nextCursor: data.length > PAGE_SIZE ? rows.at(-1).sortKey : '' };
  }

  async function recentTurns(threadId, before, limit) {
    const { data } = await db.collection(TURNS).where({ threadId, sequence: db.command.lt(before) })
      .orderBy('sequence', 'desc').limit(limit).get();
    return data;
  }

  async function history(memberId, event) {
    if (!validId(event.chatId)) return missing();
    const threadId = keyFor(memberId, event.chatId);
    const thread = document(await db.collection(THREADS).doc(threadId).get());
    if (!thread || thread.ownerId !== memberId || !thread.count) return missing();
    const before = event.before === undefined ? thread.count + 1 : event.before;
    if (!Number.isSafeInteger(before) || before < 2) return missing();
    const data = await recentTurns(threadId, Math.min(before, thread.count + 1), TURN_PAGE_SIZE + 1);
    const rows = data.slice(0, TURN_PAGE_SIZE).reverse();
    const turns = await Promise.all(rows.map(row => authorizedTurn(memberId, row)));
    return { ok: true, thread: presentThread(thread), turns: await exposeTurns(turns),
      nextBefore: data.length > TURN_PAGE_SIZE ? rows[0].sequence : 0 };
  }

  async function progress(memberId, { chatId, requestId }) {
    if (!validId(chatId) || !validId(requestId)) return badInput();
    const threadId = keyFor(memberId, chatId);
    const thread = document(await db.collection(THREADS).doc(threadId).get());
    if (thread?.deleted) return missing();
    const visible = thread?.ownerId === memberId && thread.streamRequestId === requestId && thread.leaseUntil > Date.now();
    if (!visible) return { ok: true, text: '' };
    if (guard.valid && !await guard.valid(memberId, thread.streamRefs)) return { ok: true, text: '', activity: null };
    const activity = guard.visibleActivity ? await guard.visibleActivity(memberId, thread.streamActivity) : thread.streamActivity;
    return { ok: true, text: thread.streamText, revision: thread.streamRevision || 0, ...(activity ? { activity } : {}) };
  }

  async function remove(memberId, { chatId }) {
    if (!validId(chatId)) return missing();
    const threadId = keyFor(memberId, chatId);
    const result = await db.runTransaction(async tx => {
      if (!await activeMember(tx, memberId)) return denied();
      const ref = tx.collection(THREADS).doc(threadId);
      const thread = document(await ref.get());
      if (!thread || thread.ownerId !== memberId) return missing();
      // Keep only a tombstone so an old request cannot bring this chat back.
      if (!thread.deleted) await ref.set({ data: { ownerId: memberId, sortKey: '', deleted: true } });
      return null;
    });
    if (result) return result;
    if (images) {
      let before = Number.MAX_SAFE_INTEGER;
      for (;;) {
        const turns = await recentTurns(threadId, before, 50);
        if (!turns.length) break;
        await images.remove(turns.flatMap(turn => [turn.image?.fileID, turn.file?.fileID]).filter(Boolean));
        before = turns.at(-1).sequence;
      }
    }
    await db.collection(TURNS).where({ threadId }).remove();
    return { ok: true };
  }

  async function send(memberId, event, apiKey) {
    const { chatId, requestId } = event;
    const useImageUpload = event.imageUploaded === true;
    const prompt = typeof event.prompt === 'string' ? event.prompt.trim() : '';
    const hasImage = useImageUpload || event.imageData !== undefined;
    if (!validId(chatId) || !validId(requestId) || (!prompt && !hasImage && !event.file) || prompt.length > PROMPT_LIMIT ||
      hasImage && (!images || event.file || useImageUpload && event.imageData !== undefined) || event.file && !files) return badInput();
    const threadId = keyFor(memberId, chatId);
    const turnId = keyFor(threadId, requestId);
    const uploadedImage = useImageUpload ? images.draft(memberId, threadId, turnId) : null;
    let image = event.imageData !== undefined ? images.parse(event.imageData) : null;
    if (event.imageData !== undefined && !image) return failure('INVALID_IMAGE', '请选择不超过 2 MB 的有效图片。');
    const uploaded = event.file ? files.draft(memberId, threadId, turnId, event.file) : null;
    const temporary = uploadedImage || uploaded;
    const cleanTemporary = async () => { if (temporary) await images.remove([temporary.fileID]).catch(() => {}); };
    const lease = randomUUID();
    const streaming = event.stream === true;
    const startedMs = Date.now();

    const reservation = await db.runTransaction(async tx => {
      if (!await activeMember(tx, memberId)) return { result: denied() };
      const ref = tx.collection(THREADS).doc(threadId);
      const current = document(await ref.get());
      if (current && (current.ownerId !== memberId || current.deleted)) return { result: missing() };
      if (current) {
        const turn = document(await tx.collection(TURNS).doc(turnId).get());
        if (turn) return turn.prompt === prompt && (useImageUpload ? !!turn.image : turn.image?.hash === (image?.hash || undefined)) &&
          turn.file?.name === uploaded?.name && turn.file?.size === uploaded?.size
          ? { replay: turn, current } : { result: badInput() };
        if (current.leaseUntil > Date.now()) return { result: busy() };
      }
      const rejected = await reserveQuota(tx, memberId, apiKey);
      if (rejected) return { result: rejected };
      const thread = current || { ownerId: memberId, chatId, title: '', count: 0, updatedMs: 0, sortKey: '' };
      const { _id, ...data } = thread;
      await ref.set({ data: { ...data, ...clearedLease, lease, leaseUntil: Date.now() + LEASE_MS,
        ...(streaming ? { streamRequestId: requestId, streamActivity: { phase: 'generating', sources: [] } } : {}) } });
      return { count: thread.count, memory: thread.memory };
    });
    if (reservation.result) return reservation.result;
    if (reservation.replay) {
      await cleanTemporary();
      return { ok: true, thread: presentThread(reservation.current),
        turn: (await exposeTurns([await authorizedTurn(memberId, reservation.replay)]))[0] };
    }

    let storedImage;
    let storedFile;
    try {
      let normalized;
      if (uploadedImage) {
        image = await images.loadDraft(uploadedImage);
        if (!image) throw Object.assign(new Error('请选择不超过 2 MB 的有效图片。'), { businessCode: 'INVALID_IMAGE' });
      }
      if (image) {
        try { normalized = await images.normalize(image.bytes); }
        catch (_) { throw Object.assign(new Error('无法读取这张图片，请换一张重试。'), { businessCode: 'INVALID_IMAGE' }); }
      }
      const fileBytes = uploaded ? await files.loadDraft(uploaded) : null;
      const memory = await prepareMemory(db, threadId, reservation, apiKey, summarize);
      const recent = reservation.count ? await recentTurns(threadId, reservation.count + 1, CONTEXT_TURNS + (summarize ? 2 : 0)) : [];
      const previous = recent.filter(turn => turn.sequence > memory.through);
      const readable = await Promise.all(previous.reverse().map(turn => authorizedTurn(memberId, turn)));
      const attachments = [];
      const documents = [];
      if (normalized) attachments.push({ label: '本条消息', read: () => normalized });
      if (uploaded) documents.push({ file: uploaded, load: () => fileBytes });
      const priorRefs = new Map();
      const messages = readable.flatMap(turn => {
        const refs = (turn.refs || []).map(source => [JSON.stringify(source), source]);
        const include = priorRefs.size + refs.filter(([key]) => !priorRefs.has(key)).length <= 24;
        if (include) for (const [key, source] of refs) priorRefs.set(key, source);
        let content = turn.prompt;
        if (images && turn.image?.fileID) {
          attachments.push({ label: `对话第 ${turn.sequence} 条消息`, read: () => images.load(turn.image.fileID) });
          content += `\n[用户在此消息上传了图片 ${attachments.length}]`;
        }
        if (files && turn.file?.fileID) {
          documents.push({ file: turn.file, load: () => files.load(turn.file.fileID) });
          content += `\n[用户在此消息上传了文件 ${documents.length}]`;
        }
        return [{ role: 'user', content }, { role: 'assistant', content: include ? turn.reply : '较早的资料回复已省略。' }];
      });
      messages.push({ role: 'user', content: normalized ? `${prompt || '请描述这张图片。'}\n[本条消息包含图片 1]`
        : uploaded ? `${prompt || '请阅读并概括这份文件。'}\n[本条消息包含文件 1]` : prompt });
      let text = '';
      let savedAt = 0;
      let streamRevision = 0;
      let phase = 'generating';
      let savedRefs = '';
      let canStreamText = streaming;
      const publishStream = async data => {
        let stats;
        try {
          ({ stats } = await db.collection(THREADS).where({ _id: threadId, ownerId: memberId, lease }).update({ data }));
        } catch (_) {
          console.warn('IMC assistant progress write failed');
          return false;
        }
        if (!stats.updated) throw new Error('CHAT_STREAM_CLOSED');
        return true;
      };
      const writeText = async (chunk, refs) => {
        if (refs) {
          const signature = JSON.stringify(refs);
          if (signature === savedRefs) return;
          canStreamText = await publishStream({ streamRefs: refs });
          if (canStreamText) savedRefs = signature;
          return;
        }
        if (!canStreamText || text.length >= REPLY_LIMIT) return;
        text = (text + chunk).slice(0, REPLY_LIMIT);
        const now = Date.now();
        if (now - savedAt < STREAM_WRITE_MS) return;
        savedAt = now;
        await publishStream({ streamText: text, streamRevision });
      };
      const writeActivity = async activity => {
        if (activity.phase === phase) return;
        phase = activity.phase;
        if (['searching', 'inspecting', 'reading'].includes(phase)) {
          text = '';
          savedAt = 0;
          streamRevision++;
        }
        await publishStream({ streamActivity: { sources: [], ...activity }, streamText: text, streamRevision });
      };
      const vision = attachments.length ? { labels: attachments.map(item => item.label), inspect: async (index, question, signal) => {
        if (!await activeMember(db, memberId)) return '当前账号无法查看对话图片。';
        return images.inspect(visionKey ?? apiKey, [await attachments[index].read()], question, signal);
      } } : undefined;
      const documentsAccess = documents.length ? { labels: documents.map(item => item.file.name), read: async (index, question, page, signal) => {
        if (!await activeMember(db, memberId)) return [];
        const item = documents[index];
        return files.readDocument(visionKey ?? apiKey, item.file, await item.load(), question, page, signal);
      } } : undefined;
      const answer = await reply(apiKey, messages, streaming ? writeText : undefined, memberId, [...priorRefs.values()],
        streaming ? writeActivity : undefined, { vision, files: documentsAccess, memory: memory.text, deadline: startedMs + 42000 });
      const activity = answer.steps ? { durationMs: Math.max(0, Date.now() - startedMs), steps: answer.steps } : null;
      const visibleActivity = activity && guard.visibleActivity ? await guard.visibleActivity(memberId, activity) : activity;
      if (normalized) storedImage = { fileID: await images.save(threadId, normalized), hash: image.hash };
      if (uploaded) storedFile = await files.save(threadId, uploaded, fileBytes);
      const result = await db.runTransaction(async tx => {
        const ref = tx.collection(THREADS).doc(threadId);
        const thread = document(await ref.get());
        if (!thread || thread.deleted) return missing();
        if (thread.lease !== lease) return busy();
        if (!await activeMember(tx, memberId)) {
          await ref.update({ data: clearedLease });
          return denied();
        }
        const updatedMs = Date.now();
        const sequence = thread.count + 1;
        const turn = { threadId, sequence, prompt, reply: answerText(answer).slice(0, REPLY_LIMIT), refs: answer.refs || [], sources: answer.sources || [],
          ...(visibleActivity ? { activity: visibleActivity } : {}), ...(storedImage ? { image: storedImage } : {}),
          ...(storedFile ? { file: storedFile } : {}) };
        const update = { title: thread.title || Array.from((prompt || uploaded?.name || '图片对话').replace(/\s+/g, ' ')).slice(0, 36).join(''),
          count: sequence, updatedMs, sortKey: `${updatedMs}-${threadId}`, ...(memory.text ? { memory } : {}), ...clearedLease };
        await tx.collection(TURNS).doc(turnId).set({ data: turn });
        await ref.update({ data: update });
        return { ok: true, thread: presentThread({ ...thread, ...update }), turn: { ...turn, _id: turnId } };
      });
      if (!result.ok) {
        await images?.remove([storedImage?.fileID, storedFile?.fileID].filter(Boolean)).catch(() => {});
        if (result.code !== 'CHAT_BUSY') await cleanTemporary();
        return result;
      }
      await cleanTemporary();
      return { ...result, turn: (await exposeTurns([result.turn]))[0] };
    } catch (error) {
      if (storedImage || storedFile) {
        try {
          const turn = document(await db.collection(TURNS).doc(turnId).get());
          const dangling = [storedImage?.fileID, storedFile?.fileID].filter(id => id && id !== turn?.image?.fileID && id !== turn?.file?.fileID);
          await images.remove(dangling);
        } catch (_) { console.warn('IMC chat image cleanup failed'); }
      }
      if (error.message === 'CHAT_STREAM_CLOSED') return missing();
      try {
        await db.runTransaction(async tx => {
          const ref = tx.collection(THREADS).doc(threadId);
          const thread = document(await ref.get());
          if (thread && thread.lease === lease) await ref.update({ data: clearedLease });
        });
      } catch (_) { /* The lease also expires if the database is unavailable. */ }
      throw error;
    }
  }

  return async function chat(memberId, event, apiKey) {
    if (!event.action) return legacy(memberId, event.messages, apiKey);
    if (event.action === 'send') return send(memberId, event, apiKey);
    if (event.action === 'delete') return remove(memberId, event);
    if (!await activeMember(db, memberId)) return denied();
    const imageAction = event.action === 'prepareImage' || event.action === 'discardImage';
    if (imageAction ? images : files && ['prepareFile', 'discardFile'].includes(event.action)) {
      if (!validId(event.chatId) || !validId(event.requestId)) return badInput();
      const threadId = keyFor(memberId, event.chatId);
      const turnId = keyFor(threadId, event.requestId);
      const file = imageAction ? images.draft(memberId, threadId, turnId) : files.draft(memberId, threadId, turnId, event.file);
      if (event.action === 'discardFile' || event.action === 'discardImage') {
        await images.remove([file.fileID]);
        return { ok: true };
      }
      const thread = document(await db.collection(THREADS).doc(threadId).get());
      return thread?.deleted ? missing() : { ok: true, cloudPath: file.cloudPath };
    }
    if (event.action === 'list') return list(memberId, event.cursor);
    if (event.action === 'history') return history(memberId, event);
    if (event.action === 'progress') return progress(memberId, event);
    return failure('INVALID_ACTION', '不支持的对话操作。');
  };
};
