const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-rbac-'));
const REPOS = path.join(TMP, 'repos'); fs.mkdirSync(REPOS);
const DATA = path.join(TMP, 'data'); fs.mkdirSync(DATA);
Object.assign(process.env, {
  REPOS_BASE_PATH: REPOS, DATA_PATH: DATA, SCRIPTS_PATH: path.resolve(__dirname, '../../scripts'),
  GITHUB_WEBHOOK_SECRET: 'x', HOMEPORT_API_KEY: 'test-key-aaaaaaaaaaaaaaaa',
  ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  API_RATE_LIMIT_MAX: '100000',
});
delete process.env.OPEN_SIGNUP;

const { getDb } = require('../../src/db');
const appConfigService = require('../../src/services/appConfigService');
const authService = require('../../src/services/authService');
require('./_confirmed');
const app = require('../../src/app');

const ADMIN_KEY = process.env.HOMEPORT_API_KEY;
let base; let server;
const tests = [];
const t = (name, fn) => tests.push([name, fn]);

const people = {};
function call(method, url, { as = null, body, headers = {} } = {}) {
  const h = { ...headers };
  if (as === 'adminkey') h['x-api-key'] = ADMIN_KEY;
  else if (as) h.Authorization = `Bearer ${as.token}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  return fetch(base + url, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
}
const j = async (r) => ({ status: r.status, body: await r.json().catch(() => null) });
const status = async (...a) => (await call(...a)).status;

function addUser(username, role) {
  const db = getDb();
  const info = db.prepare("INSERT INTO users (username, email, password_hash, api_key, role) VALUES (?, ?, 'x', ?, ?)")
    .run(username, `${username}@example.test`, authService.generateApiKey(), role);
  const user = { id: Number(info.lastInsertRowid), username, role };
  user.token = authService.generateAccessToken(user);
  people[username] = user;
  return user;
}
function addApp(name, creator) {
  appConfigService.createAppConfig(name, `https://github.com/x/${name}`, creator ? creator.id : null);
  fs.mkdirSync(path.join(REPOS, name, 'deployments'), { recursive: true });
}
function seedDeployment(repo, id) {
  fs.writeFileSync(path.join(REPOS, repo, 'deployments', `${id}.json`), JSON.stringify({
    deployment_id: id, repo_name: repo, state: 'SUCCESS', branch: 'main', created_at: new Date().toISOString(),
  }));
}
const names = (arr) => arr.map((a) => a.repo_name || a.name).sort();


t('first sign-up becomes the Owner; the page can ask whether sign-up is open', async () => {
  assert.deepStrictEqual((await j(await call('GET', '/auth/signup-status'))).body, { first_user: true, open: true });
  const r = await j(await call('POST', '/auth/register', { body: { username: 'olivia', email: 'olivia@example.test', password: 'long-enough-1', setup_code: require('../../src/services/setupCode').current() } }));
  assert.strictEqual(r.status, 201);
  assert.strictEqual(r.body.user.role, 'owner');
  people.olivia = { id: r.body.user.id, username: 'olivia', role: 'owner', token: r.body.accessToken };
  assert.deepStrictEqual((await j(await call('GET', '/auth/signup-status'))).body, { first_user: false, open: false });
});

t('after the first user, sign-up without an invite is refused (403) with a helpful message', async () => {
  const r = await j(await call('POST', '/auth/register', { body: { username: 'mallory', email: 'm@example.test', password: 'long-enough-1' } }));
  assert.strictEqual(r.status, 403);
  assert.ok(/invitation/i.test(r.body.message));
  assert.strictEqual(getDb().prepare("SELECT COUNT(*) AS c FROM users WHERE username = 'mallory'").get().c, 0);
});


