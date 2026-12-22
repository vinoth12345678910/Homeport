const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-alerts-'));
const REPOS = path.join(TMP, 'repos'); fs.mkdirSync(REPOS);
const DATA = path.join(TMP, 'data'); fs.mkdirSync(DATA);
Object.assign(process.env, {
  REPOS_BASE_PATH: REPOS, DATA_PATH: DATA, SCRIPTS_PATH: path.resolve(__dirname, '../../scripts'),
  GITHUB_WEBHOOK_SECRET: 'x', HOMEPORT_API_KEY: 'test-key-aaaaaaaaaaaaaaaa', BASE_URL: 'https://homeport.example/homeport',
});
delete process.env.ALERT_WEBHOOK_URL;

const realFetch = global.fetch;
let posts = [];
let webhookStatus = 200;
global.fetch = (url, opts) => {
  if (/hooks\.slack\.com|discord\.com|alerts\.example/.test(String(url))) {
    posts.push({ url: String(url), body: JSON.parse(opts.body) });
    return Promise.resolve({ ok: webhookStatus < 400, status: webhookStatus });
  }
  return realFetch(url, opts);
};

const alertService = require('../../src/services/alertService');
const flightRecorder = require('../../src/services/flightRecorder');
const safeRollout = require('../../src/services/safeRollout');
const appConfigService = require('../../src/services/appConfigService');
const app = require('../../src/app');

