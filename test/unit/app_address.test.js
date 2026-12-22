// Run: node test/unit/app_address.test.js
// TM2 (docs/bugs/TM/SPEC.md, O5-O10): an owner can change an app's automatic address, and pushes and deploys keep it.
// Real Express app on a random port; cloudflareService.syncRoutes, the pipeline and the nginx scripts are stubs.
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-addr-'));
const dir = (name) => { const d = path.join(TMP, name); fs.mkdirSync(d); return d; };
const REPOS = dir('repos'); const SCRIPTS = dir('scripts'); const AVAILABLE = dir('available'); const ENABLED = dir('enabled');
const SCRIPT_CALLS = path.join(TMP, 'script-calls.log');
for (const s of ['nginx-config.sh', 'provision-ssl.sh']) {
  fs.writeFileSync(path.join(SCRIPTS, s), `#!/bin/bash\necho "${s} $*" >> "${SCRIPT_CALLS}"\n`, { mode: 0o755 });
}
fs.writeFileSync(path.join(SCRIPTS, 'pipeline.sh'), `#!/bin/bash\necho "$1=\${APP_DOMAIN-unset}" >> "${TMP}/pipeline.log"\n`, { mode: 0o755 });
Object.assign(process.env, {
  REPOS_BASE_PATH: REPOS, DATA_PATH: dir('data'), SCRIPTS_PATH: SCRIPTS, GITHUB_WEBHOOK_SECRET: 'hook-secret',
  HOMEPORT_API_KEY: 'test-key-aaaaaaaaaaaaaaaa', API_RATE_LIMIT_MAX: '100000', WEBHOOK_RATE_LIMIT_MAX: '100000',
  BASE_DOMAIN: 'example.com', ROUTING_MODE: 'tunnel',
  NGINX_SITES_AVAILABLE: AVAILABLE, NGINX_SITES_ENABLED: ENABLED, NGINX_RELOAD_CMD: 'true',
});
delete process.env.INTERNAL_NGINX;

const appConfigService = require('../../src/services/appConfigService');
const cloudflareService = require('../../src/services/cloudflareService');
const pipelineService = require('../../src/services/pipelineService');
const authService = require('../../src/services/authService');
const teamService = require('../../src/services/teamService');
const domainService = require('../../src/services/domainService');
const logger = require('../../src/services/loggerService');
const { getDb } = require('../../src/db');
const app = require('../../src/app');

let syncs = 0;
cloudflareService.syncRoutes = async () => { syncs += 1; return { synced: true }; };
const realTrigger = pipelineService.trigger;
pipelineService.trigger = () => {};
const warns = [];
const realLog = logger.log;
logger.log = (repo, level, dep, msg) => { if (level === 'WARN') warns.push(`${repo}: ${msg}`); return realLog(repo, level, dep, msg); };

let base; let server;
const people = {};
const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const cfg = (repo) => appConfigService.getAppConfig(repo);
const routed = () => cloudflareService.buildIngress().map((r) => r.hostname).filter(Boolean);
async function waitFor(fn, ms = 4000) { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await new Promise((r) => setTimeout(r, 25)); } return fn(); }

