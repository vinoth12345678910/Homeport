const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-audit-'));
const REPOS = path.join(TMP, 'repos'); fs.mkdirSync(REPOS);
const DATA = path.join(TMP, 'data'); fs.mkdirSync(DATA);
Object.assign(process.env, {
  REPOS_BASE_PATH: REPOS, DATA_PATH: DATA, SCRIPTS_PATH: path.resolve(__dirname, '../../scripts'),
  GITHUB_WEBHOOK_SECRET: 'x', SENTINEL_API_KEY: 'test-key-aaaaaaaaaaaaaaaa',
  AUDIT_CHAIN_KEY: 'unit-test-chain-key-0123456789',
});
delete process.env.AUDIT_CHAIN;

const { getDb } = require('../../src/db');
const auditLogService = require('../../src/services/auditLogService');
const auditChain = require('../../src/services/auditChain');
const app = require('../../src/app');
delete process.env.AUDIT_CHAIN;

const KEY = process.env.SENTINEL_API_KEY;
const db = getDb();
const rows = () => db.prepare('SELECT * FROM audit_log ORDER BY id').all();
const user = { id: 1, username: 'alice' };
const tests = [];
const t = (name, fn) => tests.push([name, fn]);
let base; let server;
const call = (url, key = KEY) => fetch(base + url, { headers: key ? { 'x-api-key': key } : {} });

t('switch off: rows are written exactly as before, with no hash', () => {
  auditLogService.log(user, 'app.create', 'app', 'one', { a: 1 });
  auditLogService.log(user, 'app.create', 'app', 'two');
  const r = rows();
  assert.strictEqual(r.length, 2);
  assert.ok(r.every((x) => x.hash === null && x.prev_hash === null));
});

t('switch on: the existing rows are chained first, then new rows extend the chain', () => {
  process.env.AUDIT_CHAIN = '1';
  auditLogService.log(user, 'app.delete', 'app', 'one', { why: 'test' });
  const r = rows();
  assert.strictEqual(r.length, 3);
  assert.ok(r.every((x) => /^[a-f0-9]{64}$/.test(x.hash)), 'old rows were migrated');
  assert.strictEqual(r[0].prev_hash, auditChain.GENESIS);
  assert.strictEqual(r[1].prev_hash, r[0].hash);
  assert.strictEqual(r[2].prev_hash, r[1].hash);
  const v = auditChain.verifyChain();
  assert.deepStrictEqual([v.intact, v.checked, v.first_broken_id, v.head_hash], [true, 3, null, r[2].hash]);
});

t('hashes are deterministic HMACs of the previous hash plus the row, and depend on the key', () => {
  const r = rows()[2];
  const again = auditChain.computeEntryHash(r.prev_hash, r, process.env.AUDIT_CHAIN_KEY);
  assert.strictEqual(again, r.hash);
  assert.notStrictEqual(auditChain.computeEntryHash(r.prev_hash, r, 'another-key-another-key'), r.hash);
});

t('editing a row is detected, and the report names that row', () => {
  for (let i = 0; i < 3; i++) auditLogService.log(user, 'env.update', 'app', `x${i}`);
  const target = rows()[3];
  db.prepare("UPDATE audit_log SET username = 'mallory' WHERE id = ?").run(target.id);
  const v = auditChain.verifyChain();
  assert.strictEqual(v.intact, false);
  assert.strictEqual(v.first_broken_id, target.id);
  assert.ok(/altered/.test(v.reason));
  db.prepare("UPDATE audit_log SET username = 'alice' WHERE id = ?").run(target.id);
  assert.strictEqual(auditChain.verifyChain().intact, true);
});

