const { randomUUID } = require('node:crypto');
const sanitize = require('sanitize-html');
const k = require('./knowledge-data');
const fileService = require('./knowledge-files');
const createVectors = require('./knowledge-vectors');
const createGraph = require('./knowledge-graph');
const { pending: visionPending } = require('./knowledge-visual-index');
const { visualOnly } = require('./knowledge-visual-files');

const PAGE = 20;
const missing = () => k.reject('NOT_FOUND', '知识条目不存在或已下架。');
const noEdit = () => k.reject('FORBIDDEN', '你没有这条资料的维护权限。');
const checkRevision = (row, value) => { if (row.revision !== value) k.reject('CONFLICT', '资料已更新，请重新打开再编辑。'); };
const offsetOf = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
const htmlOf = value => sanitize(typeof value === 'string' ? value.trim().slice(0, 42000) : '', {
  allowedTags: ['p', 'div', 'br', 'h1', 'h2', 'h3', 'strong', 'b', 'em', 'i', 'u', 's', 'ol', 'ul', 'li', 'blockquote', 'pre', 'code', 'span'],
  allowedAttributes: {}, disallowedTagsMode: 'discard'
});
const route = id => `/pages/knowledge/index?id=${id}`;
const entryView = (row, actor, full = false) => ({ id: row._id, title: row.title, summary: row.summary, category: row.category,
  tags: row.tags, author: row.author, collaborative: row.collaborative, status: row.status, updatedMs: row.updatedMs,
  revision: row.revision, indexStatus: row.indexStatus, canEdit: k.editor(row, actor), canManage: k.owner(row, actor),
  fileTypes: (row.files || []).slice(0, 2).map(file => k.clean(file.ext, 8).toUpperCase()).filter(Boolean),
  ...(full ? { html: row.html, files: row.files || [] } : {}) });

