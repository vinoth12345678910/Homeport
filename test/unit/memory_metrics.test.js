// Run: node test/unit/memory_metrics.test.js
// #4: on macOS, free memory counts what the system can reclaim at once (vm_stat: free + inactive + speculative +
// purgeable pages), so the dashboard gauge no longer shows a false "critical". Other platforms keep os.freemem().
// vm_stat and the platform are stubbed, so this runs the same on any machine.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const childProcess = require('child_process');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-mem-'));
const KEY = 'test-key-aaaaaaaaaaaaaaaa';
Object.assign(process.env, {
  REPOS_BASE_PATH: path.join(TMP, 'repos'), DATA_PATH: path.join(TMP, 'data'), SCRIPTS_PATH: path.resolve(__dirname, '../../scripts'),
  GITHUB_WEBHOOK_SECRET: 'x', HOMEPORT_API_KEY: KEY, API_RATE_LIMIT_MAX: '10000',
});
fs.mkdirSync(process.env.REPOS_BASE_PATH); fs.mkdirSync(process.env.DATA_PATH);

const monitoringService = require('../../src/services/monitoringService');

// vm_stat as printed on this Mac (Apple Silicon, 16 KB pages), 2026-12-21
const VM_STAT_16K = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                    33304.
Pages active:                                 420473.
Pages inactive:                               422259.
Pages speculative:                               266.
Pages throttled:                                   0.
Pages wired down:                              98720.
Pages purgeable:                               12527.
"Translation faults":                      112148066.
Pages copy-on-write:                        16248059.
`;
const AVAILABLE_16K = (33304 + 422259 + 266 + 12527) * 16384;
const VM_STAT_4K = VM_STAT_16K.replace('page size of 16384 bytes', 'page size of 4096 bytes');

// ---- stubs: vm_stat output and the platform, restored after each test ----
const realExecFileSync = childProcess.execFileSync;
const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
const realWarn = console.warn;
let vmCalls = [];
let warnings = [];
function stub({ platform, vmStat }) {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  vmCalls = []; warnings = [];
  childProcess.execFileSync = (file, args, opts) => {
    if (file !== 'vm_stat') return realExecFileSync(file, args, opts);
    vmCalls.push({ file, args, opts });
    if (vmStat instanceof Error) throw vmStat;
    return vmStat;
  };
  console.warn = (...a) => warnings.push(a.join(' '));
}
function restore() {
  childProcess.execFileSync = realExecFileSync;
  Object.defineProperty(process, 'platform', realPlatform);
  console.warn = realWarn;
}

const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const parse = (text) => {
  assert.strictEqual(typeof monitoringService.parseVmStat, 'function', 'parseVmStat is not exported');
  return monitoringService.parseVmStat(text);
};

t('M1 vm_stat with 16 KB pages: free + inactive + speculative + purgeable, in bytes', () => {
  assert.strictEqual(parse(VM_STAT_16K), AVAILABLE_16K);
});

t('M2 the page size is read from the header (4 KB pages)', () => {
  assert.strictEqual(parse(VM_STAT_4K), AVAILABLE_16K / 4);
});

t('M3 unreadable vm_stat output gives null', () => {
  for (const bad of ['', 'garbage', VM_STAT_16K.replace(/Pages inactive:.*\n/, ''), VM_STAT_16K.replace('422259', 'lots'),
    VM_STAT_16K.replace('(page size of 16384 bytes)', ''), VM_STAT_16K.replace('16384', '0')]) {
    assert.strictEqual(parse(bad), null, JSON.stringify(bad.slice(0, 60)));
  }
});

t('M4 macOS: getSystemMetrics reports the reclaimable memory as free, read with execFileSync and a timeout', () => {
  stub({ platform: 'darwin', vmStat: VM_STAT_16K });
  try {
    const m = monitoringService.getSystemMetrics();
    assert.strictEqual(m.memory_free, AVAILABLE_16K);
    assert.strictEqual(m.memory_total, os.totalmem());
    assert.strictEqual(vmCalls.length, 1);
    assert.ok(vmCalls[0].opts && vmCalls[0].opts.timeout > 0, 'vm_stat has a timeout');
    assert.ok(!vmCalls[0].opts.shell, 'no shell');
  } finally { restore(); }
});

t('M5 macOS: when vm_stat fails or is unreadable, os.freemem() is used and one warning is logged', () => {
  for (const vmStat of [new Error('ENOENT vm_stat'), 'garbage']) {
    stub({ platform: 'darwin', vmStat });
    try {
      for (let i = 0; i < 3; i++) {
        const m = monitoringService.getSystemMetrics();
        assert.ok(Math.abs(m.memory_free - os.freemem()) < 256 * 1024 * 1024, 'close to os.freemem()');
        assert.notStrictEqual(m.memory_free, AVAILABLE_16K);
      }
    } finally { restore(); }
    if (vmStat instanceof Error) assert.strictEqual(warnings.length, 1, `one warning, got ${warnings.length}`);
    else assert.strictEqual(warnings.length, 0, 'the warning is logged once per process, not again');
  }
});

t('M5b macOS: a vm_stat figure larger than total memory is not trusted (used can never go negative)', () => {
  stub({ platform: 'darwin', vmStat: VM_STAT_16K.replace('33304', String(Math.ceil(os.totalmem() / 16384) + 1)) });
  try {
    const m = monitoringService.getSystemMetrics();
    assert.ok(m.memory_free <= m.memory_total, `free ${m.memory_free} > total ${m.memory_total}`);
    assert.ok(Math.abs(m.memory_free - os.freemem()) < 256 * 1024 * 1024, 'falls back to os.freemem()');
  } finally { restore(); }
});

t('M6 Linux and Windows: os.freemem(), and vm_stat is never called', () => {
  for (const platform of ['linux', 'win32']) {
    stub({ platform, vmStat: VM_STAT_16K });
    try {
      const m = monitoringService.getSystemMetrics();
      assert.ok(Math.abs(m.memory_free - os.freemem()) < 256 * 1024 * 1024, platform);
      assert.strictEqual(vmCalls.length, 0, `${platform}: vm_stat was called`);
    } finally { restore(); }
  }
});

t('M7 Prometheus: the free-memory gauge uses the same figure, and its help text mentions macOS', () => {
  stub({ platform: 'darwin', vmStat: VM_STAT_16K });
  try {
    const text = monitoringService.generatePrometheusMetrics();
    assert.ok(text.includes(`homeport_system_memory_bytes{type="free"} ${AVAILABLE_16K}`), 'free gauge value');
    assert.ok(/HELP homeport_system_memory_bytes .*macOS/.test(text), 'help text notes macOS');
  } finally { restore(); }
});

t('M8 GET /monitoring/health: memory uses the macOS figure; the response fields are unchanged', async () => {
  const app = require('../../src/app');
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  stub({ platform: 'darwin', vmStat: VM_STAT_16K });
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/monitoring/health`, { headers: { 'x-api-key': KEY } });
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    const mem = body.system.memory;
    assert.deepStrictEqual(Object.keys(mem).sort(), ['free', 'total', 'usage_percent', 'used']);
    assert.strictEqual(mem.free, AVAILABLE_16K);
    assert.strictEqual(mem.used, mem.total - mem.free);
    assert.strictEqual(mem.usage_percent, parseFloat(((mem.used / mem.total) * 100).toFixed(1)));
    assert.deepStrictEqual(Object.keys(body.system).sort(), ['cpu', 'load', 'memory', 'uptime']);
  } finally { restore(); server.close(); }
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}\n     ${e.message}`); }
  }
  fs.rmSync(TMP, { recursive: true, force: true });
  if (failed) { console.error(`${failed} test(s) failed`); process.exit(1); }
  console.log('all memory metrics tests passed');
  process.exit(0);
})();
