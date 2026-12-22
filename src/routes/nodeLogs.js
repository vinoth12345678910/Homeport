
const express = require('express');
const { apiRateLimiter } = require('../middleware/rateLimiter');
const nodeLogService = require('../services/nodeLogService');

const router = express.Router();

router.get('/nodelogs', apiRateLimiter, (req, res) => {
  try { res.json(nodeLogService.list(req.query)); } catch (err) { res.status(500).json({ message: 'Failed to read node logs' }); }
});

router.get('/nodelogs/summary', apiRateLimiter, (req, res) => {
  try { res.json(nodeLogService.summary()); } catch (err) { res.status(500).json({ message: 'Failed to read node logs' }); }
});

router.get('/nodelogs/download', apiRateLimiter, (req, res) => {
  try {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="homeport-node-logs-${new Date().toISOString().slice(0, 10)}.log"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(nodeLogService.download(req.query));
  } catch (err) { res.status(500).json({ message: 'Failed to export node logs' }); }
});

router.post('/nodelogs/collect', apiRateLimiter, async (req, res) => {
  try { res.json(await nodeLogService.collect()); } catch (err) { res.status(500).json({ message: 'Collection failed' }); }
});

module.exports = router;
