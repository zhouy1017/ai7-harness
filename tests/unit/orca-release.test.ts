import { describe, expect, it } from 'vitest';
import { inAttemptOrder } from '../support/gate-occurrence.js';

const release = await import(new URL('../../tools/orca-release.mjs', import.meta.url).href) as {
  hostedGatePassed: (input: Record<string, unknown>) => boolean;
  queueTarget: (target: unknown) => boolean;
  gateResultPassed: (result: string, docs: boolean) => boolean;
  manualFullGatePassed: (input: Record<string, unknown>) => boolean;
  fullGateRunTitle: (pr: number, head: string, base: string) => string;
};
const HEAD = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const CORRECTED = 'c'.repeat(40);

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
  const run = { id: 100, repository: { full_name: 'owner/repo' }, head_branch: 'dev', head_sha: BASE,
    path: '.github/workflows/e2e-nightly-queue.yml', event: 'schedule', status: 'in_progress' };
  // ADR 0097: the queue and the full Gate have one Windows job; a macOS job is neither required nor counted.
  const jobs = [{ name: 'Candidate #806 / Journeys (Windows Server 2025 x64 CI)', status: 'completed', conclusion: 'success' }];
  const macJob = { name: 'Candidate #806 / Journeys (macOS 15 arm64)', status: 'completed', conclusion: 'success' };
  const input = { run, jobs, pr: 806, candidate: HEAD, currentRun: '100', candidateRefHead: HEAD };
  it('requires exactly the Windows job in the current trusted serial queue occurrence', () => {
    expect(release.hostedGatePassed(input)).toBe(true);
    expect(release.hostedGatePassed({ ...input, jobs: [] })).toBe(false);
    expect(release.hostedGatePassed({ ...input, jobs: [macJob] })).toBe(false);
    expect(release.hostedGatePassed({ ...input, jobs: [jobs[0], jobs[0]] })).toBe(false);
    expect(release.hostedGatePassed({ ...input, jobs: [{ ...jobs[0], conclusion: 'failure' }] })).toBe(false);
    expect(release.hostedGatePassed({ ...input, jobs: [{ ...jobs[0], status: 'in_progress', conclusion: null }] })).toBe(false);
    expect(release.hostedGatePassed({ ...input, candidateRefHead: CORRECTED })).toBe(false);
    expect(release.hostedGatePassed({ ...input, currentRun: '101' })).toBe(false);
    expect(release.hostedGatePassed({ ...input, run: { ...run, head_branch: 'codex/806-orca-ci' } })).toBe(false);
  });
  it('accepts the existing exact-ref full Gate and rejects another tested commit', () => {
    const nightly = { ...run, path: '.github/workflows/e2e-nightly.yml', event: 'workflow_dispatch',
      status: 'completed', conclusion: 'success', display_title: `E2E Nightly Full Gate · ${HEAD}` };
    expect(release.hostedGatePassed({ ...input, run: nightly })).toBe(true);
    for (const incomplete of [[], [macJob], [jobs[0], jobs[0]],
      [{ ...jobs[0], conclusion: 'failure' }], [{ ...jobs[0], status: 'in_progress', conclusion: null }]]) {
      expect(release.hostedGatePassed({ ...input, run: nightly, jobs: incomplete })).toBe(false);
    }
    expect(release.hostedGatePassed({ ...input, run: nightly, candidate: CORRECTED })).toBe(false);
    expect(release.hostedGatePassed({ ...input, run: { ...nightly, conclusion: 'cancelled' } })).toBe(false);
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
          expect(release.hostedGatePassed({ ...input, active, run: { ...fast, event }, jobs: jobsOfRun, head: HEAD, base: BASE, docs: true,
            repo: 'owner/repo', target: 'dev', controlSha: BASE })).toBe(false);
        }
      }
    }
  });
});

