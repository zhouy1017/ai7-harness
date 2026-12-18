import { expect, it } from 'vitest';
import { inAttemptOrder } from '../support/gate-occurrence.js';

const load = (path: string) => import(new URL('../../' + path, import.meta.url).href);
const { ADMITTED_JOURNEYS } = await load('e2e/controller.mjs');
const { shortFailure } = await load('e2e/short-controller.mjs');
const { acceptsJourney, journeySelection, journeyDiagnostics, acceptsFull, fullFailureStage } = await load('tools/ci/desktop.mjs');
const { finalPassed, mayMergeAfter } = await load('tools/ci/final.mjs');
const { finalDevJobs } = await load('tools/release.mjs');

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

it('requires exactly one child start, the matching awaited completion and a clean exit per Windows job', () => {
  const id = 'J-12', start = 'JOURNEY_RUN/J-12/start', end = 'JOURNEY_RUN/J-12/complete';
  const passed = { status: 0, signal: null, stdout: [start, 'other', end].join('\r\n'), stderr: '' };
  expect(acceptsJourney(id, passed)).toBe(true);
  expect(acceptsJourney('J-14', passed)).toBe(false);
  expect(acceptsJourney('J-13', passed)).toBe(false);
  for (const change of [{ stdout: '' }, { stdout: start }, { stdout: end }, { stdout: end + '\n' + start },
    { stdout: passed.stdout + '\n' + end }, { stdout: start + '\nJOURNEY_RUN/J-01/start\n' + end },
    { status: 1 }, { status: null }, { signal: 'SIGTERM' }, { error: new Error('private') },
    { stderr: 'J-12/upgrade-consent' }, { stderr: 'J-12/controller' }]) {
    expect(acceptsJourney(id, { ...passed, ...change })).toBe(false);
  }
});

it('publishes only bounded causes and verified locations, even for malformed or unrelated output', () => {
  const stage = 'J-12/upgrade-consent';
  const check = stage + '/check/upgrade-native-foreground';
  const noise = 'sensitive-text';
  const detail = { viewport: [1024, 720], target: { tag: 'button', id: noise },
    frames: [{ contains: false, rect: [10, 10, 30, 20], point: [25, 20], hit: { tag: 'div', id: noise } }] };
  const diagnostics = (...lines: string[]) => journeyDiagnostics('J-12', {
    status: 1, signal: null, stdout: noise, stderr: lines.join('\n'),
  });
  const diagnosis = diagnostics(noise, stage, check);
  expect(diagnosis).toContain('DESKTOP/failed-at/J-12/upgrade-consent');
  expect(diagnosis).toContain('DESKTOP/native/J-12/foreground');
  expect(diagnosis.join('\n')).toMatch(/DESKTOP\/check-line\/J-12\/[1-9][0-9]{2,4}/u);
  expect(diagnosis.join('\n')).not.toContain(noise);
  const pointer = diagnostics(stage, stage + '/pointer/' + JSON.stringify(detail), stage + '/check/' + noise);
  expect(pointer).toContain('DESKTOP/pointer/J-12/covered');
  expect(pointer.join('\n')).not.toContain(noise);
  for (const lines of [[stage, stage, check], [check], [stage, check, check], [stage, stage + '/check/upgrade-native-' + noise]]) {
    expect(diagnostics(...lines).join('\n')).not.toMatch(/native|sensitive|check-line/u);
  }
  expect(shortFailure('pr-smoke','1024x720',['SHORT_DONE/pr-smoke/1024x720/unknown/fail/unexpected-d45'])).toBe('unexpected-d45');
  for (const reason of ['unexpected-d00','unexpected-d145','upgrade-native-foreground','outside-d59/'+noise,noise]) {
    expect(shortFailure('pr-smoke','1024x720',['SHORT_DONE/pr-smoke/1024x720/unknown/fail/'+reason])).toBeNull();
  }
});

it('resolves dynamic checks to reviewed frames without exposing a stack or accepting invented sites', async () => {
  const { journeySites } = await load('e2e/controller.mjs');
  const source = new URL('../../e2e/j13-skill-install.mjs', import.meta.url).href;
  const runner = new URL('../../e2e/run-j13.mjs', import.meta.url).href;
  const stage = 'J-13/controller';
  const stack = ['Error: private', '    at private (file:///somewhere.mjs:2:3)', '    at waitFor (' + runner + ':221:4)',
    '    at choose (' + source + ':31:3)', '    at async main (' + runner + ':2320:3)'].join('\n');
  const sites = journeySites('J-13', { stack });
  expect(sites).toBe('runner-221,install-31,runner-2320');
  const report = (site: string) => journeyDiagnostics('J-13', { status: 1, stdout: '', stderr: stage + '\n' + stage + '/site/' + site });
  expect(report(sites)).toContain('DESKTOP/site/J-13/' + sites);
  for (const value of ['install-99999', 'private-1', 'runner-0', 'runner-101\n' + stage + '/site/runner-20']) {
    expect(report(value).join('\n')).not.toContain('/site/');
  }
  expect(journeySites('J-03', { stack })).toBeNull();
});

