import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import {
  FULL_GATE_PATH, PR_GATE_ACTIVE, PR_GATE_PATH, QUEUE_PATH, REQUIRED_STATUS, candidateIdentity, candidateRecord, queueTarget, hostedGatePassed, manualFullGatePassed,
  prGateIdentity, prGateRecord,
} from './release-authority.mjs';
import { verifyReview } from './reviewed.mjs';
import { requiredPrPassed } from './pr-evidence.mjs';
import { mayMergeAfter } from './final.mjs';
import { planCandidate } from './candidate-plan.mjs';
import { readChangeScope } from './change-scope.mjs';
import {
  CONTROL_TOOLS, PR_CONTROL_PATHS, PR_WAKE_PATH, diagnoseAbsence, diagnoseOccurrence, publishPullRequest, publishSettled,
  requiredStatusWriter, resolveCandidate, routePullRequest, workflowFaults,
} from './pr-gate.mjs';

// The nightly merge queue of ADR 0081: the scheduled orchestrator lists the candidates, builds the
// tree each one would land, and merges the ones that passed what `candidate-plan.mjs` asks of them. Every pull-request-touching
// step of the two workflows runs through this file, so the same code is rehearsed locally with
// `--dry-run`. It is CI and developer infrastructure, never a product surface.

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

/** The Owner-reserved exclusions of ADR 0081 §4, stated as paths so the Owner can widen them. */
export const OWNER_RESERVED_ADR_PREFIX = 'docs/adr/';
export const OWNER_RESERVED_POLICY_PREFIX = 'docs/policies/';

/**
 * What decides a candidate's checks, its result, the freeze, a package or a release (#1849). The queue
 * would otherwise let a candidate merge the rules that admit the next one, so a person merges these.
 * The scripts of `package.json` name the commands of the tested jobs and count as well.
 */
export const CONTROL_PREFIXES = ['.github/', 'tools/', 'e2e/short-', 'tests/support/', 'SampleBooks/'];
export const CONTROL_FILES = ['e2e/controller.mjs', 'e2e/dispatch-chooser.mjs', 'e2e/readiness-trace.mjs', 'e2e/run-all.mjs', 'e2e/run-gate.mjs', 'e2e/run-short.mjs',
  'e2e/run-short-ci.mjs', 'e2e/select-short.mjs', 'src/shared/build-identity.ts', 'src/shared/data-root.ts', 'src/shared/network-denial.ts',
  'config/dependency-artifacts.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc', '.node-version', 'vitest.config.ts', 'tsconfig.json'];
const MANIFEST = 'package.json';

const MERGEABLE = 'MERGEABLE';
const UNKNOWN = 'UNKNOWN';
const DEV = 'dev';
// How long the listing waits for GitHub to answer what it asked. Four more listings over about
// half a minute: enough for an ordinary answer, far short of delaying the night.
const MERGEABILITY_ATTEMPTS = 5;
const MERGEABILITY_PAUSE_MS = 7_000;
const STEP_READS = 5;
const STEP_PAUSE_MS = 3_000;
// An ADR declares its status either in frontmatter (`status: accepted`) or in an inline heading
// (`Status: **accepted** — …`), and only the one word before any prose decides the reservation.
const ADR_STATUS_LINE = /^status:\s*(.+?)\s*$/iu;
const PROPOSED = 'proposed';

/**
 * The status an ADR's own text declares — the frontmatter form ADR 0073–0080 use, or the inline
 * heading form ADR 0081 carries — reduced to the first word so surrounding prose cannot matter.
 */
export function adrStatus(text) {
  for (const raw of text.split(/\r?\n/u)) {
    const declared = ADR_STATUS_LINE.exec(raw.trim());
    if (declared !== null) return (declared[1].match(/[A-Za-z-]+/u)?.[0] ?? '').toLowerCase();
  }
  return null;
}

/**
 * What keeps a candidate from being merged by the queue, or `null`: an Owner-reserved record first (any
 * change under the canonical policy directory, or an ADR whose own text reads `proposed`), then the
 * queue's own control.
 */
export function ownerReservation(files) {
  for (const file of files) {
    if (file.path.startsWith(OWNER_RESERVED_POLICY_PREFIX)) {
      return { kind: 'policy', path: file.path };
    }
  }
  const proposed = files
    .filter((file) => file.path.startsWith(OWNER_RESERVED_ADR_PREFIX))
    .map((file) => ({ path: file.path, status: adrStatus(file.text ?? '') }))
    .filter((file) => file.status === PROPOSED)
    .sort((left, right) => left.path.localeCompare(right.path));
  if (proposed.length > 0) return { kind: 'adr', path: proposed[0].path };
  const control = files.find(({ path, scripts }) => CONTROL_FILES.includes(path) || CONTROL_PREFIXES.some((prefix) => path.startsWith(prefix)) || scripts === true);
  return control === undefined ? null : { kind: 'control', path: control.path };
}

/**
 * The pure filter: open, non-draft, mergeable development pull requests, ascending, each marked
 * with whether the queue may merge it. A pull request it may not merge is still tested and
 * reported; `merge: false` is the whole difference (ADR 0081 §4).
 */
export function selectCandidates(records) {
  return records
    .filter(
      (record) =>
        typeof record.number === 'number' &&
        record.isDraft === false &&
        record.mergeable === MERGEABLE &&
        queueTarget(record.baseRefName),
    )
    .map((record) => {
      const reservation = ownerReservation(record.files ?? []);
      return {
        number: record.number,
        title: record.title,
        head: record.headRefOid,
        merge: reservation === null,
        reserved: reservation,
      };
    })
    .sort((left, right) => left.number - right.number);
}

/**
 * The pull requests whose mergeability GitHub has not answered yet, ascending. It computes `mergeable`
 * lazily and a listing is itself what asks, so the first answer of a night is `UNKNOWN` for every pull
 * request nothing else has warmed; the listing asks again while any of these remain (Issue #507). Only
 * a pull request the queue would otherwise consider counts — a draft or one aimed elsewhere is not
 * waited for.
 */
export function pendingMergeability(records) {
  return records
    .filter((record) => record.isDraft === false && queueTarget(record.baseRefName) && record.mergeable === UNKNOWN)
    .map((record) => record.number)
    .sort((left, right) => left - right);
}

/**
 * The candidate set as the orchestrator consumes it. A pull request still `UNKNOWN` when the listing
 * has finished asking is left to the next night and said so.
 */
export function assembleCandidateSet(records) {
  const candidates = selectCandidates(records);
  const unmergeable = records
    .filter((record) => record.isDraft === false && queueTarget(record.baseRefName) && record.mergeable !== MERGEABLE)
    .map((record) => ({ number: record.number, reason: String(record.mergeable).toLowerCase() }))
    .sort((left, right) => left.number - right.number);
  return {
    count: candidates.length,
    candidates,
    mergeable: candidates.filter((entry) => entry.merge).length,
    unmergeable,
  };
}

/** The matrix the orchestrator runs one candidate at a time over. */
export function toMatrix(set) {
  // Only what the candidate workflow consumes: a free-text title or a nested reservation object is
  // nothing the matrix needs to carry.
  return { include: set.candidates.map(({ number, merge }) => ({ number, merge })) };
}

// ---- Reading a Gate occurrence's result -----------------------------------------------------

