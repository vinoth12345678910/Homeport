const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-scan-'));
const REPOS = path.join(TMP, 'repos'); fs.mkdirSync(REPOS);
const DATA = path.join(TMP, 'data'); fs.mkdirSync(DATA);
const DOCKER = path.join(TMP, 'docker');
fs.writeFileSync(DOCKER, `#!/bin/bash
[ -f "${TMP}/no-docker" ] && { echo "Cannot connect to the Docker daemon" >&2; exit 1; }
printf '%s\\n' '{"Name":"/shop","Config":{"User":""},"HostConfig":{"PortBindings":{"3000/tcp":[{"HostIp":"","HostPort":"8080"}]}}}'
printf '%s\\n' '{"Name":"/web","Config":{"User":"node"},"HostConfig":{"PortBindings":{"3000/tcp":[{"HostIp":"127.0.0.1","HostPort":"8081"}]}}}'
`, { mode: 0o755 });

const ENV = ['OPEN_SIGNUP', 'AUDIT_CHAIN', 'AUDIT_CHAIN_KEY', 'GUARD_MODE', 'GUARD_CVE', 'ALERT_WEBHOOK_URL', 'JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET', 'ENCRYPTION_KEY', 'SENTINEL_BACKUP_DIR'];
Object.assign(process.env, {
  REPOS_BASE_PATH: REPOS, DATA_PATH: DATA, SCRIPTS_PATH: path.resolve(__dirname, '../../scripts'),
  GITHUB_WEBHOOK_SECRET: 'x', SENTINEL_API_KEY: 'short-key-1234', API_RATE_LIMIT_MAX: '100000', DOCKER_BIN: DOCKER,
});

const { getDb } = require('../../src/db');
const appConfigService = require('../../src/services/appConfigService');
const authService = require('../../src/services/authService');
const scan = require('../../src/services/auditScanService');
const app = require('../../src/app');
for (const k of ENV) delete process.env[k];
require('../../src/services/encryption')._reset();
process.env.OPEN_SIGNUP = '1';
process.env.GUARD_MODE = 'off';

let base; let server;
const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const people = {};
function call(method, url, as) { return fetch(base + url, { method, headers: as ? { Authorization: `Bearer ${as.token}` } : {} }); }
function addUser(username, role) {
  const info = getDb().prepare("INSERT INTO users (username, email, password_hash, api_key, role) VALUES (?, ?, 'x', ?, ?)")
    .run(username, `${username}@example.test`, authService.generateApiKey(), role);
  const user = { id: Number(info.lastInsertRowid), username, role };
  user.token = authService.generateAccessToken(user);
  people[username] = user;
}
const by = (res, id, appName) => res.results.find((r) => r.id === id && (appName === undefined || r.app === appName));
let first;

t('a badly set up server: each problem is found, with a fix, worst first', async () => {
  const r = await call('POST', '/audit-scan', people.olivia);
  assert.strictEqual(r.status, 200);
  first = await r.json();
  const expect = {
    'auth.apikey': 'fail', 'auth.signup': 'fail', 'guard.mode': 'fail', 'ops.alerts': 'fail', 'ops.backup': 'fail',
    'auth.jwt': 'warn', 'trail.chain': 'warn', 'guard.cve': 'warn', 'keys.rotation': 'pass', 'keys.file': 'pass', 'access.owners': 'pass',
  };
  for (const [id, status] of Object.entries(expect)) assert.strictEqual(by(first, id).status, status, `${id}: ${JSON.stringify(by(first, id))}`);
  assert.strictEqual(by(first, 'app.https', 'shop').status, 'fail');
  assert.strictEqual(by(first, 'app.guard', 'shop').status, 'fail');
  assert.strictEqual(by(first, 'app.envfile', 'shop').status, 'fail');
  assert.strictEqual(by(first, 'app.root', 'shop').status, 'fail');
  assert.strictEqual(by(first, 'app.ports', 'shop').status, 'fail');
  assert.strictEqual(by(first, 'app.root', 'web').status, 'pass');
  assert.strictEqual(by(first, 'app.ports', 'web').status, 'pass');
  assert.ok(first.results.filter((x) => x.status !== 'pass').every((x) => x.fix), 'every problem comes with a fix');
  assert.ok(first.results.filter((x) => x.status === 'pass').every((x) => x.fix === null));
  assert.strictEqual(first.results[0].status, 'fail');
  assert.ok(first.score < 50, `score ${first.score}`);
});

