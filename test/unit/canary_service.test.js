const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-canary-'));
const REPOS = path.join(TMP, 'repos'); fs.mkdirSync(REPOS);
const DATA = path.join(TMP, 'data'); fs.mkdirSync(DATA);
Object.assign(process.env, {
  REPOS_BASE_PATH: REPOS, DATA_PATH: DATA, SCRIPTS_PATH: path.resolve(__dirname, '../../scripts'),
  GITHUB_WEBHOOK_SECRET: 'x', HOMEPORT_API_KEY: 'test-key-aaaaaaaaaaaaaaaa',
});
delete process.env.ALERT_WEBHOOK_URL;

const canary = require('../../src/services/canaryService');
const deploymentService = require('../../src/services/deploymentService');
const { getDb } = require('../../src/db');

const tests = [];
const t = (name, fn) => tests.push([name, fn]);

const CANARY_PORT = 20111;
const STABLE_PORT = 8080;
let calls; let probes; let canaryUp; let failWeights; let replaceOk; let stableHealthy;
function resetFakes() {
  calls = []; probes = { canary: [], stable: [] }; canaryUp = true; failWeights = false; replaceOk = true; stableHealthy = true;
  canary.setOps({
    probe: async (port) => {
      if (port === CANARY_PORT) return probes.canary.length ? probes.canary.shift() : true;
      return stableHealthy && (probes.stable.length ? probes.stable.shift() : true);
    },
    containerRunning: async () => canaryUp,
    removeContainer: async (name) => { calls.push(['rm', name]); },
    applyWeights: async (st, p) => { calls.push(['weights', p]); if (failWeights) throw new Error('nginx boom'); return { changed: true }; },
    replaceStable: async () => { calls.push(['replace']); return replaceOk; },
    sleep: async () => {},
  });
}
const weights = () => calls.filter((c) => c[0] === 'weights').map((c) => c[1]);

let seq = 0;
function newApp() {
  seq += 1;
  const repo = `app${seq}`;
  fs.mkdirSync(path.join(REPOS, repo, 'deployments'), { recursive: true });
  return repo;
}
function seedDeployment(repo, id) {
  fs.writeFileSync(path.join(REPOS, repo, 'deployments', `${id}.json`), JSON.stringify({
    deployment_id: id, repo_name: repo, state: 'CANARY', branch: 'main', created_at: new Date().toISOString(),
  }));
}
const info = (repo, n = 1, over = {}) => ({
  deployment_id: `deploy-${repo}-${n}`, image: `${repo}:deploy-${repo}-${n}`, canary_port: CANARY_PORT, canary_container: `${repo}-canary`,
  stable_port: STABLE_PORT, container_port: 3000, health_path: '/health', ...over,
});
async function start(repo, strategy = {}, n = 1) {
  resetFakes();
  seedDeployment(repo, `deploy-${repo}-${n}`);
  canary.setStrategy(repo, { strategy: 'canary', steps: [10, 50, 100], step_seconds: 10, ...strategy });
  const st = await canary.begin(repo, info(repo, n), { id: 1, username: 'olivia' });
  calls.length = 0;
  return { base: Date.parse(st.started_at) };
}
const depState = (repo, n = 1) => deploymentService.read(`deploy-${repo}-${n}`).state;
const sec = (base, s) => base + s * 1000;


t('strategy: safe defaults, and saving mirrors one word to strategy.txt for the deploy script', () => {
  const repo = newApp();
  const d = canary.getStrategy(repo);
  assert.deepStrictEqual([d.strategy, d.steps, d.step_seconds, d.max_error_rate], ['standard', [10, 50, 100], 120, 0.05]);
  const saved = canary.setStrategy(repo, { strategy: 'canary', steps: [25, 100], step_seconds: 60, max_error_rate: 0.1 });
  assert.deepStrictEqual([saved.strategy, saved.steps, saved.step_seconds], ['canary', [25, 100], 60]);
  assert.strictEqual(fs.readFileSync(path.join(REPOS, repo, 'strategy.txt'), 'utf8').trim(), 'canary');
  canary.setStrategy(repo, { strategy: 'standard' });
  assert.strictEqual(fs.readFileSync(path.join(REPOS, repo, 'strategy.txt'), 'utf8').trim(), 'standard');
  assert.deepStrictEqual(canary.getStrategy(repo).steps, [25, 100], 'a partial update keeps the other settings');
});

