import {
  BUILD_STEP, FULL_GATE_MANIFEST, FULL_GATE_PATH, JOURNEY_STEPS, PR_GATE_ACTIVE, PR_GATE_JOB, PR_GATE_PATH, PR_PUBLISH_JOB, PR_ROUTE_JOB,
  GATE_PUBLISH_JOB, FULL_GATE_RESOLVE_JOB, REQUIRED_STATUS, TRIAL_STATUS, automaticPrGatePassed, manualFullGatePassed,
  prGateIdentity, prGateManifest, prGateRecord, prGateRunTitle, queueTarget,
} from './release-authority.mjs';

// The automatic PR Gate's decisions: which pull request a wake is about, whether its Journeys must
// run, what its publisher may write, and why a Gate has no result. `queue.mjs` supplies `io`, the
// trusted reads and the one write, so the same decisions run offline against a double.

export const PR_WAKE_PATH = '.github/workflows/e2e-wake.yml';
const PR_WAKE_NAME = 'E2E PR Wake';
/** The files that decide a PR Gate result. Two control commits agreeing on these are one control. */
export const PR_CONTROL_PATHS = [PR_GATE_PATH, 'tools/ci/', 'tools/nightly-queue.mjs'];

const SHA = /^[a-f0-9]{40}$/u;
// How long a route waits for an older occurrence of the same head to show which candidate it took.
const BINDING_ATTEMPTS = 7;
const BINDING_PAUSE_MS = 10_000;

/**
 * The one open pull request whose current head this is. A status belongs to a commit, so a head two
 * pull requests share has no single result. `refuse` publishes a failure; `ignore` publishes nothing.
 */
export function resolveCandidate(io, repo, head) {
  const matches = io.openPulls().filter((pull) => pull.head?.sha === head);
  if (matches.length === 0) return { decision: 'ignore', reason: 'no-open-pull-request-at-head' };
  if (matches.length > 1) return { decision: 'refuse', reason: 'head-shared-by-pull-requests' };
  const [pull] = matches;
  if (pull.head.repo?.full_name !== repo) return { decision: 'refuse', reason: 'fork-head' };
  if (pull.base?.repo?.full_name !== repo || !queueTarget(pull.base.ref)) return { decision: 'ignore', reason: 'unsupported-target' };
  if (pull.draft !== false) return { decision: 'ignore', reason: 'draft' };
  if (!SHA.test(pull.base.sha ?? '') || io.branchTip(pull.base.ref) !== pull.base.sha) return { decision: 'refuse', reason: 'target-moved' };
  const bound = { pr: pull.number, head, target: pull.base.ref, base: pull.base.sha };
  return { decision: 'run', reason: 'new-candidate', ...bound, record: prGateRecord(bound), identity: prGateIdentity(bound) };
}

// Finds the job only; what it proves is decided by its whole name.
const journeyJob = (jobs) => jobs.find((job) => (/^J-\d/u.test(job.name) || job.name.startsWith(`${PR_GATE_JOB} `)) && job.conclusion !== 'skipped');
const publisherJob = (jobs) => jobs.find((job) => [PR_PUBLISH_JOB, GATE_PUBLISH_JOB].includes(job.name) && job.conclusion !== 'skipped');

/**
 * Whether the latest other occurrence that acted on this head already took this exact candidate:
 * still testing it, tested it and failed, or passed it. Only the latest counts, because a status is
 * per commit and a retarget in between replaced the earlier one. A cancelled or unpublished
 * occurrence covers nothing. A finished result is reused only under the identical control commit; an
 * unfinished one is left running while the control's own files are unchanged.
 */
export function candidateCovered(io, { repo, current, controlSha, runId }) {
  for (let asked = 1; ; asked += 1) {
    const occurrences = io.recentOccurrences()
      .filter((run) => run.event === 'workflow_run' && run.head_branch === 'dev' && String(run.id) !== String(runId) &&
        run.display_title === prGateRunTitle(current.head))
      .sort((left, right) => Date.parse(right.run_started_at) - Date.parse(left.run_started_at) || right.id - left.id)
      .map((run) => io.occurrence(run.id));
    const undecided = occurrences.some(({ run, jobs }) => run.status !== 'completed' && run.id < Number(runId) &&
      journeyJob(jobs) === undefined && publisherJob(jobs) === undefined);
    if (undecided && asked < BINDING_ATTEMPTS) {
      io.pause(BINDING_PAUSE_MS);
      continue;
    }
    const latest = occurrences.find(({ jobs }) => journeyJob(jobs) !== undefined || publisherJob(jobs) !== undefined);
    if (latest === undefined) return false;
    const { run, jobs } = latest;
    const tested = journeyJob(jobs);
    if (tested === undefined || tested.name !== `${PR_GATE_JOB} ${current.identity}`) return false;
    if (run.status !== 'completed') {
      return io.sameControl(run.head_sha, controlSha) && (tested.status !== 'completed' || ['success', 'failure'].includes(tested.conclusion));
    }
    return run.head_sha === controlSha &&
      (tested.conclusion === 'failure' || automaticPrGatePassed({ run, jobs, repo, ...current, controlSha }));
  }
}

