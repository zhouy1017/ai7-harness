// Only the trusted runner supplies pins, fresh observations and guest leases.
// host-source, host-pair, receive and cell remain strictly read-only.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { hostname } from 'node:os';
import { lstat, mkdir, open, readdir, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { unzipSync } from 'fflate';
import { ADMITTED_JOURNEYS } from '../e2e/controller.mjs';
import { assetNames, releaseCandidate, selectArtifacts, verifyArchiveEntries, verifyGate, verifyIdentity } from './release.mjs';
import { selfCheckEnvironment } from './package.mjs';

function requireCheck(condition, reason) {
  if (!condition) throw new Error(`AI7_PACKAGE_PREFLIGHT/${reason}`);
}

const positive = (value) => Number.isSafeInteger(value) && value > 0;
const digest = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const exactKeys = (object, names) => Object.keys(object).length === names.length && names.every((name) => Object.hasOwn(object, name));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const inputNames = ['package.json', 'pnpm-lock.yaml', 'config/dependency-artifacts.json'];
const provenance = 'provenance-win-x64.json';
const checksums = 'SHA256SUMS-win-x64.txt';
const resolveJob = (jobs) => jobs.find(({ name }) => name === 'Resolve final dev once');
const cellIds = ['installer-empty', 'installer-0.7.9', 'portable-empty', 'portable-0.7.9'];
const emptyCells = cellIds.filter((id) => id.endsWith('-empty'));
const actions = ['prepare', 'first-start'];

function readJson(bytes, reason) {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { requireCheck(false, reason); }
}

// fflate exposes the central name but not link attributes or the local name.
// Check those before inflating. The current Windows packages use single-disk ZIP32.
function readPackageZip(bytes, filter) {
  const zip = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]), zip.length - 22);
  requireCheck(end >= 0 && end + 22 + zip.readUInt16LE(end + 20) === zip.length &&
    zip.readUInt32LE(end + 4) === 0 && zip.readUInt16LE(end + 8) === zip.readUInt16LE(end + 10), 'zip');
  let pos = zip.readUInt32LE(end + 16);
  requireCheck(pos + zip.readUInt32LE(end + 12) === end, 'zip');
  const files = unzipSync(bytes, { filter(entry) {
    const attributes = zip.readUInt32LE(pos + 38);
    const local = zip.readUInt32LE(pos + 42);
    const length = zip.readUInt16LE(pos + 28);
    const name = zip.subarray(pos + 46, pos + 46 + length);
    requireCheck(zip.readUInt32LE(pos) === 0x02014b50 && zip.readUInt32LE(local) === 0x04034b50 &&
      (attributes & 0x400) === 0 && [0, 4, 8].includes(attributes >>> 28) &&
      zip.readUInt16LE(local + 26) === length && name.equals(zip.subarray(local + 30, local + 30 + length)) &&
      (zip.readUInt16LE(pos + 8) & 1) === 0 && [0, 8].includes(entry.compression) &&
      (entry.compression !== 0 || entry.size === entry.originalSize), 'zip');
    pos += 46 + length + zip.readUInt16LE(pos + 30) + zip.readUInt16LE(pos + 32);
    return filter(entry);
  } });
  requireCheck(pos === end, 'zip');
  return files;
}

