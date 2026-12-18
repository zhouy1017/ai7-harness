import { ADMITTED_JOURNEYS } from '../../e2e/controller.mjs';
import { createHash } from 'node:crypto';
import { completedJobInAttempt, requiredStepsInJob, utc } from './attempt-time.mjs';

// Gate evidence is actual build/test output, independent of dispatch records or coding models.
const SHA = /^[a-f0-9]{40}$/u;
// ADR 0097: the standing Gate runs on Windows only.
const GATE_PLATFORMS = ['Windows Server 2025 x64 CI'];
const FULL_JOURNEYS = 'J-01 + J-02 + J-08 + J-12 + J-15 + J-03 + J-04 + J-05 + J-06 + J-07 + J-09 + J-10 + J-11 + J-16 + J-13';
const DEFAULT_BRANCH = 'dev';
export const FULL_GATE_PATH = '.github/workflows/e2e-nightly.yml';
export const PR_GATE_PATH = '.github/workflows/e2e.yml';
export const QUEUE_PATH = '.github/workflows/e2e-nightly-queue.yml';
export const FULL_GATE_RESOLVE_JOB = 'Resolve exact Full Gate pull request';
export const FINAL_CONFIRM_STEPS = ['Check out trusted control source', 'Select exact Node', 'Verify this attempt and the final tip'];
export const GATE_PUBLISH_JOB = 'Publish E2E Functional Gate result';
export const PR_ROUTE_JOB = 'Route E2E';
// Distinct from the manual publisher's name: the two paths never share a check.
export const PR_PUBLISH_JOB = 'Publish automatic PR Gate result';
/** The PR Gate's one job that runs candidate code, before the identity its trusted route job computed. */
export const PR_GATE_JOB = `PR (${GATE_PLATFORMS[0]})`;

/**
 * The Wave 1 cutover switch (#1873), changed only by a reviewed control commit. Until then the manual
 * exact-PR full Gate alone supplies the required status, and the automatic PR Gate records a trial
 * under its own context; afterwards only the automatic one does. Never both, so neither can stand in
 * for the other. Reverting the commit that sets it restores the manual path.
 */
export const PR_GATE_ACTIVE = true;
export const REQUIRED_STATUS = 'E2E Functional Gate';
export const TRIAL_STATUS = 'E2E PR Gate trial (not required)';
/** Name what the PR Gate and a queue candidate run. Raise one with its checks, steps or routing rule. */
export const PR_GATE_POLICY = 'wave1-pr-v4';
export const CANDIDATE_POLICY = 'wave1-candidate-v5';

export const BUILD_STEP = 'Build the production-shaped subject';
const JOURNEY_STEP = 'Run the selected Journey';
const CONTRACT_STEP = 'Run the fixed counterexamples and affected fast contracts';
const STATIC_STEP = 'Check types, scripts and versions';
const SMOKE_STEP = 'Run the one short desktop smoke';
const SCENE_STEPS = { 'short-review': 'Run the short review path', 'short-edit': 'Run the short editing path' };
/** The steps whose failure is a finding about the candidate, not about its preparation. */
export const TEST_STEPS = [CONTRACT_STEP, STATIC_STEP, SMOKE_STEP, ...Object.values(SCENE_STEPS), JOURNEY_STEP];
const CHECKOUT_STEPS = ['Check out exact source', 'Check out the reviewed control', 'Select exact Node', 'Require the selected immutable checkout'];
const BESIDE_CONTROL = ['Check out exact source', 'Check out the reviewed control', 'Select exact Node'];
export const DOCUMENTATION_STEPS = ['Check documentation links', 'Check the complete difference for conflict and whitespace errors'];
// The reviewed control is checked out beside the tested source and has its own locked dependencies. Its
// document check and contracts come before any command of the candidate itself.
const CONTROLLED_STEPS = ['Activate repository-pinned pnpm', 'Restore the control dependencies', CONTRACT_STEP,
  'Check supported host and closed inputs', 'Restore exact declared inputs', STATIC_STEP, BUILD_STEP];

/**
 * The reviewed control's own programs that the jobs running candidate code start, from beside the tested
 * checkout. `CONTRACT_TOOL` is #1859's and `SCENE_TOOL` #1848's hosted entry. Until both are part of the
 * control commit their steps fail and `gate-preflight` names them.
 */
export const CONTRACT_TOOL = 'tools/ci/fast-contracts.mjs';
export const SCENE_TOOL = 'tools/ci/desktop.mjs';
/** The window a hosted desktop really gives (`E2E_WINDOW_BASELINES`). The other two are the guests' to cover. */
export const HOSTED_WINDOW = '1024x720';

