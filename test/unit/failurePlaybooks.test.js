const assert = require('assert');
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-pb-'));
const REPOS = path.join(TMP, 'repos'); fs.mkdirSync(REPOS);
const DATA = path.join(TMP, 'data'); fs.mkdirSync(DATA);
Object.assign(process.env, {
  REPOS_BASE_PATH: REPOS,
  DATA_PATH: DATA,
  SCRIPTS_PATH: path.resolve(__dirname, '../../scripts'),
  GITHUB_WEBHOOK_SECRET: 'x',
  SENTINEL_API_KEY: 'test-key-aaaaaaaaaaaaaaaa',
});

const { RULES, diagnose } = require('../../src/services/failurePlaybooks');
const appConfigService = require('../../src/services/appConfigService');
const pipelineService = require('../../src/services/pipelineService');
const flightRecorder = require('../../src/services/flightRecorder');
const dbMod = require('../../src/db');

let failed = 0;
function t(name, fn) {
  try { fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}\n     ${e.message}`); }
}

t('exports ordered RULES list with all 6 core playbooks', () => {
  assert.deepStrictEqual(
    RULES.map((r) => r.id),
    ['out_of_memory', 'port_mismatch', 'database_unreachable', 'missing_env_var', 'missing_module', 'permission_denied'],
  );
});

t('diagnoses OOM from exit 137, oom_killed flag, or heap log', () => {
  const res = diagnose({ repo_name: 'demo', exit_code: 137, oom_killed: true, metrics: { mem_percent: 98.5 }, log_tail: [] });
  assert.strictEqual(res[0].id, 'out_of_memory');
  assert.strictEqual(res[0].confidence, 'likely');
  assert.ok(res[0].explanation.includes('98.5%'));
  assert.strictEqual(res[0].action.type, 'raise_memory_limit');

  const heap = diagnose({ repo_name: 'demo', exit_code: 1, log_tail: ['FATAL ERROR: JavaScript heap out of memory'] });
  assert.strictEqual(heap[0].id, 'out_of_memory');
});

t('diagnoses port mismatch with one-click set_container_port action', () => {
  const res = diagnose({ repo_name: 'demo', container_port: 3000, reason: 'health_fail', log_tail: ['Server listening on port 8080'] });
  assert.strictEqual(res.length, 1);
  assert.strictEqual(res[0].id, 'port_mismatch');
  assert.ok(res[0].explanation.includes('8080') && res[0].explanation.includes('3000'));
  assert.deepStrictEqual(res[0].action, { type: 'set_container_port', label: 'Set container port to 8080', port: 8080 });

  assert.deepStrictEqual(
    diagnose({ repo_name: 'demo', container_port: 3000, log_tail: ['Server listening on http://0.0.0.0:3000'] }),
    [],
  );

  const inUse = diagnose({ repo_name: 'demo', container_port: 3000, log_tail: ['Error: listen EADDRINUSE: address already in use :::3000'] });
  assert.strictEqual(inUse[0].id, 'port_mismatch');
});

t('diagnoses database unreachable (Postgres/MySQL/Redis)', () => {
  const pg = diagnose({ repo_name: 'demo', log_tail: ['Error: connect ECONNREFUSED 127.0.0.1:5432'] });
  assert.strictEqual(pg[0].id, 'database_unreachable');
  assert.ok(pg[0].explanation.includes('PostgreSQL'));
  assert.strictEqual(pg[0].action.type, 'open_env_page');

  const redis = diagnose({ repo_name: 'demo', log_tail: ['Error: connect ECONNREFUSED 10.0.0.2:6379'] });
  assert.ok(redis[0].explanation.includes('Redis'));
});

t('diagnoses missing env var from JS, Python, and generic error formats', () => {
  const js = diagnose({ repo_name: 'demo', log_tail: ['TypeError: process.env.DATABASE_URL is undefined'] });
  assert.strictEqual(js[0].id, 'missing_env_var');
  assert.strictEqual(js[0].action.key, 'DATABASE_URL');

  const py = diagnose({ repo_name: 'demo', log_tail: ["KeyError: 'STRIPE_SECRET_KEY'"] });
  assert.strictEqual(py[0].id, 'missing_env_var');
  assert.strictEqual(py[0].action.key, 'STRIPE_SECRET_KEY');

  const fatal = diagnose({ repo_name: 'demo', log_tail: ['FATAL: JWT_SECRET environment variable is required'] });
  assert.strictEqual(fatal[0].action.key, 'JWT_SECRET');
});

t('diagnoses missing module (Node and Python)', () => {
  const node = diagnose({ repo_name: 'demo', log_tail: ["Error: Cannot find module 'express'"] });
  assert.strictEqual(node[0].id, 'missing_module');
  assert.ok(node[0].explanation.includes('express'));

  const py = diagnose({ repo_name: 'demo', log_tail: ["ModuleNotFoundError: No module named 'flask'"] });
  assert.strictEqual(py[0].id, 'missing_module');
  assert.ok(py[0].explanation.includes('flask'));
});

t('diagnoses EACCES / permission denied', () => {
  const res = diagnose({ repo_name: 'demo', log_tail: ["Error: EACCES: permission denied, open '/var/log/app.log'"] });
  assert.strictEqual(res[0].id, 'permission_denied');
  assert.ok(res[0].explanation.includes('uid 1000'));
});

t('clean logs return [] and bad inputs never throw', () => {
  assert.deepStrictEqual(diagnose({ repo_name: 'demo', exit_code: 0, log_tail: ['Server started ok'] }), []);
  for (const bad of [null, undefined, 42, 'oops', {}, { log_tail: 'not-an-array' }]) {
    assert.deepStrictEqual(diagnose(bad), []);
  }
});

t('flightRecorder.handleCrash attaches playbook suggestions and persists them to SQLite', () => {
  appConfigService.createAppConfig('demo', 'https://github.com/x/demo');
  appConfigService.updateAppConfig('demo', { container_port: 3000, host_port: 8080 });

  const realSpawnSync = cp.spawnSync;
  const realRollback = pipelineService.triggerRollback;
  cp.spawnSync = (cmd, args, opts) => {
    if (cmd === 'docker' && args[0] === 'logs') {
      return { status: 0, stdout: 'App listening on http://0.0.0.0:8080\n', stderr: "Error: EACCES: permission denied, mkdir '/data'\n" };
    }
    return realSpawnSync(cmd, args, opts);
  };
  pipelineService.triggerRollback = (_r, _d, _h, _c, _p, _t, onExit) => { if (onExit) onExit(true); };

  try {
    const saved = flightRecorder.handleCrash('demo', null, { reason: 'health_fail', exit_code: 0 });
    const fetched = flightRecorder.getAutopsy(saved.id);
    assert.deepStrictEqual(fetched.suggestions.map((s) => s.id), ['port_mismatch', 'permission_denied']);
    assert.strictEqual(fetched.suggestions[0].action.port, 8080);
  } finally {
    cp.spawnSync = realSpawnSync;
    pipelineService.triggerRollback = realRollback;
  }
});

dbMod.close();
fs.rmSync(TMP, { recursive: true, force: true });
if (failed) { console.error(`${failed} test(s) failed`); process.exit(1); }
console.log('all failurePlaybooks tests passed');
