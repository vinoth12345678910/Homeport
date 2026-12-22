// Run: node test/unit/autopsy_last_good.test.js
// B3 (docs/bugs/B3/SPEC.md): an autopsy blames the build production runs and names as "last good" the newest
// successful production deployment older than it, never a preview.
// Deployment records and active_image.txt are written directly; docker is stubbed as unavailable; nothing is saved.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-b3-'));
const REPOS = path.join(TMP, 'repos'); fs.mkdirSync(REPOS);
const DATA = path.join(TMP, 'data'); fs.mkdirSync(DATA);
const BIN = path.join(TMP, 'bin'); fs.mkdirSync(BIN);
fs.writeFileSync(path.join(BIN, 'docker'), '#!/bin/bash\nexit 1\n', { mode: 0o755 });
Object.assign(process.env, { REPOS_BASE_PATH: REPOS, DATA_PATH: DATA, PATH: `${BIN}:${process.env.PATH}` });

const flightRecorder = require('../../src/services/flightRecorder');

let appCount = 0;
let failed = 0;
function t(name, fn) {
  try { fn(); console.log(`PASS ${name}`); } catch (e) { failed += 1; console.log(`FAIL ${name}\n  ${e.message}`); }
}

/** A fresh app; deps are [id, branch, { at, sha, state, preview }] oldest first. */
function newApp(deps) {
  appCount += 1;
  const repo = `app${appCount}`;
  const dir = path.join(REPOS, repo, 'deployments'); fs.mkdirSync(dir, { recursive: true });
  deps.forEach(([id, branch, o = {}], i) => {
    const at = o.at || `2026-01-0${i + 1}T00:00:00Z`;
    const rec = { deployment_id: `deploy-${repo}-${id}`, repo_name: repo, branch, commit_hash: o.sha || `sha-${id}`, state: o.state || 'SUCCESS', created_at: at, updated_at: at };
    if (o.preview !== undefined) rec.preview = o.preview;
    fs.writeFileSync(path.join(dir, `${rec.deployment_id}.json`), JSON.stringify(rec));
  });
  return repo;
}
const id = (repo, x) => `deploy-${repo}-${x}`;
const setActive = (repo, text) => fs.writeFileSync(path.join(REPOS, repo, 'active_image.txt'), text);
const capture = (repo, depId) => flightRecorder.captureAutopsy(repo, depId, { reason: 'exit_code', exit_code: 1 });

t('T1 last good skips a preview between two production deploys', () => {
  const repo = newApp([['1', 'main'], ['2', 'feature/x'], ['3', 'main']]);
  const a = capture(repo, id(repo, '3'));
  assert.strictEqual(a.commit.bad, 'sha-3');
  assert.strictEqual(a.commit.good, 'sha-1');
});

t('T2 last good is older than the crashing deployment', () => {
  const repo = newApp([['1', 'main'], ['2', 'main'], ['3', 'main']]);
  const a = capture(repo, id(repo, '2'));
  assert.strictEqual(a.commit.bad, 'sha-2');
  assert.strictEqual(a.commit.good, 'sha-1');
});

t('T3 same commit as the crash is used when no older production deploy differs, preview ignored', () => {
  const repo = newApp([['1', 'main', { sha: 'same' }], ['2', 'feature/x'], ['3', 'main', { sha: 'same' }]]);
  const a = capture(repo, id(repo, '3'));
  assert.strictEqual(a.commit.good, 'same');
});

t('T4 only an older preview: last good is null', () => {
  const repo = newApp([['1', 'feature/x'], ['2', 'main']]);
  const a = capture(repo, id(repo, '2'));
  assert.strictEqual(a.commit.good, null);
  assert.deepStrictEqual(a.commit.changed_files, []);
});

t('T5 no id: the crash is blamed on what active_image.txt names, not a newer preview', () => {
  const repo = newApp([['1', 'main'], ['2', 'main'], ['3', 'feature/x']]);
  setActive(repo, `${repo}:${id(repo, '1')}\n`);
  const a = capture(repo, null);
  assert.strictEqual(a.deployment_id, id(repo, '1'));
  assert.strictEqual(a.commit.bad, 'sha-1');
  assert.strictEqual(a.commit.good, null);
});

