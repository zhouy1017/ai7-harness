import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { readChanges } from '../l1-diff.mjs';

// From a fresh, credential-free, read-only test job, before running other candidate steps:
// node ../control/tools/ci/fast-contracts.mjs pr        CONTROL BASE HEAD
// node ../control/tools/ci/fast-contracts.mjs candidate CONTROL BASE COMMIT TREE
// The caller pins the control checkout and its dependencies, supplies current refs and
// revalidates them at publication. This job has no authority to publish its own result.
const controlRoot = realpathSync(resolve(import.meta.dirname, '../..'));
const policy = 'fast-contracts-v1';
// Counts are the reviewed counterexamples, never the separate product verdicts.
const fixed = new Map([
  ['tests/unit/quotation-trail.test.ts', 7],
  ['tests/unit/binding-exceptions.test.ts', 23],
  ['tests/unit/outward-docx.test.ts', 71],
  ['tests/service/delivery-counterexamples.test.ts', 17],
]);

function git(cwd, ...args) {
  const run = spawnSync('git', ['--no-optional-locks', '--no-replace-objects', ...args], {
    cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 32 * 1024 * 1024,
  });
  if (run.error || run.status !== 0) throw new Error('git-input');
  return new TextDecoder('utf-8', { fatal: true }).decode(run.stdout);
}

export function contractChanges(args, cwd) {
  const [mode, control, base, head, tree] = args;
  if (!((mode === 'pr' && args.length === 4) || (mode === 'candidate' && args.length === 5)) ||
      !args.slice(1).every(id => /^[a-f0-9]{40}$/.test(id))) throw new Error('invalid-arguments');
  if (git(cwd, 'rev-parse', '--is-shallow-repository') !== 'false\n' || git(cwd, 'replace', '-l')) {
    throw new Error('incomplete-history');
  }
  const [tip, actualTree, parents] = git(cwd, 'show', '-s', '--format=%H%n%T%n%P', 'HEAD', '--').split('\n');
  if (tip !== head || (mode === 'candidate' && (actualTree !== tree || parents !== base))) throw new Error('wrong-checkout');
  const snapshot = readChanges({ cwd, base, head });
  if (snapshot.base !== base || snapshot.head !== head) throw new Error('wrong-checkout');
  const { mergeBase, changes, fingerprint } = snapshot;
  return { identity: { policy, mode, control, base, head, tree: actualTree, mergeBase, fingerprint }, changes };
}

// Never execute an ignored file, symlink, submodule or a candidate dependency installation.
function inventory(cwd, commit) {
  const files = new Map();
  const records = git(cwd, 'ls-tree', '-rz', '--full-tree', commit).split('\0');
  if (records.pop() !== '') throw new Error('incomplete-tree');
  for (const record of records) {
    const match = /^100(?:644|755) blob ([a-f0-9]{40})\t(.+)$/u.exec(record);
    if (!match || /[\\:]|(?:^|\/)(?:\.\.?|\.git|node_modules)(?:\/|$)|(?:\.key\.txt|\.pem|\.key|(?:^|\/)\.env(?:\..*)?)$/i.test(match[2]) ||
        (/\.(?:docx?|rtf|odt|pdf)$/i.test(match[2]) && !match[2].startsWith('SampleBooks/'))) {
      throw new Error('unsupported-input');
    }
    files.set(match[2], match[1]);
  }
  return files;
}

// Pin helpers, configuration, fixtures and selected expectations by Git blob, including
// same-name replacements. A new test can only add to the reviewed inventory.
export function checkContracts(control, subject, plan) {
  const pinned = /^(?:tools\/(?:ci\/fast-contracts|l1(?:-diff|-selection|-reporter)?)\.mjs$|SampleBooks\/|tests\/(?!(?:unit|service)\/.*\.test\.ts$)|vitest\.config\.|tsconfig\.json$|package\.json$|pnpm-lock\.yaml$|pnpm-workspace\.yaml$)/i;
  for (const path of new Set([...control.keys(), ...subject.keys()])) {
    if (pinned.test(path) && control.get(path) !== subject.get(path)) throw new Error('control-mismatch');
  }
  for (const file of [...plan.units, ...plan.services]) {
    if (!subject.has(file)) throw new Error('missing-test');
    if (control.has(file) && control.get(file) !== subject.get(file)) throw new Error('test-replaced');
  }
}

