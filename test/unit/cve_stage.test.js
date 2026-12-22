const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-cvestage-'));
const REPOS = path.join(TMP, 'repos');

let osvRequests = 0;
const detail = (severity, name, fixed) => ({
  database_specific: { severity },
  affected: [{ package: { name, ecosystem: 'npm' }, ranges: [{ events: [{ introduced: '0' }, { fixed }] }] }],
});
const server = http.createServer((req, res) => {
  osvRequests += 1;
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/querybatch') {
      const q = JSON.parse(body).queries;
      return res.end(JSON.stringify({ results: q.map((x) => (x.package.name === 'lodash' ? { vulns: [{ id: 'GHSA-lodash' }] } : x.package.name === 'jest' ? { vulns: [{ id: 'GHSA-jest' }] } : {})) }));
    }
    if (req.url === '/v1/vulns/GHSA-lodash') return res.end(JSON.stringify(detail('CRITICAL', 'lodash', '4.17.21')));
    if (req.url === '/v1/vulns/GHSA-jest') return res.end(JSON.stringify(detail('CRITICAL', 'jest', '30.0.0')));
    res.statusCode = 404; res.end('{}');
  });
});

function makeRepo(name, deps) {
  const src = path.join(REPOS, name, 'source');
  fs.mkdirSync(src, { recursive: true });
  fs.writeFileSync(path.join(src, 'Dockerfile'), 'FROM node:20-alpine\nUSER node\n');
  fs.writeFileSync(path.join(src, 'package-lock.json'), JSON.stringify({
    lockfileVersion: 3,
    packages: { '': {}, ...Object.fromEntries(Object.entries(deps).map(([n, [v, dev]]) => [`node_modules/${n}`, { version: v, ...(dev ? { dev: true } : {}) }])) },
  }));
}

function runStage(repo, env) {
  return new Promise((resolve) => {
    const child = spawn('bash', ['./preflight.sh', repo, 'dep-1'], {
      cwd: path.join(ROOT, 'scripts'),
      env: { ...process.env, REPOS_DIR: REPOS, NODE_BIN: process.execPath, GUARD_CVE: '', OSV_API_URL: '', ...env },
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => resolve({ code, out }));
  });
}
const report = (repo) => JSON.parse(fs.readFileSync(path.join(REPOS, repo, 'preflight', 'dep-1.json'), 'utf8'));

const tests = [];
const t = (name, fn) => tests.push([name, fn]);
let osv;

t('GUARD_CVE unset: no network call at all, nothing about dependencies in the report', async () => {
  const before = osvRequests;
  const r = await runStage('prod', { GUARD_MODE: 'block', OSV_API_URL: osv });
  assert.strictEqual(r.code, 0, r.out);
  assert.strictEqual(osvRequests, before);
  assert.strictEqual(report('prod').dependencies, undefined);
});
t('warn mode: finding logged as would-block with id and fix; deploy continues; report records it', async () => {
  const r = await runStage('prod', { GUARD_MODE: 'warn', GUARD_CVE: '1', OSV_API_URL: osv });
  assert.strictEqual(r.code, 0, r.out);
  assert.ok(r.out.includes('[GUARD] would-block package-lock.json [vulnerable-dependency] lodash@4.17.15'), r.out);
  assert.ok(r.out.includes('GHSA-lodash (critical, fixed in 4.17.21)'), r.out);
  assert.ok(r.out.includes('dependencies: 2 checked, 1 vulnerable'), r.out);
  const rep = report('prod');
  assert.strictEqual(rep.passed, false);
  assert.deepStrictEqual(rep.dependencies, { checked: 2, vulnerable: 1, skipped: null });
  assert.strictEqual(rep.blocking[0].package, 'lodash');
});
t('block mode: a critical production vulnerability stops the deploy (exit 3)', async () => {
  const r = await runStage('prod', { GUARD_MODE: 'block', GUARD_CVE: '1', OSV_API_URL: osv });
  assert.strictEqual(r.code, 3, r.out);
  assert.ok(r.out.includes('[GUARD] BLOCKING package-lock.json [vulnerable-dependency]'), r.out);
});
t('block mode: a critical vulnerability in a dev-only dependency is only a warning', async () => {
  const r = await runStage('devonly', { GUARD_MODE: 'block', GUARD_CVE: '1', OSV_API_URL: osv });
  assert.strictEqual(r.code, 0, r.out);
  assert.ok(r.out.includes('(dev dependency)'), r.out);
  assert.strictEqual(report('devonly').passed, true);
});
t('block mode: clean dependencies pass', async () => {
  const r = await runStage('clean', { GUARD_MODE: 'block', GUARD_CVE: '1', OSV_API_URL: osv });
  assert.strictEqual(r.code, 0, r.out);
  assert.deepStrictEqual(report('clean').dependencies, { checked: 1, vulnerable: 0, skipped: null });
});
t('OSV unreachable: fail open even in block mode, with a "skipped" warning', async () => {
  const r = await runStage('prod', { GUARD_MODE: 'block', GUARD_CVE: '1', OSV_API_URL: 'http://127.0.0.1:1' });
  assert.strictEqual(r.code, 0, r.out);
  assert.ok(r.out.includes('Dependency check skipped'), r.out);
  const rep = report('prod');
  assert.strictEqual(rep.passed, true);
  assert.ok(rep.dependencies.skipped.includes('OSV unreachable'));
});
t('GUARD_MODE=off skips everything, including the dependency check', async () => {
  const before = osvRequests;
  const r = await runStage('prod', { GUARD_MODE: 'off', GUARD_CVE: '1', OSV_API_URL: osv });
  assert.strictEqual(r.code, 0, r.out);
  assert.strictEqual(osvRequests, before);
});

(async () => {
  makeRepo('prod', { lodash: ['4.17.15'], express: ['4.19.2'] });
  makeRepo('devonly', { jest: ['1.0.0', true] });
  makeRepo('clean', { express: ['4.19.2'] });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  osv = `http://127.0.0.1:${server.address().port}`;

  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}\n     ${e.message}`); }
  }
  server.closeAllConnections();
  server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  if (failed) { console.error(`${failed} test(s) failed`); process.exit(1); }
  console.log('all cve_stage tests passed');
})();
