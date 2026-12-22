//   POST /auth/cli/start   { device }        the CLI asks for a code                       (public)
//   POST /auth/cli/poll    { device_code }   the CLI waits for the answer                  (public)
//   GET  /auth/cli/:code                     what the Allow page shows                     (any signed-in user)
//   POST /auth/cli/:code   { allow }         Allow or Deny                                 (any signed-in user)
const express = require('express');
const { getDb } = require('../db');
const authMiddleware = require('../middleware/authMiddleware');
const { apiRateLimiter, cliRateLimiter } = require('../middleware/rateLimiter');
const accessService = require('../services/accessService');
const authService = require('../services/authService');
const auditLogService = require('../services/auditLogService');
const cliLogin = require('../services/cliLoginService');
const sessionCookie = require('../services/sessionCookie');
const trailService = require('../services/trailService');

const router = express.Router();
const GONE = { message: 'This code is not valid any more. Run the login command again.' };

router.post('/auth/cli/start', cliRateLimiter, (req, res) => {
  res.json(cliLogin.start(req.body && req.body.device, trailService.clientIp(req)));
});

router.post('/auth/cli/poll', cliRateLimiter, (req, res) => {
  const { state, userId, decidedAt, device } = cliLogin.poll(req.body && req.body.device_code);
  if (state !== 'allowed') return res.json({ state });
  const user = getDb().prepare('SELECT id, username, role, sessions_from FROM users WHERE id = ?').get(userId);
  // Allowed by a session that a password change or new phone codes have ended since
  if (!user || decidedAt < (user.sessions_from || 0)) return res.json({ state: 'denied' });
  const { accessToken, refreshToken } = authService.startSession(user);
  sessionCookie.set(req, res, refreshToken);
  // Not "auth.login": that would make this address a known one, which gets more password tries
  auditLogService.log(user, 'auth.cli_login', 'user', user.id, { device });
  res.json({ state, accessToken, user: { id: user.id, username: user.username, role: accessService.normalizeRole(user.role) } });
});

router.get('/auth/cli/:code', authMiddleware, apiRateLimiter, (req, res) => {
  const found = cliLogin.describe(req.params.code);
  if (!found) return res.status(404).json(GONE);
  res.json(found);
});

router.post('/auth/cli/:code', authMiddleware, apiRateLimiter, (req, res) => {
  if (!req.user.session) return res.status(400).json({ message: 'Sign in with your own account to allow this' });
  const allow = !!req.body && req.body.allow === true;
  const done = cliLogin.decide(req.params.code, req.user.id, allow);
  if (!done) return res.status(404).json(GONE);
  auditLogService.log(req.user, allow ? 'auth.cli_allow' : 'auth.cli_deny', 'user', req.user.id, { device: done.device });
  res.json({ message: allow ? 'Allowed' : 'Denied' });
});

module.exports = router;
