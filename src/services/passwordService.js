// Password rules and the brake on guessing one account.

const bcrypt = require('bcrypt');
const { getDb } = require('../db');

const COMMON = new Set(['password', 'passw0rd', 'letmein', 'welcome', 'qwerty', 'qwertyuiop', 'qwertyui', 'iloveyou', 'admin', 'administrator',
  'homeport', 'changeme', 'football', 'baseball', 'dragon', 'monkey', 'sunshine', 'princess', 'superman', 'trustno1', 'abcdefgh', 'asdfghjkl', 'zxcvbnm']);

/** What is wrong with a new password, or null when it is fine. `names` are words it must not be built from (username, email). */
function passwordProblem(password, names = []) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 256) return 'Password must be between 8 and 256 characters';
  const lower = password.toLowerCase();
  const core = lower.replace(/^[^a-z]+|[^a-z]+$/g, ''); // "Password123!" -> "password"
  if (!core && /^\d+$/.test(password) && password.length < 12) return 'That password is too easy to guess: use more than digits';
  if (COMMON.has(core) || COMMON.has(lower) || new Set(lower).size < 4) return 'That password is too easy to guess: pick another one';
  if (names.some((n) => { const w = String(n || '').toLowerCase().split('@')[0]; return w.length >= 3 && (core === w || lower === w); })) {
    return 'The password must not be your username or email';
  }
  return null;
}

// Failed sign-ins per account, over all addresses. (The per-address limit alone lets many machines guess forever.) It never
// locks the real person out: an address this account has signed in from before is not held back.
const WINDOW_MS = 15 * 60 * 1000;
const maxFailures = () => Number(process.env.ACCOUNT_FAILED_LOGIN_MAX) || 50;
const failures = new Map(); // user id, or a name nobody has -> times of the last failures

function recent(userId) {
  const list = (failures.get(userId) || []).filter((at) => Date.now() - at < WINDOW_MS);
  if (list.length) failures.set(userId, list); else failures.delete(userId);
  return list;
}

function knownAddress(userId, ip) {
  return !!ip && !!getDb().prepare("SELECT 1 FROM audit_log WHERE user_id = ? AND ip_address = ? AND action IN ('auth.login', 'auth.register') LIMIT 1").get(userId, ip);
}

/** `who` is a user id, or the typed name when nobody has it: both get the same answers, so names cannot be collected this way. */
function tooManyFailures(who, ip) { return recent(who).length >= maxFailures() && !(typeof who === 'number' && knownAddress(who, ip)); }

/** Counts a try as failed before the password is checked, so tries sent at the same moment see each other. null = too many. */
function beginAttempt(who, ip) {
  if (tooManyFailures(who, ip)) return null;
  if (failures.size > 10000) for (const key of failures.keys()) if (typeof key === 'string') failures.delete(key); // made-up names must not fill the memory
  const at = Date.now();
  failures.set(who, [...recent(who), at].slice(-1000));
  return { succeeded() { const list = recent(who); const i = list.indexOf(at); if (i !== -1) list.splice(i, 1); } };
}

/** The password of somebody who is already signed in, with the same brake as at sign-in: 'ok', 'wrong' or 'limited'. */
async function checkOwnPassword(row, password, ip) {
  const attempt = beginAttempt(row.id, ip);
  if (!attempt) return 'limited';
  if (typeof password !== 'string' || !await bcrypt.compare(password, row.password_hash)) return 'wrong';
  attempt.succeeded();
  return 'ok';
}

// Wrong phone codes (twoFactorService) are counted apart: whoever types one already has the password, and there are only a million.
// An address the person has used before gets more tries, so a stranger cannot lock them out, but not endless ones.
const MAX_WRONG_CODES = 10;
const MAX_WRONG_CODES_KNOWN = 20;
const wrongCodes = new Map(); // user id -> times
const recentCodes = (userId) => (wrongCodes.get(userId) || []).filter((at) => Date.now() - at < WINDOW_MS);
function recordWrongCode(userId) { wrongCodes.set(userId, [...recentCodes(userId), Date.now()]); }
function tooManyCodes(userId, ip) {
  const wrong = recentCodes(userId).length;
  return wrong >= MAX_WRONG_CODES_KNOWN || (wrong >= MAX_WRONG_CODES && !knownAddress(userId, ip));
}

module.exports = { passwordProblem, checkOwnPassword, beginAttempt, tooManyFailures, recordWrongCode, tooManyCodes };
