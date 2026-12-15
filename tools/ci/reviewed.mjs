import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { readChanges } from '../l1-diff.mjs';

const pin = 'tools/ci/reviewed-batch.json';
const valid = value => /^[0-9a-f]{40}$/u.test(value);
const test = /^tests\/(unit|service)\/[\w/-]+\.test\.ts$/u;
const reviewedModels = [
  'tests/fixtures/model/sample1-review-cross-chapter-authored.json',
  'tests/fixtures/model/sample1-review-cross-chapter-controls.json',
];
const reviewedInputs = ['pnpm-workspace.yaml', 'tools/build.mjs', ...reviewedModels];
const admitted = /^(?:tools\/(?:ci\/.+|l1[\w-]*\.mjs)|\.github\/workflows\/e2e(?:-[\w-]+)?\.yml|e2e\/.+|tests\/(?:support|service|unit)\/.+|(?:package|tsconfig)\.json|pnpm-lock\.yaml|THIRD_PARTY_NOTICES\.md|vitest\.config\.ts)$/u;

function git(root, ...args) {
  return execFileSync('git', ['--no-replace-objects', '--no-optional-locks', '-C', root, ...args],
    { cwd: import.meta.dirname, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, encoding: 'utf8' }).trim();
}

// Built in the integrator's independently reviewed control, never in the PR checkout.
// Only ordinary test names are inputs. The fixed observers and strict product verdict
// always run in addition to this list. The pin itself must be absent from the product.
export function reviewedPlan(root, control, base, head, pr, extra) {
  if (![base, head, control].every(valid) || !Number.isSafeInteger(pr) || pr <= 0 ||
      !Array.isArray(extra) || !extra.every(file => test.test(file))) throw new Error('invalid-review');
  if (git(root, 'rev-parse', '--is-shallow-repository') !== 'false' ||
      git(root, 'ls-tree', head, '--', pin) || git(root, 'ls-tree', control, '--', pin) ||
      git(root, 'merge-base', '--all', control, head) !== base) throw new Error('dependent-control');
  const authored = readChanges({ cwd: root, base, head: control });
  const target = readChanges({ cwd: root, base, head });
  if (authored.mergeBase !== base || target.mergeBase !== base ||
      !authored.paths.every(path => admitted.test(path) || reviewedInputs.includes(path))) throw new Error('dependent-control');
  if (!/^export const PR_GATE_ACTIVE = false;$/mu.test(
    git(root, 'show', base + ':tools/ci/release-authority.mjs'))) throw new Error('manual-retired');
  // Bind regular Git objects without opening model content. Matching deletions are not evidence.
  const models = git(root, 'ls-tree', '-z', head, '--', ...reviewedModels).split('\0');
  if (!reviewedModels.every(path => models.some(entry => entry.startsWith('100644 blob ') && entry.endsWith('\t' + path))) ||
      target.paths.some(path => path.startsWith('tests/fixtures/model/') && !reviewedModels.includes(path))) {
    throw new Error('invalid-review');
  }
  // Only the separate, reviewed copy can introduce new deps or revised observation code.
  git(root, 'diff', '--quiet', control, head, '--', 'e2e/', 'package.json', 'pnpm-lock.yaml', ...reviewedInputs,
    'THIRD_PARTY_NOTICES.md', 'tools/l1*.mjs', 'tools/ci/fast-contracts.mjs', 'vitest.config.ts');
  const tests = [...new Set([...extra, ...target.paths.filter(path => test.test(path))])].sort();
  if (!['unit', 'service'].every(layer => tests.some(file => file.startsWith('tests/' + layer + '/')))) {
    throw new Error('incomplete-review');
  }
  const available = new Set(git(root, 'ls-tree', '-rz', '--name-only', head, '--', 'tests/unit', 'tests/service').split('\0'));
  if (!tests.every(file => available.has(file))) throw new Error('incomplete-review');
  return { pr, base, head, tree: git(root, 'rev-parse', head + '^{tree}'), fingerprint: target.fingerprint, tests };
}

// The pin sits alone on an independent control commit. Check it from committed Git data
// before running contracts and again before the only pre-cutover publisher may act.
export function verifyReview(root, control, base, head, pr) {
  if (!valid(control) || git(root, 'rev-parse', 'HEAD') !== control ||
      git(root, 'status', '--porcelain', '--untracked-files=all')) throw new Error('wrong-control');
  const parent = git(root, 'show', '-s', '--format=%P', control);
  if (!valid(parent) || git(root, 'diff', '--name-only', parent, control) !== pin) throw new Error('invalid-review');
  const plan = JSON.parse(git(root, 'show', control + ':' + pin));
  const actual = reviewedPlan(root, parent, base, head, pr, plan.tests);
  if (!isDeepStrictEqual(plan, actual)) throw new Error('invalid-review');
  return actual;
}

export function prepareReview(root, base, head, pr, extra) {
  if (git(root, 'status', '--porcelain', '--untracked-files=all')) throw new Error('wrong-control');
  const plan = reviewedPlan(root, git(root, 'rev-parse', 'HEAD'), base, head, pr, extra);
  writeFileSync(join(root, pin), JSON.stringify(plan, null, 2) + '\n', { flag: 'wx' });
  return plan;
}

if (import.meta.main) {
  const [command, base, head, pr, ...extra] = process.argv.slice(2);
  try {
    const root = process.cwd();
    if (!/^[1-9]\d*$/u.test(pr)) throw new Error();
    if (command === 'prepare') console.log(JSON.stringify(prepareReview(root, base, head, Number(pr), extra)));
    else if (command === 'verify' && extra.length === 1) console.log(JSON.stringify(verifyReview(root, extra[0], base, head, Number(pr))));
    else throw new Error();
  } catch { console.error('REVIEW/refused'); process.exitCode = 1; }
}
