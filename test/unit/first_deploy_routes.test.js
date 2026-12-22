// Run: node test/unit/first_deploy_routes.test.js
// #2 (docs/bugs/S2/SPEC.md): with Cloudflare connected (routing mode tunnel), the pipeline's domain registration
// (API key + skip_routing) pushes the Cloudflare routes, so a new app's address answers right after its first deploy.
// skip_routing still stops the nginx / SSL work the pipeline already did. Real Express app on a random port;
// cloudflareService.syncRoutes, the app logger and nginx-config.sh / provision-ssl.sh are stubs that record calls.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-s2-'));
const REPOS = path.join(TMP, 'repos'); fs.mkdirSync(REPOS);
const DATA = path.join(TMP, 'data'); fs.mkdirSync(DATA);
const SCRIPTS = path.join(TMP, 'scripts'); fs.mkdirSync(SCRIPTS);
const SCRIPT_CALLS = path.join(TMP, 'script-calls.log');
for (const s of ['nginx-config.sh', 'provision-ssl.sh']) {
  fs.writeFileSync(path.join(SCRIPTS, s), `#!/bin/bash\necho "${s} $*" >> "${SCRIPT_CALLS}"\n`, { mode: 0o755 });
}
Object.assign(process.env, {
  REPOS_BASE_PATH: REPOS, DATA_PATH: DATA, SCRIPTS_PATH: SCRIPTS, GITHUB_WEBHOOK_SECRET: 'x',
  SENTINEL_API_KEY: 'test-key-aaaaaaaaaaaaaaaa', API_RATE_LIMIT_MAX: '100000',
});
delete process.env.BASE_DOMAIN; delete process.env.INTERNAL_NGINX; delete process.env.ROUTING_MODE;

const unhandled = [];
process.on('unhandledRejection', (reason) => unhandled.push(reason));

const appConfigService = require('../../src/services/appConfigService');
const cloudflareService = require('../../src/services/cloudflareService');
const logger = require('../../src/services/loggerService');
const authService = require('../../src/services/authService');
const { getDb } = require('../../src/db');
const app = require('../../src/app');

const syncCalls = [];
const pushedHosts = []; // the hostnames the real buildIngress() would push at the moment of each sync
const buildIngress = cloudflareService.buildIngress;
let syncResult = () => Promise.resolve({ synced: true });
cloudflareService.syncRoutes = (opts) => {
  syncCalls.push(opts);
  pushedHosts.push(buildIngress().filter((r) => r.hostname).map((r) => r.hostname));
  return syncResult();
};
const warns = [];
const realLog = logger.log;
logger.log = (repo, level, dep, msg) => { if (level === 'WARN') warns.push(`${repo}: ${msg}`); return realLog(repo, level, dep, msg); };

const KEY = process.env.SENTINEL_API_KEY;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const scriptCalls = () => (fs.existsSync(SCRIPT_CALLS) ? fs.readFileSync(SCRIPT_CALLS, 'utf8').split('\n').filter(Boolean) : []);
async function waitFor(fn, ms = 3000) { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(25); } return fn(); }
let base; let server; let owner;
let appCount = 0;
const results = [];
const t = (name, fn) => results.push([name, fn]);

function newApp() {
  appCount += 1;
  const repo = `s2app${appCount}`;
  appConfigService.createAppConfig(repo, `https://github.com/owner/${repo}.git`, owner.id);
  appConfigService.updateAppConfig(repo, { host_port: 4600 + appCount, container_port: 3000 });
  return repo;
}
function patchDomain(repo, body, { asUser = false } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (asUser) headers.Authorization = `Bearer ${owner.token}`; else headers['x-api-key'] = KEY;
  return fetch(`${base}/apps/${repo}/domain`, { method: 'PATCH', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) })
    .then((r) => r.status);
}
const pipelineBody = (repo) => ({ domain: `${repo}.example.com`, ssl: true, skip_routing: true });
function mode(m, { internalNginx = false } = {}) {
  process.env.ROUTING_MODE = m;
  if (internalNginx) process.env.INTERNAL_NGINX = '1'; else delete process.env.INTERNAL_NGINX;
}

t('T1 tunnel: the pipeline registration (API key + skip_routing) pushes the Cloudflare routes', async () => {
  mode('tunnel');
  const repo = newApp(); const n = syncCalls.length;
  assert.strictEqual(await patchDomain(repo, pipelineBody(repo)), 200);
  assert.ok(await waitFor(() => syncCalls.length > n), 'no route push after the first deploy registered its domain');
  assert.strictEqual(appConfigService.getAppConfig(repo).domain, `${repo}.example.com`);
  assert.ok(pushedHosts.slice(n).some((hosts) => hosts.includes(`${repo}.example.com`)), 'the pushed routes must include the new app');
});