t('fixing the problems raises the score; nothing is changed by the scan itself', async () => {
  Object.assign(process.env, {
    SENTINEL_API_KEY: 'a'.repeat(40), GUARD_MODE: 'block', GUARD_CVE: '1', ALERT_WEBHOOK_URL: 'https://hooks.example.test/x',
    JWT_ACCESS_SECRET: 'b'.repeat(64), JWT_REFRESH_SECRET: 'c'.repeat(64), AUDIT_CHAIN: '1', AUDIT_CHAIN_KEY: 'd'.repeat(32),
  });
  delete process.env.OPEN_SIGNUP;
  fs.mkdirSync(path.join(DATA, 'backups'), { recursive: true });
  fs.writeFileSync(path.join(DATA, 'backups', 'sentinel-today.db'), 'x');
  getDb().prepare("UPDATE app_configs SET ssl = 1 WHERE repo_name = 'shop'").run();
  // Switching the chain on takes a restart and a sign-in; that first entry also chains the older ones
  require('../../src/services/auditLogService').log(people.olivia, 'auth.login', 'user', people.olivia.id);
  const second = await (await call('POST', '/audit-scan', people.olivia)).json();
  process.env.SENTINEL_API_KEY = 'test-key-aaaaaaaaaaaaaaaa';
  for (const id of ['auth.signup', 'guard.mode', 'ops.alerts', 'ops.backup', 'auth.jwt', 'trail.chain', 'trail.intact']) {
    assert.strictEqual(by(second, id).status, 'pass', `${id}: ${JSON.stringify(by(second, id))}`);
  }
  assert.strictEqual(by(second, 'app.https', 'shop').status, 'pass');
  assert.ok(second.score > first.score + 20, `${first.score} -> ${second.score}`);
});

t('too many owners and an open owner invite are flagged', async () => {
  for (const n of ['o2', 'o3', 'o4']) addUser(n, 'owner');
  getDb().prepare("INSERT INTO invites (token_hash, role, expires_at) VALUES ('h1', 'owner', datetime('now', '+1 day'))").run();
  const r = await scan.runScan(null);
  assert.strictEqual(by(r, 'access.owners').status, 'warn');
  assert.strictEqual(by(r, 'access.invites').status, 'warn');
});

t('Docker not reachable: the container checks are skipped (not failed) and do not hurt the score', async () => {
  fs.writeFileSync(path.join(TMP, 'no-docker'), '');
  const r = await scan.runScan(null);
  assert.strictEqual(by(r, 'app.containers').status, 'skip');
  assert.ok(!r.results.some((x) => x.id === 'app.root'));
  assert.strictEqual(scan.score([{ severity: 'high', status: 'pass' }, { severity: 'high', status: 'skip' }]), 100);
  assert.strictEqual(scan.score([{ severity: 'high', status: 'pass' }, { severity: 'high', status: 'warn' }]), 75);
  fs.unlinkSync(path.join(TMP, 'no-docker'));
});

t('latest and history; the scan is in the activity trail', async () => {
  const latest = await (await call('GET', '/audit-scan/latest', people.olivia)).json();
  assert.ok(Array.isArray(latest.results) && typeof latest.score === 'number');
  const hist = await (await call('GET', '/audit-scan/history', people.olivia)).json();
  assert.strictEqual(hist.length, 4);
  assert.ok(hist[0].id > hist[1].id && !('results' in hist[0]));
  assert.ok(getDb().prepare("SELECT COUNT(*) AS c FROM audit_log WHERE action = 'security.scan'").get().c >= 4);
});

t('developers and viewers cannot run or read scans', async () => {
  for (const who of [people.dev, people.victor]) {
    assert.strictEqual((await call('POST', '/audit-scan', who)).status, 403);
    assert.strictEqual((await call('GET', '/audit-scan/latest', who)).status, 403);
  }
});

(async () => {
  addUser('olivia', 'owner'); addUser('dev', 'developer'); addUser('victor', 'viewer');
  appConfigService.createAppConfig('shop', 'https://github.com/x/shop', people.olivia.id);
  appConfigService.createAppConfig('web', 'https://github.com/x/web', people.olivia.id);
  getDb().prepare("UPDATE app_configs SET domain = 'shop.example.test', ssl = 0 WHERE repo_name = 'shop'").run();
  fs.mkdirSync(path.join(REPOS, 'shop', 'preflight'), { recursive: true });
  fs.writeFileSync(path.join(REPOS, 'shop', 'preflight', 'deploy-shop-1.json'), JSON.stringify({
    passed: false, blocking: [{ rule: 'aws-access-key', file: 'src/a.js', line: 3 }],
    warnings: [{ rule: 'committed-env-file', file: '.env', line: 1 }],
  }));
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`  ok  ${name}`); } catch (err) { failed++; console.log(`  FAIL ${name}\n       ${err.stack.split('\n').slice(0, 3).join('\n       ')}`); }
  }
  server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(failed ? `${failed} failed` : `all ${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();
