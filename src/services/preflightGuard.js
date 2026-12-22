// OWNER: Vinoth | PLAN: docs/PLAN.md — USP 2 (Pre-flight Guard)
// Scans a cloned repository BEFORE it is built: leaked secrets and risky Dockerfile patterns.
// Pure and synchronous. Findings never contain the secret value itself.
//
// Finding: { rule, file, line, message }
// Report:  { passed, blocking: [], warnings: [], scanned_files, truncated, generated_at }

const fs = require('fs');
const path = require('path');

const MAX_FILES = 5000;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_LINE_LENGTH = 2000; // skip minified/generated lines
const MAX_FINDINGS = 100; // per list

const SKIP_DIRS = new Set(['.git', 'node_modules', 'vendor', 'dist', 'build', '.next', 'target', '__pycache__', '.venv', 'venv', 'coverage']);
const SKIP_FILES = new Set(['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'composer.lock', 'Gemfile.lock', 'poetry.lock', 'Cargo.lock']);
const SKIP_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.ico', '.webp', '.svg', '.woff', '.woff2', '.ttf', '.eot', '.otf',
  '.pdf', '.zip', '.gz', '.tgz', '.tar', '.jar', '.class', '.so', '.dylib', '.exe', '.dll', '.bin',
  '.mp3', '.mp4', '.mov', '.map',
]);

// Blocking: strong, low-false-positive secret formats.
const SECRET_RULES = [
  { rule: 'aws-access-key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, message: 'AWS access key id committed in source' },
  { rule: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/, message: 'GitHub token committed in source' },
  { rule: 'github-token', re: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/, message: 'GitHub token committed in source' },
  { rule: 'slack-token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/, message: 'Slack token committed in source' },
  { rule: 'stripe-live-key', re: /\b[sr]k_live_[A-Za-z0-9]{16,}\b/, message: 'Stripe live key committed in source' },
  { rule: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/, message: 'Google API key committed in source' },
  { rule: 'private-key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, message: 'Private key committed in source' },
];

// Warning: looks like a hard-coded credential, but could be a placeholder.
const GENERIC_ASSIGNMENT = /\b(?:password|passwd|secret|api[_-]?key|token|private[_-]?key)\b["']?\s*[:=]\s*["']([^"'\s]{12,})["']/i;
const PLACEHOLDER = /example|changeme|change_me|your[_-]|xxx|\$\{|process\.env|<[^>]+>|replace|placeholder|dummy|test|sample|\*\*\*/i;

const ENV_FILE_NAME = /^\.env(\.[^.]+)*$/;
const ENV_TEMPLATE_SUFFIX = /\.(example|sample|template|dist|defaults)$/i;

function push(list, finding) {
  if (list.length < MAX_FINDINGS) list.push(finding);
}

function* walk(root, state) {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue; // never follow links out of the repo
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) stack.push(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (state.files >= MAX_FILES) { state.truncated = true; return; }
      state.files += 1;
      yield full;
    }
  }
}

function shouldScanContent(name) {
  if (SKIP_FILES.has(name)) return false;
  if (name.endsWith('.min.js') || name.endsWith('.min.css')) return false;
  return !SKIP_EXT.has(path.extname(name).toLowerCase());
}

/**
 * Scan source for leaked secrets (API keys, tokens, private keys).
 * Returns { blocking: [], warnings: [], scanned_files, truncated }.
 */
function scanSecrets(sourceDir) {
  const blocking = [];
  const warnings = [];
  const state = { files: 0, truncated: false };

  for (const file of walk(sourceDir, state)) {
    const name = path.basename(file);
    const rel = path.relative(sourceDir, file);

    if (ENV_FILE_NAME.test(name) && !ENV_TEMPLATE_SUFFIX.test(name)) {
      push(warnings, { rule: 'committed-env-file', file: rel, line: 1, message: 'Environment file committed to the repository; keep secrets in Sentinel env vars instead' });
    }
    if (!shouldScanContent(name)) continue;

    let stat;
    try { stat = fs.statSync(file); } catch { continue; }
    if (stat.size === 0 || stat.size > MAX_FILE_BYTES) continue;

    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    if (text.includes('\0')) continue; // binary

    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.length > MAX_LINE_LENGTH) continue;
      const seen = new Set();
      for (const r of SECRET_RULES) {
        if (!seen.has(r.rule) && r.re.test(line)) {
          seen.add(r.rule);
          push(blocking, { rule: r.rule, file: rel, line: i + 1, message: r.message });
        }
      }
      if (seen.size === 0) {
        const m = GENERIC_ASSIGNMENT.exec(line);
        if (m && !PLACEHOLDER.test(m[1]) && !PLACEHOLDER.test(line)) {
          push(warnings, { rule: 'hardcoded-credential', file: rel, line: i + 1, message: 'Possible hard-coded credential; use an environment variable' });
        }
      }
    }
  }
  return { blocking, warnings, scanned_files: state.files, truncated: state.truncated };
}

