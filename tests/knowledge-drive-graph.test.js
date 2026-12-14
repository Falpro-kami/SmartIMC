const test = require('node:test');
const assert = require('node:assert/strict');
const database = require('./helpers/memory-db');
const knowledge = require('../cloudfunctions/imcAssistant/knowledge');
const createGraph = require('../cloudfunctions/imcAssistant/knowledge-graph');
const createVisualIndex = require('../cloudfunctions/imcAssistant/knowledge-visual-index');
const fileId = n => 'kf_' + String(n).padStart(32, '0');
const entryId = n => 'kb_' + String(n).padStart(32, '0');
const member = { teamId: 'IMC', status: 'active', roles: [] };

test('图谱一帧内连续缩放只重绘最后位置，销毁画布后忽略旧帧', () => {
  const path = require.resolve('../miniprogram/pages/knowledge/graph');
  let page, frame, cancelled, draws = 0;
  require('node:vm').runInNewContext(require('node:fs').readFileSync(path, 'utf8'), {
    Page(definition) { page = definition; },
    require: name => name.endsWith('member-page') ? definition => definition : {}
  });
  page.data.count = 1;
  page.draw = () => { draws++; };
  page._canvas = { node: {
    requestAnimationFrame(callback) { assert.equal(frame, undefined); frame = callback; return 0; },
    cancelAnimationFrame(id) { cancelled = id; }
  } };
  const view = { x: 0, y: 0, scale: 1 };
  for (let i = 1; i <= 100; i++) page.zoomAt(view, {x:0, y:0}, {x:i, y:i}, 1 + i / 100);
  assert.equal(draws, 0);
  frame();
  frame = undefined;
  assert.deepEqual({...page._view}, {x:100, y:100, scale:2});
  assert.equal(draws, 1);
  page.requestDraw();
  page.releaseCanvas();
  assert.equal(cancelled, 0);
  frame();
  assert.equal(draws, 1);
  page._canvas = { node: {} };
  page.requestDraw();
  assert.equal(draws, 2);
});

test('团队云盘只返回本空间发布的文件，普通条目和附件不会混入', async () => {
  const name = '财务报销流程.pdf';
  const regular = { id: fileId(1), name, size: 42, ext: 'pdf', drive: true };
  const uploaded = { ...regular, id: fileId(2), name: '经费表.xlsx', ext: 'xlsx' };
  const entry = { ...row('财务报销流程', [regular]), category: '制度与流程' };
  const db = database({ teamMembers: { me: member }, knowledgeEntries: { [entryId(1)]: entry },
    knowledgeFiles: { [uploaded.id]: { ...uploaded, status: 'ready', sha256: 'example', ownerId: 'me' } } });
  const service = knowledge(db, {});
  const call = (action, event = {}) => service.dispatch('me', action, event);
  assert.deepEqual((await call('driveList')).files, []);
  await call('publishDriveFile', { fileId: uploaded.id });
  assert.deepEqual((await call('driveList')).files.map(file => file.name), [uploaded.name]);
  assert.deepEqual((await call('driveList', { query: '报销' })).files, []);
  assert.deepEqual((await call('list')).entries.map(item => item.title), [entry.title]);
  await assert.rejects(call('list', { category: '未知分区' }), { businessCode: 'INVALID_CATEGORY' });
});

test('知识库选择微信聊天来源后，文档和图片可一起选', async t => {
  const calls = [];
  const previous = global.wx;
  t.after(() => { if (previous === undefined) delete global.wx; else global.wx = previous; });
  global.wx = { showActionSheet(options) { assert.ok(options.itemList.includes('手机相册')); options.success({ tapIndex: 0 }); },
    chooseMessageFile(options) {
      calls.push(options.type);
      options.success({ tempFiles: ['a.pdf', 'b.png'].map(name => ({ path: '/' + name, size: 128, name })) });
    } };
  const { selectFiles } = require('../miniprogram/services/knowledge');
  for (const drive of [true, false]) assert.deepEqual((await selectFiles(4, drive)).map(file => file.name), ['a.pdf', 'b.png']);
  assert.deepEqual(calls, ['all', 'all']);
});
const row = (title, files = []) => ({ teamId: 'IMC', status: 'published', ownerId: 'me', category: '工具与代码', updatedMs: 1,
  revision: 1, summary: title, title, plain: '', files, tags: [], tokens: [], indexStatus: 'indexed', indexAttempts: 0 });

