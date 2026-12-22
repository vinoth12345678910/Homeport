const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { scanDependencies, mergeIntoReport, parsePackageLock, parseRequirements, compareVersions } = require('../../src/services/dependencyScanner');

const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const roots = [];
function repo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-cve-'));
  roots.push(dir);
  for (const [name, content] of Object.entries(files)) {
    const full = path.join(dir, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content));
  }
  return dir;
}

const lockV3 = (deps) => ({
  lockfileVersion: 3,
  packages: { '': { name: 'app' }, ...Object.fromEntries(Object.entries(deps).map(([n, [v, dev]]) => [`node_modules/${n}`, { version: v, ...(dev ? { dev: true } : {}) }])) },
});

function fakeOsv({ vulnsByPkg = {}, details = {}, failBatch = false, failDetail = false, status = 200, rawBatch } = {}) {
  const calls = { batch: [], detail: [] };
  const res = (body, code = 200) => ({ ok: code >= 200 && code < 300, status: code, json: async () => body });
  const fetchImpl = async (url, opts = {}) => {
    if (url.endsWith('/v1/querybatch')) {
      if (failBatch) throw new Error('connect ECONNREFUSED');
      const body = JSON.parse(opts.body);
      calls.batch.push(body);
      if (status !== 200) return res({}, status);
      if (rawBatch !== undefined) return res(rawBatch);
      return res({ results: body.queries.map((q) => {
        const ids = vulnsByPkg[`${q.package.name}@${q.version}`];
        return ids ? { vulns: ids.map((id) => ({ id, modified: '2026-01-01T00:00:00Z' })) } : {};
      }) });
    }
    const m = /\/v1\/vulns\/(.+)$/.exec(url);
    if (m) {
      calls.detail.push(decodeURIComponent(m[1]));
      if (failDetail || !details[decodeURIComponent(m[1])]) return res({}, 404);
      return res(details[decodeURIComponent(m[1])]);
    }
    throw new Error(`unexpected url ${url}`);
  };
  return { fetchImpl, calls };
}
const detail = (severity, pkgName, ...fixes) => ({
  database_specific: { severity },
  affected: [{ package: { name: pkgName, ecosystem: 'npm' }, ranges: [{ events: [{ introduced: '0' }, ...fixes.map((f) => ({ fixed: f }))] }] }],
});

t('package-lock v3: installed packages only, nested + scoped names, dev flag, dedupe', () => {
  const lock = JSON.stringify({
    lockfileVersion: 3,
    packages: {
      '': { name: 'app' },
      'node_modules/a': { version: '1.0.0' },
      'node_modules/a/node_modules/b': { version: '2.0.0', dev: true },
      'node_modules/@scope/pkg': { version: '3.1.0' },
      'node_modules/c': { version: '1.0.0', dev: true },
      'node_modules/x/node_modules/c': { version: '1.0.0' },
      'packages/workspace-app': { version: '0.0.1' },
      'node_modules/linked': { link: true, resolved: 'packages/linked' },
      'node_modules/noversion': {},
    },
  });
  const pkgs = parsePackageLock(lock);
  const key = (p) => `${p.name}@${p.version}${p.dev ? ':dev' : ''}`;
  assert.deepStrictEqual(pkgs.map(key).sort(), ['@scope/pkg@3.1.0', 'a@1.0.0', 'b@2.0.0:dev', 'c@1.0.0'].sort());
});
t('package-lock v1: nested dependencies', () => {
  const pkgs = parsePackageLock(JSON.stringify({ lockfileVersion: 1, dependencies: { a: { version: '1.0.0', dependencies: { b: { version: '2.0.0', dev: true } } } } }));
  assert.deepStrictEqual(pkgs.map((p) => `${p.name}@${p.version}:${p.dev}`).sort(), ['a@1.0.0:false', 'b@2.0.0:true']);
});
t('package-lock: garbage and hostile names are ignored', () => {
  assert.deepStrictEqual(parsePackageLock('not json'), []);
  assert.deepStrictEqual(parsePackageLock('null'), []);
  const pkgs = parsePackageLock(JSON.stringify({ packages: { 'node_modules/Evil Name;rm': { version: '1.0.0' }, 'node_modules/ok': { version: '1.0.0; drop' }, 'node_modules/fine': { version: '1.0.0' } } }));
  assert.deepStrictEqual(pkgs.map((p) => p.name), ['fine']);
});
t('requirements.txt: exact pins only, normalised names', () => {
  const pkgs = parseRequirements([
    '# comment', 'Django==3.2.1', 'requests[security]==2.25.0 ; python_version > "3"', 'Flask_Login===0.6.2', 'numpy>=1.20', 'pandas', '-r other.txt',
    '--index-url https://x/simple', 'git+https://github.com/x/y.git', 'PyYAML == 5.3  # pinned',
  ].join('\n'));
  assert.deepStrictEqual(pkgs.map((p) => `${p.name}@${p.version}`).sort(), ['django@3.2.1', 'flask-login@0.6.2', 'pyyaml@5.3', 'requests@2.25.0']);
  assert.ok(pkgs.every((p) => p.ecosystem === 'PyPI'));
});
t('compareVersions', () => {
  assert.strictEqual(compareVersions('4.17.21', '4.17.15'), 1);
  assert.strictEqual(compareVersions('1.2.0', '1.10.0'), -1);
  assert.strictEqual(compareVersions('2.0', '2.0.0'), 0);
});

