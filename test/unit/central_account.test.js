const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-central-'));
const REPOS = path.join(TMP, 'repos'); fs.mkdirSync(REPOS);
const DATA = path.join(TMP, 'data'); fs.mkdirSync(DATA);
Object.assign(process.env, {
  REPOS_BASE_PATH: REPOS, DATA_PATH: DATA, SCRIPTS_PATH: path.join(__dirname, '../../scripts'),
  GITHUB_WEBHOOK_SECRET: 'x', HOMEPORT_API_KEY: 'test-key-aaaaaaaaaaaaaaaa', API_RATE_LIMIT_MAX: '100000', CP_RATE_LIMIT: '100000',
  ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef',
});
delete process.env.HOMEPORT_CENTRAL_URL;

const { getDb } = require('../../src/db');
const authService = require('../../src/services/authService');
const central = require('../../src/services/centralService');
const { createApp } = require('../../control-plane/server');
require('./_confirmed');
const app = require('../../src/app');

const tests = [];
const t = (name, fn) => tests.push([name, fn]);
let cp; let cpServer; let cpBase; let server; let base; let owner; let dev;

const addUser = (username, role) => {
  const info = getDb().prepare("INSERT INTO users (username, email, password_hash, api_key, role) VALUES (?, ?, 'x', ?, ?)").run(username, `${username}@example.test`, authService.generateApiKey(), role);
  const u = { id: Number(info.lastInsertRowid), username, role };
  u.token = authService.generateAccessToken(u);
  return u;
};
const homeport = (method, url, { as, body, headers = {} } = {}) => fetch(base + url, {
  method, redirect: 'manual', headers: { ...(as ? { Authorization: `Bearer ${as.token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const plane = (method, url, { cookie, body, bearer } = {}) => fetch(cpBase + url, {
  method, redirect: 'manual', headers: { ...(cookie ? { Cookie: cookie } : {}), ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const cookieOf = (res, name) => { const c = res.headers.getSetCookie().find((x) => x.startsWith(`${name}=`)); return c ? c.split(';')[0] : null; };
async function signup(email) {
  const r = await plane('POST', '/api/signup', { body: { email, name: email.split('@')[0], password: 'correct-horse-battery' } });
  assert.strictEqual(r.status, 201);
  return { cookie: cookieOf(r, 'cp_session'), token: (await r.json()).token };
}
const refused = (res) => /^\/login\?central=/.test(res.headers.get('location') || '') && !cookieOf(res, 'refreshToken');

async function browserLeg(startUrl, { account, stateCookie, tamper } = {}) {
  const auth = await fetch(startUrl, { redirect: 'manual', headers: account ? { Cookie: account.cookie } : {} });
  if (auth.status !== 302) return { auth };
  let loc = auth.headers.get('location');
  if (tamper) loc = tamper(loc);
  const cb = await fetch(loc, { redirect: 'manual', headers: stateCookie ? { Cookie: stateCookie } : {} });
  return { auth, cb, loc };
}

t('set up: a control plane, a Homeport server, an owner and a developer', async () => {
  cp = createApp({ dataDir: path.join(TMP, 'cp') });
  await new Promise((r) => { cpServer = cp.listen(0, '127.0.0.1', r); });
  cpBase = `http://127.0.0.1:${cpServer.address().port}`;
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  owner = addUser('olivia', 'owner'); dev = addUser('dave', 'developer');
});

let olivia; let eve;
t('before linking: nothing to sign in with, and link needs an owner and an address', async () => {
  assert.deepStrictEqual(await (await homeport('GET', '/central/public')).json(), { linked: false });
  assert.strictEqual((await homeport('POST', '/central/link/start', { as: dev, body: { central: cpBase, url: base } })).status, 403);
  assert.strictEqual((await homeport('POST', '/central/link/start', { as: owner, body: { central: cpBase } })).status, 400, 'a server with no public address cannot be reached by the control plane');
  assert.strictEqual((await homeport('POST', '/central/link/start', { as: owner, body: { central: 'not a url', url: base } })).status, 400);
  assert.strictEqual((await homeport('GET', '/central/start')).status, 302, 'not linked: back to the login page with a message');
});

t('link: code on the server, approval by a signed-in central account, credentials handed over once', async () => {
  olivia = await signup('olivia@example.test'); eve = await signup('eve@example.test');
  const start = await (await homeport('POST', '/central/link/start', { as: owner, body: { central: cpBase, url: base, name: 'prod-1' } })).json();
  assert(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(start.user_code));
  assert.strictEqual((await (await homeport('POST', '/central/link/poll', { as: owner })).json()).state, 'pending');
  assert.strictEqual((await plane('POST', '/api/link/approve', { body: { user_code: start.user_code } })).status, 401, 'approval needs a signed-in account');
  assert.strictEqual((await plane('POST', '/api/link/approve', { cookie: olivia.cookie, body: { user_code: 'ZZZZ-ZZZZ' } })).status, 404);
  const prev = await (await plane('GET', `/api/link/preview?code=${start.user_code}`, { cookie: olivia.cookie })).json();
  assert.deepStrictEqual([prev.name, prev.url], ['prod-1', base]);
  assert.strictEqual((await plane('POST', '/api/link/approve', { cookie: olivia.cookie, body: { user_code: start.user_code } })).status, 200);
  assert.strictEqual((await plane('POST', '/api/link/approve', { cookie: eve.cookie, body: { user_code: start.user_code } })).status, 409, 'a code works once');
  const done = await (await homeport('POST', '/central/link/poll', { as: owner })).json();
  assert.strictEqual(done.state, 'linked');
  assert.strictEqual(JSON.stringify(done).includes('secret'), false, 'the instance secret is never returned to the browser');
  assert.strictEqual((await homeport('POST', '/central/link/start', { as: owner, body: { central: cpBase, url: base } })).status, 409, 'already linked');
  assert.deepStrictEqual(await (await homeport('GET', '/central/public')).json(), { linked: true });
  const stored = getDb().prepare("SELECT value FROM settings WHERE key = 'central_secret'").get().value;
  assert(stored.length > 60 && !/^[A-Za-z0-9_-]{43}$/.test(stored), 'the secret is stored encrypted');
});

t('the control plane lists the server, and a heartbeat marks it online', async () => {
  const before = (await (await plane('GET', '/api/instances', { cookie: olivia.cookie })).json()).instances;
  assert.strictEqual(before.length, 1); assert.strictEqual(before[0].name, 'prod-1');
  assert.deepStrictEqual((await (await plane('GET', '/api/instances', { cookie: eve.cookie })).json()).instances, [], 'another account sees nothing');
  await central.heartbeat();
  const after = (await (await plane('GET', '/api/instances', { cookie: olivia.cookie })).json()).instances[0];
  assert.strictEqual(after.online, true);
  assert.strictEqual((await plane('POST', '/api/instances/heartbeat', { bearer: `${after.id}.wrong`, body: {} })).status, 401);
});

t('before connecting: signing in with an unconnected central account is refused', async () => {
  const start = await homeport('GET', '/central/start');
  const stateCookie = cookieOf(start, 'central_state');
  assert(stateCookie);
  const leg = await browserLeg(start.headers.get('location'), { account: olivia, stateCookie });
  assert(refused(leg.cb), 'sent to the login page with an explanation, and no session was created');
});

t('connect: a signed-in local user connects their central account; nobody else can use it', async () => {
  assert.strictEqual((await homeport('POST', '/central/connect')).status, 401);
  // Started before a password change (which ends every session), finished after it: refused
  const early = await homeport('POST', '/central/connect', { as: owner });
  getDb().prepare('UPDATE users SET sessions_from = ? WHERE id = ?').run(Math.floor(Date.now() / 1000) + 1, owner.id);
  const late = await browserLeg((await early.json()).url, { account: olivia, stateCookie: cookieOf(early, 'central_state') });
  assert(!/connected=1/.test(late.cb.headers.get('location')), late.cb.headers.get('location'));
  getDb().prepare('UPDATE users SET sessions_from = 0 WHERE id = ?').run(owner.id);

  const started = await homeport('POST', '/central/connect', { as: owner });
  const c = await started.json();
  const leg = await browserLeg(c.url, { account: olivia, stateCookie: cookieOf(started, 'central_state') });
  assert(/\/admin\/central\?connected=1/.test(leg.cb.headers.get('location')));
  const st = await (await homeport('GET', '/central/status', { as: owner })).json();
  assert(st.my_account && st.my_account.email === 'olivia@example.test');
  const c2 = await (await homeport('POST', '/central/connect', { as: dev })).json();
  assert.strictEqual((await browserLeg(c2.url, { account: eve })).auth.status, 403);
});

let goodCallback;
t('sign in with the central account: a session for the connected local user', async () => {
  const start = await homeport('GET', '/central/start');
  const leg = await browserLeg(start.headers.get('location'), { account: olivia, stateCookie: cookieOf(start, 'central_state') });
  assert.strictEqual(leg.cb.headers.get('location'), '/dashboard');
  const refresh = cookieOf(leg.cb, 'refreshToken');
  assert(refresh);
  assert.strictEqual((await homeport('POST', '/auth/refresh', { headers: { Cookie: refresh } })).status, 200, 'the session works like a normal login');
  goodCallback = leg.loc;
});

t('sign-in is refused when: replayed, started in another browser, token tampered, state made up, redirect not the server\'s own, wrong purpose', async () => {
  assert(refused(await fetch(goodCallback, { redirect: 'manual' })), 'replay');
  const s2 = await homeport('GET', '/central/start');
  assert(refused((await browserLeg(s2.headers.get('location'), { account: olivia, stateCookie: null })).cb), 'another browser (no state cookie)');
  const s3 = await homeport('GET', '/central/start');
  const tam = await browserLeg(s3.headers.get('location'), { account: olivia, stateCookie: cookieOf(s3, 'central_state'), tamper: (l) => l.replace(/([?&]token=)([^&]{10})/, '$1AAAAAAAAAA') });
  assert(refused(tam.cb), 'tampered token');
  assert(refused(await fetch(`${base}/central/callback?state=nope&token=x`, { redirect: 'manual' })), 'unknown state');
  const s4 = new URL((await homeport('GET', '/central/start')).headers.get('location'));
  s4.searchParams.set('redirect', 'https://evil.example/central/callback');
  assert.strictEqual((await fetch(s4, { redirect: 'manual', headers: { Cookie: olivia.cookie } })).status, 400, 'the control plane only redirects to the registered callback');
  const s5 = await homeport('GET', '/central/start');
  const auth5 = await fetch(s5.headers.get('location'), { redirect: 'manual', headers: { Cookie: olivia.cookie } });
  const u = new URL(auth5.headers.get('location'));
  u.searchParams.set('token', u.searchParams.get('link_token'));
  assert(refused(await fetch(u, { redirect: 'manual', headers: { Cookie: cookieOf(s5, 'central_state') } })), 'a link-purpose token cannot sign in');
});

t('a central account connected to one user cannot be connected to another', async () => {
  const c = await (await homeport('POST', '/central/connect', { as: dev })).json();
  await browserLeg(c.url, { account: olivia });
  assert.strictEqual((await (await homeport('GET', '/central/status', { as: dev })).json()).my_account, null);
});

t('disconnect, then unlink: the connection and every connected account go, local logins stay', async () => {
  assert.strictEqual((await homeport('DELETE', '/central/connect', { as: owner })).status, 200);
  assert.strictEqual((await (await homeport('GET', '/central/status', { as: owner })).json()).my_account, null);
  assert.strictEqual((await homeport('DELETE', '/central', { as: dev })).status, 403);
  assert.strictEqual((await homeport('DELETE', '/central', { as: owner })).status, 200);
  assert.deepStrictEqual(await (await homeport('GET', '/central/public')).json(), { linked: false });
  assert.strictEqual((await (await plane('GET', '/api/instances', { cookie: olivia.cookie })).json()).instances.length, 0, 'the control plane forgot it too');
  assert.strictEqual(getDb().prepare('SELECT COUNT(*) AS n FROM central_users').get().n, 0);
  assert.strictEqual((await homeport('GET', '/health')).status, 200);
});

t('control plane: wrong password, short password, duplicate email, no session, bearer token for apps', async () => {
  assert.strictEqual((await plane('POST', '/api/login', { body: { email: 'olivia@example.test', password: 'nope-nope-nope' } })).status, 401);
  assert.strictEqual((await plane('POST', '/api/login', { body: { email: 'ghost@example.test', password: 'nope-nope-nope' } })).status, 401);
  assert.strictEqual((await plane('POST', '/api/signup', { body: { email: 'x@example.test', name: 'x', password: 'short' } })).status, 400);
  assert.strictEqual((await plane('POST', '/api/signup', { body: { email: 'OLIVIA@example.test', name: 'x', password: 'correct-horse-battery' } })).status, 409);
  assert.strictEqual((await plane('GET', '/api/instances')).status, 401);
  const r = await plane('POST', '/api/login', { body: { email: 'olivia@example.test', password: 'correct-horse-battery' } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await plane('GET', '/api/me', { bearer: (await r.json()).token })).status, 200, 'the desktop app signs in with the bearer token');
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n  ${e.stack.split('\n').slice(0, 3).join('\n  ')}`); }
  }
  central.stopHeartbeat();
  fs.rmSync(TMP, { recursive: true, force: true });
  if (failed) { console.log(`\n${failed} central_account test(s) FAILED`); process.exit(1); }
  console.log('\nall central_account tests passed');
  process.exit(0);
})();
