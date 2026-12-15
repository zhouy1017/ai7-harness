import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { appendFile, copyFile, lstat, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { isDeepStrictEqual } from 'node:util';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ADMITTED_JOURNEYS } from '../e2e/controller.mjs';
import { plannedOutputs } from './package.mjs';
import { isReleaseVersion } from './release-version.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SHA = /^[a-f0-9]{40}$/u;
const REPO = 'zhouy1017/ai7-harness';
// ADR 0097: the nightly builds, and the publication verifies, Windows x64 only; the macOS platform is
// deferred indefinitely and its `darwin` entry returns here only through a new Owner decision.
const PLATFORMS = ['win32'];
const QUEUE = '.github/workflows/e2e-nightly-queue.yml';
const HELP = `pnpm run release:prepare -- --sha <40-hex-commit> --version <X.Y.Z[-rc.N]> --gate-run <run-id>

Requires a clean, bootstrapped supported host and an empty/absent release/.
Builds unsigned native packages with the existing packager, without running
the packaged product; stages only named assets plus checksums/provenance.
Does not sign, notarize, create a tag, upload or publish. The automatic nightly
lane packages only after the existing Windows final-dev Gate succeeds (ADR 0097).
Local preparation records the supplied Gate ID without claiming remote proof.
Workflow-only command: resolve. Publication is disabled pending independent pre-tag evidence.
`;
function requireRelease(condition, code = 'input') { if (!condition) throw new Error(`AI7_RELEASE_FAILED/${code}`); }
const samePath = (left, right) => process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
const platformId = (platform) => platform === 'win32' ? 'win-x64' : 'mac-arm64';
const positiveId = (value) => (typeof value === 'string' || typeof value === 'number') &&
  /^[1-9][0-9]{0,15}$/u.test(String(value)) && Number.isSafeInteger(Number(value));
// After positiveId validation, a number and its decimal string identify the same principal or job.
const sameId = (left, right) => String(left) === String(right);
const digestPattern = /^sha256:[a-f0-9]{64}$/u;
const equal = isDeepStrictEqual;

// Local dates make the order of issuance and creation depend on the verifying host.
function utc(value) {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return NaN;
  const canonical = new Date(ms).toISOString();
  return value === canonical || value === canonical.replace('.000Z', 'Z') ? ms : NaN;
}

async function readIdentity(root) {
  const { readBuildIdentity } = await import('./build-identity.mjs');
  return readBuildIdentity(root, { requireClean: true });
}

export function verifyIdentity(identity, candidate) {
  requireRelease(identity?.schema === 1 && identity.softwareVersion === candidate.version &&
    Number.isSafeInteger(identity.dataVersion) && identity.dataVersion > 0 &&
    Number.isSafeInteger(identity.buildNumber) && identity.buildNumber > 0 &&
    identity.sourceCommit === candidate.sha && identity.dirty === false &&
    equal(Object.keys(identity).sort(), ['schema', 'softwareVersion', 'dataVersion', 'buildNumber', 'sourceCommit', 'dirty'].sort()), 'identity');
  return identity;
}

export function resolveNightlySource(identity, gateRun) {
  // Canonical identity validation owns SemVer. Reserved publication syntax must not suppress the Gate.
  requireRelease(SHA.test(identity?.sourceCommit ?? '') && typeof identity.softwareVersion === 'string' && positiveId(gateRun), 'source');
  const candidate = { sha: identity.sourceCommit, version: identity.softwareVersion, gateRun };
  verifyIdentity(identity, candidate);
  return { ...candidate, eligible: isReleaseVersion(candidate.version) };
}

export function releaseCandidate({ sha, version, gateRun }) {
  requireRelease(typeof sha === 'string' && SHA.test(sha));
  requireRelease(isReleaseVersion(version));
  requireRelease(typeof gateRun === 'string' && /^[1-9][0-9]{0,15}$/u.test(gateRun) && Number.isSafeInteger(Number(gateRun)));
  return { sha, version, gateRun, tag: `v${version}` };
}

export function parsePrepareArguments(args) {
  const values = [...args];
  if (values[0] === '--') values.shift();
  if (values.length === 1 && values[0] === '--help') return { help: true };
  const options = {};
  const keys = { '--sha': 'sha', '--version': 'version', '--gate-run': 'gateRun' };
  while (values.length) {
    const option = values.shift();
    requireRelease(Object.hasOwn(keys, option));
    const key = keys[option];
    requireRelease(key !== undefined && options[key] === undefined && values.length > 0);
    options[key] = values.shift();
  }
  return releaseCandidate(options);
}

