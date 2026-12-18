const person = {
  id: 'demo-member',
  name: '示例成员小林',
  initials: '小林',
  roleText: '成员',
  status: 'pending',
  statusLabel: '待审核',
  presence: '在位',
  email: 'lin@example.com'
};
const device = {
  _id: 'demo-device',
  nameLabel: '电子天平',
  equipmentNumberLabel: 'DEMO-008',
  modelLabel: 'AB204',
  locationLabel: 'E308',
  userLabel: '小林',
  statusClass: 'using',
  statusLabel: '使用中',
  notes: '每次使用前请校准。'
};
const date = '2026-12-09';
const leave = {
  id: 'demo-leave',
  key: 'demo-leave',
  leaveId: 'demo-leave',
  title: '小林的事假申请',
  type: '请假',
  leaveType: '事假',
  timeRange: date + ' 全天',
  statusLabel: '待审批',
  statusTone: 'pending',
  ownerName: '小林',
  reviewerName: '示例领导',
  reason: '校外学术交流',
  approveLabel: '同意'
};
const file = { id: 'demo-file', name: '电子天平校准记录.pdf', sizeLabel: '248 KB', indexLabel: '可检索' };
const entry = {
  id: 'demo-entry',
  title: '电子天平校准手册',
  summary: '使用前调平、归零，再进行校准。',
  category: '设备与实验',
  status: 'published',
  updated: '12-07',
  retrievalLabel: '可检索',
  graphLabel: '已入图',
  files: [file],
  fileTypes: [{ position: 0, label: 'PDF' }]
};
const driveFile = {
  id: 'demo-drive-file',
  key: 'demo-drive-file',
  entryId: 'demo-drive',
  name: '设备校准记录.pdf',
  sizeLabel: '248 KB'
};
function demoDownload({ data, set, toast }, record) {
  if (data.localFiles?.[record.id]) return toast('演示文件仅供预览，不会实际导出');
  set({
    localFiles: { ...data.localFiles, [record.id]: true },
    downloadProgress: {name:record.name, phase:'模拟下载完成', percent:100, sent:record.sizeLabel, total:record.sizeLabel}
  });
}
const setField =
  (field) =>
  ({ set, value }) =>
    set({ [field]: value });