t('deleting a row from the middle is detected at the next row', () => {
  const all = rows();
  const victim = all[2];
  const saved = { ...victim };
  db.prepare('DELETE FROM audit_log WHERE id = ?').run(victim.id);
  const v = auditChain.verifyChain();
  assert.strictEqual(v.intact, false);
  assert.strictEqual(v.first_broken_id, all[3].id);
  assert.ok(/removed or changed/.test(v.reason));
  db.prepare(`INSERT INTO audit_log (id, user_id, username, action, resource_type, resource_id, details, ip_address, created_at, prev_hash, hash)
    VALUES (@id, @user_id, @username, @action, @resource_type, @resource_id, @details, @ip_address, @created_at, @prev_hash, @hash)`).run(saved);
  assert.strictEqual(auditChain.verifyChain().intact, true, 'restoring the row repairs the chain');
});

t('a row injected without a hash inside the chain is detected', () => {
  const info = db.prepare("INSERT INTO audit_log (username, action) VALUES ('mallory', 'backdated')").run();
  const v = auditChain.verifyChain();
  assert.strictEqual(v.intact, false);
  assert.strictEqual(v.first_broken_id, Number(info.lastInsertRowid));
  db.prepare('DELETE FROM audit_log WHERE id = ?').run(info.lastInsertRowid);
  assert.strictEqual(auditChain.verifyChain().intact, true);
});

t('rewriting a row AND recomputing the later hashes needs the key: a wrong key does not verify', () => {
  const saved = process.env.AUDIT_CHAIN_KEY;
  process.env.AUDIT_CHAIN_KEY = 'attacker-guess-attacker-guess';
  assert.strictEqual(auditChain.verifyChain().intact, false);
  process.env.AUDIT_CHAIN_KEY = saved;
  assert.strictEqual(auditChain.verifyChain().intact, true);
});

t('deleting the NEWEST rows is invisible to the chain itself, but a saved head hash catches it', () => {
  const head = auditChain.verifyChain().head_hash;
  assert.strictEqual(auditChain.verifyChain(head).head_matches, true);
  const last = rows().pop();
  db.prepare('DELETE FROM audit_log WHERE id = ?').run(last.id);
  assert.strictEqual(auditChain.verifyChain().intact, true, 'honest limit: the chain alone cannot see this');
  const v = auditChain.verifyChain(head);
  assert.strictEqual(v.intact, false);
  assert.strictEqual(v.head_matches, false);
  assert.ok(/missing/.test(v.reason));
});

t('fail open: with no usable key, logging still works (plain insert) and nothing throws', () => {
  const saved = process.env.AUDIT_CHAIN_KEY;
  delete process.env.AUDIT_CHAIN_KEY;
  const before = rows().length;
  const errors = console.error; console.error = () => {};
  try { auditLogService.log(user, 'app.update', 'app', 'k'); } finally { console.error = errors; }
  assert.strictEqual(rows().length, before + 1);
  assert.strictEqual(rows().pop().hash, null);
  assert.throws(() => auditChain.verifyChain(), /AUDIT_CHAIN_KEY/);
  process.env.AUDIT_CHAIN_KEY = saved;
});

t('API: GET /audit-log/verify is admin only, reports the result, and says so when the switch is off', async () => {
  assert.strictEqual((await call('/audit-log/verify', null)).status, 401);
  const rep = await (await call('/audit-log/verify')).json();
  assert.strictEqual(rep.enabled, true);
  assert.strictEqual(rep.intact, false, 'the unchained plain row inserted in the previous test breaks the chain: it is flagged');
  assert.ok(Number.isInteger(rep.first_broken_id));
  const bad = await (await call('/audit-log/verify?head=not-a-hash')).json();
  assert.strictEqual(bad.enabled, true, 'a malformed head is ignored, not an error');
  delete process.env.AUDIT_CHAIN;
  const off = await (await call('/audit-log/verify')).json();
  assert.strictEqual(off.enabled, false);
});

t('existing audit endpoints still work', async () => {
  assert.strictEqual((await call('/audit-log')).status, 200);
  assert.strictEqual((await call('/audit-log/stats')).status, 200);
});

(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}\n     ${e.message}`); }
  }
  server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  if (failed) { console.error(`${failed} test(s) failed`); process.exit(1); }
  console.log('all auditChain tests passed');
  process.exit(0);
})();
