const coaching = require('./coaching');
const pages = require('./pages');
const reports = require('./reports');
const business = require('./business');
const scenes = { ...pages, ...reports, ...business };

function mount(view, kind, flow, nested) {
  const scene = scenes[kind];
  if (!scene) throw new Error('缺少导览数据');
  view._rehearsal = { scene, flow, kind };
  const seed = JSON.parse(JSON.stringify(scene.start(flow, nested, view.properties || {})));
  view.setData({ loading: false, error: '', ...seed });
  coaching.update(view, kind, flow);
}
function interact(view, name, event = {}) {
  const session = view._rehearsal;
  if (!session) return;
  const action = session.scene[name];
  const toast = (title) => wx.showToast({ title, icon: 'none' });
  if (typeof action !== 'function' || name === 'start') {
    if (!/^on|^noop|^stop|^load|^place|^imageFailed|^refresh/.test(name)) toast('此操作不在本流程中');
    return;
  }
  const data = view.data,
    key = event.currentTarget?.dataset || {};
  const set = (patch) => {
    view.setData(patch);
    coaching.update(view, session.kind, session.flow);
  };
  return action({
    data,
    key,
    value: event.detail?.value,
    detail: event.detail || {},
    flow: session.flow,
    set,
    toast,
    open: (url) => wx.navigateTo({ url: url + (url.includes('?') ? '&' : '?') + 'nested=1' })
  });
}
module.exports = { mount, interact };
