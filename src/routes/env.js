const express = require('express');
const path = require('path');
const fs = require('fs');
const authMiddleware = require('../middleware/authMiddleware');
const { getDb } = require('../db');
const { encrypt, decrypt } = require('../services/encryption');
const appConfigService = require('../services/appConfigService');
const logger = require('../services/loggerService');
const config = require('../config');
const { apiRateLimiter } = require('../middleware/rateLimiter');
const { validateRepoName } = require('../middleware/validateInput');

const router = express.Router();
const SCOPES = ['production', 'preview', 'all'];

// Reach check (the permission itself is decided by enforcePolicy): owner role, creator, or a grant.
function requireAppOwnership(repoName, userId) {
  return require('../services/accessService').hasAppAccessById(userId, repoName);
}

router.post('/apps/:repoName/env', authMiddleware, apiRateLimiter, (req, res) => {
  try {
    const { repoName } = req.params;
    if (!validateRepoName(repoName)) return res.status(400).json({ message: 'Invalid repo name' });
    if (!requireAppOwnership(repoName, req.user.id)) return res.status(404).json({ message: 'App not found' });

    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const { key, value } = body;
    if (typeof key !== 'string' || typeof value !== 'string') return res.status(400).json({ message: 'key and value must be strings' });
    if (value.length > 10000) return res.status(400).json({ message: 'value exceeds 10000 characters' });
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      return res.status(400).json({ message: 'Invalid env var name' });
    }

    // Where this variable is used. Solo: everywhere. Team: owners' variables are production-only by default, and a
    // developer's variables can only reach previews (production secrets are the owners' business).
    const team = require('../services/teamService');
    const isOwnerLike = require('../services/accessService').can(req.user, 'app.deploy.production', repoName);
    const defaultScope = team.getMode() === 'team' ? (isOwnerLike ? 'production' : 'preview') : 'all';
    const scope = body.scope === undefined ? defaultScope : body.scope;
    if (!SCOPES.includes(scope)) return res.status(400).json({ message: `scope must be one of: ${SCOPES.join(', ')}` });
    if (team.getMode() === 'team' && scope !== 'preview' && !isOwnerLike) {
      return res.status(403).json({ message: 'Only an owner can set production variables. Use scope "preview" for your own previews.' });
    }

    const db = getDb();
    const existing = db.prepare('SELECT scope FROM app_env_vars WHERE repo_name = ? AND key = ?').get(repoName, key);
    if (existing && existing.scope !== 'preview' && team.getMode() === 'team' && !isOwnerLike) {
      return res.status(403).json({ message: 'Only an owner can modify a production variable' });
    }
    const encrypted = encrypt(value);
    db.prepare(`
      INSERT INTO app_env_vars (repo_name, key, value_encrypted, scope) VALUES (?, ?, ?, ?)
      ON CONFLICT(repo_name, key) DO UPDATE SET value_encrypted = ?, scope = ?, updated_at = datetime('now')
    `).run(repoName, key, encrypted, scope, encrypted, scope);

    logger.log(repoName, 'INFO', '-', `Env var ${key} set (${scope})`);
    res.json({ message: 'Env var set', key, scope });
  } catch (err) {
    console.error('Set env var error:', err);
    res.status(500).json({ message: 'Failed to save env var' });
  }
});

router.get('/apps/:repoName/env', authMiddleware, apiRateLimiter, (req, res) => {
  try {
    const { repoName } = req.params;
    if (!validateRepoName(repoName)) return res.status(400).json({ message: 'Invalid repo name' });
    if (!requireAppOwnership(repoName, req.user.id)) return res.status(404).json({ message: 'App not found' });

    const db = getDb();
    const rows = db.prepare('SELECT key, value_encrypted, scope, created_at, updated_at FROM app_env_vars WHERE repo_name = ?').all(repoName);

    const vars = rows.map(r => ({
      key: r.key,
      scope: r.scope || 'all',
      value: '••••••••',
      created_at: r.created_at,
      updated_at: r.updated_at,
    }));

    res.json(vars);
  } catch (err) {
    console.error('List env vars error:', err);
    res.status(500).json({ message: 'Failed to list env vars' });
  }
});

router.delete('/apps/:repoName/env/:key', authMiddleware, apiRateLimiter, (req, res) => {
  try {
    const { repoName, key } = req.params;
    if (!validateRepoName(repoName)) return res.status(400).json({ message: 'Invalid repo name' });
    if (!requireAppOwnership(repoName, req.user.id)) return res.status(404).json({ message: 'App not found' });

    const db = getDb();
    const existing = db.prepare('SELECT scope FROM app_env_vars WHERE repo_name = ? AND key = ?').get(repoName, key);
    if (existing && existing.scope !== 'preview') {
      const team = require('../services/teamService');
      const isOwnerLike = require('../services/accessService').can(req.user, 'app.deploy.production', repoName);
      if (team.getMode() === 'team' && !isOwnerLike) {
        return res.status(403).json({ message: 'Only an owner can delete a production variable' });
      }
    }
    db.prepare('DELETE FROM app_env_vars WHERE repo_name = ? AND key = ?').run(repoName, key);
    logger.log(repoName, 'INFO', '-', `Env var ${key} deleted`);
    res.json({ message: 'Env var deleted' });
  } catch (err) {
    console.error('Delete env var error:', err);
    res.status(500).json({ message: 'Failed to delete env var' });
  }
});

// Which variables each kind of deploy gets. Production secrets never reach previews, and a fork's build gets only
// variables explicitly scoped "preview": code from a fork must never see anything shared with production.
const ENV_KINDS = {
  production: { file: '.env.deployment', scopes: ['production', 'all'] },
  preview: { file: '.env.preview', scopes: ['preview', 'all'] },
  fork: { file: '.env.fork', scopes: ['preview'] },
};

