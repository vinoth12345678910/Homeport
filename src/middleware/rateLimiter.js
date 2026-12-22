const rateLimit = require('express-rate-limit');
const { ipKeyGenerator } = rateLimit;

function logRateLimit(req, res, next) {
  const msg = 'Too many requests';
  console.warn(`[RATE_LIMIT] ${req.method} ${req.originalUrl} from ${req.ip}`);
  res.status(429).json({ message: msg });
}

const webhookRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  handler: logRateLimit,
});

const apiRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: Number(process.env.API_RATE_LIMIT_MAX) || 60,
  standardHeaders: true,
  legacyHeaders: false,
  handler: logRateLimit,
});

// The CLI asks every few seconds while it waits for the browser: apart, so it does not use up the dashboard's requests.
const cliRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  handler: logRateLimit,
});

const loginMax = Number(process.env.LOGIN_RATE_LIMIT_MAX) || (Number(process.env.API_RATE_LIMIT_MAX) > 100 ? Number(process.env.API_RATE_LIMIT_MAX) : 20);
const loginRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: loginMax,
  keyGenerator: (req) => `${ipKeyGenerator(req.ip)}:${String((req.body && req.body.username) || '').toLowerCase()}`,
  standardHeaders: true,
  legacyHeaders: false,
  handler: logRateLimit,
});

// Routes that check the password of somebody who is already signed in: counted per account and address (loginRateLimiter goes
// by the username in the body, which the caller picks). Not per account alone: a stolen session could then use up the tries of the
// person who wants to change the password. Goes after authMiddleware.
const accountRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: loginMax,
  keyGenerator: (req) => `${ipKeyGenerator(req.ip)}:user:${req.user.id}`,
  standardHeaders: true,
  legacyHeaders: false,
  handler: logRateLimit,
});

module.exports = { webhookRateLimiter, apiRateLimiter, cliRateLimiter, loginRateLimiter, accountRateLimiter };
