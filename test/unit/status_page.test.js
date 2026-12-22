// Run: node test/unit/status_page.test.js
// B6: in the 24 hours after a crash the public status page says `down` only when the app has not recovered, and
// `degraded` ("Recovered from a recent problem") only with proof of recovery. Real autopsies (SQLite) and real
// deployment files in temp folders; the live container check is a stub that counts its calls (no Docker).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-status-'));
const REPOS = path.join(TMP, 'repos'); fs.mkdirSync(REPOS);
const DATA = path.join(TMP, 'data'); fs.mkdirSync(DATA);
Object.assign(process.env, {
  REPOS_BASE_PATH: REPOS, DATA_PATH: DATA, SCRIPTS_PATH: path.resolve(__dirname, '../../scripts'),
  GITHUB_WEBHOOK_SECRET: 'x', HOMEPORT_API_KEY: 'test-key-aaaaaaaaaaaaaaaa', API_RATE_LIMIT_MAX: '10000',
});

const alertService = require('../../src/services/alertService');
const flightRecorder = require('../../src/services/flightRecorder');
const deploymentService = require('../../src/services/deploymentService');
const appConfigService = require('../../src/services/appConfigService');
const statusPageService = require('../../src/services/statusPageService');
const app = require('../../src/app');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();

// live check stub: health per app, calls counted per app
let liveHealth = {};
let liveCalls = {};
flightRecorder.inspectContainerState = (repo) => {
  liveCalls[repo] = (liveCalls[repo] || 0) + 1;
  const h = liveHealth[repo];
  return h === null || h === undefined ? null : { container: `${repo}-container`, running: h === 'running', restarting: h === 'crashing', exit_code: 0, oom_killed: false, health: h };
};

// health probe stub (does the app answer HTTP 200 on its health path?): true / false per app; unset = null = "cannot probe"
let probeResult = {};
let probeCalls = {};
flightRecorder.probeHealth = (repo) => {
  probeCalls[repo] = (probeCalls[repo] || 0) + 1;
  return probeResult[repo] === undefined ? null : probeResult[repo];
};

let n = 0;
function newApp({ live, probe } = {}) {
  const repo = `app${++n}`;
  appConfigService.createAppConfig(repo, `https://github.com/x/${repo}`);
  fs.mkdirSync(path.join(REPOS, repo), { recursive: true });
  alertService.saveAlertSettings(repo, { status_page_public: true });
  liveHealth[repo] = live;
  if (probe !== undefined) probeResult[repo] = probe;
  return repo;
}
function crash(repo, { ago, rollback = 'none', drill = false }) {
  return flightRecorder.saveAutopsy({ deployment_id: `deploy-${repo}-1`, repo_name: repo, reason: 'exit_code', detected_at: iso(ago), rollback_status: rollback, drill });
}
let dn = 0;
function deployment(repo, { ago, state, branch = 'main', preview }) {
  const d = { deployment_id: `deploy-${repo}-${1000 + ++dn}`, repo_name: repo, branch, state, created_at: iso(ago) };
  if (preview !== undefined) d.preview = preview;
  deploymentService.create(d);
}
const status = (repo) => statusPageService.getPublicStatus(repo).status;
const calls = (repo) => liveCalls[repo] || 0;

const tests = [];
const t = (name, fn) => tests.push([name, fn]);

t('S1 a crash whose automatic rollback succeeded is "recovered", with no live check', () => {
  const repo = newApp({ live: 'down' });
  crash(repo, { ago: 2 * HOUR, rollback: 'success' });
  assert.strictEqual(status(repo), 'degraded');
  assert.strictEqual(calls(repo), 0);
});

t('S2 a crash Docker recovered from (no rollback) and a running container is "recovered", not down', () => {
  const repo = newApp({ live: 'running' });
  crash(repo, { ago: 10 * MIN, rollback: 'none' });
  assert.strictEqual(status(repo), 'degraded');
  assert.strictEqual(calls(repo), 1);
});

t('S3 a rollback that ended healthy after the crash proves recovery, with no live check', () => {
  const repo = newApp({ live: 'down' });
  crash(repo, { ago: 20 * MIN, rollback: 'failed' });
  deployment(repo, { ago: 5 * MIN, state: 'ROLLED_BACK', branch: 'rollback' });
  assert.strictEqual(status(repo), 'degraded');
  assert.strictEqual(calls(repo), 0);
});

t('S4 a production deploy that succeeded after the crash proves recovery, with no live check', () => {
  const repo = newApp({ live: 'down' });
  crash(repo, { ago: 20 * MIN, rollback: 'none' });
  deployment(repo, { ago: 5 * MIN, state: 'SUCCESS', branch: 'main' });
  assert.strictEqual(status(repo), 'degraded');
  assert.strictEqual(calls(repo), 0);
});

