const access = require('../services/access');
const { reviewerId } = require('../config/sharing');

// This dataset ships with the client. Practice screens never receive live records or file IDs.
const report = '2026年12月第1周周报';
const notice = '周三设备校准安排';
const device = '电子天平 · DEMO-008';
const manual = '电子天平校准记录.pdf';
const person = '示例成员小林';
const moduleUrl = id => '/pages/module/index?id=' + id;
const direct = page => '/pages/' + page;
const panel = (heading, hint, rows, action, field) => ({heading, hint, rows, action, field});
const input = (label, initial) => ({label, initial});
const choice = (label, options) => ({label, options});
const permission = key => member => access.can(member, key);
const role = key => member => (member.roles || []).includes(key);
const flow = (id, tab, target, url, title, text, screens, receipt, allowed) =>
  ({id, tab, target, url, title, text, screens, receipt, allowed});

const flows = [
  flow('inbox','index','messages',direct('messages/index'),'从消息找到事项','点亮的铃铛可以打开收件箱，试着从一条提醒找到对应周报。',[
    panel('周报待提交','点击这条未读提醒，展开消息。',[['关联周报',report],['提醒时间','周五 15:00']], '展开消息'),
    panel('本周周报即将截止','从展开的消息进入关联业务，核对需要办理的事项。',[['规定截止','周五 17:00'],['当前状态','待提交']], '查看相关内容')
  ],'已打开关联周报；这条示例消息已读。'),
  flow('notice','index','announcement',moduleUrl('announcements'),'阅读团队公告','进入公告列表，查看置顶安排和影响范围。',[
    panel(notice,'打开这条置顶公告。',[['发布人','示例管理员'],['范围','全体成员']], '阅读公告'),
    panel('仪器校准时间','核对公告里的设备和时段，再安排实验。',[['设备',device],['占用时间','周三 09:00–11:00']], '确认已了解')
  ],'已读完校准安排。'),
  flow('notice-publish','index','announcement',moduleUrl('announcements'),'发布团队公告','填写公告，核对可见范围并预演发布。',[
    panel('新公告','为实验室的设备校准安排填写公告内容。',[['标题',notice]],'预览公告',input('公告内容','周三上午进行设备校准，请提前安排实验。')),
    panel('确认公告','实际发布后，已入组成员会收到公告提醒。',[['可见范围','全体成员']],'发布示例公告')
  ],'示例公告已发布到练习列表。',permission('announcements.manage')),
  flow('report','workbench','weekly',moduleUrl('weekly'),'填写并提交周报','从本期卡片进入表单，试填一条进展，再预览提交。',[
    panel(report,'先核对规定提交时间和缺交截止时间。',[['按时提交','周一 09:00 至周五 17:00'],['缺交截止','周日 20:00']], '填写周报'),
    panel('本周进展','可修改下方的示例草稿，下一步查看提交内容。',[['示例附件',manual]],'预览周报',input('工作进展','完成电子天平校准并整理记录。')),
    panel('预览周报','核对刚才填写的进展后提交。',[['提交人',person]],'提交示例周报')
  ],'本期示例周报已提交。'),
  flow('report-review','workbench','weekly',moduleUrl('weekly'),'查看团队提交','查看提交分布，再打开一条成员明细。',[
    panel(report,'从周报进入团队提交。',[['应交','4 人'],['按时 / 晚交 / 缺交','2 / 1 / 1']], '团队提交'),
    panel('缺交成员','成员在缺交截止后补交，原缺交统计继续保留。',[['成员',person],['明细','缺交，已补交']], '核对统计')
  ],'已核对 4 人的示例提交统计。',permission('weekly.read.team')),
  flow('report-publish','workbench','weekly',moduleUrl('weekly'),'发布周报周期','选模板，设置两个时间节点，再试一次循环发布。',[
    panel('发布周报','选择本期采用的模板。',[['表单模板','实验进展周报'],['应交成员','示例小组 · 4 人']], '配置周期'),
    panel('发布设置','核对晚交起点和缺交截止，选择是否重复发布。',[['晚交起点','周五 17:00'],['缺交截止','周日 20:00']], '确认示例计划',choice('重复方式',['仅本期','每周重复']))
  ],'已生成示例周报计划。',permission('weekly.manage')),
  flow('leave','workbench','leave',direct('leave/index'),'请假并跟踪进度','填写假期和事由，查看提交后的状态。',[
    panel('发起请假','核对时段和审批人后填写事由。',[['时段','周四 14:00–17:00'],['审批人','示例领导']], '核对申请',input('请假事由','外出办理个人事务')),
    panel('核对请假单','提交后可从「我的申请」查看进度。',[['类型','事假']], '提交示例申请')
  ],'此示例请假单已进入待审批。'),
  flow('track','workbench','approvals',direct('approvals/index'),'跟踪我的申请','从「我的申请」找到自己发起的业务，查看由谁处理。',[
    panel('我的申请','打开一条请假记录。',[['申请事项','周四下午事假'],['状态','待审批']], '查看申请'),
    panel('办理进度','在这条记录里核对申请时间、当前环节及审批人。',[['申请人',person],['当前环节','等待示例领导审批']], '完成查看')
  ],'已查到示例申请的当前环节。'),
  flow('approve','workbench','approvals',direct('approvals/index'),'审批成员请假','在「待我审批」里处理分配给本人的申请。',[
    panel('待我审批','点开请假单，核对请假时段。',[['申请人',person],['时段','周四 14:00–17:00']], '打开审批'),
    panel('处理申请','选择处理意见，结果可以在「我已审批」里回看。',[['事由','外出办理个人事务']], '确认示例决定',choice('处理意见',['通过','拒绝']))
  ],'已将本次决定记入示例「我已审批」。',role('leader')),
  flow('expense','workbench','finance',moduleUrl('finance'),'提交费用报销','用一张预置发票走完材料核对和报销提交。',[
    panel('我的报销','核对发票金额和附件。',[['物品','电子天平校准砝码'],['发票','砝码发票.pdf'],['金额','168.00 元']], '填写报销用途',input('用途','用于仪器校准')),
    panel('核对报销材料','检查用途与金额后提交。',[['票据数量','1 张'],['金额','168.00 元']], '提交示例报销')
  ],'报销单已进入示例待核验队列。'),
  flow('verify','workbench','finance',moduleUrl('finance'),'核验报销材料','从财务管理入口核对成员的票据并登记进度。',[
    panel('待核验报销单','打开申请及其附件。',[['申请人',person],['金额','168.00 元']], '查看票据'),
    panel('核对原始材料','确认报销用途、票面金额和材料是否一致。',[['发票','砝码发票.pdf'],['用途','仪器校准']], '登记示例核验')
  ],'已完成这笔示例报销单的核验。',role('finance_admin')),
  flow('library','workbench','knowledge',direct('knowledge/index'),'检索和使用团队资料','从知识库选择资料，再查看它的简介和附件。',[
    panel('团队知识库','选择一个资料主题，打开匹配的条目。',[],'查看匹配条目',choice('资料主题',['设备校准','入组手续'])),
    panel('资料详情','在条目里核对简介，点击附件了解文件。',fields => fields['资料主题'] === '设备校准' ? [['标题','电子天平校准指南'],['附件',manual]] : [['标题','新成员入组指引'],['附件','入组说明.pdf']],'查看示例附件')
  ],'已找到对应条目并查看附件信息。'),
  flow('drive','workbench','knowledge',direct('knowledge/index'),'上传团队云盘文件','打开团队云盘，选一份预置文件，查看上传后的文件卡片。',[
    panel('团队云盘','点击上传，选择本次练习要放入云盘的文件。',[],'上传示例文件',choice('文件',['校准原始读数.csv','仪器说明书.pdf'])),
    panel('文件已上传','文件会出现在团队云盘，解析和索引的状态需在文件就绪后查看。',[['存放分区','团队云盘'],['上传者',person]],'查看文件卡片')
  ],'已打开示例云盘文件卡片。'),
  flow('share','workbench','weekly-sharing',moduleUrl('weekly-sharing'),'值班分享投稿','从分享广场进入排班，再为自己的值班填写投稿。',[
    panel('本周值班安排','轮到你时可打开本期投稿入口。',[['本周负责人',person],['本周主题','实验方法交流']], '填写投稿'),
    panel('值班投稿','检查分享题目和随附资料。',[['附件',manual]], '提交示例分享',input('分享题目','如何检查天平的重复性'))
  ],'这篇示例分享已提交审核。'),
  flow('share-review','workbench','weekly-sharing',moduleUrl('weekly-sharing'),'审批每周分享','打开一份待审投稿，查看内容后给出意见。',[
    panel('待审批投稿','检查投稿主题和附件。',[['投稿人',person],['题目','如何检查天平的重复性'],['附件',manual]],'确认示例审批',choice('审核意见',['通过','退回修改']))
  ],'已记录本次示例审核意见。',role('academic_admin')),
  flow('contest','workbench','ai-challenge',moduleUrl('ai-challenge'),'报名并提交参赛作品','从开放赛事进入报名，核对队伍后提交示例作品。',[
    panel('实验数据识别挑战赛','核对报名时间和赛题说明。',[['状态','报名开放'],['赛题','识别仪表读数']], '确认队伍',input('队名','量衡小队')),
    panel('队伍作品','核对队名与作品附件。',[['示例作品','仪表识别演示.zip']], '提交示例作品')
  ],'已为示例队伍登记作品。'),
  flow('contest-manage','workbench','ai-challenge',moduleUrl('ai-challenge'),'管理挑战赛','核对赛事安排和说明材料，预演发布。',[
    panel('发布赛事','先检查赛事说明和截止时间。',[['赛事名称','实验数据识别挑战赛'],['介绍文件','赛事说明.pdf'],['截止时间','周五 18:00']], '发布示例赛事')
  ],'示例赛事已开放报名。',m => role('academic_admin')(m) && m.id === reviewerId),
  flow('device','workbench','lab-equipment',direct('equipment/index'),'查询设备位置和状态','从示例台账选择设备，核对位置与使用状态。',[
    panel('设备台账','选择要查询的设备。',[],'打开设备详情',choice('设备',[device,'温湿度记录仪 · DEMO-015'])),
    panel('设备详情','实验前请确认存放位置和使用情况。',v => v['设备'] === device ? [['位置','称量室 A'],['状态','闲置'],['保管人',person]] : [['位置','环境实验室 B'],['状态','正在使用'],['使用人','示例成员小周']], '完成核对')
  ],'已核对所选设备的台账信息。'),
  flow('chat','profile','assistant',direct('assistant/index'),'用助手查询资料','选择一个预置问题，阅读答复并核对引用。',[
    panel('新建对话','选一个问题，看看如何核对助手回答。',[],'查看示例答复',choice('问题',['天平在哪里？','在哪里找校准方法？'])),
    panel('IMC助手','点击引用能回到资料来源。',v => v['问题'] === '天平在哪里？' ? [['答复','示例天平在称量室 A。'],['来源','设备台账 · DEMO-008']] : [['答复','请查看校准指南的附件。'],['来源',manual]], '查看示例来源')
  ],'已核对回答的来源。'),
  flow('contact','profile','profile',direct('profile/edit'),'完善个人资料','查看个人名片，为示例成员补上通知邮箱。',[
    panel('个人资料','填写邮箱后，业务消息可以转发到该邮箱。',[['姓名',person]], '保存示例资料',input('邮箱','lin@example.com'))
  ],'示例联系方式已保存。'),
  flow('directory','profile','directory',direct('team-members/index'),'查找成员联系方式','进入团队名录，核对成员状态、电话或邮箱。',[
    panel('团队成员','点选一张示例成员名片。',[['成员',person],['工作状态','出差']], '查看联系信息'),
    panel('成员名片','已完善的联系方式会显示在成员名下。',[['邮箱','lin@example.com'],['身份','成员']],'完成查看')
  ],'已找到示例成员的联系邮箱。'),
  flow('settings','profile','settings',direct('settings/index'),'调整个人偏好','在设置里找到助手气泡开关，预演显示或隐藏。',[
    panel('设置与帮助 · 通用','仅在练习里改变偏好设置。',[],'保存示例偏好',choice('显示 IMC 助手',['显示','隐藏']))
  ],'已记录本次练习的显示偏好。'),
  flow('members','profile','members',direct('members/index'),'审核新成员入组','核对申请人，按岗位授予角色，再确认入组。',[
    panel('待审核成员','先查看申请人信息，再选择身份。',[['申请人','示例成员小周'],['状态','待审核']], '核对角色',choice('授予角色',['成员','周报管理员'])),
    panel('确认入组','核对本次选择的角色后批准申请。',[['团队','IMC']], '批准示例申请')
  ],'示例成员已加入。',permission('members.manage')),
  flow('backup','profile','backup',moduleUrl('data-backup'),'查看与导出备份','从备份记录核对范围，体验导出流程。',[
    panel('备份记录','打开本次练习预置的加密备份。',[['名称','周五业务备份'],['记录','8 条记录 · 2 个附件']], '核对备份范围'),
    panel('备份详情','核对备份后可下载并导出。恢复时需要原备份密码。',[['文件','周五业务备份.imcbak']], '模拟导出')
  ],'示例备份已完成导出演练。',permission('members.manage')),
  flow('expiry','profile','expiry',moduleUrl('service-expiry'),'查看云服务到期提醒','核对服务状态、到期日期和续费安排。',[
    panel('云服务','阅读当前服务的到期提醒。',[['示例状态','运行中'],['距离到期','12 天'],['自动续费','关闭']],'确认已查看')
  ],'已查看示例云服务期限。',permission('members.manage'))
];
const ending = { id:'finish', tab:'profile', target:'replay', title:'以后从这里重新查看', text:'点击底部「我的」，再点「使用导览」，就能按当前权限重新练习。' };
function available(member) {
  return access.can(member,'equipment.read') ? flows.filter(f => !f.allowed || f.allowed(member)) : [];
}
function stepsFor(member) {
  const list = available(member);
  return list.length ? list.map(({id,tab,target,title,text,url}) => ({id,tab,target,title,text,url})).concat(ending) : [];
}
function routeMatches(id, route, options) {
  const item = flows.find(f => f.id === id);
  return !!item && item.url === '/' + route + (route === 'pages/module/index' ? '?id=' + options.id : '');
}
module.exports = { stepsFor, available, routeMatches };
