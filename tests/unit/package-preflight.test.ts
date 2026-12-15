import { createHash } from 'node:crypto';
import { link, mkdir, mkdtemp, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { unzipSync, zipSync } from 'fflate';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
// @ts-expect-error Plain build tooling intentionally has no TypeScript declarations.
import { preparePackageChecks } from '../../tools/package-preflight.mjs';

const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const repository = { id: 7, full_name: 'zhouy1017/ai7-harness' };
const identity = { schema: 1, softwareVersion: '0.8.0', dataVersion: 2, buildNumber: 501, sourceCommit: 'a'.repeat(40), dirty: false };
const workflowSha = 'b'.repeat(40);
const expiresAt = '2099-01-01T00:00:00Z';
const inputs = { 'package.json': sha256('manifest'), 'pnpm-lock.yaml': sha256('lock'), 'config/dependency-artifacts.json': sha256('dependencies') };
const setup = 'AI7-0.8.0-win-x64-setup.exe';
const portable = 'AI7-0.8.0-win-x64-portable.zip';
const gate = 'Full Gate over the final dev / J-01 + J-02 + J-08 + J-12 + J-15 + J-03 + J-04 + J-05 + J-06 + J-07 + J-09 + J-10 + J-11 + J-16 + J-13 (Windows Server 2025 x64 CI)';

function job(id: number, name: string, ...steps: string[]) {
  return { id, name, run_id: 123, run_attempt: 2, status: 'completed', conclusion: 'success',
    started_at: `2026-12-15T01:0${id}:00Z`, completed_at: `2026-12-15T01:0${id}:59Z`,
    steps: steps.map((name) => ({ name, status: 'completed', conclusion: 'success' })) };
}

function source(archive: Uint8Array = Buffer.from('synthetic'), files: Record<string, Uint8Array> = { [setup]: Buffer.from('setup'), [portable]: Buffer.from('portable') }) {
  const originals = Object.entries(files).map(([name, bytes]) => ({ artifactId: 10, name, size: bytes.length, sha256: sha256(bytes) }));
  const pin = { scope: 'rehearsal', repositoryId: 7, identity, inputs, workflowSha, runId: 123, attempt: 2,
    gateJobId: 2, packageJobId: 3, artifact: { id: 10, size: archive.length, sha256: sha256(archive), expiresAt }, originals };
  const run = { id: 123, run_attempt: 2, repository, head_repository: repository, path: '.github/workflows/e2e-nightly-queue.yml',
    event: 'schedule', head_sha: workflowSha, head_branch: 'dev', status: 'completed', conclusion: 'success' };
  const jobs = [job(1, 'Resolve final dev once', 'Pin the final integrated source'),
    job(2, gate, 'Require the selected immutable checkout', 'Run every admitted Journey'),
    job(3, 'Package final dev (win-x64)', 'Package without launching and stage only named outputs', 'Upload explicit inspection files')];
  const artifact = { id: 10, name: `inspection-${identity.sourceCommit}-123-2-win-x64`, size_in_bytes: archive.length,
    expired: false, expires_at: expiresAt, digest: `sha256:${sha256(archive)}`,
    workflow_run: { id: 123, repository_id: 7, head_repository_id: 7, head_branch: 'dev', head_sha: workflowSha } };
  return { pin, observed: { run, jobs, artifacts: [artifact] } };
}

const provenance = 'provenance-win-x64.json';
const checksums = 'SHA256SUMS-win-x64.txt';
const marker = Buffer.from(JSON.stringify({ channel: 'windows-portable', softwareVersion: identity.softwareVersion }));
const installed = Buffer.from(JSON.stringify({ channel: 'windows-installer', softwareVersion: identity.softwareVersion }));
const contents = {
  'AI7/app/AI7.exe': Buffer.from('synthetic entry'),
  'AI7/app/resources/app/dist/build-identity.json': Buffer.from(JSON.stringify(identity)),
  'AI7/app/resources/app/dist/notices/THIRD_PARTY_NOTICES.md': Buffer.from('notices'),
  'AI7/resources/channel.json': marker, 'AI7/app/resources/channel.json': marker,
};

function pair(portableContents: Record<string, Uint8Array> = contents, change = {}) {
  const files = { [setup]: Buffer.from('synthetic installer'), [portable]: zipSync(portableContents) };
  const assets = Object.entries(files).map(([name, bytes]) => ({ name, sha256: sha256(bytes), size: bytes.length }));
  const record = Buffer.from(JSON.stringify({ schema: 2, repository: repository.full_name, identity, gateRun: '123',
    inspectionOnly: false, signed: false, notarized: false, platform: 'win32', arch: 'x64', inputs,
    workflowRun: '123', workflowAttempt: '2', workflowSha, assets, ...change }));
  const sums = Buffer.from([...assets, { name: provenance, sha256: sha256(record) }].map(({ name, sha256 }) => `${sha256}  ${name}\n`).join(''));
  const entries: Record<string, Uint8Array> = { ...files, [provenance]: record, [checksums]: sums };
  function pack(members = entries) {
    const archive = zipSync(members);
    const { pin, observed } = source(archive, files);
    return { pin, observed, archive, verify: () => preparePackageChecks(pin, observed).verifyPair(observed, archive) };
  }
  return { entries, pack, ...pack() };
}

async function guestFixture() {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'ai7-package-test-')));
  onTestFinished(() => rm(parent, { recursive: true, force: true }));
  const root = await mkdtemp(join(parent, 'ai7-l4-'));
  const excluded = { checkout: join(parent, 'checkout'), editors: [join(parent, 'editor')], humanTests: [join(parent, 'trial')] };
  const guest = { root, excluded, controlSha: 'c'.repeat(40), runnerSha256: sha256('runner') };
  const fixture = pair();
  return { ...fixture, guest, root, verified: fixture.verify() };
}

