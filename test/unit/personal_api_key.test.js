const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'hp-key-'));
for (const d of ['repos', 'data']) fs.mkdirSync(path.join(TMP, d));
Object.assign(process.env, {
  REPOS_BASE_PATH: path.join(TMP, 'repos'), DATA_PATH: path.join(TMP, 'data'), SCRIPTS_PATH: path.resolve(__dirname, '../../scripts'),
  GITHUB_WEBHOOK_SECRET: 'x', HOMEPORT_API_KEY: 'test-key-aaaaaaaaaaaaaaaa', API_RATE_LIMIT_MAX: '100000', ROUTING_MODE: 'none', LOGIN_RATE_LIMIT_MAX: '1000',
});
const { getDb } = require('../../src/db');
const app = require('../../src/app');

let base; const tests = []; const t = (name, fn) => tests.push([name, fn]);
const PASSWORD = 'purple-tractor-81';
const SERVER_KEY = process.env.HOMEPORT_API_KEY;
async function call(method, url, { as, key, body, confirm } = {}) {
  const headers = {};
  if (as) headers.Authorization = `Bearer ${as}`;
  if (key) headers['x-api-key'] = key;
  if (confirm) headers['x-confirm'] = confirm;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const signIn = async (password = PASSWORD) => (await call('POST', '/auth/login', { body: { username: 'olivia', password } })).body.accessToken;
const token = async (as, password = PASSWORD) => (await call('POST', '/auth/confirm', { as, body: { password } })).body.token;
const newKey = async (as, password) => (await call('POST', '/auth/api-key', { as, confirm: await token(as, password) })).body.api_key;
const stored = () => getDb().prepare('SELECT api_key k, api_key_created_at at FROM users WHERE id = 1').get();
const works = async (key) => (await call('GET', '/apps', { key })).status === 200;

t('nobody gets a key without asking for one', async () => {
  const r = await call('POST', '/auth/register', { body: { username: 'olivia', email: 'o@example.test', password: PASSWORD, setup_code: require('../../src/services/setupCode').current() } });
  assert.strictEqual(r.status, 201);
  assert.ok(!('apiKey' in r.body)); assert.strictEqual(stored().k, null);
  assert.deepStrictEqual((await call('GET', '/users/me', { as: r.body.accessToken })).body.personal_key, { active: false, created_at: null });
});

t('making a key asks to confirm every time; it is shown once and works', async () => {
  const as = await signIn();
  assert.strictEqual((await call('POST', '/auth/api-key', { as })).status, 428);
  const confirm = await token(as);
  const made = await call('POST', '/auth/api-key', { as, confirm });
  assert.strictEqual(made.status, 201); assert.match(made.body.api_key, /^[0-9a-f]{64}$/);
  assert.strictEqual((await call('POST', '/auth/api-key', { as, confirm })).status, 428, 'a confirmation makes one key');
  assert.ok(await works(made.body.api_key));
  const me = (await call('GET', '/users/me', { as })).body;
  assert.strictEqual(me.personal_key.active, true); assert.ok(me.personal_key.created_at); assert.ok(!JSON.stringify(me).includes(made.body.api_key) && !JSON.stringify(me).includes(stored().k));
});

t('what is stored in the database is not a key', async () => {
  await newKey(await signIn());
  assert.strictEqual((await call('GET', '/apps', { key: stored().k })).status, 401);
});

t('a new key replaces the old one, and it can be deleted', async () => {
  const as = await signIn();
  const first = await newKey(as); const second = await newKey(as);
  assert.deepStrictEqual([await works(first), await works(second)], [false, true]);
  assert.strictEqual((await call('DELETE', '/auth/api-key', { as })).status, 200);
  assert.strictEqual(await works(second), false); assert.deepStrictEqual(stored(), { k: null, at: null });
  assert.strictEqual((await call('DELETE', '/auth/api-key', { as })).status, 404);
});

t('changing the password ends the key and says so', async () => {
  const as = await signIn(); const key = await newKey(as);
  const change = (current, wanted, who) => call('POST', '/auth/password', { as: who, body: { current_password: current, new_password: wanted } });
  assert.strictEqual((await change('wrong-one-1', 'green-tractor-82', as)).status, 400); assert.ok(await works(key), 'not by a failed try');
  const r = await change(PASSWORD, 'green-tractor-82', as);
  assert.deepStrictEqual([r.status, r.body.api_key_deleted], [200, true]); assert.strictEqual(await works(key), false);
  const back = await change('green-tractor-82', PASSWORD, r.body.accessToken); assert.strictEqual(back.body.api_key_deleted, false);
});

t('a personal key can do daily work, but nothing that has to be confirmed; the server key can', async () => {
  const key = await newKey(await signIn());
  getDb().prepare("INSERT INTO app_configs (repo_name, user_id) VALUES ('shop', 1)").run();
  assert.strictEqual((await call('POST', '/apps/shop/env', { key, body: { key: 'A', value: '1' } })).status, 200);
  const refused = [['POST', '/invites', { role: 'owner' }], ['POST', '/invites', { role: 'viewer' }], ['DELETE', '/apps/shop'], ['GET', '/apps/shop/env/export'], ['PATCH', '/members/1', { role: 'owner' }],
    ['DELETE', '/members/1/2fa'], ['POST', '/keys/rotate', { confirm: true }], ['PUT', '/settings/domain', {}], ['POST', '/auth/api-key'], ['POST', '/central/connect']];
  for (const [m, u, body] of refused) { const r = await call(m, u, { key, body }); assert.deepStrictEqual([r.status, r.body.code], [403, 'api_key_refused'], `${m} ${u}`); }
  assert.strictEqual((await call('POST', '/auth/confirm', { key, body: { password: PASSWORD } })).status, 400);
  assert.strictEqual((await call('POST', '/invites', { key: SERVER_KEY, body: { role: 'viewer' } })).status, 201);
  assert.strictEqual((await call('POST', '/auth/api-key', { key: SERVER_KEY })).status, 400, 'the server key is nobody\'s');
});

t('making and deleting a key is in the activity log, without the key', async () => {
  const rows = getDb().prepare("SELECT action, details FROM audit_log WHERE action LIKE 'auth.api_key%'").all();
  assert.ok(rows.some((r) => r.action === 'auth.api_key_create') && rows.some((r) => r.action === 'auth.api_key_delete'));
  assert.ok(!rows.some((r) => /[0-9a-f]{64}/.test(r.details || '')));
});

(async () => {
  const server = app.listen(0, '127.0.0.1'); await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  let failed = 0;
  for (const [name, fn] of tests) { try { await fn(); console.log(`ok   ${name}`); } catch (err) { failed += 1; console.log(`FAIL ${name}\n     ${err.message.split('\n').slice(0, 5).join('\n     ')}`); } }
  console.log(failed ? `${failed} failed` : 'all personal_api_key tests passed');
  process.exit(failed ? 1 : 0);
})();
