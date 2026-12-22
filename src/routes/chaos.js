
const express = require('express');
const authMiddleware = require('../middleware/authMiddleware');
const { apiRateLimiter } = require('../middleware/rateLimiter');
const { validateRepoName } = require('../middleware/validateInput');
const chaosService = require('../services/chaosService');

const router = express.Router();

const STATUS_BY_CODE = { INVALID: 400, DISABLED: 403, BUSY: 409, QUARANTINED: 409, COOLDOWN: 429, NO_CONTAINER: 404 };

function isOwnerOrAdmin(repoName, user) {
  return require('../services/accessService').hasAppAccess(user, repoName);
}

function guard(req, res) {
  const { repoName } = req.params;
  if (!validateRepoName(repoName)) { res.status(400).json({ message: 'Invalid repository name' }); return false; }
  if (!isOwnerOrAdmin(repoName, req.user)) { res.status(404).json({ message: 'App not found' }); return false; }
  return true;
}

router.post('/apps/:repoName/chaos', authMiddleware, apiRateLimiter, (req, res) => {
  if (!guard(req, res)) return;
  if (process.env.CHAOS_DRILL !== '1') return res.status(403).json({ message: 'Chaos drill is disabled on this server' });
  if (!req.body || req.body.confirm !== true) {
    return res.status(400).json({ message: 'Send { "confirm": true }: this really takes the app down until it recovers' });
  }
  try {
    const started = chaosService.runDrill(req.params.repoName, req.user);
    res.status(202).json({
      message: 'Drill started: the app was killed. Poll the drill for the timeline.',
      ...started,
      poll: `/apps/${req.params.repoName}/chaos/${started.drill_id}`,
    });
  } catch (err) {
    if (err instanceof chaosService.ChaosError) return res.status(STATUS_BY_CODE[err.code] || 400).json({ message: err.message, code: err.code });
    res.status(500).json({ message: 'Could not start the drill' });
  }
});

router.get('/apps/:repoName/chaos/:drillId', authMiddleware, apiRateLimiter, (req, res) => {
  if (!guard(req, res)) return;
  try {
    const drill = chaosService.getDrill(req.params.repoName, req.params.drillId);
    if (!drill) return res.status(404).json({ message: 'Drill not found' });
    res.json(drill);
  } catch (err) {
    res.status(500).json({ message: 'Could not read the drill' });
  }
});

module.exports = router;
