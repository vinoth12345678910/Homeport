// Run: node test/unit/preview_cleanup.test.js
// B1 (docs/bugs/B1/SPEC.md): removing a preview must remove all of it and answer promptly, through both the GitHub
// branch-delete webhook and DELETE /apps/:repoName/previews/:branch. Routing runs with ROUTING_MODE=tunnel and
// INTERNAL_NGINX=1 against temp nginx folders, a stub nginx-config.sh, a stub docker and a local mock of the
// Cloudflare tunnel-configuration API, so nothing real is touched.
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-pvclean-'));
const REPOS = path.join(TMP, 'repos'); fs.mkdirSync(REPOS);
const DATA = path.join(TMP, 'data'); fs.mkdirSync(DATA);
const SCRIPTS = path.join(TMP, 'scripts'); fs.mkdirSync(SCRIPTS);
const BIN = path.join(TMP, 'bin'); fs.mkdirSync(BIN);
const AVAIL = path.join(TMP, 'sites-available'); fs.mkdirSync(AVAIL);
const ENABLED = path.join(TMP, 'sites-enabled'); fs.mkdirSync(ENABLED);
const NGINX_CALLS = path.join(TMP, 'nginx-config-calls.log');
fs.writeFileSync(path.join(SCRIPTS, 'nginx-config.sh'), `#!/bin/bash\necho "$*" >> "${NGINX_CALLS}"\n`, { mode: 0o755 });
fs.writeFileSync(path.join(BIN, 'docker'), '#!/bin/bash\nexit 0\n', { mode: 0o755 });

const SECRET = 'webhook-secret-for-tests';
Object.assign(process.env, {
  REPOS_BASE_PATH: REPOS, DATA_PATH: DATA, SCRIPTS_PATH: SCRIPTS, GITHUB_WEBHOOK_SECRET: SECRET,
  SENTINEL_API_KEY: 'test-key-aaaaaaaaaaaaaaaa', API_RATE_LIMIT_MAX: '100000',
  ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef',
  ROUTING_MODE: 'tunnel', INTERNAL_NGINX: '1', NGINX_SITES_AVAILABLE: AVAIL, NGINX_SITES_ENABLED: ENABLED,
  NGINX_RELOAD_CMD: 'true', PATH: `${BIN}:${process.env.PATH}`,
});

// server.js logs unhandled rejections and keeps running; record them here the same way so a throw in a route is a
// test failure instead of a crash of the test process.
const unhandled = [];
process.on('unhandledRejection', (reason) => unhandled.push(reason));

// The one Cloudflare call routing makes: PUT the tunnel's ingress rules. Every pushed ingress is recorded.
const pushedIngress = [];
const cfMock = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    if (req.method === 'PUT' && req.url === '/client/v4/accounts/acct1/cfd_tunnel/tun1/configurations') {
      pushedIngress.push(JSON.parse(raw).config.ingress.map((r) => r.hostname).filter(Boolean));
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ success: true, errors: [], result: {} }));
  });
});

const appConfigService = require('../../src/services/appConfigService');
const settingsService = require('../../src/services/settingsService');
const domainService = require('../../src/services/domainService');
const cloudflareService = require('../../src/services/cloudflareService');
const app = require('../../src/app');

const KEY = process.env.SENTINEL_API_KEY;
const APP = 'webapp';
const PROD_DOMAIN = 'webapp.example.com';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function t(name, fn) { results.push([name, fn]); }
let base; let server;

function webhook(payload) {
  const raw = Buffer.from(JSON.stringify(payload));
  const sig = 'sha256=' + crypto.createHmac('sha256', SECRET).update(raw).digest('hex');
  return fetch(base + '/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig, 'x-github-delivery': crypto.randomUUID() },
    body: raw,
    signal: AbortSignal.timeout(5000),
  }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
}
const branchDeleted = (branch) => ({
  ref: `refs/heads/${branch}`, deleted: true, after: '0'.repeat(40), pusher: { name: 'dev' },
  repository: { name: APP, full_name: `owner/${APP}`, clone_url: `https://github.com/owner/${APP}.git` },
});

/** Register a preview with a domain, plant its nginx files and push its route, as a finished preview deploy leaves them. */
async function addPreview(branch, domain, port) {
  const previews = appConfigService.getAppConfig(APP).previews || {};
  previews[branch] = { host_port: port, domain, deployment_id: `d-${port}` };
  appConfigService.updateAppConfig(APP, { previews });
  const conf = domainService.nginxConfPath(domain);
  fs.writeFileSync(conf, 'server {}\n');
  fs.writeFileSync(path.join(ENABLED, path.basename(conf)), 'server {}\n');
  await cloudflareService.syncRoutes();
  assert.ok(pushedIngress[pushedIngress.length - 1].includes(domain), 'precondition: the preview is routed at Cloudflare');
  fs.rmSync(NGINX_CALLS, { force: true });
  return conf;
}
const nginxCalls = () => (fs.existsSync(NGINX_CALLS) ? fs.readFileSync(NGINX_CALLS, 'utf8').split('\n').filter(Boolean) : []);

/**
 * Wait until routing re-applied in the background has pushed a new ingress to Cloudflare. applyRouting writes every
 * nginx block before it syncs, so once the push arrives the nginx call log is final too.
 */
