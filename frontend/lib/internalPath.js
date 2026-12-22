/** The path when it stays on this site, else null. Browsers drop tabs and line breaks from an address, so let them read it. */
export function internalPath(path, origin = window.location.origin) {
  if (typeof path !== 'string' || !path.startsWith('/')) return null
  try {
    const url = new URL(path, origin)
    return url.origin === origin && !url.pathname.startsWith('//') ? url.pathname + url.search : null
  } catch { return null }
}
