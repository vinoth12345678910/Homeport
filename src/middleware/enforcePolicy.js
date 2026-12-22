
const policy = require('../services/policy');
const accessService = require('../services/accessService');
const identityService = require('../services/identityService');
const auditLogService = require('../services/auditLogService');
const confirmService = require('../services/confirmService');
const { validateRepoName } = require('./validateInput');

const PAGE_PREFIXES = ['/_next', '/styles', '/dashboard', '/admin', '/login', '/cli', '/rollback', '/invite', '/tailwind.css', '/favicon'];

function isPageRequest(req) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  if (req.path === '/') return true;
  return PAGE_PREFIXES.some((p) => req.path === p || req.path.startsWith(`${p}/`) || req.path.startsWith(p + '.'));
}

function deny(req, res, status, message, detail) {
  if (status === 403 || status === 404) {
    const route = `${req.method} ${req.path}`.slice(0, 200);
    try {
      const trail = require('../services/trailService');
      trail.record({
        user: req.user,
        action: 'access.denied',
        app: detail && detail.app,
        result: 'denied',
        ip: trail.clientIp(req),
        resource: { type: 'route', id: route },
        detail: { route, permission: detail && detail.permission, role: detail && detail.role, status },
      });
    } catch {
      try { auditLogService.log(req.user, 'access.denied', 'route', route, { ...detail, status }); } catch {}
    }
  }
  return res.status(status).json({ message });
}

/** A key cannot show that its owner is there, and whoever found one must not be able to take over. */
function refuseKey(res) {
  return res.status(403).json({ code: 'api_key_refused', message: 'A personal API key cannot do this. Sign in and do it yourself.' });
}

function enforcePolicy(req, res, next) {
  const hit = policy.match(req.method, req.path);

  if (!hit) {
    if (isPageRequest(req)) return next();
    if (req.method === 'OPTIONS') return next();
    return res.status(403).json({ message: 'No access policy for this route' });
  }

  const { spec, params } = hit;
  if (spec === 'public') return next();

  const auth = identityService.authenticate(req);
  if (auth.error) return res.status(401).json({ message: auth.error });
  req.user = auth.user;
  if (spec === 'auth') return next();
  if (spec === 'person') return req.user.personalKey ? refuseKey(res) : next();

  let repo = null;
  if (spec.app) {
    try {
      repo = typeof spec.app === 'function' ? spec.app(req, params) : params[spec.app];
    } catch (err) {
      return res.status(500).json({ message: 'Could not check access' });
    }
    if (repo === policy.NOT_FOUND) return next();
    if (repo === null || repo === undefined) return res.status(404).json({ message: 'Not found' });
    if (!validateRepoName(repo)) return res.status(400).json({ message: 'Invalid repository name' });
  }

  const decision = spec.perm ? accessService.check(req.user, spec.perm, repo) : { allowed: true };
  if (!decision.allowed) {
    return deny(req, res, decision.status, decision.reason, { permission: spec.perm, app: repo, role: req.user.role });
  }
  const level = typeof spec.confirm === 'function' ? spec.confirm(req) : spec.confirm;
  if (level && req.user.personalKey) return refuseKey(res);
  if (level && confirmService.missing(req, level)) return confirmService.ask(req, res);
  return next();
}

module.exports = enforcePolicy;
module.exports.isPageRequest = isPageRequest;
