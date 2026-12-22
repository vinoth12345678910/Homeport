const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-chaosapi-'));
const REPOS = path.join(TMP, 'repos'); fs.mkdirSync(REPOS);
const DATA = path.join(TMP, 'data'); fs.mkdirSync(DATA);
const BIN = path.join(TMP, 'bin'); fs.mkdirSync(BIN);
const UP_FILE = path.join(TMP, 'up');
const RUNNING_FILE = path.join(TMP, 'running');
const DOCKER_LOG = path.join(TMP, 'docker.log');
Object.assign(process.env, {
  REPOS_BASE_PATH: REPOS, DATA_PATH: DATA, SCRIPTS_PATH: path.resolve(__dirname, '../../scripts'),
  GITHUB_WEBHOOK_SECRET: 'x', HOMEPORT_API_KEY: 'test-key-aaaaaaaaaaaaaaaa', DOCKER_LOG, UP_FILE, RUNNING_FILE,
  CHAOS_POLL_MS: '40', CHAOS_RECOVERY_TIMEOUT_SECONDS: '30', CHAOS_COOLDOWN_SECONDS: '600',
});
process.env.PATH = `${BIN}:${process.env.PATH}`;
fs.writeFileSync(path.join(BIN, 'docker'), `#!/bin/bash
echo "$*" >> "$DOCKER_LOG"
case "$1" in
  inspect) case "$3" in '{{.State.Running}}') cat "$RUNNING_FILE";; *) echo "start-1";; esac;;
  kill) echo false > "$RUNNING_FILE"; echo down > "$UP_FILE";;
  start) echo true > "$RUNNING_FILE"; echo up > "$UP_FILE";;
esac
exit 0
`, { mode: 0o755 });

const appConfigService = require('../../src/services/appConfigService');
const chaosService = require('../../src/services/chaosService');
const { getDb } = require('../../src/db');
const app = require('../../src/app');

