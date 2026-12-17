const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const scenes = require('../miniprogram/practice/scenes');
const { available, routeMatches } = require('../miniprogram/utils/quick-guide');
const memberAccess = require('../cloudfunctions/memberAccess/access');
const createInbox = require('../miniprogram/practice/inbox');
function view(data = {}) {
  return {
    data: { ...data },
    setData(patch) {
      for (const [path, value] of Object.entries(patch)) {
        const parts = path.split('.'),
          last = parts.pop();
        let object = this.data;
        for (const part of parts) object = object[part] ||= {};
        object[last] = value;
      }
    }
  };
}
const manager = memberAccess.present({
  _id: require('../miniprogram/config/sharing').reviewerId,
  teamId: 'IMC',
  status: 'active',
  roles: ['super_admin', 'weekly_admin', 'leader', 'academic_admin', 'finance_admin']
});
test('领导导览演练请假提醒和监督流程，省去普通成员的提交任务', async () => {
  const chief = memberAccess.present({_id:'chief',teamId:'IMC',status:'active',roles:['leader']});
  const flows = available(chief).map(row => row.id);
  for (const id of ['report-review','approve','share-schedule','contest-progress','expense-overview']) assert.ok(flows.includes(id));
  for (const id of ['report','share','contest','expense','drive']) assert.ok(!flows.includes(id));
  const demo = createInbox(true);
  const {messages} = await demo.messages(0);
  assert.deepEqual(messages.map(row => row.title),['请假待审批']);
  assert.match((await demo.openMessage(messages[0].id)).url,/leave\/index\?practice=approve/);
});
test('所有导览进入实际业务页，与真实模块使用同一个页面或组件模板', () => {
  const personal = available(memberAccess.present({_id:'member', teamId:'IMC', status:'active', roles:[]}));
  const flows = [...new Map([...personal, ...available(manager)].map(f => [f.id, f])).values()];
  assert.equal(flows.length, 32);
  assert.ok(personal.some(f=>f.id==='print'));
  assert.ok(!personal.some(f=>f.id==='notice-update'));
  assert.ok(flows.some(f=>f.id==='notice-update'));
  for (const flow of flows) {
    const [route, query] = flow.url.slice(1).split('?');
    assert.ok(routeMatches(flow.id, route, Object.fromEntries(new URLSearchParams(query))));
    const wxml = fs.readFileSync(require.resolve('../miniprogram/' + route + '.wxml'), 'utf8');
    if (flow.id === 'presence') {
      assert.equal(route, 'pages/index/index');
      assert.match(wxml, /<user-header id="guide-header"/);
      continue;
    }
    assert.match(wxml, /wx:if="{{membershipAllowed && \(!practiceFlow \|\| practiceReady\)}}"/);
    assert.doesNotMatch(wxml, /wx:elif="{{membershipAllowed}}"/);
    if (flow.id === 'inbox') continue;
    const page = view();
    scenes.mount(page, route, flow.id, false);
    let kind;
    if (route === 'pages/module/index') {
      kind = Object.entries({
        weeklyMode: 'weekly-reports',
        announcementsMode: 'team-announcements',
        sharingMode: page.data.sharingSchedule ? 'weekly-sharing' : 'sharing-feed',
        financeMode: 'finance-claims',
        challengeMode: 'ai-challenge'
      }).find(([key]) => page.data[key])?.[1];
      assert.ok(kind || page.data.adminMode);
    } else if (flow.id === 'chat') kind = 'assistant-panel';
    if (kind) {
      assert.ok(wxml.includes('<' + kind + ' practice-flow='));
      const component = view();
      scenes.mount(component, kind, flow.id, false);
      assert.ok(component.data.practiceHint, flow.id);
    } else assert.ok(page.data.practiceHint, flow.id);
  }
});
test('实际收件箱切换未读、展开、打开对应业务、已读、删除；另一场导览有完整独立数据', async () => {
  let page, destination;
  const adapter = createInbox();
  const throwing = new Proxy(
    {},
    {
      get() {
        throw Error('演练调用了真实服务');
      }
    }
  );
  vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/pages/messages/index.js'), 'utf8'), {
    clearTimeout, setTimeout,
    Page: (def) => {
      page = { ...view(def.data), ...Object.fromEntries(Object.entries(def).filter(([k]) => k !== 'data')) };
    },
    require: (name) =>
      name.endsWith('/access')
        ? throwing
        : name.endsWith('/member-page')
          ? (x) => x
          : require('../miniprogram/practice/coaching'),
    wx: {
      navigateTo: (e) => {
        destination = e.url;
        e.complete();
      },
      showModal: async () => ({ confirm: true }),
      showToast() {}
    }
  });
  const e = (id) => ({ currentTarget: { dataset: { id } } });
  page._practiceInbox = adapter;
  await page.onShow();
  assert.equal(page.data.visibleMessages.length, 3);
  page.changeFilter({ currentTarget: { dataset: { filter: 'unread' } } });
  assert.equal(page.data.visibleMessages.length, 2);
  await page.toggleMessage(e('report'));
  assert.ok(page.data.visibleMessages[0].expanded && page.data.visibleMessages[0].targetAvailable);
  page.openMessage(e('report'));
  assert.equal(destination, '/pages/module/index?id=weekly&practice=report&nested=1');
  await page.markRead(e('report'));
  assert.equal(page.data.visibleMessages.length, 1);
  page.toggleSelection();
  page.toggleMessage(e('notice'));
  await page.deleteSelected();
  assert.equal((await adapter.messages(0)).messages.length, 2);
  assert.equal((await createInbox().messages(0)).messages.length, 3);
});
test('演练使用原生控件的事件修改示例记录，组件的正式生命周期和副作用不会执行', () => {
  global.wx = { showToast() {} };
  try {
    for (const [kind, flow, steps, last] of [
      [
        'team-announcements',
        'notice-update',
        [['newUpdate'], ['onTitle', '更新示例'], ['saveAnnouncement']],
        (d) => d.selected.isUpdate && d.selected.title === '更新示例'
      ],
      [
        'team-announcements',
        'notice-publish',
        [['newAnnouncement'], ['onTitle', '导览公告'], ['onBody', '校准安排'], ['saveAnnouncement']],
        (d) => d.selected.title === '导览公告'
      ],
      [
        'weekly-reports',
        'report',
        [['enterPeriod'], ['previewSubmission'], ['backToList'], ['submit']],
        (d) => d.report.status === 'submitted'
      ],
      [
        'finance-claims',
        'expense',
        [['startForm'], ['inputAmount', '86.50'], ['submit']],
        (d) => d.detail.amount === '86.50'
      ],
      [
        'weekly-sharing',
        'share',
        [['openTask'], ['changeTitle', '新主题'], ['submit']],
        (d) => d.selected.submission.title === '新主题'
      ],
      [
        'ai-challenge',
        'contest',
        [['openEvent'], ['changeGroup', '示例团队'], ['register'], ['chooseWork'], ['submitWork']],
        (d) => d.myTeam.work.name === '实验记录.pdf'
      ],
      ['assistant-panel', 'chat', [['input', '天平在哪'], ['send']], (d) => d.turns[0].sources.length === 1]
    ]) {
      const forbidden = () => {
        throw Error('调用了正式接口');
      };
      const component = require('../miniprogram/practice/component')(kind, {
        lifetimes: { attached: forbidden, detached: forbidden },
        pageLifetimes: { show: forbidden },
        methods: Object.fromEntries(steps.map(([name]) => [name, forbidden]))
      });
      const instance = { ...view(), properties: { practiceFlow: flow } };
      component.lifetimes.attached.call(instance);
      component.pageLifetimes.show.call(instance);
      for (const [name, value] of steps)
        component.methods[name].call(instance, { detail: { value }, currentTarget: { dataset: {} } });
      assert.ok(last(instance.data), flow);
      component.lifetimes.detached.call(instance);
    }
  } finally {
    delete global.wx;
  }
});

