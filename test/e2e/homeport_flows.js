// Real browser, real server, real CLI; docker and GitHub are stubs. Needs `npm run build:frontend` first.
//   node test/e2e/homeport_flows.js [folder for screenshots]
const assert = require('assert');
const cp = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { chromium } = require('../../frontend/node_modules/playwright');

const ROOT = path.resolve(__dirname, '../..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'hp-e2e-'));
const SHOTS = process.argv[2];
const PORT = 21000 + Math.floor(Math.random() * 9000); const URL_ = `http://localhost:${PORT}`;
const PASSWORD = 'river-table-49'; const BIN = path.join(TMP, 'bin'); const LOGS = path.join(TMP, 'applog');
for (const d of ['repos', 'data', 'bin']) fs.mkdirSync(path.join(TMP, d));
fs.writeFileSync(LOGS, '');
fs.writeFileSync(path.join(BIN, 'docker'), `#!/bin/bash\ncase "$1" in\n logs) case "$*" in *" -f "*) exec tail -n 0 -f "${LOGS}";; *) echo "2026-12-22T10:00:00.000Z first line";; esac;;\n container) exit 1;;\nesac\n`, { mode: 0o755 });
const steps = []; const step = (name, fn) => steps.push([name, fn]);
let page; let context; let child; const problems = [];
const shot = async (name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };
const inServer = (code) => cp.execFileSync(process.execPath, ['-e', `require('./src/config');const db=require('./src/db').getDb();${code}`], { cwd: ROOT, env, encoding: 'utf8' }).trim();

const github = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  if (pathname === '/user') return res.end('{"id":1,"login":"olivia-gh"}');
  if (pathname === '/user/repos') return res.end(JSON.stringify([{ name: 'shop', full_name: 'acme/shop', clone_url: 'https://github.com/acme/shop.git', default_branch: 'main', language: 'JavaScript', private: true }]));
  if (pathname === '/repos/acme/shop/contents/.env.example') return res.end('DATABASE_URL=postgres://secret-looking\nPORT=3000\n');
  res.statusCode = 404; return res.end('{}');
});
const env = { PATH: `${BIN}:${process.env.PATH}`, HOME: TMP, PORT: String(PORT), DATA_PATH: path.join(TMP, 'data'), REPOS_BASE_PATH: path.join(TMP, 'repos'), SCRIPTS_PATH: path.join(ROOT, 'scripts'), ENABLE_MONITORS: '0', NODE_LOG_DOCKER: '0', ROUTING_MODE: 'none', GITHUB_WEBHOOK_SECRET: 'x', API_RATE_LIMIT_MAX: '5000' };

const signIn = async () => {
  await page.getByLabel('Username').fill('olivia'); await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).last().click();
};

step('a new server opens owner setup, never a landing page; a wrong setup code is refused', async () => {
  await page.goto(`${URL_}/homeport`); await page.waitForURL('**/homeport/login**');
  await page.getByRole('heading', { name: 'Set up Homeport' }).waitFor(); await shot('01-setup');
  await page.getByLabel('Username').fill('olivia'); await page.getByLabel('Email').fill('olivia@example.test');
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD); await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByLabel('Setup code').fill('AAAA-AAAA-AAAA'); await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByText('That is not the setup code').waitFor();
  await page.getByLabel('Setup code').fill(fs.readFileSync(path.join(TMP, 'data', 'setup-code'), 'utf8').trim());
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.waitForURL('**/homeport/dashboard'); await shot('02-dashboard');
});

step('the old address leads to the new one, signed in', async () => {
  await page.goto(`${URL_}/sentinel/dashboard/apps`); await page.waitForURL('**/homeport/dashboard/apps');
});

step('homeport login: signed out in the browser, sign in, land on the Allow page, allow, the terminal is signed in', async () => {
  await context.clearCookies();
  const cli = cp.spawn(process.execPath, [path.join(ROOT, 'cli/bin/homeport.js'), 'login', URL_], { env: { ...env, HOMEPORT_CONFIG_DIR: path.join(TMP, 'cli') } });
  let out = ''; cli.stdout.on('data', (d) => { out += d; }); const ended = new Promise((r) => cli.on('exit', r));
  while (!/Code: \S+/.test(out)) await new Promise((r) => setTimeout(r, 100));
  await page.goto(/http\S+cli\?code=\S+/.exec(out)[0]);
  await page.waitForURL('**/login?next=**'); await signIn();
  await page.waitForURL('**/homeport/cli?code=**');
  assert.strictEqual((await page.getByTestId('cli-code').textContent()).trim(), /Code: (\S+)/.exec(out)[1]);
  await page.getByText(os.hostname()).waitFor(); await shot('03-allow-terminal');
  await page.getByRole('button', { name: 'Allow' }).click(); await page.getByText('Your terminal is signed in').waitFor();
  assert.strictEqual(await ended, 0, out); assert.match(out, /Logged in as olivia \(owner\)/);
});

