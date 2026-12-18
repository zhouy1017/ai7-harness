import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { inAttemptOrder } from '../support/gate-occurrence.js';

// The automatic PR Gate's trusted decisions, run against a double of the GitHub reads they use. It
// checks the contract offline. Deployment requires its own hosted observations.
type Job = { id: number | string; name: string; status: string; conclusion: string | null; run_id: number; run_attempt: number; head_sha: string;
  started_at: string; completed_at: string | null;
  steps: { name: string; status: string; conclusion: string | null; number: number; started_at: string; completed_at: string }[] };
type Run = { id: number; run_attempt: number; run_started_at: string; updated_at: string; path: string; event: string; status: string; conclusion: string | null;
  head_branch: string; head_sha: string; display_title: string; repository: { full_name: string }; head_repository: { full_name: string } };
type Pull = { number: number; draft: boolean; state?: string; mergeable?: boolean | null; head: { sha: string; repo: { full_name: string } | null };
  base: { ref: string; sha: string; repo: { full_name: string } } };
type Occurrence = { run: Run; jobs: Job[] };
type Decision = { decision: string; reason: string; identity?: string; record?: string };
type Change = { scope: string; reason: string; mergeBase: string | null };
type Io = { currentControl: (sha: string) => boolean; changeScope: (ends: { pr: number; head: string; target: string; base: string }) => Change; openPulls: () => Pull[]; branchTip: (branch: string) => string | undefined; recentOccurrences: () => Run[];
  occurrence: (id: number) => Occurrence; settledOccurrence: (id: number | string) => Occurrence; sameControl: (left: string, right: string) => boolean;
  publish: (head: string, context: string, passed: boolean | null) => void; pause: (milliseconds: number) => void };

const gate = await import(new URL('../../tools/ci/pr-gate.mjs', import.meta.url).href) as {
  routePullRequest: (io: Io, input: Record<string, unknown>) => Decision;
  publishPullRequest: (io: Io, input: Record<string, unknown>) => boolean;
  requiredStatusWriter: (input: Record<string, unknown>) => string;
  publishSettled: (evaluate: () => boolean, publish: (passed: boolean) => void) => boolean;
  workflowFaults: (texts: { wake: string | null; gate: string | null; full: string | null; queue: string | null }) => string[];
  diagnoseOccurrence: (input: Record<string, unknown>) => string;
  diagnoseAbsence: (input: Record<string, unknown>) => string;
};
const authority = await import(new URL('../../tools/ci/release-authority.mjs', import.meta.url).href) as {
  PR_GATE_ACTIVE: boolean; REQUIRED_STATUS: string; TRIAL_STATUS: string;
  hostedGatePassed: (input: Record<string, unknown>) => boolean;
  journeyManifest: (prefix: string, ref: string, exactPr: boolean) => { name: string; steps: string[]; order: string[]; parallel?: boolean }[];
};
const controller = await import(new URL('../../e2e/controller.mjs', import.meta.url).href) as { ADMITTED_JOURNEYS: readonly string[]; E2E_WINDOW_BASELINES: Record<string, { name: string }> };

// The cutover is one reviewed switch, withdrawn by reverting the commit that sets it. These tests hold on both sides
// of it, so neither commit has to change a reviewed test: the PR Gate's own contracts refuse that (#1864).
const CURRENT_STATUS = authority.PR_GATE_ACTIVE ? authority.REQUIRED_STATUS : authority.TRIAL_STATUS;

const REPO = 'owner/repo';
const HEAD = 'a'.repeat(40);
const NEXT_HEAD = '1'.repeat(40);
const BASE = 'b'.repeat(40);
const MOVED = 'c'.repeat(40);
const CONTROL = 'd'.repeat(40);
const TARGET = 'codex/integration-x';
const CONTROL_STEPS = ['Check out trusted control source', 'Select exact Node'];
const PROSE_STEPS = ['Check out exact source', 'Check out the reviewed control', 'Select exact Node', 'Require the selected immutable checkout', 'Check documentation links',
  'Check the complete difference for conflict and whitespace errors'];
const PRODUCT_STEPS = ['Activate repository-pinned pnpm', 'Restore the control dependencies',
  'Run the fixed counterexamples and affected fast contracts', 'Check supported host and closed inputs', 'Restore exact declared inputs',
  'Check types, scripts and versions', 'Build the production-shaped subject', 'Run the one short desktop smoke'];
const GATE_STEPS = [...PROSE_STEPS, ...PRODUCT_STEPS];
const JOURNEY_JOB = 'PR (Windows Server 2025 x64 CI)';
const PUBLISH_STEP = 'Publish the actual same-run result for the current candidate';

type Bound = { pr: number; head: string; target: string; base: string; policy?: string; scope?: string; mergeBase?: string | null };
// Written out here, not imported: the identity must be recomputable from the published record alone.
const recordOf = ({ pr, head, target, base, policy = 'wave1-pr-v4', scope = 'product', mergeBase = base }: Bound) =>
  `{"policy":"${policy}","scope":"${scope}","checks":${scope === 'product' ? '["static","wave1-contracts-v2","build","pr-smoke@1024x720"]' : 'null'},"pr":${pr},` +
  `"head":"${head}","target":${JSON.stringify(target)},"base":"${base}","mergeBase":${mergeBase === null ? 'null' : `"${mergeBase}"`}}`;
const identityOf = (change: Partial<Bound> = {}) =>
  createHash('sha256').update(recordOf({ pr: 12, head: HEAD, target: TARGET, base: BASE, ...change }), 'utf8').digest('hex');
const isJourney = (job: Job) => job.name.startsWith('PR (');
const on = (ref: string) => ({ ref, sha: BASE, repo: { full_name: REPO } });
const pull = (change: Partial<Pull> = {}): Pull => ({ number: 12, draft: false, state: 'open', mergeable: true,
  head: { sha: HEAD, repo: { full_name: REPO } }, base: on(TARGET), ...change });

type Outcome = 'testing' | 'publishing' | 'passed' | 'failed' | 'cancelled' | 'routing' | 'ignored' | 'unpublished';
// What the API reports for the Journey and publisher jobs in each state; `null` is still running.
const JOB_RESULTS: Record<Exclude<Outcome, 'routing'>, [string | null, (string | null)?]> = {
  testing: [null], publishing: ['success', null], passed: ['success', 'success'], failed: ['failure', 'failure'],
  cancelled: ['cancelled', 'failure'], ignored: ['skipped', 'skipped'], unpublished: ['success', 'failure'],
};

const done = (name: string) => ({ name, status: 'completed', conclusion: 'success' });

/** One occurrence of e2e.yml as the API returns it, in a given state. */
function occurrence(id: number, outcome: Outcome, change: { identity?: string; name?: string; head?: string; control?: string; scope?: string } = {}): Occurrence {
  const { identity = identityOf(), head = HEAD, control = CONTROL } = change;
  const name = change.name ?? `${JOURNEY_JOB} ${identity}`;
  const finished = !['testing', 'publishing', 'routing'].includes(outcome);
  const succeeded = outcome === 'passed' || outcome === 'ignored';
  const run = { id, run_attempt: 1, run_started_at: new Date(Date.UTC(2026, 0, 5, 0, id)).toISOString(), path: '.github/workflows/e2e.yml',
    event: 'workflow_run', status: finished ? 'completed' : 'in_progress', conclusion: finished ? (succeeded ? 'success' : 'failure') : null,
    head_branch: 'dev', head_sha: control, display_title: `E2E Functional Gate · ${head}`, repository: { full_name: REPO }, head_repository: { full_name: REPO } };
  let jobId = id * 10;
  const job = (name: string, steps: readonly string[], conclusion: string | null) => ({ id: jobId += 1, name, run_id: id, run_attempt: 1,
    head_sha: control, status: conclusion === null ? 'in_progress' : 'completed', conclusion,
    steps: conclusion === 'skipped' ? [] : ['Set up job', ...steps, 'Post Select exact Node', 'Complete job'].map(done) });
  const routing = (conclusion: string | null) => job('Route E2E', [...CONTROL_STEPS, 'Bind the woken head to its one open pull request'], conclusion);
  if (outcome === 'routing') return inAttemptOrder(run, [routing(null)]);
  const [tested, published] = JOB_RESULTS[outcome];
  const exempt = change.scope === 'documentation';
  const jobs = [routing('success'), job(name, GATE_STEPS, exempt ? 'skipped' : tested)];
  if (published !== undefined) jobs.push(job(exempt ? `Docs exempt ${identity}` : 'Publish automatic PR Gate result', [...CONTROL_STEPS, PUBLISH_STEP], published));
  return inAttemptOrder(run, jobs);
}

