import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { verifyReview } from './reviewed.mjs';
import { readChanges } from '../l1-diff.mjs';
import { isReleaseVersion } from '../release-version.mjs';

// From a fresh, credential-free, read-only test job, before running other candidate steps:
// node ../control/tools/ci/fast-contracts.mjs pr        CONTROL BASE HEAD
// node ../control/tools/ci/fast-contracts.mjs candidate CONTROL BASE COMMIT TREE
// node ../control/tools/ci/fast-contracts.mjs reviewed  CONTROL BASE HEAD PR
// The caller pins the control checkout and its dependencies, supplies current refs and
// revalidates them at publication. This job has no authority to publish its own result.
// Canonical paths come from the operating system's own resolver: the JavaScript one keeps a Windows 8.3 short name
// (`RUNNER~1`) as it is, so a test asserting the canonical path would then disagree with its own temporary directory.
const canonical = realpathSync.native;
const controlRoot = canonical(resolve(import.meta.dirname, '../..'));
const policy = 'wave1-contracts-v2';
// Counts are the reviewed counterexamples, never the separate product verdicts.
const fixed = new Map([
  ['tests/unit/quotation-trail.test.ts', 7],
  ['tests/unit/binding-exceptions.test.ts', 23],
  ['tests/unit/outward-docx.test.ts', 71],
  ['tests/service/delivery-counterexamples.test.ts', 17],
]);
// Only the small trusted observation surface is revision-bound. Ordinary unit and service
// assertions evolve with the product and still run as affected tests. Include the .js aliases
// used by NodeNext, so a sibling cannot silently replace an imported TypeScript observer.
const observation = /^(?:tests\/(?:support\/(?:quotation-chain|quotation-trail|binding-exceptions|counterexample-review|captured-ordinary-transport|review-synthesis-answer|outward-docx|sample1-baseline|apply-crash-child|temp-data-root|development-renderer)\.|(?:unit|service)\/product-verdict\.)|(?:.*\/)?(?:package\.json|tsconfig\.json)$)/iu;
const quotation = 'tests/support/quotation-trail.ts';
const binding = 'tests/support/binding-exceptions.ts';
const review = 'tests/support/counterexample-review.ts';
const groups = [
  { [quotation]: ['QUOTATION'] },
  { [binding]: ['SELECTOR', 'BUDGET', 'OVERFLOW', 'TRAIL'], [review]: ['TASK'] },
];
const consumers = new Map([
  [quotation, ['tests/unit/quotation-trail.test.ts', 'tests/service/delivery-counterexamples.test.ts']],
  [binding, ['tests/unit/binding-exceptions.test.ts', 'tests/service/delivery-counterexamples.test.ts']],
  [review, ['tests/service/delivery-counterexamples.test.ts']],
  ['package.json', ['tests/unit/check-version.test.ts', 'tests/unit/build-identity.test.ts',
    'tests/unit/data-version-labels.test.ts', 'tests/service/database-exports.test.ts', 'tests/service/data-version.test.ts']],
]);

function git(cwd, ...args) {
  const run = spawnSync('git', ['--no-optional-locks', '--no-replace-objects', '-C', cwd, ...args], {
    cwd: controlRoot, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 32 * 1024 * 1024,
  });
  if (run.error || run.status !== 0) throw new Error('git-input', { cause: args[0] });
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(run.stdout);
}

