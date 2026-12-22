// Run: node test/unit/monorepo.test.js
// T4 (docs/bugs/TRACKER.md): one repository with several folders can be deployed as several apps, and a push reaches all of them.
// Real Express app on a random port; the pipeline is a stub that records what it was asked to run.
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-mono-'));
const dir = (name) => { const d = path.join(TMP, name); fs.mkdirSync(d); return d; };
const SCRIPTS = dir('scripts');
fs.writeFileSync(path.join(SCRIPTS, 'pipeline.sh'), `#!/bin/bash\necho "$1=\${APP_ROOT_DIR-unset}" >> "${TMP}/pipeline.log"\n`, { mode: 0o755 });
Object.assign(process.env, {
  REPOS_BASE_PATH: dir('repos'), DATA_PATH: dir('data'), SCRIPTS_PATH: SCRIPTS, GITHUB_WEBHOOK_SECRET: 'hook-secret',
  HOMEPORT_API_KEY: 'test-key-aaaaaaaaaaaaaaaa', API_RATE_LIMIT_MAX: '100000', WEBHOOK_RATE_LIMIT_MAX: '100000', ROUTING_MODE: 'none',
});
delete process.env.BASE_DOMAIN;

const appConfigService = require('../../src/services/appConfigService');
const pipelineService = require('../../src/services/pipelineService');
const authService = require('../../src/services/authService');
const teamService = require('../../src/services/teamService');
const { getDb } = require('../../src/db');
const app = require('../../src/app');

const realTrigger = pipelineService.trigger;
let triggered = [];
pipelineService.trigger = (...a) => { triggered.push({ app: a[0], branch: a[7] }); };

