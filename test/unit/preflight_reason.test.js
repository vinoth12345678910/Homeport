// Bug #3: the failure reason of a blocked deploy names the real blocking cause(s).
// Run: node test/unit/preflight_reason.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const guard = require('../../src/services/preflightGuard');

let failed = 0;
function t(name, fn) {
  try { fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}\n     ${e.message}`); }
}
const describe = (report) => {
  assert.strictEqual(typeof guard.describeBlocking, 'function', 'describeBlocking is not exported');
  return guard.describeBlocking(report);
};
const PREFIX = 'Pre-flight Guard blocked this deployment: ';
const secret = (rule, file, line) => ({ rule, file, line, message: `${rule} committed in source` });
const NO_DOCKERFILE = { rule: 'no-dockerfile', file: 'Dockerfile', line: 0, message: 'No Dockerfile at the repository root; the build cannot run' };
const cve = (pkg, version) => ({ rule: 'vulnerable-dependency', file: 'package-lock.json', line: 0, package: pkg, version, severity: 'high', message: `${pkg}@${version}: 1 known vulnerability, highest high — GHSA-x (high)` });

t('U1 one secret finding names the rule, file and line', () => {
  const r = describe({ blocking: [secret('aws-access-key', 'src/a.js', 12)] });
  assert.strictEqual(r, `${PREFIX}committed secret: aws-access-key in src/a.js:12`);
  assert(!/for example/.test(r));
});

t('U2 a missing Dockerfile alone never mentions secrets', () => {
  const r = describe({ blocking: [NO_DOCKERFILE] });
  assert.strictEqual(r, `${PREFIX}no Dockerfile at the repository root`);
  assert(!/secret/i.test(r));
});

t('U3 a vulnerable dependency alone names the package and version', () => {
  const r = describe({ blocking: [cve('lodash', '4.17.20')] });
  assert.strictEqual(r, `${PREFIX}vulnerable dependency: lodash@4.17.20`);
  assert(!/secret/i.test(r));
});

t('U4 mixed findings: fixed category order, first finding each, exact counts', () => {
  const r = describe({
    blocking: [
      cve('lodash', '4.17.20'),
      secret('github-token', 'b.js', 4),
      NO_DOCKERFILE,
      secret('aws-access-key', 'a.js', 1),
      secret('github-token', 'c.js', 9),
    ],
  });
  assert.strictEqual(r, `${PREFIX}committed secret: github-token in b.js:4 (+2 more); no Dockerfile at the repository root; vulnerable dependency: lodash@4.17.20`);
});

t('U5 nothing blocking gives an empty string', () => {
  assert.strictEqual(describe({ blocking: [] }), '');
  assert.strictEqual(describe({}), '');
  assert.strictEqual(describe(null), '');
  assert.strictEqual(describe({ blocking: 'nope' }), '');
});

t('U6 control characters are removed and lengths are capped', () => {
  const r1 = describe({ blocking: [secret('aws-access-key', 'evil\nname\t\u001b[31m.js', 2)] });
  assert(!/[\u0000-\u001f\u007f]/.test(r1), `control character left in: ${JSON.stringify(r1)}`);
  assert(r1.includes('evil name'));

  const long = 'd/'.repeat(150) + 'x.js';
  const r2 = describe({ blocking: [secret('aws-access-key', long, 1)] });
  const shown = r2.slice(r2.indexOf(' in ') + 4, r2.lastIndexOf(':'));
  assert(shown.length <= 120, `path shown with ${shown.length} characters`);
  assert(shown.endsWith('…'));

  const many = [];
  for (let i = 0; i < 30; i++) many.push({ rule: `rule-${i}-${'z'.repeat(40)}`, file: `f${i}.js`, line: i + 1 });
  many.push({ rule: 'rule-0-' + 'z'.repeat(40), file: 'again.js', line: 1 });
  const r3 = describe({ blocking: many });
  assert(r3.length <= 500, `reason has ${r3.length} characters`);
  assert(r3.endsWith('…'));
  assert(r3.includes('(+1 more)'), 'count of the first category was lost');
});

t('U7 an unknown blocking rule is labelled by its rule name; line 0 is omitted', () => {
  assert.strictEqual(describe({ blocking: [{ rule: 'foo-rule', file: 'x.js', line: 3 }] }), `${PREFIX}foo-rule: in x.js:3`);
  assert.strictEqual(describe({ blocking: [{ rule: 'foo-rule', file: 'x.js', line: 0 }] }), `${PREFIX}foo-rule: in x.js`);
});

t('U8 a real scan with a committed key never puts the key value in the reason', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-reason-'));
  try {
    const key = 'AKIA' + 'ABCDEFGHIJKLMNOP';
    fs.writeFileSync(path.join(dir, 'Dockerfile'), 'FROM node:20-alpine\nUSER node\n');
    fs.writeFileSync(path.join(dir, 'leak.js'), `const k = "${key}";\n`);
    const r = describe(guard.runPreflight(dir));
    assert.strictEqual(r, `${PREFIX}committed secret: aws-access-key in leak.js:1`);
    assert(!r.includes(key));
    assert(!r.includes('ABCDEFGHIJKLMNOP'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

t('U9 C1 controls, zero-width, separators and bidi overrides are replaced too', () => {
  const r = describe({ blocking: [secret('aws-access-key', 'a\u0085b\u200bc\u2028d\u202ee\u2066f\ufeffg.js', 1)] });
  assert(!/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/.test(r), JSON.stringify(r));
  assert(r.includes('a b c d e f g.js:1'));
});

t('U10 cuts never split a character outside the BMP', () => {
  const r = describe({ blocking: [secret('aws-access-key', '\u{1F600}'.repeat(200), 1)] });
  assert(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(r), 'lone surrogate in the reason');
  const many = [];
  for (let i = 0; i < 20; i++) many.push({ rule: `r${i}`, file: '\u{1F600}'.repeat(60), line: 1 });
  const r2 = describe({ blocking: many });
  assert(Array.from(r2).length <= 500 && r2.endsWith('…'));
  assert(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(r2), 'lone surrogate at the total cut');
});

t('U11 empty fields leave no dangling "in" or "@"', () => {
  assert.strictEqual(describe({ blocking: [{ rule: 'foo-rule', line: 2 }] }), `${PREFIX}foo-rule:`);
  assert.strictEqual(describe({ blocking: [{ rule: 'vulnerable-dependency', package: 'lodash', file: 'package-lock.json' }] }), `${PREFIX}vulnerable dependency: lodash`);
  assert.strictEqual(describe({ blocking: [{ rule: 'vulnerable-dependency', file: 'package-lock.json' }] }), `${PREFIX}vulnerable dependency: in package-lock.json`);
});

if (failed) { console.error(`\n${failed} test(s) failed`); process.exit(1); }
console.log('\nall passed');
