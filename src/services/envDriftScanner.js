
const fs = require('fs');
const path = require('path');

const MAX_FILES = 5000;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_FINDINGS = 100;

const SKIP_DIRS = new Set(['.git', 'node_modules', 'vendor', 'dist', 'build', '.next', 'target', '__pycache__', '.venv', 'venv', 'coverage', 'test', 'tests', '__tests__', 'spec', 'e2e', 'cypress']);
const LANG_BY_EXT = { '.js': 'js', '.jsx': 'js', '.mjs': 'js', '.cjs': 'js', '.ts': 'js', '.tsx': 'js', '.py': 'py', '.go': 'go' };
const TEST_FILE = /(?:\.test\.|\.spec\.|_test\.go$|(?:^|\/)test_[^/]*\.py$|_test\.py$|(?:^|\/)conftest\.py$)/;

const WELL_KNOWN = new Set([
  'NODE_ENV', 'PORT', 'HOST', 'HOSTNAME', 'PATH', 'HOME', 'PWD', 'OLDPWD', 'USER', 'USERNAME', 'SHELL', 'LANG', 'LC_ALL', 'TZ', 'TERM',
  'TMPDIR', 'TEMP', 'TMP', 'CI', 'DEBUG', 'FORCE_COLOR', 'NO_COLOR', 'NODE_OPTIONS', 'NODE_PATH', 'PYTHONPATH', 'PYTHONUNBUFFERED',
  'PYTHONDONTWRITEBYTECODE', 'VIRTUAL_ENV', 'GOPATH', 'GOROOT', 'GOOS', 'GOARCH', 'GOFLAGS',
]);
const isIgnored = (name) => WELL_KNOWN.has(name) || /^npm_/.test(name);

const ID = '[A-Za-z_][A-Za-z0-9_]*';

function stripComments(text, lang) {
  const re = lang === 'py' ? /^\s*#/ : /^\s*(?:\/\/|\/\*|\*)/;
  return text.split('\n').map((l) => (re.test(l) ? '' : l)).join('\n');
}