t('T6 no id: a preview that production runs is blamed, last good is the older production deploy', () => {
  const repo = newApp([['1', 'main'], ['2', 'feature/x'], ['3', 'main', { state: 'FAILED_AT_VERIFY' }]]);
  setActive(repo, `${repo}:${id(repo, '2')}`);
  const a = capture(repo, null);
  assert.strictEqual(a.deployment_id, id(repo, '2'));
  assert.strictEqual(a.commit.bad, 'sha-2');
  assert.strictEqual(a.commit.good, 'sha-1');
});

t('T3b a different commit is preferred over a newer production deploy with the crashing commit', () => {
  const repo = newApp([['1', 'main', { sha: 'sha-x' }], ['2', 'main', { sha: 'sha-y' }], ['3', 'main', { sha: 'sha-y' }]]);
  const a = capture(repo, id(repo, '3'));
  assert.strictEqual(a.commit.good, 'sha-x');
});

t('T3c a failed older production deploy is never last good', () => {
  const repo = newApp([['1', 'main'], ['2', 'main', { state: 'FAILED_AT_VERIFY' }], ['3', 'main']]);
  const a = capture(repo, id(repo, '3'));
  assert.strictEqual(a.commit.good, 'sha-1');
});

t('T7b no id, no usable active_image.txt: the newest production deploy is blamed even if it failed (ADR-B3-3)', () => {
  const repo = newApp([['1', 'main'], ['2', 'main', { state: 'FAILED_AT_VERIFY' }], ['3', 'feature/x']]);
  const a = capture(repo, null);
  assert.strictEqual(a.deployment_id, id(repo, '2'));
  assert.strictEqual(a.commit.good, 'sha-1');
});

{
  const foreign = newApp([['1', 'main']]);
  const cases = [
    ['missing', null],
    ['garbage', () => 'not a tag at all'],
    ['another app prefix with this app id', (repo) => `x${repo.slice(1)}:${id(repo, '1')}`],
    ['another app tag', () => `${foreign}:${id(foreign, '1')}`],
    ['unknown id', (repo) => `${repo}:deploy-${repo}-999`],
    ['traversal', (repo) => `${repo}:../../etc/passwd`],
    ['real id of another app', (repo) => `${repo}:${id(foreign, '1')}`],
    ['traversal to a real record-shaped file', (repo) => {
      fs.writeFileSync(path.join(REPOS, repo, 'planted.json'), JSON.stringify({ deployment_id: 'x', repo_name: repo, branch: 'main', commit_hash: 'planted', state: 'SUCCESS', created_at: '2026-01-09T00:00:00Z' }));
      return `${repo}:../planted`;
    }],
    ['rollback record', (repo) => `${repo}:${id(repo, 'rb')}`],
  ];
  for (const [label, text] of cases) {
    t(`T7 no id, active_image.txt ${label}: newest production deployment, never the newest preview`, () => {
      const repo = newApp([['1', 'main'], ['2', 'main'], ['rb', 'rollback', { state: 'ROLLED_BACK' }], ['3', 'feature/x']]);
      if (text) setActive(repo, text(repo));
      const a = capture(repo, null);
      assert.strictEqual(a.deployment_id, id(repo, '2'));
      assert.strictEqual(a.commit.bad, 'sha-2');
      assert.strictEqual(a.commit.good, 'sha-1');
    });
  }
}

t('T8 an explicit deployment id is used as given, even a preview', () => {
  const repo = newApp([['1', 'main'], ['2', 'feature/x'], ['3', 'main']]);
  const a = capture(repo, id(repo, '2'));
  assert.strictEqual(a.deployment_id, id(repo, '2'));
  assert.strictEqual(a.commit.bad, 'sha-2');
  assert.strictEqual(a.commit.good, 'sha-1');
});

t('T9 the preview stamp wins over the branch: a main build stamped preview is not last good', () => {
  const repo = newApp([['1', 'main'], ['2', 'main', { preview: true }], ['3', 'release', { preview: false }]]);
  const a = capture(repo, id(repo, '3'));
  assert.strictEqual(a.commit.good, 'sha-1');
});

t('T10 no id, only previews and nothing running: nothing is blamed', () => {
  const repo = newApp([['1', 'feature/x'], ['2', 'feature/y']]);
  const a = capture(repo, null);
  assert.strictEqual(a.deployment_id, null);
  assert.strictEqual(a.commit.bad, null);
  assert.strictEqual(a.commit.good, null);
});

fs.rmSync(TMP, { recursive: true, force: true });
if (failed) { console.error(`${failed} test(s) failed`); process.exit(1); }
console.log('ALL PASS');
