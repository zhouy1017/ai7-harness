import { spawnSync } from 'node:child_process';
import { globSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { localChanges, readChanges } from './l1-diff.mjs';
import { skipReason } from './l1-reporter.mjs';
import { selectTests } from './l1-selection.mjs';

export function steps(plan) {
  const list = [];
  if (['commit', 'pr'].includes(plan.stage)) list.push({ id: 'check', files: [] });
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

// The hosted Windows runner is several times slower than a workstation. A limit only stops a test that hangs, so the isolated
// copy there gets a longer default. A test's own limit still wins, and a local run keeps the configured 30 s.
const HOSTED_LIMITS = ['--testTimeout=90000', '--hookTimeout=90000'];

// Run the already weighted members directly. Never apply a second --shard to a different input.
export function runStep({ id, files, verdict }, cwd = process.cwd(), control) {
  const start = performance.now();
  // `.native` resolves 8.3 short names (`RUNNER~1`) that the JavaScript realpath leaves as they are.
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'ai7-l1-'));
  try {
    const env = { TMP: root, TEMP: root, TMPDIR: root, AI7_L1_PIPE: '1' };
    for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT', 'USERPROFILE', 'HOME', 'LOCALAPPDATA']) {
      if (process.env[key]) env[key] = process.env[key];
    }
    const check = id === 'check';
    const runner = control ?? cwd;
    const config = verdict ? 'tests/service/product-verdict.vitest.config.ts' : 'vitest.config.ts';
    const args = check ? ['tools/check.mjs'] : [join(runner, 'node_modules/vitest/vitest.mjs'),
      'run', ...(control ? HOSTED_LIMITS : []), '--maxWorkers=3', '--includeTaskLocation', '--no-cache', '--pool=forks',
      '--config', join(runner, config), '--reporter=' + join(runner, 'tools/l1-reporter.mjs'),
      ...(verdict && verdict !== 'all' ? ['--testNamePattern', verdict === 'quotation' ? '原文' : '^(?!.*原文)'] : []), ...files];
    const child = spawnSync(process.execPath, args, {
      cwd, env, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe'], encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
    });
    const run = { id, exit: child.status, elapsedMs: Math.round(performance.now() - start), complete: false, files: [] };
    if (check) return { ...run, complete: child.status === 0 };
    if (!child.output?.[3]) return run;
    let report;
    try { report = JSON.parse(child.output[3]); } catch { return run; }
    if (!Array.isArray(report?.files)) return run;
    const count = value => Number.isSafeInteger(value) ? value : null;
    const results = report.files.map(({ file, state, total, passed, failed, skipped, skipSites, failedSites, failures, slowestSeconds }) => ({
      file: files.includes(file) ? file : 'unexpected-file',
      state: ['passed', 'skipped', 'failed'].includes(state) ? state : 'unfinished',
      total: count(total), passed: count(passed), failed: count(failed), skipped: count(skipped),
      ...(failed && Array.isArray(failedSites) ? { failedSites: failedSites.filter(Number.isSafeInteger).slice(0, 10) } : {}),
      ...(failed && Array.isArray(failures) ? { failures: failures.filter(entry => Number.isSafeInteger(entry?.line) &&
        ['timeout', 'assertion', 'error'].includes(entry.kind) && Number.isSafeInteger(entry.seconds))
        .slice(0, 10).map(({ line, kind, seconds, row, step, since }) => ({ line, kind, seconds,
          ...Object.fromEntries(Object.entries({ row, step, since }).filter(([, value]) => Number.isSafeInteger(value))) })) } : {}),
      ...(Number.isSafeInteger(slowestSeconds) ? { slowestSeconds } : {}),
      skipSites: Array.isArray(skipSites) && skipSites.every(line => skipReason(file, line)) ? skipSites : null,
    }));
    return { ...run, complete: report.complete === true, files: results, coldMs: Number(report.coldMs) };
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

// A targeted rerun also works on clean, already committed files. It supplies no diff coverage.
export function focusedPlan(stage, paths, cwd = process.cwd()) {
  if (!['unit', 'service'].includes(stage) || !paths.length || new Set(paths).size !== paths.length) throw new Error('empty-selection');
  const inventory = new Set(globSync('tests/' + stage + '/**/*.test.ts', { cwd }).map(file => file.replaceAll('\\', '/')));
  if (paths.some(file => !inventory.has(file))) throw new Error('missing-test');
  return { stage, units: stage === 'unit' ? paths : [], services: stage === 'service' ? paths : [],
    shards: stage === 'service' ? [paths] : [], reasons: ['explicit-files'], excluded: { reason: 'focused-only' } };
}

// The two repairs can be verified independently during integration. Final acceptance needs all seven.
// With a name filter Vitest collects the entire files, marking the other domain's tests skipped.
export function productVerdict(domain, cwd = process.cwd(), control, execute = runStep) {
  const counts = { quotation: [1, 1], preferences: [2, 3], all: [3, 4] };
  if (!Object.hasOwn(counts, domain)) throw new Error('invalid-verdict');
  const files = ['unit', 'service'].map(layer => 'tests/' + layer + '/product-verdict.verdict.ts');
  const run = execute({ id: 'product-verdict', files, verdict: domain }, cwd, control);
  const passed = run.complete && run.exit === 0 && sameFiles(run.files.map(row => row.file), files) &&
    files.every((file, i) => {
      const row = run.files.find(result => result.file === file);
      return row.state === 'passed' && row.total === counts.all[i] && row.passed === counts[domain][i] &&
        row.failed === 0 && row.skipped === row.total - row.passed;
    });
  return { ...run, domain, outcome: passed ? 'passed' : 'product-verdict-failed' };
}

// node tools/l1.mjs unit|service <test file> [...]
// node tools/l1.mjs verdict quotation|preferences|all
// node tools/l1.mjs edit [path]          (one pending edit or all pending edits)
// node tools/l1.mjs repair <prior-sha>   (repair delta only, including pending edits)
// node tools/l1.mjs commit|pr <target>   (e.g. origin/dev, including pending edits)
// No saved plan or result is an input. The normal pnpm test and test:service remain independent.
function main(argv) {
  const preview = argv[0] === 'plan';
  const [stage, input, ...extra] = preview ? argv.slice(1) : argv;
  if (!preview && stage === 'verdict' && !extra.length) {
    const result = productVerdict(input);
    console.log(JSON.stringify(result));
    return result.outcome === 'passed' ? 0 : 1;
  }
  const focused = stage === 'unit' || stage === 'service';
  const repair = stage === 'repair';
  if (!focused && (extra.length || !(stage === 'edit' || (['commit', 'pr'].includes(stage) && input) ||
      (repair && /^[0-9a-f]{40}$/.test(input))))) {
    throw new Error('usage-edit-repair-or-commit-pr-with-target');
  }
  const start = performance.now();
  const snapshot = () => stage === 'edit' ? readChanges({ base: 'HEAD', pending: true }) :
    /^[0-9a-f]{40}$/.test(input) ? readChanges({ base: input, pending: true }) : localChanges(input);
  const initial = focused ? {} : snapshot();
  if (repair && initial.mergeBase !== initial.base) throw new Error('repair-needs-ancestor');
  const focus = stage === 'edit' && input ? relative(process.cwd(), input).replaceAll('\\', '/') : null;
  const plan = focused ? focusedPlan(stage, [input, ...extra]) : selectTests(repair ? 'pr' : stage,
    focus === null ? initial.changes : initial.changes.filter(change => change.paths.includes(focus)));
  // A repair includes adjacent services without repeating the whole-branch check.
  // It is never a saved result or a replacement for the hosted PR selection.
  if (repair) plan.stage = 'repair';
  const scope = { stage, preview, base: initial.base, head: initial.head, fingerprint: initial.fingerprint, reasons: plan.reasons };
  if (plan.unbounded && !preview) {
    console.log(JSON.stringify({ ...scope, outcome: 'scope-review-required', units: plan.units.length, services: plan.services.length }));
    return 1;
  }
  const runs = [];
  console.log(JSON.stringify({ ...scope, unbounded: plan.unbounded,
    expected: steps(plan), excluded: plan.excluded, targetMs: stage === 'edit' ? 10_000 : undefined }));
  if (preview) return 0;
  for (const step of steps(plan)) {
    const result = runStep(step);
    console.log(JSON.stringify(result));
    runs.push(result);
    if (!result.complete || result.exit !== 0) break;
  }
  let outcome = verifyResults(plan, runs);
  if (!focused && outcome === 'passed' && initial.fingerprint !== snapshot().fingerprint) outcome = 'inputs-changed';
  console.log(JSON.stringify({ outcome, elapsedMs: Math.round(performance.now() - start) }));
  return outcome === 'passed' ? 0 : 1;
}

if (import.meta.main) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    const known = ['usage-edit-repair-or-commit-pr-with-target', 'repair-needs-ancestor', 'git-input', 'ambiguous-revision', 'not-repository-root',
      'invalid-verdict', 'incomplete-diff', 'unsupported-input', 'empty-diff', 'target-branch-required', 'stale-target', 'missing-test', 'empty-selection'];
    console.error(JSON.stringify({ outcome: known.includes(error.message) ? error.message : 'l1-error' }));
    process.exitCode = 1;
  }
}
