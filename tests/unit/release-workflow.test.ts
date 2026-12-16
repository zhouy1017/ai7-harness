import { copyFile, link, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { fixedArchiveTime } from '../../src/shared/archive-time.js';
// @ts-expect-error Plain build tooling intentionally has no TypeScript declarations.
import { artifactName, assetNames, draftArguments, findBuild, findRelease, parsePrepareArguments, publicationNames, publish, readPublicationRecord, reconcilePublished, recheckTag, releaseCandidate, releasePlan, requireEmptyRelease, resolveNightlySource, resolveTag, selectArtifacts, selectTags, stageAssets, validatePush, verifyArchive, verifyArchiveEntries, verifyCheckout, verifyDownloads, verifyGate, verifyIdentity, verifyPublicationRecord, workflowPackageCandidate } from '../../tools/release.mjs';
// @ts-expect-error Plain build tooling intentionally has no TypeScript declarations.
import { parsePackageArguments } from '../../tools/package.mjs';
// @ts-expect-error Plain build tooling intentionally has no TypeScript declarations.
import { completedJobInAttempt } from '../../tools/ci/attempt-time.mjs';

const repo = 'zhouy1017/ai7-harness';
const candidate = releaseCandidate({ sha: 'a'.repeat(40), version: '0.4.1', gateRun: '123' });
const identity = { schema: 1, softwareVersion: '0.4.1', dataVersion: 1, buildNumber: 72, sourceCommit: candidate.sha, dirty: false };
const identityReader = async () => identity;
const time = (minute: number, second = 0) => `2026-10-21T01:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}Z`;
const run = { id: 123, run_attempt: 2, repository: { id: 7, full_name: repo }, head_repository: { id: 7, full_name: repo },
  path: '.github/workflows/e2e-nightly-queue.yml', event: 'workflow_dispatch', head_sha: 'b'.repeat(40),
  head_branch: 'dev', status: 'completed', conclusion: 'failure', run_started_at: time(0), updated_at: time(30) };
const workflowRun = { id: '123', attempt: '2', workflowSha: run.head_sha };
// Independent projection of the final Windows matrix, with synthetic IDs and times.
const checkout = 'Run actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803';
const setup = 'Run actions/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38';
const bootstrap = ['Activate repository-pinned pnpm', 'Check supported host and closed inputs'];
const admitted = 'J-01 + J-02 + J-08 + J-12 + J-15 + J-03 + J-04 + J-05 + J-06 + J-07 + J-09 + J-10 + J-11 + J-16 + J-13';
const passedJob = (name: string, start: number, end: number, steps: string[] = []) => ({ name, run_id: 123, run_attempt: 2,
  id: 500 + start, head_sha: run.head_sha,
  status: 'completed', conclusion: 'success', started_at: time(start), completed_at: time(end),
  steps: steps.map((name, index) => ({ name, number: index + 2, status: 'completed',
    started_at: time(start, index), completed_at: time(start, index + 1),
    conclusion: prOnly.has(name) ? 'skipped' : 'success' })) });
const prOnly = new Set(['Bind the current same-repository head and base', 'Restore the control dependencies',
  'Run the fixed counterexamples and affected fast contracts', 'Check types, scripts and versions', 'Run the one short desktop smoke']);
const windows = admitted.split(' + ').map((id, index) => ({
  ...passedJob(`Full Gate over the final dev / Windows ${id} ${candidate.sha}`, 2, 19, [
    'Check out exact source', 'Check out the reviewed control', 'Select exact Node', 'Require the selected immutable checkout',
    'Activate repository-pinned pnpm', 'Restore the control dependencies', 'Run the fixed counterexamples and affected fast contracts',
    'Check supported host and closed inputs', 'Restore optional verified Electron download cache', 'Restore exact declared inputs',
    'Check types, scripts and versions', 'Build the production-shaped subject', 'Run the one short desktop smoke', 'Run the selected Journey',
  ]), id: 600 + index,
}));
// The API may return jobs in any order. Persist IDs in plan order, independent of completion order.
const jobs = [
  passedJob('Resolve final dev once', 0, 1, [checkout, setup, 'Pin the final integrated source']),
  windows[0]!,
  passedJob('Package final dev (win-x64)', 21, 30, [checkout, setup, ...bootstrap, 'Restore exact declared dependencies',
    'Package without launching and stage only named outputs', 'Upload explicit inspection files']),
  passedJob(`Full Gate over the final dev / Plan Windows Journeys ${candidate.sha}`, 1, 2, [
    'Check out dispatched control source', 'Select exact Node', 'Bind the current same-repository head and base', 'Plan the Windows matrix',
  ]),
  ...windows.slice(1),
  passedJob(`Full Gate over the final dev / Confirm final dev ${candidate.sha}`, 20, 21, [
    'Check out trusted control source', 'Select exact Node', 'Verify this attempt and the final tip',
  ]),
];
const finalIds = [500, 501, ...windows.map(job => job.id), 520, 521];
// ADR 0097: the queue builds one Windows artifact; no macOS artifact exists to select or verify.
const artifacts = ['win32'].map((platform, index) => ({ id: index + 10, name: artifactName(candidate, run, platform),
  expired: false, expires_at: '2099-01-01T00:00:00Z', digest: `sha256:${'d'.repeat(64)}`,
  workflow_run: { id: 123, repository_id: 7, head_repository_id: 7, head_branch: 'dev', head_sha: run.head_sha } }));
const tagObject = 'e'.repeat(40);
const push = { repository: { full_name: repo }, created: true, deleted: false, forced: false,
  before: '0'.repeat(40), after: tagObject, ref: 'refs/tags/v0.4.1' };

async function fixture(root: string, platform: string, build = identity) {
  await mkdir(join(root, 'config'), { recursive: true });
  await mkdir(join(root, 'dist'));
  const manifest = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
  await writeFile(join(root, 'package.json'), JSON.stringify({ ...manifest, version: build.softwareVersion }));
  await writeFile(join(root, 'dist/build-identity.json'), JSON.stringify(build));
  await writeFile(join(root, 'pnpm-lock.yaml'), 'synthetic lock');
  await writeFile(join(root, 'config/dependency-artifacts.json'), '{}');
  await requireEmptyRelease(root);
  for (const directory of ['.builder', '.stage', '.resources', ...(platform === 'win32' ? ['AI7/data'] : [])]) {
    await mkdir(join(root, 'release', directory), { recursive: true });
  }
  for (const { source } of assetNames(build.softwareVersion, platform)) await writeFile(join(root, 'release', source), `synthetic ${source}`);
}

async function withFixture(body: (root: string) => Promise<void>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ai7-release-test-')));
  try { await body(root); } finally { await rm(root, { recursive: true, force: true }); }
}

describe('nightly source and artifact admission', () => {
  it.each([{ sha: 'dev' }, { sha: 'A'.repeat(40) }, { version: '../escape' }, { version: '1.0.0\nname=x' },
    { version: '01.0.0' }, { version: '1.0.0-beta.1' }, { gateRun: '0' }, { gateRun: '1;echo' }])('rejects invalid identity %j', (override) => {
    expect(() => releaseCandidate({ ...candidate, ...override })).toThrow();
  });

  it('preserves local preparation and side-effect-free help', () => {
    expect(releaseCandidate({ ...candidate, version: '1.0.0-rc.1' }).tag).toBe('v1.0.0-rc.1');
    expect(parsePrepareArguments(['--', '--help'])).toEqual({ help: true });
    for (const args of [[], ['--sha'], ['--publish'], ['__proto__', 'x'], ['--sha', candidate.sha, '--sha', candidate.sha]]) {
      expect(() => parsePrepareArguments(args)).toThrow();
    }
    expect(parsePackageArguments(['--build-only'])).toEqual({ list: false, buildOnly: true });
    expect(parsePackageArguments([])).toEqual({ list: false, buildOnly: false });
  });

  it('resolves immutable source for the existing Gate independently of reserved release-version syntax', () => {
    expect(resolveNightlySource(identity, '123')).toMatchObject({ sha: candidate.sha, eligible: true });
    expect(resolveNightlySource({ ...identity, softwareVersion: '0.4.1-beta.1+test' }, '123'))
      .toMatchObject({ sha: candidate.sha, version: '0.4.1-beta.1+test', eligible: false });
  });

  it('binds packaging to the queue while keeping workflow head distinct from final dev', () => {
    const env = { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REPOSITORY: repo,
      GITHUB_REF: 'refs/heads/dev', GITHUB_SHA: run.head_sha, GITHUB_WORKFLOW_SHA: run.head_sha,
      GITHUB_WORKFLOW_REF: `${repo}/.github/workflows/e2e-nightly-queue.yml@refs/heads/dev`, GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '2' };
    expect(() => workflowPackageCandidate(env, candidate)).not.toThrow();
    for (const patch of [{ GITHUB_REF: 'refs/heads/feature' }, { GITHUB_WORKFLOW_SHA: candidate.sha },
      { GITHUB_EVENT_NAME: 'pull_request' }, { GITHUB_REPOSITORY: 'other/repo' },
      { GITHUB_WORKFLOW_REF: `${repo}/.github/workflows/e2e-candidate.yml@refs/heads/dev` }, { GITHUB_RUN_ID: '999' }]) {
      expect(() => workflowPackageCandidate({ ...env, ...patch }, candidate)).toThrow(/workflow/);
    }
  });

  it('rejects a shortened final Journey list even with the right prefix and platform', () => {
    const shortened = { ...jobs[1], name: jobs[1]!.name.replace('Windows J-01', 'Windows J-02') };
    expect(() => verifyGate(candidate, run, [jobs[0], shortened, jobs[2], ...jobs.slice(3)])).toThrow(/gate/);
  });

  it.each([[500, 500], ['500', 500], [500, '500']])('rejects duplicate resolver and Gate job IDs %j and %j', (resolver, gate) => {
    const repeated = [{ ...jobs[0], id: resolver }, { ...jobs[1], id: gate }, jobs[2], ...jobs.slice(3)];
    expect(() => verifyGate(candidate, run, repeated)).toThrow(/AI7_RELEASE_FAILED\/gate$/);
  });

  it('rejects carried-over successful jobs even with fresh IDs and the new attempt number', () => {
    const retry = { ...run, run_attempt: 3, run_started_at: time(29) };
    const carried = jobs.map((job) => ({ ...job, id: job.id + 100, run_attempt: 3 }));
    expect(() => verifyGate(candidate, retry, carried)).toThrow(/gate-attempt/);
    expect(verifyGate(candidate, run, jobs)).toEqual(finalIds);
  });

  it('requires the workflow head and bounds every final job by the current attempt', () => {
    for (const patch of [{ run_started_at: undefined }, { updated_at: undefined }, { updated_at: time(29) },
      { run_started_at: time(31) }, { run_started_at: time(0).slice(0, -1) }]) {
      expect(() => verifyGate(candidate, { ...run, ...patch }, jobs)).toThrow(/gate-attempt/);
    }
    for (const patch of [{ head_sha: candidate.sha }, { head_sha: undefined }, { completed_at: undefined },
      { started_at: undefined }, { completed_at: time(1) }]) {
      expect(() => verifyGate(candidate, run, [jobs[0], { ...jobs[1], ...patch }, jobs[2], ...jobs.slice(3)])).toThrow(/gate-attempt/);
    }
    expect(() => verifyGate(candidate, run, [jobs[0], jobs[1], { ...jobs[2], completed_at: time(30, 1) }, ...jobs.slice(3)])).toThrow(/gate-attempt/);
  });

  it('requires ordered completed steps inside their job and ignores an optional skipped cache step', () => {
    const gate = jobs[1]!;
    const build = 'Build the production-shaped subject';
    for (const patch of [{ started_at: '2026-10-20T01:02:08Z', completed_at: '2026-10-20T01:02:09Z' },
      { started_at: undefined }, { completed_at: undefined }, { started_at: time(2, 13) },
      { started_at: time(2, 1) }, { completed_at: time(20, 1) }]) {
      const steps = gate.steps.map((step) => step.name === build ? { ...step, ...patch } : step);
      expect(() => verifyGate(candidate, run, [jobs[0], { ...gate, steps }, jobs[2], ...jobs.slice(3)])).toThrow(/gate-step/);
    }
    const steps = gate.steps.map((step) => step.conclusion === 'skipped' ? { ...step, started_at: null, completed_at: null } : step);
    expect(() => verifyGate(candidate, run, [jobs[0], { ...gate, steps }, jobs[2], ...jobs.slice(3)])).not.toThrow();
  });

  it('allows a live publisher to inspect completed prerequisites only for its exact occurrence', () => {
    const active = { ...run, status: 'in_progress', conclusion: null, updated_at: time(0) };
    const current = { runId: run.id, attempt: run.run_attempt, controlSha: run.head_sha };
    const job = jobs[1]!;
    expect(completedJobInAttempt(active, job, current)).toBe(true);
    expect(completedJobInAttempt(active, job)).toBe(false);
    for (const patch of [{ runId: 124 }, { attempt: 1 }, { attempt: undefined }, { controlSha: candidate.sha }]) {
      expect(completedJobInAttempt(active, job, { ...current, ...patch })).toBe(false);
      expect(completedJobInAttempt(run, job, { ...current, ...patch })).toBe(false);
    }
    for (const patch of [{ status: 'in_progress' }, { conclusion: 'skipped' }, { completed_at: null }, { run_attempt: 1 }]) {
      expect(completedJobInAttempt(active, { ...job, ...patch }, current)).toBe(false);
    }
    expect(completedJobInAttempt({ ...active, run_started_at: time(3) }, job, current)).toBe(false);
    expect(completedJobInAttempt({ ...active, conclusion: 'failure' }, job, current)).toBe(false);
    const absent = '0'.repeat(40);
    expect(completedJobInAttempt({ ...run, head_sha: absent }, { ...job, head_sha: absent })).toBe(false);
    expect(() => verifyGate(candidate, active, jobs)).toThrow(/nightly-run/);
  });

  it.each(['Pin the final integrated source', 'Run the selected Journey', 'Build the production-shaped subject',
    'Package without launching and stage only named outputs', 'Upload explicit inspection files'])('requires successful %s exactly once', (name) => {
    const change = (replacement: (step: typeof jobs[number]['steps'][number]) => typeof jobs[number]['steps']) =>
      jobs.map((job) => ({ ...job, steps: job.steps.flatMap((step) => step.name === name ? replacement(step) : [step]) }));
    for (const invalid of [change(() => []), change((step) => [step, step]), change((step) => [{ ...step, conclusion: 'skipped' }]),
      change((step) => [{ ...step, status: 'in_progress' }]), change((step) => [{ ...step, number: 1 }])]) {
      expect(() => verifyGate(candidate, run, invalid)).toThrow(/gate/);
    }
  });

  it('requires the exact final-dev Windows Gate and package jobs, even when the enclosing queue failed a candidate', () => {
    expect(() => verifyGate(candidate, run, jobs)).not.toThrow();
    const extraCandidate = passedJob('Candidate #9 / J-01 + admitted set (macOS 15 arm64)', 1, 2);
    expect(() => verifyGate(candidate, run, [...jobs, { ...extraCandidate, id: 800, conclusion: 'failure' }])).not.toThrow();
    for (const patch of [{ path: '.github/workflows/e2e-nightly.yml' }, { event: 'pull_request' },
      { head_repository: { id: 8, full_name: 'fork/repo' } }, { head_branch: 'nightly/candidate-9' },
      { status: 'in_progress' }, { conclusion: 'cancelled' }, { run_attempt: 3 }, { id: 999 }]) {
      expect(() => verifyGate(candidate, { ...run, ...patch }, jobs)).toThrow();
    }
    expect(() => verifyGate(candidate, run, jobs.slice(0, -1))).toThrow(/gate/);
    expect(() => verifyGate(candidate, run, [jobs[0], { ...jobs[1], run_attempt: 1 }, jobs[2], ...jobs.slice(3)])).toThrow(/gate/);
    expect(() => verifyGate(candidate, run, [...jobs, jobs[1]])).toThrow(/gate/);
    // ADR 0097: the Windows Gate job (index 1) and the Windows package job (index 2) are each required.
    for (const at of [1, 2]) {
      for (const status of ['failure', 'skipped', 'cancelled']) {
        expect(() => verifyGate(candidate, run, jobs.map((job, index) => index === at ? { ...job, conclusion: status } : job))).toThrow(/gate/);
      }
    }
    const windowsCandidate = passedJob('Candidate #9 / J-01 + admitted set (Windows Server 2025 x64 CI)', 2, 20);
    expect(() => verifyGate(candidate, run, jobs.map((job, index) => index === 1 ? windowsCandidate : job))).toThrow(/gate/);
    expect(() => verifyGate(candidate, run, jobs.map((job, index) => index === 2 ? extraCandidate : job))).toThrow(/gate/);
    expect(() => verifyGate(candidate, run, jobs.map((job, index) => index === 1 ? { ...job, steps: [] } : job))).toThrow(/gate/);
    expect(() => verifyGate(candidate, run, jobs.map((job, index) => index === 1 ? { ...job, started_at: time(0) } : job))).toThrow(/gate-order/);
    expect(() => verifyGate(candidate, run, jobs.map((job, index) => index === 2 ? { ...job, started_at: time(3) } : job))).toThrow(/gate-order/);
  });

  it('selects exactly one unexpired Windows artifact from the exact run/attempt, never PR, macOS or older-attempt files', () => {
    expect(selectArtifacts(candidate, run, artifacts)).toEqual(artifacts);
    expect(() => selectArtifacts(candidate, run, [])).toThrow(/artifact-set/);
    expect(() => selectArtifacts(candidate, run, [{ ...artifacts[0], name: artifactName(candidate, run, 'darwin') }])).toThrow(/artifact-set/);
    expect(() => selectArtifacts(candidate, run, [...artifacts, artifacts[0]])).toThrow(/artifact-set/);
    expect(() => selectArtifacts(candidate, { ...run, run_attempt: 3 }, artifacts)).toThrow(/artifact-set/);
    for (const patch of [{ expired: true }, { expires_at: time(0) }, { digest: null },
      { workflow_run: { ...artifacts[0]!.workflow_run, head_sha: candidate.sha } },
      { workflow_run: { ...artifacts[0]!.workflow_run, head_repository_id: 8 } }]) {
      expect(() => selectArtifacts(candidate, run, [{ ...artifacts[0], ...patch }])).toThrow(/artifact-provenance/);
    }
  });

  it('uses the canonical clean identity and rejects run-number substitutions and built identity drift', async () => {
    expect(verifyIdentity(identity, candidate)).toEqual(identity);
    for (const patch of [{ dirty: true }, { dataVersion: 0 }, { buildNumber: 0 }, { buildNumber: 1.5 },
      { sourceCommit: run.head_sha }, { softwareVersion: '9.0.0' }, { workflowRun: 123 }]) {
      expect(() => verifyIdentity({ ...identity, ...patch }, candidate)).toThrow(/identity/);
    }
    await withFixture(async (root) => {
      await fixture(root, 'win32');
      await writeFile(join(root, 'dist/build-identity.json'), JSON.stringify({ ...identity, buildNumber: 123 }));
      await expect(stageAssets(root, candidate, 'win32', workflowRun, identityReader)).rejects.toThrow(/built-identity/);
    });
  });
});

type Asset = { name: string; size: number; sha256: string };
const digest = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');

// Independent, in-process substitutes for the trusted event ledger, exact-attempt API and original files.
// No event field or candidate output supplies the ledger, clock, policy or current creation ID.
async function rehearsal(root: string, version = '0.4.1', issuerId: number | string = 8, actorId: number | string = 9) {
  const build = { ...identity, softwareVersion: version };
  const subject = { ...candidate, version, tag: `v${version}` };
  await fixture(root, 'win32', build);
  const files = await stageAssets(root, subject, 'win32', workflowRun, async () => build);
  const assets: Asset[] = [];
  const entries: Record<string, Uint8Array> = {};
  for (const file of files) {
    const data = await readFile(file);
    entries[basename(file)] = data;
    assets.push({ name: basename(file), size: data.length, sha256: digest(data) });
  }
  const archive = join(root, 'win-x64.zip');
  const bytes = zipSync(entries, { mtime: fixedArchiveTime() });
  await writeFile(archive, bytes);
  const artifact = { ...artifacts[0]!, digest: `sha256:${digest(bytes)}` };
  const batch = {
    repository: run.repository, sha: subject.sha, version, tag: subject.tag, identity: build,
    runId: '123', attempt: '2', workflowSha: run.head_sha, policySha: 'c'.repeat(40),
    jobIds: finalIds, journeys: admitted.split(' + '),
    artifacts: [{ id: 10, name: artifact.name, digest: artifact.digest }], assets,
  };
  const batchDigest = digest(JSON.stringify(batch));
  const results = assets.slice(0, 2).map((asset, index) => ({
    ...asset, batchDigest, artifactId: 10, completedAt: time(32 + index), empty: 'success', upgrade: 'success',
  }));
  const acceptance = { id: 'verified-pair', issuerId, results, issuedAt: time(34), expiresAt: time(55) };
  const grants = ['tag', 'publish'].map((action) => ({
    id: `grant-${action}`, action, actorId, acceptanceId: acceptance.id, batchDigest, issuedAt: time(36), expiresAt: time(55),
  }));
  const reservation = { tagObject, actorId, batchDigest, grantIds: ['grant-tag', 'grant-publish'], reservedAt: time(37) };
  const creation = { eventId: 'original', runId: 456, pushedAt: time(38), tagObject };
  const prior = { batch, acceptance, grants, reservation, creation,
    preflight: { sha: subject.sha, conclusion: 'success', completedAt: time(35) } };
  const event = { ...push, repository: { ...run.repository }, ref: `refs/tags/${subject.tag}`, sender: { id: actorId },
    eventId: creation.eventId, runId: 456, attempt: 1, pushedAt: creation.pushedAt, head_commit: { id: subject.sha } };
  const remote = { run: structuredClone(run), jobs: structuredClone(jobs), artifacts: [artifact], tagObject,
    version, currentEvent: 'original', prior: structuredClone(prior) as typeof prior | null };
  const request = async (path: string): Promise<unknown> => {
    if (path === 'actions/runs/123/attempts/2') return remote.run;
    if (path.startsWith('actions/runs/123/attempts/2/jobs?')) return { jobs: remote.jobs };
    if (path.startsWith('actions/runs/123/artifacts?')) return { artifacts: remote.artifacts };
    if (path === `git/ref/tags/${subject.tag}`) return { object: { type: 'tag', sha: remote.tagObject } };
    if (path === `git/tags/${remote.tagObject}`) return { object: { type: 'commit', sha: subject.sha } };
    throw new Error('unexpected read');
  };
  const control = {
    request, readPrior: async (id: string) => id === 'original' ? remote.prior : null,
    currentCreation: async () => remote.currentEvent, now: () => Date.parse(time(40)),
    issuerId, policySha: 'c'.repeat(40), workflowSha: run.head_sha,
    source: root, directory: join(root, 'release', 'upload'), archive, identityReader: async () => build,
    listEntries: async (path: string) => Object.keys(unzipSync(await readFile(path))),
    git: (args: string[]) => {
      if (args[0] === 'rev-parse') return subject.sha;
      if (args[0] === 'show') return JSON.stringify({ version: remote.version });
      if (args[0] === 'status' || args[0] === 'merge-base') return '';
      throw new Error('unexpected git operation');
    },
  };
  return { event, control, prior, remote, assets };
}

function destination({ control, event }: Awaited<ReturnType<typeof rehearsal>>) {
  const writes: string[] = [];
  const uploaded: Array<Asset & { state: string; digest: string }> = [];
  const releases: Array<{ id: number; tag_name: string; target_commitish: string; draft: boolean; prerelease: boolean; body: string }> = [];
  const read = control.request;
  control.request = async (path: string) => {
    if (path.startsWith('releases?')) return releases;
    if (path.startsWith('releases/25/assets?')) return uploaded;
    return read(path);
  };
  const write = async (operation: { type: 'draft'; record: typeof candidate; prerelease: boolean } |
    { type: 'upload'; id: number; name: string } | { type: 'publish'; id: number; make_latest: string }) => {
    writes.push(operation.type);
    if (operation.type === 'draft') {
      const { record } = operation;
      releases.push({ id: 25, tag_name: record.tag, target_commitish: record.sha, draft: true, prerelease: operation.prerelease,
        body: `<!-- ai7-windows-release-v2 ${JSON.stringify(record)} -->` });
    } else if (operation.type === 'upload') {
      expect(operation.id).toBe(25);
      const bytes = await readFile(join(control.directory, operation.name));
      uploaded.push({ name: operation.name, size: bytes.length, sha256: digest(bytes), state: 'uploaded', digest: `sha256:${digest(bytes)}` });
    } else if (operation.type === 'publish') {
      expect(operation.id).toBe(25);
      expect(operation.make_latest).toBe(releases[0]!.prerelease ? 'false' : 'legacy');
      releases[0]!.draft = false;
    } else throw new Error('unexpected write');
  };
  const deliver = (payload = event, kind = 'push') => publish(payload, kind, control, write);
  return { writes, uploaded, releases, deliver, write };
}

describe('admission of the original authorized push', () => {
  it('checks only the recorded attempt and rejects version drift, lightweight tags and replacement annotations', async () => withFixture(async (root) => {
    const { event, control, remote } = await rehearsal(root);
    const select = () => selectTags(event, 'push', control);
    await expect(select()).resolves.toMatchObject([{ tag: 'v0.4.1', tagObject, sha: candidate.sha, runId: '123', attempt: '2' }]);
    remote.version = '0.4.2';
    await expect(select()).rejects.toThrow(/version/);
    remote.version = candidate.version;
    remote.tagObject = 'f'.repeat(40);
    await expect(select()).rejects.toThrow(/tag-moved/);
    remote.tagObject = candidate.sha;
    event.after = candidate.sha;
    await expect(select()).rejects.toThrow(/tag-object/);
  }));
});

describe('isolated publication destination', () => {
  it.each([[9, 9], ['9', 9], [9, '9'], ['9', '9']])('rejects self-issuance for issuer %j and tagger %j before writing',
    (issuer, actor) => withFixture(async (root) => {
      const { deliver, writes } = destination(await rehearsal(root, candidate.version, issuer, actor));
      await expect.soft(deliver()).rejects.toThrow(/prior-evidence/);
      expect(writes).toHaveLength(0);
    }));

  it('accepts distinct issuer and tagger IDs across decimal representations', async () => withFixture(async (root) => {
    const { deliver, writes } = destination(await rehearsal(root, candidate.version, '8', 9));
    await deliver();
    expect(writes).toEqual(['draft', 'upload', 'upload', 'upload', 'upload', 'publish']);
  }));

  it('rejects later attempts, moved or recreated refs and any substituted source or batch without writing', async () => withFixture(async (root) => {
    const fixture = await rehearsal(root);
    const { remote, event, control } = fixture;
    const { deliver, writes } = destination(fixture);
    await expect(deliver({ ...event, attempt: 2 })).rejects.toThrow(/original-event/);
    await expect(deliver({ ...event, sender: { id: 10 } })).rejects.toThrow(/prior-evidence/);
    await expect(deliver({ ...event, repository: { ...event.repository, id: 10 } })).rejects.toThrow(/original-event/);
    await expect(deliver({ ...event, runId: 789 })).rejects.toThrow(/original-event/);
    remote.currentEvent = 'recreated';
    await expect(deliver({ ...event, eventId: remote.currentEvent })).rejects.toThrow(/prior-evidence/);
    await expect(deliver()).rejects.toThrow(/original-event/);
    remote.currentEvent = 'original';
    remote.tagObject = '1'.repeat(40);
    await expect(deliver()).rejects.toThrow(/tag-moved/);
    remote.tagObject = tagObject;
    remote.run.run_started_at = time(29);
    await expect(deliver()).rejects.toThrow(/gate-attempt/);
    remote.run.run_started_at = run.run_started_at;
    remote.run.run_attempt++;
    await expect(deliver()).rejects.toThrow(/run/);
    remote.run.run_attempt--;
    remote.run.id++;
    await expect(deliver()).rejects.toThrow(/run/);
    remote.run.id--;
    remote.jobs[1]!.id += 100;
    await expect(deliver()).rejects.toThrow(/batch/);
    remote.jobs[1]!.id -= 100;
    const [original] = remote.artifacts;
    for (const patch of [{ id: 11 }, { digest: `sha256:${'a'.repeat(64)}` }, { expired: true }]) {
      remote.artifacts = [{ ...original!, ...patch }];
      await expect(deliver()).rejects.toThrow(/artifact-/);
    }
    remote.artifacts = [original!];
    const originalBytes = await readFile(control.archive);
    await writeFile(control.archive, 'wrong archive');
    await expect(deliver()).rejects.toThrow(/archive-digest/);
    await writeFile(control.archive, originalBytes);
    const file = join(control.directory, fixture.assets[0]!.name);
    await writeFile(file, 'different bytes');
    await expect(deliver()).rejects.toThrow(/digest/);
    await rm(file);
    await expect(deliver()).rejects.toThrow(/AI7_RELEASE_FAILED\/asset/);
    expect(writes).toEqual([]);
  }));

  it('requires the original ZIP inventory before reading the extracted files', async () => withFixture(async (root) => {
    const fixture = await rehearsal(root);
    const { control } = fixture;
    const { deliver, writes } = destination(fixture);
    const list = control.listEntries;
    control.listEntries = async (path) => [...await list(path), 'unexpected'];
    await expect(deliver()).rejects.toThrow(/archive-entries/);
    expect(writes).toEqual([]);
  }));

  it('stops if the draft is published during revalidation, before writing any asset', async () => withFixture(async (root) => {
    const fixture = await rehearsal(root);
    const { control, prior } = fixture;
    const { deliver, releases, writes } = destination(fixture);
    control.readPrior = async () => {
      if (releases[0]) releases[0].draft = false;
      return prior;
    };
    await expect(deliver()).rejects.toThrow(/draft/);
    expect(writes).toEqual(['draft']);
  }));

  it('blocks incomplete, late, expired and cross-batch evidence before the first write', async () => withFixture(async (root) => {
    const fixture = await rehearsal(root);
    const { prior, remote } = fixture;
    const { deliver, writes } = destination(fixture);
    const reject = async (code: RegExp, change: (record: typeof prior) => void) => {
      remote.prior = structuredClone(prior);
      change(remote.prior);
      await expect(deliver()).rejects.toThrow(code);
      expect(writes).toEqual([]);
    };
    await reject(/control/, (p) => p.batch.journeys.pop());
    await reject(/control/, (p) => { p.batch.policySha = 'd'.repeat(40); });
    await reject(/prior-evidence/, (p) => { p.acceptance.issuerId = 9; });
    await reject(/prior-evidence/, (p) => {
      Object.assign(p.acceptance, { id: 9 });
      for (const grant of p.grants) Object.assign(grant, { acceptanceId: 9 });
    });
    await reject(/prior-evidence/, (p) => { p.acceptance.issuedAt = time(34).slice(0, -1); });
    await reject(/prior-evidence/, (p) => { p.acceptance.issuedAt = time(39); });
    await reject(/prior-evidence/, (p) => { p.acceptance.expiresAt = time(40); });
    await reject(/prior-evidence/, (p) => { p.reservation.reservedAt = time(38); });
    await reject(/acceptance/, (p) => p.acceptance.results.pop());
    for (const patch of [{ empty: 'failure' }, { upgrade: 'skipped' }, { completedAt: time(29) }, { completedAt: time(39) },
      { artifactId: 11 }, { batchDigest: 'e'.repeat(64) }, { sha256: 'd'.repeat(64) }]) {
      await reject(/acceptance/, (p) => { Object.assign(p.acceptance.results[1]!, patch); });
    }
    await reject(/stable-preflight/, (p) => { p.preflight.conclusion = 'failure'; });
    await reject(/grants/, (p) => p.grants.pop());
    await reject(/grants/, (p) => { p.grants[1]!.issuedAt = time(38); });
    await reject(/grants/, (p) => { p.grants[1]!.expiresAt = time(39); });
    await reject(/grants/, (p) => { p.grants[0]!.acceptanceId = 'another'; });
    await reject(/grants/, (p) => { p.reservation.grantIds.reverse(); });
    await reject(/asset-binding/, (p) => { p.batch.assets[1]!.sha256 = 'c'.repeat(64); });
  }));

  it('reads back an interrupted upload, holds on changed evidence and fills only that draft’s missing files', async () => withFixture(async (root) => {
    const fixture = await rehearsal(root);
    const { remote, event, control, prior } = fixture;
    const { deliver, writes, uploaded, write } = destination(fixture);
    await expect(publish(event, 'push', control, async (operation: Parameters<typeof write>[0]) => {
      await write(operation);
      if (uploaded.length === 1) throw new Error('interrupted');
    })).rejects.toThrow(/interrupted/);
    expect(writes).toEqual(['draft', 'upload']);
    remote.prior!.grants.pop();
    await expect(deliver()).rejects.toThrow(/grants/);
    remote.prior = structuredClone(prior);
    remote.prior.grants[1]!.issuedAt = '2026-10-21T01:36:01Z';
    await expect(deliver()).rejects.toThrow(/existing-release/);
    expect(writes).toEqual(['draft', 'upload']);
    remote.prior = prior;
    await deliver();
    expect(writes).toEqual(['draft', 'upload', 'upload', 'upload', 'upload', 'publish']);
    expect(new Set(uploaded.map((file) => file.name)).size).toBe(4);
  }));

  it('revalidates the prior record before a draft and each subsequent write', async () => withFixture(async (root) => {
    const fixture = await rehearsal(root);
    const { control, prior } = fixture;
    const { deliver, writes } = destination(fixture);
    for (const after of [0, 2, 5]) {
      let reads = 0;
      control.readPrior = async () => (++reads > 1 && writes.length === after) ? null : prior;
      await expect(deliver()).rejects.toThrow(/prior-evidence/);
      expect(writes).toHaveLength(after);
    }
  }));

  it('never upgrades an early push, including after the package, acceptance, nightly completion and replay', async () => withFixture(async (root) => {
    const fixture = await rehearsal(root);
    const { remote, event, prior } = fixture;
    const { deliver, writes } = destination(fixture);
    const early = { ...event, pushedAt: time(29) };
    remote.prior = null;
    const originals = remote.artifacts;
    remote.artifacts = [];
    await expect(deliver(early)).rejects.toThrow(/prior-evidence/);
    remote.artifacts = originals;
    await expect(deliver(early)).rejects.toThrow(/prior-evidence/);
    await expect(deliver(early, 'workflow_run')).rejects.toThrow(/workflow/);
    remote.prior = prior;
    prior.creation.pushedAt = early.pushedAt;
    await expect(deliver(early)).rejects.toThrow(/prior-evidence/);
    await expect(deliver({ ...early, attempt: 2 })).rejects.toThrow(/original-event/);
    expect(writes).toEqual([]);
  }));

  it.each(['0.4.1', '0.4.1-rc.10'])('delivers the original four %s files once, then verifies read-only', async (version) => withFixture(async (root) => {
    const fixture = await rehearsal(root, version);
    const { deliver, writes, uploaded, releases } = destination(fixture);
    await deliver();
    const expected = ['draft', 'upload', 'upload', 'upload', 'upload', 'publish'];
    expect(writes).toEqual(expected);
    expect(releases[0]).toMatchObject({ draft: false, prerelease: version.endsWith('-rc.10') });
    expect(uploaded.map((asset) => asset.name).sort()).toEqual(publicationNames(version));
    await deliver();
    expect(writes).toEqual(expected);
    uploaded.pop();
    await expect(deliver()).rejects.toThrow(/partial-published/);
    expect(writes).toEqual(expected);
  }));
});

describe('tag timing and immutable published releases', () => {
  const tagRequest = async (path: string) => {
    if (path.startsWith('git/ref/')) return { object: { type: 'tag', sha: tagObject } };
    if (path.startsWith('git/tags/')) return { object: { type: 'commit', sha: candidate.sha } };
    throw new Error(`unexpected ${path}`);
  };

  it('peels historical tags and checks the exact pushed object even when the same commit is reannotated', async () => {
    const tag = await resolveTag(candidate.tag, tagRequest);
    expect(tag).toEqual({ tag: candidate.tag, tagObject, sha: candidate.sha, version: candidate.version });
    await expect(recheckTag(tag, tagRequest)).resolves.toBeUndefined();
    await expect(recheckTag({ ...tag, tagObject: 'f'.repeat(40) }, tagRequest)).rejects.toThrow(/tag-moved/);
    const lightweight = await resolveTag(candidate.tag, async () => ({ object: { type: 'commit', sha: candidate.sha } }));
    expect(lightweight.tagObject).toBe(candidate.sha);
    await expect(recheckTag(lightweight, tagRequest)).rejects.toThrow(/tag-moved/);
    expect(validatePush(push)).toBe(candidate.tag);
    for (const patch of [{ forced: true }, { deleted: true }, { created: false }, { before: candidate.sha },
      { ref: 'refs/tags/v01.0.0' }, { repository: { full_name: 'fork/repo' } }]) {
      expect(() => validatePush({ ...push, ...patch })).toThrow(/tag-event/);
    }
  });

  it('never looks up a tag from a completed nightly or a later build by source', async () => {
    const event = { repository: { full_name: repo }, action: 'completed', workflow_run: run };
    const request = async (path: string) => {
      if (path === 'actions/runs/123') return run;
      if (path.startsWith('actions/runs/123/artifacts?')) return { artifacts };
      if (path.startsWith('git/matching-refs/')) return [{ ref: `refs/tags/${candidate.tag}` }];
      return tagRequest(path);
    };
    await expect(selectTags(event, 'workflow_run', request, () => candidate.version)).rejects.toThrow(/workflow/);
    await expect(findBuild({ ...candidate, runId: null }, async () => ({ workflow_runs: [] }))).rejects.toThrow(/run/);
    await expect(findBuild({ ...candidate, runId: '123' }, request)).rejects.toThrow(/run/);
  });

  it('rejects even a matching push without independent prior evidence', async () => {
    await expect(selectTags({ ...push, accepted: true, authorized: true }, 'push', tagRequest, () => candidate.version))
      .rejects.toThrow(/prior-evidence/);
  });

  it('finds partial drafts past the first page rather than treating them as missing published releases', async () => {
    const draft = { id: 1234, tag_name: candidate.tag, draft: true };
    const request = async (path: string) => path.endsWith('page=1')
      ? Array.from({ length: 100 }, (_, index) => ({ tag_name: `v2.0.${index}` })) : [draft];
    await expect(findRelease(candidate, request)).resolves.toEqual(draft);
    await expect(findRelease(candidate, async () => [draft, draft])).rejects.toThrow(/duplicate-release/);
  });

  it('resumes only missing draft assets and never replaces a published build or uploaded bytes', () => {
    const asset = { name: 'synthetic.zip', size: 8, sha256: 'f'.repeat(64) };
    const record = { schema: 2, sha: candidate.sha, version: candidate.version, tag: candidate.tag, tagObject,
      runId: '123', attempt: '2', assets: [asset] };
    const release = { tag_name: candidate.tag, target_commitish: candidate.sha, draft: true, prerelease: false,
      body: `inspection\n<!-- ai7-windows-release-v2 ${JSON.stringify(record)} -->\n` };
    expect(readPublicationRecord(release)).toEqual(record);
    expect(releasePlan(release, record, [])).toEqual({ missing: ['synthetic.zip'], publish: true });
    const uploaded = { ...asset, state: 'uploaded', digest: `sha256:${asset.sha256}` };
    expect(releasePlan(release, record, [uploaded])).toEqual({ missing: [], publish: true });
    expect(releasePlan({ ...release, draft: false }, record, [uploaded])).toEqual({ missing: [], publish: false });
    expect(() => releasePlan({ ...release, draft: false }, record, [])).toThrow(/partial-published/);
    expect(() => releasePlan(release, { ...record, runId: '124' }, [uploaded])).toThrow(/existing-release/);
    expect(() => releasePlan(release, { ...record, attempt: '3' }, [uploaded])).toThrow(/existing-release/);
    expect(() => releasePlan(release, { ...record, tagObject: 'a'.repeat(40) }, [uploaded])).toThrow(/existing-release/);
    for (const patch of [{ digest: `sha256:${'0'.repeat(64)}` }, { state: 'starter' }, { name: 'surprise.zip' }, { size: 9 }]) {
      expect(() => releasePlan(release, record, [{ ...uploaded, ...patch }])).toThrow(/release-assets/);
    }
    expect(() => releasePlan(release, record, [uploaded, uploaded])).toThrow(/release-assets/);
    const args = draftArguments(candidate, [], resolve('notes.md'));
    expect(args).toEqual(expect.arrayContaining(['--draft', '--verify-tag']));
    expect(args).not.toContain('--prerelease');
    expect(draftArguments({ ...candidate, version: '1.0.0-rc.1' }, [], resolve('notes.md'))).toEqual(expect.arrayContaining(['--prerelease', '--latest=false']));
    expect(args).not.toContain('--clobber');
  });

  it('verifies durable Windows-only published assets without requiring expired nightly archives', async () => {
    const bound = { ...candidate, tagObject };
    const assetRecords = publicationNames(candidate.version).map((name: string) => ({ name, size: 8, sha256: 'f'.repeat(64) }));
    const record = { schema: 2, sha: candidate.sha, version: candidate.version, tag: candidate.tag, tagObject, identity,
      workflowSha: run.head_sha, runId: '123', attempt: '2', assets: assetRecords,
      artifacts: artifacts.map(({ id, name, digest }) => ({ id, name, digest })) };
    const release = { id: 25, tag_name: candidate.tag, target_commitish: candidate.sha, draft: false, prerelease: false,
      body: `Windows\n<!-- ai7-windows-release-v2 ${JSON.stringify(record)} -->\n` };
    const uploaded = assetRecords.map((asset: { name: string; size: number; sha256: string }) =>
      ({ ...asset, state: 'uploaded', digest: `sha256:${asset.sha256}` }));
    const paths: string[] = [];
    const request = async (path: string) => {
      paths.push(path);
      if (path.startsWith('releases/25/assets?')) return uploaded;
      if (path.startsWith('git/')) return tagRequest(path);
      throw new Error('Published retries must not depend on ephemeral nightly evidence');
    };
    await expect(reconcilePublished(release, bound, identity, request)).resolves.toBe(true);
    expect(paths.some((path) => path.startsWith('actions/'))).toBe(false);
    expect(publicationNames(candidate.version)).toEqual([
      'AI7-0.4.1-win-x64-portable.zip', 'AI7-0.4.1-win-x64-setup.exe', 'SHA256SUMS-win-x64.txt', 'provenance-win-x64.json',
    ]);
    expect(() => verifyPublicationRecord({ ...record, assets: [...assetRecords, { name: 'mac.dmg', size: 8, sha256: 'f'.repeat(64) }] }, bound, identity)).toThrow();
    expect(() => verifyPublicationRecord({ ...record, identity: { ...identity, dataVersion: 2 } }, bound, identity)).toThrow();
    expect(() => verifyPublicationRecord({ ...record, artifacts: [record.artifacts[0], record.artifacts[0]] }, bound, identity)).toThrow();
    await expect(reconcilePublished(release, { ...bound, tagObject: 'f'.repeat(40) }, identity, request)).rejects.toThrow();
    await expect(reconcilePublished(release, bound, identity, async (path: string) => path.startsWith('releases/') ? uploaded.slice(1) : request(path)))
      .rejects.toThrow(/partial-published/);
    await expect(reconcilePublished({ ...release, draft: true }, bound, identity, request)).resolves.toBe(false);
  });
});

describe('explicit packaging and byte verification', () => {
  it('refuses dirty/wrong-head checkouts and version drift', async () => withFixture(async (root) => {
    await fixture(root, 'win32');
    const cleanGit = (args: string[]) => args[0] === 'rev-parse' ? candidate.sha : '';
    await expect(verifyCheckout(root, candidate, cleanGit)).resolves.toHaveProperty('version', candidate.version);
    await expect(verifyCheckout(root, candidate, () => 'wrong')).rejects.toThrow(/checkout/);
    await expect(verifyCheckout(root, candidate, (args: string[]) => args[0] === 'rev-parse' ? candidate.sha : ' M file')).rejects.toThrow(/dirty/);
    await expect(verifyCheckout(root, { ...candidate, version: '1.0.0' }, cleanGit)).rejects.toThrow(/version/);
  }));

  it('verifies the archive digest before parsing an exact allowlisted entry set', async () => withFixture(async (root) => {
    const path = join(root, 'synthetic.zip');
    await writeFile(path, 'synthetic archive');
    const digest = `sha256:${createHash('sha256').update('synthetic archive').digest('hex')}`;
    await expect(verifyArchive(path, { digest })).resolves.toBeUndefined();
    await expect(verifyArchive(path, { digest: `sha256:${'a'.repeat(64)}` })).rejects.toThrow(/archive-digest/);
    expect(() => verifyArchiveEntries(['one', 'two'], ['two', 'one'])).not.toThrow();
    for (const entries of [['../one', 'two'], ['one', 'one'], ['one'], ['one', 'two', 'other']]) {
      expect(() => verifyArchiveEntries(entries, ['one', 'two'])).toThrow(/archive-entries/);
    }
  }));

  it('stages complete fresh assets and rejects run/source/input drift, tampering, missing or extra files', async () => withFixture(async (root) => {
    const download = join(root, 'download');
    await mkdir(download);
    for (const platform of ['win32']) {
      const source = join(root, platform);
      await mkdir(source);
      await fixture(source, platform);
      const files = await stageAssets(source, candidate, platform, workflowRun, identityReader);
      for (const file of files) await copyFile(file, join(download, basename(file)));
    }
    const source = join(root, 'win32');
    const verify = (selectedRun = workflowRun) => verifyDownloads(source, download, candidate, selectedRun, identityReader);
    const files = await verify();
    expect(files).toHaveLength(4);
    for (const patch of [{ attempt: '1' }, { id: '124' }, { workflowSha: candidate.sha }]) {
      await expect(verify({ ...workflowRun, ...patch })).rejects.toThrow(/provenance/);
    }
    const provenance = join(download, 'provenance-win-x64.json');
    const original = await readFile(provenance, 'utf8');
    for (const patch of [{ identity: { ...identity, buildNumber: 123 } }, { signed: true }, { inputs: {} }]) {
      await writeFile(provenance, JSON.stringify({ ...JSON.parse(original), ...patch }));
      await expect(verify()).rejects.toThrow(/provenance/);
    }
    await writeFile(provenance, original);
    await writeFile(join(download, 'unexpected.txt'), 'synthetic');
    await expect(verify()).rejects.toThrow(/unexpected-download/);
    await rm(join(download, 'unexpected.txt'));
    await writeFile(files[0], 'changed package');
    await expect(verify()).rejects.toThrow(/digest/);
    await rm(files[0]);
    await expect(verify()).rejects.toThrow();
  }));

  it.each(['self-check.txt', 'stale-package.zip', 'AI7/data/synthetic.txt'])('refuses residual output %s', async (name) => withFixture(async (root) => {
    await fixture(root, 'win32');
    await expect(requireEmptyRelease(root)).rejects.toThrow(/stale-output/);
    await writeFile(join(root, 'release', name), 'synthetic');
    await expect(stageAssets(root, candidate, 'win32', workflowRun, identityReader)).rejects.toThrow();
  }));

  it('refuses redirected release directories and hard-linked output', async () => withFixture(async (root) => {
    await mkdir(join(root, 'redirect'));
    await symlink(join(root, 'redirect'), join(root, 'release'), 'junction');
    await expect(requireEmptyRelease(root)).rejects.toThrow(/directory/);
    await rm(join(root, 'release'));
    await fixture(root, 'win32');
    await link(join(root, 'release', assetNames(candidate.version, 'win32')[0].source), join(root, 'outside-link'));
    await expect(stageAssets(root, candidate, 'win32', workflowRun, identityReader)).rejects.toThrow(/asset/);
  }));
});

describe('workflow delivery structure', () => {
  const workflows = new URL('../../.github/workflows/', import.meta.url);
  it('keeps both legacy commands closed even with a caller-supplied approval', () => {
    for (const action of ['select', 'publish']) {
      const result = spawnSync(process.execPath, ['tools/release.mjs', action], { encoding: 'utf8', windowsHide: true, env: {
        SystemRoot: process.env.SystemRoot, GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: repo, GITHUB_EVENT_NAME: 'push',
        GITHUB_RUN_ATTEMPT: '1', RELEASE_SELECTION: JSON.stringify({ ...candidate, tagObject, accepted: true, authorized: true }),
      } });
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr.trim()).toBe('AI7_RELEASE_FAILED/prior-evidence');
    }
  });
  it('packages Windows only, after the final Windows Gate, using its one resolved SHA', async () => {
    const queue = await readFile(new URL('e2e-nightly-queue.yml', workflows), 'utf8');
    const resolution = queue.split('\n  resolve:')[1]!.split('\n  dev:')[0]!;
    const gate = queue.split('\n  dev:')[1]!.split('\n  package:')[0]!;
    const packages = queue.split('\n  package:')[1]!;
    expect(resolution).toContain('needs: candidates');
    expect(resolution).toContain('ref: ${{ github.workflow_sha }}');
    expect(resolution).toContain('node tools/ci/final.mjs resolve');
    expect(gate).toContain("needs.resolve.result == 'success'");
    expect(gate).toContain('uses: ./.github/workflows/e2e-nightly.yml');
    expect(gate).toContain('final: true');
    const nightly = await readFile(new URL('e2e-nightly.yml', workflows), 'utf8');
    const confirm = nightly.split('\n  confirm:')[1]!.split('\n  result:')[0]!;
    expect(confirm).toContain('name: Confirm final dev ${{ inputs.ref }}');
    expect(confirm).toContain('needs: full');
    expect(confirm).toContain('always() && inputs.final');
    expect(confirm).toContain('WINDOWS_RESULT: ${{ needs.full.result }}');
    expect(confirm).toContain('FINAL_SHA: ${{ inputs.ref }}');
    expect(confirm).toContain('node tools/ci/final.mjs confirm');
    expect(gate).toContain('ref: ${{ needs.resolve.outputs.sha }}');
    expect(gate).not.toContain('eligible');
    expect(packages).toContain('needs: [resolve, dev]');
    expect(packages).toContain("needs.dev.result == 'success'");
    expect(packages).toContain("needs.resolve.outputs.eligible == 'true'");
    expect(packages).toContain('ref: ${{ needs.resolve.outputs.sha }}');
    expect(packages).not.toContain('ref: refs/heads/dev');
    expect(packages).not.toContain('secrets:');
    expect(packages).not.toMatch(/: write/);
    expect(packages).toContain('overwrite: false');
    expect(packages).toContain('${{ github.run_id }}-${{ github.run_attempt }}-${{ matrix.platform }}');
    expect(packages).not.toContain('mac-arm64'); // ADR 0097
    expect(packages).not.toContain('macos-15');
  });

  it('keeps only a read-only, serialized first-push check while publication is disabled', async () => {
    const text = await readFile(new URL('release.yml', workflows), 'utf8');
    expect(text).toContain("tags: ['v*']");
    expect(text).not.toMatch(/workflow_run|: write|GH_TOKEN|RELEASE_SELECTION|release\.mjs publish/);
    expect(text).toContain('github.event.created');
    expect(text).toContain("github.run_attempt == '1'");
    expect(text).toContain('ref: refs/heads/dev');
    expect(text).toContain('persist-credentials: false');
    expect(text).toContain('group: ai7-windows-publication-${{ github.ref_name }}');
    expect(text).toContain('cancel-in-progress: false');
    expect(text).not.toMatch(/pnpm|bootstrap|release:prepare|pull_request:|secrets:|workflow_dispatch:/);
    for (const file of ['release.yml', 'e2e-nightly-queue.yml', 'e2e-nightly.yml']) {
      const source = await readFile(new URL(file, workflows), 'utf8');
      for (const action of source.matchAll(/uses: (actions\/[^\s]+)@([^\s]+)/g)) expect(action[2]).toMatch(/^[a-f0-9]{40}$/);
    }
  });

  it('gives all existing product build consumers complete Git history', async () => {
    for (const file of ['e2e.yml', 'e2e-candidate.yml', 'e2e-nightly.yml', 'e2e-nightly-queue.yml']) {
      const source = await readFile(new URL(file, workflows), 'utf8');
      for (const job of source.split(/\n  [a-z][a-z-]*:\n/u)) {
        if (!/run: pnpm run build|run: pnpm run release:prepare/.test(job)) continue;
        expect(job, file).toContain('fetch-depth: 0');
        expect(job, file).not.toContain('fetch-depth: 1');
      }
    }
  });
});
