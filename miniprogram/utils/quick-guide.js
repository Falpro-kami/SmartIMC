const access = require('../services/access');

function stepsFor(member) {
  if (!access.can(member, 'equipment.read')) return [];
  const roles = member.roles || [];
  const steps = [];
  const add = (tab, target, title, text) => steps.push({ tab, target, title, text });
  add('index', 'messages', '从这里查看消息', '周报催交、团队公告和审批进展都会出现在消息里。点开一条提醒，可以查看相关内容。');
  add('workbench', 'weekly', '工作台里的周报', access.can(member, 'weekly.manage')
    ? '从这里发布周报，设置提交时限和循环计划，也可以查看团队提交情况。'
    : access.can(member, 'weekly.read.team') ? '从这里查看本期周报，进入「团队提交」可以查看成员的提交情况。'
    : '打开本期周报，查看提交时间，填写后提交。错过截止时间也可以从历史周报补交。');
  add('workbench', 'approvals', '在一处跟进申请', roles.includes('leader')
    ? '成员指定你审批的请假申请会进入「待我审批」。处理后可以在「我已审批」回看。'
    : '你发起的流程会归入「我的申请」。需要你处理的事项在「待我审批」，处理完可在「我已审批」回看。');
  if (roles.includes('finance_admin')) add('workbench', 'finance', '核验报销', '打开财务报销，查看待核验的单据及附件，按流程处理。');
  if (roles.includes('academic_admin')) add('workbench', 'weekly-sharing', '审核每周分享', '进入每周分享，可以查看成员提交的分享并处理待审批事项。');
  if (roles.includes('five_s_admin')) add('workbench', 'lab-equipment', '查询设备台账', '开展 5S 检查时，可以在这里核对设备编号、存放位置和使用状态。');
  add('workbench', 'knowledge', '找到团队资料', '在团队知识库查找已有资料，也可以上传文件，供其他成员查阅。');
  add('profile', 'profile', '完善你的个人资料', '设置头像、电话和邮箱。填写有效邮箱后，团队消息也可以通过邮件送达。');
  if (access.can(member, 'members.manage')) add('profile', 'members', '管理成员与权限', '在这里审核入组申请、调整成员身份。变更前可以先查看对方的当前权限。');
  add('profile', 'replay', '以后从这里再看', '在底部打开「我的」，点击「使用导览」，就能按你当时的权限重新走一遍。');
  return steps;
}
module.exports = { stepsFor };
