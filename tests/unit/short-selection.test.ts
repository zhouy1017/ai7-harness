import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, it } from 'vitest';

const entry = new URL('../../e2e/select-short.mjs', import.meta.url);
const { selectShort } = await import(entry.href);
const { readChanges } = await import(new URL('../../tools/l1-diff.mjs', import.meta.url).href);
const { ADMITTED_JOURNEYS } = await import(new URL('../../e2e/controller.mjs', import.meta.url).href);

// Disposable Git objects only. No candidate checkout, executable or guest.
const parent = realpathSync(tmpdir());
const cwd = mkdtempSync(join(parent, 'ai7-short-selection-'));
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args],
  { cwd, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const logic = 'src/service/learning/retrieval.ts';
const database = 'src/service/store-schema.ts';
const review = 'src/renderer/review-return.ts';
const edit = 'src/main/file-pickers.ts';
const style = 'src/renderer/manuscript-source.css';
const recovery = 'src/main/application-quit.ts';
let blob: string;
let base: string;

beforeAll(() => {
  git('init', '-q');
  const initial = git('hash-object', '-w', '--stdin');
  blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd, input: 'delta', encoding: 'utf8', windowsHide: true }).trim();
  for (const path of [logic, database, review, edit, style, recovery]) git('update-index', '--add', '--cacheinfo', '100644', initial, path);
  base = git('commit-tree', git('write-tree'), '-m', 'base');
});

afterAll(() => {
  if (dirname(realpathSync(cwd)) === parent) rmSync(cwd, { recursive: true, force: true });
});

function commit(...paths: string[]) {
  git('read-tree', base);
  for (const path of paths) git('update-index', '--add', '--cacheinfo', '100644', blob, path);
  return git('commit-tree', git('write-tree'), '-p', base, '-m', 'case');
}

function cli(...args: string[]) {
  const { status, stdout } = spawnSync(process.execPath, [fileURLToPath(entry), ...args], { cwd, windowsHide: true, encoding: 'utf8' });
  return { status, plan: JSON.parse(stdout) };
}

it('uses the complete L1 identity for separate zero-guest examples without granting a PR exemption', () => {
  for (const [path, reason, risk] of [[logic, 'preference-selection', 'short'], [database, 'internal-schema', 'full']] as const) {
    const head = commit(path);
    const { fingerprint, mergeBase } = readChanges({ cwd, base, head });
    const { status, plan } = cli(base, head);
    expect(status).toBe(0);
    expect(plan).toMatchObject({ base, head, mergeBase, fingerprint, pr: 'pr-smoke', candidate: { mode: risk },
      l2: { mode: 'zero', boundaries: [reason], batches: [], diagnostics: [] } });
    expect(selectShort({ cwd, base, head, fingerprint })).toEqual(plan);
    expect(() => selectShort({ cwd, base, head, fingerprint: 'stale' })).toThrow('identity-mismatch');
  }
});

it('plans one build per window with the same affected layers, never smoke or refusals as a main path', () => {
  const single = selectShort({ cwd, base, head: commit(logic, review) });
  expect(single.l2.batches).toEqual([{ window: '1440x900', layers: ['short-review'] }]);
  expect(single.candidate).toEqual({ mode: 'short', layers: ['short-review'] });
  expect(selectShort({ cwd, base, head: commit(edit) }).l2.batches).toEqual([{ window: '1440x900', layers: ['short-edit'] }]);
  const plan = selectShort({ cwd, base, head: commit(review, edit, style, recovery) });
  expect(plan.l2.batches).toEqual(['1440x900', '1920x1080', '1024x720'].map(window => ({
    window, layers: ['short-review', 'short-edit'],
  })));
  expect(plan.l2.diagnostics).toEqual(['probe-interrupted', 'probe-recovery']);
  expect(plan.candidate.reasons).toContain('additional-flow-recovery');
  expect(plan.candidate.journeys).toEqual(ADMITTED_JOURNEYS);
});

it('keeps both rename endpoints and deletions and never infers an exemption for an unknown service', () => {
  const unknown = cli(base, commit(logic, 'src/service/not-reviewed.ts'));
  expect(unknown.status).toBe(1);
  expect(unknown.plan).toMatchObject({ l2: { mode: 'blocked' }, candidate: { mode: 'full', reasons: ['unmapped'] } });
  const renamed = 'src/renderer/elsewhere.ts';
  git('read-tree', base);
  git('update-index', '--add', '--cacheinfo', '100644', git('rev-parse', base + ':' + review), renamed);
  git('update-index', '--force-remove', review, edit);
  const plan = selectShort({ cwd, base, head: git('commit-tree', git('write-tree'), '-p', base, '-m', 'move') });
  expect(plan.l2.batches).toEqual([{ window: '1440x900', layers: ['short-review', 'short-edit'] }]);
  expect(plan.candidate.reasons).toEqual(expect.arrayContaining(['unmapped', 'rename-delete-or-type-change']));
  expect(plan.candidate.journeys).toEqual(ADMITTED_JOURNEYS);
});

it('refuses empty or unresolved inputs, branch names, abbreviated IDs and supplied paths', () => {
  for (const args of [[base, base], [base, 'f'.repeat(40)]]) {
    expect(cli(...args)).toEqual({ status: 1, plan: { outcome: 'blocked', reason: 'incomplete-input' } });
  }
  for (const args of [[], [base, 'HEAD'], [base, base.slice(0, 9)], [base, base, logic]]) {
    expect(cli(...args)).toEqual({ status: 2, plan: { outcome: 'blocked', reason: 'exact-commits-required' } });
  }
});
