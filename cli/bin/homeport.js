#!/usr/bin/env node
const cp = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');

// SENTINEL_* variables and ~/.sentinel are from before the rename and still read
for (const [key, value] of Object.entries(process.env)) if (key.startsWith('SENTINEL_')) process.env[key.replace('SENTINEL_', 'HOMEPORT_')] ??= value;
const CONFIG_DIR = process.env.HOMEPORT_CONFIG_DIR || path.join(os.homedir(), '.homeport');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');
const OLD_CONFIG_FILE = path.join(os.homedir(), '.sentinel', 'config.json');
const DEFAULT_URL = 'http://localhost:3000';
const PKG = (() => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')); } catch { return {}; } })();
const VERSION = PKG.version || '0.0.0';
const DEFAULT_IMAGE = process.env.HOMEPORT_IMAGE || `homeport:${VERSION}`;
const VOLUME = 'homeport-data';

function loadConfig() {
  const old = !process.env.HOMEPORT_CONFIG_DIR && !fs.existsSync(CONFIG_FILE);
  try { return JSON.parse(fs.readFileSync(old ? OLD_CONFIG_FILE : CONFIG_FILE, 'utf8')); } catch { return {}; }
}

function saveConfig(patch) {
  const prev = loadConfig();
  const next = Object.assign({}, prev, patch);
  if (patch.url && prev.url && prev.url.replace(/\/+$/, '') !== String(patch.url).replace(/\/+$/, '') && patch.token === undefined) {
    const targetSess = (prev.sessions && prev.sessions[String(patch.url).replace(/\/+$/, '')]) || {};
    next.token = targetSess.token || null;
    next.refreshToken = targetSess.refreshToken || null;
    next.username = targetSess.username || null;
  }
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
  try { fs.chmodSync(CONFIG_FILE, 0o600); } catch {}
  return next;
}

function getSession(cfg, url) {
  if (cfg.url && cfg.url.replace(/\/+$/, '') === url && (cfg.token !== undefined || cfg.refreshToken !== undefined)) {
    return { token: cfg.token, refreshToken: cfg.refreshToken, username: cfg.username };
  }
  const sessions = cfg.sessions && typeof cfg.sessions === 'object' ? cfg.sessions : {};
  return sessions[url] || {};
}

function saveSession(url, patch) {
  const cfg = loadConfig();
  const sessions = cfg.sessions && typeof cfg.sessions === 'object' ? { ...cfg.sessions } : {};
  const merged = Object.assign({}, getSession(cfg, url), patch);
  sessions[url] = merged;
  return saveConfig({ url, token: merged.token ?? null, refreshToken: merged.refreshToken ?? null, username: merged.username ?? null, sessions });
}

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else if (argv[i + 1] && !argv[i + 1].startsWith('--') && argv[i + 1] !== '-f' && argv[i + 1] !== '-h') {
        flags[a.slice(2)] = argv[++i];
      } else {
        flags[a.slice(2)] = true;
      }
    } else if (a === '-f') {
      flags.follow = true;
    } else if (a === '-h') {
      flags.help = true;
    } else {
      pos.push(a);
    }
  }
  return { pos, flags };
}

function ask(question, hidden = false) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    if (hidden && process.stdin.isTTY) {
      const orig = rl._writeToOutput;
      rl._writeToOutput = (s) => { if (s.includes(question) || s === '\r\n' || s === '\n') orig.call(rl, s); };
    }
    rl.question(question, (ans) => { rl.close(); if (hidden) process.stdout.write('\n'); resolve(hidden ? ans : ans.trim()); });
  });
}

function serverUrl(flags) {
  const raw = flags.url || process.env.HOMEPORT_URL || loadConfig().url || DEFAULT_URL;
  return raw.replace(/\/+$/, '');
}

function refreshTokenFrom(headers) {
  const all = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [headers.get('set-cookie') || ''];
  for (const c of all) {
    const m = /(?:^|[,;\s])(?:__Host-)?refreshToken=([^;,\s]+)/.exec(c || '');
    if (m) return m[1];
  }
  return null;
}

async function renewSession(flags) {
  const url = serverUrl(flags);
  const sess = getSession(loadConfig(), url);
  if (!sess.refreshToken) return false;
  try {
    const res = await fetch(`${url}/auth/refresh`, { method: 'POST', headers: { Cookie: `refreshToken=${sess.refreshToken}; __Host-refreshToken=${sess.refreshToken}` } /* the second name is the one used over https */ });
    if (!res.ok) return false;
    const data = await res.json().catch(() => null);
    if (!data || !data.accessToken) return false;
    saveSession(url, { token: data.accessToken, refreshToken: refreshTokenFrom(res.headers) || sess.refreshToken });
    return true;
  } catch { return false; }
}

