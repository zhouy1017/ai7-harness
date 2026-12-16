import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// `tools/*.mjs` is CI infrastructure outside the typed program (`allowJs: false`), so it is loaded
// through a runtime specifier the compiler does not resolve and typed at this boundary.
type QueueRecord = {
  number: number;
  title: string;
  isDraft: boolean;
  mergeable: string;
  baseRefName: string;
  headRefOid: string;
  headRefName?: string;
  files?: readonly { path: string; text?: string }[];
};
type Candidate = { number: number; title: string; head: string; merge: boolean; reserved: unknown };
type CandidateSet = {
  count: number;
  candidates: readonly Candidate[];
  mergeable: number;
  unmergeable: readonly { number: number; reason: string }[];
};
type GateResult = {
  journeys: readonly { journey: string; phase: string }[];
  failed: readonly { journey: string; phase: string }[];
  disclosures: readonly { journey: string; name: string }[];
  complete: boolean;
  unclassified: number;
};

const queue = (await import(new URL('../../tools/nightly-queue.mjs', import.meta.url).href)) as {
  selectCandidates: (records: readonly QueueRecord[]) => readonly Candidate[];
  assembleCandidateSet: (records: readonly QueueRecord[]) => CandidateSet;
  pendingMergeability: (records: readonly QueueRecord[]) => readonly number[];
  listUntilAnswered: (
    list: () => readonly QueueRecord[],
    waitFor: (pending: readonly number[]) => void,
    attempts?: number,
  ) => { listed: readonly QueueRecord[]; pending: readonly number[]; asked: number };
  toMatrix: (set: CandidateSet) => { include: ReadonlyArray<{ number: number; merge: boolean }> };
  ownerReservation: (files: readonly { path: string; text?: string }[]) => { kind: string; path: string } | null;
  adrStatus: (text: string) => string | null;
  parseGateLog: (text: string) => GateResult;
  formatResultComment: (options: {
    platform: string;
    runUrl: string;
    attempt: number;
    result: GateResult | null;
  }) => string[];
  formatCandidateComment: (options: {
    reason: string;
    dev: string;
    devTip: string;
    reservedPath: string;
  }) => string[];
  coAuthorTrailers: (message: string) => string[];
  squashMessage: (title: string, body: string, trailers: readonly string[]) => string;
  mergeBody: (body: string, trailers: readonly string[]) => string;
  commitIdentity: (authorLine: string) => Record<string, string>;
  squashOutcome: (result: { status: number; stdout: string; stderr: string }) => 'merged' | 'conflict' | 'failed';
  candidateRef: (pr: number, runId: string) => string;
  linkedIssues: (references: unknown, repo: string) => number[];
  closingComment: (options: { pr: number; dev: string; commit: string }) => string;
  main: (argv: string[]) => number;
};

const record = (overrides: Partial<QueueRecord> = {}): QueueRecord => ({
  number: 100,
  title: 'a pull request',
  isDraft: false,
  mergeable: 'MERGEABLE',
  baseRefName: 'dev',
  headRefOid: 'a'.repeat(40),
  headRefName: 'codex/integration-100',
  files: [],
  ...overrides,
});

describe('the merge helper cannot silently bypass its release inputs', () => {
  it('keeps the stable CLI exit status and error handling when invoked outside the checkout', () => {
    const entry = fileURLToPath(new URL('../../tools/nightly-queue.mjs', import.meta.url));
    const accepted = spawnSync(process.execPath, [entry, 'cleanup', '--ref', 'refs/heads/nightly/candidate-1011-local-1', '--dry-run'],
      { cwd: tmpdir(), encoding: 'utf8', windowsHide: true });
    expect(accepted.status).toBe(0);
    expect(accepted.stdout).toContain('[dry-run] git push --delete origin refs/heads/nightly/candidate-1011-local-1');
    const refused = spawnSync(process.execPath, [entry, 'cleanup', '--ref', 'refs/heads/main', '--dry-run'],
      { cwd: tmpdir(), encoding: 'utf8', windowsHide: true });
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('NIGHTLY_QUEUE/cleanup-ref-outside-candidate-scope');
  });

  it('resolves subprocesses from the checkout root after moving the implementation', () => {
    const entry = new URL('../../tools/nightly-queue.mjs', import.meta.url).href;
    const root = resolve(fileURLToPath(new URL('../../', import.meta.url)));
    // Intercept the subprocess in an isolated Node process: this exercises ROOT and imports without GitHub access.
    const script = `
      import assert from 'node:assert/strict';
      import childProcess from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      let calls = 0;
      childProcess.spawnSync = (command, args, options) => {
        assert.equal(command, 'gh');
        assert.deepEqual(args.slice(0, 2), ['pr', 'list']);
        assert.equal(options.cwd, ${JSON.stringify(root)});
        calls += 1;
        return { status: 0, stdout: '[]', stderr: '' };
      };
      syncBuiltinESMExports();
      const queue = await import(${JSON.stringify(entry)});
      assert.equal(calls, 0);
      assert.equal(queue.main(['list']), 0);
      assert.equal(calls, 1);
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script],
      { cwd: tmpdir(), encoding: 'utf8', windowsHide: true });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });

  it('names a child process that broke off without repeating what it had printed', () => {
    const entry = new URL('../../tools/nightly-queue.mjs', import.meta.url).href;
    const script = `
      import assert from 'node:assert/strict';
      import childProcess from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      childProcess.spawnSync = () => ({ status: null, stdout: 'a pull request title and body', stderr: '', error: new Error('spawnSync gh ENOBUFS') });
      syncBuiltinESMExports();
      const queue = await import(${JSON.stringify(entry)});
      assert.throws(() => queue.main(['gate-diagnose', '--pr', '12']), (error) => /ENOBUFS/.test(error.message) && !/title and body/.test(error.message));
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], { cwd: tmpdir(), encoding: 'utf8', windowsHide: true });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });

  it('requires exact tested candidate and actual Gate occurrence before remote work', () => {
    expect(() => queue.main(['merge', '--pr', '806', '--head', 'a'.repeat(40), '--expected-dev-tip', 'b'.repeat(40), '--dry-run'])).toThrow('merge needs --candidate');
  });
  it('restricts cleanup to the temporary candidate namespace', () => {
    expect(() => queue.main(['cleanup', '--ref', 'refs/heads/main', '--dry-run'])).toThrow('cleanup-ref-outside-candidate-scope');
  });
});

