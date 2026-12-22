// Dangerous actions ask for the phone code (or the password) again, so a stolen session alone cannot do them.
//   'session'  once every two hours in each session
//   'fresh'    every time: a one-time token from POST /auth/confirm, sent back in the X-Confirm header
const crypto = require('crypto');
const twoFactor = require('./twoFactorService');

const SESSION_MS = 2 * 60 * 60 * 1000;
const TOKEN_MS = 5 * 60 * 1000;
const sessions = new Map(); // session id -> confirmed until
const tokens = new Map(); // one-time token -> { session, until }

function prune() {
  const now = Date.now();
  for (const [id, until] of sessions) if (until <= now) sessions.delete(id);
  for (const [id, t] of tokens) if (t.until <= now) tokens.delete(id);
}

function confirm(session) {
  prune();
  const token = crypto.randomBytes(24).toString('base64url');
  sessions.set(session, Date.now() + SESSION_MS);
  tokens.set(token, { session, until: Date.now() + TOKEN_MS });
  return token;
}

/** Signed out: nothing confirmed in that session counts any more. */
function forget(session) {
  sessions.delete(session);
  for (const [id, t] of tokens) if (t.session === session) tokens.delete(id);
}

function useToken(token, session) {
  const found = tokens.get(token);
  if (!found || found.session !== session) return false;
  tokens.delete(token);
  return found.until > Date.now();
}

/** The server key has no session and is never asked. Personal keys do not get this far (enforcePolicy). */
function missing(req, level) {
  const { session } = req.user;
  if (!session) return false;
  if (level === 'fresh') return !useToken(req.headers['x-confirm'], session);
  return !(sessions.get(session) > Date.now());
}

function ask(req, res) {
  const method = twoFactor.isEnabled(req.user.id) ? 'code' : 'password';
  return res.status(428).json({
    code: 'confirm_required', method,
    message: method === 'code' ? 'Enter a code from your authenticator app to continue' : 'Enter your password to continue',
  });
}

module.exports = { confirm, forget, missing, ask };