test('已有云盘文件自动补建关键词和向量索引，原条目分片保留，专有格式仅作为文件信息', async () => {
  const files = [
    { id: fileId(1), name: '计算说明.txt', ext: 'txt', size: 40, drive: true },
    { id: fileId(2), name: '原始实验.raw', ext: 'raw', size: 512000000, drive: true }
  ];
  const id = entryId(1);
  const db = database({ teamMembers: { me: member }, knowledgeEntries: { [id]: row('实验档案', files) },
    knowledgeFiles: Object.fromEntries(files.map(file => [file.id, { ...file, status: 'ready', indexState: 'attachment', fileID: file.id }])),
    knowledgeChunks: { old: { entryId: id, revision: 1, tokens: ['原始'], fragments: [{ label: '正文', text: '原始条目', tokens: ['原始'] }] } } });
  const embedded = [];
  const service = knowledge(db, { downloadFile: async ({ fileID }) => {
    assert.equal(fileID, files[0].id);
    return { fileContent: Buffer.from('参考波长采用钠黄线。') };
  } }, async texts => {
    embedded.push(...texts);
    return texts.map(() => new Float32Array(512).fill(1 / Math.sqrt(512)));
  });
  await service.indexPending();
  assert.equal((await service.search('钠黄线', '', 6))[0].contentType, '附件原文');
  assert.equal((await service.search('原始实验.raw', '', 6))[0].contentType, '云盘文件信息');
  assert.ok(db.rows('knowledgeChunks').some(block => block._id === 'old'));
  await service.indexVectors();
  assert.ok(embedded.some(text => text.includes('钠黄线')));
  assert.ok(embedded.some(text => text.includes('原始实验.raw')));
  assert.equal((await service.indexPending()).processed, 0);
  assert.ok((await service.search('原始实验.raw', '', null)).some(item => item.contentType === '云盘文件信息'));
  await service.dispatch('me', 'trash', { id, revision: 1 });
  assert.deepEqual(await service.search('钠黄线', '', null), []);
});

test('图谱仅展示条目和云盘文件，包括孤立节点。语义边校验原文和两端当前版本', async () => {
  const a = entryId(1), b = entryId(2), c = entryId(3), f = fileId(1), g = fileId(2);
  const file = { id: f, name: '量程模板.txt', drive: true };
  const reference = { id: g, name: '旧版.txt', drive: true };
  const db = database({ knowledgeEntries: {
    [a]: { ...row('记录办法', [file]), summary: '实验记录参照校准规程', graphData: { facts: [{ from: { name: '旧概念' } }] } },
    [b]: row('校准规程', [reference]), [c]: row('独立资料') },
    knowledgeChunks: { first: { entryId: a, revision: 1, fragments: [{ fileId: f, text: '量程模板替代旧版.txt' }] } } });
  const graph = createGraph(db, async (_, nodes, localIds) => {
    assert.ok(nodes.every(node => ['知识条目', '云盘文件'].includes(node.type)));
    if (!localIds.includes(a)) return { links: [] };
    return { links: [
      { from: a, to: b, relation: '参照', fromQuote: '实验记录参照校准规程', toQuote: '校准规程' },
      { from: f, to: g, relation: '替代', fromQuote: '量程模板替代旧版.txt', toQuote: '旧版.txt' },
      { from: a, to: '虚构概念', relation: '关联', fromQuote: '记录办法', toQuote: '虚构概念' },
      { from: f, to: b, relation: '虚构内容', fromQuote: '没有这句话', toQuote: '校准规程' }
    ] };
  });
  assert.equal((await graph.list(null, {})).edges.length, 2);
  for (let i = 0; i < 3; i++) await graph.run('test', Date.now() + 15000);
  const result = await graph.list(null, {});
  assert.deepEqual(new Set(result.nodes.map(node => node.id)), new Set([a, b, c, f, g]));
  assert.deepEqual(result.edges.map(edge => edge.relation).sort(), ['参照', '收录文件', '收录文件', '替代'].sort());
  assert.ok((await graph.list(null, { query: '量程模板' })).edges.some(edge => edge.to === g));
  assert.ok((await graph.details(null, { id: b })).relations.some(item => item.quote.includes('实验记录参照校准规程')));
  await db.collection('knowledgeEntries').doc(b).update({ data: { revision: 2 } });
  assert.ok((await graph.list(null, {})).edges.every(edge => edge.relation === '收录文件'));
  await db.collection('knowledgeEntries').doc(a).update({ data: { status: 'trashed' } });
  assert.ok((await graph.list(null, {})).nodes.every(node => node.id !== a && node.id !== f));
});