const SLACK = 'https://hooks.slack.com/services/T000/B000/abcdefgh1234';
const DISCORD = 'https://discord.com/api/webhooks/123456/tokentokentoken9876';
const KEY = process.env.HOMEPORT_API_KEY;
let base; let server;
const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const call = (method, url, { key = KEY, body, accept } = {}) => realFetch(base + url, {
  method,
  headers: { ...(key ? { 'x-api-key': key } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...(accept ? { Accept: accept } : {}) },
  body: body ? JSON.stringify(body) : undefined,
});
const json = async (r) => ({ status: r.status, body: await r.json().catch(() => null) });
const reset = () => { posts = []; webhookStatus = 200; };
const autopsy = (over = {}) => ({
  id: 'aut_1', deployment_id: 'deploy-myapp-2', repo_name: 'myapp', reason: 'oom', exit_code: 137, oom_killed: true,
  drill: false, rolled_back_to: 'deploy-myapp-1', rollback_status: 'success', suggestions: [{ title: 'Out of memory' }], ...over,
});

t('defaults: nothing configured, all events on, status page private', () => {
  const s = alertService.getAlertSettings('myapp');
  assert.strictEqual(s.slack_configured, false);
  assert.strictEqual(s.discord_configured, false);
  assert.deepStrictEqual(s.enabled_events, alertService.EVENTS);
  assert.strictEqual(s.status_page_public, false);
});

t('saving validates the URLs: https only, the real Slack/Discord hosts, no credentials or port', () => {
  const bad = [
    { slack_url: 'http://hooks.slack.com/services/a/b/c' },
    { slack_url: 'https://evil.example/services/a/b/c' },
    { slack_url: 'https://hooks.slack.com.evil.example/x' },
    { slack_url: 'https://user:pw@hooks.slack.com/x' },
    { slack_url: 'https://hooks.slack.com:8443/x' },
    { slack_url: 'https://169.254.169.254/latest/meta-data' },
    { slack_url: 'not a url' },
    { discord_url: 'https://hooks.slack.com/services/a/b/c' },
    { slack_url: 42 },
    { enabled_events: ['crash', 'bogus'] },
    { status_page_public: 'yes' },
  ];
  for (const input of bad) {
    assert.throws(() => alertService.saveAlertSettings('myapp', input), (e) => e.code === 'INVALID', JSON.stringify(input));
  }
  assert.throws(() => alertService.saveAlertSettings('../etc', { slack_url: SLACK }), (e) => e.code === 'INVALID');
});

t('saved URLs are masked on read, the file is 0600, and a masked value sent back keeps the secret', () => {
  const saved = alertService.saveAlertSettings('myapp', { slack_url: SLACK, discord_url: DISCORD });
  assert.ok(saved.slack_url.includes('…') && !saved.slack_url.includes('T000'), saved.slack_url);
  assert.ok(!JSON.stringify(saved).includes('tokentokentoken'));
  const file = path.join(REPOS, 'myapp', 'alerts.json');
  assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
  alertService.saveAlertSettings('myapp', { slack_url: saved.slack_url, discord_url: saved.discord_url });
  const real = alertService.getAlertSettings('myapp', { reveal: true });
  assert.strictEqual(real.slack_url, SLACK);
  assert.strictEqual(real.discord_url, DISCORD);
});

t('crash alert goes to Slack and Discord with the autopsy link and a valid signed rollback link', async () => {
  reset();
  const res = await alertService.sendCrashAlert(autopsy());
  assert.deepStrictEqual(res, { sent: 2, failed: 0 });
  const slack = posts.find((p) => p.url.includes('slack'));
  const discord = posts.find((p) => p.url.includes('discord'));
  assert.ok(slack.body.text.includes('myapp crashed') && slack.body.text.includes('exit code 137') && slack.body.text.includes('out of memory'));
  assert.ok(slack.body.text.includes('Rolled back to deploy-myapp-1'));
  assert.ok(slack.body.text.includes('Likely cause: Out of memory'));
  assert.ok(slack.body.text.includes('https://homeport.example/homeport/dashboard/apps/myapp/autopsy?id=aut_1'));
  assert.ok(typeof discord.body.content === 'string' && !('text' in discord.body));
  const link = slack.body.text.match(/https:\/\/homeport\.example\/homeport\/rollback\/(\S+)/);
  assert.ok(link, 'rollback link present');
  const verified = safeRollout.verifyRollbackToken(link[1]);
  assert.strictEqual(verified.repo_name, 'myapp');
  assert.strictEqual(verified.deployment_id, 'deploy-myapp-1', 'rolls back to the last good version');
});

t('a rollback that has just started says "Rolling back ... now"', async () => {
  reset();
  await alertService.sendCrashAlert(autopsy({ rollback_status: 'pending' }));
  assert.ok(posts[0].body.text.includes('Rolling back to deploy-myapp-1 now'));
});

t('a drill is labelled DRILL, and a failed rollback says so loudly', async () => {
  reset();
  await alertService.sendCrashAlert(autopsy({ drill: true }));
  assert.ok(posts[0].body.text.startsWith('[DRILL] [CRASH]'));
  reset();
  await alertService.sendCrashAlert(autopsy({ rollback_status: 'failed', rolled_back_to: null }));
  assert.ok(posts[0].body.text.includes('Automatic rollback FAILED'));
});

t('secrets inside app-provided text are redacted before they are sent', async () => {
  reset();
  await alertService.sendCrashAlert(autopsy({ reason: 'boom AKIAABCDEFGHIJKLMNOP leaked' }));
  assert.ok(!posts[0].body.text.includes('AKIAABCDEFGHIJKLMNOP'));
});

t('turning an event off stops that alert; the test alert ignores toggles', async () => {
  alertService.saveAlertSettings('myapp', { enabled_events: ['quarantine'] });
  reset();
  assert.deepStrictEqual(await alertService.sendCrashAlert(autopsy()), { sent: 0, failed: 0 });
  assert.deepStrictEqual(await alertService.sendDeploymentAlert({ repo_name: 'myapp', deployment_id: 'd1', state: 'FAILED_AT_BUILD' }), { sent: 0, failed: 0 });
  assert.strictEqual(posts.length, 0);
  const q = await alertService.sendQuarantineAlert({ repoName: 'myapp', reason: 'suspicious process' });
  assert.strictEqual(q.sent, 2);
  const test = await alertService.sendTestAlert('myapp');
  assert.deepStrictEqual(test.channels.sort(), ['discord', 'slack']);
  alertService.saveAlertSettings('myapp', { enabled_events: alertService.EVENTS });
});

t('deployment alerts: failed vs rolled back', async () => {
  reset();
  await alertService.sendDeploymentAlert({ repo_name: 'myapp', deployment_id: 'd7', state: 'FAILED_AT_BUILD', failure_reason: 'npm ERR' });
  assert.ok(posts[0].body.text.startsWith('[DEPLOY FAILED] myapp'));
  assert.ok(posts[0].body.text.includes('npm ERR'));
  reset();
  await alertService.sendDeploymentAlert({ repo_name: 'myapp', deployment_id: 'd8', state: 'ROLLED_BACK' });
  assert.ok(posts[0].body.text.startsWith('[ROLLED BACK] myapp'));
});

t('a webhook that errors never throws: it is counted as failed', async () => {
  reset(); webhookStatus = 500;
  assert.deepStrictEqual(await alertService.sendCrashAlert(autopsy()), { sent: 0, failed: 2 });
  assert.deepStrictEqual(await alertService.sendDeploymentAlert({ repo_name: 'myapp', deployment_id: 'd9', state: 'FAILED_AT_DEPLOY' }), { sent: 0, failed: 2 });
  assert.deepStrictEqual(await alertService.sendCrashAlert(null), { sent: 0, failed: 0 });
  assert.deepStrictEqual(await alertService.sendCrashAlert({ repo_name: '../x' }), { sent: 0, failed: 0 });
  reset();
});

t('legacy ALERT_WEBHOOK_URL still gets failed deployments when an app has no channel', async () => {
  appConfigService.createAppConfig('legacy', 'https://github.com/x/legacy');
  process.env.ALERT_WEBHOOK_URL = 'https://alerts.example/hook';
  reset();
  const res = await alertService.sendDeploymentAlert({ repo_name: 'legacy', deployment_id: 'd1', state: 'FAILED_AT_BUILD', failure_reason: 'x' });
  assert.deepStrictEqual(res, { sent: 1, failed: 0 });
  assert.strictEqual(posts[0].body.type, 'deployment_failed');
  process.env.ALERT_WEBHOOK_URL = 'http://alerts.example/hook';
  reset();
  assert.deepStrictEqual(await alertService.sendDeploymentAlert({ repo_name: 'legacy', deployment_id: 'd1', state: 'FAILED_AT_BUILD' }), { sent: 0, failed: 0 });
  delete process.env.ALERT_WEBHOOK_URL;
});

t('API: auth required, settings masked, validation errors are 400, test alert works', async () => {
  assert.strictEqual((await call('GET', '/apps/myapp/alerts', { key: null })).status, 401);
  assert.strictEqual((await call('PUT', '/apps/myapp/alerts', { key: null, body: {} })).status, 401);
  assert.strictEqual((await call('GET', '/apps/bad%20name/alerts')).status, 400);
  const got = await json(await call('GET', '/apps/myapp/alerts'));
  assert.strictEqual(got.status, 200);
  assert.ok(!JSON.stringify(got.body).includes('abcdefgh1234'), 'URL secret never leaves the server');
  assert.strictEqual((await call('PUT', '/apps/myapp/alerts', { body: { slack_url: 'http://hooks.slack.com/x' } })).status, 400);
  assert.strictEqual((await call('PUT', '/apps/myapp/alerts', { body: { enabled_events: 'crash' } })).status, 400);
  const put = await json(await call('PUT', '/apps/myapp/alerts', { body: { enabled_events: ['crash'] } }));
  assert.strictEqual(put.status, 200);
  assert.deepStrictEqual(put.body.enabled_events, ['crash']);
  reset();
  const test = await json(await call('POST', '/apps/myapp/alerts/test'));
  assert.strictEqual(test.status, 200);
  assert.strictEqual(test.body.sent, 2);
  webhookStatus = 500;
  assert.strictEqual((await call('POST', '/apps/myapp/alerts/test')).status, 502);
  reset();
  alertService.saveAlertSettings('myapp', { enabled_events: alertService.EVENTS });
});

t('API: test alert with no channel is a 409, and a stranger gets 404', async () => {
  appConfigService.createAppConfig('empty', 'https://github.com/x/empty');
  assert.strictEqual((await call('POST', '/apps/empty/alerts/test')).status, 409);
  const { getDb } = require('../../src/db');
  getDb().prepare("INSERT INTO users (username, email, password_hash, api_key, role) VALUES ('mallory', 'm@x.io', 'x', ?, 'member')").run(require('../../src/services/authService').hashToken('mallory-key-123456'));
  assert.strictEqual((await call('GET', '/apps/myapp/alerts', { key: 'mallory-key-123456' })).status, 404);
  assert.strictEqual((await call('PUT', '/apps/myapp/alerts', { key: 'mallory-key-123456', body: { enabled_events: [] } })).status, 404);
  assert.strictEqual((await call('POST', '/apps/myapp/alerts/test', { key: 'mallory-key-123456' })).status, 404);
});

t('public status page: private by default (404), then opt-in shows only safe fields', async () => {
  assert.strictEqual((await call('GET', '/status/myapp', { key: null })).status, 404);
  assert.strictEqual((await call('GET', '/status/nope', { key: null })).status, 404);
  flightRecorder.saveAutopsy({
    deployment_id: 'deploy-myapp-2', repo_name: 'myapp', reason: 'oom', log_tail: ['SECRET_LOG_LINE'],
    commit: { bad: 'abc1234', good: 'def5678', changed_files: ['secret.js'], diff_stat: '' }, rollback_status: 'success',
  });
  flightRecorder.saveAutopsy({ deployment_id: 'x', repo_name: 'myapp', reason: 'exit_code', drill: true });
  alertService.saveAlertSettings('myapp', { status_page_public: true });
  const r = await json(await call('GET', '/status/myapp', { key: null }));
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.repo_name, 'myapp');
  assert.strictEqual(r.body.uptime_percent, null, 'no fake uptime number');
  assert.strictEqual(r.body.status, 'degraded');
  assert.strictEqual(r.body.incidents.length, 1, 'drills are not incidents');
  assert.strictEqual(r.body.incidents[0].summary, 'The app ran out of memory.');
  const text = JSON.stringify(r.body);
  for (const leak of ['SECRET_LOG_LINE', 'abc1234', 'secret.js', 'aut_', 'deploy-myapp']) assert.ok(!text.includes(leak), `leaked ${leak}`);
});