t('S5 a crash 3 h old with no proof of recovery is down when the container is down, crashing or unknown', () => {
  for (const live of ['down', 'crashing', null]) {
    const repo = newApp({ live });
    crash(repo, { ago: 3 * HOUR, rollback: 'none' });
    assert.strictEqual(status(repo), 'down', `live=${live}`);
  }
});

t('S5b a failed or still-pending automatic rollback with no other proof stays down', () => {
  for (const rollback of ['failed', 'pending']) {
    const repo = newApp({ live: 'down' });
    crash(repo, { ago: 3 * HOUR, rollback });
    assert.strictEqual(status(repo), 'down', `rollback=${rollback}`);
    assert.strictEqual(calls(repo), 1, `rollback=${rollback}`);
  }
});

t('S6 previews, failed, in-progress and canary deploys, and rollbacks before the crash, are not proof', () => {
  const cases = [
    { state: 'SUCCESS', branch: 'feature-x', preview: true, ago: 1 * HOUR },
    { state: 'FAILED_AT_DEPLOY', ago: 1 * HOUR },
    { state: 'DEPLOYED', ago: 1 * HOUR },
    { state: 'ROLLING_BACK', branch: 'rollback', ago: 1 * HOUR },
    { state: 'CANARY', ago: 1 * HOUR },
    { state: 'ROLLED_BACK', branch: 'rollback', ago: 4 * HOUR },
  ];
  for (const c of cases) {
    const repo = newApp({ live: 'down' });
    crash(repo, { ago: 3 * HOUR, rollback: 'none' });
    deployment(repo, c);
    assert.strictEqual(status(repo), 'down', JSON.stringify(c));
  }
});

t('S6b a recovering rollback below 10 newer preview deploys still counts', () => {
  const repo = newApp({ live: 'down' });
  crash(repo, { ago: 3 * HOUR, rollback: 'failed' });
  deployment(repo, { ago: 2 * HOUR, state: 'ROLLED_BACK', branch: 'rollback' });
  for (let i = 0; i < 10; i++) deployment(repo, { ago: HOUR - i * MIN, state: 'SUCCESS', branch: `pr-${i}`, preview: true });
  assert.strictEqual(status(repo), 'degraded');
  assert.strictEqual(statusPageService.getPublicStatus(repo).recent_deployments.length, 10, 'display list still 10');
});

t('S7 no crash, or only a drill, is up with no live check', () => {
  const none = newApp({ live: 'down' });
  assert.strictEqual(status(none), 'up');
  const drill = newApp({ live: 'down' });
  crash(drill, { ago: 10 * MIN, rollback: 'none', drill: true });
  assert.strictEqual(status(drill), 'up');
  assert.strictEqual(calls(none) + calls(drill), 0);
});

t('S7b a crash older than 24 h is history, unless the app is still down', () => {
  for (const [live, want] of [['down', 'down'], ['crashing', 'down'], ['running', 'up'], [null, 'up']]) {
    const old = newApp({ live });
    crash(old, { ago: 25 * HOUR, rollback: 'none' });
    assert.strictEqual(status(old), want, String(live));
  }
});

t('the same crash reported every minute while an app is down is one incident', () => {
  const repo = newApp({ live: 'running' });
  for (const ago of [10, 11.3, 12.6]) crash(repo, { ago: ago * MIN, rollback: 'none' });
  crash(repo, { ago: 60 * MIN, rollback: 'none' });
  const page = statusPageService.getPublicStatus(repo);
  assert.deepStrictEqual([page.incidents.length, page.incidents_30d], [2, 2]);
});

t('S8 the live check is cached for 30 seconds per app', () => {
  const repo = newApp({ live: 'running' });
  crash(repo, { ago: 10 * MIN, rollback: 'none' });
  status(repo); status(repo);
  assert.strictEqual(calls(repo), 1, 'second request within 30 s uses the cache');
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 31 * 1000;
    status(repo);
  } finally { Date.now = realNow; }
  assert.strictEqual(calls(repo), 2, 'after 30 s the container is checked again');
});

t('S8b an unknown live result (Docker not answering) is cached too', () => {
  const repo = newApp({ live: null });
  crash(repo, { ago: 10 * MIN, rollback: 'none' });
  assert.strictEqual(status(repo), 'down');
  assert.strictEqual(status(repo), 'down');
  assert.strictEqual(calls(repo), 1, 'a blocking check that returned nothing is not repeated within 30 s');
});

t('S8c a clock that moved backwards does not keep a stale live result', () => {
  const repo = newApp({ live: 'running' });
  crash(repo, { ago: 10 * MIN, rollback: 'none' });
  assert.strictEqual(status(repo), 'degraded');
  liveHealth[repo] = 'down';
  const realNow = Date.now;
  try {
    Date.now = () => realNow() - HOUR;
    assert.strictEqual(status(repo), 'down');
  } finally { Date.now = realNow; }
  assert.strictEqual(calls(repo), 2);
});

