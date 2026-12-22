const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-keys-'));
const REPOS = path.join(TMP, 'repos'); fs.mkdirSync(REPOS);
const DATA = path.join(TMP, 'data'); fs.mkdirSync(DATA);
Object.assign(process.env, {
  REPOS_BASE_PATH: REPOS, DATA_PATH: DATA, SCRIPTS_PATH: path.resolve(__dirname, '../../scripts'),
  GITHUB_WEBHOOK_SECRET: 'x', HOMEPORT_API_KEY: 'test-key-aaaaaaaaaaaaaaaa', API_RATE_LIMIT_MAX: '100000',
});
delete process.env.ENCRYPTION_KEY;
delete process.env.ENCRYPTION_KEYRING_FILE;

const { getDb } = require('../../src/db');
const appConfigService = require('../../src/services/appConfigService');
const authService = require('../../src/services/authService');
const encryption = require('../../src/services/encryption');
require('./_confirmed');
const app = require('../../src/app');
delete process.env.ENCRYPTION_KEY;
encryption._reset();

let base; let server;
const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const people = {};
function call(method, url, { as = null, body } = {}) {
  const h = {};
  if (as) h.Authorization = `Bearer ${as.token}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  return fetch(base + url, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
}
const j = async (r) => ({ status: r.status, body: await r.json().catch(() => null) });
function addUser(username, role) {
  const info = getDb().prepare("INSERT INTO users (username, email, password_hash, api_key, role) VALUES (?, ?, 'x', ?, ?)")
    .run(username, `${username}@example.test`, authService.generateApiKey(), role);
  const user = { id: Number(info.lastInsertRowid), username, role };
  user.token = authService.generateAccessToken(user);
  people[username] = user;
  return user;
}
const envRows = () => getDb().prepare("SELECT key, value_encrypted FROM app_env_vars WHERE repo_name = 'shop' ORDER BY key").all();
const exported = () => {
  const text = fs.readFileSync(path.join(REPOS, 'shop', '.env.deployment'), 'utf8');
  return Object.fromEntries(text.trim().split('\n').map((l) => l.split(/=(.*)/s).slice(0, 2)));
};

t('secrets saved through the API use envelope format with key version 1', async () => {
  for (const [key, value] of [['DATABASE_URL', 'postgres://u:p@db/x'], ['API_TOKEN', 's3cr3t']]) {
    assert.strictEqual((await call('POST', '/apps/shop/env', { as: people.olivia, body: { key, value } })).status, 200);
  }
  const legacy = require('crypto');
  const key = encryption.loadKeyring().keys[0].key;
  const iv = legacy.randomBytes(16); const c = legacy.createCipheriv('aes-256-gcm', key, iv);
  const ct = c.update('old-value', 'utf-8', 'hex') + c.final('hex');
  getDb().prepare("INSERT INTO app_env_vars (repo_name, key, value_encrypted) VALUES ('shop', 'OLD_ONE', ?)")
    .run(`${iv.toString('hex')}:${c.getAuthTag().toString('hex')}:${ct}`);
  const rows = envRows();
  assert.deepStrictEqual(rows.map((r) => encryption.versionOf(r.value_encrypted)).sort(), [1, 1, 'legacy'].sort());
});

t('GET /keys: versions, secrets per version, no key material', async () => {
  const r = await j(await call('GET', '/keys', { as: people.olivia }));
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.active_version, 1);
  assert.strictEqual(r.body.secrets_total, 3);
  assert.strictEqual(r.body.legacy_secrets, 1);
  assert.strictEqual(r.body.keys[0].secrets, 3);
  assert.strictEqual(r.body.rotation_due, false);
  assert.ok(!JSON.stringify(r.body).match(/[a-f0-9]{64}/), 'no key material');
});

t('POST /keys/rotate needs { confirm: true }', async () => {
  assert.strictEqual((await call('POST', '/keys/rotate', { as: people.olivia, body: {} })).status, 400);
  assert.strictEqual(encryption.keyInfo().active, 1);
});

t('rotation re-wraps every secret under the new version; the values do not change', async () => {
  const r = await j(await call('POST', '/keys/rotate', { as: people.olivia, body: { confirm: true } }));
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.body, { from_version: 1, to_version: 2, rewrapped: 2, migrated: 1, failed: 0 });
  assert.ok(envRows().every((x) => encryption.versionOf(x.value_encrypted) === 2));
  assert.strictEqual((await call('GET', '/apps/shop/env/export', { as: people.olivia })).status, 200);
  assert.deepStrictEqual(exported(), { API_TOKEN: 's3cr3t', DATABASE_URL: 'postgres://u:p@db/x', OLD_ONE: 'old-value' });
  const keys = (await j(await call('GET', '/keys', { as: people.olivia }))).body;
  assert.strictEqual(keys.active_version, 2);
  assert.strictEqual(keys.keys.find((k) => k.version === 2).secrets, 3);
  assert.strictEqual(keys.keys.find((k) => k.version === 1).secrets, 0);
  assert.ok(keys.keys.find((k) => k.version === 1).retired_at);
});

t('the rotation is in the audit log, with who and the counts', () => {
  const row = getDb().prepare("SELECT * FROM audit_log WHERE action = 'key.rotate'").get();
  assert.ok(row);
  assert.strictEqual(row.username, 'olivia');
  assert.strictEqual(JSON.parse(row.details).to_version, 2);
});

t('developers and viewers cannot see or rotate keys', async () => {
  for (const who of [people.dev, people.victor]) {
    assert.strictEqual((await call('GET', '/keys', { as: who })).status, 403);
    assert.strictEqual((await call('POST', '/keys/rotate', { as: who, body: { confirm: true } })).status, 403);
  }
  assert.strictEqual(encryption.keyInfo().active, 2);
});

(async () => {
  addUser('olivia', 'owner'); addUser('dev', 'developer'); addUser('victor', 'viewer');
  appConfigService.createAppConfig('shop', 'https://github.com/x/shop', people.olivia.id);
  fs.mkdirSync(path.join(REPOS, 'shop', 'deployments'), { recursive: true });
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