t('set up the team: dave and dana (developers), vic (viewer), sam (stranger); apps and a grant', () => {
  const olivia = people.olivia;
  const dave = addUser('dave', 'developer');
  const dana = addUser('dana', 'developer');
  const vic = addUser('vic', 'viewer');
  addUser('sam', 'developer');
  addApp('alpha', dave);
  addApp('beta', olivia);
  addApp('gamma', dana);
  const db = getDb();
  db.prepare('INSERT INTO app_access (repo_name, user_id) VALUES (?, ?)').run('alpha', vic.id);
  db.prepare('INSERT INTO app_access (repo_name, user_id) VALUES (?, ?)').run('beta', dave.id);
  seedDeployment('alpha', 'deploy-alpha-1');
  seedDeployment('beta', 'deploy-beta-1');
  seedDeployment('gamma', 'deploy-gamma-1');
});

t('anonymous callers get 401 on protected routes; public routes stay open', async () => {
  for (const [m, u] of [['GET', '/apps'], ['GET', '/apps/alpha'], ['GET', '/deployments'], ['GET', '/members'], ['GET', '/audit-log'], ['GET', '/orgs/me']]) {
    assert.strictEqual(await status(m, u), 401, `${m} ${u}`);
  }
  assert.strictEqual(await status('GET', '/health'), 200);
  assert.strictEqual(await status('GET', '/auth/signup-status'), 200);
  assert.strictEqual(await status('GET', '/status/alpha'), 404, 'status page is private unless the app opted in');
});

t('a route nobody wrote a rule for is refused (deny by default)', async () => {
  assert.strictEqual(await status('GET', '/apps/alpha/not-a-real-route', { as: people.olivia }), 403);
  assert.strictEqual(await status('POST', '/totally/new/thing', { as: 'adminkey', body: {} }), 403);
});

t('static dashboard pages are not blocked by the policy', async () => {
  for (const p of ['/login', '/dashboard', '/admin/members', '/']) {
    const s = await status('GET', p);
    assert.ok(s !== 401 && s !== 403, `${p} -> ${s}`);
  }
});


t('VIEWER sees only the apps they were granted', async () => {
  const r = await j(await call('GET', '/apps', { as: people.vic }));
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(names(r.body), ['alpha']);
  assert.strictEqual(await status('GET', '/apps/alpha', { as: people.vic }), 200);
  assert.strictEqual(await status('GET', '/apps/alpha/versions', { as: people.vic }), 200);
  assert.strictEqual(await status('GET', '/apps/alpha/autopsies', { as: people.vic }), 200);
});

t('VIEWER cannot reach other apps at all (404, as if they did not exist)', async () => {
  for (const u of ['/apps/beta', '/apps/gamma', '/apps/beta/versions', '/apps/beta/logs']) {
    assert.strictEqual(await status('GET', u, { as: people.vic }), 404, u);
  }
});

t('VIEWER never reads environment variables, and cannot change anything', async () => {
  assert.strictEqual(await status('GET', '/apps/alpha/env', { as: people.vic }), 403);
  assert.strictEqual(await status('GET', '/apps/alpha/env/export', { as: people.vic }), 403);
  assert.strictEqual(await status('POST', '/apps/alpha/env', { as: people.vic, body: { key: 'A', value: 'b' } }), 403);
  assert.strictEqual(await status('DELETE', '/apps/alpha/env/A', { as: people.vic }), 403);
  assert.strictEqual(await status('POST', '/apps/alpha/rollback', { as: people.vic }), 403);
  assert.strictEqual(await status('POST', '/apps/alpha/preflight', { as: people.vic }), 403);
  assert.strictEqual(await status('POST', '/apps/alpha/config', { as: people.vic, body: { health_path: '/x' } }), 403);
  assert.strictEqual(await status('PUT', '/apps/alpha/alerts', { as: people.vic, body: { enabled_events: [] } }), 403);
  assert.strictEqual(await status('POST', '/apps/alpha/quarantine', { as: people.vic, body: {} }), 403);
  assert.strictEqual(await status('DELETE', '/apps/alpha', { as: people.vic }), 403);
});

