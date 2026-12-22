const assert = require('assert');
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-chaosfr-'));
const REPOS = path.join(TMP, 'repos'); fs.mkdirSync(REPOS);
const DATA = path.join(TMP, 'data'); fs.mkdirSync(DATA);
const SCRIPTS = path.join(TMP, 'scripts'); fs.mkdirSync(SCRIPTS);
fs.writeFileSync(path.join(SCRIPTS, 'rollback.sh'), '#!/bin/bash\nexit 0\n', { mode: 0o755 });
Object.assign(process.env, {
  REPOS_BASE_PATH: REPOS, DATA_PATH: DATA, SCRIPTS_PATH: SCRIPTS,
  GITHUB_WEBHOOK_SECRET: 'x', SENTINEL_API_KEY: 'test-key-aaaaaaaaaaaaaaaa',
  ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
});

const appConfigService = require('../../src/services/appConfigService');
const pipelineService = require('../../src/services/pipelineService');
const chaosService = require('../../src/services/chaosService');
const flightRecorder = require('../../src/services/flightRecorder');

const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DRILL_ID = 'drill-myapp-1700000000000';
const drillFile = path.join(REPOS, 'myapp', 'chaos', `${DRILL_ID}.json`);

function withDocker(fn) {
  const real = cp.spawnSync;
  cp.spawnSync = (cmd, args, opts) => {
    if (cmd === 'docker' && args[0] === 'logs') return { status: 0, stdout: 'app crashed\n', stderr: '' };
    if (cmd === 'docker' && args[0] === 'images') return { status: 0, stdout: 'myapp:deploy-myapp-1\nmyapp:deploy-myapp-2\n', stderr: '' };
    return real(cmd, args, opts);
  };
  try { return fn(); } finally { cp.spawnSync = real; }
}
function seed(id, state, created) {
  fs.mkdirSync(path.join(REPOS, 'myapp', 'deployments'), { recursive: true });
  fs.writeFileSync(path.join(REPOS, 'myapp', 'deployments', `${id}.json`), JSON.stringify({ deployment_id: id, repo_name: 'myapp', branch: 'main', state, commit_hash: 'a'.repeat(40), created_at: created, updated_at: created }));
}
function writeDrillRecord(extra = {}) {
  fs.mkdirSync(path.dirname(drillFile), { recursive: true });
  fs.writeFileSync(drillFile, JSON.stringify({ drill_id: DRILL_ID, drill: true, repo_name: 'myapp', status: 'down', started_at: new Date().toISOString(), killed_at: new Date().toISOString(), autopsy_id: null, ...extra }));
}
const readDrill = () => JSON.parse(fs.readFileSync(drillFile, 'utf8'));
const OOM_CRASH = () => ({ reason: 'oom', exit_code: 137, oom_killed: true });

function crash({ drill = false } = {}) {
  const realActive = chaosService.activeDrill;
  const realRollback = pipelineService.triggerRollback;
  const rollbacks = [];
  chaosService.activeDrill = () => (drill ? { drill_id: DRILL_ID, status: 'down' } : null);
  pipelineService.triggerRollback = (repo, depId, hp, cpPort, hPath, targetId, onExit) => { rollbacks.push({ targetId }); if (onExit) onExit(true); };
  try {
    const saved = withDocker(() => flightRecorder.handleCrash('myapp', 'deploy-myapp-2', OOM_CRASH()));
    return { saved, rollbacks };
  } finally {
    chaosService.activeDrill = realActive;
    pipelineService.triggerRollback = realRollback;
  }
}

t('a normal crash is untouched: out-of-memory is kept and the playbooks give suggestions', () => {
  const { saved, rollbacks } = crash({ drill: false });
  assert.deepStrictEqual([saved.drill, saved.reason, saved.oom_killed], [false, 'oom', true]);
  assert.ok(saved.suggestions.some((s) => s.id === 'out_of_memory'), 'playbooks still run');
  assert.strictEqual(rollbacks.length, 1);
});

