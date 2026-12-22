
const fs = require('fs');
const path = require('path');

const DEFAULT_OSV_URL = 'https://api.osv.dev';
const BATCH_SIZE = 1000;
const MAX_PACKAGES = 3000;
const MAX_VULN_DETAILS = 60;
const DETAIL_CONCURRENCY = 5;
const REQUEST_TIMEOUT_MS = 8000;
const TOTAL_BUDGET_MS = 25000;
const MAX_LOCKFILE_BYTES = 20 * 1024 * 1024;
const MAX_LOCKFILES = 20;
const MAX_DEPTH = 2;
const MAX_FINDINGS = 100;
const SKIP_DIRS = new Set(['.git', 'node_modules', 'vendor', 'dist', 'build', '.next', 'target', '__pycache__', '.venv', 'venv', 'coverage']);

const NPM_NAME = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;
const VERSION = /^[0-9A-Za-z.+_~!-]{1,64}$/;
const SEVERITY_RANK = { critical: 4, high: 3, moderate: 2, low: 1, unknown: 0 };


function addPackage(map, name, version, dev, ecosystem, file) {
  if (typeof name !== 'string' || typeof version !== 'string') return;
  if (ecosystem === 'npm' && !NPM_NAME.test(name)) return;
  if (!VERSION.test(version)) return;
  const key = `${ecosystem}|${name}|${version}`;
  const existing = map.get(key);
  if (existing) existing.dev = existing.dev && dev;
  else map.set(key, { name, version, dev, ecosystem, file });
}

function walkV1Dependencies(deps, map, file) {
  if (!deps || typeof deps !== 'object') return;
  for (const [name, info] of Object.entries(deps)) {
    if (info && typeof info === 'object') {
      addPackage(map, name, info.version, info.dev === true, 'npm', file);
      walkV1Dependencies(info.dependencies, map, file);
    }
  }
}

function parsePackageLock(text, file = 'package-lock.json') {
  const map = new Map();
  let lock;
  try { lock = JSON.parse(text); } catch { return []; }
  if (!lock || typeof lock !== 'object') return [];

  if (lock.packages && typeof lock.packages === 'object') {
    for (const [key, info] of Object.entries(lock.packages)) {
      if (key === '' || !info || typeof info !== 'object' || info.link) continue;
      const idx = key.lastIndexOf('node_modules/');
      if (idx === -1) continue;
      addPackage(map, key.slice(idx + 'node_modules/'.length), info.version, info.dev === true, 'npm', file);
    }
  } else {
    walkV1Dependencies(lock.dependencies, map, file);
  }
  return [...map.values()];
}

function parseRequirements(text, file = 'requirements.txt') {
  const map = new Map();
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.split('#')[0].trim();
    if (!line || line.startsWith('-') || /^[a-z]+:\/\//i.test(line)) continue;
    const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*===?\s*([A-Za-z0-9][A-Za-z0-9.+!_-]*)/.exec(line);
    if (!m) continue;
    const name = m[1].toLowerCase().replace(/[-_.]+/g, '-');
    addPackage(map, name, m[2], false, 'PyPI', file);
  }
  return [...map.values()];
}

function findLockfiles(sourceDir) {
  const found = [];
  const stack = [{ dir: sourceDir, depth: 0 }];
  while (stack.length && found.length < MAX_LOCKFILES) {
    const { dir, depth } = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < MAX_DEPTH && !SKIP_DIRS.has(e.name)) stack.push({ dir: full, depth: depth + 1 });
      } else if (e.isFile() && (e.name === 'package-lock.json' || e.name === 'requirements.txt')) {
        found.push(full);
      }
    }
  }
  return found;
}

function collectPackages(sourceDir) {
  const merged = new Map();
  for (const full of findLockfiles(sourceDir)) {
    let text;
    try {
      if (fs.statSync(full).size > MAX_LOCKFILE_BYTES) continue;
      text = fs.readFileSync(full, 'utf8');
    } catch { continue; }
    const rel = path.relative(sourceDir, full);
    const pkgs = path.basename(full) === 'package-lock.json' ? parsePackageLock(text, rel) : parseRequirements(text, rel);
    for (const p of pkgs) {
      const key = `${p.ecosystem}|${p.name}|${p.version}`;
      if (!merged.has(key)) merged.set(key, p);
      else merged.get(key).dev = merged.get(key).dev && p.dev;
    }
  }
  return [...merged.values()];
}


