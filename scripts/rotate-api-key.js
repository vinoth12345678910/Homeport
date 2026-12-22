#!/usr/bin/env node
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { adoptEnv, adoptSecrets } = require('../src/services/legacyNames');
require('dotenv').config({ quiet: true, path: path.join(__dirname, '..', '.env') });
adoptEnv();

const NAME = 'HOMEPORT_API_KEY';
if (process.env[NAME]) {
  console.error(`${NAME} is set in the environment (or .env). Change it there and restart the server.`);
  process.exit(1);
}
const file = path.join(process.env.DATA_PATH || path.join(__dirname, '..', 'data'), 'secrets.json');
const secrets = JSON.parse(fs.readFileSync(file, 'utf8'));
adoptSecrets(secrets);
secrets[NAME] = crypto.randomBytes(32).toString('hex');
fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(secrets, null, 2)}\n`, { mode: 0o600 });
fs.renameSync(`${file}.tmp`, file);
console.log(`New server key saved in ${file}. Restart the server and its monitors (PM2: pm2 restart all). The old key stops working then.`);
