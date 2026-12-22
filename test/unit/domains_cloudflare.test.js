// Run: node test/unit/domains_cloudflare.test.js
// Base domain, custom domains and the Cloudflare connection, over real HTTP. Cloudflare is a local mock of its
// documented API (no network, no account) and cloudflared is a fake script.
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-dom-'));
const REPOS = path.join(TMP, 'repos'); fs.mkdirSync(REPOS);
const DATA = path.join(TMP, 'data'); fs.mkdirSync(DATA);
const CFLOG = path.join(TMP, 'cloudflared.log');
const FAKE_BIN = path.join(TMP, 'cloudflared');
// Fake cloudflared: records its arguments and the TUNNEL_TOKEN from the environment, then "connects".
fs.writeFileSync(FAKE_BIN, `#!/bin/bash
echo "ARGS: $*" >> "${CFLOG}"
echo "TOKEN_ENV: \${TUNNEL_TOKEN:-}" >> "${CFLOG}"
if [ "$(cat "${TMP}/mode" 2>/dev/null)" = "crash" ]; then echo "ERR boom" >&2; exit 3; fi
echo "INF Registered tunnel connection connIndex=0" >&2
exec sleep 300
`, { mode: 0o755 });

const GOOD_TOKEN = 'cf-good-token-0123456789abcdef0123456789';
Object.assign(process.env, {
  REPOS_BASE_PATH: REPOS, DATA_PATH: DATA, SCRIPTS_PATH: path.resolve(__dirname, '../../scripts'),
  GITHUB_WEBHOOK_SECRET: 'x', SENTINEL_API_KEY: 'test-key-aaaaaaaaaaaaaaaa', API_RATE_LIMIT_MAX: '100000', PORT: '3999',
  ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef', CLOUDFLARED_BIN: FAKE_BIN,
});
delete process.env.BASE_DOMAIN; delete process.env.ROUTING_MODE; delete process.env.ALLOWED_HOSTS;

// ---- a mock of the parts of the Cloudflare API we use ------------------------------------------------------------
const cfState = { tunnels: new Map(), records: [], configs: [], calls: [], nextId: 1 };
const cfOk = (res, result) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ success: true, errors: [], result })); };
const cfErr = (res, code, message) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify({ success: false, errors: [{ message }], result: null })); };
const mock = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname.replace(/^\/client\/v4/, '');
    const body = raw ? JSON.parse(raw) : null;
    cfState.calls.push({ method: req.method, path: p, query: Object.fromEntries(url.searchParams), body, auth: req.headers.authorization });
    if (req.headers.authorization !== `Bearer ${GOOD_TOKEN}`) return cfErr(res, 401, 'Invalid API Token');
    let m;
    if (req.method === 'GET' && p === '/user/tokens/verify') return cfOk(res, { status: 'active' });
    if (req.method === 'GET' && p === '/zones') {
      return cfOk(res, url.searchParams.get('name') === 'mycompany.com' ? [{ id: 'zone1', name: 'mycompany.com', account: { id: 'acct1' } }] : []);
    }
    if (req.method === 'POST' && p === '/accounts/acct1/cfd_tunnel') {
      const id = `tun-${cfState.nextId++}`; cfState.tunnels.set(id, { id, name: body.name });
      return cfOk(res, { id, name: body.name });
    }
    if ((m = /^\/accounts\/acct1\/cfd_tunnel\/([^/]+)$/.exec(p))) {
      if (req.method === 'GET') return cfState.tunnels.has(m[1]) ? cfOk(res, cfState.tunnels.get(m[1])) : cfErr(res, 404, 'Tunnel not found');
      if (req.method === 'DELETE') { cfState.tunnels.delete(m[1]); return cfOk(res, {}); }
    }
    if ((m = /^\/accounts\/acct1\/cfd_tunnel\/([^/]+)\/token$/.exec(p)) && req.method === 'GET') return cfOk(res, `TUNNELTOKEN-${m[1]}-0123456789abcdef`);
    if ((m = /^\/accounts\/acct1\/cfd_tunnel\/([^/]+)\/configurations$/.exec(p)) && req.method === 'PUT') { cfState.configs.push(body.config); return cfOk(res, {}); }
    if (p === '/zones/zone1/dns_records' && req.method === 'GET') {
      const name = url.searchParams.get('name');
      return cfOk(res, cfState.records.filter((r) => !name || r.name === name));
    }
    if (p === '/zones/zone1/dns_records' && req.method === 'POST') {
      const rec = { id: `rec-${cfState.nextId++}`, ...body }; cfState.records.push(rec); return cfOk(res, rec);
    }
    if ((m = /^\/zones\/zone1\/dns_records\/([^/]+)$/.exec(p))) {
      const i = cfState.records.findIndex((r) => r.id === m[1]);
      if (req.method === 'PUT' && i >= 0) { cfState.records[i] = { ...cfState.records[i], ...body }; return cfOk(res, cfState.records[i]); }
      if (req.method === 'DELETE') { if (i >= 0) cfState.records.splice(i, 1); return cfOk(res, {}); }
    }
    return cfErr(res, 404, `mock: no route for ${req.method} ${p}`);
  });
});

const { getDb } = require('../../src/db');
const appConfigService = require('../../src/services/appConfigService');
const authService = require('../../src/services/authService');
const domainService = require('../../src/services/domainService');
const cloudflareService = require('../../src/services/cloudflareService');
const nodeTunnel = require('../../src/services/nodeTunnel');
const app = require('../../src/app');

let base; let server;
const people = {};
const tests = [];
const t = (name, fn) => tests.push([name, fn]);