function lineOf(text, index) {
  let n = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

function isGuarded(lang, src, index, endIndex) {
  const lineStart = src.lastIndexOf('\n', index - 1) + 1;
  const prefix = src.slice(lineStart, index);
  const after = src.slice(endIndex, endIndex + 24);
  const restOfLine = src.slice(endIndex).split('\n', 1)[0];
  const rest = src.slice(endIndex);

  if (lang === 'js') {
    if (/^[ \t]*(?:\|\||\?\?|&&|\?|===|!==|==|!=)/.test(after)) return true;
    if (/(?:!|\bif\s*\(\s*|\bwhile\s*\(\s*|&&\s*|\|\|\s*|Boolean\(\s*)$/.test(prefix)) return true;
    const decl = new RegExp(`(?:const|let|var)\\s+(${ID})\\s*=\\s*$`).exec(prefix);
    if (decl && /^\s*;?\s*(?:\/\/.*)?$/.test(restOfLine)) {
      const id = decl[1];
      return new RegExp(`(?:!\\s*${id}\\b|\\bif\\s*\\(\\s*${id}\\b|\\b${id}\\s*(?:\\|\\||&&|\\?\\?|\\?|===|!==|==|!=))`).test(rest);
    }
  } else if (lang === 'py') {
    if (/^\s*(?:or\b|and\b|==|!=|is\b)/.test(after)) return true;
    if (/(?:\bif|\belif|\bwhile|\bnot|\band|\bor)\s+$/.test(prefix)) return true;
    const decl = new RegExp(`(${ID})\\s*=\\s*$`).exec(prefix);
    if (decl && /^\s*(?:#.*)?$/.test(restOfLine)) {
      const id = decl[1];
      return new RegExp(`(?:\\bif\\s+(?:not\\s+)?${id}\\b|\\bnot\\s+${id}\\b|\\b${id}\\s+(?:is\\b|or\\b|and\\b|==|!=))`).test(rest);
    }
  } else if (lang === 'go') {
    if (/^\s*(?:==|!=)/.test(after)) return true;
    const decl = new RegExp(`(${ID})\\s*:?=\\s*$`).exec(prefix);
    if (decl && /^\s*(?:\/\/.*)?$/.test(restOfLine)) {
      const id = decl[1];
      return new RegExp(`(?:\\b${id}\\s*(?:==|!=)\\s*""|\\blen\\(\\s*${id}\\s*\\)\\s*(?:==|!=|>)\\s*0)`).test(rest);
    }
  }
  return false;
}

function extractEnvReads(text, extension) {
  const lang = LANG_BY_EXT[String(extension).toLowerCase()];
  if (!lang) return [];
  const src = stripComments(String(text), lang);
  const reads = [];
  const add = (name, index, required) => reads.push({ name, line: lineOf(src, index), required });

  if (lang === 'js') {
    for (const m of src.matchAll(new RegExp(`process\\.env\\.(${ID})`, 'g'))) {
      add(m[1], m.index, !isGuarded('js', src, m.index, m.index + m[0].length));
    }
    for (const m of src.matchAll(new RegExp(`process\\.env\\[\\s*(['"\`])(${ID})\\1\\s*\\]`, 'g'))) {
      add(m[2], m.index, !isGuarded('js', src, m.index, m.index + m[0].length));
    }
    for (const m of src.matchAll(/(?:const|let|var)\s*\{([^}]*)\}\s*=\s*process\.env\b/g)) {
      const open = m.index + m[0].indexOf('{') + 1;
      let offset = 0;
      for (const part of m[1].split(',')) {
        const idm = new RegExp(`^\\s*(${ID})`).exec(part);
        if (idm && !part.trim().startsWith('...')) add(idm[1], open + offset + part.indexOf(idm[1]), !part.includes('='));
        offset += part.length + 1;
      }
    }
  } else if (lang === 'py') {
    for (const m of src.matchAll(new RegExp(`os\\.environ\\[\\s*(['"])(${ID})\\1\\s*\\](\\s*=(?!=))?`, 'g'))) {
      if (!m[3]) add(m[2], m.index, true);
    }
    for (const m of src.matchAll(new RegExp(`os\\.(?:environ\\.get|getenv)\\(\\s*(['"])(${ID})\\1\\s*(,)?[^)]*\\)?`, 'g'))) {
      const hasDefault = !!m[3];
      add(m[2], m.index, !hasDefault && !isGuarded('py', src, m.index, m.index + m[0].length));
    }
  } else if (lang === 'go') {
    for (const m of src.matchAll(new RegExp(`os\\.Getenv\\(\\s*"(${ID})"\\s*\\)`, 'g'))) {
      add(m[1], m.index, !isGuarded('go', src, m.index, m.index + m[0].length));
    }
    for (const m of src.matchAll(new RegExp(`os\\.LookupEnv\\(\\s*"(${ID})"\\s*\\)`, 'g'))) add(m[1], m.index, false);
  }
  const guardedHere = new Set(reads.filter((r) => !r.required).map((r) => `${r.name}@${r.line}`));
  for (const r of reads) if (r.required && guardedHere.has(`${r.name}@${r.line}`)) r.required = false;
  return reads.sort((a, b) => a.line - b.line);
}

function dockerfileEnvNames(text) {
  const names = new Set();
  for (const raw of String(text).split(/\r?\n/)) {
    const m = /^\s*ENV\s+(.+)$/i.exec(raw);
    if (!m) continue;
    const rest = m[1].trim();
    if (new RegExp(`^${ID}=`).test(rest)) {
      for (const pair of rest.matchAll(new RegExp(`(?:^|\\s)(${ID})=`, 'g'))) names.add(pair[1]);
    } else {
      const first = new RegExp(`^(${ID})\\b`).exec(rest);
      if (first) names.add(first[1]);
    }
  }
  return names;
}

function readEnvFileNames(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const names = [];
  for (const line of text.split('\n')) {
    if (/^\s*#/.test(line)) continue;
    const m = new RegExp(`^\\s*(?:export\\s+)?(${ID})\\s*=`).exec(line);
    if (m) names.push(m[1]);
  }
  return names;
}

function* walk(root, state) {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) stack.push(full);
      } else if (e.isFile() && LANG_BY_EXT[path.extname(e.name).toLowerCase()] && !TEST_FILE.test(full)) {
        if (state.files >= MAX_FILES) { state.truncated = true; return; }
        state.files += 1;
        yield full;
      }
    }
  }
}

function skipped(reason) {
  return { warnings: [{ rule: 'env-drift-skipped', file: '', line: 0, message: `Env drift check skipped: ${reason}` }], reads: 0, missing: [], skipped: reason };
}

function scanEnvDrift(sourceDir, setVariableNames = []) {
  try {
    const set = new Set(setVariableNames);
    for (const f of ['Dockerfile']) {
      try { for (const n of dockerfileEnvNames(fs.readFileSync(path.join(sourceDir, f), 'utf8'))) set.add(n); } catch {}
    }

    const byName = new Map();
    let readCount = 0;
    const state = { files: 0, truncated: false };
    for (const full of walk(sourceDir, state)) {
      let text;
      try {
        if (fs.statSync(full).size > MAX_FILE_BYTES) continue;
        text = fs.readFileSync(full, 'utf8');
      } catch { continue; }
      const rel = path.relative(sourceDir, full);
      for (const r of extractEnvReads(text, path.extname(full))) {
        readCount += 1;
        const cur = byName.get(r.name);
        if (!cur) byName.set(r.name, { required: r.required, file: rel, line: r.line });
        else if (r.required && !cur.required) byName.set(r.name, { required: true, file: rel, line: r.line });
      }
    }

    const missingEntries = [...byName.entries()]
      .filter(([name, info]) => info.required && !set.has(name) && !isIgnored(name))
      .sort((a, b) => a[0].localeCompare(b[0]));
    const warnings = missingEntries.slice(0, MAX_FINDINGS).map(([name, info]) => ({
      rule: 'missing-env-var',
      file: info.file,
      line: info.line,
      message: `${name} is read at ${info.file}:${info.line} but is not set for this app`,
      name,
    }));
    if (state.truncated) warnings.push({ rule: 'env-drift-truncated', file: '', line: 0, message: `Only the first ${MAX_FILES} source files were scanned` });
    return { warnings, reads: readCount, missing: missingEntries.map(([n]) => n), skipped: null };
  } catch (err) {
    return skipped((err && err.message) || 'error');
  }
}

function mergeIntoReport(report, drift) {
  report.warnings.push(...drift.warnings);
  report.env_drift = { reads: drift.reads, missing: drift.missing, skipped: drift.skipped };
  return report;
}

module.exports = { extractEnvReads, dockerfileEnvNames, readEnvFileNames, scanEnvDrift, mergeIntoReport };
