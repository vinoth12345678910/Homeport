const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-bg-'));
const REPOS = path.join(TMP, 'repos'); fs.mkdirSync(REPOS);
const DATA = path.join(TMP, 'data'); fs.mkdirSync(DATA);
Object.assign(process.env, {
  REPOS_BASE_PATH: REPOS, DATA_PATH: DATA, SCRIPTS_PATH: path.resolve(__dirname, '../../scripts'),
  GITHUB_WEBHOOK_SECRET: 'x', SENTINEL_API_KEY: 'test-key-aaaaaaaaaaaaaaaa', API_RATE_LIMIT_MAX: '100000',
  ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef',
});
delete process.env.ALERT_WEBHOOK_URL;

const canary = require('../../src/services/canaryService');
const deploymentService = require('../../src/services/deploymentService');
const appConfigService = require('../../src/services/appConfigService');
const authService = require('../../src/services/authService');
const { getDb } = require('../../src/db');
const app = require('../../src/app');

const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const GREEN = 20111;
const BLUE = 8080;
let calls; let greenProbes;
function fakes() {
  calls = []; greenProbes = [];
  canary.setOps({
    probe: async (port) => (port === GREEN ? (greenProbes.length ? greenProbes.shift() : true) : true),
    containerRunning: async () => true,
    removeContainer: async (name) => { calls.push(['rm', name]); },
    applyWeights: async (st, p) => { calls.push(['weights', p]); return { changed: true }; },
    replaceStable: async () => { calls.push(['replace']); return true; },
    sleep: async () => {},
  });
}
const weights = () => calls.filter((c) => c[0] === 'weights').map((c) => c[1]);
let seq = 0;
async function start(hold = 60) {
  const repo = `bg${++seq}`;
  fs.mkdirSync(path.join(REPOS, repo, 'deployments'), { recursive: true });
  const id = `deploy-${repo}-1`;
  fs.writeFileSync(path.join(REPOS, repo, 'deployments', `${id}.json`), JSON.stringify({ deployment_id: id, repo_name: repo, state: 'CANARY', created_at: new Date().toISOString() }));
  fakes();
  canary.setStrategy(repo, { strategy: 'bluegreen', bluegreen_hold_seconds: hold });
  const st = await canary.begin(repo, {
    deployment_id: id, image: `${repo}:${id}`, canary_port: GREEN, canary_container: `${repo}-canary`, stable_port: BLUE, container_port: 3000, health_path: '/health',
  }, { id: 1, username: 'olivia' });
  return { repo, st, base: Date.parse(st.started_at), id };
}
const at = (base, s) => base + s * 1000;