async function nextPush(countBefore) {
  const end = Date.now() + 5000;
  while (pushedIngress.length === countBefore) {
    assert.ok(Date.now() < end, 'routing was not re-applied: no new ingress was pushed to Cloudflare');
    await sleep(20);
  }
  return pushedIngress[pushedIngress.length - 1];
}

t('T1: domainService exports removePreviewRouting', () => {
  assert.strictEqual(typeof domainService.removePreviewRouting, 'function');
});

t('T2+T3: a signed branch-delete push removes the preview, its nginx block and its route, and answers promptly', async () => {
  const domain = 'feature-due-dates--webapp.example.com';
  const conf = await addPreview('feature/due-dates', domain, 4101);
  const pushes = pushedIngress.length;

  const r = await webhook(branchDeleted('feature/due-dates'));
  assert.deepStrictEqual([r.status, r.body && r.body.message], [200, 'Branch deletion handled']);
  const ingress = await nextPush(pushes);

  assert.strictEqual(appConfigService.getAppConfig(APP).previews['feature/due-dates'], undefined, 'preview left in the app config');
  assert.strictEqual(fs.existsSync(conf), false, 'sites-available block left behind');
  assert.strictEqual(fs.existsSync(path.join(ENABLED, path.basename(conf))), false, 'sites-enabled block left behind');
  assert.deepStrictEqual(nginxCalls().filter((c) => c.includes(domain)), [], 'the preview block was written again');
  assert.ok(nginxCalls().some((c) => c.includes(PROD_DOMAIN)), 'production nginx was not re-applied');
  assert.ok(!ingress.includes(domain), 'the preview still has a Cloudflare route');
  assert.ok(ingress.includes(PROD_DOMAIN), 'production lost its Cloudflare route');
});

t('T4: DELETE /apps/:repoName/previews/:branch answers 200 and removes the nginx block and the route', async () => {
  const domain = 'feature-api-del--webapp.example.com';
  const conf = await addPreview('feature/api-del', domain, 4102);
  const pushes = pushedIngress.length;

  const r = await fetch(`${base}/apps/${APP}/previews/${encodeURIComponent('feature/api-del')}`, {
    method: 'DELETE', headers: { 'x-api-key': KEY }, signal: AbortSignal.timeout(5000),
  });
  const body = await r.json().catch(() => null);
  assert.strictEqual(r.status, 200, `got ${r.status} ${JSON.stringify(body)}`);
  assert.strictEqual(body.repo_name, APP, 'the answer is the updated app config');
  assert.strictEqual(body.previews['feature/api-del'], undefined, 'the answer still lists the preview');
  const ingress = await nextPush(pushes);

  assert.strictEqual(appConfigService.getAppConfig(APP).previews['feature/api-del'], undefined);
  assert.strictEqual(fs.existsSync(conf), false, 'sites-available block left behind');
  assert.strictEqual(fs.existsSync(path.join(ENABLED, path.basename(conf))), false, 'sites-enabled block left behind');
  assert.deepStrictEqual(nginxCalls().filter((c) => c.includes(domain)), [], 'the preview block was written again');
  assert.ok(!ingress.includes(domain), 'the preview still has a Cloudflare route');
  assert.ok(ingress.includes(PROD_DOMAIN), 'production lost its Cloudflare route');
});

t('T5: deleting the production branch leaves production and the other previews alone', async () => {
  const domain = 'feature-keep--webapp.example.com';
  const conf = await addPreview('feature/keep', domain, 4103);
  const r = await webhook(branchDeleted('main'));
  assert.strictEqual(r.status, 200);

  const cfg = appConfigService.getAppConfig(APP);
  assert.deepStrictEqual([cfg.domain, cfg.host_port], [PROD_DOMAIN, 4100]);
  assert.ok(cfg.previews['feature/keep'], 'another preview was removed');
  assert.ok(fs.existsSync(conf), 'another preview lost its nginx block');
  const hosts = cloudflareService.buildIngress().map((x) => x.hostname);
  assert.ok(hosts.includes(PROD_DOMAIN) && hosts.includes(domain));
});

t('T6: no route threw an unhandled error', () => {
  assert.deepStrictEqual(unhandled.map((e) => String(e && e.message || e)), []);
});

(async () => {
  await new Promise((r) => cfMock.listen(0, '127.0.0.1', r));
  process.env.CLOUDFLARE_API_BASE = `http://127.0.0.1:${cfMock.address().port}/client/v4`;
  settingsService.setJson('cloudflare', { account_id: 'acct1', tunnel_id: 'tun1' });
  settingsService.set('cloudflare_tunnel_token', 'tunnel-token-for-tests');
  settingsService.setSecret('cloudflare_token', 'cf-token-for-tests');
  appConfigService.createAppConfig(APP, `https://github.com/owner/${APP}.git`, null);
  appConfigService.updateAppConfig(APP, { host_port: 4100, domain: PROD_DOMAIN, previews: {} });
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;

  let failed = 0;
  for (const [name, fn] of results) {
    try { await fn(); console.log(`  ok   ${name}`); } catch (err) { failed++; console.log(`  FAIL ${name}\n       ${err.message}`); }
  }
  console.log(`\n${results.length - failed}/${results.length} passed`);
  server.close(); cfMock.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
