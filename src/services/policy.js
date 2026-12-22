
const deploymentService = require('./deploymentService');
const flightRecorder = require('./flightRecorder');
const { normalizeRole } = require('./accessService');

const NOT_FOUND = Symbol('not-found');
const { validateDeploymentId } = require('../middleware/validateInput');
const repoOfAutopsy = (req, p) => {
  if (!validateDeploymentId(p.id)) return NOT_FOUND;
  const a = flightRecorder.getAutopsy(p.id);
  return a ? a.repo_name : NOT_FOUND;
};
const repoOfDeployment = (key) => (req, p) => {
  if (!validateDeploymentId(p[key])) return NOT_FOUND;
  const d = deploymentService.read(p[key]);
  return d ? d.repo_name : NOT_FOUND;
};

const app = (perm, extra) => Object.assign({ perm, app: 'repoName' }, extra || {});
const org = (perm, extra) => ({ perm, ...extra });
const CONFIRM = { confirm: 'session' };
const CONFIRM_ALWAYS = { confirm: 'fresh' };
const CONFIRM_ROLE = { confirm: (req) => (normalizeRole(req.body && req.body.role) === 'owner' ? 'fresh' : 'session') };

// 'public', 'auth' (anybody signed in, also with a key) or 'person' (not with a personal key: it is about how you sign in)
const TABLE = [
  ['POST', '/webhook', 'public'],
  ['GET', '/health', 'public'],
  ['GET', '/api-docs', 'public'],
  ['POST', '/auth/register', 'public'],
  ['POST', '/auth/login', 'public'],
  ['POST', '/auth/refresh', 'public'],
  ['POST', '/auth/logout', 'public'],
  ['POST', '/auth/cli/start', 'public'],
  ['POST', '/auth/cli/poll', 'public'],
  ['GET', '/auth/cli/:code', 'person'],
  ['POST', '/auth/cli/:code', 'person'],
  ['GET', '/central/public', 'public'],
  ['GET', '/central/start', 'public'],
  ['GET', '/central/callback', 'public'],
  ['GET', '/auth/signup-status', 'public'],
  ['GET', '/auth/github', 'public'],
  ['GET', '/auth/github/callback', 'public'],
  ['GET', '/invites/:token', 'public'],
  ['GET', '/rollback-links/:token', 'public'],
  ['POST', '/rollback-links/:token', 'public'],
  ['GET', '/status/:repoName', 'public'],

  ['GET', '/users/me', 'auth'],
  ['POST', '/auth/password', 'person'],                             // your own password; the current one is checked inside
  ['POST', '/auth/2fa/setup', 'person'],                            // your own phone codes; password or code are checked inside
  ['POST', '/auth/2fa/enable', 'person'],
  ['POST', '/auth/2fa/disable', 'person'],
  ['POST', '/auth/confirm', 'person'],
  ['POST', '/auth/api-key', CONFIRM_ALWAYS],
  ['DELETE', '/auth/api-key', 'auth'],
  ['GET', '/orgs/me', 'auth'],
  ['GET', '/overview', 'auth'],
  ['GET', '/apps', 'auth'],
  ['GET', '/deployments', 'auth'],
  ['GET', '/projects', 'auth'],
  ['GET', '/projects/:id', 'auth'],
  ['GET', '/github/repos', 'auth'],
  ['GET', '/github/env-template', org('app.create')],
  ['GET', '/github/status', 'auth'],
  ['POST', '/github/device/start', 'person'],
  ['POST', '/github/device/poll', 'person'],
  ['POST', '/auth/github/disconnect', 'person'],
  ['GET', '/teams', 'auth'],
  ['GET', '/teams/:id', 'auth'],
  ['GET', '/central/status', 'auth'],
  ['POST', '/central/connect', CONFIRM],
  ['DELETE', '/central/connect', 'person'],
  ['GET', '/settings/domain', 'auth'],

  ['POST', '/apps/import', org('app.create')],
  ['POST', '/projects', org('app.create')],
  ['GET', '/metrics', org('node.view')],
  ['GET', '/monitoring/health', org('node.view')],
  ['PATCH', '/projects/:id', org('app.create')],
  ['DELETE', '/projects/:id', org('app.create')],
  ['GET', '/monitoring/containers', org('node.view')],
  ['GET', '/nodelogs', org('node.view')],
  ['GET', '/nodelogs/summary', org('node.view')],
  ['GET', '/nodelogs/download', org('node.view')],
  ['POST', '/nodelogs/collect', org('node.view')],
  ['POST', '/audit-scan', org('node.view')],
  ['GET', '/audit-scan/latest', org('node.view')],
  ['GET', '/audit-scan/history', org('node.view')],
  ['GET', '/audit-log', org('trail.view')],
  ['GET', '/audit-log/stats', org('trail.view')],
  ['GET', '/audit-log/verify', org('trail.view')],
  ['GET', '/trail', org('trail.view')],
  ['GET', '/overview/admin', org('trail.view')],
  ['GET', '/trail/export', org('trail.view')],
  ['POST', '/central/link/start', org('settings.manage', CONFIRM)],
  ['POST', '/central/link/poll', org('settings.manage')],
  ['DELETE', '/central', org('settings.manage', CONFIRM)],
  ['PUT', '/settings/domain', org('settings.manage', CONFIRM)],
  ['PUT', '/settings/github', org('settings.manage', CONFIRM)],
  ['POST', '/settings/cloudflare', org('settings.manage', CONFIRM)],
  ['POST', '/settings/cloudflare/sync', org('settings.manage')],
  ['DELETE', '/settings/cloudflare', org('settings.manage', CONFIRM)],
  ['GET', '/keys', org('keys.manage')],
  ['POST', '/keys/rotate', org('keys.manage', CONFIRM)],
  ['GET', '/users', org('members.manage')],
  ['PATCH', '/users/:id', org('members.manage', CONFIRM_ROLE)],
  ['PATCH', '/orgs/me', org('members.manage')],
  ['GET', '/members', org('members.manage')],
  ['PATCH', '/members/:id', org('members.manage', CONFIRM_ROLE)],
  ['DELETE', '/members/:id', org('members.manage', CONFIRM)],
  ['DELETE', '/members/:id/2fa', org('members.manage', CONFIRM_ALWAYS)],
  ['GET', '/invites', org('members.manage')],
  ['POST', '/invites', org('members.manage', CONFIRM_ROLE)],
  ['DELETE', '/invites/:id', org('members.manage')],
  ['POST', '/teams', org('members.manage')],
  ['PATCH', '/teams/:id', org('members.manage')],
  ['DELETE', '/teams/:id', org('members.manage')],
  ['POST', '/teams/:id/members', org('members.manage')],
  ['DELETE', '/teams/:id/members/:userId', org('members.manage')],
  ['POST', '/teams/:id/projects', org('members.manage')],
  ['DELETE', '/teams/:id/projects/:projectId', org('members.manage')],
  ['POST', '/teams/:id/apps', org('members.manage')],
  ['DELETE', '/teams/:id/apps/:repoName', org('members.manage')],

  ['GET', '/apps/:repoName', app('app.view')],
  ['GET', '/apps/:repoName/deployments', app('app.view')],
  ['GET', '/apps/:repoName/versions', app('app.view')],
  ['GET', '/apps/:repoName/custom-domains', app('app.view')],
  ['GET', '/apps/:repoName/domains', app('app.view')],
  ['GET', '/apps/:repoName/preflight/:deploymentId', app('app.view')],
  ['GET', '/apps/:repoName/quarantine', app('app.view')],
  ['GET', '/apps/:repoName/chaos/:drillId', app('app.view')],
  ['GET', '/apps/:repoName/logs', app('app.view')],
  ['GET', '/apps/:repoName/logs/stream', app('app.view')],
  ['GET', '/apps/:repoName/autopsies', app('app.view')],
  ['GET', '/apps/:repoName/alerts', app('app.view')],
  ['GET', '/apps/:repoName/tunnel', app('app.view')],
  ['GET', '/autopsies/:id', { perm: 'app.view', app: repoOfAutopsy }],
  ['GET', '/deployments/:deploymentId', { perm: 'app.view', app: repoOfDeployment('deploymentId') }],
  ['GET', '/deployments/:deploymentId/logs', { perm: 'app.view', app: repoOfDeployment('deploymentId') }],
  ['GET', '/deployments/:id/logs/stream', { perm: 'app.view', app: repoOfDeployment('id') }],

  ['POST', '/apps/:repoName/deploy', app('app.deploy')],
  ['POST', '/apps/:repoName/deployments/:deploymentId/rollback', app('app.deploy.production')],
  ['POST', '/apps/:repoName/rollback', app('app.deploy.production')],
  ['POST', '/apps/:repoName/deployments/:deploymentId/rollback-token', app('app.deploy.production')],
  ['POST', '/apps/:repoName/preflight', app('app.deploy')],
  ['POST', '/autopsies/:id/explain', { perm: 'app.deploy', app: repoOfAutopsy }],

  ['GET', '/apps/:repoName/env', app('app.env.read')],
  ['GET', '/apps/:repoName/env/export', app('app.env.read', CONFIRM)],
  ['POST', '/apps/:repoName/env', app('app.env.write')],
  ['DELETE', '/apps/:repoName/env/:key', app('app.env.write')],

  ['POST', '/apps/:repoName/config', app('app.manage')],
  ['PATCH', '/apps/:repoName', app('app.manage')],
  ['PATCH', '/apps/:repoName/domain', app('app.manage')],
  ['PUT', '/apps/:repoName/previews/:branch', app('app.manage')],
  ['DELETE', '/apps/:repoName/previews/:branch', app('app.manage')],
  ['POST', '/apps/:repoName/custom-domains/:domain', app('app.manage')],
  ['DELETE', '/apps/:repoName/custom-domains/:domain', app('app.manage')],
  ['POST', '/apps/:repoName/domains', app('app.manage')],
  ['POST', '/apps/:repoName/webhook', app('app.manage')],
  ['POST', '/apps/:repoName/domains/:id/verify', app('app.manage')],
  ['POST', '/apps/:repoName/custom-domains/:domain/verify', app('app.manage')],
  ['DELETE', '/apps/:repoName/domains/:id', app('app.manage')],
  ['PUT', '/apps/:repoName/alerts', app('app.manage')],
  ['POST', '/apps/:repoName/alerts/test', app('app.manage')],
  ['POST', '/apps/:repoName/tunnel', app('app.manage')],

  ['DELETE', '/apps/:repoName', app('app.admin', CONFIRM)],
  ['POST', '/apps/:repoName/quarantine', app('app.admin')],
  ['POST', '/apps/:repoName/quarantine/release', app('app.admin')],
  ['GET', '/apps/:repoName/quarantine/evidence', app('app.admin')],
  ['POST', '/apps/:repoName/chaos', app('app.admin')],
  ['POST', '/apps/:repoName/crashes', app('app.admin')],
  ['GET', '/apps/:repoName/db-check', app('app.admin')],
  ['PATCH', '/deployments/:deploymentId/state', { perm: 'app.admin', app: repoOfDeployment('deploymentId') }],

  ['GET', '/apps/:repoName/strategy', app('app.view')],
  ['PUT', '/apps/:repoName/strategy', app('app.manage')],
  ['GET', '/apps/:repoName/canary', app('app.view')],
  ['POST', '/apps/:repoName/canary/promote', app('app.deploy.production')],
  ['POST', '/apps/:repoName/canary/abort', app('app.deploy.production')],
  ['POST', '/apps/:repoName/bluegreen/switch', app('app.deploy.production')],
  ['POST', '/apps/:repoName/canary/begin', app('app.admin')],

  ['GET', '/apps/:repoName/protection', app('app.view')],
  ['PUT', '/apps/:repoName/protection', app('app.deploy.production')],
  ['GET', '/apps/:repoName/preview-branches', app('app.view')],
  ['PUT', '/apps/:repoName/preview-branches', app('app.manage')],
  ['GET', '/apps/:repoName/sources', app('app.view')],
  ['POST', '/apps/:repoName/sources', app('app.manage')],
  ['DELETE', '/apps/:repoName/sources/:id', app('app.manage')],
  ['GET', '/apps/:repoName/requests', app('app.view')],
  ['POST', '/apps/:repoName/deployments/:deploymentId/approve', app('app.deploy.production')],
  ['POST', '/apps/:repoName/deployments/:deploymentId/reject', app('app.deploy.production')],

  ['GET', '/apps/:repoName/access', org('members.manage')],
  ['PUT', '/apps/:repoName/access', org('members.manage')],
];

function compile(pattern) {
  const names = [];
  const re = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/:([A-Za-z]+)/g, (_, n) => { names.push(n); return '([^/]+)'; });
  return { regex: new RegExp(`^${re}$`), names };
}

const COMPILED = TABLE.map(([method, pattern, spec]) => ({ method, pattern, spec, ...compile(pattern) }));

function safeDecode(s) { try { return decodeURIComponent(s); } catch { return s; } }

function match(method, urlPath) {
  const p = urlPath.length > 1 ? urlPath.replace(/\/+$/, '') : urlPath;
  for (const e of COMPILED) {
    if (e.method !== method) continue;
    const m = e.regex.exec(p);
    if (!m) continue;
    const params = {};
    e.names.forEach((n, i) => { params[n] = safeDecode(m[i + 1]); });
    return { spec: e.spec, params, pattern: e.pattern };
  }
  return null;
}

module.exports = { TABLE, match, NOT_FOUND };
