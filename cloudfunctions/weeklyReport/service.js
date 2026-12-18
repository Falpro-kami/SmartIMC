const weeklyTitle = require('./weekly-title');
const weeklyPhase = require('./weekly-phase');
const { createHash, randomUUID } = require('node:crypto');
const sync = require('./sync');
const form = require('./form');
const memory = require('./memory');
const { timing, timingLabel } = require('./weekly-timing');
const TEAM = 'IMC';
const PREFIX = 'cloud://well-leopon-d5glrufc6e4fd4413.7765-well-leopon-d5glrufc6e4fd4413-1516940081/';
const FILE_LIMIT = 5 * 1024 * 1024, TOTAL_LIMIT = 10 * 1024 * 1024, COUNT_LIMIT = 5;
const EXTENSIONS = ['pdf', 'doc', 'docx'];
const hash = (prefix, value) => prefix + createHash('sha256').update(value).digest('hex').slice(0, 32);
const reportId = (period, owner) => hash('wr_', period + ':' + owner);
const document = result => Array.isArray(result.data) ? result.data[0] : result.data;
function reject(code, message) { const error = new Error(message); error.businessCode = code; throw error; }
function validId(value, prefix) { return typeof value === 'string' && new RegExp('^' + prefix + '_[a-f0-9]{32}$').test(value); }
function dateMs(date) {
  if (typeof date !== 'string' || !/^20\d{2}-\d{2}-\d{2}$/.test(date)) return NaN;
  const value = Date.parse(date + 'T00:00:00+08:00');
  return Number.isFinite(value) && new Date(value + 8 * 3600000).toISOString().slice(0, 10) === date ? value : NaN;
}
function localTime(value) {
  if (typeof value !== 'string' || !/^20\d{2}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/.test(value) ||
      !Number.isFinite(dateMs(value.slice(0, 10)))) return NaN;
  return Date.parse(value + ':00+08:00');
}
function signature(bytes, ext) {
  if (ext === 'pdf') return bytes.subarray(0, 5).toString() === '%PDF-';
  if (ext === 'png') return bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
  if (['jpg', 'jpeg'].includes(ext)) return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (['docx', 'xlsx', 'pptx'].includes(ext)) return bytes[0] === 80 && bytes[1] === 75 && bytes[2] === 3 && bytes[3] === 4;
  return bytes.subarray(0, 8).equals(Buffer.from('d0cf11e0a1b11ae1', 'hex'));
}
function csvCell(value) {
  let text = String(value == null ? '' : value);
  // Excel formula injection also applies to names supplied by users.
  if (/^[\s]*[=+\-@\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}
module.exports = function weekly(db, cloud, access, clock = Date.now, storage = require('./storage')(cloud)) {
  const read = async (store, table, id) => document(await store.collection(table).doc(id).get());
  async function all(table, filter, fields) {
    const rows = [];
    for (let offset = 0; ; offset += 100) {
      let query = db.collection(table).where(filter).orderBy('_id', 'asc').skip(offset).limit(100);
      if (fields) query = query.field(fields);
      const page = (await query.get()).data;
      rows.push(...page);
      if (page.length < 100) return rows;
    }
  }
  async function authorize(id, permission = 'weekly.read.own', store = db) {
    const member = await read(store, 'teamMembers', id);
    if (!access.allowed(member, 'weekly.read.own')) reject('MEMBERSHIP_REQUIRED', '通过 IMC 成员审核后才能访问。');
    if (!access.allowed(member, permission)) reject('FORBIDDEN', '没有这项周报操作权限。');
    return member;
  }
  async function period(store, id) {
    if (!validId(id, 'wp')) reject('INVALID_INPUT', '周报周期参数不正确。');
    const row = await read(store, 'weeklyPeriods', id);
    if (!row || row.teamId !== TEAM) reject('NOT_FOUND', '周报周期不存在。');
    return { ...row, title: weeklyTitle(row.startDate, row.title) };
  }
  const target = (p, id) => p.roster.find(row => row.id === id);
  const unpublished = p => ['scheduled', 'cancelled'].includes(p.status) || p.status === 'deleted' && ['scheduled', 'cancelled'].includes(p.deletedFromStatus);
  const formKey = p => hash('form_', p._id + ':' + JSON.stringify(p.schema ? form.schema(p.schema) : null));
  function checkForm(p, key) { if ((key || (p.schemaRevision || 1) > 1) && key !== formKey(p)) reject('FORM_CHANGED', '本期表单已修改，请重新打开周报后填写；当前尚未保存的输入请先保留。'); }
  async function hasActivity(p) {
    if (p.hasActivity) return true;
    for (const table of ['weeklyReports', 'weeklyFiles']) if ((await db.collection(table).where({ teamId: TEAM, periodId: p._id }).limit(1).get()).data.length) return true;
    return false;
  }
  function editable(p, id, report, now = clock()) {
    const person = target(p, id);
    if (!person || person.exempt) reject('NOT_REQUIRED', '本周期无需你提交周报。');
    if (p.status === 'deleted') reject('CLOSED', '该周报已删除，原内容已保留。');
    if (p.supersededBy) reject('CLOSED', '这版周报已被修订，原内容已保留，请打开新版填写。');
    const makeup = report?.status !== 'submitted' && timing(p, person, report, now) === 'missing';
    if (p.status !== 'open' && !makeup) reject('CLOSED', p.status === 'archived' ? '该周期已归档。' : '该周期已关闭。');
    if (now < dateMs(p.startDate)) reject('NOT_STARTED', '本周期尚未开始。');
    const pastDeadline = p.missingAtMs ? now >= p.deadlineMs : now > p.deadlineMs;
    if (pastDeadline && !(report?.status === 'submitted' ? p.allowLateEdit : p.missingAtMs || p.allowLateSubmit)) reject('DEADLINE', '已超过提交截止时间。');
  }
  const fileView = f => ({ id: f.id || f._id, name: f.name, size: f.size, ext: f.ext });
  const reportView = r => r ? { id: r._id, status: r.status, revision: r.revision, files: (r.draftFiles || r.files || []).map(fileView),
    answers: r.draftAnswers || r.answers || {}, selectedFields: r.draftSelectedFields || r.selectedFields || null,
    submittedFiles: (r.files || []).map(fileView), hasChanges: r.hasChanges === true, version: r.version || 0,
    submittedMs: r.submittedMs || 0, firstSubmittedMs: r.firstSubmittedMs || 0, updatedMs: r.updatedMs, late: r.late === true } : null;
  function periodView(p, id, report, now = clock()) {
    const person = target(p, id);
    const bucket = timing(p, person, report, now);
    let canEdit = true;
    try { editable(p, id, report, now); } catch (_) { canEdit = false; }
    return { id: p._id, title: weeklyTitle(p.startDate, p.title), startDate: p.startDate, endDate: p.endDate, deadlineMs: p.deadlineMs,
      status: p.status, phase: weeklyPhase(p, now), phaseAsOfMs: now,
      revision: p.revision, allowLateSubmit: p.allowLateSubmit, allowLateEdit: p.allowLateEdit,
      missingAtMs: p.missingAtMs || 0, timing: bucket,
      timingLabel: p.missingAtMs ? timingLabel(bucket, report?.status === 'submitted') : '',
      publishAtMs: p.publishAtMs || 0, publishError: p.publishError || '', repeatWeekly: p.status === 'scheduled' && p.repeatWeekly === true,
      schema: p.schema || null, templateName: p.templateName || '', templateId: p.templateId || '', formKey: formKey(p),
      edition: p.edition || 1, previousPeriodId: p.previousPeriodId || '', supersededBy: p.supersededBy || '',
      required: !!person && !person.exempt, exemption: person && person.exempt || '', canEdit,
      ownStatus: person && person.exempt ? 'exempt' : !person ? 'outside' : report ? report.status : 'unsubmitted' };
  }
  function rights(member) { return { isLeader: (member.roles || []).includes('leader'), canManage: access.allowed(member, 'weekly.manage'), canReadTeam: access.allowed(member, 'weekly.read.team'),
    canRemind: access.allowed(member, 'weekly.remind'), canExport: access.allowed(member, 'weekly.export') }; }
  async function list(id, event) {
    const actor = await authorize(id);
    const offset = event.offset === undefined ? 0 : event.offset;
    if (!Number.isSafeInteger(offset) || offset < 0) reject('INVALID_INPUT', '分页参数不正确。');
    const periods = (await db.collection('weeklyPeriods').where({ teamId: TEAM, status: db.command.in(access.allowed(actor, 'weekly.manage') ? ['scheduled', 'cancelled', 'open', 'closed', 'archived'] : ['open', 'closed', 'archived']) }).orderBy('startDate', 'desc').orderBy('_id', 'desc').skip(offset).limit(21).get()).data;
    const rows = periods.slice(0, 20);
    const byPeriod = new Map(rows.map(p => [p._id, new Map()]));
    const publishedIds = rows.filter(p => !unpublished(p)).map(p => p._id);
    if (publishedIds.length) {
      const reports = await all('weeklyReports', { teamId: TEAM, periodId: db.command.in(publishedIds) },
        { periodId: true, ownerId: true, status: true, firstSubmittedMs: true, submittedMs: true, late: true });
      for (const r of reports) byPeriod.get(r.periodId).set(r.ownerId, r);
    }
    const current = await authorize(id);
    const now = clock();
    const visible = rows.filter(p => !unpublished(p) || access.allowed(current, 'weekly.manage'));
    return { ok: true, periods: visible.map(p => {
      const reports = byPeriod.get(p._id), view = periodView(p, id, reports.get(id), now);
      if (!unpublished(p)) {
        const summary = { required: 0, onTime: 0, late: 0, missing: 0 };
        for (const person of p.roster) {
          if (person.exempt) continue;
          summary.required++;
          const bucket = timing(p, person, reports.get(person.id), now);
          if (['onTime', 'late', 'missing'].includes(bucket)) summary[bucket]++;
        }
        view.submissionSummary = summary;
      }
      return view;
    }), ...rights(current),
      nextOffset: offset + rows.length, hasMore: periods.length > 20 };
  }
  async function lastSubmission(p, id) {
    for (let offset = 0; ; offset += 20) {
      const rows = (await db.collection('weeklyPeriods').where({ teamId: TEAM, startDate: db.command.lt(p.startDate) })
        .orderBy('startDate', 'desc').orderBy('_id', 'desc').skip(offset).limit(20)
        .field({ _id: true, teamId: true, status: true, supersededBy: true, startDate: true, schema: true, templateId: true, templateName: true }).get()).data;
      const candidates = rows.filter(row => memory.matches(p, row));
      if (candidates.length) {
        const submitted = (await db.collection('weeklyReports').where({ teamId: TEAM, ownerId: id, status: 'submitted',
          _id: db.command.in(candidates.map(row => reportId(row._id, id))) }).field({ periodId: true }).limit(20).get()).data;
        const prior = candidates.find(row => submitted.some(r => r.periodId === row._id));
        if (prior) return memory.build(p, prior, await read(db, 'weeklyReports', reportId(prior._id, id)), id);
      }
      if (rows.length < 20) return null;
    }
  }
  async function get(id, event) {
    const p = await period(db, event.periodId);
    const ownerId = event.ownerId || id;
    const viewer = await authorize(id, ownerId === id ? 'weekly.read.own' : 'weekly.read.team');
    if (unpublished(p) && !access.allowed(viewer, 'weekly.manage')) reject('NOT_FOUND', '周报周期尚未发布。');
    const r = await read(db, 'weeklyReports', reportId(p._id, ownerId));
    const submittedOnly = ownerId !== id || event.submittedOnly === true;
    if (submittedOnly && r?.status !== 'submitted') reject('NOT_FOUND', '该成员尚未提交周报。');
    // The previous client expects an array. Only expose the live submitted slot.
    const versions = r?.status === 'submitted' ? [r] : [];
    // Team readers can see submitted snapshots only, including when an owner has further draft changes.
    const visible = submittedOnly ? { ...r, draftFiles: r.files, draftAnswers: r.answers || {}, draftSelectedFields: r.selectedFields || null, hasChanges: false } : r;
    const view = periodView(p, ownerId, r);
    let prefill = null, imageURLs = {}, memoryWarning = '';
    if (!r && p.schema && ownerId === id && !event.skipPrefill && view.canEdit && access.allowed(viewer, 'weekly.submit.own')) {
      try {
        const previous = await lastSubmission(p, id);
        if (previous) {
          const { images, ...values } = previous;
          const files = [...images.values()];
          imageURLs = await imageLinks(files);
          if (files.some(f => !imageURLs[f.id])) {
            memoryWarning = '部分上期图片暂时无法显示，请重新打开核对。';
          }
          prefill = { ...values, files: files.map(fileView) };
        }
      } catch (error) {
        console.warn('weekly prefill unavailable', error.businessCode || error.code || error.name);
        memoryWarning = '暂时无法带入上期内容，可重新打开或直接填写。';
      }
    } else imageURLs = await imageLinks(visible && (visible.draftFiles || visible.files) || []);
    const actor = await authorize(id, ownerId === id ? 'weekly.read.own' : 'weekly.read.team');
    return { ok: true, period: view, report: reportView(visible), own: ownerId === id, ...rights(actor), prefill, memoryWarning,
      inheritedFields: !submittedOnly && view.canEdit ? (r?.inheritedFields || prefill?.inheritedFields || []) : [],
      imageURLs, ownerName: (target(p, ownerId) || {}).name || '-', versions: versions.map(v => ({ id: v._id, version: v.version, submittedMs: v.submittedMs, late: v.late, files: p.schema ? [] : v.files.map(fileView) })) };
  }
  async function imageLinks(files) {
    const imageFiles = files.filter(f => ['png', 'jpg', 'jpeg'].includes(f.ext)), imageURLs = {};
    if (imageFiles.length) {
      const unique = [...new Map(imageFiles.map(f => [f.id, f])).values()];
      // Preview failures must not invalidate an already committed submission.
      let links;
      try { links = await cloud.getTempFileURL({ fileList: unique.map(f => f.fileID) }); }
      catch (error) { console.warn('weekly image links unavailable', error.code || error.name); return {}; }
      for (const f of unique) { const link = (links.fileList || []).find(l => l.fileID === f.fileID && l.status === 0 && /^https:\/\//.test(l.tempFileURL)); if (link) imageURLs[f.id] = link.tempFileURL; }
    }
    return imageURLs;
  }
  async function getVersion(id, e) {
    let rid = e.versionId;
    if (validId(rid, 'wv')) {
      const old = await read(db, 'weeklyVersions', rid);
      rid = old?.teamId === TEAM ? old.reportId : '';
    }
    if (!validId(rid, 'wr')) reject('NOT_FOUND', '当前提交不存在。');
    const v = await read(db, 'weeklyReports', rid);
    if (!v || v.teamId !== TEAM || v.status !== 'submitted' || reportId(v.periodId, v.ownerId) !== rid ||
        (e.versionId !== rid && hash('wv_', rid + ':' + v.version) !== e.versionId)) reject('NOT_FOUND', '这份周报已更新，请重新打开。');
    const permission = v.ownerId === id ? 'weekly.read.own' : 'weekly.read.team';
    await authorize(id, permission);
    const p = await period(db, v.periodId);
    const imageURLs = await imageLinks(v.files);
    await authorize(id, permission);
    return { ok: true, version: { id: v._id, submittedMs: v.submittedMs, answers: v.answers || {}, selectedFields: v.selectedFields || null, files: v.files.map(fileView) }, imageURLs, schema: p.schema || null };
  }
  async function templates(id) {
    await authorize(id, 'weekly.manage');
    const rows = await all('weeklyTemplates', { teamId: TEAM });
    await authorize(id, 'weekly.manage');
    return { ok: true, templates: rows.map(t => ({ id: t._id, name: t.name, revision: t.revision, schema: t.schema })) };
  }
  async function saveTemplate(id, e) {
    await authorize(id, 'weekly.manage');
    if (!validId(e.id, 'wt') || !Number.isSafeInteger(e.revision) || e.revision < 0 || typeof e.name !== 'string' || !e.name.trim() || e.name.length > 60 || /[\u0000-\u001f]/.test(e.name)) reject('INVALID_INPUT', '请填写模板名称。');
    const schema = form.schema(e.schema);
    await db.runTransaction(async tx => {
      await authorize(id, 'weekly.manage', tx);
      const previous = await read(tx, 'weeklyTemplates', e.id);
      if (previous && previous.teamId !== TEAM) reject('FORBIDDEN', '无法编辑该模板。');
      if ((previous ? previous.revision : 0) !== e.revision) reject('CONFLICT', '模板已更新，请重新打开。');
      await tx.collection('weeklyTemplates').doc(e.id).set({ data: { teamId: TEAM, name: e.name.trim(), schema, revision: e.revision + 1, updatedMs: clock(), updatedBy: id } });
      await audit(tx, id, 'template.save', e.id, { revision: e.revision + 1 });
      await sync.bump(tx, ['weekly']);
    });
    return { ok: true, template: { id: e.id, name: e.name.trim(), schema, revision: e.revision + 1 } };
  }
  async function roster(id) {
    await authorize(id, 'weekly.manage');
    const members = (await all('teamMembers', { teamId: TEAM, status: 'active' })).filter(m => !m.roles?.includes('leader'));
    const profiles = new Map();
    for (let offset = 0; offset < members.length; offset += 100) {
      const rows = (await db.collection('userProfiles').where({ _id: db.command.in(members.slice(offset, offset + 100).map(m => m._id)) }).limit(100).get()).data;
      rows.forEach(row => profiles.set(row._id, row.name));
    }
    await authorize(id, 'weekly.manage');
    return { ok: true, members: members.map(m => ({ id: m._id, name: profiles.get(m._id) || '-' })) };
  }
  async function configuration(id, event) {
    await authorize(id, 'weekly.manage');
    const p = await period(db, event.periodId);
    if (p.status === 'deleted') reject('DELETED', '该周报已删除，无法继续修改。');
    if (p.supersededBy) reject('SUPERSEDED', '这版周报已被修订，请打开新版设置。');
    return { ok: true, period: { ...periodView(p, id), roster: p.roster } };
  }
  async function audit(tx, actorId, action, subjectId, data = {}) {
    await tx.collection('weeklyAudit').doc(hash('wa_', randomUUID())).set({ data: { teamId: TEAM, actorId, action, subjectId, ...data, createdMs: clock() } });
  }
  async function notice(tx, p, ids, suffix, title, body = p.title) {
    if (!ids.length) return false;
    const messageId = hash('msg_', 'weekly:' + p._id + ':' + suffix);
    // Idempotent notification: retries never reset readBy or re-light an already read message.
    if (await read(tx, 'teamMessages', messageId)) return false;
    await require('./message-event').write(tx, messageId, { teamId: TEAM, kind: 'weekly', recipientKey: ids,
      subjectId: p._id, title, body, createdMs: clock(), state: 'open', readBy: [] });
    await sync.bump(tx, ['messages']);
    return true;
  }
  async function savePeriod(id, e) {
    await authorize(id, 'weekly.manage');
    const title = weeklyTitle(e.startDate);
    const deadlineMs = localTime(e.deadline);
    const publishAtMs = e.status === 'scheduled' ? localTime(e.publishAt) : 0;
    if (!validId(e.id, 'wp') || !Number.isSafeInteger(e.revision) || e.revision < 0 ||
      !Number.isFinite(dateMs(e.startDate)) || !Number.isFinite(dateMs(e.endDate)) || e.endDate < e.startDate || !Number.isFinite(deadlineMs) || !Number.isFinite(dateMs((e.deadline || '').slice(0, 10))) || deadlineMs < dateMs(e.startDate) ||
      !['scheduled', 'cancelled', 'open', 'closed', 'archived'].includes(e.status) || (e.status === 'scheduled' && (!publishAtMs || !Number.isFinite(dateMs(e.publishAt.slice(0, 10))) || publishAtMs <= clock() || publishAtMs >= deadlineMs)) || typeof e.allowLateSubmit !== 'boolean' || typeof e.allowLateEdit !== 'boolean' ||
      (e.repeatWeekly !== undefined && typeof e.repeatWeekly !== 'boolean') ||
      !Array.isArray(e.roster) || !e.roster.length || e.roster.length > 300 || new Set(e.roster.map(r => r.id)).size !== e.roster.length ||
      e.roster.some(r => !validId(r.id, 'user') || typeof r.exempt !== 'string' || r.exempt.length > 80)) reject('INVALID_INPUT', '请检查周期名称、日期、截止时间和应交成员。');
    const active = await roster(id), names = new Map(active.members.map(m => [m.id, m.name]));
    const before = await read(db, 'weeklyPeriods', e.id), activity = before ? await hasActivity(before) : false;
    let result = { ok: true, id: e.id };
    await db.runTransaction(async tx => {
      await authorize(id, 'weekly.manage', tx);
      const previous = await read(tx, 'weeklyPeriods', e.id);
      if (previous && previous.teamId !== TEAM) reject('NOT_FOUND', '周报周期不存在。');
      if (previous && previous.status === 'deleted') reject('DELETED', '该周报已删除，无法继续修改。');
      if (previous && previous.supersededBy) reject('SUPERSEDED', '这版周报已被修订，请打开新版设置。');
      if ((previous ? previous.revision : 0) !== e.revision) reject('CONFLICT', '周期已更新，请重新打开后编辑。');
      const missingMs = e.missingAt === undefined ? previous?.missingAtMs || 0 : localTime(e.missingAt);
      if (!Number.isFinite(missingMs) || missingMs && missingMs <= deadlineMs) reject('INVALID_INPUT', '缺交时间必须晚于晚交时间。');
      if (!previous && !['open', 'scheduled'].includes(e.status)) reject('INVALID_INPUT', '请选择立即发布或定时发布。');
      if (previous && !['scheduled', 'cancelled'].includes(previous.status) && ['scheduled', 'cancelled'].includes(e.status)) reject('INVALID_INPUT', '已发布的周期不能改回定时发布。');
      const oldNames = new Map((previous ? previous.roster : []).map(r => [r.id, r.name]));
      const selected = e.roster.map(r => {
        if (!names.has(r.id) && !oldNames.has(r.id)) reject('INVALID_INPUT', '应交成员已变更，请重新选择。');
        return { id: r.id, name: names.get(r.id) || oldNames.get(r.id), exempt: r.exempt.trim() };
      });
      for (const person of selected.filter(r => !names.has(r.id) && !r.exempt)) {
        const member = await read(tx, 'teamMembers', person.id);
        if (member?.roles?.includes('leader')) person.exempt = '领导免交';
        else if (['scheduled', 'cancelled'].includes(previous?.status)) person.exempt = '成员已离组或停用';
      }
      const schema = e.schema ? form.schema(e.schema) : previous && previous.schema ? form.schema(previous.schema) : null;
      const published = previous && !['scheduled', 'cancelled'].includes(previous.status);
      const schemaChanged = !!previous && JSON.stringify(schema) !== JSON.stringify(previous.schema ? form.schema(previous.schema) : null);
      const revise = !!(published && schemaChanged && (activity || previous.hasActivity));
      if (revise && e.status !== 'open') reject('INVALID_INPUT', '发布修订版时，请将周期状态设为开放中。');
      if (revise && e.confirmRevision !== true) reject('REVISION_REQUIRED', '已有成员填写或上传文件。发布修订版后，旧版停止填写，原草稿、提交和文件保留；成员需按新版重新填写提交。');
      if (revise && (previous.edition || 1) >= 100) reject('VERSION_LIMIT', '本期修订已达100版。');
      const changes = [];
      if (previous) {
        if ((previous.missingAtMs || 0) !== missingMs) changes.push('缺交时间');
        for (const [key, label] of [['startDate', '开始日期'], ['endDate', '结束日期'], ['deadlineMs', '截止时间'], ['allowLateSubmit', '逾期补交规则'], ['allowLateEdit', '逾期修改规则'], ['status', '周期状态']]) {
          const value = key === 'deadlineMs' ? deadlineMs : e[key]; if (previous[key] !== value) changes.push(label);
        }
        const rosterValue = rows => rows.map(r => [r.id, r.exempt]).sort((a, b) => a[0].localeCompare(b[0]));
        if (JSON.stringify(rosterValue(previous.roster)) !== JSON.stringify(rosterValue(selected))) changes.push('应交成员及免交规则');
        if (schemaChanged) changes.push('表单内容及填写规则');
      }
      const p = { _id: e.id, teamId: TEAM, title, startDate: e.startDate, endDate: e.endDate, deadlineMs, status: e.status,
        schema, templateName: typeof e.templateName === 'string' ? e.templateName.slice(0, 60) : previous && previous.templateName || '',
        templateId: validId(e.templateId, 'wt') ? e.templateId : e.templateId === '' ? '' : previous?.templateId || '',
        missingAtMs: missingMs, allowLateSubmit: missingMs ? true : e.allowLateSubmit, allowLateEdit: e.allowLateEdit, roster: selected,
        publishAtMs, repeatWeekly: e.status === 'scheduled' && (e.repeatWeekly ?? (previous?.repeatWeekly === true)),
        publishRetryAt: 0, publishError: '', publishedMs: ['scheduled', 'cancelled'].includes(e.status) ? 0 : previous && previous.publishedMs || clock(),
        edition: previous && previous.edition || 1, rootPeriodId: previous && previous.rootPeriodId || e.id, previousPeriodId: previous && previous.previousPeriodId || '',
        hasActivity: !!(activity || previous && previous.hasActivity), schemaRevision: (previous && previous.schemaRevision || 1) + (schemaChanged ? 1 : 0),
        revision: e.revision + 1, createdMs: previous ? previous.createdMs : clock(), updatedMs: clock(), updatedBy: id };
      if (revise) {
        p._id = hash('wp_', e.id + ':edition:' + e.revision); p.previousPeriodId = e.id; p.edition++; p.revision = 1; p.schemaRevision = 1; p.hasActivity = false; p.createdMs = clock(); p.publishedMs = clock();
        await tx.collection('weeklyPeriods').doc(e.id).update({ data: { status: previous.status === 'archived' ? 'archived' : 'closed', supersededBy: p._id, revision: e.revision + 1, updatedMs: clock(), updatedBy: id } });
        result = { ok: true, id: p._id, revised: true, edition: p.edition, previousId: e.id };
      }
      const newRecipients = selected.filter(r => !r.exempt && !(previous && !['scheduled', 'cancelled'].includes(previous.status) && previous.roster.some(old => old.id === r.id && !old.exempt))).map(r => r.id);
      if (published && changes.length) {
        const recipients = [...new Set([...previous.roster, ...selected].map(r => r.id))].filter(id => names.has(id));
        await notice(tx, p, recipients, 'change:' + p.revision, revise ? '周报已发布修订版' : '周报设置已更新', p.title + '\n变更：' + changes.join('、') + (revise ? '\n请按新版重新填写提交，原内容可在上一版查看。' : ''));
      } else if (e.status === 'open') await notice(tx, p, newRecipients, 'publish:' + p.revision, '周报待提交');
      const { _id, ...data } = p;
      await tx.collection('weeklyPeriods').doc(p._id).set({ data });
      await audit(tx, id, revise ? 'period.revise' : previous ? 'period.update' : e.status === 'scheduled' ? 'period.schedule' : 'period.publish', e.id, { before: previous || null, after: p, changes });
      await sync.bump(tx, ['home', 'weekly']);
    });
    return result;
  }
  async function deletePeriod(id, e) {
    await authorize(id, 'weekly.manage');
    if (e.confirmDelete !== true || !Number.isSafeInteger(e.revision) || e.revision < 0) reject('INVALID_INPUT', '请确认删除并提供当前周报版本。');
    const active = new Set((await roster(id)).members.map(m => m.id));
    await db.runTransaction(async tx => {
      await authorize(id, 'weekly.manage', tx);
      const p = await period(tx, e.periodId);
      if (p.status === 'deleted') return;
      if (p.revision !== e.revision) reject('CONFLICT', '周报已更新，请重新打开后再删除。');
      await tx.collection('weeklyPeriods').doc(p._id).update({ data: { status: 'deleted', deletedFromStatus: p.status, deletedMs: clock(), deletedBy: id, revision: p.revision + 1, updatedMs: clock(), updatedBy: id } });
      if (!['scheduled', 'cancelled'].includes(p.status)) await notice(tx, p, p.roster.map(m => m.id).filter(id => active.has(id)), 'delete', '周报已删除', p.title + (p.edition > 1 || p.supersededBy ? '（第' + (p.edition || 1) + '版）' : '') + '\n该周报已从列表和待办移除，原内容保留。');
      await audit(tx, id, 'period.delete', p._id, { before: p, after: { status: 'deleted' } });
      await sync.bump(tx, ['home', 'weekly']);
    });
    return { ok: true, id: e.periodId };
  }
  async function prepare(id, e) {
    await authorize(id, 'weekly.submit.own');
    const ext = typeof e.name === 'string' ? e.name.split('.').pop().toLowerCase() : '';
    const image = e.kind === 'image';
    if (typeof e.name !== 'string' || !e.name.trim() || e.name.length > 160 || /[\\/\u0000-\u001f]/.test(e.name) || !(image ? ['png', 'jpg', 'jpeg'] : EXTENSIONS).includes(ext) ||
      !Number.isSafeInteger(e.size) || e.size < 1 || e.size > FILE_LIMIT) reject('INVALID_FILE', '支持 Word、PDF 文档，单个文件不超过5MB。');
    const fid = hash('wf_', randomUUID()), path = 'weekly/' + id + '/' + e.periodId + '/' + fid + '.' + ext;
    await db.runTransaction(async tx => {
      await authorize(id, 'weekly.submit.own', tx);
      const p = await period(tx, e.periodId), r = await read(tx, 'weeklyReports', reportId(p._id, id));
      editable(p, id, r);
      checkForm(p, e.formKey);
      const field = p.schema && form.fields(p.schema).find(f => f.id === e.fieldId);
      if (p.schema && (!field || field.type !== (image ? 'text' : 'attachment')) || image && !p.schema) reject('INVALID_FORM', '请选择有效的表单字段。');
      if (field && field.type === 'attachment' && e.size > field.maxSizeMB * 1024 * 1024) reject('FILE_LIMIT', '文件超过该字段的大小限制。');
      if (!p.hasActivity) await tx.collection('weeklyPeriods').doc(p._id).update({ data: { hasActivity: true } });
      await tx.collection('weeklyFiles').doc(fid).set({ data: { teamId: TEAM, ownerId: id, periodId: p._id, name: e.name.trim(), size: e.size, ext,
        fieldId: field ? field.id : '', kind: image ? 'image' : 'attachment',
        path, status: 'uploading', createdMs: clock() } });
    });
    return { ok: true, id: fid, cloudPath: path };
  }
  async function finish(id, e) {
    await authorize(id, 'weekly.submit.own');
    if (!validId(e.fileId, 'wf')) reject('INVALID_INPUT', '附件参数不正确。');
    const f = await read(db, 'weeklyFiles', e.fileId);
    if (!f || f.teamId !== TEAM || f.ownerId !== id || PREFIX + f.path !== e.fileID) reject('FORBIDDEN', '无法使用这份附件。');
    const p = await period(db, f.periodId), r = await read(db, 'weeklyReports', reportId(p._id, id));
    editable(p, id, r);
    if (f.status === 'ready') return { ok: true, file: fileView(f) };
    if (clock() - f.createdMs > 24 * 3600000 && f.status !== 'ready') reject('EXPIRED', '上传已过期，请重新选择文件。');
    const bytes = await storage.read(PREFIX + f.path);
    if (!Buffer.isBuffer(bytes) || bytes.length !== f.size || bytes.length > FILE_LIMIT || !signature(bytes, f.ext)) reject('INVALID_FILE', '文件内容或大小不匹配，请重新选择文件。');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const frozenFileID = await storage.freeze(bytes, f.ext);
    await db.runTransaction(async tx => {
      await authorize(id, 'weekly.submit.own', tx);
      const currentP = await period(tx, f.periodId), currentR = await read(tx, 'weeklyReports', reportId(f.periodId, id));
      editable(currentP, id, currentR);
      const current = await read(tx, 'weeklyFiles', e.fileId);
      if (!current || current.ownerId !== id || PREFIX + current.path !== e.fileID || (current.sha256 && current.sha256 !== sha256)) reject('CONFLICT', '附件已变更，请重新上传。');
      if (current.status === 'ready') return;
      await tx.collection('weeklyFiles').doc(e.fileId).update({ data: { status: 'ready', fileID: frozenFileID, sha256, readyMs: clock() } });
    });
    // The stable server copy is recorded first; staging cleanup must never invalidate a successful upload.
    if (typeof cloud.deleteFile === 'function') {
      try { await cloud.deleteFile({ fileList: [PREFIX + f.path] }); } catch (_) { /* Private staging can be removed manually later. */ }
    }
    return { ok: true, file: fileView({ ...f, id: e.fileId }) };
  }
  // The report transaction retires file handles first. No later save can claim
  // a retired handle, and an inherited image always has its own ready handle.
  async function cleanReplacedFiles(ownerId, periodId) {
    try {
      const filter = { teamId: TEAM, ownerId, periodId, status: 'retired' };
      const retired = await all('weeklyFiles', filter, { _id: true, fileID: true });
      for (let i = 0; i < retired.length; i += 20) {
        const batch = retired.slice(i, i + 20);
        const ids = [...new Set(batch.map(f => f.fileID).filter(Boolean))];
        const shared = new Set(ids.length ? (await all('weeklyFiles', {
          teamId: TEAM, fileID: db.command.in(ids), status: 'ready'
        }, { fileID: true })).map(f => f.fileID) : []);
        const unused = ids.filter(key => !shared.has(key) && key.startsWith(PREFIX + 'weekly-files/'));
        if (unused.length) {
          const result = await cloud.deleteFile({ fileList: unused });
          for (const file of result.fileList || []) if (file.status === 0) shared.add(file.fileID);
        }
        const done = batch.filter(f => shared.has(f.fileID)).map(f => f._id);
        if (done.length) await db.collection('weeklyFiles').where({ ...filter, _id: db.command.in(done) }).remove();
      }
    } catch (error) {
      // Never roll back a successful submission for an external storage failure.
      // The next submission (including an idempotent retry) resumes cleanup.
      console.warn('weekly file cleanup pending', error.code || error.name);
    }
  }
  async function saveDraft(id, e, submit = false) {
    await authorize(id, 'weekly.submit.own');
    if (!validId(e.periodId, 'wp') || !Number.isSafeInteger(e.revision) || e.revision < 0) reject('INVALID_INPUT', '周报版本不正确。');
    // Old backups may contain immutable snapshots from before single-slot storage.
    const legacy = submit && e.revision > 0 ? await all('weeklyVersions', {
      teamId: TEAM, reportId: reportId(e.periodId, id), periodId: e.periodId, ownerId: id
    }, { _id: true, files: true }) : [];
    await db.runTransaction(async tx => {
      await authorize(id, 'weekly.submit.own', tx);
      const p = await period(tx, e.periodId), rid = reportId(p._id, id), r = await read(tx, 'weeklyReports', rid);
      // A retried submit after a lost response succeeds without producing another version.
      if (submit && validId(e.requestId, 'ws') && r && r.lastSubmitRequest === e.requestId) return;
      if (!submit && validId(e.requestId, 'wd') && r && r.lastDraftRequest === e.requestId) return;
      editable(p, id, r);
      checkForm(p, e.formKey);
      if ((r ? r.revision : 0) !== e.revision) reject('CONFLICT', '周报已在其他位置更新，请重新打开。');
      if (submit && !validId(e.requestId, 'ws')) reject('INVALID_INPUT', '提交参数不正确。');
      if (!submit && !validId(e.requestId, 'wd')) reject('INVALID_INPUT', '自动保存参数不正确。');
      const content = p.schema ? form.answers(p.schema, e.answers || {}, submit, e.selectedFields) : null;
      const fileIds = content ? content.fileIds : e.fileIds;
      if (!Array.isArray(fileIds) || fileIds.length > (content ? 50 : COUNT_LIMIT) || fileIds.some(f => !validId(f, 'wf')) || new Set(fileIds).size !== fileIds.length || (!content && submit && !fileIds.length)) reject('INVALID_INPUT', submit ? '请上传周报文件后提交。' : '最多上传5个文件。');
      const files = [];
      let carried;
      for (const fileId of fileIds) {
        let f = await read(tx, 'weeklyFiles', fileId);
        if (!f && content?.imageFields[fileId] && validId(e.sourcePeriodId, 'wp')) {
          if (!carried) {
            const prior = await period(tx, e.sourcePeriodId);
            carried = memory.build(p, prior, await read(tx, 'weeklyReports', reportId(prior._id, id)), id);
          }
          const image = carried?.images.get(fileId);
          if (!image || image.fieldId !== content.imageFields[fileId]) reject('FORBIDDEN', '无法沿用这张图片，请重新打开周报。');
          f = { teamId: TEAM, ownerId: id, periodId: p._id, fieldId: image.fieldId, kind: 'image',
            name: image.name, ext: image.ext, size: image.size, sha256: image.sha256, fileID: image.fileID,
            status: 'ready', createdMs: clock(), readyMs: clock() };
          await tx.collection('weeklyFiles').doc(fileId).set({ data: f });
        }
        if (!f || f.teamId !== TEAM || f.ownerId !== id || f.periodId !== p._id || f.status !== 'ready') reject('FORBIDDEN', '附件尚未完成上传或不属于本次周报。');
        if (content) {
          const field = form.fields(p.schema).find(field => field.type === 'text' ? content.imageFields[fileId] === field.id : field.type === 'attachment' && (content.values[field.id] || []).includes(fileId));
          if (!field || f.fieldId !== field.id || (field.type === 'text' ? !['png', 'jpg', 'jpeg'].includes(f.ext) : !EXTENSIONS.includes(f.ext) || f.size > field.maxSizeMB * 1024 * 1024)) reject('FORBIDDEN', '附件不属于该字段或超过字段限制。');
        }
        files.push({ id: fileId, name: f.name, ext: f.ext, size: f.size, fileID: f.fileID, sha256: f.sha256 });
      }
      if (files.reduce((n, f) => n + f.size, 0) > TOTAL_LIMIT) reject('FILE_LIMIT', '每份周报附件合计不超过10MB。');
      const now = clock(), version = (r && r.version || 0) + (submit ? 1 : 0);
      const previousSelection = r && r.selectedFields || (p.schema ? form.fields(p.schema).filter(f => !f.required && !f.root && Object.prototype.hasOwnProperty.call(r && r.answers || {}, f.id)).map(f => f.id) : []);
      const changed = !!r && (JSON.stringify(files.map(f => f.id)) !== JSON.stringify(r.files.map(f => f.id)) || content && (JSON.stringify(content.values) !== JSON.stringify(r.answers || {}) || JSON.stringify(content.selectedFields) !== JSON.stringify(previousSelection)));
      const retained = new Set(fileIds);
      if (!submit) for (const f of r?.files || []) retained.add(f.id);
      // Keep removed draft references available for undo until the next submission.
      const discarded = new Set([...(r?.discardedFileIds || []), ...(r?.draftFiles || []).map(f => f.id), ...(r?.files || []).map(f => f.id)]);
      for (const snapshot of legacy) {
        for (const file of snapshot.files || []) discarded.add(file.id);
        await tx.collection('weeklyVersions').doc(snapshot._id).remove();
      }
      for (const key of retained) discarded.delete(key);
      const keepDraft = !submit && (r?.status !== 'submitted' || changed);
      const data = { teamId: TEAM, periodId: p._id, ownerId: id, status: submit ? 'submitted' : r?.status || 'draft',
        revision: e.revision + 1, version,
        files: submit ? files : r?.files || [],
        answers: submit ? content?.values || {} : r?.answers || {},
        selectedFields: submit ? content?.selectedFields || [] : r?.selectedFields || null,
        ...(keepDraft ? { draftFiles: files, draftAnswers: content?.values || {}, draftSelectedFields: content?.selectedFields || [],
          inheritedFields: content && Array.isArray(e.inheritedFields)
            ? Object.keys(content.values).filter(key => content.values[key]?.ops && e.inheritedFields.includes(key)) : [] } : {}),
        ...(!submit && discarded.size ? { discardedFileIds: [...discarded] } : {}),
        hasChanges: !submit && !!(r && r.status === 'submitted') && changed,
        submittedMs: submit ? now : r && r.submittedMs || 0, firstSubmittedMs: r?.firstSubmittedMs || r?.submittedMs || (submit ? now : 0),
        late: submit ? (p.missingAtMs ? (r?.firstSubmittedMs || r?.submittedMs || now) >= p.deadlineMs : now > p.deadlineMs) : r?.late || false, createdMs: r ? r.createdMs : now, updatedMs: now,
        lastSubmitRequest: submit ? e.requestId : r?.lastSubmitRequest || '',
        ...(!submit ? { lastDraftRequest: e.requestId } : {}) };
      if (submit) {
        for (const key of discarded) {
          const previous = await read(tx, 'weeklyFiles', key);
          if (previous?.teamId === TEAM && previous.ownerId === id && previous.periodId === p._id && previous.status === 'ready') {
            await tx.collection('weeklyFiles').doc(key).update({ data: { status: 'retired' } });
          }
        }
        await audit(tx, id, 'report.submit', rid, { version });
      }
      await tx.collection('weeklyReports').doc(rid).set({ data });
      if (!p.hasActivity) await tx.collection('weeklyPeriods').doc(p._id).update({ data: { hasActivity: true } });
      await sync.bump(tx, ['home', 'weekly']);
    });
    if (submit) await cleanReplacedFiles(id, e.periodId);
    return get(id, { periodId: e.periodId });
  }
  async function team(id, e, permission = 'weekly.read.team') {
    const actor = await authorize(id, permission);
    const p = await period(db, e.periodId), reports = await all('weeklyReports', { teamId: TEAM, periodId: p._id },
      { ownerId: true, status: true, files: true, submittedMs: true, firstSubmittedMs: true, version: true, late: true });
    if (unpublished(p) && !access.allowed(actor, 'weekly.manage')) reject('NOT_FOUND', '周报周期尚未发布。');
    const map = new Map(reports.map(r => [r.ownerId, r]));
    const now = clock();
    const rows = p.roster.map(person => {
      const r = map.get(person.id);
      const bucket = timing(p, person, r, now);
      return { id: person.id, name: person.name, exemption: person.exempt, status: person.exempt ? 'exempt' : r ? r.status : 'unsubmitted',
        timing: bucket, timingLabel: p.missingAtMs ? timingLabel(bucket, r?.status === 'submitted') : '',
        submittedMs: r && r.submittedMs || 0, firstSubmittedMs: r && r.firstSubmittedMs || 0, late: r && r.late === true, version: r && r.version || 0,
        files: r && r.status === 'submitted' ? r.files.map(fileView) : [] };
    });
    await authorize(id, permission);
    return { ok: true, period: periodView(p, id, undefined, now), rows, total: rows.filter(r => r.status !== 'exempt').length,
      counts: Object.fromEntries(['onTime', 'late', 'missing'].map(key => [key, rows.filter(r => r.timing === key).length])),
      submitted: rows.filter(r => r.status === 'submitted').length };
  }
  async function remind(id, e) {
    const stats = await team(id, e, 'weekly.remind');
    const ids = stats.rows.filter(r => r.status === 'draft' || r.status === 'unsubmitted').map(r => r.id);
    const outcome = await db.runTransaction(async tx => {
      await authorize(id, 'weekly.remind', tx);
      const p = await period(tx, e.periodId);
      if (p.revision !== stats.period.revision) reject('CONFLICT', '周期已更新，请重试。');
      const now = clock();
      const phase = weeklyPhase(p, now);
      const makeup = phase === 'expired' && !!p.missingAtMs;
      if (phase !== 'open' && phase !== 'late' && !makeup && !(phase === 'expired' && p.allowLateSubmit))
        reject('CLOSED', '当前不在可提交时段，无法催交。');
      const day = new Date(now + 8 * 3600000).toISOString().slice(0, 10);
      const recipients = [];
      for (let i = 0; i < ids.length; i += 12) {
        const batch = await Promise.all(ids.slice(i, i + 12).map(async uid => {
          const [member, report] = await Promise.all([read(tx, 'teamMembers', uid), read(tx, 'weeklyReports', reportId(p._id, uid))]);
          return access.allowed(member, 'weekly.submit.own') && !member.roles?.includes('leader') && report?.status !== 'submitted' ? uid : null;
        }));
        recipients.push(...batch.filter(Boolean));
      }
      if (!recipients.length) return { ok: true, count: 0 };
      if (!await notice(tx, p, recipients, 'remind:' + day, makeup ? '周报补交提醒' : '周报提交提醒')) return { ok: true, count: 0, duplicate: true };
      await audit(tx, id, 'period.remind', p._id, { recipientIds: recipients });
      return { ok: true, count: recipients.length };
    });
    return outcome.result || outcome;
  }
  async function authorizedFile(id, e) {
    if (!validId(e.fileId, 'wf')) reject('INVALID_INPUT', '附件参数不正确。');
    const f = await read(db, 'weeklyFiles', e.fileId);
    if (!f || f.teamId !== TEAM || f.status !== 'ready') reject('NOT_FOUND', '附件不存在。');
    const permission = id === f.ownerId ? 'weekly.read.own' : 'weekly.read.team';
    await authorize(id, permission);
    const r = await read(db, 'weeklyReports', reportId(f.periodId, f.ownerId));
    const visible = r && (id === f.ownerId ? (r.draftFiles || []).concat(r.files || []) : r.files || []).some(v => v.id === e.fileId);
    if (!visible) reject('FORBIDDEN', '无法访问这份附件。');
    return { f, permission };
  }
  async function download(id, e) {
    const { f, permission } = await authorizedFile(id, e);
    const result = await cloud.getTempFileURL({ fileList: [f.fileID] });
    const value = (result.fileList || []).find(v => v.fileID === f.fileID && v.status === 0 && /^https:\/\//.test(v.tempFileURL));
    await authorize(id, permission);
    if (!value) reject('DOWNLOAD_FAILED', '附件暂时无法下载。');
    return { ok: true, url: value.tempFileURL, file: fileView(f) };
  }
  async function imageURL(id, e) {
    await authorize(id, 'weekly.submit.own');
    if (!validId(e.fileId, 'wf')) reject('INVALID_INPUT', '图片参数不正确。');
    const f = await read(db, 'weeklyFiles', e.fileId);
    if (!f || f.teamId !== TEAM || f.ownerId !== id || f.status !== 'ready' || f.kind !== 'image') reject('FORBIDDEN', '无法访问这张图片。');
    const p = await period(db, f.periodId); editable(p, id, await read(db, 'weeklyReports', reportId(p._id, id)));
    const result = await cloud.getTempFileURL({ fileList: [f.fileID] });
    const link = (result.fileList || []).find(f => f.status === 0 && /^https:\/\//.test(f.tempFileURL));
    await authorize(id, 'weekly.submit.own');
    if (!link) reject('DOWNLOAD_FAILED', '图片暂时无法加载。');
    return { ok: true, url: link.tempFileURL };
  }
  async function downloadChunk(id, e) {
    const { f, permission } = await authorizedFile(id, e);
    if (!Number.isSafeInteger(e.offset) || e.offset < 0 || e.offset >= f.size) reject('INVALID_INPUT', '文件分页参数不正确。');
    const length = Math.min(256 * 1024, f.size - e.offset);
    const bytes = await storage.slice(f.fileID, e.offset, length, f.size);
    await authorize(id, permission);
    return { ok: true, data: bytes.toString('base64'), total: f.size, nextOffset: e.offset + length, complete: e.offset + length === f.size };
  }
  async function exportStats(id, e) {
    const result = await team(id, e, 'weekly.export');
    const labels = { submitted: '已提交', draft: '草稿', unsubmitted: '未提交', exempt: '免交' };
    const lines = [['姓名', '状态', '最后提交时间（北京时间）', '逾期', '免交原因', '已提交文件', '首次提交时间（北京时间）']];
    for (const r of result.rows) lines.push([r.name, r.timingLabel || labels[r.status], r.submittedMs ? new Date(r.submittedMs + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ') : '',
      ['late', 'missing'].includes(r.timing) && r.status === 'submitted' ? '是' : '', r.exemption, r.files.map(f => f.name).join('；'),
      r.firstSubmittedMs ? new Date(r.firstSubmittedMs + 28800000).toISOString().slice(0, 16).replace('T', ' ') : '']);
    return { ok: true, name: '周报提交统计-' + result.period.startDate + '.csv', csv: '\uFEFF' + lines.map(row => row.map(csvCell).join(',')).join('\r\n') };
  }
  const actions = { list, get, roster, configuration, savePeriod, deletePeriod, prepareUpload: prepare, finishUpload: finish, saveDraft,
    submit: (id, e) => saveDraft(id, e, true), team, remind, download, downloadChunk, exportStats, templates, saveTemplate, imageURL, getVersion };
  return { dispatch: async (id, e) => {
    if (!Object.prototype.hasOwnProperty.call(actions, e.action)) reject('INVALID_ACTION', '不支持的周报操作。');
    await authorize(id);
    return actions[e.action](id, e);
  } };
};
