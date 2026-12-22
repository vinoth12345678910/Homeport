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
  assert.strictEqual((await call('POST', '/auth/confirm', { key: SERVER_KEY, body: { password: PASSWORD } })).status, 400);
  assert.strictEqual((await call('POST', '/invites', { key: SERVER_KEY, body: { role: 'viewer' } })).status, 201);
  assert.strictEqual((await call('POST', '/auth/api-key', { key: SERVER_KEY })).status, 400, 'the server key is nobody\'s');
});

t('a key, even with the password, cannot touch how its owner signs in or what is connected', async () => {
  const key = await newKey(await signIn());
  const routes = [['POST', '/auth/password', { current_password: PASSWORD, new_password: 'green-tractor-82' }], ['POST', '/auth/confirm', { password: PASSWORD }],
    ['POST', '/auth/2fa/setup', { password: PASSWORD }], ['POST', '/auth/2fa/enable', { code: '123456' }], ['POST', '/auth/2fa/disable', { password: PASSWORD, code: '1' }],
    ['GET', '/auth/cli/ABCD-EFGH'], ['POST', '/auth/cli/ABCD-EFGH', { allow: true }], ['POST', '/github/device/start'], ['POST', '/github/device/poll', { session: 'x' }], ['POST', '/auth/github/disconnect'], ['DELETE', '/central/connect']];
  for (const [m, u, body] of routes) { const r = await call(m, u, { key, body }); assert.deepStrictEqual([r.status, r.body.code], [403, 'api_key_refused'], `${m} ${u}`); }
  assert.ok(await signIn(), 'the password is unchanged'); assert.ok(await works(key));
});

t('turning on phone codes deletes the key: it was made without them', async () => {
  const as = await signIn(); const key = await newKey(as);
  const { secret } = (await call('POST', '/auth/2fa/setup', { as, body: { password: PASSWORD } })).body;
  const twoFactor = require('../../src/services/twoFactorService');
  const on = await call('POST', '/auth/2fa/enable', { as, body: { code: twoFactor.codeAt(secret, twoFactor.currentStep()) } });
  assert.deepStrictEqual([on.status, on.body.api_key_deleted], [200, true]); assert.strictEqual(await works(key), false);
  twoFactor.disable(1);
});

t('an open log stream ends when the key, the session or the access behind it ends', async () => {
  process.env.STREAM_CHECK_MS = '100';
  getDb().prepare("INSERT OR IGNORE INTO app_configs (repo_name, user_id) VALUES ('stream', 1)").run();
  getDb().prepare("INSERT INTO deployments (deployment_id, repo_name, state) VALUES ('deploy-stream-1', 'stream', 'SUCCESS')").run();
  const open = async (headers) => {
    const r = await fetch(`${base}/deployments/deploy-stream-1/logs/stream`, { headers }); assert.strictEqual(r.status, 200);
    const reader = r.body.getReader(); let ended = false;
    (async () => { try { while (!(await reader.read()).done); } catch { /* closed */ } ended = true; })();
    await new Promise((ok) => setTimeout(ok, 350)); assert.strictEqual(ended, false, 'stays open while allowed');
    return async () => { for (let i = 0; i < 20 && !ended; i += 1) await new Promise((ok) => setTimeout(ok, 50)); return ended; };
  };
  const as = await signIn();
  const byKey = await open({ 'x-api-key': await newKey(as) }); await call('DELETE', '/auth/api-key', { as });
  assert.strictEqual(await byKey(), true, 'key deleted');
  const bySession = await open({ Authorization: `Bearer ${await signIn()}` }); require('../../src/services/authService').endAllSessions(1);
  assert.strictEqual(await bySession(), true, 'session ended');
  await new Promise((ok) => setTimeout(ok, 1100));
  const byAccess = await open({ Authorization: `Bearer ${await signIn()}` }); getDb().prepare("DELETE FROM app_configs WHERE repo_name = 'stream'").run();
  assert.strictEqual(await byAccess(), true, 'app gone');
});

t('a reader that stalls while its key is deleted cannot crash the server; the server key may read an app without settings', async () => {
  const crashes = []; const note = (e) => crashes.push(e.message); process.on('uncaughtException', note);
  const logs = path.join(TMP, 'repos', 'stall', 'logs'); fs.mkdirSync(logs, { recursive: true }); const file = path.join(logs, 'homeport.log'); fs.writeFileSync(file, '');
  getDb().prepare("INSERT INTO app_configs (repo_name, user_id) VALUES ('stall', 1)").run();
  for (const [id, app] of [['deploy-stall-1', 'stall'], ['deploy-bare-1', 'bare']]) getDb().prepare("INSERT INTO deployments (deployment_id, repo_name, state) VALUES (?, ?, 'SUCCESS')").run(id, app);
  const as = await signIn(); const key = await newKey(as);
  const { port } = new URL(base); const socket = require('net').connect(Number(port), '127.0.0.1');
  await new Promise((ok) => socket.once('connect', ok));
  socket.write(`GET /deployments/deploy-stall-1/logs/stream HTTP/1.1\r\nHost: 127.0.0.1\r\nx-api-key: ${key}\r\n\r\n`);
  await new Promise((ok) => socket.once('data', ok)); socket.pause();
  const line = `deploy-stall-1 ${'x'.repeat(1000)}\n`; const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
  fs.appendFileSync(file, line.repeat(12000)); await pause(2300);
  await call('DELETE', '/auth/api-key', { as }); await pause(400);
  for (let i = 0; i < 3; i += 1) { fs.appendFileSync(file, line); await pause(800); }
  socket.destroy(); process.off('uncaughtException', note);
  assert.deepStrictEqual(crashes, []);
  const bare = await fetch(`${base}/deployments/deploy-bare-1/logs/stream`, { headers: { 'x-api-key': SERVER_KEY } }); const reader = bare.body.getReader(); await reader.read();
  assert.strictEqual(await Promise.race([reader.read().then((r) => (r.done ? 'ended' : 'line')), pause(500).then(() => 'open')]), 'open'); reader.cancel().catch(() => {});
});

t('signing out forgets the confirmation', async () => {
  const login = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'olivia', password: PASSWORD }) });
  const cookie = login.headers.getSetCookie().find((c) => c.includes('efreshToken=')).split(';')[0]; const as = (await login.json()).accessToken;
  const confirm = await token(as);
  await fetch(`${base}/auth/logout`, { method: 'POST', headers: { Cookie: cookie } });
  assert.strictEqual((await call('POST', '/auth/api-key', { as, confirm })).status, 428);
  assert.strictEqual((await call('POST', '/invites', { as, body: { role: 'viewer' } })).status, 428);
});

t('two password changes at once: only one is accepted', async () => {
  const as = await signIn();
  const change = (wanted) => call('POST', '/auth/password', { as, body: { current_password: PASSWORD, new_password: wanted } });
  const both = await Promise.all([change('green-tractor-82'), change('yellow-tractor-83')]);
  assert.deepStrictEqual(both.map((r) => r.status).sort(), [200, 400]);
  const winner = both[0].status === 200 ? 'green-tractor-82' : 'yellow-tractor-83';
  assert.ok(await signIn(winner));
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