/** A GitHub whose state a case can change between two reads. */
function github(state: { pulls?: Pull[]; tips?: Record<string, string>; runs?: Occurrence[]; sameControl?: boolean; change?: Partial<Change> } = {}) {
  const world = { pulls: state.pulls ?? [pull()], tips: state.tips ?? { [TARGET]: BASE, dev: BASE, main: BASE }, runs: state.runs ?? [],
    change: { scope: 'product', reason: 'product-or-unreviewed-path', ...state.change }, written: [] as [string, string, boolean | null][], paused: 0, onPause: () => {}, onPublish: () => {} };
  const find = (id: number | string) => world.runs.find(({ run }) => String(run.id) === String(id))!;
  const io: Io = { currentControl: sha => sha === CONTROL, changeScope: ({ base }) => ({ mergeBase: base, ...world.change }), openPulls: () => world.pulls, branchTip: (branch) => world.tips[branch], recentOccurrences: () => world.runs.map(({ run }) => run),
    occurrence: find, settledOccurrence: find, sameControl: (left, right) => left === right || state.sameControl === true,
    publish: (head, context, passed) => { world.written.push([head, context, passed]); world.onPublish(); },
    pause: () => { world.paused += 1; world.onPause(); } };
  return { world, io };
}
const wake = { repo: REPO, head: HEAD, controlSha: CONTROL, runId: '900', attempt: '1' };
const route = (state: Parameters<typeof github>[0] = {}, change: Record<string, unknown> = {}) => {
  const { decision, reason } = gate.routePullRequest(github(state).io, { ...wake, ...change });
  return `${decision}/${reason}`;
};

describe('the pull request a wake is about', () => {
  it('runs the whole set for the one open pull request at that head', () => {
    expect(gate.routePullRequest(github().io, wake)).toMatchObject({ decision: 'run', reason: 'new-candidate', pr: 12, head: HEAD,
      target: TARGET, base: BASE, identity: identityOf(), record: recordOf({ pr: 12, head: HEAD, target: TARGET, base: BASE }) });
    expect(route({ pulls: [pull({ number: 11, head: { sha: NEXT_HEAD, repo: { full_name: REPO } } }), pull()] })).toBe('run/new-candidate');
  });

  it.each([
    ['closed, or moved to a newer head', { pulls: [] }, 'ignore/no-open-pull-request-at-head'],
    ['a draft', { pulls: [pull({ draft: true })] }, 'ignore/draft'],
    ['a target the Gate does not serve', { pulls: [pull({ base: on('main') })] }, 'ignore/unsupported-target'],
    ['a fork', { pulls: [pull({ head: { sha: HEAD, repo: { full_name: 'other/repo' } } })] }, 'refuse/fork-head'],
    ['a deleted fork', { pulls: [pull({ head: { sha: HEAD, repo: null } })] }, 'refuse/fork-head'],
    ['a head two pull requests share', { pulls: [pull(), pull({ number: 13 })] }, 'refuse/head-shared-by-pull-requests'],
    ['a head shared with a promotion', { pulls: [pull(), pull({ number: 13, base: on('main') })] }, 'refuse/head-shared-by-pull-requests'],
    ['a target that moved past the recorded base', { tips: { [TARGET]: MOVED } }, 'refuse/target-moved'],
    ['a target that is gone', { tips: {} }, 'refuse/target-moved'],
  ])('refuses or leaves alone: %s', (_name, state, expected) => {
    expect(route(state)).toBe(expected);
  });
});

describe('the events that wake it', () => {
  it.each([
    ['a title/body edit while it is tested', [occurrence(800, 'testing')], 'ignore/candidate-already-covered'],
    ['a title/body edit while its result is published', [occurrence(800, 'publishing')], 'ignore/candidate-already-covered'],
    ['a title/body edit after it passed', [occurrence(800, 'passed')], 'ignore/candidate-already-covered'],
    ['a title/body edit after its tests failed', [occurrence(800, 'failed')], 'ignore/candidate-already-covered'],
    ['several edits in a row', [occurrence(800, 'passed'), occurrence(801, 'ignored')], 'ignore/candidate-already-covered'],
    ['a push', [occurrence(800, 'passed', { head: NEXT_HEAD, identity: identityOf({ head: NEXT_HEAD }) })], 'run/new-candidate'],
    ['another target', [occurrence(800, 'passed', { identity: identityOf({ target: 'dev' }) })], 'run/new-candidate'],
    ['another base', [occurrence(800, 'testing', { identity: identityOf({ base: MOVED }) })], 'run/new-candidate'],
    // The second target's result replaced the first one's status on this same commit.
    ['a target changed and changed back', [occurrence(800, 'passed'), occurrence(801, 'failed', { identity: identityOf({ target: 'dev' }) })], 'run/new-candidate'],
    ['a cancelled occurrence', [occurrence(800, 'cancelled')], 'run/new-candidate'],
    ['a result that was never written', [occurrence(800, 'unpublished')], 'run/new-candidate'],
    ['another pull request number', [occurrence(800, 'passed', { identity: identityOf({ pr: 11 }) })], 'run/new-candidate'],
    ['another policy', [occurrence(800, 'passed', { identity: identityOf({ policy: 'pr-five-journeys-v1' }) })], 'run/new-candidate'],
    ['a control that has changed since', [occurrence(800, 'passed', { control: MOVED })], 'run/new-candidate'],
  ])('decides %s', (_name, runs, expected) => {
    expect(route({ runs })).toBe(expected);
  });

  it('reuses no finished result of another control commit, and stops no running one the same control files started', () => {
    for (const outcome of ['passed', 'failed'] as const) {
      expect(route({ runs: [occurrence(800, outcome, { control: MOVED })], sameControl: true })).toBe('run/new-candidate');
    }
    for (const outcome of ['testing', 'publishing'] as const) {
      expect(route({ runs: [occurrence(800, outcome, { control: MOVED })], sameControl: true })).toBe('ignore/candidate-already-covered');
      expect(route({ runs: [occurrence(800, outcome, { control: MOVED })] })).toBe('run/new-candidate');
    }
  });

  it('takes a forged, unrelated or incomplete run for nothing', () => {
    const real = occurrence(800, 'passed');
    for (const change of [{ event: 'pull_request' }, { head_branch: 'feature' }, { display_title: `x ${HEAD}` }, { path: '.github/workflows/forged.yml' }]) {
      expect(route({ runs: [{ ...real, run: { ...real.run, ...change } }] })).toBe('run/new-candidate');
    }
    expect(route({ runs: [{ ...real, jobs: real.jobs.map((job) => ({ ...job, run_attempt: 2 })) }] })).toBe('run/new-candidate');
  });

  it('runs an explicit re-run of the same candidate', () => {
    expect(route({ runs: [occurrence(800, 'failed')] }, { attempt: '2' })).toBe('run/new-candidate');
  });

  it('waits for an older wake of the same head to say what it took, and only so long', () => {
    const two = github({ runs: [occurrence(899, 'routing')] });
    two.world.onPause = () => { if (two.world.paused === 2) two.world.runs = [occurrence(899, 'testing')]; };
    expect(gate.routePullRequest(two.io, wake).reason).toBe('candidate-already-covered');
    expect(two.world.paused).toBe(2);
    const stuck = github({ runs: [occurrence(899, 'routing')] });
    expect(gate.routePullRequest(stuck.io, wake).decision).toBe('run');
    expect(stuck.world.paused).toBe(6);
    // The older of two never waits for the newer, so they cannot wait for each other.
    const older = github({ runs: [occurrence(901, 'routing')] });
    expect(gate.routePullRequest(older.io, wake).decision).toBe('run');
    expect(older.world.paused).toBe(0);
  });
});