function call(method, url, { as = null, body } = {}) {
  const h = {};
  if (as) h.Authorization = `Bearer ${as.token}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  return fetch(base + url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
}
const j = async (r) => ({ status: r.status, body: await r.json().catch(() => null) });
const status = async (...a) => (await call(...a)).status;
function addUser(username, role) {
  const info = getDb().prepare("INSERT INTO users (username, email, password_hash, api_key, role) VALUES (?, ?, 'x', ?, ?)")
    .run(username, `${username}@example.test`, authService.generateApiKey(), role);
  const user = { id: Number(info.lastInsertRowid), username, role };
  user.token = authService.generateAccessToken(user);
  people[username] = user;
  return user;
}
// A request with a chosen Host header (fetch will not let us set it)
function withHost(host) {
  return new Promise((resolve, reject) => {
    const u = new URL(base);
    http.get({ host: u.hostname, port: u.port, path: '/health', headers: { host } }, (r) => { r.resume(); r.on('end', () => resolve(r.statusCode)); }).on('error', reject);
  });
}
const putCalls = () => cfState.calls.filter((c) => c.method === 'PUT' && /configurations$/.test(c.path));
async function waitFor(fn, ms = 4000) { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await new Promise((r) => setTimeout(r, 40)); } return false; }
const lastIngress = () => putCalls().slice(-1)[0].body.config.ingress;
const hostsOf = () => lastIngress().filter((r) => r.hostname).map((r) => r.hostname);

// ------------------------------------------------------------------------------------------------------------------

t('set up: an owner, a developer, a viewer, and two apps with ports', () => {
  addUser('olivia', 'owner'); addUser('dave', 'developer'); addUser('vic', 'viewer');
  appConfigService.createAppConfig('web', 'https://github.com/acme/web.git', people.dave.id);
  appConfigService.updateAppConfig('web', { host_port: 4100 });
  appConfigService.createAppConfig('api', 'https://github.com/acme/api.git', people.dave.id);
  appConfigService.updateAppConfig('api', { host_port: 4200 });
  const grant = getDb().prepare('INSERT INTO app_access (repo_name, user_id) VALUES (?, ?)');
  grant.run('web', people.vic.id);
});

t('no base domain yet: the old hardcoded domain is gone and only local hosts are accepted', async () => {
  assert.strictEqual(require('../../src/config').BASE_DOMAIN, '');
  assert.strictEqual(await withHost('localhost:3000'), 200);
  assert.strictEqual(await withHost('127.0.0.1'), 200);
  for (const h of ['vinoth-sntl.uk', 'api.vinoth-sntl.uk', 'sentinel.mycompany.com', 'evil.example', '1.2.3.4.evil.example']) assert.strictEqual(await withHost(h), 400, h);
  assert.strictEqual(await withHost('203.0.113.50:3000'), 200, 'a bare IP works: a fresh server is first opened as http://<ip>:3000');
  assert.strictEqual(await withHost('[2001:db8::1]:3000'), 200, 'and an IPv6 literal');
});

t('settings: anyone signed in can read the domain status; only an owner can change it', async () => {
  assert.strictEqual(await status('GET', '/settings/domain'), 401);
  assert.strictEqual(await status('GET', '/settings/domain', { as: people.vic }), 200);
  for (const [m, u, body] of [['PUT', '/settings/domain', { base_domain: 'mycompany.com' }], ['POST', '/settings/cloudflare', { api_token: GOOD_TOKEN, base_domain: 'mycompany.com' }], ['POST', '/settings/cloudflare/sync'], ['DELETE', '/settings/cloudflare']]) {
    assert.strictEqual(await status(m, u, { as: people.dave, body }), 403, `${m} ${u} as developer`);
    assert.strictEqual(await status(m, u, { as: people.vic, body }), 403);
    assert.strictEqual(await status(m, u), 401);
  }
  const s = (await j(await call('GET', '/settings/domain', { as: people.vic }))).body;
  assert.deepStrictEqual([s.base_domain, s.routing, s.cloudflare.connected], [null, 'none', false]);
});

t('a base domain is validated, saved, and then its names are accepted as the Host', async () => {
  for (const bad of ['x', 'my company.com', 'http://mycompany.com', '*.mycompany.com', 'a;b.com', 'localhost']) {
    assert.strictEqual(await status('PUT', '/settings/domain', { as: people.olivia, body: { base_domain: bad } }), 400, bad);
  }
  const ok = await j(await call('PUT', '/settings/domain', { as: people.olivia, body: { base_domain: 'Apps.MyCompany.com.' } }));
  assert.deepStrictEqual([ok.status, ok.body.base_domain, ok.body.routing], [200, 'apps.mycompany.com', 'nginx']);
  assert.strictEqual(await withHost('sentinel.apps.mycompany.com'), 200, 'the dashboard host works once the domain is set');
  assert.strictEqual(await withHost('apps.mycompany.com'), 200);
  assert.strictEqual(await withHost('evil.apps.mycompany.com'), 400, 'only the two named hosts, not every subdomain');
  assert.strictEqual(await withHost('evil.example'), 400);
  process.env.ALLOWED_HOSTS = '203.0.113.7';
  assert.strictEqual(await withHost('203.0.113.7:3000'), 200, 'ALLOWED_HOSTS still works');
  delete process.env.ALLOWED_HOSTS;
});

t('BASE_DOMAIN in the environment wins and blocks a dashboard change', async () => {
  process.env.BASE_DOMAIN = 'fixed.example.org';
  assert.strictEqual(require('../../src/config').BASE_DOMAIN, 'fixed.example.org');
  assert.strictEqual(await status('PUT', '/settings/domain', { as: people.olivia, body: { base_domain: 'other.com' } }), 409);
  delete process.env.BASE_DOMAIN;
  assert.strictEqual(require('../../src/config').BASE_DOMAIN, 'apps.mycompany.com');
});

t('connect: a bad token, a missing zone and a bad base domain are refused with a clear message and store nothing', async () => {
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  process.env.CLOUDFLARE_API_BASE = `http://127.0.0.1:${mock.address().port}/client/v4`;
  const post = (body) => call('POST', '/settings/cloudflare', { as: people.olivia, body });
  assert.strictEqual((await j(await post({ api_token: 'short', base_domain: 'mycompany.com' }))).status, 400);
  const badTok = await j(await post({ api_token: 'cf-wrong-token-0123456789abcdef0123456789', base_domain: 'mycompany.com' }));
  assert.strictEqual(badTok.status, 400, 'a rejected token is a 400, never a 401 (that would sign the person out)');
  assert(/Invalid API Token/.test(badTok.body.message));
  const noZone = await j(await post({ api_token: GOOD_TOKEN, base_domain: 'notmine.org' }));
  assert.strictEqual(noZone.status, 400);
  assert(/not an active zone/.test(noZone.body.message));
  assert.strictEqual((await j(await post({ api_token: GOOD_TOKEN, base_domain: 'nope' }))).status, 400);
  assert.strictEqual(getDb().prepare("SELECT COUNT(*) c FROM settings WHERE key LIKE 'cloudflare%'").get().c, 0, 'nothing was stored');
  assert.strictEqual(cfState.tunnels.size, 0);
});

t('connect refuses to overwrite someone else\'s wildcard DNS record, and creates no orphan tunnel', async () => {
  cfState.records.push({ id: 'rec-foreign', type: 'A', name: '*.apps.mycompany.com', content: '203.0.113.9' });
  const r = await j(await call('POST', '/settings/cloudflare', { as: people.olivia, body: { api_token: GOOD_TOKEN, base_domain: 'apps.mycompany.com' } }));
  assert.strictEqual(r.status, 409);
  assert(/will not overwrite/.test(r.body.message));
  assert.strictEqual(cfState.tunnels.size, 0, 'the check runs before anything is created');
  assert.deepStrictEqual(cfState.records.map((x) => x.content), ['203.0.113.9'], 'the foreign record is untouched');
  cfState.records.length = 0;
});

t('connect: finds the parent zone, creates one tunnel, one wildcard record, starts cloudflared and pushes the routes', async () => {
  const mark = cfState.calls.length;
  const r = await j(await call('POST', '/settings/cloudflare', { as: people.olivia, body: { api_token: GOOD_TOKEN, base_domain: 'apps.mycompany.com' } }));
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  const c = r.body.cloudflare;
  assert.deepStrictEqual([r.body.routing, c.connected, c.zone, c.wildcard_dns], ['tunnel', true, 'mycompany.com', true]);
  assert.strictEqual(c.dashboard_url, 'https://sentinel.apps.mycompany.com');
  const zoneLookups = cfState.calls.slice(mark).filter((x) => x.path === '/zones').map((x) => x.query.name);
  assert.deepStrictEqual(zoneLookups, ['apps.mycompany.com', 'mycompany.com'], 'it walks up to the zone');
  assert.strictEqual(cfState.tunnels.size, 1);
  assert.strictEqual(cfState.records.length, 1);
  assert.deepStrictEqual([cfState.records[0].type, cfState.records[0].name, cfState.records[0].content, cfState.records[0].proxied],
    ['CNAME', '*.apps.mycompany.com', 'tun-1.cfargotunnel.com', true]);
  assert(await waitFor(() => c && nodeTunnel.status().status === 'running'), 'cloudflared did not report a connection');
  const log = fs.readFileSync(CFLOG, 'utf8');
  assert(/ARGS: tunnel --no-autoupdate run\n/.test(log), 'plain "tunnel run": the token is not on the command line');
  assert(!/ARGS:.*TUNNELTOKEN/.test(log), 'the token must never be in the arguments');
  assert(/TOKEN_ENV: TUNNELTOKEN-tun-1-/.test(log), 'the token reaches cloudflared through its environment');
});