function command(executable, args, { cwd = ROOT, inherit = false, env = process.env } = {}) {
  const child = spawnSync(executable, args, { cwd, env, windowsHide: true, encoding: 'utf8',
    stdio: inherit ? ['ignore', 'inherit', 'inherit'] : ['ignore', 'pipe', 'pipe'], maxBuffer: 4 * 1024 * 1024 });
  requireRelease(child.status === 0, 'command');
  return child.stdout?.trim() ?? '';
}

export async function verifyCheckout(root, candidate, git = (args) => command('git', args, { cwd: root })) {
  requireRelease(git(['rev-parse', 'HEAD']) === candidate.sha, 'checkout');
  requireRelease(git(['status', '--porcelain', '--untracked-files=all']) === '', 'dirty-checkout');
  const manifest = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
  requireRelease(manifest.version === candidate.version, 'version');
  // This workflow has no signed mode; fail closed if the packaging contract changes.
  requireRelease(manifest.build.publish === null && manifest.build.mac.identity === null &&
    manifest.build.mac.hardenedRuntime === false && manifest.build.mac.notarize === false &&
    manifest.build.dmg.sign === false &&
    (manifest.build.win.signExecutable === false || manifest.build.win.signAndEditExecutable === false), 'unsigned-config');
  return manifest;
}

export function assetNames(version, platform) {
  requireRelease(PLATFORMS.includes(platform) && isReleaseVersion(version));
  return plannedOutputs(version, platform).filter((name) => name !== 'self-check.txt').map((source) => ({ source,
    name: platform === 'win32' ? source : source.replace(/\.dmg$/u, '-unsigned-inspection.dmg') }));
}

async function canonicalDirectory(path) {
  const info = await lstat(path);
  requireRelease(info.isDirectory() && !info.isSymbolicLink() && samePath(await realpath(path), path), 'directory');
}

export async function requireEmptyRelease(root) {
  const directory = resolve(root, 'release');
  try { await canonicalDirectory(directory); }
  catch (error) { if (error.code === 'ENOENT') { await mkdir(directory); await canonicalDirectory(directory); return; } throw error; }
  requireRelease((await readdir(directory)).length === 0, 'stale-output');
}

async function fileDigest(path) {
  const info = await lstat(path).catch(() => { throw new Error('AI7_RELEASE_FAILED/asset'); });
  requireRelease(info.isFile() && !info.isSymbolicLink() && info.nlink === 1 && info.size > 0 && samePath(await realpath(path), path), 'asset');
  const digest = createHash('sha256');
  for await (const bytes of createReadStream(path)) digest.update(bytes);
  return { sha256: digest.digest('hex'), size: info.size };
}

async function inputDigests(root) {
  const result = {};
  for (const name of ['package.json', 'pnpm-lock.yaml', 'config/dependency-artifacts.json']) {
    result[name] = createHash('sha256').update(await readFile(resolve(root, name))).digest('hex');
  }
  return result;
}

export async function stageAssets(root, candidate, platform, run = {}, identityReader = readIdentity) {
  requireRelease((run.id === undefined && run.attempt === undefined) ||
    (positiveId(run.id) && positiveId(run.attempt) && SHA.test(run.workflowSha ?? '') && run.id === candidate.gateRun), 'run');
  const identity = verifyIdentity(await identityReader(root), candidate);
  requireRelease(equal(JSON.parse(await readFile(resolve(root, 'dist/build-identity.json'), 'utf8')), identity), 'built-identity');
  const release = resolve(root, 'release');
  await canonicalDirectory(release);
  const assets = assetNames(candidate.version, platform);
  const scratch = ['.builder', '.stage', '.resources', ...(platform === 'win32' ? ['AI7'] : [])];
  const admitted = new Set([...assets.map(({ source }) => source), ...scratch]);
  requireRelease((await readdir(release)).every((name) => admitted.has(name)), 'unexpected-output');
  for (const name of scratch) await canonicalDirectory(resolve(release, name));
  // Refuse stale product state even inside the known Windows scratch folder.
  if (platform === 'win32') {
    await canonicalDirectory(resolve(release, 'AI7/data'));
    requireRelease((await readdir(resolve(release, 'AI7/data'))).length === 0, 'product-data');
  }
  const output = resolve(release, 'upload');
  await mkdir(output); // exclusive: never merge an earlier attempt
  const records = [];
  for (const { source, name } of assets) {
    const digest = await fileDigest(resolve(release, source));
    await copyFile(resolve(release, source), resolve(output, name));
    requireRelease((await fileDigest(resolve(output, name))).sha256 === digest.sha256, 'copy');
    records.push({ name, ...digest });
  }
  const id = platformId(platform);
  const provenanceName = `provenance-${id}.json`;
  const provenance = { schema: 2, repository: REPO, identity,
    gateRun: candidate.gateRun, inspectionOnly: platform === 'darwin', signed: false, notarized: false,
    platform, arch: platform === 'win32' ? 'x64' : 'arm64', inputs: await inputDigests(root),
    workflowRun: run.id ?? null, workflowAttempt: run.attempt ?? null, workflowSha: run.workflowSha ?? null, assets: records };
  await writeFile(resolve(output, provenanceName), `${JSON.stringify(provenance, null, 2)}\n`, { flag: 'wx' });
  const entries = [...records, { name: provenanceName, ...await fileDigest(resolve(output, provenanceName)) }];
  const checksumName = `SHA256SUMS-${id}.txt`;
  await writeFile(resolve(output, checksumName), entries.map(({ name, sha256 }) => `${sha256}  ${name}\n`).join(''), { flag: 'wx' });
  return [...entries.map(({ name }) => resolve(output, name)), resolve(output, checksumName)];
}

