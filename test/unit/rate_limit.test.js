const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'hp-rate-'));
for (const d of ['repos', 'data']) fs.mkdirSync(path.join(TMP, d));
Object.assign(process.env, { REPOS_BASE_PATH: path.join(TMP, 'repos'), DATA_PATH: path.join(TMP, 'data'), SCRIPTS_PATH: path.resolve(__dirname, '../../scripts'), GITHUB_WEBHOOK_SECRET: 'x', HOMEPORT_API_KEY: 'test-key-aaaaaaaaaaaaaaaa' });
delete process.env.API_RATE_LIMIT_MAX;
const { getDb } = require('../../src/db');
const { startSession } = require('../../src/services/authService');
const app = require('../../src/app');

(async () => {
  const people = ['olivia', 'dave'].map((username) => {
    const id = Number(getDb().prepare("INSERT INTO users (username, email, password_hash, role) VALUES (?, ?, 'x', 'owner')").run(username, `${username}@example.test`).lastInsertRowid);
    return { Authorization: `Bearer ${startSession({ id, username, role: 'owner' }).accessToken}` };
  });
  const server = app.listen(0, '127.0.0.1'); await new Promise((r) => server.once('listening', r));
  const refused = async (count, url, headers) => {
    let n = 0;
    for (let i = 0; i < count; i += 1) { const r = await fetch(`http://127.0.0.1:${server.address().port}${url}`, { headers }); await r.arrayBuffer(); if (r.status === 429) n += 1; }
    return n;
  };
  let failed = 0;
  const t = async (name, fn) => { try { await fn(); console.log(`ok   ${name}`); } catch (err) { failed += 1; console.log(`FAIL ${name}\n     ${err.message} ${(err.cause && err.cause.message) || ''}`); } };
  await t('two people behind one address (Docker) can each have several tabs open', async () => {
    assert.deepStrictEqual([await refused(250, '/apps', people[0]), await refused(250, '/apps', people[1])], [0, 0]);
  });
  await t('one person still has a limit', async () => assert.strictEqual(await refused(100, '/apps', people[0]), 50));
  await t('somebody who is not signed in keeps the strict one', async () => assert.strictEqual(await refused(70, '/auth/signup-status', {}), 10));
  console.log(failed ? `${failed} failed` : 'all rate_limit tests passed'); process.exit(failed ? 1 : 0);
})();
