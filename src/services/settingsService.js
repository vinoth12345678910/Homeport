
const { getDb } = require('../db');
const { encrypt, decrypt } = require('./encryption');

function get(key, fallback = null) {
  const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

function set(key, value) {
  getDb().prepare(`
    INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
  `).run(key, String(value));
}

function del(key) {
  getDb().prepare('DELETE FROM settings WHERE key = ?').run(key);
}

function getJson(key, fallback = null) {
  try { const v = get(key); return v === null ? fallback : JSON.parse(v); } catch { return fallback; }
}

function setJson(key, value) { set(key, JSON.stringify(value)); }

function setSecret(key, plain) { set(key, encrypt(String(plain))); }

function getSecret(key) {
  const v = get(key);
  if (!v) return null;
  try { return decrypt(v); } catch { return null; }
}

function cleanDomain(raw) {
  const d = String(raw || '').trim().toLowerCase().replace(/\.$/, '');
  if (d.length > 253) return null;
  return /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(d) ? d : null;
}

function baseDomain() {
  const fromEnv = cleanDomain(process.env.BASE_DOMAIN);
  if (fromEnv) return fromEnv;
  return cleanDomain(get('base_domain')) || '';
}

module.exports = { get, set, del, getJson, setJson, getSecret, setSecret, cleanDomain, baseDomain };