function compareVersions(a, b) {
  const pa = String(a).split(/[.+-]/);
  const pb = String(b).split(/[.+-]/);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? '0';
    const y = pb[i] ?? '0';
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) {
      if (Number(x) !== Number(y)) return Number(x) < Number(y) ? -1 : 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

function normalizeSeverity(v) {
  const s = String(v || '').toLowerCase();
  if (s === 'critical') return 'critical';
  if (s === 'high') return 'high';
  if (s === 'moderate' || s === 'medium') return 'moderate';
  if (s === 'low') return 'low';
  return 'unknown';
}

function fixedVersionFor(detail, pkg) {
  const fixes = [];
  for (const aff of detail.affected || []) {
    const p = aff.package || {};
    if (String(p.name || '').toLowerCase() !== pkg.name.toLowerCase() || p.ecosystem !== pkg.ecosystem) continue;
    for (const r of aff.ranges || []) {
      for (const ev of r.events || []) if (ev.fixed) fixes.push(String(ev.fixed));
    }
  }
  const newer = fixes.filter((f) => compareVersions(f, pkg.version) > 0).sort(compareVersions);
  return newer[0] || null;
}

async function fetchJson(fetchImpl, url, options, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { ...options, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function skipped(reason, checked = 0) {
  return {
    blocking: [],
    warnings: [{ rule: 'dependency-scan-skipped', file: '', line: 0, message: `Dependency check skipped: ${reason}` }],
    checked,
    vulnerable: 0,
    skipped: reason,
  };
}

async function scanDependencies(sourceDir, options = {}) {
  try {
    const fetchImpl = options.fetchImpl || globalThis.fetch;
    const timeoutMs = options.timeoutMs || REQUEST_TIMEOUT_MS;
    const deadline = Date.now() + (options.budgetMs || TOTAL_BUDGET_MS);
    const baseUrl = String(options.baseUrl || process.env.OSV_API_URL || DEFAULT_OSV_URL).replace(/\/+$/, '');

    if (typeof fetchImpl !== 'function') return skipped('no fetch available in this Node version');
    if (!/^https?:\/\//i.test(baseUrl)) return skipped('invalid OSV_API_URL');

    let packages = collectPackages(sourceDir);
    if (packages.length === 0) return { blocking: [], warnings: [], checked: 0, vulnerable: 0, skipped: null };
    let truncated = false;
    if (packages.length > MAX_PACKAGES) { packages = packages.slice(0, MAX_PACKAGES); truncated = true; }

    const vulnIdsByIndex = new Array(packages.length).fill(null).map(() => []);
    for (let start = 0; start < packages.length; start += BATCH_SIZE) {
      const chunk = packages.slice(start, start + BATCH_SIZE);
      const body = JSON.stringify({
        queries: chunk.map((p) => ({ package: { name: p.name, ecosystem: p.ecosystem }, version: p.version })),
      });
      const remaining = deadline - Date.now();
      if (remaining <= 0) return skipped('time budget exceeded', packages.length);
      const data = await fetchJson(fetchImpl, `${baseUrl}/v1/querybatch`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
      }, Math.min(timeoutMs, remaining));
      const results = Array.isArray(data && data.results) ? data.results : [];
      chunk.forEach((_, i) => {
        const vulns = results[i] && Array.isArray(results[i].vulns) ? results[i].vulns : [];
        vulnIdsByIndex[start + i] = vulns.map((v) => v && v.id).filter((id) => typeof id === 'string' && /^[A-Za-z0-9._:-]{1,80}$/.test(id));
      });
    }

    const allIds = [...new Set(vulnIdsByIndex.flat())];
    const idsToFetch = allIds.slice(0, MAX_VULN_DETAILS);
    const details = new Map();
    let cursor = 0;
    async function worker() {
      while (cursor < idsToFetch.length && Date.now() < deadline) {
        const id = idsToFetch[cursor++];
        try {
          const remaining = deadline - Date.now();
          details.set(id, await fetchJson(fetchImpl, `${baseUrl}/v1/vulns/${encodeURIComponent(id)}`, {}, Math.min(timeoutMs, Math.max(remaining, 1))));
        } catch {}
      }
    }
    await Promise.all(Array.from({ length: Math.min(DETAIL_CONCURRENCY, idsToFetch.length) }, worker));

    const blocking = [];
    const warnings = [];
    let vulnerable = 0;
    packages.forEach((pkg, i) => {
      const ids = vulnIdsByIndex[i];
      if (ids.length === 0) return;
      vulnerable += 1;
      const advisories = ids.map((id) => {
        const d = details.get(id);
        return {
          id,
          severity: d ? normalizeSeverity(d.database_specific && d.database_specific.severity) : 'unknown',
          fixed: d ? fixedVersionFor(d, pkg) : null,
        };
      }).sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]);

      const top = advisories[0].severity;
      const shown = advisories.slice(0, 3)
        .map((a) => `${a.id} (${a.severity}${a.fixed ? `, fixed in ${a.fixed}` : ''})`).join('; ');
      const more = advisories.length > 3 ? `; +${advisories.length - 3} more` : '';
      const isBlocking = (top === 'critical' || top === 'high') && !pkg.dev;
      const finding = {
        rule: 'vulnerable-dependency',
        file: pkg.file,
        line: 0,
        message: `${pkg.name}@${pkg.version}${pkg.dev ? ' (dev dependency)' : ''}: ${advisories.length} known ${advisories.length === 1 ? 'vulnerability' : 'vulnerabilities'}, highest ${top} — ${shown}${more}`,
        package: pkg.name,
        version: pkg.version,
        severity: top,
        advisories,
      };
      const list = isBlocking ? blocking : warnings;
      if (list.length < MAX_FINDINGS) list.push(finding);
    });
    const bySeverity = (a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
    blocking.sort(bySeverity);
    warnings.sort(bySeverity);

    if (truncated) warnings.push({ rule: 'dependency-scan-truncated', file: '', line: 0, message: `Only the first ${MAX_PACKAGES} packages were checked` });
    if (allIds.length > MAX_VULN_DETAILS) warnings.push({ rule: 'dependency-scan-truncated', file: '', line: 0, message: `Severity looked up for ${MAX_VULN_DETAILS} of ${allIds.length} advisories; the rest show as unknown` });

    return { blocking, warnings, checked: packages.length, vulnerable, skipped: null };
  } catch (err) {
    const reason = err && err.name === 'AbortError' ? 'OSV request timed out' : `OSV unreachable (${(err && err.message) || 'error'})`;
    return skipped(reason);
  }
}

function mergeIntoReport(report, dep) {
  report.blocking.push(...dep.blocking);
  report.warnings.push(...dep.warnings);
  report.passed = report.blocking.length === 0;
  report.dependencies = { checked: dep.checked, vulnerable: dep.vulnerable, skipped: dep.skipped };
  return report;
}

module.exports = { scanDependencies, mergeIntoReport, parsePackageLock, parseRequirements, compareVersions };
