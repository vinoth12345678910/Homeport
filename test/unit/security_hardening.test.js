// Run: node test/unit/security_hardening.test.js
// Holes found in the security check of 2026-12-22 (docs/bugs/BATCH4/REPORT.md): what a team member, a stolen password or
// another app on the same domain could do. Real Express app on a random port; docker is a fake that knows two containers.
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-sec-'));
const dir = (name) => { const d = path.join(TMP, name); fs.mkdirSync(d); return d; };
const BIN = dir('bin'); const DOCKER_LOG = path.join(TMP, 'docker.log');
// "customer-db" is somebody else's container; "mine" was built by Homeport (label inherited from its image).
fs.writeFileSync(path.join(BIN, 'docker'), `#!/bin/bash
echo "$*" >> "${DOCKER_LOG}"
name="\${!#}"
if [ "$1" = "inspect" ] || [ "$1 $2" = "container inspect" ]; then
  case "$name" in customer-db) echo "|postgres:16";; redis) echo "|redis:7";; older) echo "|older:deploy-older-1797";; mine) echo "true|mine:dep-1";; *) exit 1;; esac
fi
exit 0
`, { mode: 0o755 });
process.env.PATH = `${BIN}:${process.env.PATH}`;
Object.assign(process.env, {
  REPOS_BASE_PATH: dir('repos'), DATA_PATH: dir('data'), SCRIPTS_PATH: path.resolve(__dirname, '../../scripts'),
  GITHUB_WEBHOOK_SECRET: 'hook-secret', HOMEPORT_API_KEY: 'test-key-aaaaaaaaaaaaaaaa', API_RATE_LIMIT_MAX: '100000',
  WEBHOOK_RATE_LIMIT_MAX: '100000', ROUTING_MODE: 'none', ACCOUNT_FAILED_LOGIN_MAX: '5',
});
delete process.env.BASE_DOMAIN; delete process.env.OPEN_SIGNUP;

const appConfigService = require('../../src/services/appConfigService');
const pipelineService = require('../../src/services/pipelineService');
const authService = require('../../src/services/authService');
const teamService = require('../../src/services/teamService');
const inviteService = require('../../src/services/inviteService');
const { getDb } = require('../../src/db');
require('./_confirmed');
const app = require('../../src/app');

const triggered = [];
const runs = [];
const realTrigger = pipelineService.trigger;
pipelineService.trigger = (...a) => { triggered.push(a[0]); runs.push({ app: a[0], url: a[2], branch: a[7], opts: a[8] }); };

