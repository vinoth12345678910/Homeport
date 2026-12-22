// Refuses requests whose Host header is not one of ours (DNS-rebinding and host-header attacks).
//
// Allowed: localhost and this machine's own addresses (any port), the base domain (unless an app uses it) and the dashboard host ("homeport.<base domain>")
// once a domain is set up, and anything in ALLOWED_HOSTS (comma-separated, for example an IP or an extra name).

const net = require('net');
const os = require('os');
const { dashboardHosts } = require('../services/legacyNames');
const settingsService = require('../services/settingsService');

const LOCAL = ['localhost', '127.0.0.1', '[::1]'];

const bracketed = (host) => (net.isIPv6(host) ? `[${host}]` : host);

function allowedNames() {
  const names = new Set(LOCAL);
  for (const { address } of Object.values(os.networkInterfaces()).flat()) names.add(bracketed(address));
  for (const h of (process.env.ALLOWED_HOSTS || '').split(',')) if (h.trim()) names.add(bracketed(h.trim().toLowerCase()));
  try { names.add(new URL(process.env.PUBLIC_URL).hostname.toLowerCase()); } catch { /* not set */ }
  let base = '';
  try { base = settingsService.baseDomain(); } catch { base = ''; }
  if (base) {
    for (const host of dashboardHosts(base)) names.add(host);
    let taken = false;
    try { taken = require('../services/domainService').isServed(base); } catch { /* the database is not ready */ }
    if (!taken) names.add(base); // once an app is served at the base domain, that name is the app's
  }
  return names;
}

function hostValidation(req, res, next) {
  const host = req.headers['host'];
  if (!host) {
    return res.status(400).json({ message: 'Host header required' });
  }
  const lower = host.toLowerCase();
  const hostname = lower.startsWith('[') ? lower.slice(0, lower.indexOf(']') + 1) : lower.split(':')[0];
  const names = allowedNames();
  if (!names.has(lower) && !names.has(hostname)) {
    return res.status(400).json({ message: 'This server does not answer to that address. Add it to ALLOWED_HOSTS to allow it.' });
  }
  next();
}

module.exports = hostValidation;
module.exports.allowedNames = allowedNames;