function checkPortable(bytes, identity, includeFiles = false) {
  const entry = 'AI7/app/AI7.exe';
  const build = 'AI7/app/resources/app/dist/build-identity.json';
  const markers = ['AI7/resources/channel.json', 'AI7/app/resources/channel.json'];
  const seen = new Set();
  const files = new Set();
  const parents = new Set();
  const required = new Set([entry, 'AI7/app/resources/app/dist/notices/THIRD_PARTY_NOTICES.md']);
  try {
    let expanded = 0;
    const metadata = readPackageZip(bytes, ({ name, originalSize }) => {
      const key = name.toLowerCase().replace(/\/$/u, '');
      const emptyData = name === 'AI7/data/' && originalSize === 0;
      requireCheck((emptyData || name === 'AI7/' || name === 'AI7/resources/' || name === markers[0] ||
        name.startsWith('AI7/app/')) && !seen.has(key) &&
        key.split('/').every((part) => part && !/[. ]$|[\\:*?"<>|\x00-\x1f]|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)|^(?:\.git|samplebooks|test-results)$|\.key\.txt$|\.pem$/u.test(part)), 'portable');
      seen.add(key);
      if (!name.endsWith('/')) files.add(key);
      for (let parent = key; parent.includes('/'); ) {
        parent = parent.slice(0, parent.lastIndexOf('/'));
        parents.add(parent);
      }
      if (originalSize > 0) required.delete(name);
      if (includeFiles) {
        expanded += originalSize;
        requireCheck(expanded <= 1536 * 1024 * 1024 && (!name.endsWith('/') || originalSize === 0), 'portable');
        return true;
      }
      if (name === entry) return originalSize <= 512 * 1024 * 1024;
      return (name === build || markers.includes(name)) && originalSize <= 64 * 1024;
    });
    const expected = { channel: 'windows-portable', softwareVersion: identity.softwareVersion };
    requireCheck(required.size === 0 && ![...parents].some((name) => files.has(name)) &&
      isDeepStrictEqual(readJson(metadata[build], 'portable'), identity) &&
      markers.every((name) => isDeepStrictEqual(readJson(metadata[name], 'portable'), expected)), 'portable');
    return includeFiles ? metadata : sha256(metadata[entry]);
  } catch { requireCheck(false, 'portable'); }
}

function checkArchive(pin, archive, repository) {
  const { originals, identity, runId, attempt, workflowSha, inputs } = pin;
  const expected = [...originals.map(({ name }) => name), provenance, checksums];
  const entries = [];
  let files;
  try {
    // fflate's output map alone would silently collapse duplicate names. Never
    // extract paths from this archive, and bound inflation before allocating.
    files = readPackageZip(archive, ({ name, originalSize }) => {
      const limit = originals.find((file) => file.name === name)?.size ?? 64 * 1024;
      requireCheck(expected.includes(name) && originalSize <= limit && !entries.includes(name), 'archive-entries');
      entries.push(name);
      return true;
    });
    verifyArchiveEntries(entries, expected);
  } catch { requireCheck(false, 'archive-entries'); }

  const assets = originals.map(({ name, size, sha256: hash }) => {
    requireCheck(files[name].length === size && sha256(files[name]) === hash, 'original-digest');
    return { name, size, sha256: hash };
  });
  const sidecars = [provenance, checksums].map((name) => ({ name, size: files[name].length, sha256: sha256(files[name]) }));
  requireCheck(isDeepStrictEqual(readJson(files[provenance], 'provenance'), {
    schema: 2, repository, identity, gateRun: String(runId), inspectionOnly: false, signed: false, notarized: false,
    platform: 'win32', arch: 'x64', inputs, workflowRun: String(runId), workflowAttempt: String(attempt), workflowSha, assets,
  }), 'provenance');
  const sums = [...assets, sidecars[0]].map(({ sha256, name }) => `${sha256}  ${name}\n`).join('');
  requireCheck(Buffer.from(sums).equals(files[checksums]), 'checksums');
  return { sidecars, entrySha256: checkPortable(files[assets[1].name], identity) };
}

function checkSource(pin, { run, jobs, artifacts }) {
  const { identity, workflowSha, runId, attempt, gateJobId, packageJobId, artifact, originals } = pin;
  const candidate = releaseCandidate({ sha: identity.sourceCommit, version: identity.softwareVersion, gateRun: String(runId) });
  verifyIdentity(identity, candidate);
  verifyGate(candidate, run, jobs);
  const [actual] = selectArtifacts(candidate, run, artifacts);
  requireCheck(exactKeys(pin, ['scope', 'repositoryId', 'identity', 'inputs', 'workflowSha', 'runId', 'attempt',
    'gateJobId', 'packageJobId', 'artifact', 'originals']) && pin.scope === 'rehearsal' &&
    exactKeys(artifact, ['id', 'size', 'sha256', 'expiresAt']) && digest(artifact.sha256) &&
    [pin.repositoryId, runId, attempt, gateJobId, packageJobId, artifact.id, artifact.size].every(positive) &&
    run.repository.id === pin.repositoryId && run.id === runId && run.run_attempt === attempt && run.head_sha === workflowSha &&
    actual.id === artifact.id && actual.size_in_bytes === artifact.size && actual.digest === `sha256:${artifact.sha256}` &&
    actual.expires_at === artifact.expiresAt && exactKeys(pin.inputs, inputNames) &&
    inputNames.every((name) => digest(pin.inputs[name])), 'source');

  // verifyGate owns the run/attempt, success and ordering. Pin the individual jobs too.
  const resolved = resolveJob(jobs);
  const gate = jobs.find(({ name }) => name === `Full Gate over the final dev / ${ADMITTED_JOURNEYS.join(' + ')} (Windows Server 2025 x64 CI)`);
  const pack = jobs.find(({ name }) => name === 'Package final dev (win-x64)');
  requireCheck(positive(resolved.id) && gate.id === gateJobId && pack.id === packageJobId &&
    new Set([resolved.id, gate.id, pack.id]).size === 3, 'source');
  for (const [job, steps] of [[resolved, ['Pin the final integrated source']],
    [gate, ['Require the selected immutable checkout', 'Run every admitted Journey']],
    [pack, ['Package without launching and stage only named outputs', 'Upload explicit inspection files']]]) {
    for (const name of steps) {
      const matches = job.steps.filter((step) => step.name === name);
      requireCheck(matches.length === 1 && matches[0].status === 'completed' && matches[0].conclusion === 'success', 'source');
    }
  }
  checkOriginalNames(candidate.version, originals, artifact);
}

function checkOriginalNames(version, originals, artifact) {
  const names = assetNames(version, 'win32');
  requireCheck(Array.isArray(originals) && originals.length === names.length && names.every(({ name }, index) => {
    const file = originals[index];
    return exactKeys(file, ['artifactId', 'name', 'size', 'sha256']) && file.name === name && file.artifactId === artifact.id &&
      positive(file.size) && digest(file.sha256) && file.sha256 !== artifact.sha256;
  }), 'source');
  requireCheck(originals[0].sha256 !== originals[1].sha256, 'source');
}

const canonical = (path) => typeof path === 'string' && isAbsolute(path) && resolve(path) === path &&
  (process.platform !== 'win32' || /^[A-Za-z]:\\[^:]*$/u.test(path));
function contains(parent, path) {
  const part = relative(parent, path);
  return part !== '..' && !part.startsWith(`..${sep}`) && !isAbsolute(part);
}

async function directory(path) {
  const stat = await lstat(path, { bigint: true });
  requireCheck(stat.isDirectory() && !stat.isSymbolicLink() && relative(await realpath(path), path) === '', 'isolation');
  return stat;
}

async function checkRoot(guest, expected) {
  try {
    const { root, excluded, controlSha, runnerSha256 } = guest;
    const { checkout, editors, humanTests } = excluded;
    requireCheck(canonical(root) && /^ai7-l4-[a-zA-Z0-9_-]+$/u.test(basename(root)) &&
      typeof controlSha === 'string' && /^[a-f0-9]{40}$/u.test(controlSha) && digest(runnerSha256) &&
      [editors, humanTests].every((paths) => Array.isArray(paths) && paths.length > 0), 'isolation');
    // The runner supplies canonical exclusions. Never probe editor or human-test locations.
    for (const path of [dirname(import.meta.dirname), checkout, ...editors, ...humanTests]) {
      requireCheck(canonical(path) && !contains(path, root) && !contains(root, path), 'isolation');
    }
    const stat = await directory(root);
    verifyArchiveEntries(await readdir(root), expected);
    return stat;
  } catch { requireCheck(false, 'isolation'); }
}

const sameObject = (a, b) => a.dev === b.dev && a.ino === b.ino;

async function inspectFile(path, read) {
  const before = await lstat(path, { bigint: true });
  requireCheck(before.isFile() && before.nlink === 1n && relative(await realpath(path), path) === '', 'file');
  const file = await open(path, 'r');
  try {
    requireCheck(sameObject(before, await file.stat({ bigint: true })), 'file');
    const result = await read(file, Number(before.size));
    const after = await lstat(path, { bigint: true });
    requireCheck(sameObject(before, after) && before.ctimeNs === after.ctimeNs && after.nlink === 1n, 'file');
    return result;
  } finally { await file.close(); }
}

function fingerprint(path) {
  return inspectFile(path, async (file, size) => {
    const hash = createHash('sha256');
    for await (const bytes of file.createReadStream({ autoClose: false })) hash.update(bytes);
    return { size, sha256: hash.digest('hex') };
  });
}

const database = 'store/ai7.sqlite';

// Walk actual names only. Never turn manifest paths into filesystem paths.
async function checkCopy(root, files) {
  const remaining = new Map(files.map((file) => [file.path, file]));
  requireCheck(remaining.size === files.length && positive(remaining.get(database)?.bytes), 'copy');
  async function walk(folder, prefix) {
    await directory(folder);
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      const key = prefix + entry.name;
      if (entry.isDirectory()) {
        await walk(path, key + '/');
      } else {
        const expected = remaining.get(key);
        requireCheck(expected && entry.isFile(), 'copy');
        const actual = await fingerprint(path);
        requireCheck(actual.size === expected.bytes && actual.sha256 === expected.sha256, 'copy');
        remaining.delete(key);
      }
    }
  }
  await walk(root, '');
  requireCheck(remaining.size === 0, 'copy');
}

async function prepareRecovery(cell, seed, checkOwner) {
  try {
    requireCheck(seed.cellId === cell.id && digest(seed.backupSha256), 'seed');
    for (const path of [cell.seedRoot, cell.dataRoot, cell.interruptionRoot]) await checkCopy(path, seed.files);
  } catch { requireCheck(false, 'seed'); }

  // Compare an unopened staging copy to the ordinary backup. SQLite's online
  // snapshot need not equal the live store. This does not attest an app restore.
  const members = await inspectBackup(cell.backup, seed);
  const absent = await lstat(cell.restoreRoot).then(() => false, (error) => error.code === 'ENOENT');
  requireCheck(absent, 'restore');
  return {
    async checkRestoredCopy() {
      try {
        await checkOwner();
        await checkCopy(cell.seedRoot, seed.files);
        requireCheck((await fingerprint(cell.backup)).sha256 === seed.backupSha256, 'backup');
        await checkCopy(cell.restoreRoot, members);
      } catch { requireCheck(false, 'restore'); }
    },
  };
}

async function inspectBackup(path, seed) {
  try {
    const bytes = await inspectFile(path, (file) => file.readFile());
    requireCheck(sha256(bytes) === seed.backupSha256, 'backup');
    const source = new Map(seed.files.map((file) => [file.path, file]));
    const entries = new Set();
    const files = readPackageZip(bytes, ({ name, originalSize }) => {
      requireCheck(!entries.has(name) && (name === 'manifest.json' ? originalSize <= 16 * 1024 * 1024 : source.has(name)), 'backup');
      entries.add(name);
      return true;
    });
    const manifest = readJson(files['manifest.json'], 'backup');
    const { members } = manifest;
    requireCheck(manifest.schema === 'ai7.database-package/1' && manifest.credentials === 'excluded' &&
      manifest.softwareVersion === '0.7.9' && manifest.dataVersion === 2 && manifest.schemaRevision === 120 &&
      ['database-export', 'scheduled-backup'].includes(manifest.origin) && manifest.contents.books > 0, 'backup');
    verifyArchiveEntries([...entries], ['manifest.json', ...source.keys()]);
    verifyArchiveEntries(members.map((member) => member.path), [...source.keys()]);
    requireCheck(members.some((member) => member.path === database && positive(member.bytes)), 'backup');
    for (const member of members) {
      const data = files[member.path];
      requireCheck(data.length === member.bytes && sha256(data) === member.sha256 &&
        (member.path === database || isDeepStrictEqual(member, source.get(member.path))), 'backup');
    }
    return members;
  } catch { requireCheck(false, 'backup'); }
}

async function checkEntry(cell, { entrySha256, identity }) {
  const resources = join(dirname(cell.entry), 'resources');
  const marker = { channel: cell.channel, softwareVersion: identity.softwareVersion };
  try {
    // package.mjs takes both executables from the same win-unpacked tree.
    // Byte equality is necessary but cannot prove installation or startup.
    requireCheck((await fingerprint(cell.entry)).sha256 === entrySha256, 'entry');
    for (const [name, expected] of [['channel.json', marker], ['app/dist/build-identity.json', identity]]) {
      const bytes = await inspectFile(join(resources, name), async (file, size) => {
        requireCheck(size <= 64 * 1024, 'entry');
        return file.readFile();
      });
      requireCheck(isDeepStrictEqual(readJson(bytes, 'entry'), expected), 'entry');
    }
  } catch { requireCheck(false, 'entry'); }
}

async function planGuest(guest, summary, recheck, receivedFiles) {
  // In-process rehearsals start empty and stage all four files. Across the
  // transport boundary the runner has already placed the two originals only.
  const owner = await checkRoot(guest, receivedFiles ?? []);
  const { root, controlSha, runnerSha256 } = guest;
  const cells = {};
  for (const channel of ['installer', 'portable']) for (const library of ['empty', '0.7.9']) {
    const id = `${channel}-${library}`;
    const base = join(root, id);
    const portable = channel === 'portable';
    cells[id] = Object.freeze({
      id, channel: `windows-${channel}`, original: join(root, 'originals', summary.originals[portable ? 1 : 0].name),
      profileRoot: join(base, 'profile'), dataRoot: join(base, portable ? 'AI7/data' : 'data'),
      entry: join(base, portable ? 'AI7/app/AI7.exe' : 'installed/AI7.exe'),
      ...(portable && { movedDataRoot: join(base, 'moved/AI7/data') }),
      ...(library === '0.7.9' && { seedRoot: join(base, 'seed'), backup: join(base, 'ordinary.ai7db'),
        interruptionRoot: join(base, 'interruption', portable ? 'AI7/data' : 'data'), restoreRoot: join(base, 'restored') }),
    });
  }
  async function recheckOriginals(source, includeFiles = false) {
    recheck(source);
    let tree;
    try {
      requireCheck(sameObject(owner, await directory(root)), 'isolation');
      const folder = join(root, 'originals');
      await directory(folder);
      const files = [...summary.originals, ...summary.sidecars];
      verifyArchiveEntries(await readdir(folder), files.map(({ name }) => name));
      for (const file of files) {
        const path = join(folder, file.name);
        if (receivedFiles && file === summary.originals[1]) {
          const bytes = await inspectFile(path, (handle, size) => {
            requireCheck(size === file.size, 'staged');
            return handle.readFile();
          });
          requireCheck(sha256(bytes) === file.sha256, 'staged');
          if (includeFiles) tree = checkPortable(bytes, summary.identity, true);
          else summary.entrySha256 = checkPortable(bytes, summary.identity);
          continue;
        }
        const actual = await fingerprint(path);
        requireCheck(actual.size === file.size && actual.sha256 === file.sha256, 'staged');
      }
    } catch { requireCheck(false, 'staged'); }
    recheck(source);
    return tree;
  }
  // Immediately before first launch, using independent guest observations. A
  // silent installer exit or a pre-populated location file proves nothing.
  async function checkCell(source, observation, seed) {
    const cell = cells[observation?.id];
    requireCheck(cell && cell.id === observation?.id && cell.entry === observation.entry &&
      cell.dataRoot === observation.dataRoot && cell.profileRoot === observation.profileRoot &&
      Array.isArray(observation.activeProcesses) && observation.activeProcesses.length === 0, 'ownership');
    await recheckOriginals(source);
    let empty;
    try {
      await directory(join(root, cell.id));
      await directory(cell.profileRoot);
      await directory(cell.dataRoot);
      await directory(dirname(cell.entry));
      empty = !(await readdir(cell.profileRoot)).length && (Boolean(cell.seedRoot) || !(await readdir(cell.dataRoot)).length);
    } catch { requireCheck(false, 'isolation'); }
    requireCheck(empty, 'empty');
    await checkEntry(cell, summary);
    const recovery = cell.seedRoot && await prepareRecovery(cell, structuredClone(seed), async () => {
      requireCheck(sameObject(owner, await directory(root)), 'isolation');
      await directory(join(root, cell.id));
    });
    recheck(source);
    return recovery;
  }
  const { checkout, editors, humanTests } = guest.excluded;
  const rootId = correlation([root, String(owner.dev), String(owner.ino), controlSha, runnerSha256, checkout, editors, humanTests]);
  return { cells: Object.freeze(cells), recheckOriginals, checkCell, rootId,
    summary: { ...structuredClone(summary), controlSha, runnerSha256, expected: Object.keys(cells) } };
}

/**
 * #1851 trusted runner contract (plain data, numeric API IDs, lowercase SHA-256).
 * 1. Before download pass the independent rehearsal pin and { run, jobs, artifacts }
 *    for the exact queue attempt. Use only the returned artifactId.
 * 2. verifyPair(freshObservation, archiveBytes) accepts the original outer ZIP.
 * 3. await planGuest({ root, excluded: { checkout, editors, humanTests }, controlSha,
 *    runnerSha256 }) on an empty ai7-l4-* root. Only summary is loggable.
 * 4. Stage all four original files under root/originals. Call recheckOriginals
 *    before installation/extraction, then checkCell(freshObservation, inspection,
 *    seed) before launch. Inspect id, entry, profileRoot, dataRoot and activeProcesses
 *    independently. For 0.7.9 supply { cellId, files: [{ path, bytes, sha256 }],
 *    backupSha256 } from the closed seed and call checkRestoredCopy before reopening.
 * No check here establishes the origin of runner observations or grants a pass.
 */
export function preparePackageChecks(expected, observed) {
  const pin = structuredClone(expected);
  function recheck(source) {
    try { checkSource(pin, source); }
    catch { requireCheck(false, 'source'); }
  }
  recheck(observed);
  return {
    artifactId: pin.artifact.id,
    verifyPair(source, archive) {
      recheck(source);
      const { repositoryId, identity, workflowSha, runId, attempt, gateJobId, packageJobId, artifact, originals } = pin;
      requireCheck(archive instanceof Uint8Array && archive.length === artifact.size && sha256(archive) === artifact.sha256, 'archive-digest');
      const repository = source.run.repository.full_name;
      const { sidecars, entrySha256 } = checkArchive(pin, archive, repository);
      const summary = { scope: 'rehearsal', stage: 'preflight', completed: [],
        repository, repositoryId, identity, workflowSha, runId, attempt, gateJobId, packageJobId, artifact, originals, sidecars, entrySha256 };
      return { summary: structuredClone(summary), planGuest: (guest) => planGuest(structuredClone(guest), summary, recheck) };
    },
  };
}

// #1851 runs this file by absolute path. One UTF-8 JSON object on stdin, one
// summary line on stdout. Exit 0 + checked covers only the named stage.
// The host owns the independent pin and new authenticated API reads. Digests
// correlate inputs only. Never take a receipt or clock from candidate files.
//
// host-source { pin, observed, observedAt, validUntil, purpose } before download,
// after transfer and independently before each subsequent stage.
// host-pair replaces purpose with prior (the download report), reads archive.zip
// in a disposable host directory immediately before transfer. Sidecars stay there.
// receive { pair, fresh, guest } checks originals/ on an otherwise empty guest
// root. pair is the host-pair report, fresh the new host-source report and guest
// the ESM guest fields except root (always cwd). Use one root per cell.
// cell <id> remains read-only with purpose <id>, received, inspection and
// (0.7.9 only) seed. Two additional guest-only actions are for empty cells:
// prepare <id> adds received + lease, needs purpose prepare-<id>.
// first-start <id> additionally needs prepared and purpose first-start-<id>.
// Both require the same supervisor and test session, before and after the
// native choice/relaunch. Neither is a cell result or a deployment grant.
const correlation = (values) => sha256(JSON.stringify(values));
const envelope = { scope: 'rehearsal', status: 'checked', completed: [] };
const reportFields = [...Object.keys(envelope), 'stage', 'batchSha256', 'observedAt'];
const hostFields = [...reportFields, 'artifactId', 'validUntil'];
function transferDigest({ sourceSha256, artifactId, expiresAt, identity, originals }) {
  return correlation([sourceSha256, artifactId, expiresAt, identity.softwareVersion, identity.dataVersion,
    identity.sourceCommit, identity.buildNumber, originals.map(({ name, size, sha256 }) => [name, size, sha256])]);
}

function timestamp(value) {
  const ms = Date.parse(value);
  requireCheck(Number.isFinite(ms) && [new Date(ms).toISOString(), new Date(ms).toISOString().replace('.000Z', 'Z')].includes(value), 'freshness');
  return ms;
}

function requireFresh({ observedAt, validUntil }, expiry) {
  const start = timestamp(observedAt);
  const end = timestamp(validUntil);
  const now = Date.now();
  requireCheck(start <= now && now < end && end - start <= 300_000 && end <= timestamp(expiry), 'freshness');
}

function checkObservation(report, purpose, pair) {
  requireCheck(checked(report, 'host-source') && report.purpose === purpose &&
    report.batchSha256 === pair.batchSha256 && report.artifactId === pair.artifactId, 'binding');
  requireFresh(report, pair.expiresAt);
  requireCheck(exactKeys(report, [...hostFields, 'purpose']), 'binding');
}

async function hostCheck(stage, input) {
  const { pin, observed, observedAt, validUntil, purpose, prior } = input;
  const before = stage === 'host-source';
  requireCheck(exactKeys(input, ['pin', 'observed', 'observedAt', 'validUntil', before ? 'purpose' : 'prior']), 'input');
  const request = preparePackageChecks(pin, observed);
  const { artifact, identity, originals } = pin;
  requireFresh(input, artifact.expiresAt);
  const sourceSha256 = correlation([pin.repositoryId, pin.workflowSha, pin.runId, pin.attempt,
    resolveJob(observed.jobs).id, pin.gateJobId, pin.packageJobId,
    artifact.size, artifact.sha256, inputNames.map((name) => pin.inputs[name])]);
  const transfer = { sourceSha256, artifactId: request.artifactId, expiresAt: artifact.expiresAt, identity, originals };
  const report = { ...envelope, stage, artifactId: request.artifactId, batchSha256: transferDigest(transfer), observedAt, validUntil };
  if (before) {
    requireCheck(['download', 'receive', ...cellIds, ...actions.flatMap((action) => emptyCells.map((id) => action + '-' + id))].includes(purpose), 'input');
    return { ...report, purpose };
  }
  checkObservation(prior, 'download', { ...report, ...transfer });
  requireCheck(timestamp(prior.observedAt) < timestamp(observedAt), 'freshness');
  const root = process.cwd();
  requireCheck(/^ai7-l4-[a-zA-Z0-9_-]+$/u.test(basename(root)) && canonical(root) && !contains(dirname(import.meta.dirname), root), 'isolation');
  await directory(root);
  const archive = await inspectFile(join(root, 'archive.zip'), (file, size) => {
    requireCheck(size === artifact.size, 'archive-digest');
    return file.readFile();
  });
  request.verifyPair(observed, archive);
  requireFresh(input, artifact.expiresAt);
  return { ...report, ...transfer };
}

function validateLease(cell, lease, received) {
  const names = ['runId', 'guestId', 'sessionId', 'runnerPid', 'runnerStartedAt', 'rootId', 'cellId',
    'exclusive', 'background', 'testAccount', 'offline'];
  if (cell.channel === 'windows-installer') {
    names.push('installation');
    requireCheck(isDeepStrictEqual(lease?.installation, { clean: true, uninstallGuard: true }), 'lease');
  }
  requireCheck(lease && exactKeys(lease, names) && lease.cellId === cell.id && lease.rootId === received.rootId &&
    typeof lease.runId === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(lease.runId) &&
    ['ai7-testbed-01', 'ai7-testbed-02', 'ai7-testbed-03'].includes(lease.guestId) &&
    positive(lease.sessionId) && positive(lease.runnerPid) && timestamp(lease.runnerStartedAt) < timestamp(received.observedAt) &&
    lease.exclusive === true && lease.background === true && lease.testAccount === true && lease.offline === true, 'lease');
  return correlation(names.map((name) => name === 'installation' ? true : lease[name]));
}

async function extractPortable(base, tree, recheck) {
  // All names were validated as a complete set before the first write. Never
  // merge an existing tree or hand off to a second, differently parsing unzip.
  const made = new Set([base]);
  for (const [name, bytes] of Object.entries(tree)) {
    recheck();
    const parts = name.split('/');
    const file = parts.pop();
    let folder = base;
    for (const part of parts) {
      folder = join(folder, part);
      if (!made.has(folder)) {
        await mkdir(folder);
        made.add(folder);
      }
    }
    await directory(folder);
    if (file) await writeFile(join(folder, file), bytes, { flag: 'wx' });
  }
}

// The installer carries win-unpacked too. Only its channel marker and the
// installer-created uninstaller differ from the portable app subtree.
async function checkPreparedTree(cell, tree) {
  const portable = cell.channel === 'windows-portable';
  const prefix = portable ? 'AI7/' : 'AI7/app/';
  const base = dirname(cell.profileRoot);
  const folder = portable ? 'AI7' : 'installed';
  const expected = new Map();
  const dirs = new Set(portable ? ['data'] : []);
  for (const [name, bytes] of Object.entries(tree)) {
    if (!name.startsWith(prefix) || name === prefix) continue;
    const key = name.slice(prefix.length);
    const parts = key.split('/');
    parts.pop();
    while (parts.length) { dirs.add(parts.join('/')); parts.pop(); }
    if (!name.endsWith('/')) expected.set(key, sha256(bytes));
  }
  if (!portable) {
    expected.set('resources/channel.json', null); // semantic check in checkEntry
    expected.set('Uninstall AI7.exe', null);
  }
  const records = [];
  async function walk(path, parent) {
    await directory(path);
    for (const item of await readdir(path, { withFileTypes: true })) {
      const key = parent + item.name;
      const child = join(path, item.name);
      if (item.isDirectory()) {
        requireCheck(dirs.delete(key), 'tree');
        await walk(child, key + '/');
      } else {
        requireCheck(item.isFile() && expected.has(key), 'tree');
        const actual = await fingerprint(child);
        requireCheck(expected.get(key) === null ? actual.size > 0 : actual.sha256 === expected.get(key), 'tree');
        records.push([key, actual.sha256]);
        expected.delete(key);
      }
    }
  }
  try {
    await directory(base);
    verifyArchiveEntries(await readdir(base), portable ? ['profile', folder] : ['profile', 'data', folder]);
    await walk(join(base, folder), '');
    requireCheck(!expected.size && !dirs.size, 'tree');
    return correlation(records.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  } catch { requireCheck(false, 'tree'); }
}

async function emptyCellAction(stage, plan, cell, input, native, recheck) {
  const { lease, received, fresh, pair, prepared } = input;
  const leaseId = validateLease(cell, lease, received);
  const { id, profileRoot, dataRoot } = cell;
  const base = dirname(profileRoot);
  const bound = { ...envelope, id, rootId: plan.rootId, batchSha256: pair.batchSha256, leaseId };
  if (stage === 'first-start') {
    requireCheck(checked(prepared, 'prepare') && exactKeys(prepared, [...reportFields, 'rootId', 'id', 'leaseId', 'treeSha256']) &&
      prepared.id === id && prepared.leaseId === leaseId && prepared.rootId === plan.rootId &&
      prepared.batchSha256 === pair.batchSha256 && digest(prepared.treeSha256), 'binding');
    requireCheck(timestamp(prepared.observedAt) > timestamp(received.observedAt) &&
      timestamp(fresh.observedAt) > timestamp(prepared.observedAt), 'freshness');
  }
  const tree = await plan.recheckOriginals(fresh, true);
  const context = { stage, lease, validUntil: fresh.validUntil, originals: pair.originals,
    entrySha256: sha256(tree['AI7/app/AI7.exe']), version: pair.identity.softwareVersion };
  const probe = await native('probe', context);
  requireCheck(probe && ['guestId', 'runnerPid', 'runnerStartedAt', 'sessionId'].every((key) => probe[key] === lease[key]) &&
    Array.isArray(probe.activeProcesses) && !probe.activeProcesses.length && probe.redirected === false, 'ownership');
  recheck();
  const installer = cell.channel === 'windows-installer';
  if (installer) requireCheck(probe.installed === (stage === 'first-start'), 'installation');
  if (stage === 'prepare') {
    await mkdir(base);
    await mkdir(profileRoot);
    if (installer) {
      await mkdir(dataRoot);
      recheck();
      const result = await native('install', context);
      requireCheck(result?.exit === 0 && result.owned === true && result.registered === true, 'installation');
    } else {
      await extractPortable(base, tree, recheck);
      if (!tree['AI7/data/']) await mkdir(dataRoot);
    }
  }
  const treeSha256 = await checkPreparedTree(cell, tree);
  await plan.checkCell(fresh, { ...cell, activeProcesses: probe.activeProcesses });
  const report = { ...bound, stage, observedAt: fresh.observedAt, treeSha256 };
  if (stage === 'prepare') return report;
  requireCheck(prepared.treeSha256 === treeSha256, 'tree');
  recheck();
  const window = await native('first-start', context);
  requireCheck(window?.owned === true && positive(window.pid) && positive(window.initialPid) &&
    window.pid === window.windowPid && window.sessionId === lease.sessionId, 'window');
  requireCheck(installer ? window.initialPid !== window.pid && window.chooserExit === 0 :
    window.initialPid === window.pid && window.chooserExit === null, 'restart');
  requireCheck(window.interactive === true, 'interaction');
  requireCheck(window.selected === installer && window.stored === installer &&
    window.fallback === false && window.dataMatches === true, 'location');
  try {
    await directory(dataRoot);
    await directory(join(dataRoot, 'store'));
    await inspectFile(join(dataRoot, database), (_, size) => requireCheck(size > 0, 'store'));
  } catch { requireCheck(false, 'store'); }
  recheck();
  return { ...report, interactive: true };
}

function checked(report, stage) {
  return report?.stage === stage && report.scope === 'rehearsal' && report.status === 'checked' &&
    Array.isArray(report.completed) && report.completed.length === 0;
}

export async function runGuestStage(stage, id, input, runtime) {
  const { pair, guest, fresh, received, inspection, seed } = input;
  const action = actions.includes(stage);
  requireCheck(action ? emptyCells.includes(id) : stage === 'receive' ? !id : stage === 'cell' && cellIds.includes(id), 'arguments');
  const keys = ['pair', 'guest', 'fresh'];
  if (id) keys.push('received', action ? 'lease' : 'inspection');
  if (stage === 'first-start') keys.push('prepared');
  if (id?.endsWith('-0.7.9')) keys.push('seed');
  requireCheck(exactKeys(input, keys) && exactKeys(guest, ['excluded', 'controlSha', 'runnerSha256']) &&
    exactKeys(guest.excluded, ['checkout', 'editors', 'humanTests']), 'input');
  requireCheck(checked(pair, 'host-pair') && exactKeys(pair, [...hostFields, 'sourceSha256', 'expiresAt', 'identity', 'originals']) &&
    digest(pair.sourceSha256) && positive(pair.artifactId) &&
    transferDigest(pair) === pair.batchSha256, 'binding');
  const { identity, originals, batchSha256 } = pair;
  verifyIdentity(identity, { sha: identity.sourceCommit, version: identity.softwareVersion });
  checkOriginalNames(identity.softwareVersion, originals, { id: pair.artifactId });
  const recheck = () => {
    checkObservation(fresh, action ? stage + '-' + id : id ?? 'receive', pair);
    if (!id) requireFresh(pair, pair.expiresAt);
  };
  recheck();
  requireCheck(timestamp(fresh.observedAt) > timestamp(pair.observedAt), 'freshness');
  const plan = await planGuest({ ...guest, root: runtime.root }, { identity, originals, sidecars: [] }, recheck,
    id && stage !== 'prepare' ? ['originals', id] : ['originals']);
  const { rootId } = plan;
  if (id) {
    requireCheck(checked(received, 'receive') && exactKeys(received, [...reportFields, 'rootId']) &&
      received.rootId === rootId && received.batchSha256 === batchSha256, 'binding');
    requireCheck(timestamp(fresh.observedAt) > timestamp(received.observedAt) &&
      timestamp(received.observedAt) > timestamp(pair.observedAt) &&
      timestamp(received.observedAt) < timestamp(pair.validUntil), 'freshness');
    if (action) return emptyCellAction(stage, plan, plan.cells[id], input, runtime.native, recheck);
    requireCheck(inspection.id === id && exactKeys(inspection, ['id', 'entry', 'profileRoot', 'dataRoot', 'activeProcesses']), 'binding');
    if (seed) requireCheck(exactKeys(seed, ['cellId', 'files', 'backupSha256']) &&
      seed.files.every((file) => exactKeys(file, ['path', 'bytes', 'sha256'])), 'seed');
    await plan.checkCell(fresh, inspection, seed);
  } else {
    await plan.recheckOriginals(fresh);
  }
  return { ...envelope, stage, batchSha256, rootId, observedAt: fresh.observedAt, ...(id && { id }) };
}

// Fixed guest bridge only. No caller-selected executable, switches, environment,
// result file or test adapter in the CLI. The runner supplies an isolated cwd.
function nativeGuest(action, context) {
  const { lease } = context;
  requireCheck(process.platform === 'win32' && hostname().toLowerCase() === lease.guestId &&
    process.ppid === lease.runnerPid, 'lease');
  const shell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const env = { ...selfCheckEnvironment(shell), ProgramFiles: process.env.ProgramFiles,
    'ProgramFiles(x86)': process.env['ProgramFiles(x86)'] };
  const child = spawnSync(shell, [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-File', join(import.meta.dirname, 'package-guest.ps1'),
  ], { env, windowsHide: true, timeout: 300_000, encoding: 'utf8', maxBuffer: 8192,
    input: JSON.stringify({ ...context, action, nodePid: process.pid }) });
  const failure = ['lease', 'ownership', 'installation', 'location', 'window', 'restart', 'interaction', 'freshness', 'staged'];
  if (child.status !== 0) {
    const code = child.stdout?.trim();
    requireCheck(false, failure.includes(code) ? code : 'native');
  }
  requireCheck(!child.stderr, 'native');
  return readJson(Buffer.from(child.stdout), 'native');
}

async function main(args) {
  const [stage, id] = args;
  try {
    requireCheck((args.length === 1 && ['host-source', 'host-pair', 'receive'].includes(stage)) ||
      (args.length === 2 && ((stage === 'cell' && cellIds.includes(id)) ||
        (actions.includes(stage) && emptyCells.includes(id)))), 'arguments');
    let json = '';
    for await (const chunk of process.stdin.setEncoding('utf8')) json += chunk;
    const input = JSON.parse(json);
    const result = stage.startsWith('host-') ? await hostCheck(stage, input) :
      await runGuestStage(stage, id, input, { root: process.cwd(), native: nativeGuest });
    console.log(JSON.stringify(result));
  } catch (error) {
    const reason = /^AI7_PACKAGE_PREFLIGHT\/([a-z-]+)$/u.exec(error.message)?.[1] ?? 'input';
    console.log(JSON.stringify({ scope: 'rehearsal', status: 'blocked', completed: [], reason }));
    process.exitCode = reason === 'arguments' ? 2 : 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