function addUser(username, role) {
  const info = getDb().prepare("INSERT INTO users (username, email, password_hash, api_key, role) VALUES (?, ?, 'x', ?, ?)")
    .run(username, `${username}@example.test`, authService.generateApiKey(), role);
  const user = { id: Number(info.lastInsertRowid), username, role };
  user.token = authService.generateAccessToken(user);
  people[username] = user;
}
let port = 4700;
function newApp(repo, extra = {}) {
  port += 1;
  appConfigService.createAppConfig(repo, `https://github.com/acme/${repo}.git`, people.dave.id);
  appConfigService.updateAppConfig(repo, { host_port: port, domain: `${repo.toLowerCase()}.example.com`, ...extra });
}
async function patch(repo, body, as) {
  const headers = { 'Content-Type': 'application/json' };
  if (as) headers.Authorization = `Bearer ${as.token}`; else headers['x-api-key'] = process.env.HOMEPORT_API_KEY;
  const r = await fetch(`${base}/apps/${repo}/domain`, { method: 'PATCH', headers, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const rename = (repo, subdomain, as = people.olivia) => patch(repo, { subdomain }, as);
const pipelineReports = (repo, domain) => patch(repo, { domain, ssl: true, skip_routing: true });
async function push(repo) {
  const body = JSON.stringify({
    ref: 'refs/heads/main', after: crypto.randomBytes(20).toString('hex'), pusher: { name: 'dave' },
    repository: { name: repo, full_name: `acme/${repo}`, clone_url: `https://github.com/acme/${repo}.git` },
  });
  const sig = `sha256=${crypto.createHmac('sha256', 'hook-secret').update(body).digest('hex')}`;
  return (await fetch(`${base}/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-hub-signature-256': sig }, body })).status;
}
async function inTeamMode(fn) { teamService.setMode('team'); try { await fn(); } finally { teamService.setMode('solo'); } }

t('O5: an owner changes the name; only the new address is routed', async () => {
  newApp('solo');
  const before = syncs;
  const r = await rename('solo', 'Shop');
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.deepStrictEqual([r.body.domain, r.body.subdomain], ['shop.example.com', 'shop']);
  assert(routed().includes('shop.example.com') && !routed().includes('solo.example.com'), routed().join());
  assert(await waitFor(() => syncs > before), 'the new name is pushed to Cloudflare');
});

t('O6: a production push and the pipeline\'s own report keep the chosen name', async () => {
  assert([200, 201, 202].includes(await push('solo')));
  assert.strictEqual(cfg('solo').domain, 'shop.example.com', 'after a push');
  assert.strictEqual((await pipelineReports('solo', 'solo.example.com')).status, 200);
  assert.strictEqual(cfg('solo').domain, 'shop.example.com', 'a deploy that started before the rename');
  assert.strictEqual(cfg('solo').ssl, true, 'its ssl flag is still saved');
});

t('O6: the pipeline is given the address to use', async () => {
  realTrigger('solo', 'dep-addr-1', 'https://github.com/acme/solo.git', 'HEAD', 4701, 3000, '/health', 'main');
  const log = path.join(TMP, 'pipeline.log');
  assert(await waitFor(() => fs.existsSync(log) && /solo=/.test(fs.readFileSync(log, 'utf8'))), 'pipeline ran');
  assert.strictEqual(fs.readFileSync(log, 'utf8').trim(), 'solo=shop.example.com');
});

t('O7: reset (null, or the app\'s own name) goes back to the default', async () => {
  for (const back of [null, 'solo']) {
    await rename('solo', 'shop');
    const r = await rename('solo', back);
    assert.deepStrictEqual([r.status, r.body.domain, r.body.subdomain], [200, 'solo.example.com', null], String(back));
  }
});

t('O8: bad and taken names are refused and change nothing', async () => {
  newApp('other', { custom_domains: { 'blog.example.com': { verified: true }, 'wait.example.com': { verified: false } } });
  newApp('waiting', { domain: null });
  newApp('mine', { custom_domains: { 'extra.example.com': { verified: true } } });
  for (const bad of ['', 'a.b', '-x', 'x-', 'x--y', 'a b', 'a;b', 'x'.repeat(64), 5, {}, []]) {
    assert.strictEqual((await rename('mine', bad)).status, 400, JSON.stringify(bad));
  }
  for (const taken of ['homeport', 'other', 'blog', 'wait', 'waiting', 'extra']) {
    assert.strictEqual((await rename('mine', taken)).status, 409, taken);
  }
  assert.deepStrictEqual([cfg('mine').domain, cfg('mine').subdomain], ['mine.example.com', null]);
});

t('O9: in team mode a developer cannot change it; in solo mode they can', async () => {
  await inTeamMode(async () => {
    const r = await rename('mine', 'davesname', people.dave);
    assert.deepStrictEqual([r.status, r.body.message], [403, "Only an owner can change an app's address"]);
    assert.strictEqual(cfg('mine').domain, 'mine.example.com');
  });
  assert.strictEqual((await rename('mine', 'davesname', people.dave)).status, 200);
});

t('O10: a new app whose default name was taken gets no address, says why, and the other app keeps it', async () => {
  newApp('first');
  await rename('first', 'fresh');
  assert([200, 201, 202].includes(await push('fresh')));
  assert.strictEqual(cfg('fresh').domain, null);
  assert(warns.some((w) => w.startsWith('fresh: ') && w.includes('fresh.example.com')), warns.join('\n'));
  await pipelineReports('fresh', 'fresh.example.com');
  assert.strictEqual(cfg('fresh').domain, null, 'the pipeline cannot take it either');
  assert.strictEqual(cfg('first').domain, 'fresh.example.com');
  assert.strictEqual((await rename('fresh', 'fresh2')).body.domain, 'fresh2.example.com', 'an owner can pick another name');
});

t('a name another app only asked for (not verified) does not stop an app from getting its default address', async () => {
  newApp('squatter', { custom_domains: { 'target.example.com': { verified: false } } });
  assert([200, 201, 202].includes(await push('target')));
  assert.strictEqual(cfg('target').domain, 'target.example.com');
});

t('nginx: a rename writes the new block and removes the old one, also when a running deploy wrote it again', async () => {
  process.env.ROUTING_MODE = 'nginx';
  try {
    newApp('ng');
    const old = path.join(AVAILABLE, 'sentinel-ng-example-com.conf');
    const calls = () => (fs.existsSync(SCRIPT_CALLS) ? fs.readFileSync(SCRIPT_CALLS, 'utf8') : '');
    fs.writeFileSync(old, 'x');
    await rename('ng', 'ng2');
    assert(!fs.existsSync(old), 'old block removed');
    assert(await waitFor(() => /nginx-config\.sh ng \d+ ng2\.example\.com main/.test(calls())), calls());
    fs.writeFileSync(old, 'x');
    await pipelineReports('ng', 'ng.example.com');
    assert(!fs.existsSync(old), 'block from the older deploy removed');
  } finally { process.env.ROUTING_MODE = 'tunnel'; }
});

// The next tests run the real nginx-config.sh: which file it writes is the point.
async function withRealNginx(fn) {
  const stub = path.join(SCRIPTS, 'nginx-config.sh'); const saved = fs.readFileSync(stub);
  const real = path.join(__dirname, '../../scripts');
  fs.copyFileSync(path.join(real, 'nginx-config.sh'), stub); fs.copyFileSync(path.join(real, 'common.sh'), path.join(SCRIPTS, 'common.sh'));
  const bin = path.join(TMP, 'bin'); fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'nginx'), '#!/bin/bash\nexit 0\n', { mode: 0o755 });
  const PATH = process.env.PATH; process.env.PATH = `${bin}:${PATH}`; process.env.ROUTING_MODE = 'nginx';
  try { await fn(); } finally { process.env.PATH = PATH; process.env.ROUTING_MODE = 'tunnel'; fs.writeFileSync(stub, saved); }
}
const block = (domain) => { const f = path.join(AVAILABLE, `sentinel-${domain.replace(/[^a-zA-Z0-9-]/g, '-')}.conf`); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null; };
const serves = (domain, repo) => { const b = block(domain); return !!b && b.includes(`127.0.0.1:${cfg(repo).host_port}`); };

t('nginx, O10: an app without an address never writes the block of the app that has the name', () => withRealNginx(async () => {
  newApp('orig'); await rename('orig', 'wanted');
  assert(await waitFor(() => serves('wanted.example.com', 'orig')), 'renamed app is served');
  newApp('wanted', { domain: null });
  await domainService.applyRouting('wanted');
  assert(serves('wanted.example.com', 'orig'), block('wanted.example.com'));
}));

t('nginx: an app without an address is still served at its verified custom domain, until that is removed', () => withRealNginx(async () => {
  appConfigService.updateAppConfig('wanted', { custom_domains: { 'own.example.org': { verified: true } } });
  await domainService.applyRouting('wanted');
  assert(serves('own.example.org', 'wanted'), String(block('own.example.org')));
  assert.strictEqual((await rename('wanted', 'wanted2')).status, 200);
  assert(await waitFor(() => serves('wanted2.example.com', 'wanted')));
  assert(block('wanted2.example.com').includes('own.example.org'), 'custom domain moved into the main block');
  assert.strictEqual(block('own.example.org'), null, 'no second block for the same name');
  appConfigService.updateAppConfig('wanted', { domain: null });
  await domainService.applyRouting('wanted');
  domainService.remove('wanted', 'own.example.org', people.olivia);
  assert.strictEqual(block('own.example.org'), null, 'removed domain is not served');
}));

t('nginx: a late deploy that overwrote another app\'s block is repaired', () => withRealNginx(async () => {
  newApp('late'); newApp('bee');
  await rename('late', 'store'); await rename('bee', 'spare');
  appConfigService.updateAppConfig('bee', { domain: 'late.example.com' });
  fs.writeFileSync(path.join(AVAILABLE, 'sentinel-late-example-com.conf'), `server_name late.example.com; # 127.0.0.1:${cfg('late').host_port}`);
  const r = await pipelineReports('late', 'late.example.com');
  assert.deepStrictEqual([r.status, cfg('late').domain, cfg('bee').domain], [200, 'store.example.com', 'late.example.com']);
  assert(await waitFor(() => serves('late.example.com', 'bee')), block('late.example.com'));
  assert(await waitFor(() => serves('store.example.com', 'late')));
}));

t('nginx: renaming my_app leaves the block of my-app alone (both names map to one file)', () => withRealNginx(async () => {
  newApp('my-app'); newApp('my_app');
  await domainService.applyRouting('my-app');
  assert(serves('my-app.example.com', 'my-app'));
  assert.strictEqual((await rename('my_app', 'mine2')).status, 200);
  assert(serves('my-app.example.com', 'my-app'), 'still served');
}));

t('nginx: renames in quick succession leave only the last block, and a lost block comes back for a custom domain', () => withRealNginx(async () => {
  newApp('quick');
  for (const n of ['r1', 'r2', 'r3']) await rename('quick', n);
  assert(await waitFor(() => serves('r3.example.com', 'quick')));
  await new Promise((r) => setTimeout(r, 1000)); // let the older scripts finish
  assert.deepStrictEqual(['r1', 'r2', 'r3'].map((n) => !!block(`${n}.example.com`)), [false, false, true]);
  newApp('lost', { domain: null, custom_domains: { 'lost.example.org': { verified: true } } });
  Object.assign(process.env, { INTERNAL_NGINX: '1', ROUTING_MODE: 'tunnel' });
  try { await domainService.reconcileNginx(); } finally { delete process.env.INTERNAL_NGINX; }
  assert(serves('lost.example.org', 'lost'));
}));

t('a chosen name stays reserved for its app when the base domain changes', async () => {
  newApp('holder'); await rename('holder', 'kept'); newApp('rival');
  const saved = process.env.BASE_DOMAIN; process.env.BASE_DOMAIN = 'example.net';
  try {
    assert.strictEqual((await rename('rival', 'kept')).status, 409);
    assert([200, 201, 202].includes(await push('kept'))); // an app that is really called "kept" deploys first
    assert.strictEqual(cfg('kept').domain, null);
    await push('holder');
    assert.strictEqual(cfg('holder').domain, 'kept.example.net');
  } finally { process.env.BASE_DOMAIN = saved; }
});

t('nginx: when the base domain changes, apps and previews are served at the new names and no longer at the old ones', () => withRealNginx(async () => {
  newApp('mover', { previews: { 'feat/x': { host_port: 4799, domain: null, deployment_id: 'd' } } });
  await domainService.applyRouting('mover');
  assert(serves('mover.example.com', 'mover'));
  const saved = process.env.BASE_DOMAIN; process.env.BASE_DOMAIN = 'example.net';
  try {
    require('../../src/services/settingsService').set('last_base_domain', 'example.com');
    domainService.readdressOnBoot();
    assert(await waitFor(() => serves('mover.example.net', 'mover')));
    assert(await waitFor(() => (block('feat-x--mover.example.net') || '').includes('127.0.0.1:4799')), 'the preview too');
    assert.strictEqual(block('mover.example.com'), null);
  } finally { process.env.BASE_DOMAIN = saved; }
}));

t('a restart leaves an address alone that an owner cleared', () => {
  const settings = require('../../src/services/settingsService');
  newApp('cleared', { domain: null });
  for (const last of ['example.com', null]) {
    if (last) settings.set('last_base_domain', last); else settings.del('last_base_domain');
    domainService.readdressOnBoot();
    assert.strictEqual(cfg('cleared').domain, null, String(last));
  }
});

t('verifying a waiting domain fails when another app is served at that name by now', async () => {
  newApp('claimer', { custom_domains: { 'late2.example.com': { verified: false } } }); newApp('late2');
  await assert.rejects(() => domainService.verify('claimer', 'late2.example.com', people.olivia), (e) => e.code === 'CONFLICT');
  assert.strictEqual(domainService.automaticDomain('late2'), 'late2.example.com');
});

t('without a base domain there is no name to change', async () => {
  const saved = process.env.BASE_DOMAIN; delete process.env.BASE_DOMAIN;
  try { assert.strictEqual((await rename('mine', 'abc')).status, 409); } finally { process.env.BASE_DOMAIN = saved; }
});

(async () => {
  addUser('olivia', 'owner'); addUser('dave', 'developer');
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed += 1; console.log(`FAIL ${name}\n     ${e.message}`); }
  }
  server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(failed ? `${failed} test(s) failed` : 'all app_address tests passed');
  process.exit(failed ? 1 : 0);
})();