t('strategy: invalid settings are refused', () => {
  const repo = newApp();
  const bad = [
    { strategy: 'blue' }, { steps: [] }, { steps: [10, 50] }, { steps: [50, 10, 100] }, { steps: [10, 10, 100] }, { steps: [0, 100] },
    { steps: [1, 2, 3, 4, 5, 6, 100] }, { steps: 'x' }, { steps: [10.5, 100] }, { step_seconds: 5 }, { step_seconds: 99999 },
    { step_seconds: 'x' }, { max_error_rate: 0 }, { max_error_rate: 0.9 }, { max_consecutive_failures: 0 }, [], null,
  ];
  for (const b of bad) assert.throws(() => canary.setStrategy(repo, b), (e) => e.code === 'INVALID', JSON.stringify(b));
  assert.throws(() => canary.getStrategy('../etc'), (e) => e.code === 'INVALID');
});


t('begin: starts at the first step, sends that share of traffic to the canary, and records it', async () => {
  const repo = newApp();
  resetFakes(); seedDeployment(repo, `deploy-${repo}-1`);
  canary.setStrategy(repo, { strategy: 'canary' });
  const st = await canary.begin(repo, info(repo), { id: 1, username: 'olivia' });
  assert.deepStrictEqual(weights(), [10]);
  assert.deepStrictEqual([st.status, st.weight, st.step_index, st.steps], ['running', 10, 0, [10, 50, 100]]);
  assert.ok(st.note.includes('not by real user requests'), 'says honestly what it judges');
  assert.ok(fs.existsSync(path.join(REPOS, repo, 'canary', 'state.json')));
  const rows = getDb().prepare("SELECT username, action FROM audit_log WHERE action = 'canary.start' ORDER BY id DESC LIMIT 1").get();
  assert.deepStrictEqual([rows.username, rows.action], ['olivia', 'canary.start']);
});

t('begin: refuses bad input before touching anything', async () => {
  const repo = newApp(); resetFakes();
  const bad = [
    { ...info(repo), deployment_id: '../x' }, { ...info(repo), canary_port: 0 }, { ...info(repo), canary_port: 'x' },
    { ...info(repo), stable_port: 70000 }, { ...info(repo), image: 'bad image; rm -rf /' }, { ...info(repo), canary_container: 'a b' }, null,
  ];
  for (const b of bad) await assert.rejects(() => canary.begin(repo, b), (e) => e.code === 'INVALID', JSON.stringify(b));
  assert.deepStrictEqual(calls, [], 'no traffic change, no container removed');
  await assert.rejects(() => canary.begin('../x', info(repo)), (e) => e.code === 'INVALID');
});

t('begin: if nginx cannot be changed, the rollout is aborted at once, the canary is removed and the deployment fails', async () => {
  const repo = newApp(); resetFakes(); seedDeployment(repo, `deploy-${repo}-1`);
  canary.setStrategy(repo, { strategy: 'canary' });
  failWeights = true;
  await assert.rejects(() => canary.begin(repo, info(repo)), (e) => e.code === 'NO_CANARY' && /nginx boom/.test(e.message));
  assert.ok(calls.some((c) => c[0] === 'rm' && c[1] === `${repo}-canary`), 'canary removed');
  assert.strictEqual(depState(repo), 'FAILED_AT_CANARY');
  assert.strictEqual(canary.getStatus(repo).current.status, 'aborted');
});

