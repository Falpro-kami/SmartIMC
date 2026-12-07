const { randomUUID } = require('node:crypto');
const { validAddress } = require('./smtp');
const get = async ref => {
  const result = await ref.get();
  return Array.isArray(result.data) ? result.data[0] : result.data;
};

function addressed(row, member) {
  if (!member || member.teamId !== 'IMC' || member.status !== 'active' || row.teamId !== 'IMC' ||
      row.deletedBy?.includes(member._id)) return false;
  const key = row.recipientKey;
  if (member.roles?.includes('leader')) return key === member._id && ['leave', 'member_change'].includes(row.kind);
  if (Array.isArray(key)) return key.includes(member._id);
  if (key === member._id) return true;
  const roles = member.roles || [];
  if (key === 'role:sharing_reviewer') return roles.includes('academic_admin') &&
    member._id === 'user_1db996e0b87233a509a73b4bd6434874';
  return ['academic_admin', 'finance_admin', 'super_admin'].some(role => key === 'role:' + role && roles.includes(role));
}

async function audience(db, row) {
  if (Array.isArray(row.recipientKey)) return [...new Set(row.recipientKey)];
  if (typeof row.recipientKey !== 'string') return [];
  if (!row.recipientKey.startsWith('role:')) return [row.recipientKey];
  let after = '';
  const members = [];
  for (;;) {
    const {data} = await db.collection('teamMembers').where({teamId:'IMC', status:'active',
      ...(after ? {_id:db.command.gt(after)} : {})}).orderBy('_id','asc').limit(100).get();
    members.push(...data.filter(member => addressed(row, member)).map(member => member._id));
    if (data.length < 100) return members;
    after = data.at(-1)._id;
  }
}

module.exports = function delivery(db, send, clock = Date.now) {
  const messages = db.collection('teamMessages');
  async function deliver(row, onlyMember, since) {
    const initial = row.mailPending || (onlyMember ? [onlyMember] : await audience(db, row)).map(id => ({id}));
    const token = randomUUID();
    const claim = await db.runTransaction(async tx => {
      const ref = tx.collection('teamMessages').doc(row._id);
      const fresh = await get(ref);
      if (!fresh || fresh.mailDue > clock() || fresh.mailDone) return {};
      const pending = fresh.createdMs < since ? [] : (fresh.mailPending || initial).filter(item => !onlyMember || item.id === onlyMember);
      const target = pending.find(item => !(item.after > clock()));
      if (!target) {
        await ref.update({data:pending.length ? {mailDue:Math.min(...pending.map(p => p.after))} :
          {mailDone:true, mailDue:Number.MAX_SAFE_INTEGER, mailPending:[]}});
        return {};
      }
      const member = await get(tx.collection('teamMembers').doc(target.id));
      const profile = addressed(fresh, member) && await get(tx.collection('userProfiles').doc(target.id));
      await ref.update({data:{mailToken:token, mailDue:clock()+120000, mailPending:pending}});
      return {target, email:validAddress(profile?.email) ? profile.email : '',
        title:fresh.title, body:fresh.kind === 'member_change' ? (fresh.body || '').replace(/超级管理员/g,'系统管理员') : fresh.body};
    });
    const work = claim.result || claim;
    if (!work.target) return;
    let failed = false;
    if (work.email) {
      try { await send(work.email, work.title, work.body || '', row._id + ':' + work.target.id); }
      catch { failed = true; console.warn('Message mail retry', row._id); }
    }
    await db.runTransaction(async tx => {
      const ref = tx.collection('teamMessages').doc(row._id);
      const fresh = await get(ref);
      if (fresh?.mailToken !== token) return;
      const pending = fresh.mailPending.filter(p => p.id !== work.target.id);
      if (failed) {
        const attempts = (work.target.attempts || 0) + 1;
        pending.push({id:work.target.id, attempts, after:clock() + Math.min(3600000,60000 * 2 ** Math.min(6,attempts))});
      }
      await ref.update({data:{mailPending:pending, mailToken:'', mailDone:!pending.length,
        ...(work.email && !failed ? {mailAcceptedMs:clock(),mailAcceptedCount:(fresh.mailAcceptedCount || 0)+1} : {}),
        mailDue:pending.length ? Math.min(...pending.map(p => p.after || clock())) : Number.MAX_SAFE_INTEGER}});
    });
  }
  return async function run(since, onlyMember, queued) {
    const cmd = db.command, stop = clock() + 35000;
    const filter = {teamId:'IMC', createdMs:cmd.gte(since)};
    if (onlyMember && !queued) {
      const member = await get(db.collection('teamMembers').doc(onlyMember));
      if (!member || member.status !== 'active' || member.teamId !== 'IMC') return {ok:true, handled:0};
      const keys = [onlyMember, 'role:academic_admin','role:finance_admin','role:super_admin','role:sharing_reviewer'];
      if (member.roles?.includes('leader')) {
        filter.recipientKey = onlyMember;
        filter.kind = cmd.in(['leave', 'member_change']);
      } else filter.recipientKey = cmd.in(keys.filter(recipientKey => addressed({teamId:'IMC',recipientKey},member)));
    }
    let handled = 0;
    do {
      if (await get(db.collection('teamSecurity').doc('business-reset'))) break;
      const query = queued ? {teamId:'IMC', mailDue:cmd.lte(clock()), ...(Array.isArray(queued) ? {_id:cmd.in(queued)} : {})}
        : cmd.and([filter,cmd.or([{mailDue:cmd.exists(false)}, {mailDue:cmd.lte(clock())}])]);
      const {data} = await messages.where(query).orderBy(queued ? 'mailDue' : 'createdMs','asc').limit(4).get();
      if (!data.length) break;
      await Promise.all(data.map(row => deliver(row, onlyMember, since)));
      handled += data.length;
    } while (clock() < stop && handled < 100);
    return {ok:true, handled};
  };
};
