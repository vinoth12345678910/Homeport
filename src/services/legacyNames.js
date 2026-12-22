// The product was called Sentinel. What installs from then have on disk, in DNS and in their settings keeps working:
// the old name is read here and nowhere else. (Identifiers nobody sees, like the Docker label, simply kept their old value.)
const fs = require('fs');
const path = require('path');

const SELF_NAMES = ['homeport', 'sentinel'];

/** SENTINEL_X in the environment or .env counts as HOMEPORT_X. */
function adoptEnv(env = process.env) {
  for (const [key, value] of Object.entries(env)) {
    const now = key.replace(/^SENTINEL_/, 'HOMEPORT_');
    if (now !== key && !env[now]) env[now] = value;
  }
}

/** The server key saved under its old name. Returns true when something changed. */
function adoptSecrets(store) {
  if (!store.SENTINEL_API_KEY) return false;
  if (!store.HOMEPORT_API_KEY) store.HOMEPORT_API_KEY = store.SENTINEL_API_KEY;
  delete store.SENTINEL_API_KEY;
  return true;
}

/** An existing database keeps its file name, so backups and cron jobs still find it. An empty file is not a database: an old
 *  backup job makes one when it looks for the old name. */
function databaseFile(dir) {
  const filled = (file) => { try { return fs.statSync(file).size > 0; } catch { return false; } };
  const [now, old] = [path.join(dir, 'homeport.db'), path.join(dir, 'sentinel.db')];
  return !filled(now) && filled(old) ? old : now;
}

/** Where the dashboard answers. The old name is only for installs from before the rename: they kept their database file. */
function dashboardHosts(base) {
  const upgraded = path.basename(databaseFile(require('../config').DATA_PATH)) === 'sentinel.db';
  return (upgraded ? SELF_NAMES : ['homeport']).map((name) => `${name}.${base}`);
}

function adoptLogs(reposDir) {
  for (const app of fs.readdirSync(reposDir)) {
    const logs = path.join(reposDir, app, 'logs');
    const [old, now] = [path.join(logs, 'sentinel.log'), path.join(logs, 'homeport.log')];
    if (fs.existsSync(old) && !fs.existsSync(now)) fs.renameSync(old, now);
  }
}

module.exports = { SELF_NAMES, dashboardHosts, adoptEnv, adoptSecrets, databaseFile, adoptLogs };