module.exports = function knowledge(db, cloud, makeEmbedding) {
  const files = fileService(db, cloud);
  const vectors = createVectors(db, makeEmbedding);
  const graph = createGraph(db);
  const store = k.TABLE;
  const get = (id, source = db) => k.entryId(id) ? k.read(source, store.entries, id) : null;
  async function name(id) { return (await k.read(db, 'userProfiles', id))?.name || '团队成员'; }

  function processing(row, attachments) {
    const graphStatus = graph.status(row);
    const awaitingVision = row.indexStatus === 'indexed' && visionPending(row);
    if (row.indexStatus === 'failed') return { retrievalStatus: 'failed', graphStatus: 'failed' };
    if (row.indexStatus !== 'indexed' || awaitingVision) return { retrievalStatus: 'extracting', graphStatus: 'waiting' };
    if (row.visionFailed) return { retrievalStatus: 'failed', graphStatus };
    const indexed = attachments.filter(file => ['indexed', 'partial'].includes(file.indexState));
    const hasText = !!row.plain?.trim() || indexed.length > 0 || row.files?.some(file => k.driveResource(row, file));
    let retrievalStatus;
    if (hasText && !createVectors.ready(row)) retrievalStatus = row.vectorAttempts >= 3 ? 'partial' : 'vectorizing';
    else if (hasText) retrievalStatus = attachments.every(file => file.indexState === 'indexed') ? 'ready' : 'partial';
    else if (attachments.some(file => file.indexState === 'failed' || file.indexState === 'pending')) retrievalStatus = 'failed';
    else retrievalStatus = attachments.length ? 'preview' : 'summary';
    return { retrievalStatus, graphStatus };
  }

  async function processingById(rows) {
    const ids = [...new Set(rows.flatMap(row => (row.files || []).map(file => file.id)))];
    const originals = new Map();
    for (let i = 0; i < ids.length; i += 100) {
      const batch = ids.slice(i, i + 100);
      const { data } = await db.collection(store.files).where({ _id: db.command.in(batch) })
        .field({ _id: true, indexState: true }).limit(batch.length).get();
      for (const file of data) originals.set(file._id, file);
    }
    return new Map(rows.map(row => [row._id, processing(row, (row.files || []).map(file => originals.get(file.id) || file))]));
  }

  async function listEntries(rows, actor) {
    const states = await processingById(rows.filter(k.live));
    return rows.map(row => ({ ...entryView(row, actor), ...states.get(row._id) }));
  }

  async function processingStatus(_actor, event) {
    const ids = Array.isArray(event.ids) ? [...new Set(event.ids.filter(k.entryId))].slice(0, PAGE) : [];
    if (!ids.length) return { entries: [] };
    const { data: rows } = await db.collection(store.entries)
      .where({ _id: db.command.in(ids), teamId: k.TEAM, status: 'published' })
      .field({ _id: true, revision: true, indexStatus: true, graphVersion: true, graphData: true,
        vectorVersion: true, vectorAttempts: true, visionVersion: true, visionFailed: true, graphAttempts: true, category: true, plain: true, files: true })
      .limit(ids.length).get();
    const states = await processingById(rows);
    return { entries: rows.map(row => ({ id: row._id, revision: row.revision, ...states.get(row._id) })) };
  }

  async function ranked(query, category = '', limit = 12) {
    const searchTerms = k.terms(query).slice(0, 50);
    if (!searchTerms.length) return [];
    const criteria = { tokens: db.command.in(searchTerms), ...(category ? { category } : {}) };
    const active = { ...criteria, teamId: k.TEAM, status: 'published' };
    const fields = { _id: true, entryId: true, revision: true, fragments: true };
    const [blocks, headlines] = await Promise.all(limit === null ? [
      k.all(db, store.chunks, criteria, Infinity, fields).then(data => ({ data })),
      k.all(db, store.entries, active, Infinity).then(data => ({ data }))
    ] : [db.collection(store.chunks).where(criteria).field(fields).limit(100).get(), db.collection(store.entries).where(active).limit(60).get()]);
    const entries = new Map(headlines.data.map(row => [row._id, row]));
    const ids = [...new Set(blocks.data.map(block => block.entryId))].filter(id => !entries.has(id));
    for (let i = 0; i < ids.length; i += 100) {
      const rows = (await db.collection(store.entries).where({ _id: db.command.in(ids.slice(i, i + 100)), status: 'published', teamId: k.TEAM }).limit(100).get()).data;
      for (const row of rows) entries.set(row._id, row);
    }
    const data = [...headlines.data.map(row => ({ entryId: row._id, revision: row.revision,
      label: '条目摘要', text: row.summary, tokens: row.tokens })), ...blocks.data.flatMap(block =>
      (block.fragments || []).map(fragment => ({ ...fragment, entryId: block.entryId, revision: block.revision })))];
    const phrase = k.clean(query).toLowerCase();
    const counts = new Map();
    for (const chunk of data) for (const token of chunk.tokens) counts.set(token, (counts.get(token) || 0) + 1);
    const rankedRows = data.flatMap(chunk => {
      const row = entries.get(chunk.entryId);
      if (!row || row.revision !== chunk.revision) return [];
      const tokens = new Set(chunk.tokens);
      const heading = `${row.title} ${(row.tags || []).join(' ')}`.toLowerCase();
      if (!searchTerms.some(term => tokens.has(term))) return [];
      const score = searchTerms.reduce((sum, term) => sum + (tokens.has(term) ? 1 + Math.log((data.length + 1) / (counts.get(term) || 1)) : 0) + (heading.includes(term) ? 2 : 0), 0)
        + (heading.includes(phrase) ? 18 : 0) + (chunk.text.toLowerCase().includes(phrase) ? 8 : 0);
      return [{ row, chunk, score }];
    }).sort((a, b) => b.score - a.score || b.row.updatedMs - a.row.updatedMs);
    return limit === null ? rankedRows : rankedRows.slice(0, limit);
  }

  async function search(query, category, limit = 8) {
    const [lexical, semantic] = await Promise.all([
      ranked(query, category, limit === null ? null : limit * 4),
      limit === null ? vectors.search(query, category).catch(() => {
        console.warn('IMC knowledge semantic search unavailable');
        return [];
      }) : []
    ]);
    const results = createVectors.mergeRanks(lexical, semantic);
    if (limit === null) {
      const phrase = k.clean(query).toLowerCase();
      const name = phrase.replace(/^《|》$/g, '');
      const named = new Map();
      for (const { row } of results) {
        const title = k.clean(row.title).toLowerCase();
        const requested = title && (title === name || phrase.includes(`《${title}》`));
        const file = (row.files || []).find(item => k.clean(item.name).toLowerCase() === name);
        if ((requested || file) && !named.has(row._id)) named.set(row._id, { row, fileId: file?.id });
        if (named.size === 3) break;
      }
      const keyOf = ({ row, chunk }) => `${row._id}:${chunk.label}:${k.hash(chunk.text)}`;
      const matched = new Set(results.map(keyOf));
      const related = await Promise.all([...named.values()].map(async ({ row, fileId }) => {
        const blocks = filter => db.collection(store.chunks).where({ entryId: row._id, revision: row.revision, ...filter })
          .orderBy('_id', 'asc').field({ fragments: true }).limit(12).get();
        let { data } = await blocks(fileId ? { fileIds: fileId } : {});
        if (!data.length && fileId) ({ data } = await blocks({})); // Older blocks lack fileIds.
        return data.flatMap(block => (block.fragments || []).filter(chunk => !fileId || chunk.fileId === fileId).map(chunk => ({ row, chunk })));
      }));
      for (const item of related.flat()) {
        const key = keyOf(item);
        if (matched.has(key)) continue;
        matched.add(key);
        results.push(item);
      }
      const priority = ({ row, chunk }) => {
        const target = named.get(row._id);
        if (!target) return 0;
        if (target.fileId) return chunk.fileId === target.fileId ? chunk.metadata ? 2 : 3 : 0;
        return chunk.label === '条目摘要' || chunk.metadata ? 1 : 2;
      };
      results.sort((a, b) => priority(b) - priority(a));
    }
    const counts = new Map();
    const chosen = limit === null ? results : results.filter(({ row }) => {
      const count = counts.get(row._id) || 0;
      counts.set(row._id, count + 1);
      return count < 2;
    }).slice(0, limit);
    const summaries = limit === null ? chosen.filter(({ chunk }) => chunk.label === '条目摘要').slice(0, 20) : [];
    const fileIds = [...new Set(summaries.flatMap(({ row }) => (row.files || []).map(file => file.id)))];
    const fileStates = new Map();
    for (let i = 0; i < fileIds.length; i += 100) {
      const batch = fileIds.slice(i, i + 100);
      const { data } = await db.collection(store.files).where({ _id: db.command.in(batch) })
        .field({ _id: true, indexState: true }).limit(batch.length).get();
      for (const file of data) fileStates.set(file._id, file.indexState);
    }
    const described = new Set(summaries.map(({ row }) => row._id));
    return chosen.map(({ row, chunk }) => ({ title: row.title, location: chunk.label, text: chunk.text,
      ...(chunk.fileId ? { contentType: chunk.metadata ? '云盘文件信息' : '附件原文' } : chunk.label === '条目摘要' ? {
        contentType: '条目摘要',
        ...(described.has(row._id) && row.files?.length ? { attachments: row.files.map(file => {
          const state = fileStates.get(file.id) || file.indexState;
          return { name: file.name, state: row.indexStatus === 'failed' ? '提取失败' :
            row.indexStatus === 'pending' ? '等待索引' :
              ({ indexed: '可检索', partial: '部分可检索', failed: '正文提取失败', attachment: k.driveResource(row, file) ? '仅文件信息可检索' : '仅预览' }[state] || '等待索引') };
        }) } : {})
      } : { contentType: '资料正文' }),
      url: route(row._id), kind: 'knowledge', id: row._id, revision: row.revision, updatedMs: row.updatedMs }));
  }

  async function aggregate(table) {
    const label = k.clean(table.file, 120).toLowerCase();
    if (!label) return [];
    const matches = await ranked(label, '', 120);
    const candidates = new Map();
    for (const { row } of matches) for (const file of row.files || []) {
      if (['xlsx', 'csv'].includes(file.ext) && file.name.toLowerCase().includes(label)) candidates.set(file.id, { row, file });
    }
    if (candidates.size !== 1) return [];
    const { row, file } = [...candidates.values()][0];
    const original = await k.read(db, store.files, file.id);
    if (row.indexStatus !== 'indexed' || original?.indexState !== 'indexed') return [];
    const blocks = await k.all(db, store.chunks, { entryId: row._id, revision: row.revision }, 1000, { _id: true, fragments: true });
    const cells = blocks.flatMap(block => block.fragments || []).filter(fragment => fragment.fileId === file.id && fragment.cells &&
      (!table.sheet || fragment.sheet === table.sheet));
    const column = k.clean(table.column, 60), filter = k.clean(table.filterColumn, 60), equals = k.clean(table.equals, 100);
    if (!cells.length || (filter && !cells.some(item => item.cells.some(([key]) => key === filter))) ||
      (table.operation === 'sum' && (!column || !cells.some(item => item.cells.some(([key]) => key === column))))) return [];
    const rows = cells.filter(item => !filter || item.cells.some(([key, value]) => key === filter && value === equals));
    const values = rows.flatMap(item => item.cells.filter(([key, value]) => key === column && /^[+-]?\d+(?:\.\d+)?$/.test(value)).map(([, value]) => Number(value)));
    const text = JSON.stringify({ 文件: file.name, 工作表: table.sheet || '全部工作表', 匹配行数: rows.length,
      ...(table.operation === 'sum' ? { 合计字段: column, 合计: Number(values.reduce((sum, value) => sum + value, 0).toFixed(8)), 有效数字行数: values.length } : {}) });
    return [{ title: row.title, location: `${file.name} · 表格统计`, text, url: route(row._id), kind: 'knowledge', id: row._id,
      revision: row.revision, updatedMs: row.updatedMs }];
  }

  async function list(actor, event) {
    const offset = offsetOf(event.offset), query = k.clean(event.query, 160);
    const category = event.category || '';
    if (category && !k.CATEGORIES.includes(category)) k.reject('INVALID_CATEGORY', '资料分类不存在。');
    const ordinary = category || db.command.neq('团队云盘');
    if (query && event.view !== 'trash') {
      const hits = await ranked(query, ordinary, 120);
      const results = [...new Map(hits.map(hit => [hit.row._id, hit.row])).values()]
        .filter(row => (category ? row.category === category : row.category !== '团队云盘') &&
          (event.view !== 'mine' || row.ownerId === actor._id));
      return { entries: await listEntries(results.slice(offset, offset + PAGE), actor), nextOffset: offset + PAGE, more: results.length > offset + PAGE };
    }
    const filter = { teamId: k.TEAM, status: event.view === 'trash' ? 'trashed' : 'published', ...(event.view === 'trash' ? {} : { category: ordinary }),
      ...(event.view === 'mine' || event.view === 'trash' && !k.maintain(actor) ? { ownerId: actor._id } : {}) };
    const { data } = await db.collection(store.entries).where(filter).orderBy('updatedMs', 'desc').orderBy('_id', 'desc').skip(offset).limit(PAGE + 1).get();
    return { entries: await listEntries(data.slice(0, PAGE), actor), nextOffset: offset + PAGE, more: data.length > PAGE };
  }

  async function driveList(_actor, event) {
    const query = k.clean(event.query, 160).toLowerCase();
    const files = [];
    let offset = offsetOf(event.offset);
    let more;
    do {
      const { data } = await db.collection(store.entries).where({ teamId: k.TEAM, status: 'published', category: '团队云盘' })
        .orderBy('updatedMs', 'desc').orderBy('_id', 'desc').skip(offset).limit(PAGE + 1)
        .field({ _id: true, files: true, updatedMs: true }).get();
      const batch = data.slice(0, PAGE);
      for (const row of batch) for (const file of row.files || []) {
        if (!query || k.clean(file.name, 160).toLowerCase().includes(query)) {
          files.push({ ...file, entryId: row._id, key: row._id + '/' + file.id, updatedMs: row.updatedMs });
        }
      }
      offset += batch.length;
      more = data.length > PAGE;
    } while (more && !files.length);
    return { files, nextOffset: offset, more };
  }

  async function publishDriveFile(actor, event) {
    const file = k.fileId(event.fileId) && await k.read(db, store.files, event.fileId);
    if (!file?.drive || file.ownerId !== actor._id || file.status !== 'ready') noEdit();
    return save(actor, { title: file.name, summary: file.name, category: '团队云盘', fileIds: [file._id], collaborative: true }, true);
  }

  async function detail(actor, event) {
    const row = await get(event.id);
    if (!k.live(row) && !(row?.teamId === k.TEAM && row.status === 'trashed' && k.owner(row, actor))) missing();
    const full = entryView(row, actor, true);
    const originals = await Promise.all(full.files.map(file => k.read(db, store.files, file.id)));
    full.files = full.files.map((file, i) => ({ ...(originals[i] ? fileService.publicFile(originals[i]) : file),
      fileInfoIndexed: k.driveResource(row, file) && row.driveIndexSchema === 1 && row.indexStatus === 'indexed' }));
    if (k.live(row)) Object.assign(full, processing(row, full.files));
    return { entry: full };
  }

  function input(event) {
    const title = k.clean(event.title, 80), summary = k.clean(event.summary, 180), html = htmlOf(event.html);
    const tags = Array.isArray(event.tags) ? [...new Set(event.tags.map(tag => k.clean(tag, 20)).filter(Boolean))].slice(0, 8) : [];
    const ids = Array.isArray(event.fileIds) ? [...new Set(event.fileIds)] : [];
    if (!title || !summary || ids.length > 6 || !ids.every(k.fileId)) {
      k.reject('INVALID_ENTRY', '请填写标题和简介，并检查附件。');
    }
    return { title, summary, html, tags, ids, category: event.category, collaborative: event.collaborative === true };
  }

  async function credit(tx, id, row, points, kind, key, actorId = row.updatedBy) {
    const cid = 'kc_' + k.hash(key);
    const ref = tx.collection(store.credits).doc(cid);
    if (await k.read(tx, store.credits, cid)) return;
    await ref.set({ data: { entryId: id, title: row.title, memberId: actorId, revision: row.revision,
      points, kind, month: k.beijing(row.updatedMs).slice(0, 7), createdMs: row.updatedMs } });
  }

  async function save(actor, event, driveUpload = false) {
    const values = input(event);
    const id = event.id || 'kb_' + k.hash(driveUpload ? 'drive:' + values.ids[0] : randomUUID());
    if (!k.entryId(id)) missing();
    const author = await name(actor._id);
    const row = await db.runTransaction(async tx => {
      actor = await k.member(tx, actor._id);
      const previous = await get(id, tx);
      if (driveUpload && previous) {
        if (!k.live(previous) || previous.ownerId !== actor._id || !previous.files.some(f => f.id === values.ids[0])) noEdit();
        return previous;
      }
      if (event.id && !previous) missing();
      if (previous) {
        if (!k.live(previous) || !k.editor(previous, actor)) noEdit();
        checkRevision(previous, event.revision);
      }
      if (!k.CATEGORIES.includes(values.category) && (!previous || previous.category !== values.category)) {
        k.reject('INVALID_ENTRY', '请选择资料分类。');
      }
      if (!driveUpload && (previous?.category === '团队云盘') !== (values.category === '团队云盘')) {
        k.reject('INVALID_ENTRY', '请在团队云盘中上传文件。');
      }
      if (values.category === '团队云盘' && !values.ids.length) {
        k.reject('INVALID_ENTRY', '请上传替换文件后再保存。');
      }
      const selected = [];
      const fingerprints = [];
      for (const fid of values.ids) {
        const file = await k.read(tx, store.files, fid);
        if (!file || file.status !== 'ready' || file.ownerId !== actor._id && !previous?.files.some(item => item.id === fid)) noEdit();
        selected.push(fileService.publicFile(file));
        fingerprints.push(file.contentFingerprint || file.sha256);
      }
      const plain = k.textOf(values.html);
      const fingerprint = k.hash(`${[values.summary, plain].join('\n').replace(/\s/g, '').toLowerCase()}|${fingerprints.sort().join('|')}`);
      const now = Date.now();
      const row = { title: values.title, summary: values.summary, category: values.category, tags: values.tags, html: values.html, plain,
        tokens: k.terms(`${values.title} ${values.tags.join(' ')} ${selected.map(file => file.name).join(' ')} ${values.summary} ${plain.slice(0, 700)}`).slice(0, 400),
        files: selected, collaborative: previous && !k.owner(previous, actor) ? previous.collaborative : values.collaborative,
        fingerprint, teamId: k.TEAM, ownerId: previous?.ownerId || actor._id, author: previous?.author || author, status: 'published',
        revision: (previous?.revision || 0) + 1, updatedBy: actor._id, editorName: author, createdMs: previous?.createdMs || now,
        updatedMs: now, rolledBack: previous?.rolledBack || [], indexStatus: 'pending', indexMs: 0, indexAttempts: 0, driveIndexSchema: 1 };
      await require('./index-work').enqueue(tx);
      await tx.collection(store.entries).doc(id).set({ data: row });
      await tx.collection(store.versions).doc(`${id}_${row.revision}`).set({ data: { ...row, entryId: id } });
      const oldTerms = new Set(k.terms([previous?.summary, previous?.plain].filter(Boolean).join(' ')));
      const substantive = !previous || (fingerprint !== previous.fingerprint && (selected.some(file => !previous.files.some(item => item.id === file.id)) ||
        k.terms(`${values.summary} ${plain}`).filter(term => !oldTerms.has(term)).length >= 8));
      if (substantive) await credit(tx, id, row, previous ? 2 : 5, previous ? '补充资料' : '发布资料', `content:${fingerprint}`);
      return { ...row, _id: id };
    });
    return { entry: entryView(row, actor, true) };
  }

  async function change(actor, event, operation) {
    return db.runTransaction(async tx => {
      actor = await k.member(tx, actor._id);
      const row = await get(event.id, tx);
      if (!row || row.teamId !== k.TEAM) missing();
      if (!k.owner(row, actor)) noEdit();
      checkRevision(row, event.revision);
      const now = Date.now(), revision = row.revision + 1;
      let patch = { revision, updatedMs: now, updatedBy: actor._id, indexStatus: 'pending', indexMs: 0, indexAttempts: 0, vectorVersion: '',
        visionVersion: '', visionDue: 0, visionLease: '', visionFailed: false, visionInterruptions: 0,
        indexInterruptions: 0, vectorAttempts: 0, vectorDue: 0, driveIndexSchema: 1, driveBackfillOnly: false };
      if (operation === 'trash') {
        if (!k.live(row)) missing();
        patch = { ...patch, status: 'trashed', indexStatus: 'hidden' };
      } else if (operation === 'restore') {
        if (row.status !== 'trashed') missing();
        patch.status = 'published';
      } else {
        if (!k.live(row) || !Number.isSafeInteger(event.version) || event.version < 1 || event.version >= row.revision) missing();
        const version = await k.read(tx, store.versions, `${row._id}_${event.version}`);
        if (!version || version.status !== 'published') missing();
        const fields = ['title', 'summary', 'category', 'tags', 'html', 'plain', 'files', 'collaborative', 'fingerprint', 'tokens'];
        patch = { ...Object.fromEntries(fields.map(field => [field, version[field]])), ...patch,
          rolledBack: [...row.rolledBack, [event.version + 1, row.revision]] };
      }
      if (operation !== 'trash') await require('./index-work').enqueue(tx);
      const data = { ...createGraph.reset(row), ...patch };
      const { _id, ...snapshot } = data;
      await tx.collection(store.entries).doc(_id).set({ data: snapshot });
      await tx.collection(store.versions).doc(`${_id}_${revision}`).set({ data: { ...snapshot, entryId: _id } });
      return { entry: entryView(data, actor, true) };
    });
  }

  async function versions(actor, event) {
    const row = await get(event.id);
    if (!row || row.teamId !== k.TEAM) missing();
    if (!k.owner(row, actor)) noEdit();
    const offset = offsetOf(event.offset);
    const { data } = await db.collection(store.versions).where({ entryId: row._id }).orderBy('revision', 'desc').skip(offset).limit(PAGE + 1).get();
    return { versions: data.slice(0, PAGE).map(v => ({ revision: v.revision, title: v.title, summary: v.summary,
      status: v.status, updatedMs: v.updatedMs, editorName: v.editorName || v.author, html: v.html })), nextOffset: offset + PAGE, more: data.length > PAGE };
  }

  async function suggest(actor, event) {
    const row = await get(event.id);
    if (!k.live(row)) missing();
    const note = k.clean(event.note, 600);
    if (!note || !['correction', 'takedown'].includes(event.kind)) k.reject('INVALID_SUGGESTION', '请填写更正建议或下架原因。');
    const id = 'ks_' + k.hash(`${row._id}:${actor._id}:${event.kind}:${note}`);
    const data = { entryId: row._id, actorId: actor._id, author: await name(actor._id), kind: event.kind, note,
      status: 'pending', createdMs: Date.now() };
    await db.runTransaction(async tx => {
      await k.member(tx, actor._id);
      if (!k.live(await get(row._id, tx))) missing();
      if (!await k.read(tx, store.suggestions, id)) await tx.collection(store.suggestions).doc(id).set({ data });
    });
    return {};
  }

  async function suggestions(actor, event) {
    const row = await get(event.id);
    if (!row || row.teamId !== k.TEAM) missing();
    if (!k.owner(row, actor)) noEdit();
    const data = await k.all(db, store.suggestions, { entryId: row._id, status: 'pending' }, 100);
    return { suggestions: data.map(item => ({ id: item._id, kind: item.kind, note: item.note, author: item.author })) };
  }

  async function decide(actor, event) {
    if (typeof event.suggestionId !== 'string' || !/^ks_[a-f0-9]{32}$/.test(event.suggestionId) || !['accept', 'reject'].includes(event.decision)) missing();
    return db.runTransaction(async tx => {
      actor = await k.member(tx, actor._id);
      const suggestion = await k.read(tx, store.suggestions, event.suggestionId);
      const row = suggestion && await get(suggestion.entryId, tx);
      if (!k.live(row) || suggestion.status !== 'pending') missing();
      if (!k.owner(row, actor) || suggestion.actorId === actor._id) noEdit();
      const now = Date.now();
      await tx.collection(store.suggestions).doc(suggestion._id).update({ data: { status: event.decision, reviewerId: actor._id, reviewedMs: now } });
      if (event.decision === 'accept' && suggestion.kind === 'correction') {
        await credit(tx, row._id, { ...row, updatedMs: now }, 2, '采纳纠错', suggestion._id, suggestion.actorId);
      }
      if (event.decision === 'accept' && suggestion.kind === 'takedown') {
        const { _id, ...data } = row;
        const patch = { ...createGraph.reset(data), status: 'trashed', revision: row.revision + 1, updatedMs: now, updatedBy: actor._id, indexStatus: 'hidden' };
        await tx.collection(store.entries).doc(_id).set({ data: patch });
        await tx.collection(store.versions).doc(`${_id}_${patch.revision}`).set({ data: { ...patch, entryId: _id } });
      }
      return {};
    });
  }

  async function leaderboard(actor, event) {
    const month = typeof event.month === 'string' && /^20\d{2}-(0[1-9]|1[0-2])$/.test(event.month) ? event.month : k.beijing().slice(0, 7);
    const [credits, members] = await Promise.all([k.all(db, store.credits, { month }, 10000), k.all(db, 'teamMembers', { teamId: k.TEAM, status: 'active' })]);
    const active = new Set(members.map(item => item._id)), scores = new Map(), entries = new Map();
    const ids = [...new Set(credits.map(item => item.entryId))];
    for (let i = 0; i < ids.length; i += 100) {
      const { data } = await db.collection(store.entries).where({ _id: db.command.in(ids.slice(i, i + 100)), status: 'published' }).limit(100).get();
      for (const row of data) entries.set(row._id, row);
    }
    const own = [];
    for (const item of credits) {
      const row = entries.get(item.entryId);
      if (!row || !active.has(item.memberId) || (row.rolledBack || []).some(([from, to]) => item.revision >= from && item.revision <= to)) continue;
      scores.set(item.memberId, (scores.get(item.memberId) || 0) + item.points);
      if (item.memberId === actor._id) own.push({ id: item._id, title: item.title, kind: item.kind, points: item.points, createdMs: item.createdMs });
    }
    const sorted = [...scores].sort((a, b) => b[1] - a[1]);
    const selected = sorted.slice(0, 30);
    const names = new Map(selected.length ? (await db.collection('userProfiles').where({ _id: db.command.in(selected.map(([id]) => id)) }).limit(30).get()).data.map(item => [item._id, item.name]) : []);
    const ranking = selected.map(([id, points]) => ({ id, name: names.get(id) || '团队成员', rank: sorted.findIndex(item => item[1] === points) + 1, points }));
    return { month, ranking, points: scores.get(actor._id) || 0, own: own.sort((a, b) => b.createdMs - a.createdMs) };
  }

  async function indexPending() {
    const now = Date.now();
    const collection = db.collection(store.entries);
    const { data: legacy } = await collection.where({ teamId: k.TEAM, status: 'published', indexStatus: 'indexed',
      driveIndexSchema: db.command.neq(1) }).field({ _id: true, revision: true, files: true, category: true }).limit(12).get();
    await Promise.all(legacy.map(row => collection.where({ _id: row._id, revision: row.revision, status: 'published',
      indexStatus: 'indexed', driveIndexSchema: db.command.neq(1) }).update({ data: {
      driveIndexSchema: 1, ...(row.files?.some(file => k.driveResource(row, file)) ? { driveBackfillOnly: true, indexStatus: 'pending',
        indexAttempts: 0, indexMs: 0, visionVersion: '', visionDue: 0, visionRevision: 0, visionLease: '',
        vectorVersion: '', graphVersion: '', graphLease: '', graphDue: 0, graphInput: randomUUID() } : {})
    } })));
    const { data } = await db.collection(store.entries).where({ teamId: k.TEAM, status: 'published', indexStatus: 'pending', indexMs: db.command.lte(now) }).limit(3).get();
    for (const item of data) {
      const row = await db.runTransaction(async tx => {
        const current = await get(item._id, tx);
        if (!k.live(current) || current.revision !== item.revision || current.indexStatus !== 'pending' || current.indexMs > now) return null;
        // Count claims before parsing so a hard function timeout cannot bypass the retry limit.
        // Older records only have indexAttempts and get a fresh chance with the paged parser.
        const ref = tx.collection(store.entries).doc(item._id);
        const attempts = (current.indexInterruptions || 0) + 1;
        if (attempts > 3) {
          await ref.update({ data: { indexStatus: 'failed', indexMs: 0 } });
          return null;
        }
        await ref.update({ data: { indexMs: now + 180000, indexAttempts: (current.indexAttempts || 0) + 1, indexInterruptions: attempts } });
        return current;
      });
      if (!row) continue;
      try {
        const chunks = row.driveBackfillOnly ? [] : k.split(row.plain, '正文');
        for (const attached of row.files) {
          if (row.driveBackfillOnly && !k.driveResource(row, attached)) continue;
          const file = await k.read(db, store.files, attached.id);
          if (!file || file.status !== 'ready') continue;
          if (k.driveResource(row, file)) chunks.push({ fileId: attached.id, metadata: true, label: file.name + ' · 文件信息',
            text: `云盘文件：${file.name}\n文件格式：${file.ext}\n大小：${file.size} 字节\n所属条目：${row.title}` });
          if (row.driveBackfillOnly && !file.drive) continue;
          // PDFs use the resumable page reader for both text and graphics.
          if (file.ext === 'pdf' || fileService.stagedText(file)) continue;
          if (visualOnly(file.ext)) {
            if (file.drive && !fileService.fitsParser(file)) await db.collection(store.files).doc(attached.id).update({ data: { indexState: 'attachment' } });
            continue;
          }
          if (!fileService.canExtract(file.ext)) continue;
          try {
            const { fragments: parsed, partial } = await files.extractForIndex(file);
            chunks.push(...parsed.slice(0, 1000).map(fragment => ({ ...fragment, fileId: attached.id })));
            await db.collection(store.files).doc(attached.id).update({ data: { indexState: parsed.length ? partial || parsed.length > 1000 ? 'partial' : 'indexed' : 'attachment' } });
          } catch (_) { await db.collection(store.files).doc(attached.id).update({ data: { indexState: 'failed' } }); }
        }
        const blocks = [];
        for (let i = 0; i < chunks.length; i += 12) {
          const fragments = chunks.slice(i, i + 12).map(chunk => ({ ...chunk, tokens: k.terms(`${chunk.label} ${chunk.text}`).slice(0, 300) }));
          const tokens = [...new Set(fragments.flatMap(chunk => chunk.tokens))].slice(0, 1300);
          blocks.push({ fragments, fileIds: [...new Set(fragments.map(fragment => fragment.fileId).filter(Boolean))],
            entryId: row._id, revision: row.revision, category: row.category, tokens });
        }
        for (let i = 0; i < blocks.length; i += 16) await Promise.all(blocks.slice(i, i + 16).map((data, j) => db.collection(store.chunks)
          .doc(`${row._id}_${row.revision}_${row.driveBackfillOnly ? 'drive_' : ''}${i + j}`).set({ data })));
        const { stats } = await db.collection(store.entries).where({ _id: row._id, revision: row.revision, status: 'published',
          indexStatus: 'pending', indexMs: now + 180000 }).update({ data: {
          indexStatus: 'indexed', indexMs: 0, indexInterruptions: 0, driveIndexSchema: 1, driveBackfillOnly: false,
          graphWaiting: visionPending(row), graphDue: 0, vectorDue: 0, visionDue: 0
        } });
        if (stats.updated) await db.collection(store.chunks).where({ entryId: row._id, revision: db.command.lt(row.revision) }).remove();
      } catch (error) {
        console.warn('IMC knowledge extraction failed', error.code || error.name);
        if (row.indexInterruptions >= 2) await db.collection(store.entries).where({ _id: row._id, revision: row.revision,
          status: 'published', indexStatus: 'pending', indexMs: now + 180000 }).update({ data: { indexStatus: 'failed', indexMs: 0 } });
      }
    }
    return { ok: true, processed: data.length };
  }

  const actions = { list, driveList, publishDriveFile, detail, processingStatus, save, versions, suggest, suggestions, decide, leaderboard, graph: graph.list, graphDetails: graph.details,
    trash: (actor, event) => change(actor, event, 'trash'), restore: (actor, event) => change(actor, event, 'restore'),
    rollback: (actor, event) => change(actor, event, 'rollback'), prepare: files.prepare, finish: files.finish, download: files.download };
  async function dispatch(id, action, event) {
    const actor = await k.member(db, id);
    if (!Object.hasOwn(actions, action)) k.reject('INVALID_ACTION', '不支持的知识库操作。');
    return { ok: true, ...await actions[action](actor, event) };
  }
  async function canReadCitation(citation) {
    const row = await get(citation.id);
    return k.live(row) && row.revision === citation.revision;
  }
  return { dispatch, search, aggregate, indexPending, indexVectors: vectors.indexPending, indexGraph: graph.run, canReadCitation };
};
