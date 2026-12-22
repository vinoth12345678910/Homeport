// Domains of an app: its automatic address (<app>.<base domain>) and custom domains a member adds.
//
// Rules (the old domains API had none of them):
//   - a domain is a plain hostname (no wildcard, no port) and belongs to ONE app on this server
//   - only the dashboard host (sentinel.<base domain>) is reserved; the base domain itself can be given to an app
//   - a custom domain is only routed after its owner is proven: a TXT record "_sentinel.<domain>" holding a code only
//     this server can produce. A domain inside the base domain's own Cloudflare zone is trusted without it.
//   - routing is applied in the background and its result is reported, never hidden (no "|| true")

const crypto = require('crypto');
const dns = require('dns').promises;
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const config = require('../config');
const settingsService = require('./settingsService');
const appConfigService = require('./appConfigService');
const logger = require('./loggerService');

class DomainError extends Error {
  constructor(code, message) { super(message); this.name = 'DomainError'; this.code = code; } // INVALID | CONFLICT | NOT_FOUND | UNVERIFIED | FORBIDDEN
}

let resolver = { resolveTxt: (name) => dns.resolveTxt(name) }; // tests replace it
function setResolver(r) { resolver = r || { resolveTxt: (name) => dns.resolveTxt(name) }; }

function reserved() {
  const base = settingsService.baseDomain();
  return base ? [`sentinel.${base}`] : [];
}

function cleanForAdd(raw) {
  const d = settingsService.cleanDomain(raw);
  if (!d) throw new DomainError('INVALID', 'Enter a domain like shop.example.com (no wildcard, no port, no https://)');
  if (reserved().includes(d)) throw new DomainError('CONFLICT', 'That name is reserved for the Sentinel dashboard');
  return d;
}

/** The app that already uses this domain (its automatic address, a custom one, or a preview's), or null. */
function ownerOf(domain) {
  for (const app of appConfigService.getAllAppConfigs()) {
    if (app.domain && app.domain.toLowerCase() === domain) return app.repo_name;
    if (Object.keys(app.custom_domains || {}).some((d) => d.toLowerCase() === domain)) return app.repo_name;
    for (const p of Object.values(app.previews || {})) if (p && p.domain && p.domain.toLowerCase() === domain) return app.repo_name;
  }
  return null;
}

function insideZone(domain) {
  const base = settingsService.baseDomain();
  return !!base && (domain === base || domain.endsWith(`.${base}`));
}

function zoneTrusted(domain) {
  try { return insideZone(domain) && require('./cloudflareService').isConnected(); } catch { return false; }
}

/** Who may get a name inside the zone with no DNS proof, change an app's address, or remove a verified domain: anyone in solo mode; in team
 *  mode only owners (the API key signs in as an owner). Everyone else's names inside the zone wait for an owner's Verify. */
function canClaimZoneNames(user) {
  if (require('./teamService').getMode() !== 'team') return true;
  return !!user && user.role === 'owner';
}

/** The TXT record that proves ownership of `domain` for `repoName`. */
function challenge(repoName, domain) {
  let key = settingsService.getSecret('domain_challenge_key');
  if (!key) { key = crypto.randomBytes(32).toString('hex'); settingsService.setSecret('domain_challenge_key', key); }
  const code = crypto.createHmac('sha256', key).update(`${repoName}|${domain}`).digest('hex').slice(0, 32);
  return { type: 'TXT', name: `_sentinel.${domain}`, value: `sentinel-verify=${code}` };
}

function list(repoName) {
  const app = appConfigService.getAppConfig(repoName);
  if (!app) throw new DomainError('NOT_FOUND', 'App not found');
  const out = [];
  if (app.domain) out.push({ domain: app.domain, kind: 'automatic', verified: true, ssl: !!app.ssl });
  for (const [domain, info] of Object.entries(app.custom_domains || {})) {
    const verified = !!info.verified;
    out.push({
      id: domain, domain, kind: 'custom', verified, ssl_enabled: !!info.ssl, created_at: info.created_at,
      challenge: verified ? null : challenge(repoName, domain),
      points_to: routingTarget(),
      dns_error: info.dns_error || null, // the name is ours, but its DNS record could not be made
    });
  }
  return out;
}

