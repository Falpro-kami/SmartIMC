const access = require('../services/access');
const { reviewerId } = require('../config/sharing');

const moduleUrl = id => '/pages/module/index?id=' + id;
const direct = page => '/pages/' + page;
const permission = key => member => access.can(member, key);
const role = key => member => (member.roles || []).includes(key);
const flow = (id, tab, target, url, title, text, allowed) => ({id, tab, target, url, title, text, allowed});
const flows = [
  flow('inbox','index','messages',direct('messages/index'),'从消息找到事项','打开收件箱，从一条提醒进入对应的业务。'),
  flow('notice','index','announcement',moduleUrl('announcements'),'阅读团队公告','进入公告列表，查看置顶安排和影响范围。'),
  flow('notice-publish','index','announcement',moduleUrl('announcements'),'发布团队公告','填写公告，核对可见范围并预演发布。',permission('announcements.manage')),
  flow('notice-update','index','announcement',moduleUrl('announcements'),'发布更新公告','成员下次打开小程序时会收到一次弹窗。',permission('announcements.manage')),
  flow('presence','index','presence',direct('index/index'),'点击头像切换工作状态','点首页左上角自己的头像，试选「在位」「出差」或「下班」。这次选择仅供演练。'),
  flow('report','workbench','weekly',moduleUrl('weekly'),'填写并提交周报','从本期卡片进入表单，试填一条进展，再预览提交。'),
  flow('report-review','workbench','weekly',moduleUrl('weekly'),'查看团队提交','查看提交分布，再打开一条成员明细。',permission('weekly.read.team')),
  flow('report-publish','workbench','weekly',moduleUrl('weekly'),'发布周报周期','选模板，设置两个时间节点，再试一次循环发布。',permission('weekly.manage')),
  flow('print','workbench','print',direct('print/index'),'使用文件打印','查看设备状态，选择示例文件并核对打印设置，全程不出纸。'),
  flow('leave','workbench','leave',direct('leave/index'),'请假并跟踪进度','填写假期和事由，查看提交后的状态。'),
  flow('leave-schedule','workbench','leave',direct('leave/index'),'查看团队请假安排','打开团队安排，查看已准假的成员和时段。',role('leader')),
  flow('track','workbench','approvals',direct('approvals/index'),'跟踪我的申请','从「我的申请」找到自己发起的业务，查看由谁处理。'),
  flow('approve','workbench','approvals',direct('approvals/index'),'审批成员请假','在「待我审批」里处理分配给本人的申请。',role('leader')),
  flow('expense','workbench','finance',moduleUrl('finance'),'提交费用报销','用一张预置发票走完材料核对和报销提交。'),
  flow('expense-overview','workbench','finance',moduleUrl('finance'),'查看团队报销进度','按周查看团队报销，点开一笔记录核对金额和办理阶段。',role('leader')),
  flow('verify','workbench','finance',moduleUrl('finance'),'核验报销材料','从财务管理入口核对成员的票据并登记进度。',role('finance_admin')),
  flow('library','workbench','knowledge',direct('knowledge/index'),'检索和使用团队资料','从知识库选择资料，再查看它的简介和附件。'),
  flow('drive','workbench','knowledge',direct('knowledge/index'),'上传团队云盘文件','打开团队云盘，选一份预置文件，查看上传后的文件卡片。'),
  flow('share','workbench','weekly-sharing',moduleUrl('weekly-sharing'),'值班分享投稿','从分享广场进入排班，再为自己的值班填写投稿。'),
  flow('share-schedule','workbench','weekly-sharing',moduleUrl('weekly-sharing'),'查看团队分享排班','查看值班人与任务完成情况。',role('leader')),
  flow('share-review','workbench','weekly-sharing',moduleUrl('weekly-sharing'),'审批每周分享','打开一份待审投稿，查看内容后给出意见。',role('academic_admin')),
  flow('contest','workbench','ai-challenge',moduleUrl('ai-challenge'),'报名并提交参赛作品','从开放赛事进入报名，核对队伍后提交示例作品。'),
  flow('contest-progress','workbench','ai-challenge',moduleUrl('ai-challenge'),'查看参赛队伍进度','从赛事报名页查看各队报名及交作品状态。',role('leader')),
  flow('contest-manage','workbench','ai-challenge',moduleUrl('ai-challenge'),'管理挑战赛','核对赛事安排和说明材料，预演发布。',m => role('academic_admin')(m) && m.id === reviewerId),
  flow('device','workbench','lab-equipment',direct('equipment/index'),'查询设备位置和状态','从示例台账选择设备，核对位置与使用状态。'),
  flow('chat','profile','assistant',direct('assistant/index'),'用助手查询资料','打开助手，输入一个设备问题，再查看示例回答的引用。'),
  flow('contact','profile','profile',direct('profile/edit'),'个人资料在哪里填写','点开个人资料，看看年级、电话和通知邮箱的填写位置。'),
  flow('directory','profile','directory',direct('team-members/index'),'查找成员联系方式','进入团队名录，查看成员年级、工作状态、电话和邮箱。'),
  flow('settings','profile','settings',direct('settings/index'),'调整个人偏好','进入通用设置，试用助手气泡和界面动效两个开关。'),
  flow('members','profile','members',direct('members/index'),'审核新成员入组','核对申请人，按岗位授予角色，再确认入组。',permission('members.manage')),
  flow('backup','profile','backup',moduleUrl('data-backup'),'查看与导出备份','从备份记录核对范围，体验导出流程。',permission('members.manage')),
  flow('expiry','profile','expiry',moduleUrl('service-expiry'),'查看云服务到期提醒','核对服务状态、到期日期和续费安排。',permission('members.manage'))
];
const ending = { id:'finish', tab:'profile', target:'replay', title:'以后从这里重新查看', text:'点击底部「我的」，再点「使用导览」，就能按当前权限重新练习。' };
function available(member) {
  const memberTasks = ['report', 'expense', 'share', 'contest', 'drive'];
  return access.can(member,'equipment.read') ? flows.filter(f => (!f.allowed || f.allowed(member)) &&
    !(role('leader')(member) && memberTasks.includes(f.id))).map(f =>
      f.id === 'contact' && role('leader')(member) ? { ...f, text: '点开个人资料，看看电话和通知邮箱的填写位置。' } : f) : [];
}
function stepsFor(member) {
  const list = available(member);
  return list.length ? list.map(({id,tab,target,title,text,url}) => ({id,tab,target,title,text,url})).concat(ending) : [];
}
function routeMatches(id, route, options) {
  const item = flows.find(f => f.id === id);
  if (options.nested === '1' && ((id === 'device' && route === 'pages/equipment/detail') || (['track','approve'].includes(id) && route === 'pages/leave/index'))) return true;
  return !!item && item.url === '/' + route + (route === 'pages/module/index' ? '?id=' + options.id : '');
}
// Public rehearsal can only mount these member exercises, never a privileged flow.
const publicGroups = [
  {title:'日常协作', items:[['notice','团队公告'],['inbox','消息'],['report','周报'],['leave','请假'],['track','我的申请'],['expense','财务报销']]},
  {title:'资料与学习', items:[['library','团队知识库'],['drive','团队云盘'],['share','每周分享'],['contest','AI 挑战赛'],['device','实验室设备'],['chat','IMC 助手']]}
];
const demoGroups = publicGroups.map(group => ({
  title:group.title,
  items:group.items.map(([id,name]) => {
    const flow = flows.find(item => item.id === id && !item.allowed);
    const icon = {notice:'ui/file-primary', inbox:'ui/mail-neutral', drive:'ui/folder-primary', chat:'ui/chat-primary'}[id];
    return {id, name, text:flow.text, url:flow.url, icon:'/assets/' + (icon || 'workbench/' + flow.target) + '.png', smallIcon:!!icon};
  })
}));
const demos = demoGroups.flatMap(group => group.items);
function demoFlow(origin, route, options) {
  const id = options.practice;
  if (!demos.some(item => item.id === origin) || !routeMatches(id, route, options)) return;
  if (options.nested === '1') {
    const links = {inbox:['notice','report'], track:['track'], device:['device'], chat:['device']};
    if (!links[origin]?.includes(id)) return;
  } else if (id !== origin) return;
  return demos.find(item => item.id === id);
}
module.exports = { stepsFor, available, routeMatches, demoGroups, demos, demoFlow };