t('begin: a newer deployment replaces an unfinished canary, without touching the new canary container', async () => {
  const repo = newApp();
  await start(repo, {}, 1);
  seedDeployment(repo, `deploy-${repo}-2`);
  const st = await canary.begin(repo, info(repo, 2), null);
  assert.strictEqual(st.deployment_id, `deploy-${repo}-2`);
  assert.ok(!calls.some((c) => c[0] === 'rm'), 'same container name: the NEW canary must not be removed');
  const hist = canary.getStatus(repo).history;
  assert.strictEqual(hist[0].status, 'aborted');
  assert.strictEqual(hist[0].abort_reason, 'Replaced by a newer deployment');
  assert.strictEqual(depState(repo, 1), 'CANARY', 'replacing is not a failure of the old deployment');
});


t('a healthy canary widens step by step, waits the full step time, and is promoted after the last step', async () => {
  const repo = newApp();
  const { base } = await start(repo);

  for (let s = 1; s <= 9; s++) await canary.tick(repo, sec(base, s));
  assert.deepStrictEqual(weights(), [], 'no change before the step time is over');

  let st = await canary.tick(repo, sec(base, 10));
  assert.deepStrictEqual([st.step_index, st.weight], [1, 50]);
  assert.deepStrictEqual(weights(), [50]);
  assert.strictEqual(st.canary.window.probes, 0, 'each step starts with a fresh window');

  for (let s = 11; s <= 19; s++) await canary.tick(repo, sec(base, s));
  st = await canary.tick(repo, sec(base, 20));
  assert.deepStrictEqual([st.step_index, st.weight], [2, 100]);

  for (let s = 21; s <= 29; s++) await canary.tick(repo, sec(base, s));
  calls.length = 0;
  st = await canary.tick(repo, sec(base, 30));
  assert.strictEqual(st.status, 'promoted');
  assert.deepStrictEqual(calls, [['weights', 100], ['replace'], ['weights', 0], ['rm', `${repo}-canary`]]);
  assert.strictEqual(depState(repo), 'SUCCESS');
  assert.strictEqual(canary.getStatus(repo).history[0].status, 'promoted');
  assert.ok(st.events.some((e) => e.type === 'promoted'));
});

t('a step is not widened before enough probes were seen, even if the time is up', async () => {
  const repo = newApp();
  const { base } = await start(repo);
  await canary.tick(repo, sec(base, 10));
  assert.deepStrictEqual(weights(), [], 'only one probe so far (needs 3)');
  await canary.tick(repo, sec(base, 11));
  const st = await canary.tick(repo, sec(base, 12));
  assert.strictEqual(st.weight, 50);
});


t('abort: 3 failed health checks in a row -> traffic back to stable, canary removed, deployment failed, stable untouched', async () => {
  const repo = newApp();
  const { base } = await start(repo, { max_error_rate: 0.5, step_seconds: 600 });
  probes.canary = [true, true, true, true, true, true, true, true, true, true, false, false, false];
  let st;
  for (let s = 1; s <= 13; s++) st = await canary.tick(repo, sec(base, s));
  assert.strictEqual(st.status, 'aborted');
  assert.ok(/failed 3 health checks in a row/.test(st.abort_reason), st.abort_reason);
  assert.deepStrictEqual(weights(), [0]);
  assert.ok(calls.some((c) => c[0] === 'rm'), 'canary removed');
  assert.ok(!calls.some((c) => c[0] === 'replace'), 'the stable version was never replaced');
  assert.strictEqual(depState(repo), 'FAILED_AT_CANARY');
  assert.ok(/failed 3 health checks/.test(deploymentService.read(`deploy-${repo}-1`).failure_reason));
});

