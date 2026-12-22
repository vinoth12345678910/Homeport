// #6: the CSP tells the browser to upgrade the page's own requests to HTTPS only when the request came over HTTPS.
// Over plain HTTP Safari would otherwise fetch http://localhost CSS and JS as https://localhost, where nothing listens.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-csp-'));
Object.assign(process.env, {
  REPOS_BASE_PATH: path.join(TMP, 'repos'), DATA_PATH: path.join(TMP, 'data'), SCRIPTS_PATH: path.resolve(__dirname, '../../scripts'),
  GITHUB_WEBHOOK_SECRET: 'x', SENTINEL_API_KEY: 'test-key-aaaaaaaaaaaaaaaa', API_RATE_LIMIT_MAX: '10000',
});
delete process.env.TRUST_PROXY;
fs.mkdirSync(process.env.REPOS_BASE_PATH); fs.mkdirSync(process.env.DATA_PATH);

// The header the dev server sent on 2026-12-21, before #6 (docs/bugs/S6/SPEC.md).
const HTTPS_CSP = "default-src 'self';script-src 'self' 'unsafe-inline';style-src 'self' 'unsafe-inline';img-src 'self' data: blob:;"
  + "connect-src 'self';object-src 'none';frame-ancestors 'none';base-uri 'self';font-src 'self' https: data:;form-action 'self';"
  + "script-src-attr 'none';upgrade-insecure-requests";
const HTTP_CSP = HTTPS_CSP.replace(';upgrade-insecure-requests', '');
const OTHER_HEADERS = ['strict-transport-security', 'x-frame-options', 'cross-origin-opener-policy', 'x-content-type-options'];

let failed = 0;
async function test(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message}`); }
}

(async () => {
  const app = require('../../src/app');
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = (p, headers = {}) => fetch(base + p, { headers, redirect: 'manual' });
  const https = { 'x-forwarded-proto': 'https' };

  try {
    await test('U1 plain HTTP login page: no upgrade-insecure-requests', async () => {
      const csp = (await get('/sentinel/login')).headers.get('content-security-policy');
      assert.ok(csp && !csp.includes('upgrade-insecure-requests'), csp);
    });

    await test('U2 plain HTTP API route: no upgrade-insecure-requests', async () => {
      const csp = (await get('/health')).headers.get('content-security-policy');
      assert.ok(csp && !csp.includes('upgrade-insecure-requests'), csp);
    });

    await test('U3 HTTPS reported by a trusted (loopback) proxy keeps upgrade-insecure-requests', async () => {
      const csp = (await get('/sentinel/login', https)).headers.get('content-security-policy');
      assert.ok(csp.endsWith(';upgrade-insecure-requests'), csp);
    });

    await test('U4 a forwarded-proto header does not count when the proxy is not trusted', async () => {
      const saved = app.get('trust proxy');
      app.set('trust proxy', false);
      try {
        const csp = (await get('/sentinel/login', https)).headers.get('content-security-policy');
        assert.ok(csp && !csp.includes('upgrade-insecure-requests'), csp);
      } finally {
        app.set('trust proxy', saved);
      }
    });

    await test('U5 every other directive is unchanged, in the same order', async () => {
      assert.strictEqual((await get('/sentinel/login')).headers.get('content-security-policy'), HTTP_CSP);
      assert.strictEqual((await get('/sentinel/login', https)).headers.get('content-security-policy'), HTTPS_CSP);
    });

    await test('U6 the other helmet headers are the same over HTTP and HTTPS; no COEP', async () => {
      const plain = (await get('/sentinel/login')).headers;
      const secure = (await get('/sentinel/login', https)).headers;
      for (const h of OTHER_HEADERS) {
        assert.ok(plain.get(h), `${h} missing`);
        assert.strictEqual(plain.get(h), secure.get(h), h);
      }
      assert.strictEqual(plain.get('strict-transport-security'), 'max-age=31536000; includeSubDomains');
      assert.strictEqual(plain.get('x-frame-options'), 'SAMEORIGIN');
      assert.strictEqual(plain.get('cross-origin-embedder-policy'), null);
    });
  } finally {
    server.close();
    fs.rmSync(TMP, { recursive: true, force: true });
  }
  if (failed) { console.log(`${failed} csp test(s) failed`); process.exit(1); }
  console.log('all csp tests passed');
  process.exit(0);
})();