describe('what the trusted publisher writes', () => {
  const publish = (hub: ReturnType<typeof github>, change: Record<string, unknown> = {}) =>
    gate.publishPullRequest(hub.io, { ...wake, decision: 'run', ...change });
  const own = (change: (value: Occurrence) => Occurrence = (value) => value) => github({ runs: [change(occurrence(900, 'publishing'))] });

  it('writes only the trial status before the cutover and only the required one after it', () => {
    expect(typeof authority.PR_GATE_ACTIVE).toBe('boolean');
    expect([authority.REQUIRED_STATUS, authority.TRIAL_STATUS]).toEqual(['E2E Functional Gate', 'E2E PR Gate trial (not required)']);
    const trial = own();
    expect(publish(trial, { active: false })).toBe(true);
    expect(trial.world.written).toEqual([[HEAD, authority.TRIAL_STATUS, true]]);
    const active = own();
    expect(publish(active, { active: true })).toBe(true);
    expect(active.world.written).toEqual([[HEAD, authority.REQUIRED_STATUS, true]]);
  });

  const withJourneys = (change: Partial<Job> | ((job: Job) => Partial<Job>)) => (value: Occurrence): Occurrence =>
    ({ ...value, jobs: value.jobs.map((job) => (isJourney(job) ? { ...job, ...(typeof change === 'function' ? change(job) : change) } : job)) });
  it.each<[string, (value: Occurrence) => Occurrence]>([
    ['failed tests', withJourneys({ conclusion: 'failure' })],
    ['cancelled tests', withJourneys({ conclusion: 'cancelled' })],
    ['skipped tests', withJourneys({ conclusion: 'skipped', steps: [] })],
    ['a missing Journey job', (value) => ({ ...value, jobs: value.jobs.filter((job) => !isJourney(job)) })],
    ['a Journey job bound to another base', withJourneys({ name: `${JOURNEY_JOB} ${identityOf({ base: MOVED })}` })],
    ['a Journey job of another attempt', withJourneys({ run_attempt: 2 })],
    ['a run on another attempt than the publisher', (value) => ({ run: { ...value.run, run_attempt: 2 }, jobs: value.jobs.map((job) => ({ ...job, run_attempt: 2 })) })],
    ['a missing build step', withJourneys((job) => ({ steps: job.steps.filter((step) => !step.name.startsWith('Build')) }))],
    ['a Journey step that has not ended', withJourneys((job) => ({ steps: job.steps.map((step) => (step.name.startsWith('Run the one short') ? { ...step, status: 'queued' } : step)) }))],
    ['a Journey job that is the route job again', (value) => ({ ...value, jobs: value.jobs.map((job) => (isJourney(job) ? { ...job, id: value.jobs[0]!.id } : job)) })],
    ['a Journey job that is the asking publisher itself', (value) => ({ ...value, jobs: value.jobs.map((job) => (isJourney(job) ? { ...job, id: value.jobs[2]!.id } : job)) })],
    ['another control commit', (value) => ({ ...value, run: { ...value.run, head_sha: MOVED } })],
  ])('writes a failure for %s', (_name, change) => {
    const hub = own(change);
    expect(publish(hub)).toBe(false);
    expect(hub.world.written).toEqual([[HEAD, CURRENT_STATUS, false]]);
  });

  it.each<[string, (world: ReturnType<typeof github>['world']) => void]>([
    ['the target moves', (world) => { world.tips = { [TARGET]: MOVED }; }],
    ['a new head is pushed', (world) => { world.pulls = [pull({ head: { sha: NEXT_HEAD, repo: { full_name: REPO } } })]; }],
    ['the pull request is retargeted', (world) => { world.pulls = [pull({ base: on('dev') })]; }],
    ['it becomes a draft', (world) => { world.pulls = [pull({ draft: true })]; }],
    ['another pull request takes the same head', (world) => { world.pulls = [pull(), pull({ number: 13 })]; }],
  ])('leaves no success when %s before or during the write', (_name, move) => {
    const before = own();
    move(before.world);
    expect(publish(before)).toBe(false);
    expect(before.world.written.map(([, , passed]) => passed)).toEqual([false]);
    const during = own();
    during.world.onPublish = () => move(during.world);
    expect(publish(during)).toBe(false);
    expect(during.world.written.map(([, , passed]) => passed)).toEqual([true, false]);
  });

  it('refuses an incomplete diff before selecting any scope', () => {
    expect(route({ change: { mergeBase: null } })).toBe('refuse/incomplete-diff');
  });

  it('takes the success back when the second read fails, and writes a failure when the first does', () => {
    const second: boolean[] = [];
    let reads = 0;
    expect(() => gate.publishSettled(() => { reads += 1; if (reads === 2) throw new Error('read'); return true; }, (passed) => second.push(passed))).toThrow('read');
    expect(second).toEqual([true, false]);
    const first: boolean[] = [];
    expect(() => gate.publishSettled(() => { throw new Error('read'); }, (passed) => first.push(passed))).toThrow('read');
    expect(first).toEqual([false]);
  });

  it('writes a failure for a refused candidate and for a route that never answered', () => {
    const fork = github({ pulls: [pull({ head: { sha: HEAD, repo: { full_name: 'other/repo' } } })] });
    expect(publish(fork, { decision: 'refuse' })).toBe(false);
    expect(fork.world.written).toEqual([[HEAD, CURRENT_STATUS, false]]);
    const silent = github();
    expect(publish(silent, { decision: '' })).toBe(false);
    expect(silent.world.written).toEqual([[HEAD, CURRENT_STATUS, false]]);
  });

  it('never replaces the result of a candidate another occurrence holds because its own route failed', () => {
    const hub = github({ runs: [occurrence(800, 'passed')] });
    expect(publish(hub, { decision: '' })).toBe(false);
    expect(hub.world.written).toEqual([]);
  });
});

describe('what a merge accepts from the automatic PR Gate', () => {
  const terminal = occurrence(900, 'passed');
  const input = { ...terminal, repo: REPO, pr: 12, candidate: HEAD, head: HEAD, target: TARGET, base: BASE, mergeBase: BASE, scope: 'product', controlSha: CONTROL };
  const accepted = (change: Record<string, unknown> = {}) => authority.hostedGatePassed({ ...input, active: true, ...change });

  it('is nothing before the cutover', () => {
    expect(accepted({ active: false })).toBe(false);
    expect(authority.hostedGatePassed(input)).toBe(authority.PR_GATE_ACTIVE);
    expect(accepted()).toBe(true);
  });

  it('is only the finished occurrence of exactly this candidate under the accepted control', () => {
    const run = (change: Partial<Run>) => ({ run: { ...terminal.run, ...change } });
    const journeys = (change: Partial<Job>) => ({ jobs: terminal.jobs.map((job) => (isJourney(job) ? { ...job, ...change } : job)) });
    const refused: Record<string, Record<string, unknown>> = {
      'another pull request': { pr: 13 }, 'another head': { head: NEXT_HEAD, candidate: NEXT_HEAD }, 'another target': { target: 'dev' },
      'another base': { base: MOVED }, 'another control': { controlSha: MOVED }, 'no control': { controlSha: undefined },
      'another repository': { repo: 'other/repo' }, 'a fork run': run({ head_repository: { full_name: 'other/repo' } }),
      'the wake event': run({ event: 'pull_request' }), 'the blocked event': run({ event: 'pull_request_target' }),
      'a manual run': run({ event: 'workflow_dispatch' }), 'a workflow on another branch': run({ head_branch: 'feature' }),
      'the wake workflow': run({ path: '.github/workflows/e2e-wake.yml' }), 'another title': run({ display_title: 'E2E Functional Gate' }),
      'a cancelled run': run({ conclusion: 'cancelled' }), 'a startup failure': { ...run({ conclusion: 'startup_failure' }), jobs: [] },
      'an unfinished run': run({ status: 'in_progress', conclusion: null }), 'a later attempt': run({ run_attempt: 2 }),
      'no jobs': { jobs: [] }, 'no route': { jobs: terminal.jobs.slice(1) }, 'no publisher': { jobs: terminal.jobs.slice(0, 2) },
      'the job twice': { jobs: [...terminal.jobs, terminal.jobs[1]] }, 'failed tests': journeys({ conclusion: 'failure' }),
      'skipped tests': journeys({ conclusion: 'skipped' }), 'no steps': journeys({ steps: [] }),
      'steps out of order': journeys({ steps: [...terminal.jobs[1]!.steps].reverse() }),
      'the same job name without an identity': journeys({ name: JOURNEY_JOB }),
      'one job under two names': journeys({ id: String(terminal.jobs[0]!.id) }), 'a job without an identity': journeys({ id: '' }),
      'a step that has not ended': journeys({ steps: terminal.jobs[1]!.steps.map((step) => ({ ...step, status: step.name.startsWith('Run the one short') ? 'queued' : step.status })) }),
    };
    for (const [name, change] of Object.entries(refused)) expect(accepted(change), name).toBe(false);
    expect(accepted()).toBe(true);
  });
});