// Since Issue #746 `run-all.mjs` prints a Journey's wall time on its pass and fail lines as whole seconds
// (`…/pass/412s`); the line reads as the same pass or fail, and a log printed before that reads as it did.
const COMPLETION = /^LOCAL_COMPLETION\/([A-Za-z0-9-]+)\/(start|pass|fail|interrupted)(?:\/\d{1,7}s)?$/u;
const FAILURE = /^LOCAL_COMPLETION\/([A-Z0-9-]+)\/fail\/([a-z0-9-]+)\/([a-z0-9-]+)$/u;
// A short path's own closing line (`e2e/short-controller.mjs`): its layer, window, measured viewport and closed reason.
const SHORT_FAILURE = /^SHORT_DONE\/(short-review|short-edit)\/\d{3,5}x\d{3,5}\/(?:\d{3,5}x\d{3,5}|unknown)\/fail\/[a-z]+(?:-[a-z]+)*(?:-d\d{1,3})?$/u;
const DISCLOSURE = /^(?:DISCLOSED_SKIP\/([A-Z0-9-]+)|LOCAL_COMPLETION\/([A-Z0-9-]+)\/disclosed-skip)\/([a-z0-9-]+)$/u;

/**
 * Reduce a Gate occurrence's captured output to what `run-all.mjs` and `controller.mjs` print:
 * which Journeys started, passed, failed or were interrupted, where a failure stopped, and which
 * scenarios a Journey disclosed as skipped. Those lines carry no path, payload, or child output,
 * so they are the only lines this queue reproduces; anything else is counted, never quoted
 * (ADR 0081 §5). No new marker vocabulary is created — this reads the lines as printed.
 */
export function parseGateLog(text) {
  const journeys = [];
  const named = new Map();
  let unclassified = 0;
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (line.length === 0) continue;
    const disclosure = DISCLOSURE.exec(line);
    if (disclosure !== null) {
      // A Journey names its own skip on stdout and `run-all.mjs` repeats it beside the result, so
      // an occurrence reports one skip twice. It is one skip.
      const journey = disclosure[1] ?? disclosure[2];
      named.set(`${journey}/${disclosure[3]}`, { journey, name: disclosure[3] });
      continue;
    }
    const short = SHORT_FAILURE.exec(line);
    if (short !== null) {
      journeys.push({ journey: short[1], phase: 'fail', location: 'short', errorClass: 'short', marker: line });
      continue;
    }
    const failure = FAILURE.exec(line);
    if (failure !== null) {
      journeys.push({ journey: failure[1], phase: 'fail', location: failure[2], errorClass: failure[3] });
      continue;
    }
    const completion = COMPLETION.exec(line);
    if (completion !== null) {
      journeys.push({ journey: completion[1], phase: completion[2] });
      continue;
    }
    // Counted, never reproduced: a line outside the marker vocabulary may carry anything.
    unclassified += 1;
  }
  const failed = [];
  const namedFailures = new Map();
  for (const entry of journeys) {
    if (entry.phase !== 'fail' && entry.phase !== 'interrupted') continue;
    if (entry.errorClass === undefined) {
      failed.push(entry);
      continue;
    }
    // A sequenced failure prints both `…/fail` and `…/fail/<location>/<errorClass>`. One failure.
    namedFailures.set(entry.journey, entry);
    failed.push(entry);
  }
  const deduped = failed.filter((entry) => entry.errorClass !== undefined || !namedFailures.has(entry.journey));
  return {
    journeys,
    disclosures: [...named.values()],
    failed: deduped,
    complete: deduped.length === 0 && journeys.some((entry) => entry.journey.toLowerCase() === 'all' && entry.phase === 'pass'),
    unclassified,
  };
}

const FOOTER = 'The pull request stays open; the next nightly occurrence reconsiders it.';

/** The pull-request comment body for one platform's result: run link, platform, then the lines. */
export function formatResultComment({ platform, runUrl, attempt, result }) {
  const lines = [`Nightly merge queue — ${platform} · [run ${runUrl}](${runUrl})${attempt > 1 ? ` (attempt ${attempt})` : ''}`, ''];
  if (result === null) {
    lines.push('The Windows verification did not complete successfully. Check the failed or skipped steps in this attempt.');
  } else if (result.failed.length > 0) {
    lines.push(result.failed.some((entry) => entry.marker !== undefined) ? 'Failed short path:' : 'Failed among the admitted Journeys:');
    for (const entry of result.failed) {
      lines.push(
        entry.marker !== undefined ? `\`${entry.marker}\`` : entry.errorClass === undefined
          ? `\`LOCAL_COMPLETION/${entry.journey}/${entry.phase}\``
          : `\`LOCAL_COMPLETION/${entry.journey}/fail/${entry.location}/${entry.errorClass}\``,
      );
    }
  } else if (result.complete) {
    lines.push('The full admitted Journey set passed on this platform.');
  } else {
    lines.push('No failing marker was classified; the admitted set did not complete on this platform.');
  }
  if (result !== null && result.disclosures.length > 0) {
    lines.push('', 'Disclosed skips:');
    for (const entry of result.disclosures) {
      lines.push(`\`DISCLOSED_SKIP/${entry.journey}/${entry.name}\``);
    }
  }
  if (result !== null && result.unclassified > 0) {
    lines.push(
      '',
      `${result.unclassified} \`LOCAL_COMPLETION/…\` line(s) fell outside the admitted vocabulary and are not reproduced here.`,
    );
  }
  lines.push('', FOOTER);
  return lines;
}

/** The two comments that end a candidate before or instead of a merge, worded for the case. */
export function formatCandidateComment({ reason, dev, devTip, reservedPath, reservedKind }) {
  if (reason === 'conflict') {
    return [
      `Nightly merge queue — this pull request cannot be squashed onto the current \`${dev}\` tip, so it was skipped before testing.`,
      '',
      `\`conflict on ${dev}@${devTip.slice(0, 12)}\``,
      '',
      FOOTER,
    ];
  }
  if (reason === 'moved') {
    return [
      `Nightly merge queue — \`${dev}\` moved to \`${devTip.slice(0, 12)}\` after this pull request was tested, so the tested tree is no longer the tree that would land and the merge was refused.`,
      '',
      FOOTER,
    ];
  }
  if (reservedKind === 'control') {
    return [
      "Nightly merge queue — this candidate's checks passed on Windows, but this pull request is left to a person: it changes what decides a candidate, a package or a release.",
      '',
      `\`${reservedPath}\``,
      '',
      'The queue never merges a change to its own control (#1849).',
    ];
  }
  return [
    "Nightly merge queue — this candidate's checks passed on Windows, but this pull request is left to the Owner: it changes an Owner-reserved record.",
    '',
    `\`${reservedPath}\``,
    '',
    'ADR 0081 §4 keeps this one exclusion: an ADR that still reads `proposed` and a canonical policy document under `docs/policies/` are tested and reported, never merged by the queue.',
  ];
}

// ---- Process helpers ------------------------------------------------------------------------

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? ROOT,
    env: { ...process.env, ...(options.env ?? {}) },
    input: options.input,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error ?? null,
  };
}

function describeFailure(command, args, result) {
  const detail = result.stderr.trim() || result.error?.message || result.stdout.trim() || 'no output';
  return new Error(`${command} ${args.join(' ')} failed: ${detail}`);
}

function runOrThrow(command, args, options = {}) {
  const result = run(command, args, options);
  if (result.error !== null || result.status !== 0) throw describeFailure(command, args, result);
  return result.stdout;
}

function ghOrThrow(args, options = {}) {
  return runOrThrow('gh', args, options);
}

function parseJson(text, what) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${what} did not return JSON.`);
  }
}

function runUrl() {
  const server = process.env.GITHUB_SERVER_URL ?? 'https://github.com';
  const repository = process.env.GITHUB_REPOSITORY ?? 'zhouy1017/ai7-harness';
  return `${server}/${repository}/actions/runs/${process.env.GITHUB_RUN_ID ?? 'local'}`;
}

/**
 * Comment on a pull request. A re-run must not stack duplicate comments, so an occurrence passes
 * the marker its comment carries and a second identical attempt is a no-op.
 */
function postComment(repo, pr, lines, options) {
  const body = `${lines.join('\n')}\n`;
  if (options.dryRun === true) {
    process.stdout.write(`[dry-run] comment on #${pr}:\n${body}`);
    return;
  }
  const existing = ghOrThrow([
    'pr',
    'view',
    String(pr),
    '--repo',
    repo,
    '--json',
    'comments',
    '--jq',
    `[.comments[].body | contains(${JSON.stringify(options.marker)})] | any`,
  ]);
  if (existing.trim() === 'true') {
    process.stdout.write(`queue: #${pr} already carries this occurrence's comment\n`);
    return;
  }
  ghOrThrow(['pr', 'comment', String(pr), '--repo', repo, '--body-file', '-'], { input: body });
}

