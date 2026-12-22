const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-key-'));
const enc = require('../../src/services/encryption');
const tests = [];
const t = (name, fn) => tests.push([name, fn]);
let n = 0;
function fresh(env) {
  for (const k of ['ENCRYPTION_KEY', 'ENCRYPTION_KEY_FILE', 'ENCRYPTION_KEYRING_FILE']) delete process.env[k];
  process.env.DATA_PATH = path.join(TMP, `d${++n}`);
  Object.assign(process.env, env || {});
  enc._reset();
  return process.env.DATA_PATH;
}
const restart = () => enc._reset();

function oldEncrypt(text, keyBuf) {
  const iv = crypto.randomBytes(16);
  const c = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
  let out = c.update(text, 'utf-8', 'hex'); out += c.final('hex');
  return `${iv.toString('hex')}:${c.getAuthTag().toString('hex')}:${out}`;
}

t('first start: a keyring with version 1 is created, mode 600, and survives a restart', () => {
  const dir = fresh();
  const info = enc.keyInfo();
  const file = path.join(dir, 'keyring.json');
  assert.strictEqual(info.file, file);
  assert.strictEqual(info.created, true);
  assert.strictEqual(info.active, 1);
  if (process.platform !== 'win32') assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
  const saved = enc.encrypt('DATABASE_URL=postgres://x');
  restart();
  assert.strictEqual(enc.keyInfo().created, false, 'second start reads the keyring, does not make a new key');
  assert.strictEqual(enc.decrypt(saved), 'DATABASE_URL=postgres://x');
});

t('envelope format: every secret has its own data key; nothing in plain text', () => {
  fresh();
  const a = enc.encrypt('same'); const b = enc.encrypt('same');
  assert.ok(a.startsWith('ek1:1:'));
  assert.strictEqual(a.split(':').length, 6);
  assert.notStrictEqual(a.split(':')[2], b.split(':')[2], 'different wrapped data keys');
  assert.ok(!a.includes(Buffer.from('same').toString('hex')));
});

t('rotation: a new active version; old secrets re-wrap without re-encrypting the secret', () => {
  fresh();
  const s1 = enc.encrypt('token-1');
  assert.strictEqual(enc.rotate(), 2);
  assert.strictEqual(enc.keyInfo().active, 2);
  assert.strictEqual(enc.decrypt(s1), 'token-1', 'old secrets still readable before re-wrap');
  const s2 = enc.rewrap(s1);
  assert.strictEqual(enc.versionOf(s2), 2);
  assert.strictEqual(s2.split(':').slice(3).join(':'), s1.split(':').slice(3).join(':'), 'secret body unchanged; only the data key is re-wrapped');
  assert.strictEqual(enc.decrypt(s2), 'token-1');
  assert.strictEqual(enc.versionOf(enc.encrypt('new')), 2, 'new secrets use the new key');
  restart();
  assert.strictEqual(enc.keyInfo().active, 2, 'rotation is saved');
  const info = enc.keyringInfo();
  assert.ok(info.keys.find((k) => k.version === 1).retired_at, 'old version is retired, not deleted');
  assert.ok(!JSON.stringify(info).match(/[a-f0-9]{64}/), 'no key material in the info');
});

t('ENCRYPTION_KEY set: it becomes version 1, is not copied to disk, and old secrets decrypt', () => {
  const envKey = 'legacy-key-0123456789abcdef-0123456789';
  const old = oldEncrypt('ghp_oldtoken', Buffer.from(envKey.slice(0, 32), 'utf-8'));
  const dir = fresh({ ENCRYPTION_KEY: envKey });
  assert.strictEqual(enc.keyInfo().source, 'env');
  assert.strictEqual(enc.decrypt(old), 'ghp_oldtoken');
  const ringText = fs.readFileSync(path.join(dir, 'keyring.json'), 'utf8');
  assert.ok(!ringText.includes(Buffer.from(envKey.slice(0, 32)).toString('hex')));
  assert.strictEqual(enc.versionOf(enc.rewrap(old)), 1, 'old format moves to envelope format');
});

t('an existing data/master.key becomes version 1 (secrets saved with it still decrypt)', () => {
  const dir = fresh();
  fs.mkdirSync(dir, { recursive: true });
  const key = crypto.randomBytes(32);
  fs.writeFileSync(path.join(dir, 'master.key'), `${key.toString('hex')}\n`);
  const old = oldEncrypt('kept', key);
  assert.strictEqual(enc.decrypt(old), 'kept');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'keyring.json'), 'utf8')).keys[0].origin, 'master.key');
});

t('keyring says version 1 is ENCRYPTION_KEY but it was removed: refuse to start, with a clear message', () => {
  const dir = fresh({ ENCRYPTION_KEY: 'k'.repeat(40) });
  enc.keyInfo();
  delete process.env.ENCRYPTION_KEY;
  restart();
  assert.throws(() => enc.keyInfo(), /ENCRYPTION_KEY is not set/);
  assert.ok(fs.existsSync(path.join(dir, 'keyring.json')));
});

t('ENCRYPTION_KEY shorter than 32 characters is refused', () => {
  fresh({ ENCRYPTION_KEY: 'too-short' });
  assert.throws(() => enc.keyInfo(), /at least 32 characters/);
});

t('a malformed keyring stops the start and is NOT replaced', () => {
  const file = path.join(TMP, 'bad-ring.json');
  fs.writeFileSync(file, '{ not json');
  fresh({ ENCRYPTION_KEYRING_FILE: file });
  assert.throws(() => enc.encrypt('x'), /not valid JSON/);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '{ not json');
});

t('a different keyring cannot read the secret (GCM tag check)', () => {
  fresh();
  const saved = enc.encrypt('secret');
  fresh();
  assert.throws(() => enc.decrypt(saved));
});

let failed = 0;
for (const [name, fn] of tests) {
  try { fn(); console.log(`  ok  ${name}`); } catch (err) { failed++; console.log(`  FAIL ${name}\n       ${err.message}`); }
}
fs.rmSync(TMP, { recursive: true, force: true });
console.log(failed ? `${failed} failed` : `all ${tests.length} passed`);
process.exit(failed ? 1 : 0);
