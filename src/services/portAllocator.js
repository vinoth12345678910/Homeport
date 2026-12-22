
const fs = require('fs');
const net = require('net');
const { execFile } = require('child_process');
const path = require('path');
const config = require('../config');
const appConfigService = require('./appConfigService');

const START = 4000;
const MAX_TRIES = 2000;

function isFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen({ port, host: '0.0.0.0', exclusive: true });
  });
}

function reservedPorts(exceptRepo) {
  const used = new Set([config.PORT]);
  for (const c of appConfigService.getAllAppConfigs()) {
    if (c.host_port && c.repo_name !== exceptRepo) used.add(Number(c.host_port));
    for (const p of Object.values(c.previews || {})) if (p && p.host_port) used.add(Number(p.host_port));
  }
  return used;
}

function dockerPublishedPorts() {
  return new Promise((resolve) => {
    execFile('docker', ['ps', '--format', '{{.Ports}}'], { timeout: 4000 }, (err, stdout) => {
      const ports = new Set();
      if (!err) for (const m of String(stdout).matchAll(/:(\d+)(?:-(\d+))?->/g)) {
        const from = Number(m[1]); const to = m[2] ? Number(m[2]) : from;
        for (let p = from; p <= Math.min(to, from + 200); p++) ports.add(p);
      }
      resolve(ports);
    });
  });
}

const inFlight = new Set();

async function allocatePort(repoName, { start = START, isPortFree = isFree, publishedPorts = dockerPublishedPorts } = {}) {
  const used = reservedPorts(repoName);
  for (const p of await publishedPorts()) used.add(p);
  for (let port = Math.max(start, START), i = 0; i < MAX_TRIES && port <= 65535; port++, i++) {
    if (used.has(port) || inFlight.has(port)) continue;
    inFlight.add(port);
    if (await isPortFree(port)) {
      setTimeout(() => inFlight.delete(port), 5000).unref();
      return port;
    }
    inFlight.delete(port);
  }
  throw new Error('No free host port available');
}

function reusablePreviewPort(repoName, slug) {
  try {
    const file = path.join(config.REPOS_BASE_PATH, repoName, 'previews', slug, 'host_port.txt');
    const port = Number(fs.readFileSync(file, 'utf8').trim());
    if (!Number.isInteger(port) || port < START || port > 65535) return null;
    const others = reservedPorts(repoName);
    return others.has(port) ? null : port;
  } catch { return null; }
}

/** Tests: drop the few-second holds on ports just handed out. */
const _forgetInFlight = () => inFlight.clear();

module.exports = { _forgetInFlight, allocatePort, reusablePreviewPort, isFree, reservedPorts, START };