/** What the route job decides. An explicit re-run always runs: the person asked for this candidate again. */
export function routePullRequest(io, { repo, head, controlSha, runId, attempt }) {
  const current = resolveCandidate(io, repo, head);
  if (current.decision === 'run' && Number(attempt) === 1 && candidateCovered(io, { repo, current, controlSha, runId })) {
    return { ...current, decision: 'ignore', reason: 'candidate-already-covered' };
  }
  return current;
}

/**
 * Publish, then read everything once more: a head or base can move while the status is being written,
 * and neither a moved candidate nor a failed second read may leave the success standing.
 */
export function publishSettled(evaluate, publish) {
  let first;
  try {
    first = evaluate();
  } catch (error) {
    publish(false);
    throw error;
  }
  publish(first);
  let settled = false;
  try {
    settled = first && evaluate();
  } finally {
    if (settled !== first) publish(settled);
  }
  return settled;
}

/** What the publisher job writes for the route's decision. Returns whether the candidate passed. */
export function publishPullRequest(io, { repo, head, decision, controlSha, runId, attempt, active = PR_GATE_ACTIVE }) {
  const context = active ? REQUIRED_STATUS : TRIAL_STATUS;
  if (decision !== 'run') {
    // Refused, or the route job never answered. A wake about nothing, or about a candidate another
    // occurrence holds, must not replace that occurrence's status.
    const current = routePullRequest(io, { repo, head, controlSha, runId, attempt });
    if (current.decision !== 'ignore') io.publish(head, context, false);
    return false;
  }
  return publishSettled(() => {
    const current = resolveCandidate(io, repo, head);
    if (current.decision !== 'run') return false;
    // The Journey job's name carries the identity the route took; this compares it with the one read now.
    const { run, jobs } = io.settledOccurrence(runId);
    return automaticPrGatePassed({ run, jobs, repo, ...current, currentRun: runId, currentAttempt: attempt, controlSha });
  }, (passed) => io.publish(head, context, passed));
}

// ---- Outside the workflows: why a pull request has no Gate result ----------------------------

/** The jobs and own steps of one of this repository's workflow files, read as text: no YAML parser is a dependency. */
export function workflowOutline(text) {
  const outline = { name: null, events: [], permissions: null, jobs: [] };
  let section = null;
  for (const line of text.replace(/\r\n/gu, '\n').split('\n')) {
    const top = /^([a-z-]+):\s*(.*)$/u.exec(line);
    if (top !== null) {
      section = top[1];
      if (section === 'name') outline.name = top[2];
      if (section === 'permissions') outline.permissions = top[2];
      continue;
    }
    const second = /^ {2}([a-z_-]+):/u.exec(line);
    if (section === 'on' && second !== null) outline.events.push(second[1]);
    if (section !== 'jobs') continue;
    if (second !== null) outline.jobs.push({ id: second[1], name: null, steps: [] });
    const job = outline.jobs.at(-1);
    const named = /^ {4}name: (.+)$/u.exec(line);
    if (named !== null) job.name = named[1];
    const step = /^ {6}- name: (.+)$/u.exec(line);
    if (step !== null) job.steps.push(step[1]);
  }
  return outline;
}

/** Whether a workflow file and the manifest its consumers require still name the same jobs and steps. */
function manifestDrift(outline, manifest) {
  return outline.jobs.length !== manifest.length || manifest.some((expected, index) => {
    const job = outline.jobs[index];
    const own = job.steps.filter((step) => !expected.optional?.includes(step));
    return job.name !== expected.name || own.join('\n') !== expected.steps.join('\n');
  });
}

