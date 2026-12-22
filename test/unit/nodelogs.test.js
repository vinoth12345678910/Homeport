const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-nodelogs-'));
const REPOS = path.join(TMP, 'repos'); fs.mkdirSync(REPOS);
const DATA = path.join(TMP, 'data'); fs.mkdirSync(DATA);
const NGINX = path.join(TMP, 'nginx'); fs.mkdirSync(NGINX);
const ACCESS = path.join(NGINX, 'access.log');
const ERRLOG = path.join(NGINX, 'error.log');
const DOCKER = path.join(TMP, 'docker');
fs.writeFileSync(DOCKER, `#!/bin/bash
# Like real docker: events carry the current time; logs honour --since by printing only once (marker file).
NOW=$(date +%s)
case "$1" in
  events) printf '{"Type":"container","Action":"die","Actor":{"Attributes":{"name":"shop","exitCode":"1"}},"timeNano":%s000000000}\\n' "$NOW"
          printf '{"Type":"container","Action":"start","Actor":{"Attributes":{"name":"shop-canary"}},"timeNano":%s000000000}\\n' "$NOW" ;;
  ps) echo shop; echo postgres ;;
  logs) if [ "\${@: -1}" = "shop" ] && [ ! -f "${TMP}/logs-done" ]; then touch "${TMP}/logs-done"; echo "listening on :3000"; echo "Error: connect ECONNREFUSED db:5432"; fi ;;
esac
`, { mode: 0o755 });

Object.assign(process.env, {
  REPOS_BASE_PATH: REPOS, DATA_PATH: DATA, SCRIPTS_PATH: path.resolve(__dirname, '../../scripts'),
  GITHUB_WEBHOOK_SECRET: 'x', HOMEPORT_API_KEY: 'test-key-aaaaaaaaaaaaaaaa', API_RATE_LIMIT_MAX: '100000',
  ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef',
  NGINX_ACCESS_LOG: ACCESS, NGINX_ERROR_LOG: ERRLOG, DOCKER_BIN: DOCKER, NODE_LOG_RETENTION_DAYS: '7',
});

const { getDb } = require('../../src/db');
const appConfigService = require('../../src/services/appConfigService');
const authService = require('../../src/services/authService');
const nodeLogs = require('../../src/services/nodeLogService');
const app = require('../../src/app');

let base; let server;
const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const people = {};
function call(method, url, as) {
  return fetch(base + url, { method, headers: as ? { Authorization: `Bearer ${as.token}` } : {} });
}
function addUser(username, role) {
  const info = getDb().prepare("INSERT INTO users (username, email, password_hash, api_key, role) VALUES (?, ?, 'x', ?, ?)")
    .run(username, `${username}@example.test`, authService.generateApiKey(), role);
  const user = { id: Number(info.lastInsertRowid), username, role };
  user.token = authService.generateAccessToken(user);
  people[username] = user;
}
const all = () => getDb().prepare('SELECT * FROM node_logs ORDER BY id').all();
const append = (f, text) => fs.appendFileSync(f, text);

// A recent time: a fixed date ages past NODE_LOG_RETENTION_DAYS and the line is removed as soon as it is collected.
const RECENT = new Date(Date.now() - 3600000).toISOString();

t('Docker events: only our own containers are kept, and red means an app really failed', async () => {
  appConfigService.createAppConfig('mine', 'https://github.com/acme/mine.git', 1);
  const row = (Action, name, more = {}, Type = 'container') => nodeLogs.dockerEventRow({ Type, Action, time: 1, Actor: { Attributes: { name, ...more } } });
  const ours = { 'sentinel.managed': 'true' };
  for (const skipped of [row('die', 'great_shirley', { exitCode: '0' }), row('die', 'supabase_db', { exitCode: '1' }), row('exec_create: x --password y', 'supabase_db'),
    row('connect', 'bridge', {}, 'network'), row('exec_start: curl /health', 'mine', ours), row('exec_die', 'mine', ours)]) assert.strictEqual(skipped, null);
  const level = (exitCode) => row('die', 'mine', { exitCode }).level;
  assert.deepStrictEqual(['0', '143', '137', '1', '139'].map(level), ['info', 'warn', 'warn', 'error', 'error']);
  assert.strictEqual(row('oom', 'mine').level, 'error');
  assert.deepStrictEqual([row('start', 'mine-pv-dev', ours).app, row('start', 'mine-candidate').app, row('start', 'gone', ours).app], ['mine', 'mine', null]);
  getDb().prepare("DELETE FROM app_configs WHERE repo_name = 'mine'").run();
});

