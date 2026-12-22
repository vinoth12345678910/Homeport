const app = require('./src/app');
const config = require('./src/config');

process.on('uncaughtException', (err) => {
  console.error(`FATAL: Uncaught exception - ${err.message}`);
  console.error(err.stack);
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  console.error(`ERROR: Unhandled rejection - ${reason.message || reason}`);
  if (reason.stack) console.error(reason.stack);
});

let server;
let monitorChild = null;
let shuttingDown = false;

function startMonitors() {
  if (process.env.ENABLE_MONITORS === '0' || process.env.NODE_ENV === 'test') return;
  const fs = require('fs');
  const path = require('path');
  const { spawn } = require('child_process');
  const script = path.join(config.SCRIPTS_PATH, 'start-monitors.sh');
  if (!fs.existsSync(script)) return;
  const bashBin = process.platform === 'win32' ? (process.env.BASH_BIN || 'bash') : 'bash';
  const env = {
    ...process.env,
    REPOS_DIR: config.REPOS_BASE_PATH,
    DATA_PATH: config.DATA_PATH,
    SCRIPTS_PATH: config.SCRIPTS_PATH,
    BACKEND_URL: config.BACKEND_URL,
    HOMEPORT_API_KEY: config.HOMEPORT_API_KEY,
  };
  try {
    monitorChild = spawn(bashBin, ['./start-monitors.sh'], {
      cwd: config.SCRIPTS_PATH,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    console.warn(`Background monitor not started: ${err.message}`);
    return;
  }
  monitorChild.stdout.on('data', (d) => {
    for (const line of String(d).split(/\r?\n/).filter(Boolean)) console.log(`[monitor] ${line}`);
  });
  monitorChild.stderr.on('data', (d) => {
    for (const line of String(d).split(/\r?\n/).filter(Boolean)) console.warn(`[monitor] ${line}`);
  });
  monitorChild.on('error', (err) => {
    console.warn(`Background monitor error: ${err.message}`);
    monitorChild = null;
  });
  monitorChild.on('exit', (code) => {
    monitorChild = null;
    if (!shuttingDown && code !== 0) {
      setTimeout(startMonitors, 5000).unref();
    }
  });
  monitorChild.unref();
}

function shutdown(signal) {
  shuttingDown = true;
  console.log(`Received ${signal}, shutting down gracefully...`);
  if (monitorChild) { try { monitorChild.kill('SIGTERM'); } catch {} monitorChild = null; }
  try { require('./src/services/tunnelService').stopAllForShutdown(); } catch {}
  try { require('./src/services/nodeTunnel').stop(); } catch {}
  try { require('./src/services/centralService').stopHeartbeat(); } catch {}
  server.close(() => {
    console.log('Server closed');
    process.exit(0);
  });
  setTimeout(() => {
    console.error('Forced shutdown after timeout');
    process.exit(1);
  }, 10000);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

function cleanupStaleDeployments() {
  try {
    const cleaned = require('./src/services/deploymentService').failStale({ idleMs: 15 * 60000 });
    if (cleaned > 0) {
      console.log(`Cleaned ${cleaned} stale deployment(s)`);
    }
  } catch (err) {
    console.error('Stale deployment cleanup failed:', err.message);
  }
}

try {
  const info = require('./src/services/encryption').keyInfo();
  console.log(`Encryption keyring: ${info.file}${info.created ? ' (created now; back this file up)' : ''}, active key version ${info.active}${info.source === 'env' ? ' (ENCRYPTION_KEY)' : ''}`);
} catch (err) {
  console.error(`FATAL: ${err.message}`);
  process.exit(1);
}

function start() {
  // First: anything that logs would start a new file next to the old one
  try { require('./src/services/legacyNames').adoptLogs(config.REPOS_BASE_PATH); } catch (err) { console.warn(`Old logs not renamed: ${err.message}`); }
  cleanupStaleDeployments();
  setInterval(cleanupStaleDeployments, 300000);
  require('./src/services/canaryService').startWatcher();
  require('./src/services/tunnelService').startAll().catch(() => {});
  try { require('./src/services/domainService').readdressOnBoot(); } catch (err) { console.warn(`Addresses not updated: ${err.message}`); }
  // Docker install: give apps deployed before nginx was in the image their server block, then start the tunnel
  require('./src/services/domainService').reconcileNginx().catch(() => []).then(() => require('./src/services/cloudflareService').startOnBoot()).catch(() => {});
  try { require('./src/services/centralService').startHeartbeat(); } catch {}
  require('./src/services/nodeLogService').startCollector();

  try { require('./src/services/quarantineService').reapplyAll(); } catch {}

  startMonitors();

  server = app.listen(config.PORT, config.HOST, (err) => {
    if (err) {
      console.error(`FATAL: Failed to start server on port ${config.PORT} - ${err.message}`);
      process.exit(1);
    }
    console.log(`Homeport backend running on ${config.HOST}:${config.PORT}`);
    const code = require('./src/services/setupCode').current();
    if (code) console.log(`Setup code for the owner account: ${code}`);
    if (process.send) process.send('ready');
  });
}

start();
