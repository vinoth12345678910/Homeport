// Run: node test/unit/preview_branches.test.js
// An app can choose which branches get a preview: a push to any other branch is ignored (nothing is built), while
// production pushes and the dashboard's "Deploy a branch" are never filtered. No rules = every branch, as before.
// Endpoints: GET/PUT /apps/:repoName/preview-branches. The deploy pipeline is replaced by a recorder.
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-pvbranch-'));
const REPOS = path.join(TMP, 'repos'); fs.mkdirSync(REPOS);
const DATA = path.join(TMP, 'data'); fs.mkdirSync(DATA);
const BIN = path.join(TMP, 'bin'); fs.mkdirSync(BIN);
fs.writeFileSync(path.join(BIN, 'docker'), '#!/bin/bash\nexit 0\n', { mode: 0o755 });

const SECRET = 'webhook-secret-for-tests';
Object.assign(process.env, {
  REPOS_BASE_PATH: REPOS, DATA_PATH: DATA, SCRIPTS_PATH: path.resolve(__dirname, '../../scripts'), GITHUB_WEBHOOK_SECRET: SECRET,
  SENTINEL_API_KEY: 'test-key-aaaaaaaaaaaaaaaa', API_RATE_LIMIT_MAX: '100000', PATH: `${BIN}:${process.env.PATH}`,
  ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef', ROUTING_MODE: 'none',
});
delete process.env.BASE_DOMAIN;

const pipelineService = require('../../src/services/pipelineService');
const triggered = [];
pipelineService.trigger = (repo, deploymentId, repoUrl, commit, hostPort, containerPort, healthPath, branch) => { triggered.push({ repo, branch }); };

const appConfigService = require('../../src/services/appConfigService');
const deploymentService = require('../../src/services/deploymentService');
const app = require('../../src/app');

const KEY = process.env.SENTINEL_API_KEY;
const APP = 'webapp';
const results = [];
function t(name, fn) { results.push([name, fn]); }
let base; let server;

const api = (method, url, body) => fetch(base + url, {
  method, headers: { 'x-api-key': KEY, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
}).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));

let n = 0;
function push(branch) {
  const payload = {
    ref: `refs/heads/${branch}`, after: crypto.createHash('sha1').update(`${branch}-${n++}`).digest('hex'), pusher: { name: 'dev' },
    repository: { name: APP, full_name: `owner/${APP}`, clone_url: `https://github.com/owner/${APP}.git` },
  };
  const raw = Buffer.from(JSON.stringify(payload));
  const sig = 'sha256=' + crypto.createHmac('sha256', SECRET).update(raw).digest('hex');
  return fetch(base + '/webhook', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig, 'x-github-delivery': crypto.randomUUID() }, body: raw,
  }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
}
const deployedBranches = () => triggered.map((x) => x.branch);

t('no rules yet: GET says every branch, and a push to any branch deploys a preview as before', async () => {
  const got = await api('GET', `/apps/${APP}/preview-branches`);
  assert.strictEqual(got.status, 200);
  assert.deepStrictEqual(got.body, { branches: null });
  const r = await push('feature/anything');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.is_preview, true);
  assert.deepStrictEqual(deployedBranches(), ['feature/anything']);
});

t('PUT saves the chosen branches and GET returns them', async () => {
  const put = await api('PUT', `/apps/${APP}/preview-branches`, { branches: ['feature/a', ' hotfix ', 'release/*', 'feature/a'] });
  assert.strictEqual(put.status, 200);
  assert.deepStrictEqual(put.body.branches, ['feature/a', 'hotfix', 'release/*']);
  assert.deepStrictEqual((await api('GET', `/apps/${APP}/preview-branches`)).body, { branches: ['feature/a', 'hotfix', 'release/*'] });
});

t('a push to a chosen branch (exact, sub-path or wildcard) still deploys a preview', async () => {
  triggered.length = 0;
  for (const b of ['feature/a', 'hotfix/login', 'release/2.1']) {
    const r = await push(b);
    assert.strictEqual(r.status, 200, b);
    assert.strictEqual(r.body.is_preview, true, b);
  }
  assert.deepStrictEqual(deployedBranches(), ['feature/a', 'hotfix/login', 'release/2.1']);
});

t('a push to a branch that was not chosen is ignored: 200, nothing built, no deployment recorded', async () => {
  triggered.length = 0;
  const before = deploymentService.listByApp(APP).length;
  for (const b of ['feature/b', 'feature', 'experiment/x', 'feature/ab']) {
    const r = await push(b);
    assert.strictEqual(r.status, 200, b);
    assert.strictEqual(r.body.ignored, true, `${b} must be ignored: ${JSON.stringify(r.body)}`);
    assert.ok(/not selected/i.test(r.body.message), r.body.message);
  }
  assert.deepStrictEqual(triggered, [], 'nothing was built');
  assert.strictEqual(deploymentService.listByApp(APP).length, before, 'no deployment record was created');
});

t('production pushes are never filtered, whatever the rules say', async () => {
  triggered.length = 0;
  const r = await push('main');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.is_preview, false);
  assert.deepStrictEqual(deployedBranches(), ['main']);
});

t('the dashboard\'s "Deploy a branch" can still deploy a branch that was not chosen', async () => {
  triggered.length = 0;
  const r = await api('POST', `/apps/${APP}/deploy`, { branch: 'experiment/manual' });
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  assert.deepStrictEqual(deployedBranches(), ['experiment/manual']);
});

t('bad input is refused with 400 and the saved rules are unchanged', async () => {
  const keep = (await api('GET', `/apps/${APP}/preview-branches`)).body;
  for (const body of [{ branches: 'feature/a' }, { branches: ['ok', 'bad branch!'] }, { branches: ['../etc'] }, { branches: Array.from({ length: 51 }, (_, i) => `b${i}`) }, {}, { branches: [42] }]) {
    const r = await api('PUT', `/apps/${APP}/preview-branches`, body);
    assert.strictEqual(r.status, 400, JSON.stringify(body).slice(0, 60));
  }
  assert.deepStrictEqual((await api('GET', `/apps/${APP}/preview-branches`)).body, keep);
});

t('an unknown app is 404, and no key is 401', async () => {
  assert.strictEqual((await api('GET', '/apps/nothere/preview-branches')).status, 404);
  assert.strictEqual((await fetch(`${base}/apps/${APP}/preview-branches`)).status, 401);
});

t('an empty list or null goes back to every branch', async () => {
  for (const body of [{ branches: [] }, { branches: null }]) {
    await api('PUT', `/apps/${APP}/preview-branches`, { branches: ['feature/a'] });
    const put = await api('PUT', `/apps/${APP}/preview-branches`, body);
    assert.strictEqual(put.status, 200);
    assert.deepStrictEqual(put.body, { branches: null });
  }
  triggered.length = 0;
  assert.strictEqual((await push('feature/zzz')).body.is_preview, true);
  assert.deepStrictEqual(deployedBranches(), ['feature/zzz']);
});

(async () => {
  appConfigService.createAppConfig(APP, `https://github.com/owner/${APP}.git`, null);
  appConfigService.updateAppConfig(APP, { host_port: 4100, previews: {} });
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;

  let failed = 0;
  for (const [name, fn] of results) {
    try { await fn(); console.log(`  ok   ${name}`); } catch (err) { failed++; console.log(`  FAIL ${name}\n       ${err.message}`); }
  }
  console.log(`\n${results.length - failed}/${results.length} passed`);
  server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
