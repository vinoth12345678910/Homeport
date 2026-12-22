// OWNER: Anand | docs/PLAN.md — Auto Status Page
//
// Public data for GET /status/:repo. Opt-in per app (alerts.json: status_page_public), off by default.
// Exposes ONLY: a status word, recent deployment states + dates, and incident summaries from autopsies.
// Never logs, env vars, commit hashes, image names or internal ids.
//
// Honest limit: Sentinel does not keep a history of health-check samples, so there is no real uptime
// percentage. `uptime_percent` is null and the page reports incident counts instead.

const alertService = require('./alertService');
const flightRecorder = require('./flightRecorder');
const deploymentService = require('./deploymentService');
const safeRollout = require('./safeRollout');
const { validateRepoName } = require('../middleware/validateInput');

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const SAME_INCIDENT = 5 * 60 * 1000;

const REASON_TEXT = {
  oom: 'ran out of memory',
  exit_code: 'exited unexpectedly',
  restart_loop: 'kept restarting',
  health_fail: 'stopped answering health checks',
};

function publicDeploymentState(state) {
  if (!state) return 'unknown';
  if (state === 'ROLLED_BACK') return 'rolled_back';
  if (state.startsWith('FAILED')) return 'failed';
  if (['DEPLOYED', 'HEALTHY', 'VERIFIED', 'SUCCESS', 'LIVE', 'MONITORING'].includes(state)) return 'succeeded';
  return 'in_progress';
}

// A deployment created after the crash (strictly later; the same instant does not count) that ended healthy: a rollback
// that passed verify, or a production deploy that passed verify. ROLLED_BACK is counted by state alone: it is written
// only after verify, by a rollback row (branch 'rollback') or by pipeline.sh rolling back a failed production deploy;
// previews are never rolled back. Previews, canaries and in-progress or failed states do not count.
function isRecoveringDeployment(repoName, d, crashAt) {
  if (!(new Date(d.created_at).getTime() > crashAt)) return false;
  if (d.state === 'ROLLED_BACK') return true;
  return d.state === 'SUCCESS' && safeRollout.isProductionDeployment(repoName, d);
}

// The container's health, cached per app: the check is a blocking `docker inspect` behind a public route.
const LIVE_TTL = 30 * 1000;
const liveCache = new Map();
function liveHealth(repoName, now) {
  const hit = liveCache.get(repoName);
  const age = hit ? now - hit.at : -1;
  if (age >= 0 && age < LIVE_TTL) return hit.health;   // a clock that moved backwards invalidates the entry
  const state = flightRecorder.inspectContainerState(repoName);
  let health = state ? state.health : null;
  // A running process is not a working app: it must also answer its health check (null = cannot be probed, the container decides).
  if (health === 'running' && flightRecorder.probeHealth(repoName) === false) health = 'unhealthy';
  liveCache.set(repoName, { at: now, health });
  return health;
}

// An automatic rollback that was started but has not reported yet is given this long to finish. A server restart in the
// middle of one leaves it "pending" for good, and that must not keep a healthy app "down" for the whole day.
const ROLLBACK_PENDING_MAX = 10 * 60 * 1000;

// A crash in the last 24 hours: 'degraded' (recovered from a recent problem) only with proof of recovery, else 'down'.
// The records are checked first; the container only when they show no recovery.
function crashStatus(repoName, crash, deployments, now) {
  const crashAt = new Date(crash.detected_at).getTime();
  if (crash.rollback_status === 'success' || deployments.some((d) => isRecoveringDeployment(repoName, d, crashAt))) return 'degraded';
  // A rollback that has started is not recovery until it has passed its own health check.
  if (crash.rollback_status === 'pending' && now - crashAt < ROLLBACK_PENDING_MAX) return 'down';
  return liveHealth(repoName, now) === 'running' ? 'degraded' : 'down';
}

/**
 * { repo_name, status: 'up'|'degraded'|'down', uptime_percent: null, incidents_30d, recent_deployments: [], incidents: [] }
 * Returns null when the app has not opted in (the route answers 404, so a private app is not even confirmed to exist).
 */
function getPublicStatus(repoName) {
  if (!validateRepoName(repoName)) return null;
  if (!alertService.getAlertSettings(repoName).status_page_public) return null;

  const now = Date.now();
  const time = (a) => new Date(a.detected_at).getTime();
  // Newest first. While an app stays down the monitor reports the same crash again every minute or so: that is one incident.
  const autopsies = flightRecorder.listAutopsies(repoName).filter((a) => !a.drill)
    .filter((a, i, all) => !(all[i + 1] && all[i + 1].reason === a.reason && time(a) - time(all[i + 1]) < SAME_INCIDENT));
  const allDeployments = deploymentService.listByApp(repoName);
  const latest = autopsies[0];
  const age = latest ? now - new Date(latest.detected_at).getTime() : Infinity;
  const crashed = latest ? crashStatus(repoName, latest, allDeployments, now) : 'up';
  // After a day a crash is history, unless the app is still down
  const status = age < DAY ? crashed : (crashed === 'down' && ['down', 'crashing', 'unhealthy'].includes(liveHealth(repoName, now)) ? 'down' : 'up');
  const incidents = autopsies.slice(0, 20).map((a, i) => ({
    at: a.detected_at,
    summary: `The app ${REASON_TEXT[a.reason] || 'had a problem'}.`,
    recovered: a.rollback_status === 'success' || (i === 0 && status !== 'down') || allDeployments.some((d) => isRecoveringDeployment(repoName, d, time(a))),
  }));

  const deployments = allDeployments.slice(0, 10).map((d) => ({
    at: d.created_at,
    state: publicDeploymentState(d.state),
  }));

  return {
    repo_name: repoName,
    status,
    uptime_percent: null,
    incidents_30d: autopsies.filter((a) => now - new Date(a.detected_at).getTime() < 30 * DAY).length,
    recent_deployments: deployments,
    incidents,
    generated_at: new Date(now).toISOString(),
  };
}

module.exports = { getPublicStatus };
