const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-quarapi-'));
const REPOS = path.join(TMP, 'repos'); fs.mkdirSync(REPOS);
const DATA = path.join(TMP, 'data'); fs.mkdirSync(DATA);
const BIN = path.join(TMP, 'bin'); fs.mkdirSync(BIN);
const DOCKER_LOG = path.join(TMP, 'docker.log');
Object.assign(process.env, {
  REPOS_BASE_PATH: REPOS, DATA_PATH: DATA, SCRIPTS_PATH: path.resolve(__dirname, '../../scripts'),
  GITHUB_WEBHOOK_SECRET: 'x', HOMEPORT_API_KEY: 'test-key-aaaaaaaaaaaaaaaa', DOCKER_LOG,
});
process.env.PATH = `${BIN}:${process.env.PATH}`;
fs.writeFileSync(path.join(BIN, 'docker'), `#!/bin/bash
echo "$*" >> "$DOCKER_LOG"
case "$1" in
  inspect) [ -f "$NO_CONTAINER_FLAG" ] && exit 1; echo '[{"State":{"Running":true},"Config":{"Env":["A=secretvalue1"]},"HostConfig":{"RestartPolicy":{"Name":"no"}},"NetworkSettings":{"Networks":{"bridge":{}}}}]';;
  logs) echo "hello from app";;
  diff) echo "A /tmp/x";;
  top) echo "PID CMD";;
  stats) echo "CONTAINER CPU";;
  pause|network) [ -f "$FAIL_CONTAIN_FLAG" ] && exit 1;;
esac
exit 0
`, { mode: 0o755 });
process.env.NO_CONTAINER_FLAG = path.join(TMP, 'no-container');
process.env.FAIL_CONTAIN_FLAG = path.join(TMP, 'fail-contain');

const appConfigService = require('../../src/services/appConfigService');
const { getDb } = require('../../src/db');
const app = require('../../src/app');