// Join Dockerfile continuation lines; keep the line number where each instruction starts.
function logicalDockerfileLines(text) {
  const out = [];
  let buf = null;
  const raw = text.split(/\r?\n/);
  for (let i = 0; i < raw.length; i++) {
    const trimmed = raw[i].trim();
    if (buf === null) {
      if (trimmed === '' || trimmed.startsWith('#')) continue;
      buf = { line: i + 1, text: '' };
    } else if (trimmed.startsWith('#')) {
      continue; // comment inside a continued instruction
    }
    if (trimmed.endsWith('\\')) {
      buf.text += `${trimmed.slice(0, -1)} `;
    } else {
      buf.text += trimmed;
      out.push(buf);
      buf = null;
    }
  }
  if (buf) out.push(buf);
  return out;
}

/**
 * Lint the Dockerfile at the repository root. Returns { blocking: [], warnings: [] }.
 */
function scanDockerfile(sourceDir) {
  const blocking = [];
  const warnings = [];
  const file = 'Dockerfile';
  const full = path.join(sourceDir, file);

  let text;
  try {
    const stat = fs.lstatSync(full);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) throw new Error('unreadable');
    text = fs.readFileSync(full, 'utf8');
  } catch {
    push(blocking, { rule: 'no-dockerfile', file, line: 0, message: 'No Dockerfile at the repository root; the build cannot run' });
    return { blocking, warnings };
  }

  const stages = new Set();
  let lastUser = null;
  let lastFromLine = 1;

  for (const { line, text: ins } of logicalDockerfileLines(text)) {
    const keyword = (ins.split(/\s+/)[0] || '').toUpperCase();

    if (keyword === 'FROM') {
      lastFromLine = line;
      lastUser = null; // USER resets per build stage
      const m = /^FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+(\S+))?/i.exec(ins);
      if (m) {
        const image = m[1];
        const base = image.split('/').pop();
        const isStageRef = stages.has(image.toLowerCase());
        if (m[2]) stages.add(m[2].toLowerCase());
        if (!isStageRef && image.toLowerCase() !== 'scratch' && !image.includes('$') && !base.includes('@')) {
          if (!base.includes(':') || base.toLowerCase().endsWith(':latest')) {
            push(warnings, { rule: 'unpinned-base-image', file, line, message: 'Base image is not pinned to a version tag (uses :latest)' });
          }
        }
      }
    } else if (keyword === 'USER') {
      lastUser = (ins.split(/\s+/)[1] || '').toLowerCase();
    }

    if (/\b(?:curl|wget)\b[^|]*\|\s*(?:sudo\s+)?(?:ba|z)?sh\b/i.test(ins)) {
      push(warnings, { rule: 'pipe-to-shell', file, line, message: 'Downloads and executes a script in one step (curl | sh)' });
    }
    if (/^ADD\s+(?:--\S+\s+)*https?:\/\//i.test(ins)) {
      push(warnings, { rule: 'remote-add', file, line, message: 'ADD from a remote URL; use a pinned download with a checksum instead' });
    }
    if (/\bcurl\b[^|;&]*\s(?:-k|--insecure)\b|\bwget\b[^|;&]*--no-check-certificate/i.test(ins)) {
      push(warnings, { rule: 'insecure-download', file, line, message: 'Disables TLS certificate verification for a download' });
    }
    if (keyword === 'COPY' || keyword === 'ADD') {
      // sources are every argument except flags (--chown=...) and the last one (the destination)
      const args = ins.split(/\s+/).slice(1).filter((a) => !a.startsWith('--'));
      const sources = args.slice(0, -1);
      const copiesEnv = sources.some((s) => {
        const base = s.split('/').pop();
        return ENV_FILE_NAME.test(base) && !ENV_TEMPLATE_SUFFIX.test(base);
      });
      if (copiesEnv) {
        push(warnings, { rule: 'copy-env-file', file, line, message: 'Copies an .env file into the image, which bakes secrets into it' });
      }
    }
    if (/\bchmod\s+(?:-R\s+)?0?777\b/.test(ins)) {
      push(warnings, { rule: 'chmod-777', file, line, message: 'Makes files world-writable (chmod 777)' });
    }
  }

  if (lastUser === null || ['root', '0', 'root:root', '0:0'].includes(lastUser)) {
    push(warnings, {
      rule: 'root-user',
      file,
      line: lastFromLine,
      message: 'Image runs as root unless a USER is set; Sentinel runs containers as uid 1000, so the app must work as a non-root user',
    });
  }
  return { blocking, warnings };
}

