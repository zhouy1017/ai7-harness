import {
  BUILD_STEP, CONTRACT_TOOL, FINAL_CONFIRM_STEPS, DOCUMENTATION_STEPS, journeyManifest, FULL_GATE_PATH, HOSTED_WINDOW, PR_GATE_ACTIVE, PR_GATE_JOB, PR_GATE_PATH,
  PR_PUBLISH_JOB, prPublisher, PR_ROUTE_JOB, SCENE_TOOL, TEST_STEPS,
  GATE_PUBLISH_JOB, FULL_GATE_RESOLVE_JOB, REQUIRED_STATUS, TRIAL_STATUS, automaticPrGatePassed, manualFullGatePassed,
  prGateIdentity, prGateManifest, prGateRecord, prGateRunTitle, queueTarget,
} from './release-authority.mjs';

// The automatic PR Gate's decisions: which pull request a wake is about, whether its checks must
// run, what its publisher may write, and why a Gate has no result. `queue.mjs` supplies `io`, the
// trusted reads and the one write, so the same decisions run offline against a double.

export const PR_WAKE_PATH = '.github/workflows/e2e-wake.yml';
const PR_WAKE_NAME = 'E2E PR Wake';
// Without any one of these a pull request can change and nothing wakes the Gate.
const PR_WAKE_TYPES = ['opened', 'reopened', 'ready_for_review', 'synchronize', 'edited'];
const PR_ROUTE_CONDITION = `\${{ github.event.workflow_run.event == 'pull_request' && github.event.workflow_run.path == '${PR_WAKE_PATH}' }}`;
/** Exactly what each job of the PR Gate may hold: less and it cannot answer, more and candidate code could. */
const PR_GATE_SCOPES = {
  route: { contents: 'read', 'pull-requests': 'read', actions: 'read' },
  gate: { contents: 'read' },
  result: { contents: 'read', 'pull-requests': 'read', actions: 'read', statuses: 'write' },
};
/**
 * The files that decide a PR Gate result: the workflow, the control's programs and scenes, the tests
 * and samples its contracts run, and the locked dependencies they run with. Two control commits agreeing
 * on these are one control.
 */
