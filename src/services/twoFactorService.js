// Phone-code sign-in: a second step after the password (docs/bugs/BATCH5/SPEC.md).
//
// The code is the standard one every authenticator app makes (TOTP, RFC 6238: SHA-1, 6 digits, a new one every 30 seconds).
// users.totp_secret_encrypted holds the key shared with the phone. It is only a proposal until totp_enabled_at is set.

const crypto = require('crypto');
const { getDb } = require('../db');
const { encrypt, decrypt } = require('./encryption');
const { hashToken } = require('./authService');
const passwordService = require('./passwordService');

const STEP_SECONDS = 30;
const DRIFT_STEPS = 1; // a phone clock up to 30 seconds off still works
const BACKUP_CODES = 10;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32(buf) {
  let bits = ''; for (const b of buf) bits += b.toString(2).padStart(8, '0');
  return bits.match(/.{1,5}/g).map((five) => ALPHABET[parseInt(five.padEnd(5, '0'), 2)]).join('');
}
function fromBase32(text) {
  const bits = [...text].map((c) => ALPHABET.indexOf(c).toString(2).padStart(5, '0')).join('');
  return Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
}

const currentStep = () => Math.floor(Date.now() / 1000 / STEP_SECONDS);

/** The code a phone holding `secret` shows during the given 30-second step. */
function codeAt(secret, step) {
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(step));
  const mac = crypto.createHmac('sha1', fromBase32(secret)).update(counter).digest();
  const at = mac[mac.length - 1] & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1000000).padStart(6, '0');
}

const load = (userId) => getDb().prepare('SELECT id, username, totp_secret_encrypted, totp_enabled_at, totp_last_step, totp_backup_codes FROM users WHERE id = ?').get(userId);
const isEnabled = (userId) => { const u = load(userId); return !!(u && u.totp_enabled_at); };

function status(userId) {
  const u = load(userId);
  return u && u.totp_enabled_at ? { enabled: true, backup_codes_left: JSON.parse(u.totp_backup_codes || '[]').length } : { enabled: false };
}

/** A new key for this person's phone. Nothing changes at sign-in until enable() sees a code made with it. */
function propose(userId) {
  const secret = base32(crypto.randomBytes(20));
  const r = getDb().prepare('UPDATE users SET totp_secret_encrypted = ?, totp_last_step = 0 WHERE id = ? AND totp_enabled_at IS NULL').run(encrypt(secret), userId);
  if (!r.changes) return null;
  const label = encodeURIComponent(`Sentinel:${load(userId).username}`);
  return { secret, uri: `otpauth://totp/${label}?secret=${secret}&issuer=Sentinel` };
}

// Each code works once: the step it belongs to is remembered, and only later ones are accepted.
function usePhoneCode(user, code) {
  if (!user.totp_secret_encrypted || !/^\d{6}$/.test(code)) return false;
  const secret = decrypt(user.totp_secret_encrypted);
  const now = currentStep();
  for (let step = now - DRIFT_STEPS; step <= now + DRIFT_STEPS; step += 1) {
    if (crypto.timingSafeEqual(Buffer.from(codeAt(secret, step)), Buffer.from(code))) {
      return getDb().prepare('UPDATE users SET totp_last_step = ? WHERE id = ? AND totp_last_step < ?').run(step, user.id, step).changes === 1;
    }
  }
  return false;
}

const backupHash = (code) => hashToken(code.toLowerCase().replace(/[^a-z0-9]/g, ''));

function useBackupCode(user, code) {
  const left = JSON.parse(user.totp_backup_codes || '[]');
  const rest = left.filter((h) => h !== backupHash(code));
  if (rest.length === left.length) return false;
  // Only if nobody used one since it was read
  return getDb().prepare('UPDATE users SET totp_backup_codes = ? WHERE id = ? AND totp_backup_codes = ?').run(JSON.stringify(rest), user.id, user.totp_backup_codes).changes === 1;
}

/** Turn it on with a first code from the phone. Returns the backup codes (shown once, stored as hashes), or null for a wrong code. */
function enable(userId, code) {
  const user = load(userId);
  if (!user || user.totp_enabled_at || !usePhoneCode(user, cleanCode(code))) return null;
  const codes = Array.from({ length: BACKUP_CODES }, () => base32(crypto.randomBytes(10)).toLowerCase().slice(0, 10).replace(/^(.{5})/, '$1-'));
  getDb().prepare("UPDATE users SET totp_enabled_at = datetime('now'), totp_backup_codes = ? WHERE id = ?").run(JSON.stringify(codes.map(backupHash)), userId);
  return codes;
}

function disable(userId) {
  return getDb().prepare('UPDATE users SET totp_secret_encrypted = NULL, totp_enabled_at = NULL, totp_backup_codes = NULL WHERE id = ? AND totp_enabled_at IS NOT NULL').run(userId).changes === 1;
}

const cleanCode = (code) => (typeof code === 'string' ? code.replace(/\s/g, '').slice(0, 32) : ''); // apps show "123 456"

/** Check a phone code or a backup code of somebody who has this on: 'ok', 'wrong' or 'limited' (too many wrong ones). */
function check(userId, code, ip) {
  if (passwordService.tooManyCodes(userId, ip)) return 'limited';
  const user = load(userId); const clean = cleanCode(code);
  if (user && user.totp_enabled_at && (usePhoneCode(user, clean) || useBackupCode(user, clean))) return 'ok';
  passwordService.recordWrongCode(userId);
  return 'wrong';
}

module.exports = { codeAt, currentStep, isEnabled, status, propose, enable, disable, check };