t('mergeIntoReport adds findings, recomputes passed and records the summary', () => {
  const report = { passed: true, blocking: [], warnings: [{ rule: 'x' }] };
  mergeIntoReport(report, { blocking: [{ rule: 'vulnerable-dependency' }], warnings: [{ rule: 'y' }], checked: 5, vulnerable: 2, skipped: null });
  assert.deepStrictEqual([report.passed, report.blocking.length, report.warnings.length], [false, 1, 2]);
  assert.deepStrictEqual(report.dependencies, { checked: 5, vulnerable: 2, skipped: null });
  const clean = mergeIntoReport({ passed: true, blocking: [], warnings: [] }, { blocking: [], warnings: [], checked: 3, vulnerable: 0, skipped: null });
  assert.strictEqual(clean.passed, true);
});

t('no lockfile: nothing to do and no network call', async () => {
  const { fetchImpl, calls } = fakeOsv();
  const r = await scanDependencies(repo({ 'server.js': 'x' }), { fetchImpl });
  assert.deepStrictEqual([r.blocking, r.warnings, r.checked, r.skipped], [[], [], 0, null]);
  assert.strictEqual(calls.batch.length, 0);
});
t('critical production vulnerability blocks; message has id, severity and fix; request has names and versions only', async () => {
  const { fetchImpl, calls } = fakeOsv({
    vulnsByPkg: { 'lodash@4.17.15': ['GHSA-aaaa'] },
    details: { 'GHSA-aaaa': detail('CRITICAL', 'lodash', '4.17.21') },
  });
  const dir = repo({ 'package-lock.json': lockV3({ lodash: ['4.17.15'], express: ['4.19.2'] }), '.env': 'SECRET=hunter2hunter2' });
  const r = await scanDependencies(dir, { fetchImpl });
  assert.strictEqual(r.blocking.length, 1);
  const f = r.blocking[0];
  assert.strictEqual(f.rule, 'vulnerable-dependency');
  assert.strictEqual(f.file, 'package-lock.json');
  assert.ok(f.message.includes('lodash@4.17.15') && f.message.includes('GHSA-aaaa (critical, fixed in 4.17.21)'), f.message);
  assert.deepStrictEqual([r.checked, r.vulnerable, r.skipped], [2, 1, null]);
  const sent = JSON.stringify(calls.batch);
  assert.deepStrictEqual(Object.keys(calls.batch[0]), ['queries']);
  assert.ok(calls.batch[0].queries.every((q) => Object.keys(q).sort().join() === 'package,version' && Object.keys(q.package).sort().join() === 'ecosystem,name'));
  assert.ok(!sent.includes('hunter2') && !sent.includes(dir));
});
t('high in a dev-only dependency is a warning, not blocking', async () => {
  const { fetchImpl } = fakeOsv({ vulnsByPkg: { 'jest@1.0.0': ['GHSA-b'] }, details: { 'GHSA-b': detail('HIGH', 'jest', '2.0.0') } });
  const r = await scanDependencies(repo({ 'package-lock.json': lockV3({ jest: ['1.0.0', true] }) }), { fetchImpl });
  assert.deepStrictEqual([r.blocking.length, r.warnings.length], [0, 1]);
  assert.ok(r.warnings[0].message.includes('(dev dependency)'));
});
t('moderate and low are warnings; unknown severity (details unavailable) is a warning', async () => {
  const a = fakeOsv({ vulnsByPkg: { 'a@1.0.0': ['G1'], 'b@1.0.0': ['G2'] }, details: { G1: detail('MODERATE', 'a', '1.1.0'), G2: detail('LOW', 'b') } });
  const r1 = await scanDependencies(repo({ 'package-lock.json': lockV3({ a: ['1.0.0'], b: ['1.0.0'] }) }), { fetchImpl: a.fetchImpl });
  assert.deepStrictEqual([r1.blocking.length, r1.warnings.map((w) => w.severity)], [0, ['moderate', 'low']]);
  const b = fakeOsv({ vulnsByPkg: { 'a@1.0.0': ['G1'] }, failDetail: true });
  const r2 = await scanDependencies(repo({ 'package-lock.json': lockV3({ a: ['1.0.0'] }) }), { fetchImpl: b.fetchImpl });
  assert.deepStrictEqual([r2.blocking.length, r2.warnings[0].severity], [0, 'unknown']);
});
t('highest severity wins; smallest fix above the installed version; other packages fixes ignored', async () => {
  const d = detail('HIGH', 'lodash', '4.17.12', '4.17.21', '5.0.0');
  d.affected.push({ package: { name: 'lodash-es', ecosystem: 'npm' }, ranges: [{ events: [{ fixed: '9.9.9' }] }] });
  const { fetchImpl } = fakeOsv({
    vulnsByPkg: { 'lodash@4.17.15': ['G-low', 'G-high'] },
    details: { 'G-low': detail('LOW', 'lodash', '4.17.16'), 'G-high': d },
  });
  const r = await scanDependencies(repo({ 'package-lock.json': lockV3({ lodash: ['4.17.15'] }) }), { fetchImpl });
  const f = r.blocking[0];
  assert.strictEqual(f.severity, 'high');
  assert.deepStrictEqual(f.advisories.map((a) => [a.id, a.severity, a.fixed]), [['G-high', 'high', '4.17.21'], ['G-low', 'low', '4.17.16']]);
});
t('blocking findings are listed most severe first', async () => {
  const { fetchImpl } = fakeOsv({
    vulnsByPkg: { 'a@1.0.0': ['G1'], 'b@1.0.0': ['G2'] },
    details: { G1: detail('HIGH', 'a'), G2: detail('CRITICAL', 'b') },
  });
  const r = await scanDependencies(repo({ 'package-lock.json': lockV3({ a: ['1.0.0'], b: ['1.0.0'] }) }), { fetchImpl });
  assert.deepStrictEqual(r.blocking.map((f) => f.package), ['b', 'a']);
});
t('requirements.txt packages are queried as PyPI', async () => {
  const { fetchImpl, calls } = fakeOsv();
  await scanDependencies(repo({ 'requirements.txt': 'Django==3.2.1\n' }), { fetchImpl });
  assert.deepStrictEqual(calls.batch[0].queries, [{ package: { name: 'django', ecosystem: 'PyPI' }, version: '3.2.1' }]);
});
t('nested lockfiles are found; node_modules and symlinks are ignored', async () => {
  const dir = repo({
    'api/package-lock.json': lockV3({ a: ['1.0.0'] }),
    'node_modules/x/package-lock.json': lockV3({ evil: ['1.0.0'] }),
    'deep/er/est/too/package-lock.json': lockV3({ toodeep: ['1.0.0'] }),
  });
  fs.writeFileSync(path.join(dir, 'real.json'), JSON.stringify(lockV3({ linked: ['1.0.0'] })));
  fs.symlinkSync(path.join(dir, 'real.json'), path.join(dir, 'package-lock.json'));
  const { fetchImpl, calls } = fakeOsv();
  await scanDependencies(dir, { fetchImpl });
  assert.deepStrictEqual(calls.batch[0].queries.map((q) => q.package.name), ['a']);
});
t('more than 1000 packages are sent in several batches; above 3000 is truncated with a warning', async () => {
  const many = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`pkg${i}`, ['1.0.0']]));
  const a = fakeOsv();
  await scanDependencies(repo({ 'package-lock.json': lockV3(many(2500)) }), { fetchImpl: a.fetchImpl });
  assert.deepStrictEqual(a.calls.batch.map((b) => b.queries.length), [1000, 1000, 500]);
  const b = fakeOsv();
  const r = await scanDependencies(repo({ 'package-lock.json': lockV3(many(3100)) }), { fetchImpl: b.fetchImpl });
  assert.strictEqual(r.checked, 3000);
  assert.ok(r.warnings.some((w) => w.rule === 'dependency-scan-truncated'));
});
t('more than 60 advisories: details capped with a warning', async () => {
  const names = Array.from({ length: 70 }, (_, i) => `p${i}`);
  const { fetchImpl, calls } = fakeOsv({ vulnsByPkg: Object.fromEntries(names.map((n, i) => [`${n}@1.0.0`, [`G${i}`]])), details: Object.fromEntries(names.map((n, i) => [`G${i}`, detail('LOW', n)])) });
  const r = await scanDependencies(repo({ 'package-lock.json': lockV3(Object.fromEntries(names.map((n) => [n, ['1.0.0']]))) }), { fetchImpl });
  assert.strictEqual(calls.detail.length, 60);
  assert.ok(r.warnings.some((w) => w.rule === 'dependency-scan-truncated' && w.message.includes('60 of 70')));
});

