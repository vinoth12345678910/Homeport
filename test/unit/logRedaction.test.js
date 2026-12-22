const assert = require('assert');
const { redactLine, redactLines, MASK } = require('../../src/services/logRedaction');

let failed = 0;
function t(name, fn) {
  try { fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}\n     ${e.message}`); }
}

const AWS = 'AKIA' + 'IOSFODNN7EXAMPLE';
const KEY_HEADER = '-----BEGIN RSA ' + 'PRIVATE KEY-----';

t('masks AWS key', () => {
  assert.ok(!redactLine(`key ${AWS} end`).includes(AWS));
});
t('masks GitHub token', () => {
  const tok = 'ghp_' + 'a'.repeat(36);
  assert.ok(!redactLine(`clone https://x/${tok}`).includes(tok));
});
t('masks JWT', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk123456';
  assert.ok(!redactLine(`seen ${jwt}`).includes(jwt));
});
t('masks key=value and quoted json values', () => {
  assert.strictEqual(redactLine('DB_PASSWORD=hunter2hunter2'), `DB_PASSWORD=${MASK}`);
  assert.ok(!redactLine('{"api_key": "abcd1234efgh"}').includes('abcd1234efgh'));
});
t('masks URL credentials', () => {
  const out = redactLine('postgres://user:s3cretpass@db:5432/app');
  assert.ok(!out.includes('s3cretpass'));
  assert.ok(out.includes('@db:5432/app'));
});
t('masks Bearer tokens', () => {
  assert.ok(!redactLine('Authorization: Bearer abcdefghijklmnop1234').includes('abcdefghijklmnop1234'));
});
t('masks private key header', () => {
  assert.ok(!redactLine(KEY_HEADER).includes('BEGIN RSA'));
});
t('masks explicit secret values, longest first, ignores short ones', () => {
  const out = redactLine('value=supersecretvalue and ab', ['supersecret', 'supersecretvalue', 'ab']);
  assert.ok(!out.includes('supersecret'));
  assert.ok(out.endsWith('and ab'), 'short secrets (<6 chars) must not be masked');
});
t('leaves normal log lines untouched', () => {
  const line = '[2026-01-01 10:00:00] [INFO]  [deploy-app-1] Step: Build';
  assert.strictEqual(redactLine(line), line);
});
t('idempotent', () => {
  const once = redactLine('password=abcdef123456');
  assert.strictEqual(redactLine(once), once);
});
t('never throws on bad input', () => {
  assert.strictEqual(redactLine(undefined), undefined);
  assert.strictEqual(redactLine(null), null);
  assert.strictEqual(redactLine(''), '');
  assert.deepStrictEqual(redactLines(null), []);
  assert.deepStrictEqual(redactLines(['a', 'password=xxxxxxxx']), ['a', `password=${MASK}`]);
  assert.strictEqual(redactLine('x', 'not-an-array'), 'x');
});

if (failed) { console.error(`${failed} test(s) failed`); process.exit(1); }
console.log('all logRedaction tests passed');
