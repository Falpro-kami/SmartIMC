const GROUPS = [
  {
    id: 'office', title: '办公协作', tools: [
      { id: 'approvals', name: '申请与审批', icon: '/assets/workbench/approvals.png', url: '/pages/approvals/index' },
      { id: 'leave', name: '请假', icon: '/assets/workbench/leave.png', url: '/pages/leave/index' },
      { id: 'finance', name: '财务报销', icon: '/assets/workbench/finance.png', url: '/pages/module/index?id=finance' },
      { id: 'weekly', name: '周报', icon: '/assets/workbench/weekly.png', url: '/pages/module/index?id=weekly' }
    ]
  },
  {
    id: 'growth', title: '知识成长', tools: [
      { id: 'knowledge', name: '团队知识库', icon: '/assets/workbench/knowledge.png', url: '/pages/knowledge/index' },
      { id: 'weekly-sharing', name: '每周分享', icon: '/assets/workbench/weekly-sharing.png', url: '/pages/module/index?id=weekly-sharing' },
      { id: 'ai-challenge', name: 'AI挑战赛', icon: '/assets/workbench/ai-challenge.png', url: '/pages/module/index?id=ai-challenge' }
    ]
  },
  {
    id: 'team', title: '团队服务', tools: [
      { id: 'lab-equipment', name: '实验室设备', icon: '/assets/workbench/lab-equipment.png', url: '/pages/equipment/index' },
      { id: 'print', name: '文件打印', icon: '/assets/workbench/print.svg', url: '/pages/print/index' },
      { id: 'activities', name: '文娱活动', icon: '/assets/workbench/activities.png', url: '/pages/module/index?id=activities' }
    ]
  }
];
const TOOLS = GROUPS.flatMap(group => group.tools);
const applicationGroups = GROUPS.map(group => ({
  ...group,
  tools: group.tools.map(tool => ({ ...tool, arrivalDelay: TOOLS.indexOf(tool) * 75 }))
}));
Page(require('../../utils/member-page')({
  tabArrivalEnd(event) {
    if (event.target.id === event.currentTarget.id && event.detail.animationName === 'imc-tab-arrive') this.selectComponent('#quick-guide')?.align();
  },
  assistantHeaderLayout(event) {
    this.selectComponent('#assistant-bubble')?.setHeaderBottom(event.detail.bottom);
    this.selectComponent('#quick-guide')?.align();
  },
  data: { applicationGroups },

  onHide() { this.setData({ tabInView: false }); },
  onShow() {
    this.setData({ tabInView: true });
    const tabBar = typeof this.getTabBar === 'function' && this.getTabBar();
    if (tabBar) tabBar.setData({ selected: 1 });
  },

  openTool(event) {
    const data = event.currentTarget.dataset;
    const tool = TOOLS.find(item => item.id === data.id);
    if (!tool) return;
    // Start only the selected page's first read while native navigation is running.
    const firstRead = {
      weekly:()=>require('../../services/weekly').call('list',{offset:0}),
      knowledge:()=>require('../../services/knowledge').call('list',{view:'all',query:'',category:'',offset:0}),
      finance:()=>require('../../services/finance').call('list'),
      leave:()=>require('../../services/access').leave({action:'leaveList',offset:0}),
      'lab-equipment':()=>require('../../services/equipment').loadAll()
    };
    if (firstRead[tool.id]) Promise.resolve().then(firstRead[tool.id]).catch(()=>{});

    wx.navigateTo({
      url: tool.url,
      fail() {
        wx.showToast({ title: '页面打开失败，请重试', icon: 'none' });
      }
    });
  }
}));
