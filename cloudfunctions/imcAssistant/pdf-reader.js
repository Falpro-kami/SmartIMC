// Keep PDF parsing outside the indexer's event loop. A hung page or a native
// renderer crash must leave enough time for the parent to save its checkpoint.
const { fork } = require('node:child_process');

if (require.main === module) {
  let source;
  process.on('message', async message => {
    try {
      if (message.content !== undefined) {
        source = await require('./knowledge-visual-files').open({ ext: 'pdf' }, message.content);
        process.send({ count: source.count });
      } else {
        const part = await source.read(message.index, { includeText: true, skipRendering: message.skipRendering });
        process.send({ part });
      }
    } catch (_) {
      process.send({ failed: true });
    }
  });
}

module.exports = async function openPDF(content, deadline) {
  const child = fork(__filename, [], {
    serialization: 'advanced', execArgv: ['--max-old-space-size=160'],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: { PATH: process.env.PATH, LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH, SystemRoot: process.env.SystemRoot }
  });
  let stopped = false;
  let rejectRequest;
  function stop() {
    if (stopped) return;
    stopped = true;
    if (child.exitCode === null) child.kill('SIGKILL');
    rejectRequest?.(new Error('PDF reader stopped'));
  }
  child.on('error', stop);
  child.once('exit', stop);
  async function request(message) {
    const remaining = Math.min(10000, deadline - Date.now());
    if (stopped || remaining <= 0) throw new Error('PDF reader unavailable');
    const timer = setTimeout(stop, remaining);
    try {
      const reply = await new Promise((resolve, reject) => {
        rejectRequest = reject;
        child.once('message', resolve);
        child.send(message, error => { if (error) stop(); });
      });
      if (reply.failed) throw new Error('PDF parse failed');
      return reply;
    } finally {
      clearTimeout(timer);
      rejectRequest = null;
    }
  }
  try {
    const { count } = await request({ content });
    return { count, read: async (index, skipRendering = false) => (await request({ index, skipRendering })).part,
      close: async () => stop() };
  } catch (error) {
    stop();
    throw error;
  }
};