// ---- list -----------------------------------------------------------------------------------

const PR_LIST_FIELDS = 'number,title,isDraft,mergeable,baseRefName,baseRefOid,headRefName,headRefOid';
const PR_VIEW_FIELDS = `${PR_LIST_FIELDS},body,state,headRepository`;

export function api(repo, suffix) {
  return parseJson(ghOrThrow(['api', `repos/${repo}/${suffix}`]), 'GitHub API');
}

function pagedApi(repo, suffix) {
  return parseJson(ghOrThrow(['api', '--paginate', '--slurp', `repos/${repo}/${suffix}`]), 'GitHub paginated API').flat();
}

/**
 * Only the named fields of every listed entry. A page of runs or pull requests is larger than a child
 * process's default buffer and carries titles, bodies and addresses no decision here needs.
 */
function listedApi(repo, suffix, entries, fields, pages = ['--paginate']) {
  return ghOrThrow(['api', ...pages, `repos/${repo}/${suffix}`, '--jq', `${entries} | {${fields}}`])
    .split('\n').filter(Boolean).map((line) => parseJson(line, 'GitHub listing'));
}

const RUN_FIELDS = 'id,event,status,conclusion,path,head_branch,head_sha,display_title,run_started_at';

function gateOccurrence(repo, id) {
  const run = api(repo, `actions/runs/${id}`);
  const jobs = pagedApi(repo, `actions/runs/${id}/attempts/${run.run_attempt}/jobs?per_page=100`).flatMap((page) => page.jobs ?? []);
  return { run, jobs };
}

/**
 * The asking publisher's own occurrence. A needed job can read complete a moment before its last step
 * does, so it is read again while one is still open; the evidence check decides whatever remains.
 */
export function settledOccurrence(repo, id) {
  for (let asked = 1; ; asked += 1) {
    const occurrence = gateOccurrence(repo, id);
    const open = occurrence.jobs.some((job) => job.status === 'completed' && job.steps?.some((step) => step.conclusion == null));
    if (!open || asked >= STEP_READS) return occurrence;
    pause(STEP_PAUSE_MS);
  }
}

/**
 * The complete exact-commit diff, with rename detection disabled so a source renamed to Markdown
 * cannot become a docs-only change. Only changed ADR text is read; never product/book contents.
 * Git avoids the hosting API's file-count cap and binds every read to immutable commits.
 */
function pullRequestFiles(repo, pr, record = pullRequest(repo, pr)) {
  const head = fetchRef('origin', record.headRefOid, `refs/remotes/origin/nightly/files-${pr}`);
  const base = fetchRef('origin', record.baseRefOid, `refs/remotes/origin/nightly/files-base-${pr}`);
  const paths = runOrThrow('git', ['diff', '--no-renames', '--name-only', '-z', `${base}...${head}`]).split('\0').filter(Boolean);
  return paths.map((path) => {
    if (path === MANIFEST) return { path, scripts: !isDeepStrictEqual(manifestScripts(base), manifestScripts(head)) };
    if (!path.startsWith(OWNER_RESERVED_ADR_PREFIX)) return { path };
    const current = run('git', ['show', `${head}:${path}`]);
    const original = run('git', ['show', `${base}:${path}`]);
    // A proposed ADR's deletion or promotion remains Owner-reserved; its accepted replacement
    // cannot hide the proposed text the candidate actually changed.
    const text = adrStatus(original.stdout) === PROPOSED ? original.stdout : current.stdout;
    return { path, text };
  });
}

/** The commands a commit's manifest names. One that cannot be read equals nothing, and so counts as changed. */
function manifestScripts(commit) {
  const shown = run('git', ['show', `${commit}:${MANIFEST}`]);
  try {
    return JSON.parse(shown.stdout).scripts ?? Symbol('absent');
  } catch {
    return Symbol('unreadable');
  }
}

