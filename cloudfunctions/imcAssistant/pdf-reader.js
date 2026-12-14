// Keep PDF parsing outside the indexer's event loop. A hung page or a native
// renderer crash must leave enough time for the parent to save its checkpoint.
const { fork } = require('node:child_process');
const { Worker, parentPort } = require('node:worker_threads');

if (require.main === module) {
  let source;
  const reply = value => parentPort ? parentPort.postMessage(value) : process.send(value);
  (parentPort || process).on('message', async message => {
    try {
      if (message.content !== undefined) {
        source = await require('./knowledge-visual-files').pdf(message.content, !!parentPort);
        reply({ count: source.count });
      } else {
        const part = await source.read(message.index, { includeText: true });
        reply({ part });
      }
    } catch (_) {
      reply({ failed: true });
    }
  });
}

async function startReader(content, deadline, textOnly) {
  const child = textOnly ? new Worker(__filename, {
    execArgv: [], env: {}, resourceLimits: { maxOldGenerationSizeMb: 160 }
  }) : fork(__filename, [], {
    serialization: 'advanced', execArgv: ['--max-old-space-size=160'],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: { PATH: process.env.PATH, LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH, SystemRoot: process.env.SystemRoot,
      HOME: process.env.HOME, RAYON_NUM_THREADS: '1', TOKIO_WORKER_THREADS: '1' }
  });
  let stopped = false;
  let rejectRequest;
  function stop() {
    if (stopped) return;
    stopped = true;
    if (textOnly) void child.terminate();
    else if (child.exitCode === null) child.kill('SIGKILL');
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
        if (textOnly) child.postMessage(message);
        else child.send(message, error => { if (error) stop(); });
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
    return { count, read: async index => (await request({ index })).part,
      close: async () => stop() };
  } catch (error) {
    stop();
    throw error;
  }
}

module.exports = async function openPDF(content, deadline, textOnly = false) {
  let reader;
  if (!textOnly) {
    try { reader = await startReader(content, deadline, false); }
    catch (_) { console.warn('PDF renderer unavailable, reading text in worker'); }
  }
  if (!reader) return startReader(content, deadline, true);
  let fallback = false;
  return {
    count: reader.count,
    async read(index) {
      try { return await reader.read(index); }
      catch (error) {
        if (fallback) throw error;
        await reader.close();
        fallback = true;
        reader = await startReader(content, deadline, true);
        return reader.read(index);
      }
    },
    close: () => reader.close()
  };
};