t('secrets: the API token and tunnel token are encrypted at rest and never returned or logged', async () => {
  for (const key of ['cloudflare_token', 'cloudflare_tunnel_token']) {
    const v = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key).value;
    assert(v.startsWith('ek1:'), `${key} is not encrypted`);
    assert(!v.includes(GOOD_TOKEN) && !v.includes('TUNNELTOKEN'));
  }
  const cfgRow = getDb().prepare("SELECT value FROM settings WHERE key = 'cloudflare'").get().value;
  assert(!cfgRow.includes(GOOD_TOKEN) && !cfgRow.includes('TUNNELTOKEN'), 'the config row holds ids only');
  for (const u of ['/settings/domain']) {
    const text = await (await call('GET', u, { as: people.olivia })).text();
    assert(!text.includes(GOOD_TOKEN) && !text.includes('TUNNELTOKEN'), `${u} leaks a token`);
  }
  const audit = JSON.stringify(getDb().prepare('SELECT * FROM audit_log').all());
  assert(!audit.includes(GOOD_TOKEN) && !audit.includes('TUNNELTOKEN'), 'the audit log must not contain a token');
  assert(audit.includes('settings.cloudflare_connect'), 'but the action is recorded');
});

t('connecting again reuses everything: no second tunnel, no second record, no pointless route push', async () => {
  const before = putCalls().length;
  const r = await j(await call('POST', '/settings/cloudflare', { as: people.olivia, body: { api_token: GOOD_TOKEN, base_domain: 'apps.mycompany.com' } }));
  assert.strictEqual(r.status, 201);
  assert.strictEqual(cfState.tunnels.size, 1);
  assert.strictEqual(cfState.records.length, 1);
  assert.strictEqual(putCalls().length, before, 'unchanged routes are not pushed again');
});

t('routes: the dashboard, production domains and previews are routed; unfinished or unverified ones are not', async () => {
  appConfigService.updateAppConfig('web', {
    domain: 'web.apps.mycompany.com',
    previews: { 'feat-x': { host_port: 4300, domain: 'feat-x--web.apps.mycompany.com', deployment_id: 'd1' } },
    custom_domains: { 'shop.example.org': { verified: true }, 'pending.example.org': { verified: false } },
  });
  appConfigService.createAppConfig('noport', 'https://github.com/acme/noport.git', people.dave.id);
  appConfigService.updateAppConfig('noport', { domain: 'noport.apps.mycompany.com' });
  const before = putCalls().length;
  await cloudflareService.syncRoutes();
  assert.strictEqual(putCalls().length, before + 1);
  const ing = lastIngress();
  const byHost = Object.fromEntries(ing.filter((r) => r.hostname).map((r) => [r.hostname, r.service]));
  assert.strictEqual(byHost['sentinel.apps.mycompany.com'], 'http://localhost:3999', 'the dashboard');
  assert.strictEqual(byHost['web.apps.mycompany.com'], 'http://localhost:4100');
  assert.strictEqual(byHost['feat-x--web.apps.mycompany.com'], 'http://localhost:4300', 'a preview');
  assert.strictEqual(byHost['shop.example.org'], 'http://localhost:4100', 'a verified custom domain');
  assert(!('pending.example.org' in byHost), 'an unverified domain is not routed');
  assert(!('noport.apps.mycompany.com' in byHost), 'an app that has not been deployed has no route');
  assert.deepStrictEqual(ing[ing.length - 1], { service: 'http_status:404' }, 'Cloudflare requires a final catch-all rule');
  const names = ing.filter((r) => r.hostname).map((r) => r.hostname);
  assert.deepStrictEqual(names, [...names].sort(), 'rules are in a stable order');
});

t('changing an app\'s domain or registering a preview updates the routes by itself', async () => {
  appConfigService.updateAppConfig('api', { domain: null }); await cloudflareService.syncRoutes(); // connecting gave it its address already (T2)
  const n = putCalls().length;
  const r = await j(await call('PATCH', '/apps/api/domain', { as: people.olivia, body: { domain: 'API.apps.mycompany.com' } }));
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.domain, 'api.apps.mycompany.com', 'normalised');
  assert(await waitFor(() => putCalls().length > n), 'no route push after the domain change');
  assert(hostsOf().includes('api.apps.mycompany.com'));
  const n2 = putCalls().length;
  const pv = await status('PUT', '/apps/api/previews/feature', { as: people.olivia, body: { host_port: 4400, domain: 'feature--api.apps.mycompany.com', deployment_id: 'd2' } });
  assert.strictEqual(pv, 200);
  assert(await waitFor(() => putCalls().length > n2), 'no route push after registering a preview');
  assert(hostsOf().includes('feature--api.apps.mycompany.com'));
  // no base domain / no address: a preview is still recorded with its PORT, and a branch with a slash works when URL-encoded
  assert.strictEqual(await status('PUT', '/apps/api/previews/feature%2Fno-domain', { as: people.olivia, body: { host_port: 4402, domain: '', deployment_id: 'd3' } }), 200);
  const cfgNoDomain = (await j(await call('GET', '/apps/api', { as: people.olivia }))).body;
  assert.strictEqual(cfgNoDomain.previews['feature/no-domain'].host_port, 4402);
  assert.strictEqual(cfgNoDomain.previews['feature/no-domain'].domain, null);
  assert.strictEqual(await status('PUT', '/apps/api/previews/bad', { as: people.olivia, body: { host_port: 'x', domain: 'ok.apps.mycompany.com', deployment_id: 'd' } }), 400);
  assert.strictEqual(await status('PUT', '/apps/api/previews/bad', { as: people.olivia, body: { host_port: 4401, domain: 'a b;c', deployment_id: 'd' } }), 400);
});

t('PATCH /apps/:app/domain only accepts real, unclaimed hostnames and can be cleared', async () => {
  const patch = (name, domain) => call('PATCH', `/apps/${name}/domain`, { as: people.olivia, body: { domain } });
  for (const bad of ['x', 'evil.com;id', 'a b.com', '*.apps.mycompany.com', 'https://a.com', 123, '']) assert.strictEqual((await patch('api', bad)).status, 400, String(bad));
  assert.strictEqual((await patch('api', 'web.apps.mycompany.com')).status, 409, 'another app\'s address');
  assert.strictEqual((await patch('api', 'sentinel.apps.mycompany.com')).status, 409, 'the dashboard\'s address');
  const cleared = await j(await patch('noport', null));
  assert.deepStrictEqual([cleared.status, cleared.body.domain], [200, null]);
});

t('custom domains: bad names are refused, names are unique across apps, the dashboard host is reserved', async () => {
  const add = (app, domain, as = people.olivia) => call('POST', `/apps/${app}/domains`, { as, body: { domain } });
  for (const bad of ['*.example.org', 'x', 'localhost', 'http://a.example.org', 'a.example.org:8080', 'a b.example.org', 'evil.com;id', '']) {
    assert.strictEqual((await add('web', bad)).status, 400, bad);
  }
  assert.strictEqual((await add('web', 'sentinel.apps.mycompany.com')).status, 409, 'reserved');
  const first = await j(await add('web', 'blog.example.org'));
  assert.deepStrictEqual([first.status, first.body.verified], [201, false]);
  assert.strictEqual((await add('web', 'blog.example.org')).status, 409, 'twice on one app');
  assert.strictEqual((await add('api', 'blog.example.org')).status, 409, 'the old API answered 201 here and mixed the apps up');
  assert.strictEqual((await add('api', 'web.apps.mycompany.com')).status, 409, 'someone else\'s automatic address');
  assert.strictEqual((await add('web', 'blog.example.org', people.vic)).status, 403, 'viewers cannot');
});