t('status route: a browser (Accept: text/html) is handed to the page route, an API client gets JSON', async () => {
  const api = await call('GET', '/status/myapp', { key: null, accept: 'application/json' });
  assert.ok((api.headers.get('content-type') || '').includes('json'));
  assert.strictEqual((await api.json()).repo_name, 'myapp');
  const html = await call('GET', '/status/myapp', { key: null, accept: 'text/html' });
  assert.ok(!(await html.text()).includes('"repo_name"'), 'page route, not the JSON route');
});

t('a crash recorded by the Flight Recorder reaches the webhook', async () => {
  reset();
  const saved = flightRecorder.saveAutopsy({ deployment_id: 'deploy-myapp-3', repo_name: 'myapp', reason: 'exit_code', exit_code: 1 });
  const res = alertService.sendCrashAlert(saved);
  assert.ok(typeof res.then === 'function', 'async, so it can never block the rollback');
  assert.strictEqual((await res).sent, 2);
});

t('existing endpoints still work', async () => {
  assert.strictEqual((await call('GET', '/health', { key: null })).status, 200);
});

(async () => {
  appConfigService.createAppConfig('myapp', 'https://github.com/x/myapp');
  fs.mkdirSync(path.join(REPOS, 'myapp'), { recursive: true });
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;

  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}\n     ${e.message}`); }
  }
  server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  if (failed) { console.error(`${failed} test(s) failed`); process.exit(1); }
  console.log('all alerts tests passed');
  process.exit(0);
})();
