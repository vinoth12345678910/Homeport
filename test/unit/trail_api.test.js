const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-trail-'));
const REPOS = path.join(TMP, 'repos'); fs.mkdirSync(REPOS);
const DATA = path.join(TMP, 'data'); fs.mkdirSync(DATA);
Object.assign(process.env, {
  REPOS_BASE_PATH: REPOS, DATA_PATH: DATA, SCRIPTS_PATH: path.resolve(__dirname, '../../scripts'),
  GITHUB_WEBHOOK_SECRET: 'x', SENTINEL_API_KEY: 'test-key-aaaaaaaaaaaaaaaa',
  ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  API_RATE_LIMIT_MAX: '100000',
});
delete process.env.AUDIT_CHAIN;

const { getDb } = require('../../src/db');
const appConfigService = require('../../src/services/appConfigService');
const authService = require('../../src/services/authService');
const app = require('../../src/app');
delete process.env.AUDIT_CHAIN;

let base; let server;
const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const people = {};

function call(method, url, { as = null, body, headers = {} } = {}) {
  const h = { ...headers };
  if (as) h.Authorization = `Bearer ${as.token}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  return fetch(base + url, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
}
function addUser(username, role) {
  const info = getDb().prepare("INSERT INTO users (username, email, password_hash, api_key, role) VALUES (?, ?, 'x', ?, ?)")
    .run(username, `${username}@example.test`, authService.generateApiKey(), role);
  const user = { id: Number(info.lastInsertRowid), username, role };
  user.token = authService.generateAccessToken(user);
  people[username] = user;
  return user;
}
const rows = () => getDb().prepare('SELECT * FROM audit_log ORDER BY id').all();
const newRows = async (fn) => { const before = rows().length; await fn(); return rows().slice(before); };
const det = (r) => JSON.parse(r.details || '{}');

t('an allowed change is recorded once, with user, app, result and IP', async () => {
  const added = await newRows(async () => {
    const r = await call('POST', '/apps/shop/env', { as: people.olivia, body: { key: 'PORT', value: '8080' } });
    assert.strictEqual(r.status, 200);
  });
  assert.strictEqual(added.length, 1, JSON.stringify(added));
  const [row] = added;
  assert.strictEqual(row.username, 'olivia');
  assert.strictEqual(row.action, 'POST /apps/:repoName/env');
  assert.strictEqual(row.resource_id, 'shop');
  assert.strictEqual(det(row).result, 'success');
  assert.strictEqual(row.ip_address, '127.0.0.1');
  assert.ok(!JSON.stringify(row).includes('8080'), 'the value is not recorded');
});

t('a refused change is recorded once as denied, with the permission and IP', async () => {
  const added = await newRows(async () => {
    assert.strictEqual((await call('POST', '/apps/shop/env', { as: people.victor, body: { key: 'A', value: 'b' } })).status, 403);
  });
  assert.strictEqual(added.length, 1, JSON.stringify(added));
  const [row] = added;
  assert.strictEqual(row.action, 'access.denied');
  assert.strictEqual(row.username, 'victor');
  assert.strictEqual(row.ip_address, '127.0.0.1');
  const d = det(row);
  assert.strictEqual(d.result, 'denied');
  assert.strictEqual(d.permission, 'app.env.write');
  assert.strictEqual(d.app, 'shop');
});

t('a change with no sign-in is recorded as denied', async () => {
  const added = await newRows(async () => {
    assert.strictEqual((await call('DELETE', '/apps/shop')).status, 401);
  });
  assert.strictEqual(added.length, 1);
  assert.strictEqual(added[0].action, 'DELETE /apps/:repoName');
  assert.strictEqual(det(added[0]).result, 'denied');
  assert.strictEqual(added[0].username, 'system');
});

t('a failed login names the username tried, never the password', async () => {
  const added = await newRows(async () => {
    const r = await call('POST', '/auth/login', { body: { username: 'olivia', password: 'wrong-password-123' } });
    assert.ok(r.status >= 400);
  });
  assert.strictEqual(added.length, 1, JSON.stringify(added));
  assert.strictEqual(added[0].action, 'POST /auth/login');
  assert.strictEqual(added[0].username, 'olivia');
  assert.notStrictEqual(det(added[0]).result, 'success');
  assert.ok(!JSON.stringify(added[0]).includes('wrong-password-123'));
});

t('URL tokens are never stored: the route pattern is recorded instead of the path', async () => {
  const secret = 'abc123secretlinktoken';
  const added = await newRows(async () => { await call('POST', `/rollback-links/${secret}`); });
  assert.strictEqual(added.length, 1);
  assert.strictEqual(added[0].action, 'POST /rollback-links/:token');
  assert.ok(!JSON.stringify(added).includes(secret));
});

t('the session keep-alive (POST /auth/refresh) is not recorded', async () => {
  const added = await newRows(async () => { await call('POST', '/auth/refresh'); });
  assert.strictEqual(added.length, 0);
});

t('behind nginx, the client IP comes from X-Forwarded-For (trust proxy 1)', async () => {
  const added = await newRows(async () => {
    await call('POST', '/apps/shop/env', { as: people.olivia, body: { key: 'B', value: 'c' }, headers: { 'X-Forwarded-For': '203.0.113.7' } });
  });
  assert.strictEqual(added[0].ip_address, '203.0.113.7');
});

t('a route that writes its own audit row: that row gets the IP (it used to be always empty), no duplicate', async () => {
  const added = await newRows(async () => {
    assert.strictEqual((await call('PATCH', '/orgs/me', { as: people.olivia, body: { name: 'Acme' } })).status, 200);
  });
  assert.strictEqual(added.length, 1, JSON.stringify(added));
  assert.strictEqual(added[0].action, 'org.rename');
  assert.strictEqual(added[0].ip_address, '127.0.0.1');
});

t('GET /trail: the owner sees entries newest first, in a fixed shape', async () => {
  const r = await call('GET', '/trail?limit=5', { as: people.olivia });
  assert.strictEqual(r.status, 200);
  const body = await r.json();
  assert.strictEqual(body.entries.length, 5);
  assert.ok(body.total >= 5);
  const e = body.entries[0];
  for (const k of ['id', 'time', 'user', 'action', 'app', 'result', 'ip']) assert.ok(k in e, `missing ${k}`);
  assert.ok(body.entries[0].id > body.entries[1].id, 'newest first');
  assert.ok(body.entries.some((x) => x.result === 'denied'));
});

t('GET /trail: developers and viewers are refused (and that refusal is itself recorded)', async () => {
  assert.strictEqual((await call('GET', '/trail', { as: people.dev })).status, 403);
  const added = await newRows(async () => {
    assert.strictEqual((await call('GET', '/trail', { as: people.victor })).status, 403);
  });
  assert.strictEqual(added.length, 1);
  assert.strictEqual(det(added[0]).permission, 'trail.view');
});

t('filters: result, user, app and action narrow the trail; choices list users and apps', async () => {
  const get = async (q) => (await (await call('GET', `/trail?${q}`, { as: people.olivia })).json());
  const denied = await get('result=denied&limit=500');
  assert.ok(denied.entries.length >= 3 && denied.entries.every((e) => e.result === 'denied'));
  assert.strictEqual(denied.total, denied.entries.length);
  const victor = await get('user=victor');
  assert.ok(victor.entries.length >= 2 && victor.entries.every((e) => e.user === 'victor'));
  const shop = await get('app=shop');
  assert.ok(shop.entries.length >= 3 && shop.entries.every((e) => e.app === 'shop'));
  const env = await get('action=%2Fenv');
  assert.ok(env.entries.length >= 1 && env.entries.every((e) => e.action.includes('/env')));
  const none = await get('action=%25');
  assert.strictEqual(none.total, 0, 'a literal % is matched as text, not as a wildcard');
  const today = new Date().toISOString().slice(0, 10);
  assert.ok((await get(`from=${today}&to=${today}`)).total >= 5);
  assert.strictEqual((await get('from=2999-01-01')).total, 0);
  assert.ok(denied.choices.users.includes('victor') && denied.choices.apps.includes('shop'));
});

t('export: CSV with a header, the same filters, and spreadsheet formulas neutralised', async () => {
  await call('POST', '/auth/login', { body: { username: '=HYPERLINK("http://x")', password: 'x' } });
  const r = await call('GET', '/trail/export?format=csv&result=denied', { as: people.olivia });
  assert.strictEqual(r.status, 200);
  assert.match(r.headers.get('content-disposition'), /attachment; filename="sentinel-trail-\d{4}-\d{2}-\d{2}\.csv"/);
  const text = await r.text();
  const lines = text.trim().split('\r\n');
  assert.strictEqual(lines[0], 'time_utc,user,action,app,result,ip,user_agent,details');
  assert.ok(lines.slice(1).every((l) => l.includes('"denied"')));
  assert.ok(text.includes(`"'=HYPERLINK(""http://x"")"`), 'formula is prefixed with a quote');
  const json = await (await call('GET', '/trail/export?format=json&user=victor', { as: people.olivia })).json();
  assert.ok(Array.isArray(json) && json.length >= 1 && json.every((e) => e.user === 'victor'));
  assert.ok(rows().some((x) => x.action === 'trail.export'), 'the export itself is recorded');
});

t('export: refused for developers and viewers', async () => {
  assert.strictEqual((await call('GET', '/trail/export', { as: people.dev })).status, 403);
  assert.strictEqual((await call('GET', '/trail/export', { as: people.victor })).status, 403);
});

(async () => {
  addUser('olivia', 'owner');
  addUser('dev', 'developer');
  addUser('victor', 'viewer');
  appConfigService.createAppConfig('shop', 'https://github.com/x/shop', people.olivia.id);
  fs.mkdirSync(path.join(REPOS, 'shop', 'deployments'), { recursive: true });
  getDb().prepare('INSERT INTO app_access (repo_name, user_id) VALUES (?, ?)').run('shop', people.victor.id);

  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;

  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`  ok  ${name}`); } catch (err) { failed++; console.log(`  FAIL ${name}\n       ${err.stack.split('\n').slice(0, 3).join('\n       ')}`); }
  }
  server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(failed ? `${failed} failed` : `all ${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();
