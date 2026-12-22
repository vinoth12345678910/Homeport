const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { extractEnvReads, dockerfileEnvNames, readEnvFileNames, scanEnvDrift, mergeIntoReport } = require('../../src/services/envDriftScanner');

const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const roots = [];
function repo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-envdrift-'));
  roots.push(dir);
  for (const [name, content] of Object.entries(files)) {
    const full = path.join(dir, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return dir;
}
const summary = (reads) => reads.map((r) => `${r.name}:${r.line}:${r.required ? 'req' : 'opt'}`);

t('js: dot and bracket reads, with and without defaults', () => {
  const src = [
    'const a = process.env.DATABASE_URL;',
    "const b = process.env.API_KEY || 'dev';",
    'const c = process.env.TIMEOUT ?? 30;',
    "const d = process.env['REDIS_URL'];",
    'const e = process.env["MODE"] || "x";',
    'const f = process.env[dynamicName];',
  ].join('\n');
  assert.deepStrictEqual(summary(extractEnvReads(src, '.js')), ['DATABASE_URL:1:req', 'API_KEY:2:opt', 'TIMEOUT:3:opt', 'REDIS_URL:4:req', 'MODE:5:opt']);
});
t('js: destructuring, defaults, aliases, rest and multi-line', () => {
  const src = [
    'const { A, B = "d", C: renamed, D: other = 1, ...rest } = process.env;',
    'const {',
    '  MULTI_ONE,',
    '  MULTI_TWO = "x",',
    '} = process.env;',
  ].join('\n');
  assert.deepStrictEqual(summary(extractEnvReads(src, '.ts')), ['A:1:req', 'B:1:opt', 'C:1:req', 'D:1:opt', 'MULTI_ONE:3:req', 'MULTI_TWO:4:opt']);
});
t('js: comment lines are ignored and line numbers stay right', () => {
  const src = ['// process.env.COMMENTED', '/* x', ' * process.env.IN_BLOCK', ' */', 'const x = process.env.REAL;'].join('\n');
  assert.deepStrictEqual(summary(extractEnvReads(src, '.js')), ['REAL:5:req']);
});
t('js: template-literal key and unknown extension', () => {
  assert.deepStrictEqual(summary(extractEnvReads('const x = process.env[`TPL`];', '.jsx')), ['TPL:1:req']);
  assert.deepStrictEqual(extractEnvReads('process.env.X', '.rb'), []);
});

t('python: environ[], get() and getenv() with and without defaults; assignment is not a read', () => {
  const src = [
    'import os',
    'a = os.environ["SECRET_KEY"]',
    "b = os.environ.get('DB_HOST')",
    "c = os.environ.get('DB_PORT', '5432')",
    "d = os.getenv('REDIS')",
    'e = os.getenv("CACHE", None)',
    "os.environ['SET_BY_APP'] = 'v'",
    '# os.getenv("COMMENTED")',
  ].join('\n');
  assert.deepStrictEqual(summary(extractEnvReads(src, '.py')), ['SECRET_KEY:2:req', 'DB_HOST:3:req', 'DB_PORT:4:opt', 'REDIS:5:req', 'CACHE:6:opt']);
});

t('go: Getenv is required, LookupEnv is optional', () => {
  const src = ['x := os.Getenv("DATABASE_URL")', 'v, ok := os.LookupEnv("OPTIONAL")'].join('\n');
  assert.deepStrictEqual(summary(extractEnvReads(src, '.go')), ['DATABASE_URL:1:req', 'OPTIONAL:2:opt']);
});

t('js: conditions, comparisons and assign-then-check are optional; direct use stays required', () => {
  const src = [
    'const a = process.env.TERN ? 1 : 2;',
    "const b = process.env.CMP !== '0';",
    'if (process.env.IFX) { run(); }',
    'const c = !process.env.NEG;',
    'const d = process.env.AND && other;',
    'const url = process.env.CHECKED;',
    "if (!url) throw new Error('x');",
    'const conn = process.env.STILL_REQUIRED;',
    'connect(conn);',
    "const e = process.env.USED_DIRECT + '/x';",
    'const flag = Boolean(process.env.BOOL);',
  ].join('\n');
  const got = Object.fromEntries(extractEnvReads(src, '.js').map((r) => [r.name, r.required ? 'req' : 'opt']));
  assert.deepStrictEqual(got, { TERN: 'opt', CMP: 'opt', IFX: 'opt', NEG: 'opt', AND: 'opt', CHECKED: 'opt', STILL_REQUIRED: 'req', USED_DIRECT: 'req', BOOL: 'opt' });
});
t('python: conditions and assign-then-check are optional; direct use stays required', () => {
  const src = [
    'import os',
    'if os.getenv("PY_IF"):',
    '    pass',
    'x = os.getenv("PY_ASSIGN")',
    'if not x:',
    '    pass',
    'y = os.environ.get("PY_OR") or "d"',
    'z = os.getenv("PY_REQ")',
    'use(z)',
    'k = os.environ["PY_KEYERROR"]',
  ].join('\n');
  const got = Object.fromEntries(extractEnvReads(src, '.py').map((r) => [r.name, r.required ? 'req' : 'opt']));
  assert.deepStrictEqual(got, { PY_IF: 'opt', PY_ASSIGN: 'opt', PY_OR: 'opt', PY_REQ: 'req', PY_KEYERROR: 'req' });
});
t('go: comparisons and assign-then-check are optional; direct use stays required', () => {
  const src = [
    'a := os.Getenv("GO_CHECKED")',
    'if a == "" {',
    '}',
    'b := os.Getenv("GO_REQ")',
    'use(b)',
    'if os.Getenv("GO_DIRECT") != "" {',
    '}',
  ].join('\n');
  const got = Object.fromEntries(extractEnvReads(src, '.go').map((r) => [r.name, r.required ? 'req' : 'opt']));
  assert.deepStrictEqual(got, { GO_CHECKED: 'opt', GO_REQ: 'req', GO_DIRECT: 'opt' });
});
t('regression: the patterns that were false alarms on a real codebase', () => {
  const dir = repo({
    'server.js': "const ADMIN_USERNAME = process.env.ADMIN_USERNAME;\nconst ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;\nasync function seed() {\n  if (!ADMIN_USERNAME || !ADMIN_PASSWORD) return;\n}\n",
    'alert.js': 'function send() {\n  const webhookUrl = process.env.ALERT_WEBHOOK_URL;\n  if (!webhookUrl) return;\n}\n',
    'hosts.js': "const dev = process.env.ALLOWED_HOSTS ? process.env.ALLOWED_HOSTS.split(',') : [];\n",
    'cors.js': "const origin = process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(',') : ['http://localhost:3000'];\n",
    'cli.js': "const opts = { requireDockerfile: process.env.GUARD_REQUIRE_DOCKERFILE !== '0' };\n",
    'real.js': 'const url = process.env.DATABASE_URL;\nconnect(url);\n',
  });
  assert.deepStrictEqual(scanEnvDrift(dir, []).missing, ['DATABASE_URL']);
});

t('Dockerfile ENV names, both forms', () => {
  const names = dockerfileEnvNames('FROM node\nENV A=1 B="two words" C=3\nENV D four\nRUN echo ENV E=5\n');
  assert.deepStrictEqual([...names].sort(), ['A', 'B', 'C', 'D']);
});
t('env file names only: comments, export prefix, blank lines; values are never returned', () => {
  const dir = repo({ '.env.deployment': '# comment\nA=1\nexport B=two\n\n# C=<decryption error>\nD=secret=with=equals\n' });
  const names = readEnvFileNames(path.join(dir, '.env.deployment'));
  assert.deepStrictEqual(names, ['A', 'B', 'D']);
  assert.deepStrictEqual(readEnvFileNames('/definitely/not/here'), []);
});

t('reports required variables that are not set, with file:line; names only', () => {
  const dir = repo({
    'src/db.js': 'const url = process.env.DATABASE_URL;\n',
    'src/app.js': "const k = process.env.API_KEY || 'dev';\nconst s = process.env.SESSION_SECRET;\n",
  });
  const r = scanDependenciesSafe(dir, ['SESSION_SECRET']);
  assert.deepStrictEqual(r.missing, ['DATABASE_URL']);
  assert.deepStrictEqual(r.warnings.map((w) => [w.rule, w.file, w.line, w.name]), [['missing-env-var', path.join('src', 'db.js'), 1, 'DATABASE_URL']]);
  assert.ok(r.warnings[0].message.includes('DATABASE_URL is read at') && r.warnings[0].message.includes('not set'));
  assert.deepStrictEqual([r.reads, r.skipped], [3, null]);
});
function scanDependenciesSafe(dir, names) { return scanEnvDrift(dir, names); }

t('a variable read with a default somewhere and without one elsewhere is still required', () => {
  const dir = repo({ 'a.js': "const x = process.env.TOKEN || 'd';\n", 'b.js': 'const y = process.env.TOKEN;\n' });
  assert.deepStrictEqual(scanEnvDrift(dir, []).missing, ['TOKEN']);
  const onlyDefaults = repo({ 'a.js': "const x = process.env.TOKEN || 'd';\n" });
  assert.deepStrictEqual(scanEnvDrift(onlyDefaults, []).missing, []);
});
t('well-known names, npm_* and Dockerfile ENV are not reported', () => {
  const dir = repo({
    'Dockerfile': 'FROM node\nENV FROM_IMAGE=1\n',
    'app.js': 'const a = process.env.NODE_ENV, b = process.env.PORT, c = process.env.npm_package_version, d = process.env.FROM_IMAGE, e = process.env.HOME;\n',
  });
  assert.deepStrictEqual(scanEnvDrift(dir, []).missing, []);
});
t('multiple languages in one repo', () => {
  const dir = repo({ 'web/server.js': 'process.env.JS_VAR;\n', 'api/main.py': 'import os\nos.environ["PY_VAR"]\n', 'cmd/main.go': 'os.Getenv("GO_VAR")\n' });
  assert.deepStrictEqual(scanEnvDrift(dir, []).missing, ['GO_VAR', 'JS_VAR', 'PY_VAR']);
});
t('node_modules, tests, build output and symlinks are skipped', () => {
  const dir = repo({
    'node_modules/x/index.js': 'process.env.FROM_DEP;\n',
    'test/a.js': 'process.env.FROM_TEST_DIR;\n',
    'src/app.test.js': 'process.env.FROM_TEST_FILE;\n',
    'src/test_helpers.py': 'import os\nos.getenv("FROM_PY_TEST")\n',
    'dist/out.js': 'process.env.FROM_DIST;\n',
    'src/real.js': 'process.env.REAL_ONE;\n',
  });
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-envdrift-outside-'));
  roots.push(outsideDir);
  fs.writeFileSync(path.join(outsideDir, 'outside.js'), 'process.env.FROM_LINK;\n');
  fs.mkdirSync(path.join(dir, 'lib'));
  fs.symlinkSync(path.join(outsideDir, 'outside.js'), path.join(dir, 'lib', 'linked.js'));
  assert.deepStrictEqual(scanEnvDrift(dir, []).missing, ['REAL_ONE']);
});
t('large files are skipped', () => {
  const dir = repo({ 'big.js': `process.env.IN_BIG;\n${'x'.repeat(1024 * 1024 + 10)}`, 'small.js': 'process.env.IN_SMALL;\n' });
  assert.deepStrictEqual(scanEnvDrift(dir, []).missing, ['IN_SMALL']);
});
t('warnings are capped at 100', () => {
  const dir = repo({ 'many.js': Array.from({ length: 150 }, (_, i) => `process.env.VAR_${String(i).padStart(3, '0')};`).join('\n') });
  const r = scanEnvDrift(dir, []);
  assert.strictEqual(r.warnings.filter((w) => w.rule === 'missing-env-var').length, 100);
  assert.strictEqual(r.missing.length, 150, 'the full list is still available in the summary');
});
t('empty repo and unreadable directory never throw', () => {
  assert.deepStrictEqual(scanEnvDrift(repo({ 'README.md': 'x' }), []).warnings, []);
  const r = scanEnvDrift('/definitely/not/here', []);
  assert.deepStrictEqual([r.warnings, r.missing, r.skipped], [[], [], null]);
});
t('mergeIntoReport adds warnings and a summary but never blocks', () => {
  const report = { passed: true, blocking: [], warnings: [{ rule: 'x' }] };
  mergeIntoReport(report, { warnings: [{ rule: 'missing-env-var' }], reads: 4, missing: ['A'], skipped: null });
  assert.deepStrictEqual([report.passed, report.blocking.length, report.warnings.length], [true, 0, 2]);
  assert.deepStrictEqual(report.env_drift, { reads: 4, missing: ['A'], skipped: null });
});
t('values never appear in findings', () => {
  const fakeKey = 'sk_' + 'live_' + 'abcdefghijklmnop1234';
  const dir = repo({ 'a.js': `const k = process.env.API_KEY; const real = '${fakeKey}';\n` });
  const r = scanEnvDrift(dir, []);
  assert.ok(!JSON.stringify(r).includes(fakeKey));
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}\n     ${e.message}`); }
  }
  for (const d of roots) fs.rmSync(d, { recursive: true, force: true });
  if (failed) { console.error(`${failed} test(s) failed`); process.exit(1); }
  console.log('all envDriftScanner tests passed');
})();
