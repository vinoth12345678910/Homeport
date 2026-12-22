
const express = require('express');
const { apiRateLimiter } = require('../middleware/rateLimiter');
const summaryService = require('../services/summaryService');

const router = express.Router();

router.get('/overview', apiRateLimiter, (req, res) => {
  try { res.json(summaryService.overview(req.user)); } catch (err) { res.status(500).json({ message: 'Failed to build the dashboard' }); }
});
router.get('/overview/admin', apiRateLimiter, (req, res) => {
  try { res.json(summaryService.adminOverview()); } catch (err) { res.status(500).json({ message: 'Failed to build the admin dashboard' }); }
});

module.exports = router;
