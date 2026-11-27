const test = require('node:test');
const assert = require('node:assert/strict');
const dbFactory = require('./helpers/memory-db');
const createChallenge = require('../cloudfunctions/weeklySharing/challenge-service');
const p = require('../cloudfunctions/weeklySharing/challenge-policy');
const access = require('../cloudfunctions/weeklySharing/access');
const messages = require('../cloudfunctions/memberAccess/messages');
const id = n => 'user_' + String(n).repeat(32), A = id(1), B = id(2), C = id(3), CHEN = id(4), SUPER = id(5), ADMIN = id(6), GAO = p.GAO;
const EID = 'ce_' + 'a'.repeat(32), END = Date.parse('2026-12-01T23:59:00+08:00');
const rejected = (promise, code) => assert.rejects(promise, error => error.businessCode === code);
function fixture() {
  let now = END - 86400000;
  const active = roles => ({ teamId: 'IMC', status: 'active', roles });
  const db = dbFactory({teamMembers:{[GAO]:active(['academic_admin']),[A]:active([]),[B]:active([]),[C]:active([]),[CHEN]:active([]),[SUPER]:active(['super_admin']),[ADMIN]:active(['academic_admin'])},
    userProfiles:Object.fromEntries([GAO,A,B,C,CHEN,SUPER].map((id,n)=>[id,{name:'成员'+n}])),
    challengeSettings:{IMC:{teacherId:CHEN}},
    challengeEvents:{[EID]:{teamId:'IMC',status:'published',name:'测试赛事',startMs:now-1000,endMs:END,createdMs:now,groupCount:0,workCount:0,revision:1,cover:{id:'cover'},intro:{id:'intro'}}},
    teamSync:{IMC:{home:'h',weekly:'w',messages:'m',approvals:'a',members:'u'}}}, { rejectNullFieldUpdates: true });
  const storage = {}, service = createChallenge(db,{},access,()=>now,storage);
  const call = (who,action,data={}) => service.dispatch(who,{eventId:EID,...data,action});
  const own = async (who=A) => (await call(who,'get')).myTeam;
  const signup = (who=A,memberIds=[B],name='小组',revision=0) => call(who,'register',{memberIds,name,revision});
  const review = async (decision='approved',who=GAO) => {const team=await own();return call(who,'reviewRegistration',{groupId:team.id,revision:team.revision,decision});};
  const cancel = async (who=A,reason='时间安排冲突',requestId='a'.repeat(32)) => {const team=await own(who);return call(who,'cancelRegistration',{groupId:team.id,revision:team.revision,reason,requestId});};
  const decide = async (decision='approved',who=ADMIN) => {const team=await own();return call(who,'reviewCancellation',{groupId:team.id,revision:team.revision,requestId:team.cancellation.requestId,decision});};
  const scores = text => {
    const fileId='cf_'+'e'.repeat(32);storage.read=async()=>Buffer.from(text);
    db.put('challengeFiles',fileId,{teamId:'IMC',eventId:EID,ownerId:GAO,kind:'scores',status:'ready',name:'scores.csv',ext:'csv',size:Buffer.byteLength(text),fileID:'score-file'});
    return fileId;
  };
  return {db,call,own,signup,review,cancel,decide,scores,setTime:ms=>{now=ms;}};
}

test('报名成功通知组长与勾选成员，初次报名待审核且仅高创能审核', async () => {
  const f=fixture();await f.signup();const team=await f.own();
  assert.equal(team.registrationState,'pending');assert.deepEqual(team.memberIds,[B]);
  const inbox=messages(f.db,access);
  for(const who of [A,B])assert.equal((await inbox.list(who,{})).messages.filter(m=>m.title==='AI挑战赛报名成功').length,1);
  for(const who of [C,SUPER])assert.equal((await inbox.list(who,{})).messages.length,0);
  for(const who of [A,B,CHEN,SUPER])await rejected(f.review('approved',who),'FORBIDDEN');
  await f.review();assert.equal((await f.own()).registrationState,'approved');
  assert.equal((await inbox.list(B,{})).messages.some(m=>m.title==='AI挑战赛报名审核通过'),true);
});