describe('a change that only adds or edits reviewed prose', () => {
  const prose = { scope: 'documentation', reason: 'reviewed-prose-only' };
  const identity = identityOf({ scope: 'documentation' });
  const merge = (value: Occurrence, scope: string) => authority.hostedGatePassed({ ...value, repo: REPO, pr: 12, candidate: HEAD, head: HEAD, target: TARGET,
    base: BASE, mergeBase: BASE, scope, controlSha: CONTROL, active: true });

  it('exempts the exact diff without running a test job or accepting another publisher', () => {
    const passed = occurrence(900, 'passed', { identity, scope: 'documentation' });
    const hub = github({ change: prose, runs: [occurrence(900, 'publishing', { identity, scope: 'documentation' })] });
    expect(gate.routePullRequest(github({ change: prose }).io, wake)).toMatchObject({ decision: 'run', scope: 'documentation', identity });
    expect(gate.publishPullRequest(hub.io, { ...wake, decision: 'run' })).toBe(true);
    expect(merge(passed, 'documentation')).toBe(true);
    // #2002, run 50247946198: GitHub skipped the job before interpolating its identity.
    for (const name of ['gate', JOURNEY_JOB + ' ${{ needs.route.outputs.identity }}']) {
      const skipped = { ...passed, jobs: passed.jobs.map(job => isJourney(job) ? { ...job, name } : job) };
      expect(merge(skipped, 'documentation')).toBe(true);
      expect(merge(skipped, 'product')).toBe(false);
    }
    expect(merge({ ...passed, jobs: passed.jobs.map(job => isJourney(job) ? { ...job, run_attempt: 2 } : job) }, 'documentation')).toBe(false);
    expect(merge({ ...passed, jobs: passed.jobs.map(job => isJourney(job) ? { ...job, conclusion: 'success' } : job) }, 'documentation')).toBe(false);
    expect(merge(occurrence(900, 'passed', { identity: identityOf({ base: MOVED }), scope: 'documentation' }), 'documentation')).toBe(false);
    expect(merge({ ...passed, jobs: passed.jobs.slice(0, 2) }, 'documentation')).toBe(false);
    expect(merge(passed, 'unknown')).toBe(false);
  });

  it('cannot lend its result to a product change, nor leave one out under a product identity', () => {
    expect(merge(occurrence(900, 'passed', { identity, scope: 'documentation' }), 'product')).toBe(false);
    expect(merge(occurrence(900, 'passed', { scope: 'documentation' }), 'product')).toBe(false);
    // The scope read again at publication is not the one that was routed.
    const hub = github({ runs: [occurrence(900, 'publishing', { identity, scope: 'documentation' })] });
    expect(gate.publishPullRequest(hub.io, { ...wake, decision: 'run' })).toBe(false);
    expect(route({ runs: [occurrence(800, 'passed', { identity, scope: 'documentation' })] })).toBe('run/new-candidate');
  });
});

// The same identity is computed for routing, for coverage, by the publisher, by a merge and by the
// diagnosis. The ends are those of #1854 as first recorded; each other case changes one of them.
describe('one identity for one candidate, wherever it is read', () => {
  const ORIGINAL: Bound = { pr: 1854, head: '27dc17d3caaaa089f1b05a0083aca8cb45c52eb1', target: 'codex/integration-bc-g0', base: '0f49c9626ac16f90a426aea4c408154fdaf84b1b' };
  const candidates: Record<string, Bound> = {
    original: ORIGINAL,
    'another pull request': { ...ORIGINAL, pr: 1855 },
    'another base': { ...ORIGINAL, base: '80e21ec698d0a9e3d762d4ab7b668fda6d3dd2da' },
    'another target name': { ...ORIGINAL, target: 'codex/integration-bc-g1' },
    'another last digit of the head': { ...ORIGINAL, head: `${ORIGINAL.head.slice(0, -1)}2` },
    // A legal branch name may hold quotes and non-ASCII text, and be far longer than a job name.
    'a long target': { ...ORIGINAL, target: `codex/${'集成"分支"/'.repeat(12)}${'x'.repeat(60)}` },
    'a long target that differs at its end': { ...ORIGINAL, target: `codex/${'集成"分支"/'.repeat(12)}${'x'.repeat(59)}y` },
  };
  const nameOf = (bound: Bound) => `${JOURNEY_JOB} ${identityOf(bound)}`;
  /** Everything that reads a job name, asked about `bound` when the run's Journey job is called `name`. */
  const read = (bound: Bound, name: string) => {
    const { pr, head, target, base } = bound;
    const state = { pulls: [pull({ number: pr, head: { sha: head, repo: { full_name: REPO } }, base: { ...on(target), sha: base } })], tips: { [target]: base } };
    const named = (id: number, outcome: Outcome) => occurrence(id, outcome, { head, name });
    const hub = github({ ...state, runs: [named(900, 'publishing')] });
    const asked = { ...wake, head };
    const merged = { ...named(800, 'passed'), repo: REPO, pr, candidate: head, head, target, base, mergeBase: base, scope: 'product', controlSha: CONTROL, active: true };
    const routed = gate.routePullRequest(github(state).io, asked);
    return {
      routedName: `${JOURNEY_JOB} ${routed.identity}`,
      coverage: gate.routePullRequest(github({ ...state, runs: [named(800, 'passed')] }).io, asked).reason,
      running: gate.routePullRequest(github({ ...state, runs: [named(800, 'testing')] }).io, asked).reason,
      published: gate.publishPullRequest(hub.io, { ...asked, decision: 'run' }), written: hub.world.written,
      merge: authority.hostedGatePassed(merged),
      diagnosis: gate.diagnoseOccurrence({ ...named(800, 'passed'), statuses: [], repo: REPO, current: routed }),
    };
  };
  const accepted = (bound: Bound) => ({ routedName: nameOf(bound), coverage: 'candidate-already-covered', running: 'candidate-already-covered',
    published: true, written: [[bound.head, CURRENT_STATUS, true]], merge: true, diagnosis: 'passed' });
  const refused = (bound: Bound, diagnosis: string) => ({ routedName: nameOf(bound), coverage: 'new-candidate', running: 'new-candidate',
    published: false, written: [[bound.head, CURRENT_STATUS, false]], merge: false, diagnosis });

  it('is accepted by every reader for its own candidate and by none for another', () => {
    const names = Object.values(candidates).map(nameOf);
    expect(new Set(names).size).toBe(names.length);
    for (const [about, bound] of Object.entries(candidates)) {
      // GitHub has shortened a called matrix job's name to 100 characters.
      expect(nameOf(bound).length, about).toBe(96);
      expect(read(bound, nameOf(bound)), about).toEqual(accepted(bound));
      for (const [other, another] of Object.entries(candidates)) {
        if (other !== about) expect(read(bound, nameOf(another)), `${about} / ${other}`).toEqual(refused(bound, 'candidate-moved'));
      }
    }
  });

  it('is refused when cut short, altered, of another policy, or written in the old readable form, and accepted again whole', () => {
    const whole = nameOf(ORIGINAL);
    const { pr, head, target, base } = ORIGINAL;
    const readable = `J-08 + J-12 + J-15 + J-03 + J-04 (Windows Server 2025 x64 CI) · PR ${pr} · ${head} · ${target} · ${base} · pr-five-journeys-v1`;
    for (const name of [whole.slice(0, -1), `${whole.slice(0, 90)}...`, `${whole} `, `${whole}0`, whole.toUpperCase().replace('PR (WINDOWS SERVER', 'PR (Windows Server').replace('X64', 'x64'),
      JOURNEY_JOB, `${JOURNEY_JOB} `, readable, `${readable.slice(0, 97)}...`]) {
      expect(read(ORIGINAL, name), name).toEqual(refused(ORIGINAL, 'evidence-incomplete'));
    }
    expect(read(ORIGINAL, nameOf({ ...ORIGINAL, policy: 'pr-five-journeys-v1' }))).toEqual(refused(ORIGINAL, 'candidate-moved'));
    expect(read(ORIGINAL, whole)).toEqual(accepted(ORIGINAL));
  });

  it('admits nothing by itself: the steps, attempt and control are still checked', () => {
    const { pr, head, target, base } = ORIGINAL;
    const passed = occurrence(800, 'passed', { head, name: nameOf(ORIGINAL) });
    const merge = (change: Record<string, unknown> = {}) => authority.hostedGatePassed({ ...passed, repo: REPO, pr, candidate: head, head, target, base,
      mergeBase: base, scope: 'product', controlSha: CONTROL, active: true, ...change });
    const journeys = (change: Partial<Job>) => ({ jobs: passed.jobs.map((job) => (isJourney(job) ? { ...job, ...change } : job)) });
    expect(merge()).toBe(true);
    expect(merge(journeys({ steps: [] }))).toBe(false);
    expect(merge(journeys({ run_attempt: 2 }))).toBe(false);
    expect(merge({ controlSha: MOVED })).toBe(false);
    expect(merge({ active: false })).toBe(false);
  });
});

