const access = require('../services/access');
const { available, routeMatches } = require('../utils/quick-guide');
const scenes = require('./scenes');
const inbox = require('./inbox');

async function activate(page, definition, demoFlow) {
  const epoch = (page._practiceEpoch = (page._practiceEpoch || 0) + 1);
  const current = () => page._memberActive && !page._memberUnloaded && epoch === page._practiceEpoch;
  try {
    const member = demoFlow ? null : (await access.get()).member;
    if (!current()) return;
    const flow = demoFlow || available(member).find((item) => item.id === page.data.practiceFlow);
    if (!flow) {
      page.setData({ practiceReady: false, practiceHint: '当前身份没有此流程的权限。' });
      return;
    }
    if (!routeMatches(flow.id, page.route, page._memberOptions)) throw new Error('导览地址无效');
    const nested = page._memberOptions.nested === '1';
    if (!page._practiceMounted) {
      page.setData({ practiceHint: flow.text, practiceNested: nested,
        ...(flow.id === 'contact' ? { isLeader: !!member?.roles?.includes('leader') } : {}) });
      if (flow.id === 'inbox') page._practiceInbox = inbox(member?.roles?.includes('leader'));
      else scenes.mount(page, page.route, flow.id, nested);
      if (demoFlow) wx.setNavigationBarTitle({title:flow.name + ' · 演示'});
      else if (definition.practiceTitle)
        wx.setNavigationBarTitle({ title: definition.practiceTitle(page._memberOptions) });
      page._practiceMounted = true;
    }
    page.setData({ practiceReady: true });
    if (page._practiceInbox) {
      require('./coaching').update(page, page.route, flow.id);
      return definition.onShow.call(page);
    }
  } catch (_) {
    if (current()) page.setData({ practiceReady: false, practiceHint: '无法载入本次导览，请返回重试。' });
  }
}
module.exports = { activate, interact: scenes.interact };
