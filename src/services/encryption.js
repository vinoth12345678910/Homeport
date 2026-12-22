
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const PREFIX = 'ek1';

let ring = null;
const usage = {};

function dataDir() { return process.env.DATA_PATH || path.join(__dirname, '..', '..', 'data'); }
function ringPath() { return process.env.ENCRYPTION_KEYRING_FILE ? path.resolve(process.env.ENCRYPTION_KEYRING_FILE) : path.join(dataDir(), 'keyring.json'); }
function legacyKeyFile() { return process.env.ENCRYPTION_KEY_FILE ? path.resolve(process.env.ENCRYPTION_KEY_FILE) : path.join(dataDir(), 'master.key'); }

function envKey() {
  const raw = process.env.ENCRYPTION_KEY;
  if (!raw) return null;
  if (raw.length < KEY_BYTES) {
    throw new Error(`ENCRYPTION_KEY must be at least ${KEY_BYTES} characters (got ${raw.length}). Or unset it to use the keyring file instead.`);
  }
  const key = Buffer.from(raw.slice(0, KEY_BYTES), 'utf-8').subarray(0, KEY_BYTES);
  if (key.length !== KEY_BYTES) throw new Error(`ENCRYPTION_KEY must give ${KEY_BYTES} bytes`);
  return key;
}

function hexKey(hex, where) {
  if (!/^[a-f0-9]{64}$/i.test(String(hex || '').trim())) {
    throw new Error(`${where} is malformed (expected 64 hex characters). Restore it from a backup; a new key would make stored secrets unreadable.`);
  }
  return Buffer.from(String(hex).trim(), 'hex');
}

function warnIfOpen(file) {
  if (process.platform === 'win32') return;
  try {
    if (fs.statSync(file).mode & 0o077) console.warn(`WARNING: ${file} is readable by other users; run: chmod 600 ${file}`);
  } catch {}
}

function writeRing(file, data, { create = false } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = `${JSON.stringify(data, null, 2)}\n`;
  if (create) {
    fs.writeFileSync(file, text, { flag: 'wx', mode: 0o600 });
    return;
  }
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function serialize(r) {
  return {
    active: r.active,
    keys: r.keys.map((k) => ({ v: k.v, hex: k.origin === 'env' ? null : k.hex, created_at: k.created_at, retired_at: k.retired_at || null, origin: k.origin })),
  };
}

function parseRing(file, text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error(`Keyring ${file} is not valid JSON. Restore it from a backup.`); }
  if (!data || !Array.isArray(data.keys) || !data.keys.length || !Number.isInteger(data.active)) {
    throw new Error(`Keyring ${file} is malformed. Restore it from a backup.`);
  }
  const keys = data.keys.map((k) => {
    if (!Number.isInteger(k.v) || k.v < 1) throw new Error(`Keyring ${file} has a key without a valid version.`);
    if (k.origin === 'env') {
      const key = envKey();
      if (!key) throw new Error(`Keyring ${file}: key version ${k.v} is ENCRYPTION_KEY, but ENCRYPTION_KEY is not set. Set it again (secrets still use it) or restore the old .env.`);
      return { ...k, key, hex: null };
    }
    return { ...k, key: hexKey(k.hex, `Keyring ${file} (key version ${k.v})`) };
  });
  if (!keys.some((k) => k.v === data.active)) throw new Error(`Keyring ${file}: the active version ${data.active} is missing.`);
  return { file, active: data.active, keys, created: false };
}

function firstKey() {
  const env = envKey();
  if (env) return { key: env, hex: null, origin: 'env' };
  const legacy = legacyKeyFile();
  if (fs.existsSync(legacy)) {
    const key = hexKey(fs.readFileSync(legacy, 'utf8'), `Key file ${legacy}`);
    return { key, hex: key.toString('hex'), origin: 'master.key' };
  }
  const key = crypto.randomBytes(KEY_BYTES);
  return { key, hex: key.toString('hex'), origin: 'generated' };
}

function loadKeyring() {
  if (ring) return ring;
  const file = ringPath();
  if (fs.existsSync(file)) {
    warnIfOpen(file);
    ring = parseRing(file, fs.readFileSync(file, 'utf8'));
    return ring;
  }
  const first = firstKey();
  const r = { file, active: 1, keys: [{ v: 1, ...first, created_at: new Date().toISOString(), retired_at: null }], created: true };
  try {
    writeRing(file, serialize(r), { create: true });
    ring = r;
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    ring = parseRing(file, fs.readFileSync(file, 'utf8'));
  }
  return ring;
}

function keyFor(v) {
  const k = loadKeyring().keys.find((x) => x.v === v);
  if (!k) throw new Error(`Key version ${v} is not in the keyring`);
  return k.key;
}

function touch(v, op) {
  const u = usage[v] || (usage[v] = { encrypt: 0, decrypt: 0, last_used_at: null });
  u[op] += 1;
  u.last_used_at = new Date().toISOString();
}

