
const { getDb } = require('../db');
const settings = require('./settingsService');
const token = require('./centralToken');

class CentralError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const K = { url: 'central_url', id: 'central_instance_id', secret: 'central_secret', key: 'central_public_key', self: 'central_self_url', name: 'central_name', pending: 'central_pending' };

function configuredCentral() { return (process.env.SENTINEL_CENTRAL_URL || settings.get(K.url) || '').replace(/\/+$/, ''); }
function isLinked() { return !!(settings.get(K.id) && settings.get(K.key)); }

function cleanUrl(raw) {
  const s = String(raw || '').trim().replace(/\/+$/, '');
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (u.username || u.password || u.pathname !== '/' && u.pathname !== '' || u.search || u.hash) return null;
    return `${u.protocol}//${u.host}`;
  } catch {
    return null;
  }
}

function selfUrl() {
  const saved = settings.get(K.self);
  if (saved) return saved;
  try { return require('./domainService').publicUrl() || ''; } catch { return ''; }
}

function status() {
  const linked = isLinked();
  let accounts = 0;
  try { accounts = getDb().prepare('SELECT COUNT(*) AS n FROM central_users').get().n; } catch {}
  return {
    central_url: configuredCentral() || null,
    linked,
    name: linked ? settings.get(K.name) : null,
    instance_id: linked ? settings.get(K.id) : null,
    url: linked ? selfUrl() || null : null,
    connected_accounts: accounts,
    pending: !linked && !!settings.getJson(K.pending),
  };
}


