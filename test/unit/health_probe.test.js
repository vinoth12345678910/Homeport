// Run: node test/unit/health_probe.test.js
// flightRecorder.probeHealth(repo): does the app answer HTTP 200 on its health path? (the same rule scripts/verify.sh uses)
//   true  = answered 200      false = anything else (other status, refused, hung)      null = cannot probe (no port, bad path)
// The apps are real HTTP servers in SEPARATE processes (probeHealth waits synchronously, like a real app in its own container).
const assert = require('assert');
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-probe-'));
const REPOS = path.join(TMP, 'repos'); fs.mkdirSync(REPOS);
const DATA = path.join(TMP, 'data'); fs.mkdirSync(DATA);
Object.assign(process.env, {
  REPOS_BASE_PATH: REPOS, DATA_PATH: DATA, SCRIPTS_PATH: path.resolve(__dirname, '../../scripts'),
  GITHUB_WEBHOOK_SECRET: 'x', SENTINEL_API_KEY: 'test-key-aaaaaaaaaaaaaaaa', ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef',
  HEALTH_HOST: '127.0.0.1',
});

const appConfigService = require('../../src/services/appConfigService');
const flightRecorder = require('../../src/services/flightRecorder');

// spec: { routes: { '/path': status }, fallback: status, hang: true }. Resolves { port, stop() } once the child prints its port.
const SERVER = `
const spec = JSON.parse(process.argv[1]);
require('http').createServer((req, res) => {
  if (spec.log) require('fs').appendFileSync(spec.log, req.url + '\\n');
  if (spec.hang) return;
  res.statusCode = (spec.routes && spec.routes[req.url]) || spec.fallback || 404; res.end('x');
}).listen(0, '127.0.0.1', function () { console.log(this.address().port); });`;
const children = [];
function listen(spec) {
  return new Promise((resolve, reject) => {
    const child = cp.spawn(process.execPath, ['-e', SERVER, JSON.stringify(spec)], { stdio: ['ignore', 'pipe', 'inherit'] });
    children.push(child);
    child.stdout.once('data', (d) => resolve({ port: Number(String(d).trim()), stop: () => new Promise((r) => { child.once('exit', r); child.kill(); }) }));
    child.once('error', reject);
  });
}
let n = 0;
function app({ port, health_path } = {}) {
  const repo = `probe${++n}`;
  appConfigService.createAppConfig(repo, `https://github.com/x/${repo}`);
  const update = {};
  if (port !== undefined) update.host_port = port;
  if (health_path !== undefined) update.health_path = health_path;
  if (Object.keys(update).length) appConfigService.updateAppConfig(repo, update);
  return repo;
}
const tests = [];
const t = (name, fn) => tests.push([name, fn]);

t('P1 an app answering 200 on its health path is healthy', async () => {
  const { port } = await listen({ routes: { '/health': 200 } });
  assert.strictEqual(flightRecorder.probeHealth(app({ port, health_path: '/health' })), true);
});

t('P2 the configured health path is the one asked (200 only there)', async () => {
  const { port } = await listen({ routes: { '/up?full=1': 200 }, fallback: 503 });
  assert.strictEqual(flightRecorder.probeHealth(app({ port, health_path: '/up?full=1' })), true);
  assert.strictEqual(flightRecorder.probeHealth(app({ port, health_path: '/health' })), false);
});

t('P3 anything but 200 is unhealthy: 500, 404, 302, 204 (as verify.sh)', async () => {
  for (const code of [500, 404, 302, 204]) {
    const { port } = await listen({ fallback: code });
    assert.strictEqual(flightRecorder.probeHealth(app({ port, health_path: '/health' })), false, `HTTP ${code}`);
  }
});

t('P4 nothing listening (connection refused) is unhealthy', async () => {
  const srv = await listen({ fallback: 200 });
  await srv.stop();
  assert.strictEqual(flightRecorder.probeHealth(app({ port: srv.port, health_path: '/health' })), false);
});

t('P5 a server that accepts the connection but never answers is unhealthy, within a few seconds', async () => {
  const { port } = await listen({ hang: true });
  const started = Date.now();
  assert.strictEqual(flightRecorder.probeHealth(app({ port, health_path: '/health' })), false);
  assert.ok(Date.now() - started < 2800, `took ${Date.now() - started} ms (the public route waits for this)`);
});

t('P6 nothing to probe is null: unknown app, no port, unusable port', async () => {
  assert.strictEqual(flightRecorder.probeHealth('does-not-exist'), null);
  assert.strictEqual(flightRecorder.probeHealth('../bad name'), null);
  assert.strictEqual(flightRecorder.probeHealth(app({ health_path: '/health' })), null, 'no host_port');
  assert.strictEqual(flightRecorder.probeHealth(app({ port: 70000, health_path: '/health' })), null, 'port out of range');
});

t('P6b a health path that cannot be turned into a safe address is NOT healthy (false, never "unknown"), and nothing is requested', async () => {
  const hits = path.join(TMP, 'hits.log');
  const { port } = await listen({ fallback: 200, log: hits });
  for (const bad of ['health', '//evil.example/x', 'http://evil.example/', '/a b', '/x\ny', '/\\evil.example']) {
    assert.strictEqual(flightRecorder.probeHealth(app({ port, health_path: bad })), false, `health_path ${JSON.stringify(bad)}`);
  }
  assert.strictEqual(fs.existsSync(hits), false, 'the server was never asked');
});

t('P9 the path is sent exactly as stored (no dot-segment rewriting), so the page checks what verify.sh checks', async () => {
  const { port } = await listen({ routes: { '/x/%2e%2e/health': 200 }, fallback: 500 });
  assert.strictEqual(flightRecorder.probeHealth(app({ port, health_path: '/x/%2e%2e/health' })), true);
});

t('P7 an odd but valid health path is still probed: a #fragment is dropped (as curl does) and non-ASCII is encoded', async () => {
  const { port } = await listen({ routes: { '/health': 200, '/sant%C3%A9': 200 }, fallback: 500 });
  assert.strictEqual(flightRecorder.probeHealth(app({ port, health_path: '/health#status' })), true, 'fragment');
  assert.strictEqual(flightRecorder.probeHealth(app({ port, health_path: '/santé' })), true, 'non-ASCII');
  const broken = await listen({ fallback: 500 });
  assert.strictEqual(flightRecorder.probeHealth(app({ port: broken.port, health_path: '/health#status' })), false, 'a failing app with a fragment path is unhealthy, not "unknown"');
});

t('P8 a proxy setting in the server environment never reroutes the local health check', async () => {
  const { port } = await listen({ routes: { '/health': 200 } });
  const saved = { a: process.env.http_proxy, b: process.env.HTTP_PROXY, c: process.env.all_proxy };
  process.env.http_proxy = 'http://127.0.0.1:9'; process.env.HTTP_PROXY = 'http://127.0.0.1:9'; process.env.all_proxy = 'http://127.0.0.1:9';
  try {
    assert.strictEqual(flightRecorder.probeHealth(app({ port, health_path: '/health' })), true);
  } finally {
    for (const [k, v] of [['http_proxy', saved.a], ['HTTP_PROXY', saved.b], ['all_proxy', saved.c]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}\n     ${e.message}`); }
  }
  for (const c of children) { try { c.kill(); } catch { /* gone */ } }
  fs.rmSync(TMP, { recursive: true, force: true });
  if (failed) { console.error(`${failed} test(s) failed`); process.exit(1); }
  console.log('all health probe tests passed');
  process.exit(0);
})();
