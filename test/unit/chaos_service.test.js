const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-chaos-'));
const REPOS = path.join(TMP, 'repos'); fs.mkdirSync(REPOS);
const DATA = path.join(TMP, 'data'); fs.mkdirSync(DATA);
const BIN = path.join(TMP, 'bin'); fs.mkdirSync(BIN);
const DOCKER_LOG = path.join(TMP, 'docker.log');
const UP_FILE = path.join(TMP, 'up');
const RUNNING_FILE = path.join(TMP, 'running');
const STARTED_FILE = path.join(TMP, 'started');
Object.assign(process.env, {
  REPOS_BASE_PATH: REPOS, DATA_PATH: DATA, SCRIPTS_PATH: path.resolve(__dirname, '../../scripts'),
  GITHUB_WEBHOOK_SECRET: 'x', HOMEPORT_API_KEY: 'test-key-aaaaaaaaaaaaaaaa',
  DOCKER_LOG, UP_FILE, RUNNING_FILE, STARTED_FILE, CHAOS_POLL_MS: '40',
});
process.env.PATH = `${BIN}:${process.env.PATH}`;
fs.writeFileSync(path.join(BIN, 'docker'), `#!/bin/bash
echo "$*" >> "$DOCKER_LOG"
case "$1" in
  inspect)
    case "$3" in
      '{{.State.Running}}') cat "$RUNNING_FILE";;
      '{{.State.StartedAt}}') cat "$STARTED_FILE";;
      *) echo "?";;
    esac;;
  kill) [ -n "$FAKE_KILL_FAILS" ] && exit 1; echo false > "$RUNNING_FILE"; echo down > "$UP_FILE";;
  start) echo true > "$RUNNING_FILE"; echo up > "$UP_FILE"; date +%s%N > "$STARTED_FILE";;
esac
exit 0
`, { mode: 0o755 });

const chaosService = require('../../src/services/chaosService');
const { getDb } = require('../../src/db');

let healthServer; let healthPort;
const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const calls = () => fs.readFileSync(DOCKER_LOG, 'utf8').split('\n').filter(Boolean);
const platform = (state) => fs.writeFileSync(UP_FILE, state);
const repoPath = (...p) => path.join(REPOS, 'myapp', ...p);
const user = { id: 7, username: 'vinoth' };
function throwsCode(fn, code) { try { fn(); } catch (e) { assert.strictEqual(e.code, code, e.message); return; } assert.fail(`expected ${code}`); }

function reset({ health = true } = {}) {
  fs.rmSync(path.join(REPOS, 'myapp'), { recursive: true, force: true });
  fs.mkdirSync(path.join(REPOS, 'myapp', 'deployments'), { recursive: true });
  fs.writeFileSync(repoPath('active_container.txt'), 'myapp');
  fs.writeFileSync(repoPath('active_image.txt'), 'myapp:v1');
  if (health) { fs.writeFileSync(repoPath('host_port.txt'), String(healthPort)); fs.writeFileSync(repoPath('health_path.txt'), '/health'); }
  fs.writeFileSync(DOCKER_LOG, '');
  fs.writeFileSync(RUNNING_FILE, 'true'); fs.writeFileSync(STARTED_FILE, 'start-1'); platform('up');
  getDb().prepare('DELETE FROM audit_log').run();
  Object.assign(process.env, { CHAOS_DRILL: '1', CHAOS_COOLDOWN_SECONDS: '600', CHAOS_RECOVERY_TIMEOUT_SECONDS: '30' });
  delete process.env.FAKE_KILL_FAILS;
}
const seedDeployment = (id, state, updatedAt) => fs.writeFileSync(repoPath('deployments', `${id}.json`), JSON.stringify({ deployment_id: id, repo_name: 'myapp', state, created_at: updatedAt, updated_at: updatedAt }));