test('未通过前队长填写理由后也需学术管理员批准；重复请求不重复扣人数或发消息，成员可重新报名', async () => {
  const f=fixture();await f.signup();const team=await f.own();
  await rejected(f.cancel(B),'FORBIDDEN');await rejected(f.cancel(A,'  '),'INVALID_INPUT');
  const data={groupId:team.id,revision:team.revision,reason:'退出本次比赛',requestId:'a'.repeat(32)};
  await f.call(A,'cancelRegistration',data);await f.call(A,'cancelRegistration',data);
  assert.equal((await f.own()).cancellation.state,'pending');
  assert.equal(f.db.rows('challengeEvents')[0].groupCount,1);
  const inbox=messages(f.db,access), notice=(await inbox.list(ADMIN,{})).messages.find(m=>m.title==='AI挑战赛取消报名待审批');
  assert.ok(notice); assert.match((await inbox.read(ADMIN,{id:notice.id},false)).url,/view=cancellations$/);
  assert.equal((await f.call(GAO,'get')).event.canApproveCancellation,true);
  const queue=await f.call(ADMIN,'cancellations');assert.equal(queue.requests.length,1);
  assert.equal(queue.requests[0].cancellation.reason,data.reason);
  for(const field of ['participantIds','memberNames','work']) assert.equal(field in queue.requests[0],false);
  await rejected(f.call(ADMIN,'teams'),'FORBIDDEN');await rejected(f.call(B,'cancellations'),'FORBIDDEN');
  await f.decide(); assert.equal((await f.call(ADMIN,'cancellations')).requests.length,0);
  assert.equal(await f.own(),null);assert.equal(f.db.rows('challengeEvents')[0].groupCount,0);
  assert.equal(f.db.rows('challengeAudit').filter(x=>x.action==='team.cancel').length,1);
  assert.equal(f.db.rows('challengeTeams')[0].cancellation.reason,data.reason);
  await f.signup(B,[A],'小组');assert.equal(f.db.rows('challengeEvents')[0].groupCount,1);
});

test('报名审核未通过后可以修改重新提交，取消仍需审批', async () => {
  const f=fixture();await f.signup();await f.review('rejected');
  let team=await f.own();assert.equal(team.registrationState,'rejected');
  await f.signup(A,[C],'修改组',team.revision);assert.equal((await f.own()).registrationState,'pending');
  await f.review('rejected');await f.cancel();assert.equal((await f.own()).registrationState,'rejected');await f.decide();assert.equal(await f.own(),null);
});

test('已通过的组长勾选调整成员无需重审，保留作品并通知新增与移出成员', async () => {
  const f=fixture();await f.signup();await f.review();let team=await f.own();
  const stored=f.db.rows('challengeTeams')[0],work={file:{id:'cf_'+'f'.repeat(32),name:'作品.pdf',size:10,ext:'pdf'},version:1};
  f.db.put('challengeTeams',team.id,{...stored,work});
  await f.signup(A,[C],'小组',team.revision);team=await f.own();
  assert.equal(team.registrationState,'approved');assert.equal(team.work.file.name,'作品.pdf');assert.deepEqual(team.memberIds,[C]);
  assert.equal(await f.own(B),null);assert.equal((await f.own(C)).id,team.id);
  const inbox=messages(f.db,access);
  assert.equal((await inbox.list(C,{})).messages.some(m=>m.title==='AI挑战赛组内成员已更新'),true);
  assert.equal((await inbox.list(B,{})).messages.some(m=>m.title==='AI挑战赛组内成员已调整'),true);
  await f.cancel();assert.equal((await f.own()).cancellation.state,'pending');
});

