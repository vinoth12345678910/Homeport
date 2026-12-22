// Run: node test/unit/app_delete_routing.test.js
// T1 (docs/bugs/T1/SPEC.md): deleting an app must leave it reachable at none of its addresses: no Cloudflare route
// for its automatic, custom or preview domains, no nginx block, no per-app cloudflared. Routing runs with
// ROUTING_MODE=tunnel and INTERNAL_NGINX=1 against temp nginx folders, a stub docker, a fake cloudflared and a local
// mock of the Cloudflare tunnel-configuration API, so nothing real is touched.
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-appdel-'));
const REPOS = path.join(TMP, 'repos'); fs.mkdirSync(REPOS);
const DATA = path.join(TMP, 'data'); fs.mkdirSync(DATA);
const SCRIPTS = path.join(TMP, 'scripts'); fs.mkdirSync(SCRIPTS);
const BIN = path.join(TMP, 'bin'); fs.mkdirSync(BIN);
const AVAIL = path.join(TMP, 'sites-available'); fs.mkdirSync(AVAIL);
const ENABLED = path.join(TMP, 'sites-enabled'); fs.mkdirSync(ENABLED);
fs.writeFileSync(path.join(SCRIPTS, 'nginx-config.sh'), '#!/bin/bash\nexit 0\n', { mode: 0o755 });
fs.writeFileSync(path.join(BIN, 'docker'), '#!/bin/bash\nexit 0\n', { mode: 0o755 });
const FAKE_CLOUDFLARED = path.join(BIN, 'cloudflared');
fs.writeFileSync(FAKE_CLOUDFLARED, `#!/bin/bash
if [ "$1" = "--version" ]; then echo "cloudflared version 2025.1.0 (built 2025-01-01)"; exit 0; fi
echo "INF |  https://fake-$RANDOM-tunnel.trycloudflare.com  |" >&2
exec sleep 30
`, { mode: 0o755 });

Object.assign(process.env, {
  REPOS_BASE_PATH: REPOS, DATA_PATH: DATA, SCRIPTS_PATH: SCRIPTS, GITHUB_WEBHOOK_SECRET: 'x',
  HOMEPORT_API_KEY: 'test-key-aaaaaaaaaaaaaaaa', API_RATE_LIMIT_MAX: '100000',
  ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef',
  ROUTING_MODE: 'tunnel', INTERNAL_NGINX: '1', NGINX_SITES_AVAILABLE: AVAIL, NGINX_SITES_ENABLED: ENABLED,
  NGINX_RELOAD_CMD: 'true', PATH: `${BIN}:${process.env.PATH}`,
  CLOUDFLARED_BIN: FAKE_CLOUDFLARED, TUNNEL_START_TIMEOUT_MS: '5000', TUNNEL_REACH_TIMEOUT_MS: '0',
});
delete process.env.BASE_DOMAIN;

const unhandled = [];
process.on('unhandledRejection', (reason) => unhandled.push(reason));
const warnings = [];
const realWarn = console.warn;
console.warn = (...a) => { warnings.push(a.join(' ')); };

// The tunnel-configuration API: every pushed ingress is recorded; cf.fail makes the push answer 500.
const cf = { pushes: [], calls: 0, fail: false };
const cfMock = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    cf.calls++;
    if (req.method === 'PUT' && req.url === '/client/v4/accounts/acct1/cfd_tunnel/tun1/configurations') {
      if (cf.fail) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ success: false, errors: [{ message: 'mock outage' }], result: null }));
        return;
      }
      cf.pushes.push(JSON.parse(raw).config.ingress);
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ success: true, errors: [], result: {} }));
  });
});

const { getDb } = require('../../src/db');
const appConfigService = require('../../src/services/appConfigService');
const settingsService = require('../../src/services/settingsService');
const domainService = require('../../src/services/domainService');
const cloudflareService = require('../../src/services/cloudflareService');
const tunnelService = require('../../src/services/tunnelService');
const app = require('../../src/app');
process.on('exit', () => {
  tunnelService.stopAllForShutdown();
  fs.rmSync(TMP, { recursive: true, force: true });
});

const KEY = process.env.HOMEPORT_API_KEY;
const BASE = 'example.com';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function t(name, fn) { results.push([name, fn]); }
let base; let server;
let nextPort = 4100;