const ADMIN_KEY = process.env.HOMEPORT_API_KEY;
let base; let server; let health;
const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const call = (method, url, { key = ADMIN_KEY, body } = {}) => fetch(base + url, {
  method,
  headers: { ...(key ? { 'x-api-key': key } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
  body: body ? JSON.stringify(body) : undefined,
});
const json = async (r) => ({ status: r.status, body: await r.json().catch(() => null) });
const kills = () => fs.readFileSync(DOCKER_LOG, 'utf8').split('\n').filter((l) => l.startsWith('kill')).length;
let drillId;

t('requires authentication; a stranger gets 404', async () => {
  assert.strictEqual((await call('POST', '/apps/myapp/chaos', { key: null, body: { confirm: true } })).status, 401);
  assert.strictEqual((await call('GET', '/apps/myapp/chaos/drill-myapp-1700000000000', { key: null })).status, 401);
  getDb().prepare("INSERT INTO users (username, email, password_hash, api_key, role) VALUES ('mallory', 'm@x.io', 'x', ?, 'member')").run(require('../../src/services/authService').hashToken('mallory-key-123456'));
  process.env.CHAOS_DRILL = '1';
  assert.strictEqual((await call('POST', '/apps/myapp/chaos', { key: 'mallory-key-123456', body: { confirm: true } })).status, 404);
  assert.strictEqual(kills(), 0);
  delete process.env.CHAOS_DRILL;
});
t('disabled server-wide: 403 and nothing is killed', async () => {
  const r = await json(await call('POST', '/apps/myapp/chaos', { body: { confirm: true } }));
  assert.strictEqual(r.status, 403);
  assert.strictEqual(kills(), 0);
});
t('enabled but not confirmed: 400 and nothing is killed', async () => {
  process.env.CHAOS_DRILL = '1';
  for (const body of [undefined, {}, { confirm: 'yes' }, { confirm: 1 }, { confirm: false }]) {
    const r = await json(await call('POST', '/apps/myapp/chaos', { body }));
    assert.strictEqual(r.status, 400, JSON.stringify(body));
  }
  assert.strictEqual(kills(), 0);
});
t('confirmed drill: 202 with a poll URL; the timeline goes down, then recovered', async () => {
  const owner = getDb().prepare("INSERT INTO users (username, email, password_hash, api_key, role) VALUES ('alice', 'a@x.io', 'x', ?, 'member')").run(require('../../src/services/authService').hashToken('alice-key-1234567'));
  getDb().prepare('UPDATE app_configs SET user_id = ? WHERE repo_name = ?').run(owner.lastInsertRowid, 'myapp');
  const r = await json(await call('POST', '/apps/myapp/chaos', { key: 'alice-key-1234567', body: { confirm: true } }));
  assert.strictEqual(r.status, 202, JSON.stringify(r.body));
  assert.ok(/^drill-myapp-\d+$/.test(r.body.drill_id) && r.body.poll === `/apps/myapp/chaos/${r.body.drill_id}`);
  drillId = r.body.drill_id;
  assert.strictEqual(kills(), 1);
  await sleep(250);
  const down = await json(await call('GET', r.body.poll));
  assert.strictEqual(down.status, 200);
  assert.strictEqual(down.body.status, 'down');
  fs.writeFileSync(UP_FILE, 'up');
  await chaosService.waitForDrill(drillId);
  const done = await json(await call('GET', r.body.poll));
  assert.strictEqual(done.body.status, 'recovered');
  assert.ok(done.body.recovery_seconds >= done.body.detection_seconds);
});
t('a second drill right away is refused (cooldown 429); an unknown or malformed drill is 404', async () => {
  assert.strictEqual((await call('POST', '/apps/myapp/chaos', { body: { confirm: true } })).status, 429);
  assert.strictEqual((await call('GET', '/apps/myapp/chaos/drill-myapp-1700000000000')).status, 404);
  assert.strictEqual((await call('GET', '/apps/myapp/chaos/not-a-drill')).status, 404);
  assert.strictEqual(kills(), 1);
});
t('quarantined app: 409 and nothing is killed', async () => {
  process.env.CHAOS_COOLDOWN_SECONDS = '0.01';
  await sleep(30);
  fs.writeFileSync(path.join(REPOS, 'myapp', 'quarantined.txt'), '{}');
  const r = await json(await call('POST', '/apps/myapp/chaos', { body: { confirm: true } }));
  fs.rmSync(path.join(REPOS, 'myapp', 'quarantined.txt'));
  assert.strictEqual(r.status, 409);
  assert.strictEqual(kills(), 1);
});
t('existing endpoints still work', async () => {
  assert.strictEqual((await call('GET', '/health', { key: null })).status, 200);
});

(async () => {
  health = http.createServer((req, res) => { res.statusCode = fs.readFileSync(UP_FILE, 'utf8').trim() === 'up' ? 200 : 500; res.end('x'); });
  await new Promise((r) => health.listen(0, '127.0.0.1', r));
  appConfigService.createAppConfig('myapp', 'https://github.com/x/myapp');
  fs.mkdirSync(path.join(REPOS, 'myapp'), { recursive: true });
  fs.writeFileSync(path.join(REPOS, 'myapp', 'active_container.txt'), 'myapp');
  fs.writeFileSync(path.join(REPOS, 'myapp', 'host_port.txt'), String(health.address().port));
  fs.writeFileSync(path.join(REPOS, 'myapp', 'health_path.txt'), '/health');
  fs.writeFileSync(DOCKER_LOG, ''); fs.writeFileSync(RUNNING_FILE, 'true'); fs.writeFileSync(UP_FILE, 'up');

  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;

  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}\n     ${e.message}`); }
  }
  server.close(); health.closeAllConnections(); health.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  if (failed) { console.error(`${failed} test(s) failed`); process.exit(1); }
  console.log('all chaos_api tests passed');
  process.exit(0);
})();