t('strategy: "bluegreen" is accepted with a hold time; bad values are refused; the deploy script sees it', () => {
  const repo = 'cfg';
  fs.mkdirSync(path.join(REPOS, repo), { recursive: true });
  const s = canary.setStrategy(repo, { strategy: 'bluegreen', bluegreen_hold_seconds: 600 });
  assert.strictEqual(s.strategy, 'bluegreen');
  assert.strictEqual(fs.readFileSync(path.join(REPOS, repo, 'strategy.txt'), 'utf8').trim(), 'bluegreen');
  assert.throws(() => canary.setStrategy(repo, { bluegreen_hold_seconds: 5 }), /between 30 and 86400/);
  assert.throws(() => canary.setStrategy(repo, { strategy: 'purple' }), /bluegreen/);
  assert.match(fs.readFileSync(path.resolve(__dirname, '../../scripts/deploy.sh'), 'utf8'), /DEPLOY_STRATEGY" = "bluegreen"/);
});

t('start: green gets ALL traffic at once; blue keeps running', async () => {
  const { st } = await start();
  assert.strictEqual(st.mode, 'bluegreen');
  assert.strictEqual(st.serving, 'green');
  assert.deepStrictEqual(st.steps, [100]);
  assert.deepStrictEqual(weights(), [100]);
  assert.ok(!calls.some((c) => c[0] === 'rm'), 'blue is not removed');
});

t('switch back to blue and forward to green: instant (one weight change each), green keeps running', async () => {
  const { repo } = await start();
  calls.length = 0;
  let s = await canary.switchTraffic(repo, 'blue', { username: 'olivia' });
  assert.strictEqual(s.serving, 'blue');
  s = await canary.switchTraffic(repo, 'green', { username: 'olivia' });
  assert.strictEqual(s.serving, 'green');
  assert.deepStrictEqual(weights(), [0, 100]);
  assert.ok(!calls.some((c) => c[0] === 'rm'));
  assert.ok(s.events.some((e) => /Switched back to blue \(old\) by olivia/.test(e.message)));
  await assert.rejects(canary.switchTraffic(repo, 'purple'), /blue" or "green/);
});

t('after the hold time with green healthy, green is made final with no downtime and blue is retired', async () => {
  const { repo, base, id } = await start(60);
  calls.length = 0;
  for (let s = 5; s <= 65; s += 5) await canary.tick(repo, at(base, s));
  const st = canary.getStatus(repo).current;
  assert.strictEqual(st.status, 'promoted');
  assert.deepStrictEqual(calls.map((c) => c[0]), ['weights', 'replace', 'weights', 'rm']);
  assert.strictEqual(deploymentService.read(id).state, 'SUCCESS');
});

t('while traffic is on blue, green is never made final, however long it waits', async () => {
  const { repo, base } = await start(60);
  await canary.switchTraffic(repo, 'blue', null);
  calls.length = 0;
  for (const s of [5, 10, 20, 200, 500]) await canary.tick(repo, at(base, s));
  assert.strictEqual(canary.getStatus(repo).current.status, 'running');
  assert.ok(!calls.some((c) => c[0] === 'replace'));
});

t('green fails 3 health checks in a row: traffic goes back to blue at once and green is removed', async () => {
  const { repo, base, id } = await start(60);
  calls.length = 0;
  greenProbes = [false, false, false];
  for (const s of [5, 10, 15]) await canary.tick(repo, at(base, s));
  const st = canary.getStatus(repo).current;
  assert.strictEqual(st.status, 'aborted');
  assert.match(st.abort_reason, /failed 3 health checks/);
  assert.deepStrictEqual(weights(), [0]);
  assert.ok(calls.some((c) => c[0] === 'rm' && c[1] === `${repo}-canary`));
  assert.strictEqual(deploymentService.read(id).state, 'FAILED_AT_CANARY');
});

t('API: POST /apps/:repo/bluegreen/switch needs app.deploy; a viewer is refused', async () => {
  const { repo } = await start();
  const db = getDb();
  const mk = (u, role) => {
    const r = db.prepare("INSERT INTO users (username, email, password_hash, api_key, role) VALUES (?, ?, 'x', ?, ?)").run(u, `${u}@x.test`, authService.generateApiKey(), role);
    const user = { id: Number(r.lastInsertRowid), username: u, role };
    return { ...user, token: authService.generateAccessToken(user) };
  };
  const owner = mk('olivia', 'owner'); const viewer = mk('victor', 'viewer');
  appConfigService.createAppConfig(repo, `https://github.com/x/${repo}`, owner.id);
  db.prepare('INSERT INTO app_access (repo_name, user_id) VALUES (?, ?)').run(repo, viewer.id);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (who, to) => fetch(`${base}/apps/${repo}/bluegreen/switch`, { method: 'POST', headers: { Authorization: `Bearer ${who.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ to }) });
  try {
    assert.strictEqual((await post(viewer, 'blue')).status, 403);
    const r = await post(owner, 'blue');
    assert.strictEqual(r.status, 200);
    assert.strictEqual((await r.json()).serving, 'blue');
    assert.strictEqual((await post(owner, 'teal')).status, 400);
  } finally { server.close(); }
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`  ok  ${name}`); } catch (err) { failed++; console.log(`  FAIL ${name}\n       ${err.stack.split('\n').slice(0, 3).join('\n       ')}`); }
  }
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(failed ? `${failed} failed` : `all ${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();