const withLock = () => repo({ 'package-lock.json': lockV3({ a: ['1.0.0'] }) });
t('network error: skipped with a warning, never blocking', async () => {
  const r = await scanDependencies(withLock(), { fetchImpl: fakeOsv({ failBatch: true }).fetchImpl });
  assert.deepStrictEqual([r.blocking, r.warnings.map((w) => w.rule)], [[], ['dependency-scan-skipped']]);
  assert.ok(r.skipped.includes('OSV unreachable'));
});
t('HTTP 500 from OSV: skipped', async () => {
  const r = await scanDependencies(withLock(), { fetchImpl: fakeOsv({ status: 500 }).fetchImpl });
  assert.deepStrictEqual([r.blocking, r.warnings.map((w) => w.rule)], [[], ['dependency-scan-skipped']]);
});
t('request that hangs is aborted at the timeout: skipped', async () => {
  const hang = (url, opts) => new Promise((_, reject) => opts.signal.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e); }));
  const start = Date.now();
  const r = await scanDependencies(withLock(), { fetchImpl: hang, timeoutMs: 60 });
  assert.ok(Date.now() - start < 2000);
  assert.strictEqual(r.skipped, 'OSV request timed out');
});
t('malformed OSV responses never crash the scan', async () => {
  for (const rawBatch of [{}, { results: 'nope' }, { results: [null, 5, { vulns: 'x' }] }, null]) {
    const r = await scanDependencies(withLock(), { fetchImpl: fakeOsv({ rawBatch }).fetchImpl });
    assert.deepStrictEqual([r.blocking, r.warnings], [[], []]);
  }
});
t('invalid OSV_API_URL is skipped; missing fetch is skipped', async () => {
  assert.strictEqual((await scanDependencies(withLock(), { baseUrl: 'file:///etc/passwd', fetchImpl: fakeOsv().fetchImpl })).skipped, 'invalid OSV_API_URL');
  const saved = globalThis.fetch;
  globalThis.fetch = undefined;
  try { assert.ok((await scanDependencies(withLock())).skipped.includes('no fetch')); } finally { globalThis.fetch = saved; }
});
t('unreadable source directory does not throw', async () => {
  const r = await scanDependencies('/definitely/not/here', { fetchImpl: fakeOsv().fetchImpl });
  assert.deepStrictEqual([r.blocking, r.warnings, r.skipped], [[], [], null]);
});

