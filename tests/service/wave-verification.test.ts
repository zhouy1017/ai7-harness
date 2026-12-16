import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { inAttemptOrder } from '../support/gate-occurrence.js';

const load = (path: string) => import(new URL('../../' + path, import.meta.url).href);
const { checkProse } = await load('tools/ci/check-prose.mjs');
const { guestPlan, verifyGuest } = await load('tools/ci/guest.mjs');
const { runShort } = await load('e2e/short-controller.mjs');
const { ADMITTED_JOURNEYS, E2E_WINDOW_BASELINES } = await load('e2e/controller.mjs');
const { finalSource } = await load('tools/ci/final.mjs');

const { finalDevJobs } = await load('tools/release.mjs');

it('confirms from the real Node entry after all Windows jobs in the same attempt, with no extra output', () => {
  const sha = 'a'.repeat(40), repository = { full_name: 'zhouy1017/ai7-harness' };
  const run = { id: 101, run_attempt: 2, event: 'workflow_dispatch', path: '.github/workflows/e2e-nightly-queue.yml',
    repository, head_repository: repository, head_branch: 'dev', head_sha: sha, status: 'in_progress', conclusion: null };
  type Entry = { name: string; steps: string[]; order?: string[]; parallel?: boolean; publisher?: boolean };
  const manifest: Entry[] = finalDevJobs(sha).slice(0, -1);
  const proof = inAttemptOrder(run, manifest.map(({ name, steps, order, parallel, publisher }, i) => ({
    id: i + 1, name, parallel: Boolean(parallel), run_id: run.id, run_attempt: run.run_attempt, head_sha: sha,
    status: publisher ? 'in_progress' : 'completed', conclusion: publisher ? null : 'success',
    steps: (order ?? steps).map(step => ({ name: step, status: 'completed', conclusion: steps.includes(step) ? 'success' : 'skipped' })),
  })));

  // Intercept only the subprocess boundary. Importing final.mjs in Vitest never executes its
  // entry point and missed a top-level await on the queue which itself imports the final check.
  const offline = `
    import child from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    import { readFileSync } from 'node:fs';
    const {run, jobs, tip} = JSON.parse(readFileSync(0, 'utf8'));
    child.execFileSync = (cmd, args) => {
      if (cmd === 'git' && args.join(' ') === '--no-replace-objects rev-parse HEAD') return run.head_sha;
      throw Error('unexpected command');
    };
    const repo = 'repos/' + run.repository.full_name + '/';
    const reads = new Map([
      ['api ' + repo + 'actions/runs/101', run],
      ['api --paginate --slurp ' + repo + 'actions/runs/101/attempts/2/jobs?per_page=100', [{jobs}]],
      ['api ' + repo + 'git/ref/heads/dev', {object:{sha:tip}}],
    ]);
    child.spawnSync = (cmd, args) => {
      if (cmd !== 'gh' || !reads.has(args.join(' '))) throw Error('unexpected request');
      return {status:0, stdout:JSON.stringify(reads.get(args.join(' '))), stderr:''};
    };
    syncBuiltinESMExports();
  `;
  const confirm = (jobs = proof.jobs, tip = sha, result = 'success') => {
    const r = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(offline), 'tools/ci/final.mjs', 'confirm'], {
      input: JSON.stringify({ ...proof, jobs, tip }), windowsHide: true, encoding: 'utf8',
      env: { GITHUB_REPOSITORY: repository.full_name, GITHUB_REF: 'refs/heads/dev', GITHUB_WORKFLOW_SHA: sha,
        GITHUB_WORKFLOW_REF: repository.full_name + '/' + run.path + '@refs/heads/dev', GITHUB_RUN_ID: '101',
        GITHUB_RUN_ATTEMPT: '2', WINDOWS_RESULT: result, FINAL_SHA: sha },
    });
    return { exit: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
  };
  const passed = { exit: 0, out: 'FINAL/verified/' + sha, err: '' };
  const refused = { exit: 1, out: '', err: 'FINAL/refused' };
  expect(confirm()).toEqual(passed);
  expect(confirm(proof.jobs.filter(job => !job.name.includes('Windows J-04 ')))).toEqual(refused);
  expect(confirm(proof.jobs.map(job => job.name.includes('Windows J-07 ') ? { ...job, run_attempt: 1 } : job))).toEqual(refused);
  expect(confirm(proof.jobs, 'b'.repeat(40))).toEqual(refused);
  expect(confirm(proof.jobs, sha, 'failure')).toEqual(refused);
  expect(confirm()).toEqual(passed);
});

