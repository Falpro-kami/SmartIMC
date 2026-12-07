const weeklyTitle = require('./weekly-title');
const k = require('./knowledge-data');
const { timing, timingLabel } = require('./weekly-timing');

const roles = actor => actor.roles || [];
const is = (actor, ...allowed) => allowed.some(role => roles(actor).includes(role));
const weeklyTeam = actor => is(actor, 'leader', 'weekly_admin', 'super_admin');
const shareManager = actor => actor._id === 'user_1db996e0b87233a509a73b4bd6434874' && is(actor, 'academic_admin');
const moduleUrl = (name, query = '') => `/pages/module/index?id=${name}${query}`;
const stateLabels = { submitted: '已提交', draft: '草稿', unsubmitted: '未提交', exempt: '免交', pending: '待审批', approved: '已通过',
  rejected: '未通过', cancelled: '已取消', cancel_pending: '取消待审批', cancel_rejected: '取消未通过', withdrawn: '已撤回' };
const financeStages = ['等待核验', '已核验', '已制单', '已签字', '已提交财务处', '已到账'];
const financeStage = row => financeStages.includes(row.status) ? row.status : financeStages[row.stage] || financeStages[0];
const teamFinance = actor => is(actor, 'finance_admin', 'leader');
const financeDesk = actor => is(actor, 'finance_admin');
const messageKeys = actor => [actor._id, ...(is(actor, 'super_admin') ? ['role:super_admin'] : []),
  ...(is(actor, 'academic_admin') ? ['role:academic_admin'] : []),
  ...(shareManager(actor) ? ['role:sharing_reviewer'] : []), ...(financeDesk(actor) ? ['role:finance_admin'] : [])];
const date = value => typeof value === 'string' && /^20\d{2}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) ? value : '';
const dateMs = value => Date.parse(value + 'T00:00:00+08:00');
const dateLabel = ms => ms > 0 ? k.beijing(ms).slice(0, 16).replace('T', ' ') : '';
const within = (value, q) => (!q.from || value >= q.from) && (!q.to || value <= q.to);
const publishedWeekly = row => row?.teamId === k.TEAM && ['open', 'closed', 'archived'].includes(row.status);
const ref = (kind, id, title, url, data, extra = {}) => ({ kind, id, title, url, text: typeof data === 'string' ? data : JSON.stringify(data), ...extra });

function select(rows, query, view, count = 8) {
  const phrase = k.clean(query, 100).toLowerCase();
  if (!phrase) return rows.slice(0, count);
  const tokens = k.terms(phrase);
  if (!tokens.length) return [];
  return rows.map(row => {
    const text = view(row).toLowerCase();
    return { row, score: (text.includes(phrase) ? 25 : 0) + tokens.filter(token => text.includes(token)).length };
  }).filter(hit => hit.score).sort((a, b) => b.score - a.score).slice(0, count).map(hit => hit.row);
}

function answers(schema, values) {
  const fields = new Map();
  function visit(node) {
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (!node || typeof node !== 'object') return;
    if (node.id && (node.label || node.title)) fields.set(node.id, { ...node, label: node.label || node.title });
    for (const key of ['sections', 'fields', 'children']) visit(node[key]);
  }
  visit(schema);
  return Object.entries(values || {}).flatMap(([id, value]) => {
    const field = fields.get(id);
    if (!field || field.type === 'attachment') return [];
    const text = value?.ops ? value.ops.map(op => typeof op.insert === 'string' ? op.insert : '').join('') : Array.isArray(value) ? value.join('、') : String(value ?? '');
    return text.trim() ? [`${field.label}：${k.clean(text, 650)}`] : [];
  }).join('\n');
}