describe('trusted PR Gate trial status publication without role comments', () => {
  // The two trusted commands of e2e.yml, end to end over fake `gh` and `git` processes. The decisions'
  // own cases are in pr-gate-control.test.ts.
  it.each([
    { result: 'success', passed: true },
    { result: 'success', passed: true, prose: true },
    { result: 'failure', passed: false },
    { result: 'cancelled', passed: false },
    // Even documentation has required steps. Skipping the entire job supplies no evidence.
    { result: 'skipped', passed: false },
    { result: 'success', passed: false, staleAttempt: true },
    { result: 'success', passed: false, noSmoke: true },
    { result: 'success', passed: false, moved: true },
    { result: 'success', passed: false, event: 'pull_request' },
    { result: 'success', passed: false, checkout: 'e'.repeat(40) },
    { result: 'success', passed: false, superseded: true },
  ])('publishes the actual candidate outcome: %j', (sample) => {
    const entry = new URL('../../tools/nightly-queue.mjs', import.meta.url).href;
    const script = `
      import assert from 'node:assert/strict';
      import childProcess from 'node:child_process';
      import { createHash } from 'node:crypto';
      import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      import { join } from 'node:path';
      const sample = ${JSON.stringify(sample)};
      const head = 'a'.repeat(40), base = 'b'.repeat(40), control = 'd'.repeat(40);
      const scope = sample.prose ? 'documentation' : 'product';
      const identity = createHash('sha256').update(JSON.stringify({ policy: 'wave1-pr-v3', scope,
        checks: sample.prose ? null : ['static', 'wave1-contracts-v2', 'build', 'pr-smoke@1024x720'],
        pr: 1280, head, target: 'beta/owner-selected', base, mergeBase: base })).digest('hex');
      const { inAttemptOrder } = await import(${JSON.stringify(new URL('../support/gate-occurrence.ts', import.meta.url).href)});
      Object.assign(process.env, { GITHUB_EVENT_NAME: sample.event ?? 'workflow_run', GITHUB_RUN_ID: '300', GITHUB_RUN_ATTEMPT: '1',
        GITHUB_REPOSITORY: 'owner/repo', GITHUB_WORKFLOW_REF: 'owner/repo/.github/workflows/e2e.yml@refs/heads/dev',
        GATE_CONTROL_SHA: control, ROUTE_DECISION: 'run' });
      const trusted = (last) => ['Check out trusted control source', 'Select exact Node', last];
      let jobId = 3000;
      const job = (name, conclusion, steps) => ({ id: jobId += 1, run_id: 300, run_attempt: 1, head_sha: control, name, status: 'completed', conclusion,
        steps: ['Set up job', ...steps, 'Complete job'].map((step) => ({ name: step, status: 'completed', conclusion: 'success' })) });
      const jobs = [job('Route E2E', 'success', trusted('Bind the woken head to its one open pull request')),
        job('PR (Windows Server 2025 x64 CI) ' + identity, sample.result, ['Check out exact source', 'Check out the reviewed control', 'Select exact Node',
          'Require the selected immutable checkout', 'Check documentation links', 'Check the complete difference for conflict and whitespace errors',
          'Activate repository-pinned pnpm', 'Restore the control dependencies', 'Run the fixed counterexamples and affected fast contracts',
          'Check supported host and closed inputs', 'Restore exact declared inputs', 'Check types, scripts and versions',
          'Build the production-shaped subject', ...(sample.noSmoke ? [] : ['Run the one short desktop smoke'])]),
        { ...job('Publish automatic PR Gate result', null, []), status: 'in_progress' }];
      if (sample.staleAttempt) jobs[1].run_attempt = 2;
      if (sample.prose) jobs[1].steps.slice(7, -1).forEach((step) => { step.conclusion = 'skipped'; });
      const timed = inAttemptOrder({}, jobs);
      const statuses = [];
      childProcess.spawnSync = (command, args) => {
        const call = command + ' ' + args.join(' ');
        let stdout = '';
        // The complete difference is read as bytes by tools/l1-diff.mjs.
        if (args[0] === '--no-optional-locks') {
          assert.deepEqual(args.slice(0, 3), ['--no-optional-locks', '--no-replace-objects', '-C']);
          const params = args.slice(4);
          const read = params[1] === '--show-prefix' ? '' : params[0] === 'merge-base' ? base : params[0] === 'diff' ? null : params.at(-1).slice(0, 40);
          return { status: 0, stdout: Buffer.from(read === null ? ':100644 100644 ' + head + ' ' + base + ' M\\0' + (sample.prose ? 'docs/adr/0001-x.md' : 'src/main/x.ts') + '\\0' : read + '\\n') };
        }
        if (args.includes('POST')) statuses.push(...args.filter((arg) => /^(state|context)=/.test(arg)));
        else if (call.includes('repos/owner/repo/pulls?state=open')) stdout = JSON.stringify({ number: 1280, draft: false,
          head: { sha: head, repo: { full_name: 'owner/repo' } },
          base: { ref: 'beta/owner-selected', sha: base, repo: { full_name: 'owner/repo' } } }) + '\\n';
        else if (call.endsWith('repos/owner/repo/git/ref/heads/dev')) stdout = JSON.stringify({ object: { sha: sample.superseded ? 'e'.repeat(40) : control } });
        else if (call.endsWith('repos/owner/repo/git/ref/heads/beta/owner-selected')) stdout = JSON.stringify({ object: { sha: sample.moved ? 'c'.repeat(40) : base } });
        else if (call.includes('actions/workflows/e2e.yml/runs?event=workflow_run')) stdout = '';
        else if (call.includes('actions/runs/300/attempts/1/jobs')) stdout = JSON.stringify([{ jobs: timed.jobs }]);
        else if (call.endsWith('repos/owner/repo/actions/runs/300')) stdout = JSON.stringify({ ...timed.run, id: 300, run_attempt: 1, status: 'in_progress',
          conclusion: null, path: '.github/workflows/e2e.yml', event: 'workflow_run', head_branch: 'dev', head_sha: control,
          repository: { full_name: 'owner/repo' }, head_repository: { full_name: 'owner/repo' }, display_title: 'E2E Functional Gate · ' + head });
        else if (call === 'git rev-parse HEAD') stdout = sample.checkout ?? control;
        else if (call === 'git rev-parse --verify HEAD^{tree}') stdout = 'e'.repeat(40);
        else if (call === 'git rev-parse --verify ' + head + '^{tree}') stdout = 'f'.repeat(40);
        else if (!call.startsWith('git fetch')) throw new Error('Unexpected command: ' + call);
        return { status: 0, stdout, stderr: '' };
      };
      syncBuiltinESMExports();
      const queue = await import(${JSON.stringify(entry)});
      const command = (name, ...more) => queue.main([name, '--repo', 'owner/repo', '--head', head, ...more]);
      // The job name binds the checks selected by the route to the exact PR.
      const routeOutput = () => {
        const folder = mkdtempSync(join(${JSON.stringify(tmpdir())}, 'ai7-pr-route-'));
        try {
          assert.equal(command('pr-route', '--output', join(folder, 'output')), 0);
          return readFileSync(join(folder, 'output'), 'utf8');
        } finally { rmSync(folder, { recursive: true, force: true }); }
      };
      const refusedControl = sample.event ?? sample.checkout ?? sample.superseded;
      if (refusedControl) assert.throws(() => command('pr-route'), /pr-gate-(needs-default-branch-workflow-run|control-mismatch|control-superseded)/);
      else assert.equal(routeOutput(), sample.moved ? 'decision=refuse\\n' : 'decision=run\\npr=1280\\nhead=' + head +
        '\\nheadTree=' + 'f'.repeat(40) + '\\ncontrolTree=' + 'e'.repeat(40) + '\\nbase=' + base + '\\nscope=' + scope + '\\nidentity=' + identity + '\\n');
      assert.deepEqual(statuses, []);
      if (sample.passed) assert.equal(command('pr-status'), 0);
      else assert.throws(() => command('pr-status'), refusedControl ? /pr-gate-(needs|control)/ : /pr-gate-tests-failed-or-candidate-refused/);
      // Before the cutover the required context is never written here, and unproven control writes nothing.
      assert.deepEqual(statuses, refusedControl ? [] :
        [sample.passed ? 'state=success' : 'state=failure', 'context=E2E PR Gate trial (not required)']);
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script],
      { cwd: tmpdir(), encoding: 'utf8', windowsHide: true });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    // The route's log keeps the readable original of the digest, for a candidate it bound and no other.
    const bound = sample.moved !== true && sample.event === undefined && sample.checkout === undefined && sample.superseded === undefined;
    expect(result.stdout.includes('PR_GATE/record/{"policy":"wave1-pr-v3",')).toBe(bound);
  });
});

describe('reviewed manual full Gate status publication', () => {
  it.each(['success', 'head-moved', 'base-moved', 'move-after-publish', 'fork', 'main-base', 'main-head',
    'failure', 'cancelled', 'skipped', 'wrong-job', 'wrong-run', 'wrong-control', 'wrong-attempt', 'no-build',
    'invalid-dispatch', 'invalid-control', 'mixed-attempt', 'no-smoke', 'control-moved'])('handles %s from actual same-run evidence', (scenario) => {
    const entry = new URL('../../tools/nightly-queue.mjs', import.meta.url).href;
    const script = `
      import assert from 'node:assert/strict';import childProcess from 'node:child_process';import{syncBuiltinESMExports}from'node:module';
      const scenario=${JSON.stringify(scenario)},head='a'.repeat(40),base='b'.repeat(40),control='d'.repeat(40),statuses=[];let views=0;
      Object.assign(process.env,{GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_RUN_ID:'200',GITHUB_RUN_ATTEMPT:'1',GITHUB_REPOSITORY:'owner/repo',
        GITHUB_REF:'refs/heads/dev',GITHUB_WORKFLOW_REF:scenario==='invalid-dispatch'?'other':'owner/repo/.github/workflows/e2e-nightly.yml@refs/heads/dev',
        GITHUB_WORKFLOW_SHA:control,FULL_GATE_CONTROL_SHA:scenario==='invalid-control'?control.slice(0,12):control,REVIEW_CONTROL:''});
      const fullName='J-01 + J-02 + J-08 + J-12 + J-15 + J-03 + J-04 + J-05 + J-06 + J-07 + J-09 + J-10 + J-11 + J-16 + J-13 (Windows Server 2025 x64 CI)';
      const steps=(...names)=>['Set up job',...names,'Complete job'].map(name=>({name,status:'completed',conclusion:'success'}));
      const controlSteps=['Check out dispatched control source','Select exact Node'];
      const { inAttemptOrder } = await import(${JSON.stringify(new URL('../support/gate-occurrence.ts', import.meta.url).href)});
      const fullSteps=['Check out exact source','Check out the reviewed control','Select exact Node','Require the selected immutable checkout',
        'Activate repository-pinned pnpm','Restore the control dependencies','Run the fixed counterexamples and affected fast contracts',
        'Check supported host and closed inputs','Restore optional verified Electron download cache','Restore exact declared inputs','Check types, scripts and versions',
        ...(scenario==='no-build'?[]:['Build the production-shaped subject']),...(scenario==='no-smoke'?[]:['Run the one short desktop smoke']),'Run every admitted Journey'];
      childProcess.spawnSync=(command,args)=>{let stdout='';
        if(command==='gh'&&args[0]==='pr'){views++;stdout=JSON.stringify({number:1290,state:'OPEN',isDraft:false,
          baseRefName:scenario==='main-base'?'main':'beta/owner-selected',headRefName:scenario==='main-head'?'main':'wave/1290',
          headRefOid:scenario==='head-moved'||scenario==='move-after-publish'&&views>1?'c'.repeat(40):head,
          baseRefOid:scenario==='base-moved'?'c'.repeat(40):base,headRepository:{nameWithOwner:scenario==='fork'?'other/repo':'owner/repo'}});
        }else if(command==='gh'&&args.includes('POST')){
          assert.ok(args.includes('repos/owner/repo/statuses/'+head)&&args.includes('context=E2E Functional Gate'));
          statuses.push(args.find(a=>a.startsWith('state=')));
        }else if(command==='gh'&&args.includes('repos/owner/repo/git/ref/heads/dev')){
          stdout=JSON.stringify({object:{sha:scenario==='control-moved'?'e'.repeat(40):control}});
        }else if(command==='gh'&&args.includes('--paginate')){stdout=JSON.stringify([{jobs:inAttemptOrder({},[
          {name:'Resolve exact Full Gate pull request',status:'completed',conclusion:'success',steps:steps(...controlSteps,'Bind the current same-repository head and base')},
          {name:scenario==='wrong-job'?'Unrelated job':fullName,status:'completed',conclusion:['failure','cancelled','skipped'].includes(scenario)?scenario:'success',steps:steps(...fullSteps)},
          {name:'Confirm final dev '+head,status:'completed',conclusion:'skipped'},
          {name:'Publish E2E Functional Gate result',status:'in_progress',conclusion:null}].map((job,index)=>({...job,id:2001+index,run_id:200,
            run_attempt:scenario==='mixed-attempt'&&index===1?2:1,head_sha:control}))).jobs}]);
        }else if(command==='gh'&&args[0]==='api'){stdout=JSON.stringify({...inAttemptOrder({},[]).run,id:scenario==='wrong-run'?201:200,run_attempt:scenario==='wrong-attempt'?2:1,
          repository:{full_name:'owner/repo'},head_repository:{full_name:'owner/repo'},head_branch:'dev',head_sha:scenario==='wrong-control'?'e'.repeat(40):control,
          path:'.github/workflows/e2e-nightly.yml',event:'workflow_dispatch',status:'in_progress',conclusion:null,
          display_title:'E2E Nightly Full Gate · '+head+' · PR 1290 · '+base});
        }else if(command==='git'&&args[0]==='fetch'){
        }else if(command==='git'&&args[0]==='rev-parse'){stdout=args[1]==='HEAD'?control:args[1].endsWith('beta/owner-selected')?base:head;
        }else if(command==='git'&&args[0]==='merge-base'){
        }else throw Error('Unexpected command');return{status:0,stdout,stderr:''};};
      syncBuiltinESMExports();const queue=await import(${JSON.stringify(entry)});
      const publish=()=>queue.main(['full-gate-status','--pr','1290','--repo','owner/repo','--head',head,'--expected-dev-tip',base]);
      const passed=['success','main-head'].includes(scenario),unauthorized=['invalid-dispatch','invalid-control'].includes(scenario);
      if(passed)assert.equal(publish(),0);
      else if(unauthorized)assert.throws(publish,/full-gate-needs-dispatched-workflow-control/);
      else if(scenario==='wrong-control')assert.throws(publish,/full-gate-control-mismatch/);
      else assert.throws(publish,/full-gate-tests-failed-or-candidate-moved/);
      // An invalid dispatch cannot write. Once authorized, an occurrence mismatch invalidates any prior success.
      assert.deepEqual(statuses,passed?['state=success']:unauthorized?[]:
        scenario==='move-after-publish'?['state=success','state=failure']:['state=failure']);
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], { cwd: tmpdir(), encoding: 'utf8', windowsHide: true });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });
});

