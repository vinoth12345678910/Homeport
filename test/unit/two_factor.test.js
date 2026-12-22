// Run: node test/unit/two_factor.test.js
// Phone-code sign-in (docs/bugs/BATCH5/SPEC.md, B1-B13): real Express app on a random port, real sign-ins with a cookie jar.
const assert = require('assert');
const { execFile, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-2fa-'));
fs.mkdirSync(path.join(TMP, 'repos')); fs.mkdirSync(path.join(TMP, 'data'));
Object.assign(process.env, {
  REPOS_BASE_PATH: path.join(TMP, 'repos'), DATA_PATH: path.join(TMP, 'data'), SCRIPTS_PATH: path.resolve(__dirname, '../../scripts'),
  GITHUB_WEBHOOK_SECRET: 'x', SENTINEL_API_KEY: 'test-key-aaaaaaaaaaaaaaaa', API_RATE_LIMIT_MAX: '100000', ROUTING_MODE: 'none',
});
const bcrypt = require('bcrypt');
const { getDb } = require('../../src/db');
const authService = require('../../src/services/authService');
const encryption = require('../../src/services/encryption');
const keyService = require('../../src/services/keyService');
const twoFactor = require('../../src/services/twoFactorService');
const app = require('../../src/app');

let base; let server; const tests = []; const t = (name, fn) => tests.push([name, fn]);
const PASSWORD = 'purple-tractor-81'; const ids = {};
const row = (name) => getDb().prepare('SELECT * FROM users WHERE id = ?').get(ids[name]);
async function call(method, url, { as, body, cookie, ip = '192.0.2.10', headers = {} } = {}) {
  const h = { 'X-Forwarded-For': ip, ...headers };
  if (as) h.Authorization = `Bearer ${as}`;
  if (cookie) h.Cookie = cookie;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const r = await fetch(base + url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const set = r.headers.getSetCookie().find((c) => c.startsWith('refreshToken='));
  return { status: r.status, body: await r.json().catch(() => null), cookie: set ? set.split(';')[0] : null };
}
const signIn = (username, extra = {}, opts = {}) => call('POST', '/auth/login', { body: { username, password: PASSWORD, ...extra }, ...opts });
// Codes work once, so each use moves on: the tests forget the last step instead of waiting 30 seconds.
const fresh = (name) => { getDb().prepare('UPDATE users SET totp_last_step = 0 WHERE id = ?').run(ids[name]); return twoFactor.codeAt(encryption.decrypt(row(name).totp_secret_encrypted), twoFactor.currentStep()); };
const wrongFor = (name) => { const now = twoFactor.currentStep(); const s = encryption.decrypt(row(name).totp_secret_encrypted); const near = [-2, -1, 0, 1, 2].map((d) => twoFactor.codeAt(s, now + d)); return ['000000', '111111', '222222', '333333', '444444', '555555'].find((c) => !near.includes(c)); };
async function turnOn(name) {
  const { body } = await signIn(name);
  assert.strictEqual((await call('POST', '/auth/2fa/setup', { as: body.accessToken, body: { password: PASSWORD } })).status, 200);
  const r = await call('POST', '/auth/2fa/enable', { as: body.accessToken, body: { code: fresh(name) } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  return r;
}

t('the codes are the standard ones (RFC 6238 test values)', async () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // "12345678901234567890"
  for (const [seconds, code] of [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037'], [20000000000, '353130']]) {
    assert.strictEqual(twoFactor.codeAt(secret, Math.floor(seconds / 30)), code, String(seconds));
  }
});

t('B12: an account without it signs in as before', async () => {
  const r = await signIn('olivia');
  assert.strictEqual(r.status, 200); assert(r.body.accessToken && r.cookie); assert.strictEqual(r.body.two_factor_required, undefined);
  assert.strictEqual((await call('POST', '/auth/login', { body: { username: 'olivia', password: 'nope-nope-1' } })).status, 401);
});

let backup;
t('B1, B7, B11: turning it on needs the password and a right code, ends other sessions, and stores nothing readable', async () => {
  const other = await signIn('olivia'); const me = await signIn('olivia'); const as = me.body.accessToken;
  assert.strictEqual((await call('POST', '/auth/2fa/enable', { as, body: { code: '123456' } })).status, 400, 'before setup');
  assert.strictEqual((await call('POST', '/auth/2fa/setup', { as, body: { password: 'wrong-one-1' } })).status, 400);
  const setup = await call('POST', '/auth/2fa/setup', { as, body: { password: PASSWORD } });
  assert.match(setup.body.uri, new RegExp(`^otpauth://totp/Sentinel%3Aolivia\\?secret=${setup.body.secret}&issuer=Sentinel$`));
  assert.match(setup.body.secret, /^[A-Z2-7]{32}$/);
  assert((await signIn('olivia')).body.accessToken, 'an unfinished setup locks nobody out');
  assert.strictEqual((await call('POST', '/auth/2fa/enable', { as, body: { code: wrongFor('olivia') } })).status, 400);
  const on = await call('POST', '/auth/2fa/enable', { as, body: { code: fresh('olivia').replace(/^(...)/, '$1 ') } });
  assert.strictEqual(on.status, 200); backup = on.body.backup_codes;
  assert.strictEqual(new Set(backup).size, 10); assert(backup.every((c) => /^[a-z2-7]{5}-[a-z2-7]{5}$/.test(c)), backup.join());
  assert.strictEqual((await call('GET', '/users/me', { as: other.body.accessToken })).status, 401, 'other sessions end');
  assert.strictEqual((await call('POST', '/auth/refresh', { cookie: other.cookie })).status, 401);
  const mine = await call('GET', '/users/me', { as: on.body.accessToken });
  assert.deepStrictEqual(mine.body.two_factor, { enabled: true, backup_codes_left: 10 });
  assert.strictEqual((await call('POST', '/auth/refresh', { cookie: on.cookie })).status, 200, 'this browser goes on');
  const stored = JSON.stringify(row('olivia'));
  assert(!stored.includes(setup.body.secret) && !backup.some((c) => stored.includes(c) || stored.includes(c.replace('-', ''))));
  assert.strictEqual((await call('POST', '/auth/2fa/setup', { as: on.body.accessToken, body: { password: PASSWORD } })).status, 409, 'cannot be replaced while it is on');
});

t('B2, B3: the password alone opens nothing; a right code does, once', async () => {
  for (const extra of [{}, { code: '' }, { code: null }, { code: 123456 }, { code: ['1'] }]) {
    const r = await signIn('olivia', extra);
    assert.strictEqual(r.status, 200); assert.deepStrictEqual(Object.keys(r.body).sort(), ['message', 'two_factor_required']); assert.strictEqual(r.cookie, null);
  }
  const code = fresh('olivia');
  assert.strictEqual((await call('POST', '/auth/login', { body: { username: 'olivia', password: 'wrong-one-1', code } })).status, 401, 'a code does not replace the password');
  const both = await Promise.all([signIn('olivia', { code }), signIn('olivia', { code })]);
  assert.deepStrictEqual(both.map((r) => r.status).sort(), [200, 403], 'two at once');
  assert(both.find((r) => r.status === 200).body.accessToken);
  assert.strictEqual((await signIn('olivia', { code })).status, 403, 'again');
});

t('a phone clock 30 seconds off works, more does not', async () => {
  const at = (d) => { getDb().prepare('UPDATE users SET totp_last_step = 0 WHERE id = ?').run(ids.olivia); return twoFactor.codeAt(encryption.decrypt(row('olivia').totp_secret_encrypted), twoFactor.currentStep() + d); };
  assert.strictEqual((await signIn('olivia', { code: at(1) })).status, 200);
  assert.strictEqual((await signIn('olivia', { code: at(-3) })).status, 403);
  assert.strictEqual((await signIn('olivia', { code: at(3) })).status, 403);
});

t('B4: a backup code signs in once, however it is typed', async () => {
  assert.strictEqual((await signIn('olivia', { code: backup[0].toUpperCase().replace('-', ' ') })).status, 200);
  assert.strictEqual((await signIn('olivia', { code: backup[0] })).status, 403);
  const two = await Promise.all([signIn('olivia', { code: backup[1] }), signIn('olivia', { code: backup[1] })]);
  assert.deepStrictEqual(two.map((r) => r.status).sort(), [200, 403]);
  assert.strictEqual(twoFactor.status(ids.olivia).backup_codes_left, 8);
});

t('B5: wrong codes are logged and limited per account, from any address; the usual address still gets in', async () => {
  await turnOn('dave');
  const wrong = wrongFor('dave');
  for (let i = 0; i < 10; i += 1) assert.strictEqual((await signIn('dave', { code: wrong }, { ip: `198.51.100.${i}` })).status, 403);
  assert.strictEqual((await signIn('dave', { code: fresh('dave') }, { ip: '198.51.100.99' })).status, 429, 'even the right code, from a new address');
  assert.strictEqual((await signIn('dave', { code: fresh('dave') })).status, 200, 'from the address dave always uses');
  assert.strictEqual(getDb().prepare("SELECT COUNT(*) AS c FROM audit_log WHERE action = 'auth.2fa_failed' AND user_id = ?").get(ids.dave).c, 11);
  assert(!getDb().prepare('SELECT details FROM audit_log').all().some((r) => String(r.details).includes(wrong)), 'codes are not logged');
});

t('B5: the limit also holds at a usual address, on every route, and cannot be wiped by failures of other names', async () => {
  const status = async (fn) => { const seen = []; for (let i = 0; i < 30; i += 1) seen.push(await fn(i)); return seen; };
  ids.erin = Number(getDb().prepare("INSERT INTO users (username, email, password_hash, role) VALUES ('erin', 'erin@example.test', ?, 'viewer')").run(row('dave').password_hash).lastInsertRowid);
  await turnOn('erin');
  const wrong = wrongFor('erin');
  const login = await status(async () => (await signIn('erin', { code: wrong })).status);
  assert.strictEqual(login.at(-1), 429, 'sign-in from the usual address');
  const passwordService = require('../../src/services/passwordService');
  for (let i = 0; i < 10001; i += 1) passwordService.recordFailure(`name:made-up-${i}`);
  assert.strictEqual((await signIn('erin', { code: wrong })).status, 429, 'after 10,001 other failures');
  getDb().prepare('DELETE FROM users WHERE id = ?').run(ids.erin);
});

t('B5: password guesses on the routes for your own account are limited, and cannot lock the real person out', async () => {
  // Its own process: the limits are read when the server starts, and the other tests need them out of the way
  const script = `
    const app = require(${JSON.stringify(path.resolve(__dirname, '../../src/app'))}); const auth = require(${JSON.stringify(path.resolve(__dirname, '../../src/services/authService'))});
    const as = auth.generateAccessToken({ id: ${ids.dave}, username: 'dave', role: 'developer' });
    const s = app.listen(0, '127.0.0.1', async () => {
      const post = async (url, ip, body) => (await fetch('http://127.0.0.1:' + s.address().port + url, { method: 'POST',
        headers: { Authorization: 'Bearer ' + as, 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify(body) })).status;
      const out = { oneAddress: [], manyAddresses: [] };
      for (let i = 0; i < 25; i++) out.oneAddress.push(await post('/auth/2fa/disable', '203.0.113.200', { username: 'n' + i }));
      for (let i = 0; i < 40; i++) out.manyAddresses.push(await post(i % 2 ? '/auth/password' : '/auth/2fa/setup', '203.0.113.' + i, { username: 'n' + i, password: 'x', current_password: 'x', new_password: 'y' }));
      out.owner = await post('/auth/password', '192.0.2.10', { current_password: ${JSON.stringify(PASSWORD)}, new_password: ${JSON.stringify(PASSWORD)} });
      console.log(JSON.stringify(out)); process.exit(0);
    });`;
  const env = { ...process.env, LOGIN_RATE_LIMIT_MAX: '20', ACCOUNT_FAILED_LOGIN_MAX: '30' };
  const out = JSON.parse(execFileSync('node', ['-e', script], { env, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().split('\n').pop());
  assert.strictEqual(out.oneAddress.filter((s) => s !== 429).length, 20, 'one address, changing the username it sends');
  assert.strictEqual([...out.oneAddress, ...out.manyAddresses].filter((s) => s !== 429).length, 30, 'one account, from many addresses');
  assert.strictEqual(out.owner, 400, 'from the usual address the right password is still looked at (the new one is the same, so 400)');
});

t('B6: turning it off needs the password and a code', async () => {
  const as = (await signIn('olivia', { code: fresh('olivia') })).body.accessToken;
  const off = (body) => call('POST', '/auth/2fa/disable', { as, body });
  assert.strictEqual((await off({ code: fresh('olivia') })).status, 400);
  assert.strictEqual((await off({ password: PASSWORD })).status, 403);
  assert.strictEqual((await off({ password: PASSWORD, code: wrongFor('olivia') })).status, 403);
  assert((await signIn('olivia')).body.two_factor_required, 'still on');
  assert.strictEqual((await off({ password: PASSWORD, code: backup[2] })).status, 200);
  assert((await signIn('olivia')).body.accessToken);
  assert.strictEqual(row('olivia').totp_secret_encrypted, null);
  assert.strictEqual((await off({ password: PASSWORD, code: backup[3] })).status, 409);
});

t('B9, B10: an owner turns it off for somebody else, never for themselves; a developer for nobody', async () => {
  const on = await turnOn('olivia'); const owner = on.body.accessToken;
  const dev = (await signIn('dave', { code: fresh('dave') })).body.accessToken;
  assert.strictEqual((await call('DELETE', `/members/${ids.olivia}/2fa`, { as: dev })).status, 403);
  assert.strictEqual((await call('DELETE', `/members/${ids.olivia}/2fa`, { as: owner })).status, 400);
  const list = await call('GET', '/members', { as: owner });
  assert.deepStrictEqual(list.body.map((m) => m.two_factor), [true, true]); assert(!/totp/.test(JSON.stringify(list.body)));
  assert.strictEqual((await call('DELETE', `/members/${ids.dave}/2fa`, { as: owner })).status, 200);
  assert((await signIn('dave')).body.accessToken);
  assert.strictEqual((await call('DELETE', `/members/${ids.dave}/2fa`, { as: owner })).status, 409);
  for (const id of ['999', 'x', '0']) assert.strictEqual((await call('DELETE', `/members/${id}/2fa`, { as: owner })).status, 404, id);
  assert.strictEqual((await call('POST', '/auth/2fa/setup', { headers: { 'x-api-key': process.env.SENTINEL_API_KEY }, body: { password: 'x' } })).status, 400, 'the server key has no phone');
});

t('B8: the central account does not go around it', async () => {
  const central = require('../../src/services/centralService'); const settings = require('../../src/services/settingsService');
  const token = require('../../src/services/centralToken'); const realCheck = token.check;
  settings.set('central_id', 'i'); settings.set('central_instance_id', 'i'); settings.set('central_public_key', 'k'); settings.set('central_url', 'https://central.example');
  getDb().prepare("INSERT INTO central_users (central_user_id, user_id) VALUES ('acc', ?)").run(ids.olivia);
  settings.set('central_self_url', 'https://me.example');
  token.check = () => ({ ok: true, payload: { sub: 'acc' } });
  try {
    const { state } = central.beginLogin();
    assert.throws(() => central.finishCallback({ token: 'x', state, cookieState: state }), /phone codes/);
  } finally { token.check = realCheck; }
});

t('B11: key rotation includes the phone key', async () => {
  const before = row('olivia').totp_secret_encrypted;
  keyService.rotate({ id: ids.olivia, username: 'olivia' });
  assert.notStrictEqual(row('olivia').totp_secret_encrypted, before);
  assert.strictEqual((await signIn('olivia', { code: fresh('olivia') })).status, 200);
});

t('B13: the command line asks for the code', async () => {
  const home = path.join(TMP, 'home'); fs.mkdirSync(home);
  const cli = (...args) => new Promise((resolve) => {
    const p = execFile('node', [path.resolve(__dirname, '../../cli/bin/sentinel.js'), 'login', base, '--username', 'olivia', '--password', PASSWORD, ...args.slice(1)], { env: { ...process.env, HOME: home, SENTINEL_API_KEY: '' } }, (err, out, errOut) => resolve({ code: err ? err.code : 0, out: out + errOut }));
    p.stdin.end(args[0] ? `${args[0]}\n` : '');
  });
  const asked = await cli(fresh('olivia'));
  assert.strictEqual(asked.code, 0, asked.out); assert.match(asked.out, /Code from your authenticator app[\s\S]*Logged in as olivia/);
  assert.strictEqual((await cli('', '--code', fresh('olivia'))).code, 0);
  assert.strictEqual((await cli(wrongFor('olivia'))).code, 1);
});

t('B9: on the server, the reset script turns it off', async () => {
  const run = (...a) => execFileSync('node', [path.resolve(__dirname, '../../scripts/reset-2fa.js'), ...a], { env: process.env, stdio: 'pipe' }).toString();
  assert.throws(() => run('nobody')); assert.throws(() => run());
  assert.match(run('olivia'), /off for olivia/);
  assert((await signIn('olivia')).body.accessToken);
});

t('every reset is in the activity log, also while the server is writing to it (AUDIT_CHAIN=1)', async () => {
  const audit = path.resolve(__dirname, '../../src/services/auditLogService');
  const env = { ...process.env, AUDIT_CHAIN: '1' };
  const count = () => getDb().prepare("SELECT COUNT(*) AS c FROM audit_log WHERE action = 'busy.test'").get().c;
  const writers = Array.from({ length: 6 }, () => new Promise((resolve) => execFile('node', ['-e', `require(${JSON.stringify(path.resolve(__dirname, '../../src/config'))}); const a = require(${JSON.stringify(audit)}); for (let i = 0; i < 60; i++) a.log(null, 'busy.test')`], { env }, resolve)));
  await Promise.all(writers);
  assert.strictEqual(count(), 360);
});

t('strange payloads are refused cleanly', async () => {
  const as = (await signIn('olivia')).body.accessToken;
  for (const url of ['/auth/2fa/setup', '/auth/2fa/enable', '/auth/2fa/disable']) {
    assert.strictEqual((await call('POST', url, { body: {} })).status, 401, `${url} without a session`);
    for (const body of [null, [], 'x', 5, { password: { a: 1 }, code: { b: 2 } }, { password: PASSWORD, code: 'x'.repeat(5000) }]) {
      const r = await call('POST', url, { as, body });
      assert(r.status < 500, `${url} ${JSON.stringify(body)} -> ${r.status}`);
    }
  }
});

(async () => {
  const hash = await bcrypt.hash(PASSWORD, 4);
  for (const [name, role] of [['olivia', 'owner'], ['dave', 'developer']]) {
    ids[name] = Number(getDb().prepare('INSERT INTO users (username, email, password_hash, api_key, role) VALUES (?, ?, ?, ?, ?)').run(name, `${name}@example.test`, hash, authService.hashToken(authService.generateApiKey()), role).lastInsertRowid);
  }
  server = app.listen(0, '127.0.0.1'); await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed += 1; console.log(`FAIL ${name}\n     ${String(e.stack).split('\n').slice(0, 7).join('\n     ')}`); }
  }
  server.close(); fs.rmSync(TMP, { recursive: true, force: true });
  console.log(failed ? `${failed} test(s) failed` : 'all two_factor tests passed');
  process.exit(failed ? 1 : 0);
})();
