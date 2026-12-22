const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-quar-'));
const REPOS = path.join(TMP, 'repos'); fs.mkdirSync(REPOS);
const DATA = path.join(TMP, 'data'); fs.mkdirSync(DATA);
const BIN = path.join(TMP, 'bin'); fs.mkdirSync(BIN);
const DOCKER_LOG = path.join(TMP, 'docker.log');
const INSPECT = path.join(TMP, 'inspect.json');
Object.assign(process.env, {
  REPOS_BASE_PATH: REPOS, DATA_PATH: DATA, SCRIPTS_PATH: path.resolve(__dirname, '../../scripts'),
  GITHUB_WEBHOOK_SECRET: 'x', SENTINEL_API_KEY: 'test-key-aaaaaaaaaaaaaaaa', DOCKER_LOG, FAKE_INSPECT: INSPECT,
});
process.env.PATH = `${BIN}:${process.env.PATH}`;

fs.writeFileSync(path.join(BIN, 'docker'), `#!/bin/bash
echo "$*" >> "$DOCKER_LOG"
case ",$FAKE_FAIL," in *",$1,"*) echo "simulated failure" >&2; exit 1;; esac
case "$1" in
  inspect) [ -n "$FAKE_NO_CONTAINER" ] && { echo "No such object" >&2; exit 1; }; cat "$FAKE_INSPECT";;
  logs) echo "server started"; echo "password=hunter2hunter2 leaked" >&2;;
  diff) printf 'C /etc\\nA /tmp/miner\\n';;
  top) printf 'PID CMD\\n1 node server.js --api_key=abcdef123456\\n';;
  stats) printf 'CONTAINER CPU\\nabc 99%%\\n';;
esac
exit 0
`, { mode: 0o755 });

const config = require('../../src/config');
const quarantineService = require('../../src/services/quarantineService');
const { getDb } = require('../../src/db');

const INSPECT_JSON = [{
  Name: '/myapp',
  State: { Running: true, Paused: false },
  Config: { Env: ['SECRET_KEY=topsecretvalue123', 'NODE_ENV=production'], Cmd: ['node', 'server.js'] },
  HostConfig: { RestartPolicy: { Name: 'unless-stopped' } },
  NetworkSettings: { Networks: { bridge: {}, 'app-net': {} } },
}];

const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const calls = () => (fs.existsSync(DOCKER_LOG) ? fs.readFileSync(DOCKER_LOG, 'utf8').split('\n').filter(Boolean) : []);
const marker = (repo) => path.join(REPOS, repo, 'quarantined.txt');
function reset(repo = 'myapp', { active = 'myapp', env = {} } = {}) {
  fs.rmSync(path.join(REPOS, repo), { recursive: true, force: true });
  fs.mkdirSync(path.join(REPOS, repo), { recursive: true });
  if (active) fs.writeFileSync(path.join(REPOS, repo, 'active_container.txt'), active);
  fs.writeFileSync(INSPECT, JSON.stringify(INSPECT_JSON));
  fs.writeFileSync(DOCKER_LOG, '');
  getDb().prepare('DELETE FROM audit_log').run();
  delete process.env.FAKE_FAIL; delete process.env.FAKE_NO_CONTAINER;
  Object.assign(process.env, env);
}
const user = { id: 7, username: 'vinoth' };
const auditActions = () => getDb().prepare("SELECT action, username FROM audit_log WHERE resource_id = 'myapp' ORDER BY id").all();
const throwsCode = (fn, code) => { try { fn(); } catch (e) { assert.strictEqual(e.code, code, e.message); return; } assert.fail(`expected ${code}`); };