describe('explicitly dispatched full Gate over an exact development PR', () => {
  const control = 'd'.repeat(40);
  const fullName = 'J-01 + J-02 + J-08 + J-12 + J-15 + J-03 + J-04 + J-05 + J-06 + J-07 + J-09 + J-10 + J-11 + J-16 + J-13 (Windows Server 2025 x64 CI)';
  const untimedRun = { id: 200, run_attempt: 1, repository: { full_name: 'owner/repo' }, head_branch: 'owner/reviewed-control', head_sha: control,
    path: '.github/workflows/e2e-nightly.yml', event: 'workflow_dispatch', status: 'in_progress', conclusion: null,
    display_title: release.fullGateRunTitle(1290, HEAD, BASE) };
  // Job and step names as GitHub returned them for run 49500667024, the runner's own steps included.
  const steps = (own: readonly string[]) => ['Set up job', ...own, 'Post Select exact Node', 'Post Check out exact source', 'Complete job']
    .map((name) => ({ name, status: 'completed', conclusion: name.startsWith('Save verified') ? 'skipped' : 'success' }));
  const job = (id: number | string, name: string, own: readonly string[]) => ({ id, run_id: 200, run_attempt: 1, head_sha: control, name, status: 'completed',
    conclusion: 'success' as string | null, steps: steps(own) });
  const untimedJobs = [
    job(2001, 'Resolve exact Full Gate pull request', ['Check out dispatched control source', 'Select exact Node',
      'Bind the current same-repository head and base']),
    job(2002, fullName, ['Check out exact source', 'Select exact Node', 'Require the selected immutable checkout', 'Activate repository-pinned pnpm',
      'Check supported host and closed inputs', 'Restore optional verified Electron download cache', 'Restore exact declared inputs',
      'Save verified Electron download for this occurrence', 'Build the production-shaped subject', 'Run every admitted Journey']),
    { ...job(2003, 'Publish E2E Functional Gate result', ['Check out dispatched control source', 'Select exact Node',
      'Publish the actual same-run full Journey result for the current candidate']), status: 'in_progress', conclusion: null },
  ];
  const { run, jobs: [resolver, full, publisher] } = inAttemptOrder(untimedRun, untimedJobs);
  const jobs = [resolver!, full!, publisher!] as const;
  const input = { run, jobs, pr: 1290, head: HEAD, base: BASE, currentRun: '200', currentAttempt: '1', controlSha: control };
  const completed = { ...run, status: 'completed', conclusion: 'success' };
  const completedJobs = inAttemptOrder(untimedRun, untimedJobs.map((entry) => ({ ...entry, status: 'completed', conclusion: 'success' }))).jobs;

  it('uses genuine same-run full tests on reviewed control outside dev, then completed evidence', () => {
    expect(release.manualFullGatePassed(input)).toBe(true);
    expect(release.manualFullGatePassed({ ...input, run: { ...run, head_branch: 'main' } })).toBe(true);
    const terminal = { run: completed, jobs: completedJobs, pr: 1290, candidate: HEAD, head: HEAD, base: BASE, controlSha: control };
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
    const terminal = { run: completed, jobs: completedJobs, pr: 1290, candidate: HEAD, head: HEAD, base: BASE, controlSha: control };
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
      'no build': { jobs: editStep(1, 'Build the production-shaped subject', null) },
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
    expect(both({ jobs: editStep(1, 'Save verified Electron download for this occurrence', 'success') })).toEqual([true, true]);
  });

  // Constructed contradictions; GitHub has not been seen to return either.
  it('refuses a job counted twice and a successful step that never ended, while publishing and afterwards', () => {
    const withJob = <T,>(list: readonly T[], at: number, change: object) => list.map((entry, index) => (index === at ? { ...entry, ...change } : entry));
    const unended = jobs[1].steps.map((step) => ({ ...step, status: step.name === 'Run every admitted Journey' ? 'queued' : step.status }));
    const terminal = { run: completed, pr: 1290, candidate: HEAD, head: HEAD, base: BASE, controlSha: control };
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
    const terminal = { run: completed, pr: 1290, candidate: HEAD, head: HEAD, base: BASE, controlSha: control };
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
