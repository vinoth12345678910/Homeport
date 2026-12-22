const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const traffic = require('../../src/services/trafficService');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-traffic-'));
const tests = [];
const t = (name, fn) => tests.push([name, fn]);

const CONF = `# Sentinel - myapp
# Generated on today
${traffic.BEGIN}
upstream sentinel_myapp_example_com {
    server 127.0.0.1:8080;
}
${traffic.END}

server {
    listen 80;
    server_name myapp.example.com;
    location / {
        proxy_pass http://sentinel_myapp_example_com;
    }
}
`;
function confFile(text = CONF) {
  const f = path.join(TMP, `c${Math.random().toString(36).slice(2)}.conf`);
  fs.writeFileSync(f, text);
  return f;
}
let ran;
function fakeNginx({ testOk = true, reloadOk = true } = {}) {
  ran = [];
  traffic.setRunner(async (cmd, args) => {
    ran.push([cmd, ...args].join(' '));
    if (args[0] === '-t') return { ok: testOk, code: testOk ? 0 : 1, output: testOk ? 'ok' : 'unexpected "}" in /etc/nginx/x.conf:9' };
    return { ok: reloadOk, code: reloadOk ? 0 : 1, output: reloadOk ? '' : 'reload failed' };
  });
}
const SPLIT = { stablePort: 8080, canaryPort: 20111 };

t('the upstream block: stable only, weighted split, canary only', () => {
  const r = (p) => traffic.renderUpstream({ name: 'sentinel_x', ...SPLIT, canaryPercent: p });
  assert.ok(r(0).includes('server 127.0.0.1:8080;') && !r(0).includes('20111'));
  assert.ok(r(10).includes('server 127.0.0.1:8080 weight=90;') && r(10).includes('server 127.0.0.1:20111 weight=10;'));
  assert.ok(r(50).includes('weight=50;'));
  assert.ok(r(100).includes('server 127.0.0.1:20111;') && !r(100).includes('8080'));
  assert.ok(r(10).startsWith(traffic.BEGIN) && r(10).endsWith(traffic.END), 'always wrapped in the markers');
});

t('the upstream block refuses anything that could inject nginx config', () => {
  const bad = [
    { name: 'x; } server {', ...SPLIT, canaryPercent: 10 }, { name: '', ...SPLIT, canaryPercent: 10 }, { name: 'ok', stablePort: 'x', canaryPort: 1, canaryPercent: 10 },
    { name: 'ok', ...SPLIT, canaryPercent: -1 }, { name: 'ok', ...SPLIT, canaryPercent: 101 }, { name: 'ok', ...SPLIT, canaryPercent: 10.5 },
    { name: 'ok', stablePort: 8080, canaryPort: 0, canaryPercent: 10 }, { name: 'ok', stablePort: 8080, canaryPort: '20111; evil', canaryPercent: 100 },
  ];
  for (const b of bad) assert.throws(() => traffic.renderUpstream(b), (e) => e.code === 'INVALID', JSON.stringify(b));
});

t('inspectConfig finds the upstream name, and says no for configs without the markers', () => {
  assert.strictEqual(traffic.inspectConfig(confFile()).upstream, 'sentinel_myapp_example_com');
  assert.strictEqual(traffic.inspectConfig(confFile('server { listen 80; }')), null);
  assert.strictEqual(traffic.inspectConfig(confFile(`${traffic.END}\n${traffic.BEGIN}\n`)), null, 'markers in the wrong order');
  assert.strictEqual(traffic.inspectConfig(path.join(TMP, 'does-not-exist.conf')), null);
});

t('applySplit changes ONLY the upstream block, tests nginx, then reloads it', async () => {
  fakeNginx();
  const f = confFile();
  const r = await traffic.applySplit({ confPath: f, ...SPLIT, canaryPercent: 10 });
  assert.strictEqual(r.changed, true);
  const after = fs.readFileSync(f, 'utf8');
  assert.ok(after.includes('weight=90') && after.includes('weight=10'));
  const outside = (s) => s.slice(0, s.indexOf(traffic.BEGIN)) + s.slice(s.indexOf(traffic.END) + traffic.END.length);
  assert.strictEqual(outside(after), outside(CONF));
  assert.deepStrictEqual(ran, ['nginx -t', 'nginx -s reload'], 'tested first, reloaded second');
  await traffic.applySplit({ confPath: f, ...SPLIT, canaryPercent: 0 });
  assert.ok(!fs.readFileSync(f, 'utf8').includes('20111'));
  assert.strictEqual(fs.readFileSync(f, 'utf8'), CONF.replace('server 127.0.0.1:8080;', 'server 127.0.0.1:8080;'));
});

