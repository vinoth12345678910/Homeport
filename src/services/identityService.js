
const crypto = require('crypto');
const config = require('../config');
const authService = require('./authService');
const accessService = require('./accessService');
const { getDb } = require('../db');

const INVALID_TOKEN = 'Invalid or expired token';

function authenticate(req) {
  const authHeader = req.headers['authorization'];
  const apiKey = req.headers['x-api-key'];

  if (authHeader && authHeader.startsWith('Bearer ')) {
    const decoded = authService.verifyAccessToken(authHeader.slice(7));
    if (!decoded || !decoded.sid) return { error: INVALID_TOKEN };
    const user = accessService.loadUser(decoded.id);
    if (!user || decoded.iat < user.sessions_from) return { error: INVALID_TOKEN }; // removed, or signed in before the password was changed
    return { user: { ...user, session: decoded.sid, signedInAt: decoded.iat } };
  }

  if (apiKey) {
    const keyBuf = Buffer.from(String(apiKey));
    const adminKeyBuf = Buffer.from(config.HOMEPORT_API_KEY);
    if (keyBuf.length === adminKeyBuf.length && crypto.timingSafeEqual(keyBuf, adminKeyBuf)) {
      return { user: { id: 0, username: 'server-key', role: 'owner', org_id: accessService.orgId() } };
    }
    const keyHash = authService.hashToken(apiKey);
    const row = getDb().prepare('SELECT id FROM users WHERE api_key = ?').get(keyHash);
    if (row) {
      const user = accessService.loadUser(row.id);
      if (user) return { user: { ...user, personalKey: true } };
    }
  }

  return { error: 'Authentication required' };
}

/** Is what opened a long request still good? (An access token that only ran out of time is: the client renews it.) */
function stillAllowed(req, repoName) {
  if (req.user.id === 0) return true; // the server key
  if (!accessService.hasAppAccessById(req.user.id, repoName)) return false;
  if (!req.user.session) return !authenticate(req).error;
  const user = accessService.loadUser(req.user.id);
  return !!user && req.user.signedInAt >= user.sessions_from;
}

/** Ends a log stream soon after the key, the session or the access behind it is gone. destroy, not end: a reader that stopped
 *  reading would keep an ended stream half open, and the next line written to it would throw. */
function watchStream(req, res, repoName) {
  const timer = setInterval(() => { if (!stillAllowed(req, repoName)) res.destroy(); }, Number(process.env.STREAM_CHECK_MS) || 10000);
  res.on('close', () => clearInterval(timer));
}

module.exports = { authenticate, watchStream };
