import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';

const load = (path: string) => import(new URL('../../' + path, import.meta.url).href);
const { checkProse } = await load('tools/ci/check-prose.mjs');
const { guestPlan, verifyGuest } = await load('tools/ci/guest.mjs');
const { runShort } = await load('e2e/short-controller.mjs');
const { E2E_WINDOW_BASELINES } = await load('e2e/controller.mjs');
const { finalSource } = await load('tools/ci/final.mjs');

it('reads committed input through the trusted documentation, guest and final source consumers', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ai7-wave-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args],
    { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const commit = (files: Record<string, string>) => {
    for (const [path, body] of Object.entries(files)) {
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      writeFileSync(join(cwd, path), body);
    }
    git('add', '-A');
    git('commit', '-qm', 'synthetic');
    return git('rev-parse', 'HEAD');
  };
  try {
    git('init', '-q');
    const backend = 'src/service/learning/retrieval.ts', screen = 'src/renderer/finding-feedback.css';
    const base = commit({ 'AGENTS.md': 'Router', 'CLAUDE.md': '@AGENTS.md', [backend]: 'one', [screen]: 'a',
      'package.json': JSON.stringify({ version: '0.7.9', ai7: { dataVersion: 2 } }) });
    const internal = commit({ [backend]: 'two', 'tests/unit/affected.test.ts': 'consumer' });
    const plan = guestPlan({ cwd, base, head: internal });
    expect(verifyGuest(plan, [])).toBe(true);
    expect(plan.candidate.mode).toBe('full');
    const head = commit({ [screen]: 'b', 'AGENTS.md': '[bad](missing.md)' });
    expect(await checkProse(cwd)).toBe(false);
    const layout = guestPlan({ cwd, base: internal, head });
    expect(layout.batches).toHaveLength(3);
    expect(verifyGuest(layout, [])).toBe(false);
    // Drive the actual short controller with synthetic actions. Hosts supply the real observations.
    const observations = [];
    for (const { window, layers } of layout.batches) {
      const lines: string[] = [];
      const status = await runShort(layers[0], window, (trace: { viewport: (...size: number[]) => void; step: (step: string) => void }) => {
        trace.viewport(...E2E_WINDOW_BASELINES[window].viewport.split('x').map(Number));
        for (const step of lines[0]!.split('/').at(-1)!.split(',')) trace.step(step);
      }, (line: string) => lines.push(line));
      observations.push({ head, fingerprint: layout.fingerprint, lines, status });
    }
    expect(verifyGuest(layout, observations)).toBe(true);
    const first = observations[0]!;
    for (const damage of [{ head: base }, { fingerprint: 'other' }, { lines: first.lines.filter(line => !line.endsWith('/locate')) }]) {
      expect(verifyGuest(layout, [{ ...first, ...damage }, ...observations.slice(1)])).toBe(false);
    }
    const tip = commit({ 'AGENTS.md': '[valid](CLAUDE.md)' });
    expect(await checkProse(cwd)).toBe(true);
    git('update-ref', 'refs/remotes/origin/dev', tip);
    git('checkout', '-q', '--detach', base);
    expect(finalSource(git, base, '100')).toMatchObject({ sha: tip, version: '0.7.9', gateRun: '100' });
    expect(() => finalSource(git, head, '100')).toThrow('wrong-control');
    expect(verifyGuest(layout, observations)).toBe(true);
  } finally { rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }); }
});

const { prepareReview, verifyReview } = await load('tools/ci/reviewed.mjs');

