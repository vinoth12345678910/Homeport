// Phone-code sign-in, for your own account. Data and rules: services/twoFactorService.js.
//
//   POST   /auth/2fa/setup       { password }        a new key for your phone: { secret, uri }          (any signed-in user)
//   POST   /auth/2fa/enable      { code }            turn it on; answers with the backup codes, once    (any signed-in user)
//   POST   /auth/2fa/disable     { password, code }  turn it off                                        (any signed-in user)
//   POST   /auth/confirm         { password | code } before a dangerous action (services/confirmService.js)    (any signed-in user)
//   DELETE /members/:id/2fa                          turn it off for somebody who lost their phone      (members.manage)
//
// Wrong passwords and codes answer 400 or 403, never 401: the dashboard takes a 401 as "your session ended".

const express = require('express');
const { getDb } = require('../db');
const authMiddleware = require('../middleware/authMiddleware');
const { apiRateLimiter, accountRateLimiter } = require('../middleware/rateLimiter');
const authService = require('../services/authService');
const auditLogService = require('../services/auditLogService');
const sessionCookie = require('../services/sessionCookie');
const passwordService = require('../services/passwordService');
const trailService = require('../services/trailService');
const twoFactor = require('../services/twoFactorService');
const confirmService = require('../services/confirmService');
const personalKeyService = require('../services/personalKeyService');

const router = express.Router();
const guard = [authMiddleware, apiRateLimiter, accountRateLimiter];
const safely = (handler) => async (req, res) => {
  try { await handler(req, res); } catch (err) {
    console.error('Phone code error:', err);
    res.status(500).json({ message: 'Phone codes could not be changed' });
  }
};
const bodyOf = (req) => (req.body && typeof req.body === 'object' ? req.body : {});

/** The signed-in person's password, checked. Answers the request itself and returns false when it is not right. */
async function passwordIsRight(req, res) {
  const row = getDb().prepare('SELECT id, password_hash FROM users WHERE id = ?').get(req.user.id);
  if (!row) { res.status(400).json({ message: 'The API key has no phone codes. Sign in with your own account.' }); return false; }
  const checked = await passwordService.checkOwnPassword(row, bodyOf(req).password, trailService.clientIp(req));
  if (checked === 'limited') res.status(429).json({ message: 'Too many wrong passwords. Wait 15 minutes and try again.' });
  if (checked === 'wrong') res.status(400).json({ message: 'Your password is not right' });
  return checked === 'ok';
}

router.post('/auth/2fa/setup', guard, safely(async (req, res) => {
  if (!await passwordIsRight(req, res)) return;
  const key = twoFactor.propose(req.user.id);
  if (!key) return res.status(409).json({ message: 'Phone codes are already on. Turn them off first to use another phone.' });
  res.json(key);
}));

router.post('/auth/2fa/enable', guard, safely(async (req, res) => {
  if (twoFactor.isEnabled(req.user.id)) return res.status(409).json({ message: 'Phone codes are already on' });
  const codes = twoFactor.enable(req.user.id, bodyOf(req).code);
  if (!codes) return res.status(400).json({ message: 'That code is not right. Wait for a new one on your phone and try again.' });
  // Whoever else is signed in as this person never showed a code
  authService.endAllSessions(req.user.id);
  const hadKey = personalKeyService.remove(req.user.id);
  const { accessToken, refreshToken } = authService.startSession(req.user);
  sessionCookie.set(req, res, refreshToken);
  auditLogService.log(req.user, 'auth.2fa_enable', 'user', req.user.id);
  res.json({ backup_codes: codes, api_key_deleted: hadKey, accessToken });
}));

router.post('/auth/2fa/disable', guard, safely(async (req, res) => {
  if (!await passwordIsRight(req, res)) return;
  if (!twoFactor.isEnabled(req.user.id)) return res.status(409).json({ message: 'Phone codes are not on' });
  const result = twoFactor.check(req.user.id, bodyOf(req).code, trailService.clientIp(req));
  if (result !== 'ok') return refuseCode(res, req.user, result);
  twoFactor.disable(req.user.id);
  auditLogService.log(req.user, 'auth.2fa_disable', 'user', req.user.id);
  res.json({ message: 'Phone codes are off' });
}));

router.post('/auth/confirm', guard, safely(async (req, res) => {
  if (!req.user.session) return res.status(400).json({ message: 'An API key cannot confirm. Sign in with your own account.' });
  if (twoFactor.isEnabled(req.user.id)) {
    const result = twoFactor.check(req.user.id, bodyOf(req).code, trailService.clientIp(req));
    if (result !== 'ok') return refuseCode(res, req.user, result);
  } else if (!await passwordIsRight(req, res)) return;
  auditLogService.log(req.user, 'auth.confirm', 'user', req.user.id);
  res.json({ token: confirmService.confirm(req.user.session) });
}));

router.delete('/members/:id/2fa', authMiddleware, apiRateLimiter, (req, res) => {
  const target = /^\d{1,9}$/.test(req.params.id) && getDb().prepare('SELECT id, username FROM users WHERE id = ?').get(Number(req.params.id));
  if (!target) return res.status(404).json({ message: 'Member not found' });
  // Or a stolen session could do without the password and the code that turning it off needs
  if (target.id === req.user.id) return res.status(400).json({ message: 'Turn off your own phone codes in Settings' });
  if (!twoFactor.disable(target.id)) return res.status(409).json({ message: 'This person does not use phone codes' });
  auditLogService.log(req.user, 'member.2fa_reset', 'user', target.id, { username: target.username });
  res.json({ message: `Phone codes are off for ${target.username}` });
});

/** Answer a sign-in or a change whose code was refused, and leave a trace: whoever got this far knew the password. */
function refuseCode(res, user, result) {
  auditLogService.log(user, 'auth.2fa_failed', 'user', user.id, { result: 'denied', reason: result });
  if (result === 'limited') return res.status(429).json({ message: 'Too many wrong codes. Wait 15 minutes and try again.' });
  return res.status(403).json({ message: 'That code is not right, or it was already used. Wait for a new one on your phone and try again.' });
}

module.exports = { router, refuseCode };