t('VIEWER cannot manage people, see the audit trail, or create apps and projects', async () => {
  for (const [m, u, b] of [['GET', '/members'], ['GET', '/invites'], ['POST', '/invites', { role: 'viewer' }], ['GET', '/audit-log'],
    ['GET', '/users'], ['PATCH', '/orgs/me', { name: 'x' }], ['GET', '/monitoring/containers'], ['POST', '/projects', { name: 'p' }],
    ['POST', '/teams', { name: 't' }]]) {
    assert.strictEqual(await status(m, u, { as: people.vic, body: b }), 403, `${m} ${u}`);
  }
});


t('DEVELOPER reaches the apps they created and the ones they were granted, nothing else', async () => {
  const r = await j(await call('GET', '/apps', { as: people.dave }));
  assert.deepStrictEqual(names(r.body), ['alpha', 'beta']);
  assert.strictEqual(await status('GET', '/apps/gamma', { as: people.dave }), 404);
  assert.deepStrictEqual(names((await j(await call('GET', '/apps', { as: people.sam }))).body), [], 'a stranger sees no apps');
  assert.strictEqual(await status('GET', '/apps/alpha', { as: people.sam }), 404);
});

t('DEVELOPER can edit environment variables on reachable apps, but not on others', async () => {
  assert.strictEqual(await status('POST', '/apps/alpha/env', { as: people.dave, body: { key: 'API_URL', value: 'https://x' } }), 200);
  assert.strictEqual(await status('POST', '/apps/beta/env', { as: people.dave, body: { key: 'FEATURE', value: 'on' } }), 200, 'granted app');
  assert.strictEqual(await status('GET', '/apps/alpha/env', { as: people.dave }), 200);
  assert.strictEqual(await status('POST', '/apps/gamma/env', { as: people.dave, body: { key: 'A', value: 'b' } }), 404);
  assert.strictEqual(await status('GET', '/apps/alpha/env', { as: people.sam }), 404);
});

t('DEVELOPER has full control (quarantine, chaos, delete) only on the apps they CREATED', async () => {
  assert.strictEqual(await status('POST', '/apps/alpha/quarantine', { as: people.dave, body: { reason: 42 } }), 400, 'creator');
  assert.strictEqual(await status('POST', '/apps/beta/quarantine', { as: people.dave, body: { reason: 42 } }), 403, 'only granted');
  assert.strictEqual(await status('POST', '/apps/beta/chaos', { as: people.dave, body: {} }), 403);
  assert.strictEqual(await status('DELETE', '/apps/beta', { as: people.dave }), 403);
});

t('DEVELOPER cannot manage people, see the audit trail or all containers', async () => {
  for (const [m, u, b] of [['GET', '/members'], ['POST', '/invites', { role: 'viewer' }], ['PATCH', '/members/1', { role: 'viewer' }],
    ['DELETE', '/members/1'], ['GET', '/audit-log'], ['GET', '/monitoring/containers'], ['PUT', '/apps/alpha/access', { user_ids: [] }]]) {
    assert.strictEqual(await status(m, u, { as: people.dave, body: b }), 403, `${m} ${u}`);
  }
});


t('OWNER sees every app and can reach all the controls', async () => {
  assert.deepStrictEqual(names((await j(await call('GET', '/apps', { as: people.olivia }))).body), ['alpha', 'beta', 'gamma']);
  assert.strictEqual(await status('GET', '/apps/gamma/env', { as: people.olivia }), 200);
  assert.strictEqual(await status('POST', '/apps/gamma/quarantine', { as: people.olivia, body: { reason: 42 } }), 400, 'passed the policy');
  assert.strictEqual(await status('GET', '/members', { as: people.olivia }), 200);
  assert.strictEqual(await status('GET', '/audit-log', { as: people.olivia }), 200);
  assert.strictEqual(await status('GET', '/apps/doesnotexist', { as: people.olivia }), 404);
});

t('the admin API key (used by the pipeline) keeps working everywhere', async () => {
  assert.strictEqual(await status('GET', '/apps', { as: 'adminkey' }), 200);
  assert.strictEqual(await status('GET', '/apps/gamma/env', { as: 'adminkey' }), 200);
  assert.strictEqual(await status('GET', '/members', { as: 'adminkey' }), 200);
});


