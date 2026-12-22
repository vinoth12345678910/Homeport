const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-overview-'));
const REPOS = path.join(TMP, 'repos'); fs.mkdirSync(REPOS);
const DATA = path.join(TMP, 'data'); fs.mkdirSync(DATA);
Object.assign(process.env, {
  REPOS_BASE_PATH: REPOS, DATA_PATH: DATA, SCRIPTS_PATH: path.resolve(__dirname, '../../scripts'),
  GITHUB_WEBHOOK_SECRET: 'x', HOMEPORT_API_KEY: 'test-key-aaaaaaaaaaaaaaaa', API_RATE_LIMIT_MAX: '100000',
  ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef', DOCKER_BIN: '/nonexistent-docker',
});

const { getDb } = require('../../src/db');
const appConfigService = require('../../src/services/appConfigService');
const authService = require('../../src/services/authService');
const app = require('../../src/app');

let base; let server;
const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const people = {};
const get = async (url, as) => { const r = await fetch(base + url, { headers: { Authorization: `Bearer ${as.token}` } }); return { status: r.status, body: await r.json().catch(() => null) }; };
function addUser(username, role) {
  const info = getDb().prepare("INSERT INTO users (username, email, password_hash, api_key, role) VALUES (?, ?, 'x', ?, ?)")
    .run(username, `${username}@example.test`, authService.generateApiKey(), role);
  const user = { id: Number(info.lastInsertRowid), username, role };
  user.token = authService.generateAccessToken(user);
  people[username] = user;
}
function addApp(name, creator, states) {
  appConfigService.createAppConfig(name, `https://github.com/x/${name}`, creator.id);
  fs.mkdirSync(path.join(REPOS, name, 'deployments'), { recursive: true });
  (states || []).forEach((state, i) => {
    const id = `deploy-${name}-${i}`;
    fs.writeFileSync(path.join(REPOS, name, 'deployments', `${id}.json`), JSON.stringify({
      deployment_id: id, repo_name: name, state, commit_hash: `abc${i}def0123`, created_at: new Date(Date.now() - (10 - i) * 60000).toISOString(),
    }));
  });
}

t('owner: every app with its status, version and strategy; cards add up', async () => {
  const r = await get('/overview', people.olivia);
  assert.strictEqual(r.status, 200);
  const by = Object.fromEntries(r.body.apps.map((a) => [a.name, a]));
  assert.deepStrictEqual(Object.keys(by).sort(), ['api', 'billing', 'docs', 'jail', 'web']);
  assert.strictEqual(by.api.status, 'up');
  assert.strictEqual(by.api.version, 'v2');
  assert.strictEqual(by.api.commit, 'abc1def');
  assert.strictEqual(by.web.status, 'degraded', 'latest deploy failed but the old version still serves');
  assert.strictEqual(by.docs.status, 'not deployed');
  assert.strictEqual(by.billing.status, 'degraded', 'crashed in the last 24h');
  assert.strictEqual(by.jail.status, 'quarantined');
  assert.strictEqual(by.api.strategy, 'standard');
  assert.strictEqual(r.body.cards.apps, 5);
  assert.strictEqual(r.body.cards.healthy, 1);
  assert.strictEqual(r.body.cards.incidents_24h, 1, 'drills are not incidents');
  assert.ok(r.body.cards.deploys_today >= 5);
  assert.strictEqual(r.body.incidents[0].app, 'billing');
});

t('owner: sees the security score and everyone\'s activity, including refused attempts', async () => {
  await require('../../src/services/auditScanService').runScan(people.olivia);
  const r = (await get('/overview', people.olivia)).body;
  assert.strictEqual(typeof r.cards.security_score, 'number');
  assert.ok(r.activity.some((a) => a.result === 'denied'));
});

t('developer: only their own and granted apps; no score; no one else\'s refused attempts', async () => {
  const r = (await get('/overview', people.dev)).body;
  assert.deepStrictEqual(r.apps.map((a) => a.name).sort(), ['docs', 'web']);
  assert.strictEqual(r.cards.apps, 2);
  assert.strictEqual(r.cards.security_score, null);
  assert.ok(!r.activity.some((a) => a.result === 'denied' && a.user !== 'dev'));
  assert.ok(!r.activity.some((a) => a.app && !['docs', 'web'].includes(a.app)), JSON.stringify(r.activity));
});

t('viewer: only the granted app', async () => {
  const r = (await get('/overview', people.victor)).body;
  assert.deepStrictEqual(r.apps.map((a) => a.name), ['api']);
  assert.strictEqual(r.role, 'viewer');
});

t('admin dashboard: members, invites, keys, trail, node logs, scan — owner only', async () => {
  const r = await get('/overview/admin', people.olivia);
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.body.members.by_role, { owner: 1, developer: 1, viewer: 1 });
  assert.strictEqual(r.body.members.invites_pending, 1);
  assert.strictEqual(r.body.keys.active_version, 1);
  assert.ok(r.body.trail.denied_24h >= 1);
  assert.strictEqual(typeof r.body.security_scan.score, 'number');
  assert.strictEqual(r.body.apps, 5);
  assert.strictEqual((await get('/overview/admin', people.dev)).status, 403);
  assert.strictEqual((await get('/overview/admin', people.victor)).status, 403);
});

(async () => {
  addUser('olivia', 'owner'); addUser('dev', 'developer'); addUser('victor', 'viewer');
  addApp('api', people.olivia, ['SUCCESS', 'SUCCESS']);
  addApp('web', people.dev, ['SUCCESS', 'FAILED_AT_BUILD']);
  addApp('docs', people.olivia, []);
  addApp('billing', people.olivia, ['SUCCESS']);
  addApp('jail', people.olivia, ['SUCCESS']);
  fs.writeFileSync(path.join(REPOS, 'jail', 'quarantined.txt'), '{}');
  const db = getDb();
  db.prepare('INSERT INTO app_access (repo_name, user_id) VALUES (?, ?)').run('docs', people.dev.id);
  db.prepare('INSERT INTO app_access (repo_name, user_id) VALUES (?, ?)').run('api', people.victor.id);
  const now = new Date().toISOString();
  db.prepare("INSERT INTO autopsies (id, repo_name, detected_at, reason, rollback_status) VALUES ('aut_1', 'billing', ?, 'oom', 'success')").run(now);
  db.prepare("INSERT INTO autopsies (id, repo_name, detected_at, reason, rollback_status, drill) VALUES ('aut_2', 'api', ?, 'exit_code', 'success', 1)").run(now);
  db.prepare("INSERT INTO invites (token_hash, role, expires_at) VALUES ('h', 'viewer', datetime('now', '+1 day'))").run();
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await fetch(`${base}/keys`, { headers: { Authorization: `Bearer ${people.victor.token}` } });
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`  ok  ${name}`); } catch (err) { failed++; console.log(`  FAIL ${name}\n       ${err.stack.split('\n').slice(0, 3).join('\n       ')}`); }
  }
  server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(failed ? `${failed} failed` : `all ${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();
