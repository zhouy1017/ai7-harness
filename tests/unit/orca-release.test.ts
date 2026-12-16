import { describe, expect, it } from 'vitest';
import { inAttemptOrder } from '../support/gate-occurrence.js';

const release = await import(new URL('../../tools/orca-release.mjs', import.meta.url).href) as {
  candidateManifest: (bound: object) => { name: string; steps: string[]; order?: string[] }[];
  hostedGatePassed: (input: Record<string, unknown>) => boolean;
  queueTarget: (target: unknown) => boolean;
  gateResultPassed: (result: string, docs: boolean) => boolean;
  manualFullGatePassed: (input: Record<string, unknown>) => boolean;
  fullGateRunTitle: (pr: number, head: string, base: string) => string;
};
const HEAD = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const CORRECTED = 'c'.repeat(40);
const macJob = { name: 'Candidate #806 / Journeys (macOS 15 arm64)', status: 'completed', conclusion: 'success' };

describe('test-result admission without dispatch ceremony (#1280)', () => {
  it('accepts custom development targets and keeps main promotion separate', () => {
    for (const target of ['dev', 'codex/integration-23', 'beta/argon', 'owner-selected-target']) {
      expect(release.queueTarget(target)).toBe(true);
    }
    for (const target of ['main', '', null, undefined]) expect(release.queueTarget(target)).toBe(false);
  });

  it('accepts passing jobs without receipts and fails actual test/build failures', () => {
    expect(release.gateResultPassed('success', false)).toBe(true);
    expect(release.gateResultPassed('skipped', true)).toBe(true);
    for (const result of ['failure', 'cancelled', 'timed_out', 'skipped', 'reused', '']) {
      expect(release.gateResultPassed(result, false)).toBe(false);
    }
    expect(release.gateResultPassed('failure', true)).toBe(false);
  });
});