it('emits only admitted IDs to the Windows matrix and leaves no output on an invalid request', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai7-matrix-'));
  const file = join(dir, 'out');
  const plan = (patch: Record<string, string>) => {
    writeFileSync(file, '');
    const result = spawnSync(process.execPath, ['tools/ci/desktop.mjs', 'plan'], {
      env: { GITHUB_OUTPUT: file, GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/dev',
        GITHUB_WORKFLOW_SHA: 'a'.repeat(40), SELECTED_REF: 'a'.repeat(40), ...patch },
      windowsHide: true, encoding: 'utf8',
    });
    return { status: result.status, written: readFileSync(file, 'utf8'), error: result.stderr.trim() };
  };
  try {
    const planned = (ids: string[]) => ({ status: 0, written: 'journeys=' + JSON.stringify(ids) + '\n', error: '' });
    expect(plan({ FINAL: 'true', SELECTED_REF: 'b'.repeat(40) })).toEqual(planned(ADMITTED_JOURNEYS));
    expect(plan({ SINGLE_JOURNEY: 'J-12' })).toEqual(planned(['J-12']));
    for (const change of [{ FINAL: 'true' }, { PR_NUMBER: '17' }, { SINGLE_JOURNEY: 'J-12\nother=unknown' }]) {
      expect(plan({ SINGLE_JOURNEY: 'J-12', ...change })).toEqual({ status: 1, written: '', error: 'DESKTOP/invalid-plan' });
    }
    expect(plan({})).toEqual(planned(ADMITTED_JOURNEYS));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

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
    const checkOnly = commit({ 'tools/ci/pr-gate.mjs': 'permission check', 'tests/unit/pr-gate-control.test.ts': 'test' });
    expect(guestPlan({ cwd, base: internal, head: checkOnly })).toMatchObject({ mode: 'zero', batches: [], candidate: { mode: 'full' } });
    const records = commit({ 'PROGRESS.md': 'observed', 'docs/development/development-plan.md': 'order',
      'docs/development/versioning.md': 'version', 'docs/development/e2e-journeys.md': 'coverage' });
    const mixed = guestPlan({ cwd, base: internal, head: records });
    expect(mixed).toMatchObject({ mode: 'zero', batches: [], candidate: { mode: 'full' } });
    expect(verifyGuest(mixed, [])).toBe(true);
    const returned = commit({ 'src/service/returned/identity.ts': 'logic',
      'src/shared/protocol/returned-identity.ts': 'facts', 'src/service/delivery-drafts.ts': 'receipt', 'tests/service/returned-identity.test.ts': 'counterexample' });
    const backendOnly = guestPlan({ cwd, base: records, head: returned });
    expect(backendOnly).toMatchObject({ mode: 'zero', batches: [], candidate: { mode: 'full' } });
    expect(verifyGuest(backendOnly, [])).toBe(true);
    const panel = commit({ 'src/renderer/returned-workspace.ts': 'user interface' });
    const side = guestPlan({ cwd, base: returned, head: panel });
    expect(side).toMatchObject({ mode: 'batch', flows: ['review'], candidate: { mode: 'full' } });
    expect(side.batches.map((row: { window: string }) => row.window)).toEqual(['1440x900', '1920x1080', '1024x720']);
    expect(verifyGuest(side, [])).toBe(false);
    const mixedApi = commit({ 'src/shared/protocol.ts': 'another change', 'e2e/run-j04.mjs': 'a script' });
    expect(guestPlan({ cwd, base: panel, head: mixedApi }).mode).toBe('blocked');
    const workflow = commit({ '.github/workflows/e2e.yml': 'unreviewed workflow edit' });
    expect(guestPlan({ cwd, base: mixedApi, head: workflow }).mode).toBe('blocked');
    git('checkout', '-q', '--detach', returned);
    const unexpected = commit({ 'src/service/returned/unassigned.ts': 'new' });
    expect(guestPlan({ cwd, base: records, head: unexpected }).mode).toBe('blocked');
    git('checkout', '-q', '--detach', returned);
    const withView = commit({ [screen]: 'layout' });
    expect(guestPlan({ cwd, base: records, head: withView })).toMatchObject({ mode: 'batch', flows: ['review'] });
    git('checkout', '-q', '--detach', records);
    const undefinedImpact = commit({ 'docs/development/unmapped.md': 'no mapping' });
    expect(guestPlan({ cwd, base: internal, head: undefinedImpact }).mode).toBe('blocked');
    git('checkout', '-q', '--detach', records);
    const repair = commit({ 'e2e/run-j12.mjs': 'diagnosis', 'e2e/upgrade-dialog.ps1': 'focus', 'tests/unit/upgrade.test.ts': 'check' });
    const targeted = guestPlan({ cwd, base: checkOnly, head: repair });
    expect(targeted).toMatchObject({ mode: 'journeys', batches: [{ window: '1440x900', layers: ['e2e:J-12'] }],
      diagnostics: [], candidate: { mode: 'full' } });
    expect(verifyGuest(targeted, [])).toBe(false);
    const unknown = commit({ 'e2e/unreviewed.mjs': 'unknown' });
    expect(guestPlan({ cwd, base: checkOnly, head: unknown }).mode).toBe('blocked');
    git('checkout', '-q', '--detach', internal);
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

it('keeps the failed full-run stage across the real child pipe without printing the child output', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ai7-desktop-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args],
    { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    git('init', '-q');
    const cli = 'tools/ci/desktop.mjs';
    for (const source of [cli, 'e2e/run.mjs', ...['controller', 'dispatch-chooser', 'readiness-trace', 'short-navigation', 'short-input', 'short-controller']
      .map(name => 'e2e/' + name + '.mjs')]) {
      mkdirSync(dirname(join(cwd, source)), { recursive: true });
      copyFileSync(new URL('../../' + source, import.meta.url), join(cwd, source));
    }
    writeFileSync(join(cwd, 'e2e/run-j01.mjs'), "// Synthetic check\nconst code = 'fixed-check';\n");
    const run = (program: string, single = false) => {
      writeFileSync(join(cwd, single ? 'e2e/run-j01.mjs' : 'e2e/run-all.mjs'), program);
      git('add', '-A');
      git('commit', '-qm', 'synthetic');
      const sha = git('rev-parse', 'HEAD');
      const result = spawnSync(process.execPath, [cli, ...(single ? ['journey', 'J-01'] : ['full']), sha, sha], { cwd, encoding: 'utf8', windowsHide: true });
      return { exit: result.status, out: result.stdout.trim(), err: result.stderr.trim().split(/\r?\n/u) };
    };
    const failure = `console.log('LOCAL_COMPLETION/J-01/start');
      console.error('untrusted output');
      console.error('LOCAL_COMPLETION/J-01/fail/66s');
      console.error('LOCAL_COMPLETION/J-01/fail/review/journey-failure');
      console.error('LOCAL_COMPLETION/J-01/fail/review/check/fixed-check');
      process.exitCode = 1;`;
    const refused = { exit: 1, out: 'DESKTOP/incomplete' };
    expect(run(failure)).toEqual({ ...refused, err: ['DESKTOP/failed-at/J-01/review', 'DESKTOP/check-line/J-01/2'] });
    expect(run(failure.replace('fixed-check', 'unknown'))).toEqual({ ...refused, err: ['DESKTOP/failed-at/J-01/review'] });
    expect(run(failure.replaceAll('review', 'untrusted'))).toEqual({ ...refused, err: [''] });
    const pass = `import { ADMITTED_JOURNEYS } from './controller.mjs';
      for (const id of ADMITTED_JOURNEYS) {
        console.log('LOCAL_COMPLETION/' + id + '/start');
        console.log('LOCAL_COMPLETION/' + id + '/pass/1s');
      }
      console.log('LOCAL_COMPLETION/all/pass');`;
    expect(run(pass)).toEqual({ exit: 0, out: 'DESKTOP/complete', err: [''] });
    // Use the real launcher, a synthetic Journey and both pipes. A zero exit
    // before the awaited end marker must never qualify.
    const interrupted = run('process.exit(0);', true);
    expect(interrupted.exit).toBe(1);
    const error = run(`console.log('private'); console.error('private');
      console.error('J-01/review'); console.error('J-01/review/site/runner-2'); process.exitCode = 1;`, true);
    expect(error.exit).toBe(1);
    expect(error.err).toEqual(['DESKTOP/failed-at/J-01/review', 'DESKTOP/site/J-01/runner-2']);
    expect(error.out).not.toContain('private');
    const recovered = run("await Promise.resolve(); console.log('private');", true);
    expect(recovered.exit).toBe(0);
    expect(recovered.out).toMatch(/^DESKTOP\/start\/J-01\r?\nDESKTOP\/pass\/J-01\/\d+s\r?\nDESKTOP\/complete$/u);
  } finally { rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }); }
}, 30_000);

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
