const dotenv = require('dotenv');
const fs = require('fs');
const path = require('path');

dotenv.config();
require('./services/legacyNames').adoptEnv();

require('./services/defaults').applyDefaults();

if (!process.env.GITHUB_WEBHOOK_SECRET) {
  console.error('FATAL: GITHUB_WEBHOOK_SECRET environment variable is required');
  process.exit(1);
}

const reposBasePath = process.env.REPOS_BASE_PATH || path.resolve(__dirname, '..', 'repos');
const scriptsPath = process.env.SCRIPTS_PATH || path.resolve(__dirname, '..', 'scripts');

if (!fs.existsSync(reposBasePath)) {
  console.error(`FATAL: REPOS_BASE_PATH directory does not exist: ${reposBasePath}`);
  process.exit(1);
}

if (!fs.existsSync(scriptsPath)) {
  console.error(`FATAL: SCRIPTS_PATH directory does not exist: ${scriptsPath}`);
  process.exit(1);
}

if (!process.env.HOMEPORT_API_KEY) {
  console.error('FATAL: HOMEPORT_API_KEY environment variable is required');
  process.exit(1);
}

const config = {
  PORT: parseInt(process.env.PORT, 10) || 3000,
  HOST: process.env.HOMEPORT_HOST || '127.0.0.1',
  GITHUB_WEBHOOK_SECRET: process.env.GITHUB_WEBHOOK_SECRET,
  HOMEPORT_API_KEY: process.env.HOMEPORT_API_KEY,
  REPOS_BASE_PATH: reposBasePath,
  SCRIPTS_PATH: scriptsPath,
  DATA_PATH: process.env.DATA_PATH || path.join(__dirname, '../data'),
  BACKEND_URL: process.env.BACKEND_URL || `http://localhost:${parseInt(process.env.PORT, 10) || 3000}`,
  get BASE_DOMAIN() { return require('./services/settingsService').baseDomain(); },
};

module.exports = config;