// Historical manual publisher, for verification of pre-cutover evidence only.
const LEGACY_FULL_GATE_MANIFEST = [
  { name: FULL_GATE_RESOLVE_JOB,
    steps: ['Check out dispatched control source', 'Select exact Node', 'Bind the current same-repository head and base'] },
  ...GATE_PLATFORMS.map((label) => ({ name: `${FULL_JOURNEYS} (${label})`,
    steps: [...CHECKOUT_STEPS, 'Activate repository-pinned pnpm', 'Restore the control dependencies', CONTRACT_STEP,
      'Check supported host and closed inputs', 'Restore optional verified Electron download cache', 'Restore exact declared inputs',
      STATIC_STEP, BUILD_STEP, SMOKE_STEP, 'Run every admitted Journey'] })),
  { name: GATE_PUBLISH_JOB, publisher: true,
    steps: ['Check out dispatched control source', 'Select exact Node', 'Publish the actual same-run full Journey result for the current candidate'] },
];

const BIND_PR = 'Bind the current same-repository head and base';
const planSteps = ['Check out dispatched control source', 'Select exact Node', BIND_PR, 'Plan the Windows matrix'];
const windowsSteps = [...CHECKOUT_STEPS, 'Activate repository-pinned pnpm', 'Restore the control dependencies', CONTRACT_STEP,
  'Check supported host and closed inputs', 'Restore optional verified Electron download cache', 'Restore exact declared inputs',
  STATIC_STEP, BUILD_STEP, SMOKE_STEP, JOURNEY_STEP];
const prOnly = new Set(['Restore the control dependencies', CONTRACT_STEP, STATIC_STEP, SMOKE_STEP]);

// Only the first Windows job on a manual exact-PR run repeats its PR checks.
// Every Windows job builds and observes one real Journey in its own desktop.
export function journeyManifest(prefix, ref, exactPr = false, journeys = ADMITTED_JOURNEYS) {
  return [
    { name: prefix + 'Plan Windows Journeys ' + ref, order: planSteps, matrixPrefix: prefix + 'Windows ',
      steps: planSteps.filter(step => exactPr || step !== BIND_PR) },
    ...journeys.map(id => ({
      name: prefix + 'Windows ' + id + ' ' + ref, parallel: true, order: windowsSteps,
      steps: windowsSteps.filter(step => !prOnly.has(step) || (exactPr && id === ADMITTED_JOURNEYS[0])),
    })),
  ];
}

/**
 * What the PR Gate's one job must do for each scope of `change-scope.mjs`, and what it must have left
 * out. For prose only the trusted route and publisher run.
 */
const PR_PROSE_STEPS = [...BESIDE_CONTROL, 'Require the selected immutable checkout', ...DOCUMENTATION_STEPS];
const PR_STEPS = [...PR_PROSE_STEPS, ...CONTROLLED_STEPS, SMOKE_STEP];
const PR_SCOPES = {
  documentation: { checks: null },
  product: { checks: ['static', 'wave1-contracts-v2', 'build', `pr-smoke@${HOSTED_WINDOW}`], steps: PR_STEPS, order: PR_STEPS },
};

export const prPublisher = ({ identity, scope }) => scope === 'documentation' ? `Docs exempt ${identity}` : PR_PUBLISH_JOB;

// A skipped Windows job may have its unexpanded job id. Bind the proof to the publisher instead.
export function prGateManifest({ identity, scope }) {
  const { steps, order } = PR_SCOPES[scope];
  return [
    { name: PR_ROUTE_JOB,
      steps: ['Check out trusted control source', 'Select exact Node', 'Bind the woken head to its one open pull request'] },
    ...(scope === 'documentation' ? [] : [{ name: `${PR_GATE_JOB} ${identity}`, steps, order }]),
    { name: prPublisher({ identity, scope }), publisher: true,
      steps: ['Check out trusted control source', 'Select exact Node', 'Publish the actual same-run result for the current candidate'] },
  ];
}

const CANDIDATE_PROSE_STEPS = [...BESIDE_CONTROL, 'Require the prepared commit, tree and parent', ...DOCUMENTATION_STEPS];
const CANDIDATE_STEPS = [...CANDIDATE_PROSE_STEPS, ...CONTROLLED_STEPS, ...Object.values(SCENE_STEPS)];
const CANDIDATE_JOB = `Test (${GATE_PLATFORMS[0]})`;
const digestOf = (record) => createHash('sha256').update(record, 'utf8').digest('hex');