async function stagedPair() {
  const { verified, root, guest, entries, observed } = await guestFixture();
  const plan = await verified.planGuest(guest);
  const folder = join(root, 'originals');
  await mkdir(folder);
  for (const [name, bytes] of Object.entries(entries)) await writeFile(join(folder, name), bytes);
  return { plan, observed, entries, folder, root };
}

async function prepareCell(cell: { id: string; profileRoot: string; dataRoot: string; entry: string }) {
  const { id, profileRoot, dataRoot, entry } = cell;
  await mkdir(profileRoot, { recursive: true });
  await mkdir(dataRoot, { recursive: true });
  const resources = join(dirname(entry), 'resources');
  await mkdir(join(resources, 'app/dist'), { recursive: true });
  await writeFile(join(resources, 'app/dist/build-identity.json'), JSON.stringify(identity));
  await writeFile(join(resources, 'channel.json'), id.startsWith('installer-') ? installed : marker);
  await writeFile(entry, 'synthetic entry');
  return { id, profileRoot, dataRoot, entry, activeProcesses: [] };
}

const database = 'store/ai7.sqlite';
const material = 'objects/synthetic';
const member = (path: string, data: string) => ({ path, bytes: Buffer.byteLength(data), sha256: sha256(data) });
const seedFiles = [member(database, 'closed seed'), member(material, 'object')];

async function copyTo(root: string, store: string) {
  await mkdir(join(root, 'store'), { recursive: true });
  await mkdir(join(root, 'objects'), { recursive: true });
  await writeFile(join(root, database), store);
  await writeFile(join(root, material), 'object');
}

function backupBytes(change = {}) {
  const manifest = { schema: 'ai7.database-package/1', credentials: 'excluded', dataVersion: 2, schemaRevision: 120,
    softwareVersion: '0.7.9', origin: 'database-export', createdAt: '2026-12-15T00:00:00.000Z',
    contents: { books: 1, sourceVersions: 1, libraryMaterials: 0, series: 0 },
    members: [member(database, 'online snapshot'), member(material, 'object')], ...change };
  return zipSync({ 'manifest.json': Buffer.from(JSON.stringify(manifest)), [database]: Buffer.from('online snapshot'),
    [material]: Buffer.from('object') });
}