function gcmEncrypt(key, plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv(ALGORITHM, key, iv);
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return { iv, tag: c.getAuthTag(), ct };
}
function gcmDecrypt(key, iv, tag, ct) {
  if (!Buffer.isBuffer(iv) || iv.length !== 12) throw new Error('Invalid IV length');
  if (!Buffer.isBuffer(tag) || tag.length !== 16) throw new Error('Invalid auth tag length');
  const d = crypto.createDecipheriv(ALGORITHM, key, iv, { authTagLength: 16 });
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]);
}

function wrapDek(v, dek) {
  const w = gcmEncrypt(keyFor(v), dek);
  return Buffer.concat([w.iv, w.tag, w.ct]).toString('hex');
}
function unwrapDek(v, hex) {
  const b = Buffer.from(hex, 'hex');
  if (b.length !== 12 + 16 + KEY_BYTES) throw new Error('Invalid wrapped data key');
  return gcmDecrypt(keyFor(v), b.subarray(0, 12), b.subarray(12, 28), b.subarray(28));
}

function encrypt(text, { version } = {}) {
  const r = loadKeyring();
  const v = version || r.active;
  const dek = crypto.randomBytes(KEY_BYTES);
  const body = gcmEncrypt(dek, Buffer.from(String(text), 'utf-8'));
  touch(v, 'encrypt');
  return [PREFIX, v, wrapDek(v, dek), body.iv.toString('hex'), body.tag.toString('hex'), body.ct.toString('hex')].join(':');
}

function decryptLegacy(encoded) {
  const parts = encoded.split(':');
  if (parts.length !== 3) throw new Error('Invalid encrypted format');
  const iv = Buffer.from(parts[0], 'hex');
  const tag = Buffer.from(parts[1], 'hex');
  if (iv.length !== 12 && iv.length !== 16) throw new Error('Invalid IV length');
  if (tag.length !== 16) throw new Error('Invalid auth tag length');
  const d = crypto.createDecipheriv(ALGORITHM, keyFor(1), iv, { authTagLength: 16 });
  d.setAuthTag(tag);
  let out = d.update(parts[2], 'hex', 'utf-8');
  out += d.final('utf-8');
  touch(1, 'decrypt');
  return out;
}

function decrypt(encoded) {
  const s = String(encoded || '');
  if (!s.startsWith(`${PREFIX}:`)) return decryptLegacy(s);
  const parts = s.split(':');
  if (parts.length !== 6) throw new Error('Invalid encrypted format');
  const v = Number(parts[1]);
  if (!Number.isInteger(v)) throw new Error('Invalid key version');
  const dek = unwrapDek(v, parts[2]);
  const out = gcmDecrypt(dek, Buffer.from(parts[3], 'hex'), Buffer.from(parts[4], 'hex'), Buffer.from(parts[5], 'hex'));
  touch(v, 'decrypt');
  return out.toString('utf-8');
}

function versionOf(encoded) {
  const s = String(encoded || '');
  if (!s.startsWith(`${PREFIX}:`)) return 'legacy';
  const v = Number(s.split(':')[1]);
  return Number.isInteger(v) ? v : 'legacy';
}

function rewrap(encoded, toVersion) {
  const target = toVersion || loadKeyring().active;
  const s = String(encoded || '');
  if (!s.startsWith(`${PREFIX}:`)) return encrypt(decryptLegacy(s), { version: target });
  const parts = s.split(':');
  if (parts.length !== 6) throw new Error('Invalid encrypted format');
  const from = Number(parts[1]);
  if (from === target) return s;
  const dek = unwrapDek(from, parts[2]);
  touch(from, 'decrypt');
  touch(target, 'encrypt');
  parts[1] = String(target);
  parts[2] = wrapDek(target, dek);
  return parts.join(':');
}

function rotate() {
  const r = loadKeyring();
  const v = Math.max(...r.keys.map((k) => k.v)) + 1;
  const key = crypto.randomBytes(KEY_BYTES);
  const now = new Date().toISOString();
  const next = {
    ...r,
    active: v,
    keys: [...r.keys.map((k) => (k.v === r.active ? { ...k, retired_at: now } : k)), { v, key, hex: key.toString('hex'), created_at: now, retired_at: null, origin: 'rotation' }],
  };
  writeRing(r.file, serialize(next));
  ring = { ...next, created: false };
  return v;
}

function keyringInfo() {
  const r = loadKeyring();
  return {
    file: r.file,
    created: !!r.created,
    active: r.active,
    keys: r.keys.map((k) => ({
      version: k.v, active: k.v === r.active, created_at: k.created_at, retired_at: k.retired_at || null, origin: k.origin,
      uses_since_start: usage[k.v] ? { encrypt: usage[k.v].encrypt, decrypt: usage[k.v].decrypt } : { encrypt: 0, decrypt: 0 },
      last_used_at: usage[k.v] ? usage[k.v].last_used_at : null,
    })),
  };
}

function keyInfo() {
  const r = loadKeyring();
  const active = r.keys.find((k) => k.v === r.active);
  return { source: active.origin === 'env' ? 'env' : 'file', file: r.file, created: !!r.created, active: r.active };
}

function _reset() { ring = null; for (const k of Object.keys(usage)) delete usage[k]; }

module.exports = { encrypt, decrypt, rewrap, versionOf, rotate, loadKeyring, keyringInfo, keyInfo, loadKey: loadKeyring, _reset };