test('通过后申请取消先保留报名，学术管理员批准后才释放成员、人数和作品读取资格', async () => {
  const f=fixture();await f.signup();await f.review();const team=await f.own();
  f.db.put('challengeTeams',team.id,{...f.db.rows('challengeTeams')[0],work:{file:{id:'file'},version:1}});
  f.db.put('challengeEvents',EID,{...f.db.rows('challengeEvents')[0],workCount:1});
  await f.cancel();let current=await f.own();assert.equal(current.cancellation.state,'pending');assert.equal(current.canEdit,false);
  assert.equal(f.db.rows('challengeEvents')[0].groupCount,1);
  await rejected(f.signup(C,[B],'抢占成员'),'ALREADY_REGISTERED');
  for(const who of [A,B,CHEN,SUPER])await rejected(f.decide('approved',who),'FORBIDDEN');
  const data={groupId:current.id,revision:current.revision,requestId:current.cancellation.requestId,decision:'approved'};
  await Promise.all([f.call(ADMIN,'reviewCancellation',data),f.call(ADMIN,'reviewCancellation',data)]);
  assert.equal(await f.own(),null);assert.equal(f.db.rows('challengeEvents')[0].groupCount,0);assert.equal(f.db.rows('challengeEvents')[0].workCount,0);
  assert.equal(p.owns(f.db.rows('challengeTeams')[0],A),false);
  assert.equal(f.db.rows('challengeAudit').filter(x=>x.action==='team.cancel').length,1);
  await f.signup(C,[B],'小组');assert.equal(f.db.rows('challengeEvents')[0].groupCount,1);
});

test('取消申请被驳回仍保留通过状态，可重新填写理由申请，旧审批不能处理新申请', async () => {
  const f=fixture();await f.signup();await f.review();await f.cancel();const old=await f.own();
  await f.decide('rejected');let team=await f.own();assert.equal(team.registrationState,'approved');assert.equal(team.cancellation.state,'rejected');
  await f.cancel(A,'新的取消理由','b'.repeat(32));team=await f.own();
  await rejected(f.call(ADMIN,'reviewCancellation',{groupId:old.id,revision:old.revision,requestId:old.cancellation.requestId,decision:'approved'}),'CONFLICT');
  assert.equal(team.cancellation.reason,'新的取消理由');await f.decide();assert.equal(await f.own(),null);
});

test('取消审计失败时事务回滚成员占位、报名计数和消息', async () => {
  const f=fixture();await f.signup();const before=f.db.rows('teamMessages').length;
  f.db.failNextWrite('challengeAudit');await assert.rejects(f.cancel());
  assert.equal((await f.own()).registrationState,'pending');assert.equal(f.db.rows('challengeEvents')[0].groupCount,1);
  assert.equal(f.db.rows('teamMessages').length,before);
  await rejected(f.signup(C,[B],'其他组'),'ALREADY_REGISTERED');
});

test('已有报名无审核记录时显示待审核，不自动认定通过；成绩公布后禁止取消', async () => {
  const f=fixture();await f.signup();const stored=f.db.rows('challengeTeams')[0];delete stored.registrationState;
  f.db.put('challengeTeams',stored._id,stored);assert.equal((await f.own()).registrationState,'pending');
  await f.review();
  await f.cancel();assert.equal((await f.own()).cancellation.state,'pending');
  f.db.put('challengeEvents',EID,{...f.db.rows('challengeEvents')[0],results:{entries:[],headers:[],file:{id:'scores'},revision:1}});
  await rejected(f.decide(),'LOCKED');
});

test('成绩仅包含审核通过且未取消的报名组，未处理报名或取消申请时禁止公布', async () => {
  const f=fixture();await f.signup();await f.review();await f.cancel();await f.decide();
  await f.signup(C,[],'小组');f.setTime(END);
  const fileId=f.scores('组名,总分,位次\n小组,95,1');
  await rejected(f.call(GAO,'publishResults',{fileId,revision:0}),'REGISTRATION_PENDING');
  const team=await f.own(C);await f.call(GAO,'reviewRegistration',{groupId:team.id,revision:team.revision,decision:'approved'});
  await f.call(GAO,'publishResults',{fileId,revision:0});
  const results=(await f.call(B,'get')).event.results;
  assert.equal(results.entries.length,1);assert.equal(results.entries[0].groupName,'小组');
});

test('成绩读表之后新产生取消申请时，事务检查报名版本并拒绝发布旧名单', async () => {
  const f=fixture();await f.signup();await f.review();f.setTime(END);
  const fileId=f.scores('组名,总分,位次\n小组,95,1');
  const transaction=f.db.runTransaction.bind(f.db);let changed=false;
  f.db.runTransaction=async callback=>{if(!changed){changed=true;await f.cancel();}return transaction(callback);};
  await rejected(f.call(GAO,'publishResults',{fileId,revision:0}),'CONFLICT');
  assert.equal(f.db.rows('challengeEvents')[0].results,undefined);
  assert.equal((await f.own()).cancellation.state,'pending');
});