describe('L4 original pair preflight', () => {
  it('selects only the pinned attempt and the exact successful Windows jobs before download', () => {
    const { pin, observed } = source();
    const [resolve, full, pack] = observed.jobs;
    for (const changed of [
      { ...observed, jobs: [resolve, { ...full, run_attempt: 1 }, pack] },
      { ...observed, jobs: [resolve, { ...full, name: gate.replace('J-12 + ', '') }, pack] },
      { ...observed, jobs: [resolve, full, { ...pack, id: 4 }] },
      { ...observed, jobs: [resolve, full, { ...pack, steps: pack!.steps.slice(0, 1) }] },
      { ...observed, artifacts: [] }, { ...observed, artifacts: [...observed.artifacts, ...observed.artifacts] },
    ]) expect(() => preparePackageChecks(pin, changed)).toThrow(/PACKAGE_PREFLIGHT\/source/);
    for (const change of [{ scope: 'release' }, { attempt: 1 }, { runId: 124 }, { workflowSha: identity.sourceCommit },
      { repositoryId: 8 }, { gateJobId: 3 }, { artifact: { ...pin.artifact, id: 11 } }, { originals: pin.originals.slice(1) }]) {
      expect(() => preparePackageChecks({ ...pin, ...change }, observed)).toThrow(/PACKAGE_PREFLIGHT\/source/);
    }
    expect(preparePackageChecks(pin, observed).artifactId).toBe(10);
  });

  it('rechecks fresh source and the outer archive before opening it, even after the caller mutates its pin', () => {
    const { pin, observed, archive } = pair();
    const request = preparePackageChecks(pin, observed);
    const broken = new Uint8Array(archive.length);
    pin.artifact.sha256 = sha256(broken);
    expect(() => request.verifyPair(observed, broken)).toThrow(/archive-digest/);
    expect(() => request.verifyPair({ ...observed, run: { ...observed.run, run_attempt: 3 } }, archive)).toThrow(/source/);
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(expiresAt));
      expect(() => request.verifyPair(observed, archive)).toThrow(/source/);
    } finally { vi.useRealTimers(); }
    const result = request.verifyPair(observed, archive);
    expect(result.summary).toMatchObject({ scope: 'rehearsal', stage: 'preflight', completed: [],
      originals: pin.originals, artifact: { id: 10, sha256: sha256(archive) } });
  });

  it('keeps rehearsal input separate from grants, outer digests and other artifacts', () => {
    const { pin, observed, verify } = pair();
    for (const patch of [{ release: true }, { artifact: { ...pin.artifact, debug: 'untrusted field' } },
      { originals: pin.originals.map((file) => ({ ...file, sha256: pin.artifact.sha256 })) },
      { originals: pin.originals.map((file) => ({ ...file, artifactId: 11 })) },
      { originals: pin.originals.map((file) => ({ ...file, accepted: true })) }]) {
      expect(() => preparePackageChecks({ ...pin, ...patch }, observed)).toThrow(/source/);
    }
    const { summary } = verify();
    expect(summary).not.toHaveProperty('release');
    expect(summary.completed).toEqual([]);
  });

  it('checks both originals and both sidecars independently inside a correctly hashed archive', () => {
    const { entries, pack, verify } = pair();
    for (const name of [setup, portable, provenance, checksums]) {
      const missing = { ...entries };
      delete missing[name];
      expect(pack(missing).verify).toThrow(/archive-entries/);
      const replacement = Buffer.alloc(entries[name]!.length);
      expect(pack({ ...entries, [name]: replacement }).verify).toThrow(
        name === provenance ? /provenance/ : name === checksums ? /checksums/ : /original-digest/);
    }
    expect(pack({ ...entries, ['../' + setup]: entries[setup]! }).verify).toThrow(/archive-entries/);
    for (const patch of [{ identity: { ...identity, buildNumber: 502 } }, { workflowAttempt: '1' },
      { workflowSha: identity.sourceCommit }, { workflowRun: null }, { inputs: { ...inputs, 'pnpm-lock.yaml': sha256('other') } }]) {
      expect(pair(contents, patch).verify).toThrow(/provenance/);
    }
    expect(verify().summary.sidecars).toEqual([provenance, checksums].map((name) => ({
      name, size: entries[name]!.length, sha256: sha256(entries[name]!),
    })));
  });

  it('requires the pristine portable layout, both channel markers and matching embedded identity', () => {
    for (const name of Object.keys(contents)) {
      const files: Record<string, Uint8Array> = { ...contents };
      delete files[name];
      expect(pair(files).verify).toThrow(/portable/);
    }
    for (const name of ['AI7/app/../../escape', 'AI7/app/file:stream', 'AI7/data/old', 'AI7/DATA/old',
      'AI7/app/resources/channel.json', 'AI7/app/resources/app/dist/build-identity.json']) {
      expect(pair({ ...contents, [name]: Buffer.from('{}') }).verify).toThrow(/portable/);
    }
    expect(pair({ ...contents, 'AI7/data/': Buffer.alloc(0) }).verify).not.toThrow();
  });

  it('rejects ZIP links and a local header that redirects an allowed central name', () => {
    const { entries, verify } = pair();
    const linked = zipSync({ ...entries, [setup]: [entries[setup]!, { os: 3, attrs: 0o120777 << 16 }] });
    const redirected = zipSync(entries);
    redirected.set(Buffer.from('../'), 30);
    for (const bytes of [linked, redirected]) {
      const { pin, observed } = source(bytes, { [setup]: entries[setup]!, [portable]: entries[portable]! });
      expect(() => preparePackageChecks(pin, observed).verifyPair(observed, bytes)).toThrow(/archive-entries/);
    }
    expect(verify).not.toThrow();
  });

  it('derives four disjoint cells only under an empty, canonical runner root, outside every protected path', async () => {
    const { verified, root, guest } = await guestFixture();
    const alias = join(dirname(root), 'ai7-l4-redirect');
    await symlink(root, alias, process.platform === 'win32' ? 'junction' : 'dir');
    for (const patch of [{ root: alias }, { root: root + '/..' }, { runnerSha256: '' }, { controlSha: '' },
      { excluded: { ...guest.excluded, editors: [] } }, { excluded: { ...guest.excluded, editors: [dirname(root)] } },
      { excluded: { ...guest.excluded, checkout: root } }, { excluded: { ...guest.excluded, humanTests: [join(root, 'trial')] } }]) {
      await expect(verified.planGuest({ ...guest, ...patch })).rejects.toThrow(/isolation/);
    }
    const plan = await verified.planGuest(guest);
    expect(plan.summary).toMatchObject({ controlSha: guest.controlSha, runnerSha256: guest.runnerSha256, completed: [],
      expected: ['installer-empty', 'installer-0.7.9', 'portable-empty', 'portable-0.7.9'] });
    expect(JSON.stringify(plan.summary)).not.toContain(root);
    for (const channel of ['installer', 'portable']) for (const library of ['empty', '0.7.9']) {
      const id = `${channel}-${library}`;
      const cell = plan.cells[id];
      const base = join(root, id);
      expect(cell.profileRoot).toBe(join(base, 'profile'));
      expect(cell.dataRoot).toBe(channel === 'portable' ? join(base, 'AI7/data') : join(base, 'data'));
      expect(cell.entry).toBe(join(base, channel === 'portable' ? 'AI7/app/AI7.exe' : 'installed/AI7.exe'));
      expect(cell.original).toBe(join(root, 'originals', channel === 'portable' ? portable : setup));
      if (channel === 'portable') expect(cell.movedDataRoot).toBe(join(base, 'moved/AI7/data'));
    }
    await writeFile(join(root, 'stale'), 'unexpected');
    await expect(verified.planGuest(guest)).rejects.toThrow(/isolation/);
  });

  it('rechecks the whole batch from disk and refuses stale provenance and borrowed originals', async () => {
    const { plan, observed, entries, folder, root } = await stagedPair();
    const check = () => plan.recheckOriginals(observed);
    await expect(check()).resolves.toBeUndefined();
    await expect(plan.recheckOriginals({ ...observed, artifacts: [{ ...observed.artifacts[0], expired: true }] })).rejects.toThrow(/source/);
    for (const name of [setup, portable, provenance, checksums]) {
      const path = join(folder, name);
      const bytes = entries[name]!;
      await writeFile(path, Buffer.alloc(bytes.length));
      await expect(check()).rejects.toThrow(/staged/);
      await unlink(path);
      await expect(check()).rejects.toThrow(/staged/);
      await writeFile(path, bytes);
      await expect(check()).resolves.toBeUndefined();
    }
    const borrowed = join(root, 'other');
    await link(join(folder, setup), borrowed);
    await expect(check()).rejects.toThrow(/staged/);
    await unlink(borrowed);
    await expect(check()).resolves.toBeUndefined();
  });

  it('refuses unknown ownership, borrowed paths, aliases, a stale location or a nonempty fresh library', async () => {
    const { plan, observed } = await stagedPair();
    const installer = await prepareCell(plan.cells['installer-empty']);
    const portable = await prepareCell(plan.cells['portable-empty']);
    for (const patch of [{ id: 'other' }, { activeProcesses: undefined }, { activeProcesses: [1234] },
      { entry: installer.entry }, { dataRoot: installer.dataRoot }, { profileRoot: installer.profileRoot },
      { dataRoot: join(portable.dataRoot, '..') }]) {
      await expect(plan.checkCell(observed, { ...portable, ...patch })).rejects.toThrow(/ownership/);
    }
    for (const cell of [installer, portable]) {
      for (const path of [join(cell.profileRoot, 'location.json'), join(cell.dataRoot, 'old.sqlite')]) {
        await writeFile(path, 'stale');
        await expect(plan.checkCell(observed, cell)).rejects.toThrow(/empty/);
        await unlink(path);
      }
      await expect(plan.checkCell(observed, cell)).resolves.toBeUndefined();
    }
    const saved = portable.dataRoot + '-saved';
    await rename(portable.dataRoot, saved);
    await symlink(installer.dataRoot, portable.dataRoot, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(plan.checkCell(observed, portable)).rejects.toThrow(/isolation/);
    await unlink(portable.dataRoot);
    await rename(saved, portable.dataRoot);
    await expect(plan.checkCell(observed, portable)).resolves.toBeUndefined();
  });

  it('checks both staged entries against the unmodified Windows build and their own channel before launch', async () => {
    const { plan, observed } = await stagedPair();
    for (const id of ['installer-empty', 'portable-empty']) {
      const cell = await prepareCell(plan.cells[id]);
      const resources = join(dirname(cell.entry), 'resources');
      const check = () => plan.checkCell(observed, cell);
      await writeFile(cell.entry, 'different entry');
      await expect(check()).rejects.toThrow(/entry/);
      await writeFile(cell.entry, 'synthetic entry');
      await writeFile(join(resources, 'channel.json'), id.startsWith('installer') ? marker : installed);
      await expect(check()).rejects.toThrow(/entry/);
      await writeFile(join(resources, 'channel.json'), id.startsWith('installer') ? installed : marker);
      const path = join(resources, 'app/dist/build-identity.json');
      await writeFile(path, JSON.stringify({ ...identity, dirty: true }));
      await expect(check()).rejects.toThrow(/entry/);
      await writeFile(path, JSON.stringify(identity));
      await expect(check()).resolves.toBeUndefined();
    }
  });

  it.each(['installer-0.7.9', 'portable-0.7.9'])('requires separate, complete seed and interruption copies for %s', async (id) => {
    const { plan, observed } = await stagedPair();
    const cell = plan.cells[id];
    const inspection = await prepareCell(cell);
    const bytes = backupBytes();
    const seed = { cellId: id, files: seedFiles, backupSha256: sha256(bytes) };
    const check = () => plan.checkCell(observed, inspection, seed);
    await expect(check()).rejects.toThrow(/seed/);
    await copyTo(cell.seedRoot, 'closed seed');
    await copyTo(cell.dataRoot, 'closed seed');
    await copyTo(cell.interruptionRoot, 'changed');
    await writeFile(cell.backup, bytes);
    await expect(check()).rejects.toThrow(/seed/);
    await copyTo(cell.interruptionRoot, 'closed seed');
    await expect(plan.checkCell(observed, inspection, { ...seed, cellId: 'other' })).rejects.toThrow(/seed/);
    await unlink(join(cell.dataRoot, material));
    await link(join(cell.seedRoot, material), join(cell.dataRoot, material));
    await expect(check()).rejects.toThrow(/seed/);
    await unlink(join(cell.dataRoot, material));
    await copyTo(cell.dataRoot, 'closed seed');
    await expect(check()).resolves.toMatchObject({ checkRestoredCopy: expect.any(Function) });
  });

  it('rejects stale, unreadable or incomplete ordinary backups even with a matching file hash', async () => {
    const { plan, observed } = await stagedPair();
    const cell = plan.cells['installer-0.7.9'];
    const inspection = await prepareCell(cell);
    for (const path of [cell.seedRoot, cell.dataRoot, cell.interruptionRoot]) await copyTo(path, 'closed seed');
    async function check(bytes: Uint8Array) {
      await writeFile(cell.backup, bytes);
      return plan.checkCell(observed, inspection, { cellId: cell.id, files: seedFiles, backupSha256: sha256(bytes) });
    }
    for (const bytes of [Buffer.from('unreadable'), backupBytes({ origin: 'pre-upgrade-backup' }),
      backupBytes({ softwareVersion: '0.7.8' }), backupBytes({ schemaRevision: 119 }), backupBytes({ dataVersion: 1 }),
      backupBytes({ members: [member(database, 'wrong'), member(material, 'object')] })]) {
      await expect(check(bytes)).rejects.toThrow(/backup/);
    }
    const incomplete = backupBytes({ members: [member(database, 'online snapshot')] });
    const { [material]: omitted, ...rest } = unzipSync(incomplete);
    expect(omitted).toBeDefined();
    await expect(check(zipSync(rest))).rejects.toThrow(/backup/);
    await expect(check(backupBytes())).resolves.toBeDefined();
  });

  it.each(['installer-0.7.9', 'portable-0.7.9'])('compares the restored staging copy with the pinned backup for %s', async (id) => {
    const { plan, observed } = await stagedPair();
    const cell = plan.cells[id];
    const inspection = await prepareCell(cell);
    for (const path of [cell.seedRoot, cell.dataRoot, cell.interruptionRoot]) await copyTo(path, 'closed seed');
    const bytes = backupBytes();
    await writeFile(cell.backup, bytes);
    const seed = { cellId: id, files: seedFiles, backupSha256: sha256(bytes) };
    const { checkRestoredCopy } = await plan.checkCell(observed, inspection, seed);
    await expect(checkRestoredCopy()).rejects.toThrow(/restore/);
    await copyTo(cell.restoreRoot, 'closed seed');
    await expect(checkRestoredCopy()).rejects.toThrow(/restore/);
    await copyTo(cell.restoreRoot, 'online snapshot');
    await unlink(join(cell.restoreRoot, material));
    await expect(checkRestoredCopy()).rejects.toThrow(/restore/);
    await copyTo(cell.restoreRoot, 'online snapshot');
    await writeFile(cell.backup, 'replaced');
    await expect(checkRestoredCopy()).rejects.toThrow(/restore/);
    await writeFile(cell.backup, bytes);
    await expect(checkRestoredCopy()).resolves.toBeUndefined();
    await expect(plan.checkCell(observed, inspection, seed)).rejects.toThrow(/restore/);
    expect(plan.summary.completed).toEqual([]);
  });
});
