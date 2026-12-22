const express = require('express');
const bcrypt = require('bcrypt');
const { getDb } = require('../db');
const authService = require('../services/authService');
const auditLogService = require('../services/auditLogService');
const confirmService = require('../services/confirmService');
const inviteService = require('../services/inviteService');
const setupCode = require('../services/setupCode');
const accessService = require('../services/accessService');
const authMiddleware = require('../middleware/authMiddleware');
const passwordService = require('../services/passwordService');
const personalKeyService = require('../services/personalKeyService');
const sessionCookie = require('../services/sessionCookie');
const trailService = require('../services/trailService');
const twoFactor = require('../services/twoFactorService');
const { refuseCode } = require('./twoFactor');
const { apiRateLimiter, loginRateLimiter, accountRateLimiter } = require('../middleware/rateLimiter');

const router = express.Router();
const RESERVED_NAMES = ['server-key', 'system'];
// Compared against when the username is unknown, so that answer takes as long as a wrong password.
const NO_USER_HASH = bcrypt.hashSync(authService.generateApiKey(), 12);

router.get('/auth/signup-status', apiRateLimiter, (req, res) => {
  res.json(inviteService.signupStatus());
});

router.post('/auth/register', apiRateLimiter, async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const { username, email, password } = body;
    if (typeof username !== 'string' || typeof email !== 'string' || typeof password !== 'string' || !username.trim() || !email.trim() || !password) {
      return res.status(400).json({ message: 'username, email, and password are required' });
    }
    if (RESERVED_NAMES.includes(username.trim().toLowerCase())) return res.status(400).json({ message: 'That username is used by the server itself. Pick another one.' });
    const weak = passwordService.passwordProblem(password, [username, email]);
    if (weak) return res.status(400).json({ message: weak });

    const db = getDb();
    const signup = inviteService.signupDecision(body.invite, body.setup_code);
    if (!signup.allowed) return res.status(403).json({ message: signup.message });

    const existing = db.prepare('SELECT id FROM users WHERE username = ? OR email = ?').get(username, email);
    if (existing) {
      return res.status(409).json({ message: 'Username or email already exists' });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    let result;
    try {
      result = db.transaction(() => {
        if (!signup.invite && signup.role === 'owner' && !setupCode.needed()) {
          throw new inviteService.InviteError('Sign-up is by invitation. Ask your organization owner for an invite link.');
        }
        const r = db.prepare(
          'INSERT INTO users (username, email, password_hash, role) VALUES (?, ?, ?, ?)'
        ).run(username, email, passwordHash, signup.role);
        if (signup.invite) inviteService.consumeInvite(db, signup.invite, r.lastInsertRowid);
        return r;
      })();
    } catch (err) {
      if (err instanceof inviteService.InviteError) return res.status(403).json({ message: err.message });
      throw err;
    }

    if (signup.role === 'owner') setupCode.clear();
    const user = { id: result.lastInsertRowid, username, role: signup.role };
    const { accessToken, refreshToken } = authService.startSession(user);

    sessionCookie.set(req, res, refreshToken);

    auditLogService.log(user, 'auth.register', 'user', user.id, { username });

    res.status(201).json({
      accessToken,
      user: { id: user.id, username, email, role: signup.role },
    });
  } catch (err) {
    console.error('Register error:', err);
    res.status(500).json({ message: 'Registration failed' });
  }
});

router.post('/auth/login', apiRateLimiter, loginRateLimiter, async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const { username, password } = body;
    if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
      return res.status(400).json({ message: 'username and password are required' });
    }

    const db = getDb();
    const row = db.prepare('SELECT * FROM users WHERE username = ? OR email = ?').get(username, username);
    const who = row ? row.id : `name:${username.toLowerCase().slice(0, 200)}`;
    const attempt = passwordService.beginAttempt(who, trailService.clientIp(req));
    if (!attempt) {
      return res.status(429).json({ message: 'Too many failed sign-ins for this account. Wait 15 minutes, or sign in from a place you used before.' });
    }

    const valid = await bcrypt.compare(password, row ? row.password_hash : NO_USER_HASH) && !!row;
    if (!valid) {
      return res.status(401).json({ message: 'Invalid credentials' });
    }

    attempt.succeeded();

    // The password may have been changed while this was being checked: then the old one opens nothing any more
    const now = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(row.id);
    if (!now || now.password_hash !== row.password_hash) return res.status(401).json({ message: 'Invalid credentials' });

    const user = { id: row.id, username: row.username, role: row.role };
    if (twoFactor.isEnabled(row.id)) {
      if (typeof body.code !== 'string' || !body.code.trim()) {
        auditLogService.log(user, 'auth.2fa_asked', 'user', user.id);
        return res.json({ two_factor_required: true, message: 'Enter the 6-digit code from your authenticator app' });
      }
      const result = twoFactor.check(row.id, body.code, trailService.clientIp(req));
      if (result !== 'ok') return refuseCode(res, user, result);
    }
    const { accessToken, refreshToken } = authService.startSession(user);

    sessionCookie.set(req, res, refreshToken);

    auditLogService.log(user, 'auth.login', 'user', user.id, { username });

    res.json({
      accessToken,
      user: { id: row.id, username: row.username, email: row.email, role: accessService.normalizeRole(row.role) },
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ message: 'Login failed' });
  }
});

