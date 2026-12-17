import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const { contractChanges, planContracts, checkContracts, contractResult, failedChecks, runFastContracts, packObjects } =
  await import(new URL('../../tools/ci/fast-contracts.mjs', import.meta.url).href);
const { steps, runStep, verifyResults } = await import(new URL('../../tools/l1.mjs', import.meta.url).href);
const unit = (name: string) => 'tests/unit/' + name + '.test.ts';
const service = (name: string) => 'tests/service/' + name + '.test.ts';
const fixed = [unit('quotation-trail'), unit('binding-exceptions'), unit('outward-docx'), service('delivery-counterexamples')];
const modified = (...paths: string[]) => paths.map(path => ({ status: 'M', paths: [path] }));

it('copies only the requested upgrade objects without staging a pack in the source checkout', () => {
  const root = mkdtempSync(join(tmpdir(), 'ai7-upgrade-input-'));
  const source = join(root, 'source'), target = join(root, 'target');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args,
    { cwd, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    for (const cwd of [source, target]) {
      mkdirSync(cwd);
      git(cwd, 'init', '-q', '--template=', '--object-format=sha1');
    }
    const blob = (name: string) => {
      writeFileSync(join(source, name), name);
      return git(source, 'hash-object', '-w', name);
    };
    const needed = blob('needed'), unrelated = blob('unrelated');
    // Loose objects remain readable. Make it impossible to create a temporary pack here,
    // even for an administrator, without relying on a particular second drive or ACL.
    const directory = join(source, '.git', 'objects', 'pack');
    rmdirSync(directory);
    writeFileSync(directory, 'unavailable', { flag: 'wx' });
    expect(() => git(target, 'cat-file', '-e', needed)).toThrow();
    packObjects(source, target, new Set([needed]));
    expect(git(target, 'cat-file', 'blob', needed)).toBe('needed');
    expect(() => git(target, 'cat-file', '-e', unrelated)).toThrow();
    expect(() => packObjects(source, target, new Set(['0'.repeat(40)]))).toThrow('git-input');
    expect(git(target, 'cat-file', 'blob', needed)).toBe('needed');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('binds both modes to the full Git diff and the actual checkout, with a single current parent for a candidate', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ai7-contract-git-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args],
    { cwd, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const commit = (name: string) => {
    writeFileSync(join(cwd, name), name);
    git('add', name);
    git('commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  try {
    git('init', '-q');
    const control = commit('first'), base = commit('base'), head = commit('head'), tree = git('rev-parse', 'HEAD^{tree}');
    const pr = ['pr', control, base, head];
    const candidate = ['candidate', control, base, head, tree];
    const snapshot = contractChanges(pr, cwd);
    expect(snapshot.changes).toEqual([{ status: 'A', paths: ['head'] }]);
    expect(snapshot.identity).toMatchObject({ mode: 'pr', control, base, head, tree, mergeBase: base });
    expect(contractChanges(candidate, cwd).identity).toEqual({ ...snapshot.identity, mode: 'candidate' });
    expect(contractChanges(['pr', control, control, head], cwd).identity.fingerprint).not.toBe(snapshot.identity.fingerprint);
    expect(() => contractChanges(['pr', control, head, head], cwd)).toThrow('empty-diff');
    expect(() => contractChanges(['pr', control, base, base], cwd)).toThrow('wrong-checkout');
    expect(() => contractChanges(['candidate', control, control, head, tree], cwd)).toThrow('wrong-checkout');
    expect(() => contractChanges(['candidate', control, base, head, base], cwd)).toThrow('wrong-checkout');
    expect(await runFastContracts(pr, cwd)).toMatchObject({ outcome: 'wrong-control' });
    expect(await runFastContracts([...pr, 'private-marker'], cwd)).toEqual({
      policy: 'wave1-contracts-v2', productVerdict: 'not-run', outcome: 'invalid-arguments',
    });
    expect(contractChanges(pr, cwd)).toEqual(snapshot);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

it('keeps the reviewed examples alongside direct consumers and explicit contracts, widening unbounded impact', async () => {
  const plan = await planContracts(modified('src/service/report-export.ts', fixed[0]!, fixed[3]!));
  const files = steps(plan).flatMap((step: { files: string[] }) => step.files);
  expect(files).toEqual(expect.arrayContaining([...fixed, unit('report-export-v2'), service('review-runs')]));
  expect(new Set(files).size).toBe(files.length);
  expect(plan.excluded.services).toBeGreaterThan(0);
  expect(files.every((file: string) => file.endsWith('.test.ts'))).toBe(true);
  expect(await planContracts(modified(fixed[0]!, 'unmapped.mjs'))).toMatchObject({ excluded: { units: 0, services: 0 } });
  await expect(planContracts([])).rejects.toThrow('empty-diff');
  await expect(planContracts(modified(unit('missing-contract')))).rejects.toThrow('missing-test');
});

it('refuses a shortened counterexample, a rewritten helper or reporter and a missing adjacent file', async () => {
  const adjacent = unit('report-export');
  const plan = await planContracts(modified(adjacent));
  const paths = [...fixed, adjacent, 'tests/support/quotation-trail.ts', 'tools/l1-reporter.mjs', 'vitest.config.ts'];
  const control = new Map(paths.map(file => [file, 'reviewed']));
  for (const file of paths.filter(path => path !== adjacent)) {
    expect(() => checkContracts(control, new Map(control).set(file, 'replacement'), plan)).toThrow();
  }
  expect(() => checkContracts(control, new Map(control).set(adjacent, 'new business expectation'), plan)).not.toThrow();
  for (const alias of ['tests/support/quotation-trail.js', 'tests/unit/product-verdict.verdict.ts', 'tests/service/package.json']) {
    expect(() => checkContracts(control, new Map(control).set(alias, 'fake'), plan)).toThrow('control-mismatch');
  }
  const missing = new Map(control);
  missing.delete(adjacent);
  expect(() => checkContracts(control, missing, plan)).toThrow('missing-test');
  expect(() => checkContracts(control, new Map(control), plan)).not.toThrow();
});

it('requires every reviewed case and the exact file and shard identities even on exit zero', async () => {
  const plan = await planContracts(modified(fixed[0]!));
  const counts = [7, 23, 71, 17];
  const row = (file: string, total = counts[fixed.indexOf(file)]!) =>
    ({ file, total, passed: total, failed: 0, skipped: 0, state: 'passed' });
  const run = (id: string, files: ReturnType<typeof row>[]) => ({ id, files, complete: true, exit: 0 });
  const units = run('unit', plan.units.map((file: string) => row(file)));
  const serviceRun = run('service-1', [row(fixed[3]!)]);
  const verify = (file: ReturnType<typeof row>) => contractResult(plan, [units, run('service-1', [file])]);
  expect(await contractResult(plan, [units])).toMatchObject({ outcome: 'missing-step', missing: 1 });
  expect(await verify(row('private-marker', 17))).toEqual({
    outcome: 'file-mismatch', slowestSeconds: 0, elapsedSeconds: [0, 0], reported: 4, missing: 1, skipped: 0, passed: 118, failed: 0,
  });
  expect(await verify(row(fixed[3]!, 16))).toMatchObject({ outcome: 'incomplete-counterexamples' });
  expect(await verify({ ...row(fixed[3]!), passed: 16, skipped: 1 })).toMatchObject({ outcome: 'required-skip' });
  expect(await contractResult(plan, [units, { ...serviceRun, exit: 1 }])).toMatchObject({ outcome: 'step-failed' });
  expect(await contractResult(plan, [units, serviceRun])).toEqual({
    outcome: 'passed', slowestSeconds: 0, elapsedSeconds: [0, 0], reported: 4, missing: 0, skipped: 0, passed: 118, failed: 0,
  });
});

it('runs Vitest with the external reporter and discards untrusted diagnostics even on failure', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ai7-contract-run-'));
  const file = unit('fixture');
  const plan = { stage: 'contracts', units: [file], services: [], shards: [] };
  const execute = (body: string) => {
    const source = "import { it } from 'vitest';\nit('private-marker', () => { " + body + " });";
    writeFileSync(join(cwd, file), source);
    const run = runStep(steps(plan)[0], cwd, process.cwd());
    expect(JSON.stringify(run)).not.toContain('private-marker');
    const diagnostics = failedChecks([file], run.files, () => source);
    expect(diagnostics).toEqual(body ? { positions: [1], failedSites: [{ position: 1, line: 2, kind: 'error', seconds: expect.any(Number) }] }
      : { positions: [], failedSites: [] });
    return verifyResults(plan, [run]);
  };
  try {
    mkdirSync(join(cwd, 'tests/unit'), { recursive: true });
    mkdirSync(join(cwd, 'tests/support'), { recursive: true });
    writeFileSync(join(cwd, 'tests/support/development-renderer.ts'), '');
    symlinkSync(join(process.cwd(), 'node_modules'), join(cwd, 'node_modules'), 'junction');
    expect(execute("throw new Error('private-marker')")).toBe('step-failed');
    expect(execute('')).toBe('passed');
  } finally { rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }); }
});

it('limits a failed group to verified test definitions in the expected member order', () => {
  const members = Array.from({ length: 12 }, (_, i) => unit('slot-' + i));
  const rows = [
    { file: 'private-marker', state: 'failed', failedSites: [2] },
    { file: members[3], state: 'failed', failedSites: [2, 2, 0, 1, 3, -4, 99999, 'private-marker', null, 1.5] },
    { file: members[0], state: 'passed', failedSites: [2] },
  ];
  // Missing reports keep their positions. Neither a path nor a reported integer is a test identity.
  expect(failedChecks(members, rows, () => "// private-marker\r\n  it.each([1])('case', () => {});\r\n")).toEqual({
    positions: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11], failedSites: [{ position: 4, line: 2 }],
  });
});

it('admits only the exact quotation and whole preference tightenings, including after the target advances', async () => {
  const quote = 'tests/support/quotation-trail.ts', binding = 'tests/support/binding-exceptions.ts';
  const review = 'tests/support/counterexample-review.ts';
  const plan = await planContracts(modified(quote, binding, review));
  expect([...plan.units, ...plan.services].sort()).toEqual([...fixed].sort());
  const declaration = (name: string, value: string) => 'export const KNOWN_' + name + '_DEFECT: readonly string[] = ' + value + ';\n';
  const fixture = (quotation: boolean, preference: boolean) => new Map(fixed.map(file => [file, 'original-test']))
    .set(quote, declaration('QUOTATION', quotation ? '[]' : "['a',\n  'b']") + 'export const helper = 1;\n')
    .set(binding, ['SELECTOR', 'BUDGET', 'OVERFLOW', 'TRAIL'].map(name =>
      declaration(name, preference ? '[]' : "['x'].flatMap(value => [value])")).join(''))
    .set(review, declaration('TASK', preference ? '[]' : "losses('group')"));
  const original = fixture(false, false), quotes = fixture(true, false), preferences = fixture(false, true), both = fixture(true, true);
  for (const candidate of [original, quotes, preferences, both]) {
    expect(() => checkContracts(original, candidate, plan)).not.toThrow();
  }
  for (const path of [binding, review]) {
    expect(() => checkContracts(original, new Map(original).set(path, preferences.get(path)!), plan)).toThrow('control-mismatch');
  }
  const strict = both.get(quote)!;
  for (const edit of [strict.replace('QUOTATION', 'OTHER'), strict.replace('readonly ', ''), strict.replace('1;', '2;'),
    strict.replace('= [];', "= ['extra'];"), strict.replace('= [];', '= run();'), strict + 'run();\n']) {
    expect(() => checkContracts(original, new Map(both).set(quote, edit), plan)).toThrow('control-mismatch');
  }
  expect(() => checkContracts(both, preferences, plan)).toThrow('control-mismatch');
  expect(() => checkContracts(original, preferences, plan, quotes)).toThrow('control-mismatch');
  expect(() => checkContracts(original, both, plan, quotes)).not.toThrow();
  const added = new Map(both).set(unit('new-regression'), 'new-test');
  expect(() => checkContracts(original, added, plan)).not.toThrow();
  expect(() => checkContracts(added, both, plan)).not.toThrow();
});

it('accepts only a literal release version increase while keeping package bytes and the lock pinned', async () => {
  const plan = await planContracts(modified('package.json'));
  expect(plan.units).toContain(unit('check-version'));
  expect(plan.services).toContain(service('data-version'));
  expect(plan.excluded.services).toBeGreaterThan(0);
  const manifest = (version: string) => '{"name":"fixture","version":"' + version + '","scripts":{"test":"run"},"dependencies":{"a":"1"}}\n';
  const control = new Map<string, string>([...plan.units, ...plan.services].map(file => [file, 'test']))
    .set('package.json', manifest('1.0.0-rc.9')).set('pnpm-lock.yaml', 'lock');
  const candidate = (text: string) => new Map(control).set('package.json', text);
  const next = manifest('1.0.0-rc.10');
  expect(() => checkContracts(control, candidate(next), plan)).not.toThrow();
  for (const invalid of [manifest('1.0.0-rc.0'), manifest('01.0.0'), manifest('1.0.0-rc.8'), manifest('1.0.0+build'),
    next.replace('"name"', '"version":"1.0.0","name"'), next.replace('run', 'other'), next.replace('"1"', '"2"'),
    next.replace('fixture', 'other'), next.trim()]) {
    expect(() => checkContracts(control, candidate(invalid), plan)).toThrow('control-mismatch');
  }
  expect(() => checkContracts(control, candidate(next).set('pnpm-lock.yaml', 'new'), plan)).toThrow('control-mismatch');
  expect(() => checkContracts(control, control, plan, candidate(next))).toThrow('control-mismatch');
  expect(() => checkContracts(control, candidate(manifest('1.0.0')), plan, candidate(next))).not.toThrow();
});
