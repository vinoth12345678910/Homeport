const assert = require('assert');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'hp-hard-'));
const BIN = path.join(TMP, 'bin'); const DOCKER_LOG = path.join(TMP, 'docker.log');
for (const d of ['repos', 'data', 'bin']) fs.mkdirSync(path.join(TMP, d));
fs.writeFileSync(path.join(BIN, 'docker'), `#!/bin/bash
echo "$*" >> "${DOCKER_LOG}"
case "$1" in
  container) echo "true|x";;
  ps) printf 'shop-pv-one\\nshopping-pv-two\\n';;
  images) printf 'shop:deploy-shop-1\\nshopping:deploy-shopping-1\\npostgres:16\\npostgres:deploy-postgres-1\\n';;
esac
`, { mode: 0o755 });
Object.assign(process.env, {
  PATH: `${BIN}:${process.env.PATH}`,
  REPOS_BASE_PATH: path.join(TMP, 'repos'), DATA_PATH: path.join(TMP, 'data'), SCRIPTS_PATH: path.join(ROOT, 'scripts'),
  GITHUB_WEBHOOK_SECRET: 'x', HOMEPORT_API_KEY: 'test-key-aaaaaaaaaaaaaaaa', API_RATE_LIMIT_MAX: '100000', ROUTING_MODE: 'none',
});
const { getDb } = require('../../src/db');
const app = require('../../src/app');
const encryption = require('../../src/services/encryption');
const twoFactor = require('../../src/services/twoFactorService');

let base; const tests = []; const t = (name, fn) => tests.push([name, fn]);
const PASSWORD = 'purple-tractor-81';
const KEY = { 'x-api-key': process.env.HOMEPORT_API_KEY };
const SETUP_FILE = path.join(TMP, 'data', 'setup-code');

