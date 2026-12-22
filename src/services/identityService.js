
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
    return { user: { ...user, session: decoded.sid } };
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

module.exports = { authenticate };
