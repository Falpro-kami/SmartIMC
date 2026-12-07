const file = { id: 'demo-pdf', name: '实验记录.pdf', sizeLabel: '248 KB', typeLabel: 'PDF' };
const invoice = { ...file, name: '示例发票.pdf', kind: 'invoice', kindLabel: '发票' };
const claim = {
  id: 'demo-claim',
  ownerName: '小林',
  category: '材料费',
  amount: '126.00',
  invoiceCount: 1,
  stage: 0,
  reviewState: 'review',
  label: '待核验',
  invoiceDate: '2026-12-07',
  description: '实验耗材',
  files: [invoice],
  progressVersion: 1
};
const claimGroups = (row) => [
  {
    id: 'demo-person',
    name: row.ownerName,
    displayName: row.ownerName,
    submitted: 1,
    invoices: 1,
    amount: row.amount,
    claims: [row]
  }
];
const material = (files) => [{ id: 'invoice', label: 'PDF 发票', required: true, files }];
const event = {
  id: 'demo-event',
  name: '实验数据分析挑战赛',
  phase: 'open',
  phaseLabel: '进行中',
  startLabel: '12-07 09:00',
  endLabel: '12-18 17:00',
  groupCount: 1,
  workCount: 0,
  canRegister: true,
  intro: { ...file, name: '赛事介绍.pdf' }
};
const task = {
  id: 'demo-task',
  kind: 'scheduled',
  period: 'current',
  periodLabel: '本周分享',
  weekStart: '2026-12-07',
  endDate: '2026-12-13',
  monthLabel: '12月',
  dayLabel: '07',
  current: true,
  rangeLabel: '12月7日 – 12月13日',
  assigneeName: '小林',
  reviewLabel: '待投稿',
  canUpload: true,
  unboundNames: []
};
const submission = { title: '实验数据整理方法', note: '分享如何复核测量结果。', files: [file] };
const setValue =
  (field) =>
  ({ set, value }) =>
    set({ [field]: value });