t('applying the same split twice changes nothing and does not reload nginx again', async () => {
  fakeNginx();
  const f = confFile();
  await traffic.applySplit({ confPath: f, ...SPLIT, canaryPercent: 50 });
  ran.length = 0;
  const r = await traffic.applySplit({ confPath: f, ...SPLIT, canaryPercent: 50 });
  assert.strictEqual(r.changed, false);
  assert.deepStrictEqual(ran, []);
});

t('if nginx rejects the new configuration, the file is restored exactly and nothing is reloaded', async () => {
  fakeNginx({ testOk: false });
  const f = confFile();
  await assert.rejects(() => traffic.applySplit({ confPath: f, ...SPLIT, canaryPercent: 10 }),
    (e) => e.code === 'NGINX_TEST' && /unexpected/.test(e.message));
  assert.strictEqual(fs.readFileSync(f, 'utf8'), CONF, 'byte for byte the original');
  assert.deepStrictEqual(ran, ['nginx -t'], 'no reload after a failed test');
});

t('if the reload fails, the file is restored and nginx is reloaded again to match it', async () => {
  fakeNginx({ reloadOk: false });
  const f = confFile();
  await assert.rejects(() => traffic.applySplit({ confPath: f, ...SPLIT, canaryPercent: 10 }), (e) => e.code === 'NGINX_RELOAD');
  assert.strictEqual(fs.readFileSync(f, 'utf8'), CONF);
  assert.ok(ran.filter((c) => /reload/.test(c)).length >= 2, 'tried to reload the restored file');
});

t('no config, or a config from before canary existed: a clear error and the file untouched', async () => {
  fakeNginx();
  await assert.rejects(() => traffic.applySplit({ confPath: '', ...SPLIT, canaryPercent: 10 }), (e) => e.code === 'NO_CONFIG');
  const old = confFile('server {\n  proxy_pass http://localhost:8080;\n}\n');
  await assert.rejects(() => traffic.applySplit({ confPath: old, ...SPLIT, canaryPercent: 10 }), (e) => e.code === 'NO_UPSTREAM');
  assert.strictEqual(fs.readFileSync(old, 'utf8'), 'server {\n  proxy_pass http://localhost:8080;\n}\n');
  assert.deepStrictEqual(ran, [], 'nginx is never touched');
});

t('the nginx commands can be configured, and reload falls back to systemctl like nginx-config.sh does', async () => {
  const f = confFile();
  traffic.setRunner(async (cmd, args) => { ran.push([cmd, ...args].join(' ')); return { ok: cmd !== 'nginx', code: cmd !== 'nginx' ? 0 : 1, output: '' }; });
  ran = [];
  traffic.setRunner(async (cmd, args) => {
    ran.push([cmd, ...args].join(' '));
    if (cmd === 'nginx' && args[0] === '-t') return { ok: true, code: 0, output: '' };
    if (cmd === 'nginx') return { ok: false, code: 1, output: 'no pid' };
    return { ok: true, code: 0, output: '' };
  });
  await traffic.applySplit({ confPath: f, ...SPLIT, canaryPercent: 10 });
  assert.deepStrictEqual(ran, ['nginx -t', 'nginx -s reload', 'systemctl reload nginx']);

  process.env.NGINX_TEST_CMD = 'sudo nginx -t -c /etc/nginx/nginx.conf';
  process.env.NGINX_RELOAD_CMD = 'sudo systemctl reload nginx';
  try {
    ran = [];
    await traffic.applySplit({ confPath: f, ...SPLIT, canaryPercent: 20 });
    assert.deepStrictEqual(ran, ['sudo nginx -t -c /etc/nginx/nginx.conf', 'sudo systemctl reload nginx']);
  } finally { delete process.env.NGINX_TEST_CMD; delete process.env.NGINX_RELOAD_CMD; }
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}\n     ${e.message}`); }
  }
  fs.rmSync(TMP, { recursive: true, force: true });
  if (failed) { console.error(`${failed} test(s) failed`); process.exit(1); }
  console.log('all canary_traffic tests passed');
  process.exit(0);
})();