test('云盘图片和扫描 PDF 可进入视觉索引，超大 PDF 使用远程分页解析', () => {
  const pending = (ext, size) => createVisualIndex.pending({ files: [{ ext, drive: true, size }] });
  assert.equal(pending('png', 1024), true);
  assert.equal(pending('pdf', 160 * 1024 * 1024), true);
  assert.equal(pending('raw', 1024), false);
});

test('大文本在定时任务之间续读，跨段的汉字和尾段均可检索', async t => {
  const size = 64 * 1024;
  const bytes = Buffer.concat([Buffer.alloc(size - 1, 32), Buffer.from('光谱边界'), Buffer.alloc(12 * size, 32), Buffer.from('尾段检测结果')]);
  const uploaded = { id: fileId(1), name: '实验记录.txt', ext: 'txt', drive: true, size: bytes.length };
  const id = entryId(1);
  const db = database({ knowledgeEntries: { [id]: row('大文件归档', [uploaded]) },
    knowledgeFiles: { [uploaded.id]: { ...uploaded, fileID: 'cloud-id', status: 'ready', indexState: 'pending' } } });
  const ranges = [];
  t.mock.method(global, 'fetch', async (_, { headers }) => {
    const [, a, b] = /^bytes=(\d+)-(\d+)$/.exec(headers.Range).map(Number);
    ranges.push(a);
    return new Response(bytes.subarray(a, b + 1), { status: 206, headers: { 'content-range': `bytes ${a}-${b}/${bytes.length}` } });
  });
  const cloud = { getTempFileURL: async () => ({ fileList: [{ status: 0, tempFileURL: 'https://example.invalid/text' }] }) };
  const kb = knowledge(db, cloud);
  await kb.indexPending();
  const staged = createVisualIndex(db, cloud);
  await staged.run('', Date.now() + 20000);
  assert.ok(createVisualIndex.pending(db.rows('knowledgeEntries')[0]));
  await staged.run('', Date.now() + 20000);
  assert.equal(new Set(ranges).size, 14);
  assert.equal(ranges.length, 14);
  assert.equal(db.rows('knowledgeFiles')[0].indexState, 'indexed');
  for (const word of ['光谱边界', '尾段检测结果']) {
    assert.ok((await kb.search(word, '', 8)).some(item => item.text.includes(word)));
  }
});

test('图谱分页可访问全部孤立条目，云盘分区中的普通附件也可作节点', async () => {
  const rows = Array.from({ length: 25 }, (_, i) => [entryId(i), row('条目' + i)]);
  rows[0][1].category = '团队云盘';
  rows[0][1].files = [{ id: fileId(8), name: '分区文档.txt' }];
  const graph = createGraph(database({ knowledgeEntries: Object.fromEntries(rows) }));
  let cursor = null;
  const ids = new Set();
  do {
    const page = await graph.list(null, { cursor });
    page.nodes.forEach(node => ids.add(node.id));
    cursor = page.next;
  } while (cursor);
  assert.equal(ids.size, 26);
  const result = await graph.list(null, { query: '分区文档' });
  assert.deepEqual(result.edges.map(edge => edge.to), [fileId(8)]);
});

function samplePDF(pages) {
  const stream = 'BT /F1 14 Tf 10 60 Td (IMC Sample Report) Tj ET';
  const children = Array.from({length:pages}, (_,i) => (i+5)+' 0 R');
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count '+pages+' /Kids ['+children.join(' ')+'] >>',
    '<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...children.map(() => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 120] /Contents 3 0 R /Resources << /Font << /F1 4 0 R >> >> >>')];
  let pdf = '%PDF-1.4\n';
  let xref = 'xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n';
  objects.forEach((obj,i) => {
    xref += String(pdf.length).padStart(10,'0')+' 00000 n \n';
    pdf += (i+1)+' 0 obj\n'+obj+'\nendobj\n';
  });
  return Buffer.from(pdf+xref+'trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+pdf.length+'\n%%EOF\n');
}