describe('a manual full run beside the automatic path', () => {
  const name = (journeys: string) => `${journeys} (Windows Server 2025 x64 CI)`;
  /** A finished dispatch of e2e-nightly.yml for this candidate, with the publisher it had before the cutover or without. */
  const manual = (publisher: boolean): Occurrence => {
    const job = (id: number, jobName: string, steps: string[]) => ({ id, name: jobName, run_id: 700, run_attempt: 1, head_sha: CONTROL, status: 'completed', conclusion: 'success', steps: steps.map(done) });
    const control = ['Check out dispatched control source', 'Select exact Node'];
    return inAttemptOrder({ id: 700, run_attempt: 1, path: '.github/workflows/e2e-nightly.yml', event: 'workflow_dispatch', status: 'completed', conclusion: 'success', head_branch: 'dev', head_sha: CONTROL,
      display_title: `E2E Nightly Full Gate · ${HEAD} · PR 12 · ${BASE}`, repository: { full_name: REPO }, head_repository: { full_name: REPO } }, [
      job(701, 'Resolve exact Full Gate pull request', [...control, 'Bind the current same-repository head and base']),
      job(702, name(controller.ADMITTED_JOURNEYS.join(' + ')), ['Check out exact source', 'Check out the reviewed control', 'Select exact Node', 'Require the selected immutable checkout', 'Activate repository-pinned pnpm',
        'Restore the control dependencies', 'Run the fixed counterexamples and affected fast contracts', 'Check supported host and closed inputs',
        'Restore optional verified Electron download cache', 'Restore exact declared inputs', 'Check types, scripts and versions',
        'Build the production-shaped subject', 'Run the one short desktop smoke', 'Run every admitted Journey']),
      ...(publisher ? [job(703, 'Publish E2E Functional Gate result', [...control, 'Publish the actual same-run full Journey result for the current candidate'])] : []),
    ]);
  };
  const input = { repo: REPO, pr: 12, candidate: HEAD, head: HEAD, target: TARGET, base: BASE, mergeBase: BASE, scope: 'product', controlSha: CONTROL };

  it('is evidence before the cutover only with its publisher, and never after it', () => {
    expect(authority.hostedGatePassed({ ...input, ...manual(true), active: false })).toBe(true);
    expect(authority.hostedGatePassed({ ...input, ...manual(false), active: false })).toBe(false);
    for (const publisher of [true, false]) expect(authority.hostedGatePassed({ ...input, ...manual(publisher), active: true })).toBe(false);
  });

  it('accepts the pinned manual control only before activation and while both refs remain current', async () => {
    const { requiredPrPassed } = await import(new URL('../../tools/ci/pr-evidence.mjs', import.meta.url).href);
    const proof = manual(true);
    const branch = 'verification/wave1-' + BASE;
    proof.run.head_branch = branch;
    const publisher = proof.jobs[2]!;
    Object.assign(publisher, { check_run_url: 'https://api.github.com/repos/' + REPO + '/check-runs/456' });
    const status = { id: 90, context: authority.REQUIRED_STATUS, state: 'success', created_at: publisher.started_at,
      creator: { login: 'github-actions[bot]', type: 'Bot' }, target_url: 'https://github.com/' + REPO + '/actions/runs/700' };
    const check = { app: { id: 15368 }, id: 456, status: 'completed', conclusion: 'success', head_sha: CONTROL, name: publisher.name };
    const io = { latestStatus: () => status, currentControl: (id: string) => id === BASE, occurrence: () => proof,
      branchTip: (name: string) => name === branch ? CONTROL : BASE, checkRun: () => check, currentAttempt: () => 1 };
    const bound = { ...input, target: 'dev', reviewed: true };
    expect(requiredPrPassed(io, bound, true)).toBe(false);
    expect(requiredPrPassed(io, { ...bound, reviewed: false }, false)).toBe(false);
    for (const drift of [{ branchTip: () => MOVED }, { currentControl: () => false }, { currentAttempt: () => 2 }]) {
      expect(requiredPrPassed({ ...io, ...drift }, bound, false)).toBe(false);
      expect(requiredPrPassed(io, bound, false)).toBe(true);
    }
  });

  it('reads all manual matrix jobs and the unexpanded skipped confirmation without admitting the PR', () => {
    const { run, jobs: [template] } = manual(false);
    const planned = authority.journeyManifest('', HEAD, true);
    const proof = inAttemptOrder(run, planned.map(({ name, steps, order, parallel }, index) => ({
      ...template!, id: 800 + index, name, parallel: Boolean(parallel),
      steps: order.map(step => ({ ...done(step), conclusion: steps.includes(step) ? 'success' : 'skipped' })),
    })));
    // GitHub leaves a job-level name unexpanded when the if condition skips it.
    const skip = { ...proof.jobs[0]!, id: 999, name: 'Confirm final dev ${{ inputs.ref }}', steps: [], conclusion: 'skipped' };
    const jobs = [...proof.jobs, skip];
    const current = { pr: 12, head: HEAD, target: TARGET, base: BASE, mergeBase: BASE, scope: 'product', identity: identityOf() };
    const state = (list: unknown[], conclusion = 'success') =>
      gate.diagnoseOccurrence({ run: { ...proof.run, conclusion }, jobs: list, statuses: [], repo: REPO, current, active: true });
    expect(state(jobs)).toBe('manual-diagnosis-passed');
    for (const active of [true, false]) expect(authority.hostedGatePassed({ ...input, run: proof.run, jobs, active })).toBe(false);
    for (const change of [{ name: 'Confirm final dev ' + MOVED }, { run_attempt: 2 }, { id: 800 }, { conclusion: 'success' }]) {
      expect(state([...proof.jobs, { ...skip, ...change }])).toBe('evidence-incomplete');
    }
    expect(state([...jobs, { ...skip, id: 1001 }])).toBe('evidence-incomplete');
    const last = proof.jobs.at(-1)!;
    expect(state(jobs.filter(job => job !== last))).toBe('evidence-incomplete');
    const failure = (name: string) => jobs.map(job => job !== last ? job : { ...job, conclusion: 'failure',
      steps: job.steps.map(step => step.name === name ? { ...step, conclusion: 'failure' } : step) });
    expect(state(failure('Run the selected Journey'), 'failure')).toBe('test-failure');
    expect(state(failure('Build the production-shaped subject'), 'failure')).toBe('build-failure');
    expect(state(jobs)).toBe('manual-diagnosis-passed');
  });

  it('stays readable as a diagnosis afterwards, under a name that is not a pass', () => {
    const current = { pr: 12, head: HEAD, target: TARGET, base: BASE, mergeBase: BASE, scope: 'product', identity: identityOf() };
    const state = (value: Occurrence, active: boolean) => gate.diagnoseOccurrence({ ...value, statuses: [], repo: REPO, current, active });
    for (const publisher of [true, false]) expect(state(manual(publisher), true)).toBe('manual-diagnosis-passed');
    expect(state(manual(true), false)).toBe('passed');
    const cut = manual(false);
    cut.jobs[1]!.steps.pop();
    expect(state(cut, true)).toBe('evidence-incomplete');
  });

  it('shows whose result the required status is, so an earlier one is not taken for this Gate', () => {
    const status = (run: number | null, context = authority.REQUIRED_STATUS) => ({ state: 'success', context, target_url: run === null ? null : `https://github.com/${REPO}/actions/runs/${run}` });
    const occurrences = [{ run: 900, workflow: '.github/workflows/e2e.yml', state: 'passed' }, { run: 700, workflow: '.github/workflows/e2e-nightly.yml', state: 'manual-diagnosis-passed' }];
    const writer = (...statuses: object[]) => gate.requiredStatusWriter({ statuses, occurrences });
    expect(writer(status(900), status(700))).toBe('success/automatic/passed');
    expect(writer(status(700))).toBe('success/manual/manual-diagnosis-passed');
    for (const run of [123, null]) expect(writer(status(run))).toBe('success/unknown-writer');
    expect(writer(status(900, authority.TRIAL_STATUS))).toBe('absent');
  });
});