export function contractChanges(args, cwd) {
  const [mode, control, base, head, tree] = args;
  const review = mode === 'reviewed' && args.length === 5 && /^[1-9]\d*$/u.test(tree);
  if (!(review || (mode === 'pr' && args.length === 4) || (mode === 'candidate' && args.length === 5)) ||
      !args.slice(1, review ? 4 : args.length).every(id => /^[a-f0-9]{40}$/.test(id))) throw new Error('invalid-arguments');
  if (git(cwd, 'rev-parse', '--is-shallow-repository') !== 'false\n' || git(cwd, 'replace', '-l')) {
    throw new Error('incomplete-history');
  }
  const [tip, actualTree, parents] = git(cwd, 'show', '-s', '--format=%H%n%T%n%P', 'HEAD', '--').split('\n');
  if (tip !== head || (mode === 'candidate' && (actualTree !== tree || parents !== base))) throw new Error('wrong-checkout');
  const snapshot = readChanges({ cwd, base, head });
  if (snapshot.base !== base || snapshot.head !== head) throw new Error('wrong-checkout');
  const { mergeBase, changes, fingerprint } = snapshot;
  return { identity: { policy, mode, ...(review ? { pr: Number(tree) } : {}), control, base, head, tree: actualTree, mergeBase, fingerprint }, changes };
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

// Expand only these four blobs for comparison. The execution copy still has to match
// the original subject object IDs, including the stricter expectations.
function comparison(cwd, commit, files) {
  const inputs = new Map(files);
  for (const path of [...groups.flatMap(Object.keys), 'package.json']) {
    inputs.set(path, git(cwd, 'cat-file', 'blob', commit + ':' + path));
  }
  return inputs;
}

// Rewrite only the reviewed source, never parse a candidate initializer as code.
function emptied(source, names) {
  for (const name of names) {
    const declaration = new RegExp('^(export const KNOWN_' + name + '_DEFECT: readonly string\\[\\] = )[^;]+;$', 'gm');
    if (source.match(declaration)?.length !== 1) throw new Error('control-mismatch');
    source = source.replace(declaration, '$1[];');
  }
  return source;
}

function versionAdvance(before, after) {
  // Read the root version, then reconstruct the entire manifest from the reviewed
  // bytes. A second key or an unrelated edit cannot disappear through JSON parsing.
  const from = JSON.parse(before)?.version;
  const to = JSON.parse(after)?.version;
  if (!isReleaseVersion(from) || !isReleaseVersion(to)) return false;
  const field = /("version"\s*:\s*")([^"]+)"/g;
  const matches = [...before.matchAll(field)];
  if (matches.length !== 1 || matches[0][2] !== from ||
      before.replace(field, (_, prefix) => prefix + to + '"') !== after) return false;
  const a = from.split(/\.|-rc\./);
  const b = to.split(/\.|-rc\./);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return Number(a[i]) < Number(b[i]);
  return a[3] !== undefined && (b[3] === undefined || BigInt(a[3]) < BigInt(b[3]));
}

// A batch can outlive its initial target. A later candidate must also retain every
// tightening already merged into the current base, even if control still lists defects.
export function checkContracts(control, subject, plan, base = control) {
  const expected = new Map(control);
  const changed = path => [control, base].some(source => source.get(path) !== subject.get(path));
  for (const group of groups) {
    if (!Object.keys(group).some(changed)) continue;
    for (const [path, names] of Object.entries(group)) {
      if (!control.has(path)) throw new Error('control-mismatch');
      expected.set(path, emptied(control.get(path), names));
    }
  }
  if (changed('package.json')) {
    const after = subject.get('package.json');
    for (const before of new Set([control.get('package.json'), base.get('package.json')])) {
      if (before !== after && (!before || !after || !versionAdvance(before, after))) throw new Error('control-mismatch');
    }
    expected.set('package.json', after);
  }
  const pinned = /^(?:tools\/(?:ci\/fast-contracts|check[\w-]*|build|bootstrap|doctor|l1(?:-diff|-selection|-reporter)?)\.mjs$|config\/dependency-artifacts\.json$|SampleBooks\/|tests\/fixtures\/model\/|vitest\.config\.|pnpm-lock\.yaml$|pnpm-workspace\.yaml$|\.npmrc$|\.gitattributes$)/i;
  for (const path of new Set([...control.keys(), ...subject.keys()])) {
    if ((pinned.test(path) || observation.test(path)) && expected.get(path) !== subject.get(path)) throw new Error('control-mismatch');
  }
  for (const file of new Set([...fixed.keys(), ...plan.units, ...plan.services])) {
    if (!subject.has(file)) throw new Error('missing-test');
    if (fixed.has(file) && (!control.has(file) || control.get(file) !== subject.get(file))) throw new Error('test-replaced');
  }
}

