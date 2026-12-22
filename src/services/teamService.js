// The team model: solo vs team, protected production, member branch rules, fork sources.
//
//   solo   one person; every deploy goes straight through.
//   team   an Owner (founder / product manager) controls production. Developers deploy PREVIEWS from their own
//          branches (or their own fork) and ask for a production deploy, which an Owner approves.
//
// Nothing here runs a deploy: callers ask `deployDecision` what should happen and act on it.

const { getDb } = require('../db');
const accessService = require('./accessService');
const { isProductionBranch, slugify } = require('./previewNaming');

const MODES = ['solo', 'team'];

// ---- organization mode ----------------------------------------------------------------------------------------

function getMode() {
  const row = getDb().prepare('SELECT mode FROM organizations ORDER BY id LIMIT 1').get();
  return row && MODES.includes(row.mode) ? row.mode : 'solo';
}

/** Switch mode. Going to team turns on "approval for production" for every app (owners can relax it per app). */
function setMode(mode) {
  if (!MODES.includes(mode)) throw new Error('mode must be "solo" or "team"');
  const db = getDb();
  const before = getMode();
  db.transaction(() => {
    db.prepare('UPDATE organizations SET mode = ? WHERE id = ?').run(mode, accessService.orgId());
    if (mode === 'team') {
      db.prepare('UPDATE app_configs SET require_approval = 1').run();
      // Alone, every variable went to production and previews. In a team previews run other people's branches, which could print them:
      // they become production-only, and an owner decides which ones previews may have.
      if (before !== 'team') db.prepare("UPDATE app_env_vars SET scope = 'production' WHERE scope = 'all'").run();
    }
  })();
  return mode;
}

/** Inviting a second person makes it a team. Safe to call any time. */
function ensureTeam() {
  if (getMode() !== 'team') setMode('team');
}

// ---- production vs preview -------------------------------------------------------------------------------------

function appSettings(repoName) {
  return getDb().prepare('SELECT repo_name, repo_url, require_approval, production_branch, preview_branches FROM app_configs WHERE repo_name = ?').get(repoName) || null;
}

/** Is this branch the production branch of the app? (`main`/`master` unless the app names its own.) */
function isProduction(repoName, branch) {
  const app = appSettings(repoName);
  if (app && app.production_branch) return branch === app.production_branch;
  return isProductionBranch(branch);
}

function requiresApproval(repoName) {
  const app = appSettings(repoName);
  return !!(app && app.require_approval);
}

function setProtection(repoName, { require_approval, production_branch }) {
  const db = getDb();
  if (require_approval !== undefined) {
    db.prepare('UPDATE app_configs SET require_approval = ? WHERE repo_name = ?').run(require_approval ? 1 : 0, repoName);
  }
  if (production_branch !== undefined) {
    const v = production_branch === null || production_branch === '' ? null : String(production_branch);
    if (v !== null && (!/^[A-Za-z0-9._/-]{1,100}$/.test(v) || v.includes('..') || v.startsWith('-') || v.startsWith('/') || v.endsWith('/'))) {
      throw new Error('Invalid branch name');
    }
    db.prepare('UPDATE app_configs SET production_branch = ? WHERE repo_name = ?').run(v, repoName);
  }
  return appSettings(repoName);
}

// ---- which branches get a preview ------------------------------------------------------------------------------

/** The branch rules that decide which pushed branches get a preview, or null = every branch. */
function previewBranchRules(repoName) {
  const app = appSettings(repoName);
  return app ? parseBranches(app.preview_branches) : null;
}

/** Save the rules (same format as a member's branch rules). An empty list or null goes back to every branch. */
function setPreviewBranches(repoName, list) {
  const rules = cleanBranchRules(list);
  const unique = rules ? [...new Set(rules)] : null;
  getDb().prepare('UPDATE app_configs SET preview_branches = ? WHERE repo_name = ?').run(unique ? JSON.stringify(unique) : null, repoName);
  return unique;
}

/** Does a push to this (non-production) branch get a preview? */
function previewBranchSelected(repoName, branch) {
  const rules = previewBranchRules(repoName);
  return !rules || rules.some((r) => ruleMatches(r, branch));
}

// ---- member branch rules ---------------------------------------------------------------------------------------

function parseBranches(json) {
  if (!json) return null;
  try {
    const list = JSON.parse(json);
    return Array.isArray(list) && list.length ? list.map(String) : null;
  } catch { return null; }
}

