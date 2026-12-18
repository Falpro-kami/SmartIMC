// Each target is the event bound to an existing business control in WXML.
function cue(flow, d, kind) {
  const mode = d.mode;
  if ((kind === 'pages/module/index' && !d.adminMode) || kind === 'pages/assistant/index') return;
  switch (flow) {
    case 'inbox':
      if (d.visibleMessages?.some((r) => r.expanded))
        return ['openMessage', '点「查看相关内容」，打开这条消息对应的示例业务。'];
      return d.filter === 'unread'
        ? ['toggleMessage', '点第一条未读消息，展开正文。']
        : ['changeFilter', '点「未读」，看看哪些提醒还没处理。'];
    case 'print':
      if (d.enlarged) return ['closePreview','试试翻页查看示例文件，核对后点收起。'];
      if (d.pages && !d.previewed) return ['enlarge','点放大预览，检查页面内容和方向。'];
      return d.pages ? ['confirmPrint', '核对页数、单双面和份数，再点确认打印。演练不会连接打印机。']
        : ['choosePrint','先查看纸张和墨粉，再点选择文件，试用示例资料。'];
    case 'notice-update':
      if (mode === 'list') return ['newUpdate','点发布更新公告。发布后，成员下次打开小程序会看到弹窗。'];
      return mode === 'edit' ? ['saveAnnouncement','核对标题和正文，再点发布更新公告。演练不会发送通知。'] : ['', '这里可以回看更新内容。'];
    case 'notice':
    case 'notice-publish':
      if (mode === 'edit') return ['saveAnnouncement', '核对示例标题和正文，再点发布。此处仅演练。'];
      if (mode === 'detail') return ['', '这里是公告正文。'];
      return flow === 'notice'
        ? ['selectAnnouncement', '点置顶公告，查看设备校准安排。']
        : ['newAnnouncement', '点发布公告，试着写一条团队通知。'];
    case 'report':
    case 'report-review':
    case 'report-publish':
      if (mode === 'form') return ['savePeriod', '设置晚交和缺交时间，周期会自动切换为「晚交中」和「已截止」。点保存完成发布。'];
      if (mode === 'team' && d.filteredRows?.some(row => row.expanded)) return ['', '这里是成员的示例周报。'];
      if (mode === 'team') return ['toggleTeamContent', '筛选提交状态，点「查看周报」展开成员填写的内容。'];
      if (mode === 'preview') return ['submit', '确认预览后，在本页点「提交周报」。'];
      if (mode === 'detail')
        return d.report?.status === 'submitted'
          ? ['', '示例周报已提交。']
          : ['submit', '同模板会带入勾选项、正文和配图。每期只保留一份，提交后清除草稿，再次提交会覆盖原稿。'];
      return flow === 'report-review'
        ? ['teamFromList', '点「团队提交」，查看成员明细。']
        : flow === 'report-publish'
          ? ['newPeriod', '点「发布周报」，设置本期周期。']
          : ['enterPeriod', '点「填写周报」，打开本期表单。'];
    case 'leave-schedule':
      return d.scope === 'schedule' ? ['', '可按成员和时段协调工作安排。'] : ['toggleSchedule','点「查看团队请假安排」。'];
    case 'approve':
    case 'track':
    case 'leave':
      if (kind === 'pages/approvals/index') return ['openApproval', '点请假记录，查看申请详情和审批人。'];
      if (d.dialog) return d.dialog !== 'reassign' && !d.note
        ? ['updateNote', '填写此次处理的原因。'] : ['confirmAction', '核对信息后确认提交。'];
      if (mode === 'new') return d.form?.reason
        ? ['submit', '核对请假日期和审批人后提交。'] : ['leaveReason', '选好日期，再填写请假事由。'];
      if (mode === 'detail')
        return d.detail?.canReview
          ? ['openAction', '核对请假时段和事由，再选择审批结果。']
          : ['', '这里可以看到申请人、审批人和处理状态。'];
      return ['newRequest', '点「发起请假」，填写一条示例申请。'];
    case 'expense-overview':
      return mode === 'detail' ? ['', '这里显示报销金额与办理进度。'] : ['openClaim','点开一条团队报销记录，核对金额和办理进度。'];
    case 'verify':
    case 'expense':
      if (mode === 'form') return ['submit', '核对预置发票，填写金额和用途，再提交。'];
      if (mode === 'detail')
        return flow === 'verify'
          ? ['saveProgress', '查看票据，选择并保存处理进度。']
          : ['', '这里显示报销金额、进度和随附发票。'];
      return flow === 'verify'
        ? ['openClaim', '点报销记录的详情，核对材料。']
        : ['startForm', '点「提交报销」打开申请单。'];
    case 'library':
    case 'drive':
      if (mode === 'detail' && flow === 'drive') return ['', '点附件右侧下载。看到「已下载到本机」后，回到原处点文件名打开，点「导出」发送到聊天或保存到电脑。'];
      if (mode === 'detail')
        return d.fileTitle ? ['', '这里是示例附件的内容。'] : ['previewFile', '点附件名称查看校准说明。'];
      if (flow === 'library') return ['open', '试试搜索「天平」，再点开资料卡片。'];
      if (d.category !== '团队云盘') return ['chooseFilter', '点左侧「团队云盘」。'];
      return d.driveFiles?.length
        ? ['open', '点刚上传的示例文件查看详情。']
        : ['uploadDriveFiles', '点「上传」体验示例。实际使用时，选「手机文件」可复制链接到浏览器上传，再切回微信接收。'];
    case 'share-schedule':
      return mode === 'detail' ? ['', '查看本周值班成员与投稿状态。'] : ['openTask','点开示例排班查看任务状态。'];
    case 'share':
    case 'share-review':
      if (kind === 'sharing-feed') return ['schedule', '点「值班安排」查看本周的分享任务。'];
      if (mode === 'detail')
        return d.selected?.canUpload
          ? ['submit', '填写分享主题，确认示例附件后提交。']
          : d.selected?.canReview
            ? ['review', '阅读稿件，填写意见并选择审核结果。']
            : ['', '这里显示投稿的最新审核状态。'];
      return ['openTask', '点本周的任务，查看投稿或审批详情。'];
    case 'contest-progress':
      if (mode !== 'detail') return ['openEvent','点开示例赛事。'];
      return d.tab === 'teams' ? ['', '这里显示各组报名和作品提交进度。'] : ['changeTab','点「查看报名队伍」。'];
    case 'contest':
    case 'contest-manage':
      if (mode === 'editor') {
        if (!d.form?.name) return ['eventName', '填写本次赛事的名称。'];
        if (!d.form.cover) return ['eventCover', '选择一张示例封面。'];
        if (!d.form.intro) return ['eventIntro', '选择赛事介绍文件。'];
        return ['saveEvent', '核对时间和资料后发布赛事。'];
      }
      if (mode === 'detail')
        return d.tab === 'teams'
          ? (d.groupName ? ['register', '勾选队员后确认报名。'] : ['groupName', '先填写组名，再勾选队员。'])
          : d.tab === 'works'
            ? (d.draftWork ? ['submitWork', '点「提交最终作品」，完成比赛演练。'] : ['chooseWork', '选择一份示例作品。'])
            : ['changeTab', '点「组队报名」查看队伍信息。'];
      return flow === 'contest'
        ? ['openEvent', '点赛事卡片，查看赛事介绍。']
        : ['editEvent', '点「发布赛事」填写比赛安排。'];
    case 'device':
      return kind.endsWith('/detail')
        ? ['', '在设备详情核对位置、状态和编号。']
        : ['openDetail', '点电子天平，查看设备位置和使用状态。'];
    case 'chat':
      return d.turns?.length
        ? ['openSource', '点回答下方的来源，打开设备详情。']
        : d.canSend ? ['send', '发送问题，查看带引用的回答。'] : ['input', '输入「电子天平在哪里？」并发送，体验带引用的回答。'];
    case 'contact':
      return ['contactFields', d.isLeader ? '在「我的 → 个人资料」填写电话和通知邮箱，再点保存。' : '在「我的 → 个人资料」选择年级、填写电话和通知邮箱，再点保存。'];
    case 'directory':
      return ['', '姓名旁是年级，下方是联系方式，右侧是工作状态。未填写年级的成员只显示姓名。'];
    case 'settings':
      return d.bubbleTried
        ? ['changeMotion', '试着切换「界面动效」。平时可以在这里关闭页面切换和图标弹入效果。']
        : ['changeAssistantBubble', '试着切换「显示IMC助手」，观察开关状态。'];
    case 'members':
      return d.editor
        ? ['saveMember', '选「已加入」，按岗位勾选角色后保存。']
        : ['openEditor', '点示例申请人，查看成员状态和角色。'];
    case 'backup':
      return d.exportedId
        ? ['exportBackup', '点「导出备份」完成演练。']
        : ['downloadBackup', '在备份记录中点「下载备份」。'];
    case 'expiry':
      return ['', '在云服务卡片核对套餐、到期日期和自动续费状态。'];
  }
}
function update(view, kind, flow) {
  // A linked record ends the originating reading flow; it is not a new exercise.
  const origin = view._rehearsal?.originFlow;
  if (origin && origin !== flow && (origin === 'inbox' || origin === 'chat')) return;
  const next = cue(flow, view.data, kind);
  if (!next) return;
  const [focus, text] = next;
  const highlightNext = !focus || focus === 'contactFields';
  const hint = highlightNext ? text + ' 看完点「下一流程」。' : text;
  if (view.data.practiceFocus === focus && view.data.practiceHint === hint) {
    view.selectComponent?.('#guide-callout')?.refresh?.();
    return;
  }
  view.setData({ practiceFocus: focus, practiceHint: hint, practiceHighlightNext: highlightNext });
  if (view.triggerEvent) view.triggerEvent('practiceguide', { hint, highlightNext });
}
module.exports = { update };
