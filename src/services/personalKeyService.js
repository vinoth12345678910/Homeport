// One API key per person, for scripts. It is made on request, shown once, stored as a hash, and deleted when the
// password changes or phone codes are turned on.
const { getDb } = require('../db');
const authService = require('./authService');

function create(userId) {
  const key = authService.generateApiKey();
  const { changes } = getDb().prepare("UPDATE users SET api_key = ?, api_key_created_at = datetime('now') WHERE id = ?").run(authService.hashToken(key), userId);
  return changes ? key : null;
}

function remove(userId) {
  return getDb().prepare('UPDATE users SET api_key = NULL, api_key_created_at = NULL WHERE id = ? AND api_key IS NOT NULL').run(userId).changes === 1;
}

function status(userId) {
  const row = getDb().prepare('SELECT api_key IS NOT NULL AS active, api_key_created_at FROM users WHERE id = ?').get(userId);
  return { active: !!(row && row.active), created_at: (row && row.api_key_created_at) || null };
}

module.exports = { create, remove, status };