const changeForm = ({ set, key, value }) => set({ ['form.' + key.field]: value });
const schedule = () => {
  const stack = getCurrentPages(),
    page = stack[stack.length - 1];
  if (page?._rehearsal?.flow === 'share') page.setData({ sharingSchedule: true });
};
function openSharing(taskId) {
  const stack = getCurrentPages(),
    page = stack[stack.length - 1];
  if (page?._rehearsal?.flow === 'share') page.setData({ sharingTask: taskId });
}
module.exports = {
  'sharing-feed': {
    start: () => ({
      uploadTask: 'demo-task',
      count: 1,
      columns: [
        [{ id: 'demo-post', title: submission.title, authorName: '小林', cover: { id: 'demo-cover' } }],
        []
      ]
    }),
    schedule,
    upload: () => openSharing('demo-task'),
    openPracticePost: () => openSharing('demo-post')
  },
  'weekly-sharing': {
    start(flow, nested, options = {}) {
      const reading = options.initialTask === 'demo-post';
      const reviewer = flow === 'share-review';
      return {
        mode: options.initialTask ? 'detail' : 'list',
        selected: reading
          ? { ...task, canUpload: false, submission, reviewLabel: '已公开' }
          : options.initialTask
            ? task
            : null,
        reading,
        filter: reviewer ? 'review' : 'all',
        isReviewer: reviewer,
        canManage: reviewer, teamSchedule:flow === 'share-schedule',
        tasks: [
          reviewer
            ? {
                ...task,
                canUpload: false,
                canReview: true,
                reviewState: 'pending',
                reviewLabel: '待审核',
                submission
              }
            : flow === 'share-schedule' ? {...task, canUpload:false, status:'pending', statusLabel:'待完成'} : task
        ],
        title: submission.title,
        note: '',
        files: [file],
        cover: { name: '示例封面.png' }
      };
    },
    openTask: ({ data, set }) =>
      set({ mode: 'detail', selected: data.tasks[0], memberScheduleDetail: false }),
    backToList: ({ set }) => set({ mode: 'list' }),
    changeFilter: ({ set, key }) => set({ filter: key.filter || key.id }),
    changeTitle: setValue('title'),
    changeNote: setValue('note'),
    chooseFiles: ({ set }) => set({ files: [file] }),
    chooseCover: ({ set }) => set({ cover: { name: '示例封面.png' } }),
    changeComment: setValue('comment'),
    submit({ data, finish }) {
      const row = {
        ...data.selected,
        canUpload: false,
        reviewState: 'pending',
        reviewLabel: '待审核',
        submission: { title: data.title, note: data.note, files: data.files }
      };
      finish({ selected: row, tasks: [row] });
    },
    review({ data, key, finish }) {
      const row = {
        ...data.selected,
        canReview: false,
        reviewState: key.decision,
        reviewLabel: key.decision === 'approved' ? '已通过' : '已退回',
        submission: { ...data.selected.submission, reviewComment: data.comment || '' }
      };
      finish({ selected: row, tasks: [row] });
    }
  },
  'finance-claims': {
    start(flow) {
      const manage = flow === 'verify', overview = flow === 'expense-overview';
      return {
        mode: 'list',
        section: manage || overview ? 'desk' : 'mine',
        studentOnly: !manage,
        current: { id: 'demo-person', finance: manage, financeDesk: manage, teamOverview:overview },
        categoryChoices: ['全部', '材料费'],
        formCategoryChoices: ['材料费', '办公费'],
        studentRules: [{ name: '材料费' }],
        claims: [overview ? {...claim,files:[]} : claim],
        groups: claimGroups(overview ? {...claim,files:[]} : claim),
        inboxGroups: claimGroups(claim),
        deskWeekLabel: '本周报销',
        deskWeekRange: '12-07 至 12-13',
        submittedCount: 1,
        paidCount: 0,
        stages: ['待核验', '已核验', '已归档'],
        today: '2026-12-07'
      };
    },
    changeSection: ({ set, key }) => set({ section: key.section }),
    changeStudentCategory: setValue('categoryIndex'),
    startForm: ({ set }) =>
      set({
        mode: 'form',
        form: { ...claim, files: [invoice] },
        formRule: { purpose: '报销用途' },
        materialChoices: material([invoice])
      }),
    changeCategory: ({ data, value, set }) =>
      set({ 'form.category': data.formCategoryChoices[value], formCategoryIndex: value }),
    inputStudentField: changeForm,
    inputAmount: setValue('form.amount'),
    inputDescription: setValue('form.description'),
    addFile: ({ set }) => set({ 'form.files': [invoice], materialChoices: material([invoice]) }),
    removeFile: ({ set }) => set({ 'form.files': [], materialChoices: material([]) }),
    submit({ data, finish, toast }) {
      if (!data.form.files.length || !Number(data.form.amount)) return toast('请完善金额和发票');
      const row = { ...claim, ...data.form, id: 'demo-new' };
      finish({ mode: 'detail', detail: row, claims: [row, ...data.claims] });
      toast('示例报销已提交');
    },
    openClaim: ({ data, key, set }) =>
      set({ mode: 'detail', detail: data.claims.find((r) => r.id === key.id) || claim, progressStage: 0 }),
    back: ({ set }) => set({ mode: 'list' }),
    previewFile: ({ toast }) => toast('示例发票 · 126.00 元'),
    selectProgress: ({ value, set }) => set({ progressStage: Number(value) }),
    saveProgress({ data, finish }) {
      const row = { ...data.detail, stage: data.progressStage, label: data.stages[data.progressStage] };
      finish({ detail: row, claims: [row], groups: claimGroups(row), inboxGroups: claimGroups(row) });
    },
    review: ({ data, finish }) => {
      const row = { ...data.detail, reviewState: 'ready', label: '已核验' };
      finish({ detail: row, claims: [row], groups: claimGroups(row), inboxGroups: claimGroups(row) });
    }
  },
  'ai-challenge': {
    start: (flow) => ({
      mode: 'list',
      events: [{...event,canSeeTeamProgress:flow === 'contest-progress'}],
      teams:flow === 'contest-progress' ? [{id:'demo-team', name:'示例一队',leaderName:'小林',membersLabel:'小周',registrationLabel:'已通过',submitted:true}] : [],
      canManage: flow === 'contest-manage',
      members: [{ id: 'demo-member', name: '小周' }],
      leaderName: '小林',
      groupName: ''
    }),
    openEvent: ({ data, key, set }) =>
      set({
        mode: 'detail',
        selected: data.events.find((r) => r.id === key.id) || data.events[0],
        tab: 'overview'
      }),
    changeTab: ({ key, set }) => set({ tab: key.tab }),
    back: ({ set }) => set({ mode: 'list' }),
    changeGroup: setValue('groupName'),
    changeMembers: setValue('memberIds'),
    register: ({ data, set, toast }) => {
      if (!data.groupName.trim()) return toast('请填写组名');
      set({
        myTeam: {
          name: data.groupName,
          leaderName: '小林',
          membersLabel: data.memberIds?.length ? '小林、小周' : '小林',
          registrationLabel: '示例报名已通过',
          registrationState: 'approved',
          canUpload: true
        },
        registerEdit: false,
        tab: 'works'
      });
    },
    chooseWork: ({ set }) => set({ draftWork: file }),
    submitWork: ({ finish }) => finish({ 'myTeam.work': file, draftWork: null }),
    editEvent: ({ set }) =>
      set({
        mode: 'editor',
        form: {
          name: '',
          startDate: '2026-12-07',
          startTime: '09:00',
          endDate: '2026-12-18',
          endTime: '17:00'
        }
      }),
    changeForm,
    chooseEventFile: ({ key, set }) =>
      set({ ['form.' + key.kind]: key.kind === 'cover' ? { name: '赛事封面.png' } : file }),
    saveEvent: ({ data, finish }) =>
      finish({ mode: 'list', events: [{ ...event, ...data.form, id: 'demo-new' }, ...data.events] }),
    cancelEditor: ({ set }) => set({ mode: 'list' })
  },
  'assistant-panel': {
    start: () => ({ ready: true, turns: [], draft: '', canSend: false, history: false }),
    input: ({ value, set }) => set({ draft: value, canSend: !!value.trim() }),
    send({ data, set }) {
      if (!data.draft.trim()) return;
      set({
        turns: [
          ...data.turns,
          {
            id: 'turn-' + data.turns.length,
            prompt: data.draft,
            replyBlocks: [
              {
                id: 'answer',
                nodes: [{ type: 'text', text: '示例台账中有一台电子天平，设备编号 DEMO-008，位于 E308。' }]
              }
            ],
            steps: [],
            sources: [
              {
                id: 'source',
                number: 1,
                title: '电子天平',
                location: '设备台账 · E308',
                url: '/pages/equipment/detail?practice=device'
              }
            ]
          }
        ],
        draft: '',
        canSend: false
      });
    },
    openSource: ({ open }) => open('/pages/equipment/detail?practice=device'),
    newChat: ({ set }) => set({ turns: [], draft: '', history: false })
  }
};