/** The steps one candidate plan (`candidate-plan.mjs`) must have completed: no tests, one or two short paths, or every Journey. */
function candidateSteps({ mode, scenes }) {
  const prose = CANDIDATE_PROSE_STEPS;
  if (mode === 'documentation' && scenes.length === 0) return [];
  if (mode === 'full') return [...prose, ...CONTROLLED_STEPS];
  const known = Object.keys(SCENE_STEPS).filter((scene) => scenes.includes(scene));
  if (mode !== 'short' || known.length === 0 || known.join() !== scenes.join()) throw new Error('unknown-candidate-plan');
  return [...prose, ...CONTROLLED_STEPS, ...known.map((scene) => SCENE_STEPS[scene])];
}

/** What one queue candidate's result is about: both ends, the exact tree that would land, its control and its planned checks. */
export function candidateRecord({ pr, head, target, base, commit, tree, fingerprint, mode, scenes, controlSha }) {
  candidateSteps({ mode, scenes });
  return JSON.stringify({ policy: CANDIDATE_POLICY, pr, head, target, base, commit, tree, fingerprint, mode,
    checks: mode === 'full' ? ADMITTED_JOURNEYS : scenes.map((scene) => `${scene}@${HOSTED_WINDOW}`), control: controlSha });
}

export const candidateIdentity = (bound) => digestOf(candidateRecord(bound));

/**
 * One candidate's jobs inside the queue's run. GitHub joins the call's name and the called job's own,
 * and has cut the latter at 100 characters; this one has 98. Both are matched whole, never by a part.
 */
export function candidateManifest(bound) {
  const call = `Candidate ${bound.pr}`;
  return [
    { name: `${call} / Build the tree that would land on the current target`,
      steps: ['Check out trusted control source', 'Select exact Node', 'Squash the candidate onto its current target tip'] },
    bound.mode === 'documentation'
      ? { name: `${call} / Docs exempt ${candidateIdentity(bound)}`, publisher: true }
      : { name: `${call} / ${CANDIDATE_JOB} ${candidateIdentity(bound)}`, steps: candidateSteps(bound), order: CANDIDATE_STEPS },
    ...(bound.mode === 'full' ? journeyManifest(`${call} / Journeys / `, bound.commit) : []),
  ];
}

export function fullGateRunTitle(pr, head, base) {
  return `E2E Nightly Full Gate · ${head} · PR ${pr} · ${base}`;
}

export function prGateRunTitle(head) {
  return `E2E Functional Gate · ${head}`;
}

/**
 * What one PR Gate result is about, as readable JSON with a fixed key order. A target branch may be
 * any legal length, so a job name does not carry this: GitHub has been seen to shorten the name of a
 * called matrix job to 100 characters, and a shortened name identifies nothing.
 */
export function prGateRecord({ pr, head, target, base, mergeBase, scope }) {
  return JSON.stringify({ policy: PR_GATE_POLICY, scope, checks: PR_SCOPES[scope].checks, pr, head, target, base, mergeBase });
}

/** The full SHA-256 of that record's UTF-8 text: what the job name carries and every reader recomputes. */
export function prGateIdentity(bound) {
  return digestOf(prGateRecord(bound));
}

// What the runner itself adds around a job's own steps.
const RUNNER_STEP = /^(?:Set up job|Complete job|Post .+)$/u;

// GitHub's identities are positive integers; a caller may hold one as a number or as its text.
const IDENTITY = /^[1-9][0-9]*$/u;

/**
 * Whether one attempt of one run completed exactly the manifest: every job once under its own
 * identity, from this run, attempt and control commit, inside the attempt's own time and after the
 * preceding stage. Sibling Windows jobs may overlap. The next stage must follow all of them.
 * Required steps must succeed in order and out-of-scope steps must be skipped.
 * A re-run can give a carried job a new identity and attempt number, so only the times tell
 * it apart. While `publishing`, the asking publisher is itself in progress; a later consumer requires
 * it to have completed as well.
 */
export function occurrenceComplete({ run, jobs, manifest, publishing = false }) {
  return Array.isArray(jobs) && jobs.length === manifest.length && jobsComplete({ run, jobs, manifest, publishing });
}

