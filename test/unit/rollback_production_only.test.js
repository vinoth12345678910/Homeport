// Run: node test/unit/rollback_production_only.test.js
// B2 (docs/bugs/B2/SPEC.md): production is only ever rolled back to a build that was deployed to production. A preview
// (feature or fork branch) is never a rollback target: not per deployment, not through a signed link, not through the
// plain rollback's previous_image.txt, and not through the Flight Recorder's automatic rollback.
// Real Express app on a random port; stub pipeline.sh, rollback.sh and docker, so nothing real is touched.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-rbprod-'));
const REPOS = path.join(TMP, 'repos'); fs.mkdirSync(REPOS);
const DATA = path.join(TMP, 'data'); fs.mkdirSync(DATA);
const SCRIPTS = path.join(TMP, 'scripts'); fs.mkdirSync(SCRIPTS);
const BIN = path.join(TMP, 'bin'); fs.mkdirSync(BIN);
const ROLLBACK_CALLS = path.join(TMP, 'rollback-calls.log');
fs.writeFileSync(path.join(SCRIPTS, 'rollback.sh'),
  `#!/bin/bash\necho "target=[\${ROLLBACK_TARGET_IMAGE:-}] args=$*" >> "${ROLLBACK_CALLS}"\n`, { mode: 0o755 });
fs.writeFileSync(path.join(SCRIPTS, 'pipeline.sh'), '#!/bin/bash\nexit 0\n', { mode: 0o755 });
fs.writeFileSync(path.join(BIN, 'docker'), '#!/bin/bash\nexit 1\n', { mode: 0o755 }); // Docker "unavailable": images unknown

Object.assign(process.env, {
  REPOS_BASE_PATH: REPOS, DATA_PATH: DATA, SCRIPTS_PATH: SCRIPTS, GITHUB_WEBHOOK_SECRET: 'x',
  HOMEPORT_API_KEY: 'test-key-aaaaaaaaaaaaaaaa', API_RATE_LIMIT_MAX: '100000', PATH: `${BIN}:${process.env.PATH}`,
});

const unhandled = [];
process.on('unhandledRejection', (reason) => unhandled.push(reason));

const appConfigService = require('../../src/services/appConfigService');
const deploymentService = require('../../src/services/deploymentService');
const pipelineService = require('../../src/services/pipelineService');
const teamService = require('../../src/services/teamService');
const safeRollout = require('../../src/services/safeRollout');
const flightRecorder = require('../../src/services/flightRecorder');
const canaryService = require('../../src/services/canaryService');
const { createDeployment } = require('../../src/models/deployment');
const app = require('../../src/app');

const KEY = process.env.HOMEPORT_API_KEY;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function t(name, fn) { results.push([name, fn]); }
let base; let server;

const api = (method, url) => fetch(base + url, { method, headers: { 'x-api-key': KEY }, signal: AbortSignal.timeout(5000) })
  .then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
const rollbackCalls = () => (fs.existsSync(ROLLBACK_CALLS) ? fs.readFileSync(ROLLBACK_CALLS, 'utf8').split('\n').filter(Boolean) : []);
/** Wait for a rollback.sh call after index `since` that matches `re`; returns it, or null after 4 s. */
async function waitForRollbackCall(since, re) {
  const end = Date.now() + 4000;
  for (;;) {
    const hit = rollbackCalls().slice(since).find((l) => re.test(l));
    if (hit || Date.now() > end) return hit || null;
    await sleep(25);
  }
}
const recordCount = (repo) => fs.readdirSync(path.join(REPOS, repo, 'deployments')).length;

/** A finished deployment record as the pipeline leaves it. `preview` omitted = a record from before the stamp existed. */
function seed(repo, id, branch, { preview, state = 'SUCCESS', at = '2026-01-01T00:00:00Z' } = {}) {
  const dir = path.join(REPOS, repo, 'deployments'); fs.mkdirSync(dir, { recursive: true });
  const rec = { deployment_id: id, repo_name: repo, branch, commit_hash: `sha-${id}`, state, created_at: at, updated_at: at, failure_reason: null };
  if (preview !== undefined) rec.preview = preview;
  fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(rec));
}
const pointTo = (repo, file, id) => fs.writeFileSync(path.join(REPOS, repo, file), `${repo}:${id}\n`);
function newApp(repo, productionBranch) {
  appConfigService.createAppConfig(repo, `https://github.com/owner/${repo}.git`, null);
  appConfigService.updateAppConfig(repo, { host_port: 4500 + results.length, container_port: 3000 });
  if (productionBranch) teamService.setProtection(repo, { production_branch: productionBranch });
}

// Canary abort is a side effect of a rollback; a refused rollback must not cause it.
const canaryAborts = [];
const realAbort = canaryService.abort;
canaryService.abort = async (repo, opts) => { canaryAborts.push(repo); return realAbort.call(canaryService, repo, opts); };

