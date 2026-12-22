const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const sh = (args) => execFileSync('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
try {
  sh(['info', '--format', '{{.ServerVersion}}']);
  sh(['image', 'inspect', 'nginx:alpine']);
} catch {
  console.log('SKIP: Docker or the local nginx:alpine image is not available (this test never pulls images)');
  process.exit(0);
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-quare2e-'));
const REPOS = path.join(TMP, 'repos'); fs.mkdirSync(REPOS);
const DATA = path.join(TMP, 'data'); fs.mkdirSync(DATA);
Object.assign(process.env, {
  REPOS_BASE_PATH: REPOS, DATA_PATH: DATA, SCRIPTS_PATH: path.resolve(__dirname, '../../scripts'),
  GITHUB_WEBHOOK_SECRET: 'x', SENTINEL_API_KEY: 'test-key-aaaaaaaaaaaaaaaa',
});
const quarantineService = require('../../src/services/quarantineService');

const NAME = `sntlq${process.pid}`;
let failed = 0;
const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const reachable = async (port) => {
  try { const r = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2000) }); return r.status === 200; } catch { return false; }
};
async function waitReachable(port, want, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if ((await reachable(port)) === want) return true; await new Promise((r) => setTimeout(r, 300)); }
  return false;
}
const inspect = (fmt) => sh(['inspect', '-f', fmt, NAME]);
let port;

t('quarantine freezes a real container, cuts its network, saves masked evidence', async () => {
  assert.ok(await waitReachable(port, true), 'container should serve before quarantine');
  const r = quarantineService.quarantine('myapp', { reason: 'e2e', user: { id: 1, username: 'tester' } });
  assert.strictEqual(r.contained, true, JSON.stringify(r.steps));
  assert.strictEqual(inspect('{{.State.Paused}}'), 'true', 'processes are frozen');
  assert.strictEqual(inspect('{{json .NetworkSettings.Networks}}'), '{}', 'no network left');
  assert.strictEqual(inspect('{{.HostConfig.RestartPolicy.Name}}'), 'no');
  assert.strictEqual(await reachable(port), false, 'the app must not answer while quarantined');
  const dir = path.join(REPOS, 'myapp', r.evidence_dir);
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['diff.txt', 'inspect.json', 'logs.txt', 'stats.txt', 'top.txt']);
  assert.ok(fs.readFileSync(path.join(dir, 'logs.txt'), 'utf8').length > 0, 'real logs were captured');
  assert.ok(/nginx/i.test(fs.readFileSync(path.join(dir, 'top.txt'), 'utf8')), 'process list captured before pausing');
  const inspectText = fs.readFileSync(path.join(dir, 'inspect.json'), 'utf8');
  assert.ok(!inspectText.includes('e2e-secret-value-123') && inspectText.includes('E2E_SECRET=[REDACTED]'), 'env values must be masked');
  assert.deepStrictEqual(r.evidence.errors, []);
});
t('while quarantined the status is reported and a second quarantine is refused', () => {
  assert.strictEqual(quarantineService.getStatus('myapp').quarantined, true);
  assert.throws(() => quarantineService.quarantine('myapp', {}), /already quarantined/);
});
t('release puts the container back: running, reconnected, serving again', async () => {
  const r = quarantineService.release('myapp', { user: { id: 1, username: 'tester' } });
  assert.strictEqual(r.released, true, JSON.stringify(r.steps));
  assert.strictEqual(inspect('{{.State.Paused}}'), 'false');
  assert.strictEqual(inspect('{{.State.Running}}'), 'true');
  assert.ok(inspect('{{json .NetworkSettings.Networks}}').includes('bridge'), 'reconnected to its network');
  assert.ok(await waitReachable(port, true), 'the published port must work again after release');
  assert.strictEqual(quarantineService.getStatus('myapp').quarantined, false);
});

(async () => {
  port = await freePort();
  sh(['run', '-d', '--name', NAME, '-e', 'E2E_SECRET=e2e-secret-value-123', '-p', `${port}:80`, 'nginx:alpine']);
  fs.mkdirSync(path.join(REPOS, 'myapp'));
  fs.writeFileSync(path.join(REPOS, 'myapp', 'active_container.txt'), NAME);
  try {
    for (const [name, fn] of tests) {
      try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}\n     ${e.message}`); }
    }
  } finally {
    try { sh(['rm', '-f', NAME]); } catch {}
    fs.rmSync(TMP, { recursive: true, force: true });
  }
  if (failed) { console.error(`${failed} test(s) failed`); process.exit(1); }
  console.log('all quarantine_e2e tests passed');
  process.exit(0);
})();
