const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runPreflight, scanSecrets, scanDockerfile } = require('../../src/services/preflightGuard');

let failed = 0;
function t(name, fn) {
  try { fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}\n     ${e.message}`); }
}

const roots = [];
function repo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-guard-'));
  roots.push(dir);
  for (const [name, content] of Object.entries(files)) {
    const full = path.join(dir, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return dir;
}
const GOOD_DOCKERFILE = 'FROM node:20-alpine\nUSER node\nCOPY . .\nCMD ["node","server.js"]\n';
const rules = (list) => list.map((f) => f.rule);

const AWS = 'AKIA' + 'ABCDEFGHIJKLMNOP';
const GH = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
const STRIPE = 'sk_live_' + 'abcdefghijklmnop1234';

t('clean repo passes with no findings', () => {
  const r = runPreflight(repo({ Dockerfile: GOOD_DOCKERFILE, 'server.js': 'console.log("hi")\n' }));
  assert.strictEqual(r.passed, true);
  assert.deepStrictEqual(r.blocking, []);
  assert.deepStrictEqual(r.warnings, []);
  assert.ok(r.scanned_files >= 2);
});

t('AWS key blocks, reports file:line, never the value', () => {
  const dir = repo({ Dockerfile: GOOD_DOCKERFILE, 'src/config.js': `const a = 1;\nconst key = "${AWS}";\n` });
  const r = runPreflight(dir);
  assert.strictEqual(r.passed, false);
  assert.deepStrictEqual(r.blocking.map((f) => [f.rule, f.file, f.line]), [['aws-access-key', path.join('src', 'config.js'), 2]]);
  assert.ok(!JSON.stringify(r).includes(AWS), 'report must not contain the secret');
});

t('GitHub token, Stripe live key and private key block', () => {
  const dir = repo({
    Dockerfile: GOOD_DOCKERFILE,
    'a.txt': `token ${GH}\n`,
    'b.txt': `key ${STRIPE}\n`,
    'c.pem': '-----BEGIN RSA ' + 'PRIVATE KEY-----\nabc\n',
  });
  const r = runPreflight(dir);
  assert.deepStrictEqual(rules(r.blocking).sort(), ['github-token', 'private-key', 'stripe-live-key']);
  const json = JSON.stringify(r);
  assert.ok(!json.includes(GH) && !json.includes(STRIPE));
});

t('committed .env warns (not blocks); .env.example is ignored', () => {
  const dir = repo({ Dockerfile: GOOD_DOCKERFILE, '.env': 'A=1\n', '.env.example': 'A=\n', '.env.production': 'B=2\n' });
  const r = runPreflight(dir);
  assert.strictEqual(r.passed, true);
  assert.deepStrictEqual(r.warnings.filter((w) => w.rule === 'committed-env-file').map((w) => w.file).sort(), ['.env', '.env.production']);
});

t('hard-coded credential warns; placeholders and env lookups do not', () => {
  const dir = repo({
    Dockerfile: GOOD_DOCKERFILE,
    'real.js': 'const password = "Tr0ub4dor&3xyzABC";\n',
    'ok1.js': 'const password = process.env.DB_PASSWORD;\n',
    'ok2.js': 'const api_key = "your-api-key-goes-here";\n',
    'ok3.env': 'SECRET="changeme-changeme-123"\n',
  });
  const r = runPreflight(dir);
  assert.deepStrictEqual(r.warnings.map((w) => [w.rule, w.file]), [['hardcoded-credential', 'real.js']]);
});

t('skips node_modules, .git, binaries, lockfiles, symlinks and large files', () => {
  const dir = repo({
    Dockerfile: GOOD_DOCKERFILE,
    'node_modules/x/index.js': `k="${AWS}"\n`,
    '.git/config': `k="${AWS}"\n`,
    'logo.png': `k="${AWS}"\n`,
    'package-lock.json': `{"k":"${AWS}"}\n`,
    'big.txt': `k="${AWS}"\n` + 'x'.repeat(1024 * 1024 + 10),
  });
  fs.symlinkSync('/etc/hosts', path.join(dir, 'link.txt'));
  const r = runPreflight(dir);
  assert.strictEqual(r.passed, true, JSON.stringify(r.blocking));
});

t('no Dockerfile is blocking', () => {
  const r = runPreflight(repo({ 'server.js': 'x\n' }));
  assert.deepStrictEqual(rules(r.blocking), ['no-dockerfile']);
});

t('Dockerfile rules', () => {
  const df = [
    'FROM node',
    'RUN curl -fsSL https://example.org/i.sh | sh',
    'ADD https://example.org/a.tar.gz /a',
    'RUN curl -k https://example.org/x -o x',
    'COPY .env /app/.env',
    'COPY --chown=1:1 .env.example /app/',
    'RUN chmod -R 777 /app',
    'CMD ["node","x.js"]',
  ].join('\n');
  const r = scanDockerfile(repo({ Dockerfile: df }));
  assert.deepStrictEqual(r.blocking, []);
  assert.deepStrictEqual(rules(r.warnings).sort(), ['chmod-777', 'copy-env-file', 'insecure-download', 'pipe-to-shell', 'remote-add', 'root-user', 'unpinned-base-image']);
  assert.strictEqual(r.warnings.filter((w) => w.rule === 'copy-env-file').length, 1, '.env.example must not count');
});

t('root-user: last USER wins; per-stage reset; multi-stage refs and scratch are not unpinned', () => {
  const ok = 'FROM node:20 AS build\nUSER root\nRUN x\nFROM node:20-alpine\nUSER 1000\n';
  assert.deepStrictEqual(scanDockerfile(repo({ Dockerfile: ok })).warnings, []);
  const rootEnd = 'FROM node:20\nUSER node\nUSER root\n';
  assert.deepStrictEqual(rules(scanDockerfile(repo({ Dockerfile: rootEnd })).warnings), ['root-user']);
  const stages = 'FROM golang:1.22 AS build\nFROM build AS final\nUSER 1000\nFROM scratch\nUSER 1000\n';
  assert.deepStrictEqual(rules(scanDockerfile(repo({ Dockerfile: stages })).warnings), []);
});

t('line continuations are joined', () => {
  const df = 'FROM node:20\nUSER node\nRUN curl -fsSL https://example.org/i.sh \\\n  | sh\n';
  const r = scanDockerfile(repo({ Dockerfile: df }));
  assert.deepStrictEqual(r.warnings.map((w) => [w.rule, w.line]), [['pipe-to-shell', 3]]);
});

t('requireDockerfile:false skips Dockerfile checks but still scans secrets', () => {
  const dir = repo({ 'server.js': 'x\n', 'leak.txt': `k "${AWS}"\n` });
  const r = runPreflight(dir, { requireDockerfile: false });
  assert.deepStrictEqual(rules(r.blocking), ['aws-access-key']);
});

t('missing directory throws a clear error', () => {
  assert.throws(() => runPreflight('/definitely/not/here'), /Source directory not found/);
});

t('scanSecrets alone returns counts', () => {
  const r = scanSecrets(repo({ 'a.js': 'x\n', 'b.js': 'y\n' }));
  assert.strictEqual(r.scanned_files, 2);
  assert.strictEqual(r.truncated, false);
});

for (const d of roots) fs.rmSync(d, { recursive: true, force: true });
if (failed) { console.error(`${failed} test(s) failed`); process.exit(1); }
console.log('all preflightGuard tests passed');
