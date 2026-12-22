// An install made when the product was called Sentinel: started once by the new version, everything must still be there.
const assert = require('assert');
const cp = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'hp-up-'));
const DATA = path.join(TMP, 'data'); const REPOS = path.join(TMP, 'repos'); const LOGS = path.join(REPOS, 'shop', 'logs');
fs.mkdirSync(DATA); fs.mkdirSync(LOGS, { recursive: true });
const OLD_KEY = 'c'.repeat(64);
const Database = require('better-sqlite3');
const tests = []; const t = (name, fn) => tests.push([name, fn]);
const PORT = 20000 + Math.floor(Math.random() * 20000); const base = `http://127.0.0.1:${PORT}`;
const env = { PATH: process.env.PATH, HOME: TMP, PORT: String(PORT), DATA_PATH: DATA, REPOS_BASE_PATH: REPOS, SCRIPTS_PATH: path.join(ROOT, 'scripts'), ENABLE_MONITORS: '0', NODE_LOG_DOCKER: '0', SENTINEL_BACKUP_DIR: path.join(TMP, 'bk') };

function makeOldInstall() {
  cp.execFileSync(process.execPath, ['-e', "require('./src/config'); require('./src/db').getDb()"], { cwd: ROOT, env });
  fs.renameSync(path.join(DATA, 'homeport.db'), path.join(DATA, 'sentinel.db'));
  const db = new Database(path.join(DATA, 'sentinel.db'));
  db.prepare('DELETE FROM _schema_version WHERE version > 17').run();
  db.prepare("INSERT INTO users (username, email, password_hash, role) VALUES ('olivia', 'o@example.test', 'x', 'owner')").run();
  db.prepare("INSERT INTO app_configs (repo_name, user_id) VALUES ('shop', 1)").run();
  fs.writeFileSync(path.join(LOGS, 'sentinel.log'), `[${new Date().toISOString()}] [INFO] [-] an old line\n`);
  const { ino, size } = fs.statSync(path.join(LOGS, 'sentinel.log'));
  db.prepare("INSERT INTO node_logs (at, source, level, app, message) VALUES (?, 'sentinel', 'info', 'shop', 'an old line')").run(new Date().toISOString());
  db.prepare("INSERT INTO node_log_cursors (name, value) VALUES ('sentinel:shop', ?)").run(JSON.stringify({ ino, offset: size }));
  db.prepare("INSERT INTO settings (key, value) VALUES ('base_domain', 'example.test') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
  db.close();
  const file = path.join(DATA, 'secrets.json');
  const { HOMEPORT_API_KEY, ...secrets } = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...secrets, SENTINEL_API_KEY: OLD_KEY }));
}
const get = (url, headers = {}) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port: PORT, path: url, headers }, (r) => { let body = ''; r.on('data', (d) => { body += d; }); r.on('end', () => resolve({ status: r.statusCode, location: r.headers.location, body })); }).on('error', reject);
});

t('the database, the server key and the people are still there', async () => {
  const members = await get('/members', { 'x-api-key': OLD_KEY });
  assert.strictEqual(members.status, 200); assert.strictEqual(JSON.parse(members.body)[0].username, 'olivia');
  assert.ok(!fs.existsSync(path.join(DATA, 'homeport.db')), 'no second, empty database');
  assert.ok(!fs.existsSync(path.join(DATA, 'setup-code')), 'nobody can claim it again');
  const secrets = JSON.parse(fs.readFileSync(path.join(DATA, 'secrets.json'), 'utf8'));
  assert.deepStrictEqual([secrets.HOMEPORT_API_KEY, secrets.SENTINEL_API_KEY], [OLD_KEY, undefined]);
});

t('old lines are kept once under the new name, and new ones go on in the same file', async () => {
  assert.deepStrictEqual(fs.readdirSync(LOGS).filter((f) => /^(homeport|sentinel)/.test(f)), ['homeport.log']);
  fs.appendFileSync(path.join(LOGS, 'homeport.log'), `[${new Date().toISOString()}] [INFO] [-] a new line\n`);
  await fetch(`${base}/nodelogs/collect`, { method: 'POST', headers: { 'x-api-key': OLD_KEY } });
  const db = new Database(path.join(DATA, 'sentinel.db'), { readonly: true });
  const rows = db.prepare("SELECT source, message FROM node_logs WHERE app = 'shop' ORDER BY id").all(); db.close();
  assert.deepStrictEqual(rows.map((r) => r.source), ['homeport', 'homeport']);
  assert.ok(/old line/.test(rows[0].message) && /new line/.test(rows[1].message));
});