t('works over real HTTP (local fake OSV server), including a slow server hitting the timeout', async () => {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.url === '/v1/querybatch') {
        const q = JSON.parse(body).queries;
        if (q.some((x) => x.package.name === 'slow')) return;
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify({ results: q.map((x) => (x.package.name === 'lodash' ? { vulns: [{ id: 'GHSA-real' }] } : {})) }));
      }
      if (req.url === '/v1/vulns/GHSA-real') {
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify(detail('CRITICAL', 'lodash', '4.17.21')));
      }
      res.statusCode = 404; res.end('{}');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const ok = await scanDependencies(repo({ 'package-lock.json': lockV3({ lodash: ['4.17.15'], express: ['4.19.2'] }) }), { baseUrl });
    assert.strictEqual(ok.blocking.length, 1);
    assert.ok(ok.blocking[0].message.includes('GHSA-real (critical, fixed in 4.17.21)'));
    const slow = await scanDependencies(repo({ 'package-lock.json': lockV3({ slow: ['1.0.0'] }) }), { baseUrl, timeoutMs: 150 });
    assert.strictEqual(slow.skipped, 'OSV request timed out');
    assert.deepStrictEqual(slow.blocking, []);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}\n     ${e.message}`); }
  }
  for (const d of roots) fs.rmSync(d, { recursive: true, force: true });
  if (failed) { console.error(`${failed} test(s) failed`); process.exit(1); }
  console.log('all dependencyScanner tests passed');
})();