describe('manual integration and the queue verify the finished exact-PR Gate under a named control commit', () => {
  it.each([
    { name: 'the reviewed control', control: 'd'.repeat(40), verified: true },
    { name: 'no control', verified: false, error: 'wrong-control' },
    { name: 'another control', control: 'e'.repeat(40), verified: false, error: 'wrong-control' },
    { name: 'a run without its publisher', control: 'd'.repeat(40), jobs: 2, verified: false, error: 'missing-current-pr-gate' },
    { name: 'the automatic trial', control: 'd'.repeat(40), path: '.github/workflows/e2e.yml', verified: false, error: 'missing-current-pr-gate' },
    { name: 'another publisher app', control: 'd'.repeat(40), app: 999, verified: false, error: 'missing-current-pr-gate' },
    { name: 'a newer attempt', control: 'd'.repeat(40), rerun: true, verified: false, error: 'missing-current-pr-gate' },
  ])('for $name', (sample) => {
    const entry = new URL('../../tools/nightly-queue.mjs', import.meta.url).href;
    const manifest = new URL('../../tools/ci/release-authority.mjs', import.meta.url).href;
    const script = `
      import assert from 'node:assert/strict';
      import childProcess from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      const { FULL_GATE_MANIFEST, candidateManifest, FINAL_CONFIRM_STEPS, FINAL_WINDOWS, QUEUE_PATH } = await import(${JSON.stringify(manifest)});
      const repo = 'zhouy1017/ai7-harness', repository = { full_name: repo }, target = 'codex/integration-x';
      const sample = ${JSON.stringify(sample)};
      const head = 'a'.repeat(40), base = 'b'.repeat(40), prepared = 'c'.repeat(40), control = 'd'.repeat(40), tree = 'f'.repeat(40);
      delete process.env.GITHUB_ACTIONS; delete process.env.GITHUB_RUN_ID;
      const { inAttemptOrder } = await import(${JSON.stringify(new URL('../support/gate-occurrence.ts', import.meta.url).href)});
      const occurrence = (run, manifest) => inAttemptOrder(run, manifest.map(({ name, steps, order }, index) => ({
        id: run.id * 10 + index + 1, name, run_id: run.id, run_attempt: run.run_attempt, head_sha: run.head_sha, status: 'completed', conclusion: 'success',
        steps: (order ?? steps).map(name => ({ name, status: 'completed', conclusion: steps.includes(name) ? 'success' : 'skipped' })) })));
      const { run: timedRun, jobs } = occurrence({ id: 200, run_attempt: 1, head_sha: control }, FULL_GATE_MANIFEST);
      jobs[2].check_run_url = 'https://api.github.com/repos/' + repo + '/check-runs/456';
      const batches = new Map();
      let checked = false;
      childProcess.spawnSync = (command, args) => {
        const call = command + ' ' + args.join(' ');
        let stdout = '';
        if (args[0] === '--no-optional-locks') {
          const params = args.slice(4);
          const read = params[1] === '--show-prefix' ? '' : params[0] === 'merge-base' ? base : params[0] === 'diff' ? null : params.at(-1).slice(0, 40);
          return { status: 0, stdout: Buffer.from(read === null ? ':100644 100644 ' + head + ' ' + base + ' M\\0src/main/x.ts\\0' : read + '\\n') };
        }
        if (call.startsWith('gh pr view')) stdout = JSON.stringify({ number: 12, state: 'OPEN', isDraft: false, title: 't', body: '',
          baseRefName: target, baseRefOid: base, headRefName: 'slice', headRefOid: head, headRepository: { nameWithOwner: repo } });
        else if (call.includes('repos/' + repo + '/pulls?state=open')) stdout = JSON.stringify({ number: 12, draft: false,
          head: { sha: head, repo: repository }, base: { ref: target, sha: base, repo: repository } });
        else if (call.includes('actions/workflows/e2e-nightly-queue.yml/runs?')) stdout = JSON.stringify({ id: 300, run_number: 20 });
        else if (call.endsWith('git/ref/heads/nightly/candidate-12-301')) stdout = JSON.stringify({ object: { sha: prepared } });
        else if (batches.has(args.at(-1))) stdout = JSON.stringify(batches.get(args.at(-1)));
        else if (call.endsWith('git/ref/heads/dev')) stdout = JSON.stringify({ object: { sha: control } });
        else if (call.endsWith('git/ref/heads/codex/integration-x')) stdout = JSON.stringify({ object: { sha: base } });
        else if (call.includes('commits/' + head + '/statuses?')) stdout = JSON.stringify([[{ id: 123, state: 'success', context: 'E2E Functional Gate',
          creator: { login: 'github-actions[bot]', type: 'Bot' }, target_url: 'https://github.com/' + repo + '/actions/runs/200', created_at: jobs[2].started_at }]]);
        else if (call.endsWith('check-runs/456')) {
          checked = true;
          stdout = JSON.stringify({ app: { id: sample.app ?? 15368 }, id: 456, name: jobs[2].name, status: 'completed', conclusion: 'success', head_sha: control });
        } else if (call.includes('actions/runs/200/attempts/1/jobs')) stdout = JSON.stringify([{ jobs: jobs.slice(0, sample.jobs ?? 3) }]);
        else if (call.endsWith('actions/runs/200')) stdout = JSON.stringify({ ...timedRun, id: 200, run_attempt: sample.rerun && checked ? 2 : 1, status: 'completed', conclusion: 'success',
          path: sample.path ?? '.github/workflows/e2e-nightly.yml', event: 'workflow_dispatch', head_branch: 'dev', head_sha: control,
          repository, head_repository: repository, display_title: 'E2E Nightly Full Gate · ' + head + ' · PR 12 · ' + base });
        else if (call === 'git rev-parse HEAD') stdout = control;
        else if (call.startsWith('git rev-parse')) stdout = call.endsWith('origin/codex/integration-x') || call.includes('files-base') ? base
          : call.includes('/tested-') ? prepared : head;
        else if (call.includes('--format=%P')) stdout = base;
        else if (call.includes('--format=%T') || call.startsWith('git merge-tree')) stdout = tree;
        else if (call.includes('--format=%B')) stdout = 'subject';
        else if (!/^git (?:fetch|diff|merge-base)/.test(call)) throw new Error('Unexpected command: ' + call);
        return { status: 0, stdout, stderr: '' };
      };
      syncBuiltinESMExports();
      const queue = await import(${JSON.stringify(entry)});
      const args = ['--pr', '12', '--repo', repo, '--head', head, '--expected-dev-tip', base,
        ...(sample.control === undefined ? [] : ['--control-sha', sample.control])];
      // A finished PR occurrence alone never authorizes the queue to merge a prepared tree.
      assert.throws(() => queue.main(['merge', ...args, '--candidate', prepared, '--gate-run', '200', '--dry-run']),
        { message: 'candidate-control-mismatch' });
      const verify = () => queue.main(['gate-verify', ...args]);
      if (sample.verified) { assert.equal(verify(), 0); assert.equal(checked, true); }
      else assert.throws(verify, { message: sample.error });

      // The automatic merge also needs its own combination and the preceding final dev check.
      const { planCandidate } = await import(new URL('./candidate-plan.mjs', ${JSON.stringify(manifest)}));
      const { FINAL_DEV_JOBS } = await import(new URL('../release.mjs', ${JSON.stringify(manifest)}));
      const plan = planCandidate({ cwd: process.cwd(), base, commit: prepared });
      const batch = { workflow_id: 9, run_attempt: 1, path: QUEUE_PATH, event: 'schedule', head_branch: 'dev',
        repository, head_repository: repository, head_sha: control };
      const previous = occurrence({ ...batch, id: 300, run_number: 20, status: 'completed', conclusion: 'success' },
        [FINAL_DEV_JOBS[0], { ...FINAL_DEV_JOBS[1], ...FINAL_WINDOWS }, { name: 'Full Gate over the final dev / Confirm final dev ' + control, steps: FINAL_CONFIRM_STEPS }]);
      const current = occurrence({ ...batch, id: 301, run_number: 21, status: 'in_progress', conclusion: null },
        candidateManifest({ ...plan, pr: 12, head, target, controlSha: control }));
      for (const { run, jobs } of [previous, current]) {
        const path = 'repos/' + repo + '/actions/runs/' + run.id;
        batches.set(path, run);
        batches.set(path + '/attempts/1/jobs?per_page=100', [{ jobs }]);
      }
      Object.assign(process.env, { GITHUB_ACTIONS: 'true', GITHUB_RUN_ID: '301', GITHUB_RUN_ATTEMPT: '1' });
      const merge = () => queue.main(['merge', ...args, '--candidate', prepared, '--gate-run', '301', '--dry-run']);
      checked = false;
      if (sample.verified) {
        current.jobs[1].run_attempt = 2;
        assert.throws(merge, { message: 'missing-successful-exact-candidate-gate' });
        current.jobs[1].run_attempt = 1;
        previous.jobs[2].conclusion = 'failure';
        assert.throws(merge, { message: 'final-dev-frozen' });
        previous.jobs[2].conclusion = 'success';
        assert.equal(merge(), 0);
        assert.equal(checked, true);
      } else assert.throws(merge, { message: sample.control === control ? 'missing-current-pr-gate' : 'candidate-control-mismatch' });
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], { cwd: tmpdir(), encoding: 'utf8', windowsHide: true });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });
});

// PR #449 as the live repository reports it: an ADR whose own status line reads `proposed`.
const PROPOSED_ADR = {
  path: 'docs/adr/0080-assign-a-provider-route-and-model-to-every-task-that-transmits.md',
  text: '---\nstatus: proposed\ndate: 2026-09-11\ndeciders: Owner\n---\n\n# 0080 · Assign a provider route and model\n',
};
const ACCEPTED_ADR = {
  path: 'docs/adr/0079-record-the-owner-s-decisions-of-2026-09-10.md',
  text: '---\nstatus: accepted\ndate: 2026-09-10\n---\n\n# 0079 · Record the Owner decisions\n',
};

// GitHub computes `mergeable` lazily and a listing is what asks, so the first answer of a night is
// `UNKNOWN`; the listing asks again while any candidate is still unanswered (Issue #507).
describe('waiting for GitHub to state mergeability', () => {
  it('waits for an open, non-draft pull request against dev whose answer has not come', () => {
    expect(queue.pendingMergeability([record({ number: 42, mergeable: 'UNKNOWN' })])).toEqual([42]);
  });

  it('waits for none of a draft, a pull request aimed elsewhere, or one already answered', () => {
    expect(
      queue.pendingMergeability([
        record({ number: 1, mergeable: 'UNKNOWN', isDraft: true }),
        record({ number: 2, mergeable: 'UNKNOWN', baseRefName: 'main' }),
        record({ number: 3, mergeable: 'MERGEABLE' }),
        record({ number: 4, mergeable: 'CONFLICTING' }),
      ]),
    ).toEqual([]);
  });

  it('names every unanswered pull request, ascending, so the wait says what it waits for', () => {
    expect(
      queue.pendingMergeability([
        record({ number: 9, mergeable: 'UNKNOWN' }),
        record({ number: 4, mergeable: 'MERGEABLE' }),
        record({ number: 7, mergeable: 'UNKNOWN' }),
      ]),
    ).toEqual([7, 9]);
  });

  it('asks again until the answer comes, and waits only for what is unanswered', () => {
    const answers = [
      [record({ number: 7, mergeable: 'UNKNOWN' }), record({ number: 9, mergeable: 'UNKNOWN' })],
      [record({ number: 7, mergeable: 'MERGEABLE' }), record({ number: 9, mergeable: 'UNKNOWN' })],
      [record({ number: 7, mergeable: 'MERGEABLE' }), record({ number: 9, mergeable: 'MERGEABLE' })],
    ];
    const waited: readonly number[][] = [];
    const outcome = queue.listUntilAnswered(
      () => answers.shift() ?? [],
      (pending) => { (waited as number[][]).push([...pending]); },
    );
    expect(outcome.asked).toBe(3);
    expect(waited).toEqual([[7, 9], [9]]);
    expect(outcome.pending).toEqual([]);
    expect(queue.assembleCandidateSet(outcome.listed).count).toBe(2);
  });

  it('asks once when the first answer is already there', () => {
    let listings = 0;
    const outcome = queue.listUntilAnswered(
      () => { listings += 1; return [record({ number: 3 })]; },
      () => { throw new Error('nothing was unanswered, so nothing may be waited for'); },
    );
    expect([listings, outcome.asked]).toEqual([1, 1]);
  });

  it('stops asking after the bounded attempts and hands the night what it has', () => {
    let listings = 0;
    const outcome = queue.listUntilAnswered(
      () => { listings += 1; return [record({ number: 3 }), record({ number: 8, mergeable: 'UNKNOWN' })]; },
      () => undefined,
      4,
    );
    expect([listings, outcome.asked]).toEqual([4, 4]);
    expect(outcome.pending).toEqual([8]);
    const set = queue.assembleCandidateSet(outcome.listed);
    expect(set.count).toBe(1);
    expect(set.unmergeable).toEqual([{ number: 8, reason: 'unknown' }]);
  });

  it('leaves a pull request still unanswered to the next night, as it did before', () => {
    const set = queue.assembleCandidateSet([record({ number: 7, mergeable: 'UNKNOWN' })]);
    expect(set.count).toBe(0);
    expect(set.unmergeable).toEqual([{ number: 7, reason: 'unknown' }]);
  });
});

describe('the nightly merge queue filter', () => {
  it('accepts ordinary and custom branch names without role receipts', () => {
    expect(queue.selectCandidates([record()])[0]?.merge).toBe(true);
    expect(queue.selectCandidates([record({ headRefName: 'feature/argon', baseRefName: 'beta/custom' })])[0]?.merge).toBe(true);
  });

  it('includes slice targets and serializes them with final integrations', () => {
    const set = queue.assembleCandidateSet([record({ number: 9 }), record({ number: 7, baseRefName: 'codex/integration-editor' })]);
    expect(queue.toMatrix(set).include.map((entry) => entry.number)).toEqual([7, 9]);
  });
  it('lists an open, mergeable, non-draft pull request against dev', () => {
    expect(queue.selectCandidates([record()])).toEqual([
      { number: 100, title: 'a pull request', head: 'a'.repeat(40), merge: true, reserved: null },
    ]);
  });

  it('excludes a draft pull request', () => {
    expect(queue.selectCandidates([record({ isDraft: true })])).toEqual([]);
  });

  it('excludes a conflicting pull request and says why in the set', () => {
    const set = queue.assembleCandidateSet([record({ mergeable: 'CONFLICTING' })]);
    expect(set.candidates).toEqual([]);
    expect(set.count).toBe(0);
    expect(set.unmergeable).toEqual([{ number: 100, reason: 'conflicting' }]);
  });

  it('excludes a pull request whose base is not dev, and one GitHub has not yet computed', () => {
    expect(queue.selectCandidates([record({ baseRefName: 'main' })])).toEqual([]);
    expect(queue.assembleCandidateSet([record({ mergeable: 'UNKNOWN' })]).unmergeable).toEqual([
      { number: 100, reason: 'unknown' },
    ]);
  });

  it('orders candidates ascending by number whatever order it reads them in', () => {
    const set = queue.assembleCandidateSet([
      record({ number: 42 }),
      record({ number: 7 }),
      record({ number: 19 }),
    ]);
    expect(set.candidates.map((entry) => entry.number)).toEqual([7, 19, 42]);
    expect(queue.toMatrix(set).include.map((entry) => entry.number)).toEqual([7, 19, 42]);
  });

  it('marks a pull request changing a proposed ADR testable but not mergeable by the queue', () => {
    const set = queue.assembleCandidateSet([record({ number: 449, files: [PROPOSED_ADR] })]);
    expect(set.count).toBe(1);
    expect(set.mergeable).toBe(0);
    expect(set.candidates[0]?.merge).toBe(false);
    expect(set.candidates[0]?.reserved).toEqual({ kind: 'adr', path: PROPOSED_ADR.path });
  });

  it('marks a pull request changing a canonical policy document the same way', () => {
    const set = queue.assembleCandidateSet([
      record({ number: 440, files: [{ path: 'docs/policies/provider-processing-policy.v6.json' }] }),
    ]);
    expect(set.candidates[0]?.merge).toBe(false);
    expect(set.candidates[0]?.reserved).toEqual({
      kind: 'policy',
      path: 'docs/policies/provider-processing-policy.v6.json',
    });
  });

  it('merges a pull request whose ADR is already accepted', () => {
    const set = queue.assembleCandidateSet([record({ number: 79, files: [ACCEPTED_ADR] })]);
    expect(set.candidates[0]?.merge).toBe(true);
    expect(set.candidates[0]?.reserved).toBeNull();
  });

  it('reads the inline status heading the landed ADRs use', () => {
    expect(queue.adrStatus('# ADR 0081: Run the nightly\n\nStatus: **accepted** — the Owner decision\n')).toBe(
      'accepted',
    );
    expect(queue.adrStatus('# ADR 0081: Run the nightly\n\nStatus: **proposed**\n')).toBe('proposed');
  });

  it('reserves a policy path even where no ADR text is readable', () => {
    expect(queue.ownerReservation([{ path: 'docs/adr/0079-x.md' }])).toBeNull();
    expect(queue.ownerReservation([{ path: 'docs/policies/active-policy-set.v6.json' }])).toEqual({
      kind: 'policy',
      path: 'docs/policies/active-policy-set.v6.json',
    });
  });

  it('returns an empty set when nothing is open', () => {
    const set = queue.assembleCandidateSet([]);
    expect(set).toEqual({ count: 0, candidates: [], mergeable: 0, unmergeable: [] });
    expect(queue.toMatrix(set)).toEqual({ include: [] });
  });
});

describe('the queue reads the marker lines as printed', () => {
  // What a Windows occurrence actually prints: the Journey names its own skip on stdout, and
  // `run-all.mjs` repeats it beside the result. One skip is disclosed twice and named once.
  const PASSING = [
    'LOCAL_COMPLETION/J-01/start',
    'DISCLOSED_SKIP/J-01/doc-manuscript-local-only-absent',
    'LOCAL_COMPLETION/J-01/disclosed-skip/doc-manuscript-local-only-absent',
    'LOCAL_COMPLETION/J-01/pass',
    'LOCAL_COMPLETION/all/pass',
  ].join('\n');
  const FAILING = [
    'LOCAL_COMPLETION/J-01/start',
    'LOCAL_COMPLETION/J-01/pass',
    'LOCAL_COMPLETION/J-08/start',
    'LOCAL_COMPLETION/J-08/fail',
    'LOCAL_COMPLETION/J-08/fail/recovery-identity/journey-failure',
  ].join('\n');

  it('reduces a passing run to its Journeys and its disclosed skips', () => {
    const result = queue.parseGateLog(PASSING);
    expect(result.complete).toBe(true);
    expect(result.failed).toEqual([]);
    expect(result.journeys.map((entry) => `${entry.journey}/${entry.phase}`)).toEqual([
      'J-01/start',
      'J-01/pass',
      'all/pass',
    ]);
    expect(result.disclosures).toEqual([{ journey: 'J-01', name: 'doc-manuscript-local-only-absent' }]);
  });

  it('names the failing Journey and location once, not the bare fail line as well', () => {
    const result = queue.parseGateLog(FAILING);
    expect(result.complete).toBe(false);
    expect(result.failed).toEqual([
      { journey: 'J-08', phase: 'fail', location: 'recovery-identity', errorClass: 'journey-failure' },
    ]);
  });

  it('counts a marker line outside the admitted vocabulary instead of reproducing it', () => {
    const result = queue.parseGateLog('LOCAL_COMPLETION/J-01/fail/../secret/manuscript-text\n');
    expect(result.unclassified).toBe(1);
    expect(result.failed).toEqual([]);
  });

  it('never reproduces the text of a line that is not a marker', () => {
    const result = queue.parseGateLog('some child output with manuscript text\nLOCAL_COMPLETION/all/pass\n');
    // The line is counted, never quoted, so no comment can carry what it said.
    expect(result.unclassified).toBe(1);
    expect(result.complete).toBe(true);
    expect(JSON.stringify(result)).not.toContain('manuscript');
  });

  it('writes a comment carrying only the platform, the run link and the marker lines', () => {
    const body = queue
      .formatResultComment({
        platform: 'macOS 15 arm64',
        runUrl: 'https://github.com/zhouy1017/ai7-harness/actions/runs/1',
        attempt: 1,
        result: queue.parseGateLog(FAILING),
      })
      .join('\n');
    expect(body).toContain('macOS 15 arm64');
    expect(body).toContain('https://github.com/zhouy1017/ai7-harness/actions/runs/1');
    expect(body).toContain('`LOCAL_COMPLETION/J-08/fail/recovery-identity/journey-failure`');
  });

  it('says so rather than inventing a result when the occurrence left no marker', () => {
    const body = queue
      .formatResultComment({ platform: 'Windows', runUrl: 'u', attempt: 2, result: null })
      .join('\n');
    expect(body).toContain('Windows verification did not complete successfully');
    expect(body).not.toMatch(/LOCAL_COMPLETION|SHORT_DONE|Journey set passed/u);
    expect(body).toContain('(attempt 2)');
  });

  it('explains the Owner reservation without naming anything but the path', () => {
    const body = queue
      .formatCandidateComment({
        reason: 'reserved',
        dev: 'dev',
        devTip: 'f'.repeat(40),
        reservedPath: 'docs/adr/0080-assign-a-provider-route-and-model.md',
      })
      .join('\n');
    expect(body).toContain('docs/adr/0080-assign-a-provider-route-and-model.md');
    expect(body).toContain('left to the Owner');
  });
});

describe('the Issues a merged pull request links', () => {
  const reference = (number: number, owner = 'zhouy1017', name = 'ai7-harness') => ({
    id: `I_${number}`,
    number,
    repository: { id: 'R', name, owner: { id: 'U', login: owner } },
    url: `https://github.com/${owner}/${name}/issues/${number}`,
  });

  it('lists this repository\'s linked Issues once each, in ascending order', () => {
    expect(queue.linkedIssues([reference(411), reference(407), reference(411)], 'zhouy1017/ai7-harness')).toEqual([407, 411]);
  });

  it('ignores an Issue in another repository and anything that is not a reference', () => {
    expect(queue.linkedIssues([reference(7, 'someone', 'elsewhere'), null, { number: 'x' }, reference(0)], 'zhouy1017/ai7-harness')).toEqual([]);
    expect(queue.linkedIssues(undefined, 'zhouy1017/ai7-harness')).toEqual([]);
  });

  it('closes with a comment naming only the pull request, the line and the commit', () => {
    const comment = queue.closingComment({ pr: 482, dev: 'dev', commit: 'cf9b0a5d97de7220b46763b6267ae4da4cf4774f' });
    expect(comment).toBe('Integrated by pull request #482, squashed onto `dev` by the nightly merge queue (ADR 0081) as `cf9b0a5d97de`. ' +
      'A merge made with the workflow\'s token does not close the Issues a pull request links, so the queue closes this one (#496).');
  });
});

