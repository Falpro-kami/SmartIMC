const { randomUUID } = require('node:crypto');
const k = require('./knowledge-data');
const visual = require('./knowledge-visual-files');
const fileService = require('./knowledge-files');
const remotePdf = file => file.drive && file.ext === 'pdf' && !fileService.fitsParser(file);
const visualCandidate = file => visual.supports(file.ext) && (!file.drive || fileService.fitsParser(file) || remotePdf(file));
const stagedFile = file => fileService.stagedText(file) || visualCandidate(file);
const { describe } = require('./vision');

const VERSION = 'flash-vision-1';
const PDF_READER = 'node22-compat-1';
const INDEX_QUESTION = '为知识库索引提取此页或图片中可检索的内容。保留可读的标题、步骤、对象名称、编号、数字和单位。若有图表，说明轴、图例、趋势和可辨认的数据；若有流程图，按箭头说明步骤。多张图片来自同一页，请按顺序描述。只整理图中实际可见的内容。';
const initial = file => ({ file, unit: 0, attempts: 0, written: false, partial: false });

module.exports = function createVisualIndex(db, cloud, analyze = describe) {
  const entries = db.collection(k.TABLE.entries);
  const chunks = db.collection(k.TABLE.chunks);
  const files = fileService(db, cloud);

  async function run(apiKey, deadline) {
    const now = Date.now();
    const { data: ready } = await entries.where(db.command.and([
      { teamId: k.TEAM, status: 'published', indexStatus: 'indexed' },
      db.command.or([{ visionVersion: db.command.neq(VERSION) }, { 'visionProgress.renderFailed': true }]),
      db.command.or([{ visionDue: db.command.exists(false) }, { visionDue: db.command.lte(now) }])
    ])).orderBy('updatedMs', 'asc').limit(12).get();
    const visualFiles = row => (row.files || []).some(stagedFile);
    await Promise.all(ready.filter(row => !visualFiles(row)).map(row => entries.where({
      _id: row._id, revision: row.revision, status: 'published'
    }).update({ data: { visionVersion: VERSION } })));
    let next = ready.find(visualFiles);
    let retryFileId;
    if (!next) {
      // Failed uploads can also belong to deleted or superseded revisions.
      // Only retry a PDF still attached to a live entry, once per parser version.
      const { data: failed } = await db.collection(k.TABLE.files).where({
        status: 'ready', ext: 'pdf', indexState: 'failed', pdfReader: db.command.neq(PDF_READER)
      }).field({ _id: true }).limit(100).get();
      if (failed.length) {
        const ids = failed.map(file => file._id);
        const { data } = await entries.where({ teamId: k.TEAM, status: 'published', indexStatus: 'indexed',
          visionVersion: VERSION, 'files.id': db.command.in(ids) }).limit(1).get();
        next = data[0];
        retryFileId = next?.files.find(file => ids.includes(file.id))?.id;
      }
    }
    if (!next) return 0;
    const lease = randomUUID();
    const row = await db.runTransaction(async tx => {
      const ref = tx.collection(k.TABLE.entries).doc(next._id);
      const current = await k.read(tx, k.TABLE.entries, next._id);
      if (!k.live(current) || current.revision !== next.revision || current.indexStatus !== 'indexed' || current.visionDue > now) return null;
      const claim = { visionLease: lease, visionDue: now + 120000 };
      // A previous renderer could exhaust its retries before opening the first page.
      // Only resume the failed file, leaving completed indexes alone.
      if (current.visionVersion === VERSION) {
        if (!retryFileId && !current.visionProgress?.renderFailed) return null;
        const position = retryFileId ? current.files.findIndex(file => file.id === retryFileId) : current.visionProgress.file - 1;
        const previous = current.files[position];
        const file = previous?.ext === 'pdf' && await k.read(tx, k.TABLE.files, previous.id);
        if (file?.indexState !== 'failed' || file.pdfReader === PDF_READER || current.visionRevision !== current.revision) {
          if (retryFileId) return null;
          await ref.update({ data: { visionProgress: db.command.set({ ...current.visionProgress, renderFailed: false }) } });
          return null;
        }
        current.visionProgress = { ...initial(position), retryOnly: true, renderFailed: false };
        Object.assign(claim, { visionProgress: db.command.set(current.visionProgress), visionVersion: '', graphWaiting: true });
      }
      const interruptions = (current.visionInterruptions || 0) + 1;
      if (interruptions > 3) {
        await ref.update({ data: { visionLease: '', visionDue: 0, visionVersion: VERSION, visionFailed: true, graphWaiting: false } });
        return null;
      }
      await ref.update({ data: { ...claim, visionInterruptions: interruptions } });
      return current;
    });
    if (!row) return 0;
    let progress = row.visionRevision === row.revision && row.visionProgress ? { ...row.visionProgress } : initial(0);
    let due = 0;
    let processed = 0;
    let changed = false;
    const guard = { _id: row._id, revision: row.revision, status: 'published', visionLease: lease };

    async function append(file, unit, text) {
      const position = file.ext === 'pptx' ? `第${unit + 1}张` : file.ext === 'pdf' ? `第${unit + 1}页` :
        fileService.stagedText(file) ? `第${unit + 1}段` : '';
      const label = [file.name, position].filter(Boolean).join(' ');
      const fragments = k.split(text, label).map(fragment => ({ ...fragment, fileId: file._id,
        tokens: k.terms(`${label} ${fragment.text}`).slice(0, 300) }));
      if (!fragments.length) return false;
      const current = await k.read(db, k.TABLE.entries, row._id);
      if (!k.live(current) || current.revision !== row.revision || current.visionLease !== lease) return false;
      for (let i = 0; i < fragments.length; i += 12) {
        const batch = fragments.slice(i, i + 12);
        await chunks.doc(`${row._id}_${row.revision}_vision_${file._id}_${unit}_${i / 12}`).set({ data: {
          fragments: batch, fileIds: [file._id], entryId: row._id, revision: row.revision, category: row.category,
          tokens: [...new Set(batch.flatMap(fragment => fragment.tokens))].slice(0, 1300)
        } });
      }
      return true;
    }

    try {
      for (; progress.file < row.files.length && Date.now() < deadline; progress = initial(progress.file + 1)) {
        const attachment = row.files[progress.file];
        if (!stagedFile(attachment)) continue;
        const file = await k.read(db, k.TABLE.files, attachment.id);
        if (!file?.fileID || file.status !== 'ready') continue;
        let source;
        try {
          if (fileService.stagedText(file)) source = await files.openText(file, progress);
          else {
            // Switch to ranged reads after a hard interruption in the download or parser.
            const useRange = remotePdf(file) || (file.ext === 'pdf' && row.visionLease && row.visionInterruptions > 0);
            const content = useRange ? await files.signedURL(file.fileID) :
              Buffer.from((await cloud.downloadFile({ fileID: file.fileID })).fileContent);
            source = file.ext === 'pdf' ? await require('./pdf-reader')(content, deadline, progress.textOnly) : await visual.open(file, content);
          }
          let visualCalls = 0;
          while (progress.unit < source.count && Date.now() < deadline && visualCalls < 1 && processed < 12) {
            const part = await source.read(progress.unit);
            let description = '';
            if (part.images.length) {
              try {
                if (!apiKey || deadline - Date.now() < 1500) throw new Error('Vision unavailable');
                description = await analyze(apiKey, part.images, INDEX_QUESTION, AbortSignal.timeout(Math.max(1, deadline - Date.now())));
              } catch (error) {
                if (apiKey && progress.attempts < 2 && ![401, 402, 403].includes(error.status)) throw error;
                // A failed image description must not discard text from the same page.
                progress.partial = true;
              }
              visualCalls++;
            }
            const text = [part.text, description].filter(Boolean).join('\n');
            if (text && await append(file, progress.unit, text)) { changed = true; progress.written = true; }
            if (part.checkpoint) Object.assign(progress, part.checkpoint);
            progress.partial ||= !!part.partial;
            progress.attempts = 0;
            progress.unit++;
            processed++;
          }
          if (progress.unit < source.count) break;
        } catch (error) {
          console.warn('IMC knowledge page extraction failed', file.ext, progress.unit, error.code || error.name);
          if (file.ext === 'pdf') progress.textOnly = true;
          progress.attempts++;
          if (progress.attempts < 3) { due = Date.now() + 120000; break; }
          progress.partial = true;
          if (fileService.stagedText(file)) progress.carry = '';
          if (source && ++progress.unit < source.count) { progress.attempts = 0; break; }
        } finally { await source?.close().catch(() => {}); }
        const hasText = progress.written || ['indexed', 'partial'].includes(file.indexState);
        const indexState = progress.partial ? hasText ? 'partial' : 'failed' : hasText ? 'indexed' : 'attachment';
        await db.collection(k.TABLE.files).doc(file._id).update({ data: { indexState,
          ...(file.ext === 'pdf' ? { pdfReader: PDF_READER } : {}) } });
        if (progress.retryOnly) { progress = initial(row.files.length); break; }
        if (processed) { progress = initial(progress.file + 1); break; }
      }
    } finally {
      const done = progress.file >= row.files.length;
      const advanced = processed || progress.file !== (row.visionProgress?.file || 0) || progress.unit !== (row.visionProgress?.unit || 0);
      await entries.where(guard).update({ data: { visionLease: '', visionDue: due, visionRevision: row.revision,
        visionProgress: { ...progress, textOnly: !!progress.textOnly, retryOnly: !!progress.retryOnly, renderFailed: false },
        ...(done || advanced ? { visionInterruptions: 0 } : {}),
        ...(done ? { visionVersion: VERSION, visionFailed: false, graphWaiting: false } : {}),
        ...(changed ? { vectorVersion: '', vectorAttempts: 0, vectorDue: 0,
          graphVersion: '', graphInput: randomUUID(), graphDue: 0, graphAttempts: 0 } : {}) } });
    }
    return processed;
  }
  return { run };
};

module.exports.version = VERSION;
module.exports.pending = row => row.visionVersion !== VERSION && (row.files || []).some(stagedFile);