// ---- myapp: production on main, previews on feature branches --------------------------------------------------
// d1 main (legacy, no stamp)   d2 feature/x (legacy, no stamp)   d3 main stamped production   d4 feature/y stamped preview
function seedMyapp() {
  seed('myapp', 'deploy-myapp-1', 'main', { at: '2026-01-01T00:00:01Z' });
  seed('myapp', 'deploy-myapp-2', 'feature/x', { at: '2026-01-01T00:00:02Z' });
  seed('myapp', 'deploy-myapp-3', 'main', { preview: false, at: '2026-01-01T00:00:03Z' });
  seed('myapp', 'deploy-myapp-4', 'feature/y', { preview: true, at: '2026-01-01T00:00:04Z' });
  pointTo('myapp', 'active_image.txt', 'deploy-myapp-3');
  fs.writeFileSync(path.join(REPOS, 'myapp', 'active_container.txt'), 'myapp\n');
}

t('T1: every deploy is stamped preview true/false when it starts, by the same rule pipeline.sh uses', () => {
  const stamp = (repo, branch) => {
    const d = createDeployment({ repo_name: repo, branch, commit_hash: 'HEAD', pusher: 't', timestamp: `${Date.now()}${Math.floor(Math.random() * 1e6)}` });
    deploymentService.create(d);
    pipelineService.trigger(repo, d.deployment_id, `https://github.com/owner/${repo}.git`, 'HEAD', 4600, 3000, '/health', branch);
    return deploymentService.read(d.deployment_id).preview;
  };
  assert.strictEqual(stamp('myapp', 'feature/x'), true, 'feature branch');
  assert.strictEqual(stamp('myapp', 'main'), false, 'main');
  assert.strictEqual(stamp('myapp', 'master'), false, 'master');
  assert.strictEqual(stamp('myapp', 'owner-main'), true, 'a fork preview key is never production');
  assert.strictEqual(stamp('relapp', 'release'), false, 'custom production branch');
  assert.strictEqual(stamp('relapp', 'main'), true, 'main is a preview when the app names another production branch');
});

t('T1b: a failure to write the stamp never stops the deploy from starting', () => {
  const d = createDeployment({ repo_name: 'myapp', branch: 'feature/q', commit_hash: 'HEAD', pusher: 't', timestamp: `${Date.now()}9` });
  deploymentService.create(d);
  const realPatch = deploymentService.patch;
  deploymentService.patch = () => { throw new Error('disk full'); };
  try {
    assert.doesNotThrow(() => pipelineService.trigger('myapp', d.deployment_id, 'https://github.com/owner/myapp.git', 'HEAD', 4601, 3000, '/health', 'feature/q'));
  } finally { deploymentService.patch = realPatch; }
  const log = fs.readFileSync(path.join(REPOS, 'myapp', 'logs', 'homeport.log'), 'utf8');
  assert.match(log, new RegExp(`\\[${d.deployment_id}\\] Could not record preview=true on the deployment: disk full`));
});

t('T2: the versions list holds production deployments only (stamped and legacy records)', async () => {
  const r = await api('GET', '/apps/myapp/versions');
  assert.strictEqual(r.status, 200);
  const ids = r.body.map((v) => v.deployment_id).filter((id) => /^deploy-myapp-[1-4]$/.test(id)).sort();
  assert.deepStrictEqual(ids, ['deploy-myapp-1', 'deploy-myapp-3']);
});

t('T3: per-deployment rollback to a preview is refused and starts nothing', async () => {
  const before = [recordCount('myapp'), rollbackCalls().length, canaryAborts.length];
  for (const id of ['deploy-myapp-4', 'deploy-myapp-2']) {
    const r = await api('POST', `/apps/myapp/deployments/${id}/rollback`);
    assert.strictEqual(r.status, 400, `${id}: got ${r.status} ${JSON.stringify(r.body)}`);
    assert.match(r.body.message, /production deployment/);
  }
  await sleep(200);
  assert.deepStrictEqual([recordCount('myapp'), rollbackCalls().length, canaryAborts.length], before);
});

t('T4: a rollback token and a signed link for a preview are refused', async () => {
  assert.strictEqual((await api('POST', '/apps/myapp/deployments/deploy-myapp-4/rollback-token')).status, 400);
  const { token } = safeRollout.createRollbackToken('myapp', 'deploy-myapp-4');
  const before = [recordCount('myapp'), rollbackCalls().length];
  assert.strictEqual((await api('GET', `/rollback-links/${token}`)).status, 400);
  assert.strictEqual((await api('POST', `/rollback-links/${token}`)).status, 400);
  await sleep(200);
  assert.deepStrictEqual([recordCount('myapp'), rollbackCalls().length], before);
});

t('T5: the stamp wins over the branch rule when the production branch changed after the deploy', async () => {
  // relapp now deploys "release" to production. r1 went to production while main was the production branch;
  // r2 is a preview of release built before the switch.
  seed('relapp', 'deploy-relapp-1', 'main', { preview: false });
  seed('relapp', 'deploy-relapp-2', 'release', { preview: true });
  fs.writeFileSync(path.join(REPOS, 'relapp', 'active_container.txt'), 'relapp\n');
  assert.strictEqual((await api('POST', '/apps/relapp/deployments/deploy-relapp-2/rollback')).status, 400);
  const n = rollbackCalls().length;
  assert.strictEqual((await api('POST', '/apps/relapp/deployments/deploy-relapp-1/rollback')).status, 200);
  assert.ok(await waitForRollbackCall(n, /target=\[relapp:deploy-relapp-1\]/), 'rollback.sh not run for the target');
});