/** The same for the named jobs of a longer run: every other job is left unread, but none may share a name or identity. */
export function jobsComplete({ run, jobs, manifest, publishing }) {
  if (!Number.isSafeInteger(run?.run_attempt) || run.run_attempt <= 0 || !Array.isArray(jobs) ||
      !IDENTITY.test(String(run.id)) || jobs.some((job) => !IDENTITY.test(String(job.id))) ||
      new Set(jobs.map((job) => String(job.id))).size !== jobs.length) return false;
  // Other candidates share the run. An extra Windows result in this call,
  // even at another SHA, cannot be substituted or ignored.
  for (const { matrixPrefix } of manifest) {
    if (!matrixPrefix) continue;
    const names = new Set(manifest.filter(item => item.name.startsWith(matrixPrefix)).map(item => item.name));
    if (jobs.some(job => job.name?.startsWith(matrixPrefix) && !names.has(job.name))) return false;
  }
  const exactRun = { ...run, id: Number(run.id) };
  const current = publishing ? { runId: exactRun.id, attempt: run.run_attempt, controlSha: run.head_sha } : undefined;
  let previousEnd = utc(run.run_started_at), groupStart;
  return manifest.every((expected) => {
    const named = jobs.filter((job) => job.name === expected.name);
    if (named.length !== 1) return false;
    const [job] = named;
    groupStart = expected.parallel ? (groupStart ?? previousEnd) : undefined;
    if (String(job.run_id) !== String(run.id) || job.run_attempt !== run.run_attempt || job.head_sha !== run.head_sha ||
        !((groupStart ?? previousEnd) <= utc(job.started_at))) return false;
    if (publishing && expected.publisher) return job.status === 'in_progress' && job.conclusion == null;
    previousEnd = Math.max(previousEnd, utc(job.completed_at));
    if (!completedJobInAttempt(exactRun, { ...job, run_id: Number(job.run_id) }, current) || !requiredStepsInJob(job, expected.steps)) return false;
    const order = expected.order ?? expected.steps;
    const skipped = order.filter((name) => !expected.steps.includes(name));
    const own = job.steps.filter((step) => !RUNNER_STEP.test(step.name) && !expected.optional?.includes(step.name));
    return own.map((step) => step.name).join('\n') === order.join('\n') &&
      job.steps.every((step) => step.status === 'completed' &&
        (skipped.includes(step.name) ? step.conclusion === 'skipped' : step.conclusion === 'success' || (step.conclusion === 'skipped' && !own.includes(step))));
  });
}

/** `completed` for a finished successful run, `publishing` for the attempt whose own publisher asks. */
function occurrencePhase(run, currentRun, currentAttempt) {
  if (currentRun === undefined && currentAttempt === undefined && run.status === 'completed' && run.conclusion === 'success') return 'completed';
  return run.status === 'in_progress' && run.conclusion == null && String(run.id) === String(currentRun) &&
    String(run.run_attempt) === String(currentAttempt) ? 'publishing' : null;
}

/**
 * The existing full Journey job, bound by a manually dispatched reviewed workflow revision to
 * an exact PR head/base. While publishing, only that same in-progress attempt may be read;
 * later consumers require the completed successful occurrence. No candidate output is authority,
 * and the caller always names the control commit it accepts. Without its `publisher` it can only be a
 * diagnosis: no caller that admits anything passes that.
 */
export function manualFullGatePassed({ run, jobs, pr, head, base, currentRun, currentAttempt, controlSha, publisher = true }) {
  if (!Number.isSafeInteger(pr) || pr <= 0 || !SHA.test(head ?? '') || !SHA.test(base ?? '') ||
      !SHA.test(controlSha ?? '') || run?.head_sha !== controlSha ||
      typeof run.head_branch !== 'string' || run.head_branch.trim() === '' ||
      run.path !== FULL_GATE_PATH || run.event !== 'workflow_dispatch' ||
      run.display_title !== fullGateRunTitle(pr, head, base)) return false;
  const phase = occurrencePhase(run, currentRun, currentAttempt);
  if (phase === null || !Array.isArray(jobs)) return false;
  // Only a manual diagnosis can omit this unused job. GitHub may skip it
  // before expanding the name. Never discard a duplicate or another attempt.
  const unused = jobs.filter(job => (job.name === 'Confirm final dev ' + head ||
    (!publisher && job.name === 'Confirm final dev ${{ inputs.ref }}')) && job.status === 'completed' &&
    job.conclusion === 'skipped' && job.run_id === run.id && job.run_attempt === run.run_attempt && job.head_sha === controlSha);
  if (unused.length > 1 || (unused.length && (unused[0].steps?.length || !IDENTITY.test(String(unused[0].id)) ||
      jobs.filter(job => String(job.id) === String(unused[0].id)).length !== 1))) return false;
  const manualJobs = jobs.filter(job => job !== unused[0]);
  if (!publisher && occurrenceComplete({ run, jobs: manualJobs, manifest: journeyManifest('', head, true) })) return true;
  return occurrenceComplete({ run, jobs: manualJobs,
    manifest: LEGACY_FULL_GATE_MANIFEST.filter(job => publisher || !job.publisher), publishing: phase === 'publishing' });
}

