
const express = require('express');
const path = require('path');
const { spawn } = require('child_process');
const authMiddleware = require('../middleware/authMiddleware');
const { apiRateLimiter } = require('../middleware/rateLimiter');
const { validateRepoName } = require('../middleware/validateInput');
const quarantineService = require('../services/quarantineService');

const router = express.Router();

const STATUS_BY_CODE = { INVALID: 400, ALREADY: 409, NOT_QUARANTINED: 409, NO_CONTAINER: 404 };

function isOwnerOrAdmin(repoName, user) {
  return require('../services/accessService').hasAppAccess(user, repoName);
}

function guard(req, res) {
  const { repoName } = req.params;
  if (!validateRepoName(repoName)) { res.status(400).json({ message: 'Invalid repository name' }); return false; }
  if (!isOwnerOrAdmin(repoName, req.user)) { res.status(404).json({ message: 'App not found' }); return false; }
  return true;
}

function fail(res, err) {
  if (err instanceof quarantineService.QuarantineError) return res.status(STATUS_BY_CODE[err.code] || 400).json({ message: err.message });
  return res.status(500).json({ message: 'Quarantine operation failed' });
}

router.post('/apps/:repoName/quarantine', authMiddleware, apiRateLimiter, (req, res) => {
  if (!guard(req, res)) return;
  const reason = req.body && req.body.reason;
  if (reason !== undefined && typeof reason !== 'string') return res.status(400).json({ message: 'reason must be a string' });
  try {
    const result = quarantineService.quarantine(req.params.repoName, { reason, user: req.user });
    res.status(result.contained ? 200 : 500).json({
      message: result.contained ? 'App quarantined' : 'Evidence saved but the app could not be contained',
      ...result,
    });
  } catch (err) {
    fail(res, err);
  }
});

router.post('/apps/:repoName/quarantine/release', authMiddleware, apiRateLimiter, (req, res) => {
  if (!guard(req, res)) return;
  try {
    const result = quarantineService.release(req.params.repoName, { user: req.user });
    res.status(result.released ? 200 : 500).json({ message: result.released ? 'Quarantine released' : 'Could not bring the app back; it is still quarantined', ...result });
  } catch (err) {
    fail(res, err);
  }
});

router.get('/apps/:repoName/quarantine', authMiddleware, apiRateLimiter, (req, res) => {
  if (!guard(req, res)) return;
  try {
    res.json(quarantineService.getStatus(req.params.repoName));
  } catch (err) {
    fail(res, err);
  }
});

router.get('/apps/:repoName/quarantine/evidence', authMiddleware, apiRateLimiter, (req, res) => {
  if (!guard(req, res)) return;
  let dir;
  try { dir = quarantineService.evidencePath(req.params.repoName); } catch (err) { return fail(res, err); }
  if (!dir) return res.status(404).json({ message: 'No evidence for this app' });

  const tar = spawn('tar', ['-czf', '-', '-C', dir, '.'], { stdio: ['ignore', 'pipe', 'ignore'] });
  res.setHeader('Content-Type', 'application/gzip');
  res.setHeader('Content-Disposition', `attachment; filename="quarantine-${req.params.repoName}-${path.basename(dir)}.tar.gz"`);
  tar.stdout.pipe(res);
  tar.on('error', () => { if (!res.headersSent) res.status(500).json({ message: 'Could not build the evidence bundle' }); else res.end(); });
  res.on('close', () => tar.kill());
});

module.exports = router;
