const identityService = require('../services/identityService');

function authMiddleware(req, res, next) {
  const result = identityService.authenticate(req);
  if (result.error) return res.status(401).json({ message: result.error });
  req.user = result.user;
  return next();
}

module.exports = authMiddleware;
