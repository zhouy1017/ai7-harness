import { expect, it } from 'vitest';
import { inAttemptOrder } from '../support/gate-occurrence.js';

const load = (path: string) => import(new URL('../../' + path, import.meta.url).href);
const { ADMITTED_JOURNEYS } = await load('e2e/controller.mjs');
const { acceptsFull, fullFailureStage } = await load('tools/ci/desktop.mjs');
const { finalPassed, mayMergeAfter } = await load('tools/ci/final.mjs');
const { FINAL_DEV_JOBS } = await load('tools/release.mjs');
const { FINAL_WINDOWS, FINAL_CONFIRM_STEPS } = await load('tools/ci/release-authority.mjs');

it('requires the ordered start and result of each admitted journey and clean termination', () => {
  const lines = ADMITTED_JOURNEYS.flatMap((id: string) => ['LOCAL_COMPLETION/' + id + '/start',
    ...(id === 'J-01' ? ['LOCAL_COMPLETION/J-01/disclosed-skip/doc-manuscript-local-only-absent'] : []),
    ...(id === 'J-02' ? ['LOCAL_COMPLETION/J-02/disclosed/viewport-form/separate-1440x900'] : []),
    'LOCAL_COMPLETION/' + id + '/pass/1s']);
  lines.push('LOCAL_COMPLETION/all/pass');
  const good = { status: 0, lines };
  for (const change of [{ lines: [] }, { lines: lines.slice(1) }, { lines: [...lines, lines[0]] },
    { lines: lines.slice(0, -1) }, { lines: [...lines, 'LOCAL_COMPLETION/J-01/disclosed-skip/other'] },
    { signal: 'SIGINT' }, { status: 1 }]) expect(acceptsFull({ ...good, ...change })).toBe(false);
  expect(acceptsFull(good)).toBe(true);
});

it('names only an admitted stage of the unfinished journey without relaying child diagnostics', () => {
  const start = ['LOCAL_COMPLETION/J-01/start'];
  const stage = 'LOCAL_COMPLETION/J-01/fail/review/journey-failure';
  const noise = 'LOCAL_COMPLETION/J-01/fail/review/check/arbitrary-string';
  expect(fullFailureStage(start, [noise, stage, 'unrelated text'].join('\r\n'))).toBe('J-01/review');
  for (const stderr of [noise, stage.replace('review', 'arbitrary-string'), stage + '\n' + stage, stage.replace('J-01', 'J-04')]) {
    expect(fullFailureStage(start, stderr)).toBeNull();
  }
  expect(fullFailureStage([...start, 'LOCAL_COMPLETION/J-01/pass/22s'], stage)).toBeNull();
});

it('freezes on absent or failed final evidence and recovers only on the verified integrated tip', () => {
  const control = 'a'.repeat(40), sha = 'b'.repeat(40), repository = { full_name: 'zhouy1017/ai7-harness' };
  const run = { id: 100, run_number: 20, workflow_id: 9, run_attempt: 1, path: '.github/workflows/e2e-nightly-queue.yml',
    event: 'schedule', head_branch: 'dev', head_sha: control, repository, head_repository: repository, status: 'completed', conclusion: 'success' };
  const current = { ...run, id: 101, run_number: 21, head_sha: sha, status: 'in_progress', conclusion: null };
  const job = (id: number, name: string, steps: string[]) => ({ id, name, run_id: 100, run_attempt: 1, head_sha: control,
    status: 'completed', conclusion: 'success', steps: steps.map(step => ({ name: step, status: 'completed', conclusion: 'success' })) });
  const proof = inAttemptOrder(run, [job(1, FINAL_DEV_JOBS[0].name, FINAL_DEV_JOBS[0].steps),
    job(2, FINAL_DEV_JOBS[1].name, FINAL_WINDOWS.order),
    job(3, 'Full Gate over the final dev / Confirm final dev ' + sha, FINAL_CONFIRM_STEPS)]);
  const [pin, windows, confirm] = proof.jobs;
  for (const step of windows!.steps) if (!FINAL_WINDOWS.steps.includes(step.name)) step.conclusion = 'skipped';
  const active = { ...proof, run: { ...proof.run, status: 'in_progress', conclusion: null },
    jobs: [pin, windows, { ...confirm, status: 'in_progress', conclusion: null, completed_at: null }] };
  const expected = { control, sha, runId: 100, attempt: 1, confirming: true };
  expect(finalPassed(active, expected)).toBe(true);
  expect(finalPassed(active, { ...expected, attempt: 2 })).toBe(false);
  expect(finalPassed(active, { ...expected, sha: control })).toBe(false);
  expect(mayMergeAfter(undefined, current)).toBe(false);
  for (const jobs of [[pin, confirm], [pin, { ...windows, conclusion: 'failure' }, confirm],
    [pin, { ...windows, steps: windows!.steps.slice(0, -2) }, confirm], [pin, windows, { ...confirm, run_attempt: 2 }]]) {
    expect(mayMergeAfter({ ...proof, jobs }, current)).toBe(false);
  }
  expect(mayMergeAfter(proof, { ...current, head_sha: control })).toBe(false);
  expect(mayMergeAfter(proof, current)).toBe(true);
});

it('requires the intended obstruction, interruption and clean recovery in addition to the positive guest path', async () => {
  const { runShort, ShortFailure } = await load('e2e/short-controller.mjs');
  const { verifyGuest } = await load('tools/ci/guest.mjs');
  const plan = { mode: 'batch', head: 'a'.repeat(40), fingerprint: 'b'.repeat(64),
    batches: [{ layers: ['short-review'], window: '1440x900' }], diagnostics: ['probe-occluded', 'probe-interrupted', 'probe-recovery'] };
  const observations = [];
  for (const layer of ['short-review', ...plan.diagnostics]) {
    const lines: string[] = [];
    const status = await runShort(layer, '1440x900', (trace: { viewport: (w: number, h: number) => void; step: (s: string) => void }) => {
      trace.viewport(1424, 861);
      for (const step of lines[0]!.split('/').at(-1)!.split(',')) {
        if (layer === 'probe-occluded' && step === 'interactive') throw new ShortFailure('occluded');
        if (layer === 'probe-interrupted' && step === 'reopen') throw new ShortFailure('not-recovered');
        if (step === 'relaunch') trace.viewport(1424, 861);
        trace.step(step);
      }
    }, (line: string) => lines.push(line));
    observations.push({ status, lines, head: plan.head, fingerprint: plan.fingerprint });
  }
  expect(verifyGuest(plan, observations.slice(0, -1))).toBe(false);
  expect(verifyGuest(plan, observations.map(row => ({ ...row, status: 0 })))).toBe(false);
  expect(verifyGuest(plan, observations.map(row => ({ ...row, lines: row.lines.map(line => line.replace('occluded', 'timeout')) })))).toBe(false);
  expect(verifyGuest(plan, observations)).toBe(true);
});