t('quarantine: evidence first, then contain; marker, status and audit entry', () => {
  reset();
  const r = quarantineService.quarantine('myapp', { reason: '  crypto miner  ', user });
  assert.strictEqual(r.contained, true);
  assert.deepStrictEqual(r.steps.map((s) => [s.step, s.ok]), [['restart_policy_off', true], ['pause', true], ['network_disconnect:bridge', true], ['network_disconnect:app-net', true]]);
  const c = calls().map((l) => l.split(' ')[0] === 'network' ? 'network' : l.split(' ')[0]);
  const idx = (cmd) => c.indexOf(cmd);
  assert.ok(Math.max(idx('inspect'), idx('logs'), idx('diff'), idx('top'), idx('stats')) < Math.min(idx('update'), idx('pause'), idx('network')), `order was: ${c.join(', ')}`);
  assert.ok(calls().includes('update --restart=no myapp') && calls().includes('pause myapp') && calls().includes('network disconnect bridge myapp'));
  assert.ok(fs.existsSync(marker('myapp')));
  assert.deepStrictEqual(quarantineService.getStatus('myapp'), {
    quarantined: true, since: r.quarantined_at, reason: 'crypto miner', by: { id: 7, username: 'vinoth' }, container: 'myapp', evidence_dir: r.evidence_dir, contained: true,
  });
  assert.deepStrictEqual(auditActions(), [{ action: 'app.quarantine', username: 'vinoth' }]);
});

t('evidence bundle: all files present, secrets masked, owner-only permissions', () => {
  reset();
  const r = quarantineService.quarantine('myapp', { user });
  assert.deepStrictEqual(r.evidence.files.sort(), ['diff.txt', 'inspect.json', 'logs.txt', 'stats.txt', 'top.txt']);
  assert.deepStrictEqual(r.evidence.errors, []);
  const dir = path.join(REPOS, 'myapp', r.evidence_dir);
  const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
  assert.ok(read('diff.txt').includes('A /tmp/miner'));
  assert.ok(read('logs.txt').includes('server started'), 'stdout is kept');
  assert.ok(!read('logs.txt').includes('hunter2hunter2'), 'log secrets are masked (stderr too)');
  assert.ok(!read('top.txt').includes('abcdef123456'), 'process arguments are masked');
  const inspect = read('inspect.json');
  assert.ok(!inspect.includes('topsecretvalue123') && inspect.includes('SECRET_KEY=[REDACTED]') && inspect.includes('NODE_ENV=[REDACTED]'), 'env values masked, names kept');
  assert.strictEqual(fs.statSync(dir).mode & 0o777, 0o700);
  assert.strictEqual(fs.statSync(path.join(dir, 'logs.txt')).mode & 0o777, 0o600);
});

t('already quarantined: refused, and no docker command runs', () => {
  reset();
  quarantineService.quarantine('myapp', { user });
  fs.writeFileSync(DOCKER_LOG, '');
  throwsCode(() => quarantineService.quarantine('myapp', { user }), 'ALREADY');
  assert.deepStrictEqual(calls(), []);
});

t('no container: NO_CONTAINER and no marker is left behind', () => {
  reset('myapp', { env: { FAKE_NO_CONTAINER: '1' } });
  throwsCode(() => quarantineService.quarantine('myapp', { user }), 'NO_CONTAINER');
  assert.ok(!fs.existsSync(marker('myapp')));
});

t('invalid repository or container names are rejected before any docker call', () => {
  reset();
  throwsCode(() => quarantineService.quarantine('../etc', {}), 'INVALID');
  reset('myapp', { active: 'a b;rm -rf /' });
  throwsCode(() => quarantineService.quarantine('myapp', {}), 'INVALID');
  assert.deepStrictEqual(calls(), []);
});

t('one failing containment step does not stop the others', () => {
  reset('myapp', { env: { FAKE_FAIL: 'pause' } });
  const r = quarantineService.quarantine('myapp', { user });
  assert.strictEqual(r.contained, true, 'network cut still counts as contained');
  assert.deepStrictEqual(r.steps.filter((s) => !s.ok).map((s) => s.step), ['pause']);
  assert.ok(calls().includes('network disconnect bridge myapp'));
});