t('B4: an app\'s own automatic or preview domain is refused as a custom domain, on both routes', async () => {
  appConfigService.createAppConfig('own', 'https://github.com/acme/own.git', people.dave.id);
  appConfigService.updateAppConfig('own', {
    host_port: 4600,
    domain: 'own.apps.mycompany.com',
    previews: { feat: { host_port: 4601, domain: 'feat--own.apps.mycompany.com', deployment_id: 'd-own' } },
  });
  // each attempt starts from no custom domains, so every check can fail on its own
  const clear = () => appConfigService.updateAppConfig('own', { custom_domains: {} });
  const add = async (domain) => { clear(); return j(await call('POST', '/apps/own/domains', { as: people.olivia, body: { domain } })); };
  const addLegacy = (domain) => { clear(); return status('POST', `/apps/own/custom-domains/${domain}`, { as: people.olivia }); };
  const customs = () => appConfigService.getAppConfig('own').custom_domains;

  // after every refusal: nothing was saved, and the automatic name is listed once
  const nothingAdded = async (label) => {
    assert.deepStrictEqual(customs(), {}, `${label}: nothing was added`);
    const listed = (await j(await call('GET', '/apps/own/domains', { as: people.olivia }))).body;
    assert.strictEqual(listed.filter((d) => d.domain === 'own.apps.mycompany.com').length, 1, `${label}: listed once`);
  };
  for (const name of ['own.apps.mycompany.com', 'Own.Apps.MyCompany.com', 'feat--own.apps.mycompany.com']) {
    const r = await add(name);
    assert.deepStrictEqual([r.status, r.body && r.body.message], [409, 'Domain already added'], name);
    await nothingAdded(name);
  }
  assert.strictEqual(await addLegacy('own.apps.mycompany.com'), 409, 'legacy route, own automatic domain');
  await nothingAdded('legacy own automatic');
  assert.strictEqual(await addLegacy('feat--own.apps.mycompany.com'), 409, 'legacy route, own preview domain');
  await nothingAdded('legacy own preview');

  await cloudflareService.syncRoutes({ force: true });
  const byHost = Object.fromEntries(lastIngress().filter((r) => r.hostname).map((r) => [r.hostname, r.service]));
  assert.strictEqual(byHost['feat--own.apps.mycompany.com'], 'http://localhost:4601', 'the preview still serves its own name');
  assert.strictEqual(byHost['own.apps.mycompany.com'], 'http://localhost:4600');

  const other = await add('feat-x--web.apps.mycompany.com');
  assert.deepStrictEqual([other.status, other.body.message], [409, 'That domain is already used by another app'], 'another app\'s preview');
  const fresh = await add('extra--own.apps.mycompany.com');
  assert.deepStrictEqual([fresh.status, fresh.body.verified], [201, true], 'a new name inside the zone still works');
  const twice = await j(await call('POST', '/apps/own/domains', { as: people.olivia, body: { domain: 'extra--own.apps.mycompany.com' } }));
  assert.deepStrictEqual([twice.status, twice.body.message], [409, 'Domain already added'], 'its own custom domain twice: same message as before');
  appConfigService.updateAppConfig('own', { custom_domains: {} });
  await cloudflareService.syncRoutes({ force: true });
});

t('a custom domain is not routed until its DNS proof is published, then it is', async () => {
  const list = (await j(await call('GET', '/apps/web/domains', { as: people.vic }))).body;
  const blog = list.find((d) => d.domain === 'blog.example.org');
  assert.deepStrictEqual([blog.kind, blog.verified], ['custom', false]);
  assert.strictEqual(blog.challenge.name, '_sentinel.blog.example.org');
  assert(/^sentinel-verify=[a-f0-9]{32}$/.test(blog.challenge.value));
  assert.deepStrictEqual(blog.points_to, { type: 'CNAME', value: 'tun-1.cfargotunnel.com' }, 'tells the user where to point it');
  assert(!hostsOf().includes('blog.example.org'));

  domainService.setResolver({ resolveTxt: async () => { throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }); } });
  const no = await j(await call('POST', '/apps/web/domains/blog.example.org/verify', { as: people.olivia }));
  assert.strictEqual(no.status, 409);
  assert(no.body.message.includes('_sentinel.blog.example.org') && no.body.message.includes(blog.challenge.value), 'the message says exactly what to publish');
  domainService.setResolver({ resolveTxt: async () => [['sentinel-verify=00000000000000000000000000000000']] });
  assert.strictEqual(await status('POST', '/apps/web/domains/blog.example.org/verify', { as: people.olivia }), 409, 'a wrong code does not verify');

  const n = putCalls().length;
  domainService.setResolver({ resolveTxt: async () => [['unrelated'], [blog.challenge.value.slice(0, 20), blog.challenge.value.slice(20)]] });
  const ok = await j(await call('POST', '/apps/web/domains/blog.example.org/verify', { as: people.olivia }));
  assert.deepStrictEqual([ok.status, ok.body.verified, ok.body.challenge], [200, true, null]);
  assert(await waitFor(() => putCalls().length > n), 'verified domain was not routed');
  assert.strictEqual(lastIngress().find((r) => r.hostname === 'blog.example.org').service, 'http://localhost:4100');
});

t('the proof is bound to the app and the domain: another app cannot reuse it', () => {
  const a = domainService.challenge('web', 'blog.example.org');
  assert.deepStrictEqual(a, domainService.challenge('web', 'blog.example.org'), 'stable');
  assert.notStrictEqual(a.value, domainService.challenge('api', 'blog.example.org').value);
  assert.notStrictEqual(a.value, domainService.challenge('web', 'other.example.org').value);
});

t('a domain inside the connected zone needs no DNS proof and is routed at once', async () => {
  const n = putCalls().length;
  const r = await j(await call('POST', '/apps/web/domains', { as: people.olivia, body: { domain: 'shop2.apps.mycompany.com' } }));
  assert.deepStrictEqual([r.status, r.body.verified], [201, true]);
  assert(await waitFor(() => putCalls().length > n));
  assert(hostsOf().includes('shop2.apps.mycompany.com'));
});

// B5: in team mode only an owner (or the API key) may claim a name inside the zone without DNS proof,
// or change an app's automatic address. A developer's names inside the zone wait for an owner's Verify or the TXT record.
const teamService = require('../../src/services/teamService');
async function inTeamMode(fn) {
  teamService.setMode('team');
  try { await fn(); } finally { teamService.setMode('solo'); }
}
const noTxt = () => domainService.setResolver({ resolveTxt: async () => { throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }); } });
const customOf = (app, d) => (appConfigService.getAppConfig(app).custom_domains || {})[d];
const dropCustom = (app, ...names) => {
  const custom = { ...(appConfigService.getAppConfig(app).custom_domains || {}) };
  for (const d of names) delete custom[d];
  appConfigService.updateAppConfig(app, { custom_domains: custom });
};
async function routedNow() { await cloudflareService.syncRoutes({ force: true }); return hostsOf(); }
// The main domain itself (what "vinoth.example" is to "shop.vinoth.example"): only sentinel.<base> belongs to the dashboard.
const recordsFor = (name) => cfState.records.filter((r) => r.name === name);
const addTo = (app, domain, as = people.olivia) => call('POST', `/apps/${app}/domains`, { as, body: { domain } }).then(j);
const verifyOn = (app, domain, as = people.olivia) => call('POST', `/apps/${app}/domains/${domain}/verify`, { as }).then(j);