let base; let server; const people = {};
const tests = [];
const t = (name, fn) => tests.push([name, fn]);
function addUser(username, role) {
  const info = getDb().prepare("INSERT INTO users (username, email, password_hash, api_key, role) VALUES (?, ?, 'x', ?, ?)")
    .run(username, `${username}@example.test`, authService.generateApiKey(), role);
  const user = { id: Number(info.lastInsertRowid), username, role };
  user.token = authService.generateAccessToken(user);
  people[username] = user;
}
async function call(method, url, body, as = people.olivia) {
  const r = await fetch(base + url, { method, headers: { Authorization: `Bearer ${as.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const imp = (name, rootDir, repo = 'mono') => call('POST', '/apps/import', { repo_name: name, repo_url: `https://github.com/acme/${repo}`, branch: 'main', ...(rootDir === undefined ? {} : { root_dir: rootDir }) });
async function push(repo, branch, extra = {}) {
  const body = JSON.stringify({
    ref: `refs/heads/${branch}`, after: crypto.randomBytes(20).toString('hex'), pusher: { name: 'dave' },
    repository: { name: repo, full_name: `acme/${repo}`, clone_url: `https://github.com/acme/${repo}.git` }, ...extra,
  });
  const sig = `sha256=${crypto.createHmac('sha256', 'hook-secret').update(body).digest('hex')}`;
  const r = await fetch(`${base}/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-hub-signature-256': sig }, body });
  return { status: r.status, body: await r.json() };
}

t('two apps from two folders of one repository; the same folder twice is refused', async () => {
  const a = await imp('shop-web', 'frontend/');
  assert.deepStrictEqual([a.status, a.body.app.root_dir], [201, 'frontend'], JSON.stringify(a.body));
  assert.strictEqual((await imp('shop-api', './backend')).status, 201);
  const twice = await imp('shop-web2', 'frontend');
  assert(twice.status === 409 && /shop-web/.test(twice.body.message), JSON.stringify(twice));
  assert.strictEqual(appConfigService.getAppConfig('shop-web2'), null);
});

t('a folder must stay inside the repository', async () => {
  for (const bad of ['../x', 'a/../../b', '/etc', 'a b', 'a;b', '-rf', '$(id)', 'a//b', 5, {}, 'x'.repeat(300)]) {
    assert.strictEqual((await imp('bad-one', bad, 'other')).status, 400, JSON.stringify(bad));
    assert.strictEqual((await call('POST', '/apps/shop-web/config', { root_dir: bad })).status, 400, JSON.stringify(bad));
  }
  assert.strictEqual(appConfigService.getAppConfig('bad-one'), null);
});

t('a push deploys every app of the repository, each on its own', async () => {
  triggered = [];
  const r = await push('mono', 'main');
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.deepStrictEqual(triggered.map((x) => x.app).sort(), ['shop-api', 'shop-web']);
  assert.deepStrictEqual(r.body.apps.map((x) => x.repo_name).sort(), ['shop-api', 'shop-web']);
  assert.strictEqual(new Set(r.body.apps.map((x) => x.deployment_id)).size, 2);
  triggered = [];
  await push('mono', 'feature/x');
  assert.deepStrictEqual(triggered.map((x) => `${x.app}:${x.branch}`).sort(), ['shop-api:feature/x', 'shop-web:feature/x'], 'previews too');
});

t('deleting a branch cleans up the preview of every app', async () => {
  for (const n of ['shop-web', 'shop-api']) appConfigService.updateAppConfig(n, { previews: { 'feature/x': { host_port: 4900, domain: null } } });
  assert.strictEqual((await push('mono', 'feature/x', { deleted: true, after: '0'.repeat(40) })).status, 200);
  for (const n of ['shop-web', 'shop-api']) assert.deepStrictEqual(appConfigService.getAppConfig(n).previews, {}, n);
});

t('one app that fails does not stop the others', async () => {
  const real = teamService.requiresApproval;
  teamService.requiresApproval = (n) => { if (n === 'shop-api') throw new Error('boom'); return real(n); };
  triggered = [];
  try { await push('mono', 'main'); } finally { teamService.requiresApproval = real; }
  assert.deepStrictEqual(triggered.map((x) => x.app), ['shop-web']);
});

t('a repository with one app answers a push exactly as before', async () => {
  assert.strictEqual((await imp('solo-app', undefined, 'single')).status, 201);
  const r = await push('single', 'main');
  assert.deepStrictEqual([r.status, typeof r.body.deployment_id, r.body.is_preview, r.body.apps], [200, 'string', false, undefined]);
  assert.strictEqual((await imp('solo-again', undefined, 'single')).status, 409, 'the whole repository twice is still refused');
});

t('a fork still belongs to one app only', () => {
  teamService.registerSource({ repoName: 'shop-web', fullName: 'eve/mono', kind: 'fork', userId: people.dave.id });
  assert.throws(() => teamService.registerSource({ repoName: 'shop-api', fullName: 'eve/mono', kind: 'fork', userId: people.dave.id }), /already connected/);
  assert.throws(() => teamService.registerSource({ repoName: 'solo-app', fullName: 'acme/mono', kind: 'fork', userId: people.dave.id }), /already connected/);
});

t('the pipeline is told the folder', async () => {
  realTrigger('shop-web', 'dep-m1', 'https://github.com/acme/mono', 'HEAD', 4950, 3000, '/health', 'main');
  realTrigger('solo-app', 'dep-m2', 'https://github.com/acme/single', 'HEAD', 4951, 3000, '/health', 'main');
  const log = path.join(TMP, 'pipeline.log');
  for (let i = 0; i < 80 && (!fs.existsSync(log) || fs.readFileSync(log, 'utf8').split('\n').length < 3); i += 1) await new Promise((r) => setTimeout(r, 25));
  assert.deepStrictEqual(fs.readFileSync(log, 'utf8').trim().split('\n').sort(), ['shop-web=frontend', 'solo-app=']);
});

t('the folder can be changed later, and cleared', async () => {
  assert.strictEqual((await call('POST', '/apps/shop-web/config', { root_dir: 'web' })).body.root_dir, 'web');
  assert.strictEqual((await call('POST', '/apps/shop-web/config', { root_dir: 'backend' })).status, 409, 'shop-api is built from it');
  assert.strictEqual((await call('POST', '/apps/shop-web/config', { root_dir: '' })).body.root_dir, null);
});

(async () => {
  addUser('olivia', 'owner'); addUser('dave', 'developer');
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed += 1; console.log(`FAIL ${name}\n     ${String(e.message).split('\n').slice(0, 8).join('\n     ')}`); }
  }
  server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(failed ? `${failed} test(s) failed` : 'all monorepo tests passed');
  process.exit(failed ? 1 : 0);
})();