function cleanBranchRules(list) {
  if (list === null || list === undefined) return null;
  if (!Array.isArray(list) || list.length > 50) throw new Error('branches must be a list of up to 50 branch names');
  const out = [];
  for (const raw of list) {
    const b = String(raw).trim();
    if (!b) continue;
    if (!/^[A-Za-z0-9._/*-]{1,100}$/.test(b) || b.includes('..')) throw new Error(`Invalid branch rule: ${b.slice(0, 60)}`);
    out.push(b);
  }
  return out.length ? out : null;
}

/** "alice/*" matches alice/anything; "alice" matches alice and alice/anything; no wildcard = exact or sub-path. */
function ruleMatches(rule, branch) {
  if (rule.endsWith('*')) return branch.startsWith(rule.slice(0, -1));
  return branch === rule || branch.startsWith(`${rule}/`);
}

/** The branch rules that apply to one person on one app (null = any non-production branch). */
function branchRulesFor(user, repoName) {
  const row = getDb().prepare('SELECT branches FROM app_access WHERE repo_name = ? AND user_id = ?').get(repoName, user.id);
  return row ? parseBranches(row.branches) : null;
}

/** May this person deploy this (non-production) branch of the app? */
function branchAllowed(user, repoName, branch) {
  if (!user || user.id === 0 || user.role === 'owner') return true;
  if (accessService.isCreator(user, repoName)) return true;
  const rules = branchRulesFor(user, repoName);
  return !rules || rules.some((r) => ruleMatches(r, branch));
}

// ---- the deploy decision ---------------------------------------------------------------------------------------

/**
 * What should happen when `user` asks to deploy `branch` of `repoName`?
 *   { action: 'deploy',  production }   go ahead
 *   { action: 'request', production }   production, but this person may not deploy it: ask an owner
 *   { action: 'deny',    reason }       not allowed (branch outside the member's rules)
 */
function deployDecision({ user, repoName, branch }) {
  if (isProduction(repoName, branch)) {
    return accessService.can(user, 'app.deploy.production', repoName)
      ? { action: 'deploy', production: true }
      : { action: 'request', production: true };
  }
  if (!branchAllowed(user, repoName, branch)) {
    const rules = branchRulesFor(user, repoName) || [];
    return { action: 'deny', production: false, reason: `You may only deploy these branches of this app: ${rules.join(', ')}` };
  }
  return { action: 'deploy', production: false };
}

// ---- sources: the upstream repo and members' forks ---------------------------------------------------------------

/** "https://github.com/acme/demo.git" -> "acme/demo". null if it is not a GitHub URL. */
function fullNameFromUrl(url) {
  const m = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(String(url || '').trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

function validFullName(name) {
  return /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(String(name || ''));
}

function findSource(fullName) {
  return getDb().prepare('SELECT * FROM app_sources WHERE full_name = ?').get(String(fullName || '')) || null;
}

function listSources(repoName) {
  return getDb().prepare(`
    SELECT s.id, s.full_name, s.kind, s.user_id, u.username AS added_by, s.created_at
    FROM app_sources s LEFT JOIN users u ON u.id = s.user_id
    WHERE s.repo_name = ? ORDER BY s.kind, s.full_name
  `).all(repoName);
}

function sourcesOf(fullName) {
  return getDb().prepare('SELECT * FROM app_sources WHERE full_name = ? ORDER BY id').all(String(fullName || ''));
}

/** A folder inside a repository: "./apps/web/" -> "apps/web"; empty -> null (the whole repository). Throws on anything else. */
function cleanRootDir(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const dir = typeof raw === 'string' ? raw.trim().replace(/^\.\//, '').replace(/\/$/, '') : '-';
  if (dir === '' || dir === '.') return null;
  if (dir.length > 200 || !dir.split('/').every((part) => /^[A-Za-z0-9._][A-Za-z0-9._-]*$/.test(part) && !/^\.+$/.test(part))) {
    throw new Error('The folder must be a path inside the repository, like frontend or apps/web');
  }
  return dir;
}

function upstreamOf(repoName) {
  const row = getDb().prepare("SELECT full_name FROM app_sources WHERE repo_name = ? AND kind = 'upstream'").get(repoName);
  return row ? row.full_name : fullNameFromUrl((appSettings(repoName) || {}).repo_url);
}

/** The app that is already built from this folder of this repository, or null. */
function appFromFolder(fullName, rootDir, exceptRepo) {
  const row = getDb().prepare(`
    SELECT s.repo_name FROM app_sources s JOIN app_configs a ON a.repo_name = s.repo_name
    WHERE s.full_name = ? AND s.kind = 'upstream' AND s.repo_name != ? AND COALESCE(a.root_dir, '') = ?
  `).get(String(fullName || ''), exceptRepo || '', rootDir || '');
  return row ? row.repo_name : null;
}

/** Register a repository that may send pushes for an app. */
function registerSource({ repoName, fullName, kind = 'fork', userId = null }) {
  if (!validFullName(fullName)) throw new Error('full_name must look like owner/repo');
  if (!['upstream', 'fork'].includes(kind)) throw new Error('kind must be upstream or fork');
  const existing = sourcesOf(fullName);
  const mine = existing.find((s) => s.repo_name === repoName);
  if (mine) return mine;
  // One repository can be the upstream of several apps (one per folder). A fork belongs to one app only.
  if (existing.length && (kind === 'fork' || existing.some((s) => s.kind === 'fork'))) throw new Error('That repository is already connected to another app');
  const info = getDb().prepare('INSERT INTO app_sources (repo_name, full_name, kind, user_id) VALUES (?, ?, ?, ?)')
    .run(repoName, fullName, kind, userId);
  return getDb().prepare('SELECT * FROM app_sources WHERE id = ?').get(info.lastInsertRowid);
}

function removeSource(repoName, id) {
  return getDb().prepare("DELETE FROM app_sources WHERE id = ? AND repo_name = ? AND kind = 'fork'").run(id, repoName).changes === 1;
}

/** Disconnect the forks of people who can no longer reach the app. Call after anything that takes access away. */
function dropLostForks(repoName) {
  const db = getDb();
  const forks = db.prepare("SELECT id, user_id FROM app_sources WHERE repo_name = ? AND kind = 'fork' AND user_id IS NOT NULL").all(repoName);
  for (const f of forks) {
    if (!accessService.hasAppAccessById(f.user_id, repoName)) db.prepare('DELETE FROM app_sources WHERE id = ?').run(f.id);
  }
}

/** The same for one person, on every app (their role changed). */
function dropLostForksOf(userId) {
  for (const r of getDb().prepare("SELECT DISTINCT repo_name FROM app_sources WHERE user_id = ? AND kind = 'fork'").all(userId)) dropLostForks(r.repo_name);
}

/**
 * Who sent this push? Returns one of
 *   { status: 'known',        repo_name, kind }   a registered source (upstream or a member's fork); repo_names lists every
 *                                                 app built from it (one repository can hold several)
 *   { status: 'new' }                             no app with this name yet: the caller creates it (upstream)
 *   { status: 'unregistered' }                    an app with this name exists but this repository is not one of its
 *                                                 sources: refused, so a stranger's repo with the same name cannot
 *                                                 reach (or take over) that app
 */
function resolveSource({ repoName, fullName }) {
  if (fullName) {
    const all = sourcesOf(fullName);
    const s = all[0];
    if (s) return { repo_names: all.map((x) => x.repo_name), status: 'known', repo_name: s.repo_name, kind: s.kind, user_id: s.user_id || null };
  }
  const app = appSettings(repoName);
  if (!app) return { status: 'new' };
  const appFull = fullNameFromUrl(app.repo_url);
  if (!fullName || !appFull || appFull.toLowerCase() === String(fullName).toLowerCase()) {
    // The app's own repository (or an older webhook payload without a full name): remember it as the upstream source.
    if (fullName && validFullName(fullName)) {
      try { registerSource({ repoName, fullName, kind: 'upstream' }); } catch { /* another app owns that name: ignore */ }
    }
    return { status: 'known', repo_name: repoName, kind: 'upstream' };
  }
  return { status: 'unregistered' };
}

/** A fork's previews are named after its owner so two people's `feature` branches never collide. */
function forkPreviewKey(fullName, branch) {
  const owner = String(fullName).split('/')[0];
  return `${slugify(owner)}-${branch}`;
}

/** Which env file a deploy gets: production secrets never reach previews, and forks never get shared ones. */
function envKind({ production, fork }) {
  if (fork) return 'fork';
  return production ? 'production' : 'preview';
}

module.exports = {
  MODES, getMode, setMode, ensureTeam,
  isProduction, requiresApproval, setProtection, appSettings,
  previewBranchRules, setPreviewBranches, previewBranchSelected,
  cleanBranchRules, branchRulesFor, branchAllowed, ruleMatches, deployDecision,
  fullNameFromUrl, validFullName, findSource, cleanRootDir, upstreamOf, appFromFolder, listSources, registerSource, removeSource, dropLostForks, dropLostForksOf, resolveSource,
  forkPreviewKey, envKind,
};