t('T2 tunnel + INTERNAL_NGINX: routes pushed, but the nginx block the pipeline wrote is not rewritten', async () => {
  mode('tunnel', { internalNginx: true });
  const repo = newApp(); const n = syncCalls.length; const s = scriptCalls().length;
  assert.strictEqual(await patchDomain(repo, pipelineBody(repo)), 200);
  assert.ok(await waitFor(() => syncCalls.length > n), 'no route push');
  await sleep(200);
  assert.deepStrictEqual(scriptCalls().slice(s), [], 'nginx-config.sh must not run again');
});

t('T3 nginx mode: skip_routing still skips nginx and SSL, and nothing calls Cloudflare', async () => {
  mode('nginx');
  const repo = newApp(); const n = syncCalls.length; const s = scriptCalls().length;
  assert.strictEqual(await patchDomain(repo, pipelineBody(repo)), 200);
  await sleep(300);
  assert.deepStrictEqual(scriptCalls().slice(s), []);
  assert.strictEqual(syncCalls.length, n);
});

t('T4 without the flag, or from a dashboard user: full routing as before', async () => {
  mode('tunnel');
  const a = newApp(); let n = syncCalls.length;
  assert.strictEqual(await patchDomain(a, { domain: `${a}.example.com` }), 200);
  assert.ok(await waitFor(() => syncCalls.length > n), 'API key without skip_routing: route push');
  const b = newApp(); n = syncCalls.length;
  assert.strictEqual(await patchDomain(b, pipelineBody(b), { asUser: true }), 200);
  assert.ok(await waitFor(() => syncCalls.length > n), 'a dashboard user cannot skip routing: route push');
  mode('nginx');
  const c = newApp(); const s = scriptCalls().length;
  assert.strictEqual(await patchDomain(c, { domain: `${c}.example.com` }), 200);
  assert.ok(await waitFor(() => scriptCalls().slice(s).some((l) => l.startsWith(`nginx-config.sh ${c} `))), 'nginx mode without the flag: nginx written');
});

t('T4b only the API key may skip: a dashboard user sending skip_routing in nginx mode still gets nginx written', async () => {
  mode('nginx');
  const d = newApp(); const s = scriptCalls().length;
  assert.strictEqual(await patchDomain(d, pipelineBody(d), { asUser: true }), 200);
  assert.ok(await waitFor(() => scriptCalls().slice(s).some((l) => l.startsWith(`nginx-config.sh ${d} `))), 'a dashboard user must not skip nginx');
});

t('T5 a failed route push does not fail the request: WARN logged, no unhandled rejection', async () => {
  mode('tunnel');
  const repo = newApp(); const n = syncCalls.length;
  syncResult = () => Promise.reject(new Error('Cloudflare API down'));
  try {
    assert.strictEqual(await patchDomain(repo, pipelineBody(repo)), 200);
    assert.ok(await waitFor(() => syncCalls.length > n), 'no route push');
    assert.ok(await waitFor(() => warns.some((w) => w === `${repo}: Could not update the Cloudflare routes: Cloudflare API down`)), warns.join('\n'));
    await sleep(50);
    assert.deepStrictEqual(unhandled, []);
  } finally { syncResult = () => Promise.resolve({ synced: true }); }
});

t('T5b a route push that throws synchronously does not fail the request either', async () => {
  mode('tunnel');
  const repo = newApp(); const n = syncCalls.length;
  syncResult = () => { throw new Error('sync threw'); };
  try {
    assert.strictEqual(await patchDomain(repo, pipelineBody(repo)), 200);
    assert.ok(syncCalls.length > n, 'no route push');
    assert.ok(await waitFor(() => warns.some((w) => w === `${repo}: Could not update the Cloudflare routes: sync threw`)), warns.join('\n'));
    await sleep(50);
    assert.deepStrictEqual(unhandled, []);
  } finally { syncResult = () => Promise.resolve({ synced: true }); }
});

t('T6 the pipeline path does not force a push (an unchanged route list makes no API call)', async () => {
  mode('tunnel');
  const repo = newApp(); const n = syncCalls.length;
  assert.strictEqual(await patchDomain(repo, pipelineBody(repo)), 200);
  assert.ok(await waitFor(() => syncCalls.length > n), 'no route push');
  for (const opts of syncCalls.slice(n)) assert.ok(!(opts && opts.force), `forced push: ${JSON.stringify(opts)}`);
});

(async () => {
  const info = getDb().prepare("INSERT INTO users (username, email, password_hash, api_key, role) VALUES ('olivia', 'olivia@example.test', 'x', ?, 'owner')")
    .run(authService.generateApiKey());
  owner = { id: Number(info.lastInsertRowid), username: 'olivia', role: 'owner' };
  owner.token = authService.generateAccessToken(owner);
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  let failed = 0;
  for (const [name, fn] of results) {
    try { await fn(); console.log(`PASS ${name}`); } catch (e) { failed += 1; console.log(`FAIL ${name}\n  ${e.message}`); }
  }
  server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  if (failed) { console.error(`${failed} test(s) failed`); process.exit(1); }
  console.log('ALL PASS');
  process.exit(0);
})();
