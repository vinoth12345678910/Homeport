const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-driftstage-'));
const REPOS = path.join(TMP, 'repos');
const SECRET_VALUE = 'ZZ-super-secret-value-9876';

function makeRepo(name, { envFile = true } = {}) {
  const src = path.join(REPOS, name, 'source');
  fs.mkdirSync(path.join(src, 'src'), { recursive: true });
  fs.writeFileSync(path.join(src, 'Dockerfile'), 'FROM node:20-alpine\nUSER node\n');
  fs.writeFileSync(path.join(src, 'src', 'db.js'), [
    'const url = process.env.DATABASE_URL;',
    "const key = process.env.API_KEY || 'dev';",
    'const secret = process.env.SESSION_SECRET;',
  ].join('\n') + '\n');
  if (envFile) fs.writeFileSync(path.join(REPOS, name, '.env.deployment'), `SESSION_SECRET=${SECRET_VALUE}\n`);
}

function runStage(repo, env) {
  return new Promise((resolve) => {
    const child = spawn('bash', ['./preflight.sh', repo, 'dep-1'], {
      cwd: path.join(ROOT, 'scripts'),
      env: { ...process.env, REPOS_DIR: REPOS, NODE_BIN: process.execPath, GUARD_ENV_DRIFT: '', GUARD_CVE: '', ...env },
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => resolve({ code, out }));
  });
}
const reportText = (repo) => fs.readFileSync(path.join(REPOS, repo, 'preflight', 'dep-1.json'), 'utf8');
const report = (repo) => JSON.parse(reportText(repo));

const tests = [];
const t = (name, fn) => tests.push([name, fn]);

t('GUARD_ENV_DRIFT unset: nothing about env drift', async () => {
  const r = await runStage('drift', { GUARD_MODE: 'warn' });
  assert.strictEqual(r.code, 0, r.out);
  assert.ok(!r.out.includes('missing-env-var'));
  assert.strictEqual(report('drift').env_drift, undefined);
});
t('warn mode: reports exactly the required variable that is not set, with file:line', async () => {
  const r = await runStage('drift', { GUARD_MODE: 'warn', GUARD_ENV_DRIFT: '1' });
  assert.strictEqual(r.code, 0, r.out);
  assert.ok(r.out.includes(`[GUARD] warning  ${path.join('src', 'db.js')}:1 [missing-env-var] DATABASE_URL is read at ${path.join('src', 'db.js')}:1 but is not set for this app`), r.out);
  assert.ok(!r.out.includes('SESSION_SECRET is read'), 'a variable that is set must not be flagged');
  assert.ok(!r.out.includes('API_KEY is read'), 'a read with a default must not be flagged');
  assert.ok(r.out.includes('env drift: 1 missing'), r.out);
  assert.deepStrictEqual(report('drift').env_drift, { reads: 3, missing: ['DATABASE_URL'], skipped: null });
});
t('the value of a set variable never appears in the logs or the report', async () => {
  const r = await runStage('drift', { GUARD_MODE: 'warn', GUARD_ENV_DRIFT: '1' });
  assert.ok(!r.out.includes(SECRET_VALUE), 'value leaked into the log output');
  assert.ok(!reportText('drift').includes(SECRET_VALUE), 'value leaked into the report');
});
t('block mode: env drift is advisory and never blocks', async () => {
  const r = await runStage('drift', { GUARD_MODE: 'block', GUARD_ENV_DRIFT: '1' });
  assert.strictEqual(r.code, 0, r.out);
  assert.strictEqual(report('drift').passed, true);
  assert.deepStrictEqual(report('drift').blocking, []);
});
t('no env file at all: every required variable is reported', async () => {
  const r = await runStage('noenv', { GUARD_MODE: 'warn', GUARD_ENV_DRIFT: '1' });
  assert.strictEqual(r.code, 0, r.out);
  assert.deepStrictEqual(report('noenv').env_drift.missing, ['DATABASE_URL', 'SESSION_SECRET']);
});
t('GUARD_MODE=off skips the check entirely', async () => {
  fs.rmSync(path.join(REPOS, 'drift', 'preflight'), { recursive: true, force: true });
  const r = await runStage('drift', { GUARD_MODE: 'off', GUARD_ENV_DRIFT: '1' });
  assert.strictEqual(r.code, 0, r.out);
  assert.ok(!fs.existsSync(path.join(REPOS, 'drift', 'preflight')));
});
t('works together with the CVE gate; an unreachable OSV does not affect the drift result', async () => {
  const r = await runStage('drift', { GUARD_MODE: 'block', GUARD_ENV_DRIFT: '1', GUARD_CVE: '1', OSV_API_URL: 'http://127.0.0.1:1' });
  assert.strictEqual(r.code, 0, r.out);
  const rep = report('drift');
  assert.deepStrictEqual(rep.env_drift.missing, ['DATABASE_URL']);
  assert.ok(rep.dependencies && rep.dependencies.checked === 0);
  assert.ok(r.out.includes('env drift: 1 missing'), r.out);
});

(async () => {
  makeRepo('drift');
  makeRepo('noenv', { envFile: false });
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}\n     ${e.message}`); }
  }
  fs.rmSync(TMP, { recursive: true, force: true });
  if (failed) { console.error(`${failed} test(s) failed`); process.exit(1); }
  console.log('all env_drift_stage tests passed');
})();
