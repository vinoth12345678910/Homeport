//   POST   /auth/api-key   a new key for yourself; replaces the old one, shown once   (asks to confirm every time)
//   DELETE /auth/api-key   delete it                                                  (any signed-in user)
const express = require('express');
const authMiddleware = require('../middleware/authMiddleware');
const { apiRateLimiter } = require('../middleware/rateLimiter');
const auditLogService = require('../services/auditLogService');
const personalKeyService = require('../services/personalKeyService');

const router = express.Router();

router.post('/auth/api-key', authMiddleware, apiRateLimiter, (req, res) => {
  const key = personalKeyService.create(req.user.id);
  if (!key) return res.status(400).json({ message: 'The server key belongs to nobody. Sign in with your own account.' });
  auditLogService.log(req.user, 'auth.api_key_create', 'user', req.user.id);
  res.status(201).json({ api_key: key });
});

router.delete('/auth/api-key', authMiddleware, apiRateLimiter, (req, res) => {
  if (!personalKeyService.remove(req.user.id)) return res.status(404).json({ message: 'You have no API key' });
  auditLogService.log(req.user, 'auth.api_key_delete', 'user', req.user.id);
  res.json({ message: 'API key deleted' });
});

module.exports = router;