function readBlob(source, oid) {
  if (!lstatSync(source).isFile() || canonical(source) !== source) throw new Error('wrong-checkout');
  const data = readFileSync(source);
  if (createHash('sha1').update('blob ' + data.length + '\0').update(data).digest('hex') !== oid) {
    throw new Error('wrong-checkout');
  }
  return data;
}

// The migration tests execute specific historical services. Supply only the Git
// objects needed by their normal archive commands, without a working repository's
// configuration, refs, parent history, hooks or alternates.
const released = '790acbcbde8ca268217b152194f83241d1f13d10';
const learning = ['2f2d909c916f842afd5ba13f9a72ef9db8e1263a',
  '7bea0e75d2c5de10484f0b0c0f981c051628b662'];
const history = new Map([
  // The inherited SampleBook is built by the released service, then reopened by 0.7.9.
  ['baseline-open', [released, '80e21ec698d0a9e3d762d4ab7b668fda6d3dd2da']],
  // Check repair after both the 0.8.1 trial and its pre-merge-repair development build.
  ['database-merge', ['3cca32be5ab30a8cdb95d649ac7bd158cf772cfe', 'c13a5881cdd6f4140694a4a211596cddc0b0b8b8']],
  ['upgrade-rehearsal', [released, '3031f87a1b7cf01899ff25e99fba94867d4ad31c']],
  ['review-synthesis', [released]],
  ['native-web-runs', [learning[1]]],
  ['learning-curation', learning],
  ['ordinary-production', [...learning, 'a5183b239606678d30ff05242b04d973344e6c5b',
    '985f4e10f4b155605f71a000877cd12fe3c91fcc', '3b18a7512a6010e5f208db8f3396f158d763e71c']],
  ['in-app-upgrade', [released, 'da44971a048719e18cbaa7f59436f3ea477d8309',
    '416adb15a9dcf76b2f49e202775597645286c18e', '19d26391cab7393251fea4b8dfeb9c3492569459',
    '2a49562074529baf25f5073a22d561d6eaecf132', '75b616b3d9979cacebc419c573fa264d73782457']],
]);

export function packObjects(source, root, ids) {
  // A named pack is staged in the source object store and then renamed. The
  // checkout may be read-only or on a different drive from the temporary copy.
  // Send a self-contained pack and let only the destination install it.
  const pack = spawnSync('git', ['--no-replace-objects', '--no-optional-locks', '-C', source,
    'pack-objects', '--quiet', '--threads=1', '--stdout'], {
    cwd: controlRoot, windowsHide: true, input: [...ids].join('\n') + '\n',
    stdio: ['pipe', 'pipe', 'ignore'], maxBuffer: 32 * 1024 * 1024,
  });
  if (pack.error || pack.status !== 0) throw new Error('git-input', { cause: 'pack-objects' });
  const index = spawnSync('git', ['--no-replace-objects', '--no-optional-locks', '-C', root,
    'index-pack', '--stdin'], {
    cwd: controlRoot, windowsHide: true, input: pack.stdout, stdio: ['pipe', 'ignore', 'ignore'],
  });
  if (index.error || index.status !== 0) throw new Error('git-input', { cause: 'index-pack' });
}

function copyUpgradeInputs(cwd, root, step) {
  const revisions = new Set();
  for (const [suite, ids] of history) {
    if (step.files?.includes('tests/service/' + suite + '.test.ts')) for (const id of ids) revisions.add(id);
  }
  if (!revisions.size) return;
  git(root, 'init', '--quiet', '--template=', '--object-format=sha1');
  const objects = new Set(revisions);
  for (const id of revisions) {
    objects.add(git(controlRoot, 'rev-parse', '--verify', id + '^{tree}').trim());
    // git archive traverses directory entries even for a path-limited export.
    for (const oid of git(controlRoot, 'ls-tree', '-rd', '--format=%(objectname)', id).trim().split('\n')) objects.add(oid);
    const blobs = git(controlRoot, 'ls-tree', '-r', '--format=%(objectname)', id, '--', 'src', 'config', 'package.json', '.gitattributes');
    for (const oid of blobs.trim().split('\n')) objects.add(oid);
  }
  packObjects(controlRoot, root, objects);
  // The maintenance build reads only the exact source commit as its build identity.
  const head = git(cwd, 'rev-parse', 'HEAD').trim();
  packObjects(cwd, root, [head]);
  git(root, 'update-ref', '--no-deref', 'HEAD', head);
}