async function call(method, url, { as, body, headers = {}, ip = '192.0.2.10' } = {}) {
  const h = { 'X-Forwarded-For': ip, ...headers };
  if (as) h.Authorization = `Bearer ${as}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const r = await fetch(base + url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const cookie = r.headers.getSetCookie().find((c) => c.startsWith('refreshToken='));
  return { status: r.status, body: await r.json().catch(() => null), cookie: cookie && cookie.split(';')[0] };
}
const person = (username, extra) => ({ username, email: `${username}@example.test`, password: PASSWORD, ...extra });
const signIn = async (username, extra = {}) => (await call('POST', '/auth/login', { body: { username, password: PASSWORD, ...extra } })).body.accessToken;
const addApp = (name) => getDb().prepare('INSERT INTO app_configs (repo_name, user_id) VALUES (?, 1)').run(name);
const idOf = (name) => getDb().prepare('SELECT id FROM users WHERE username = ?').get(name).id;
const freshCode = (name) => {
  getDb().prepare('UPDATE users SET totp_last_step = 0 WHERE id = ?').run(idOf(name));
  const secret = getDb().prepare('SELECT totp_secret_encrypted s FROM users WHERE id = ?').get(idOf(name)).s;
  return twoFactor.codeAt(encryption.decrypt(secret), twoFactor.currentStep());
};

t('F2: the first account needs the setup code from the server, which works once', async () => {
  require('../../src/services/setupCode').current(); // server.js does this when it starts
  const status = await call('GET', '/auth/signup-status');
  assert.strictEqual(status.body.first_user, true);
  assert.ok(!JSON.stringify(status.body).includes(fs.readFileSync(SETUP_FILE, 'utf8').trim()), 'the code is never sent out');
  assert.strictEqual(fs.statSync(SETUP_FILE).mode & 0o777, 0o600);
  const code = fs.readFileSync(SETUP_FILE, 'utf8').trim();
  assert.match(code, /^[A-Z2-7]{4}(-[A-Z2-7]{4}){2}$/);
  for (const wrong of [undefined, '', 'AAAA-AAAA-AAAA', { a: 1 }, [code]]) {
    assert.strictEqual((await call('POST', '/auth/register', { body: person('mallory', { setup_code: wrong }) })).status, 403, String(wrong));
  }
  const both = await Promise.all(['olivia', 'mallory'].map((n) => call('POST', '/auth/register', { body: person(n, { setup_code: ` ${code.toLowerCase()} ` }) })));
  assert.deepStrictEqual(both.map((r) => r.status).sort(), [201, 403], 'two at once: one owner');
  getDb().prepare("UPDATE users SET username = 'olivia', email = 'olivia@example.test' WHERE id = 1").run();
  assert.ok(!fs.existsSync(SETUP_FILE));
  assert.strictEqual((await call('POST', '/auth/register', { body: person('late', { setup_code: code }) })).status, 403);
});

t('F3: guesses sent at the same moment cannot pass the account limit', async () => {
  process.env.ACCOUNT_FAILED_LOGIN_MAX = '5';
  const guesses = await Promise.all(Array.from({ length: 40 }, (_, i) => call('POST', '/auth/login', { ip: `198.51.100.${i + 1}`, body: { username: 'olivia', password: `wrong-guess-${i}` } })));
  assert.deepStrictEqual([401, 429].map((s) => guesses.filter((g) => g.status === s).length), [5, 35]);
  assert.strictEqual((await call('POST', '/auth/login', { body: { username: 'olivia', password: PASSWORD } })).status, 200, 'an address used before still gets in');
  process.env.ACCOUNT_FAILED_LOGIN_MAX = '1000';
});

t('F3: right passwords do not use up the tries', async () => {
  process.env.ACCOUNT_FAILED_LOGIN_MAX = '8';
  const before = require('../../src/services/passwordService');
  for (let i = 0; i < 12; i += 1) assert.strictEqual((await call('POST', '/auth/login', { ip: '192.0.2.10', body: { username: 'olivia', password: PASSWORD } })).status, 200);
  process.env.ACCOUNT_FAILED_LOGIN_MAX = '6';
  assert.strictEqual(before.tooManyFailures(1, '203.0.113.99'), false, 'only the 5 wrong ones count');
  process.env.ACCOUNT_FAILED_LOGIN_MAX = '1000';
});

t('F4: a dangerous action asks for the password, then not again for two hours in that session only', async () => {
  const s1 = await signIn('olivia'); const s2 = await signIn('olivia');
  addApp('one'); addApp('two');
  const asked = await call('DELETE', '/apps/one', { as: s1 });
  assert.deepStrictEqual([asked.status, asked.body.code, asked.body.method], [428, 'confirm_required', 'password']);
  assert.ok(getDb().prepare("SELECT 1 FROM app_configs WHERE repo_name = 'one'").get(), 'nothing was deleted');
  assert.strictEqual((await call('POST', '/auth/confirm', { as: s1, body: { password: 'nope' } })).status, 400);
  assert.strictEqual((await call('DELETE', '/apps/one', { as: s1 })).status, 428);
  assert.strictEqual((await call('POST', '/auth/confirm', { as: s1, body: { password: PASSWORD } })).status, 200);
  assert.strictEqual((await call('DELETE', '/apps/one', { as: s1 })).status, 200);
  assert.strictEqual((await call('DELETE', '/apps/two', { as: s2 })).status, 428, 'another session has to confirm for itself');
  const now = Date.now; Date.now = () => now() + 2 * 3600 * 1000 + 1000;
  try { assert.strictEqual(require('../../src/services/confirmService').missing({ user: { session: require('jsonwebtoken').decode(s1).sid }, headers: {} }, 'session'), true); } finally { Date.now = now; }
});

t('F4: every dangerous route asks, reading does not, and API keys are never asked', async () => {
  const as = await signIn('olivia');
  const asks = [['DELETE', '/apps/two'], ['GET', '/apps/two/env/export'], ['POST', '/invites', { role: 'viewer' }], ['PATCH', '/members/1', { role: 'owner' }],
    ['PATCH', '/users/1', { role: 'owner' }], ['DELETE', '/members/99'], ['DELETE', '/members/99/2fa'], ['POST', '/keys/rotate', { confirm: true }],
    ['PUT', '/settings/domain', {}], ['PUT', '/settings/github', {}], ['POST', '/settings/cloudflare', {}], ['DELETE', '/settings/cloudflare'], ['POST', '/central/connect'], ['POST', '/central/link/start', {}], ['DELETE', '/central']];
  for (const [m, u, body] of asks) assert.strictEqual((await call(m, u, { as, body })).status, 428, `${m} ${u}`);
  for (const u of ['/apps', '/apps/two', '/apps/two/env', '/members', '/keys', '/settings/domain']) assert.strictEqual((await call('GET', u, { as })).status, 200, u);
  assert.strictEqual((await call('POST', '/invites', { headers: KEY, body: { role: 'viewer' } })).status, 201);
});

t('F4: the confirmation survives a token refresh, and a role refusal comes before the question', async () => {
  const login = await call('POST', '/auth/login', { body: { username: 'olivia', password: PASSWORD } });
  await call('POST', '/auth/confirm', { as: login.body.accessToken, body: { password: PASSWORD } });
  const next = await call('POST', '/auth/refresh', { headers: { Cookie: login.cookie } });
  assert.strictEqual((await call('POST', '/invites', { as: next.body.accessToken, body: { role: 'viewer' } })).status, 201);
  const invite = await call('POST', '/invites', { as: next.body.accessToken, body: { role: 'developer' } });
  await call('POST', '/auth/register', { body: person('dan', { invite: invite.body.token }) });
  assert.strictEqual((await call('POST', '/invites', { as: await signIn('dan'), body: { role: 'viewer' } })).status, 403);
});

t('F5: making an owner or resetting phone codes needs a fresh confirmation every time', async () => {
  const as = await signIn('olivia');
  const confirm = async () => (await call('POST', '/auth/confirm', { as, body: { password: PASSWORD } })).body.token;
  const token = await confirm();
  assert.strictEqual((await call('POST', '/invites', { as, body: { role: 'viewer' } })).status, 201);
  for (const role of ['owner', 'OWNER', 'admin']) assert.strictEqual((await call('POST', '/invites', { as, body: { role } })).status, 428, JSON.stringify(role));
  assert.strictEqual((await call('PATCH', `/members/${idOf('dan')}`, { as, body: { role: 'owner' } })).status, 428);
  assert.strictEqual((await call('PATCH', `/users/${idOf('dan')}`, { as, body: { role: 'admin' } })).status, 428);
  assert.strictEqual((await call('DELETE', `/members/${idOf('dan')}/2fa`, { as })).status, 428);
  const headers = { 'x-confirm': token };
  assert.strictEqual((await call('POST', '/invites', { as: await signIn('olivia'), headers, body: { role: 'owner' } })).status, 428, 'not for another session');
  assert.strictEqual((await call('POST', '/invites', { as, headers, body: { role: 'owner' } })).status, 201);
  assert.strictEqual((await call('POST', '/invites', { as, headers, body: { role: 'owner' } })).status, 428, 'a token works once');
});

t('F4: with phone codes on, only a code confirms', async () => {
  let as = await signIn('olivia');
  await call('POST', '/auth/2fa/setup', { as, body: { password: PASSWORD } });
  as = (await call('POST', '/auth/2fa/enable', { as, body: { code: freshCode('olivia') } })).body.accessToken;
  assert.strictEqual((await call('DELETE', '/apps/two', { as })).body.method, 'code');
  assert.strictEqual((await call('POST', '/auth/confirm', { as, body: { password: PASSWORD } })).status, 403);
  assert.strictEqual((await call('POST', '/auth/confirm', { as, body: { code: freshCode('olivia') } })).status, 200);
  assert.strictEqual((await call('DELETE', '/apps/two', { as })).status, 200);
});

t('F10: a token in the address is refused, in the header it works', async () => {
  addApp('logs');
  const as = (await call('POST', '/auth/login', { body: { username: 'dan', password: PASSWORD } })).body.accessToken;
  getDb().prepare('UPDATE app_configs SET user_id = ? WHERE repo_name = ?').run(idOf('dan'), 'logs');
  assert.strictEqual((await call('GET', `/apps/logs/logs/stream?token=${as}`)).status, 401);
  const stop = new AbortController();
  const r = await fetch(`${base}/apps/logs/logs/stream`, { headers: { Authorization: `Bearer ${as}` }, signal: stop.signal });
  assert.strictEqual(r.status, 200); stop.abort();
});

t('F11: a failed delete does not tell the client why', async () => {
  addApp('boom');
  const svc = require('../../src/services/appConfigService'); const real = svc.deleteAppConfigFile;
  svc.deleteAppConfigFile = () => { throw new Error('SQLITE /secret/path'); };
  const quiet = console.error; console.error = () => {};
  const r = await call('DELETE', '/apps/boom', { headers: KEY });
  svc.deleteAppConfigFile = real; console.error = quiet;
  assert.strictEqual(r.status, 500); assert.ok(!JSON.stringify(r.body).includes('secret'));
});

t('F12: only addresses of this server or from ALLOWED_HOSTS are accepted as Host', async () => {
  const hostCheck = require('../../src/middleware/hostValidation');
  const status = (host) => { let code = 200; hostCheck({ headers: { host } }, { status: (c) => { code = c; return { json() {} }; } }, () => {}); return code; };
  for (const ok of ['127.0.0.1:3000', 'localhost:3000', '[::1]:3000']) assert.strictEqual(status(ok), 200, ok);
  const mine = Object.values(os.networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal);
  if (mine) assert.strictEqual(status(`${mine.address}:3000`), 200);
  for (const bad of ['203.0.113.7:3000', '[2001:db8::1]:3000', 'evil.example']) assert.strictEqual(status(bad), 400, bad);
  process.env.ALLOWED_HOSTS = '203.0.113.7, 2001:db8::1';
  assert.deepStrictEqual([status('203.0.113.7:3000'), status('[2001:db8::1]:3000')], [200, 200]);
  delete process.env.ALLOWED_HOSTS;
});

t('F13: deleting an app passes names to docker as arguments, only its own, and a name cannot start with a dash', async () => {
  addApp('shop'); fs.writeFileSync(DOCKER_LOG, '');
  assert.strictEqual((await call('DELETE', '/apps/shop', { headers: KEY })).status, 200);
  const lines = fs.readFileSync(DOCKER_LOG, 'utf8').split('\n');
  for (const want of ['rm -f shop', 'rm -f shop-pv-one', 'rmi shop:deploy-shop-1']) assert.ok(lines.includes(want), want);
  assert.ok(!lines.some((l) => /^(rm|rmi) .*shopping/.test(l)));
  const { validateRepoName } = require('../../src/middleware/validateInput');
  assert.deepStrictEqual(['-f', '--help', 'a-b', '_x'].map(validateRepoName), [false, false, true, true]);
  assert.ok(!/execSync/.test(fs.readFileSync(path.join(ROOT, 'src/routes/env.js'), 'utf8')));
});

t('F14: the server key has its own name in the activity log, which nobody can register, and it can be replaced', async () => {
  await call('POST', '/invites', { headers: KEY, body: { role: 'viewer' } });
  assert.strictEqual(getDb().prepare("SELECT username FROM audit_log WHERE action = 'invite.create' ORDER BY id DESC").get().username, 'server-key');
  const { token } = (await call('POST', '/invites', { headers: KEY, body: { role: 'viewer' } })).body;
  for (const name of ['server-key', 'Server-Key', 'system']) assert.strictEqual((await call('POST', '/auth/register', { body: person(name, { invite: token }) })).status, 400, name);
  const dir = fs.mkdtempSync(path.join(TMP, 'rot-')); const file = path.join(dir, 'secrets.json');
  fs.writeFileSync(file, JSON.stringify({ HOMEPORT_API_KEY: 'a'.repeat(64), JWT_ACCESS_SECRET: 'b'.repeat(64) }));
  const env = { PATH: process.env.PATH, DATA_PATH: dir };
  const run = (extra) => execFileSync(process.execPath, [path.join(ROOT, 'scripts/rotate-api-key.js')], { cwd: dir, env: { ...env, ...extra }, encoding: 'utf8', stdio: 'pipe' });
  const out = run();
  const after = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.match(after.HOMEPORT_API_KEY, /^(?!a{64})[0-9a-f]{64}$/); assert.strictEqual(after.JWT_ACCESS_SECRET, 'b'.repeat(64));
  assert.ok(!out.includes(after.HOMEPORT_API_KEY));
  assert.throws(() => run({ HOMEPORT_API_KEY: 'from-env' }));
});

t('QA2: a sign-in allowed before a password change opens nothing afterwards', async () => {
  const start = async () => (await call('POST', '/auth/cli/start', { body: { device: 'x' } })).body;
  const poll = async (c) => (await call('POST', '/auth/cli/poll', { body: { device_code: c.device_code } })).body;
  const as = await signIn('dan'); const [before, after] = [await start(), await start()];
  assert.strictEqual((await call('POST', `/auth/cli/${before.user_code}`, { as, body: { allow: true } })).status, 200);
  const changed = await call('POST', '/auth/password', { as, body: { current_password: PASSWORD, new_password: 'green-tractor-82' } });
  assert.strictEqual((await poll(before)).state, 'denied');
  await new Promise((ok) => setTimeout(ok, 1100));
  await call('POST', `/auth/cli/${after.user_code}`, { as: changed.body.accessToken, body: { allow: true } });
  assert.strictEqual((await poll(after)).state, 'allowed');
});

t('QA3: signing in a terminal does not make its address a known one', async () => {
  const passwordService = require('../../src/services/passwordService');
  process.env.ACCOUNT_FAILED_LOGIN_MAX = '1';
  passwordService.beginAttempt(idOf('dan'), '203.0.113.5');
  assert.strictEqual(passwordService.tooManyFailures(idOf('dan'), '203.0.113.5'), true);
  const as = (await call('POST', '/auth/login', { body: { username: 'dan', password: 'green-tractor-82' } })).body.accessToken;
  const c = (await call('POST', '/auth/cli/start', { body: {}, ip: '203.0.113.5' })).body;
  await call('POST', `/auth/cli/${c.user_code}`, { as, body: { allow: true } });
  assert.strictEqual((await call('POST', '/auth/cli/poll', { body: { device_code: c.device_code }, ip: '203.0.113.5' })).body.state, 'allowed');
  assert.strictEqual(passwordService.tooManyFailures(idOf('dan'), '203.0.113.5'), true);
  for (let i = 0; i < 10050; i += 1) passwordService.beginAttempt(`name:made-up-${i}`, '203.0.113.5');
  assert.strictEqual(passwordService.tooManyFailures(idOf('dan'), '203.0.113.5'), true, 'QA17: made-up names do not wipe it');
  process.env.ACCOUNT_FAILED_LOGIN_MAX = '1000';
});

t('QA4, QA9: deleting an app keeps other images of that name, removes its helpers, and works when its folder cannot be removed', async () => {
  addApp('postgres'); fs.writeFileSync(DOCKER_LOG, '');
  const real = fs.rmSync; const quiet = console.error; console.error = () => {};
  fs.rmSync = (p, o) => { if (String(p).endsWith('/repos/postgres')) throw new Error('EACCES'); return real(p, o); };
  fs.mkdirSync(path.join(TMP, 'repos', 'postgres'), { recursive: true });
  const r = await call('DELETE', '/apps/postgres', { headers: KEY });
  fs.rmSync = real; console.error = quiet;
  assert.strictEqual(r.status, 200);
  const lines = fs.readFileSync(DOCKER_LOG, 'utf8').split('\n');
  assert.ok(lines.includes('rmi postgres:deploy-postgres-1') && !lines.some((l) => l.includes('postgres:16')), lines.join('\n'));
  for (const name of ['postgres', 'postgres-canary', 'postgres-candidate']) assert.ok(lines.includes(`rm -f ${name}`), name);
});

t('QA5: the address in PUBLIC_URL is accepted as Host', async () => {
  process.env.PUBLIC_URL = 'http://203.0.113.9:3000';
  assert.ok(require('../../src/middleware/hostValidation').allowedNames().has('203.0.113.9'));
  process.env.PUBLIC_URL = 'not a url'; require('../../src/middleware/hostValidation').allowedNames();
  delete process.env.PUBLIC_URL;
});

t('QA6, QA14: linking a central service asks too, and odd types are a 400', async () => {
  const code = freshCode('olivia');
  const as = (await call('POST', '/auth/login', { body: { username: 'olivia', password: PASSWORD, code } })).body.accessToken;
  for (const [m, u] of [['POST', '/central/link/start'], ['DELETE', '/central']]) assert.strictEqual((await call(m, u, { as, body: {} })).status, 428, u);
  const odd = { role: { toString: 'x' } };
  addApp('odd');
  for (const [m, u, body] of [['POST', '/invites', odd], ['PATCH', `/members/${idOf('dan')}`, odd], ['PATCH', `/users/${idOf('dan')}`, odd], ['POST', '/invites', { role: ['owner'] }], ['POST', '/apps/odd/config', { container_port: [80] }], ['POST', '/apps/odd/config', { host_port: [80] }], ['POST', '/apps/odd/config', { container_port: true }], ['POST', '/apps/odd/config', { host_port: true }], ['POST', '/apps/odd/config', { project_id: { a: 1 } }]]) {
    assert.strictEqual((await call(m, u, { headers: KEY, body })).status, 400, `${u} ${JSON.stringify(body)}`);
  }
  assert.ok((await call('GET', '/audit-log?user_id[a]=x', { headers: KEY })).status < 500);
});

t('QA11: a value over several lines never shows up as a variable name', async () => {
  const { templateKeys } = require('../../src/services/githubService');
  assert.deepStrictEqual(templateKeys('A=1\nKEY="-----BEGIN\nc2VjcmV0cGFydA==\nB=2\n-----END"\nexport C=\'x\'\nD="ok" # n\n'), ['A', 'KEY', 'C', 'D']);
  assert.deepStrictEqual(templateKeys("M='tis\nB=2"), ['M', 'B']);
});

t('F1: the server listens on this machine only, unless HOMEPORT_HOST says otherwise', async () => {
  const mine = Object.values(os.networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal);
  const reach = (host, port) => new Promise((ok) => { const s = net.connect({ host, port, timeout: 1500 }, () => { s.destroy(); ok(true); }); s.on('error', () => ok(false)); s.on('timeout', () => { s.destroy(); ok(false); }); });
  for (const [HOST, open] of [[undefined, false], ['0.0.0.0', true]]) {
    const dir = fs.mkdtempSync(path.join(TMP, 'srv-')); fs.mkdirSync(path.join(dir, 'repos'));
    const port = 20000 + Math.floor(Math.random() * 20000);
    const env = { ...process.env, PORT: String(port), DATA_PATH: path.join(dir, 'data'), REPOS_BASE_PATH: path.join(dir, 'repos'), ENABLE_MONITORS: '0' };
    env.HOST = 'x86_64-apple-darwin'; // some shells set this: it is not ours
    if (HOST) env.HOMEPORT_HOST = HOST;
    const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: 'ignore' });
    try {
      let up = false; for (let i = 0; i < 60 && !up; i += 1) { up = await reach('127.0.0.1', port); if (!up) await new Promise((r) => setTimeout(r, 250)); }
      assert.ok(up, 'starts');
      if (mine) assert.strictEqual(await reach(mine.address, port), open, `HOST=${HOST}`);
    } finally { child.kill('SIGKILL'); }
  }
});

(async () => {
  const server = app.listen(0, '127.0.0.1'); await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  let failed = 0;
  for (const [name, fn] of tests) { try { await fn(); console.log(`ok   ${name}`); } catch (err) { failed += 1; console.log(`FAIL ${name}\n     ${err.message.split('\n').slice(0, 6).join('\n     ')}`); } }
  console.log(failed ? `${failed} failed` : 'all hardening_round3 tests passed');
  process.exit(failed ? 1 : 0);
})();