t('both dashboard names answer, and old links reach the page under its new address', async () => {
  for (const host of ['homeport.example.test', 'sentinel.example.test']) assert.strictEqual((await get('/health', { host })).status, 200, host);
  for (const [from, to] of [['/sentinel', '/homeport'], ['/sentinel/invite/abc?x=1', '/homeport/invite/abc?x=1'], ['/sentinel?a=1', '/homeport?a=1']]) {
    const r = await get(from); assert.deepStrictEqual([r.status, r.location], [301, to]);
  }
  assert.strictEqual((await get('/sentinel/apps', { 'x-api-key': OLD_KEY })).status, 200, 'API calls under the old prefix work');
  assert.strictEqual((await get('/sentinel//evil.example/x')).location, undefined, 'never another site');
});

t('the scripts find the key under either name', async () => {
  const dir = fs.mkdtempSync(path.join(TMP, 'sh-'));
  const read = (extra) => cp.execFileSync('bash', ['-c', `cd "${ROOT}/scripts" && . ./common.sh && echo "$HOMEPORT_API_KEY"`], { env: { PATH: process.env.PATH, ...extra }, encoding: 'utf8' }).trim();
  fs.writeFileSync(path.join(dir, 'secrets.json'), JSON.stringify({ SENTINEL_API_KEY: 'from-file' }));
  assert.deepStrictEqual([read({ DATA_PATH: dir }), read({ SENTINEL_API_KEY: 'from-env' })], ['from-file', 'from-env']);
});

t('the command line reads its old settings folder and goes on with the old data volume', async () => {
  const home = fs.mkdtempSync(path.join(TMP, 'home-')); const bin = path.join(home, 'bin'); const log = path.join(home, 'log');
  fs.mkdirSync(path.join(home, '.sentinel')); fs.mkdirSync(bin);
  fs.writeFileSync(path.join(home, '.sentinel', 'config.json'), JSON.stringify({ url: base, username: 'olivia', token: 'x' }));
  fs.writeFileSync(path.join(bin, 'docker'), `#!/bin/bash\necho "$*" >> "${log}"\ncase "$1 $2 $3" in "volume inspect sentinel-data") exit 0;; "volume inspect "*) exit 1;; "container inspect "*) echo "sentinel:1.0.0";; esac\n`, { mode: 0o755 });
  const cli = (...args) => cp.execFileSync(process.execPath, [path.join(ROOT, 'cli/bin/homeport.js'), ...args], { env: { PATH: `${bin}:${process.env.PATH}`, HOME: home }, encoding: 'utf8' });
  assert.match(cli('status'), /olivia/);
  assert.match(cli('up', '--port', String(PORT), '--no-setup'), /Replacing the container "sentinel"/);
  const calls = fs.readFileSync(log, 'utf8').split('\n');
  assert.ok(calls.indexOf('rm -f sentinel') !== -1 && calls.findIndex((l) => /^run .*-v sentinel-data:\/data/.test(l)) > calls.indexOf('rm -f sentinel'), calls.join('\n'));
  assert.ok(fs.existsSync(path.join(home, '.homeport', 'config.json')));
});

(async () => {
  makeOldInstall();
  const server = cp.spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: 'ignore' });
  let failed = 0;
  try {
    for (let i = 0; i < 80; i += 1) { try { await get('/health'); break; } catch { await new Promise((r) => setTimeout(r, 200)); } }
    for (const [name, fn] of tests) { try { await fn(); console.log(`ok   ${name}`); } catch (err) { failed += 1; console.log(`FAIL ${name}\n     ${err.message.split('\n').slice(0, 8).join('\n     ')}`); } }
  } finally { server.kill('SIGKILL'); }
  console.log(failed ? `${failed} failed` : 'all upgrade_from_sentinel tests passed');
  process.exit(failed ? 1 : 0);
})();