it('names a check of a shared step and its own lines, but never a label the reviewed sources do not spell out (#1982)', async () => {
  const { journeySites } = await load('e2e/controller.mjs');
  const url = (file: string) => new URL('../../e2e/' + file, import.meta.url).href;
  const stage = 'J-05/comments-inline-apply-overlay';
  const sites = journeySites('J-05', { stack: ['Error: private', '    at requireJourney (' + url('run-j05.mjs') + ':69:17)',
    '    at commentsApplyAndReject (' + url('comments-pane.mjs') + ':655:3)', '    at async commentsPaneForms (' + url('comments-pane.mjs') + ':171:31)',
    '    at async main (' + url('run-j05.mjs') + ':1773:5)'].join('\n') });
  expect(sites).toBe('runner-69,comments-655,comments-171');
  const report = (label: string) => journeyDiagnostics('J-05', { status: 1, stdout: '',
    stderr: [stage, stage + '/check/' + label, stage + '/site/' + sites].join('\n') });
  expect(report('comments-apply-anchor-translation')).toEqual(['DESKTOP/failed-at/' + stage, 'DESKTOP/site/J-05/' + sites, 'DESKTOP/check/J-05/comments-apply-anchor-translation']);
  expect(report('sensitive-text')).toEqual(['DESKTOP/failed-at/' + stage, 'DESKTOP/site/J-05/' + sites]);
});

it('allows one diagnostic only at its exact dev control, never for a candidate or final run', () => {
  const inputs = { event: 'workflow_dispatch', branch: 'refs/heads/dev', ref: 'a'.repeat(40), control: 'a'.repeat(40), requested: 'J-12' };
  expect(journeySelection(inputs)).toEqual(['J-12']);
  for (const change of [{ requested: 'J-14' }, { requested: 'J-01,J-02' }, { requested: 'J-12\\n' },
    { branch: 'refs/heads/topic' }, { branch: null }, { event: 'schedule' }, { pr: '1' }, { base: inputs.control }, { final: true }, { review: '1' }, { ref: 'b'.repeat(40) }]) {
    expect(() => journeySelection({ ...inputs, ...change })).toThrow();
  }
  expect(journeySelection({ ...inputs, requested: '', final: true })).toEqual(ADMITTED_JOURNEYS);
});

it('freezes on absent or failed final evidence and recovers only on the verified integrated tip', () => {
  const control = 'a'.repeat(40), sha = 'b'.repeat(40), repository = { full_name: 'zhouy1017/ai7-harness' };
  const run = { id: 100, run_number: 20, workflow_id: 9, run_attempt: 1, path: '.github/workflows/e2e-nightly-queue.yml',
    event: 'schedule', head_branch: 'dev', head_sha: control, repository, head_repository: repository, status: 'completed', conclusion: 'success' };
  const current = { ...run, id: 101, run_number: 21, head_sha: sha, status: 'in_progress', conclusion: null };
  type Entry = { name: string; steps: string[]; order?: string[]; parallel?: boolean };
  const manifest: Entry[] = finalDevJobs(sha).slice(0, -1);
  expect(manifest.filter(item => item.parallel).map(item => item.name))
    .toEqual(ADMITTED_JOURNEYS.map((id: string) => 'Full Gate over the final dev / Windows ' + id + ' ' + sha));
  const proof = inAttemptOrder(run, manifest.map(({name, order, steps, parallel}, index) => ({
    id: index + 1, name, parallel: Boolean(parallel), run_id: 100, run_attempt: 1, head_sha: control, status: 'completed', conclusion: 'success',
    steps: (order ?? steps).map(step => ({ name: step, status: 'completed', conclusion: steps.includes(step) ? 'success' : 'skipped' })),
  })));
  const confirm = proof.jobs.at(-1)!;
  const active = { ...proof, run: { ...proof.run, status: 'in_progress', conclusion: null },
    jobs: [...proof.jobs.slice(0,-1), { ...confirm, status: 'in_progress', conclusion: null, completed_at: null }] };
  const expected = { control, sha, runId: 100, attempt: 1, confirming: true };
  expect(finalPassed(active, expected)).toBe(true);
  expect(finalPassed(active, { ...expected, attempt: 2 })).toBe(false);
  expect(finalPassed(active, { ...expected, sha: control })).toBe(false);
  expect(mayMergeAfter(undefined, current)).toBe(false);
  const matrix = proof.jobs.filter(job => job.parallel);
  expect(matrix).toHaveLength(15);
  expect(new Set(matrix.map(job => job.started_at)).size).toBe(1);
  for (const job of matrix) {
    const replace = (change: object) => proof.jobs.map(item => item === job ? { ...item, ...change } : item);
    for (const jobs of [proof.jobs.filter(item => item !== job), replace({ conclusion: 'failure' }),
      replace({ steps: job.steps.slice(0, -1) }), replace({ name: job.name.replace(sha, control) }),
      replace({ run_attempt: 2 }), replace({ completed_at: confirm.completed_at }),
      replace({ started_at: proof.jobs[0]!.started_at }), replace({ id: confirm.id })]) {
      expect(mayMergeAfter({ ...proof, jobs }, current)).toBe(false);
    }
  }
  expect(mayMergeAfter({ ...proof, jobs: [...proof.jobs.slice(0, -1), { ...confirm, run_attempt: 2 }] }, current)).toBe(false);
  const prior = matrix[0]!;
  for (const name of [prior.name, prior.name.replace(sha, control), prior.name.replace('J-01', 'J-14')]) {
    expect(mayMergeAfter({ ...proof, jobs: [...proof.jobs, { ...prior, name, id: 900 }] }, current)).toBe(false);
  }
  const candidate = { ...prior, name: 'Candidate #9 / Journeys / Windows J-01 ' + control, id: 901 };
  expect(mayMergeAfter({ ...proof, jobs: [...proof.jobs, candidate] }, current)).toBe(true);
  expect(mayMergeAfter(proof, { ...current, head_sha: control })).toBe(false);
  expect(mayMergeAfter({ ...proof, jobs: [...proof.jobs].reverse() }, current)).toBe(true);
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