describe('why a pull request has no result', () => {
  const current = { pr: 12, head: HEAD, target: TARGET, base: BASE, mergeBase: BASE, scope: 'product', identity: identityOf() };
  const state = (value: Occurrence, change: Record<string, unknown> = {}) =>
    gate.diagnoseOccurrence({ ...value, statuses: [], repo: REPO, current, ...change });
  const failedAt = (name: string) => {
    const value = occurrence(900, 'failed');
    value.jobs[1]!.steps = value.jobs[1]!.steps.map((step) => ({ ...step, conclusion: step.name === name ? 'failure' : 'success' }));
    return value;
  };

  it('names each outcome of a run apart from the others', () => {
    const run = (change: Partial<Run>, jobs: Job[] = []): Occurrence => ({ run: { ...occurrence(900, 'failed').run, ...change }, jobs });
    const status = (value: string) => ({ statuses: [{ state: value, target_url: `https://github.com/${REPO}/actions/runs/900` }] });
    expect(state(occurrence(900, 'passed'))).toBe('passed');
    expect(state(run({ status: 'queued', conclusion: null }))).toBe('queued');
    expect(state(occurrence(900, 'testing'))).toBe('in-progress');
    // As recorded for runs 49289541889, 49249875157 and 49465111695: this event, first attempt, no job.
    expect(state(run({ event: 'pull_request_target', conclusion: 'startup_failure', display_title: 'E2E Functional Gate' }))).toBe('startup-failure');
    expect(state(failedAt('Restore exact declared inputs'))).toBe('preparation-failure');
    expect(state(failedAt('Check documentation links'))).toBe('documentation-failure');
    expect(state(failedAt('Build the production-shaped subject'))).toBe('build-failure');
    for (const step of ['Run the fixed counterexamples and affected fast contracts', 'Check types, scripts and versions', 'Run the one short desktop smoke']) {
      expect(state(failedAt(step))).toBe('test-failure');
    }
    expect(state(failedAt('Restore the control dependencies'))).toBe('preparation-failure');
    expect(state(occurrence(900, 'cancelled'))).toBe('cancelled');
    expect(state(occurrence(900, 'ignored'))).toBe('nothing-to-test');
    expect(state(occurrence(900, 'passed'), { current: { ...current, identity: identityOf({ base: MOVED }) } })).toBe('candidate-moved');
    expect(state(occurrence(900, 'unpublished'))).toBe('status-write-failure');
    expect(state(occurrence(900, 'unpublished'), status('success'))).toBe('status-write-failure');
    expect(state(occurrence(900, 'unpublished'), status('failure'))).toBe('candidate-moved');
    const refused = occurrence(900, 'unpublished');
    expect(state({ ...refused, jobs: refused.jobs.map((job) => (isJourney(job) ? { ...job, conclusion: 'skipped' } : job)) })).toBe('refused');
    expect(state({ ...refused, jobs: refused.jobs.map((job) => (job.name === 'Route E2E' ? { ...job, conclusion: 'failure' } : job)) })).toBe('control-failure');
    const partial = occurrence(900, 'passed');
    expect(state({ ...partial, jobs: partial.jobs.slice(0, 2) })).toBe('evidence-incomplete');
  });

  it('names why nothing was triggered', () => {
    const absent = (change: Record<string, unknown>) => gate.diagnoseAbsence({ pull: pull(), faults: [], wakeRuns: [], ...change });
    expect(absent({ pull: pull({ state: 'closed' }) })).toBe('not-triggered/pull-request-closed');
    expect(absent({ faults: ['wake-absent', 'gate-event-blocked-by-github'] })).toBe('not-triggered/gate-event-blocked-by-github');
    expect(absent({ faults: ['gate-absent'] })).toBe('not-triggered/gate-configuration');
    expect(absent({ pull: pull({ mergeable: false }) })).toBe('not-triggered/merge-conflict');
    expect(absent({})).toBe('not-triggered/no-wake-run');
    expect(absent({ wakeRuns: [{ status: 'completed', conclusion: 'startup_failure' }] })).toBe('not-triggered/wake-startup-failure');
    expect(absent({ wakeRuns: [{ status: 'completed', conclusion: 'success' }] })).toBe('not-triggered/wake-without-gate-run');
    expect(absent({ wakeRuns: [{ status: 'queued', conclusion: null }] })).toBe('queued/wake');
  });
});

