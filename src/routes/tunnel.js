
const express = require('express');
const { apiRateLimiter } = require('../middleware/rateLimiter');
const tunnelService = require('../services/tunnelService');

const router = express.Router();
const STATUS = { INVALID: 400, UNAVAILABLE: 409, NO_TARGET: 409, QUARANTINED: 409, FAILED: 502 };

router.get('/apps/:repoName/tunnel', apiRateLimiter, async (req, res) => {
  try { res.json(await tunnelService.status(req.params.repoName)); } catch (err) {
    res.status(STATUS[err.code] || 500).json({ message: err.message });
  }
});

router.post('/apps/:repoName/tunnel', apiRateLimiter, async (req, res) => {
  const body = req.body || {};
  if (body.update_url) {
    try { return res.json(await tunnelService.setPublicUrl(req.params.repoName, { public_url: body.public_url, user: req.user })); } catch (err) {
      return res.status(STATUS[err.code] || 500).json({ message: err.message });
    }
  }
  if (typeof body.enabled !== 'boolean') return res.status(400).json({ message: 'enabled must be true or false' });
  try {
    const out = body.enabled
      ? await tunnelService.start(req.params.repoName, {
          hours: body.hours,
          mode: body.mode || 'quick',
          token: body.token,
          public_url: body.public_url,
          user: req.user,
        })
      : await tunnelService.stop(req.params.repoName, { user: req.user, clear_token: Boolean(body.clear_token) });
    res.json(out);
  } catch (err) {
    res.status(STATUS[err.code] || 500).json({ message: err.message });
  }
});

module.exports = router;