test('旧任务的 PDF 按页续做，文本进入检索后再建图，原始附件和版本保留', async () => {
  const bytes = samplePDF(13);
  const file = {id:fileId(3), name:'手册.pdf', ext:'pdf', size:bytes.length};
  const id = entryId(3);
  const original = {...row('手册',[file]), indexStatus:'pending', indexMs:0, indexAttempts:2628};
  const db = database({teamMembers:{me:member}, knowledgeEntries:{[id]:original}, knowledgeVersions:{old:structuredClone(original)},
    knowledgeFiles:{[file.id]:{...file, fileID:'test',status:'ready',indexState:'pending'}}});
  const cloud = {downloadFile:async () => ({fileContent:bytes})};
  const kb = knowledge(db, cloud, async texts => texts.map(() => new Float32Array(512).fill(0.01)));
  const check = async () => (await kb.dispatch('me','processingStatus',{ids:[id]})).entries[0];
  const pages = createVisualIndex(db,cloud);
  assert.equal((await kb.indexPending()).processed,1);
  assert.equal((await check()).graphStatus,'waiting');
  assert.equal(await kb.indexGraph('test',Date.now()+10000),0);
  assert.equal(await pages.run('', Date.now()+29000),12);
  assert.equal((await check()).retrievalStatus,'extracting');
  assert.equal(await pages.run('', Date.now()+29000),1);
  assert.equal(db.rows('knowledgeChunks').length,13);
  assert.equal(db.rows('knowledgeFiles')[0].indexState,'indexed');
  assert.equal((await check()).retrievalStatus,'vectorizing');
  for(let i=0;i<5;i++) await kb.indexVectors();
  assert.equal(await kb.indexGraph('test',Date.now()+10000),1);
  assert.deepEqual(await check(),{id,revision:1,retrievalStatus:'ready',graphStatus:'ready'});
  assert.ok((await kb.search('sample','',null)).some(hit=>hit.location.includes('第13页')));
  assert.deepEqual(db.rows('knowledgeVersions'),[{...original,_id:'old'}]);
  assert.equal(db.rows('knowledgeFiles')[0].fileID,'test');
});

test('任务连续硬中断后停止抢占，后续条目仍可完成', async () => {
  const id = entryId(6), other = entryId(7);
  const blocked = {...row('中断的文档'),indexStatus:'pending',indexMs:0,indexInterruptions:3};
  const db = database({knowledgeEntries:{[id]:blocked,[other]:{...row('下一份'),indexStatus:'pending',indexMs:0}}});
  const kb = knowledge(db,{});
  await kb.indexPending();
  assert.deepEqual(db.rows('knowledgeEntries').map(r=>r.indexStatus), ['failed','indexed']);
  assert.equal((await kb.indexPending()).processed,0);
});

test('旧渲染器未能打开 PDF 时只补提失败文件的文字，完成后不重复处理', async () => {
  const file = {id:fileId(8), name:'研究资料.pdf', ext:'pdf', size:409200};
  const id = entryId(8);
  const entry = {...row('资料',[file]),visionVersion:createVisualIndex.version,visionRevision:1,
    visionProgress:{file:1,unit:0,renderFailed:true},graphVersion:createGraph.version};
  const db = database({knowledgeEntries:{[id]:entry},knowledgeFiles:{
    [file.id]:{...file,fileID:'example',status:'ready',indexState:'failed'}
  }});
  const pages = createVisualIndex(db,{downloadFile:async () => ({fileContent:samplePDF(6)})});
  assert.equal(await pages.run('',Date.now()+20000),6);
  assert.equal(db.rows('knowledgeFiles')[0].indexState,'indexed');
  assert.equal(db.rows('knowledgeChunks').length,6);
  assert.equal(db.rows('knowledgeEntries')[0].graphVersion,'');
  assert.equal(await pages.run('',Date.now()+20000),0);
});

test('Node 22 缺少 Promise.try 时，解析库能提取文字并传递同步异常', async () => {
  const original = Object.getOwnPropertyDescriptor(Promise, 'try');
  try {
    delete Promise.try;
    const library = await require('../cloudfunctions/imcAssistant/pdf-library')();
    assert.equal(await Promise.try((a,b) => a+b, 2, 3), 5);
    await assert.rejects(Promise.try(() => { throw Error('sample'); }), /sample/);
    const doc = await library.getDocumentProxy(new Uint8Array(samplePDF(1)));
    try { assert.match((await library.extractText(doc)).text.join(''), /Sample Report/); }
    finally { await doc.destroy(); }
  } finally {
    if (original) Object.defineProperty(Promise, 'try', original);
    else delete Promise.try;
  }
});