t('nothing could be frozen: contained is false, but the marker stays so automation keeps away', () => {
  reset('myapp', { env: { FAKE_FAIL: 'pause,network' } });
  const r = quarantineService.quarantine('myapp', { user });
  assert.strictEqual(r.contained, false);
  assert.ok(fs.existsSync(marker('myapp')));
  assert.strictEqual(quarantineService.getStatus('myapp').contained, false);
});

t('a failing evidence item is reported but containment still happens', () => {
  reset('myapp', { env: { FAKE_FAIL: 'logs' } });
  const r = quarantineService.quarantine('myapp', { user });
  assert.deepStrictEqual(r.evidence.errors.map((e) => e.item), ['logs.txt']);
  assert.ok(!r.evidence.files.includes('logs.txt') && r.evidence.files.includes('diff.txt'));
  assert.strictEqual(r.contained, true);
});

t('reason: only strings, trimmed to 200 characters', () => {
  reset();
  const r = quarantineService.quarantine('myapp', { reason: 'x'.repeat(500), user });
  assert.strictEqual(quarantineService.getStatus('myapp').reason.length, 200);
  reset();
  quarantineService.quarantine('myapp', { reason: { evil: true }, user });
  assert.strictEqual(quarantineService.getStatus('myapp').reason, null);
  void r;
});

t('release: reconnects, unpauses, restores the restart policy, restarts and removes the marker', () => {
  reset();
  quarantineService.quarantine('myapp', { user });
  fs.writeFileSync(DOCKER_LOG, '');
  const r = quarantineService.release('myapp', { user });
  assert.strictEqual(r.released, true);
  assert.deepStrictEqual(calls(), ['network connect bridge myapp', 'network connect app-net myapp', 'unpause myapp', 'update --restart=unless-stopped myapp', 'restart myapp']);
  assert.ok(!fs.existsSync(marker('myapp')));
  assert.deepStrictEqual(quarantineService.getStatus('myapp'), { quarantined: false });
  assert.deepStrictEqual(auditActions().map((a) => a.action), ['app.quarantine', 'app.quarantine_release']);
});

t('release when pause had failed still works ("not paused" is fine)', () => {
  reset('myapp', { env: { FAKE_FAIL: 'pause' } });
  quarantineService.quarantine('myapp', { user });
  process.env.FAKE_FAIL = 'unpause';
  assert.strictEqual(quarantineService.release('myapp', { user }).released, true);
});

t('release: not quarantined -> NOT_QUARANTINED; restart failure keeps the quarantine', () => {
  reset();
  throwsCode(() => quarantineService.release('myapp', {}), 'NOT_QUARANTINED');
  quarantineService.quarantine('myapp', { user });
  process.env.FAKE_FAIL = 'restart';
  const r = quarantineService.release('myapp', { user });
  assert.strictEqual(r.released, false);
  assert.ok(fs.existsSync(marker('myapp')), 'still quarantined because the app did not come back');
});

t('evidencePath stays inside the app quarantine folder', () => {
  reset();
  const r = quarantineService.quarantine('myapp', { user });
  assert.strictEqual(quarantineService.evidencePath('myapp'), path.join(REPOS, 'myapp', r.evidence_dir));
  const m = JSON.parse(fs.readFileSync(marker('myapp'), 'utf8'));
  fs.writeFileSync(marker('myapp'), JSON.stringify({ ...m, evidence_dir: '../../etc' }));
  assert.strictEqual(quarantineService.evidencePath('myapp'), null);
  fs.writeFileSync(marker('myapp'), JSON.stringify({ ...m, evidence_dir: 'quarantine/does-not-exist' }));
  assert.strictEqual(quarantineService.evidencePath('myapp'), null);
});

t('status of an app that was never quarantined', () => {
  reset();
  assert.deepStrictEqual(quarantineService.getStatus('myapp'), { quarantined: false });
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}\n     ${e.message}`); }
  }
  void config;
  fs.rmSync(TMP, { recursive: true, force: true });
  if (failed) { console.error(`${failed} test(s) failed`); process.exit(1); }
  console.log('all quarantine_service tests passed');
  process.exit(0);
})();
