// Run: node test/unit/team_access.test.js
// TM3 (docs/bugs/TM/SPEC.md, O11-O18): people in a team reach the team's apps with their own role, lose them at once
// when the link goes, and an invite can put someone straight into a team. Real Express app on a random port.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-tm3-'));
const dir = (name) => { const d = path.join(TMP, name); fs.mkdirSync(d); return d; };
Object.assign(process.env, {
  REPOS_BASE_PATH: dir('repos'), DATA_PATH: dir('data'), SCRIPTS_PATH: path.resolve(__dirname, '../../scripts'),
  GITHUB_WEBHOOK_SECRET: 'x', SENTINEL_API_KEY: 'test-key-aaaaaaaaaaaaaaaa',
  ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', API_RATE_LIMIT_MAX: '100000',
});
delete process.env.BASE_DOMAIN;

const { getDb } = require('../../src/db');
const inviteService = require('../../src/services/inviteService');
const appConfigService = require('../../src/services/appConfigService');
const teamService = require('../../src/services/teamService');
const authService = require('../../src/services/authService');
const pipelineService = require('../../src/services/pipelineService');
require('./_confirmed');
const app = require('../../src/app');
pipelineService.trigger = () => {};

let base; let server; let team;
const people = {};
const tests = [];
const t = (name, fn) => tests.push([name, fn]);
async function call(method, url, as, body) {
  const headers = {};
  if (as) headers.Authorization = `Bearer ${as.token}`;
  if (body) headers['Content-Type'] = 'application/json';
  const r = await fetch(base + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const st = async (...a) => (await call(...a)).status;
function addUser(username, role) {
  const info = getDb().prepare("INSERT INTO users (username, email, password_hash, api_key, role) VALUES (?, ?, 'x', ?, ?)")
    .run(username, `${username}@example.test`, authService.generateApiKey(), role);
  const user = { id: Number(info.lastInsertRowid), username, role };
  user.token = authService.generateAccessToken(user);
  people[username] = user;
}
function newApp(repo, port) {
  appConfigService.createAppConfig(repo, `https://github.com/acme/${repo}.git`, people.olivia.id);
  appConfigService.updateAppConfig(repo, { host_port: port });
  teamService.setProtection(repo, { require_approval: true });
}
const reach = (who, repo = 'shop') => st('GET', `/apps/${repo}`, people[who]);
const listed = async (who) => (await call('GET', '/apps', people[who])).body.map((a) => a.repo_name).sort();
const newTeam = async (name) => (await call('POST', '/teams', people.olivia, { name })).body.id;
const addMember = (id, who) => st('POST', `/teams/${id}/members`, people.olivia, { user_id: people[who].id });
const addApp = (id, repo) => st('POST', `/teams/${id}/apps`, people.olivia, { repo_name: repo });
const fork = (who, repo) => teamService.registerSource({ repoName: repo, fullName: `${who}/${repo}`, kind: 'fork', userId: people[who].id });
const forks = (repo) => teamService.listSources(repo).filter((s) => s.kind === 'fork').map((s) => s.full_name);

t('set up: a team with a developer and a viewer; nobody reaches the app yet', async () => {
  for (const [u, r] of [['olivia', 'owner'], ['dave', 'developer'], ['vic', 'viewer'], ['erin', 'developer']]) addUser(u, r);
  newApp('shop', 4801); newApp('api', 4802);
  teamService.setMode('team');
  team = await newTeam('platform');
  assert.strictEqual(await addMember(team, 'dave'), 201);
  assert.strictEqual(await addMember(team, 'vic'), 201);
  assert.deepStrictEqual([await reach('dave'), await reach('vic')], [404, 404]);
});

t('O11: adding the app gives the team access to it, and only to it', async () => {
  assert.strictEqual(await addApp(team, 'shop'), 201);
  assert.strictEqual(await addApp(team, 'shop'), 201, 'adding it twice is harmless');
  assert.deepStrictEqual([await reach('dave'), await reach('dave', 'api'), await reach('erin')], [200, 404, 404]);
  assert.deepStrictEqual(await listed('dave'), ['shop']);
  assert.deepStrictEqual(Object.keys((await call('GET', '/orgs/me', people.dave)).body.apps), ['shop']);
});

t('O11: a developer deploys previews, production waits for an owner, and app-admin actions stay closed', async () => {
  assert.strictEqual(await st('POST', '/apps/shop/deploy', people.dave, { branch: 'feature/x' }), 201);
  const prod = await call('POST', '/apps/shop/deploy', people.dave, { branch: 'main' });
  assert.deepStrictEqual([prod.status, prod.body.state], [202, 'AWAITING_APPROVAL']);
  assert.strictEqual(await st('POST', `/apps/shop/deployments/${prod.body.deployment_id}/approve`, people.dave), 403);
  assert.strictEqual(await st('DELETE', '/apps/shop', people.dave), 403);
});

t('O13: a viewer in the team can look but not deploy', async () => {
  assert.strictEqual(await reach('vic'), 200);
  assert.strictEqual(await st('POST', '/apps/shop/deploy', people.vic, { branch: 'feature/x' }), 403);
});

t('branch rules from the Access tab still limit someone who is also in the team', async () => {
  const id = people.dave.id;
  assert.strictEqual(await st('PUT', '/apps/shop/access', people.olivia, { user_ids: [id], branches: { [id]: ['dave/*'] } }), 200);
  assert.strictEqual(await st('POST', '/apps/shop/deploy', people.dave, { branch: 'feature/x' }), 403);
  assert.strictEqual(await st('PUT', '/apps/shop/access', people.olivia, { user_ids: [] }), 200);
  assert.strictEqual(await reach('dave'), 200, 'removing direct access leaves team access');
});

t('O17: the team, the Access tab and Members show who has access through a team', async () => {
  const shown = (await call('GET', `/teams/${team}`, people.dave)).body;
  assert.deepStrictEqual(shown.apps, ['shop']);
  const list = (await call('GET', '/teams', people.olivia)).body.find((x) => x.id === team);
  assert.deepStrictEqual([list.member_count, list.app_count], [2, 1]);
  const access = (await call('GET', '/apps/shop/access', people.olivia)).body;
  assert.deepStrictEqual(access.via_team, [{ id: people.dave.id, teams: ['platform'] }, { id: people.vic.id, teams: ['platform'] }]);
  const dave = (await call('GET', '/members', people.olivia)).body.find((m) => m.username === 'dave');
  assert.deepStrictEqual(dave.apps.via_team, ['shop']);
});

t('O12: removing the person ends access at once and disconnects their fork', async () => {
  fork('dave', 'shop');
  assert.strictEqual(await st('DELETE', `/teams/${team}/members/${people.dave.id}`, people.olivia), 200);
  assert.strictEqual(await reach('dave'), 404);
  assert.deepStrictEqual([await listed('dave'), forks('shop')], [[], []]);
});

t('O12: removing the app, or deleting the team, does the same', async () => {
  await addMember(team, 'dave'); fork('dave', 'shop');
  assert.strictEqual(await st('DELETE', `/teams/${team}/apps/shop`, people.olivia), 200);
  assert.deepStrictEqual([await reach('dave'), forks('shop')], [404, []]);
  assert.strictEqual(await st('DELETE', `/teams/${team}/apps/shop`, people.olivia), 404);
  const other = await newTeam('short-lived');
  await addMember(other, 'dave'); await addApp(other, 'shop'); fork('dave', 'shop');
  assert.strictEqual(await reach('dave'), 200);
  assert.strictEqual(await st('DELETE', `/teams/${other}`, people.olivia), 200);
  assert.deepStrictEqual([await reach('dave'), forks('shop')], [404, []]);
});

t('O12: someone with another way in keeps access and their fork', async () => {
  const second = await newTeam('second');
  for (const id of [team, second]) { await addMember(id, 'dave'); await addApp(id, 'shop'); }
  fork('dave', 'shop');
  assert.strictEqual(await st('DELETE', `/teams/${team}/members/${people.dave.id}`, people.olivia), 200);
  assert.deepStrictEqual([await reach('dave'), forks('shop')], [200, ['dave/shop']]);
  assert.strictEqual(await st('PUT', '/apps/shop/access', people.olivia, { user_ids: [] }), 200);
  assert.deepStrictEqual(forks('shop'), ['dave/shop'], 'saving the Access tab does not drop a team member\'s fork');
  await st('DELETE', `/teams/${second}`, people.olivia);
});

t('O18: only an owner changes a team; bad input is refused', async () => {
  for (const who of ['dave', 'vic']) {
    assert.strictEqual(await st('POST', `/teams/${team}/apps`, people[who], { repo_name: 'api' }), 403, who);
    assert.strictEqual(await st('DELETE', `/teams/${team}/apps/shop`, people[who]), 403, who);
    assert.strictEqual(await st('POST', `/teams/${team}/members`, people[who], { user_id: people[who].id }), 403, who);
  }
  assert.strictEqual(await st('POST', `/teams/${team}/apps`, null, { repo_name: 'api' }), 401);
  assert.strictEqual(await addApp(team, 'nope'), 404);
  assert.strictEqual(await addApp(9999, 'api'), 404);
  for (const bad of ['../x', '', 5, null, ['api']]) assert.strictEqual(await addApp(team, bad), 400, JSON.stringify(bad));
});

t('O16: a new app with a deleted app\'s name is not reachable by the old team', async () => {
  newApp('gone', 4803); await addMember(team, 'erin'); await addApp(team, 'gone');
  assert.strictEqual(await reach('erin', 'gone'), 200);
  assert.strictEqual(await st('DELETE', '/apps/gone', people.olivia), 200);
  newApp('gone', 4804);
  assert.strictEqual(await reach('erin', 'gone'), 404);
});

let joined = 0;
async function join(invite) {
  joined += 1;
  const username = `joiner${joined}`;
  const r = await call('POST', '/auth/register', null, { username, email: `${username}@example.test`, password: 'test-password-1', invite });
  if (r.body && r.body.accessToken) people[username] = { id: r.body.user.id, token: r.body.accessToken };
  return { status: r.status, username };
}
const invite = (body) => call('POST', '/invites', people.olivia, body);

t('O14: an invite can put someone straight into a team', async () => {
  await addApp(team, 'shop');
  const inv = await invite({ role: 'developer', team_id: team });
  assert.strictEqual(inv.status, 201);
  assert.strictEqual((await call('GET', `/invites/${inv.body.token}`)).body.team, 'platform', 'the sign-up page can name the team');
  assert.strictEqual((await call('GET', '/invites', people.olivia)).body[0].team, 'platform');
  const { status, username } = await join(inv.body.token);
  assert.strictEqual(status, 201);
  assert.strictEqual(await reach(username), 200);
  assert.deepStrictEqual((await call('GET', '/teams', people[username])).body.map((x) => x.name), ['platform']);
});

t('O14: an unknown team is refused, and an invite without a team works as before', async () => {
  for (const bad of [9999, 'x', {}, -1]) assert.strictEqual((await invite({ role: 'developer', team_id: bad })).status, 400, JSON.stringify(bad));
  const { status, username } = await join((await invite({ role: 'developer' })).body.token);
  assert.strictEqual(status, 201);
  assert.strictEqual(await reach(username), 404);
});

t('an owner invite carries no team, and a team deleted in the middle of a sign-up does not break it', async () => {
  const db = getDb();
  const id = Number(db.prepare("INSERT INTO teams (name) VALUES ('Brief')").run().lastInsertRowid);
  assert.strictEqual(inviteService.createInvite({ role: 'owner', teamId: id }).team_id, null);
  const { token } = inviteService.createInvite({ role: 'developer', teamId: id });
  const { invite } = inviteService.signupDecision(token);
  db.prepare('DELETE FROM teams WHERE id = ?').run(id);
  inviteService.consumeInvite(db, invite, people.olivia.id);
});

t('O15: the team was deleted before sign-up: the invite still works, without the team', async () => {
  const doomed = await newTeam('doomed'); await addApp(doomed, 'shop');
  const inv = await invite({ role: 'developer', team_id: doomed });
  await st('DELETE', `/teams/${doomed}`, people.olivia);
  const { status, username } = await join(inv.body.token);
  assert.strictEqual(status, 201);
  assert.strictEqual(await reach(username), 404);
});

(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed += 1; console.log(`FAIL ${name}\n     ${e.message}`); }
  }
  server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(failed ? `${failed} test(s) failed` : 'all team_access tests passed');
  process.exit(failed ? 1 : 0);
})();