t('deployments are filtered by what you can reach, and a deployment of a hidden app is 404', async () => {
  const vicList = (await j(await call('GET', '/deployments', { as: people.vic }))).body;
  assert.deepStrictEqual(vicList.map((d) => d.repo_name), ['alpha']);
  const ownerList = (await j(await call('GET', '/deployments', { as: people.olivia }))).body;
  assert.deepStrictEqual(ownerList.map((d) => d.repo_name).sort(), ['alpha', 'beta', 'gamma']);
  assert.strictEqual(await status('GET', '/deployments/deploy-alpha-1', { as: people.vic }), 200);
  assert.strictEqual(await status('GET', '/deployments/deploy-beta-1', { as: people.vic }), 404);
  assert.strictEqual(await status('GET', '/deployments/deploy-beta-1/logs', { as: people.vic }), 404);
  assert.strictEqual(await status('GET', '/deployments/deploy-gamma-1', { as: people.dave }), 404);
  assert.strictEqual(await status('GET', '/deployments/nope-nope', { as: people.vic }), 404, 'unknown id: the route answers');
  assert.strictEqual(await status('GET', '/deployments/bad..id', { as: people.vic }), 400, 'bad id: the route answers');
});

t('pipeline state updates stay admin-key only', async () => {
  assert.strictEqual(await status('PATCH', '/deployments/deploy-alpha-1/state', { as: people.dave, body: { state: 'SUCCESS' } }), 403);
  assert.strictEqual(await status('PATCH', '/deployments/deploy-alpha-1/state', { as: 'adminkey', body: { state: 'SUCCESS' } }), 200);
});

t('SSE streams refuse unreachable apps (404) and anonymous callers (401); a token in the address does not count', async () => {
  assert.strictEqual(await status('GET', '/apps/beta/logs/stream'), 401);
  assert.strictEqual(await status('GET', '/apps/beta/logs/stream', { as: people.vic }), 404);
  assert.strictEqual(await status('GET', '/deployments/deploy-beta-1/logs/stream', { as: people.vic }), 404);
  assert.strictEqual(await status('GET', `/apps/beta/logs/stream?token=${encodeURIComponent(people.olivia.token)}`), 401);
});


t('a role change takes effect on the SAME token at once (the token is never trusted for the role)', async () => {
  const before = await status('POST', '/apps/alpha/env', { as: people.dana, body: { key: 'A', value: 'b' } });
  assert.strictEqual(before, 404, 'dana cannot reach alpha yet');
  const grant = await j(await call('PUT', '/apps/alpha/access', { as: people.olivia, body: { user_ids: [people.vic.id, people.dana.id] } }));
  assert.strictEqual(grant.status, 200);
  assert.strictEqual(await status('POST', '/apps/alpha/env', { as: people.dana, body: { key: 'A', value: 'b' } }), 200);
  const demote = await j(await call('PATCH', `/members/${people.dana.id}`, { as: people.olivia, body: { role: 'viewer' } }));
  assert.strictEqual(demote.status, 200);
  assert.strictEqual(await status('POST', '/apps/alpha/env', { as: people.dana, body: { key: 'A', value: 'b' } }), 403, 'same token, new role');
  assert.strictEqual(await status('GET', '/apps/alpha', { as: people.dana }), 200);
  assert.strictEqual(await status('POST', '/apps/gamma/quarantine', { as: people.dana, body: { reason: 42 } }), 403);
  await call('PATCH', `/members/${people.dana.id}`, { as: people.olivia, body: { role: 'developer' } });
  assert.strictEqual(await status('POST', '/apps/gamma/quarantine', { as: people.dana, body: { reason: 42 } }), 400, 'promoted again');
});

