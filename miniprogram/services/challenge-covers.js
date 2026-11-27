// Only call with cover metadata returned by the current member's event/feed query.
module.exports = function coverCache({ identityScope, download, removeLocal, directory = 'challenge-covers' }) {
  let scope;
  const entries = new Map();
  let initialized = false;
  const storageKey = 'imc:cover-cache:' + directory;
  const dir = () => wx.env.USER_DATA_PATH + '/' + directory;
  const validName = name => /^[a-f0-9]{32}\.(png|jpe?g)$/.test(name);
  function persist() {
    if (!scope) return;
    try {
      const files = [...entries].filter(([, e]) => e.path).map(([key, e]) => [key, e.path.split('/').pop()]);
      wx.setStorageSync(storageKey, { scope, files });
    } catch (_) { /* Session cache still works if local storage is full. */ }
  }
  function synchronize() {
    const current = identityScope();
    if (initialized && scope === current) return;
    for (const entry of entries.values()) if (entry.path) removeLocal(entry.path);
    entries.clear();
    scope = current;
    if (!initialized && current) {
      try {
        const saved = wx.getStorageSync(storageKey);
        if (saved && saved.scope === current && Array.isArray(saved.files)) {
          for (const [key, name] of saved.files.slice(-8)) if (validName(name)) entries.set(key, { path: dir() + '/' + name });
        }
      } catch (_) {}
    }
    initialized = !!current;
  }
  function key(eventId, cover) { return eventId + ':' + cover.id; }
  function peek(eventId, cover) {
    synchronize();
    const id = key(eventId, cover), entry = entries.get(id);
    if (!entry?.path) return '';
    try { wx.getFileSystemManager().accessSync(entry.path); }
    catch (_) { entries.delete(id); return ''; }
    entries.delete(id); entries.set(id, entry);
    return entry.path;
  }
  let directoryReady = false;
  function allocate(cover) {
    const folder = dir();
    const fs = wx.getFileSystemManager();
    if (!directoryReady) {
      try { fs.accessSync(folder); } catch (_) { fs.mkdirSync(folder, true); }
      const retained = new Set([...entries.values()].map(entry => entry.path));
      for (const name of fs.readdirSync(folder)) {
        const path = folder + '/' + name;
        if (validName(name) && !retained.has(path)) fs.unlinkSync(path);
      }
      directoryReady = true;
    }
    const ext = String(cover.ext).toLowerCase();
    if (!['jpg', 'jpeg', 'png'].includes(ext)) throw new Error('赛事封面格式不正确。');
    return folder + '/' + require('./sharing').newId() + '.' + ext;
  }
  async function load(eventId, cover) {
    const cached = peek(eventId, cover);
    if (cached) return cached;
    const id = key(eventId, cover), previous = entries.get(id);
    if (previous) return previous.pending;
    const entry = {};
    entries.set(id, entry);
    entry.pending = (async () => {
      try {
        const path = await download(eventId, cover, '', undefined, allocate(cover));
        synchronize();
        if (entries.get(id) !== entry) { await removeLocal(path); throw new Error('成员身份已变化。'); }
        entry.path = path;
        entries.delete(id); entries.set(id, entry);
        // Keep at most eight completed covers, plus any downloads still in flight.
        const complete = [...entries].filter(([, value]) => value.path);
        while (complete.length > 8) {
          const [oldId, oldest] = complete.shift();
          entries.delete(oldId); await removeLocal(oldest.path);
        }
        persist();
        return path;
      } catch (error) { if (entries.get(id) === entry) entries.delete(id); throw error; }
    })();
    return entry.pending;
  }
  return { load, peek, synchronize };
};