// A fresh tracked copy per step prevents one shard planting inputs for another.
// The runner, config, reporter and restored dependencies come from the control checkout.
function runInCopy(cwd, files, step, runStep) {
  const root = mkdtempSync(join(canonical(tmpdir()), 'ai7-contracts-'));
  try {
    for (const [path, oid] of files) {
      const dest = join(root, path);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, readBlob(join(cwd, path), oid), { flag: 'wx' });
    }
    copyUpgradeInputs(cwd, root, step);
    symlinkSync(join(controlRoot, 'node_modules'), join(root, 'node_modules'), 'junction');
    const run = runStep(step, root, controlRoot);
    for (const [path, oid] of files) readBlob(join(root, path), oid);
    return run;
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

// `read` gives the text of a candidate file, so an added source file can be matched with the changed files that use it.
export async function planContracts(changes, read = null) {
  const { selectAdjacentTests } = await import('../l1-selection.mjs');
  const affected = changes.flatMap(change => {
    const files = change.status === 'M' && change.paths.length === 1 && consumers.get(change.paths[0]);
    return files ? files.map(file => ({ status: 'M', paths: [file] })) : [change];
  });
  return selectAdjacentTests(affected, controlRoot, [...fixed.keys()], read);
}

async function reviewedContracts(tests) {
  const { loadServiceWeights, planServiceShards } = await import('../../tests/support/duration-sequencer.ts');
  const files = [...new Set([...fixed.keys(), ...tests])];
  const units = files.filter(path => path.startsWith('tests/unit/'));
  const services = files.filter(path => path.startsWith('tests/service/'));
  return { stage: 'contracts', units, services, reasons: ['reviewed-batch'],
    shards: planServiceShards(services, loadServiceWeights(), Math.min(3, services.length)) };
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
    slowestSeconds: Math.max(0, ...actual.map(row => row.slowestSeconds ?? 0)),
    elapsedSeconds: runs.map(run => Math.round((run.elapsedMs ?? 0) / 1000)),
    passed: actual.reduce((sum, row) => sum + row.passed, 0),
    failed: actual.reduce((sum, row) => sum + row.failed, 0),
    skipped: actual.reduce((sum, row) => sum + row.skipped, 0) };
}