const ADMIN_KEY = process.env.HOMEPORT_API_KEY;
let base; let server;
const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const call = (method, url, { key = ADMIN_KEY, body } = {}) => fetch(base + url, {
  method,
  headers: { ...(key ? { 'x-api-key': key } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
  body: body ? JSON.stringify(body) : undefined,
});
const json = async (r) => ({ status: r.status, body: await r.json().catch(() => null) });
const calls = () => fs.readFileSync(DOCKER_LOG, 'utf8').split('\n').filter(Boolean);
const clearCalls = () => fs.writeFileSync(DOCKER_LOG, '');
const marker = path.join(REPOS, 'myapp', 'quarantined.txt');

t('requires authentication', async () => {
  assert.strictEqual((await call('POST', '/apps/myapp/quarantine', { key: null })).status, 401);
  assert.strictEqual((await call('GET', '/apps/myapp/quarantine', { key: null })).status, 401);
  assert.strictEqual((await call('GET', '/apps/myapp/quarantine/evidence', { key: null })).status, 401);
});
t('a user who does not own the app (and is not an admin) cannot touch it', async () => {
  const r = await json(await call('POST', '/apps/myapp/quarantine', { key: 'stranger-key-123' }));
  assert.strictEqual(r.status, 401);
  const db = getDb();
  db.prepare("INSERT INTO users (username, email, password_hash, api_key, role) VALUES ('mallory', 'm@x.io', 'x', ?, 'member')").run(require('../../src/services/authService').hashToken('mallory-key-123456'));
  clearCalls();
  assert.strictEqual((await call('POST', '/apps/myapp/quarantine', { key: 'mallory-key-123456' })).status, 404);
  assert.strictEqual((await call('GET', '/apps/myapp/quarantine', { key: 'mallory-key-123456' })).status, 404);
  assert.strictEqual((await call('GET', '/apps/myapp/quarantine/evidence', { key: 'mallory-key-123456' })).status, 404);
  assert.deepStrictEqual(calls(), [], 'no docker command for a forbidden caller');
  assert.ok(!fs.existsSync(marker));
});
t('the app owner can quarantine; an invalid repo name and a non-string reason are rejected', async () => {
  const db = getDb();
  const owner = db.prepare("INSERT INTO users (username, email, password_hash, api_key, role) VALUES ('alice', 'a@x.io', 'x', ?, 'member')").run(require('../../src/services/authService').hashToken('alice-key-1234567'));
  db.prepare('UPDATE app_configs SET user_id = ? WHERE repo_name = ?').run(owner.lastInsertRowid, 'myapp');
  assert.strictEqual((await call('POST', '/apps/bad%20name/quarantine')).status, 400);
  assert.strictEqual((await call('POST', '/apps/myapp/quarantine', { body: { reason: 42 } })).status, 400);
  clearCalls();
  const r = await json(await call('POST', '/apps/myapp/quarantine', { key: 'alice-key-1234567', body: { reason: 'miner suspected' } }));
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.contained, true);
  assert.ok(r.body.evidence_dir.startsWith('quarantine'));
  assert.ok(fs.existsSync(marker));
});
t('status shows the quarantine; a second quarantine is a 409', async () => {
  const s = await json(await call('GET', '/apps/myapp/quarantine'));
  assert.strictEqual(s.status, 200);
  assert.deepStrictEqual([s.body.quarantined, s.body.reason, s.body.by.username], [true, 'miner suspected', 'alice']);
  assert.strictEqual((await call('POST', '/apps/myapp/quarantine')).status, 409);
});
t('evidence downloads as a gzip tarball with the expected files and no secret values', async () => {
  const r = await call('GET', '/apps/myapp/quarantine/evidence');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.headers.get('content-type'), 'application/gzip');
  assert.ok(/attachment; filename="quarantine-myapp-.*\.tar\.gz"/.test(r.headers.get('content-disposition')));
  const file = path.join(TMP, 'evidence.tar.gz');
  fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  const listing = execFileSync('tar', ['-tzf', file]).toString();
  for (const f of ['logs.txt', 'diff.txt', 'top.txt', 'inspect.json', 'stats.txt']) assert.ok(listing.includes(f), `${f} missing from: ${listing}`);
  const inspect = execFileSync('tar', ['-xzOf', file, './inspect.json']).toString();
  assert.ok(!inspect.includes('secretvalue1') && inspect.includes('A=[REDACTED]'));
});
t('release brings the app back and removes the quarantine', async () => {
  clearCalls();
  const r = await json(await call('POST', '/apps/myapp/quarantine/release'));
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.released, true);
  assert.ok(!fs.existsSync(marker));
  assert.deepStrictEqual((await json(await call('GET', '/apps/myapp/quarantine'))).body, { quarantined: false });
  assert.strictEqual((await call('POST', '/apps/myapp/quarantine/release')).status, 409, 'releasing twice is a 409');
  assert.strictEqual((await call('GET', '/apps/myapp/quarantine/evidence')).status, 404, 'no evidence once released');
});
t('app without a running container: 404 and no marker', async () => {
  fs.writeFileSync(process.env.NO_CONTAINER_FLAG, '1');
  const r = await json(await call('POST', '/apps/myapp/quarantine'));
  fs.rmSync(process.env.NO_CONTAINER_FLAG);
  assert.strictEqual(r.status, 404);
  assert.ok(!fs.existsSync(marker));
});
t('evidence saved but nothing could be frozen: a loud 500, marker kept', async () => {
  fs.writeFileSync(process.env.FAIL_CONTAIN_FLAG, '1');
  const r = await json(await call('POST', '/apps/myapp/quarantine'));
  fs.rmSync(process.env.FAIL_CONTAIN_FLAG);
  assert.strictEqual(r.status, 500);
  assert.strictEqual(r.body.contained, false);
  assert.ok(fs.existsSync(marker), 'automation must keep away even though containment failed');
});
t('existing endpoints still work', async () => {
  assert.strictEqual((await call('GET', '/health', { key: null })).status, 200);
});

(async () => {
  appConfigService.createAppConfig('myapp', 'https://github.com/x/myapp');
  fs.mkdirSync(path.join(REPOS, 'myapp'), { recursive: true });
  fs.writeFileSync(DOCKER_LOG, '');
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;

  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}\n     ${e.message}`); }
  }
  server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  if (failed) { console.error(`${failed} test(s) failed`); process.exit(1); }
  console.log('all quarantine_api tests passed');
  process.exit(0);
})();