it('prepares a separate control over a reviewed dependency and observation change, refusing drift and self-review', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ai7-reviewed-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args],
    { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const commit = (files: Record<string, string>) => {
    for (const [path, body] of Object.entries(files)) {
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      writeFileSync(join(cwd, path), body);
    }
    git('add', '-A');
    git('commit', '-qm', 'synthetic');
    return git('rev-parse', 'HEAD');
  };
  const service = 'tests/service/consumer.test.ts', unit = 'tests/unit/input.test.ts';
  const neighborPath = 'tests/fixtures/model/sample1-review-cross-chapter-authored-extra.json';
  const reviewedInputs = {
    'pnpm-workspace.yaml': 'catalog:\n  example: 1.2.3\n', 'tools/build.mjs': "import './workbench.css';",
    'tests/fixtures/model/sample1-review-cross-chapter-authored.json': '{"synthetic":"request-a"}',
    'tests/fixtures/model/sample1-review-cross-chapter-controls.json': '{"synthetic":"request-b"}',
  };
  const deps = { ...reviewedInputs, 'package.json': '{"dependencies":{"example":"1.2.3"}}', 'pnpm-lock.yaml': 'approved' };
  try {
    git('init', '-q');
    const base = commit({ 'tools/ci/release-authority.mjs': 'export const PR_GATE_ACTIVE = false;', [unit]: 'old', [service]: 'check' });
    const noModels = commit({ 'src/new.ts': 'input', [unit]: 'approved' });
    const head = commit(deps);
    expect(() => prepareReview(cwd, base, head, 7, [service])).toThrow('dependent-control');
    const extra = commit({ [neighborPath]: '{"synthetic":"neighbor"}' });
    git('checkout', '-q', '--detach', base);
    commit({ [unit]: 'approved' });
    expect(() => prepareReview(cwd, base, noModels, 7, [service])).toThrow('invalid-review');
    for (const missing of Object.keys(reviewedInputs)) {
      git('checkout', '-q', '--detach', base);
      commit(Object.fromEntries(Object.entries(deps).filter(([path]) => path !== missing)));
      expect(() => prepareReview(cwd, base, head, 7, [service])).toThrow(/diff --quiet/);
    }
    git('checkout', '-q', '--detach', base);
    commit({ ...deps, 'pnpm-lock.yaml': 'unreviewed', [unit]: 'approved' });
    expect(() => prepareReview(cwd, base, head, 7, [service])).toThrow();
    commit(deps);
    expect(() => prepareReview(cwd, base, extra, 7, [service])).toThrow('invalid-review');
    expect(() => prepareReview(cwd, base, head, 7, [])).toThrow('incomplete-review');
    const plan = prepareReview(cwd, base, head, 7, [service]);
    expect(plan.tests).toEqual([service, unit]);
    expect(plan.tree).toBe(git('rev-parse', head + '^{tree}'));
    const control = commit({});
    for (const path of Object.keys(reviewedInputs)) {
      git('checkout', '-q', '--detach', control + '^');
      commit({ [path]: 'unreviewed' });
      expect(() => prepareReview(cwd, base, head, 7, [service])).toThrow(/diff --quiet/);
      // A copied, otherwise valid pin cannot authorize a mismatching parent.
      const stale = commit({ 'tools/ci/reviewed-batch.json': JSON.stringify(plan) });
      expect(() => verifyReview(cwd, stale, base, head, 7)).toThrow(/diff --quiet/);
    }
    git('checkout', '-q', '--detach', control + '^');
    commit({ [neighborPath]: '{"synthetic":"neighbor"}' });
    expect(() => prepareReview(cwd, base, head, 7, [service])).toThrow('dependent-control');
    const neighbor = commit({ 'tools/ci/reviewed-batch.json': JSON.stringify(plan) });
    expect(() => verifyReview(cwd, neighbor, base, head, 7)).toThrow('dependent-control');
    git('checkout', '-q', '--detach', control);
    expect(verifyReview(cwd, control, base, head, 7)).toEqual(plan);
    for (const args of [[control, head, head, 7], [control, base, head, 8], [head, base, head, 7]]) {
      expect(() => verifyReview(cwd, ...args)).toThrow();
    }
    expect(verifyReview(cwd, control, base, head, 7)).toEqual(plan);
    git('checkout', '-q', '--detach', base);
    commit({ ...deps, 'src/new.ts': 'input' });
    expect(() => prepareReview(cwd, base, head, 7, [service])).toThrow('dependent-control');
  } finally { rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }); }
}, 60_000);
