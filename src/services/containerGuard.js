// App names become Docker container names, and this server may run containers that are not Homeport's. These checks keep an
// app from taking over (or a delete from removing) somebody else's container. scripts/common.sh has the same rule in shell.

const { execFile } = require('child_process');
const { SELF_NAMES } = require('./legacyNames');

const FORMAT = '{{index .Config.Labels "sentinel.managed"}}|{{.Config.Image}}';

/** 'none' (no such container), 'ours' (built by Homeport), 'foreign', or 'unknown' when Docker does not answer. A helper container
 *  (a preview) runs the image of its app: name that app too. */
function owner(name, app = name) {
  return new Promise((resolve) => {
    execFile('docker', ['container', 'inspect', '--format', FORMAT, name], { timeout: 5000 }, (err, stdout) => {
      if (err) return resolve(err.killed || err.code === 'ENOENT' ? 'unknown' : 'none');
      const [managed, image] = String(stdout).trim().split('|');
      if (image === undefined) return resolve('none');
      // Images built before the label existed are recognised by our deployment tag. (The name alone proves nothing: a container
      // "postgres" usually runs the image postgres:16.)
      return resolve(managed === 'true' || image.startsWith(`${app.toLowerCase()}:deploy-${app}-`) ? 'ours' : 'foreign');
    });
  });
}

/** Remove an app's preview container, in the background, unless it is somebody else's with the same name. */
async function removePreview(app, name) {
  if (await owner(name, app) !== 'foreign') execFile('docker', ['rm', '-f', name], () => {});
}

const docker = (args) => new Promise((resolve) => {
  execFile('docker', args, { timeout: 30000 }, (err, stdout) => resolve(String(stdout || '').split('\n').filter(Boolean)));
});

/** Remove a deleted app's container, its previews and its images. Containers other programs made are left alone. */
async function removeApp(app) {
  const previews = (await docker(['ps', '-a', '--filter', 'label=sentinel.managed=true', '--format', '{{.Names}}'])).filter((n) => n.startsWith(`${app}-pv-`));
  const mine = [];
  for (const name of [app, `${app}-canary`, `${app}-candidate`]) if (await owner(name, app) === 'ours') mine.push(name);
  for (const name of [...mine, ...previews]) await docker(['rm', '-f', name]);
  const images = (await docker(['images', '--format', '{{.Repository}}:{{.Tag}}'])).filter((i) => i.startsWith(`${app.toLowerCase()}:deploy-${app}-`));
  if (images.length) await docker(['rmi', ...images]);
}

/** An app with the product's name (also the old one) stands for this server itself: its deploys update it. */
function isHomeportName(name) { return SELF_NAMES.includes(String(name).toLowerCase()); }

/** Why this app name cannot be used, or null. "-canary", "-candidate" and "-pv-" name the helper containers of another app. */
function nameProblem(name) {
  return /-(canary|candidate)$|-pv-/i.test(name) ? 'App names cannot end in -canary or -candidate, or contain -pv- (Homeport uses those for its own containers)' : null;
}

module.exports = { owner, removePreview, removeApp, isHomeportName, nameProblem };