t('removing a member locks them out at once and moves their apps to the owner', async () => {
  const erin = addUser('erin', 'developer');
  addApp('delta', erin);
  assert.strictEqual(await status('GET', '/apps/delta', { as: erin }), 200);
  const del = await j(await call('DELETE', `/members/${erin.id}`, { as: people.olivia }));
  assert.strictEqual(del.status, 200);
  assert.strictEqual(del.body.apps_moved_to, people.olivia.id);
  assert.strictEqual(await status('GET', '/apps/delta', { as: erin }), 401, 'their token no longer works');
  assert.strictEqual(getDb().prepare("SELECT user_id FROM app_configs WHERE repo_name = 'delta'").get().user_id, people.olivia.id);
  assert.strictEqual(getDb().prepare('SELECT COUNT(*) AS c FROM users WHERE id = ?').get(erin.id).c, 0);
});

t('an owner can never be left out: the last owner cannot be demoted or removed, and nobody removes themselves', async () => {
  assert.strictEqual(await status('PATCH', `/members/${people.olivia.id}`, { as: people.olivia, body: { role: 'developer' } }), 409);
  assert.strictEqual(await status('DELETE', `/members/${people.olivia.id}`, { as: people.olivia }), 400);
  assert.strictEqual(await status('DELETE', `/members/${people.olivia.id}`, { as: 'adminkey' }), 409);
  assert.strictEqual(await status('PATCH', `/users/${people.olivia.id}`, { as: people.olivia, body: { role: 'viewer' } }), 409, 'the older users route obeys the same rule');
  assert.strictEqual(await status('PATCH', `/members/${people.vic.id}`, { as: people.olivia, body: { role: 'wizard' } }), 400);
  assert.strictEqual(await status('PATCH', '/members/999999', { as: people.olivia, body: { role: 'viewer' } }), 404);
  const second = addUser('second', 'owner');
  assert.strictEqual(await status('PATCH', `/members/${people.olivia.id}`, { as: second, body: { role: 'developer' } }), 200);
  assert.strictEqual(await status('PATCH', `/members/${people.olivia.id}`, { as: second, body: { role: 'owner' } }), 200);
});


t('an owner creates an invite; only a hash is stored; the public page can describe it', async () => {
  const r = await j(await call('POST', '/invites', { as: people.olivia, body: { role: 'viewer', apps: ['alpha'], note: 'new designer' } }));
  assert.strictEqual(r.status, 201);
  assert.ok(r.body.token && r.body.path === `/invite/${r.body.token}`);
  const row = getDb().prepare('SELECT * FROM invites WHERE id = ?').get(r.body.id);
  assert.ok(row.token_hash && row.token_hash !== r.body.token && !JSON.stringify(row).includes(r.body.token), 'the token itself is never stored');
  const info = await j(await call('GET', `/invites/${r.body.token}`));
  assert.strictEqual(info.status, 200);
  assert.strictEqual(info.body.role, 'viewer');
  assert.ok(info.body.org_name);
  assert.strictEqual((await call('GET', '/invites/not-a-real-invite-token-xyz')).status, 404);
  people._invite = r.body;
});

t('signing up with the invite gives the invite\'s role and apps, and the link works only once', async () => {
  const inv = people._invite;
  const bad = await j(await call('POST', '/auth/register', { body: { username: 'ivy', email: 'ivy@example.test', password: 'long-enough-1', invite: 'wrong-wrong-wrong-wrong' } }));
  assert.strictEqual(bad.status, 403);
  const ok = await j(await call('POST', '/auth/register', { body: { username: 'ivy', email: 'ivy@example.test', password: 'long-enough-1', invite: inv.token } }));
  assert.strictEqual(ok.status, 201);
  assert.strictEqual(ok.body.user.role, 'viewer');
  const ivy = { id: ok.body.user.id, token: ok.body.accessToken };
  assert.deepStrictEqual(names((await j(await call('GET', '/apps', { as: ivy }))).body), ['alpha'], 'got the app from the invite');
  assert.strictEqual(await status('GET', '/apps/alpha/env', { as: ivy }), 403);
  const again = await j(await call('POST', '/auth/register', { body: { username: 'ivy2', email: 'ivy2@example.test', password: 'long-enough-1', invite: inv.token } }));
  assert.strictEqual(again.status, 403, 'single use');
  assert.strictEqual((await call('GET', `/invites/${inv.token}`)).status, 404, 'a used link no longer describes itself');
  assert.strictEqual(getDb().prepare("SELECT COUNT(*) AS c FROM users WHERE username = 'ivy2'").get().c, 0);
});

