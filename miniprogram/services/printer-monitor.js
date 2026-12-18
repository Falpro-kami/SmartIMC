// A single timer belongs to this one visible page. The app can also be
// backgrounded while the page is still mounted (e.g. via the file picker).
module.exports = function monitor(view, print, app = wx) {
  let active = false, background = false, destroyed = false;
  let timer, request, version = 0, failures = 0, repeat = false;
  const visible = () => active && !background && !destroyed;
  function stop() {
    clearTimeout(timer);
    version++;
    repeat = false;
  }
  function apply(device) {
    const old = view.data.device;
    if (!old || ['label','tone','ready','detail','toner','paper','count','offline'].some(k=>device[k]!==old[k]))
      view.setData({device});
  }
  function refresh(force = false) {
    if (!visible()) return;
    clearTimeout(timer);
    if (force) version++;
    if (request) {
      if (request.version !== version) repeat = true;
      return request.promise;
    }
    const current = request = {version};
    current.promise = (async () => {
      try {
        const {device} = await print.call('status');
        if (!visible() || current.version !== version) return;
        apply(print.describe(device));
        failures = 0;
      } catch (error) {
        if (!visible() || current.version !== version) return;
        // Keep the last reading across one transport hiccup. A real device
        // fault from IPP always displays immediately, even on the first poll.
        failures++;
        if (!view.data.device || failures > 1 || force) {
          apply({offline:true,ready:false,label:'未连接',tone:'warning',detail:'无法连接打印服务'});
        }
      } finally {
        request = null;
        if (visible()) {
          if (repeat) { repeat = false; refresh(); }
          else {
            const delay = failures === 1 ? 5000 : failures || view.data.device?.offline ? 30000 :
              view.data.device?.ready ? 45000 : 12000;
            timer = setTimeout(refresh, delay);
          }
        }
      }
    })();
    return current.promise;
  }
  function foreground() {
    if (background) { background = false; refresh(); }
  }
  function suspend() { background = true; stop(); }
  app.onAppHide?.(suspend);
  app.onAppShow?.(foreground);
  return {
    refresh,
    show() { active = true; background = false; return refresh(); },
    hide() { active = false; stop(); },
    destroy() {
      destroyed = true;
      stop();
      app.offAppHide?.(suspend);
      app.offAppShow?.(foreground);
    }
  };
};