step('a "next" address to another site is ignored after signing in', async () => {
  for (const next of ['//evil.example/x', '/%09/evil.example/x', '/%0a/evil.example/x', '/%5cevil.example/x']) {
    await context.clearCookies(); await page.goto(`${URL_}/homeport/login?next=${next}`); await signIn();
    await page.waitForURL(`${URL_}/homeport/dashboard`);
  }
});

step('import from GitHub: names from .env.example, a pasted .env, and the values arrive', async () => {
  inServer("require('./src/services/githubService').storeUserToken(1, 1, 'tok', 'olivia-gh')");
  await page.goto(`${URL_}/homeport/dashboard/import`); await page.getByRole('button', { name: 'Deploy' }).click();
  await page.getByText('Names filled in from .env.example').waitFor();
  assert.strictEqual(await page.getByLabel('Variable 1 name').inputValue(), 'DATABASE_URL');
  assert.strictEqual(await page.getByLabel('Variable 1 value').inputValue(), '', 'values of the example are not copied');
  await page.getByLabel('Variable 1 value').fill('postgres://real');
  await page.getByRole('button', { name: 'Add variable' }).click();
  await page.getByLabel('Variable 3 name').evaluate((el) => { const data = new DataTransfer(); data.setData('text', 'API_KEY="abc def"\nDEBUG=1'); el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })); });
  await page.getByText('2 variables read').waitFor();
  await page.locator('input[type=file]').setInputFiles({ name: '.env', mimeType: 'text/plain', buffer: Buffer.from('FROM_FILE=yes\n') });
  await page.getByText('1 variable read').waitFor(); await shot('04-import-variables');
  await page.getByRole('dialog').getByRole('button', { name: 'Deploy' }).click();
  await page.getByText('Imported shop').waitFor();
  const saved = JSON.parse(inServer("const {decrypt}=require('./src/services/encryption');console.log(JSON.stringify(db.prepare('select key,value_encrypted v from app_env_vars order by key').all().map(r=>[r.key,decrypt(r.v)])))").split('\n').pop());
  assert.deepStrictEqual(saved, [['API_KEY', 'abc def'], ['DATABASE_URL', 'postgres://real'], ['DEBUG', '1'], ['FROM_FILE', 'yes']]);
});

step('live logs arrive without a token in any address', async () => {
  const asked = []; page.on('request', (r) => asked.push(r.url()));
  await page.goto(`${URL_}/homeport/dashboard/apps/shop?tab=logs`); await page.getByText('first line').waitFor();
  await page.getByText('live', { exact: true }).waitFor();
  fs.appendFileSync(LOGS, '2026-12-22T10:00:05.000Z hello from the app\n');
  await page.getByText('hello from the app').waitFor(); await shot('05-live-logs');
  assert.ok(asked.some((u) => u.includes('/logs/stream')) && !asked.some((u) => /token=/.test(u)));
});

step('a deployment page follows the deploy to its end without a reload', async () => {
  const now = new Date().toISOString();
  inServer(`require('./src/services/deploymentService').create({ deployment_id: 'deploy-shop-live', repo_name: 'shop', state: 'STARTED', branch: 'main', commit_hash: 'HEAD', pusher: 'olivia', created_at: '${now}', updated_at: '${now}' })`);
  await page.goto(`${URL_}/homeport/dashboard/apps/shop/deployments/deploy-shop-live`); await page.getByText('still running').waitFor();
  await fetch(`${URL_}/deployments/deploy-shop-live/state`, { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-api-key': JSON.parse(fs.readFileSync(path.join(TMP, 'data', 'secrets.json'))).HOMEPORT_API_KEY }, body: JSON.stringify({ state: 'SUCCESS', commit_hash: 'a'.repeat(40) }) });
  await page.getByText('success').first().waitFor(); assert.strictEqual(await page.getByText('still running').count(), 0);
});

step('inviting asks for the password: Cancel changes nothing, a wrong one is refused, the right one goes on, then no more questions', async () => {
  const count = () => Number(inServer("console.log(db.prepare('select count(*) c from invites').get().c)").split('\n').pop());
  const invite = async () => { await page.goto(`${URL_}/homeport/admin/members`); await page.getByRole('button', { name: 'Invite', exact: true }).first().click(); await page.getByRole('dialog').getByRole('button', { name: /create|invite/i }).last().click(); };
  await invite(); const box = page.getByRole('dialog', { name: 'Confirm it is you' }); await box.waitFor(); await page.waitForTimeout(500); await shot('06-confirm');
  const onTop = await box.evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); });
  assert.ok(onTop, 'the question is in front of the invite window');
  await box.getByRole('button', { name: 'Cancel' }).click(); await page.getByText('nothing was changed').first().waitFor(); assert.strictEqual(count(), 0);
  await invite(); await box.getByLabel('Your password').fill('wrong'); await box.getByRole('button', { name: 'Confirm' }).click(); await box.getByText('not right').waitFor();
  await box.getByLabel('Your password').fill(PASSWORD); await box.getByRole('button', { name: 'Confirm' }).click();
  await page.getByText('Invite link ready').waitFor(); assert.strictEqual(count(), 1);
  await invite(); await page.getByText('Invite link ready').waitFor(); assert.strictEqual(count(), 2);
});