t('disabled by default: nothing is killed', () => {
  reset(); delete process.env.CHAOS_DRILL;
  assert.deepStrictEqual(chaosService.canRunDrill('myapp'), { allowed: false, code: 'DISABLED', reason: 'Chaos drill is disabled on this server' });
  throwsCode(() => chaosService.runDrill('myapp', user), 'DISABLED');
  assert.deepStrictEqual(calls(), []);
});
t('safety checks: invalid name, quarantined, deploy in progress (stale ones ignored), no container', () => {
  reset();
  throwsCode(() => chaosService.runDrill('../etc', user), 'INVALID');
  fs.writeFileSync(repoPath('quarantined.txt'), '{}');
  throwsCode(() => chaosService.runDrill('myapp', user), 'QUARANTINED');
  fs.rmSync(repoPath('quarantined.txt'));
  seedDeployment('d1', 'VERIFYING', new Date().toISOString());
  throwsCode(() => chaosService.runDrill('myapp', user), 'BUSY');
  seedDeployment('d1', 'VERIFYING', new Date(Date.now() - 2 * 3600 * 1000).toISOString());
  assert.strictEqual(chaosService.canRunDrill('myapp').allowed, true, 'an abandoned old deployment must not block drills forever');
  seedDeployment('d1', 'SUCCESS', new Date().toISOString());
  assert.strictEqual(chaosService.canRunDrill('myapp').allowed, true, 'finished deployments do not block');
  fs.writeFileSync(RUNNING_FILE, 'false');
  throwsCode(() => chaosService.runDrill('myapp', user), 'NO_CONTAINER');
  assert.ok(!calls().some((c) => c.startsWith('kill')), 'never kill when a check fails');
});
t('happy path: killed -> down -> recovered, with a measured timeline and an audit entry', async () => {
  reset();
  const started = chaosService.runDrill('myapp', user);
  assert.strictEqual(started.status, 'killed');
  assert.ok(calls().includes('kill myapp'));
  assert.ok(chaosService.activeDrill('myapp'), 'a drill in progress is visible to the Flight Recorder');
  await sleep(300);
  let d = chaosService.getDrill('myapp', started.drill_id);
  assert.strictEqual(d.status, 'down');
  assert.ok(d.detected_at && d.elapsed_seconds >= 0);
  platform('up');
  await chaosService.waitForDrill(started.drill_id);
  d = chaosService.getDrill('myapp', started.drill_id);
  assert.strictEqual(d.status, 'recovered');
  assert.ok(d.detection_seconds >= 0 && d.recovery_seconds >= d.detection_seconds, JSON.stringify(d));
  assert.deepStrictEqual([d.rolled_back, d.restored_by_sentinel, d.drill, d.autopsy_id], [false, false, true, null]);
  assert.deepStrictEqual([d.image_before, d.image_after], ['myapp:v1', 'myapp:v1']);
  assert.strictEqual(chaosService.activeDrill('myapp'), null);
  assert.ok(!calls().some((c) => c.startsWith('start')), 'a recovered app is not touched by Homeport');
  assert.deepStrictEqual(getDb().prepare("SELECT action, username FROM audit_log WHERE resource_id = 'myapp'").all(), [{ action: 'app.chaos_drill', username: 'vinoth' }]);
});
t('an autopsy linked by the Flight Recorder while the drill is running survives the watcher\'s own writes', async () => {
  reset();
  const { drill_id } = chaosService.runDrill('myapp', user);
  await sleep(200);
  assert.strictEqual(chaosService.linkAutopsy('myapp', drill_id, 'aut_flight123'), true);
  await sleep(150);
  platform('up');
  await chaosService.waitForDrill(drill_id);
  const d = chaosService.getDrill('myapp', drill_id);
  assert.deepStrictEqual([d.status, d.autopsy_id], ['recovered', 'aut_flight123'], JSON.stringify(d));
});
t('recovery by rollback is reported: the app comes back on a different image', async () => {
  reset();
  const { drill_id } = chaosService.runDrill('myapp', user);
  await sleep(200);
  fs.writeFileSync(repoPath('active_image.txt'), 'myapp:v0');
  platform('up');
  await chaosService.waitForDrill(drill_id);
  const d = chaosService.getDrill('myapp', drill_id);
  assert.deepStrictEqual([d.status, d.rolled_back, d.image_before, d.image_after], ['recovered', true, 'myapp:v1', 'myapp:v0']);
});
t('nothing recovers the app: Homeport restores it and reports not_recovered', async () => {
  reset(); process.env.CHAOS_RECOVERY_TIMEOUT_SECONDS = '0.4';
  const { drill_id } = chaosService.runDrill('myapp', user);
  await chaosService.waitForDrill(drill_id);
  const d = chaosService.getDrill('myapp', drill_id);
  assert.deepStrictEqual([d.status, d.restored_by_sentinel], ['not_recovered', true]);
  assert.ok(calls().includes('start myapp'), 'the safety net must start the container again');
  assert.strictEqual(fs.readFileSync(RUNNING_FILE, 'utf8').trim(), 'true');
  assert.ok(d.detected_at);
});
t('without a health URL it falls back to the container state', async () => {
  reset({ health: false });
  const { drill_id } = chaosService.runDrill('myapp', user);
  await sleep(200);
  assert.strictEqual(chaosService.getDrill('myapp', drill_id).status, 'down');
  fs.writeFileSync(RUNNING_FILE, 'true');
  await chaosService.waitForDrill(drill_id);
  assert.strictEqual(chaosService.getDrill('myapp', drill_id).status, 'recovered');
});
t('a container that restarts before the first failed probe still counts as recovered', async () => {
  reset({ health: false }); process.env.CHAOS_POLL_MS = '120';
  const { drill_id } = chaosService.runDrill('myapp', user);
  fs.writeFileSync(RUNNING_FILE, 'true'); fs.writeFileSync(STARTED_FILE, 'start-2');
  await chaosService.waitForDrill(drill_id);
  process.env.CHAOS_POLL_MS = '40';
  const d = chaosService.getDrill('myapp', drill_id);
  assert.strictEqual(d.status, 'recovered');
  assert.ok(d.detected_at);
});
t('cooldown and one drill at a time', async () => {
  reset();
  const first = chaosService.runDrill('myapp', user);
  throwsCode(() => chaosService.runDrill('myapp', user), 'BUSY');
  platform('up'); await sleep(150); platform('up');
  await chaosService.waitForDrill(first.drill_id);
  throwsCode(() => chaosService.runDrill('myapp', user), 'COOLDOWN');
  process.env.CHAOS_COOLDOWN_SECONDS = '0.05'; await sleep(80);
  assert.strictEqual(chaosService.canRunDrill('myapp').allowed, true, 'allowed again after the cooldown');
});
t('a failed kill is reported and never leaves a "running" drill behind', () => {
  reset(); process.env.FAKE_KILL_FAILS = '1';
  throwsCode(() => chaosService.runDrill('myapp', user), 'NO_CONTAINER');
  assert.strictEqual(chaosService.activeDrill('myapp'), null);
  const file = fs.readdirSync(repoPath('chaos'))[0];
  assert.strictEqual(JSON.parse(fs.readFileSync(repoPath('chaos', file), 'utf8')).status, 'abandoned');
  delete process.env.FAKE_KILL_FAILS;
});
t('getDrill: bad ids, traversal and unknown drills return null; a stale running record becomes abandoned', () => {
  reset();
  for (const bad of ['nope', '../../etc/passwd', 'drill-x-1', 'drill-myapp-123/../../x', '']) assert.strictEqual(chaosService.getDrill('myapp', bad), null, bad);
  assert.strictEqual(chaosService.getDrill('myapp', 'drill-myapp-1700000000000'), null);
  fs.mkdirSync(repoPath('chaos'), { recursive: true });
  const stale = { drill_id: 'drill-myapp-1700000000001', status: 'down', started_at: new Date(Date.now() - 3600 * 1000).toISOString(), killed_at: new Date(Date.now() - 3600 * 1000).toISOString() };
  fs.writeFileSync(repoPath('chaos', `${stale.drill_id}.json`), JSON.stringify(stale));
  assert.strictEqual(chaosService.getDrill('myapp', stale.drill_id).status, 'abandoned');
});

(async () => {
  healthServer = http.createServer((req, res) => {
    const up = fs.existsSync(UP_FILE) && fs.readFileSync(UP_FILE, 'utf8').trim() === 'up';
    res.statusCode = up ? 200 : 500; res.end('x');
  });
  await new Promise((r) => healthServer.listen(0, '127.0.0.1', r));
  healthPort = healthServer.address().port;

  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}\n     ${e.message}`); }
  }
  healthServer.closeAllConnections(); healthServer.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  if (failed) { console.error(`${failed} test(s) failed`); process.exit(1); }
  console.log('all chaos_service tests passed');
  process.exit(0);
})();
