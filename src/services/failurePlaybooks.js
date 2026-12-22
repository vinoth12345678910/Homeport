
const appConfigService = require('./appConfigService');

function logText(autopsy) {
  return Array.isArray(autopsy?.log_tail) ? autopsy.log_tail.join('\n') : '';
}

function getExpectedPort(autopsy) {
  if (Number.isInteger(autopsy?.container_port)) return autopsy.container_port;
  try {
    const cfg = autopsy?.repo_name ? appConfigService.getAppConfig(autopsy.repo_name) : null;
    if (cfg && Number.isInteger(cfg.container_port)) return cfg.container_port;
  } catch {}
  return 3000;
}

const LISTEN_RE = /(?:listening|started|running|serving|bound)\s+(?:on|at)\s+(?:(?:https?:\/\/)?(?:[\w.-]+|\[::\]):|port\s+)(\d{2,5})\b/i;

function extractListeningPort(text) {
  const m = text.match(LISTEN_RE);
  if (!m) return null;
  const p = parseInt(m[1], 10);
  return p >= 1 && p <= 65535 ? p : null;
}

const MISSING_ENV_PATTERNS = [
  /process\.env\.([A-Z][A-Z0-9_]{1,})\s+(?:is\s+)?(?:undefined|missing|not\s+set|required)/,
  /KeyError:\s*['"]([A-Z][A-Z0-9_]{1,})['"]/,
  /(?:[Ff][Aa][Tt][Aa][Ll]|[Ee][Rr][Rr][Oo][Rr]):\s*([A-Z][A-Z0-9_]{2,})\s+[Ee]nv(?:ironment)?\s+[Vv]ar(?:iable)?\s+is\s+required/,
  /(?:[Mm]issing|[Rr]equired)\s+(?:required\s+)?[Ee]nv(?:ironment)?\s+[Vv]ar(?:iable)?[:\s'"]+([A-Z][A-Z0-9_]{1,})\b/,
  /[Ee]nv(?:ironment)?\s+[Vv]ar(?:iable)?\s+['"]?([A-Z][A-Z0-9_]{1,})['"]?\s+(?:is\s+)?(?:required|missing|not\s+set|undefined)/,
];

function extractMissingEnvVar(text) {
  for (const re of MISSING_ENV_PATTERNS) {
    const m = text.match(re);
    if (m && m[1]) return m[1];
  }
  return null;
}

const DB_PORTS = { 5432: 'PostgreSQL', 3306: 'MySQL', 6379: 'Redis', 27017: 'MongoDB' };
const DB_CONN_RE = /ECONNREFUSED[^\n]*:(5432|3306|6379|27017)\b|could not connect to server|Connection refused[^\n]*(?:postgres|mysql|redis|mongo)|password authentication failed for user|Access denied for user/i;
const MISSING_MOD_RE = /Cannot find module\s+['"]([^'"]+)['"]|ModuleNotFoundError:\s*No module named\s+['"]([^'"]+)['"]|\bERR_MODULE_NOT_FOUND\b/i;
const OOM_LOG_RE = /JavaScript heap out of memory|\bENOMEM\b|MemoryError|OOMKilled/i;
const PERM_RE = /\bEACCES\b|PermissionError|permission denied/i;

const RULES = [
  {
    id: 'out_of_memory',
    title: 'Out of memory',
    test: (a) => Boolean(a.oom_killed) || a.exit_code === 137 || a.reason === 'oom' || OOM_LOG_RE.test(logText(a)),
    explain: (a) => {
      const peak = a.metrics && a.metrics.mem_percent > 0 ? ` (last seen at ${a.metrics.mem_percent}% memory)` : '';
      return `The container exceeded its 512 MB memory limit${peak}. Increase the memory limit or check for memory leaks.`;
    },
    action: () => ({ type: 'raise_memory_limit', label: 'Raise memory limit', current_limit_mb: 512, suggested_limit_mb: 1024 }),
  },
  {
    id: 'port_mismatch',
    title: 'Port mismatch',
    test: (a) => {
      const text = logText(a);
      if (/\bEADDRINUSE\b/i.test(text)) return true;
      const listened = extractListeningPort(text);
      return listened !== null && listened !== getExpectedPort(a);
    },
    explain: (a) => {
      const text = logText(a);
      const expected = getExpectedPort(a);
      const listened = extractListeningPort(text);
      if (listened !== null && listened !== expected) {
        return `Your app listens on port ${listened}, but Homeport expects container port ${expected}.`;
      }
      return `Port ${expected} is already in use (EADDRINUSE) inside the container.`;
    },
    action: (a) => {
      const listened = extractListeningPort(logText(a));
      if (listened !== null && listened !== getExpectedPort(a)) {
        return { type: 'set_container_port', label: `Set container port to ${listened}`, port: listened };
      }
      return null;
    },
  },
  {
    id: 'database_unreachable',
    title: 'Database unreachable',
    test: (a) => DB_CONN_RE.test(logText(a)),
    explain: (a) => {
      const m = logText(a).match(DB_CONN_RE);
      const svc = m && m[1] ? `${DB_PORTS[m[1]]} (port ${m[1]})` : 'the database';
      return `The app could not connect to ${svc}. Verify the database host, credentials, and network access in your environment variables.`;
    },
    action: (a) => ({ type: 'open_env_page', label: 'Check database env vars', repo_name: a.repo_name }),
  },
  {
    id: 'missing_env_var',
    title: 'Missing environment variable',
    test: (a) => extractMissingEnvVar(logText(a)) !== null,
    explain: (a) => `Environment variable "${extractMissingEnvVar(logText(a))}" appears to be missing or unset.`,
    action: (a) => {
      const key = extractMissingEnvVar(logText(a));
      return { type: 'open_env_page', label: `Add variable ${key}`, repo_name: a.repo_name, key };
    },
  },
  {
    id: 'missing_module',
    title: 'Missing dependency or module',
    test: (a) => MISSING_MOD_RE.test(logText(a)),
    explain: (a) => {
      const m = logText(a).match(MISSING_MOD_RE);
      const mod = m && (m[1] || m[2]);
      return mod
        ? `Could not load module "${mod}". Check that it is listed in dependencies and installed during the Docker build.`
        : 'A required module was not found at runtime. Check your lockfile and Dockerfile build steps.';
    },
    action: () => null,
  },
  {
    id: 'permission_denied',
    title: 'Permission denied',
    test: (a) => PERM_RE.test(logText(a)),
    explain: () => 'Homeport runs containers as non-root uid 1000. Write temporary files to /tmp or grant uid 1000 ownership in the Dockerfile.',
    action: () => null,
  },
];

function diagnose(autopsy) {
  if (!autopsy || typeof autopsy !== 'object') return [];
  const matches = [];
  for (const rule of RULES) {
    try {
      if (!rule.test(autopsy)) continue;
      matches.push({
        id: rule.id,
        title: rule.title,
        explanation: rule.explain(autopsy),
        confidence: 'likely',
        action: rule.action ? rule.action(autopsy) : null,
      });
    } catch {
    }
  }
  return matches;
}

module.exports = { RULES, diagnose };
