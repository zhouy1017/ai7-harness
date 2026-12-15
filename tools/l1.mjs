import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { localChanges, readChanges } from './l1-diff.mjs';
import { skipReason } from './l1-reporter.mjs';
import { selectTests } from './l1-selection.mjs';

export function steps(plan) {
  const list = [];
  if (plan.stage !== 'edit' && plan.stage !== 'contracts') list.push({ id: 'check', files: [] });
  if (plan.units.length) list.push({ id: 'unit', files: plan.units });
  plan.shards.forEach((files, i) => list.push({ id: 'service-' + (i + 1), files }));
  return list;
}

function sameFiles(files, expected) {
  const actual = new Set(files);
  return actual.size === files.length && files.length === expected.length &&
    expected.length === new Set(expected).size && expected.every(file => actual.has(file));
}

export function verifyResults(plan, runs) {
  if (!plan.units.length && !plan.services.length) return 'empty-selection';
  if (!sameFiles(plan.shards.flat(), plan.services)) return 'incomplete-shards';
  const expected = steps(plan);
  if (runs.length > expected.length || new Set(runs.map(run => run.id)).size !== runs.length) return 'duplicate-or-extra-step';
  for (const { id, files } of expected) {
    const run = runs.find(result => result.id === id);
    if (!run) return 'missing-step';
    if (run.exit !== 0 || run.complete !== true) return 'step-failed';
    if (!sameFiles(run.files.map(result => result.file), files)) return 'file-mismatch';
    if (id === 'check') continue;
    if (!run.files.some(result => result.passed > 0)) return 'no-passing-tests';
    for (const { file, state, total, passed, skipped, failed, skipSites = [] } of run.files) {
      if (failed !== 0 || ![passed, skipped, total].every(n => Number.isSafeInteger(n) && n >= 0) ||
          total === 0 || total !== passed + skipped || state !== (passed ? 'passed' : 'skipped')) return 'incomplete-file';
      if (!Array.isArray(skipSites) || skipSites.length !== skipped || new Set(skipSites).size !== skipped ||
          !skipSites.every(line => skipReason(file, line))) return 'required-skip';
    }
  }
  return 'passed';
}

// Run the already weighted members directly. Never apply a second --shard to a different input.
export function runStep({ id, files }, cwd = process.cwd(), control) {
  const start = performance.now();
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'ai7-l1-'));
  try {
    const env = { TMP: root, TEMP: root, TMPDIR: root };
    for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT', 'USERPROFILE', 'HOME', 'LOCALAPPDATA']) {
      if (process.env[key]) env[key] = process.env[key];
    }
    const check = id === 'check';
    const args = check ? ['tools/check.mjs'] : [control ? join(control, 'node_modules/vitest/vitest.mjs') : 'node_modules/vitest/vitest.mjs',
      'run', '--maxWorkers=3', '--includeTaskLocation',
      ...(control ? ['--no-cache', '--pool=forks', '--config', join(control, 'vitest.config.ts'), '--reporter=' + join(control, 'tools/l1-reporter.mjs')]
        : ['--reporter=./tools/l1-reporter.mjs']), ...files];
    const child = spawnSync(process.execPath, args, {
      cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
    });
    const run = { id, exit: child.status, elapsedMs: Math.round(performance.now() - start), complete: false, files: [] };
    if (check) return { ...run, complete: child.status === 0 };
    const lines = child.stdout?.split('\n').filter(line => line.startsWith('L1_RESULT '));
    if (lines?.length !== 1) return run;
    const report = JSON.parse(lines[0].slice('L1_RESULT '.length));
    const count = value => Number.isSafeInteger(value) ? value : null;
    const results = report.files.map(({ file, state, total, passed, failed, skipped, skipSites }) => ({
      file: files.includes(file) ? file : 'unexpected-file',
      state: ['passed', 'skipped', 'failed'].includes(state) ? state : 'unfinished',
      total: count(total), passed: count(passed), failed: count(failed), skipped: count(skipped),
      skipSites: Array.isArray(skipSites) && skipSites.every(line => skipReason(file, line)) ? skipSites : null,
    }));
    return { ...run, complete: report.complete === true, files: results, coldMs: Number(report.coldMs) };
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

// node tools/l1.mjs edit [path]          (one pending edit or all pending edits)
// node tools/l1.mjs commit|pr <target>   (e.g. origin/dev, including pending edits)
// No saved plan or result is an input. The normal pnpm test and test:service remain independent.
function main([stage, input, ...extra]) {
  if (extra.length || !(stage === 'edit' || (['commit', 'pr'].includes(stage) && input))) {
    throw new Error('usage-edit-or-commit-pr-with-target');
  }
  const start = performance.now();
  const snapshot = () => stage === 'edit' ? readChanges({ base: 'HEAD', pending: true }) : localChanges(input);
  const initial = snapshot();
  const focus = stage === 'edit' && input ? relative(process.cwd(), input).replaceAll('\\', '/') : null;
  const plan = selectTests(stage, focus === null ? initial.changes : initial.changes.filter(change => change.paths.includes(focus)));
  const runs = [];
  console.log(JSON.stringify({ stage, base: initial.base, head: initial.head, reasons: plan.reasons,
    expected: steps(plan), excluded: plan.excluded, targetMs: stage === 'edit' ? 10_000 : undefined }));
  for (const step of steps(plan)) {
    const result = runStep(step);
    console.log(JSON.stringify(result));
    runs.push(result);
    if (!result.complete || result.exit !== 0) break;
  }
  let outcome = verifyResults(plan, runs);
  if (outcome === 'passed' && initial.fingerprint !== snapshot().fingerprint) outcome = 'inputs-changed';
  console.log(JSON.stringify({ outcome, elapsedMs: Math.round(performance.now() - start) }));
  return outcome === 'passed' ? 0 : 1;
}

if (import.meta.main) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    const known = ['usage-edit-or-commit-pr-with-target', 'git-input', 'ambiguous-revision', 'not-repository-root',
      'incomplete-diff', 'unsupported-input', 'empty-diff', 'target-branch-required', 'stale-target', 'missing-test', 'empty-selection'];
    console.error(JSON.stringify({ outcome: known.includes(error.message) ? error.message : 'l1-error' }));
    process.exitCode = 1;
  }
}