t('main domain: an app can use it; its DNS record is made, and removed again with the domain', async () => {
  const r = await addTo('web', 'apps.mycompany.com');
  assert.deepStrictEqual([r.status, r.body.verified, r.body.dns_error || null], [201, true, null], JSON.stringify(r.body));
  assert.deepStrictEqual(recordsFor('apps.mycompany.com').map((x) => [x.type, x.proxied]), [['CNAME', true]], 'the wildcard record does not cover the bare name');
  assert(await waitFor(() => hostsOf().includes('apps.mycompany.com')));
  assert.strictEqual(lastIngress().find((x) => x.hostname === 'apps.mycompany.com').service, 'http://localhost:4100');
  assert.strictEqual(lastIngress().find((x) => x.hostname === 'sentinel.apps.mycompany.com').service, 'http://localhost:3999', 'the dashboard keeps its own name');
  assert.strictEqual(await withHost('apps.mycompany.com'), 400, 'the dashboard no longer answers on the app\'s name');
  assert.strictEqual((await addTo('api', 'apps.mycompany.com')).status, 409, 'one app only');
  assert.strictEqual(await status('DELETE', '/apps/web/domains/apps.mycompany.com', { as: people.olivia }), 200);
  assert(await waitFor(() => recordsFor('apps.mycompany.com').length === 0), 'our record is gone');
  assert(await waitFor(() => !hostsOf().includes('apps.mycompany.com')));
});

t('main domain: a record that somebody else made is never replaced; the app says what to do, and Verify tries again', async () => {
  cfState.records.push({ id: 'rec-site', type: 'A', name: 'apps.mycompany.com', content: '203.0.113.9' }, { id: 'rec-mail', type: 'MX', name: 'apps.mycompany.com', content: 'mail.example' });
  const r = await addTo('web', 'apps.mycompany.com');
  assert.strictEqual(r.status, 201);
  assert(/203\.0\.113\.9/.test(r.body.dns_error), JSON.stringify(r.body));
  assert.deepStrictEqual(recordsFor('apps.mycompany.com').map((x) => x.id), ['rec-site', 'rec-mail']);
  assert(/203/.test((await call('GET', '/apps/web/domains', { as: people.olivia }).then(j)).body.find((d) => d.domain === 'apps.mycompany.com').dns_error));
  cfState.records = cfState.records.filter((x) => x.id !== 'rec-site');
  const again = await verifyOn('web', 'apps.mycompany.com');
  assert.deepStrictEqual([again.status, again.body.dns_error || null], [200, null], 'a mail record does not matter');
  await call('DELETE', '/apps/web/domains/apps.mycompany.com', { as: people.olivia });
  assert(await waitFor(() => recordsFor('apps.mycompany.com').every((x) => x.id === 'rec-mail')), 'the mail record stays');
  cfState.records = cfState.records.filter((x) => x.id !== 'rec-mail');
});

t('main domain: records of another Sentinel, or that a person re-pointed, are left alone', async () => {
  cfState.records.push({ id: 'rec-other', type: 'CNAME', name: 'apps.mycompany.com', content: 'other.cfargotunnel.com', comment: 'Managed by Sentinel (another-server)' });
  assert(/already points to/.test((await addTo('web', 'apps.mycompany.com')).body.dns_error));
  assert.strictEqual(recordsFor('apps.mycompany.com')[0].content, 'other.cfargotunnel.com');
  cfState.records = cfState.records.filter((x) => x.id !== 'rec-other');
  assert.strictEqual((await verifyOn('web', 'apps.mycompany.com')).body.dns_error || null, null);
  Object.assign(recordsFor('apps.mycompany.com')[0], { type: 'A', content: '203.0.113.50' }); // a person moves it to their own server
  await call('DELETE', '/apps/web/domains/apps.mycompany.com', { as: people.olivia });
  await new Promise((r) => setTimeout(r, 300));
  assert.deepStrictEqual(recordsFor('apps.mycompany.com').map((x) => x.content), ['203.0.113.50'], 'their record stays');
  cfState.records = cfState.records.filter((x) => x.name !== 'apps.mycompany.com');
});

t('a domain removed while its record is being made leaves no record behind', async () => {
  const adding = addTo('web', 'apps.mycompany.com');
  while (!customOf('web', 'apps.mycompany.com')) await new Promise((r) => setTimeout(r, 1));
  domainService.remove('web', 'apps.mycompany.com', people.olivia);
  await adding;
  assert(await waitFor(() => recordsFor('apps.mycompany.com').length === 0), JSON.stringify(recordsFor('apps.mycompany.com')));
});

t('main domain: a developer\'s unapproved request takes nothing away from anybody', async () => {
  noTxt(); teamService.setMode('team');
  try {
    assert.strictEqual((await addTo('web', 'apps.mycompany.com', people.dave)).body.verified, false);
    assert.strictEqual(await withHost('apps.mycompany.com'), 200, 'the dashboard still answers there');
    const r = await addTo('api', 'apps.mycompany.com');
    assert.deepStrictEqual([r.status, r.body.verified], [201, true], 'an owner gives it to the right app');
    assert.strictEqual(customOf('web', 'apps.mycompany.com'), undefined);
  } finally {
    teamService.setMode('solo');
    await call('DELETE', '/apps/api/domains/apps.mycompany.com', { as: people.olivia }); dropCustom('web', 'apps.mycompany.com');
    await waitFor(() => recordsFor('apps.mycompany.com').length === 0);
  }
});

t('a name with a DNS record of its own (www is common) is reported: that record wins over the wildcard', async () => {
  cfState.records.push({ id: 'rec-www', type: 'A', name: 'www.apps.mycompany.com', content: '8.8.4.4' });
  assert(/8\.8\.4\.4/.test((await addTo('web', 'www.apps.mycompany.com')).body.dns_error));
  await call('DELETE', '/apps/web/domains/www.apps.mycompany.com', { as: people.olivia });
  const renamed = await j(await call('PATCH', '/apps/api/domain', { as: people.olivia, body: { subdomain: 'www' } }));
  assert(/8\.8\.4\.4/.test(renamed.body.dns_error), JSON.stringify(renamed.body));
  await call('PATCH', '/apps/api/domain', { as: people.olivia, body: { subdomain: null } });
  assert.strictEqual(recordsFor('www.apps.mycompany.com').length, 1, 'and it is left alone');
  cfState.records = cfState.records.filter((x) => x.id !== 'rec-www');
  assert.strictEqual((await call('PATCH', '/apps/api/domain', { as: people.olivia, body: { domain: 'apps.mycompany.com' } })).status, 409);
});

t('a DNS record that could not be removed is removed at the next start', async () => {
  await addTo('web', 'apps.mycompany.com');
  const real = global.fetch; global.fetch = (u, o) => (o && o.method === 'DELETE' && /dns_records/.test(u) ? Promise.reject(new Error('down')) : real(u, o));
  try { await call('DELETE', '/apps/web/domains/apps.mycompany.com', { as: people.olivia }); await new Promise((r) => setTimeout(r, 200)); } finally { global.fetch = real; }
  assert.strictEqual(recordsFor('apps.mycompany.com').length, 1);
  await cloudflareService.startOnBoot();
  assert.strictEqual(recordsFor('apps.mycompany.com').length, 0);
});