t('T6: the plain rollback refuses when previous_image.txt names a preview, before anything runs', async () => {
  for (const id of ['deploy-myapp-4', 'deploy-myapp-2']) {
    pointTo('myapp', 'previous_image.txt', id);
    const before = [recordCount('myapp'), rollbackCalls().length, canaryAborts.length];
    const r = await api('POST', '/apps/myapp/rollback');
    assert.strictEqual(r.status, 409, `${id}: got ${r.status} ${JSON.stringify(r.body)}`);
    assert.match(r.body.message, /preview/);
    await sleep(200);
    assert.deepStrictEqual([recordCount('myapp'), rollbackCalls().length, canaryAborts.length], before);
  }
});

t('T7: automatic rollback after a crash never picks a preview, and its last-resort fallback refuses one', async () => {
  // myapp: the crashing build is d3; previous_image.txt still names the preview d4 (left over from B2).
  pointTo('myapp', 'previous_image.txt', 'deploy-myapp-4');
  let n = rollbackCalls().length;
  const saved = flightRecorder.handleCrash('myapp', 'deploy-myapp-3', { reason: 'exit_code', exit_code: 1, oom_killed: false });
  assert.notStrictEqual(saved.rolled_back_to, 'deploy-myapp-4');
  assert.notStrictEqual(saved.rolled_back_to, 'deploy-myapp-2');
  assert.strictEqual(saved.rolled_back_to, 'deploy-myapp-1');
  assert.ok(await waitForRollbackCall(n, /target=\[myapp:deploy-myapp-1\]/), 'rollback.sh not run for the target');

  // fbapp: the only other build is a preview, and previous_image.txt names it.
  seed('fbapp', 'deploy-fbapp-1', 'main', { preview: false });
  seed('fbapp', 'deploy-fbapp-2', 'feature/z', { preview: true });
  pointTo('fbapp', 'active_image.txt', 'deploy-fbapp-1');
  pointTo('fbapp', 'previous_image.txt', 'deploy-fbapp-2');
  fs.writeFileSync(path.join(REPOS, 'fbapp', 'active_container.txt'), 'fbapp\n');
  n = rollbackCalls().length;
  const records = recordCount('fbapp');
  const fb = flightRecorder.handleCrash('fbapp', 'deploy-fbapp-1', { reason: 'exit_code', exit_code: 1, oom_killed: false });
  assert.strictEqual(fb.rolled_back_to || null, null, `rolled back to ${fb.rolled_back_to}`);
  // The reason is not stored with the autopsy (no column for it); it is written to the app's log.
  const log = fs.readFileSync(path.join(REPOS, 'fbapp', 'logs', 'homeport.log'), 'utf8');
  assert.match(log, new RegExp(`Crash autopsy ${fb.id} recorded \\(reason=exit_code, rollback=none: The previous build is a preview`));
  await sleep(300);
  assert.strictEqual(rollbackCalls().length, n, 'rollback.sh ran');
  assert.strictEqual(recordCount('fbapp'), records, 'a rollback record was created');
});

t('T8: production rollbacks work as before (per deployment, plain, and an unknown previous tag)', async () => {
  let n = rollbackCalls().length;
  assert.strictEqual((await api('POST', '/apps/myapp/deployments/deploy-myapp-1/rollback')).status, 200);
  assert.ok(await waitForRollbackCall(n, /target=\[myapp:deploy-myapp-1\] args=myapp /), 'rollback.sh not run for the target');

  for (const prev of ['deploy-myapp-3', 'deploy-myapp-1', 'deploy-unknown-9']) {
    pointTo('myapp', 'previous_image.txt', prev);
    n = rollbackCalls().length;
    const r = await api('POST', '/apps/myapp/rollback');
    assert.strictEqual(r.status, 200, `${prev}: got ${r.status} ${JSON.stringify(r.body)}`);
    assert.ok(await waitForRollbackCall(n, /target=\[\] args=myapp /), `${prev}: rollback.sh not run without a target`);
  }
});

t('T9: no route threw an unhandled error', () => {
  assert.deepStrictEqual(unhandled.map((e) => String(e && e.message || e)), []);
});

(async () => {
  newApp('myapp'); newApp('relapp', 'release'); newApp('fbapp');
  seedMyapp();
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;

  let failed = 0;
  for (const [name, fn] of results) {
    try { await fn(); console.log(`  ok   ${name}`); } catch (err) { failed++; console.log(`  FAIL ${name}\n       ${err.message.split('\n')[0]}`); }
  }
  console.log(`\n${results.length - failed}/${results.length} passed`);
  server.close();
  await sleep(300); // let the stub scripts finish before the temp folder goes
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
