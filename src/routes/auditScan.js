
const express = require('express');
const { apiRateLimiter } = require('../middleware/rateLimiter');
const auditScanService = require('../services/auditScanService');

const router = express.Router();

router.post('/audit-scan', apiRateLimiter, async (req, res) => {
  try { res.json(await auditScanService.runScan(req.user)); } catch (err) { res.status(500).json({ message: `Scan failed: ${err.message}` }); }
});
router.get('/audit-scan/latest', apiRateLimiter, (req, res) => {
  try { res.json(auditScanService.latest()); } catch (err) { res.status(500).json({ message: 'Failed to read the last scan' }); }
});
router.get('/audit-scan/history', apiRateLimiter, (req, res) => {
  try { res.json(auditScanService.history()); } catch (err) { res.status(500).json({ message: 'Failed to read scan history' }); }
});

module.exports = router;