export const PR_CONTROL_PATHS = [PR_GATE_PATH, 'tools/', 'e2e/', 'tests/', 'config/', 'SampleBooks/',
  // Product modules the control's own programs load; `change-scope.test.ts` follows their imports.
  'src/shared/build-identity.ts', 'src/shared/data-root.ts', 'src/shared/network-denial.ts',
  'vitest.config.ts', 'tsconfig.json', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc', '.node-version'];
/** The programs the tested jobs start from the control. A control commit without one can pass nothing. */
export const CONTROL_TOOLS = [CONTRACT_TOOL, SCENE_TOOL, 'e2e/select-short.mjs', 'tools/ci/check-prose.mjs', 'tools/ci/reviewed.mjs', 'tools/ci/final.mjs', 'tools/ci/pr-evidence.mjs', 'e2e/run-short-ci.mjs', 'tools/check-docs.mjs', 'tools/bootstrap.mjs'];

// What each step of the PR Gate actually does, by the names its consumers require. A job proves its
// work by step names, so a name must keep its command. Automatic package caching stays off: a
// candidate's manifest must not choose what a job with the default branch's cache scope restores.
const checkoutOf = (ref, path) => ({ fault: 'gate-checkout', uses: 'actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803',
  with: { ref, ...(path === undefined ? {} : { path }), 'fetch-depth': '0', 'persist-credentials': 'false' } });
const nodeWith = (more) => ({ fault: 'gate-node-setup', uses: 'actions/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38',
  with: { 'node-version': '24.18.1', 'check-latest': 'false', 'package-manager-cache': 'false', ...more } });
const runs = (run, env = false) => ({ fault: 'gate-command', run, env });
const forProduct = (step) => ({ ...step, if: "${{ needs.route.outputs.scope == 'product' }}" });
// The tested source and the control that judges it are two checkouts side by side.
const inSubject = (run, env) => ({ ...runs(run, env), 'working-directory': 'subject' });
// Every program of the candidate runs without the files that set a later step's environment and path.
const CANDIDATE = 'env -u GITHUB_ENV -u GITHUB_PATH';
const SIDES = { CONTROL_SHA: '${{ github.workflow_sha }}', HEAD_SHA: '${{ needs.route.outputs.head }}' };
const controlSteps = (name, run) => ({ 'Check out trusted control source': checkoutOf('${{ github.workflow_sha }}'), 'Select exact Node': nodeWith({}), [name]: runs(run, true) });
const PR_GATE_STEPS = {
  route: controlSteps('Bind the woken head to its one open pull request',
    'node tools/nightly-queue.mjs pr-route --repo "$GITHUB_REPOSITORY" --head "$HEAD_SHA" --output "$GITHUB_OUTPUT"'),
  gate: {
    'Check out exact source': checkoutOf('${{ needs.route.outputs.head }}', 'subject'),
    'Check out the reviewed control': checkoutOf('${{ github.workflow_sha }}', 'control'),
    'Select exact Node': nodeWith({ architecture: 'x64' }),
    'Require the selected immutable checkout': runs(
      ['control', 'subject'].map((side) => `[[ "$(git -C ${side} rev-parse HEAD 'HEAD^{tree}')" == ` +
        { control: `"$CONTROL_SHA"$'\\n'"$CONTROL_TREE" ]]`, subject: `"$HEAD_SHA"$'\\n'"$HEAD_TREE" ]]` }[side]).join('\n'),
      { ...SIDES, CONTROL_TREE: '${{ needs.route.outputs.control_tree }}', HEAD_TREE: '${{ needs.route.outputs.head_tree }}' }),
    [DOCUMENTATION_STEPS[0]]: inSubject('node ../control/tools/ci/check-prose.mjs'),
    [DOCUMENTATION_STEPS[1]]: inSubject('git --no-pager diff --no-ext-diff --no-textconv --check "$BASE_SHA...$HEAD_SHA" > /dev/null', { BASE_SHA: '${{ needs.route.outputs.base }}', HEAD_SHA: SIDES.HEAD_SHA }),
    'Activate repository-pinned pnpm': forProduct({ ...runs('corepack enable\npnpm --version'), 'working-directory': 'control' }),
    'Restore the control dependencies': forProduct({
      ...runs('git fetch --quiet --no-tags --no-write-fetch-head --no-recurse-submodules --no-auto-maintenance origin 2f2d909c916f842afd5ba13f9a72ef9db8e1263a && pnpm run bootstrap'),
      'working-directory': 'control',
    }),
    'Run the fixed counterexamples and affected fast contracts': forProduct(inSubject(
      `${CANDIDATE} node ../control/${CONTRACT_TOOL} pr "$CONTROL_SHA" "$BASE_SHA" "$HEAD_SHA"`, { ...SIDES, BASE_SHA: '${{ needs.route.outputs.base }}' })),
    'Check supported host and closed inputs': forProduct(inSubject(`${CANDIDATE} pnpm run doctor`)),
    'Restore exact declared inputs': forProduct(inSubject(`${CANDIDATE} pnpm run bootstrap`)),
    'Check types, scripts and versions': forProduct(inSubject(`${CANDIDATE} pnpm run check > /dev/null 2>&1`)),
    [BUILD_STEP]: forProduct(inSubject(`${CANDIDATE} pnpm run build`)),
    'Run the one short desktop smoke': forProduct(inSubject(
      `node ../control/${SCENE_TOOL} pr-smoke ${HOSTED_WINDOW} "$CONTROL_SHA" "$CONTROL_TREE" "$HEAD_SHA" "$HEAD_TREE"`,
      { ...SIDES, CONTROL_TREE: '${{ needs.route.outputs.control_tree }}', HEAD_TREE: '${{ needs.route.outputs.head_tree }}' })),
  },
  result: controlSteps('Publish the actual same-run result for the current candidate',
    'node tools/nightly-queue.mjs pr-status --repo "$GITHUB_REPOSITORY" --head "$HEAD_SHA"'),
};
const PR_GATE_KEYS = ['name', 'run-name', 'on', 'permissions', 'jobs'];
const PR_GATE_JOB_KEYS = ['name', 'needs', 'if', 'runs-on', 'timeout-minutes', 'permissions', 'outputs', 'concurrency', 'env', 'steps'];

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
  const ends = { pr: pull.number, head, target: pull.base.ref, base: pull.base.sha };
  const change = io.changeScope(ends);
  if (!SHA.test(change.mergeBase ?? '')) return { decision: 'refuse', reason: 'incomplete-diff' };
  const bound = { ...ends, mergeBase: change.mergeBase, scope: change.scope };
  return { decision: 'run', reason: 'new-candidate', ...bound, scopeReason: change.reason, record: prGateRecord(bound), identity: prGateIdentity(bound) };
}