describe('the tree the queue builds', () => {
  it('takes the pull request title, its body, and the head commit own trailers', () => {
    const trailers = queue.coAuthorTrailers(
      'feat: something\n\nbody text\n\nCo-Authored-By: Claude <noreply@anthropic.com>\n',
    );
    expect(trailers).toEqual(['Co-Authored-By: Claude <noreply@anthropic.com>']);
    expect(queue.squashMessage('the pull request title', 'the pull request body', trailers)).toBe(
      'the pull request title\n\nthe pull request body\n\nCo-Authored-By: Claude <noreply@anthropic.com>\n',
    );
  });

  it('keeps one trailer when the head commit repeats it, and invents none', () => {
    expect(queue.coAuthorTrailers('x\n\nCo-authored-by: A <a@b.c>\nco-authored-by: A <a@b.c>\n')).toEqual([
      'Co-Authored-By: A <a@b.c>',
    ]);
    expect(queue.coAuthorTrailers('x\n\nno trailer here\n')).toEqual([]);
    expect(queue.squashMessage('t', '', [])).toBe('t\n');
  });

  it('merges with the pull request body plus the head commit trailers, and the title only as the subject', () => {
    expect(queue.mergeBody('the pull request body\n', ['Co-Authored-By: Claude <noreply@anthropic.com>'])).toBe(
      'the pull request body\n\nCo-Authored-By: Claude <noreply@anthropic.com>\n',
    );
    expect(queue.mergeBody('', [])).toBe('\n');
    expect(queue.mergeBody('', ['Co-Authored-By: A <a@b.c>'])).toBe('Co-Authored-By: A <a@b.c>\n');
  });

  it('hands the matrix only the number and the merge flag of each candidate', () => {
    const set: CandidateSet = {
      count: 1,
      candidates: [{ number: 3, title: 'a title the matrix must not carry', head: 'a'.repeat(40), merge: true, reserved: null }],
      mergeable: 1,
      unmergeable: [],
    };
    expect(queue.toMatrix(set)).toEqual({ include: [{ number: 3, merge: true }] });
  });

  it('writes the prepared commit as the head author, so a runner without a git identity can write it', () => {
    expect(queue.commitIdentity('A Author\na@example.com\n')).toEqual({
      GIT_AUTHOR_NAME: 'A Author',
      GIT_AUTHOR_EMAIL: 'a@example.com',
      GIT_COMMITTER_NAME: 'A Author',
      GIT_COMMITTER_EMAIL: 'a@example.com',
    });
    expect(() => queue.commitIdentity('\n')).toThrow(/incomplete/u);
  });

  it('reads a squash as a conflict only when git reported one, never for another failure', () => {
    expect(queue.squashOutcome({ status: 0, stdout: 'Squash commit -- not updating HEAD', stderr: '' })).toBe('merged');
    expect(
      queue.squashOutcome({
        status: 1,
        stdout: 'Auto-merging PROGRESS.md\nCONFLICT (content): Merge conflict in PROGRESS.md',
        stderr: 'Automatic merge failed; fix conflicts and then commit the result.',
      }),
    ).toBe('conflict');
    expect(queue.squashOutcome({ status: 128, stdout: '', stderr: 'fatal: no email was given and auto-detection is disabled' })).toBe('failed');
    expect(queue.squashOutcome({ status: 128, stdout: '', stderr: 'fatal: refusing to merge unrelated histories' })).toBe('failed');
  });

  it('scopes the temporary ref to the pull request and the run', () => {
    expect(queue.candidateRef(449, '123456')).toBe('refs/heads/nightly/candidate-449-123456');
  });
});

