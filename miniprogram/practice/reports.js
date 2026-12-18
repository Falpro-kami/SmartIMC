const schema = {
  sections: [
    {
      id: 'work',
      title: '本周工作',
      fields: [
        { id: 'summary', label: '实验记录', type: 'text', required: false, maxLength: 5000 },
        { id: 'count', label: '完成实验次数', type: 'number', required: true },
        {
          id: 'stage',
          label: '当前进展',
          type: 'single',
          required: true,
          options: ['准备材料', '完成测量', '整理数据']
        }
      ]
    }
  ]
};
const period = {
  id: 'demo-period',
  displayTitle: '2026年12月第1周周报',
  status: 'open',
  phase: 'open', periodLabel: '开放中',
  statusLabel: '待提交',
  current: true,
  showOwnStatus: true,
  entryLabel: '填写周报',
  missingAtMs: 1,
  windowStart: '2026-12-01 09:00',
  windowEnd: '12-04 17:00',
  missingCutoff: '2026-12-04 20:00',
  schema,
  required: true,
  canEdit: true,
  ownStatus: 'pending',
  submissionSummary: { required: 4, onTime: 2, late: 1, missing: 0 }
};
const grouping = (row) => [{ id: 'current', label: '本期周报', rows: [row] }];
const teamRows = ['小林', '小周', '小陈', '小吴'].map((name, i) => ({
  id: 'member-' + i,
  name,
  status: i === 3 ? 'pending' : 'submitted',
  timing: i === 2 ? 'late' : i === 3 ? 'pending' : 'onTime',
  statusLabel: ['按时提交', '按时提交', '晚交', '待提交'][i],
  dateLabel: i < 3 ? '12-04' : '',
  detail: { report: { answers: { count: 3, stage: '整理数据' }, files: [] } }
}));
const notice = {
  id: 'demo-notice',
  title: '周三设备校准安排',
  body: '周三上午九点在 E308 校准电子天平，请使用设备的成员提前登记。',
  authorName: '示例管理员',
  dateLabel: '12月7日',
  pinned: true
};
const openPeriod = ({ data, set }) =>
  set({ mode: 'detail', selected: data.listGroups[0].rows[0], own: true });
const openTeam = ({ set }) => set({ mode: 'team', selected: period, filteredRows: teamRows, filter: 'all' });
module.exports = {
  'weekly-reports': {
    start(flow, nested) {
      const row = { ...period, secondaryTeam: flow === 'report-review' };
      return {
        mode: nested ? 'detail' : 'list',
        listGroups: grouping(row),
        selected: nested ? row : null,
        own: true,
        answers: { count: 2, stage: '完成测量', summary: { ops: [{ insert: '已完成第一轮测量，正在整理数据。\n' }] } },
        selectedFields: ['summary'], inheritedFields: ['summary'],
        files: [],
        versions: [],
        canManage: flow === 'report-publish',
        canReadTeam: flow === 'report-review',
        isLeader: flow === 'report-review'
      };
    },
    choosePeriod: openPeriod,
    enterPeriod: openPeriod,
    teamFromList: openTeam,
    openTeam,
    setFilter: ({ key, set }) =>
      set({
        filter: key.value,
        filteredRows: teamRows.filter(
          (r) => key.value === 'all' || r.status === key.value || r.timing === key.value
        )
      }),
    toggleTeamContent: ({ data, key, set }) =>
      set({
        filteredRows: data.filteredRows.map((r) => (r.id === key.id ? { ...r, expanded: !r.expanded } : r))
      }),
    backToList: ({ data, set }) => set({ mode: data.mode === 'preview' ? 'detail' : 'list' }),
    answersChange: ({ data, detail, set }) =>
      set({ inheritedFields: JSON.stringify(data.answers.summary) === JSON.stringify(detail.answers.summary) ? data.inheritedFields : [], answers: detail.answers, selectedFields: detail.selectedFields, saveState: '已保存示例草稿' }),
    previewSubmission: ({ data, set }) =>
      set({
        mode: 'preview',
        previewKind: 'submission',
        preview: { title: period.displayTitle, schema, answers: data.answers, files: [] }
      }),
    submit({ data, finish, toast }) {
      const row = {
        ...period,
        ownStatus: 'submitted',
        statusLabel: '已提交',
        entryLabel: '查看周报',
        submissionSummary: { required: 4, onTime: 3, late: 1, missing: 0 }
      };
      finish({
        selected: row,
        listGroups: grouping(row),
        inheritedFields: [], report: { status: 'submitted', submittedMs: Date.now(), answers: data.answers },
        saveState: '已提交'
      });
      toast('示例周报已提交');
    },
    newPeriod: ({ set }) =>
      set({
        mode: 'form',
        form: {
          title: period.displayTitle,
          templateName: '实验进展周报',
          dual: true,
          canSchedule: true,
          startDate: '2026-12-01',
          endDate: '2026-12-04',
          deadlineDate: '2026-12-04',
          deadlineTime: '17:00',
          missingDate: '2026-12-04',
          missingTime: '20:00',
          publishDate: '2026-12-01',
          publishTime: '09:00'
        }
      }),
    manageTemplates: ({ set }) =>
      wx.showActionSheet({
        itemList: ['实验进展周报', '团队工作周报'],
        success: ({ tapIndex }) => set({ 'form.templateName': ['实验进展周报', '团队工作周报'][tapIndex] })
      }),
    scheduleInput: ({ set, value }) => set({ 'form.scheduled': value }),
    formInput: ({ set, key, value }) => set({ ['form.' + key.field]: value }),
    savePeriod: ({ finish, data, toast }) => {
      const planned = data.form.scheduled;
      finish({
        mode: 'list',
        listGroups: grouping({
          ...period,
          status: planned ? 'scheduled' : 'open',
          phase: planned ? 'scheduled' : 'open', periodLabel: planned ? '待发布' : '开放中',
          repeatWeekly: data.form.repeatWeekly,
          publishLabel: data.form.publishDate + ' ' + data.form.publishTime,
          windowEnd: data.form.deadlineDate + ' ' + data.form.deadlineTime,
          missingCutoff: data.form.missingDate + ' ' + data.form.missingTime
        })
      });
      toast('示例周期已保存');
    }
  },
  'team-announcements': {
    start: (flow, nested) => ({
      mode: nested ? 'detail' : 'list',
      selected: nested ? notice : null,
      announcements: [notice],
      canManage: flow === 'notice-publish' || flow === 'notice-update'
    }),
    selectAnnouncement: ({ data, key, set }) =>
      set({ mode: 'detail', selected: data.announcements.find((r) => r.id === key.id) }),
    backToList: ({ set }) => set({ mode: 'list' }),
    newUpdate: ({ set }) => set({ mode:'edit', draft:{isUpdate:true,title:'新增文件打印',body:'前往工作台的团队服务，选择文件打印。',pinned:false} }),
    newAnnouncement: ({ set }) => set({ mode: 'edit', draft: { title: '设备校准安排', body: '本周三上午进行设备校准。', pinned: false } }),
    onTitle: ({ value, set }) => set({ 'draft.title': value }),
    onBody: ({ value, set }) => set({ 'draft.body': value }),
    onPinned: ({ value, set }) => set({ 'draft.pinned': value }),
    saveAnnouncement({ data, finish, toast }) {
      if (!data.draft.title.trim() || !data.draft.body.trim()) return toast('请填写标题和正文');
      const row = { ...notice, ...data.draft, id: 'demo-new' };
      finish({ mode: 'detail', selected: row, announcements: [row, ...data.announcements] });
      toast('示例公告已发布');
    }
  }
};