t('abort: too high an error rate over the step (needs at least 3 probes)', async () => {
  const repo = newApp();
  const { base } = await start(repo, { max_error_rate: 0.2 });
  probes.canary = [false, true, true];
  let st;
  for (let s = 1; s <= 3; s++) st = await canary.tick(repo, sec(base, s));
  assert.strictEqual(st.status, 'aborted');
  assert.ok(/33% of the new version's health checks failed \(limit 20%\)/.test(st.abort_reason), st.abort_reason);
});

t('a tolerated blip does not abort: the error rate stays under the limit', async () => {
  const repo = newApp();
  const { base } = await start(repo, { max_error_rate: 0.2, step_seconds: 10, steps: [100] });
  probes.canary = [true, true, true, true, true, true, true, true, true, false, true, true];
  let st;
  for (let s = 1; s <= 10; s++) st = await canary.tick(repo, sec(base, s));
  assert.strictEqual(st.status, 'promoted', 'a single failed probe in ten is under a 20% limit');
});

t('abort: the canary container stopped', async () => {
  const repo = newApp();
  const { base } = await start(repo);
  canaryUp = false;
  const st = await canary.tick(repo, sec(base, 1));
  assert.strictEqual(st.status, 'aborted');
  assert.strictEqual(st.abort_reason, 'The canary container stopped running');
  assert.strictEqual(depState(repo), 'FAILED_AT_CANARY');
});

t('abort: nginx cannot widen the canary -> abort rather than leave a half-applied split', async () => {
  const repo = newApp();
  const { base } = await start(repo);
  for (let s = 1; s <= 9; s++) await canary.tick(repo, sec(base, s));
  calls.length = 0;
  let calledOnce = false;
  canary.setOps({
    probe: async () => true, containerRunning: async () => true, removeContainer: async (n) => calls.push(['rm', n]),
    applyWeights: async (st, p) => { calls.push(['weights', p]); if (p === 50 && !calledOnce) { calledOnce = true; throw new Error('reload failed'); } },
    replaceStable: async () => true, sleep: async () => {},
  });
  const st = await canary.tick(repo, sec(base, 10));
  assert.strictEqual(st.status, 'aborted');
  assert.ok(/Could not widen the canary: reload failed/.test(st.abort_reason));
  assert.deepStrictEqual(weights(), [50, 0], 'tried 50, then put everything back on stable');
});

t('after Homeport was down, the silent time does not count as healthy time (the step restarts)', async () => {
  const repo = newApp();
  const { base } = await start(repo);
  await canary.tick(repo, sec(base, 2));
  const st = await canary.tick(repo, sec(base, 302));
  assert.strictEqual(st.weight, 10, 'still on the first step');
  assert.ok(st.events.some((e) => e.type === 'resumed'));
});

t('a finished rollout is left alone by tick, and tickAll only visits apps that have a canary', async () => {
  const repo = newApp();
  const { base } = await start(repo);
  canaryUp = false;
  await canary.tick(repo, sec(base, 1));
  calls.length = 0;
  const again = await canary.tick(repo, sec(base, 2));
  assert.strictEqual(again.status, 'aborted');
  assert.deepStrictEqual(calls, [], 'nothing happens to a finished rollout');
  const bare = newApp();
  await canary.tickAll();
  assert.ok(!fs.existsSync(path.join(REPOS, bare, 'canary')), 'an app without a canary is not touched');
  assert.strictEqual(canary.getStatus(repo).current.status, 'aborted', 'a finished rollout stays finished');
  assert.strictEqual(await canary.tick('no-such-app-here', Date.now()), null);
});


t('abort by a person: records who and why; a second abort or an abort with nothing running is refused', async () => {
  const repo = newApp();
  await start(repo);
  const st = await canary.abort(repo, 'looks wrong in the logs', { id: 2, username: 'dave' });
  assert.strictEqual(st.status, 'aborted');
  assert.strictEqual(st.abort_reason, 'looks wrong in the logs');
  assert.deepStrictEqual(weights(), [0]);
  assert.strictEqual(depState(repo), 'FAILED_AT_CANARY');
  await assert.rejects(() => canary.abort(repo, '', null), (e) => e.code === 'NOT_RUNNING');
  await assert.rejects(() => canary.promote(repo, null), (e) => e.code === 'NOT_RUNNING');
  const who = getDb().prepare("SELECT username FROM audit_log WHERE action = 'canary.abort' ORDER BY id DESC LIMIT 1").get();
  assert.strictEqual(who.username, 'dave');
});

t('promote now: skips the remaining steps and promotes without downtime', async () => {
  const repo = newApp();
  await start(repo);
  const st = await canary.promote(repo, { id: 1, username: 'olivia' });
  assert.strictEqual(st.status, 'promoted');
  assert.deepStrictEqual(calls, [['weights', 100], ['replace'], ['weights', 0], ['rm', `${repo}-canary`]]);
  assert.strictEqual(depState(repo), 'SUCCESS');
});

t('promote that fails midway keeps the healthy canary serving everything, says so, and can be retried', async () => {
  const repo = newApp();
  await start(repo);
  replaceOk = false;
  let st = await canary.promote(repo, null);
  assert.strictEqual(st.status, 'promote_failed');
  assert.ok(/still serving all traffic from the canary/.test(st.abort_reason));
  assert.ok(!calls.some((c) => c[0] === 'rm'), 'the canary must NOT be removed: it is serving the users');
  assert.deepStrictEqual(weights(), [100], 'traffic stays on the canary');
  stableHealthy = false;
  await assert.rejects(() => canary.abort(repo, 'x', null), (e) => e.code === 'NOT_RUNNING');
  assert.ok(!calls.some((c) => c[0] === 'rm'));
  assert.deepStrictEqual(weights(), [100]);
  stableHealthy = true;
  replaceOk = true; calls.length = 0;
  st = await canary.promote(repo, null);
  assert.strictEqual(st.status, 'promoted');
});

t('after a failed promotion, abort works while the old version is healthy, and the pipeline may always abort', async () => {
  for (const [healthy, user] of [[true, null], [false, { id: 0, username: 'admin' }]]) {
    const repo = newApp();
    await start(repo);
    replaceOk = false;
    await canary.promote(repo, null);
    stableHealthy = healthy;
    assert.strictEqual((await canary.abort(repo, 'x', user)).status, 'aborted');
    replaceOk = true; stableHealthy = true;
  }
});

t('promote: the new stable container must become healthy before traffic returns to it', async () => {
  const repo = newApp();
  await start(repo);
  stableHealthy = false;
  const st = await canary.promote(repo, null);
  assert.strictEqual(st.status, 'promote_failed');
  assert.ok(/did not become healthy/.test(st.abort_reason));
  assert.ok(!calls.some((c) => c[0] === 'rm'));
  assert.ok(!weights().includes(0), 'traffic never went back to an unhealthy stable container');
});


t('status shows the strategy, the current rollout with probe counts and time to the next step, and a bounded history', async () => {
  const repo = newApp();
  const { base } = await start(repo, { step_seconds: 60 });
  await canary.tick(repo, sec(base, 5));
  const s = canary.getStatus(repo);
  assert.strictEqual(s.strategy.strategy, 'canary');
  assert.strictEqual(s.current.canary.window.probes, 1);
  assert.strictEqual(s.current.stable.window.probes, 1);
  assert.ok(s.current.seconds_to_next_step > 0 && s.current.seconds_to_next_step <= 60);
  assert.deepStrictEqual(s.history, []);
  for (let n = 2; n <= 24; n++) { seedDeployment(repo, `deploy-${repo}-${n}`); await canary.begin(repo, info(repo, n), null); }
  assert.strictEqual(canary.getStatus(repo).history.length, 20);
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try { resetFakes(); await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}\n     ${e.message}`); }
  }
  fs.rmSync(TMP, { recursive: true, force: true });
  if (failed) { console.error(`${failed} test(s) failed`); process.exit(1); }
  console.log('all canary_service tests passed');
  process.exit(0);
})();
