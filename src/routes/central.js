// Central account: link this server to a Sentinel account and sign in with it.
//
//   GET    /central/public                 { linked } for the login page: show "Sign in with your Sentinel account"?   (public)
//   GET    /central/status                 link status                                                                  (any signed-in user)
//   POST   /central/link/start             { central?, name?, url? } ask for a link code                                (settings.manage)
//   POST   /central/link/poll              has the code been approved?                                                  (settings.manage)
//   DELETE /central                        unlink this server                                                           (settings.manage)
//   POST   /central/connect                connect MY central account to MY user: returns { url } to go to              (any signed-in user)
//   DELETE /central/connect                disconnect it again                                                          (any signed-in user)
//   GET    /central/start                  begin "sign in with your Sentinel account" (redirects)                       (public)
//   GET    /central/callback               where the control plane sends the browser back to                            (public, token + state checked)

const express = require('express');
const authMiddleware = require('../middleware/authMiddleware');
const { apiRateLimiter } = require('../middleware/rateLimiter');
const authService = require('../services/authService');
const auditLogService = require('../services/auditLogService');
const central = require('../services/centralService');

const router = express.Router();
const CODE = { NOT_LINKED: 409, ALREADY_LINKED: 409, NO_CENTRAL: 400, INVALID: 400, CENTRAL: 502, STATE: 400 }; // never 401: that would sign the person out
const fail = (res, err) => {
  if (err instanceof central.CentralError) return res.status(CODE[err.code] || 400).json({ message: err.message });
  console.error('Central error:', err);
  return res.status(500).json({ message: 'Central account request failed' });
};

router.get('/central/public', apiRateLimiter, (req, res) => res.json({ linked: central.isLinked() }));

router.get('/central/status', authMiddleware, apiRateLimiter, (req, res) => {
  res.json({ ...central.status(), my_account: central.connectedAccount(req.user.id) });
});

router.post('/central/link/start', authMiddleware, apiRateLimiter, async (req, res) => {
  try {
    const b = req.body || {};
    const r = await central.startLink({ central: b.central, name: b.name, url: b.url });
    auditLogService.log(req.user, 'central.link.start', 'server', 'central', {});
    res.json(r);
  } catch (err) { fail(res, err); }
});

router.post('/central/link/poll', authMiddleware, apiRateLimiter, async (req, res) => {
  try {
    const r = await central.pollLink();
    if (r.state === 'linked') auditLogService.log(req.user, 'central.link', 'server', 'central', {});
    res.json({ ...r, status: central.status() });
  } catch (err) { fail(res, err); }
});

router.delete('/central', authMiddleware, apiRateLimiter, async (req, res) => {
  try {
    await central.unlink();
    auditLogService.log(req.user, 'central.unlink', 'server', 'central', {});
    res.json({ message: 'Unlinked' });
  } catch (err) { fail(res, err); }
});

const { setState, readState, clearState } = require('../services/sessionCookie');

router.post('/central/connect', authMiddleware, apiRateLimiter, (req, res) => {
  try {
    if (!req.user.id) return res.status(400).json({ message: 'Sign in with a local account first' });
    const { state, url } = central.beginConnect(req.user.id);
    setState(req, res, 'central_state', state, '/central');
    res.json({ url });
  } catch (err) { fail(res, err); }
});

router.delete('/central/connect', authMiddleware, apiRateLimiter, (req, res) => {
  central.disconnectAccount(req.user.id);
  auditLogService.log(req.user, 'central.disconnect', 'user', req.user.id, {});
  res.json({ message: 'Disconnected' });
});

router.get('/central/start', apiRateLimiter, (req, res) => {
  try {
    const { state, url } = central.beginLogin();
    setState(req, res, 'central_state', state, '/central');
    res.redirect(url);
  } catch (err) { res.redirect(`/login?central=${encodeURIComponent(err.message)}`); }
});

router.get('/central/callback', apiRateLimiter, (req, res) => {
  try {
    const r = central.finishCallback({ token: req.query.token, linkToken: req.query.link_token, state: String(req.query.state || ''), cookieState: readState(req, 'central_state') });
    clearState(req, res, 'central_state', '/central');
    if (r.intent === 'link') {
      auditLogService.log({ id: r.userId }, 'central.connect', 'user', r.userId, {});
      return res.redirect('/admin/central?connected=1');
    }
    const user = { id: r.user.id, username: r.user.username, role: r.user.role };
    require('../services/sessionCookie').set(req, res, authService.generateRefreshToken(user));
    auditLogService.log(user, 'auth.login', 'user', user.id, { via: 'central' });
    res.redirect('/dashboard');
  } catch (err) {
    clearState(req, res, 'central_state', '/central');
    res.redirect(`/login?central=${encodeURIComponent(err instanceof central.CentralError ? err.message : 'Sign-in failed')}`);
  }
});

module.exports = router;