export function verifyQueueRun(run) {
  requireRelease(run?.repository?.full_name === REPO && run.head_repository?.full_name === REPO &&
    positiveId(run.repository.id) && run.head_repository.id === run.repository.id &&
    positiveId(run.id) && positiveId(run.run_attempt) && run.path === QUEUE &&
    ['schedule', 'workflow_dispatch'].includes(run.event) && run.head_branch === 'dev' && SHA.test(run.head_sha) &&
    run.status === 'completed' && ['success', 'failure'].includes(run.conclusion), 'nightly-run');
}

// Read only from the reviewed control checkout. The final jobs share this contract with
// the producer and isolated verifier. Optional cache steps and unrelated PR jobs are not evidence.
const checkout = ['Run actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803',
  'Run actions/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38'];
const bootstrap = ['Activate repository-pinned pnpm', 'Check supported host and closed inputs'];
export const FINAL_DEV_JOBS = [
  { name: 'Resolve final dev once', steps: [...checkout, 'Pin the final integrated source'] },
  { name: `Full Gate over the final dev / ${ADMITTED_JOURNEYS.join(' + ')} (Windows Server 2025 x64 CI)`,
    steps: ['Check out exact source', 'Select exact Node', 'Require the selected immutable checkout', ...bootstrap,
      'Restore exact declared inputs', 'Build the production-shaped subject', 'Run every admitted Journey'] },
  { name: 'Package final dev (win-x64)', steps: [...checkout, ...bootstrap, 'Restore exact declared dependencies',
    'Package without launching and stage only named outputs', 'Upload explicit inspection files'] },
];

export function verifyGate(candidate, run, jobs) {
  verifyQueueRun(run);
  requireRelease(String(run.id) === candidate.gateRun && Array.isArray(jobs), 'gate');
  let previousEnd = 0;
  const ids = [];
  for (const expected of FINAL_DEV_JOBS) {
    const matching = jobs.filter((job) => job.name === expected.name);
    const [job] = matching;
    requireRelease(matching.length === 1 && job.status === 'completed' && job.conclusion === 'success' &&
      job.run_id === run.id && job.run_attempt === run.run_attempt && positiveId(job.id) && !ids.some((id) => sameId(id, job.id)), 'gate');
    requireRelease(utc(job.started_at) >= previousEnd && utc(job.completed_at) >= utc(job.started_at), 'gate-order');
    const steps = job.steps?.filter((step) => expected.steps.includes(step.name));
    requireRelease(steps?.length === expected.steps.length && steps.every((step, i) => step.name === expected.steps[i] &&
      step.status === 'completed' && step.conclusion === 'success' && Number.isSafeInteger(step.number) &&
      step.number > (i ? steps[i - 1].number : 0)), 'gate-step');
    previousEnd = utc(job.completed_at);
    ids.push(job.id);
  }
  return ids;
}