t('expired and revoked invites are refused; invalid requests are 400; only an owner can invite', async () => {
  const mk = async (body) => (await j(await call('POST', '/invites', { as: people.olivia, body }))).body;
  const expired = await mk({ role: 'developer' });
  getDb().prepare("UPDATE invites SET expires_at = datetime('now', '-1 hour') WHERE id = ?").run(expired.id);
  assert.strictEqual((await j(await call('POST', '/auth/register', { body: { username: 'late', email: 'late@example.test', password: 'long-enough-1', invite: expired.token } }))).status, 403);

  const revoked = await mk({ role: 'developer' });
  assert.strictEqual(await status('DELETE', `/invites/${revoked.id}`, { as: people.olivia }), 200);
  assert.strictEqual((await j(await call('POST', '/auth/register', { body: { username: 'gone', email: 'gone@example.test', password: 'long-enough-1', invite: revoked.token } }))).status, 403);
  assert.strictEqual(await status('DELETE', `/invites/${revoked.id}`, { as: people.olivia }), 404, 'already revoked');

  assert.strictEqual(await status('POST', '/invites', { as: people.olivia, body: { role: 'god' } }), 400);
  assert.strictEqual(await status('POST', '/invites', { as: people.olivia, body: { role: 'viewer', apps: ['no-such-app'] } }), 400);
  assert.strictEqual(await status('POST', '/invites', { as: people.olivia, body: { role: 'viewer', expires_in_hours: 99999 } }), 400);
  assert.strictEqual(await status('POST', '/invites', { as: people.dave, body: { role: 'viewer' } }), 403);

  const list = (await j(await call('GET', '/invites', { as: people.olivia }))).body;
  assert.ok(list.some((i) => i.status === 'used') && list.some((i) => i.status === 'expired') && list.some((i) => i.status === 'revoked'));
  assert.ok(!JSON.stringify(list).includes(people._invite.token), 'the list never shows tokens');
});

t('an owner invite creates another owner; OPEN_SIGNUP=1 lets people in as viewers', async () => {
  const inv = (await j(await call('POST', '/invites', { as: people.olivia, body: { role: 'owner' } }))).body;
  const r = await j(await call('POST', '/auth/register', { body: { username: 'co', email: 'co@example.test', password: 'long-enough-1', invite: inv.token } }));
  assert.strictEqual(r.body.user.role, 'owner');
  process.env.OPEN_SIGNUP = '1';
  try {
    const open = await j(await call('POST', '/auth/register', { body: { username: 'walkin', email: 'w@example.test', password: 'long-enough-1' } }));
    assert.strictEqual(open.status, 201);
    assert.strictEqual(open.body.user.role, 'viewer');
  } finally { delete process.env.OPEN_SIGNUP; }
});


t('GET /orgs/me tells the frontend the role, permissions and per-app permissions', async () => {
  const dave = (await j(await call('GET', '/orgs/me', { as: people.dave }))).body;
  assert.strictEqual(dave.user.role, 'developer');
  assert.ok(dave.permissions.includes('app.deploy') && !dave.permissions.includes('members.manage'));
  assert.ok(dave.apps.alpha.includes('app.admin'), 'creator of alpha');
  assert.ok(!dave.apps.beta.includes('app.admin') && dave.apps.beta.includes('app.env.write'), 'granted beta');
  assert.strictEqual(dave.apps.gamma, undefined, 'no entry for an app he cannot reach');
  const vic = (await j(await call('GET', '/orgs/me', { as: people.vic }))).body;
  assert.deepStrictEqual(vic.permissions, ['app.view']);
  const owner = (await j(await call('GET', '/orgs/me', { as: people.olivia }))).body;
  assert.ok(owner.permissions.includes('members.manage') && Object.keys(owner.apps).length >= 3);
  assert.ok(owner.org.name);
});