// The orchestrator's own shape. A called workflow may only narrow the caller's token: a scope it asks
// for and the call site withholds refuses the whole run before a single job exists, with no log to read
// — which is how the queue of 2026-09-22 died (Issue #504). These cases are text over the workflow
// files, because the repository has no YAML parser and this invariant needs none.
describe('the orchestrator grants every scope the workflows it calls ask for', () => {
  const WORKFLOWS = new URL('../../.github/workflows/', import.meta.url);
  const SCOPE = /^(\s*)([a-z-]+): (read|write|none)$/;

  /** Every `permissions:` block of one workflow, as maps from scope to level, in file order. */
  function permissionBlocks(text: string): Map<string, string>[] {
    const lines = text.split('\n');
    const blocks: Map<string, string>[] = [];
    for (let index = 0; index < lines.length; index += 1) {
      const opener = /^(\s*)permissions:\s*$/.exec(lines[index]!);
      if (opener === null) continue;
      const block = new Map<string, string>();
      for (let scan = index + 1; scan < lines.length; scan += 1) {
        const scope = SCOPE.exec(lines[scan]!);
        if (scope === null || scope[1]!.length <= opener[1]!.length) break;
        block.set(scope[2]!, scope[3]!);
      }
      blocks.push(block);
    }
    return blocks;
  }

  /** Every job of the calling workflow that calls another workflow of this repository, with what it grants. */
  function callSites(text: string): { called: string; granted: Map<string, string> }[] {
    const lines = text.split('\n');
    const sites: { called: string; granted: Map<string, string> }[] = [];
    let granted = new Map<string, string>();
    for (let index = 0; index < lines.length; index += 1) {
      const opener = /^(\s{4})permissions:\s*$/.exec(lines[index]!);
      if (opener !== null) {
        granted = new Map<string, string>();
        for (let scan = index + 1; scan < lines.length; scan += 1) {
          const scope = SCOPE.exec(lines[scan]!);
          if (scope === null || scope[1]!.length <= 4) break;
          granted.set(scope[2]!, scope[3]!);
        }
      }
      const call = /^\s{4}uses: \.\/\.github\/workflows\/(\S+)$/.exec(lines[index]!);
      if (call !== null) sites.push({ called: call[1]!, granted: new Map(granted) });
    }
    return sites;
  }

  it('reads the call sites of the queue', async () => {
    const { readFile } = await import('node:fs/promises');
    const text = (await readFile(new URL('e2e-nightly-queue.yml', WORKFLOWS), 'utf8')).replace(/\r\n/gu, '\n');
    expect(callSites(text).map((site) => site.called)).toEqual(['e2e-candidate.yml', 'e2e-nightly.yml']);
  });

  it('withholds no scope a called workflow asks to write', async () => {
    const { readFile } = await import('node:fs/promises');
    const caller = (await readFile(new URL('e2e-nightly-queue.yml', WORKFLOWS), 'utf8')).replace(/\r\n/gu, '\n');
    const withheld: string[] = [];
    for (const site of callSites(caller)) {
      const called = (await readFile(new URL(site.called, WORKFLOWS), 'utf8')).replace(/\r\n/gu, '\n');
      for (const block of permissionBlocks(called)) {
        for (const [scope, level] of block) {
          if (level === 'write' && site.granted.get(scope) !== 'write') withheld.push(`${site.called} asks ${scope}: write`);
        }
      }
    }
    expect(withheld).toEqual([]);
  });

  it('keeps candidate tests read-only and privileged code on trusted dev', async () => {
    const { readFile } = await import('node:fs/promises');
    const candidate = (await readFile(new URL('e2e-candidate.yml', WORKFLOWS), 'utf8')).replace(/\r\n/gu, '\n');
    const windows = candidate.split('\n  windows:')[1]!.split('\n  merge:')[0]!;
    for (const platform of [windows]) {
      expect(platform).toContain('permissions:\n      contents: read');
      expect(platform).toContain('persist-credentials: false');
      expect(platform).not.toContain('statuses: write');
      expect(platform).not.toContain('pull-requests: write');
    }
    for (const job of ['prepare', 'merge', 'cleanup']) {
      const body = candidate.split(`\n  ${job}:`)[1]!.split(/\n  [a-z]+:/)[0]!;
      expect(body).toContain('ref: ${{ github.workflow_sha }}');
      expect(body).not.toContain('ref: refs/heads/dev');
      expect(body).not.toContain('ref: ${{ needs.prepare.outputs.commit }}');
      expect(body).not.toContain('ref: ${{ needs.prepare.outputs.ref }}');
    }
    const queueWorkflow = (await readFile(new URL('e2e-nightly-queue.yml', WORKFLOWS), 'utf8')).replace(/\r\n/gu, '\n');
    expect(queueWorkflow).toContain('max-parallel: 1');
    expect(queueWorkflow).not.toContain('secrets: inherit');
    expect(permissionBlocks(windows)).toEqual([new Map([['contents', 'read']])]);
    expect(windows).toContain('ref: ${{ needs.prepare.outputs.commit }}');
    expect(windows).toContain('ref: ${{ github.workflow_sha }}');
    expect(windows.match(/persist-credentials: false/gu)).toHaveLength(2);
    expect(candidate).toContain('--control-sha "${{ github.workflow_sha }}"');
    expect(queueWorkflow).toContain("github.ref == 'refs/heads/dev'");
    expect(candidate).toContain('--candidate "${{ needs.prepare.outputs.commit }}"');
    expect(candidate).toContain('--gate-run "${{ github.run_id }}"');
  });

  it('publishes the existing Gate only from trusted control, with head/base attribution', async () => {
    const { readFile } = await import('node:fs/promises');
    const gate = (await readFile(new URL('e2e.yml', WORKFLOWS), 'utf8')).replace(/\r\n/gu, '\n');
    const wake = (await readFile(new URL('e2e-wake.yml', WORKFLOWS), 'utf8')).replace(/\r\n/gu, '\n');
    expect(gate).toContain('  workflow_run:\n    workflows:\n      - E2E PR Wake\n');
    expect(gate).not.toContain('pull_request_target:');
    expect(wake).toContain('branches-ignore:\n      - main');
    const route = gate.split('\n  route:')[1]!.split('\n  gate:')[0]!;
    const journey = gate.split('\n  gate:')[1]!.split('\n  result:')[0]!;
    const result = gate.split('\n  result:')[1]!;
    // The exact default-branch commit GitHub took this workflow from, not whatever dev is a job later.
    expect(route).toContain('ref: ${{ github.workflow_sha }}');
    expect(route).not.toContain('gate-reuse');
    expect(route).not.toContain('gate-authorize');
    expect(journey).toContain('ref: ${{ needs.route.outputs.head }}');
    expect(journey).not.toContain('statuses: write');
    expect(result).toContain('ref: ${{ github.workflow_sha }}');
    expect(result).toContain('statuses: write');
    expect(result).toContain('pr-status');
    expect(journey).toContain('name: PR (Windows Server 2025 x64 CI) ${{ needs.route.outputs.identity }}\n');
    expect(gate).not.toContain('issue_comment:');
    expect(gate).not.toContain('gate-refresh');
    // It runs after a failed or cancelled route or gate, and reads that result from the run itself.
    expect(result).toContain("always() && needs.route.result != 'skipped' && needs.route.outputs.decision != 'ignore'");
    expect(result).not.toContain('needs.gate.result');
    const nightly = (await readFile(new URL('e2e-nightly.yml', WORKFLOWS), 'utf8')).replace(/\r\n/gu, '\n');
    expect(nightly).toContain('run-name: E2E Nightly Full Gate · ${{ inputs.ref || github.sha }}');
    expect(nightly).toContain('[[ "$SELECTED_REF" =~ ^[a-f0-9]{40}$ ]]');
  });

  it('keeps optional manual full-Gate control pinned and all candidate execution read-only', async () => {
    const { readFile } = await import('node:fs/promises');
    const nightly = (await readFile(new URL('e2e-nightly.yml', WORKFLOWS), 'utf8')).replace(/\r\n/gu, '\n');
    const resolve = nightly.split('\n  resolve:')[1]!.split('\n  full:')[0]!;
    const full = nightly.split('\n  full:')[1]!.split('\n  confirm:')[0]!;
    const confirm = nightly.split('\n  confirm:')[1]!.split('\n  result:')[0]!;
    const result = nightly.split('\n  result:')[1]!;
    for (const control of [resolve, confirm, result]) {
      expect(control).toContain('ref: ${{ github.workflow_sha }}');
      expect(control).toContain('persist-credentials: false');
      expect(control).not.toContain('ref: ${{ inputs.ref }}');
    }
    expect(resolve).toContain('full-gate-candidate');
    expect(full).toContain('ref: ${{ inputs.ref }}');
    expect(full).toContain('permissions:\n      contents: read');
    expect(full).not.toContain('statuses: write');
    expect(permissionBlocks(full)).toEqual([new Map([['contents', 'read']])]);
    expect(full).toContain('ref: ${{ github.workflow_sha }}');
    expect(full.match(/persist-credentials: false/gu)).toHaveLength(2);
    expect(full).toContain('node ../control/tools/ci/fast-contracts.mjs reviewed');
    expect(full).toContain('node ../control/tools/ci/desktop.mjs pr-smoke 1024x720');
    expect(full).toContain('node ../control/tools/ci/desktop.mjs full "$CONTROL_SHA" "$SELECTED_REF"');
    expect(confirm).not.toContain(': write');
    expect(full).toContain("inputs.pr == '' || needs.resolve.result == 'success'");
    expect(result).toContain('statuses: write');
    expect(result).toContain('actions: read');
    expect(result).toContain('FULL_GATE_CONTROL_SHA: ${{ github.workflow_sha }}');
    expect(result).toContain('full-gate-status');
  });

  it('runs only a routed candidate, never a fork, and gives its Journey job no other scope', async () => {
    const { readFile } = await import('node:fs/promises');
    const gate = (await readFile(new URL('e2e.yml', WORKFLOWS), 'utf8')).replace(/\r\n/gu, '\n');
    const journey = gate.split('\n  gate:')[1]!.split('\n  result:')[0]!;
    // Routing refuses a fork head in trusted code (pr-gate-control.test.ts); only `run` reaches this job.
    expect(journey).toContain("if: ${{ needs.route.outputs.decision == 'run' }}");
    expect(journey).toContain('permissions:\n      contents: read\n    env:');
  });

  it('keeps a title/body edit from rerunning or cancelling the Journeys', async () => {
    const { readFile } = await import('node:fs/promises');
    const gate = (await readFile(new URL('e2e.yml', WORKFLOWS), 'utf8')).replace(/\r\n/gu, '\n');
    // An edit wakes the workflow like any other event, so nothing may cancel before routing has
    // recognised an unchanged candidate (pr-gate-control.test.ts). Only the Journey job has a group.
    expect(gate).not.toMatch(/^concurrency:/mu);
    expect(gate.match(/concurrency:/gu)).toHaveLength(1);
    const journey = gate.split('\n  gate:')[1]!.split('\n  result:')[0]!;
    expect(journey).toContain('group: e2e-pr-${{ needs.route.outputs.pr || github.run_id }}\n      cancel-in-progress: true');
  });

  it('runs the full Gate, every candidate and native packaging on Windows only (ADR 0097)', async () => {
    const { readFile } = await import('node:fs/promises');
    for (const file of ['e2e-nightly.yml', 'e2e-candidate.yml', 'e2e-nightly-queue.yml']) {
      const text = (await readFile(new URL(file, WORKFLOWS), 'utf8')).replace(/\r\n/gu, '\n');
      expect(text, file).not.toContain('macos-15');
      expect(text, file).not.toContain('(macOS 15 arm64)');
      expect(text, file).not.toContain('mac-arm64');
    }
    const candidate = (await readFile(new URL('e2e-candidate.yml', WORKFLOWS), 'utf8')).replace(/\r\n/gu, '\n');
    expect(candidate.split('\n  macos:')).toHaveLength(1);
    expect(candidate).toContain("if: ${{ inputs.merge && needs.windows.result == 'success' }}");
    expect(candidate).toContain('needs: [prepare, windows]');
    const nightly = (await readFile(new URL('e2e-nightly.yml', WORKFLOWS), 'utf8')).replace(/\r\n/gu, '\n');
    expect(nightly.match(/- label: /g)).toHaveLength(1);
    expect(nightly).toContain('- label: Windows Server 2025 x64 CI');
  });

  it('requires an immutable commit for both direct dispatch and queue-called final dev', async () => {
    const { readFile } = await import('node:fs/promises');
    const nightly = (await readFile(new URL('e2e-nightly.yml', WORKFLOWS), 'utf8')).replace(/\r\n/gu, '\n');
    const guard = nightly.split('- name: Require the selected immutable checkout')[1]!.split('\n      - name:')[0]!;
    expect(guard).not.toContain('if: ${{');
    const queueWorkflow = (await readFile(new URL('e2e-nightly-queue.yml', WORKFLOWS), 'utf8')).replace(/\r\n/gu, '\n');
    expect(queueWorkflow).toContain('ref: ${{ needs.resolve.outputs.sha }}');
  });
});