test('旧版已结束的失败 PDF 单独恢复，不重复解析其他附件', async () => {
  const file = {id:fileId(9), name:'手册.pdf', ext:'pdf', size:409200};
  const second = {...file, id:fileId(10), name:'其他.pdf'};
  const entry = {...row('手册',[file,second]),visionVersion:createVisualIndex.version,visionRevision:1,
    visionProgress:{file:2,unit:0,renderFailed:false},graphVersion:createGraph.version};
  const db = database({knowledgeEntries:{[entryId(9)]:entry},knowledgeFiles:{
    [file.id]:{...file,fileID:'example',status:'ready',indexState:'failed'},
    [second.id]:{...second,fileID:'other',status:'ready',indexState:'indexed'}
  }});
  const calls = [];
  const pages = createVisualIndex(db,{downloadFile:async ({fileID}) => {
    calls.push(fileID);
    return {fileContent:samplePDF(2)};
  }});
  assert.equal(await pages.run('',Date.now()+20000),2);
  assert.deepEqual(calls,['example']);
  assert.equal(db.rows('knowledgeFiles')[0].indexState,'indexed');
  assert.equal(await pages.run('',Date.now()+20000),0);
});

test('图文页遇到模型不可用保留文字，图谱失败退避并可在下次恢复', async t => {
  const visual = require('../cloudfunctions/imcAssistant/knowledge-visual-files');
  t.mock.method(visual, 'open', async () => ({
    count: 1, close: async () => {},
    read: async () => ({text:'测量步骤', images:[Buffer.from('sample')]})
  }));
  const file = {id:fileId(4), name:'步骤.pptx', ext:'pptx', size:42};
  const id = entryId(4);
  const db = database({teamMembers:{me:member}, knowledgeEntries:{
    [id]:{...row('测量步骤',[file]),graphWaiting:true}, [entryId(5)]:{...row('记录'),graphVersion:createGraph.version}
  }, knowledgeFiles:{[file.id]:{...file,fileID:'sample',status:'ready',indexState:'pending'}}});
  const pages = createVisualIndex(db, {downloadFile:async () => ({fileContent:Buffer.alloc(42)})},
    async () => {throw Object.assign(Error('unavailable'),{status:402});});
  await pages.run('test',Date.now()+20000);
  assert.equal(db.rows('knowledgeFiles')[0].indexState,'partial');
  assert.equal(db.rows('knowledgeChunks')[0].fragments[0].text,'测量步骤');
  const graph = createGraph(db, async () => {throw Error('offline');});
  let now = Date.now();
  t.mock.method(Date,'now',()=>now);
  for (let i=0;i<3;i++) {
    await assert.rejects(graph.run('test',now+20000), /offline/);
    assert.equal(await graph.run('test',now+20000),0);
    now+=120001;
  }
  assert.equal(graph.status(db.rows('knowledgeEntries')[0]),'failed');
  const recovered = createGraph(db, async () => ({links:[]}));
  now+=3600000;
  assert.equal(await recovered.run('test',now+20000),1);
  assert.equal(recovered.status(db.rows('knowledgeEntries')[0]),'ready');
});

test('云盘替换仅更新原条目，空附件与越权替换均被拒绝', async () => {
  const first = {id:fileId(1),drive:true,name:'原件.rar',ext:'rar',size:1};
  const replacement = {...first,id:fileId(2),name:'新件.7z',ext:'7z',size:220000000};
  const id = entryId(1);
  const original = {...row('资料',[first]),category:'团队云盘'};
  const db = database({teamMembers:{me:member,other:member},knowledgeEntries:{[id]:original},
    knowledgeFiles:{[replacement.id]:{...replacement,ownerId:'me',status:'ready',contentFingerprint:'hash'}}});
  const kb = knowledge(db,{});
  const update = {id,category:'团队云盘',title:'资料',summary:'资料',revision:1,fileIds:[replacement.id]};
  await assert.rejects(kb.dispatch('other','save',update),{businessCode:'FORBIDDEN'});
  await assert.rejects(kb.dispatch('me','save',{...update,fileIds:[]}),{businessCode:'INVALID_ENTRY'});
  await kb.dispatch('me','save',update);
  assert.equal(db.rows('knowledgeEntries').length,1);
  assert.equal(db.rows('knowledgeEntries')[0].revision,2);
  assert.deepEqual((await kb.dispatch('me','driveList',{})).files.map(f=>f.id),[replacement.id]);
});