describe('real hosted Gate results independent of coding-agent conventions', () => {
  const bound = { repo: 'owner/repo', pr: 806, head: HEAD, target: 'dev', base: BASE, controlSha: BASE };
  const plan = { base: BASE, commit: CORRECTED, tree: 'e'.repeat(40), fingerprint: 'f'.repeat(64), mode: 'full', scenes: [] };
  const manifest = release.candidateManifest({ ...bound, ...plan });
  const { run, jobs } = inAttemptOrder({
    id: 100, run_attempt: 1, repository: { full_name: bound.repo }, head_repository: { full_name: bound.repo },
    head_branch: 'dev', head_sha: BASE, path: '.github/workflows/e2e-nightly-queue.yml', event: 'schedule', status: 'in_progress', conclusion: null,
  }, manifest.map(({ name, steps, order }, index) => ({
    id: 1001 + index, name, run_id: 100, run_attempt: 1, head_sha: BASE, status: 'completed', conclusion: 'success',
    steps: (order ?? steps).map((step) => ({ name: step, status: 'completed', conclusion: steps.includes(step) ? 'success' : 'skipped' })),
  })));
  const input = { ...bound, run, jobs, candidate: plan.commit, currentRun: '100', currentAttempt: '1', candidateRefHead: plan.commit, plan };
  it('requires exactly the Windows job in the current trusted serial queue occurrence', () => {
    const prepare = jobs[0]!, windows = jobs[1]!;
    expect(prepare.name).toBe('Candidate 806 / Build the tree that would land on the current target');
    expect(windows.name).toMatch(/^Candidate 806 \/ Test \(Windows Server 2025 x64 CI\) [a-f0-9]{64}$/u);
    expect(release.hostedGatePassed(input)).toBe(true);
    expect(release.hostedGatePassed({ ...input, jobs: [] })).toBe(false);
    expect(release.hostedGatePassed({ ...input, jobs: [macJob] })).toBe(false);
    expect(release.hostedGatePassed({ ...input, jobs: [windows] })).toBe(false);
    expect(release.hostedGatePassed({ ...input, jobs: [prepare, windows, windows] })).toBe(false);
    expect(release.hostedGatePassed({ ...input, jobs: [prepare, windows, { ...windows, id: 1003 }] })).toBe(false);
    for (const change of [macJob, { conclusion: 'failure' }, { status: 'in_progress', conclusion: null }, { run_attempt: 2 },
      { steps: windows.steps.filter((step) => step.name !== 'Run every admitted Journey') }]) {
      expect(release.hostedGatePassed({ ...input, jobs: [prepare, { ...windows, ...change }] })).toBe(false);
    }
    expect(release.hostedGatePassed({ ...input, candidateRefHead: HEAD })).toBe(false);
    expect(release.hostedGatePassed({ ...input, plan: { ...plan, tree: HEAD } })).toBe(false);
    expect(release.hostedGatePassed({ ...input, currentRun: '101' })).toBe(false);
    expect(release.hostedGatePassed({ ...input, currentAttempt: '2' })).toBe(false);
    expect(release.hostedGatePassed({ ...input, run: { ...run, head_branch: 'codex/806-orca-ci' } })).toBe(false);
    expect(release.hostedGatePassed(input)).toBe(true);
  });
  it('accepts no occurrence of the event GitHub blocks, and no Markdown-only skip', () => {
    // The automatic PR Gate is `workflow_run` now; its acceptance and refusals are in pr-gate-control.test.ts.
    const fast = { ...run, path: '.github/workflows/e2e.yml', event: 'pull_request_target',
      status: 'completed', conclusion: 'success', display_title: `E2E Functional Gate · ${HEAD} · ${BASE}` };
    const fastJobs = [{ name: 'Route E2E', status: 'completed', conclusion: 'success' },
      { name: 'J-08 + J-12 + J-15 + J-03 + J-04 (Windows Server 2025 x64 CI)', status: 'completed', conclusion: 'success' },
      { name: 'Publish E2E Functional Gate result', status: 'completed', conclusion: 'success' }];
    const skipped = [fastJobs[0], { ...fastJobs[1], conclusion: 'skipped' }, fastJobs[2]];
    for (const active of [false, true]) {
      for (const event of ['pull_request_target', 'pull_request']) {
        for (const jobsOfRun of [fastJobs, skipped]) {
          expect(release.hostedGatePassed({ ...input, candidate: HEAD, active, run: { ...fast, event }, jobs: jobsOfRun, head: HEAD, base: BASE, docs: true,
            repo: 'owner/repo', target: 'dev', controlSha: BASE })).toBe(false);
        }
      }
    }
  });
});