t('collects all sources, with a level and the app where known', async () => {
  fs.mkdirSync(path.join(REPOS, 'shop', 'logs'), { recursive: true });
  append(path.join(REPOS, 'shop', 'logs', 'homeport.log'), `[${RECENT}] [WARN] [deploy-shop-1] Canary aborted: 3 failed checks\n`);
  append(path.join(REPOS, 'shop', 'logs', 'pipeline.log'), '[BUILD] step 3/7 RUN npm ci\n[DEPLOY] ERROR container did not become healthy\n');
  append(ACCESS, '1.2.3.4 - - [04/Dec/2026:10:00:00 +0000] "GET / HTTP/1.1" 200 12 "-" "curl"\n1.2.3.4 - - [04/Dec/2026:10:00:01 +0000] "GET /api HTTP/1.1" 502 0 "-" "curl"\n');
  append(ERRLOG, '2026/12/04 10:00:01 [error] 12#12: *1 connect() failed (111: Connection refused) while connecting to upstream\n');
  const run = await nodeLogs.collect();
  assert.ok(run.added >= 8, JSON.stringify(run));
  const rows = all();
  const find = (src, text) => rows.find((r) => r.source === src && r.message.includes(text));
  assert.strictEqual(find('homeport', 'Canary aborted').level, 'warn');
  assert.strictEqual(find('homeport', 'Canary aborted').app, 'shop');
  assert.strictEqual(find('homeport', 'Canary aborted').at, RECENT);
  assert.strictEqual(find('pipeline', 'did not become healthy').level, 'error');
  assert.strictEqual(find('nginx', '" 502 ').level, 'error');
  assert.strictEqual(find('nginx', '" 200 ').level, 'info');
  assert.strictEqual(find('nginx', 'connect() failed').level, 'error');
  const die = find('docker', 'die shop');
  assert.strictEqual(die.level, 'error'); assert.match(die.message, /exit 1/); assert.strictEqual(die.app, 'shop');
  assert.strictEqual(find('docker', 'start shop-canary').app, 'shop', 'canary container belongs to its app');
  assert.strictEqual(find('container', 'ECONNREFUSED').level, 'error');
  assert.ok(!rows.some((r) => r.source === 'container' && r.message.includes('postgres')), 'only Homeport apps are read');
});

t('nothing is read twice; new lines are picked up', async () => {
  const before = all().filter((r) => r.source !== 'docker' && r.source !== 'container').length;
  await nodeLogs.collect();
  assert.strictEqual(all().filter((r) => r.source !== 'docker' && r.source !== 'container').length, before);
  append(ACCESS, '5.6.7.8 - - [04/Dec/2026:10:01:00 +0000] "POST /login HTTP/1.1" 401 0 "-" "x"\n');
  await nodeLogs.collect();
  const added = all().filter((r) => r.message.includes('POST /login'));
  assert.strictEqual(added.length, 1);
  assert.strictEqual(added[0].level, 'warn');
});

t('a rotated log file is read again from the top', async () => {
  fs.renameSync(ACCESS, `${ACCESS}.1`);
  append(ACCESS, '9.9.9.9 - - [04/Dec/2026:10:02:00 +0000] "GET /after-rotation HTTP/1.1" 200 1 "-" "x"\n');
  await nodeLogs.collect();
  assert.strictEqual(all().filter((r) => r.message.includes('/after-rotation')).length, 1);
});

t('secrets and link tokens never reach the store', async () => {
  append(ACCESS, '1.1.1.1 - - [04/Dec/2026:10:03:00 +0000] "GET /rollback-links/abcDEF123secretTOKEN HTTP/1.1" 200 1 "-" "x"\n');
  append(path.join(REPOS, 'shop', 'logs', 'pipeline.log'), 'connecting with DATABASE_PASSWORD=hunter2hunter2 and postgres://app:s3cretpass@db/x\n');
  await nodeLogs.collect();
  const text = JSON.stringify(all());
  for (const secret of ['abcDEF123secretTOKEN', 'hunter2hunter2', 's3cretpass']) assert.ok(!text.includes(secret), `${secret} leaked`);
  assert.ok(text.includes('/rollback-links/[REDACTED]'));
});

t('retention: lines older than NODE_LOG_RETENTION_DAYS are removed', () => {
  getDb().prepare("INSERT INTO node_logs (at, source, level, app, message) VALUES ('2000-01-01T00:00:00.000Z', 'nginx', 'info', NULL, 'ancient')").run();
  nodeLogs.prune();
  assert.ok(!all().some((r) => r.message === 'ancient'));
});

t('API: filters, search (literal %), live tail and summary for the owner', async () => {
  const j = async (u) => (await call('GET', u, people.olivia)).json();
  const errors = await j('/nodelogs?level=error');
  assert.ok(errors.lines.length >= 4 && errors.lines.every((l) => l.level === 'error'));
  const nginx = await j('/nodelogs?source=nginx');
  assert.ok(nginx.lines.every((l) => l.source === 'nginx'));
  const shop = await j('/nodelogs?app=shop&q=ECONNREFUSED');
  assert.strictEqual(shop.lines.length, 1);
  assert.strictEqual((await j('/nodelogs?q=%25')).lines.length, 0);
  const newest = (await j('/nodelogs?limit=1')).lines[0].id;
  append(ACCESS, '2.2.2.2 - - [04/Dec/2026:10:04:00 +0000] "GET /tail-me HTTP/1.1" 200 1 "-" "x"\n');
  await call('POST', '/nodelogs/collect', people.olivia);
  const tail = await j(`/nodelogs?after_id=${newest}`);
  assert.ok(tail.lines.some((l) => l.message.includes('/tail-me')));
  assert.ok(tail.lines.every((l) => l.id > newest));
  const sum = await j('/nodelogs/summary');
  assert.ok(sum.sources.nginx.error >= 1 && sum.errors_24h >= 4);
  assert.ok(sum.apps.includes('shop'));
  const dl = await call('GET', '/nodelogs/download?source=docker', people.olivia);
  assert.match(dl.headers.get('content-disposition'), /homeport-node-logs-/);
  assert.match(await dl.text(), /ERROR docker\/shop container die shop/);
});

t('API: developers and viewers are refused', async () => {
  for (const who of [people.dev, people.victor]) {
    assert.strictEqual((await call('GET', '/nodelogs', who)).status, 403);
    assert.strictEqual((await call('POST', '/nodelogs/collect', who)).status, 403);
  }
});

(async () => {
  addUser('olivia', 'owner'); addUser('dev', 'developer'); addUser('victor', 'viewer');
  appConfigService.createAppConfig('shop', 'https://github.com/x/shop', people.olivia.id);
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