t('a name two levels deep gets its own record too; one level deep uses the wildcard', async () => {
  await addTo('web', 'eu.shop.apps.mycompany.com'); await addTo('web', 'one.apps.mycompany.com');
  assert.strictEqual(recordsFor('eu.shop.apps.mycompany.com').length, 1);
  assert.strictEqual(recordsFor('one.apps.mycompany.com').length, 0);
  for (const d of ['eu.shop.apps.mycompany.com', 'one.apps.mycompany.com']) await call('DELETE', `/apps/web/domains/${d}`, { as: people.olivia });
  assert(await waitFor(() => recordsFor('eu.shop.apps.mycompany.com').length === 0));
});

t('main domain: in a team only an owner can hand it out', async () => {
  noTxt(); teamService.setMode('team');
  try {
    const r = await addTo('web', 'apps.mycompany.com', people.dave);
    assert.deepStrictEqual([r.status, r.body.verified], [201, false]);
    assert.strictEqual((await verifyOn('web', 'apps.mycompany.com', people.dave)).status, 409);
    assert.strictEqual(recordsFor('apps.mycompany.com').length, 0);
    assert.strictEqual((await addTo('web', 'sentinel.apps.mycompany.com')).status, 409, 'the dashboard\'s own name stays reserved');
  } finally { teamService.setMode('solo'); dropCustom('web', 'apps.mycompany.com'); }
});

t('a domain removed while its Verify waits for DNS stays removed', async () => {
  appConfigService.updateAppConfig('web', { custom_domains: { ...appConfigService.getAppConfig('web').custom_domains, 'slow.example.org': { verified: false }, 'gone.example.org': { verified: true } } });
  let answer; const asked = new Promise((r) => { domainService.setResolver({ resolveTxt: () => new Promise((ok) => { answer = ok; r(); }) }); });
  const pending = domainService.verify('web', 'slow.example.org', people.olivia);
  await asked;
  domainService.remove('web', 'gone.example.org', people.olivia);
  answer([[domainService.challenge('web', 'slow.example.org').value]]);
  await pending;
  assert.strictEqual(customOf('web', 'gone.example.org'), undefined);
  assert.strictEqual(customOf('web', 'slow.example.org').verified, true);
  noTxt(); dropCustom('web', 'slow.example.org');
});

t('T2: apps and previews deployed before the domain was set get their addresses when it is set or changed', async () => {
  appConfigService.createAppConfig('Early', 'https://github.com/acme/early.git', people.dave.id);
  appConfigService.updateAppConfig('Early', { host_port: 4710, domain: null, previews: { 'feat/A': { host_port: 4711, domain: null, deployment_id: 'e1' } } });
  appConfigService.createAppConfig('never', 'https://github.com/acme/never.git', people.dave.id);
  const web = appConfigService.getAppConfig('web').domain;
  assert.strictEqual(await status('POST', '/settings/cloudflare', { as: people.olivia, body: { api_token: GOOD_TOKEN, base_domain: 'apps.mycompany.com' } }), 201);
  const early = appConfigService.getAppConfig('Early');
  assert.deepStrictEqual([early.domain, early.previews['feat/A'].domain], ['early.apps.mycompany.com', 'feat-a--early.apps.mycompany.com']);
  assert(hostsOf().includes('early.apps.mycompany.com') && hostsOf().includes('feat-a--early.apps.mycompany.com'), hostsOf().join());
  assert.strictEqual(appConfigService.getAppConfig('never').domain, null, 'not deployed yet: its first deploy gives it one');
  assert.strictEqual(appConfigService.getAppConfig('web').domain, web, 'addresses that work are left alone');
  assert.deepStrictEqual(domainService.readdressApps('old.example').map((x) => x.repo_name), [], 'nothing left to do');
  appConfigService.updateAppConfig('Early', { domain: 'early.old.example' });
  assert.deepStrictEqual(domainService.readdressApps('old.example').map((x) => x.domain), ['early.apps.mycompany.com'], 'a changed base domain');
  appConfigService.deleteAppConfigFile('Early'); appConfigService.deleteAppConfigFile('never');
});

t('TM5: an invite link uses the public address, whatever address the dashboard is open at', async () => {
  const r = await j(await call('POST', '/invites', { as: people.olivia, body: { role: 'viewer' } }));
  assert.strictEqual(r.body.url, `https://sentinel.apps.mycompany.com/sentinel/invite/${r.body.token}`);
  teamService.setMode('solo');
});

// Runs a test and always removes the names it added and resets the resolver, so a failure cannot leak into later tests.
async function cleaningUp(names, fn) {
  try { await fn(); } finally { noTxt(); dropCustom('web', ...names); }
}

t('B5 Z1/Z2: team mode, a developer\'s name inside the zone is added as pending and not routed (both add routes)', async () => {
  noTxt();
  await inTeamMode(async () => {
    const r = await j(await call('POST', '/apps/web/domains', { as: people.dave, body: { domain: 'x1.apps.mycompany.com' } }));
    assert.deepStrictEqual([r.status, r.body && r.body.verified], [201, false], 'new route');
    assert.strictEqual(r.body.challenge.name, '_sentinel.x1.apps.mycompany.com', 'shows the TXT challenge');
    const legacy = await j(await call('POST', '/apps/web/custom-domains/x2.apps.mycompany.com', { as: people.dave }));
    assert.deepStrictEqual([legacy.status, legacy.body && legacy.body.verified], [201, false], 'legacy route');
    const hosts = await routedNow();
    assert(!hosts.includes('x1.apps.mycompany.com') && !hosts.includes('x2.apps.mycompany.com'), 'not routed');
  });
});

t('B5 Z3: team mode, the developer cannot approve it themselves without the TXT record', async () => {
  noTxt();
  await inTeamMode(async () => {
    const r = await j(await call('POST', '/apps/web/domains/x1.apps.mycompany.com/verify', { as: people.dave }));
    assert.strictEqual(r.status, 409);
    assert(/ask an owner/.test(r.body.message), r.body.message);
    assert(r.body.message.includes('_sentinel.x1.apps.mycompany.com'), 'still says what to publish');
    assert.strictEqual(customOf('web', 'x1.apps.mycompany.com').verified, false);
  });
});

t('B5 Z4: team mode, an owner\'s Verify approves a name inside the zone with no TXT record, and it is routed (both routes)', async () => {
  noTxt();
  await cleaningUp(['x1.apps.mycompany.com', 'x2.apps.mycompany.com'], () => inTeamMode(async () => {
    const r = await j(await call('POST', '/apps/web/domains/x1.apps.mycompany.com/verify', { as: people.olivia }));
    assert.deepStrictEqual([r.status, r.body && r.body.verified], [200, true]);
    const legacy = await j(await call('POST', '/apps/web/custom-domains/x2.apps.mycompany.com/verify', { as: people.olivia }));
    assert.deepStrictEqual([legacy.status, legacy.body && legacy.body.verified], [200, true]);
    const hosts = await routedNow();
    assert(hosts.includes('x1.apps.mycompany.com') && hosts.includes('x2.apps.mycompany.com'), 'routed after approval');
  }));
});

t('B5 Z5: team mode, the TXT proof still verifies a developer\'s name inside the zone', async () => {
  await cleaningUp(['x3.apps.mycompany.com'], () => inTeamMode(async () => {
    const added = await j(await call('POST', '/apps/web/domains', { as: people.dave, body: { domain: 'x3.apps.mycompany.com' } }));
    assert.deepStrictEqual([added.status, added.body.verified], [201, false]);
    domainService.setResolver({ resolveTxt: async () => [[added.body.challenge.value]] });
    const r = await j(await call('POST', '/apps/web/domains/x3.apps.mycompany.com/verify', { as: people.dave }));
    assert.deepStrictEqual([r.status, r.body && r.body.verified], [200, true]);
  }));
});

