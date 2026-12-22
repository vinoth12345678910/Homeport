#!/usr/bin/env node
// Pre-flight Guard CLI, called by scripts/preflight.sh.
// Usage: node preflight-cli.js <sourceDir> <reportPath> [warn|block] [reasonPath]
// reasonPath: when the deploy is blocked (exit 3), the failure reason is written there for pipeline.sh
// Exit codes: 0 = continue (clean, or findings in warn mode)
//             3 = blocking findings and mode is "block"
//             5 = the guard itself failed (pipeline.sh treats this as fail-open)
// Prints one line per finding; preflight.sh turns each into a timestamped pipeline log line.
// Optional checks (all off by default):
//   GUARD_CVE=1        add-on 1: check dependencies against OSV
//   GUARD_ENV_DRIFT=1  add-on 5: warn about environment variables the code needs but the app lacks
//                      (names are read from the file named by GUARD_ENV_FILE; values are never read)
//   AI_REVIEW=1        add-on 7: Claude reviews the change (needs ANTHROPIC_API_KEY). Advisory; only runs
//                      when the Guard found nothing blocking, so nothing is sent if a secret was found

const fs = require('fs');
const path = require('path');
const { runPreflight, describeBlocking } = require('../src/services/preflightGuard');
const { scanDependencies, mergeIntoReport: mergeDependencies } = require('../src/services/dependencyScanner');
const { scanEnvDrift, readEnvFileNames, mergeIntoReport: mergeEnvDrift } = require('../src/services/envDriftScanner');
const { reviewDiff, mergeIntoReport: mergeAiReview } = require('../src/services/aiReview');

const [sourceDir, reportPath, mode = 'warn', reasonPath] = process.argv.slice(2);

if (!sourceDir || !reportPath) {
  console.error('usage: preflight-cli.js <sourceDir> <reportPath> [warn|block] [reasonPath]');
  process.exit(5);
}

async function main() {
  const report = runPreflight(sourceDir, { requireDockerfile: process.env.GUARD_REQUIRE_DOCKERFILE !== '0' });
  report.mode = mode;

  // Add-on 1, Dependency CVE Gate. Never throws; an unreachable OSV only adds a warning.
  if (process.env.GUARD_CVE === '1') mergeDependencies(report, await scanDependencies(sourceDir));

  // Add-on 5, Env Drift Check. Advisory: warnings only, never blocking. Never throws.
  if (process.env.GUARD_ENV_DRIFT === '1') {
    mergeEnvDrift(report, scanEnvDrift(sourceDir, readEnvFileNames(process.env.GUARD_ENV_FILE || '')));
  }

  // Add-on 7, AI Review. Advisory and fail-open; never throws. Nothing is sent when the Guard found a blocker.
  if (process.env.AI_REVIEW === '1') {
    if (report.blocking.length > 0) {
      mergeAiReview(report, { status: 'skipped', reason: 'the Pre-flight Guard found blocking issues; nothing was sent', generated_at: new Date().toISOString() });
    } else {
      mergeAiReview(report, await reviewDiff(sourceDir, { appDir: process.env.GUARD_APP_DIR, deploymentId: process.env.GUARD_DEPLOYMENT_ID }));
    }
  }

  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));

  const fmt = (f) => `${f.file}${f.line ? `:${f.line}` : ''} [${f.rule}] ${f.message}`;
  // In warn mode nothing is stopped, so do not say "BLOCKING".
  const blockLabel = mode === 'block' ? 'BLOCKING' : 'would-block';
  for (const f of report.blocking) console.log(`[GUARD] ${blockLabel} ${fmt(f)}`);
  for (const f of report.warnings) console.log(`[GUARD] warning  ${fmt(f)}`);
  const deps = report.dependencies ? `; dependencies: ${report.dependencies.checked} checked, ${report.dependencies.vulnerable} vulnerable` : '';
  const drift = report.env_drift ? `; env drift: ${report.env_drift.missing.length} missing` : '';
  console.log(`[GUARD] scanned ${report.scanned_files} files: ${report.blocking.length} blocking, ${report.warnings.length} warnings${report.truncated ? ' (scan truncated)' : ''}${deps}${drift}`);

  if (report.ai_review) {
    const r = report.ai_review;
    // AI text is untrusted and may be long: log it on one line each, as plain text
    const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').slice(0, 300);
    for (const f of r.findings || []) console.log(`[GUARD] ai-review ${f.severity} ${f.file}${f.line ? `:${f.line}` : ''} ${oneLine(f.issue)} -> ${oneLine(f.fix)}`);
    console.log(`[GUARD] ai review: ${r.status}${r.reason ? ` (${r.reason})` : ''}${r.status === 'ok' ? `: ${(r.findings || []).length} findings, ${r.files_reviewed} files, ${r.model}${r.cached ? ', cached' : ''}` : ''} (advisory)`);
  }

  const blocked = !report.passed && mode === 'block';
  if (blocked && reasonPath) {
    // Still blocked if this fails: pipeline.sh then uses its neutral fallback reason.
    try {
      fs.writeFileSync(reasonPath, describeBlocking(report));
    } catch (err) {
      console.log(`[GUARD] could not write the failure reason: ${err.message}`);
    }
  }
  return blocked ? 3 : 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(`[GUARD] error: ${err.message}`);
    process.exit(5);
  },
);