/** Where a custom domain's DNS must point once verified (shown to the user). */
function routingTarget() {
  try {
    const t = require('./cloudflareService').tunnelHostname();
    if (t) return { type: 'CNAME', value: t };
  } catch { /* not connected */ }
  return null;
}

function add(repoName, rawDomain, user) {
  const domain = cleanForAdd(rawDomain);
  const app = appConfigService.getAppConfig(repoName);
  if (!app) throw new DomainError('NOT_FOUND', 'App not found');
  let owner = ownerOf(domain);
  // Somebody only asked for this name on another app. An owner may give a name of our own zone to the app they choose.
  if (owner && owner !== repoName && !servedByAnother(repoName, domain) && insideZone(domain) && canClaimZoneNames(user)) {
    const { [domain]: asked, ...rest } = appConfigService.getAppConfig(owner).custom_domains;
    appConfigService.updateAppConfig(owner, { custom_domains: rest });
    logger.log(owner, 'INFO', '-', `The request for ${domain} was dropped: an owner gave that name to ${repoName}`);
    owner = null;
  }
  if (owner && owner !== repoName) throw new DomainError('CONFLICT', 'That domain is already used by another app');
  const custom = { ...(app.custom_domains || {}) };
  if (owner === repoName) throw new DomainError('CONFLICT', 'Domain already added'); // its own automatic, custom or preview domain
  custom[domain] = { ssl: false, verified: zoneTrusted(domain) && canClaimZoneNames(user), created_at: new Date().toISOString() };
  appConfigService.updateAppConfig(repoName, { custom_domains: custom });
  if (custom[domain].verified) applyRouting(repoName);
  return list(repoName).find((d) => d.domain === domain);
}

/** Check the DNS proof. Resolves to the domain entry; throws UNVERIFIED with what to publish if it is not there yet. */
async function verify(repoName, rawDomain, user) {
  const domain = settingsService.cleanDomain(rawDomain);
  const app = appConfigService.getAppConfig(repoName);
  if (!domain || !app || !(app.custom_domains || {})[domain]) throw new DomainError('NOT_FOUND', 'Domain not found on this app');
  if (app.custom_domains[domain].verified) return connectDns(repoName, domain); // pressed again: try the DNS record once more
  if (servedByAnother(repoName, domain)) throw new DomainError('CONFLICT', 'That domain is already used by another app');
  const want = challenge(repoName, domain);
  const inZone = zoneTrusted(domain);
  if (!(inZone && canClaimZoneNames(user))) { // an owner's Verify approves a name inside the zone; everyone else needs the TXT record
    let records = [];
    try { records = (await resolver.resolveTxt(want.name)).map((parts) => parts.join('')); } catch { records = []; }
    if (!records.includes(want.value)) {
      const askOwner = inZone ? ', or ask an owner to approve it' : '';
      throw new DomainError('UNVERIFIED', `Not verified yet: publish a TXT record named ${want.name} with the value ${want.value}, wait a minute and try again${askOwner}`);
    }
  }
  // Read again: domains may have been added or removed while we waited for DNS
  const now = (appConfigService.getAppConfig(repoName) || {}).custom_domains || {};
  if (!now[domain]) throw new DomainError('NOT_FOUND', 'Domain not found on this app');
  const custom = { ...now, [domain]: { ...now[domain], verified: true, verified_at: new Date().toISOString() } };
  appConfigService.updateAppConfig(repoName, { custom_domains: custom });
  reroute(repoName, nginxName(app));
  return connectDns(repoName, domain);
}

/** Make the DNS record of a verified name inside our Cloudflare zone, when it needs one. Never throws: the entry it resolves to
 *  carries dns_error, which says what to do. */
async function connectDns(repoName, domain) {
  let problem = null;
  if (routingMode() === 'tunnel' && zoneTrusted(domain)) {
    try { await require('./cloudflareService').pointHere(domain); } catch (err) {
      problem = err.message;
      logger.log(repoName, 'WARN', '-', `No DNS record for ${domain}: ${err.message}`);
    }
  }
  const custom = (appConfigService.getAppConfig(repoName) || {}).custom_domains || {};
  if (!custom[domain]) await releaseDns(repoName, domain); // removed while its record was being made
  if (custom[domain] && (custom[domain].dns_error || null) !== problem) {
    appConfigService.updateAppConfig(repoName, { custom_domains: { ...custom, [domain]: { ...custom[domain], dns_error: problem } } });
  }
  return list(repoName).find((d) => d.domain === domain);
}

