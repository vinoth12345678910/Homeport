
const MAX_SLUG = 40;
const PRODUCTION_BRANCHES = ['main', 'master'];

function isProductionBranch(branch) {
  return PRODUCTION_BRANCHES.includes(String(branch || 'main'));
}

function slugify(branch) {
  const s = String(branch || '')
    .replace(/[^a-zA-Z0-9-]/g, '-')
    .replace(/--+/g, '-')
    .replace(/^-/, '')
    .replace(/-$/, '')
    .toLowerCase()
    .slice(0, MAX_SLUG)
    .replace(/-$/, '');
  return s || 'branch';
}

function previewContainerName(repoName, branch) {
  return `${repoName}-pv-${slugify(branch)}`;
}

module.exports = { isProductionBranch, slugify, previewContainerName, MAX_SLUG, PRODUCTION_BRANCHES };