let base; let server;
const people = {}; const tests = [];
const t = (name, fn) => tests.push([name, fn]);
function addUser(username, role) {
  const info = getDb().prepare("INSERT INTO users (username, email, password_hash, api_key, role) VALUES (?, ?, 'x', ?, ?)")
    .run(username, `${username}@example.test`, authService.generateApiKey(), role);
  const user = { id: Number(info.lastInsertRowid), username, role };
  user.token = authService.generateAccessToken(user);
  people[username] = user;
}
async function call(method, url, { as, body, headers = {} } = {}) {
  const h = { ...headers };
  if (as) h.Authorization = `Bearer ${as.token || as}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const r = await fetch(base + url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null), cookies: r.headers.getSetCookie() };
}
async function push(repo, branch = 'main', owner = 'acme', cloneUrl = `https://github.com/${owner}/${repo}.git`) {
  const body = JSON.stringify({
    ref: `refs/heads/${branch}`, after: crypto.randomBytes(20).toString('hex'), pusher: { name: 'dave' },
    repository: { name: repo, full_name: `${owner}/${repo}`, clone_url: cloneUrl },
  });
  const sig = `sha256=${crypto.createHmac('sha256', 'hook-secret').update(body).digest('hex')}`;
  return (await fetch(`${base}/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-hub-signature-256': sig }, body })).status;
}
const imp = (as, name, repo = name) => call('POST', '/apps/import', { as, body: { repo_name: name, repo_url: `https://github.com/acme/${repo}`, branch: 'main' } });

// ---- what a developer in a team could do ---------------------------------------------------------------------------

t('TM4: a developer cannot move an app to another port; an owner can, but not onto a port in use', async () => {
  appConfigService.createAppConfig('web', 'https://github.com/acme/web.git', people.dave.id);
  appConfigService.updateAppConfig('web', { host_port: 4100, previews: { feat: { host_port: 4101, domain: null } } });
  appConfigService.createAppConfig('api', 'https://github.com/acme/api.git', people.olivia.id);
  appConfigService.updateAppConfig('api', { host_port: 4200 });
  const set = (as, body) => call('POST', '/apps/web/config', { as, body });
  assert.strictEqual((await set(people.dave, { host_port: 4101 })).status, 403);
  assert.strictEqual((await set(people.dave, { host_port: 4999 })).status, 403);
  assert.strictEqual((await set(people.dave, { health_path: '/up' })).status, 200, 'other settings stay theirs');
  for (const used of [4101, 4200, 3000]) assert.strictEqual((await set(people.olivia, { host_port: used })).status, 409, String(used));
  assert.strictEqual(appConfigService.getAppConfig('web').host_port, 4100);
  assert.strictEqual((await set(people.olivia, { host_port: 4500 })).status, 200);
  assert.strictEqual((await set(people.olivia, { host_port: 4500 })).status, 200, 'its own port again');
});

t('an app called "homeport" (its deploys run outside Docker, on the server itself) is for owners only', async () => {
  for (const name of ['homeport', 'Homeport', 'HOMEPORT']) assert.strictEqual((await imp(people.dave, name, 'evil')).status, 403, name);
  assert.strictEqual(await push('homeport', 'feature'), 202, 'a push cannot create it');
  teamService.setMode('solo');
  try { assert.strictEqual(await push('homeport'), 202, 'not in solo mode either: a connected repository can be renamed to it'); } finally { teamService.setMode('team'); }
  assert.strictEqual(appConfigService.getAppConfig('homeport'), null);
  assert(!triggered.some((n) => /homeport/i.test(n)), triggered.join());
});

t('app names that would share a container with another app are refused', async () => {
  for (const name of ['web-canary', 'web-candidate', 'web-pv-feat']) assert.strictEqual((await imp(people.olivia, name)).status, 400, name);
  assert.strictEqual((await imp(people.olivia, 'WEB')).status, 409, 'same name in other letters: same image, same address');
});

t('somebody else\'s container is never taken over or removed', async () => {
  assert.strictEqual((await imp(people.dave, 'customer-db')).status, 409, 'import');
  appConfigService.createAppConfig('customer-db', 'https://github.com/acme/x.git', people.dave.id); // from before this check
  appConfigService.createAppConfig('mine', 'https://github.com/acme/mine.git', people.dave.id);
  fs.writeFileSync(DOCKER_LOG, '');
  assert.strictEqual((await call('DELETE', '/apps/customer-db', { as: people.dave })).status, 200);
  assert.strictEqual((await call('DELETE', '/apps/mine', { as: people.dave })).status, 200);
  const removed = fs.readFileSync(DOCKER_LOG, 'utf8').split('\n').filter((l) => l.startsWith('rm -f'));
  assert.deepStrictEqual(removed, ['rm -f mine']);
  // A public image has the name of its container: that does not make it ours. An older image of ours has our deployment tag.
  assert.strictEqual(await require('../../src/services/containerGuard').owner('redis'), 'foreign');
  assert.strictEqual(await require('../../src/services/containerGuard').owner('older'), 'ours');
});

t('deleting an app that does not exist is a 404, also with the API key', async () => {
  assert.strictEqual((await call('DELETE', '/apps/ghost', { headers: { 'x-api-key': process.env.HOMEPORT_API_KEY } })).status, 404);
});

t('an owner who is demoted loses the fork that only their role gave them', async () => {
  addUser('otto', 'owner');
  teamService.registerSource({ repoName: 'api', fullName: 'otto/api', kind: 'fork', userId: people.otto.id });
  assert.strictEqual((await call('PATCH', `/members/${people.otto.id}`, { as: people.olivia, body: { role: 'developer' } })).status, 200);
  assert.strictEqual(teamService.findSource('otto/api'), null);
});

t('an unused invite does not reach a new app that has a deleted app\'s name', async () => {
  appConfigService.createAppConfig('temp', 'https://github.com/acme/temp.git', people.olivia.id);
  const { token } = inviteService.createInvite({ role: 'developer', apps: ['temp', 'api'] });
  await call('DELETE', '/apps/temp', { as: people.olivia });
  appConfigService.createAppConfig('temp', 'https://github.com/acme/temp2.git', people.olivia.id);
  const r = await call('POST', '/auth/register', { body: { username: 'nina', email: 'nina@example.test', password: 'nina-long-pass-1', invite: token } });
  assert.strictEqual(r.status, 201);
  assert.strictEqual((await call('GET', '/apps/temp', { as: r.body.accessToken })).status, 404);
  assert.strictEqual((await call('GET', '/apps/api', { as: r.body.accessToken })).status, 200);
});

t('removing a preview removes its real container, whatever the branch is called', async () => {
  for (const branch of ['___', `${'a'.repeat(39)}-bcd`]) {
    appConfigService.updateAppConfig('web', { previews: { [branch]: { host_port: 4300, domain: null } } });
    fs.writeFileSync(DOCKER_LOG, '');
    assert.strictEqual((await call('DELETE', `/apps/web/previews/${encodeURIComponent(branch)}`, { as: people.olivia })).status, 200);
    await new Promise((r) => setTimeout(r, 150));
    const want = require('../../src/services/previewNaming').previewContainerName('web', branch);
    assert(fs.readFileSync(DOCKER_LOG, 'utf8').includes(`rm -f ${want}\n`), `${want}: ${fs.readFileSync(DOCKER_LOG, 'utf8')}`);
  }
});

t('somebody else\'s container is not removed with a preview either', async () => {
  const guard = require('../../src/services/containerGuard');
  fs.writeFileSync(DOCKER_LOG, '');
  await guard.removePreview('web', 'customer-db'); await guard.removePreview('older', 'older');
  await new Promise((r) => setTimeout(r, 200));
  assert.deepStrictEqual(fs.readFileSync(DOCKER_LOG, 'utf8').split('\n').filter((l) => l.startsWith('rm')), ['rm -f older']);
});

t('a preview does not take a name that is already in use', async () => {
  appConfigService.updateAppConfig('api', { custom_domains: { 'feat--web.example.com': { verified: true } } });
  const r = await call('PUT', '/apps/web/previews/feat', { as: people.olivia, body: { host_port: 4301, domain: 'feat--web.example.com', deployment_id: 'd1' } });
  assert.deepStrictEqual([r.status, r.body.previews.feat.domain, r.body.previews.feat.host_port], [200, null, 4301]);
});

t('names from a repository cannot ping people in Slack or Discord', async () => {
  const sent = []; const realFetch = global.fetch;
  global.fetch = async (url, o) => (String(url).startsWith(base) ? realFetch(url, o) : (sent.push(JSON.parse(o.body)), { ok: true, status: 200 }));
  try {
    const set = await call('PUT', '/apps/web/alerts', { as: people.olivia, body: { slack_url: 'https://hooks.slack.com/services/T000/B000/xxxxxxxx', discord_url: 'https://discord.com/api/webhooks/123456/abcdef', enabled_events: ['deploy_failed'] } });
    assert.strictEqual(set.status, 200, JSON.stringify(set.body));
    await require('../../src/services/alertService').sendDeploymentAlert({ repo_name: 'web', deployment_id: 'd', state: 'FAILED', failure_reason: 'secret in <!channel>/@everyone.js' });
  } finally { global.fetch = realFetch; }
  const slack = sent.find((x) => x.text); const discord = sent.find((x) => x.content);
  assert(!slack.text.includes('<!channel>') && slack.text.includes('&lt;!channel&gt;'), slack.text);
  assert.deepStrictEqual(discord.allowed_mentions, { parse: [] });
});

t('why a crash was not rolled back is saved with its report', () => {
  const fr = require('../../src/services/flightRecorder');
  const saved = fr.saveAutopsy({ repo_name: 'web', rollback_reason: 'the only earlier version is a preview build' });
  assert.strictEqual(fr.getAutopsy(saved.id).rollback_reason, 'the only earlier version is a preview build');
  assert.strictEqual(fr.updateAutopsy(saved.id, { alert_sent: true }).rollback_reason, 'the only earlier version is a preview build');
});

t('a push builds the connected repository, whatever address the payload names', async () => {
  appConfigService.createAppConfig('shop', 'https://github.com/acme/shop.git', people.olivia.id);
  teamService.registerSource({ repoName: 'shop', fullName: 'acme/shop', kind: 'upstream' });
  teamService.setProtection('shop', { require_approval: true });
  runs.length = 0;
  await push('shop', 'feature', 'acme', 'https://github.com/evil/payload.git');
  assert.deepStrictEqual(runs.map((r) => r.url), ['https://github.com/acme/shop.git']);
  await push('shop', 'main', 'acme', 'https://github.com/evil/payload.git');
  const asked = (await call('GET', '/apps/shop/requests', { as: people.olivia })).body[0];
  assert.strictEqual(asked.repository, 'acme/shop', 'an owner sees what they approve');
  runs.length = 0;
  await call('POST', `/apps/shop/deployments/${asked.deployment_id}/approve`, { as: people.olivia });
  assert.deepStrictEqual(runs.map((r) => r.url), ['https://github.com/acme/shop.git']);
});

t('a developer\'s app is never cloned with an owner\'s GitHub sign-in', async () => {
  const gh = require('../../src/services/githubService');
  gh.storeUserToken(people.olivia.id, '1', 'owner-token', 'olivia');
  appConfigService.createAppConfig('payroll', 'https://github.com/acme/private-payroll', people.dave.id);
  assert.strictEqual(gh.tokenForApp('payroll'), null);
  assert.strictEqual(gh.tokenForApp('payroll', people.olivia.id), null, 'also when an owner presses Deploy');
  assert.strictEqual(gh.tokenForApp('shop'), 'owner-token', 'an owner\'s app');
  gh.storeUserToken(people.dave.id, '2', 'dave-token', 'dave');
  assert.strictEqual(gh.tokenForApp('payroll'), 'dave-token', 'their own sign-in is used');
  gh.clearUserToken(people.dave.id); gh.clearUserToken(people.olivia.id);
});

t('a repository of an app you cannot see cannot be imported again by naming a folder', async () => {
  const r = await call('POST', '/apps/import', { as: people.dave, body: { repo_name: 'peek', repo_url: 'https://github.com/acme/shop', root_dir: 'api', branch: 'main' } });
  assert.strictEqual(r.status, 403, JSON.stringify(r.body));
  assert.strictEqual((await call('POST', '/apps/import', { as: people.olivia, body: { repo_name: 'shop-api', repo_url: 'https://github.com/acme/shop', root_dir: 'api', branch: 'main' } })).status, 201);
});

t('switching to a team keeps the solo variables away from previews', async () => {
  teamService.setMode('solo');
  await call('POST', '/apps/shop/env', { as: people.olivia, body: { key: 'STRIPE', value: 'live-secret' } });
  teamService.setMode('team');
  require('../../src/routes/env').writeEnvFiles('shop');
  const file = (n) => { const f = path.join(process.env.REPOS_BASE_PATH, 'shop', n); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''; };
  assert(file('.env.deployment').includes('live-secret'), 'production still has it');
  assert(!file('.env.preview').includes('live-secret'), 'a developer\'s preview does not');
});

t('a fork\'s branch is a preview, also when its preview name looks like the production branch', async () => {
  teamService.setProtection('shop', { production_branch: 'release-main' });
  teamService.registerSource({ repoName: 'shop', fullName: 'release/shop', kind: 'fork', userId: people.dave.id });
  runs.length = 0;
  await push('shop', 'main', 'release');
  assert.deepStrictEqual(runs.map((r) => [r.branch, r.opts.envKind]), [['release-main', 'fork']]);
  const scripts = path.join(TMP, 'stub-scripts'); fs.mkdirSync(scripts);
  fs.writeFileSync(path.join(scripts, 'pipeline.sh'), `#!/bin/bash\necho "$DEPLOY_KIND" >> "${TMP}/kind.log"\n`, { mode: 0o755 });
  const config = require('../../src/config'); const saved = config.SCRIPTS_PATH; config.SCRIPTS_PATH = scripts;
  try {
    realTrigger('shop', 'dep-k1', 'https://github.com/release/shop.git', 'HEAD', 4960, 3000, '/health', 'release-main', { envKind: 'fork' });
    realTrigger('shop', 'dep-k2', 'https://github.com/acme/shop.git', 'HEAD', 4961, 3000, '/health', 'release-main', { envKind: 'production' });
    for (let i = 0; i < 80 && !(fs.existsSync(`${TMP}/kind.log`) && fs.readFileSync(`${TMP}/kind.log`, 'utf8').split('\n').length > 2); i += 1) await new Promise((r) => setTimeout(r, 25));
  } finally { config.SCRIPTS_PATH = saved; }
  assert.deepStrictEqual(fs.readFileSync(`${TMP}/kind.log`, 'utf8').trim().split('\n').sort(), ['preview', 'production']);
  teamService.setProtection('shop', { production_branch: null });
});

t('two people importing the same name at once: one gets it, the other is told', async () => {
  const both = await Promise.all([imp(people.olivia, 'pay', 'pay'), imp(people.dave, 'pay', 'evil')]);
  assert.deepStrictEqual(both.map((r) => r.status).sort(), [201, 409], JSON.stringify(both.map((r) => r.body)));
  assert.strictEqual(getDb().prepare("SELECT COUNT(*) c FROM app_sources WHERE repo_name = 'pay'").get().c, 1);
});

t('a push cannot create "Shop" next to "shop"', async () => {
  assert.strictEqual(await push('Shop', 'main', 'stranger'), 202);
  assert.strictEqual(appConfigService.getAppConfig('Shop'), null);
});

t('in a team, what production is built from is the owners\' to change', async () => {
  for (const body of [{ root_dir: 'other' }, { container_port: 9999 }]) {
    assert.strictEqual((await call('POST', '/apps/web/config', { as: people.dave, body })).status, 403, JSON.stringify(body));
    assert.strictEqual((await call('POST', '/apps/web/config', { as: people.olivia, body })).status, 200);
  }
});

t('a folder that is a link out of the repository is not scanned', async () => {
  const src = path.join(process.env.REPOS_BASE_PATH, 'web', 'source'); fs.mkdirSync(src, { recursive: true });
  fs.symlinkSync(TMP, path.join(src, 'out'));
  appConfigService.updateAppConfig('web', { root_dir: 'out' });
  assert.strictEqual((await call('POST', '/apps/web/preflight', { as: people.dave })).status, 404);
  appConfigService.updateAppConfig('web', { root_dir: null });
});

// ---- passwords and sessions ------------------------------------------------------------------------------------------

const invited = async (username, password) => call('POST', '/auth/register', {
  body: { username, email: `${username}@example.test`, password, invite: inviteService.createInvite({ role: 'developer' }).token },
});
const login = (username, password, headers) => call('POST', '/auth/login', { body: { username, password }, headers });
const cookieOf = (r) => r.cookies.map((c) => c.split(';')[0]).join('; ');

t('easy passwords are refused at sign-up', async () => {
  for (const p of ['password', '12345678', 'Password123', 'qwertyuiop', 'pamela-1', 'aaaaaaaaaa']) assert.strictEqual((await invited('pamela', p)).status, 400, p);
  assert.strictEqual((await invited('pamela', 'river-table-49')).status, 201);
});

t('changing a password needs the old one and ends every other session at once', async () => {
  const stolen = await login('pamela', 'river-table-49');
  const change = (as, body) => call('POST', '/auth/password', { as, body });
  assert.strictEqual((await change(null, { current_password: 'river-table-49', new_password: 'x' })).status, 401);
  const me = await login('pamela', 'river-table-49');
  assert.strictEqual((await change(me.body.accessToken, { current_password: 'wrong', new_password: 'green-lamp-77' })).status, 400);
  assert.strictEqual((await change(me.body.accessToken, { current_password: 'river-table-49', new_password: 'password' })).status, 400);
  const ok = await change(me.body.accessToken, { current_password: 'river-table-49', new_password: 'green-lamp-77' });
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
  assert.strictEqual((await call('GET', '/users/me', { as: ok.body.accessToken })).status, 200, 'this browser stays signed in');
  assert.strictEqual((await call('GET', '/users/me', { as: stolen.body.accessToken })).status, 401, 'the other session is out');
  assert.strictEqual((await call('POST', '/auth/refresh', { headers: { Cookie: cookieOf(stolen) } })).status, 401);
  assert.strictEqual((await login('pamela', 'river-table-49')).status, 401);
  assert.strictEqual((await login('pamela', 'green-lamp-77')).status, 200);
});

t('a sign-in with the old password that is under way while it is changed does not survive', async () => {
  assert.strictEqual((await invited('racer', 'river-table-49')).status, 201);
  const me = await login('racer', 'river-table-49');
  const results = await Promise.all([
    call('POST', '/auth/password', { as: me.body.accessToken, body: { current_password: 'river-table-49', new_password: 'green-lamp-77' } }),
    ...Array.from({ length: 8 }, (_, i) => new Promise((r) => setTimeout(r, i * 60)).then(() => login('racer', 'river-table-49', { 'X-Forwarded-For': `192.0.2.${100 + i}` }))),
  ]);
  assert.strictEqual(results[0].status, 200);
  for (const r of results.slice(1).filter((x) => x.status === 200)) {
    assert.strictEqual((await call('POST', '/auth/refresh', { headers: { Cookie: cookieOf(r) } })).status, 401);
  }
});

t('connecting GitHub that was started before a password change cannot be finished after it', async () => {
  const gh = require('../../src/services/githubService');
  const saved = [gh.startDeviceFlow, gh.pollDeviceFlow];
  let asked = 0;
  gh.startDeviceFlow = async () => ({ device_code: 'd', user_code: 'U', verification_uri: 'x', expires_in: 900, interval: 0 });
  gh.pollDeviceFlow = async () => { asked += 1; return { status: 'authorization_pending' }; };
  try {
    const me = await login('pamela', 'green-lamp-77');
    const started = await call('POST', '/github/device/start', { as: me.body.accessToken });
    const now = await call('POST', '/auth/password', { as: me.body.accessToken, body: { current_password: 'green-lamp-77', new_password: 'green-lamp-79' } });
    const poll = await call('POST', '/github/device/poll', { as: now.body.accessToken, body: { session: started.body.session } });
    assert.deepStrictEqual([poll.body.status, asked], ['expired', 0]);
    await call('POST', '/auth/password', { as: now.body.accessToken, body: { current_password: 'green-lamp-79', new_password: 'green-lamp-77' } });
  } finally { [gh.startDeviceFlow, gh.pollDeviceFlow] = saved; }
});

t('changing the password also cuts a connected central account', async () => {
  const id = getDb().prepare("SELECT id FROM users WHERE username = 'pamela'").get().id;
  getDb().prepare('INSERT INTO central_users (central_user_id, user_id, email) VALUES (?, ?, ?)').run('thief', id, 'thief@example.test');
  const me = await login('pamela', 'green-lamp-77');
  const r = await call('POST', '/auth/password', { as: me.body.accessToken, body: { current_password: 'green-lamp-77', new_password: 'green-lamp-78' } });
  assert.deepStrictEqual([r.status, r.body.central_disconnected], [200, true]);
  assert.strictEqual(getDb().prepare('SELECT COUNT(*) c FROM central_users WHERE user_id = ?').get(id).c, 0);
  await call('POST', '/auth/password', { as: r.body.accessToken, body: { current_password: 'green-lamp-78', new_password: 'green-lamp-77' } });
});

t('guessing one account from many addresses is stopped, but not for an address that signed in before', async () => {
  assert.strictEqual((await invited('target', 'river-table-49')).status, 201);
  assert.strictEqual((await login('target', 'river-table-49', { 'X-Forwarded-For': '198.51.100.7' })).status, 200);
  for (let i = 0; i < 5; i += 1) await login('target', `guess-${i}`, { 'X-Forwarded-For': `203.0.113.${i}` });
  assert.strictEqual((await login('target', 'river-table-49', { 'X-Forwarded-For': '203.0.113.99' })).status, 429, 'a new address must wait');
  for (let i = 0; i < 6; i += 1) await login('no-such-person', `guess-${i}`, { 'X-Forwarded-For': `203.0.113.${20 + i}` });
  assert.strictEqual((await login('no-such-person', 'x', { 'X-Forwarded-For': '203.0.113.97' })).status, 429, 'the same answer for a name that does not exist');
  assert.strictEqual((await login('target', 'river-table-49', { 'X-Forwarded-For': '198.51.100.7' })).status, 200, 'the real person gets in');
});

t('an unknown username takes as long as a wrong password, so names cannot be collected', async () => {
  const time = async (name) => { const s = process.hrtime.bigint(); await login(name, 'some-wrong-pass', { 'X-Forwarded-For': '192.0.2.50' }); return Number(process.hrtime.bigint() - s) / 1e6; };
  const known = Math.min(await time('pamela'), await time('pamela')); const unknown = Math.min(await time('nobody1'), await time('nobody2'));
  assert(unknown > known / 3, `unknown ${unknown.toFixed(0)} ms, known ${known.toFixed(0)} ms`);
});

t('another app on the same domain cannot use a signed-in person\'s session cookie', async () => {
  const me = await login('pamela', 'green-lamp-77');
  const refresh = (origin) => call('POST', '/auth/refresh', { headers: { Cookie: cookieOf(me), ...(origin ? { Origin: origin } : {}) } });
  assert.strictEqual((await refresh('https://evil.example.com')).status, 403);
  assert.strictEqual((await call('POST', '/auth/logout', { headers: { Cookie: cookieOf(me), Origin: 'https://evil.example.com' } })).status, 403);
  assert.strictEqual((await refresh(base.replace(/:\d+$/, ':4001'))).status, 403, 'an app on another port of the same host');
  assert.strictEqual((await refresh(base)).status, 200, 'our own page works');
});

t('over HTTPS the session cookie is locked to the dashboard\'s own host name', async () => {
  const me = await login('pamela', 'green-lamp-77', { 'X-Forwarded-Proto': 'https' });
  const c = me.cookies.find((x) => /^__Host-/.test(x));
  assert(c && /; Secure/i.test(c) && /; HttpOnly/i.test(c) && /; Path=\/(;|$)/i.test(c) && !/Domain=/i.test(c), me.cookies.join());
  const https = { 'X-Forwarded-Proto': 'https' };
  assert.strictEqual((await call('POST', '/auth/refresh', { headers: { ...https, Cookie: c.split(';')[0].replace('__Host-refreshToken', 'refreshToken') } })).status, 401, 'a planted cookie with the plain name is ignored');
  assert.strictEqual((await call('POST', '/auth/refresh', { headers: { ...https, Cookie: c.split(';')[0] } })).status, 200);
});

t('nothing secret comes back from the pages a member can read', async () => {
  await call('POST', '/apps/web/env', { as: people.olivia, body: { key: 'DB_URL', value: 'postgres://u:topsecret@db/x' } });
  for (const url of ['/apps/web', '/apps', '/apps/web/env', '/apps/web/env/export', '/users/me', '/orgs/me', '/apps/web/domains', '/settings/domain', '/apps/web/tunnel', '/api-docs', '/teams']) {
    const r = await call('GET', url, { as: people.dave });
    assert(!/topsecret|password_hash|api_key"|\$2[aby]\$|test-key-aaaa|hook-secret/.test(JSON.stringify(r.body)), `${url}: ${JSON.stringify(r.body).slice(0, 300)}`);
  }
  for (const url of ['/users', '/members', '/invites']) {
    const r = await call('GET', url, { as: people.olivia });
    assert(!/password_hash|token_hash|\$2[aby]\$/.test(JSON.stringify(r.body)), url);
  }
});

t('strange payloads are refused cleanly, never a 500', async () => {
  const bad = [null, [], 'x', 5, { username: { $ne: null }, password: { $ne: null } }, { username: ['a'], password: 'b' }, { username: "' OR 1=1 --", password: "' OR 1=1 --" }, { __proto__: { role: 'owner' }, constructor: 1 }];
  for (const [m, u] of [['POST', '/auth/login'], ['POST', '/auth/register'], ['POST', '/auth/password'], ['POST', '/teams'], ['POST', '/invites'], ['POST', '/apps/import'], ['POST', '/apps/web/config'], ['PATCH', '/apps/web/domain'], ['POST', '/apps/web/domains'], ['POST', '/apps/web/env'], ['PUT', '/apps/web/access'], ['PUT', '/settings/domain']]) {
    for (const body of bad) {
      const r = await call(m, u, { as: people.olivia, body, headers: { 'X-Forwarded-For': '192.0.2.60' } });
      assert(r.status < 500, `${m} ${u} ${JSON.stringify(body)} -> ${r.status}`);
    }
  }
});

(async () => {
  addUser('olivia', 'owner'); addUser('dave', 'developer');
  teamService.setMode('team');
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed += 1; console.log(`FAIL ${name}\n     ${String(e.message).split('\n').slice(0, 6).join('\n     ')}`); }
  }
  server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(failed ? `${failed} test(s) failed` : 'all security_hardening tests passed');
  process.exit(failed ? 1 : 0);
})();
