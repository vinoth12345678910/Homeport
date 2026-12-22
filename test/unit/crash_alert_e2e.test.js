const assert = require('assert');
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-crashalert-'));
const REPOS = path.join(TMP, 'repos'); fs.mkdirSync(REPOS);
const DATA = path.join(TMP, 'data'); fs.mkdirSync(DATA);
Object.assign(process.env, {
  REPOS_BASE_PATH: REPOS, DATA_PATH: DATA, SCRIPTS_PATH: path.resolve(__dirname, '../../scripts'),
  GITHUB_WEBHOOK_SECRET: 'x', HOMEPORT_API_KEY: 'test-key-aaaaaaaaaaaaaaaa', BASE_URL: 'https://homeport.example',
});

const posts = [];
const realFetch = global.fetch;
global.fetch = (url, opts) => {
  if (/hooks\.slack\.com/.test(String(url))) { posts.push(JSON.parse(opts.body)); return Promise.resolve({ ok: true, status: 200 }); }
  return realFetch(url, opts);
};

const appConfigService = require('../../src/services/appConfigService');
const pipelineService = require('../../src/services/pipelineService');
const flightRecorder = require('../../src/services/flightRecorder');
const deploymentService = require('../../src/services/deploymentService');
const alertService = require('../../src/services/alertService');
const safeRollout = require('../../src/services/safeRollout');

const SLACK = 'https://hooks.slack.com/services/T000/B000/abcdefgh1234';
const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const settle = () => new Promise((r) => setTimeout(r, 50));

function withDocker(fn) {
  const real = cp.spawnSync;
  cp.spawnSync = (cmd, args, opts) => {
    if (cmd === 'docker' && args[0] === 'logs') return { status: 0, stdout: 'Error: connect ECONNREFUSED 127.0.0.1:5432\n', stderr: '' };
    if (cmd === 'docker' && args[0] === 'images') return { status: 0, stdout: 'myapp:deploy-myapp-1\nmyapp:deploy-myapp-2\n', stderr: '' };
    return real(cmd, args, opts);
  };
  try { return fn(); } finally { cp.spawnSync = real; }
}

function withRollback(ok, fn) {
  const real = pipelineService.triggerRollback;
  const calls = [];
  pipelineService.triggerRollback = (repo, depId, _h, _c, _p, targetId, onExit) => { calls.push({ repo, targetId }); if (onExit) onExit(ok); };
  try { return { result: fn(), calls }; } finally { pipelineService.triggerRollback = real; }
}

t('crash -> autopsy -> rollback -> Slack alert with the autopsy link and a working rollback link', async () => {
  posts.length = 0;
  const { result: saved, calls } = withRollback(true, () => withDocker(() =>
    flightRecorder.handleCrash('myapp', 'deploy-myapp-2', { reason: 'health_fail', exit_code: 1, oom_killed: false })));

  assert.strictEqual(calls.length, 1, 'rolled back once');
  assert.strictEqual(calls[0].targetId, 'deploy-myapp-1');

  await settle();
  assert.strictEqual(posts.length, 1, 'exactly one Slack message');
  const text = posts[0].text;
  assert.ok(text.startsWith('[CRASH] myapp crashed'), text);
  assert.ok(text.includes('Rolling back to deploy-myapp-1 now'), text);
  assert.ok(text.includes('Likely cause: Database unreachable'), 'the playbook diagnosis is in the alert');
  assert.ok(text.includes(`https://homeport.example/dashboard/apps/myapp/autopsy?id=${saved.id}`));

  const link = text.match(/https:\/\/homeport\.example\/rollback\/(\S+)/);
  assert.ok(link, 'one-click rollback link present');
  assert.deepStrictEqual(
    { repo: safeRollout.verifyRollbackToken(link[1]).repo_name, dep: safeRollout.verifyRollbackToken(link[1]).deployment_id },
    { repo: 'myapp', dep: 'deploy-myapp-1' });

  const stored = flightRecorder.getAutopsy(saved.id);
  assert.strictEqual(stored.rollback_status, 'success');
  assert.strictEqual(stored.alert_sent, true, 'autopsy records that the team was alerted');
});

