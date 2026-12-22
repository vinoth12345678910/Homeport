// The first account becomes the owner. It needs a one-time code that only somebody on this machine can read,
// so a stranger who finds a new server first cannot claim it.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const config = require('../config');
const { getDb } = require('../db');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const file = () => path.join(config.DATA_PATH, 'setup-code');
const plain = (code) => code.toUpperCase().replace(/[^A-Z2-7]/g, '');

function needed() { return getDb().prepare('SELECT COUNT(*) AS c FROM users').get().c === 0; }

function current() {
  if (!needed()) return null;
  try { return fs.readFileSync(file(), 'utf8').trim(); } catch { /* not made yet */ }
  const letters = Array.from(crypto.randomBytes(12), (b) => ALPHABET[b % 32]).join('');
  const code = letters.match(/.{4}/g).join('-');
  fs.writeFileSync(file(), `${code}\n`, { mode: 0o600 });
  return code;
}

function matches(given) {
  const code = current();
  if (!code || typeof given !== 'string') return false;
  const digest = (s) => crypto.createHash('sha256').update(plain(s)).digest();
  return crypto.timingSafeEqual(digest(given), digest(code));
}

function clear() { fs.rmSync(file(), { force: true }); }

module.exports = { needed, current, matches, clear };