// Change your own password. Every other session ends at once; this browser gets a new one.
router.post('/auth/password', authMiddleware, apiRateLimiter, accountRateLimiter, async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const { current_password: current, new_password: wanted } = body;
    if (typeof current !== 'string' || typeof wanted !== 'string') return res.status(400).json({ message: 'current_password and new_password are required' });
    const db = getDb();
    const row = db.prepare('SELECT id, username, email, role, password_hash FROM users WHERE id = ?').get(req.user.id);
    if (!row) return res.status(400).json({ message: 'The API key has no password' });
    const checked = await passwordService.checkOwnPassword(row, current, trailService.clientIp(req));
    if (checked === 'limited') return res.status(429).json({ message: 'Too many wrong passwords. Wait 15 minutes and try again.' });
    if (checked !== 'ok') return res.status(400).json({ message: 'Your current password is not right' });
    const weak = passwordService.passwordProblem(wanted, [row.username, row.email]);
    if (weak) return res.status(400).json({ message: weak });
    if (wanted === current) return res.status(400).json({ message: 'Pick a password you do not use now' });

    const hash = await bcrypt.hash(wanted, 12);
    // Only if it is still the password that was checked: another change may have come first
    const { changes } = db.prepare("UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ? AND password_hash = ?").run(hash, row.id, row.password_hash);
    if (!changes) return res.status(400).json({ message: 'Your current password is not right' });
    authService.endAllSessions(row.id);
    const hadKey = personalKeyService.remove(row.id);
    // Whoever knew the old password could have connected their own central account to sign in with later
    const central = require('../services/centralService');
    const hadCentral = !!central.connectedAccount(row.id);
    if (hadCentral) central.disconnectAccount(row.id);
    const user = { id: row.id, username: row.username, role: row.role };
    const { accessToken, refreshToken } = authService.startSession(user);
    sessionCookie.set(req, res, refreshToken);
    auditLogService.log(user, 'auth.password_change', 'user', user.id);
    res.json({ message: 'Password changed. Every other session was signed out.', central_disconnected: hadCentral, api_key_deleted: hadKey, accessToken });
  } catch (err) {
    console.error('Password change error:', err);
    res.status(500).json({ message: 'Could not change the password' });
  }
});

router.post('/auth/refresh', sessionCookie.sameSiteOnly, apiRateLimiter, (req, res) => {
  try {
    const token = sessionCookie.read(req);
    if (!token) {
      return res.status(401).json({ message: 'No refresh token' });
    }

    const decoded = authService.verifyRefreshToken(token);
    if (!decoded) {
      return res.status(401).json({ message: 'Invalid or expired refresh token' });
    }

    const db = getDb();
    const row = db.prepare('SELECT id, username, role FROM users WHERE id = ?').get(decoded.id);
    if (!row) {
      return res.status(401).json({ message: 'User not found' });
    }

    authService.revokeRefreshToken(token);
    const user = { id: row.id, username: row.username, role: row.role };
    const { accessToken, refreshToken } = authService.startSession(user, decoded.sid);

    sessionCookie.set(req, res, refreshToken);

    res.json({ accessToken });
  } catch (err) {
    console.error('Refresh error:', err);
    res.status(500).json({ message: 'Token refresh failed' });
  }
});

router.post('/auth/logout', sessionCookie.sameSiteOnly, apiRateLimiter, (req, res) => {
  try {
    const token = sessionCookie.read(req);
    if (token) {
      const session = authService.verifyRefreshToken(token);
      if (session) confirmService.forget(session.sid);
      authService.revokeRefreshToken(token);
    }

    sessionCookie.clear(req, res);
    res.json({ message: 'Logged out' });
  } catch (err) {
    console.error('Logout error:', err);
    res.status(500).json({ message: 'Logout failed' });
  }
});

module.exports = router;