t('B5 Z6/Z7: team mode, only an owner or the API key may change an app\'s address', async () => {
  const before = appConfigService.getAppConfig('web').domain;
  const patch = (as, domain) => call('PATCH', '/apps/web/domain', { as, body: { domain } });
  await inTeamMode(async () => {
    try {
      for (const domain of ['login.apps.mycompany.com', before, null]) {
        const r = await j(await patch(people.dave, domain));
        assert.deepStrictEqual([r.status, r.body && r.body.message], [403, 'Only an owner can change an app\'s address'], String(domain));
        assert.strictEqual(appConfigService.getAppConfig('web').domain, before, 'unchanged');
      }
    } finally {
      appConfigService.updateAppConfig('web', { domain: before }); // a failing check must not leak into later tests
    }
    assert.strictEqual((await patch(people.olivia, before)).status, 200, 'owner');
    const key = await fetch(`${base}/apps/web/domain`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.SENTINEL_API_KEY },
      body: JSON.stringify({ domain: before, skip_routing: true }),
    });
    assert.strictEqual(key.status, 200, 'the pipeline (API key)');
  });
  assert.strictEqual((await patch(people.dave, before)).status, 200, 'solo mode: unchanged');
});

t('B5 Z8: an owner in team mode (both add routes), and anyone in solo mode, still get a name inside the zone at once', async () => {
  await cleaningUp(['y.apps.mycompany.com', 'y2.apps.mycompany.com', 'z.apps.mycompany.com'], async () => {
    await inTeamMode(async () => {
      const r = await j(await call('POST', '/apps/web/domains', { as: people.olivia, body: { domain: 'y.apps.mycompany.com' } }));
      assert.deepStrictEqual([r.status, r.body.verified], [201, true], 'owner in team mode');
      const legacy = await j(await call('POST', '/apps/web/custom-domains/y2.apps.mycompany.com', { as: people.olivia }));
      assert.deepStrictEqual([legacy.status, legacy.body.verified], [201, true], 'owner in team mode, legacy route');
    });
    const s = await j(await call('POST', '/apps/web/domains', { as: people.dave, body: { domain: 'z.apps.mycompany.com' } }));
    assert.deepStrictEqual([s.status, s.body.verified], [201, true], 'developer in solo mode');
    const hosts = await routedNow();
    assert(['y', 'y2', 'z'].every((n) => hosts.includes(`${n}.apps.mycompany.com`)));
  });
});

t('B5 Z9: outside the zone still needs proof, even from an owner; names verified before team mode stay routed', async () => {
  noTxt();
  await cleaningUp(['shop.example.net'], () => inTeamMode(async () => {
    const r = await j(await call('POST', '/apps/web/domains', { as: people.dave, body: { domain: 'shop.example.net' } }));
    assert.deepStrictEqual([r.status, r.body.verified], [201, false]);
    const v = await j(await call('POST', '/apps/web/domains/shop.example.net/verify', { as: people.olivia }));
    assert.strictEqual(v.status, 409, 'an owner still needs the TXT record outside the zone');
    assert(!/ask an owner/.test(v.body.message), 'no owner hint outside the zone');
    assert.strictEqual(customOf('web', 'shop2.apps.mycompany.com').verified, true, 'verified earlier in solo mode');
    assert((await routedNow()).includes('shop2.apps.mycompany.com'), 'still routed');
  }));
});

t('B5 Z10: team mode, only an owner or the API key may register a preview (a developer cannot route a name that way)', async () => {
  const previewsOf = () => appConfigService.getAppConfig('web').previews || {};
  const saved = previewsOf();
  const put = (as, branch, domain) => call('PUT', `/apps/web/previews/${branch}`, { as, body: { host_port: 4100, domain, deployment_id: `d-${branch}` } });
  try {
    await inTeamMode(async () => {
      const r = await j(await put(people.dave, 'evil', 'login.apps.mycompany.com'));
      assert.deepStrictEqual([r.status, r.body && r.body.message], [403, 'Only an owner can register a preview']);
      assert(!('evil' in previewsOf()), 'nothing saved');
      assert(!(await routedNow()).includes('login.apps.mycompany.com'), 'not routed');
      assert.strictEqual((await put(people.olivia, 'own1', 'own1--web.apps.mycompany.com')).status, 200, 'owner');
      const key = await fetch(`${base}/apps/web/previews/own2`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.SENTINEL_API_KEY },
        body: JSON.stringify({ host_port: 4100, domain: 'own2--web.apps.mycompany.com', deployment_id: 'd-own2' }),
      });
      assert.strictEqual(key.status, 200, 'the pipeline (API key)');
    });
    assert.strictEqual((await put(people.dave, 'own3', 'own3--web.apps.mycompany.com')).status, 200, 'solo mode: unchanged');
  } finally {
    appConfigService.updateAppConfig('web', { previews: saved });
    await cloudflareService.syncRoutes({ force: true });
  }
});

t('removing a custom domain removes its route; the legacy custom-domains endpoints share the same rules', async () => {
  const n = putCalls().length;
  assert.strictEqual(await status('DELETE', '/apps/web/domains/blog.example.org', { as: people.olivia }), 200);
  assert(await waitFor(() => putCalls().length > n));
  assert(!hostsOf().includes('blog.example.org'));
  assert.strictEqual(await status('DELETE', '/apps/web/domains/blog.example.org', { as: people.olivia }), 404);
  // legacy URLs (the dashboard client still has them)
  assert.strictEqual(await status('POST', '/apps/api/custom-domains/web.apps.mycompany.com', { as: people.olivia }), 409);
  assert.strictEqual(await status('POST', '/apps/api/custom-domains/bad_name', { as: people.olivia }), 400);
  const added = await j(await call('POST', '/apps/api/custom-domains/docs.example.org', { as: people.olivia }));
  assert.deepStrictEqual([added.status, added.body.verified], [201, false]);
  const listed = (await j(await call('GET', '/apps/api/custom-domains', { as: people.olivia }))).body;
  assert(listed.some((d) => d.domain === 'docs.example.org' && d.challenge));
  assert.strictEqual(await status('DELETE', '/apps/api/custom-domains/docs.example.org', { as: people.olivia }), 200);
});

t('TM1: team mode, a developer cannot remove a verified domain by either route, and it stays routed', async () => {
  noTxt();
  await cleaningUp(['tm1.apps.mycompany.com'], () => inTeamMode(async () => {
    assert.strictEqual(await status('POST', '/apps/web/domains', { as: people.olivia, body: { domain: 'tm1.apps.mycompany.com' } }), 201);
    for (const url of ['/apps/web/domains/tm1.apps.mycompany.com', '/apps/web/domains/TM1.apps.mycompany.com', '/apps/web/custom-domains/tm1.apps.mycompany.com']) {
      const r = await j(await call('DELETE', url, { as: people.dave }));
      assert.deepStrictEqual([r.status, r.body && r.body.message], [403, 'Only an owner can remove a verified domain'], url);
    }
    assert.strictEqual(customOf('web', 'tm1.apps.mycompany.com').verified, true, 'still there');
    assert((await routedNow()).includes('tm1.apps.mycompany.com'), 'still routed');
    assert.strictEqual(await status('DELETE', '/apps/web/domains/tm1.apps.mycompany.com', { as: people.olivia }), 200, 'an owner can');
    assert(!(await routedNow()).includes('tm1.apps.mycompany.com'), 'no longer routed');
  }));
});