/** Why the workflow files at one commit could not produce a result, as closed names. Each text may be `null`. */
export function workflowFaults({ wake, gate, full }) {
  const faults = [];
  const wakeOutline = wake === null ? null : workflowOutline(wake);
  if (wakeOutline === null) faults.push('wake-absent');
  else {
    if (wakeOutline.name !== PR_WAKE_NAME) faults.push('wake-name');
    if (wakeOutline.events.join() !== 'pull_request') faults.push('wake-event');
    if (wakeOutline.permissions !== '{}') faults.push('wake-permissions');
  }
  if (gate === null) faults.push('gate-absent');
  else {
    const outline = workflowOutline(gate);
    if (outline.events.includes('pull_request_target')) faults.push('gate-event-blocked-by-github');
    else if (outline.events.join() !== 'workflow_run' || !gate.includes(`    workflows:\n      - ${PR_WAKE_NAME}\n`)) faults.push('gate-event');
    if (manifestDrift(outline, prGateManifest('${{ needs.route.outputs.identity }}'))) faults.push('gate-manifest');
  }
  if (full === null) faults.push('full-gate-absent');
  else if (manifestDrift(workflowOutline(full.replace('(${{ matrix.label }})', '(Windows Server 2025 x64 CI)')), FULL_GATE_MANIFEST)) {
    faults.push('full-gate-manifest');
  }
  return faults;
}

const FULL_TITLE = /^E2E Nightly Full Gate · ([a-f0-9]{40}) · PR ([1-9][0-9]*) · ([a-f0-9]{40})$/u;

const PR_JOB_NAME = new RegExp(`^${PR_GATE_JOB.replace(/[()]/gu, '\\$&')} [a-f0-9]{64}$`, 'u');

/** The one state of one Gate run for `head`, from its run, jobs, steps and the statuses it wrote. Not an authority. */
export function diagnoseOccurrence({ run, jobs, statuses, repo, current }) {
  if (run.status !== 'completed') return run.status === 'in_progress' ? 'in-progress' : 'queued';
  if (run.conclusion === 'startup_failure') return 'startup-failure';
  const tested = journeyJob(jobs);
  const publisher = publisherJob(jobs);
  const entry = jobs.find((job) => [PR_ROUTE_JOB, FULL_GATE_RESOLVE_JOB].includes(job.name));
  if (run.conclusion === 'cancelled' || tested?.conclusion === 'cancelled') return 'cancelled';
  if (entry !== undefined && entry.conclusion !== 'success') return 'control-failure';
  if (tested !== undefined && tested.conclusion !== 'success') {
    const failed = tested.steps?.find((step) => !['success', 'skipped'].includes(step.conclusion))?.name;
    return failed === BUILD_STEP ? 'build-failure' : JOURNEY_STEPS.includes(failed) ? 'test-failure' : 'preparation-failure';
  }
  const full = FULL_TITLE.exec(run.display_title ?? '');
  const bound = full === null ? current : { pr: Number(full[2]), head: full[1], base: full[3] };
  // A name without a whole identity proves nothing about any candidate, this one included.
  if (full === null && tested !== undefined && !PR_JOB_NAME.test(tested.name)) return 'evidence-incomplete';
  const isCurrent = full === null ? tested?.name === `${PR_GATE_JOB} ${current.identity}`
    : bound.pr === current.pr && bound.head === current.head && bound.base === current.base;
  if (tested !== undefined && !isCurrent) return 'candidate-moved';
  if (run.conclusion === 'success') {
    if (tested === undefined && publisher === undefined) return 'nothing-to-test';
    return (run.path === FULL_GATE_PATH
      ? manualFullGatePassed({ run, jobs, ...bound, controlSha: run.head_sha })
      : automaticPrGatePassed({ run, jobs, repo, ...current, controlSha: run.head_sha })) ? 'passed' : 'evidence-incomplete';
  }
  if (tested === undefined) return publisher === undefined ? 'evidence-incomplete' : 'refused';
  // The tests passed and the publisher did not. It writes a failure when it refuses, so no status of
  // this run, or a success it could not complete, is a failed write.
  const written = statuses.filter((status) => status.target_url?.endsWith(`/actions/runs/${run.id}`));
  return written[0]?.state === 'failure' ? 'candidate-moved' : 'status-write-failure';
}

/** Why no automatic run exists for the current head. */
export function diagnoseAbsence({ pull, faults, wakeRuns }) {
  if (pull.state !== 'open') return 'not-triggered/pull-request-closed';
  if (faults.includes('gate-event-blocked-by-github')) return 'not-triggered/gate-event-blocked-by-github';
  if (faults.some((fault) => fault.startsWith('gate-'))) return 'not-triggered/gate-configuration';
  if (wakeRuns.length === 0) {
    return pull.mergeable === false ? 'not-triggered/merge-conflict' : 'not-triggered/no-wake-run';
  }
  if (wakeRuns.some((run) => run.conclusion === 'startup_failure')) return 'not-triggered/wake-startup-failure';
  return wakeRuns.some((run) => run.status === 'completed') ? 'not-triggered/wake-without-gate-run' : 'queued/wake';
}
