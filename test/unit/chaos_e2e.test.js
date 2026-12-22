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

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-chaose2e-'));
const REPOS = path.join(TMP, 'repos'); fs.mkdirSync(REPOS);
const DATA = path.join(TMP, 'data'); fs.mkdirSync(DATA);
Object.assign(process.env, {
  REPOS_BASE_PATH: REPOS, DATA_PATH: DATA, SCRIPTS_PATH: path.resolve(__dirname, '../../scripts'),
  GITHUB_WEBHOOK_SECRET: 'x', HOMEPORT_API_KEY: 'test-key-aaaaaaaaaaaaaaaa',
  CHAOS_DRILL: '1', CHAOS_POLL_MS: '300', CHAOS_COOLDOWN_SECONDS: '0.05',
});
const chaosService = require('../../src/services/chaosService');

const NAME = `sntlc${process.pid}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const running = () => sh(['inspect', '-f', '{{.State.Running}}', NAME]);
const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const user = { id: 1, username: 'tester' };

t('real kill: the platform brings the app back -> recovered, with a measured timeline', async () => {
  process.env.CHAOS_RECOVERY_TIMEOUT_SECONDS = '60';
  const { drill_id } = chaosService.runDrill('myapp', user);
  assert.strictEqual(running(), 'false', 'docker kill really stopped it');
  for (let i = 0; i < 30 && chaosService.getDrill('myapp', drill_id).status !== 'down'; i++) await sleep(200);
  assert.strictEqual(chaosService.getDrill('myapp', drill_id).status, 'down');
  await sleep(500);
  sh(['start', NAME]);
  await chaosService.waitForDrill(drill_id);
  const d = chaosService.getDrill('myapp', drill_id);
  assert.strictEqual(d.status, 'recovered', JSON.stringify(d));
  assert.ok(d.detection_seconds >= 0 && d.recovery_seconds >= 0.5, JSON.stringify(d));
  assert.deepStrictEqual([d.restored_by_sentinel, d.rolled_back], [false, false]);
  assert.strictEqual(running(), 'true');
});
t('real kill, nothing recovers it: Homeport restores the container and reports not_recovered', async () => {
  await sleep(100);
  process.env.CHAOS_RECOVERY_TIMEOUT_SECONDS = '2';
  const { drill_id } = chaosService.runDrill('myapp', user);
  assert.strictEqual(running(), 'false');
  await chaosService.waitForDrill(drill_id);
  const d = chaosService.getDrill('myapp', drill_id);
  assert.deepStrictEqual([d.status, d.restored_by_sentinel], ['not_recovered', true], JSON.stringify(d));
  assert.strictEqual(running(), 'true', 'a drill must never leave the app dead');
  const r = await fetch(d.health_url, { signal: AbortSignal.timeout(3000) });
  assert.strictEqual(r.status, 200, 'and it serves again');
});

(async () => {
  const port = await freePort();
  sh(['run', '-d', '--name', NAME, '-p', `${port}:80`, 'nginx:alpine']);
  fs.mkdirSync(path.join(REPOS, 'myapp'));
  fs.writeFileSync(path.join(REPOS, 'myapp', 'active_container.txt'), NAME);
  fs.writeFileSync(path.join(REPOS, 'myapp', 'host_port.txt'), String(port));
  fs.writeFileSync(path.join(REPOS, 'myapp', 'health_path.txt'), '/');
  await sleep(1500);
  let failed = 0;
  try {
    for (const [name, fn] of tests) {
      try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}\n     ${e.message}`); }
    }
  } finally {
    try { sh(['rm', '-f', NAME]); } catch {}
    fs.rmSync(TMP, { recursive: true, force: true });
  }
  if (failed) { console.error(`${failed} test(s) failed`); process.exit(1); }
  console.log('all chaos_e2e tests passed');
  process.exit(0);
})();
