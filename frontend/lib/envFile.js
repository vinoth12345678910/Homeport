// The variables of a pasted .env file as [{ key, value }], and the numbers of the lines that are not NAME=value.
export function parseEnv(text) {
  const vars = new Map()
  const badLines = []
  let open = null // inside a quoted value of several lines, which is not supported
  text.replace(/^\uFEFF/, '').split(/\r?\n/).forEach((raw, i) => {
    if (open) { if (raw.includes(open)) open = null; return }
    const line = raw.trim()
    if (!line || line.startsWith('#')) return
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line)
    if (!m) { badLines.push(i + 1); return }
    const value = m[2].trim()
    const quoted = /^(['"])(.*)\1\s*(?:#.*)?$/.exec(value)
    if (!quoted && /^(['"])(?!.*\1)/.test(value)) { open = value[0]; badLines.push(i + 1); return }
    vars.set(m[1], quoted ? quoted[2] : m[2].replace(/\s+#.*$/, '').trim())
  })
  return { vars: [...vars].map(([key, value]) => ({ key, value })), badLines }
}

/** New rows win over old ones with the same name; an empty new value never wipes a typed one. */
export function mergeVars(rows, added) {
  const merged = new Map(rows.filter(r => r.key.trim()).map(r => [r.key.trim(), r.value]))
  for (const { key, value } of added) if (value || !merged.has(key)) merged.set(key, value)
  return [...merged].map(([key, value]) => ({ key, value }))
}

export function toEnvObject(rows) {
  return Object.fromEntries(rows.filter(r => r.key.trim() && r.value !== '').map(r => [r.key.trim(), r.value]))
}
