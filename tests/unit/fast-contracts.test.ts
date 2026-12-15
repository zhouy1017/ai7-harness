import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const { contractChanges, planContracts, checkContracts, contractResult, runFastContracts } =
  await import(new URL('../../tools/ci/fast-contracts.mjs', import.meta.url).href);
const { steps, runStep, verifyResults } = await import(new URL('../../tools/l1.mjs', import.meta.url).href);
const unit = (name: string) => 'tests/unit/' + name + '.test.ts';
const service = (name: string) => 'tests/service/' + name + '.test.ts';
const fixed = [unit('quotation-trail'), unit('binding-exceptions'), unit('outward-docx'), service('delivery-counterexamples')];
const modified = (...paths: string[]) => paths.map(path => ({ status: 'M', paths: [path] }));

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
      policy: 'fast-contracts-v1', productVerdict: 'not-run', outcome: 'invalid-arguments',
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
  for (const file of paths) {
    expect(() => checkContracts(control, new Map(control).set(file, 'replacement'), plan)).toThrow();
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
    outcome: 'file-mismatch', reported: 4, missing: 1, skipped: 0, passed: 118, failed: 0,
  });
  expect(await verify(row(fixed[3]!, 16))).toMatchObject({ outcome: 'incomplete-counterexamples' });
  expect(await verify({ ...row(fixed[3]!), passed: 16, skipped: 1 })).toMatchObject({ outcome: 'required-skip' });
  expect(await contractResult(plan, [units, { ...serviceRun, exit: 1 }])).toMatchObject({ outcome: 'step-failed' });
  expect(await contractResult(plan, [units, serviceRun])).toEqual({
    outcome: 'passed', reported: 4, missing: 0, skipped: 0, passed: 118, failed: 0,
  });
});

it('runs Vitest with the external reporter and discards untrusted diagnostics even on failure', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ai7-contract-run-'));
  const file = unit('fixture');
  const plan = { stage: 'contracts', units: [file], services: [], shards: [] };
  const execute = (body: string) => {
    writeFileSync(join(cwd, file), "import { it } from 'vitest'; it('private-marker', () => { " + body + " });");
    const run = runStep(steps(plan)[0], cwd, process.cwd());
    expect(JSON.stringify(run)).not.toContain('private-marker');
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
