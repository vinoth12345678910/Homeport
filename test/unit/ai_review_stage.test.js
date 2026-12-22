const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-aistage-'));
const REPOS = path.join(TMP, 'repos');
const API_KEY = 'test-key-123';
const AWS = 'AKIA' + 'ABCDEFGHIJKLMNOP';

const requests = [];
let mode = 'ok';
const REVIEW = { summary: 'The new query is built from user input.', findings: [{ severity: 'critical', file: 'src/app.js', line: 2, issue: 'SQL injection via req.query.id', fix: 'Use a parameterized query.' }] };
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    let parsed = null;
    try { parsed = JSON.parse(body); } catch {}
    requests.push({ method: req.method, url: req.url, headers: req.headers, body: parsed });
    const send = (code, obj) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(obj)); };
    if (mode === 'hang') return;
    if (mode === '401') return send(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
    if (mode === '500') return send(500, { type: 'error', error: { type: 'api_error', message: 'boom' } });
    if (mode === 'beta400' && String(req.headers['anthropic-beta'] || '').includes('server-side-fallback')) return send(400, { type: 'error', error: { type: 'invalid_request_error', message: 'fallbacks is not supported' } });
    send(200, {
      id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn', stop_sequence: null,
      content: [{ type: 'text', text: JSON.stringify(REVIEW) }], usage: { input_tokens: 100, output_tokens: 50 },
    });
  });
});

const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t.io', ...args], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
function makeApp(name, { leak = false } = {}) {
  const app = path.join(REPOS, name);
  const src = path.join(app, 'source');
  fs.mkdirSync(path.join(src, 'src'), { recursive: true });
  git(src, 'init', '-q');
  fs.writeFileSync(path.join(src, 'Dockerfile'), 'FROM node:20-alpine\nUSER node\n');
  fs.writeFileSync(path.join(src, 'src', 'app.js'), 'const a = 1;\n');
  git(src, 'add', '-A'); git(src, 'commit', '-q', '-m', 'one');
  const first = git(src, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(src, 'src', 'app.js'), 'const a = 1;\nconst q = "select * from t where id=" + req.query.id;\n');
  if (leak) fs.writeFileSync(path.join(src, 'src', 'leak.js'), `const k = "${AWS}";\n`);
  git(src, 'add', '-A'); git(src, 'commit', '-q', '-m', 'two');
  fs.mkdirSync(path.join(app, 'deployments'), { recursive: true });
  fs.writeFileSync(path.join(app, 'deployments', 'old.json'), JSON.stringify({ deployment_id: 'old', state: 'SUCCESS', commit_hash: first, created_at: '2026-01-01T00:00:00Z' }));
  return app;
}