const hostsOf = (ingress) => ingress.filter((r) => r.hostname).map((r) => r.hostname);
const lastHosts = () => hostsOf(cf.pushes[cf.pushes.length - 1]);
const deleteApp = (name) => fetch(`${base}/apps/${name}`, {
  method: 'DELETE', headers: { 'x-api-key': KEY }, signal: AbortSignal.timeout(10000),
}).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));

function plantNginx(domain) {
  const conf = domainService.nginxConfPath(domain);
  fs.writeFileSync(conf, 'server {}\n');
  fs.writeFileSync(path.join(ENABLED, path.basename(conf)), 'server {}\n');
  return conf;
}
const nginxFilesOf = (domain) => {
  const conf = domainService.nginxConfPath(domain);
  return [conf, path.join(ENABLED, path.basename(conf))].filter((f) => fs.existsSync(f));
};

/** An app as a finished deploy leaves it: config with a port, its domains routed at Cloudflare and in nginx. */
async function makeApp(name, { custom, preview } = {}) {
  const domain = `${name}.${BASE}`;
  appConfigService.createAppConfig(name, `https://github.com/owner/${name}.git`, null);
  const update = { host_port: nextPort++, domain, previews: {} };
  if (custom) update.custom_domains = { [custom]: { ssl: false, verified: true, created_at: new Date().toISOString() } };
  if (preview) update.previews = { feat: { host_port: nextPort++, domain: preview, deployment_id: `d-${name}` } };
  appConfigService.updateAppConfig(name, update);
  fs.mkdirSync(path.join(REPOS, name, 'logs'), { recursive: true });
  plantNginx(domain);
  if (preview) plantNginx(preview);
  await cloudflareService.syncRoutes({ force: true });
  return domain;
}

t('O1+O2: the deleted app\'s automatic, custom and preview hostnames are gone from the pushed routes when the 200 arrives', async () => {
  await makeApp('keeper');
  const domain = await makeApp('shop', { custom: 'shop.example.org', preview: `feat--shop.${BASE}` });
  for (const h of [domain, 'shop.example.org', `feat--shop.${BASE}`, `keeper.${BASE}`]) assert.ok(lastHosts().includes(h), `precondition: ${h} is routed`);
  const pushesBefore = cf.pushes.length;

  const r = await deleteApp('shop');
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.body, { message: 'App deleted', repo_name: 'shop' });
  assert.ok(cf.pushes.length > pushesBefore, 'a new route list was pushed before the response');
  const hosts = lastHosts();
  for (const h of [domain, 'shop.example.org', `feat--shop.${BASE}`]) assert.ok(!hosts.includes(h), `${h} must not be routed after the delete`);
  assert.ok(hosts.includes(`keeper.${BASE}`), 'another app keeps its route');
  assert.ok(hosts.includes(`homeport.${BASE}`), 'Homeport keeps its own route');
  const ingress = cf.pushes[cf.pushes.length - 1];
  assert.deepStrictEqual(ingress[ingress.length - 1], { service: 'http_status:404' });
});

t('O3: a Cloudflare failure does not fail the delete; it is logged as a warning and recorded', async () => {
  await makeApp('flaky');
  warnings.length = 0;
  cf.fail = true;
  try {
    const r = await deleteApp('flaky');
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.body, { message: 'App deleted', repo_name: 'flaky' });
  } finally { cf.fail = false; }
  assert.strictEqual(appConfigService.getAppConfig('flaky'), null, 'the app is deleted');
  assert.ok(warnings.some((w) => /flaky/.test(w) && /route/i.test(w)), `a warning names the app: ${JSON.stringify(warnings)}`);
  assert.ok(settingsService.getJson('cloudflare').last_sync_error, 'last_sync_error is recorded for Admin → Domain');
  assert.ok(!fs.existsSync(path.join(REPOS, 'flaky')), 'the warning does not re-create the deleted app folder');
});

t('O4: the app\'s nginx blocks (main and preview, available and enabled) are removed; another app\'s stay', async () => {
  const domain = await makeApp('blog', { preview: `feat--blog.${BASE}` });
  await makeApp('neighbour');
  assert.strictEqual(nginxFilesOf(domain).length, 2, 'precondition');
  assert.strictEqual(nginxFilesOf(`feat--blog.${BASE}`).length, 2, 'precondition');

  const r = await deleteApp('blog');
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(nginxFilesOf(domain), [], 'main block removed');
  assert.deepStrictEqual(nginxFilesOf(`feat--blog.${BASE}`), [], 'preview block removed');
  assert.strictEqual(nginxFilesOf(`neighbour.${BASE}`).length, 2, 'the other app keeps its nginx block');
});