function readBlob(source, oid) {
  if (!lstatSync(source).isFile() || realpathSync(source) !== source) throw new Error('wrong-checkout');
  const data = readFileSync(source);
  if (createHash('sha1').update('blob ' + data.length + '\0').update(data).digest('hex') !== oid) {
    throw new Error('wrong-checkout');
  }
  return data;
}

// A fresh tracked copy per step prevents one shard planting inputs for another.
// The runner, config, reporter and restored dependencies come from the control checkout.
function runInCopy(cwd, files, step, runStep) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'ai7-contracts-'));
  try {
    for (const [path, oid] of files) {
      const dest = join(root, path);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, readBlob(join(cwd, path), oid), { flag: 'wx' });
    }
    symlinkSync(join(controlRoot, 'node_modules'), join(root, 'node_modules'), 'junction');
    const run = runStep(step, root, controlRoot);
    for (const [path, oid] of files) readBlob(join(root, path), oid);
    return run;
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

export async function planContracts(changes) {
  const { selectAdjacentTests } = await import('../l1-selection.mjs');
  return selectAdjacentTests(changes, controlRoot, [...fixed.keys()]);
}

export async function contractResult(plan, runs) {
  const { verifyResults } = await import('../l1.mjs');
  const actual = runs.flatMap(run => run.files);
  const found = new Map(actual.map(row => [row.file, row]));
  const missing = [...plan.units, ...plan.services].filter(file => !found.has(file)).length;
  let outcome = verifyResults(plan, runs);
  if (outcome === 'passed' && [...fixed].some(([file, count]) => found.get(file)?.passed !== count)) {
    outcome = 'incomplete-counterexamples';
  }
  return { outcome, reported: actual.length, missing,
    passed: actual.reduce((sum, row) => sum + row.passed, 0),
    failed: actual.reduce((sum, row) => sum + row.failed, 0),
    skipped: actual.reduce((sum, row) => sum + row.skipped, 0) };
}

function checkControl(control, cwd) {
  if (cwd === controlRoot || git(controlRoot, 'rev-parse', 'HEAD') !== control + '\n' ||
      git(controlRoot, 'status', '--porcelain', '--untracked-files=all')) throw new Error('wrong-control');
}

export async function runFastContracts(args, cwd = process.cwd()) {
  const result = { policy, productVerdict: 'not-run' };
  try {
    cwd = realpathSync(cwd);
    const { identity, changes } = contractChanges(args, cwd);
    Object.assign(result, identity);
    checkControl(identity.control, cwd);
    const { steps, runStep } = await import('../l1.mjs');
    const plan = await planContracts(changes);
    const expected = steps(plan);
    Object.assign(result, { units: plan.units.length, services: plan.services.length, reasons: plan.reasons,
      planDigest: createHash('sha256').update(JSON.stringify([identity, expected])).digest('hex') });
    const files = inventory(cwd, identity.head);
    checkContracts(inventory(controlRoot, identity.control), files, plan);
    const runs = [];
    for (const step of expected) {
      const run = runInCopy(cwd, files, step, runStep);
      runs.push(run);
      checkControl(identity.control, cwd);
      if (!run.complete || run.exit !== 0) break;
    }
    if (contractChanges(args, cwd).identity.fingerprint !== identity.fingerprint) throw new Error('inputs-changed');
    return { ...result, ...await contractResult(plan, runs) };
  } catch (error) {
    const known = ['invalid-arguments', 'incomplete-history', 'wrong-checkout', 'git-input', 'ambiguous-revision',
      'incomplete-diff', 'empty-diff', 'incomplete-tree', 'unsupported-input', 'wrong-control', 'control-mismatch',
      'missing-test', 'test-replaced', 'empty-selection', 'inputs-changed'];
    return { ...result, outcome: known.includes(error.message) ? error.message : 'contract-error' };
  }
}

if (import.meta.main) {
  const result = await runFastContracts(process.argv.slice(2));
  console.log(JSON.stringify(result));
  process.exitCode = result.outcome === 'passed' ? 0 : 1;
}