async function call(method, base, path, { body, auth } = {}) {
  let res;
  try {
    res = await fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${auth}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
  } catch (err) { throw new CentralError('CENTRAL', `Cannot reach the central account service at ${base}: ${err.message}`); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new CentralError(res.status === 404 || res.status === 410 ? 'INVALID' : 'CENTRAL', data.message || `Central account service answered ${res.status}`);
  return data;
}


async function startLink({ central, name, url } = {}) {
  if (isLinked()) throw new CentralError('ALREADY_LINKED', 'This server is already linked. Unlink it first.');
  const base = cleanUrl(central) || configuredCentral();
  if (!base) throw new CentralError('NO_CENTRAL', 'No central account service address: pass --central https://... or set SENTINEL_CENTRAL_URL');
  const self = cleanUrl(url) || selfUrl();
  if (!self) throw new CentralError('INVALID', 'This server has no public address yet. Give it one (--url https://...), or connect a domain first.');
  const label = String(name || require('os').hostname()).slice(0, 60);
  const r = await call('POST', base, '/api/link/start', { body: { name: label, url: self } });
  settings.setJson(K.pending, { central: base, device_code: r.device_code, name: label, url: self, expires_at: Date.now() + r.expires_in * 1000 });
  return { user_code: r.user_code, verification_url: r.verification_url, expires_in: r.expires_in, interval: r.interval };
}

async function pollLink() {
  if (isLinked()) return { state: 'linked' };
  const p = settings.getJson(K.pending);
  if (!p || p.expires_at < Date.now()) { settings.del(K.pending); return { state: 'expired' }; }
  const r = await call('POST', p.central, '/api/link/poll', { body: { device_code: p.device_code } });
  if (r.state !== 'approved') return { state: r.state === 'expired' ? 'expired' : 'pending' };
  settings.set(K.url, p.central);
  settings.set(K.id, r.instance_id);
  settings.setSecret(K.secret, r.instance_secret);
  settings.set(K.key, r.public_key);
  settings.set(K.self, p.url);
  settings.set(K.name, p.name);
  settings.del(K.pending);
  startHeartbeat();
  heartbeat().catch(() => {});
  return { state: 'linked' };
}

async function unlink() {
  if (!isLinked()) { settings.del(K.pending); return; }
  const base = settings.get(K.url);
  try { await call('DELETE', base, '/api/instances/self', { auth: `${settings.get(K.id)}.${settings.getSecret(K.secret)}` }); } catch {}
  stopHeartbeat();
  getDb().prepare('DELETE FROM central_users').run();
  for (const k of Object.values(K)) settings.del(k);
}


const states = new Map();
const STATE_TTL = 10 * 60 * 1000;

function sweep(now) { for (const [k, v] of states) if (v.exp < now) states.delete(k); }

function authorizeUrl(state) {
  const base = settings.get(K.url);
  const q = new URLSearchParams({ instance: settings.get(K.id), state, redirect: `${selfUrl()}/central/callback` });
  return `${base}/sso/authorize?${q}`;
}

function beginLogin() {
  if (!isLinked()) throw new CentralError('NOT_LINKED', 'This server is not linked to a central account');
  sweep(Date.now());
  const state = token.randomId(24);
  states.set(state, { intent: 'login', exp: Date.now() + STATE_TTL });
  return { state, url: authorizeUrl(state) };
}

function beginConnect(userId) {
  if (!isLinked()) throw new CentralError('NOT_LINKED', 'This server is not linked to a central account');
  sweep(Date.now());
  const state = token.randomId(24);
  states.set(state, { intent: 'link', userId, at: Math.floor(Date.now() / 1000), exp: Date.now() + STATE_TTL });
  return { state, url: authorizeUrl(state) };
}

function finishCallback({ token: loginToken, linkToken, state, cookieState }) {
  if (!isLinked()) throw new CentralError('NOT_LINKED', 'This server is not linked to a central account');
  const entry = states.get(state);
  if (!entry || entry.exp < Date.now()) throw new CentralError('STATE', 'This sign-in attempt expired. Start again.');
  if (cookieState !== state) throw new CentralError('STATE', 'This sign-in was started in another browser. Start again.');
  states.delete(state);
  const t = entry.intent === 'link' ? linkToken : loginToken;
  const r = token.check(t, { publicKey: settings.get(K.key), audience: settings.get(K.id), purpose: entry.intent, state });
  if (!r.ok) throw new CentralError('STATE', `The sign-in token was refused (${r.reason})`);
  const db = getDb();
  const accountId = String(r.payload.sub);
  if (entry.intent === 'link') {
    const user = db.prepare('SELECT id, sessions_from FROM users WHERE id = ?').get(entry.userId);
    if (!user) throw new CentralError('INVALID', 'The local user no longer exists');
    // Started by a session that a password change has ended since
    if (entry.at < user.sessions_from) throw new CentralError('STATE', 'Your password was changed after this was started. Start again.');
    const taken = db.prepare('SELECT user_id FROM central_users WHERE central_user_id = ?').get(accountId);
    if (taken && taken.user_id !== user.id) throw new CentralError('INVALID', 'That central account is already connected to another user of this server');
    db.prepare('DELETE FROM central_users WHERE user_id = ?').run(user.id);
    db.prepare('INSERT OR REPLACE INTO central_users (central_user_id, user_id, email) VALUES (?, ?, ?)').run(accountId, user.id, String(r.payload.email || ''));
    return { intent: 'link', userId: user.id };
  }
  const row = db.prepare('SELECT u.id, u.username, u.role FROM central_users c JOIN users u ON u.id = c.user_id WHERE c.central_user_id = ?').get(accountId);
  if (!row) throw new CentralError('INVALID', 'This central account is not connected to a user of this server. Sign in with your local password, then connect it under Account.');
  if (require('./twoFactorService').isEnabled(row.id)) throw new CentralError('INVALID', 'This account uses phone codes. Sign in with your username, password and code.');
  return { intent: 'login', user: row };
}

function connectedAccount(userId) {
  try { return getDb().prepare('SELECT central_user_id, email FROM central_users WHERE user_id = ?').get(userId) || null; } catch { return null; }
}

function disconnectAccount(userId) {
  getDb().prepare('DELETE FROM central_users WHERE user_id = ?').run(userId);
}


async function heartbeat() {
  if (!isLinked()) return null;
  let apps = 0;
  try { apps = require('./appConfigService').getAllAppConfigs().length; } catch {}
  let version = '';
  try { version = require('../../package.json').version; } catch {}
  return call('POST', settings.get(K.url), '/api/instances/heartbeat', {
    auth: `${settings.get(K.id)}.${settings.getSecret(K.secret)}`,
    body: { version, apps, url: selfUrl() },
  });
}

let timer = null;
function startHeartbeat(everyMs = 5 * 60 * 1000) {
  if (timer || !isLinked()) return;
  timer = setInterval(() => heartbeat().catch(() => {}), everyMs);
  timer.unref();
}
function stopHeartbeat() { if (timer) { clearInterval(timer); timer = null; } }

module.exports = {
  CentralError, status, isLinked, startLink, pollLink, unlink, beginLogin, beginConnect, finishCallback,
  connectedAccount, disconnectAccount, heartbeat, startHeartbeat, stopHeartbeat, cleanUrl,
};