/**
 * The automatic PR Gate: the default branch's own workflow, started by `workflow_run`. The upstream
 * wake run, its name, result and pull-request list are never evidence. The pull request, both ends,
 * target, merge base, scope, policy and Journey set are recomputed by the caller's own trusted reads
 * and must match the whole identity in the job name.
 */
export function automaticPrGatePassed({ run, jobs, repo, pr, head, target, base, mergeBase, scope, currentRun, currentAttempt, controlSha }) {
  if (!Number.isSafeInteger(pr) || pr <= 0 || !SHA.test(head ?? '') || !SHA.test(base ?? '') || !queueTarget(target) ||
      !Object.hasOwn(PR_SCOPES, scope ?? '') || !SHA.test(mergeBase ?? '') ||
      !SHA.test(controlSha ?? '') || run?.head_sha !== controlSha || run.head_branch !== DEFAULT_BRANCH ||
      typeof repo !== 'string' || run.repository?.full_name !== repo || run.head_repository?.full_name !== repo ||
      run.path !== PR_GATE_PATH || run.event !== 'workflow_run' || run.display_title !== prGateRunTitle(head)) return false;
  const phase = occurrencePhase(run, currentRun, currentAttempt);
  const identity = prGateIdentity({ pr, head, target, base, mergeBase, scope });
  if (scope === 'documentation' && Array.isArray(jobs)) {
    const skipped = jobs.filter(job => job.conclusion === 'skipped');
    // GitHub may publish the literal, unexpanded job name when the condition skips the job.
    const names = ['gate', PR_GATE_JOB + ' ${{ needs.route.outputs.identity }}', `${PR_GATE_JOB} ${identity}`];
    if (skipped.length > 1 || skipped.some(job => job.status !== 'completed' || job.steps?.length ||
        job.run_attempt !== run.run_attempt || String(job.run_id) !== String(run.id) || job.head_sha !== controlSha ||
        !IDENTITY.test(String(job.id)) || jobs.filter(other => String(other.id) === String(job.id)).length !== 1 ||
        !names.includes(job.name))) return false;
    jobs = jobs.filter(job => job.conclusion !== 'skipped');
  }
  return phase !== null && occurrenceComplete({ run, jobs,
    manifest: prGateManifest({ identity, scope }), publishing: phase === 'publishing' });
}

// Branch names are conventions. Main promotion remains a separately authorized action.
export function queueTarget(target) {
  return typeof target === 'string' && target.length > 0 && target !== 'main';
}

/** Project only the actual job outcome; a skipped Journey is valid only for a complete docs diff. */
export function gateResultPassed(result, docs) {
  return result === 'success' || (docs && result === 'skipped');
}

/**
 * The actual successful hosted build/Journey jobs for the exact candidate. `active` selects which
 * exact-PR path is evidence; `controlSha` is the control commit the caller accepts for that path. `plan`
 * is what the caller itself derived for the queue's prepared commit, never what that run says of itself.
 */
export function hostedGatePassed({ run, jobs, repo, pr, candidate, head, target, base, mergeBase, scope, controlSha, currentRun, currentAttempt, candidateRefHead, plan,
  active = PR_GATE_ACTIVE }) {
  if (!SHA.test(run?.head_sha ?? '') || run.repository?.full_name === undefined) return false;
  if (run.path === PR_GATE_PATH) {
    return active && candidate === head && automaticPrGatePassed({ run, jobs, repo, pr, head, target, base, mergeBase, scope, controlSha });
  }
  if (!active && candidate === head && manualFullGatePassed({ run, jobs, pr, head, base, controlSha })) return true;
  if (run.head_branch !== 'dev') return false;
  if (run.path !== QUEUE_PATH || !['schedule', 'workflow_dispatch'].includes(run.event) || run.repository.full_name !== repo ||
      run.head_repository?.full_name !== repo || run.status !== 'in_progress' || run.conclusion != null ||
      String(run.id) !== String(currentRun) || String(run.run_attempt) !== String(currentAttempt) ||
      !SHA.test(controlSha ?? '') || run.head_sha !== controlSha || candidateRefHead !== candidate || plan?.commit !== candidate || plan.base !== base) return false;
  return jobsComplete({ run, jobs, manifest: candidateManifest({ ...plan, pr, head, target, controlSha }), publishing: true });
}
