const k = require('./knowledge-data');
const createBusiness = require('./business-sources');
const { CONTEXT_TOKENS, fitEvidence, countTokens } = require('./context-budget');

const reference = ({ text, ...rest }) => rest;
const refKey = source => [source.kind, source.id, source.scope, source.schedule, source.content, source.revision].join(':');
const evidenceKey = item => `${refKey(item)}:${item.location || ''}:${k.hash(item.text)}`;
const permissionRef = ({ kind, id, scope, schedule, content, revision }) => ({ kind, id,
  ...(scope ? { scope } : {}), ...(schedule ? { schedule } : {}), ...(content ? { content } : {}),
  ...(revision !== undefined ? { revision } : {}) });
const hiddenReply = '此回复引用的资料已更新、撤回或超出当前权限。你可以重新提问，查看最新结果。';

function dependencies(items) {
  const equipment = new Set();
  const other = new Map();
  for (const item of items) {
    if (item.kind === 'equipment') equipment.add(item.id);
    else if (item.kind === 'equipmentSet') for (const id of item.ids) equipment.add(id);
    else other.set(refKey(item), permissionRef(item));
  }
  return [...other.values(), ...(equipment.size ? [{ kind: 'equipmentSet', ids: [...equipment].sort() }] : [])];
}

module.exports = function retrieval(db, knowledge, model) {
  const business = createBusiness(db);
  async function records(table, ids, fields) {
    const wanted = [...new Set(ids)];
    const found = new Map();
    for (let i = 0; i < wanted.length; i += 100) {
      const batch = wanted.slice(i, i + 100);
      const { data } = await db.collection(table).where({ _id: db.command.in(batch) }).field(fields).limit(batch.length).get();
      for (const row of data) found.set(row._id, row);
    }
    return found;
  }

  async function permissions(actor, sources) {
    const equipment = sources.flatMap(source => source.kind === 'equipment' ? [source.id] : source.kind === 'equipmentSet' ? source.ids : []);
    const entries = sources.filter(source => source.kind === 'knowledge').map(source => source.id);
    const [devices, articles] = await Promise.all([
      records('equipment', equipment, { _id: true }),
      records(k.TABLE.entries, entries, { _id: true, teamId: true, status: true, revision: true })
    ]);
    const one = (source) => {
      if (source.kind === 'equipment') return devices.has(source.id);
      if (source.kind === 'equipmentSet') return source.ids.every(id => devices.has(id));
      if (source.kind === 'knowledge') {
        const row = articles.get(source.id);
        return k.live(row) && row.revision === source.revision;
      }
      return business.canReadCitation(actor, source);
    };
    const result = [];
    for (let i = 0; i < sources.length; i += 24) result.push(...await Promise.all(sources.slice(i, i + 24).map(one)));
    return result;
  }

  async function valid(memberId, sources) {
    if (!sources?.length) return true;
    const actor = await k.member(db, memberId);
    return (await permissions(actor, sources)).every(Boolean);
  }

  async function visibleActivity(memberId, activity) {
    if (!activity) return activity;
    const sources = activity.sources || [];
    const steps = activity.steps || [];
    if (![...sources, ...steps.map(step => step.source)].some(source => source === 'backups' || source === 'approvals')) return activity;
    const actor = await k.member(db, memberId);
    const visible = source => !source || business.canQuery(actor, source);
    return { ...activity, ...(activity.sources ? { sources: sources.filter(visible) } : {}),
      ...(activity.steps ? { steps: steps.filter(step => visible(step.source)) } : {}) };
  }

  async function historyTurn(memberId, turn) {
    if (!await valid(memberId, turn.refs)) return { ...turn, reply: hiddenReply, sources: [], refs: [], activity: null };
    return turn.activity ? { ...turn, activity: await visibleActivity(memberId, turn.activity) } : turn;
  }

  async function answer(apiKey, messages, onText, memberId, priorRefs = [], onActivity, { vision, files, memory, deadline } = {}) {
    if (model.useSpark) messages = require('./spark').recent(messages);
    if (!memberId) return model.reply(apiKey, messages, onText);
    const today = k.beijing().slice(0, 10);
    const results = [];
    const seen = new Set();
    const steps = [];
    // Leave room for tool definitions, tool calls, and their message framing.
    let contextWindow = (model.useSpark ? 16384 : CONTEXT_TOKENS) - 4096 - (memory ? countTokens(memory) : 0);
    // Spark Chat also limits all message contents combined to 24,000 characters.
    let remainingChars = model.useSpark ? 19000 - (memory?.length || 0) -
      messages.reduce((sum, message) => sum + message.content.length, 0) : Infinity;
    function evidence(header, rows, offset = 0) {
      const budget = fitEvidence(header, rows, messages, contextWindow, offset, remainingChars);
      contextWindow -= budget.tokens;
      remainingChars -= budget.text.length;
      return budget;
    }
    let toolMs = 0;
    let refs = dependencies(priorRefs);
    const search = async lookups => {
      const started = Date.now();
      const { allowed, requested, steps: searched } = await lookup(memberId, lookups, messages, onActivity);
      const fresh = allowed.filter(item => !seen.has(evidenceKey(item)));
      const budget = evidence({ today, requested, matchedEvidence: allowed.length, previousEvidence: allowed.length - fresh.length },
        fresh.map(item => ({ title: item.title, location: item.location,
          ...(item.contentType ? { contentType: item.contentType } : {}),
          ...(item.attachments?.length ? { attachments: item.attachments } : {}),
          updated: item.updatedMs ? k.beijing(item.updatedMs).slice(0, 16).replace('T', ' ') : '', text: item.text })),
        results.length);
      for (const item of fresh.slice(0, budget.count)) {
        seen.add(evidenceKey(item));
        results.push(item);
      }
      refs = dependencies([...priorRefs, ...results]);
      if (onText && refs.length) await onText('', refs);
      steps.push(...searched);
      await onActivity?.({ phase: 'generating' });
      toolMs += Math.max(0, Date.now() - started);
      return budget.text;
    };
    async function readAttachment(phase, read, unavailable) {
      const started = Date.now();
      await onActivity?.({ phase });
      let status = 'done';
      try { return await read(); }
      catch (_) { status = 'unavailable'; return unavailable; }
      finally {
        steps.push({ phase, status, durationMs: Math.max(0, Date.now() - started) });
        await onActivity?.({ phase: 'generating' });
        toolMs += Math.max(0, Date.now() - started);
      }
    }
    const imageAccess = vision ? { labels: vision.labels, inspect: (index, question, signal) => readAttachment('inspecting', async () => {
      const description = await vision.inspect(index, question, signal);
      const budget = evidence({ type: '图片描述' }, [{ text: description }]);
      return budget.text;
    }, '图片暂时无法分析，请说明未能读取图片。') } : undefined;
    const fileAccess = files ? { labels: files.labels, read: (index, question, page, signal) => readAttachment('reading', async () => {
      const chunks = await files.read(index, question, page, signal);
      const budget = evidence({ file: files.labels[index], matchedFragments: chunks.length },
        chunks.map(chunk => ({ location: chunk.label, text: chunk.text })));
      return budget.text;
    }, '文件暂时无法读取，请说明本轮未能提取文件内容。') } : undefined;
    if (onText && refs.length) await onText('', refs);
    await onActivity?.({ phase: 'generating' });
    const started = Date.now();
    const text = await model.reply(apiKey, messages, onText, { today, search, vision: imageAccess, files: fileAccess, memory, deadline });
    const generatingMs = Math.max(0, Date.now() - started - toolMs);
    if (!await valid(memberId, refs)) return { text: hiddenReply, refs: [], sources: [] };
    const numbers = [...new Set([...text.matchAll(/\[(\d+)\]/g)].map(match => Number(match[1])).filter(n => n > 0 && n <= results.length))];
    const sources = (numbers.length ? numbers : results.slice(0, 3).map((_, i) => i + 1))
      .map(number => ({ number, ...reference(results[number - 1]) }));
    steps.push({ phase: 'generating', durationMs: generatingMs });
    return { text, sources, refs, steps };
  }

  async function lookup(memberId, lookups, messages, onActivity) {
    const actor = await k.member(db, memberId);
    const searches = new Map();
    lookups.forEach(({ source }, index) => {
      if (!business.canQuery(actor, source)) return;
      if (!searches.has(source)) searches.set(source, { indexes: [], durationMs: 0 });
      searches.get(source).indexes.push(index);
    });
    await onActivity?.({ phase: 'searching', sources: [...searches.keys()] });
    const tasks = await Promise.allSettled(lookups.map(async query => {
      const search = searches.get(query.source);
      if (!search) return [];
      const started = Date.now();
      try {
        if (query.source !== 'knowledge') return await business.lookup(actor, query);
        return query.table ? await knowledge.aggregate(query.table) : await knowledge.search(query.query || messages.at(-1).content, '', null);
      } finally {
        search.durationMs = Math.max(search.durationMs, Date.now() - started);
      }
    }));
    const candidates = [];
    const seen = new Set();
    const current = await k.member(db, memberId);
    const grouped = tasks.map(task => task.status === 'fulfilled' ? task.value : []);
    for (let i = 0; grouped.some(items => i < items.length); i++) {
      for (const items of grouped) {
        const item = items[i];
        if (!item) continue;
        const key = evidenceKey(item);
        if (seen.has(key)) continue;
        seen.add(key);
        candidates.push(item);
      }
    }
    const readable = await permissions(current, candidates);
    const allowed = candidates.filter((_, index) => readable[index]);
    const steps = [];
    for (const [source, { indexes, durationMs }] of searches) {
      const failures = indexes.filter(index => tasks[index].status === 'rejected').length;
      const matchCount = source === 'equipment' && failures < indexes.length
        ? new Set(allowed.filter(item => item.kind === 'equipment').map(item => item.id)).size : undefined;
      const status = failures === indexes.length ? 'unavailable' : failures ? 'partial' : matchCount === 0 ? 'empty' : 'done';
      steps.push({ phase: 'searching', source, durationMs, status, ...(matchCount === undefined ? {} : { matchCount }) });
    }
    const requested = lookups.filter(query => searches.has(query.source)).map(({ source }) => source);
    return { allowed, requested: [...new Set(requested)].map(source => ({ source, status: steps.find(step => step.source === source).status })), steps };
  }

  async function financeDetail(memberId, id) { return business.financeDetail(await k.member(db, memberId), id); }
  return { answer, historyTurn, valid, visibleActivity, financeDetail };
};