describe('the workflow files the control reads', () => {
  const text = (name: string) => readFileSync(new URL(`../../.github/workflows/${name}`, import.meta.url), 'utf8').replace(/\r\n/gu, '\n');
  const files = { wake: text('e2e-wake.yml'), gate: text('e2e.yml'), full: text('e2e-nightly.yml'), queue: text('e2e-nightly-queue.yml') };
  const replaced = (source: string, from: string, to: string) => {
    expect(source).toContain(from);
    return source.replace(from, to);
  };

  it('can start, and still name every job and step their consumers require', () => {
    expect(gate.workflowFaults(files)).toEqual([]);
    // The PR Gate's job name is short; the checks it stands for are in the record the name's identity digests.
    const { checks } = JSON.parse(gate.routePullRequest(github().io, wake).record!) as { checks: string[] };
    const [layer, window] = checks.at(-1)!.split('@');
    expect(files.gate).toContain(`desktop.mjs ${layer} ${window} "$CONTROL_SHA"`);
    // The hosted desktop measures 1008x681; any other planned window would be refused there.
    expect(controller.E2E_WINDOW_BASELINES[window!]).toMatchObject({ name: 'hosted' });
    expect(files.full).toContain('name: Windows ${{ matrix.journey }} ${{ inputs.ref }}');
    expect(files.full).toContain('journey: ${{ fromJSON(needs.resolve.outputs.journeys) }}');
  });

  it('detects a second status grant even with the original full workflow manifest', () => {
    const faults = (change: Partial<Record<keyof typeof files, string | null>>) => gate.workflowFaults({ ...files, ...change });
    for (const id of ['resolve', 'full', 'confirm']) {
      const start = files.full.indexOf('\n  ' + id + ':\n');
      expect(start).toBeGreaterThan(0);
      const full = files.full.slice(0, start) + files.full.slice(start).replace('    permissions:\n', '    permissions:\n      statuses: write\n');
      expect(faults({ full })).toEqual(['full-gate-permissions']);
    }
    const call = '    uses: ./.github/workflows/e2e-nightly.yml\n';
    expect(faults({ queue: replaced(files.queue, call, '      statuses: write\n' + call) })).toEqual(['final-call-permissions']);
    expect(faults({ queue: replaced(files.queue, call, '    permissions: write-all\n' + call) })).toEqual(['final-call-permissions']);
    expect(faults({ queue: null })).toEqual(['queue-absent']);
    expect(faults({})).toEqual([]);
  });

  it('refuses each fault that leaves a pull request without a trusted result', () => {
    const faults = (change: Partial<Record<keyof typeof files, string | null>>) => gate.workflowFaults({ ...files, ...change });
    expect(faults({ gate: replaced(files.gate, '  workflow_run:\n', '  pull_request_target:\n') })).toEqual(['gate-event-blocked-by-github']);
    expect(faults({ gate: replaced(files.gate, '      - E2E PR Wake\n', '      - Another workflow\n') })).toEqual(['gate-event']);
    expect(faults({ gate: replaced(files.gate, '      - name: Build the production-shaped subject\n', '      - name: Build\n') })).toEqual(['gate-manifest']);
    expect(faults({ full: replaced(files.full, '    name: Plan Windows Journeys ${{ inputs.ref }}\n', '    name: Resolve\n') })).toEqual(['full-gate-manifest']);
    // The publisher belongs to the file exactly while the manual path writes the required status.
    expect(files.full.includes('    name: Publish E2E Functional Gate result\n')).toBe(!authority.PR_GATE_ACTIVE);
    expect(files.full.includes('statuses: write')).toBe(!authority.PR_GATE_ACTIVE);
    // A trusted job that executes tested source saves no cache again, and the name keeps its dispatch form.
    expect(faults({ full: replaced(files.full, '      - name: Build the production-shaped subject\n', '      - name: Save verified Electron download for this occurrence\n        run: true\n\n      - name: Build the production-shaped subject\n') })).toEqual(['full-gate-manifest']);
    for (const [before, after] of [['matrix.journey', 'matrix.other'], ['fail-fast: false', 'fail-fast: true'],
      ['fromJSON(needs.resolve.outputs.journeys)', 'fromJSON(needs.resolve.outputs.other)'],
      ['desktop.mjs journey', 'desktop.mjs full'], ['desktop.mjs plan', 'desktop.mjs other']] as const) {
      expect(faults({ full: replaced(files.full, before, after) })).toEqual(['full-gate-manifest']);
    }
    expect(faults({ wake: replaced(files.wake, 'name: E2E PR Wake\n', 'name: Wake\n') })).toEqual(['wake-name']);
    expect(faults({ wake: replaced(files.wake, '  pull_request:\n', '  push:\n') })).toEqual(['wake-event']);
    expect(faults({ wake: replaced(files.wake, 'permissions: {}\n', 'permissions: write-all\n') })).toEqual(['wake-permissions']);
    expect(faults({ wake: null, gate: null, full: null })).toEqual(['wake-absent', 'gate-absent', 'full-gate-absent']);
  });

  it('refuses a trigger, upstream file or publisher scope that would leave the Gate without a result', () => {
    const faults = (change: Partial<typeof files>) => gate.workflowFaults({ ...files, ...change });
    const publisher = (from: string, to: string) => {
      const at = files.gate.indexOf('\n  result:\n');
      return files.gate.slice(0, at) + replaced(files.gate.slice(at), from, to);
    };
    expect(faults({})).toEqual([]);
    expect(faults({ gate: replaced(files.gate, '      - completed\n', '      - requested\n') })).toEqual(['gate-types']);
    expect(faults({ gate: replaced(files.gate, '    types:\n      - completed\n', '') })).toEqual(['gate-types']);
    for (const type of ['opened', 'reopened', 'ready_for_review', 'synchronize', 'edited']) {
      expect(faults({ wake: replaced(files.wake, `      - ${type}\n`, '') }), type).toEqual(['wake-types']);
    }
    expect(faults({ gate: replaced(files.gate, "path == '.github/workflows/e2e-wake.yml'", "path == '.github/workflows/e2e-woke.yml'") })).toEqual(['gate-wake-path']);
    expect(faults({ gate: publisher('      statuses: write\n', '      statuses: read\n') })).toEqual(['gate-permissions']);
    expect(faults({ gate: publisher('      statuses: write\n', '') })).toEqual(['gate-permissions']);
    // Each fault keeps its own name beside the others.
    expect(faults({ wake: replaced(files.wake, '      - synchronize\n', ''), gate: replaced(files.gate, '      - completed\n', '      - requested\n') }))
      .toEqual(['wake-types', 'gate-types']);
    expect(faults({})).toEqual([]);
  });

  it('reads the same configuration through other line endings, spacing, comments and list forms', () => {
    const restyled = (source: string) => source.replace(/\n/gu, '  \r\n').replace(/^ {2}(?:pull_request|workflow_run): +\r\n/mu, (line) => `  # a note\r\n\r\n${line}`);
    expect(gate.workflowFaults({ wake: restyled(files.wake), gate: restyled(files.gate), full: restyled(files.full), queue: restyled(files.queue) })).toEqual([]);
    expect(gate.workflowFaults({ ...files,
      wake: replaced(files.wake, '    branches-ignore:\n      - main\n', "    branches-ignore: ['main'] # promotion is separate\n"),
      gate: replaced(files.gate, '    types:\n      - completed\n', '    types: [completed]\n') })).toEqual([]);
  });

  it('says it cannot tell when the file takes a form it does not read, rather than passing it', () => {
    const faults = (change: Partial<typeof files>) => gate.workflowFaults({ ...files, ...change });
    expect(faults({ gate: replaced(files.gate, '    types:\n      - completed\n', '    types: *shared\n') })).toEqual(['gate-unverified']);
    expect(faults({ gate: replaced(files.gate, "github.event.workflow_run.path == '.github/workflows/e2e-wake.yml'", 'env.WAKE_PATH_MATCHES') })).toEqual(['gate-unverified']);
    expect(faults({ gate: replaced(files.gate, '      actions: read\n      statuses: write\n', '      <<: *publisher\n') })).toEqual(['gate-unverified']);
    expect(faults({ wake: replaced(files.wake, '    types:\n', '    paths:\n      - src/**\n    types:\n') })).toEqual(['wake-unverified']);
    expect(faults({ wake: replaced(files.wake, '      - synchronize\n', '      - *types\n') })).toEqual(['wake-unverified']);
    expect(faults({ wake: replaced(files.wake, '      - main\n', '      - dev\n') })).toEqual(['wake-unverified']);
    expect(faults({ wake: replaced(files.wake, '  wake:\n', '') })).toEqual(['wake-unverified']);
    expect(faults({ gate: replaced(files.gate, /on:\n[^]*?\n(?=permissions:)/u.exec(files.gate)![0], 'on: [workflow_run]\n') })).toEqual(['gate-unverified']);
    expect(faults({ gate: replaced(files.gate, '  route:\n', '') })).toContain('gate-manifest');
  });

  /** The Gate's text with one change inside one job. */
  const inJob = (id: string, from: string, to: string) => {
    const at = files.gate.indexOf(`\n  ${id}:\n`);
    return files.gate.slice(0, at) + replaced(files.gate.slice(at), from, to);
  };
  const gateFaults = (text: string) => gate.workflowFaults({ ...files, gate: text });

  it('restores the pinned migration source before starting any contract worker', () => {
    const restore = 'git fetch --quiet --no-tags --no-write-fetch-head --no-recurse-submodules --no-auto-maintenance origin 2f2d909c916f842afd5ba13f9a72ef9db8e1263a && pnpm run bootstrap';
    for (const workflow of [files.gate, files.full, text('e2e-candidate.yml')]) {
      expect(workflow.split('        run: ' + restore + '\n')).toHaveLength(2);
    }
    expect(gateFaults(inJob('gate', restore, 'pnpm run bootstrap'))).toEqual(['gate-command']);
    expect(gateFaults(inJob('gate', restore, restore.replace('2f2d909c916f842afd5ba13f9a72ef9db8e1263a', 'dev')))).toEqual(['gate-command']);
  });

  it('refuses a step that keeps its name and does something else', () => {
    expect(gateFaults(files.gate)).toEqual([]);
    for (const command of ['bootstrap', 'doctor', 'check', 'build']) {
      expect(gateFaults(inJob('gate', `        run: env -u GITHUB_ENV -u GITHUB_PATH pnpm run ${command}${command === 'check' ? ' > /dev/null 2>&1' : ''}\n`, '        run: pnpm run e2e:gate\n')), command).toEqual(['gate-command']);
    }
    const smoke = ' "$CONTROL_SHA" "$CONTROL_TREE" "$HEAD_SHA" "$HEAD_TREE"\n';
    expect(gateFaults(inJob('gate', smoke, `${smoke.trimEnd()} || true\n`))).toEqual(['gate-command']);
    // The scene and its window are the control's choice, its identities are the route's, and it runs from the control checkout.
    for (const [from, to] of [['pr-smoke 1024x720', 'short-review 1024x720'], ['pr-smoke 1024x720', 'pr-smoke 1440x900'],
      ['node ../control/tools/ci/desktop.mjs', 'node e2e/desktop.mjs'], ['node ../control/tools/ci/fast-contracts.mjs', 'node tools/ci/fast-contracts.mjs'],
      ['          CONTROL_SHA: ${{ github.workflow_sha }}\n          HEAD_SHA:', '          CONTROL_SHA: ${{ needs.route.outputs.head }}\n          HEAD_SHA:'],
      ['          CONTROL_TREE: ${{ needs.route.outputs.control_tree }}\n', '          CONTROL_TREE: ${{ needs.route.outputs.head_tree }}\n'],
      // The candidate's own copy of a tool never runs before the control's contracts have passed.
      ['node ../control/tools/ci/check-prose.mjs', 'node tools/check-docs.mjs'], [' --no-ext-diff --no-textconv', ''],
      ['$(git -C subject rev-parse HEAD', '$(git -C control rev-parse HEAD'], [`"$CONTROL_SHA"$'\\n'"$CONTROL_TREE" ]]`, `"$CONTROL_SHA" ]]`]] as const) {
      expect(gateFaults(inJob('gate', from, to)), to).toEqual(['gate-command']);
    }
    expect(gateFaults(inJob('gate', '          path: subject\n', '          path: control\n'))).toEqual(['gate-checkout']);
    expect(gateFaults(inJob('gate', '          ref: ${{ github.workflow_sha }}\n          path: control\n', '          ref: ${{ needs.route.outputs.head }}\n          path: control\n'))).toEqual(['gate-checkout']);
    expect(gateFaults(inJob('gate', '        working-directory: subject\n        run: env -u GITHUB_ENV -u GITHUB_PATH pnpm run build\n',
      '        working-directory: control\n        run: env -u GITHUB_ENV -u GITHUB_PATH pnpm run build\n'))).toEqual(['gate-command']);
    expect(gateFaults(inJob('result', 'pr-status\n', 'gate-preflight\n'))).toEqual(['gate-command']);
    for (const job of ['route', 'gate', 'result']) {
      expect(gateFaults(inJob(job, 'persist-credentials: false\n', 'persist-credentials: true\n')), job).toEqual(['gate-checkout']);
      expect(gateFaults(inJob(job, '          persist-credentials: false\n', '')), job).toEqual(['gate-checkout']);
      expect(gateFaults(inJob(job, 'package-manager-cache: false\n', 'package-manager-cache: true\n')), job).toEqual(['gate-node-setup']);
      // Left out, the pinned action caches by itself once a checked-out manifest names npm.
      expect(gateFaults(inJob(job, '          package-manager-cache: false\n', '')), job).toEqual(['gate-node-setup']);
      expect(gateFaults(inJob(job, '          check-latest: false\n', '          check-latest: false\n          cache: pnpm\n')), job).toEqual(['gate-node-setup']);
    }
    expect(gateFaults(inJob('gate', 'ref: ${{ needs.route.outputs.head }}\n', 'ref: refs/heads/dev\n'))).toEqual(['gate-checkout']);
    expect(gateFaults(inJob('result', 'ref: ${{ github.workflow_sha }}\n', 'ref: ${{ needs.route.outputs.head }}\n'))).toEqual(['gate-checkout']);
    expect(gateFaults(files.gate)).toEqual([]);
  });

  it('says it cannot tell when a step or job could behave differently in a way it does not read', () => {
    const journeys = '        run: env -u GITHUB_ENV -u GITHUB_PATH pnpm run build\n';
    const onlyProduct = "        if: ${{ needs.route.outputs.scope == 'product' }}\n";
    const checkoutSettings = /        with:\n(?: {10}.+\n)+/u.exec(files.gate.slice(files.gate.indexOf('\n  gate:\n')))![0];
    expect(gateFaults(inJob('gate', checkoutSettings, ''))).toEqual(['gate-checkout']);
    for (const [name, text] of Object.entries({
      'a failure let through': inJob('gate', journeys, `${journeys}        continue-on-error: true\n`),
      'a condition': inJob('gate', '        run: node ../control/tools/ci/check-prose.mjs\n', '        run: node ../control/tools/ci/check-prose.mjs\n        if: ${{ false }}\n'),
      'another shell': inJob('gate', journeys, `${journeys}        shell: 'true {0}'\n`),
      'a variable the command would see': inJob('gate', journeys, `${journeys}        env:\n          NODE_OPTIONS: --check\n`),
      'an aliased command': inJob('gate', journeys, '        run: *journeys\n'),
      'settings in another form': inJob('gate', checkoutSettings, '        with: { persist-credentials: true }\n'),
      'a step without a name': inJob('gate', '      - name: Activate', '      - run: pnpm run check\n\n      - name: Activate'),
      'a job default': inJob('gate', '    runs-on: windows-2025\n', "    runs-on: windows-2025\n    defaults:\n      run:\n        shell: 'true {0}'\n"),
      'a workflow default': replaced(files.gate, 'permissions:\n  contents: read\n', "permissions:\n  contents: read\n\ndefaults:\n  run:\n    shell: 'true {0}'\n"),
    })) expect(gateFaults(text), name).toEqual(['gate-unverified']);
    const build = '      - name: Build the production-shaped subject\n';
    expect(gateFaults(inJob('gate', build + onlyProduct, build))).toEqual(['gate-command']);
    expect(gateFaults(inJob('gate', build + onlyProduct, `${build}        if: \${{ false }}\n`))).toEqual(['gate-command']);
    // The control is checked out for prose too: its document check is the one that runs.
    expect(gateFaults(inJob('gate', '      - name: Check out the reviewed control\n', `      - name: Check out the reviewed control\n${onlyProduct}`))).toEqual(['gate-unverified']);
  });

  it('gives the wake nothing to read, run, keep or publish', () => {
    expect(files.wake).not.toMatch(/uses:|secrets|github\.token|outputs:/u);
    expect(files.wake.match(/run:/gu)).toHaveLength(1);
    for (const type of ['opened', 'reopened', 'ready_for_review', 'synchronize', 'edited']) expect(files.wake).toContain(`      - ${type}\n`);
  });

  it('lets candidate code reach no write scope, cache write or trusted decision', () => {
    const jobs = Object.fromEntries(files.gate.split(/\n {2}(?=[a-z]+:\n)/u).slice(1).map((body) => [body.split(':')[0]!, body]));
    expect(files.gate.match(/: write$/gmu)).toHaveLength(1);
    expect(jobs.result).toContain('      statuses: write\n');
    expect(jobs.route).not.toContain('statuses: write');
    expect(files.gate.match(/persist-credentials: false/gu)).toHaveLength(4);
    expect(files.gate).not.toMatch(/cache\/|actions\/cache|artifact@|secrets\./u);
    for (const control of [jobs.route!, jobs.result!]) {
      expect(control).not.toMatch(/actions\/cache|pnpm|needs\.gate\.outputs/u);
      expect(control).toContain('GATE_CONTROL_SHA: ${{ github.workflow_sha }}');
    }
    expect(jobs.gate).not.toMatch(/outputs:\n|GH_TOKEN|github\.token/u);
    // The wake's own account of itself is never consulted: not its result, its pull requests or its titles.
    expect(files.gate).not.toMatch(/workflow_run\.(?:conclusion|pull_requests|head_branch|display_title|id)/u);
  });

  it('leaves every path decision to change-scope.mjs', () => {
    // `resources/builtin/SKILL.md`, the fixture SKILL.md and THIRD_PARTY_NOTICES.md all passed the old suffix rule.
    const control = ['pr-gate.mjs', 'queue.mjs'].map((name) => readFileSync(new URL(`../../tools/ci/${name}`, import.meta.url), 'utf8')).join('\n');
    expect(control).not.toMatch(/documentationOnly|gateResultPassed/u);
    expect(files.gate).not.toMatch(/\.md|--name-only|run_gate/u);
  });

  it('shares no check name with the manual full Gate', () => {
    const names = (source: string) => [...source.matchAll(/^ {4}name: (.+)$/gmu)].map((match) => match[1]);
    expect(names(files.gate).filter((name) => names(files.full).includes(name))).toEqual([]);
  });
});