// Resolve locations against the exact test file, never a worker's output or file name.
// No report, an early exit or an unlocated failure still has its original position.
export function failedChecks(members, rows, source) {
  const positions = [], failedSites = [];
  for (const [i, file] of members.entries()) {
    const row = rows.find(entry => entry.file === file);
    if (row?.state === 'passed') continue;
    const position = i + 1;
    positions.push(position);
    if (row?.state === 'failed' && Array.isArray(row.failedSites) && failedSites.length < 10) {
      const lines = source(file).split('\n');
      for (const line of new Set(row.failedSites)) {
        if (Number.isSafeInteger(line) && line > 0 && line <= lines.length &&
            /^\s*(?:it|test)\s*[.(<]/u.test(lines[line - 1])) {
          const why = row.failures?.find(entry => entry.line === line);
          failedSites.push({ position, line, ...(why ? { kind: why.kind, seconds: why.seconds } : {}) });
        }
        if (failedSites.length === 10) break;
      }
    }
    if (positions.length === 10) break;
  }
  return { positions, failedSites };
}

function checkControl(control, cwd) {
  // An isolated test copy lacks its own checkout. Never let Git discover an enclosing repository.
  if (cwd === controlRoot || !existsSync(join(controlRoot, '.git')) ||
      git(controlRoot, 'rev-parse', 'HEAD') !== control + '\n' ||
      git(controlRoot, 'status', '--porcelain', '--untracked-files=all')) throw new Error('wrong-control');
}

export async function runFastContracts(args, cwd = process.cwd()) {
  const result = { policy, productVerdict: 'not-run' };
  let stage;
  try {
    cwd = canonical(cwd);
    const { identity, changes } = contractChanges(args, cwd);
    Object.assign(result, identity);
    checkControl(identity.control, cwd);
    const { steps, runStep, productVerdict } = await import('../l1.mjs');
    const review = identity.mode === 'reviewed' ? verifyReview(controlRoot, identity.control,
      identity.base, identity.head, identity.pr) : null;
    if (review && (review.fingerprint !== identity.fingerprint || review.tree !== identity.tree)) throw new Error('invalid-review');
    const files = inventory(cwd, identity.head);
    const trusted = comparison(controlRoot, identity.control, inventory(controlRoot, identity.control));
    const subject = comparison(cwd, identity.head, files);
    if (review) {
      // The reviewed inputs replace the original base only for that exact batch.
      // Even version-only changes or defect tightenings require byte agreement here.
      for (const path of [...groups.flatMap(Object.keys), 'package.json']) {
        if (subject.get(path) !== trusted.get(path)) throw new Error('control-mismatch');
      }
    }
    checkContracts(trusted, subject, { units: [], services: [] }, review ? trusted : comparison(cwd, identity.base));
    const plan = review ? await reviewedContracts(review.tests)
      : await planContracts(changes, path => files.has(path) ? readBlob(join(cwd, path), files.get(path)).toString('utf8') : null);
    const expected = steps(plan);
    Object.assign(result, { units: plan.units.length, services: plan.services.length, reasons: plan.reasons,
      planDigest: createHash('sha256').update(JSON.stringify([identity, expected])).digest('hex') });
    if ([...plan.units, ...plan.services].some(path => !files.has(path))) throw new Error('missing-test');
    // Always ask the product the strict question. A known defect can explain a red
    // verdict, never turn a detection-only framework pass into product clearance.
    stage = 'verdict';
    const verdict = runInCopy(cwd, files, 'all', productVerdict);
    result.productVerdict = verdict.outcome;
    checkControl(identity.control, cwd);
    const runs = [];
    // Run the reviewed files before any candidate-authored test, even on the same shard.
    for (const core of [true, false]) {
      for (const step of expected) {
        const members = step.files.filter(file => fixed.has(file) === core);
        if (!members.length) continue;
        stage = (core ? 'fixed-' : '') + step.id;
        const run = runInCopy(cwd, files, { ...step, files: members }, runStep);
        checkControl(identity.control, cwd);
        const prior = runs.find(row => row.id === step.id);
        if (prior) {
          prior.files.push(...run.files);
          prior.complete &&= run.complete;
          prior.exit ||= run.exit;
        } else runs.push(run);
        if (!run.complete || run.exit !== 0) {
          const diagnosis = failedChecks(members, run.files,
            file => readBlob(join(cwd, file), files.get(file)).toString('utf8'));
          return { ...result, outcome: 'step-failed', stage, ...diagnosis };
        }
      }
    }
    stage = 'recheck';
    if (contractChanges(args, cwd).identity.fingerprint !== identity.fingerprint) throw new Error('inputs-changed');
    const summary = await contractResult(plan, runs);
    return { ...result, ...summary, outcome: summary.outcome === 'passed' ? verdict.outcome : summary.outcome };
  } catch (error) {
    const known = ['invalid-arguments', 'incomplete-history', 'wrong-checkout', 'git-input', 'ambiguous-revision',
      'incomplete-diff', 'empty-diff', 'incomplete-tree', 'unsupported-input', 'wrong-control', 'control-mismatch',
      'invalid-review', 'dependent-control', 'manual-retired', 'incomplete-review', 'missing-test', 'test-replaced', 'empty-selection', 'inputs-changed'];
    const operations = ['init', 'rev-parse', 'ls-tree', 'pack-objects', 'index-pack', 'update-ref', 'status'];
    const operation = error.message === 'git-input' && operations.includes(error.cause) ? error.cause : undefined;
    return { ...result, outcome: known.includes(error.message) ? error.message : 'contract-error',
      ...(stage ? { stage } : {}), ...(operation ? { operation } : {}) };
  }
}

if (import.meta.main) {
  const result = await runFastContracts(process.argv.slice(2));
  console.log(JSON.stringify(result));
  process.exitCode = result.outcome === 'passed' ? 0 : 1;
}