t('S9 the public route answers the corrected status with the same fields and no container name', async () => {
  const repo = newApp({ live: 'running' });
  crash(repo, { ago: 10 * MIN, rollback: 'none' });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/status/${repo}`, { headers: { Accept: 'application/json' } });
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.status, 'degraded');
    assert.deepStrictEqual(Object.keys(body).sort(), ['generated_at', 'incidents', 'incidents_30d', 'recent_deployments', 'repo_name', 'status', 'uptime_percent']);
    assert.ok(!JSON.stringify(body).includes('container'), 'no container name in the public response');
  } finally { server.close(); }
});

// ---- B6 follow-up: a rollback that has not passed its health check, or a container that is up but not answering, is not recovery ----

t('S10 rollback still pending: even a running, healthy container is not yet proof (the rollback has to finish)', () => {
  const repo = newApp({ live: 'running', probe: true });
  crash(repo, { ago: 2 * MIN, rollback: 'pending' });
  assert.strictEqual(status(repo), 'down');
});

t('S10b a rollback stuck at pending for over 10 minutes (the server restarted mid-rollback) no longer blocks the live check', () => {
  const stuckHealthy = newApp({ live: 'running', probe: true });
  crash(stuckHealthy, { ago: 30 * MIN, rollback: 'pending' });
  assert.strictEqual(status(stuckHealthy), 'degraded', 'running and answering: recovered');
  const stuckBroken = newApp({ live: 'running', probe: false });
  crash(stuckBroken, { ago: 30 * MIN, rollback: 'pending' });
  assert.strictEqual(status(stuckBroken), 'down', 'running but not answering: still down');
});

t('S11 rollback failed, container running but not answering (the previous build hangs): down', () => {
  const repo = newApp({ live: 'running', probe: false });
  crash(repo, { ago: 3 * MIN, rollback: 'failed' });
  assert.strictEqual(status(repo), 'down');
});

t('S11b rollback failed and the container is stopped or crashing: down', () => {
  for (const live of ['down', 'crashing']) {
    const repo = newApp({ live, probe: false });
    crash(repo, { ago: 3 * MIN, rollback: 'failed' });
    assert.strictEqual(status(repo), 'down', `live=${live}`);
  }
});

t('S11c rollback failed but the app is later running AND answering (someone fixed it): recovered, by the live check', () => {
  const repo = newApp({ live: 'running', probe: true });
  crash(repo, { ago: 3 * MIN, rollback: 'failed' });
  assert.strictEqual(status(repo), 'degraded');
});

t('S12 no rollback (Docker restarted the container): running but not answering is down, running and answering is recovered', () => {
  const broken = newApp({ live: 'running', probe: false });
  crash(broken, { ago: 10 * MIN, rollback: 'none' });
  assert.strictEqual(status(broken), 'down');
  const healthy = newApp({ live: 'running', probe: true });
  crash(healthy, { ago: 10 * MIN, rollback: 'none' });
  assert.strictEqual(status(healthy), 'degraded');
});

t('S12b an app that cannot be probed (no port or health path known) is judged by its container alone, as before', () => {
  const repo = newApp({ live: 'running' });   // probe result unset: null
  crash(repo, { ago: 10 * MIN, rollback: 'none' });
  assert.strictEqual(status(repo), 'degraded');
  assert.strictEqual(probeCalls[repo], 1, 'the probe was asked');
});

t('S13 rollback succeeded (its own health check passed): recovered, and neither the container nor the probe is consulted', () => {
  const repo = newApp({ live: 'down', probe: false });
  crash(repo, { ago: 5 * MIN, rollback: 'success' });
  assert.strictEqual(status(repo), 'degraded');
  assert.strictEqual(calls(repo), 0);
  assert.strictEqual(probeCalls[repo] || 0, 0);
});

t('S14 a preview that deployed successfully is not recovery: production still down stays down, even with a pending or failed rollback', () => {
  for (const rollback of ['none', 'pending', 'failed']) {
    const repo = newApp({ live: 'down', probe: false });
    crash(repo, { ago: 20 * MIN, rollback });
    deployment(repo, { ago: 5 * MIN, state: 'SUCCESS', branch: 'feature/login', preview: true });
    deployment(repo, { ago: 4 * MIN, state: 'SUCCESS', branch: 'feature/other' });
    assert.strictEqual(status(repo), 'down', `rollback=${rollback}`);
  }
});

t('S14b a later successful production deploy still proves recovery after a failed rollback', () => {
  const repo = newApp({ live: 'running', probe: false });
  crash(repo, { ago: 20 * MIN, rollback: 'failed' });
  deployment(repo, { ago: 5 * MIN, state: 'SUCCESS', branch: 'main' });
  assert.strictEqual(status(repo), 'degraded');
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}\n     ${e.message}`); }
  }
  fs.rmSync(TMP, { recursive: true, force: true });
  if (failed) { console.error(`${failed} test(s) failed`); process.exit(1); }
  console.log('all status page tests passed');
  process.exit(0);
})();