module.exports = function business(db) {
  const get = (table, id) => k.read(db, table, id);
  const read = async (table, filter, order, limit = 50) => {
    let query = db.collection(table).where(filter);
    if (order) query = query.orderBy(order, 'desc');
    return (await query.limit(limit).get()).data;
  };
  const team = { teamId: k.TEAM };

  async function equipment(_, q) {
    const rows = await k.all(db, 'equipment', {}, Infinity);
    const field = row => [row.name, row.equipmentNumber, row.inventoryNumber, row.model, row.location, row.status, row.notes].join(' ');
    const matches = select(rows, q.query, field, rows.length);
    const results = matches.map(row => ref('equipment', row._id, row.name || '设备记录', `/pages/equipment/detail?id=${row._id}`,
      { 设备编号: row.equipmentNumber, 型号: row.model, 位置: row.location, 台账状态: row.status, 保管人: row.custodian,
        使用人: row.user, 登记日期: row.registeredDate, 核查日期: row.checkedDate, 备注: k.clean(row.notes, 400) }));
    const counts = new Map();
    for (const row of matches) {
      const status = k.clean(row.status, 80) || '未填写';
      counts.set(status, (counts.get(status) || 0) + 1);
    }
    results.unshift(ref('equipmentList', 'all', '设备清单', '/pages/equipment/index', { 匹配台账记录: matches.length,
      台账总数: rows.length, 按状态汇总: Object.fromEntries(counts) }, { updatedMs: Date.now() }));
    return results;
  }

  async function weekly(actor, q) {
    const rows = await read('weeklyPeriods', { ...team, status: db.command.in(['open', 'closed', 'archived']) }, 'startDate', 60);
    const today = k.beijing().slice(0, 10);
    const periods = rows.map(row => ({ ...row, title: weeklyTitle(row.startDate, row.title) })).filter(row => (!q.from || row.endDate >= q.from) && (!q.to || row.startDate <= q.to));
    const available = !q.from && !q.to && !q.query ? [...periods.filter(row => row.startDate <= today && row.endDate >= today), ...periods] : periods;
    const picked = select([...new Map(available.map(row => [row._id, row])).values()], q.includeText ? '' : q.query, row => `${row.title} ${row.startDate} ${row.endDate}`, q.includeText ? 3 : 4);
    const results = [];
    for (const period of picked) {
      const hasTeam = q.scope === 'team' && weeklyTeam(actor);
      const roster = hasTeam ? period.roster : period.roster.filter(row => row.id === actor._id);
      const reports = new Map((await k.all(db, 'weeklyReports', { ...team, periodId: period._id, ...(!hasTeam ? { ownerId: actor._id } : {}) }))
        .map(row => [row.ownerId, row]));
      const now = Date.now();
      const statuses = roster.map(person => ({ person, report: reports.get(person.id), timing: timing(period, person, reports.get(person.id), now),
        state: person.exempt ? 'exempt' : reports.get(person.id)?.status || 'unsubmitted' }));
      const names = state => statuses.filter(item => state.includes(item.state)).map(item => item.person.name);
      const link = moduleUrl('weekly', `&period=${period._id}${hasTeam ? '&view=team' : ''}`);
      const data = { 周期: `${period.startDate} 至 ${period.endDate}`, 截止: dateLabel(period.deadlineMs),
        ...(period.missingAtMs ? { 晚交起算: dateLabel(period.deadlineMs), 缺交起算: dateLabel(period.missingAtMs) } : {}),
        ...(hasTeam ? { 应交: statuses.filter(row => row.state !== 'exempt').length, 已交人数: names(['submitted']).length,
          已交: names(['submitted']), 未提交: names(['unsubmitted', 'draft']), 其中草稿: names(['draft']), 免交: names(['exempt']) } :
          { 本人状态: statuses.length ? (period.missingAtMs && timingLabel(statuses[0].timing, statuses[0].state === 'submitted')) || stateLabels[statuses[0].state] : '不在本期应交名单', ...(q.scope === 'team' ? { 范围: '当前账号仅可查看本人周报' } : {}) }) };
      if (hasTeam && period.missingAtMs) {
        for (const [key, label] of [['onTime', '按时提交'], ['late', '晚交'], ['missing', '缺交']]) {
          data[label] = statuses.filter(item => item.timing === key).map(item => item.person.name);
          data[label + '人数'] = data[label].length;
        }
        data.缺交后已补交 = statuses.filter(item => item.timing === 'missing' && item.state === 'submitted').map(item => item.person.name);
      }
      results.push(ref('weekly', period._id, period.title, link, data, { scope: hasTeam ? 'team' : 'mine', updatedMs: Date.now() }));
      if (q.includeText) for (const { person, report, text } of select(statuses.filter(item => item.state === 'submitted')
        .map(item => ({ ...item, text: answers(period.schema, item.report.answers).slice(0, 1800) })), q.query, item => `${item.person.name} ${item.text}`, 20)) {
        if (text) results.push(ref('weeklyReport', report._id, `${person.name} · ${period.title}`,
          moduleUrl('weekly', `&period=${period._id}${hasTeam ? `&owner=${person.id}` : ''}`), text,
          { scope: hasTeam ? 'team' : 'mine', revision: report.version, updatedMs: report.submittedMs }));
      }
    }
    return results;
  }

  function canShareSchedule(row, actor) {
    if (row.kind === 'free') return false;
    const now = new Date(k.beijing());
    const monday = dateMs(k.beijing().slice(0, 10)) - (now.getUTCDay() + 6) % 7 * k.DAY;
    return is(actor, 'leader') || shareManager(actor) || (row.assigneeIds || [row.assigneeId]).includes(actor._id) || [monday, monday + k.DAY * 7].includes(row.startMs);
  }

  async function sharing(actor, q) {
    const visibleTypes = db.command.or([{ ...team, kind: db.command.neq('free') }, { ...team, 'submission.state': db.command.exists(true) }]);
    const rows = (await read('sharingTasks', visibleTypes, 'weekStart', 90))
      .filter(row => !row.archived || row.kind !== 'free' && is(actor, 'leader'));
    const visible = rows.flatMap(row => {
      const schedule = canShareSchedule(row, actor);
      const approved = row.submission?.state === 'approved';
      const readable = !row.archived && !!row.submission && (approved || row.submission.ownerId === actor._id || is(actor, 'academic_admin'));
      if (!schedule && !readable || q.scope === 'mine' && !(row.kind === 'free' ? row.authorId === actor._id : (row.assigneeIds || [row.assigneeId]).includes(actor._id))) return [];
      if (q.from || q.to) {
        const availableDate = schedule ? row.weekStart : approved && row.submission.reviewedMs ? k.beijing(row.submission.reviewedMs).slice(0, 10) : '';
        if (!availableDate || !within(availableDate, q)) return [];
      }
      return [{ row, data: { ...(schedule ? { 值班周: row.weekStart, 负责人: (row.assigneeNames || [row.assigneeName]).join('、') } : {}),
        ...(schedule && is(actor, 'leader') ? { 投稿状态:row.submission ? stateLabels[row.submission.state] : '未投稿', 已归档:!!row.archived } : {}),
        ...(readable && row.submission ? { 分享主题: row.submission.title, 简介: k.clean(row.submission.note, 900),
          附件: (row.submission.files || []).map(file => file.name), 状态: stateLabels[row.submission.state] } : {}) } }];
    });
    return select(visible, q.query, item => Object.values(item.data).join(' '), 8).map(({ row, data }) => ref('sharing', row._id,
      data.分享主题 || '每周分享值班', moduleUrl('weekly-sharing', `&task=${row._id}`), data,
      { revision: row.revision, schedule: !!data.值班周, content: !!data.分享主题, ...(data.投稿状态 ? {scope:'team'} : {}) }));
  }

  async function challenge(actor, q) {
    const rows = (await read('challengeEvents', { ...team, status: 'published' }, 'startMs')).filter(row =>
      (!q.from || row.endMs >= dateMs(q.from)) && (!q.to || row.startMs < dateMs(q.to) + k.DAY));
    const results = [];
    for (const row of select(rows, q.query, item => `${item.name} ${item.intro?.name || ''}`, 7)) {
      const now = Date.now();
      const claim = 'cc_' + k.hash(`${row._id}:member:${actor._id}`);
      const membership = await get('challengeClaims', claim);
      const group = membership?.groupId ? await get('challengeTeams', membership.groupId) : null;
      const own = group?.teamId === k.TEAM && group.eventId === row._id && group.participantIds?.includes(actor._id) ? group : null;
      const data = { 赛事: row.name, 开始: dateLabel(row.startMs), 截止: dateLabel(row.endMs),
        阶段: now >= row.endMs ? '已截止' : now < row.startMs ? '未开始' : '进行中', 赛事介绍: row.intro?.name,
        报名组数: row.groupCount || 0, 已交作品组数: row.workCount || 0,
        ...(now >= row.endMs && row.results ? { 已公开成绩: (row.results.entries || []).slice(0, 30).map(entry => ({ 组名: entry.groupName, 排名: entry.rank, 分数: entry.score })) } : {}) };
      results.push(ref('challenge', row._id, row.name, moduleUrl('ai-challenge', `&event=${row._id}`), data, { revision: row.revision }));
      if (q.scope === 'team' && is(actor, 'leader')) {
        const teams = await read('challengeTeams', {...team, eventId:row._id}, 'createdMs', 50);
        for (const group of teams) results.push(ref('challengeTeamProgress', group._id, row.name + ' · ' + group.name,
          moduleUrl('ai-challenge', '&event=' + row._id),
          { 队伍:group.name, 组长:group.leaderName, 成员:group.memberNames, 报名:stateLabels[group.registrationState || 'pending'], 已交作品:!!group.work },
          {scope:'team', revision:group.revision}));
      }
      if (own) results.push(ref('challengeOwn', own._id, `${row.name} · 我的队伍`, moduleUrl('ai-challenge', `&event=${row._id}`),
        { 队伍: own.name, 组长: own.leaderName, 成员: own.memberNames, 已提交作品: !!own.work, 提交时间: dateLabel(own.work?.uploadedMs) }));
    }
    return results;
  }

  async function announcements(_, q) {
    const rows = (await read('teamAnnouncements', { ...team, status: 'published' }, 'publishedMs', 100))
      .filter(row => within(k.beijing(row.publishedMs).slice(0, 10), q));
    return select(rows, q.query, row => `${row.title} ${row.body}`, 8).map(row => ref('announcement', row._id, row.title,
      moduleUrl('announcements', `&announcement=${row._id}`), k.clean(row.body, 1400), { revision: row.revision, updatedMs: row.publishedMs }));
  }

  async function leave(actor, q) {
    const review = q.scope === 'team' && is(actor, 'leader');
    const rows = (await read('leaveRequests', { ...team, ...(review ? { reviewerId: actor._id } : { ownerId: actor._id }) }, 'createdMs'))
      .filter(row => (!q.pendingOnly || ['pending', 'cancel_pending'].includes(row.status)) &&
        (!q.from || row.endMs >= dateMs(q.from)) && (!q.to || row.startMs < dateMs(q.to) + k.DAY));
    const personal = select(rows, q.query, row => [row.ownerName, row.leaveType, stateLabels[row.status]].join(' '), 12).map(row => ref('leave', row._id,
      review ? `${row.ownerName}的请假` : '我的请假', `/pages/leave/index?id=${row._id}`,
      { 类型: row.leaveType, 状态: stateLabels[row.status], 开始: dateLabel(row.startMs), 结束: dateLabel(row.allDay ? row.endMs - 1 : row.endMs),
        全天: row.allDay, ...(review ? { 申请人: row.ownerName } : { 审批人: row.reviewerName }) }, { scope: review ? 'team' : 'mine' }));
    if (!review || q.pendingOnly) return personal;
    const approved = await read('leaveRequests', {...team, status:db.command.in(['approved','cancel_pending','cancel_rejected'])}, 'startMs');
    const visible = approved.filter(row => row.reviewerId !== actor._id &&
      (!q.from || row.endMs > dateMs(q.from)) && (!q.to || row.startMs < dateMs(q.to) + k.DAY));
    return personal.concat(select(visible,q.query,row => [row.ownerName,dateLabel(row.startMs)].join(' '),12)
      .map(row => ref('leaveSchedule',row._id,row.ownerName + ' · 已准假','/pages/leave/index?scope=schedule',
        {成员:row.ownerName,开始:dateLabel(row.startMs),结束:dateLabel(row.allDay ? row.endMs-1 : row.endMs)}, {scope:'team',revision:row.revision})));
  }

  function financeView(row, scope = 'mine') {
    const amount = typeof row.amount === 'number' ? row.amount : Number.isSafeInteger(row.cents) ? row.cents / 100 : undefined;
    return { 类别: row.category, 编号: row.number, 金额元: amount, 进度: financeStage(row), 创建时间: dateLabel(row.createdMs),
      ...(scope === 'team' ? { 申请人: row.ownerName, 查询范围: '团队' } : { 查询范围: '本人' }) };
  }

  async function finance(actor, q, forReview = false) {
    const scope = q.scope === 'team' && teamFinance(actor) ? 'team' : 'mine';
    const createdMs = [q.from && db.command.gte(dateMs(q.from)), q.to && db.command.lt(dateMs(q.to) + k.DAY)].filter(Boolean);
    const filter = { ...team, ...(scope === 'mine' ? { ownerId: actor._id } : {}),
      ...(createdMs.length ? { createdMs: db.command.and(createdMs) } : {}) };
    const cmd = db.command;
    const criteria = forReview ? cmd.and([filter, cmd.or([
      { status: financeStages[0] }, { status: cmd.exists(false), stage: 0, reviewState: 'review' }
    ])]) : filter;
    const rows = (await read('financeClaims', criteria, 'createdMs', forReview ? 20 : 90))
      .filter(row => !q.pendingOnly || financeStage(row) !== '已到账');
    if (scope === 'team') {
      const missingNames = [...new Set(rows.filter(row => !row.ownerName).map(row => row.ownerId).filter(Boolean))];
      if (missingNames.length) {
        const names = new Map((await read('userProfiles', { _id: db.command.in(missingNames) }, null, missingNames.length))
          .map(row => [row._id, row.name]));
        for (const row of rows) if (!row.ownerName) row.ownerName = names.get(row.ownerId);
      }
    }
    return select(rows, q.query, row => [row.category, row.number, financeStage(row), scope === 'team' ? row.ownerName : ''].join(' '), 10)
      .map(row => ref('finance', row._id, (scope === 'team' ? row.ownerName || '团队报销' : '我的报销') + ' · ' + (row.category || '报销记录'),
        moduleUrl('finance', '&claim=' + row._id), financeView(row, scope), { scope }));
  }

  async function financeDetail(actor, id) {
    const row = typeof id === 'string' && /^fc_[a-f0-9]{32}$/.test(id) ? await get('financeClaims', id) : null;
    if (row?.teamId !== k.TEAM || row.ownerId !== actor._id) k.reject('NOT_FOUND', '报销记录不存在或当前账号无权查看。');
    return Object.entries(financeView(row)).filter(([, value]) => value !== undefined && value !== '')
      .map(([label, value]) => ({ label, value: String(value) }));
  }

  async function approvals(actor, q) {
    const rows = is(actor, 'leader') ? await leave(actor, { ...q, scope: 'team', pendingOnly: true, query: '' }) : [];
    if (is(actor, 'super_admin')) {
      const pending = await read('teamMembers', { ...team, status: 'pending' }, null, 50);
      const ids = pending.map(row => row._id);
      const profiles = ids.length ? await read('userProfiles', { _id: db.command.in(ids) }, null, 50) : [];
      rows.push(ref('approval', 'member', '待审批的入组申请', '/pages/approvals/index', { 待审批: pending.length, 申请人: profiles.map(profile => profile.name) }));
    }
    if (is(actor, 'academic_admin')) {
      const pending = await read('sharingTasks', { ...team, reviewState: 'pending' }, 'weekStart', 30);
      for (const row of pending) {
        if (row.archived || row.submission?.state !== 'pending') continue;
        const schedule = canShareSchedule(row, actor);
        rows.push(ref('sharing', row._id, row.submission.title, moduleUrl('weekly-sharing', `&task=${row._id}`),
          { 状态: '待审批', ...(schedule ? { 值班周: row.weekStart } : {}) }, { revision: row.revision, schedule, content: true }));
      }
    }
    return rows;
  }

  async function todos(actor) {
    if (is(actor, 'leader')) return leave(actor, {scope:'team', pendingOnly:true, query:''});
    const now = Date.now(), today = k.beijing(now).slice(0, 10);
    const periods = (await read('weeklyPeriods', { ...team, status: 'open' }, 'deadlineMs')).filter(row =>
      row.startDate <= today && (row.allowLateSubmit || row.deadlineMs >= now) && row.roster.some(person => person.id === actor._id && !person.exempt));
    const ids = periods.map(row => row._id);
    const submitted = new Set(ids.length ? (await read('weeklyReports', { ...team, ownerId: actor._id, status: 'submitted', periodId: db.command.in(ids) }, null)).map(row => row.periodId) : []);
    const rows = periods.filter(row => !submitted.has(row._id)).map(row => ref('weekly', row._id, weeklyTitle(row.startDate, row.title),
      moduleUrl('weekly', `&period=${row._id}`), { 待办: '提交周报', 截止: dateLabel(row.deadlineMs) }, { scope: 'mine' }));
    const duties = (await read('sharingTasks', { ...team, kind: db.command.neq('free') }, 'weekStart', 60)).filter(row => !row.archived && row.startMs <= now && now < row.endMs &&
      (row.assigneeIds || [row.assigneeId]).includes(actor._id) && (!row.submission || row.submission.state === 'rejected' && row.submission.ownerId === actor._id));
    for (const row of duties) rows.push(ref('sharing', row._id, '每周分享待提交', moduleUrl('weekly-sharing', `&task=${row._id}`),
      { 值班周: row.weekStart, 周期结束: dateLabel(row.endMs) }, { revision: row.revision, schedule: true }));
    return rows.concat(await approvals(actor, {}), financeDesk(actor) ? await finance(actor, { scope: 'team' }, true) : []);
  }

  async function messages(actor, q) {
    const keys = messageKeys(actor);
    const audience = is(actor, 'leader') ? {recipientKey:actor._id, kind:db.command.in(['leave','member_change'])} : {recipientKey:db.command.in(keys)};
    const rows = (await read('teamMessages', { ...team, ...audience, deletedBy: db.command.nin([actor._id]) }, 'createdMs', 80)).filter(row =>
      within(k.beijing(row.createdMs).slice(0, 10), q) && (!q.pendingOnly || !row.readBy?.includes(actor._id)));
    return select(rows, q.query, row => row.title || '', 10).map(row => ref('message', row._id, row.title, '/pages/messages/index',
      { 标题: row.title, 时间: dateLabel(row.createdMs), 已读: !!row.readBy?.includes(actor._id) }));
  }

  async function directory(_, q) {
    const members = await k.all(db, 'teamMembers', { ...team, status: 'active' });
    const ids = new Set(members.map(row => row._id));
    const profiles = [];
    const selected = [...ids];
    for (let i = 0; i < selected.length; i += 100) profiles.push(...await read('userProfiles', { _id: db.command.in(selected.slice(i, i + 100)) }, null, 100));
    const hits = select(profiles, q.query, row => row.name || '', 30).map(row => row.name);
    return [ref('directory', 'team', '团队成员目录', '/pages/team-members/index', { 有效成员总数: members.length, 匹配成员: hits })];
  }

  async function profile(actor) {
    const row = await get('userProfiles', actor._id);
    const names = { leader: '领导', academic_admin: '学术管理员', finance_admin: '财务管理员', five_s_admin: '5S管理员', culture_sports_commissioner: '文体委员', weekly_admin: '周报管理员', super_admin: '系统管理员' };
    return [ref('profile', 'mine', '个人资料', '/pages/profile/edit', { 姓名: row?.name || '', 角色: roles(actor).map(role => names[role]).filter(Boolean) })];
  }

  async function backups(actor) {
    if (!is(actor, 'super_admin')) return [];
    const rows = await read('adminBackups', { status: 'ready' }, 'createdAt', 8);
    return rows.map(row => ref('backup', row._id, '团队数据备份', moduleUrl('data-backup'),
      { 创建时间: dateLabel(row.createdAt), 文档数: row.documentCount, 文件数: row.fileCount }));
  }

  const handlers = { equipment, weekly, sharing, challenge, announcements, leave, finance, approvals, todos, messages, directory, profile, backups };
  function canQuery(actor, source) {
    if (source === 'backups') return is(actor, 'super_admin');
    if (source === 'approvals') return is(actor, 'leader', 'super_admin', 'academic_admin');
    return source === 'knowledge' || Object.hasOwn(handlers, source);
  }

  async function lookup(actor, query) {
    const handler = handlers[query.source];
    if (!handler || !canQuery(actor, query.source)) return [];
    return handler(actor, { ...query, from: date(query.from), to: date(query.to) });
  }

  async function canReadCitation(actor, source) {
    if (source.kind === 'equipment') return !!await get('equipment', source.id);
    if (['directory', 'profile', 'equipmentList'].includes(source.kind)) return true;
    if (source.kind === 'approval') return is(actor, 'super_admin');
    if (source.kind === 'backup') return is(actor, 'super_admin') && (await get('adminBackups', source.id))?.status === 'ready';
    if (source.kind === 'weekly') return (source.scope !== 'team' || weeklyTeam(actor)) && publishedWeekly(await get('weeklyPeriods', source.id));
    if (source.kind === 'weeklyReport') {
      const row = await get('weeklyReports', source.id);
      return row?.teamId === k.TEAM && row.status === 'submitted' && row.version === source.revision &&
        (row.ownerId === actor._id || weeklyTeam(actor)) && publishedWeekly(await get('weeklyPeriods', row.periodId));
    }
    if (source.kind === 'leaveSchedule') {
      const row = await get('leaveRequests',source.id);
      return is(actor,'leader') && row?.teamId === k.TEAM && row.revision === source.revision && ['approved','cancel_pending','cancel_rejected'].includes(row.status);
    }
    if (source.kind === 'leave') {
      const row = await get('leaveRequests', source.id);
      return row?.teamId === k.TEAM && (row.ownerId === actor._id || row.reviewerId === actor._id && is(actor, 'leader'));
    }
    if (source.kind === 'finance') {
      const row = await get('financeClaims', source.id);
      return row?.teamId === k.TEAM && (source.scope === 'team' ? teamFinance(actor) : row.ownerId === actor._id);
    }
    if (source.kind === 'sharing') {
      const row = await get('sharingTasks', source.id);
      const archivedSchedule = source.scope === 'team' && source.schedule && !source.content && row?.kind !== 'free';
      return row?.teamId === k.TEAM && (!row.archived || archivedSchedule) && row.revision === source.revision && (source.scope !== 'team' || is(actor,'leader')) && (!source.schedule || canShareSchedule(row, actor)) &&
        (!source.content || row.submission?.state === 'approved' || row.submission?.ownerId === actor._id || is(actor, 'academic_admin'));
    }
    if (source.kind === 'challengeTeamProgress') {
      const group = await get('challengeTeams',source.id);
      return is(actor,'leader') && group?.teamId === k.TEAM && group.revision === source.revision && (await get('challengeEvents',group.eventId))?.status === 'published';
    }
    if (source.kind === 'challengeOwn') {
      const row = await get('challengeTeams', source.id);
      return row?.teamId === k.TEAM && row.participantIds?.includes(actor._id) && (await get('challengeEvents', row.eventId))?.status === 'published';
    }
    if (source.kind === 'challenge' || source.kind === 'announcement') {
      const row = await get(source.kind === 'challenge' ? 'challengeEvents' : 'teamAnnouncements', source.id);
      return row?.teamId === k.TEAM && row.status === 'published' && row.revision === source.revision;
    }
    if (source.kind === 'message') {
      const row = await get('teamMessages', source.id);
      if (is(actor, 'leader') && (row?.recipientKey !== actor._id || !['leave','member_change'].includes(row.kind))) return false;
      const keys = Array.isArray(row?.recipientKey) ? row.recipientKey : [row?.recipientKey];
      return row?.teamId === k.TEAM && !row.deletedBy?.includes(actor._id) && messageKeys(actor).some(key => keys.includes(key));
    }
    return false;
  }
  return { lookup, canQuery, canReadCitation, financeDetail };
};