t('O5: a running per-app tunnel is stopped by the delete', async () => {
  await makeApp('demo');
  const st = await tunnelService.start('demo', { mode: 'quick', hours: 1 });
  assert.strictEqual(st.status, 'running', `precondition: tunnel running (${JSON.stringify(st)})`);
  const { pid } = JSON.parse(fs.readFileSync(path.join(REPOS, 'demo', 'tunnel.json'), 'utf8'));
  assert.ok(pid, 'precondition: tunnel has a pid');

  const r = await deleteApp('demo');
  assert.strictEqual(r.status, 200);
  const end = Date.now() + 3000;
  let alive = true;
  while (alive && Date.now() < end) {
    try { process.kill(pid, 0); await sleep(50); } catch { alive = false; }
  }
  assert.strictEqual(alive, false, `cloudflared (pid ${pid}) must have exited`);
});

t('O7: everything the delete removed before is still removed', async () => {
  await makeApp('tidy');
  const add = await fetch(`${base}/apps/tidy/env`, {
    method: 'POST', headers: { 'x-api-key': KEY, 'content-type': 'application/json' }, body: JSON.stringify({ key: 'A', value: 'b' }),
  });
  assert.strictEqual(add.status, 200, 'precondition: env var stored');
  const now = new Date().toISOString();
  getDb().prepare('INSERT INTO deployments (deployment_id, repo_name, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run('d-tidy-1', 'tidy', 'DEPLOYED', now, now);
  getDb().prepare('INSERT INTO custom_domains (repo_name, domain, ssl_enabled, created_at, updated_at) VALUES (?, ?, 0, ?, ?)').run('tidy', 'tidy.example.org', now, now);
  const r = await deleteApp('tidy');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(appConfigService.getAppConfig('tidy'), null);
  for (const table of ['app_env_vars', 'deployments', 'custom_domains']) {
    assert.strictEqual(getDb().prepare(`SELECT COUNT(*) c FROM ${table} WHERE repo_name = ?`).get('tidy').c, 0, `${table} rows removed`);
  }
  assert.ok(!fs.existsSync(path.join(REPOS, 'tidy')), 'folder removed');
});

t('D1: a preview entry with a domain that is not text does not turn the delete into an error', async () => {
  await makeApp('odd');
  appConfigService.updateAppConfig('odd', { previews: { feat: { host_port: nextPort++, domain: 12345 } } });
  warnings.length = 0;
  const r = await deleteApp('odd');
  assert.strictEqual(r.status, 200, `delete must succeed: ${JSON.stringify(r.body)}`);
  assert.strictEqual(appConfigService.getAppConfig('odd'), null);
  assert.ok(!lastHosts().includes(`odd.${BASE}`), 'its automatic domain is no longer routed');
});

t('O6: with no routing (mode none) the delete succeeds and makes no Cloudflare call', async () => {
  await makeApp('plain');
  process.env.ROUTING_MODE = 'none';
  try {
    const callsBefore = cf.calls;
    const r = await deleteApp('plain');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(cf.calls, callsBefore, 'no Cloudflare call');
    assert.strictEqual(appConfigService.getAppConfig('plain'), null);
  } finally { process.env.ROUTING_MODE = 'tunnel'; }
});

t('no unhandled rejection was raised', () => {
  assert.deepStrictEqual(unhandled.map(String), []);
});

(async () => {
  await new Promise((r) => cfMock.listen(0, '127.0.0.1', r));
  process.env.CLOUDFLARE_API_BASE = `http://127.0.0.1:${cfMock.address().port}/client/v4`;
  settingsService.set('base_domain', BASE);
  settingsService.setJson('cloudflare', { account_id: 'acct1', tunnel_id: 'tun1' });
  settingsService.set('cloudflare_tunnel_token', 'tunnel-token-for-tests');
  settingsService.setSecret('cloudflare_token', 'cf-token-for-tests');
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;

  let failed = 0;
  for (const [name, fn] of results) {
    try { await fn(); console.log(`  ok   ${name}`); } catch (err) { failed++; console.log(`  FAIL ${name}\n       ${err.message}`); }
  }
  console.log(`\n${results.length - failed}/${results.length} passed`);
  console.warn = realWarn;
  server.close(); cfMock.close();
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