it('requires the latest status and its actual Actions publisher, from this exact PR attempt', async () => {
  const { requiredPrPassed } = await import(new URL('../../tools/ci/pr-evidence.mjs', import.meta.url).href);
  const bound = { repo: REPO, head: HEAD, controlSha: CONTROL, pr: 12, base: BASE, target: TARGET, mergeBase: BASE, scope: 'product' };
  const proof = occurrence(900, 'passed');
  const publisher = proof.jobs[2]!;
  Object.assign(publisher, { check_run_url: 'https://api.github.com/repos/' + REPO + '/check-runs/456' });
  const status = { id: 90, context: authority.REQUIRED_STATUS, state: 'success', created_at: publisher.started_at,
    creator: { login: 'github-actions[bot]', type: 'Bot' }, target_url: 'https://github.com/' + REPO + '/actions/runs/900' };
  const check = { app: { id: 15368 }, id: 456, status: 'completed', conclusion: 'success', head_sha: CONTROL, name: publisher.name };
  const io = { latestStatus: () => status, currentControl: () => true, occurrence: () => proof, branchTip: () => BASE,
    checkRun: () => check, currentAttempt: () => 1 };
  expect(requiredPrPassed(io, bound, false)).toBe(false);
  for (const change of [
    { latestStatus: () => undefined }, { latestStatus: () => ({ ...status, created_at: proof.run.run_started_at }) },
    { latestStatus: () => ({ ...status, context: authority.TRIAL_STATUS }) }, { checkRun: () => ({ ...check, app: { id: 1 } }) },
    { checkRun: () => ({ ...check, id: 555 }) }, { currentAttempt: () => 2 }, { currentControl: () => false }, { branchTip: () => MOVED },
  ]) {
    expect(requiredPrPassed({ ...io, ...change }, bound, true)).toBe(false);
    expect(requiredPrPassed(io, bound, true)).toBe(true);
  }
});
