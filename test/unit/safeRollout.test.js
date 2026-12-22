const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sntl-rollout-'));
const REPOS = path.join(TMP, 'repos'); fs.mkdirSync(REPOS);
const DATA = path.join(TMP, 'data'); fs.mkdirSync(DATA);
const BIN = path.join(TMP, 'bin'); fs.mkdirSync(BIN);
Object.assign(process.env, {
  REPOS_BASE_PATH: REPOS, DATA_PATH: DATA, SCRIPTS_PATH: path.resolve(__dirname, '../../scripts'),
  GITHUB_WEBHOOK_SECRET: 'x', SENTINEL_API_KEY: 'test-key-aaaaaaaaaaaaaaaa',
});
const config = require('../../src/config');
const safeRollout = require('../../src/services/safeRollout');

let failed = 0;
function t(name, fn) {
  try { fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}\n     ${e.message}`); }
}
function fakeDocker(body) {
  fs.writeFileSync(path.join(BIN, 'docker'), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
}

t('token round-trips', () => {
  const { token, expires_at } = safeRollout.createRollbackToken('my-app', 'deploy-my-app-1');
  const link = safeRollout.verifyRollbackToken(token);
  assert.deepStrictEqual(link, { repo_name: 'my-app', deployment_id: 'deploy-my-app-1', expires_at });
  assert.ok(new Date(expires_at) > new Date());
});

t('tampered payload or signature is rejected', () => {
  const { token } = safeRollout.createRollbackToken('my-app', 'deploy-my-app-1');
  const [payload, sig] = token.split('.');
  const evil = Buffer.from(JSON.stringify({ v: 1, r: 'other-app', d: 'deploy-my-app-1', e: 9999999999 })).toString('base64url');
  assert.strictEqual(safeRollout.verifyRollbackToken(`${evil}.${sig}`), null);
  assert.strictEqual(safeRollout.verifyRollbackToken(`${payload}.${sig.slice(0, -2)}AA`), null);
  assert.strictEqual(safeRollout.verifyRollbackToken(`${payload}.`), null);
});

t('expired token is rejected', () => {
  const { token } = safeRollout.createRollbackToken('my-app', 'deploy-my-app-1', 60);
  const realNow = Date.now;
  Date.now = () => realNow() + 61 * 1000;
  try { assert.strictEqual(safeRollout.verifyRollbackToken(token), null); } finally { Date.now = realNow; }
});

t('token signed with a different key is rejected', () => {
  const { token } = safeRollout.createRollbackToken('my-app', 'deploy-my-app-1');
  const original = config.SENTINEL_API_KEY;
  config.SENTINEL_API_KEY = 'a-completely-different-key';
  try { assert.strictEqual(safeRollout.verifyRollbackToken(token), null); } finally { config.SENTINEL_API_KEY = original; }
});

t('garbage input never throws and is rejected', () => {
  for (const bad of [undefined, null, 42, {}, '', 'abc', 'a.b.c', '.', 'x'.repeat(2000), '%%%.%%%']) {
    assert.strictEqual(safeRollout.verifyRollbackToken(bad), null, `input ${String(bad).slice(0, 20)}`);
  }
});

t('create rejects unsafe repo or deployment names', () => {
  assert.throws(() => safeRollout.createRollbackToken('../etc', 'deploy-1'), /Invalid repository name/);
  assert.throws(() => safeRollout.createRollbackToken('app', 'a/b'), /Invalid deployment ID/);
});

function seedDeployment(repo, id, state, branch, createdAt) {
  const dir = path.join(REPOS, repo, 'deployments'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({
    deployment_id: id, repo_name: repo, branch, commit_hash: `sha-${id}`, state,
    created_at: createdAt, updated_at: createdAt, failure_reason: null,
  }));
}
seedDeployment('myapp', 'deploy-myapp-1', 'SUCCESS', 'main', '2026-01-01T00:00:00Z');
seedDeployment('myapp', 'deploy-myapp-2', 'FAILED_AT_VERIFY', 'main', '2026-01-02T00:00:00Z');
seedDeployment('myapp', 'deploy-myapp-3', 'SUCCESS', 'main', '2026-01-03T00:00:00Z');
seedDeployment('myapp', 'deploy-myapp-4', 'ROLLED_BACK', 'rollback', '2026-01-04T00:00:00Z');
seedDeployment('myapp', 'deploy-myapp-5', 'SUCCESS', 'rollback', '2026-01-05T00:00:00Z');
fs.writeFileSync(path.join(REPOS, 'myapp', 'active_image.txt'), 'myapp:deploy-myapp-3\n');
fs.writeFileSync(path.join(REPOS, 'myapp', 'previous_image.txt'), 'myapp:deploy-myapp-1\n');

const realPath = process.env.PATH;
process.env.PATH = `${BIN}:${realPath}`;

t('lists only successful, non-rollback deployments, newest first, with active/previous flags', () => {
  fakeDocker('echo "myapp:deploy-myapp-3"');
  const v = safeRollout.listVersions('myapp');
  assert.deepStrictEqual(v.map((x) => x.deployment_id), ['deploy-myapp-3', 'deploy-myapp-1']);
  assert.deepStrictEqual(v.map((x) => [x.active, x.previous]), [[true, false], [false, true]]);
  assert.deepStrictEqual(v.map((x) => x.image), ['myapp:deploy-myapp-3', 'myapp:deploy-myapp-1']);
  assert.strictEqual(v[0].commit_hash, 'sha-deploy-myapp-3');
});

t('image_available reflects the local Docker images', () => {
  fakeDocker('echo "myapp:deploy-myapp-3"');
  const v = safeRollout.listVersions('myapp');
  assert.deepStrictEqual(v.map((x) => x.image_available), [true, false]);
});

t('image_available is null when Docker cannot be queried', () => {
  fakeDocker('exit 1');
  assert.deepStrictEqual(safeRollout.listVersions('myapp').map((x) => x.image_available), [null, null]);
});

t('unknown app returns an empty list', () => {
  fakeDocker('exit 1');
  assert.deepStrictEqual(safeRollout.listVersions('nope'), []);
});

t('imageTagFor matches the build.sh scheme (lowercased repo)', () => {
  assert.strictEqual(safeRollout.imageTagFor('MyApp', 'deploy-MyApp-1'), 'myapp:deploy-MyApp-1');
});

t('nginx switch stubs are clearly marked as not implemented', () => {
  assert.throws(() => safeRollout.switchBack(), /not implemented/);
});

process.env.PATH = realPath;
fs.rmSync(TMP, { recursive: true, force: true });
if (failed) { console.error(`${failed} test(s) failed`); process.exit(1); }
console.log('all safeRollout tests passed');
