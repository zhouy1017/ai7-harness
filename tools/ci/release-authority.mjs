import { createHash } from 'node:crypto';
import { completedJobInAttempt, requiredStepsInJob, utc } from './attempt-time.mjs';

// Gate evidence is actual build/test output, independent of dispatch records or coding models.
const SHA = /^[a-f0-9]{40}$/u;
// ADR 0097: the standing Gate runs on Windows only.
const GATE_PLATFORMS = ['Windows Server 2025 x64 CI'];
const FULL_JOURNEYS = 'J-01 + J-02 + J-08 + J-12 + J-15 + J-03 + J-04 + J-05 + J-06 + J-07 + J-09 + J-10 + J-11 + J-16 + J-13';
const PR_JOURNEYS = 'J-08 + J-12 + J-15 + J-03 + J-04';
const DEFAULT_BRANCH = 'dev';
export const FULL_GATE_PATH = '.github/workflows/e2e-nightly.yml';
export const PR_GATE_PATH = '.github/workflows/e2e.yml';
export const FULL_GATE_RESOLVE_JOB = 'Resolve exact Full Gate pull request';
export const GATE_PUBLISH_JOB = 'Publish E2E Functional Gate result';
export const PR_ROUTE_JOB = 'Route E2E';
// Distinct from the manual publisher's name: the two paths never share a check.
export const PR_PUBLISH_JOB = 'Publish automatic PR Gate result';
/** The PR Gate's Journey job, before the identity its trusted route job computed. */
export const PR_GATE_JOB = `PR (${GATE_PLATFORMS[0]})`;

/**
 * The Gate 0 cutover switch (#1831), changed only by a reviewed control commit. Until then the manual
 * exact-PR full Gate alone supplies the required status, and the automatic PR Gate records a trial
 * under its own context; afterwards only the automatic one does. Never both, so neither can stand in
 * for the other. Reverting the commit that sets it restores the manual path.
 */
export const PR_GATE_ACTIVE = false;
export const REQUIRED_STATUS = 'E2E Functional Gate';
export const TRIAL_STATUS = 'E2E PR Gate trial (not required)';
/** Names what the PR Gate runs. Raise it with its Journey set, steps or routing rule. */
export const PR_GATE_POLICY = 'pr-five-journeys-v2';

export const BUILD_STEP = 'Build the production-shaped subject';
const PR_JOURNEY_STEP = 'Run the bounded pull-request Journey set';
const FULL_JOURNEY_STEP = 'Run every admitted Journey';
export const JOURNEY_STEPS = [PR_JOURNEY_STEP, FULL_JOURNEY_STEP];
const CHECKOUT_STEPS = ['Check out exact source', 'Select exact Node', 'Require the selected immutable checkout'];
export const DOCUMENTATION_STEPS = ['Check documentation links', 'Check the complete difference for conflict and whitespace errors'];
const PREPARE_STEPS = ['Activate repository-pinned pnpm', 'Check supported host and closed inputs',
  'Restore optional verified Electron download cache', 'Restore exact declared inputs'];

/** What an exact-PR full occurrence must have completed, job by job and step by step. */
export const FULL_GATE_MANIFEST = [
  { name: FULL_GATE_RESOLVE_JOB,
    steps: ['Check out dispatched control source', 'Select exact Node', 'Bind the current same-repository head and base'] },
  ...GATE_PLATFORMS.map((label) => ({ name: `${FULL_JOURNEYS} (${label})`,
    steps: [...CHECKOUT_STEPS, ...PREPARE_STEPS, BUILD_STEP, FULL_JOURNEY_STEP], optional: ['Save verified Electron download for this occurrence'] })),
  { name: GATE_PUBLISH_JOB, publisher: true,
    steps: ['Check out dispatched control source', 'Select exact Node', 'Publish the actual same-run full Journey result for the current candidate'] },
];

/**
 * What the PR Gate's one Journey job must do for each scope of `change-scope.mjs`, and what it must
 * have left out. Reviewed prose still has its links and whole difference checked. A smaller product
 * set (#1848, #1849) replaces `product` here and in `PR_GATE_STEPS`, with a new policy version.
 */
const PRODUCT_STEPS = [...PREPARE_STEPS, BUILD_STEP, PR_JOURNEY_STEP];
const PR_SCOPES = {
  documentation: { journeys: null, steps: [...CHECKOUT_STEPS, ...DOCUMENTATION_STEPS], skipped: PRODUCT_STEPS },
  product: { journeys: PR_JOURNEYS, steps: [...CHECKOUT_STEPS, ...DOCUMENTATION_STEPS, ...PRODUCT_STEPS], skipped: [] },
};