// Finds the job only; what it proves is decided by its whole name.
const journeyJob = (jobs) => jobs.find((job) => (/^J-\d/u.test(job.name) || job.name.startsWith(`${PR_GATE_JOB} `)) && job.conclusion !== 'skipped');
const publisherJob = (jobs) => jobs.find((job) => ([PR_PUBLISH_JOB, GATE_PUBLISH_JOB].includes(job.name) || /^Docs exempt [a-f0-9]{64}$/u.test(job.name)) && job.conclusion !== 'skipped');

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
    const exempt = current.scope === 'documentation';
    const tested = exempt ? publisherJob(jobs) : journeyJob(jobs);
    if (tested === undefined || tested.name !== (exempt ? prPublisher(current) : `${PR_GATE_JOB} ${current.identity}`)) return false;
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

/** Who wrote the required status a head shows now, for a person to see a result that is not this Gate's. */
export function requiredStatusWriter({ statuses, occurrences }) {
  const latest = statuses.find((status) => status.context === REQUIRED_STATUS);
  if (latest === undefined) return 'absent';
  const run = Number(/\/actions\/runs\/([1-9][0-9]*)$/u.exec(latest.target_url ?? '')?.[1]);
  const writer = occurrences.find((occurrence) => occurrence.run === run);
  return `${latest.state}/${writer === undefined ? 'unknown-writer' : `${writer.workflow === PR_GATE_PATH ? 'automatic' : 'manual'}/${writer.state}`}`;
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
  let exempt = false;
  return publishSettled(() => {
    const current = resolveCandidate(io, repo, head);
    if (current.decision !== 'run') return false;
    exempt = current.scope === 'documentation';
    if (!io.currentControl(controlSha)) return false;
    const { run, jobs } = io.settledOccurrence(runId);
    return automaticPrGatePassed({ run, jobs, repo, ...current, currentRun: runId, currentAttempt: attempt, controlSha });
  }, (passed) => io.publish(head, context, passed, exempt));
}

// ---- Outside the workflows: why a pull request has no Gate result ----------------------------

