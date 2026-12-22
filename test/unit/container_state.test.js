// Run: node test/unit/container_state.test.js
// The dashboard must know when an app's container is down. flightRecorder.inspectContainerState asks Docker for the
// active container's state, and GET /apps/:repoName turns that into the app's status ("down" / "crashing") even while its
// last deployment says SUCCESS. Docker is replaced by a stub that prints what FAKE_DOCKER says.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-cstate-'));
const REPOS = path.join(TMP, 'repos'); fs.mkdirSync(REPOS);
const DATA = path.join(TMP, 'data'); fs.mkdirSync(DATA);
const BIN = path.join(TMP, 'bin'); fs.mkdirSync(BIN);
fs.writeFileSync(path.join(BIN, 'docker'), `#!/bin/bash
if [ "$1" = "inspect" ]; then
  [ "$FAKE_DOCKER" = "missing" ] && { echo "Error: No such object" >&2; exit 1; }
  echo "$FAKE_DOCKER"; exit 0
fi
exit 0
`, { mode: 0o755 });

Object.assign(process.env, {
  REPOS_BASE_PATH: REPOS, DATA_PATH: DATA, SCRIPTS_PATH: path.resolve(__dirname, '../../scripts'), GITHUB_WEBHOOK_SECRET: 'x',
  HOMEPORT_API_KEY: 'test-key-aaaaaaaaaaaaaaaa', API_RATE_LIMIT_MAX: '100000', PATH: `${BIN}:${process.env.PATH}`,
  ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef', ROUTING_MODE: 'none',
});
delete process.env.BASE_DOMAIN;

const appConfigService = require('../../src/services/appConfigService');
const deploymentService = require('../../src/services/deploymentService');
const { createDeployment } = require('../../src/models/deployment');
const flightRecorder = require('../../src/services/flightRecorder');
const app = require('../../src/app');

const results = [];
function t(name, fn) { results.push([name, fn]); }
let base; let server;
const setActive = (repo, name) => { fs.mkdirSync(path.join(REPOS, repo), { recursive: true }); fs.writeFileSync(path.join(REPOS, repo, 'active_container.txt'), `${name}\n`); };
const api = (url) => fetch(base + url, { headers: { 'x-api-key': process.env.HOMEPORT_API_KEY } }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));

t('a running container is reported as running', () => {
  setActive('shop', 'shop'); process.env.FAKE_DOCKER = 'true|false|0|false';
  assert.deepStrictEqual(flightRecorder.inspectContainerState('shop'),
    { container: 'shop', running: true, restarting: false, exit_code: 0, oom_killed: false, health: 'running' });
});

t('a killed container (exit 137) is reported as down', () => {
  process.env.FAKE_DOCKER = 'false|false|137|false';
  const s = flightRecorder.inspectContainerState('shop');
  assert.strictEqual(s.health, 'down');
  assert.strictEqual(s.running, false);
  assert.strictEqual(s.exit_code, 137);
});

t('an out-of-memory kill is reported with oom_killed', () => {
  process.env.FAKE_DOCKER = 'false|false|137|true';
  const s = flightRecorder.inspectContainerState('shop');
  assert.strictEqual(s.health, 'down');
  assert.strictEqual(s.oom_killed, true);
});

t('a container that keeps restarting is reported as crashing', () => {
  process.env.FAKE_DOCKER = 'true|true|1|false';
  assert.strictEqual(flightRecorder.inspectContainerState('shop').health, 'crashing');
});

t('no state: an app with no active container, a container Docker does not know, or an unsafe name', () => {
  process.env.FAKE_DOCKER = 'true|false|0|false';
  assert.strictEqual(flightRecorder.inspectContainerState('never-deployed'), null);
  setActive('ghost', 'ghost'); process.env.FAKE_DOCKER = 'missing';
  assert.strictEqual(flightRecorder.inspectContainerState('ghost'), null);
  setActive('evil', '../../etc/passwd'); process.env.FAKE_DOCKER = 'true|false|0|false';
  assert.strictEqual(flightRecorder.inspectContainerState('evil'), null);
});

t('GET /apps/:repo says "down" while the container is down, even though the last deployment succeeded', async () => {
  appConfigService.createAppConfig('web', 'https://github.com/owner/web.git', null);
  setActive('web', 'web');
  const d = createDeployment({ repo_name: 'web', branch: 'main', commit_hash: 'a'.repeat(40), pusher: 'dev', timestamp: '1' });
  deploymentService.create(d);
  deploymentService.updateState(d.deployment_id, 'SUCCESS', null, null);

  process.env.FAKE_DOCKER = 'true|false|0|false';
  let r = await api('/apps/web');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.status, 'SUCCESS');
  assert.strictEqual(r.body.container_state.health, 'running');

  process.env.FAKE_DOCKER = 'false|false|137|false';
  r = await api('/apps/web');
  assert.strictEqual(r.body.status, 'down', JSON.stringify({ status: r.body.status, state: r.body.container_state }));
  assert.strictEqual(r.body.container_state.health, 'down');
  r = await api('/apps');
  assert.strictEqual(r.body.find((a) => a.repo_name === 'web').status, 'down', 'the apps list agrees');
});

(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  let failed = 0;
  for (const [name, fn] of results) {
    try { await fn(); console.log(`  ok   ${name}`); } catch (err) { failed++; console.log(`  FAIL ${name}\n       ${err.message}`); }
  }
  console.log(`\n${results.length - failed}/${results.length} passed`);
  server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