/** The same for every app, after Cloudflare was connected (a new tunnel has a new address). */
async function connectAllDns() {
  for (const app of appConfigService.getAllAppConfigs()) {
    for (const [d, info] of Object.entries(app.custom_domains || {})) if (info && info.verified && insideZone(d)) await connectDns(app.repo_name, d);
  }
}

function releaseDns(repoName, domain) {
  try {
    return require('./cloudflareService').releaseHost(domain).catch((err) => logger.log(repoName, 'WARN', '-', `The DNS record of ${domain} was not removed: ${err.message}`));
  } catch { return Promise.resolve(); }
}

/** The address of a branch's preview: <slug>--<app>.<base domain>. null without a base domain, or when that name is used by something else. */
function previewDomain(repoName, branch) {
  const base = settingsService.baseDomain();
  if (!base) return null;
  const domain = `${require('./previewNaming').slugify(branch)}--${repoName.toLowerCase()}.${base}`;
  const app = appConfigService.getAppConfig(repoName);
  const mine = Object.values((app && app.previews) || {}).some((p) => p && p.domain === domain);
  return mine || !ownerOf(domain) ? domain : null;
}

/** The base domain was set or changed: give every deployed app and preview without an address, or with one under the previous
 *  base domain, its address now instead of at its next deploy. Returns the apps that changed; the caller applies routing. */
function readdressApps(previousBase) {
  const base = settingsService.baseDomain();
  if (!base) return [];
  const stale = (d) => !d || (previousBase && previousBase !== base && d.toLowerCase().endsWith(`.${previousBase}`));
  const changed = []; const left = [];
  for (const app of appConfigService.getAllAppConfigs()) {
    const update = {};
    if (app.host_port && stale(app.domain)) {
      const domain = automaticDomain(app.repo_name);
      if (domain && domain !== app.domain) { update.domain = domain; left.push(app.domain); }
    }
    const previews = { ...(app.previews || {}) };
    for (const [branch, p] of Object.entries(previews)) {
      if (!p || !p.host_port || !stale(p.domain)) continue;
      const domain = previewDomain(app.repo_name, branch);
      if (!domain || domain === p.domain) continue;
      previews[branch] = { ...p, domain }; update.previews = previews; left.push(p.domain);
    }
    if (Object.keys(update).length) changed.push(appConfigService.updateAppConfig(app.repo_name, update));
  }
  const old = left.filter(Boolean).map((d) => d.toLowerCase());
  if (routingMode() === 'nginx' || internalNginx()) removeNginxBlocks(old); // the old names must not go on serving these ports
  return changed;
}

/** On server start: BASE_DOMAIN may have been set or changed in the environment since the last run. */
function readdressOnBoot() {
  const base = settingsService.baseDomain();
  if (!base) return;
  const last = settingsService.get('last_base_domain');
  settingsService.set('last_base_domain', base);
  // Unchanged: an app without an address has none on purpose (an owner cleared it), and stays that way
  if (last === base) return;
  // First start that keeps track: only when no app has an address yet has the domain just been set
  if (!last && appConfigService.getAllAppConfigs().some((a) => a.domain)) return;
  const changed = readdressApps(last);
  for (const app of changed) applyRouting(app.repo_name);
}

/** What keeps a name inside our zone from reaching this server (a DNS record somebody made), or null. */
async function dnsProblem(domain) {
  if (routingMode() !== 'tunnel' || !zoneTrusted(domain)) return null;
  try { await require('./cloudflareService').pointHere(domain); return null; } catch (err) { return err.message; }
}

/** A verified domain is live traffic, so in team mode only an owner may take it away. */
function remove(repoName, rawDomain, user) {
  const domain = settingsService.cleanDomain(rawDomain) || String(rawDomain);
  const app = appConfigService.getAppConfig(repoName);
  if (!app || !(app.custom_domains || {})[domain]) throw new DomainError('NOT_FOUND', 'Custom domain not found');
  if (app.custom_domains[domain].verified && !canClaimZoneNames(user)) throw new DomainError('FORBIDDEN', 'Only an owner can remove a verified domain');
  const custom = { ...app.custom_domains };
  delete custom[domain];
  appConfigService.updateAppConfig(repoName, { custom_domains: custom });
  reroute(repoName, nginxName(app));
  releaseDns(repoName, domain);
}

const SUBDOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** The app's own address: <chosen name or repo name>.<base domain>. null without a base domain, or when another app is
 *  already served at that name or chose it (it keeps it). Every deploy asks this, so a chosen name survives. */
function automaticDomain(repoName) {
  const base = settingsService.baseDomain();
  if (!base) return null;
  const app = appConfigService.getAppConfig(repoName);
  const name = (app && app.subdomain) || repoName.toLowerCase();
  const domain = `${name}.${base}`;
  // A name an owner chose stays with that app, also when the base domain has changed and it is not served there yet
  const taken = servedByAnother(repoName, domain) || appConfigService.getAllAppConfigs().find((a) => a.repo_name !== repoName && a.subdomain === name);
  if (!taken) return domain;
  logger.log(repoName, 'WARN', '-', `${domain} is already used by ${taken.repo_name}, so this app has no address. An owner can choose another name in Settings, Domains`);
  return null;
}

/** Change the name in front of the base domain; null goes back to the repo name. The old address stops working. */
function setSubdomain(repoName, raw) {
  const base = settingsService.baseDomain();
  if (!base) throw new DomainError('CONFLICT', 'Set a base domain first (Admin, Domain)');
  const app = appConfigService.getAppConfig(repoName);
  if (!app) throw new DomainError('NOT_FOUND', 'App not found');
  const own = repoName.toLowerCase();
  const name = raw === null ? own : typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  // "--" separates the branch from the app in preview addresses
  if (name !== own && (!SUBDOMAIN.test(name) || name.includes('--'))) {
    throw new DomainError('INVALID', 'Use 1 to 63 letters, digits and single dashes, like my-shop');
  }
  const domain = `${name}.${base}`;
  const rollout = require('./canaryService').readState(repoName);
  if (rollout && ['running', 'promoting', 'promote_failed'].includes(rollout.status)) {
    throw new DomainError('CONFLICT', 'A rollout is running for this app: finish or stop it first, then change the address'); // a new address resets the traffic split
  }
  if (name !== own && reserved().includes(domain)) throw new DomainError('CONFLICT', 'That name is reserved for Sentinel itself');
  const current = app.domain ? app.domain.toLowerCase() : null;
  const owner = ownerOf(domain);
  if (owner && owner !== repoName) throw new DomainError('CONFLICT', 'That name is already used by another app');
  if (owner && domain !== current) throw new DomainError('CONFLICT', 'This app already uses that name as another domain');
  if (appConfigService.getAllAppConfigs().some((a) => a.repo_name !== repoName && (a.subdomain || a.repo_name.toLowerCase()) === name)) {
    throw new DomainError('CONFLICT', 'That name belongs to another app');
  }
  const updated = appConfigService.updateAppConfig(repoName, { subdomain: name === own ? null : name, domain });
  reroute(repoName, nginxName(app));
  return updated;
}

/** Every hostname that reaches this app now: its routed domains and its previews. */
function servedAt(app) {
  return [...routedDomains(app), ...Object.values(app.previews || {}).map((p) => p && p.domain && p.domain.toLowerCase()).filter(Boolean)];
}

/** The other app that is served at this name now, if any. */
function servedByAnother(repoName, domain) {
  return appConfigService.getAllAppConfigs().find((a) => a.repo_name !== repoName && servedAt(a).includes(domain));
}

/** Does any app (or preview) answer at this name? */
function isServed(domain) { return !!servedByAnother('', domain); }

/** Domains that are really routed: the automatic one and the verified custom ones. */
function routedDomains(app) {
  const out = [];
  if (app.domain) out.push(app.domain.toLowerCase());
  for (const [d, info] of Object.entries(app.custom_domains || {})) if (info && info.verified) out.push(d.toLowerCase());
  return out;
}

function routingMode() {
  if (process.env.ROUTING_MODE) return process.env.ROUTING_MODE;
  try { if (require('./cloudflareService').isConnected()) return 'tunnel'; } catch { /* not connected */ }
  return settingsService.baseDomain() ? 'nginx' : 'none';
}

/**
 * The address GitHub can reach this server at, or null. With Cloudflare connected it is https://sentinel.<base>; otherwise
 * PUBLIC_URL (set by the operator when the server is reachable some other way). localhost is never public.
 */