t('with no alert channel the crash is still recovered and the autopsy says no alert was sent', async () => {
  appConfigService.createAppConfig('quiet', 'https://github.com/x/quiet');
  fs.mkdirSync(path.join(REPOS, 'quiet'), { recursive: true });
  posts.length = 0;
  const { result: saved, calls } = withRollback(true, () => withDocker(() =>
    flightRecorder.handleCrash('quiet', 'deploy-quiet-2', { reason: 'exit_code', exit_code: 1 })));
  await settle();
  assert.strictEqual(posts.length, 0);
  assert.strictEqual(flightRecorder.getAutopsy(saved.id).alert_sent, false);
  assert.ok(Array.isArray(calls));
});

t('a webhook outage never stops the rollback or throws', async () => {
  const realF = global.fetch;
  global.fetch = (url, opts) => (/hooks\.slack\.com/.test(String(url)) ? Promise.reject(new Error('network down')) : realF(url, opts));
  try {
    const { result: saved, calls } = withRollback(true, () => withDocker(() =>
      flightRecorder.handleCrash('myapp', 'deploy-myapp-2', { reason: 'exit_code', exit_code: 1 })));
    await settle();
    assert.strictEqual(calls.length, 1, 'rollback ran');
    assert.strictEqual(flightRecorder.getAutopsy(saved.id).alert_sent, false, 'not marked as alerted');
  } finally { global.fetch = realF; }
});

t('a chaos-style drill crash is labelled DRILL in the alert', async () => {
  posts.length = 0;
  withRollback(true, () => withDocker(() =>
    flightRecorder.handleCrash('myapp', 'deploy-myapp-2', { reason: 'exit_code', exit_code: 137, drill: true })));
  await settle();
  assert.ok(posts[0].text.startsWith('[DRILL] [CRASH] myapp'), posts[0].text);
});

t('a failed deployment alerts the same channel through deploymentService.updateState', async () => {
  posts.length = 0;
  const dir = path.join(REPOS, 'myapp', 'deployments');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'deploy-myapp-9.json'), JSON.stringify({
    deployment_id: 'deploy-myapp-9', repo_name: 'myapp', state: 'DEPLOYING', created_at: new Date().toISOString(),
  }));
  deploymentService.updateState('deploy-myapp-9', 'FAILED_AT_PREFLIGHT', 'Leaked secret in config.js');
  await settle();
  assert.strictEqual(posts.length, 1);
  assert.ok(posts[0].text.startsWith('[DEPLOY FAILED] myapp'));
  assert.ok(posts[0].text.includes('FAILED_AT_PREFLIGHT'));
  assert.ok(posts[0].text.includes('Leaked secret in config.js'));
  posts.length = 0;
  deploymentService.updateState('deploy-myapp-9', 'DEPLOYED');
  await settle();
  assert.strictEqual(posts.length, 0);
});

(async () => {
  appConfigService.createAppConfig('myapp', 'https://github.com/x/myapp');
  fs.mkdirSync(path.join(REPOS, 'myapp'), { recursive: true });
  alertService.saveAlertSettings('myapp', { slack_url: SLACK });

  const dir = path.join(REPOS, 'myapp', 'deployments');
  fs.mkdirSync(dir, { recursive: true });
  for (const [id, sha, at] of [['deploy-myapp-1', 'a'.repeat(40), '2026-01-01T00:00:00Z'], ['deploy-myapp-2', 'b'.repeat(40), '2026-01-02T00:00:00Z']]) {
    fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({
      deployment_id: id, repo_name: 'myapp', branch: 'main', commit_hash: sha, state: 'SUCCESS', created_at: at, updated_at: at,
    }));
  }
  fs.writeFileSync(path.join(REPOS, 'myapp', 'active_image.txt'), 'myapp:deploy-myapp-2\n');
  fs.writeFileSync(path.join(REPOS, 'myapp', 'previous_image.txt'), 'myapp:deploy-myapp-1\n');

  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}\n     ${e.stack || e.message}`); }
  }
  fs.rmSync(TMP, { recursive: true, force: true });
  if (failed) { console.error(`${failed} test(s) failed`); process.exit(1); }
  console.log('all crash_alert_e2e tests passed');
  process.exit(0);
})();