/**
 * Run all checks. Secrets and a missing Dockerfile are blocking; everything else is a warning.
 * Throws if sourceDir is not a directory.
 */
function runPreflight(sourceDir, { requireDockerfile = true } = {}) {
  let stat;
  try { stat = fs.statSync(sourceDir); } catch { stat = null; }
  if (!stat || !stat.isDirectory()) throw new Error(`Source directory not found: ${sourceDir}`);

  const secrets = scanSecrets(sourceDir);
  // Sentinel deploys itself through PM2 and has no Dockerfile; the Dockerfile checks do not apply.
  const docker = requireDockerfile ? scanDockerfile(sourceDir) : { blocking: [], warnings: [] };
  const blocking = [...docker.blocking, ...secrets.blocking];
  const warnings = [...docker.warnings, ...secrets.warnings];
  return {
    passed: blocking.length === 0,
    blocking,
    warnings,
    scanned_files: secrets.scanned_files,
    truncated: secrets.truncated,
    generated_at: new Date().toISOString(),
  };
}

const SECRET_RULE_NAMES = new Set(SECRET_RULES.map((r) => r.rule));
const MAX_FIELD = 120;
const MAX_REASON = 500;

// Cuts by code point, so a multi-byte character is never split.
function cut(text, max) {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
}

// Finding fields come from the scanned repository: one line of plain text, of bounded length. Besides control
// characters, zero-width, line/paragraph separator and bidi control characters are replaced, so a name cannot look
// different from what it is.
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g;
function clean(value) {
  return cut(String(value ?? '').replace(UNSAFE_CHARS, ' '), MAX_FIELD);
}

// " in <file>[:line]", or '' when the finding names no file.
function where(f) {
  const file = clean(f.file);
  if (!file) return '';
  return Number.isInteger(f.line) && f.line > 0 ? ` in ${file}:${f.line}` : ` in ${file}`;
}

// Category key and entry text per finding. Only rule, file, line, package and version are read, never `message`,
// so no scanned text reaches the reason.
function categorise(f) {
  if (SECRET_RULE_NAMES.has(f.rule)) return ['secret', `committed secret: ${clean(f.rule)}${where(f)}`];
  if (f.rule === 'no-dockerfile') return ['no-dockerfile', 'no Dockerfile at the repository root'];
  if (f.rule === 'vulnerable-dependency') {
    const version = clean(f.version);
    const what = f.package ? ` ${clean(f.package)}${version ? `@${version}` : ''}` : where(f);
    return ['vulnerable-dependency', `vulnerable dependency:${what}`];
  }
  return [`rule:${f.rule}`, `${clean(f.rule)}:${where(f)}`];
}

const CATEGORY_ORDER = ['secret', 'no-dockerfile', 'vulnerable-dependency'];

/**
 * The failure reason for a blocked deploy: each blocking category once, with its first finding and a count of the
 * rest. Known categories come first in a fixed order, then other rules in the order first seen.
 * Returns '' when the report has no blocking findings.
 */
function describeBlocking(report) {
  const blocking = report && Array.isArray(report.blocking) ? report.blocking : [];
  const groups = new Map();
  for (const f of blocking) {
    if (!f || typeof f !== 'object') continue;
    const [key, text] = categorise(f);
    const group = groups.get(key);
    if (group) group.more++;
    else groups.set(key, { text, more: 0 });
  }
  if (groups.size === 0) return '';
  const keys = [...CATEGORY_ORDER.filter((k) => groups.has(k)), ...[...groups.keys()].filter((k) => !CATEGORY_ORDER.includes(k))];
  const entries = keys.map((k) => {
    const { text, more } = groups.get(k);
    return more ? `${text} (+${more} more)` : text;
  });
  return cut(`Pre-flight Guard blocked this deployment: ${entries.join('; ')}`, MAX_REASON);
}

module.exports = { scanSecrets, scanDockerfile, runPreflight, describeBlocking };