async function githubResponse(path) {
  return fetch(`https://api.github.com/repos/${REPO}/${path}`, { redirect: 'manual',
    headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${process.env.GH_TOKEN}`,
      'X-GitHub-Api-Version': '2022-11-28' }, signal: AbortSignal.timeout(60_000) });
}
async function github(path) {
  const response = await githubResponse(path);
  requireRelease(response.ok, 'github');
  return response.json();
}
async function list(path, key, request = github) {
  const result = [];
  for (let page = 1; ; page++) {
    const response = await request(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    const entries = key ? response[key] : response;
    requireRelease(Array.isArray(entries), 'github-page');
    result.push(...entries);
    if (entries.length < 100) return result;
  }
}

// Listing exposes partial drafts to the write job, unlike the published-only tag endpoint.
export async function findRelease(candidate, request = github) {
  const matches = (await list('releases', null, request)).filter((release) => release.tag_name === candidate.tag);
  requireRelease(matches.length <= 1, 'duplicate-release');
  return matches[0] ?? null;
}
export async function resolveTag(tag, request = github) {
  requireRelease(typeof tag === 'string' && tag.startsWith('v') && isReleaseVersion(tag.slice(1)), 'tag');
  let object = (await request(`git/ref/tags/${tag}`)).object;
  const tagObject = object?.sha;
  requireRelease(SHA.test(tagObject ?? ''), 'tag');
  for (let depth = 0; object.type === 'tag' && depth < 8; depth++) {
    requireRelease(SHA.test(object.sha), 'tag');
    object = (await request(`git/tags/${object.sha}`)).object;
  }
  requireRelease(object.type === 'commit' && SHA.test(object.sha), 'tag');
  return { tag, tagObject, sha: object.sha, version: tag.slice(1) };
}
export async function recheckTag(candidate, request = github) {
  const current = await resolveTag(candidate.tag, request);
  requireRelease(current.sha === candidate.sha && current.tagObject === candidate.tagObject, 'tag-moved');
}

export function artifactName(candidate, run, platform) {
  return `inspection-${candidate.sha}-${run.id}-${run.run_attempt}-${platformId(platform)}`;
}
export function selectArtifacts(candidate, run, artifacts, now = Date.now()) {
  const selected = PLATFORMS.map((platform) => {
    const matches = artifacts.filter((artifact) => artifact.name === artifactName(candidate, run, platform));
    requireRelease(matches.length === 1, 'artifact-set');
    const artifact = matches[0];
    requireRelease(positiveId(artifact.id) && artifact.expired === false &&
      utc(artifact.expires_at) > now && digestPattern.test(artifact.digest ?? '') &&
      artifact.workflow_run?.id === run.id && artifact.workflow_run.repository_id === run.repository.id &&
      artifact.workflow_run.head_repository_id === run.repository.id && artifact.workflow_run.head_branch === 'dev' &&
      artifact.workflow_run.head_sha === run.head_sha, 'artifact-provenance');
    return artifact;
  });
  requireRelease(new Set(selected.map((artifact) => artifact.id)).size === PLATFORMS.length, 'artifact-set');
  return selected;
}

export async function verifyDownloads(root, directory, candidate, run, identityReader = readIdentity) {
  await canonicalDirectory(directory);
  const identity = verifyIdentity(await identityReader(root), candidate);
  const expected = [];
  const inputs = await inputDigests(root);
  for (const platform of PLATFORMS) {
    const id = platformId(platform);
    const names = assetNames(candidate.version, platform).map(({ name }) => name);
    const provenanceName = `provenance-${id}.json`;
    const checksumName = `SHA256SUMS-${id}.txt`;
    expected.push(...names, provenanceName, checksumName);
    for (const name of [...names, provenanceName, checksumName]) await fileDigest(resolve(directory, name));
    const provenance = JSON.parse(await readFile(resolve(directory, provenanceName), 'utf8'));
    requireRelease(provenance.schema === 2 && provenance.repository === REPO && equal(provenance.identity, identity) &&
      provenance.gateRun === candidate.gateRun && provenance.platform === platform &&
      provenance.arch === (platform === 'win32' ? 'x64' : 'arm64') && provenance.inspectionOnly === (platform === 'darwin') &&
      provenance.signed === false && provenance.notarized === false && provenance.workflowRun === run.id &&
      provenance.workflowAttempt === run.attempt && provenance.workflowSha === run.workflowSha &&
      equal(provenance.inputs, inputs) && provenance.assets?.length === names.length, 'provenance');
    const lines = [];
    for (const [index, name] of names.entries()) {
      const digest = await fileDigest(resolve(directory, name));
      requireRelease(equal(provenance.assets[index], { name, ...digest }), 'digest');
      lines.push(`${digest.sha256}  ${name}\n`);
    }
    lines.push(`${(await fileDigest(resolve(directory, provenanceName))).sha256}  ${provenanceName}\n`);
    requireRelease(await readFile(resolve(directory, checksumName), 'utf8') === lines.join(''), 'checksums');
  }
  requireRelease(equal((await readdir(directory)).sort(), expected.sort()), 'unexpected-download');
  return expected.map((name) => resolve(directory, name));
}

// Download the immutable archive by ID; fail on its server-recorded digest before parsing any entry.
// download-artifact only warns on digest mismatch, so it is not the publication verifier.
export async function verifyArchive(path, artifact) {
  requireRelease(digestPattern.test(artifact.digest ?? '') &&
    `sha256:${(await fileDigest(path)).sha256}` === artifact.digest, 'archive-digest');
}
export function verifyArchiveEntries(entries, expected) {
  requireRelease(equal([...entries].sort(), [...expected].sort()) && new Set(entries).size === entries.length, 'archive-entries');
}
const listArchiveEntries = (path) => command('unzip', ['-Z1', path]).split(/\r?\n/u);
async function downloadArtifact(artifact, path) {
  const response = await githubResponse(`actions/artifacts/${artifact.id}/zip`);
  requireRelease(response.status === 302, 'artifact-download');
  const url = new URL(response.headers.get('location'));
  requireRelease(url.protocol === 'https:' && !url.username && !url.password, 'artifact-download');
  // Do not forward the API token to the signed blob URL or follow a second redirect.
  const blob = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(300_000) });
  requireRelease(blob.ok && blob.body, 'artifact-download');
  await pipeline(Readable.fromWeb(blob.body), createWriteStream(path, { flags: 'wx' }));
  await verifyArchive(path, artifact);
}
export async function downloadPackages(candidate, artifacts, directory) {
  await mkdir(directory);
  for (const [index, platform] of PLATFORMS.entries()) {
    const archive = resolve(directory, `../${platformId(platform)}.zip`);
    await downloadArtifact(artifacts[index], archive);
    verifyArchiveEntries(listArchiveEntries(archive), publicationNames(candidate.version));
    // All entry names are literal allowlisted basenames. Extraction is followed by link/file checks.
    command('unzip', ['-q', archive, '-d', directory]);
  }
}

export function workflowPackageCandidate(env, candidate) {
  requireRelease(env.GITHUB_ACTIONS === 'true' && env.GITHUB_REPOSITORY === REPO &&
    ['schedule', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME) && env.GITHUB_REF === 'refs/heads/dev' &&
    env.GITHUB_WORKFLOW_REF === `${REPO}/${QUEUE}@refs/heads/dev` &&
    SHA.test(env.GITHUB_SHA ?? '') && env.GITHUB_WORKFLOW_SHA === env.GITHUB_SHA &&
    positiveId(env.GITHUB_RUN_ID) && positiveId(env.GITHUB_RUN_ATTEMPT) && candidate.gateRun === env.GITHUB_RUN_ID, 'workflow');
}
export function validatePush(event) {
  requireRelease(event?.repository?.full_name === REPO && event.created === true && event.deleted === false &&
    event.forced === false && event.before === '0'.repeat(40) && SHA.test(event.after ?? '') &&
    event.ref?.startsWith('refs/tags/v') && isReleaseVersion(event.ref.slice('refs/tags/v'.length)), 'tag-event');
  return event.ref.slice('refs/tags/'.length);
}

function git(args, root = ROOT) { return command('git', args, { cwd: root }); }
function sourceVersion(sha, readGit = git) {
  requireRelease(SHA.test(sha), 'source');
  readGit(['merge-base', '--is-ancestor', sha, 'refs/remotes/origin/dev']);
  return JSON.parse(readGit(['show', `${sha}:package.json`])).version;
}

// The issuer preserves the original JSON field order. Digests bind records, never authenticate them.
export const releaseRecordDigest = (record) => createHash('sha256').update(JSON.stringify(record)).digest('hex');
const identifier = (value) => typeof value === 'string' && value.trim().length > 0;

// ADR 0112. readPrior(eventId) must authenticate a unique immutable issuance, live grants
// and the first creation independently of candidate and tagger. currentCreation(tag) must
// distinguish re-creation even with the same object. Neither reader is wired to the CLI.
// #1849 supplies batch.jobIds in FINAL_DEV_JOBS order and the actual passing Journey IDs.
// #1850 binds both results to releaseRecordDigest(batch) and identifies each original by
// (artifactId, name, size, sha256). The outer archive has its own separate digest.
export async function selectTags(event, eventName, control) {
  requireRelease(eventName === 'push', 'workflow');
  const name = validatePush(event);
  requireRelease(typeof control?.readPrior === 'function' && typeof control.request === 'function', 'prior-evidence');
  requireRelease(identifier(event.eventId) && positiveId(event.runId) && event.attempt === 1, 'original-event');
  const prior = await control.readPrior(event.eventId);
  requireRelease(prior?.batch && prior.acceptance && prior.reservation && prior.creation, 'prior-evidence');
  const { batch, creation, reservation } = prior;
  requireRelease(event.repository.id === batch.repository?.id && creation.eventId === event.eventId &&
    event.runId === creation.runId && event.pushedAt === creation.pushedAt &&
    await control.currentCreation(name) === creation.eventId, 'original-event');
  const tag = await resolveTag(name, control.request);
  requireRelease(event.after === tag.tagObject, 'tag-moved');
  requireRelease(tag.sha !== tag.tagObject && tag.tagObject === reservation.tagObject &&
    tag.tagObject === creation.tagObject && tag.sha === batch.sha, 'tag-object');
  requireRelease(name === batch.tag && tag.version === batch.version && sourceVersion(tag.sha, control.git) === tag.version, 'version');
  requireRelease(SHA.test(batch.policySha) && batch.policySha === control.policySha && batch.workflowSha === control.workflowSha &&
    equal(batch.journeys, ADMITTED_JOURNEYS), 'control');
  const record = { ...batch, schema: 2, tagObject: tag.tagObject, eventId: creation.eventId, binding: releaseRecordDigest(prior) };
  await verifyCheckout(control.source, tag, control.git);
  const identity = await (control.identityReader ?? readIdentity)(control.source);
  verifyPublicationRecord(record, tag, identity);
  const { candidate, artifacts, completedAt } = await findBuild(batch, control.request, control.git, control.now());
  await verifyArchive(control.archive, artifacts[0]);
  verifyArchiveEntries(await (control.listEntries ?? listArchiveEntries)(control.archive), publicationNames(tag.version));
  const files = await verifyDownloads(control.source, control.directory, candidate,
    { id: batch.runId, attempt: batch.attempt, workflowSha: batch.workflowSha }, control.identityReader);
  for (const file of files) {
    const asset = batch.assets.find((item) => item.name === basename(file));
    requireRelease(equal(asset, { name: basename(file), ...await fileDigest(file) }), 'asset-binding');
  }
  verifyPrior(prior, event.sender?.id, completedAt, control);
  await recheckTag(tag, control.request);
  requireRelease(await control.currentCreation(name) === creation.eventId, 'original-event');
  requireRelease(utc(artifacts[0].expires_at) > control.now(), 'artifact-provenance');
  return [record];
}

function verifyPrior(prior, actorId, completedAt, control) {
  const { batch, acceptance, preflight, grants, reservation, creation } = prior;
  const batchDigest = releaseRecordDigest(batch);
  const now = control.now();
  const issued = utc(acceptance.issuedAt);
  const reserved = utc(reservation.reservedAt);
  const pushed = utc(creation.pushedAt);
  requireRelease(positiveId(actorId) && actorId === reservation.actorId && positiveId(control.issuerId) &&
    acceptance.issuerId === control.issuerId && !sameId(acceptance.issuerId, actorId) && identifier(acceptance.id) &&
    issued < reserved && reserved < pushed && pushed <= now && now < utc(acceptance.expiresAt), 'prior-evidence');
  requireRelease(Array.isArray(acceptance.results) && acceptance.results.length === 2, 'acceptance');
  for (const { name } of assetNames(batch.version, 'win32')) {
    const result = acceptance.results.find((item) => item.name === name);
    const asset = batch.assets.find((item) => item.name === name);
    requireRelease(result?.batchDigest === batchDigest && result.artifactId === batch.artifacts[0].id &&
      result.sha256 === asset.sha256 && result.size === asset.size && result.empty === 'success' && result.upgrade === 'success' &&
      utc(completedAt) < utc(result.completedAt) && utc(result.completedAt) < issued, 'acceptance');
  }
  let ready = issued;
  if (!prerelease(batch.version)) {
    requireRelease(preflight?.sha === batch.sha && preflight.conclusion === 'success' &&
      issued < utc(preflight.completedAt), 'stable-preflight');
    ready = utc(preflight.completedAt);
  }
  requireRelease(Array.isArray(grants) && grants.length === 2 && grants.every((grant, index) =>
    grant.action === ['tag', 'publish'][index] && identifier(grant.id) && grant.actorId === actorId &&
    grant.batchDigest === batchDigest && grant.acceptanceId === acceptance.id &&
    ready < utc(grant.issuedAt) && utc(grant.issuedAt) < reserved && now < utc(grant.expiresAt)) &&
    grants[0].id !== grants[1].id && reservation.batchDigest === batchDigest &&
    equal(reservation.grantIds, grants.map((grant) => grant.id)), 'grants');
}

export async function findBuild(record, request, ancestry = git, now = Date.now()) {
  const { runId, attempt } = record;
  requireRelease(positiveId(runId) && positiveId(attempt), 'run');
  const path = `actions/runs/${runId}/attempts/${attempt}`;
  const run = await request(path);
  requireRelease(run.id === Number(runId) && run.run_attempt === Number(attempt), 'run');
  const jobs = await list(`${path}/jobs`, 'jobs', request);
  const candidate = releaseCandidate({ ...record, gateRun: runId });
  const ids = verifyGate(candidate, run, jobs);
  requireRelease(equal(ids, record.jobIds) && equal(record.repository, { id: run.repository.id, full_name: REPO }) &&
    run.head_sha === record.workflowSha, 'batch');
  ancestry(['merge-base', '--is-ancestor', run.head_sha, candidate.sha]);
  const artifacts = selectArtifacts(candidate, run, await list(`actions/runs/${runId}/artifacts`, 'artifacts', request), now);
  requireRelease(equal(artifacts.map(({ id, name, digest }) => ({ id, name, digest })), record.artifacts), 'artifact-binding');
  return { candidate, artifacts, completedAt: jobs.find((job) => job.id === ids.at(-1)).completed_at };
}

const RECORD_PREFIX = '<!-- ai7-windows-release-v2 ';
export function publicationNames(version) {
  return [...assetNames(version, 'win32').map(({ name }) => name), 'provenance-win-x64.json', 'SHA256SUMS-win-x64.txt'].sort();
}
const prerelease = (version) => version.includes('-rc.');

export function verifyPublicationRecord(record, candidate, identity) {
  verifyIdentity(identity, candidate);
  requireRelease(record.sha === candidate.sha && record.version === candidate.version && record.tag === candidate.tag &&
    record.tagObject === candidate.tagObject && equal(record.identity, identity) && SHA.test(record.workflowSha ?? '') &&
    positiveId(record.runId) && positiveId(record.attempt) && record.assets?.length === 4 &&
    equal(record.assets.map((asset) => asset.name).sort(), publicationNames(candidate.version)) &&
    record.assets.every((asset) => Number.isSafeInteger(asset.size) && asset.size > 0 && /^[a-f0-9]{64}$/u.test(asset.sha256)) &&
    record.artifacts?.length === PLATFORMS.length && new Set(record.artifacts.map((artifact) => artifact.id)).size === PLATFORMS.length &&
    record.artifacts.every((artifact, index) => positiveId(artifact.id) && digestPattern.test(artifact.digest ?? '') &&
      artifact.name === artifactName(candidate, { id: record.runId, run_attempt: record.attempt }, PLATFORMS[index])), 'publication-record');
}
export function readPublicationRecord(release) {
  const body = release?.body;
  requireRelease(typeof body === 'string' && body.split(RECORD_PREFIX).length === 2, 'existing-release');
  const encoded = body.split(RECORD_PREFIX)[1].split(' -->')[0];
  const record = JSON.parse(encoded);
  requireRelease(record.schema === 2 && positiveId(record.runId) && positiveId(record.attempt) &&
    SHA.test(record.sha ?? '') && SHA.test(record.tagObject ?? '') &&
    record.tag === `v${record.version}` && isReleaseVersion(record.version), 'existing-release');
  return record;
}
export function releasePlan(release, record, assets) {
  requireRelease(release.tag_name === record.tag && release.target_commitish === record.sha &&
    release.prerelease === prerelease(record.version) && equal(readPublicationRecord(release), record), 'existing-release');
  requireRelease(Array.isArray(assets) && new Set(assets.map((asset) => asset.name)).size === assets.length, 'release-assets');
  for (const asset of assets) {
    const expected = record.assets.find((entry) => entry.name === asset.name);
    requireRelease(expected && asset.state === 'uploaded' && asset.size === expected.size &&
      asset.digest === `sha256:${expected.sha256}`, 'release-assets');
  }
  const missing = record.assets.filter((entry) => !assets.some((asset) => asset.name === entry.name));
  requireRelease(release.draft === true || missing.length === 0, 'partial-published-release');
  return { missing: missing.map((entry) => entry.name), publish: release.draft === true };
}
export function draftArguments(candidate, files, notes) {
  return ['release', 'create', candidate.tag, ...files, '--repo', REPO, '--verify-tag', '--target', candidate.sha,
    '--draft', ...(prerelease(candidate.version) ? ['--prerelease', '--latest=false'] : []),
    '--title', `AI7 ${candidate.version} — Windows (unsigned)`, '--notes-file', notes];
}

export async function reconcilePublished(release, candidate, identity, request = github) {
  if (release?.draft !== false) return false;
  const record = readPublicationRecord(release);
  verifyPublicationRecord(record, candidate, identity);
  requireRelease(releasePlan(release, record, await list(`releases/${release.id}/assets`, null, request)).missing.length === 0, 'release-assets');
  await recheckTag(candidate, request);
  return true;
}

// Offline exercise only. There is deliberately no default destination or CLI writer.
// Re-read the trusted binding independently for every operation, including the first.
// An uncertain write stops this invocation. The next one reads back the same draft.
export async function publish(event, eventName, control, write) {
  const [record] = await selectTags(event, eventName, control);
  const { request } = control;
  const check = async () => {
    const [current] = await selectTags(event, eventName, control);
    requireRelease(equal(current, record), 'binding-changed');
  };
  let release = await findRelease(record, request);
  if (!release) {
    await check();
    requireRelease(!await findRelease(record, request), 'existing-release');
    await write({ type: 'draft', record, prerelease: prerelease(record.version) });
    release = await findRelease(record, request);
    requireRelease(release?.draft === true, 'draft');
  }
  requireRelease(positiveId(release.id) && equal(readPublicationRecord(release), record), 'existing-release');
  if (await reconcilePublished(release, record, record.identity, request)) return;
  const { id } = release;
  const loadDraft = async () => {
    const current = await findRelease(record, request);
    requireRelease(current?.id === id && current.draft === true, 'draft');
    return releasePlan(current, record, await list(`releases/${id}/assets`, null, request));
  };
  const { missing } = await loadDraft();
  for (const name of missing) {
    await check();
    if (!(await loadDraft()).missing.includes(name)) continue;
    await write({ type: 'upload', id, name });
    requireRelease(!(await loadDraft()).missing.includes(name), 'release-assets');
  }
  await check();
  requireRelease((await loadDraft()).missing.length === 0, 'release-assets');
  await write({ type: 'publish', id, prerelease: prerelease(record.version),
    make_latest: prerelease(record.version) ? 'false' : 'legacy' });
  const published = await findRelease(record, request);
  requireRelease(published?.id === id && equal(readPublicationRecord(published), record) &&
    await reconcilePublished(published, record, record.identity, request), 'publication');
}

async function main(args) {
  const action = args.shift();
  requireRelease(['prepare', 'resolve', 'select', 'publish'].includes(action));
  if (action === 'prepare') {
    const candidate = parsePrepareArguments(args);
    if (candidate.help) { console.log(HELP); return; }
    if (process.env.GITHUB_ACTIONS === 'true') workflowPackageCandidate(process.env, candidate);
    await verifyCheckout(ROOT, candidate);
    requireRelease(process.platform === 'win32' && process.arch === 'x64', 'host');
    verifyIdentity(await readIdentity(ROOT), candidate);
    await requireEmptyRelease(ROOT);
    command(process.execPath, [resolve(ROOT, 'tools/package.mjs'), '--build-only'], { inherit: true });
    await verifyCheckout(ROOT, candidate);
    const files = await stageAssets(ROOT, candidate, process.platform, { id: process.env.GITHUB_RUN_ID,
      attempt: process.env.GITHUB_RUN_ATTEMPT, workflowSha: process.env.GITHUB_WORKFLOW_SHA });
    if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `files<<AI7_ASSETS\n${files.join('\n')}\nAI7_ASSETS\n`);
    console.log('RELEASE/native-assets-staged');
    return;
  }
  requireRelease(args.length === 0 && process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_REPOSITORY === REPO, 'workflow');
  if (action === 'resolve') {
    const identity = await readIdentity(ROOT);
    const candidate = resolveNightlySource(identity, process.env.GITHUB_RUN_ID);
    workflowPackageCandidate(process.env, candidate);
    verifyIdentity(identity, candidate);
    await appendFile(process.env.GITHUB_OUTPUT, `sha=${candidate.sha}\nversion=${candidate.version}\neligible=${candidate.eligible}\n`);
  } else {
    // Historical matrices, reruns and caller-supplied credentials cannot enable publication.
    requireRelease(process.env.GITHUB_EVENT_NAME === 'push' && process.env.GITHUB_RUN_ATTEMPT === '1', 'workflow');
    throw new Error('AI7_RELEASE_FAILED/prior-evidence');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(/^AI7_RELEASE_FAILED\/[a-z-]+$/u.test(error.message) ? error.message : 'AI7_RELEASE_FAILED/unclassified');
    process.exitCode = 1;
  });
}