test('管理流程在实操控件中更新示例列表，审批结果返回原页', () => {
  const completed = [];
  const guide = {currentStep: () => ({id:'active'}), move: (direction, flow) => {
    assert.equal(direction, 'next'); completed.push(flow);
  }};
  const opened = [],
    stack = [{selectComponent: () => guide}];
  global.wx = {
    showToast() {},
    navigateTo: ({ url }) => opened.push(url),
    showModal: ({ success }) => success({ confirm: true })
  };
  global.getCurrentPages = () => stack;
  function run(kind, flow, steps, check, nested = false) {
    const v = view();
    v.route = kind;
    stack.push(v);
    scenes.mount(v, kind, flow, nested);
    v.data.practiceReady = true;
    for (const [name, key = {}, value] of steps)
      scenes.interact(v, name, { currentTarget: { dataset: key }, detail: { value } });
    assert.ok(check(v.data), flow);
    stack.pop();
    return v;
  }
  try {
    run(
      'weekly-reports',
      'report-review',
      [['teamFromList'], ['setFilter', { value: 'submitted' }], ['toggleTeamContent', { id: 'member-0' }]],
      (d) => d.filteredRows.length === 3 && d.filteredRows[0].expanded
    );
    run(
      'weekly-reports',
      'report-publish',
      [
        ['newPeriod'],
        ['scheduleInput', {}, true],
        ['formInput', { field: 'repeatWeekly' }, true],
        ['savePeriod']
      ],
      (d) => d.listGroups[0].rows[0].repeatWeekly
    );
    run(
      'pages/leave/index',
      'leave',
      [['newRequest'], ['changeField', { field: 'reason' }, '学术交流'], ['submit']],
      (d) => d.detail.reason === '学术交流'
    );
    const approvals = run(
      'pages/approvals/index',
      'approve',
      [['openApproval']],
      (d) => d.requests.length === 1
    );
    assert.match(opened.pop(), /practice=approve&nested=1/);
    stack.push(approvals);
    run(
      'pages/leave/index',
      'approve',
      [['openAction', { action: 'approve' }]],
      (d) => d.detail.statusLabel === '已同意',
      true
    );
    scenes.interact(approvals, 'switchTab', { currentTarget: { dataset: { id: 'done' } } });
    assert.equal(approvals.data.requests[0].statusLabel, '已同意');
    stack.pop();
    run('pages/approvals/index', 'track', [['openApproval']], (d) => d.activeTab === 'mine');
    run(
      'finance-claims',
      'verify',
      [['openClaim', { id: 'demo-claim' }], ['selectProgress', {}, 1], ['saveProgress']],
      (d) => d.groups[0].claims[0].label === '已核验'
    );
    run(
      'pages/knowledge/index',
      'library',
      [['chooseFilter', { category: '设备与实验' }], ['open', { id: 'demo-entry' }], ['previewFile']],
      (d) => !!d.fileText
    );
    run(
      'pages/knowledge/index',
      'drive',
      [['chooseFilter', { category: '团队云盘' }], ['uploadDriveFiles'], ['open', { id: 'demo-drive' }]],
      (d) => d.entry.category === '团队云盘'
    );
    run(
      'weekly-sharing',
      'share-review',
      [['openTask'], ['review', { decision: 'approved' }]],
      (d) => d.tasks[0].reviewState === 'approved'
    );
    run(
      'ai-challenge',
      'contest-manage',
      [
        ['editEvent'],
        ['changeForm', { field: 'name' }, '示例比赛'],
        ['chooseEventFile', { kind: 'cover' }],
        ['chooseEventFile', { kind: 'intro' }],
        ['saveEvent']
      ],
      (d) => d.events[0].name === '示例比赛'
    );
    run(
      'pages/profile/edit',
      'contact',
      [],
      (d) => !d.name && !d.email && d.practiceFocus === 'contactFields'
    );
    run(
      'pages/members/index',
      'members',
      [['openEditor'], ['changeStatus', {}, 'active'], ['saveMember']],
      (d) => d.members[0].statusLabel === '已加入'
    );
    run(
      'pages/settings/index',
      'settings',
      [['changeAssistantBubble', {}, false], ['changeMotion', {}, false]],
      (d) => d.assistantBubbleVisible === false && d.demoMotion === false
    );
    run(
      'pages/module/index',
      'backup',
      [['downloadBackup', { id: 'demo-backup' }], ['exportBackup']],
      (d) => d.exportedId === 'demo-backup'
    );
    run('pages/module/index', 'expiry', [], (d) => !!d.billing.expiresAt);
    run('pages/team-members/index', 'directory', [], (d) => d.members.length === 2);
    run(
      'pages/equipment/index',
      'device',
      [['openDetail']],
      (d) => d.visibleRecords[0].locationLabel === 'E308'
    );
    assert.ok(opened.pop().includes('equipment/detail?practice=device&nested=1'));
    run(
      'team-announcements',
      'notice',
      [['selectAnnouncement', { id: 'demo-notice' }]],
      (d) => !!d.selected.body
    );
  } finally {
    delete global.wx;
    delete global.getCurrentPages;
  }
  assert.deepEqual(completed, ['report-publish','leave','approve','verify','share-review','contest-manage','members','settings','backup']);
});