t('a crash during a drill is a drill: not "out of memory", no suggestions, linked to the drill record', () => {
  writeDrillRecord();
  const { saved, rollbacks } = crash({ drill: true });
  assert.deepStrictEqual([saved.drill, saved.reason, saved.oom_killed, saved.exit_code], [true, 'exit_code', false, 137]);
  assert.deepStrictEqual(saved.suggestions, [], 'an intentional crash has nothing to diagnose');
  assert.strictEqual(rollbacks.length, 1, 'recovery still happens (the point of the drill)');
  assert.strictEqual(readDrill().autopsy_id, saved.id, 'the drill points at its autopsy');
  const rbDeployments = fs.readdirSync(path.join(REPOS, 'myapp', 'deployments')).map((f) => JSON.parse(fs.readFileSync(path.join(REPOS, 'myapp', 'deployments', f), 'utf8'))).filter((d) => d.branch === 'rollback');
  assert.ok(rbDeployments.some((d) => d.pusher === 'chaos-drill'), 'the rollback is attributed to the drill');
});

t('AI root cause: never for a drill; for a real crash it uses AI_ROOT_CAUSE_MODEL, not AI_REVIEW_MODEL', async () => {
  const realFetch = global.fetch;
  const bodies = [];
  global.fetch = async (url, opts) => { bodies.push(JSON.parse(opts.body)); return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'Likely cause: x.' }] }) }; };
  Object.assign(process.env, { AI_ROOT_CAUSE: '1', ANTHROPIC_API_KEY: 'k', AI_REVIEW_MODEL: 'claude-opus-5-5' });
  try {
    writeDrillRecord({ autopsy_id: null });
    crash({ drill: true });
    await sleep(60);
    assert.strictEqual(bodies.length, 0, 'no data is sent to Claude for an intentional crash');

    crash({ drill: false });
    await sleep(60);
    assert.strictEqual(bodies.length, 1);
    assert.strictEqual(bodies[0].model, 'claude-haiku-4-5-20251001', 'AI_REVIEW_MODEL must not change the root-cause model');

    process.env.AI_ROOT_CAUSE_MODEL = 'claude-sonnet-5-5';
    crash({ drill: false });
    await sleep(60);
    assert.strictEqual(bodies[1].model, 'claude-sonnet-5-5');
  } finally {
    global.fetch = realFetch;
    for (const k of ['AI_ROOT_CAUSE', 'ANTHROPIC_API_KEY', 'AI_REVIEW_MODEL', 'AI_ROOT_CAUSE_MODEL']) delete process.env[k];
  }
});

t('linkAutopsy: validates ids, never overwrites an existing link, false for unknown drills', () => {
  writeDrillRecord({ autopsy_id: null });
  assert.strictEqual(chaosService.linkAutopsy('myapp', DRILL_ID, 'not-an-autopsy-id'), false);
  assert.strictEqual(chaosService.linkAutopsy('myapp', 'drill-myapp-1700000000009', 'aut_abc123'), false);
  assert.strictEqual(chaosService.linkAutopsy('myapp', '../../etc', 'aut_abc123'), false);
  assert.strictEqual(chaosService.linkAutopsy('myapp', DRILL_ID, 'aut_first'), true);
  assert.strictEqual(chaosService.linkAutopsy('myapp', DRILL_ID, 'aut_second'), true);
  assert.strictEqual(readDrill().autopsy_id, 'aut_first');
});

(async () => {
  appConfigService.createAppConfig('myapp', 'https://github.com/x/myapp');
  appConfigService.updateAppConfig('myapp', { host_port: 8080, container_port: 3000, health_path: '/health' });
  seed('deploy-myapp-1', 'SUCCESS', '2026-01-01T00:00:00Z');
  seed('deploy-myapp-2', 'SUCCESS', '2026-01-02T00:00:00Z');
  fs.writeFileSync(path.join(REPOS, 'myapp', 'active_image.txt'), 'myapp:deploy-myapp-2');
  fs.writeFileSync(path.join(REPOS, 'myapp', 'previous_image.txt'), 'myapp:deploy-myapp-1');

  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}\n     ${e.message}`); }
  }
  fs.rmSync(TMP, { recursive: true, force: true });
  if (failed) { console.error(`${failed} test(s) failed`); process.exit(1); }
  console.log('all chaos_flight_recorder tests passed');
  process.exit(0);
})();
