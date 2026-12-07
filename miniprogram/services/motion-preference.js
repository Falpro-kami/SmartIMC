const key = 'imc.ui.motion';
const listeners = new Set();
const offStyle = '--imc-animation:none;--imc-transition:none;';
let enabled;

function current() {
  if (enabled === undefined) {
    try { enabled = wx.getStorageSync(key) !== false; }
    catch (_) { enabled = true; }
  }
  return enabled;
}

function update(value) {
  wx.setStorageSync(key, value);
  enabled = value;
  for (const listener of listeners) listener(value);
}

function subscribe(listener) {
  listeners.add(listener);
  listener(current());
  return () => listeners.delete(listener);
}

module.exports = { current, update, subscribe, offStyle };
