const STORAGE_KEY = 'imc.assistant.bubble';
let preferences;

function current() {
  if (preferences) return preferences;
  let saved;
  try { saved = wx.getStorageSync(STORAGE_KEY); } catch (_) {}
  preferences = {
    visible: !saved || saved.visible !== false,
    side: saved && saved.side === 'left' ? 'left' : 'right',
    position: saved && Number.isFinite(saved.position) ? Math.min(1, Math.max(0, saved.position)) : 0.66
  };
  return preferences;
}

function update(patch) {
  preferences = { ...current(), ...patch };
  try { wx.setStorageSync(STORAGE_KEY, preferences); } catch (_) {}
  return preferences;
}

module.exports = { current, update };
