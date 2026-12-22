
const MASK = '[REDACTED]';

const TOKEN_PATTERNS = [
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  /\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
];

const PRIVATE_KEY_BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;
const BEARER = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi;
const URL_CREDENTIALS = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi;
const KEY_VALUE = /\b([A-Za-z0-9_.-]*(?:password|passwd|secret|token|api[_-]?key|apikey|private[_-]?key|access[_-]?key|credential)[A-Za-z0-9_.-]*)(\s*["']?\s*[=:]\s*)(?:"[^"]*"|'[^']*'|[^\s,;&"']+)/gi;

const MIN_SECRET_LENGTH = 6;

function cleanSecrets(secretValues) {
  if (!Array.isArray(secretValues)) return [];
  const seen = new Set();
  for (const v of secretValues) {
    if (typeof v === 'string' && v.length >= MIN_SECRET_LENGTH) seen.add(v);
  }
  return [...seen].sort((a, b) => b.length - a.length);
}

function redactLine(line, secretValues = []) {
  if (typeof line !== 'string' || line.length === 0) return line;
  try {
    let out = line;
    for (const secret of cleanSecrets(secretValues)) {
      out = out.split(secret).join(MASK);
    }
    out = out.replace(PRIVATE_KEY_BLOCK, '[REDACTED PRIVATE KEY]');
    out = out.replace(URL_CREDENTIALS, `$1${MASK}@`);
    out = out.replace(BEARER, `$1${MASK}`);
    for (const re of TOKEN_PATTERNS) out = out.replace(re, MASK);
    out = out.replace(KEY_VALUE, `$1$2${MASK}`);
    return out;
  } catch {
    return MASK;
  }
}

function redactLines(lines, secretValues = []) {
  if (!Array.isArray(lines)) return [];
  return lines.map((l) => redactLine(l, secretValues));
}

module.exports = { redactLine, redactLines, MASK };