function publicUrl() {
  const base = settingsService.baseDomain();
  try { if (base && require('./cloudflareService').isConnected()) return `https://sentinel.${base}`; } catch { /* not connected */ }
  const env = String(process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
  return /^https?:\/\/[^\s/]+\.[^\s/]+/.test(env) && !/^https?:\/\/(localhost|127\.|\[::1\])/.test(env) ? env : null;
}

function webhookUrl() {
  const u = publicUrl();
  return u ? `${u}/webhook` : null;
}

/** nginx inside the Docker image (INTERNAL_NGINX=1) sits between the tunnel and the apps, so canary and blue-green work there too. */
function internalNginx() { return process.env.INTERNAL_NGINX === '1'; }

/** The name an app's main nginx block is filed under: its address, else its first verified custom domain, else null (no block). */
function nginxName(app) { return (app && routedDomains(app)[0]) || null; }

/** Apply routing after a domain change; `before` is the app's nginxName from before it. */
function reroute(repoName, before) {
  if (before && before !== nginxName(appConfigService.getAppConfig(repoName))) removePreviewRouting(repoName, before);
  else applyRouting(repoName);
}

function writeNginx(repoName, domain, { port, main = true } = {}) {
  const app = appConfigService.getAppConfig(repoName);
  // Without a name the script would make up <repo>.<base domain>, which can be another app's address
  if (!app || !domain || !(port || app.host_port)) return Promise.resolve();
  const extra = (main && app.custom_domains ? Object.entries(app.custom_domains).filter(([d, i]) => i && i.verified && d.toLowerCase() !== domain).map(([d]) => d) : []).join(',');
  return new Promise((resolve) => {
    execFile('bash', ['./nginx-config.sh', repoName, String(port || app.host_port), domain, main ? 'main' : ''], {
      cwd: config.SCRIPTS_PATH, timeout: 60000,
      env: { ...process.env, REPOS_DIR: config.REPOS_BASE_PATH, CUSTOM_DOMAINS: extra, BASE_DOMAIN: settingsService.baseDomain() },
    }, (err, stdout, stderr) => {
      if (err) logger.log(repoName, 'WARN', '-', `nginx could not be updated: ${String(stderr || err.message).trim().split('\n').pop()}`);
      else logger.log(repoName, 'INFO', '-', 'nginx updated for the app\'s domains');
      if (!ownerOf(domain)) removeNginxBlocks([domain]); // renamed or removed again while the script was running
      resolve();
    });
  });
}

/** Push every app's and preview's hostnames to the Cloudflare tunnel (tunnel mode only). Never rejects; a failure is a WARN. */
function syncTunnelRoutes(repoName) {
  const warn = (err) => logger.log(repoName, 'WARN', '-', `Could not update the Cloudflare routes: ${err.message}`);
  try {
    if (routingMode() !== 'tunnel') return Promise.resolve();
    return require('./cloudflareService').syncRoutes().catch(warn);
  } catch (err) {
    warn(err);
    return Promise.resolve();
  }
}

async function writePreviews(repoName, app) {
  for (const p of Object.values((app && app.previews) || {})) {
    if (p && p.domain && p.host_port) await writeNginx(repoName, String(p.domain).toLowerCase(), { port: p.host_port, main: false });
  }
}

/** Apply the app's current domains to whatever serves them. Runs in the background; failures are logged. */
async function applyRouting(repoName) {
  const mode = routingMode();
  const app = appConfigService.getAppConfig(repoName);
  if (mode === 'tunnel') {
    if (internalNginx()) {
      await writeNginx(repoName, nginxName(app));
      await writePreviews(repoName, app);
    }
    return syncTunnelRoutes(repoName);
  }
  if (mode !== 'nginx') return undefined;
  const domain = app && app.domain ? app.domain.toLowerCase() : '';
  await writeNginx(repoName, nginxName(app));
  await writePreviews(repoName, app);
  if (app && app.ssl && domain) {
    const extra = (app.custom_domains ? Object.entries(app.custom_domains).filter(([, i]) => i && i.verified).map(([d]) => d) : []);
    await new Promise((resolve) => {
      execFile('bash', ['./provision-ssl.sh', domain, ...extra], { cwd: config.SCRIPTS_PATH, timeout: 60000 }, () => resolve());
    });
  }
  return undefined;
}

/** my_app.example.com and my-app.example.com share one file name, so look inside before deleting. */
function servesOtherNames(file, domain) {
  try {
    const m = fs.readFileSync(file, 'utf8').match(/server_name\s+([^;]+);/);
    return !!m && !m[1].toLowerCase().split(/\s+/).includes(domain);
  } catch { return false; }
}

/** Remove the nginx server blocks (available and enabled) of these domains, then reload nginx once. */
function removeNginxBlocks(domains) {
  if (domains.length === 0) return;
  const enabledDir = process.env.NGINX_SITES_ENABLED || '/etc/nginx/sites-enabled';
  for (const domain of domains) {
    const avail = nginxConfPath(domain);
    if (servesOtherNames(avail, domain)) continue;
    try { fs.rmSync(avail, { force: true }); } catch { /* ignore */ }
    try { fs.rmSync(path.join(enabledDir, path.basename(avail)), { force: true }); } catch { /* ignore */ }
  }
  const reloadCmd = process.env.NGINX_RELOAD_CMD || 'nginx -s reload 2>/dev/null || systemctl reload nginx 2>/dev/null || true';
  require('child_process').exec(reloadCmd, () => {});
}

function removePreviewRouting(repoName, domain) {
  if (domain) removeNginxBlocks([domain]);
  return applyRouting(repoName);
}

/**
 * A deleted app stops being routed: its nginx blocks (main and previews) go, and in tunnel mode the routes are pushed
 * again without it. Call after its config is deleted. Never rejects; a failure is a server-log warning, because the
 * app's own log folder is gone.
 */
async function removeAppRouting(app) {
  try {
    const domains = [nginxName(app), ...Object.values(app.previews || {}).map((p) => p && p.domain)]
      .filter((d) => typeof d === 'string' && d).map((d) => d.toLowerCase());
    removeNginxBlocks(domains);
    for (const d of Object.keys(app.custom_domains || {})) await releaseDns(app.repo_name, d.toLowerCase());
    if (routingMode() === 'tunnel') await require('./cloudflareService').syncRoutes();
  } catch (err) {
    console.warn(`[routing] ${app.repo_name}: could not remove the deleted app's routes: ${err.message}`);
  }
}

/** Where nginx-config.sh keeps the server block of a domain (same naming as the script). */
function nginxConfPath(domain) {
  const dir = process.env.NGINX_SITES_AVAILABLE || '/etc/nginx/sites-available';
  return path.join(dir, `sentinel-${String(domain).replace(/[^a-zA-Z0-9-]/g, '-')}.conf`);
}

/**
 * Docker install only: apps deployed before nginx was added to the image (or whose block was lost) have no server block, and the
 * tunnel now points at nginx. Create the MISSING blocks at start. A block that exists is never touched, so a canary that is
 * running keeps its traffic split. Resolves with the list of domains that were created.
 */
async function reconcileNginx() {
  if (!internalNginx() || routingMode() !== 'tunnel') return [];
  const made = [];
  for (const app of appConfigService.getAllAppConfigs()) {
    const name = nginxName(app);
    if (name && app.host_port && !fs.existsSync(nginxConfPath(name))) {
      await writeNginx(app.repo_name, name);
      made.push(name);
    }
    for (const p of Object.values(app.previews || {})) {
      if (p && p.domain && p.host_port && !fs.existsSync(nginxConfPath(p.domain.toLowerCase()))) {
        await writeNginx(app.repo_name, p.domain.toLowerCase(), { port: p.host_port, main: false });
        made.push(p.domain.toLowerCase());
      }
    }
  }
  return made;
}

module.exports = {
  reconcileNginx, nginxConfPath, internalNginx, DomainError, setResolver, add, list, verify, remove, challenge, ownerOf, routedDomains, routingMode, applyRouting, syncTunnelRoutes, removePreviewRouting, removeAppRouting, publicUrl, webhookUrl,
  insideZone, reserved, cleanForAdd, isServed, connectDns, connectAllDns, readdressApps, readdressOnBoot, dnsProblem, previewDomain, automaticDomain, setSubdomain, canClaimZoneNames, scriptsDir: () => path.resolve(config.SCRIPTS_PATH),
};