// No YAML parser is a dependency. These read only the block style this repository writes; `null` means
// a value is there in a form they do not read, which is reported as unverified and never as sound.
const meaningfulLines = (text) => text.split('\n').map((line) => line.trimEnd()).filter((line) => !/^\s*(?:#.*)?$/u.test(line));
const withoutNote = (value) => value.replace(/(?:^|\s+)#.*$/u, '').trim();
const unquoted = (value) => value.replace(/^(['"])(.*)\1$/u, '$2');

/** The one `key:` at this depth: its inline value and the lines nested under it. `undefined` when absent. */
function entryAt(lines, depth, key) {
  const opens = `${' '.repeat(depth)}${key}:`;
  const starts = lines.flatMap((line, index) => (line === opens || line.startsWith(`${opens} `) ? [index] : []));
  if (starts.length === 0) return undefined;
  const nested = lines.slice(starts[0] + 1);
  const end = nested.findIndex((line) => !line.startsWith(' '.repeat(depth + 1)));
  return { once: starts.length === 1, inline: withoutNote(lines[starts[0]].slice(opens.length)), depth: depth + 2, nested: end === -1 ? nested : nested.slice(0, end) };
}

/** An entry's plain names, from `- name` lines or `[name, name]`. */
function listOf(entry) {
  if (entry === undefined) return [];
  if (!entry.once) return null;
  const inline = /^\[(.*)\]$/u.exec(entry.inline);
  if (entry.inline !== '' && (inline === null || entry.nested.length > 0)) return null;
  const items = inline !== null ? inline[1].split(',').map((item) => item.trim())
    : entry.nested.map((line) => (line.startsWith(`${' '.repeat(entry.depth)}- `) ? withoutNote(line.slice(entry.depth + 2)) : ''));
  const names = items.map(unquoted);
  return names.every((name) => /^[A-Za-z0-9_][A-Za-z0-9_ ./-]*$/u.test(name)) ? names : null;
}

/** A `permissions:` entry as `scope: level` text in a fixed order. */
function scopesOf(entry) {
  if (entry === undefined) return '';
  const scopes = entry.nested.map((line) => /^([a-z-]+): (read|write|none)$/u.exec(withoutNote(line)));
  if (!entry.once || entry.inline !== '' || scopes.includes(null)) return null;
  return scopes.map(([, scope, level]) => `${scope}: ${level}`).sort().join();
}

/** The keys nested directly under an entry. */
const keysOf = (entry) => entry.nested.flatMap((line) => new RegExp(`^ {${entry.depth}}([A-Za-z_-]+):`, 'u').exec(line)?.[1] ?? []);

/** An entry's one value: plain or quoted text, or a `>-` or `|` block. */
function valueOf(entry) {
  if (entry === undefined || !entry.once) return null;
  const block = { '>-': ' ', '|': '\n' }[entry.inline];
  if (block !== undefined) return entry.nested.map((line) => line.trim()).join(block);
  return entry.nested.length > 0 || /^[&*!|>{[]/u.test(entry.inline) ? null : unquoted(entry.inline);
}

/** Whether a step does what its name is required to do: `null`, its own fault, or unverified. */
function stepFault(lines, expected) {
  const known = ['uses', 'with', 'run', 'if', 'working-directory'];
  const others = keysOf({ depth: 8, nested: lines }).filter((key) => !known.includes(key));
  const shell = entryAt(lines, 8, 'shell');
  if (others.some((key) => !(['id', 'shell'].includes(key) || (key === 'env' && expected.env))) || (shell !== undefined && valueOf(shell) !== 'bash')) return 'gate-unverified';
  for (const key of ['uses', 'run', 'if', 'working-directory']) {
    const entry = entryAt(lines, 8, key);
    const value = entry === undefined ? undefined : valueOf(entry);
    if (value === null) return 'gate-unverified';
    // A condition the contract does not know could leave the step out.
    if (value !== expected[key]) return key === 'if' && expected.if === undefined ? 'gate-unverified' : expected.fault;
  }
  // A control step's values are its own job's; the ones a tested command receives are fixed here.
  for (const key of typeof expected.env === 'object' ? ['with', 'env'] : ['with']) {
    const fault = settingsFault(entryAt(lines, 8, key), expected[key], expected.fault);
    if (fault !== null) return fault;
  }
  return null;
}

function settingsFault(settings, expected, fault) {
  if (settings === undefined) return expected === undefined ? null : fault;
  const keys = keysOf(settings);
  const values = keys.map((key) => valueOf(entryAt(settings.nested, settings.depth, key)));
  if (!settings.once || settings.inline !== '' || values.includes(null) || keys.length !== settings.nested.length) return 'gate-unverified';
  return keys.length === Object.keys(expected ?? {}).length && keys.every((key, index) => expected[key] === values[index]) ? null : fault;
}

/** Whether every step of the PR Gate still does its work, as far as this repository's fixed form tells. */
function gateStepFaults(lines) {
  const jobs = entryAt(lines, 0, 'jobs');
  const faults = keysOf({ depth: 0, nested: lines }).every((key) => PR_GATE_KEYS.includes(key)) ? [] : ['gate-unverified'];
  for (const [id, expected] of Object.entries(PR_GATE_STEPS)) {
    const job = jobs && entryAt(jobs.nested, 2, id);
    // A missing job or step is the manifest's to report.
    if (job === undefined) continue;
    if (keysOf(job).some((key) => !PR_GATE_JOB_KEYS.includes(key))) faults.push('gate-unverified');
    const listed = entryAt(job.nested, 4, 'steps')?.nested ?? [];
    const starts = listed.flatMap((line, index) => (/^ {6}- /u.test(line) ? [index] : []));
    starts.forEach((start, at) => {
      const name = /^ {6}- name: (.+)$/u.exec(listed[start])?.[1];
      if (name === undefined) faults.push('gate-unverified');
      else if (Object.hasOwn(expected, name)) faults.push(stepFault(listed.slice(start + 1, starts[at + 1]), expected[name]));
    });
  }
  return [...new Set(faults)].filter((fault) => fault !== null);
}

/** Whether every change to a pull request that matters still sends the wake. */
function wakeTriggerFault(lines) {
  const event = entryAt(entryAt(lines, 0, 'on').nested, 2, 'pull_request');
  const types = listOf(entryAt(event.nested, 4, 'types'));
  // Any other filter could hold a wake back.
  if (types === null || event.inline !== '' || keysOf(event).some((key) => !['branches-ignore', 'types'].includes(key)) ||
      listOf(entryAt(event.nested, 4, 'branches-ignore'))?.join() !== 'main') return 'wake-unverified';
  return PR_WAKE_TYPES.every((type) => types.includes(type)) ? null : 'wake-types';
}

/** What else the Gate needs in order to start on a finished wake and to answer. */
function gateTriggerFaults(lines) {
  const event = entryAt(entryAt(lines, 0, 'on').nested, 2, 'workflow_run');
  const jobs = entryAt(lines, 0, 'jobs');
  const job = (id) => jobs && entryAt(jobs.nested, 2, id);
  const faults = [];
  const upstream = listOf(entryAt(event.nested, 4, 'workflows'));
  const types = listOf(entryAt(event.nested, 4, 'types'));
  if (upstream === null || types === null || keysOf(event).some((key) => !['workflows', 'types'].includes(key))) faults.push('gate-unverified');
  else {
    if (upstream.join() !== PR_WAKE_NAME) faults.push('gate-event');
    if (types.join() !== 'completed') faults.push('gate-types');
  }
  const route = job('route');
  const condition = route && entryAt(route.nested, 4, 'if');
  const written = condition && [condition.inline.replace(/^>-$/u, ''), ...condition.nested].join(' ').replace(/\s+/gu, ' ').trim();
  if (written !== PR_ROUTE_CONDITION) {
    const path = /workflow_run\.path == '([^']*)'/u.exec(written ?? '')?.[1];
    faults.push(path !== undefined && path !== PR_WAKE_PATH ? 'gate-wake-path' : 'gate-unverified');
  }
  for (const [id, expected] of Object.entries(PR_GATE_SCOPES)) {
    const held = job(id);
    const scopes = held === undefined ? '' : scopesOf(entryAt(held.nested, 4, 'permissions'));
    if (scopes === null) faults.push('gate-unverified');
    else if (scopes !== Object.entries(expected).map(([scope, level]) => `${scope}: ${level}`).sort().join()) faults.push('gate-permissions');
  }
  return [...new Set(faults)];
}

/** The jobs and own steps of one of this repository's workflow files. */
export function workflowOutline(text) {
  const outline = { name: null, events: [], permissions: null, jobs: [] };
  let section = null;
  for (const line of meaningfulLines(text)) {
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
    if (job === undefined) continue;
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

// Check both sides of the reusable workflow call. A correct job list alone cannot
// detect a grant restored after the manual publisher was retired.
function finalPermissionsMatch(text, expected) {
  const jobs = entryAt(meaningfulLines(text), 0, 'jobs');
  if (!jobs?.once || jobs.inline !== '') return false;
  return Object.entries(expected).every(([id, scopes]) => {
    const job = entryAt(jobs.nested, jobs.depth, id);
    return job?.once && job.inline === '' &&
      scopesOf(entryAt(job.nested, job.depth, 'permissions')) === scopes;
  });
}

/** Why the workflow files at one commit could not produce a result, as closed names. Each text may be `null`. */
export function workflowFaults({ wake, gate, full, queue }) {
  const faults = [];
  const wakeOutline = wake === null ? null : workflowOutline(wake);
  if (wakeOutline === null) faults.push('wake-absent');
  else {
    if (wakeOutline.name !== PR_WAKE_NAME) faults.push('wake-name');
    if (wakeOutline.events.length === 0 || wakeOutline.jobs.length === 0) faults.push('wake-unverified');
    else if (wakeOutline.events.join() !== 'pull_request') faults.push('wake-event');
    else faults.push(...[wakeTriggerFault(meaningfulLines(wake))].filter((fault) => fault !== null));
    if (wakeOutline.permissions !== '{}') faults.push('wake-permissions');
  }
  if (gate === null) faults.push('gate-absent');
  else {
    const outline = workflowOutline(gate);
    if (outline.events.includes('pull_request_target')) faults.push('gate-event-blocked-by-github');
    else if (outline.events.length === 0) faults.push('gate-unverified');
    else if (outline.events.join() !== 'workflow_run') faults.push('gate-event');
    else faults.push(...new Set([...gateTriggerFaults(meaningfulLines(gate)), ...gateStepFaults(meaningfulLines(gate))]));
    const manifest = prGateManifest({ identity: '${{ needs.route.outputs.identity }}', scope: 'product' });
    manifest.at(-1).name = "${{ needs.route.outputs.scope == 'documentation' && format('Docs exempt {0}', needs.route.outputs.identity) || 'Publish automatic PR Gate result' }}";
    if (manifestDrift(outline, manifest) || !gate.includes("    if: ${{ needs.route.outputs.decision == 'run' && needs.route.outputs.scope == 'product' }}")) faults.push('gate-manifest');
  }
  if (full === null) faults.push('full-gate-absent');
  else {
    const ref = '${{ inputs.ref }}';
    const fullJobs = journeyManifest('', ref, true, ['${{ matrix.journey }}']).map(job => ({ name: job.name, steps: job.order }));
    fullJobs.push({ name: 'Confirm final dev ' + ref, steps: FINAL_CONFIRM_STEPS });
    const expected = [
      '      journeys: ${{ steps.plan.outputs.journeys }}',
      '        run: node tools/ci/desktop.mjs plan',
      '      fail-fast: false',
      '        journey: ${{ fromJSON(needs.resolve.outputs.journeys) }}',
      '          JOURNEY: ${{ matrix.journey }}',
      '        run: env -u GITHUB_ENV -u GITHUB_PATH node ../control/tools/ci/desktop.mjs journey "$JOURNEY" "$CONTROL_SHA" "$SELECTED_REF"',
    ];
    const lines = meaningfulLines(full);
    if (manifestDrift(workflowOutline(full), fullJobs) || expected.some(value => lines.filter(line => line === value).length !== 1) ||
        lines.some(line => /^ +(?:continue-on-error|exclude|include):/u.test(line))) faults.push('full-gate-manifest');
  }
  if (PR_GATE_ACTIVE) {
    if (full != null && !finalPermissionsMatch(full, {
      resolve: 'contents: read,pull-requests: read', full: 'contents: read', confirm: 'actions: read,contents: read',
    })) faults.push('full-gate-permissions');
    if (queue == null) faults.push('queue-absent');
    else if (!finalPermissionsMatch(queue, { dev: 'actions: read,contents: read,pull-requests: read' })) {
      faults.push('final-call-permissions');
    }
  }
  return faults;
}

const FULL_TITLE = /^E2E Nightly Full Gate · ([a-f0-9]{40}) · PR ([1-9][0-9]*) · ([a-f0-9]{40})$/u;

const PR_JOB_NAME = new RegExp(`^${PR_GATE_JOB.replace(/[()]/gu, '\\$&')} [a-f0-9]{64}$`, 'u');

/** The one state of one Gate run for `head`, from its run, jobs, steps and the statuses it wrote. Not an authority. */
export function diagnoseOccurrence({ run, jobs, statuses, repo, current, active = PR_GATE_ACTIVE }) {
  if (run.status !== 'completed') return run.status === 'in_progress' ? 'in-progress' : 'queued';
  if (run.conclusion === 'startup_failure') return 'startup-failure';
  const full = run.path === FULL_GATE_PATH ? FULL_TITLE.exec(run.display_title ?? '') : null;
  const windows = full ? jobs.filter(job => /^Windows J-\d{2} [a-f0-9]{40}$/u.test(job.name)) : [];
  // A successful first sibling says nothing about later failures.
  const tested = windows.find(job => job.conclusion !== 'success') ?? windows[0] ?? journeyJob(jobs);
  const publisher = publisherJob(jobs);
  const entry = jobs.find((job) => [PR_ROUTE_JOB, FULL_GATE_RESOLVE_JOB].includes(job.name) ||
    (full && job.name === 'Plan Windows Journeys ' + full[1]));
  if (run.conclusion === 'cancelled' || tested?.conclusion === 'cancelled') return 'cancelled';
  if (entry !== undefined && entry.conclusion !== 'success') return 'control-failure';
  if (tested !== undefined && tested.conclusion !== 'success') {
    const failed = tested.steps?.find((step) => !['success', 'skipped'].includes(step.conclusion))?.name;
    return DOCUMENTATION_STEPS.includes(failed) ? 'documentation-failure' : failed === BUILD_STEP ? 'build-failure' : TEST_STEPS.includes(failed) ? 'test-failure' : 'preparation-failure';
  }
  const bound = full === null ? current : { pr: Number(full[2]), head: full[1], base: full[3] };
  // A name without a whole identity proves nothing about any candidate, this one included.
  if (full === null && tested !== undefined && !PR_JOB_NAME.test(tested.name)) return 'evidence-incomplete';
  const isCurrent = full === null ? tested?.name === `${PR_GATE_JOB} ${current.identity}`
    : bound.pr === current.pr && bound.head === current.head && bound.base === current.base;
  if (tested !== undefined && !isCurrent) return 'candidate-moved';
  if (run.conclusion === 'success') {
    if (tested === undefined && publisher === undefined) return 'nothing-to-test';
    if (run.path !== FULL_GATE_PATH) return automaticPrGatePassed({ run, jobs, repo, ...current, controlSha: run.head_sha })
      ? (current.scope === 'documentation' ? 'documentation-exempt' : 'passed') : 'evidence-incomplete';
    // A manual run, with the publisher it once had or without, is a diagnosis once the automatic path is in force.
    const complete = [true, false].some((publisher) => manualFullGatePassed({ run, jobs, ...bound, controlSha: run.head_sha, publisher }));
    return !complete ? 'evidence-incomplete' : active ? 'manual-diagnosis-passed' : 'passed';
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