async function api(method, endpoint, { body, flags = {}, auth = true, capture, retried = false, confirmToken } = {}) {
  const url = serverUrl(flags);
  const sess = getSession(loadConfig(), url);
  const headers = {};
  let usingToken = false;
  if (auth) {
    const key = process.env.HOMEPORT_API_KEY || flags['api-key'];
    if (key) headers['x-api-key'] = key;
    else if (sess.token) { headers.Authorization = `Bearer ${sess.token}`; usingToken = true; }
    else throw new Error('Not logged in. Run `homeport login` or `homeport signup` first.');
  }
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (confirmToken) headers['X-Confirm'] = confirmToken;
  const res = await fetch(`${url}${endpoint}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (capture) capture.refreshToken = refreshTokenFrom(res.headers);
  if (res.status === 401 && usingToken && !retried && await renewSession(flags)) {
    return api(method, endpoint, { body, flags, auth, capture, retried: true, confirmToken });
  }
  const data = await res.json().catch(() => null);
  if (res.status === 428 && data?.code === 'confirm_required' && !confirmToken) {
    return api(method, endpoint, { body, flags, auth, capture, confirmToken: await confirmAgain(data.method, flags) });
  }
  if (!res.ok) {
    const err = new Error(data?.message || `HTTP ${res.status} on ${method} ${endpoint}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

/** Dangerous actions ask for the phone code or the password again. Returns the one-time token to repeat the request with. */
async function confirmAgain(method, flags) {
  if (!process.stdin.isTTY) throw new Error('This action has to be confirmed. Run it in a terminal, or use an API key (HOMEPORT_API_KEY).');
  const answer = await ask(method === 'code' ? 'Confirm with a code from your authenticator app: ' : 'Confirm with your password: ', method !== 'code');
  return (await api('POST', '/auth/confirm', { body: { [method]: answer }, flags })).token;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function die(msg) {
  console.error(`Error: ${msg}`);
  process.exit(1);
}


function findContext() {
  for (const dir of [path.join(__dirname, '..', 'app'), path.join(__dirname, '..', '..')]) {
    if (fs.existsSync(path.join(dir, 'Dockerfile')) && fs.existsSync(path.join(dir, 'server.js'))) return dir;
  }
  return null;
}

function docker(args, opts = {}) { return cp.spawnSync('docker', args, { encoding: 'utf8', ...opts }); }

function requireDocker() {
  const info = docker(['info', '--format', '{{.ServerVersion}}']);
  if (info.error || info.status !== 0) {
    die('Docker is not running. Install or start Docker Desktop / Docker Engine first, then run `homeport up` again.');
  }
}

function buildImage(image) {
  const ctx = findContext();
  if (!ctx) die('This install has no server source to build from. Use a ready-made image: `homeport up --image <name>`.');
  const prebuilt = fs.existsSync(path.join(ctx, '.homeport-package')) && fs.existsSync(path.join(ctx, 'frontend', 'out', 'index.html'));
  console.log(`Building ${image} from ${ctx} (a few minutes the first time)...`);
  const args = ['build', '-t', image, ...(prebuilt ? ['--build-arg', 'FRONTEND=prebuilt'] : []), ctx];
  if (docker(args, { stdio: 'inherit' }).status !== 0) die('The image build failed. See the output above.');
}

function ensureImage(image, flags) {
  if (docker(['image', 'inspect', image], { stdio: 'ignore' }).status === 0 && !flags.rebuild) return;
  if (flags.image || process.env.HOMEPORT_IMAGE) {
    console.log(`Pulling ${image}...`);
    if (docker(['pull', image], { stdio: 'inherit' }).status !== 0) die(`Image "${image}" was not found locally or on its registry.`);
    return;
  }
  buildImage(image);
}

const isLocal = (address) => address === '127.0.0.1' || address === '::1';
// The container cannot see the addresses of the machine it runs on, and the server refuses addresses it does not know.
const ownAddresses = () => Object.values(os.networkInterfaces()).flat().filter((i) => i.family === 'IPv4' && !i.internal).map((i) => i.address);

const mountAt = (container, folder) => (container.Mounts || []).find((m) => m.Destination === folder);
// Recognised by what they were started with: any image can be called "sentinel"
const isServer = (c) => !!mountAt(c, '/data') && !!mountAt(c, '/var/run/docker.sock');
const isCentral = (c) => !!mountAt(c, '/data') && (c.Config.Cmd || []).includes('control-plane/server.js');

function inspectContainer(name) {
  const r = docker(['container', 'inspect', name]);
  if (r.status !== 0 && !/no such container/i.test(r.stderr)) die(`Docker did not answer: ${(r.stderr || '').trim()}`);
  return r.status === 0 && r.stdout.trim() ? JSON.parse(r.stdout)[0] : null;
}

/** Removes the running server to make room for the new one, and returns the volume with its data. */
function takeOver(name, flags, defaultVolume, isOurs) {
  const before = name.replace(/^homeport(?=$|-central$)/, 'sentinel'); // the name before the rename
  const found = [...new Set([name, before])].map((n) => ({ n, container: inspectContainer(n) })).filter((x) => x.container);
  const foreign = found.find((x) => x.n === name && !isOurs(x.container));
  if (foreign) die(`A container called "${name}" exists that is not Homeport. Remove it, or pick another name with --name.`);
  const ours = found.filter((x) => isOurs(x.container));

  const volume = flags.volume || knownVolume(name, before, ours[0]?.container) || existingVolume(defaultVolume);
  for (const { n } of ours) {
    if (n !== name) console.log(`Replacing the container "${n}" (the name before Homeport). Its data stays in "${volume}".`);
    docker(['rm', '-f', n], { stdio: 'ignore' });
  }
  return volume;
}

/** The volume of the container that is running, or of the one `homeport down` removed. */
function knownVolume(name, before, container) {
  if (container) { const data = mountAt(container, '/data'); return data.Name || data.Source; }
  const saved = loadConfig();
  return [name, before].includes(saved.containerName) ? saved.volume : null;
}

function existingVolume(wanted) {
  const r = docker(['volume', 'ls', '-q']);
  if (r.status !== 0) die(`Docker did not list its volumes: ${(r.stderr || '').trim()}`);
  const volumes = r.stdout.split('\n');
  const before = wanted.replace('homeport', 'sentinel');
  return !volumes.includes(wanted) && volumes.includes(before) ? before : wanted;
}

function upArgs({ name, image, port, bind, volume, flags }) {
  const args = [
    'run', '-d', '--name', name, '--restart', 'unless-stopped',
    '-p', `${bind}:${port}:3000`,
    '-v', '/var/run/docker.sock:/var/run/docker.sock',
    '-v', `${volume}:/data`,
    '--add-host=host.docker.internal:host-gateway',
  ];
  if (flags['http-port']) args.push('-p', `${bind}:${Number(flags['http-port'])}:8080`);
  if (flags['public-url']) args.push('-e', `PUBLIC_URL=${flags['public-url']}`);
  const hosts = [flags['allowed-hosts'], ...(isLocal(bind) ? [] : ownAddresses())].filter(Boolean);
  if (hosts.length) args.push('-e', `ALLOWED_HOSTS=${hosts.join(',')}`);
  args.push(image);
  return args;
}

async function cmdUp(flags) {
  requireDocker();
  const port = Number(flags.port) || 3000;
  const name = flags.name || 'homeport';
  const image = flags.image || DEFAULT_IMAGE;
  const bind = flags.bind || loadConfig().bind || '127.0.0.1';
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name)) die('Invalid --name');
  if (flags.volume && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(flags.volume)) die('Invalid --volume');
  if (flags['http-port'] !== undefined && !(Number(flags['http-port']) >= 1 && Number(flags['http-port']) <= 65535)) die('Invalid --http-port');
  if (!/^[0-9a-fA-F:.]+$/.test(bind)) die('Invalid --bind: use an IP address such as 127.0.0.1');

  ensureImage(image, flags);
  const volume = takeOver(name, flags, VOLUME, isServer);
  const run = docker(upArgs({ name, image, port, bind, volume, flags }));
  if (run.status !== 0) die((run.stderr || run.stdout || 'docker run failed').trim());

  const url = `http://localhost:${port}`;
  saveConfig({ url, containerName: name, volume, bind });

  process.stdout.write(`Starting Homeport (${name}) on ${url}`);
  let up = false;
  for (let i = 0; i < 120 && !up; i++) {
    try { up = (await fetch(`${url}/health`)).ok; } catch {}
    if (!up) { process.stdout.write('.'); await sleep(500); }
  }
  if (!up) die(`\nIt did not become healthy in a minute. See: docker logs ${name}`);
  console.log(' ready!\n');
  console.log(`  Dashboard:  ${url}/homeport`);

  if (isLocal(bind)) console.log('  Only this machine can open it. For your network: homeport up --bind 0.0.0.0');
  else console.log(`  Your network: ${ownAddresses().map((a) => `http://${a}:${port}/homeport`).join('  ')}`);

  const first = await needsOwner(url);
  if (first && !flags['no-setup'] && process.stdin.isTTY) {
    console.log('');
    await cmdSetup([url], flags);
  } else if (first) {
    console.log('  Next:       homeport setup        (creates the owner account)');
  }
  console.log('\n  Next steps: homeport github client-id <id>, then homeport github login');
  console.log('              homeport domain cloudflare yourdomain.com   (a public address per app, with HTTPS)');
  console.log('              homeport deploy https://github.com/you/repo');
}

function cmdBuild(flags) {
  requireDocker();
  if (flags.where) { console.log(findContext() || '(no server source in this install)'); return; }
  buildImage(flags.image || DEFAULT_IMAGE);
  console.log('Done. Start it with: homeport up');
}

function cmdDown(flags) {
  const name = flags.name || loadConfig().containerName || 'homeport';
  const r = docker(['rm', '-f', name]);
  if (r.status !== 0) die(`Could not stop container "${name}": ${(r.stderr || '').trim()}`);
  console.log(`Stopped "${name}". Your data is kept in the "${loadConfig().volume || VOLUME}" volume: \`homeport up\` brings everything back.`);
}

async function cmdStatus(flags) {
  const cfg = loadConfig();
  const url = serverUrl(flags);
  let health = 'unreachable';
  try {
    const r = await fetch(`${url}/health`);
    health = r.ok ? 'healthy (200)' : `HTTP ${r.status}`;
  } catch {}
  console.log(`Server:    ${url} (${health})`);
  console.log(`Dashboard: ${url}/homeport`);
  console.log(`User:      ${getSession(cfg, url).username || '(not logged in)'}`);
}


const targetUrl = (pos, flags) => (pos[0] || flags.url || process.env.HOMEPORT_URL || loadConfig().url || DEFAULT_URL).replace(/\/+$/, '');
async function needsOwner(url) {
  try { return (await (await fetch(`${url}/auth/signup-status`)).json()).first_user === true; } catch { return false; }
}

function openBrowser(url) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['explorer', [url]] : ['xdg-open', [url]];
  cp.spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

async function cmdLogin(pos, flags) {
  const url = targetUrl(pos, flags);
  if (await needsOwner(url)) die('This server has no owner yet. Run `homeport setup` first.');
  const call = (endpoint, body, capture) => api('POST', endpoint, { body, flags: { ...flags, url }, auth: false, capture });
  const started = await call('/auth/cli/start', { device: os.hostname() });
  const page = `${url}/homeport/cli?code=${started.user_code}`;
  console.log(`\nOpen this page, check that it shows the same code, and press Allow:\n\n    ${page}\n\n    Code: ${started.user_code}\n`);
  if (!flags['no-browser'] && process.stdout.isTTY) openBrowser(page);
  console.log('Waiting for you...');
  const until = Date.now() + started.expires_in * 1000;
  while (Date.now() < until) {
    await sleep(started.interval * 1000);
    const capture = {};
    const r = await call('/auth/cli/poll', { device_code: started.device_code }, capture).catch((err) => { if (err.status === 429) return { state: 'pending' }; throw err; });
    if (r.state === 'denied') die('You refused the sign-in in the browser.');
    if (r.state === 'expired') break;
    if (r.state === 'allowed') {
      saveSession(url, { token: r.accessToken, refreshToken: capture.refreshToken || null, username: r.user.username });
      console.log(`Logged in as ${r.user.username} (${r.user.role}) at ${url}`);
      return;
    }
  }
  die('The code expired. Run `homeport login` again.');
}

/** The setup code, when the server runs in Docker on this machine. */
function localSetupCode() {
  const name = loadConfig().containerName;
  if (!name) return null;
  const r = docker(['exec', name, 'cat', '/data/data/setup-code']);
  return r.status === 0 ? r.stdout.trim() : null;
}

async function createAccount(url, flags, extra) {
  const username = flags.username || await ask('Username: ');
  const email = flags.email || await ask('Email: ');
  const password = flags.password || await ask('Password (8+ characters): ', true);
  if (!flags.password && await ask('Password again: ', true) !== password) die('The two passwords are not the same.');
  const capture = {};
  const res = await api('POST', '/auth/register', { body: { username, email, password, ...extra }, flags: { ...flags, url }, auth: false, capture });
  saveSession(url, { token: res.accessToken, refreshToken: capture.refreshToken || null, username: res.user.username });
  return res.user;
}

async function cmdSetup(pos, flags) {
  const url = targetUrl(pos, flags);
  if (!await needsOwner(url)) die('This server already has an owner (or cannot be reached). Sign in with `homeport login`.');
  console.log(`Create the owner account of ${url}`);
  const code = flags.code || localSetupCode() || await ask('Setup code (printed when the server starts, also in setup-code in its data folder): ');
  const user = await createAccount(url, flags, { setup_code: code });
  console.log(`\n${user.username} is the owner, and this terminal is signed in.\nTurn on phone codes in the dashboard: Settings, Phone codes.`);
}

async function cmdSignup(pos, flags) {
  if (!flags.invite) die('Joining needs an invite: homeport signup --invite <token>. For a new server use `homeport setup`.');
  const url = targetUrl(pos, flags);
  const user = await createAccount(url, flags, { invite: flags.invite });
  console.log(`Signed up as ${user.username} (${user.role}) at ${url}`);
}

function cmdRotateKey(flags) {
  requireDocker();
  const name = flags.name || loadConfig().containerName || 'homeport';
  const r = docker(['exec', name, 'node', 'scripts/rotate-api-key.js']);
  if (r.status !== 0) die((r.stderr || '').trim() || `Container "${name}" is not running`);
  if (docker(['restart', name]).status !== 0) die('The key was changed, but the server did not restart. Restart it yourself.');
  console.log('The server key was replaced and the server restarted. The old key no longer works.');
}

function parseRepoTarget(target, customName) {
  try {
    const u = new URL(target);
    if ((u.protocol === 'https:' || u.protocol === 'http:') && /^(?:www\.)?github\.com$/i.test(u.hostname)) {
      const segs = u.pathname.replace(/\/+$/, '').replace(/\.git$/i, '').split('/').filter(Boolean);
      if (segs.length >= 2) {
        const clean = `https://github.com/${segs[0]}/${segs[1]}`;
        return { isUrl: true, repoUrl: `${clean}.git`, repoName: customName || segs[1] };
      }
    }
  } catch {}
  return { isUrl: false, repoUrl: null, repoName: customName || target };
}

async function cmdApps(flags) {
  const apps = await api('GET', '/apps', { flags });
  if (!Array.isArray(apps) || apps.length === 0) {
    console.log('No apps yet. Run `homeport deploy https://github.com/owner/repo --public`');
    return;
  }
  console.log('NAME'.padEnd(22) + 'STATUS'.padEnd(18) + 'PORT'.padEnd(8) + 'REPO');
  for (const a of apps) {
    console.log(
      String(a.repo_name || '').padEnd(22)
      + String(a.status || 'inactive').padEnd(18)
      + String(a.host_port || '-').padEnd(8)
      + (a.repo_url || '-')
    );
  }
}

/** The variables of a .env file, as { NAME: value }. */
function parseEnv(text) {
  const vars = {};
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (!m) throw new Error(`Line ${i + 1} is not NAME=value`);
    const value = m[2].trim();
    const quoted = /^(['"])(.*?)\1\s*(?:#.*)?$/.exec(value);
    const opens = !quoted && /^(['"])(?!.*\1)/.exec(value);
    if (opens && lines.slice(i + 1).some((l) => l.trimEnd().endsWith(opens[1]))) throw new Error(`Line ${i + 1}: a value over several lines is not supported`);
    vars[m[1]] = quoted ? quoted[2] : m[2].replace(/\s+#.*$/, '').trim();
  });
  return vars;
}

/** Waits when a long file runs into the server's limit of requests per minute. */
async function setVariable(app, key, value, flags) {
  for (let tries = 0; ; tries += 1) {
    try { return await api('POST', `/apps/${encodeURIComponent(app)}/env`, { body: { key, value }, flags }); } catch (err) {
      if (err.status !== 429 || tries === 14) throw err;
      await sleep(5000);
    }
  }
}

function readEnvFile(file) {
  if (typeof file !== 'string') die('Usage: --env-file <path to a .env file>');
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { die(`Cannot read ${file}`); }
  try { return parseEnv(text); } catch (err) { return die(`${file}: ${err.message}`); }
}

async function cmdDeploy(pos, flags) {
  const target = pos[0];
  if (!target) die('Usage: homeport deploy <github-url|app-name> [--name app] [--branch main] [--port 3000] [--env-file .env] [--public]');
  const { isUrl, repoUrl, repoName } = parseRepoTarget(target, flags.name);
  const branch = flags.branch || 'main';
  const containerPort = Number(flags.port) || 3000;
  const env = flags['env-file'] ? readEnvFile(flags['env-file']) : null;

  let deploymentId = null;
  let exists = false;
  try {
    await api('GET', `/apps/${encodeURIComponent(repoName)}`, { flags });
    exists = true;
  } catch (e) {
    if (e.status !== 404) throw e;
  }

  if (!exists) {
    if (!isUrl) die(`App "${repoName}" not found. Pass a GitHub URL to import and deploy it.`);
    console.log(`Importing ${repoName} from ${repoUrl}...`);
    const created = await api('POST', '/apps/import', {
      body: { repo_name: repoName, repo_url: repoUrl, container_port: containerPort, health_path: flags.health || '/health', ...(flags.branch ? { branch: flags.branch } : {}), ...(env ? { env } : {}) },
      flags,
    });
    deploymentId = (created.app && created.app.deployment_id) || null;
    if (created.webhook && !created.webhook.registered && created.webhook.message) console.log(`Note: ${created.webhook.message}`);
    if (created.pending_approval) { console.log('Imported. The first production deploy is waiting for an owner to approve it (Dashboard, the app, Overview).'); return; }
    if (!deploymentId) {
      const trig = await api('POST', `/apps/${encodeURIComponent(repoName)}/deploy`, { body: { branch }, flags });
      deploymentId = trig.deployment_id;
    }
  } else {
    for (const [key, value] of Object.entries(env || {})) await setVariable(repoName, key, value, flags);
    console.log(`Triggering deploy for ${repoName} (branch: ${branch})...`);
    const trig = await api('POST', `/apps/${encodeURIComponent(repoName)}/deploy`, { body: { branch }, flags });
    if (trig.state === 'AWAITING_APPROVAL') { console.log(trig.message); return; }
    deploymentId = trig.deployment_id;
  }

  console.log(`Deployment: ${deploymentId}`);
  let seenLines = 0;
  let finalDep = null;
  const terminal = new Set(['SUCCESS', 'FAILED', 'FAILED_AT_CLONE', 'FAILED_AT_PREFLIGHT', 'FAILED_AT_BUILD', 'FAILED_AT_DEPLOY', 'FAILED_AT_VERIFY', 'FAILED_AT_SPAWN', 'FAILED_AT_CANARY', 'ROLLED_BACK', 'REJECTED', 'AWAITING_APPROVAL', 'CANCELLED']);

  if (!flags['no-wait'] && deploymentId) {
    for (let i = 0; i < 300; i++) {
      const logRes = await api('GET', `/deployments/${encodeURIComponent(deploymentId)}/logs`, { flags }).catch(() => null);
      if (logRes && Array.isArray(logRes.logs) && logRes.logs.length > seenLines) {
        for (const l of logRes.logs.slice(seenLines)) console.log(`  ${l}`);
        seenLines = logRes.logs.length;
      }
      try {
        finalDep = await api('GET', `/deployments/${encodeURIComponent(deploymentId)}`, { flags });
      } catch (e) {
        if (e.status === 429) { await sleep(5000); continue; }
        throw e;
      }
      if (terminal.has(finalDep.state)) break;
      await sleep(2500);
    }
    const sha = finalDep?.commit_hash ? ` (${finalDep.commit_hash.slice(0, 7)})` : '';
    console.log(`\nState: ${finalDep?.state || 'UNKNOWN'}${sha}`);
    if (finalDep?.failure_reason) console.log(`Reason: ${finalDep.failure_reason}`);
    if (finalDep?.state !== 'SUCCESS') process.exit(1);
  }

  const appCfg = await api('GET', `/apps/${encodeURIComponent(repoName)}`, { flags }).catch(() => null);
  const port = (appCfg?.previews?.[finalDep?.branch] || appCfg)?.host_port;
  if (port) console.log(`Local URL: http://localhost:${port}`);
  console.log(`Dashboard: ${serverUrl(flags)}/homeport/dashboard/apps/${encodeURIComponent(repoName)}`);

  if (flags.public) {
    console.log('Opening Cloudflare public tunnel...');
    const t = await api('POST', `/apps/${encodeURIComponent(repoName)}/tunnel`, {
      body: { enabled: true, mode: 'quick', hours: Number(flags.hours) || 24 },
      flags,
    });
    if (t.url) console.log(`Public URL: ${t.url}`);
  }
}

async function cmdTunnel(pos, flags) {
  const [repoName, action = 'status'] = pos;
  if (!repoName) die('Usage: homeport tunnel <app> [status|on|off] [--hours 24] [--token <eyJ...> --public-url https://...]');
  if (action === 'status') {
    const s = await api('GET', `/apps/${encodeURIComponent(repoName)}/tunnel`, { flags });
    console.log(JSON.stringify({ status: s.status, mode: s.mode, url: s.url, expires_at: s.expires_at, has_token: s.has_token }, null, 2));
    return;
  }
  if (action === 'off') {
    await api('POST', `/apps/${encodeURIComponent(repoName)}/tunnel`, { body: { enabled: false, clear_token: Boolean(flags.forget) }, flags });
    console.log(`Tunnel switched off for ${repoName}.`);
    return;
  }
  if (action === 'on') {
    const body = flags.token || flags.named
      ? { enabled: true, mode: 'named', ...(flags.token ? { token: flags.token } : {}), ...(flags['public-url'] ? { public_url: flags['public-url'] } : {}) }
      : { enabled: true, mode: 'quick', hours: Number(flags.hours) || 24 };
    const s = await api('POST', `/apps/${encodeURIComponent(repoName)}/tunnel`, { body, flags });
    console.log(`Tunnel ${s.status} (${s.mode})${s.url ? `: ${s.url}` : ''}`);
    return;
  }
  die(`Unknown tunnel action "${action}". Use status, on, or off.`);
}

async function cmdCentral(pos, flags) {
  const [action = 'up'] = pos;
  const name = flags.name || 'homeport-central';
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name)) die('Invalid --name');
  requireDocker();
  if (action === 'down') {
    const r = docker(['rm', '-f', name]);
    if (r.status !== 0) die(`Could not stop "${name}": ${(r.stderr || '').trim()}`);
    return console.log(`Stopped "${name}". Accounts are kept in the "${flags.volume || 'homeport-central-data'}" volume.`);
  }
  if (action !== 'up') die('Usage: homeport central up [--port 4100] [--bind 127.0.0.1] [--public-url https://..] [--no-signup]   |   homeport central down');
  const port = Number(flags.port) || 4100;
  const bind = flags.bind || '127.0.0.1';
  const image = flags.image || DEFAULT_IMAGE;
  if (flags.volume && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(flags.volume)) die('Invalid --volume');
  if (!/^[0-9a-fA-F:.]+$/.test(bind)) die('Invalid --bind: use an IP address such as 127.0.0.1');
  ensureImage(image, flags);
  const volume = takeOver(name, flags, 'homeport-central-data', isCentral);
  const args = ['run', '-d', '--name', name, '--restart', 'unless-stopped', '-p', `${bind}:${port}:4100`, '-v', `${volume}:/data`,
    '-e', 'CP_PORT=4100', '-e', 'CP_DATA=/data/control-plane'];
  if (flags['public-url']) args.push('-e', `CP_PUBLIC_URL=${flags['public-url']}`);
  if (flags['no-signup']) args.push('-e', 'CP_OPEN_SIGNUP=0');
  args.push(image, 'node', 'control-plane/server.js');
  const run = docker(args);
  if (run.status !== 0) die((run.stderr || run.stdout || 'docker run failed').trim());
  const url = `http://localhost:${port}`;
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { up = (await fetch(`${url}/health`)).ok; } catch {} if (!up) await sleep(500); }
  if (!up) die(`It did not become healthy. See: docker logs ${name}`);
  console.log(`Central account service is running on ${url}`);
  console.log('Put it behind HTTPS (a Cloudflare tunnel or a reverse proxy), then on each Homeport server run:');
  console.log(`  homeport link --central https://your-account-address`);
}

function cmdDesktop(flags) {
  const dir = ['desktop', path.join('..', 'desktop')].map((d) => path.join(__dirname, '..', d)).concat(path.join(__dirname, '..', '..', 'desktop'))
    .find((d) => fs.existsSync(path.join(d, 'main.js')));
  if (!dir) die('This install has no desktop app folder.');
  if (flags.where) return console.log(dir);
  console.log(`The desktop app is in ${dir}\nStart it with:\n  cd "${dir}" && npm install && npm start`);
  return undefined;
}

async function cmdLink(pos, flags) {
  const [action = 'link'] = pos;
  if (action === 'status') {
    const s = await api('GET', '/central/status', { flags });
    console.log(s.linked ? `Linked as "${s.name}" (${s.url || 'no public address'}), ${s.connected_accounts} connected account(s)` : `Not linked${s.pending ? ' (a link code is waiting for approval)' : ''}.`);
    if (s.central_url) console.log(`Central service: ${s.central_url}`);
    return;
  }
  if (action === 'unlink') {
    await api('DELETE', '/central', { flags });
    return console.log('Unlinked. Local logins are unchanged.');
  }
  const f = await api('POST', '/central/link/start', { body: { central: flags.central, name: flags.name, url: flags['public-url'] }, flags });
  console.log(`\nOpen ${f.verification_url}\nand confirm the code:\n\n    ${f.user_code}\n\nWaiting for approval...`);
  const until = Date.now() + f.expires_in * 1000;
  while (Date.now() < until) {
    await sleep((f.interval + 0.3) * 1000);
    const r = await api('POST', '/central/link/poll', { flags });
    if (r.state === 'linked') return console.log('Linked. People can now use "Sign in with your Homeport account" (connect it under Admin, Central account).');
    if (r.state === 'expired') break;
  }
  die('The code expired. Run `homeport link` again.');
}

async function cmdGithub(pos, flags) {
  const [action = 'status', a] = pos;
  if (action === 'status') {
    const s = await api('GET', '/github/status', { flags });
    console.log(`GitHub sign-in set up: ${s.device_flow ? 'yes (device code)' : s.web_flow ? 'yes (redirect)' : 'no  (an owner runs: homeport github client-id <id>)'}`);
    console.log(`You are connected:     ${s.connected ? `yes (${s.username})` : s.needs_reconnect ? `NO: GitHub rejected the saved token for ${s.username}. Run: homeport github login` : 'no  (run: homeport github login)'}`);
    console.log(`GitHub can reach us:   ${s.webhook_ready ? `yes (${s.public_url})` : 'no  (connect a domain: homeport domain cloudflare <domain>)'}`);
    return;
  }
  if (action === 'client-id') {
    if (!a) die('Usage: homeport github client-id <GitHub OAuth app Client ID>   (enable "Device Flow" on that app)');
    await api('PUT', '/settings/github', { body: { client_id: a }, flags });
    console.log('Saved. Everyone can now run: homeport github login');
    return;
  }
  if (action === 'login') {
    const f = await api('POST', '/github/device/start', { flags });
    console.log(`\nOpen ${f.verification_uri} and enter the code:\n\n    ${f.user_code}\n`);
    console.log('Waiting for you to approve it...');
    let wait = f.interval;
    const until = Date.now() + f.expires_in * 1000;
    while (Date.now() < until) {
      await sleep((wait + 0.3) * 1000);
      const r = await api('POST', '/github/device/poll', { body: { session: f.session }, flags });
      if (r.status === 'connected') return console.log(`Connected to GitHub as ${r.username}.`);
      if (r.status === 'denied') die('You declined the request on GitHub.');
      if (r.status === 'expired') die('The code expired. Run `homeport github login` again.');
      wait = r.interval || wait;
    }
    die('The code expired. Run `homeport github login` again.');
  }
  if (action === 'webhook') {
    if (!a) die('Usage: homeport github webhook <app>');
    const r = await api('POST', `/apps/${encodeURIComponent(a)}/webhook`, { flags }).catch((e) => { throw new Error(e.message); });
    return console.log(`Webhook registered: ${r.url}`);
  }
  die(`Unknown github action "${action}". Use status, login, client-id or webhook.`);
}

async function cmdDomain(pos, flags) {
  const [action = 'status', a, b] = pos;
  const show = (s) => {
    console.log(`Base domain: ${s.base_domain || '(not set)'}   Routing: ${s.routing}`);
    const c = s.cloudflare || {};
    if (c.connected) {
      console.log(`Cloudflare:  connected (zone ${c.zone}, tunnel ${c.node_tunnel ? c.node_tunnel.status : '?'})`);
      if (c.dashboard_url) console.log(`Dashboard:   ${c.dashboard_url}`);
      if (c.last_sync_error) console.log(`Last route update failed: ${c.last_sync_error}`);
    }
    if (s.example) console.log(`Each app gets an address like ${s.example}`);
  };
  if (action === 'status') return show(await api('GET', '/settings/domain', { flags }));
  if (action === 'set') {
    if (!a) die('Usage: homeport domain set <domain>');
    return show(await api('PUT', '/settings/domain', { body: { base_domain: a }, flags }));
  }
  if (action === 'cloudflare') {
    if (!a) die('Usage: homeport domain cloudflare <domain> [--token <cloudflare api token>]   (or CLOUDFLARE_API_TOKEN)');
    const token = flags.token || process.env.CLOUDFLARE_API_TOKEN || await ask('Cloudflare API token (Tunnel: Edit, DNS: Edit): ', true);
    console.log('Connecting to Cloudflare...');
    return show(await api('POST', '/settings/cloudflare', { body: { api_token: token, base_domain: a }, flags }));
  }
  if (action === 'disconnect') {
    return show(await api('DELETE', `/settings/cloudflare${flags.cleanup ? '?cleanup=1' : ''}`, { flags }));
  }
  if (action === 'add') {
    if (!a || !b) die('Usage: homeport domain add <app> <domain>');
    const d = await api('POST', `/apps/${encodeURIComponent(a)}/domains`, { body: { domain: b }, flags });
    if (d.verified) return console.log(`${d.domain} added and routed.`);
    console.log(`${d.domain} added. Prove it is yours by publishing this DNS record, then run: homeport domain verify ${a} ${d.domain}`);
    console.log(`  ${d.challenge.type}  ${d.challenge.name}  ${d.challenge.value}`);
    if (d.points_to) console.log(`  and point the domain at it:  ${d.points_to.type}  ${d.domain}  ${d.points_to.value}`);
    return;
  }
  if (action === 'verify') {
    if (!a || !b) die('Usage: homeport domain verify <app> <domain>');
    const d = await api('POST', `/apps/${encodeURIComponent(a)}/domains/${encodeURIComponent(b)}/verify`, { flags });
    return console.log(`${d.domain} is verified and routed.`);
  }
  die(`Unknown domain action "${action}". Use status, set, cloudflare, disconnect, add or verify.`);
}

async function cmdLogs(pos, flags) {
  const repoName = pos[0];
  if (!repoName) die('Usage: homeport logs <app> [--tail 100] [-f]');
  const tail = Number(flags.tail) || 100;
  const r = await api('GET', `/apps/${encodeURIComponent(repoName)}/logs?tail=${tail}`, { flags });
  for (const line of r.logs || []) console.log(line);
  if (!flags.follow) return;

  const url = serverUrl(flags);
  const streamHeaders = () => {
    const h = {};
    const key = process.env.HOMEPORT_API_KEY || flags['api-key'];
    if (key) h['x-api-key'] = key;
    else {
      const sess = getSession(loadConfig(), url);
      if (sess.token) h.Authorization = `Bearer ${sess.token}`;
    }
    return h;
  };

  let res = await fetch(`${url}/apps/${encodeURIComponent(repoName)}/logs/stream?tail=0`, { headers: streamHeaders() });
  if (res.status === 401 && await renewSession(flags)) {
    res = await fetch(`${url}/apps/${encodeURIComponent(repoName)}/logs/stream?tail=0`, { headers: streamHeaders() });
  }
  if (!res.ok || !res.body) die(`Log stream failed (HTTP ${res.status})`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const events = buf.split('\n\n');
    buf = events.pop();
    for (const ev of events) {
      const m = /^data:\s*(.+)$/m.exec(ev);
      if (!m) continue;
      try {
        const parsed = JSON.parse(m[1]);
        if (typeof parsed.line === 'string') console.log(parsed.line);
      } catch {}
    }
  }
}

async function cmdEnv(pos, flags) {
  const [repoName, action = 'list', arg] = pos;
  if (!repoName) die('Usage: homeport env <app> [list | set KEY=VALUE | del KEY]');
  if (action === 'list') {
    const list = await api('GET', `/apps/${encodeURIComponent(repoName)}/env`, { flags });
    if (!list.length) { console.log('No environment variables set.'); return; }
    for (const v of list) console.log(`${v.key}=${v.value || '••••••••'}`);
  } else if (action === 'set') {
    const eq = (arg || '').indexOf('=');
    if (eq <= 0) die('Usage: homeport env <app> set KEY=VALUE');
    await api('POST', `/apps/${encodeURIComponent(repoName)}/env`, { body: { key: arg.slice(0, eq), value: arg.slice(eq + 1) }, flags });
    console.log(`Saved ${arg.slice(0, eq)} on ${repoName}.`);
  } else if (action === 'del' || action === 'delete') {
    if (!arg) die('Usage: homeport env <app> del KEY');
    await api('DELETE', `/apps/${encodeURIComponent(repoName)}/env/${encodeURIComponent(arg)}`, { flags });
    console.log(`Deleted ${arg} from ${repoName}.`);
  } else {
    die(`Unknown env action "${action}". Use list, set, or del.`);
  }
}

async function cmdAutopsies(pos, flags) {
  const repoName = pos[0];
  if (!repoName) die('Usage: homeport autopsies <app>');
  const list = await api('GET', `/apps/${encodeURIComponent(repoName)}/autopsies`, { flags });
  if (!list.length) { console.log('No crash autopsies recorded.'); return; }
  for (const a of list) {
    console.log(`${a.id}  ${a.reason} (exit=${a.exit_code ?? '-'}${a.oom_killed ? ' OOM' : ''})  rollback=${a.rollback_status}  ${a.detected_at}`);
    for (const s of a.suggestions || []) console.log(`  -> [likely] ${s.title}: ${s.explanation}`);
  }
}

async function cmdRollback(pos, flags) {
  const [repoName, depId] = pos;
  if (!repoName) die('Usage: homeport rollback <app> [deploymentId]');
  const endpoint = depId
    ? `/apps/${encodeURIComponent(repoName)}/deployments/${encodeURIComponent(depId)}/rollback`
    : `/apps/${encodeURIComponent(repoName)}/rollback`;
  const r = await api('POST', endpoint, { flags });
  console.log(`Rollback initiated (${r.deployment_id})${r.target_deployment ? ` -> ${r.target_deployment}` : ''}`);
}

function showHelp() {
  console.log(`homeport — Self-hosted mini-cloud CLI

Usage:
  homeport up [--port 3000] [--bind 127.0.0.1] [--volume name] [--public-url https://..] [--http-port 80] [--no-setup]
                                                       Start Homeport in Docker (builds the image the first time)
  homeport link [--central https://..] [--name n] [--url https://..]   Link this server to your Homeport account (status: homeport link status)
  homeport central up|down [--port 4100] [--public-url https://..] [--no-signup]   Run the central account service (same image)
  homeport desktop [--where]                           Where the desktop app is and how to start it
  homeport unlink                                      Remove that link
  homeport build [--rebuild]                           Build the Docker image from the source in this package
  homeport down                                        Stop Homeport (your data is kept)
  homeport status                                      Show server health and login status

  homeport setup  [url] [--code <setup code>]          Create the owner account of a new server
  homeport login  [url] [--no-browser]                 Sign in through the browser
  homeport signup [url] --invite <token>               Join a server you were invited to
  homeport rotate-key                                  Replace the server's API key

  homeport apps                                        List your apps
  homeport deploy <github-url|app> [--branch main] [--port 3000] [--env-file .env] [--public]
  homeport logs <app> [--tail 100] [-f]                Show or stream redacted runtime logs
  homeport tunnel <app> [status|on|off] [--token <eyJ...> --public-url https://...]
  homeport github [login | client-id <id> | webhook <app>]   Connect your GitHub account (device code) and webhooks
  homeport domain [set <domain> | cloudflare <domain> | disconnect | add <app> <domain> | verify <app> <domain>]
                                                       Base domain, Cloudflare tunnel and per-app domains
  homeport env <app> [list | set KEY=VAL | del KEY]    Manage encrypted env vars
  homeport autopsies <app>                             List crash autopsies + Failure Playbooks
  homeport rollback <app> [deploymentId]               Roll back to previous or specific version
`);
}

async function main() {
  const { pos, flags } = parseArgs(process.argv.slice(2));
  const cmd = pos[0];
  const rest = pos.slice(1);
  if (cmd === 'version' || flags.version) { console.log(VERSION); return; }
  if (!cmd || cmd === 'help' || flags.help) { showHelp(); return; }

  switch (cmd) {
    case 'up': return await cmdUp(flags);
    case 'down': return cmdDown(flags);
    case 'build': return cmdBuild(flags);
    case 'status': return await cmdStatus(flags);
    case 'login': return await cmdLogin(rest, flags);
    case 'setup': return await cmdSetup(rest, flags);
    case 'rotate-key': return cmdRotateKey(flags);
    case 'signup': return await cmdSignup(rest, flags);
    case 'apps': return await cmdApps(flags);
    case 'deploy': return await cmdDeploy(rest, flags);
    case 'tunnel': return await cmdTunnel(rest, flags);
    case 'domain': return await cmdDomain(rest, flags);
    case 'github': return await cmdGithub(rest, flags);
    case 'central': return await cmdCentral(rest, flags);
    case 'desktop': return cmdDesktop(flags);
    case 'link': return await cmdLink(['link', ...rest], flags);
    case 'unlink': return await cmdLink(['unlink'], flags);
    case 'logs': return await cmdLogs(rest, flags);
    case 'env': return await cmdEnv(rest, flags);
    case 'autopsies': return await cmdAutopsies(rest, flags);
    case 'rollback': return await cmdRollback(rest, flags);
    default: die(`Unknown command "${cmd}". Run \`homeport --help\`.`);
  }
}

if (require.main === module) {
  main().catch((err) => die(err.message));
}

module.exports = { parseArgs, parseRepoTarget, parseEnv };