function decideLeave({ data, set, finish }, approved) {
  const label = approved ? '已同意' : '已驳回';
  set({
    dialog: '',
    'detail.canReview': false,
    'detail.statusLabel': label,
    'detail.decisionNote': data.note || ''
  });
  const stack = getCurrentPages(),
    previous = stack[stack.length - 2];
  if (previous?._rehearsal?.flow === 'approve')
    previous.setData({
      practiceDecision: label,
      requests: approvalRows(previous.data.activeTab, 'approve', label)
    });
  finish();
}
const detail = (row, review) => ({ ...row, canReview: review, canApprove: review });
const approvalRows = (tab, flow, resolved) => {
  if (tab === 'mine') return [leave];
  if (flow !== 'approve' || (resolved ? tab !== 'done' : tab !== 'pending')) return [];
  return [
    { ...leave, title: '示例成员小周的事假申请', ownerName: '小周', statusLabel: resolved || '待审批' }
  ];
};
module.exports = {
  'pages/module/index': {
    start(flow) {
      return {
        announcementsMode: flow.startsWith('notice'),
        weeklyMode: flow.startsWith('report'),
        financeMode: ['expense', 'expense-overview', 'verify'].includes(flow),
        sharingMode: flow.startsWith('share'),
        sharingSchedule: ['share-review','share-schedule'].includes(flow),
        challengeMode: flow.startsWith('contest'),
        adminMode: ['backup', 'expiry'].includes(flow) ? flow : '',
        adminLoading: false,
        billing: { packageName: '团队示例套餐', expiresAt: '2026-12-31', status: 'NORMAL', autoRenew: false },
        expiryLabel: '到期前提醒',
        backups: [
          {
            id: 'demo-backup',
            scopeVersion: 6,
            dateLabel: '12月7日 09:00',
            sizeLabel: '248 KB',
            collectionCount: 3,
            documentCount: 8,
            fileCount: 2,
            canExport: true
          }
        ]
      };
    },
    downloadBackup: ({ set, key }) => set({ exportedId: key.id }),
    exportBackup: ({ toast, finish }) => { toast('示例备份已演练导出'); finish(); },
    onBackupPassword: setField('password'),
    onBackupPasswordConfirm: setField('passwordConfirm')
  },
  'pages/print/index': {
    start: () => ({ device: {ready:true, label:'空闲', tone:'ready', detail:'', toner:82, count:0, paper:true, accepting:true} }),
    choosePrint: ({set}) => set({file:{name:'实验室手册.pdf',sizeLabel:'1.2 MB'},pages:4,pageList:['第 1 页','第 2 页','第 3 页','第 4 页'],previewPage:1,previewed:false}),
    enlarge: ({set}) => set({enlarged:true}),
    closePreview: ({set}) => set({enlarged:false,previewed:true}),
    changePage: ({set,key,value,data}) => set({previewPage:key.delta ? data.previewPage+Number(key.delta) : Number(value)+1}),
    pickSides: ({set,key}) => set({sideIndex:Number(key.index)}),
    adjust: ({set,data,key}) => set({copies:Math.max(1,Math.min(10,data.copies+Number(key.delta)))}),
    clearFile: ({set}) => set({file:null,pages:0}),
    confirmPrint: ({finish,toast}) => { toast('演练完成，未发送到打印机'); finish({file:null,pages:0}); }
  },
  'pages/leave/index': {
    start(flow, nested) {
      const stack = nested ? getCurrentPages() : [];
      const previous = stack[stack.length - 2];
      const record =
        previous?.route === 'pages/approvals/index' && previous.data.practiceReady
          ? previous.data.requests[0]
          : leave;
      return {
        mode: nested ? 'detail' : 'list',
        rows: [leave], canSeeSchedule:flow === 'leave-schedule', scope:'mine',
          detail: detail(record || leave, flow === 'approve' && (previous?.data.activeTab === 'pending' || previous?.data.practiceFlow === 'inbox')),
        types: ['事假', '病假', '其他'],
        reviewers: [{ name: '示例领导' }],
        reviewerIndex: 0,
        form: {
          allDay: true,
          leaveType: '事假',
          startDate: date,
          endDate: date,
          startTime: '09:00',
          endTime: '17:00',
          reason: ''
        }
      };
    },
    toggleSchedule: ({set}) => set({scope:'schedule',rows:[{id:'demo-leave',title:'示例成员小林',timeRange:'12月7日下午'}]}),
    newRequest: ({ set }) => set({ mode: 'new' }),
    openRequest: ({ set, data, key }) =>
      set({ mode: 'detail', detail: data.rows.find((r) => r.id === key.id) }),
    changeType: ({ set, data, value }) => set({ 'form.leaveType': data.types[value] }),
    changeDuration: ({ set, key }) => set({ 'form.allDay': key.mode === 'day' }),
    changeReviewer: setField('reviewerIndex'),
    changeField: ({ set, key, value }) => set({ ['form.' + key.field]: value }),
    submit({ data, finish, toast }) {
      if (!data.form.reason.trim()) return toast('请填写请假事由');
      const row = {
        ...leave,
        ...data.form,
        id: 'demo-new',
        title: '我的' + data.form.leaveType + '申请',
        timeRange: data.form.startDate + ' 至 ' + data.form.endDate
      };
      finish({ mode: 'detail', detail: row, rows: [row, ...data.rows] });
    },
    openAction(ctx) {
      if (ctx.key.action === 'approve')
        return wx.showModal({
          title: '同意请假',
          content: '确认执行此操作？',
          success: (result) => {
            if (result.confirm) decideLeave(ctx, true);
          }
        });
      ctx.set({ dialog: ctx.key.action, note: '' });
    },
    updateNote: setField('note'),
    closeAction: ({ set }) => set({ dialog: '' }),
    confirmAction(ctx) {
      if (!ctx.data.note?.trim()) return ctx.toast('请填写驳回原因');
      decideLeave(ctx, false);
    }
  },
  'pages/approvals/index': {
    start(flow) {
      const tab = flow === 'approve' ? 'pending' : 'mine';
      return { activeTab: tab, requests: approvalRows(tab, flow), emptyText: '暂无申请' };
    },
    switchTab: ({ flow, key, set, data }) =>
      set({ activeTab: key.id, requests: approvalRows(key.id, flow, data.practiceDecision) }),
    openApproval: ({ open, flow, data }) =>
      open('/pages/leave/index?practice=' + (data.activeTab === 'pending' ? flow : 'track'))
  },
  'pages/equipment/index': {
    start: () => ({
      loaded: true,
      viewMode: 'card',
      visibleRecords: [device],
      total: 1,
      statusOptions: [{ label: '使用中', value: '使用中' }],
      locationOptions: [{ label: 'E308', value: 'E308' }]
    }),
    onSearch: ({ set, value }) =>
      set({ keyword: value, visibleRecords: JSON.stringify(device).includes(value) ? [device] : [] }),
    clearSearch: ({ set }) => set({ keyword: '', visibleRecords: [device] }),
    chooseView: ({ set }) =>
      wx.showActionSheet({
        itemList: ['卡片显示', '表格显示'],
        success: ({ tapIndex }) => set({ viewMode: ['card', 'table'][tapIndex] })
      }),
    openDetail: ({ open }) => open('/pages/equipment/detail?practice=device'),
    openFilter: ({ set }) => set({ filterOpen: true }),
    closeFilter: ({ set }) => set({ filterOpen: false }),
    setDraftStatus: ({ set, key }) => set({ draftStatus: key.value }),
    setDraftLocation: ({ set, key }) => set({ draftLocation: key.value }),
    applyFilter: ({ set, data }) =>
      set({ filterOpen: false, status: data.draftStatus || '', locationLabel: data.draftLocation || '' }),
    resetFilters: ({ set }) => set({ status: '', locationLabel: '', visibleRecords: [device] })
  },
  'pages/equipment/detail': {
    start: () => ({
      record: device,
      groups: [
        {
          title: '设备信息',
          rows: [
            { label: '设备编号', value: device.equipmentNumberLabel },
            { label: '型号', value: device.modelLabel },
            { label: '使用人', value: device.userLabel }
          ]
        }
      ]
    })
  },
  'pages/knowledge/index': {
    start: () => ({
      mode: 'list',
      scope: 'all',
      category: '',
      entries: [entry],
      driveFiles: [],
      more: false
    }),
    chooseFilter: ({ set, key }) =>
      set({
        category: key.category,
        entries: !key.category || key.category === entry.category ? [entry] : []
      }),
    queryInput: setField('query'),
    search: ({ data, set }) => set({ entries: entry.title.includes(data.query.trim()) ? [entry] : [] }),
    open: ({ set, key, toast }) => {
      if (!key.id) return toast('本流程用于查阅示例资料');
      return set({
        mode: 'detail',
        entry:
          key.id === driveFile.entryId ? { ...entry, title: driveFile.name, category: '团队云盘', files: [driveFile] } : entry,
        entryUpdated: '2026-12-07'
      });
    },
    uploadDriveFiles: ({ set, toast }) => {
      set({ driveFiles: [driveFile] });
      toast('示例文件已上传');
    },
    previewFile: ({ data, set }) => set({ fileTitle: data.entry.files[0].name, fileText: entry.summary }),
    closeFile: ({ set }) => set({ fileTitle: '' }),
    downloadFile: context => demoDownload(context, context.data.entry.files[0]),
    downloadDriveFile: context => demoDownload(context, driveFile)
  },
  'pages/profile/edit': {
    start: () => ({ name: '', initials: '我', teamName: 'IMC', grade: '', phone: '', email: '', showEmailGuide: true })
  },
  'pages/team-members/index': {
    start: () => ({
      members: [
        { ...person, grade: '研一' },
        {
          ...person,
          id: 'demo-leader',
          name: '示例领导',
          initials: '领导',
          roleText: '领导',
          presence: '出差',
          email: 'leader@example.com'
        }
      ]
    })
  },
  'pages/settings/index': {
    start: () => ({ view: 'main', assistantBubbleVisible: true, demoMotion:true, bubbleTried:false }),
    changeAssistantBubble: ({set,value}) => set({assistantBubbleVisible:value, bubbleTried:true}),
    changeMotion: ({data,set,finish,value}) => (data.bubbleTried ? finish : set)({demoMotion:value}),
    openView: ({ set, key }) => set({ view: key.view })
  },
  'pages/members/index': {
    start: () => ({ members: [person] }),
    openEditor: ({ set, data }) =>
      set({ editor: { ...data.members[0], options: [
        { value: 'weekly_admin', label: '周报管理员' },
        { value: 'culture_sports_commissioner', label: '文体委员' }
      ].map(option => ({ ...option, selected: (data.members[0].roles || []).includes(option.value) })) } }),
    closeEditor: ({ set }) => set({ editor: null }),
    changeStatus: setField('editor.status'),
    changeRoles: ({ data, set, value }) => set({
      'editor.roles': value,
      'editor.options': data.editor.options.map(option => ({ ...option, selected: value.includes(option.value) }))
    }),
    saveMember: ({ data, finish }) =>
      finish({
        members: [
          {
            ...data.editor,
            roleText: data.editor.options.filter(option => option.selected).map(option => option.label).join('、') || '成员',
            statusLabel: { active: '已加入', pending: '待审核', disabled: '已停用' }[data.editor.status]
          }
        ],
        editor: null
      })
  },
  'pages/assistant/index': { start: () => ({}) }
};