step('API key: created after confirming, shown once, replaced, and gone with a password change', async () => {
  const works = async (key) => (await fetch(`${URL_}/apps`, { headers: { 'x-api-key': key } })).status === 200;
  await page.goto(`${URL_}/homeport/dashboard/settings`); await page.getByText('You have no API key.').waitFor();
  const box = page.getByRole('dialog', { name: 'Confirm it is you' });
  const confirmAndRead = async () => {
    await box.getByLabel('Your password').fill(PASSWORD); await box.getByRole('button', { name: 'Confirm' }).click();
    const shown = page.getByRole('dialog', { name: 'Your new API key' }); await shown.waitFor(); await page.waitForTimeout(400);
    const key = await shown.getByLabel('API key').inputValue(); await shot('08-new-api-key');
    await page.keyboard.press('Escape'); assert.ok(await shown.isVisible(), 'only the button closes it');
    await shown.getByRole('button', { name: 'I saved it' }).click(); await shown.waitFor({ state: 'hidden' }); return key;
  };
  await page.getByRole('button', { name: 'Create a key' }).click(); const first = await confirmAndRead(); assert.ok(await works(first));
  await page.getByRole('button', { name: 'Replace' }).click(); await page.getByRole('button', { name: 'Replace key' }).click();
  const second = await confirmAndRead(); assert.deepStrictEqual([await works(first), await works(second)], [false, true]); await shot('09-api-key-card');
  await page.reload(); await page.getByText('Active').first().waitFor(); assert.ok(!(await page.content()).includes(second));
  await page.getByLabel('Current password').fill(PASSWORD); await page.getByLabel('New password', { exact: true }).fill('green-table-50'); await page.getByLabel('New password again').fill('green-table-50');
  await page.getByRole('button', { name: 'Change password' }).click(); await page.getByText('Your API key was deleted').waitFor(); await page.getByText('You have no API key.').waitFor();
  assert.strictEqual(await works(second), false);
});

step('an invited developer joins through the link, and does not see Monitoring', async () => {
  const token = inServer("console.log(require('./src/services/inviteService').createInvite({role:'developer',apps:['shop']}).token)").split('\n').pop();
  await context.clearCookies(); await page.goto(`${URL_}/sentinel/invite/${token}`); await page.waitForURL('**/homeport/invite/**');
  await page.getByLabel('Username').fill('dana'); await page.getByLabel('Email').fill('dana@example.test');
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD); await page.getByLabel('Repeat password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account and join' }).click(); await page.waitForURL('**/homeport/dashboard');
  await page.getByRole('link', { name: 'Apps' }).first().waitFor();
  assert.strictEqual(await page.getByRole('link', { name: 'Monitoring' }).count(), 0); await shot('07-developer');
  await page.goto(`${URL_}/homeport/login`); await context.clearCookies(); await page.goto(`${URL_}/homeport/login`);
  await page.getByRole('heading', { name: 'Sign in' }).waitFor(); assert.strictEqual(await page.getByText('Create account').count(), 0, 'no sign-up offered once there is an owner');
});

(async () => {
  await new Promise((r) => github.listen(0, '127.0.0.1', r)); env.GITHUB_API_BASE = `http://127.0.0.1:${github.address().port}`;
  child = cp.spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', fs.openSync(path.join(TMP, 'server.log'), 'w'), 'inherit'] });
  const browser = await chromium.launch(); context = await browser.newContext({ viewport: { width: 1360, height: 860 } }); page = await context.newPage(); page.setDefaultTimeout(10000);
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 4\d\d/.test(m.text())) problems.push(m.text()); });
  let failed = 0;
  try {
    for (let i = 0; i < 80; i += 1) { try { await fetch(`${URL_}/health`); break; } catch { await new Promise((r) => setTimeout(r, 150)); } }
    for (const [name, fn] of steps) { try { await fn(); console.log(`ok   ${name}`); } catch (err) { failed += 1; console.log(`FAIL ${name}\n     ${err.message.split('\n').slice(0, 6).join('\n     ')}`); await shot(`failed-${failed}`); } }
  } finally { await browser.close(); child.kill('SIGTERM'); github.close(); }
  if (problems.length) { failed += 1; console.log(`FAIL browser errors:\n     ${[...new Set(problems)].join('\n     ')}`); }
  console.log(failed ? `${failed} failed` : 'all homeport_flows tests passed');
  process.exit(failed ? 1 : 0);
})();
