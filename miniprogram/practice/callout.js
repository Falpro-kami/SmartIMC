// Short verbs describe the next action on the actual highlighted control.
const actions = {
  eventName:'填写赛事名称', eventCover:'选择封面', eventIntro:'上传介绍文件', groupName:'填写组名',
  leaveReason:'填写请假事由', updateNote:'填写原因', send:'点击发送',
  toggleSchedule:'查看团队安排', changeFilter:'点这里看未读', toggleMessage:'点开消息', openMessage:'查看关联事项',
  choosePrint:'选择示例文件', enlarge:'放大预览', closePreview:'收起预览', confirmPrint:'演练确认打印', newUpdate:'点这里发布更新',
  selectAnnouncement:'点开公告', newAnnouncement:'点这里写公告', saveAnnouncement:'点击发布',
  enterPeriod:'点这里填周报', teamFromList:'查看团队提交', toggleTeamContent:'点开成员周报',
  newPeriod:'点这里发布', savePeriod:'点击保存', openApproval:'查看申请详情',
  openAction:'点这里审批', confirmAction:'确认处理', newRequest:'点这里申请',
  submit:'点击提交', startForm:'点这里报销', openClaim:'查看报销详情', saveProgress:'保存处理进度',
  chooseFilter:'选择团队云盘', open:'点开资料', uploadDriveFiles:'点击上传', previewFile:'查看附件',
  schedule:'查看值班安排', openTask:'点开分享任务', review:'点这里审核',
  openEvent:'点开比赛', editEvent:'点这里发布', saveEvent:'点击发布', register:'确认报名',
  changeTab:'点这里报名', chooseWork:'选择作品', submitWork:'提交作品', openDetail:'查看设备详情',
  input:'在这里提问', openSource:'查看引用来源', contactFields:'联系方式填在这里',
  changeAssistantBubble:'点这里切换', changeMotion:'点这里切换动效', openEditor:'点开成员资料', saveMember:'保存成员权限',
  downloadBackup:'下载备份', exportBackup:'导出备份'
};
const entries = {
  presence:'点头像换状态', messages:'点这里看消息', announcement:'查看团队公告', weekly:'进入周报', leave:'进入请假',
  approvals:'查看申请与审批', finance:'进入报销', knowledge:'进入知识库',
  'weekly-sharing':'进入每周分享', 'ai-challenge':'进入挑战赛', 'lab-equipment':'查看设备台账',
  assistant:'打开助手', profile:'查看个人资料', directory:'查看成员名录', settings:'进入设置',
  members:'进入成员管理', backup:'查看备份', expiry:'查看到期时间', replay:'从这里重看'
};
function actionLabel(focus, flow) {
  if (focus === 'changeTab' && flow === 'contest-progress') return '查看报名队伍';
  if (focus === 'open' && flow === 'drive') return '点开云盘文件';
  return actions[focus] || '';
}
// Geometry uses viewport pixels. Keep the chip clear of its target and the fixed guide header.
function place(rect, label, width, height, topLimit = 0, exclude) {
  const margin = 6, gap = 8, h = 26, w = 22 + 14 * Array.from(label).length;
  if (!label || !(rect.width > 0 && rect.height > 0) || w > width - 2 * margin) return null;
  const left = Math.max(margin, rect.left), right = Math.min(width-margin, rect.right);
  const top = Math.max(topLimit+margin, rect.top), bottom = Math.min(height-margin, rect.bottom);
  if (right <= left || bottom <= top) return null;
  const clamp = (v,min,max) => Math.max(min,Math.min(v,max));
  const cx = (left+right)/2, cy = (top+bottom)/2;
  const x = clamp(cx-w/2,margin,width-margin-w), y = clamp(cy-h/2,topLimit+margin,height-margin-h);
  const candidates = [
    ['right',rect.right+gap,y], ['left',rect.left-gap-w,y],
    ['above',x,rect.top-gap-h], ['below',x,rect.bottom+gap]
  ];
  for (const [side,l,t] of candidates) {
    if (l<margin || t<topLimit+margin || l+w>width-margin || t+h>height-margin) continue;
    if (exclude && l<exclude.right && l+w>exclude.left && t<exclude.bottom && t+h>exclude.top) continue;
    const offset = side==='left' || side==='right' ? clamp(cy-t,5,h-5) : clamp(cx-l,6,w-6);
    return {side,style:'left:'+Math.round(l)+'px;top:'+Math.round(t)+'px;width:'+w+'px;',arrow:
      (side==='left'||side==='right'?'top:':'left:')+Math.round(offset)+'px;'};
  }
  return null;
}
module.exports = {actionLabel, entryLabel:target=>entries[target] || '点这里进入', place};
