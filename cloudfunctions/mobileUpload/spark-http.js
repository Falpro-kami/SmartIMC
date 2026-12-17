const https = require('node:https');
const tls = require('node:tls');
const { Readable } = require('node:stream');
const host = 'spark.taile4d369.ts.net';
// Funnel DNS can resolve to unreachable addresses on some networks. Race TLS
// handshakes only. SNI, certificate validation and HTTP Host always use the
// configured domain. Never retry an authenticated POST on another socket.
const agent = new https.Agent({ keepAlive: true, maxSockets: 6, timeout: 60000 });
agent.createConnection = (_, callback) => {
  const hosts = [host, '103.84.155.217', '103.84.155.153'];
  const sockets = [];
  let pending = hosts.length, settled = false;
  const errors = [];
  for (const address of hosts) {
    const s = tls.connect({ host: address, port: 443, servername: host, family: 4, rejectUnauthorized: true });
    sockets.push(s);
    s.setTimeout(5500, () => s.destroy(Object.assign(new Error('TLS timeout'), { code: 'ETIMEDOUT' })));
    s.once('error', err => {
      if (settled) return;
      errors.push(err.code);
      if (!--pending) callback(Object.assign(new Error('Spark unavailable'), { code: errors.join(',') }));
    });
    s.once('secureConnect', () => {
      if (settled) return;
      settled = true;
      for (const other of sockets) if (other !== s) other.destroy();
      s.setTimeout(0);
      callback(null, s);
    });
  }
};
module.exports = function post(path, { headers, signal, body }) {
  return new Promise((resolve, reject) => {
    const req = https.request({ host, port: 443, path, method: 'POST', signal, agent,
      headers: { ...Object.fromEntries(new Headers(headers)), 'content-length': Buffer.byteLength(body) } },
    res => resolve(new Response(Readable.toWeb(res), { status: res.statusCode, headers: res.headers })));
    req.once('error', reject);
    req.end(body);
  });
};
