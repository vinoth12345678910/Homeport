#!/usr/bin/env node
// Lost the phone and the backup codes? Turn phone-code sign-in off for one person. Works only on the server itself.
//   node scripts/reset-2fa.js <username>
process.chdir(require('path').join(__dirname, '..')); // where .env is
require('../src/config');
const { getDb } = require('../src/db');
const user = getDb().prepare('SELECT id, username FROM users WHERE username = ? OR email = ?').get(process.argv[2], process.argv[2]);
if (!user) { console.error('Usage: node scripts/reset-2fa.js <username>  (no such user)'); process.exit(1); }
if (!require('../src/services/twoFactorService').disable(user.id)) { console.log(`${user.username} does not use phone codes`); process.exit(0); }
const logged = () => getDb().prepare("SELECT COUNT(*) AS c FROM audit_log WHERE action = 'member.2fa_reset' AND resource_id = ?").get(String(user.id)).c;
const before = logged();
require('../src/services/auditLogService').log(null, 'member.2fa_reset', 'user', user.id, { username: user.username, via: 'server' });
console.log(`Phone codes are off for ${user.username}. The password is unchanged.`);
if (logged() <= before) { console.error('Warning: this could not be written to the activity log.'); process.exit(1); }