t('members list shows roles and apps; the owner renames the organization; others cannot', async () => {
  const list = (await j(await call('GET', '/members', { as: people.olivia }))).body;
  const dave = list.find((m) => m.username === 'dave');
  assert.strictEqual(dave.role, 'developer');
  assert.deepStrictEqual(dave.apps.owned, ['alpha']);
  assert.deepStrictEqual(dave.apps.granted, ['beta']);
  assert.ok(!JSON.stringify(list).includes('password') && !JSON.stringify(list).includes('api_key'));
  const rn = await j(await call('PATCH', '/orgs/me', { as: people.olivia, body: { name: 'Acme Inc' } }));
  assert.strictEqual(rn.body.name, 'Acme Inc');
  assert.strictEqual(await status('PATCH', '/orgs/me', { as: people.olivia, body: { name: '' } }), 400);
  assert.strictEqual(await status('PATCH', '/orgs/me', { as: people.dave, body: { name: 'Mine' } }), 403);
});

t('who can reach an app: the owner reads and sets it, and the change is live', async () => {
  const acc = (await j(await call('GET', '/apps/beta/access', { as: people.olivia }))).body;
  assert.strictEqual(acc.creator.username, 'olivia');
  assert.deepStrictEqual(acc.granted.map((u) => u.username), ['dave']);
  assert.strictEqual(await status('GET', '/apps/beta', { as: people.vic }), 404);
  assert.strictEqual(await status('PUT', '/apps/beta/access', { as: people.olivia, body: { user_ids: [people.vic.id] } }), 200);
  assert.strictEqual(await status('GET', '/apps/beta', { as: people.vic }), 200, 'vic can now look at beta');
  assert.strictEqual(await status('GET', '/apps/beta', { as: people.dave }), 404, 'dave was removed from beta');
  assert.strictEqual(await status('PUT', '/apps/beta/access', { as: people.olivia, body: { user_ids: ['x'] } }), 400);
  assert.strictEqual(await status('PUT', '/apps/beta/access', { as: people.olivia, body: { user_ids: [987654] } }), 400);
  assert.strictEqual(await status('PUT', '/apps/nope/access', { as: people.olivia, body: { user_ids: [] } }), 404);
});


t('denied attempts and role changes are written to the audit log, with who and what', async () => {
  await call('GET', '/members', { as: people.vic });
  const rows = getDb().prepare("SELECT * FROM audit_log WHERE action = 'access.denied' ORDER BY id").all();
  assert.ok(rows.length >= 5, `only ${rows.length} denied events`);
  const mine = rows.filter((r) => r.username === 'vic' && r.resource_id === 'GET /members');
  assert.ok(mine.length >= 1);
  const d = JSON.parse(mine[0].details);
  assert.deepStrictEqual([d.permission, d.role, d.status], ['members.manage', 'viewer', 403]);
  const actions = new Set(getDb().prepare('SELECT action FROM audit_log').all().map((r) => r.action));
  for (const a of ['member.role_change', 'member.remove', 'invite.create', 'invite.revoke', 'app.access_set', 'org.rename']) {
    assert.ok(actions.has(a), `missing audit action ${a}`);
  }
});

t('the older admin pages still work: /users lists everyone, and the role names are the new ones', async () => {
  const users = (await j(await call('GET', '/users', { as: people.olivia }))).body;
  assert.ok(users.every((u) => ['owner', 'developer', 'viewer'].includes(u.role)));
  assert.strictEqual(await status('PATCH', `/users/${people.vic.id}`, { as: people.olivia, body: { role: 'member' } }), 200);
  assert.strictEqual(getDb().prepare('SELECT role FROM users WHERE id = ?').get(people.vic.id).role, 'developer', 'old name mapped');
  assert.strictEqual(await status('PATCH', `/users/${people.vic.id}`, { as: people.olivia, body: { role: 'viewer' } }), 200);
});

(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;

  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}\n     ${e.message}`); }
  }
  server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  if (failed) { console.error(`${failed} test(s) failed`); process.exit(1); }
  console.log('all rbac_api tests passed');
  process.exit(0);
})();
