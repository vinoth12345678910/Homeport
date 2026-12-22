// Signing in the command line through the browser: the CLI shows a short code, the person checks it on the /cli page
// (signed in there, with their phone code) and presses Allow. The password never passes through the terminal.
const crypto = require('crypto');
const { hashToken } = require('./authService');

const EXPIRES_SECONDS = 600;
const INTERVAL_SECONDS = 3;
const MAX_PENDING = 2000;
const MAX_PENDING_PER_ADDRESS = 50;
const LETTERS = 'BCDFGHJKLMNPQRSTVWXZ';
const requests = new Map(); // hash of the CLI's secret -> { userCode, device, ip, until, state, userId }

const cleanCode = (code) => String(code || '').toUpperCase().replace(/[^A-Z]/g, '');
const cleanDevice = (name) => (typeof name === 'string' ? name.replace(/[^\x20-\x7e]/g, '').trim().slice(0, 60) : '') || 'unknown computer';

function prune() {
  for (const [key, r] of requests) if (r.until <= Date.now()) requests.delete(key);
}

/** One address can only push out its own older requests, not everybody's. */
function makeRoom(ip) {
  const own = [...requests].filter(([, r]) => r.ip === ip).map(([key]) => key);
  if (own.length >= MAX_PENDING_PER_ADDRESS) requests.delete(own[0]);
  if (requests.size >= MAX_PENDING) requests.delete(requests.keys().next().value);
}

function start(device, ip) {
  prune();
  makeRoom(ip);
  const secret = crypto.randomBytes(32).toString('base64url');
  const letters = Array.from({ length: 8 }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join('');
  requests.set(hashToken(secret), { userCode: letters, device: cleanDevice(device), ip, until: Date.now() + EXPIRES_SECONDS * 1000, state: 'pending' });
  return { device_code: secret, user_code: `${letters.slice(0, 4)}-${letters.slice(4)}`, expires_in: EXPIRES_SECONDS, interval: INTERVAL_SECONDS };
}

function find(userCode) {
  prune();
  const wanted = cleanCode(userCode);
  return [...requests.values()].find((r) => r.userCode === wanted && r.state === 'pending') || null;
}

function describe(userCode) {
  const r = find(userCode);
  return r && { device: r.device, ip: r.ip };
}

function decide(userCode, userId, allow) {
  const r = find(userCode);
  if (!r) return null;
  Object.assign(r, { state: allow ? 'allowed' : 'denied', userId, decidedAt: Math.floor(Date.now() / 1000) });
  return { device: r.device };
}

/** What the CLI hears. An answer other than "pending" is given once. */
function poll(secret) {
  prune();
  const key = hashToken(secret);
  const r = requests.get(key);
  if (!r) return { state: 'expired' };
  if (r.state !== 'pending') requests.delete(key);
  return { state: r.state, userId: r.userId, decidedAt: r.decidedAt, device: r.device };
}

module.exports = { start, describe, decide, poll };