function runStage(repo, env) {
  return new Promise((resolve) => {
    const child = spawn('bash', ['./preflight.sh', repo, 'dep-1'], {
      cwd: path.join(ROOT, 'scripts'),
      env: { ...process.env, REPOS_DIR: REPOS, NODE_BIN: process.execPath, GUARD_CVE: '', GUARD_ENV_DRIFT: '', AI_REVIEW: '', ANTHROPIC_API_KEY: '', ANTHROPIC_BASE_URL: '', AI_REVIEW_FALLBACKS: '', ...env },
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
let base;
const on = (extra = {}) => ({ AI_REVIEW: '1', ANTHROPIC_API_KEY: API_KEY, ANTHROPIC_BASE_URL: base, ...extra });

t('AI_REVIEW unset: no request is made and the report has no ai_review', async () => {
  requests.length = 0; mode = 'ok';
  const r = await runStage('happy', { GUARD_MODE: 'warn', ANTHROPIC_API_KEY: API_KEY, ANTHROPIC_BASE_URL: base });
  assert.strictEqual(r.code, 0, r.out);
  assert.strictEqual(requests.length, 0);
  assert.strictEqual(report('happy').ai_review, undefined);
});
t('AI_REVIEW=1 without an API key: skipped, nothing sent', async () => {
  requests.length = 0;
  const r = await runStage('happy', { GUARD_MODE: 'warn', AI_REVIEW: '1', ANTHROPIC_BASE_URL: base });
  assert.strictEqual(r.code, 0, r.out);
  assert.strictEqual(requests.length, 0);
  assert.deepStrictEqual([report('happy').ai_review.status, report('happy').ai_review.reason], ['skipped', 'ANTHROPIC_API_KEY is not set']);
});
t('real SDK request: path, auth headers, fallback beta, body shape, and only the diff is sent', async () => {
  requests.length = 0; mode = 'ok';
  const r = await runStage('happy', { GUARD_MODE: 'warn', ...on() });
  assert.strictEqual(r.code, 0, r.out);
  assert.strictEqual(requests.length, 1, 'one request');
  const q = requests[0];
  assert.strictEqual(q.method, 'POST');
  assert.ok(q.url.startsWith('/v1/messages'), q.url);
  assert.ok([q.headers['x-api-key'], q.headers.authorization].some((v) => v && String(v).includes(API_KEY)), 'the API key is sent');
  assert.ok(q.headers['anthropic-version']);
  assert.ok(String(q.headers['anthropic-beta']).includes('server-side-fallback-2026-07-01'), q.headers['anthropic-beta']);
  assert.strictEqual(q.body.model, 'claude-opus-5-5');
  assert.strictEqual(q.body.fallbacks, 'default');
  assert.strictEqual(q.body.output_config.format.type, 'json_schema');
  assert.strictEqual(q.body.output_config.effort, 'medium');
  for (const k of ['thinking', 'temperature', 'top_p', 'top_k', 'tools', 'tool_choice']) assert.ok(!(k in q.body), `${k} must not be sent`);
  const user = q.body.messages[0].content;
  assert.ok(typeof user === 'string' && user.includes('+const q = "select * from t'), 'the changed line is sent');
  assert.ok(user.includes('<file path="src/app.js" kind="diff">'));
  assert.ok(!user.includes('Dockerfile'), 'unchanged files are not sent');
});
t('the review lands in the report and the log, advisory only', async () => {
  const r = await runStage('happy', { GUARD_MODE: 'block', ...on({ AI_REVIEW_FALLBACKS: '0' }) });
  assert.strictEqual(r.code, 0, 'a critical AI finding must NOT block the deploy: ' + r.out);
  assert.ok(r.out.includes('[GUARD] ai-review critical src/app.js:2 SQL injection via req.query.id -> Use a parameterized query.'), r.out);
  assert.ok(r.out.includes('ai review: ok: 1 findings, 1 files, claude-opus-5-5'), r.out);
  const rep = report('happy');
  assert.deepStrictEqual([rep.passed, rep.blocking.length, rep.ai_review.status, rep.ai_review.findings.length], [true, 0, 'ok', 1]);
});
t('the same commit is cached: no second request', async () => {
  requests.length = 0;
  const r = await runStage('happy', { GUARD_MODE: 'warn', ...on() });
  assert.strictEqual(r.code, 0, r.out);
  assert.strictEqual(requests.length, 0, 'served from the cache');
  assert.strictEqual(report('happy').ai_review.cached, true);
  assert.ok(r.out.includes(', cached'), r.out);
});
t('when the Guard finds a secret nothing is sent, and block mode still blocks on the secret', async () => {
  requests.length = 0;
  const warn = await runStage('leaky', { GUARD_MODE: 'warn', ...on() });
  assert.strictEqual(warn.code, 0, warn.out);
  assert.strictEqual(requests.length, 0);
  assert.ok(report('leaky').ai_review.reason.includes('nothing was sent'));
  const block = await runStage('leaky', { GUARD_MODE: 'block', ...on() });
  assert.strictEqual(block.code, 3, block.out);
  assert.strictEqual(requests.length, 0);
});
t('the API rejects the fallback beta (400): the SDK request is retried once without it', async () => {
  requests.length = 0; mode = 'beta400';
  fs.rmSync(path.join(REPOS, 'beta', 'ai_review'), { recursive: true, force: true });
  const r = await runStage('beta', { GUARD_MODE: 'warn', ...on() });
  assert.strictEqual(r.code, 0, r.out);
  const hasFallbackBeta = (x) => String(x.headers['anthropic-beta'] || '').includes('server-side-fallback-2026-07-01');
  assert.deepStrictEqual(requests.map(hasFallbackBeta), [true, false], 'first with the fallback beta, then without it');
  assert.ok(!('fallbacks' in requests[1].body), 'the retry body has no fallbacks');
  assert.strictEqual(report('beta').ai_review.status, 'ok');
});
t('401 (bad key) and 500: "unavailable", the deploy is never affected, even in block mode', async () => {
  for (const [m, label] of [['401', 'HTTP 401'], ['500', 'HTTP 500']]) {
    mode = m;
    fs.rmSync(path.join(REPOS, 'unavail', 'ai_review'), { recursive: true, force: true });
    const r = await runStage('unavail', { GUARD_MODE: 'block', ...on() });
    assert.strictEqual(r.code, 0, r.out);
    const a = report('unavail').ai_review;
    assert.deepStrictEqual([a.status, a.reason.includes(label)], ['unavailable', true], JSON.stringify(a));
    assert.ok(!JSON.stringify(report('unavail')).includes(API_KEY) && !r.out.includes(API_KEY), 'the key never appears');
  }
});
t('a hanging API is cut off at the timeout: "unavailable", deploy unaffected', async () => {
  mode = 'hang';
  fs.rmSync(path.join(REPOS, 'unavail', 'ai_review'), { recursive: true, force: true });
  const start = Date.now();
  const r = await runStage('unavail', { GUARD_MODE: 'block', ...on({ AI_REVIEW_TIMEOUT_SECONDS: '1' }) });
  assert.strictEqual(r.code, 0, r.out);
  assert.strictEqual(report('unavail').ai_review.status, 'unavailable');
  assert.ok(Date.now() - start < 20000, 'bounded wait');
});
t('works together with the other Guard checks', async () => {
  mode = 'ok';
  fs.rmSync(path.join(REPOS, 'happy', 'ai_review'), { recursive: true, force: true });
  const r = await runStage('happy', { GUARD_MODE: 'warn', GUARD_ENV_DRIFT: '1', GUARD_CVE: '1', OSV_API_URL: 'http://127.0.0.1:1', ...on() });
  assert.strictEqual(r.code, 0, r.out);
  const rep = report('happy');
  assert.ok(rep.env_drift && rep.dependencies && rep.ai_review.status === 'ok');
});

(async () => {
  makeApp('happy'); makeApp('leaky', { leak: true }); makeApp('beta'); makeApp('unavail');
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}\n     ${e.message}`); }
  }
  server.closeAllConnections(); server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  if (failed) { console.error(`${failed} test(s) failed`); process.exit(1); }
  console.log('all ai_review_stage tests passed');
  process.exit(0);
})();