/** A pause this file can take: every `gh` call here is synchronous, so the listing waits the same way. */
function pause(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

/**
 * List until GitHub has answered, or until the attempts run out. Asking is what starts the
 * computation (Issue #507), so a night that asked once would read its own cold answer as a no and
 * merge nothing, every night. `list` is one listing and `waitFor` is given the pull requests still
 * unanswered, once per wait; both are the caller's, so this decides only how often to ask.
 */
export function listUntilAnswered(list, waitFor, attempts = MERGEABILITY_ATTEMPTS) {
  let listed = list();
  let asked = 1;
  while (asked < attempts) {
    const pending = pendingMergeability(listed);
    if (pending.length === 0) break;
    waitFor(pending);
    listed = list();
    asked += 1;
  }
  return { listed, pending: pendingMergeability(listed), asked };
}

function listOpenPullRequests(repo) {
  return parseJson(
    ghOrThrow(['pr', 'list', '--repo', repo, '--state', 'open', '--limit', '200', '--json', PR_LIST_FIELDS]),
    'gh pr list',
  );
}

/** Every open pull request with its changed paths, listed until GitHub has stated mergeability. */
function openPullRequests(repo) {
  const { listed } = listUntilAnswered(
    () => listOpenPullRequests(repo),
    (pending) => {
      process.stdout.write(`queue: asking again for the mergeability of ${pending.map((number) => `#${number}`).join(', ')}\n`);
      pause(MERGEABILITY_PAUSE_MS);
    },
  );
  return listed.filter((record) => queueTarget(record.baseRefName) && !record.isDraft).map((record) => ({
    ...record, files: pullRequestFiles(repo, record.number, record),
  }));
}

function writeGithubOutput(file, entries) {
  appendFileSync(file, `${Object.entries(entries).map(([name, value]) => `${name}=${value}\n`).join('')}`);
}

function listCommand(options) {
  const set = assembleCandidateSet(openPullRequests(options.repo));
  if (options.output !== undefined) {
    writeGithubOutput(options.output, { count: set.count, matrix: JSON.stringify(toMatrix(set)) });
  }
  process.stdout.write(`${JSON.stringify(set, null, 2)}\n`);
  return 0;
}

// ---- prepare --------------------------------------------------------------------------------

const TRAILER = /^co-authored-by:\s*(.+?)\s*$/iu;

/**
 * The `Co-Authored-By` trailers of the head commit, in the order it carries them and with its own
 * spelling. A squash keeps the authorship the pull request recorded; it never invents one.
 */
export function coAuthorTrailers(message) {
  const seen = new Map();
  for (const raw of message.split(/\r?\n/u)) {
    const match = TRAILER.exec(raw.trim());
    if (match !== null) seen.set(match[1].toLowerCase(), `Co-Authored-By: ${match[1]}`);
  }
  return [...seen.values()];
}

/** The message the queue commits: the pull request's own title, its body, its own trailers. */
export function squashMessage(title, body, trailers) {
  const parts = [title.trim()];
  const trimmed = body.replace(/\s+$/u, '');
  if (trimmed.length > 0) parts.push('', trimmed);
  if (trailers.length > 0) parts.push('', trailers.join('\n'));
  return `${parts.join('\n')}\n`;
}

/**
 * The body the queue merges with — the pull request's body plus the head commit's own trailers, the
 * title being the subject — so the landed commit carries exactly the authorship `prepare` recorded.
 */
export function mergeBody(body, trailers) {
  const trimmed = body.replace(/\s+$/u, '');
  const parts = [];
  if (trimmed.length > 0) parts.push(trimmed);
  if (trailers.length > 0) {
    if (parts.length > 0) parts.push('');
    parts.push(trailers.join('\n'));
  }
  return parts.length === 0 ? '\n' : `${parts.join('\n')}\n`;
}

/**
 * What a `git merge --squash --no-commit` came to: `merged`, a `conflict` git reported as one, or
 * `failed` for anything else — a missing identity, unrelated histories — which is never the pull
 * request's fault and is raised as the tool's own error instead of a conflict comment.
 */
/**
 * The Issues in this repository a merged pull request's closing keywords linked, once each and in
 * ascending order. A merge made with the workflow's token does not close them the way a person's
 * merge does (#496), so the queue closes the ones still open itself.
 */
export function linkedIssues(references, repo) {
  if (!Array.isArray(references)) return [];
  const [owner, name] = String(repo).split('/');
  const numbers = references
    .filter((reference) =>
      reference !== null && typeof reference === 'object' &&
      Number.isInteger(reference.number) && reference.number > 0 &&
      reference.repository?.name === name && reference.repository?.owner?.login === owner)
    .map((reference) => reference.number);
  return [...new Set(numbers)].sort((left, right) => left - right);
}

/** The comment the queue closes such an Issue with: the pull request, the line and the commit only. */
export function closingComment({ pr, dev, commit }) {
  return `Integrated by pull request #${pr}, squashed onto \`${dev}\` by the nightly merge queue (ADR 0081) as \`${String(commit).slice(0, 12)}\`. ` +
    'A merge made with the workflow\'s token does not close the Issues a pull request links, so the queue closes this one (#496).';
}

export function squashOutcome({ status, stdout, stderr }) {
  if (status === 0) return 'merged';
  if (/^CONFLICT \(/mu.test(stdout) || /Automatic merge failed/u.test(stderr)) return 'conflict';
  return 'failed';
}

/** The ref a candidate is tested on: temporary, run-scoped, deleted after the attempt. */
export function candidateRef(pr, runId) {
  return `refs/heads/nightly/candidate-${pr}-${runId}`;
}

/**
 * The identity the prepared commit is written with: the head's own author, as author and committer.
 * A hosted runner has no configured `user.name`, and `git commit-tree` refuses an empty identity;
 * taking it from the head keeps the prepared commit reproducible from the head and the dev tip.
 * `authorLine` is the head's `git log -1 --format=%an%n%ae`.
 */
export function commitIdentity(authorLine) {
  const [name = '', email = ''] = authorLine.split(/\r?\n/u).map((part) => part.trim());
  if (name.length === 0 || email.length === 0) {
    throw new Error(`head author identity is incomplete: ${JSON.stringify(authorLine)}`);
  }
  return { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email };
}

function pullRequest(repo, pr) {
  return parseJson(ghOrThrow(['pr', 'view', String(pr), '--repo', repo, '--json', PR_VIEW_FIELDS]), `gh pr view ${pr}`);
}

function fetchRef(remote, source, target) {
  runOrThrow('git', ['fetch', '--no-tags', remote, `+${source}:${target}`]);
  return runOrThrow('git', ['rev-parse', target]).trim();
}

function prepareCommand(options) {
  const { repo, pr, remote, dryRun } = options;
  const runId = options.runId ?? process.env.GITHUB_RUN_ID ?? `local-${Date.now()}`;
  const ref = candidateRef(pr, runId);
  const record = pullRequest(repo, pr);
  const dev = record.baseRefName;
  if (options.requestedTarget !== undefined && options.requestedTarget !== dev) throw new Error('target-override-refused');
  if (!queueTarget(dev) || record.state !== 'OPEN' || record.isDraft || record.headRepository?.nameWithOwner !== repo) {
    throw new Error('unsupported-or-unready-candidate');
  }

  const headRef = `refs/remotes/origin/nightly/candidate-${pr}`;
  const head = fetchRef(remote, `refs/pull/${pr}/head`, headRef);
  const devTip = fetchRef(remote, `refs/heads/${dev}`, `refs/remotes/origin/${dev}`);
  if (head !== record.headRefOid || devTip !== record.baseRefOid) throw new Error('candidate-moved-before-prepare');

  // git resolves the committer before a three-way merge, even one that stops before committing, so
  // the squash and the commit run under the same identity: the head's own.
  const identity = commitIdentity(runOrThrow('git', ['log', '-1', '--format=%an%n%ae', headRef]));

  const worktree = mkdtempSync(join(tmpdir(), `ai7-queue-${pr}-`));
  try {
    runOrThrow('git', ['worktree', 'add', '--detach', worktree, `refs/remotes/origin/${dev}`]);
    // A conflict is a squash that fails with a merge base present. Without one the checkout does
    // not carry the history — a shallow checkout would report every candidate as a conflict.
    const base = run('git', ['merge-base', devTip, head]);
    if (base.status !== 0) {
      throw new Error(
        `no merge base between ${dev}@${devTip.slice(0, 12)} and the head ${head.slice(0, 12)} of #${pr}: prepare needs the full history of ${dev} (fetch-depth: 0), not a shallow checkout`,
      );
    }
    const merged = run('git', ['merge', '--squash', '--no-commit', headRef], { cwd: worktree, env: identity });
    const outcome = squashOutcome(merged);
    if (outcome === 'failed') {
      throw new Error(`git merge --squash of #${pr} onto ${dev}@${devTip.slice(0, 12)} failed, and not with a conflict:\n${merged.stderr}${merged.stdout}`);
    }
    if (outcome === 'conflict') {
      process.stdout.write('CANDIDATE/conflict\n');
      postComment(repo, pr, formatCandidateComment({ reason: 'conflict', dev, devTip }), {
        dryRun,
        marker: `\`conflict on ${dev}@${devTip.slice(0, 12)}\``,
      });
      return 2;
    }

    const trailers = coAuthorTrailers(runOrThrow('git', ['log', '-1', '--format=%B', headRef]));
    const message = squashMessage(record.title, record.body ?? '', trailers);
    const date = runOrThrow('git', ['log', '-1', '--format=%aI', headRef]).trim();
    const tree = runOrThrow('git', ['write-tree'], { cwd: worktree }).trim();
    // The identity and both dates are the head's own: a hosted runner needs no configured
    // `user.name`, a re-run reproduces one commit rather than a new one, and the forced update of a
    // stale temporary ref is a true no-op.
    const commit = runOrThrow('git', ['commit-tree', tree, '-p', devTip, '-F', '-'], {
      cwd: worktree,
      env: { ...identity, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
      input: message,
    }).trim();

    const plan = planCandidate({ cwd: ROOT, base: devTip, commit });
    const controlSha = runOrThrow('git', ['rev-parse', 'HEAD']).trim();
    if (options['control-sha'] !== undefined && options['control-sha'] !== controlSha) throw new Error('candidate-control-mismatch');
    const bound = { ...plan, pr, head, target: dev, controlSha };
    // The readable original of what the test job's name only carries as a digest.
    process.stdout.write(`CANDIDATE/plan/${plan.mode}/${plan.reasons.join('+')}\nCANDIDATE/record/${candidateRecord(bound)}\n`);

    if (dryRun) {
      runOrThrow('git', ['update-ref', `refs/nightly/queue-dry-run-${pr}`, commit]);
      process.stdout.write(
        `${JSON.stringify(
          {
            dryRun: true,
            pr,
            ref,
            devTip,
            head,
            commit,
            tree,
            mode: plan.mode,
            scenes: plan.scenes,
            identity: candidateIdentity(bound),
            wouldPush: `git push --force-with-lease ${remote} ${commit}:${ref}`,
            wouldMerge: `gh pr merge ${pr} --squash --match-head-commit ${head} --subject <title> --body-file -`,
            message,
          },
          null,
          2,
        )}\n`,
      );
      return 0;
    }

    runOrThrow('git', ['update-ref', ref, commit]);
    runOrThrow('git', ['push', '--force-with-lease', remote, `${ref}:${ref}`]);
    const summary = { pr, ref, dev, devTip, head, commit, tree, mode: plan.mode, scenes: plan.scenes.join(','), identity: candidateIdentity(bound),
      controlTree: runOrThrow('git', ['rev-parse', 'HEAD^{tree}']).trim() };
    if (options.output !== undefined) writeGithubOutput(options.output, summary);
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    return 0;
  } finally {
    run('git', ['worktree', 'remove', '--force', worktree]);
    rmSync(worktree, { recursive: true, force: true });
  }
}

// ---- merge and cleanup ----------------------------------------------------------------------

/**
 * Closes the open Issues the merged pull request links. The merge has already happened, so a failure
 * here is reported on the job's output and never undoes or fails it.
 */
function closeLinkedIssues(repo, pr, dev) {
  let merged;
  try {
    merged = parseJson(
      ghOrThrow(['pr', 'view', String(pr), '--repo', repo, '--json', 'closingIssuesReferences,mergeCommit']),
      `gh pr view ${pr}`,
    );
  } catch (error) {
    process.stdout.write(`queue: #${pr} merged; its linked Issues could not be read: ${error.message}\n`);
    return;
  }
  for (const issue of linkedIssues(merged.closingIssuesReferences, repo)) {
    try {
      const state = ghOrThrow(['issue', 'view', String(issue), '--repo', repo, '--json', 'state', '--jq', '.state']).trim();
      if (state !== 'OPEN') continue;
      const comment = closingComment({ pr, dev, commit: merged.mergeCommit?.oid ?? '' });
      ghOrThrow(['issue', 'close', String(issue), '--repo', repo, '--reason', 'completed', '--comment', comment]);
      process.stdout.write(`queue: closed #${issue}, which #${pr} links\n`);
    } catch (error) {
      process.stdout.write(`queue: #${pr} merged; #${issue} could not be closed: ${error.message}\n`);
    }
  }
}

// A held queue still verifies the final source. Its first run under a new policy
// establishes the starting proof. A missing predecessor can never authorize a merge.
function requireNoFreeze(repo, current) {
  const previous = listedApi(repo, 'actions/workflows/e2e-nightly-queue.yml/runs?per_page=100',
    '.workflow_runs[]', 'id,run_number', []).find(row => row.run_number === current.run_number - 1);
  if (!previous || !mayMergeAfter(gateOccurrence(repo, previous.id), current)) throw new Error('final-dev-frozen');
}

function mergeCommand(options) {
  const { repo, pr, remote, expectedDevTip, head, dryRun } = options;
  const record = pullRequest(repo, pr);
  const dev = record.baseRefName;
  if (options.requestedTarget !== undefined && options.requestedTarget !== dev) throw new Error('target-override-refused');
  if (!queueTarget(dev)) throw new Error('unsupported-merge-target');
  const devTip = fetchRef(remote, `refs/heads/${dev}`, `refs/remotes/origin/${dev}`);
  if (record.state === 'MERGED') {
    process.stdout.write(`queue: #${pr} is already merged; nothing to do\n`);
    return 0;
  }
  if (devTip !== expectedDevTip) {
    postComment(repo, pr, formatCandidateComment({ reason: 'moved', dev, devTip }), {
      dryRun,
      marker: `\`${dev}\` moved to \`${devTip.slice(0, 12)}\``,
    });
    return 3;
  }
  if (record.state !== 'OPEN' || record.isDraft) throw new Error('not-ready');
  if (record.headRefOid !== head || record.baseRefOid !== devTip || record.headRepository?.nameWithOwner !== repo) throw new Error('candidate-head-or-base-moved');
  // Only the queue's own run merges. A reviewed control requires the integration role.
  const automatic = process.env.GITHUB_ACTIONS === 'true' && String(options['gate-run']) === process.env.GITHUB_RUN_ID;
  const reservation = ownerReservation(pullRequestFiles(repo, pr, record));
  if (reservation !== null) throw new Error(reservation.kind === 'control' ? 'control-candidate' : 'owner-reserved-candidate');

  // The same trailers `prepare` put on the tested commit, read from the same head.
  const headRef = `refs/remotes/origin/nightly/merge-${pr}`;
  if (fetchRef(remote, `refs/pull/${pr}/head`, headRef) !== head) throw new Error('candidate-head-moved');
  if (run('git', ['merge-base', '--is-ancestor', devTip, head]).status !== 0) throw new Error('candidate-needs-current-base');
  const tested = fetchRef(remote, options.candidate, `refs/remotes/origin/nightly/tested-${pr}`);
  if (tested !== options.candidate) throw new Error('tested-candidate-moved');
  const parents = runOrThrow('git', ['show', '-s', '--format=%P', tested]).trim();
  const tree = runOrThrow('git', ['show', '-s', '--format=%T', tested]).trim();
  const mergeTree = runOrThrow('git', ['merge-tree', '--write-tree', devTip, head]).trim().split('\n')[0];
  if (parents !== devTip || tree !== mergeTree) throw new Error('gate-tested-another-candidate');
  const { run: gateRun, jobs: allJobs } = automatic ? settledOccurrence(repo, options['gate-run']) : gateOccurrence(repo, options['gate-run']);
  let candidateRefHead;
  if (String(options['gate-run']) === process.env.GITHUB_RUN_ID) {
    candidateRefHead = api(repo, `git/ref/heads/nightly/candidate-${pr}-${options['gate-run']}`).object?.sha;
  }
  // A PR status never stands in for a tested combination, or the reverse.
  const controlSha = options['control-sha'];
  if (!automatic || gateRun.path !== QUEUE_PATH || controlSha !== runOrThrow('git', ['rev-parse', 'HEAD']).trim()) {
    throw new Error('candidate-control-mismatch');
  }
  const plan = planCandidate({ cwd: ROOT, base: devTip, commit: tested });
  if (!hostedGatePassed({ run: gateRun, jobs: allJobs, repo, pr, candidate: tested, head, target: dev, base: devTip,
    controlSha, currentRun: process.env.GITHUB_RUN_ID, currentAttempt: process.env.GITHUB_RUN_ATTEMPT, candidateRefHead, plan })) {
    throw new Error('missing-successful-exact-candidate-gate');
  }
  requireNoFreeze(repo, gateRun);
  const io = prGateIo(repo);
  const bound = resolveCandidate(io, repo, head);
  if (bound.decision !== 'run' || bound.pr !== pr || bound.target !== dev || bound.base !== devTip ||
      !requiredPrPassed(io, { ...bound, repo, controlSha })) throw new Error('missing-current-pr-gate');
  const body = mergeBody(record.body ?? '', coAuthorTrailers(runOrThrow('git', ['log', '-1', '--format=%B', headRef])));
  const args = ['pr', 'merge', String(pr), '--repo', repo, '--squash', '--match-head-commit', head, '--subject', record.title, '--body-file', '-'];
  if (dryRun) {
    process.stdout.write(`[dry-run] gh ${args.join(' ')}\n[dry-run] body:\n${body}`);
    return 0;
  }
  // Re-read both refs after test-result inspection, immediately before the serial merge.
  const latest = pullRequest(repo, pr);
  if (latest.headRefOid !== head || latest.baseRefOid !== devTip || latest.isDraft || latest.state !== 'OPEN' ||
      latest.baseRefName !== dev ||
      fetchRef(remote, `refs/heads/${dev}`, `refs/remotes/origin/${dev}`) !== devTip) throw new Error('candidate-changed');
  ghOrThrow(args, { input: body });
  process.stdout.write(`queue: #${pr} squashed onto ${dev}@${devTip.slice(0, 12)}\n`);
  if (dev === DEV) closeLinkedIssues(repo, pr, dev);
  return 0;
}

// ---- Existing PR Gate projection, executed only by its trusted control jobs -----------------

/** A manually dispatched full Gate can bootstrap reviewed CI control before it reaches dev. */
function fullGateCandidate(options) {
  const { repo, pr, head, expectedDevTip } = options;
  const record = pullRequest(repo, pr);
  if (!queueTarget(record.baseRefName) || record.state !== 'OPEN' || record.isDraft ||
      record.headRepository?.nameWithOwner !== repo || record.headRefOid !== head || record.baseRefOid !== expectedDevTip) return false;
  const fetchedHead = fetchRef('origin', `refs/pull/${pr}/head`, `refs/remotes/origin/nightly/full-gate-${pr}`);
  const fetchedBase = fetchRef('origin', `refs/heads/${record.baseRefName}`, `refs/remotes/origin/${record.baseRefName}`);
  if (fetchedHead !== head || fetchedBase !== expectedDevTip ||
      run('git', ['merge-base', '--is-ancestor', expectedDevTip, head]).status !== 0) return false;
  const control = runOrThrow('git', ['rev-parse', 'HEAD']).trim();
  const ref = process.env.GITHUB_REF;
  if (process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || process.env.GITHUB_WORKFLOW_SHA !== control ||
      process.env.GITHUB_WORKFLOW_REF !== repo + '/' + FULL_GATE_PATH + '@' + ref) return false;
  const io = prGateIo(repo);
  if (ref === 'refs/heads/dev') return !process.env.REVIEW_CONTROL && io.currentControl(control);
  // First deployment or an explicitly reviewed return to trial. Only an independent
  // control branch pinned by the dispatcher may evaluate the exact batch it names.
  const branch = 'verification/wave1-' + expectedDevTip;
  if (PR_GATE_ACTIVE || record.baseRefName !== DEV || process.env.REVIEW_CONTROL !== control ||
      ref !== 'refs/heads/' + branch || control === head || io.branchTip(branch) !== control) return false;
  verifyReview(ROOT, control, expectedDevTip, head, pr);
  return io.currentControl(expectedDevTip) && io.branchTip(branch) === control;
}

function fullGateCommand(options) {
  const runId = process.env.GITHUB_RUN_ID;
  const controlSha = process.env.FULL_GATE_CONTROL_SHA;
  if (process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || !/^[0-9]+$/u.test(runId ?? '') ||
      !/^[a-f0-9]{40}$/u.test(controlSha ?? '') ||
      process.env.GITHUB_WORKFLOW_REF !== `${options.repo}/.github/workflows/e2e-nightly.yml@${process.env.GITHUB_REF}`) {
    throw new Error('full-gate-needs-dispatched-workflow-control');
  }
  const settled = publishSettled(() => {
    const { run: occurrence, jobs } = settledOccurrence(options.repo, runId);
    if (occurrence.repository?.full_name !== options.repo || occurrence.head_repository?.full_name !== options.repo ||
        occurrence.head_sha !== controlSha || 'refs/heads/' + occurrence.head_branch !== process.env.GITHUB_REF) {
      throw new Error('full-gate-control-mismatch');
    }
    return manualFullGatePassed({ run: occurrence, jobs, pr: options.pr, head: options.head,
      base: options.expectedDevTip, currentRun: runId, currentAttempt: process.env.GITHUB_RUN_ATTEMPT, controlSha }) &&
      fullGateCandidate(options);
  }, allowed => publishGateStatus(options.repo, options.head, REQUIRED_STATUS, allowed));
  if (!settled) throw new Error('full-gate-tests-failed-or-candidate-moved');
  process.stdout.write('E2E_GATE/current-candidate-full-set-passed\n');
  return 0;
}

/** The latest hundred runs of one workflow that match a filter. */
function workflowRuns(repo, workflow, filter) {
  return listedApi(repo, `actions/workflows/${workflow}/runs?${filter}&per_page=100`, '.workflow_runs[]', RUN_FIELDS, []);
}

/** The trusted reads and the one write the PR Gate's decisions are made from. */
function prGateIo(repo) {
  return {
    openPulls: () => listedApi(repo, 'pulls?state=open&per_page=100', '.[]',
      'number,draft,head:{sha:.head.sha,repo:(.head.repo|if . then {full_name} else null end)},base:{ref:.base.ref,sha:.base.sha,repo:{full_name:.base.repo.full_name}}'),
    branchTip: (branch) => api(repo, `git/ref/heads/${branch.split('/').map(encodeURIComponent).join('/')}`).object?.sha,
    changeScope: ({ pr, head, target, base }) => {
      // Both commits have to be in this checkout; one that cannot be fetched leaves an unreadable difference.
      for (const [source, name] of [[`refs/pull/${pr}/head`, `scope-${pr}`], [`refs/heads/${target}`, `scope-base-${pr}`]]) {
        run('git', ['fetch', '--no-tags', 'origin', `+${source}:refs/remotes/origin/nightly/${name}`]);
      }
      return readChangeScope({ cwd: ROOT, base, head });
    },
    latestStatus: head => pagedApi(repo, `commits/${head}/statuses?per_page=100`).find(status => status.context === REQUIRED_STATUS),
    checkRun: id => api(repo, 'check-runs/' + id),
    currentAttempt: id => api(repo, 'actions/runs/' + id).run_attempt,
    currentControl: sha => sha === api(repo, 'git/ref/heads/dev').object?.sha,
    recentOccurrences: () => workflowRuns(repo, 'e2e.yml', 'event=workflow_run'),
    occurrence: (id) => gateOccurrence(repo, id),
    settledOccurrence: (id) => settledOccurrence(repo, id),
    sameControl: (left, right) => left === right || run('git', ['diff', '--quiet', left, right, '--', ...PR_CONTROL_PATHS]).status === 0,
    publish: (head, context, passed, exempt) => publishGateStatus(repo, head, context, passed, exempt),
    pause,
  };
}

/**
 * What both trusted jobs of `e2e.yml` start from. The checkout must be the very commit GitHub took the
 * workflow from, and an occurrence whose control has since been replaced or withdrawn decides nothing.
 */
function prGateRun(options, io) {
  const controlSha = process.env.GATE_CONTROL_SHA ?? '';
  const runId = process.env.GITHUB_RUN_ID ?? '';
  const attempt = process.env.GITHUB_RUN_ATTEMPT ?? '';
  if (process.env.GITHUB_EVENT_NAME !== 'workflow_run' || !/^[0-9]+$/u.test(runId) || !/^[1-9][0-9]*$/u.test(attempt) ||
      process.env.GITHUB_WORKFLOW_REF !== `${options.repo}/${PR_GATE_PATH}@refs/heads/${DEV}`) {
    throw new Error('pr-gate-needs-default-branch-workflow-run');
  }
  if (!/^[a-f0-9]{40}$/u.test(controlSha) || runOrThrow('git', ['rev-parse', 'HEAD']).trim() !== controlSha) throw new Error('pr-gate-control-mismatch');
  if (!io.currentControl(controlSha)) throw new Error('pr-gate-control-superseded');
  return { repo: options.repo, head: options.head, controlSha, runId, attempt };
}

function prRouteCommand(options) {
  const io = prGateIo(options.repo);
  const { decision, reason, pr, head, base, scope, scopeReason, record, identity } = routePullRequest(io, prGateRun(options, io));
  if (options.output !== undefined) {
    const treeOf = (commit) => runOrThrow('git', ['rev-parse', '--verify', `${commit}^{tree}`]).trim();
    writeGithubOutput(options.output, { decision, ...(decision === 'run' ? { pr, head, headTree: treeOf(head), controlTree: treeOf('HEAD'), base, scope, identity } : {}) });
  }
  process.stdout.write(`PR_GATE/${decision}/${reason}\n`);
  // The readable original of what the test job's name only carries as a digest.
  if (record !== undefined) process.stdout.write(`PR_GATE/scope/${scope}/${scopeReason}\nPR_GATE/identity/${identity}\nPR_GATE/record/${record}\n`);
  return 0;
}

function prStatusCommand(options) {
  const io = prGateIo(options.repo);
  if (!publishPullRequest(io, { ...prGateRun(options, io), decision: process.env.ROUTE_DECISION })) throw new Error('pr-gate-tests-failed-or-candidate-refused');
  process.stdout.write('PR_GATE/current-candidate-passed\n');
  return 0;
}

/** `allowed` is the settled result, or `null` while the candidate is being tested. */
function publishGateStatus(repo, head, context, allowed, exempt = false) {
  const [state, description] = allowed === null ? ['pending', 'Testing the current candidate']
    : allowed ? ['success', exempt ? 'Documentation only: exempt from tests and Gate' : 'Current candidate build and tests passed'] : ['failure', 'Build/tests failed or candidate changed'];
  ghOrThrow(['api', '--method', 'POST', `repos/${repo}/statuses/${head}`,
    '-f', `state=${state}`, '-f', `context=${context}`, '-f', `target_url=${runUrl()}`, '-f', `description=${description}`]);
}

// ---- Read-only diagnosis, run by a person outside the workflows ------------------------------

/** The Gate's workflow files at one commit, `null` where absent. */
function workflowTexts(commit) {
  const read = (path) => {
    const shown = run('git', ['show', `${commit}:${path}`]);
    return shown.status === 0 ? shown.stdout : null;
  };
  return { wake: read(PR_WAKE_PATH), gate: read(PR_GATE_PATH), full: read(FULL_GATE_PATH), queue: read(QUEUE_PATH) };
}

/** The control programs a commit lacks. Every product candidate fails under such a control. */
const absentTools = (commit) => CONTROL_TOOLS.filter((path) => run('git', ['cat-file', '-e', `${commit}:${path}`]).status !== 0).map((path) => `control-tool-absent:${path}`);

/** Whether the workflow files at a commit can start and still match what their consumers require. */
function gatePreflightCommand(options) {
  const commit = runOrThrow('git', ['rev-parse', '--verify', `${options.ref ?? 'HEAD'}^{commit}`]).trim();
  const faults = [...workflowFaults(workflowTexts(commit)), ...absentTools(commit)];
  process.stdout.write(`${JSON.stringify({ commit, faults })}\n`);
  return faults.length === 0 ? 0 : 1;
}

/**
 * Every Gate run of a pull request's current head as one closed state each, or why there is none. It
 * prints identities and states only, never a title, body, log or annotation, and nothing it prints
 * admits a merge.
 */
function gateDiagnoseCommand(options) {
  const { repo, pr } = options;
  const [pull] = listedApi(repo, `pulls/${pr}`, '.', 'state,mergeable,head:{sha:.head.sha},base:{ref:.base.ref,sha:.base.sha}', []);
  const head = pull.head.sha;
  const io = prGateIo(repo);
  const resolved = pull.state === 'open' ? resolveCandidate(io, repo, head) : { decision: 'ignore', reason: 'pull-request-closed' };
  const ends = { pr, head, target: pull.base.ref, base: pull.base.sha };
  const change = io.changeScope(ends);
  const bound = { ...ends, mergeBase: change.mergeBase, scope: change.scope };
  const current = { ...bound, identity: prGateIdentity(bound) };
  const control = fetchRef('origin', `refs/heads/${DEV}`, `refs/remotes/origin/${DEV}`);
  const faults = [...workflowFaults(workflowTexts(control)), ...absentTools(control)];
  const automatic = [...workflowRuns(repo, 'e2e.yml', `head_sha=${head}`).filter((entry) => entry.event !== 'workflow_run'),
    ...io.recentOccurrences().filter((entry) => entry.display_title.endsWith(` · ${head}`))];
  const manual = workflowRuns(repo, 'e2e-nightly.yml', 'event=workflow_dispatch').filter((entry) => entry.display_title.includes(` · ${head} · PR ${pr} · `));
  const statuses = listedApi(repo, `commits/${head}/statuses?per_page=100`, '.[]', 'state,context,target_url');
  const describe = (entry) => {
    const occurrence = gateOccurrence(repo, entry.id);
    return { workflow: entry.path, event: entry.event, run: entry.id, attempt: occurrence.run.run_attempt,
      // Only these events run the default branch's or the dispatched revision's workflow at `head_sha`.
      control: ['workflow_run', 'workflow_dispatch'].includes(entry.event) ? entry.head_sha : null,
      jobs: occurrence.jobs.length, state: diagnoseOccurrence({ ...occurrence, statuses, repo, current }) };
  };
  const occurrences = [...automatic, ...manual].map(describe);
  const wakeRuns = faults.includes('wake-absent') ? [] : workflowRuns(repo, 'e2e-wake.yml', `head_sha=${head}`);
  process.stdout.write(`${JSON.stringify({ pr, head, target: current.target, base: current.base, candidate: `${resolved.decision}/${resolved.reason}`,
    scope: `${change.scope}/${change.reason}`, identity: current.identity, record: JSON.parse(prGateRecord(bound)),
    required: requiredStatusWriter({ statuses, occurrences }), control, faults, automatic: automatic.length === 0 ? diagnoseAbsence({ pull, faults, wakeRuns }) : 'triggered', occurrences }, null, 2)}\n`);
  return 0;
}

// A read-only check for the integration role immediately before a manual merge.
// An authorized sibling is accepted here only, never by the automatic queue.
function gateVerifyCommand(options) {
  const { repo, head, pr, 'expected-dev-tip': base, 'control-sha': controlSha } = options;
  if (![head, base, controlSha].every(id => /^[0-9a-f]{40}$/u.test(id)) ||
      runOrThrow('git', ['rev-parse', 'HEAD']).trim() !== controlSha) throw new Error('wrong-control');
  const io = prGateIo(repo);
  const bound = resolveCandidate(io, repo, head);
  if (bound.decision !== 'run' || bound.pr !== pr || bound.base !== base || bound.mergeBase !== base) {
    throw new Error('candidate-changed');
  }
  const reviewed = !io.currentControl(controlSha);
  if (reviewed) {
    if (PR_GATE_ACTIVE || bound.target !== DEV) throw new Error('wrong-control');
    verifyReview(ROOT, controlSha, base, head, pr);
  }
  if (!requiredPrPassed(io, { ...bound, repo, controlSha, reviewed }) ||
      resolveCandidate(io, repo, head).identity !== bound.identity) throw new Error('missing-current-pr-gate');
  process.stdout.write(JSON.stringify({ pr, head, base, controlSha, reviewed, status: REQUIRED_STATUS }) + '\n');
  return 0;
}

function cleanupCommand(options) {
  const { remote, ref, dryRun } = options;
  if (dryRun) {
    process.stdout.write(`[dry-run] git push --delete ${remote} ${ref}\n`);
    return 0;
  }
  const result = run('git', ['push', '--delete', remote, ref]);
  // A skipped candidate never pushed a ref; cleanup says so rather than failing the occurrence.
  if (result.status !== 0 && !/remote ref does not exist|unable to delete/iu.test(result.stderr)) {
    throw describeFailure('git', ['push', '--delete', ref], result);
  }
  process.stdout.write(`queue: deleted ${ref}\n`);
  return 0;
}

// ---- reporting a candidate's outcome --------------------------------------------------------

/**
 * Post one candidate's outcome on its own pull request. A platform's result is read back from the
 * payload-safe marker lines the platform job kept; a candidate the Owner reserved is announced
 * after the Windows job passed (ADR 0097: the only platform job), and one the queue refused to merge says why.
 */
function reportCommand(options) {
  const { repo, pr, platform } = options;
  const { reason } = options;
  const reserved = reason === 'reserved' ? reservationOf(repo, pr, options['reserved-path']) : null;
  const marker =
    reason === 'reserved'
      ? `this pull request is left to ${reserved.kind === 'control' ? 'a person' : 'the Owner'}`
      : reason === 'moved'
        ? 'is no longer the tree that would land'
        : reason === 'conflict'
          ? 'cannot be squashed onto the current'
          : `Nightly merge queue — ${platform}`;

  let lines;
  if (reason === undefined) {
    lines = formatResultComment({ platform, runUrl: runUrl(), result: null });
  } else {
    lines = formatCandidateComment({
      reason,
      dev: options.dev,
      devTip: options.devTip,
      reservedPath: reserved?.path,
      reservedKind: reserved?.kind,
    });
  }
  postComment(repo, pr, lines, { dryRun: options.dryRun, marker });
  process.stdout.write(`queue: reported #${pr} (${reason ?? platform})\n`);
  return 0;
}

/** What keeps a candidate from the queue's merge — read again here so the comment names a real path. */
function reservationOf(repo, pr, explicit) {
  if (explicit !== undefined) return ownerReservation([{ path: explicit }]) ?? { kind: 'record', path: explicit };
  return ownerReservation(pullRequestFiles(repo, pr)) ?? { kind: 'record', path: 'an Owner-reserved record' };
}

// ---- command line ---------------------------------------------------------------------------

const USAGE = `usage: node tools/nightly-queue.mjs <command> [options]

  list      [--repo <owner/name>] [--output <github-output file>]
  prepare   --pr <n> [--repo <…>] [--remote origin] [--dev <its target>] [--control-sha <sha>] [--output <github-output file>]
  merge     --pr <n> --head <sha> --expected-dev-tip <target sha> --candidate <prepared sha> --gate-run <id>
            --control-sha <the reviewed control sha that run started from> [--dry-run]
  cleanup   --ref <refs/heads/nightly/candidate-…> [--remote origin] [--dry-run]
  report    --pr <n> [--platform <label> | --reason conflict|moved|reserved
            [--dev <branch> --dev-tip <sha> --reserved-path <path>]] [--dry-run]
  pr-route  --head <sha> [--output <github-output file>]
  pr-status --head <sha>
  gate-preflight [--ref <commit>]
  gate-verify --pr <number> --head <sha> --expected-dev-tip <sha> --control-sha <sha>
  gate-diagnose --pr <n>
  full-gate-candidate --pr <n> --head <sha> --expected-dev-tip <sha>
  full-gate-status --pr <n> --head <sha> --expected-dev-tip <sha>

  The pr-* and full-gate-* commands run only in the trusted control jobs; gate-preflight and
  gate-diagnose only read, and admit nothing. --dev never retargets a pull
  request; it only has to name its actual target. --dry-run prints what would be pushed and merged
  and touches no remote.`;

const VALUE_FLAGS = new Set([
  'repo',
  'output',
  'pr',
  'remote',
  'dev',
  'ref',
  'head',
  'expected-dev-tip',
  'dev-tip',
  'platform',
  'reason',
  'reserved-path',
  'candidate',
  'gate-run',
  'control-sha',
]);

function parseArgs(argv) {
  const options = { _: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) {
      options._.push(token);
      continue;
    }
    const name = token.slice(2);
    if (name === 'dry-run') {
      options.dryRun = true;
      continue;
    }
    if (!VALUE_FLAGS.has(name)) throw new Error(`unknown option --${name}`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`--${name} needs a value`);
    index += 1;
    options[name] = value;
  }
  options.repo = options.repo ?? process.env.GITHUB_REPOSITORY ?? 'zhouy1017/ai7-harness';
  options.remote = options.remote ?? 'origin';
  options.requestedTarget = options.dev;
  options.dev = options.dev ?? DEV;
  options.dryRun = options.dryRun === true;
  return options;
}

export function main(argv) {
  const options = parseArgs(argv);
  const [command] = options._;

  if (command === 'list') return listCommand(options);

  if (['full-gate-candidate', 'full-gate-status'].includes(command)) {
    for (const required of ['pr', 'head', 'expected-dev-tip']) {
      if (options[required] === undefined) throw new Error(`${command} needs --${required}`);
    }
    if (!/^[a-f0-9]{40}$/u.test(options.head) || !/^[a-f0-9]{40}$/u.test(options['expected-dev-tip'])) throw new Error('invalid-gate-candidate');
    const gateOptions = { ...options, pr: Number(options.pr), expectedDevTip: options['expected-dev-tip'] };
    if (!/^[1-9][0-9]*$/u.test(options.pr) || !Number.isSafeInteger(gateOptions.pr)) throw new Error('invalid-gate-pull-request');
    // After the cutover a manual run still binds its exact candidate for a diagnosis, and can no longer
    // reach the status the automatic PR Gate owns.
    if (PR_GATE_ACTIVE && command === 'full-gate-status') throw new Error('manual-full-gate-retired-at-cutover');
    if (command === 'full-gate-candidate') {
      if (!fullGateCandidate(gateOptions)) throw new Error('unsupported-or-moved-full-gate-candidate');
      process.stdout.write('E2E_GATE/exact-full-set-candidate\n');
      return 0;
    }
    return fullGateCommand(gateOptions);
  }

  if (command === 'pr-route' || command === 'pr-status') {
    if (!/^[a-f0-9]{40}$/u.test(options.head ?? '')) throw new Error('invalid-gate-candidate');
    return command === 'pr-route' ? prRouteCommand(options) : prStatusCommand(options);
  }

  if (command === 'gate-verify') return gateVerifyCommand({ ...options, pr: Number(options.pr) });
  if (command === 'gate-preflight') return gatePreflightCommand(options);
  if (command === 'gate-diagnose') {
    if (!/^[1-9][0-9]*$/u.test(options.pr ?? '')) throw new Error('invalid-gate-pull-request');
    return gateDiagnoseCommand({ ...options, pr: Number(options.pr) });
  }

  if (command === 'prepare') {
    if (options.pr === undefined) throw new Error('prepare needs --pr');
    return prepareCommand({ ...options, pr: Number(options.pr) });
  }

  if (command === 'merge') {
    for (const required of ['pr', 'head', 'expected-dev-tip', 'candidate', 'gate-run']) {
      if (options[required] === undefined) throw new Error(`merge needs --${required}`);
    }
    if (!/^[a-f0-9]{40}$/u.test(options.candidate) || !/^[1-9][0-9]*$/u.test(options['gate-run']) ||
        (options['control-sha'] !== undefined && !/^[a-f0-9]{40}$/u.test(options['control-sha']))) throw new Error('invalid-gate-identity');
    return mergeCommand({
      ...options,
      pr: Number(options.pr),
      head: options.head,
      expectedDevTip: options['expected-dev-tip'],
    });
  }

  if (command === 'cleanup') {
    if (options.ref === undefined) throw new Error('cleanup needs --ref');
    if (!/^refs\/heads\/nightly\/candidate-[1-9][0-9]*-(?:[1-9][0-9]*|local-[0-9]+)$/u.test(options.ref)) throw new Error('cleanup-ref-outside-candidate-scope');
    return cleanupCommand(options);
  }

  if (command === 'report') {
    if (options.pr === undefined) throw new Error('report needs --pr');
    if (options.reason === undefined && options.platform === undefined) {
      throw new Error('report needs --platform or --reason');
    }
    return reportCommand({ ...options, pr: Number(options.pr), devTip: options['dev-tip'] });
  }

  process.stderr.write(`${USAGE}\n`);
  return 1;
}

export function runCli(argv = process.argv.slice(2)) {
  try {
    process.exitCode = main(argv);
  } catch (error) {
    process.stderr.write(`NIGHTLY_QUEUE/${/^[a-z-]+$/u.test(error?.message) ? error.message : 'unknown'}\n`);
    process.exitCode = 1;
  }
}
