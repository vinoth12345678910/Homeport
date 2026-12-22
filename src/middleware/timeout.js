const DEFAULT_TIMEOUT_MS = 60000;

function timeoutMs() {
  const n = parseInt(process.env.REQUEST_TIMEOUT_MS, 10);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_TIMEOUT_MS;
}

function timeoutMiddleware(req, res, next) {
  if (req.path.endsWith('/logs/stream')) return next();

  const timer = setTimeout(() => {
    if (!res.headersSent) {
      res.status(503).json({ message: 'Request timeout' });
    }
    req.destroy();
  }, timeoutMs());

  res.on('finish', () => clearTimeout(timer));
  res.on('close', () => clearTimeout(timer));
  next();
}

module.exports = timeoutMiddleware;
module.exports.DEFAULT_TIMEOUT_MS = DEFAULT_TIMEOUT_MS;