describe('explicitly dispatched full Gate over an exact development PR', () => {
  const control = 'd'.repeat(40);
  const fullName = 'J-01 + J-02 + J-08 + J-12 + J-15 + J-03 + J-04 + J-05 + J-06 + J-07 + J-09 + J-10 + J-11 + J-16 + J-13 (Windows Server 2025 x64 CI)';
  const untimedRun = { id: 200, run_attempt: 1, repository: { full_name: 'owner/repo' }, head_repository: { full_name: 'owner/repo' },
    head_branch: 'verification/wave1-' + BASE, head_sha: control,
    path: '.github/workflows/e2e-nightly.yml', event: 'workflow_dispatch', status: 'in_progress', conclusion: null,
    display_title: release.fullGateRunTitle(1290, HEAD, BASE) };
  // Mirror the manual PR path in e2e-nightly.yml, including runner-generated steps.
  const steps = (own: readonly string[]) => ['Set up job', ...own, 'Post Select exact Node', 'Post Check out exact source', 'Complete job']
    .map((name) => ({ name, status: 'completed', conclusion: 'success' }));
  const job = (id: number | string, name: string, own: readonly string[]) => ({ id, run_id: 200, run_attempt: 1, head_sha: control, name, status: 'completed',
    conclusion: 'success' as string | null, steps: steps(own) });
  const untimedJobs = [
    job(2001, 'Resolve exact Full Gate pull request', ['Check out dispatched control source', 'Select exact Node',
      'Bind the current same-repository head and base']),
    job(2002, fullName, ['Check out exact source', 'Check out the reviewed control', 'Select exact Node', 'Require the selected immutable checkout',
      'Activate repository-pinned pnpm', 'Restore the control dependencies', 'Run the fixed counterexamples and affected fast contracts',
      'Check supported host and closed inputs', 'Restore optional verified Electron download cache', 'Restore exact declared inputs',
      'Check types, scripts and versions', 'Build the production-shaped subject', 'Run the one short desktop smoke', 'Run every admitted Journey']),
    { ...job(2003, 'Publish E2E Functional Gate result', ['Check out dispatched control source', 'Select exact Node',
      'Publish the actual same-run full Journey result for the current candidate']), status: 'in_progress', conclusion: null },
  ];
  const { run, jobs: [resolver, full, publisher] } = inAttemptOrder(untimedRun, untimedJobs);
  const jobs = [resolver!, full!, publisher!] as const;
  const input = { run, jobs, pr: 1290, head: HEAD, base: BASE, currentRun: '200', currentAttempt: '1', controlSha: control };
  const completed = { ...run, status: 'completed', conclusion: 'success' };
  const completedJobs = inAttemptOrder(untimedRun, untimedJobs.map((entry) => ({ ...entry, status: 'completed', conclusion: 'success' }))).jobs;
  const historical = { run: completed, jobs: completedJobs, pr: 1290, candidate: HEAD, head: HEAD, base: BASE, controlSha: control };
  const terminal = { ...historical, active: false };

  it('does not use pre-cutover success to clear the current required check', () => {
    expect(release.hostedGatePassed(historical)).toBe(false);
  });

  it('previously accepted only the exact PR full Gate under manual control', () => {
    const [resolve, windows, publish] = completedJobs;
    expect(release.hostedGatePassed(terminal)).toBe(true);
    expect(release.hostedGatePassed({ ...terminal, run: { ...completed, display_title: `E2E Nightly Full Gate · ${HEAD}` } })).toBe(false);
    for (const incomplete of [[], [macJob], [resolve, windows, windows, publish], [resolve, windows, { ...windows, id: 2004 }, publish],
      [resolve, { ...windows, conclusion: 'failure' }, publish], [resolve, { ...windows, status: 'in_progress', conclusion: null }, publish]]) {
      expect(release.hostedGatePassed({ ...terminal, jobs: incomplete })).toBe(false);
    }
    expect(release.hostedGatePassed({ ...terminal, candidate: CORRECTED })).toBe(false);
    expect(release.hostedGatePassed({ ...terminal, run: { ...completed, conclusion: 'cancelled' } })).toBe(false);
    expect(release.hostedGatePassed(terminal)).toBe(true);
  });

  it('uses genuine same-run full tests on reviewed control outside dev, then completed evidence', () => {
    expect(release.manualFullGatePassed(input)).toBe(true);
    expect(release.manualFullGatePassed({ ...input, run: { ...run, head_branch: 'main' } })).toBe(true);
    expect(release.hostedGatePassed(terminal)).toBe(true);
    expect(release.hostedGatePassed({ ...terminal, candidate: CORRECTED })).toBe(false);
    expect(release.hostedGatePassed({ ...input, candidate: HEAD })).toBe(false);
  });

  it('rejects wrong head/base, control/run/job identity and incomplete full-job results', () => {
    for (const changed of [{ head: CORRECTED }, { base: CORRECTED }, { controlSha: CORRECTED }, { currentRun: '201' },
      { run: { ...run, head_branch: '' } }, { run: { ...run, event: 'pull_request' } },
      { run: { ...run, path: '.github/workflows/e2e.yml' } }, { jobs: [] },
      { jobs: [jobs[0], { ...jobs[1], name: 'Another job' }, jobs[2]] },
      { jobs: [jobs[0], { ...jobs[1], run_id: 201 }, jobs[2]] }]) {
      expect(release.manualFullGatePassed({ ...input, ...changed })).toBe(false);
    }
    for (const conclusion of ['failure', 'cancelled', 'timed_out', 'skipped', null]) {
      expect(release.manualFullGatePassed({ ...input, jobs: [jobs[0], { ...jobs[1], conclusion }, jobs[2]] })).toBe(false);
    }
    expect(release.manualFullGatePassed({ ...input, jobs: [jobs[0], { ...jobs[1], status: 'in_progress' }, jobs[2]] })).toBe(false);
    expect(release.manualFullGatePassed({ ...input, jobs: [jobs[0], jobs[1], jobs[1], jobs[2]] })).toBe(false);
  });

  it('accepts a finished run only with every job and step of one attempt under the accepted control', () => {
    const both = (change: Record<string, unknown>) => [release.manualFullGatePassed({ ...terminal, ...change }),
      release.hostedGatePassed({ ...terminal, ...change })];
    const editStep = (index: number, name: string, conclusion: string | null) => completedJobs.map((entry, at) => at !== index ? entry : {
      ...entry, steps: conclusion === null ? entry.steps.filter((step) => step.name !== name)
        : entry.steps.map((step) => step.name === name ? { ...step, conclusion } : step) });
    expect(both({})).toEqual([true, true]);
    const refused: Record<string, Record<string, unknown>> = {
      'no publisher': { jobs: completedJobs.slice(0, 2) },
      'no resolver': { jobs: completedJobs.slice(1) },
      'a job of another attempt': { jobs: [completedJobs[0], { ...completedJobs[1], run_attempt: 2 }, completedJobs[2]] },
      'a job of another control': { jobs: [completedJobs[0], { ...completedJobs[1], head_sha: CORRECTED }, completedJobs[2]] },
      'an unexpected job': { jobs: [...completedJobs, { ...completedJobs[0], name: 'Another job' }] },
      'no checkout verification': { jobs: editStep(1, 'Require the selected immutable checkout', null) },
      'no control checkout': { jobs: editStep(1, 'Check out the reviewed control', null) },
      'no contracts': { jobs: editStep(1, 'Run the fixed counterexamples and affected fast contracts', null) },
      'static checks failed': { jobs: editStep(1, 'Check types, scripts and versions', 'failure') },
      'no build': { jobs: editStep(1, 'Build the production-shaped subject', null) },
      'smoke skipped': { jobs: editStep(1, 'Run the one short desktop smoke', 'skipped') },
      'Journeys skipped': { jobs: editStep(1, 'Run every admitted Journey', 'skipped') },
      'a runner step that failed': { jobs: editStep(1, 'Complete job', 'failure') },
      'no status write': { jobs: editStep(2, 'Publish the actual same-run full Journey result for the current candidate', null) },
      'no steps': { jobs: completedJobs.map(({ steps: _steps, ...entry }) => entry) },
      'another control commit': { run: { ...completed, head_sha: CORRECTED } },
      'no accepted control commit': { controlSha: undefined },
      'no attempt': { run: { ...completed, run_attempt: undefined } },
      'the cutover made': { active: true },
    };
    for (const [name, change] of Object.entries(refused)) {
      expect(both(change), name).toEqual([name === 'the cutover made', false]);
    }
    for (const conclusion of ['success', 'skipped']) {
      const stale = completedJobs.map((entry, index) => index === 1 ? { ...entry, steps: entry.steps.map((step) =>
        step.name === 'Check types, scripts and versions' ? { ...step, name: 'Save verified Electron download for this occurrence', conclusion } : step) } : entry);
      expect(both({ jobs: stale })).toEqual([false, false]);
    }
    expect(both({})).toEqual([true, true]);
  });

  // Constructed contradictions; GitHub has not been seen to return either.
  it('refuses a job counted twice and a successful step that never ended, while publishing and afterwards', () => {
    const withJob = <T,>(list: readonly T[], at: number, change: object) => list.map((entry, index) => (index === at ? { ...entry, ...change } : entry));
    const unended = jobs[1].steps.map((step) => ({ ...step, status: step.name === 'Run every admitted Journey' ? 'queued' : step.status }));
    const read = (change: (list: readonly (typeof completedJobs)[number][]) => unknown) => [
      release.manualFullGatePassed({ ...input, jobs: change(jobs as unknown as typeof completedJobs) }),
      release.manualFullGatePassed({ ...terminal, jobs: change(completedJobs) }),
      release.hostedGatePassed({ ...terminal, jobs: change(completedJobs) })];
    const refused = [false, false, false];
    expect(read((list) => list)).toEqual([true, true, true]);
    expect(read((list) => withJob(list, 0, { id: 2002 })), 'resolver is the Windows job').toEqual(refused);
    expect(read((list) => withJob(list, 0, { id: '2002' })), 'the same identity written as text').toEqual(refused);
    expect(read((list) => withJob(list, 1, { id: 2003 })), 'Windows job is the publisher').toEqual(refused);
    for (const id of [undefined, null, 0, -1, '', 'job']) expect(read((list) => withJob(list, 1, { id })), `identity ${String(id)}`).toEqual(refused);
    expect(read((list) => withJob(list, 1, { steps: unended }))).toEqual(refused);
    for (const id of [undefined, 0, '']) {
      expect(release.manualFullGatePassed({ ...terminal, run: { ...completed, id }, jobs: completedJobs.map((entry) => ({ ...entry, run_id: id })) })).toBe(false);
    }
    // Text and number are two spellings of one identity, not two jobs or two runs.
    expect(read((list) => list.map((entry) => ({ ...entry, id: String(entry.id), run_id: '200' })))).toEqual([true, true, true]);
    expect(read((list) => list)).toEqual([true, true, true]);
  });

  it('refuses a success carried over from another attempt, and work outside its run, job or order', () => {
    const later = (seconds: number) => new Date(Date.parse(run.run_started_at) + seconds * 1_000).toISOString();
    const edit = <T extends object>(list: readonly T[], at: number, change: object) => list.map((entry, index) => (index === at ? { ...entry, ...change } : entry));
    const build = full!.steps.findIndex((step) => step.name === 'Build the production-shaped subject');
    const cases: Record<string, (value: { run: object; jobs: readonly object[] }) => { run: object; jobs: readonly object[] }> = {
      // New job identities and attempt number, old times: what GitHub returned for run 36064129566, attempt 2.
      'a carried job in a new attempt': (value) => ({ run: { ...value.run, run_started_at: publisher!.started_at },
        jobs: value.jobs.map((entry, index) => ({ ...entry, id: 9001 + index })) }),
      'a job after its run ended': (value) => ({ ...value, jobs: edit(value.jobs, 1, { started_at: later(1_100), completed_at: later(1_190) }) }),
      'a job that began before the one it needs ended': (value) => ({ ...value, jobs: edit(value.jobs, 1, { started_at: later(50) }) }),
      'a required step before its job': (value) => ({ ...value, jobs: edit(value.jobs, 1, { steps: edit(full!.steps, build, { started_at: later(10), completed_at: later(11) }) }) }),
      'a job without times': (value) => ({ ...value, jobs: edit(value.jobs, 1, { started_at: null }) }),
    };
    const finished = { run: completed, jobs: completedJobs };
    expect(release.hostedGatePassed({ ...terminal, ...finished })).toBe(true);
    for (const [name, change] of Object.entries(cases)) {
      expect(release.manualFullGatePassed({ ...terminal, ...change(finished) }), name).toBe(false);
      expect(release.hostedGatePassed({ ...terminal, ...change(finished) }), name).toBe(false);
      // While publishing there is no end of the run yet; the present moment bounds it instead.
      const unended = name === 'a job after its run ended' ? edit(jobs, 1, { completed_at: new Date(Date.now() + 3_600_000).toISOString() }) : change(input).jobs;
      expect(release.manualFullGatePassed({ ...input, ...change(input), jobs: unended }), `${name}, publishing`).toBe(false);
    }
    expect(release.manualFullGatePassed(input)).toBe(true);
    expect(release.hostedGatePassed({ ...terminal, ...finished })).toBe(true);
  });

  it('reads an unfinished run only for the attempt whose publisher is asking', () => {
    expect(release.manualFullGatePassed({ ...input, currentAttempt: '2' })).toBe(false);
    expect(release.manualFullGatePassed({ ...input, currentAttempt: undefined })).toBe(false);
    expect(release.manualFullGatePassed({ ...input, jobs: jobs.slice(0, 2) })).toBe(false);
  });
});