/** The same for the automatic PR Gate, whose Journey job name ends in the identity its trusted route job computed. */
export function prGateManifest({ identity, scope }) {
  const { steps, skipped } = PR_SCOPES[scope];
  return [
    { name: PR_ROUTE_JOB,
      steps: ['Check out trusted control source', 'Select exact Node', 'Bind the woken head to its one open pull request'] },
    { name: `${PR_GATE_JOB} ${identity}`, steps, skipped },
    { name: PR_PUBLISH_JOB, publisher: true,
      steps: ['Check out trusted control source', 'Select exact Node', 'Publish the actual same-run result for the current candidate'] },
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
  return JSON.stringify({ policy: PR_GATE_POLICY, scope, journeys: PR_SCOPES[scope].journeys, pr, head, target, base, mergeBase });
}

/** The full SHA-256 of that record's UTF-8 text: what the job name carries and every reader recomputes. */
export function prGateIdentity(bound) {
  return createHash('sha256').update(prGateRecord(bound), 'utf8').digest('hex');
}

// What the runner itself adds around a job's own steps.
const RUNNER_STEP = /^(?:Set up job|Complete job|Post .+)$/u;

// GitHub's identities are positive integers; a caller may hold one as a number or as its text.
const IDENTITY = /^[1-9][0-9]*$/u;

/**
 * Whether one attempt of one run completed exactly the manifest: every job once under its own
 * identity, from this run, attempt and control commit, inside the attempt's own time and after the
 * job before it, its own steps in order, ended and successful, and the steps its scope leaves out
 * skipped. A re-run can give a carried job a new identity and attempt number, so only the times tell
 * it apart. While `publishing`, the asking publisher is itself in progress; a later consumer requires
 * it to have completed as well.
 */
export function occurrenceComplete({ run, jobs, manifest, publishing = false }) {
  if (!Number.isSafeInteger(run?.run_attempt) || run.run_attempt <= 0 || !Array.isArray(jobs) || jobs.length !== manifest.length ||
      !IDENTITY.test(String(run.id)) || jobs.some((job) => !IDENTITY.test(String(job.id))) ||
      new Set(jobs.map((job) => String(job.id))).size !== jobs.length) return false;
  const exactRun = { ...run, id: Number(run.id) };
  const current = publishing ? { runId: exactRun.id, attempt: run.run_attempt, controlSha: run.head_sha } : undefined;
  let previousEnd = utc(run.run_started_at);
  return manifest.every((expected) => {
    const named = jobs.filter((job) => job.name === expected.name);
    if (named.length !== 1) return false;
    const [job] = named;
    if (String(job.run_id) !== String(run.id) || job.run_attempt !== run.run_attempt || job.head_sha !== run.head_sha ||
        !(previousEnd <= utc(job.started_at))) return false;
    if (publishing && expected.publisher) return job.status === 'in_progress' && job.conclusion == null;
    previousEnd = utc(job.completed_at);
    if (!completedJobInAttempt(exactRun, { ...job, run_id: Number(job.run_id) }, current) || !requiredStepsInJob(job, expected.steps)) return false;
    const skipped = expected.skipped ?? [];
    const own = job.steps.filter((step) => !RUNNER_STEP.test(step.name) && !expected.optional?.includes(step.name));
    return own.map((step) => step.name).join('\n') === [...expected.steps, ...skipped].join('\n') &&
      job.steps.every((step) => step.status === 'completed' &&
        (skipped.includes(step.name) ? step.conclusion === 'skipped' : step.conclusion === 'success' || (step.conclusion === 'skipped' && !own.includes(step))));
  });
}

/** `completed` for a finished successful run, `publishing` for the attempt whose own publisher asks. */
function occurrencePhase(run, currentRun, currentAttempt) {
  if (run.status === 'completed' && run.conclusion === 'success') return 'completed';
  return run.status === 'in_progress' && run.conclusion == null && String(run.id) === String(currentRun) &&
    String(run.run_attempt) === String(currentAttempt) ? 'publishing' : null;
}

/**
 * The existing full Journey job, bound by a manually dispatched reviewed workflow revision to
 * an exact PR head/base. While publishing, only that same in-progress attempt may be read;
 * later consumers require the completed successful occurrence. No candidate output is authority,
 * and the caller always names the control commit it accepts.
 */
export function manualFullGatePassed({ run, jobs, pr, head, base, currentRun, currentAttempt, controlSha }) {
  if (!Number.isSafeInteger(pr) || pr <= 0 || !SHA.test(head ?? '') || !SHA.test(base ?? '') ||
      !SHA.test(controlSha ?? '') || run?.head_sha !== controlSha ||
      typeof run.head_branch !== 'string' || run.head_branch.trim() === '' ||
      run.path !== FULL_GATE_PATH || run.event !== 'workflow_dispatch' ||
      run.display_title !== fullGateRunTitle(pr, head, base)) return false;
  const phase = occurrencePhase(run, currentRun, currentAttempt);
  return phase !== null && occurrenceComplete({ run, jobs, manifest: FULL_GATE_MANIFEST, publishing: phase === 'publishing' });
}

/**
 * The automatic PR Gate: the default branch's own workflow, started by `workflow_run`. The upstream
 * wake run, its name, result and pull-request list are never evidence. The pull request, both ends,
 * target, merge base, scope, policy and Journey set are recomputed by the caller's own trusted reads
 * and must match the whole identity in the job name.
 */
export function automaticPrGatePassed({ run, jobs, repo, pr, head, target, base, mergeBase, scope, currentRun, currentAttempt, controlSha }) {
  if (!Number.isSafeInteger(pr) || pr <= 0 || !SHA.test(head ?? '') || !SHA.test(base ?? '') || !queueTarget(target) ||
      !Object.hasOwn(PR_SCOPES, scope ?? '') || !(mergeBase === null ? scope === 'product' : SHA.test(mergeBase ?? '')) ||
      !SHA.test(controlSha ?? '') || run?.head_sha !== controlSha || run.head_branch !== DEFAULT_BRANCH ||
      typeof repo !== 'string' || run.repository?.full_name !== repo || run.head_repository?.full_name !== repo ||
      run.path !== PR_GATE_PATH || run.event !== 'workflow_run' || run.display_title !== prGateRunTitle(head)) return false;
  const phase = occurrencePhase(run, currentRun, currentAttempt);
  return phase !== null && occurrenceComplete({ run, jobs,
    manifest: prGateManifest({ identity: prGateIdentity({ pr, head, target, base, mergeBase, scope }), scope }), publishing: phase === 'publishing' });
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
 * exact-PR path is evidence; `controlSha` is the control commit the caller accepts for that path.
 */
export function hostedGatePassed({ run, jobs, repo, pr, candidate, head, target, base, mergeBase, scope, controlSha, currentRun, candidateRefHead,
  active = PR_GATE_ACTIVE }) {
  if (!SHA.test(run?.head_sha ?? '') || run.repository?.full_name === undefined) return false;
  if (run.path === PR_GATE_PATH) {
    return active && candidate === head && automaticPrGatePassed({ run, jobs, repo, pr, head, target, base, mergeBase, scope, controlSha });
  }
  if (!active && candidate === head && manualFullGatePassed({ run, jobs, pr, head, base, controlSha })) return true;
  if (run.head_branch !== 'dev') return false;
  if (run.path === '.github/workflows/e2e-nightly.yml' && run.event === 'workflow_dispatch') {
    const gateJobs = jobs.filter((job) => GATE_PLATFORMS.some((label) => job.name.includes(`(${label})`)));
    return run.status === 'completed' && run.conclusion === 'success' &&
      run.display_title === `E2E Nightly Full Gate · ${candidate}` &&
      gateJobs.length === GATE_PLATFORMS.length &&
      GATE_PLATFORMS.every((label) => gateJobs.some((job) => job.name.includes(`(${label})`))) &&
      jobs.every((job) => job.status === 'completed' && job.conclusion === 'success');
  }
  if (run.path !== '.github/workflows/e2e-nightly-queue.yml' || !['schedule', 'workflow_dispatch'].includes(run.event) ||
      run.status !== 'in_progress' || String(run.id) !== String(currentRun) || candidateRefHead !== candidate) return false;
  const platformJobs = jobs.filter((job) => job.name.startsWith(`Candidate #${pr} / `) &&
    GATE_PLATFORMS.some((label) => job.name.endsWith(`(${label})`)));
  return platformJobs.length === GATE_PLATFORMS.length &&
    GATE_PLATFORMS.every((label) => platformJobs.some((job) => job.name.endsWith(`(${label})`))) &&
    platformJobs.every((job) => job.status === 'completed' && job.conclusion === 'success');
}