t('TM1: a developer can still remove a pending domain in team mode, and a verified one in solo mode', async () => {
  noTxt();
  await cleaningUp(['tm1p.apps.mycompany.com', 'tm1q.apps.mycompany.com', 'tm1s.apps.mycompany.com'], async () => {
    await inTeamMode(async () => {
      for (const [name, route] of [['tm1p', 'domains'], ['tm1q', 'custom-domains']]) {
        const domain = `${name}.apps.mycompany.com`;
        assert.strictEqual(await status('POST', '/apps/web/domains', { as: people.dave, body: { domain } }), 201);
        assert.strictEqual(await status('DELETE', `/apps/web/${route}/${domain}`, { as: people.dave }), 200, route);
        assert.strictEqual(customOf('web', domain), undefined);
      }
    });
    const added = await j(await call('POST', '/apps/web/domains', { as: people.dave, body: { domain: 'tm1s.apps.mycompany.com' } }));
    assert.strictEqual(added.body.verified, true);
    assert.strictEqual(await status('DELETE', '/apps/web/domains/tm1s.apps.mycompany.com', { as: people.dave }), 200);
  });
});

t('the pipeline is told how to route: tunnel when Cloudflare is connected', () => {
  assert.strictEqual(domainService.routingMode(), 'tunnel');
  process.env.ROUTING_MODE = 'nginx';
  assert.strictEqual(domainService.routingMode(), 'nginx', 'an operator override wins');
  delete process.env.ROUTING_MODE;
});

t('a crashing cloudflared is restarted with a pause, and stop() really stops it', async () => {
  fs.writeFileSync(path.join(TMP, 'mode'), 'crash');
  nodeTunnel.start('TUNNELTOKEN-crash-0123456789');
  assert(await waitFor(() => nodeTunnel.status().status === 'restarting', 3000), JSON.stringify(nodeTunnel.status()));
  assert(/exited \(3\)/.test(nodeTunnel.status().error));
  assert.strictEqual(nodeTunnel.status().restarts, 1);
  nodeTunnel.stop();
  assert.strictEqual(nodeTunnel.status().status, 'stopped');
  fs.rmSync(path.join(TMP, 'mode'));
});

t('after a server restart the tunnel comes back and the routes are pushed again', async () => {
  nodeTunnel.stop();
  const n = putCalls().length;
  await cloudflareService.startOnBoot();
  assert(await waitFor(() => nodeTunnel.status().status === 'running'));
  assert.strictEqual(putCalls().length, n + 1, 'routes are refreshed (forced) at start');
});

t('disconnect with cleanup removes the record and tunnel we made, stops cloudflared and forgets the credentials', async () => {
  const r = await j(await call('DELETE', '/settings/cloudflare?cleanup=1', { as: people.olivia }));
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.cloudflare.connected, false);
  assert.strictEqual(cfState.records.length, 0);
  assert.strictEqual(cfState.tunnels.size, 0);
  assert.strictEqual(nodeTunnel.status().status, 'stopped');
  assert.strictEqual(getDb().prepare("SELECT COUNT(*) c FROM settings WHERE key LIKE 'cloudflare%'").get().c, 0);
  assert.strictEqual(r.body.routing, 'nginx', 'back to nginx routing; the base domain stays');
  assert.strictEqual(r.body.base_domain, 'apps.mycompany.com');
});

t('reconnecting after a disconnect that left our record behind adopts it instead of refusing', async () => {
  cfState.records.push({ id: 'rec-old', type: 'CNAME', name: '*.apps.mycompany.com', content: 'tun-gone.cfargotunnel.com', proxied: true, comment: 'Managed by Sentinel' });
  const r = await j(await call('POST', '/settings/cloudflare', { as: people.olivia, body: { api_token: GOOD_TOKEN, base_domain: 'apps.mycompany.com' } }));
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  assert.strictEqual(cfState.records.length, 1, 'no duplicate record');
  assert(cfState.records[0].content.endsWith('.cfargotunnel.com') && cfState.records[0].content !== 'tun-gone.cfargotunnel.com', 'pointed at the new tunnel');
  await call('DELETE', '/settings/cloudflare', { as: people.olivia });
  assert.strictEqual(cfState.records.length, 1, 'a plain disconnect leaves the DNS record alone');
});

t('nginx mode script: no hardcoded domain, a catch-all 404, only verified names, and it can run without root', () => {
  const dirs = { a: path.join(TMP, 'ng-avail'), e: path.join(TMP, 'ng-enabled') };
  const run = (extra, args) => {
    try {
      return { rc: 0, out: execFileSync('bash', ['./nginx-config.sh', ...args], {
        cwd: process.env.SCRIPTS_PATH, stdio: ['ignore', 'pipe', 'pipe'],
        env: { PATH: process.env.PATH, REPOS_DIR: REPOS, NGINX_SITES_AVAILABLE: dirs.a, NGINX_SITES_ENABLED: dirs.e, NGINX_TEST_CMD: 'true', NGINX_RELOAD_CMD: 'true', ...extra },
      }).toString() };
    } catch (e) { return { rc: e.status, out: String(e.stderr) }; }
  };
  const noDomain = run({}, ['web', '4100', '']);
  assert.strictEqual(noDomain.rc, 1);
  assert(/no base domain is set/i.test(noDomain.out));
  const ok = run({ BASE_DOMAIN: 'apps.example.test', CUSTOM_DOMAINS: 'blog.example.test' }, ['web', '4100', '']);
  assert.strictEqual(ok.rc, 0, ok.out);
  const conf = fs.readFileSync(path.join(dirs.a, 'sentinel-web-apps-example-test.conf'), 'utf8');
  assert(/server_name web\.apps\.example\.test blog\.example\.test;/.test(conf));
  assert(/proxy_pass http:\/\/sentinel_web_apps_example_test;/.test(conf));
  assert(/server 127\.0\.0\.1:4100;/.test(conf));
  const catchall = fs.readFileSync(path.join(dirs.a, '00-sentinel-catchall.conf'), 'utf8');
  assert(/server_name _;\s+return 404;/.test(catchall));
  assert(fs.existsSync(path.join(dirs.e, '00-sentinel-catchall.conf')) && fs.existsSync(path.join(dirs.e, 'sentinel-web-apps-example-test.conf')));
  assert(!fs.readdirSync(dirs.a).some((f) => /vinoth/.test(f)), 'no config for the old hardcoded domain');
  const again = run({ BASE_DOMAIN: 'apps.example.test' }, ['web', '4100', '']);
  assert.strictEqual(again.rc, 0);
  assert.strictEqual(fs.readdirSync(dirs.a).filter((f) => f.startsWith('00-')).length, 1, 'the catch-all is written once');
});

t('no trace of the old hardcoded domain is left in the code or scripts', () => {
  const root = path.resolve(__dirname, '../..');
  const hits = [];
  for (const dir of ['src', 'scripts', 'cli', 'server.js', '.env.example']) {
    const p = path.join(root, dir);
    const files = fs.statSync(p).isDirectory() ? fs.readdirSync(p, { recursive: true }).map((f) => path.join(p, f)).filter((f) => fs.statSync(f).isFile()) : [p];
    for (const f of files) if (/vinoth-sntl/.test(fs.readFileSync(f, 'utf8'))) hits.push(path.relative(root, f));
  }
  assert.deepStrictEqual(hits, []);
});

(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}\n     ${e.message}`); }
  }
  nodeTunnel.stop();
  server.close(); mock.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  if (failed) { console.error(`${failed} test(s) failed`); process.exit(1); }
  console.log('all domains_cloudflare tests passed');
  process.exit(0);
})();