/** Write one env file per kind (mode 600). A kind with no variables has its file removed so nothing stale stays. */
function writeEnvFiles(repoName) {
  const rows = getDb().prepare('SELECT key, value_encrypted, scope FROM app_env_vars WHERE repo_name = ?').all(repoName);
  const envDir = path.join(config.REPOS_BASE_PATH, repoName);
  fs.mkdirSync(envDir, { recursive: true });
  const written = {};
  for (const [kind, { file, scopes }] of Object.entries(ENV_KINDS)) {
    const target = path.join(envDir, file);
    const mine = rows.filter((r) => scopes.includes(r.scope || 'all'));
    if (mine.length === 0) { fs.rmSync(target, { force: true }); written[kind] = null; continue; }
    const lines = mine.map((r) => {
      try {
        const value = decrypt(r.value_encrypted);
        return `${r.key}=${String(value).replace(/[\r\n]+/g, ' ')}`;
      } catch {
        return `# ${r.key}=<decryption error>`;
      }
    });
    fs.writeFileSync(target, lines.join('\n') + '\n', { mode: 0o600 });
    fs.chmodSync(target, 0o600);
    written[kind] = target;
  }
  return written;
}

/** The production env file (what the older callers expect). Also refreshes the preview and fork files. */
function writeEnvFile(repoName) {
  return writeEnvFiles(repoName).production;
}

router.get('/apps/:repoName/env/export', authMiddleware, apiRateLimiter, (req, res) => {
  try {
    const { repoName } = req.params;
    if (!validateRepoName(repoName)) return res.status(400).json({ message: 'Invalid repo name' });
    if (!requireAppOwnership(repoName, req.user.id)) return res.status(404).json({ message: 'App not found' });
    const envFile = writeEnvFile(repoName);
    if (!envFile) return res.json({ message: 'No env vars', env_file: null });
    res.json({ message: 'Env file written', env_file: path.basename(envFile) });
  } catch (err) {
    console.error('Export env error:', err);
    res.status(500).json({ message: 'Failed to export env vars' });
  }
});

/** Stop the app's health monitor (scripts/start-monitors.sh starts one per app and writes its process id). */
function stopMonitor(repoName) {
  try {
    const pid = Number(fs.readFileSync(path.join(config.REPOS_BASE_PATH, repoName, '.monitor.pid'), 'utf8').trim());
    if (!Number.isInteger(pid) || pid < 2) return;
    // The number may have been reused by another program since: check that it still is this app's monitor
    const cmd = require('child_process').execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8', timeout: 3000 });
    if (cmd.includes('monitor.sh') && cmd.split(/\s+/).includes(repoName)) process.kill(pid, 'SIGTERM');
  } catch { /* no monitor, or already gone */ }
}

router.delete('/apps/:repoName', authMiddleware, apiRateLimiter, async (req, res) => {
  try {
    const { repoName } = req.params;
    if (!validateRepoName(repoName)) return res.status(400).json({ message: 'Invalid repo name' });
    if (!requireAppOwnership(repoName, req.user.id)) return res.status(404).json({ message: 'App not found' });

    // Read its domains before the config goes, and stop its public tunnel while its folder still exists
    const appConfig = appConfigService.getAppConfig(repoName);
    await require('../services/tunnelService').stop(repoName, { user: req.user, reason: 'App deleted' })
      .catch((err) => console.warn(`[tunnel] ${repoName}: could not stop the deleted app's tunnel: ${err.message}`));

    // Log first: logging after the folder is removed would create it again
    logger.log(repoName, 'INFO', '-', 'App deleted');

    // Everything that belongs to the app goes (the audit trail stays: it is the record that it existed)
    const db = getDb();
    for (const table of ['app_env_vars', 'deployments', 'app_sources', 'app_access', 'team_apps', 'autopsies', 'custom_domains']) {
      try {
        if (db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === 'repo_name')) db.prepare('DEL' + `ETE FROM ${table} WHERE repo_name = ?`).run(repoName);
      } catch { /* table not present in this version */ }
    }
    require('../services/inviteService').forgetApp(repoName);
    appConfigService.deleteAppConfigFile(repoName);

    stopMonitor(repoName);
    const repoDir = path.join(config.REPOS_BASE_PATH, repoName);
    if (fs.existsSync(repoDir)) {
      fs.rmSync(repoDir, { recursive: true, force: true });
    }

    const child = require('child_process');
    try {
      // Only a container Sentinel made: another program on this server may use the same name
      if (await require('../services/containerGuard').owner(repoName) === 'ours') child.execSync(`docker rm -f ${repoName} 2>/dev/null || true`);
      // its preview containers too
      child.execSync(`docker ps -a --filter label=sentinel.managed=true --format '{{.Names}}' | grep -E '^${repoName}-pv-' | xargs -r docker rm -f 2>/dev/null || true`);
      child.execSync(`docker rmi $(docker images --format '{{.Repository}}:{{.Tag}}' | grep -i "^${repoName}:") 2>/dev/null || true`);
    } catch { /* ignore docker cleanup errors */ }

    // After the config is gone: the Cloudflare routes are rebuilt from the apps that remain
    if (appConfig) await require('../services/domainService').removeAppRouting(appConfig);

    // The request timeout may have answered already while routing waited on Cloudflare
    if (!res.headersSent) res.json({ message: 'App deleted', repo_name: repoName });
  } catch (err) {
    if (!res.headersSent) res.status(500).json({ message: err.message });
  }
});

module.exports = { router, writeEnvFile, writeEnvFiles, ENV_KINDS };
