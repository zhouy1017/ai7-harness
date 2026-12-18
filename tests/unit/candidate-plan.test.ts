import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inAttemptOrder } from '../support/gate-occurrence.js';

// `tools/ci/*.mjs` is CI infrastructure outside the typed program; it is typed at this boundary.
type Plan = { base: string; commit: string; tree: string; fingerprint: string; mode: string; scenes: string[]; reasons: string[] };
const load = async (file: string) => import(new URL(`../../tools/ci/${file}`, import.meta.url).href);
const { planCandidate } = (await load('candidate-plan.mjs')) as { planCandidate: (input: { cwd: string; base: string; commit: string }) => Plan };
const authority = (await load('release-authority.mjs')) as {
  candidateRecord: (bound: object) => string;
  journeyManifest: (prefix: string, ref: string) => { name: string; order: string[]; steps: string[]; parallel?: boolean }[];
  hostedGatePassed: (input: Record<string, unknown>) => boolean;
};
const { ADMITTED_JOURNEYS } = (await import(new URL('../../e2e/controller.mjs', import.meta.url).href)) as { ADMITTED_JOURNEYS: readonly string[] };

const root = mkdtempSync(join(tmpdir(), 'ai7-candidate-plan-'));
const git = (...args: string[]) => {
  const who = { GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.invalid', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.invalid' };
  const child = spawnSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, ...who } });
  if (child.status !== 0) throw new Error(`git ${args[0]}`);
  return child.stdout.trim();
};
const commit = (files: Record<string, string>) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  git('add', '-A');
  git('commit', '-q', '--allow-empty', '-m', 'step');
  return git('rev-parse', 'HEAD');
};
// The ordinary rows of #1848's reviewed map.
const REVIEW = 'src/renderer/finding-feedback.css';
const INPUT = 'src/renderer/editor-modes-labels.ts';
let base = '';
beforeAll(() => {
  git('init', '-q', '-b', 'dev');
  base = commit({ [REVIEW]: '1\n', [INPUT]: '1\n', 'src/renderer/editor.ts': '1\n', 'docs/adr/0001-x.md': '1\n', 'src/service/unknown.ts': '1\n' });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
/** The plan of one commit on top of `base`. */
const planOf = (files: Record<string, string>) => {
  git('checkout', '-q', '--detach', base);
  return planCandidate({ cwd: root, base, commit: commit(files) });
};

describe('what a candidate must pass, from the exact tree that would land (#1873)', () => {
  it('asks one short path of one ordinary change, and two where two adjoin', () => {
    expect(planOf({ [REVIEW]: '2\n' })).toMatchObject({ mode: 'short', scenes: ['short-review'] });
    expect(planOf({ [INPUT]: '2\n' })).toMatchObject({ mode: 'short', scenes: ['short-edit'] });
    expect(planOf({ [REVIEW]: '2\n', [INPUT]: '2\n' })).toMatchObject({ mode: 'short', scenes: ['short-review', 'short-edit'] });
  });

  it('requires no test paths for proven prose', () => {
    expect(planOf({ 'docs/adr/0001-x.md': '2\n' })).toMatchObject({ mode: 'documentation', scenes: [] });
  });

  it.each<[string, Record<string, string>]>([
    ['a manuscript write', { 'src/renderer/editor.ts': '2\n' }], ['a change to which Book a review returns to', { 'src/renderer/review-return.ts': '2\n' }],
    ['an internal rule of evidence', { 'src/service/review/review-category-reducers.ts': '2\n' }], ['a path the reviewed map does not know', { 'src/service/unknown.ts': '2\n' }],
    ['prose beside product code', { 'docs/adr/0001-x.md': '2\n', 'src/service/unknown.ts': '2\n' }],
    ['a skill the product loads', { 'resources/builtin/SKILL.md': '1\n' }], ['a workflow', { '.github/workflows/x.yml': 'on: push\n' }],
    ['one ordinary and one unknown path', { [REVIEW]: '2\n', 'src/service/unknown.ts': '2\n' }],
  ])('asks every admitted Journey of %s', (_name, files) => {
    expect(planOf(files)).toMatchObject({ mode: 'full', scenes: [] });
  });

  it('refuses an empty candidate and one whose only parent is not the target tip', () => {
    expect(() => planOf({})).toThrow(/candidate-difference-/);
    const later = (() => { git('checkout', '-q', '--detach', base); commit({ [REVIEW]: '2\n' }); return commit({ [REVIEW]: '3\n' }); })();
    expect(() => planCandidate({ cwd: root, base, commit: later })).toThrow('candidate-parent');
    expect(() => planCandidate({ cwd: root, base: 'dev', commit: later })).toThrow('candidate-parent');
  });
});

// ---- The queue's own occurrence, as GitHub names and times its jobs ---------------------------

const REPO = 'owner/repo';
const CONTROL = 'd'.repeat(40);
const HEAD = 'a'.repeat(40);
const PLAN: Plan = { base: 'b'.repeat(40), commit: 'c'.repeat(40), tree: 'e'.repeat(40), fingerprint: 'f'.repeat(64), mode: 'short', scenes: ['short-edit'], reasons: [] };
// Written out here, not imported: the identity must be recomputable from the logged record alone.
const recordOf = (plan: Plan, { pr = 806, head = HEAD, target = 'dev', control = CONTROL } = {}) =>
  `{"policy":"wave1-candidate-v5","pr":${pr},"head":"${head}","target":"${target}","base":"${plan.base}","commit":"${plan.commit}","tree":"${plan.tree}",` +
  `"fingerprint":"${plan.fingerprint}","mode":"${plan.mode}","checks":${plan.mode === 'full' ? JSON.stringify(ADMITTED_JOURNEYS) : JSON.stringify(plan.scenes.map((scene) => `${scene}@1024x720`))},"control":"${control}"}`;
const nameOf = (plan: Plan, change = {}) => `Candidate 806 / ${plan.mode === 'documentation' ? 'Docs exempt' : 'Test (Windows Server 2025 x64 CI)'} ${createHash('sha256').update(recordOf(plan, change), 'utf8').digest('hex')}`;
const PROSE = ['Check out exact source', 'Check out the reviewed control', 'Select exact Node', 'Require the prepared commit, tree and parent', 'Check documentation links', 'Check the complete difference for conflict and whitespace errors'];
const PRODUCT = ['Activate repository-pinned pnpm', 'Restore the control dependencies', 'Run the fixed counterexamples and affected fast contracts',
  'Check supported host and closed inputs', 'Restore exact declared inputs', 'Check types, scripts and versions', 'Build the production-shaped subject'];
const TESTS = { 'short-review': 'Run the short review path', 'short-edit': 'Run the short editing path' };

/** One candidate's jobs inside the running queue occurrence, with every step its plan leaves out skipped. */
function occurrence(plan: Plan, name = nameOf(plan)) {
  const ran = new Set([...PROSE, ...(plan.mode === 'documentation' ? [] : PRODUCT), ...plan.scenes.map((scene) => TESTS[scene as keyof typeof TESTS])]);
  const own = (id: number, jobName: string, steps: string[]) => ({ id, name: jobName, run_id: 100, run_attempt: 1, head_sha: CONTROL, status: 'completed', conclusion: 'success' as string | null,
    steps: ['Set up job', ...steps, 'Complete job'].map((step) => ({ name: step, status: 'completed', conclusion: ran.has(step) || !Object.values<string>(TESTS).concat(PRODUCT).includes(step) ? 'success' : 'skipped' })) });
  const timed = inAttemptOrder({ id: 100, run_attempt: 1, repository: { full_name: REPO }, head_repository: { full_name: REPO }, head_branch: 'dev', head_sha: CONTROL,
    path: '.github/workflows/e2e-nightly-queue.yml', event: 'schedule', status: 'in_progress', conclusion: null as string | null }, [
    own(1, 'List open slice and integration pull requests', []),
    own(2, 'Candidate 806 / Build the tree that would land on the current target', ['Check out trusted control source', 'Select exact Node', 'Squash the candidate onto its current target tip']),
    plan.mode === 'documentation' ? { ...own(3, name, []), status: 'in_progress', conclusion: null } : own(3, name, [...PROSE, ...PRODUCT, TESTS['short-review'], TESTS['short-edit']]),
    ...plan.mode === 'full' ? authority.journeyManifest('Candidate 806 / Journeys / ', plan.commit).map((entry, index) => ({
      ...own(index + 10, entry.name, []), parallel: !!entry.parallel,
      steps: entry.order.map(name => ({ name, status: 'completed', conclusion: entry.steps.includes(name) ? 'success' : 'skipped' })),
    })) : [],
    own(4, 'Candidate 805 / Delete the temporary ref', []),
  ]);
  return { ...timed, repo: REPO, pr: 806, candidate: plan.commit, head: HEAD, target: 'dev', base: plan.base, controlSha: CONTROL, currentRun: '100', currentAttempt: '1',
    candidateRefHead: plan.commit, plan };
}
type Evidence = ReturnType<typeof occurrence>;
const passed = (evidence: object) => authority.hostedGatePassed(evidence as Record<string, unknown>);
const tested = (change: (job: Evidence['jobs'][number]) => object) => (evidence: Evidence) => ({ ...evidence, jobs: evidence.jobs.map((job) => (job.id === 3 ? { ...job, ...change(job) } : job)) });
const stepOf = (name: string, change: object) => tested((job) => ({ steps: job.steps.map((step) => (step.name === name ? { ...step, ...change } : step)) }));

describe('what the queue accepts for a candidate it prepared', () => {
  const plans: Plan[] = [PLAN, { ...PLAN, scenes: ['short-review', 'short-edit'] }, { ...PLAN, mode: 'full', scenes: [] }, { ...PLAN, mode: 'documentation', scenes: [] }];

  it('binds each test job or documentation exemption to its own plan', () => {
    for (const plan of plans) {
      expect(authority.candidateRecord({ ...plan, pr: 806, head: HEAD, target: 'dev', controlSha: CONTROL })).toBe(recordOf(plan));
      expect(nameOf(plan).split(' / ')[1]!.length).toBeLessThanOrEqual(100);
      expect(passed(occurrence(plan))).toBe(true);
      expect(passed({ ...occurrence(plan), active: true })).toBe(true);
    }
  });

  it('requires a different fresh Windows job for each Journey of the prepared tree', () => {
    const proof = occurrence(plans[2]!);
    const windows = proof.jobs.filter(job => job.name.includes(' / Journeys / Windows '));
    expect(windows.map(job => job.name)).toEqual(ADMITTED_JOURNEYS.map(id => 'Candidate 806 / Journeys / Windows ' + id + ' ' + PLAN.commit));
    for (const job of windows) {
      expect(passed({ ...proof, jobs: proof.jobs.filter(entry => entry !== job) })).toBe(false);
      for (const change of [{ name: job.name.replace(PLAN.commit, HEAD) }, { run_attempt: 2 }, { id: 3 },
        { conclusion: 'failure' }, { steps: job.steps.filter(step => step.name !== 'Run the selected Journey') }]) {
        expect(passed({ ...proof, jobs: proof.jobs.map(entry => entry === job ? { ...entry, ...change } : entry) })).toBe(false);
      }
    }
    expect(passed(proof)).toBe(true);
  });

  it('never lets one plan stand for another', () => {
    for (const plan of plans) for (const other of plans) if (plan !== other) expect(passed({ ...occurrence(plan), plan: other })).toBe(false);
    // A short run under a full plan's name still lacks its steps.
    expect(passed(occurrence(PLAN, nameOf(plans[2]!)))).toBe(false);
    expect(passed({ ...occurrence(PLAN, nameOf(plans[2]!)), plan: plans[2] })).toBe(false);
  });

  it('describes no plan the manifest cannot check', () => {
    for (const change of [{ scenes: [] }, { scenes: ['pr-smoke'] }, { scenes: ['short-edit', 'short-review'] }, { scenes: ['short-edit', 'short-edit'] }, { mode: 'smoke' }]) {
      expect(() => authority.candidateRecord({ ...PLAN, ...change, pr: 806, head: HEAD, target: 'dev', controlSha: CONTROL }), JSON.stringify(change)).toThrow('unknown-candidate-plan');
    }
  });

  const whole = nameOf(PLAN);
  it.each([
    ['the name GitHub gave a candidate in queue run 69', `Candidate (1468, true) / ${ADMITTED_JOURNEYS.slice(0, 14).join(' + ')} +...`],
    ['the old expected prefix and platform around another check', 'Candidate #806 / an unrelated successful check (Windows Server 2025 x64 CI)'],
    ['another middle between a right start and end', whole.replace('Test (', 'Other (')],
    ['a cut identity', `${whole.slice(0, -8)}...`], ['a further segment', `${whole} / x`], ['another pull request', whole.replace('806', '807')],
    ['an identity of another control', nameOf(PLAN, { control: HEAD })], ['an identity of another head', nameOf(PLAN, { head: 'f'.repeat(40) })],
    ['an identity of another target', nameOf(PLAN, { target: 'codex/integration-x' })], ['an identity of another tree', nameOf({ ...PLAN, tree: HEAD })],
  ])('is not %s', (_name, name) => {
    expect(passed(occurrence(PLAN, name))).toBe(false);
    expect(passed(occurrence(PLAN))).toBe(true);
  });

  it.each<[string, (evidence: Evidence) => object]>([
    ['a failed path', tested(() => ({ conclusion: 'failure' }))], ['a cancelled path', tested(() => ({ conclusion: 'cancelled' }))],
    ['no test job', (evidence) => ({ ...evidence, jobs: evidence.jobs.filter((job) => job.id !== 3) })],
    ['the test job twice', (evidence) => ({ ...evidence, jobs: [...evidence.jobs, { ...evidence.jobs[2]!, id: 9 }] })],
    ['a job counted twice', tested(() => ({ id: 2 }))], ['a job of another attempt', tested(() => ({ run_attempt: 2 }))],
    ['a job of another control', tested(() => ({ head_sha: HEAD }))],
    ['a test older than its preparation', tested((job) => ({ started_at: '2026-01-04T00:00:00Z', steps: job.steps }))],
    ['a candidate that was not prepared here', (evidence) => ({ ...evidence, jobs: evidence.jobs.filter((job) => job.id !== 2) })],
    ['skipped contracts', stepOf('Run the fixed counterexamples and affected fast contracts', { conclusion: 'skipped' })],
    ['a skipped short path', stepOf(TESTS['short-edit'], { conclusion: 'skipped' })], ['a path that ran outside the plan', stepOf(TESTS['short-review'], { conclusion: 'success' })],
    ['a removed build', tested((job) => ({ steps: job.steps.filter((step) => !step.name.startsWith('Build')) }))],
    ['another run', (evidence) => ({ ...evidence, currentRun: '101' })], ['another attempt', (evidence) => ({ ...evidence, currentAttempt: '2' })],
    ['a finished run read again later', (evidence) => ({ ...evidence, run: { ...evidence.run, status: 'completed', conclusion: 'success' } })],
    ['control the caller did not run', (evidence) => ({ ...evidence, controlSha: HEAD })], ['no control', (evidence) => ({ ...evidence, controlSha: undefined })],
    ['a run of other control than its name states', (evidence) => ({ ...evidence, run: { ...evidence.run, head_sha: HEAD }, jobs: evidence.jobs.map((job) => ({ ...job, head_sha: HEAD })) })],
    ['a fork', (evidence) => ({ ...evidence, run: { ...evidence.run, head_repository: { full_name: 'other/repo' } } })],
    ['another branch', (evidence) => ({ ...evidence, run: { ...evidence.run, head_branch: 'codex/slice' } })],
    ['a temporary ref that moved', (evidence) => ({ ...evidence, candidateRefHead: HEAD })], ['a moved target', (evidence) => ({ ...evidence, base: HEAD })],
    ['no plan', (evidence) => ({ ...evidence, plan: undefined })],
  ])('refuses %s, and accepts the same evidence restored', (_name, damage) => {
    expect(passed(damage(occurrence(PLAN)))).toBe(false);
    expect(passed(occurrence(PLAN))).toBe(true);
  });
});

describe('the candidate workflow does what its plan and evidence say', () => {
  const text = (name: string) => readFileSync(new URL(`../../.github/workflows/${name}`, import.meta.url), 'utf8').replace(/\r\n/gu, '\n');
  const candidate = text('e2e-candidate.yml');
  const job = candidate.split('\n  windows:\n')[1]!.split('\n  journeys:\n')[0]!;
  const steps = job.split('\n      - name: ').slice(1).map((step) => ({ name: step.split('\n')[0]!, body: step }));

  it('names the test job by the identity and lists exactly the required steps in order', () => {
    expect(job).toContain("    if: ${{ needs.prepare.outputs.mode != 'documentation' }}");
    expect(candidate).toContain("format('Docs exempt {0}', needs.prepare.outputs.identity)");
    expect(job).toContain('    name: Test (Windows Server 2025 x64 CI) ${{ needs.prepare.outputs.identity }}\n');
    // Unquoted, ` #` starts a YAML comment; GitHub then named each call by its matrix entry.
    expect(text('e2e-nightly-queue.yml')).toContain('\n    name: Candidate ${{ matrix.number }}\n');
    expect(steps.map((step) => step.name)).toEqual([...PROSE, ...PRODUCT, TESTS['short-review'], TESTS['short-edit']]);
  });

  it('leaves out only what the trusted plan leaves out', () => {
    const condition = (name: string) => /\n {8}if: (.+)\n/u.exec(steps.find((step) => step.name === name)!.body)?.[1];
    for (const name of PROSE) expect(condition(name), name).toBeUndefined();
    for (const name of PRODUCT) expect(condition(name), name).toBe("${{ needs.prepare.outputs.mode != 'documentation' }}");
    for (const scene of ['short-review', 'short-edit'] as const) {
      expect(condition(TESTS[scene])).toBe(`\${{ needs.prepare.outputs.mode == 'short' && contains(needs.prepare.outputs.scenes, '${scene}') }}`);
      expect(job).toContain(`node ../control/tools/ci/desktop.mjs ${scene} 1024x720 "$CONTROL_SHA" "$CONTROL_TREE" "$COMMIT" "$TREE"`);
    }
    expect(candidate).toContain("if: ${{ needs.prepare.outputs.mode == 'full' }}");
    expect(candidate).toContain('needs: [prepare, windows, journeys]');
    expect(candidate).toContain("needs.prepare.outputs.mode != 'full' || needs.journeys.result == 'success'");
    expect(job).toContain('node ../control/tools/ci/fast-contracts.mjs candidate "$CONTROL_SHA" "$BASE_SHA" "$COMMIT" "$TREE"');
  });

  it('tests the exact prepared commit beside the control, read only, with nothing a later run could restore', () => {
    expect(job).toContain('          ref: ${{ needs.prepare.outputs.commit }}\n          path: subject\n');
    expect(job).not.toContain('needs.prepare.outputs.ref }}');
    expect(job).toContain('          ref: ${{ github.workflow_sha }}\n          path: control\n');
    expect(job.match(/persist-credentials: false/gu)).toHaveLength(2);
    expect(job).toContain('    permissions:\n      contents: read\n    env:');
    expect(candidate).not.toMatch(/actions\/cache|secrets/u);
    expect(job).not.toMatch(/GH_TOKEN|github\.token|continue-on-error/u);
    expect(candidate).toContain('uses: ./.github/workflows/e2e-nightly.yml');
    expect(candidate).toContain('ref: ${{ needs.prepare.outputs.commit }}\n      final: false');
    // Until the contracts have run, nothing of the candidate is executed.
    const before = job.split("- name: Run the fixed counterexamples")[0]!;
    expect(before).toContain('run: node ../control/tools/ci/check-prose.mjs');
    expect(before).not.toMatch(/node (?:tools|e2e)\/|subject\n {8}run: (?:env|pnpm|corepack)/u);
    expect(before).toContain('--no-ext-diff --no-textconv --check "$BASE_SHA...$COMMIT" > /dev/null');
    for (const command of ['doctor', 'bootstrap', 'check', 'build']) expect(job).toContain(`env -u GITHUB_ENV -u GITHUB_PATH pnpm run ${command}`);
  });
});
