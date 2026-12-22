// The variables of a pasted .env file as [{ key, value }], and the numbers of the lines that could not be used.
export function parseEnv(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  const vars = new Map()
  const badLines = []
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim()
    if (!line || line.startsWith('#')) continue
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line)
    if (!m) { badLines.push(i + 1); continue }
    const value = m[2].trim()
    const quoted = /^(['"])(.*?)\1\s*(?:#.*)?$/.exec(value)
    const opens = !quoted && /^(['"])(?!.*\1)/.exec(value)
    const end = opens ? lines.findIndex((l, j) => j > i && l.trimEnd().endsWith(opens[1])) : -1
    if (end !== -1) { // a value over several lines is not supported
      while (i < end) { badLines.push(i + 1); i += 1 }
      badLines.push(end + 1)
      continue
    }
    vars.set(m[1], quoted ? quoted[2] : m[2].replace(/\s+#.*$/, '').trim())
  }
  return { vars: [...vars].map(([key, value]) => ({ key, value })), badLines }
}

/** New rows win over old ones with the same name; an empty new value never wipes a typed one. */
export function mergeVars(rows, added) {
  const merged = new Map(rows.filter(r => r.key.trim()).map(r => [r.key.trim(), r.value]))
  for (const { key, value } of added) if (value || !merged.has(key)) merged.set(key, value)
  const unnamed = rows.filter(r => !r.key.trim() && r.value)
  return [...[...merged].map(([key, value]) => ({ key, value })), ...unnamed]
}

export function toEnvObject(rows) {
  return Object.fromEntries(rows.filter(r => r.key.trim() && r.value !== '').map(r => [r.key.trim(), r.value]))
}
