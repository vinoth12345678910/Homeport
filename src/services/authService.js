const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { getDb } = require('../db');

const ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || crypto.randomBytes(64).toString('hex');
const REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || crypto.randomBytes(64).toString('hex');
const ACCESS_EXPIRY = '15m';
const REFRESH_EXPIRY_DAYS = 7;

const newSessionId = () => crypto.randomBytes(16).toString('hex');

function generateAccessToken(user, sid = newSessionId()) {
  // Never dated before the person's last password change: tokens from before it (also in the same second) are refused
  const row = getDb().prepare('SELECT sessions_from FROM users WHERE id = ?').get(user.id);
  const iat = Math.max(Math.floor(Date.now() / 1000), (row && row.sessions_from) || 0);
  return jwt.sign(
    { id: user.id, username: user.username, role: user.role, sid, iat },
    ACCESS_SECRET,
    { expiresIn: ACCESS_EXPIRY }
  );
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function generateRefreshToken(user, sid = newSessionId()) {
  const token = jwt.sign(
    { id: user.id, username: user.username, sid, jti: crypto.randomBytes(16).toString('hex') },
    REFRESH_SECRET,
    { expiresIn: `${REFRESH_EXPIRY_DAYS}d` }
  );

  const db = getDb();
  const expiresAt = new Date(Date.now() + REFRESH_EXPIRY_DAYS * 86400000).toISOString();
  db.prepare('INSERT INTO refresh_tokens (user_id, token, expires_at) VALUES (?, ?, ?)').run(user.id, hashToken(token), expiresAt);

  return token;
}

/** Both tokens of one sign-in. They share a session id, which a refresh keeps. */
function startSession(user, sid = newSessionId()) {
  return { accessToken: generateAccessToken(user, sid), refreshToken: generateRefreshToken(user, sid) };
}

function verifyAccessToken(token) {
  try {
    return jwt.verify(token, ACCESS_SECRET);
  } catch {
    return null;
  }
}

function verifyRefreshToken(token) {
  try {
    const decoded = jwt.verify(token, REFRESH_SECRET);
    const db = getDb();
    const row = db.prepare('SELECT id FROM refresh_tokens WHERE token = ? OR token = ?').get(hashToken(token), token);
    if (!row) return null;
    return decoded;
  } catch {
    return null;
  }
}

function revokeRefreshToken(token) {
  const db = getDb();
  db.prepare('DELETE FROM refresh_tokens WHERE token = ? OR token = ?').run(hashToken(token), token);
}

function revokeAllUserTokens(userId) {
  const db = getDb();
  db.prepare('DELETE FROM refresh_tokens WHERE user_id = ?').run(userId);
}

/** Sign this person out everywhere, at once. */
function endAllSessions(userId) {
  getDb().prepare('UPDATE users SET sessions_from = ? WHERE id = ?').run(Math.floor(Date.now() / 1000) + 1, userId);
  revokeAllUserTokens(userId);
}

function generateApiKey() {
  return crypto.randomBytes(32).toString('hex');
}

module.exports = {
  hashToken,
  startSession,
  generateAccessToken,
  generateRefreshToken,
  verifyAccessToken,
  verifyRefreshToken,
  revokeRefreshToken,
  revokeAllUserTokens,
  endAllSessions,
  generateApiKey,
};
