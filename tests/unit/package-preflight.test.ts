import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { link, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { unzipSync, zipSync } from 'fflate';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { fixedArchiveTime } from '../../src/shared/archive-time.js';
// @ts-expect-error Plain build tooling intentionally has no TypeScript declarations.
import { preparePackageChecks, runGuestStage } from '../../tools/package-preflight.mjs';
// @ts-expect-error Plain build tooling intentionally has no TypeScript declarations.
import { finalDevJobs as jobsManifest } from '../../tools/release.mjs';
// @ts-expect-error Same trusted inventory as the release verifier.
import { ADMITTED_JOURNEYS } from '../../e2e/controller.mjs';

const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const repository = { id: 7, full_name: 'zhouy1017/ai7-harness' };
const identity = { schema: 1, softwareVersion: '0.8.0', dataVersion: 2, buildNumber: 501, sourceCommit: 'a'.repeat(40), dirty: false };
const workflowSha = 'b'.repeat(40);
const expiresAt = '2099-01-01T00:00:00Z';
const inputs = { 'package.json': sha256('manifest'), 'pnpm-lock.yaml': sha256('lock'), 'config/dependency-artifacts.json': sha256('dependencies') };
const setup = 'AI7-0.8.0-win-x64-setup.exe';
const portable = 'AI7-0.8.0-win-x64-portable.zip';
const finalJobs: { name: string; steps: string[]; order?: string[] }[] = jobsManifest(identity.sourceCommit);
function job(id: number, { name, steps, order = steps }: typeof finalJobs[number]) {
  const minute = id <= 2 ? id - 1 : id < finalJobs.length - 1 ? 2 : id === finalJobs.length - 1 ? 3 : 4;
  const time = (second: number) => `2026-12-15T01:0${minute}:${String(second).padStart(2, '0')}Z`;
  return { id, name, run_id: 123, run_attempt: 2, head_sha: workflowSha, status: 'completed', conclusion: 'success',
    started_at: time(0), completed_at: time(59),
    steps: order.map((name, index) => ({ name, number: index + 1, status: 'completed',
      conclusion: steps.includes(name) ? 'success' : 'skipped', started_at: time(index * 2), completed_at: time(index * 2 + 1) })) };
}

function source(archive: Uint8Array = Buffer.from('synthetic'), files: Record<string, Uint8Array> = { [setup]: Buffer.from('setup'), [portable]: Buffer.from('portable') }) {
  const originals = Object.entries(files).map(([name, bytes]) => ({ artifactId: 10, name, size: bytes.length, sha256: sha256(bytes) }));
  const pin = { scope: 'rehearsal', repositoryId: 7, identity, inputs, workflowSha, runId: 123, attempt: 2,
    gateJobId: finalJobs.length - 1, packageJobId: finalJobs.length, artifact: { id: 10, size: archive.length, sha256: sha256(archive), expiresAt }, originals };
  const run = { id: 123, run_attempt: 2, repository, head_repository: repository, path: '.github/workflows/e2e-nightly-queue.yml',
    event: 'schedule', head_sha: workflowSha, head_branch: 'dev', status: 'completed', conclusion: 'success',
    run_started_at: '2026-12-15T01:00:00Z', updated_at: '2026-12-15T01:05:00Z' };
  const jobs = finalJobs.map((row, index) => job(index + 1, row));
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
  const files = { [setup]: Buffer.from('synthetic installer'), [portable]: zipSync(portableContents, { mtime: fixedArchiveTime() }) };
  const assets = Object.entries(files).map(([name, bytes]) => ({ name, sha256: sha256(bytes), size: bytes.length }));
  const record = Buffer.from(JSON.stringify({ schema: 2, repository: repository.full_name, identity, gateRun: '123',
    inspectionOnly: false, signed: false, notarized: false, platform: 'win32', arch: 'x64', inputs,
    workflowRun: '123', workflowAttempt: '2', workflowSha, assets, ...change }));
  const sums = Buffer.from([...assets, { name: provenance, sha256: sha256(record) }].map(({ name, sha256 }) => `${sha256}  ${name}\n`).join(''));
  const entries: Record<string, Uint8Array> = { ...files, [provenance]: record, [checksums]: sums };
  function pack(members = entries) {
    const archive = zipSync(members, { mtime: fixedArchiveTime() });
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
    [material]: Buffer.from('object') }, { mtime: fixedArchiveTime() });
}

const cli = fileURLToPath(new URL('../../tools/package-preflight.mjs', import.meta.url));
function run(root: string, args: string[], input: unknown, status = 0) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: root, input: JSON.stringify(input), windowsHide: true, encoding: 'utf8', env: {},
  });
  expect(result.status).toBe(status);
  expect(result.stderr).toBe('');
  expect(result.stdout.trim().split('\n')).toHaveLength(1);
  expect(result.stdout).not.toContain(JSON.stringify(root).slice(1, -1));
  const report = JSON.parse(result.stdout);
  expect(report).toMatchObject({ scope: 'rehearsal', completed: [], status: status === 0 ? 'checked' : 'blocked' });
  return report;
}

async function afterObservation() {
  const tick = Date.now();
  while (Date.now() === tick) await new Promise((resolve) => setTimeout(resolve, 1));
}

function hostRequest(fixture: ReturnType<typeof pair>, ago: number) {
  const observed = Date.now() - ago * 1000;
  return { pin: fixture.pin, observed: fixture.observed, observedAt: new Date(observed).toISOString(),
    validUntil: new Date(observed + 300_000).toISOString() };
}

async function transferFixture() {
  const fixture = await guestFixture();
  const { root: host, archive, entries, guest: { root: _, ...guest } } = fixture;
  const observe = (purpose: string, ago: number) =>
    run(host, ['host-source'], { ...hostRequest(fixture, ago), purpose });
  const prior = observe('download', 60);
  await writeFile(join(host, 'archive.zip'), archive);
  const pair = run(host, ['host-pair'], { ...hostRequest(fixture, 50), prior });
  const root = await mkdtemp(join(dirname(host), 'ai7-l4-'));
  await mkdir(join(root, 'originals'));
  for (const name of [setup, portable]) await writeFile(join(root, 'originals', name), entries[name]!);
  return { root, host, entries, guest, observe, pair, fresh: observe('receive', 40) };
}

function initializeStore(path: string, uuid = 'c2d80f54-9d11-43bf-a921-c752a47e392e', version = identity.softwareVersion) {
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA user_version=120; CREATE TABLE store_versions(record_id, ordinal, software_version, data_version, schema_revision, canonical_json, sha256)');
    const record = JSON.stringify({ schema: 'ai7.store-version/1', recordId: uuid, ordinal: 1,
      softwareVersion: version, dataVersion: identity.dataVersion, schemaRevision: 120 });
    db.prepare('INSERT INTO store_versions VALUES (?, 1, ?, ?, 120, ?, ?)').run(uuid, version, identity.dataVersion, record, sha256(record));
    db.exec(`CREATE TABLE IF NOT EXISTS source_versions(book_id,source_digest,format,created_at);
      CREATE TABLE IF NOT EXISTS review_runs(review_run_id,book_id,manuscript_revision_id,scope_kind,created_at);
      CREATE TABLE IF NOT EXISTS review_run_authorizations(review_run_id,authorized_at);
      CREATE TABLE IF NOT EXISTS review_findings(review_run_id,category_id,mark_id,anchor);
      CREATE TABLE IF NOT EXISTS review_run_category_events(review_run_id);
      CREATE TABLE IF NOT EXISTS review_local_stage_artifacts(review_run_id,sequence,state,recorded_at,plan_digest,attempt_id);
      CREATE TABLE IF NOT EXISTS analysis_execution_attempts(attempt_id);
      CREATE TABLE IF NOT EXISTS export_preparations(book_id,preparation_id,revision_id,format,disposition,payload_sha256,payload_bytes,created_at);
      CREATE TABLE IF NOT EXISTS export_approvals(approval_id,preparation_id,payload_sha256,interaction,approved_at);
      CREATE TABLE IF NOT EXISTS export_receipts(approval_id,preparation_id,outcome,file_sha256,byte_length,final_path,recorded_at);`);
  } finally { db.close(); }
}

const sampleBytes = Buffer.from('isolated toy sample');
const sample = { bytes: sampleBytes.length, sha256: sha256(sampleBytes) };
const comparison = { text: sha256('initial text'), decision: sha256('decision'), house: sha256('house') };
const expected = {
  required: [{ name: 'original', text: 'Alpha' }, { name: 'approved', text: 'Beta' }],
  internal: [{ name: 'private', text: 'Gamma' }],
};

function updateVersion(data: string) {
  const db = new DatabaseSync(join(data, database));
  try { db.prepare('INSERT INTO store_versions(ordinal,software_version,data_version) VALUES(2,?,2)').run(identity.softwareVersion); }
  finally { db.close(); }
}

function outward(body: string) {
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const pkg = 'http://schemas.openxmlformats.org/package/2006';
  const word = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const relationships = (type: string, target: string) => Buffer.from(`<Relationships xmlns="${pkg}/relationships"><Relationship Id="r1" Type="${rel}/${type}" Target="${target}"/></Relationships>`);
  return zipSync({
    '[Content_Types].xml': Buffer.from(`<Types xmlns="${pkg}/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`),
    '_rels/.rels': relationships('officeDocument', 'word/document.xml'),
    'word/document.xml': Buffer.from(`<w:document ${word}><w:body><w:p><w:r><w:t>${body}</w:t></w:r></w:p></w:body></w:document>`),
    'word/_rels/document.xml.rels': relationships('styles', 'styles.xml'),
    'word/styles.xml': Buffer.from(`<w:styles ${word}/>`),
    'docProps/core.xml': Buffer.from(`<cp:coreProperties xmlns:cp="${pkg}/metadata/core-properties"/>`),
  }, { mtime: fixedArchiveTime() });
}

async function toyExport(base: string, data: string, body: string) {
  const bytes = outward(body);
  const file = join(base, 'outward/review.docx');
  await writeFile(file, bytes, { flag: 'wx' });
  const db = new DatabaseSync(join(data, database));
  const time = new Date().toISOString();
  const hash = sha256(bytes);
  try {
    db.prepare("INSERT INTO source_versions VALUES (1,?,'DOCX',?)").run(sample.sha256, time);
    db.prepare("INSERT INTO review_runs VALUES (1,1,1,'whole',?)").run(time);
    db.prepare('INSERT INTO review_run_authorizations VALUES (1,?)').run(time);
    for (const [index, step] of ['started', 'completed', 'materialized'].entries()) {
      db.prepare('INSERT INTO review_local_stage_artifacts VALUES(1,?,?,?,?,1)').run(index + 1, step, time, sha256('plan'));
    }
    db.exec("INSERT INTO review_findings VALUES (1,'local-text-check',1,'marked')");
    db.prepare("INSERT INTO export_preparations VALUES (1,1,1,'docx','create',?,?,?)").run(hash, bytes.length, time);
    db.prepare("INSERT INTO export_approvals VALUES (1,1,?,'export-as-stated',?)").run(hash, time);
    db.prepare("INSERT INTO export_receipts VALUES (1,1,'created',?,?,?,?)").run(hash, bytes.length, file, time);
  } finally { db.close(); }
}

async function toySeed(base: string, data: string, id: TestCell) {
  const temp = join(dirname(dirname(base)), 'toy.sqlite');
  initializeStore(temp, undefined, '0.7.9');
  const db = await readFile(temp);
  const files = [{ path: database, bytes: db.length, sha256: sha256(db) }, member(material, 'object')];
  const manifest = { schema: 'ai7.database-package/1', credentials: 'excluded', dataVersion: 2, schemaRevision: 120,
    softwareVersion: '0.7.9', origin: 'database-export', contents: { books: 1 }, members: files };
  const backup = zipSync({ 'manifest.json': Buffer.from(JSON.stringify(manifest)), [database]: db,
    [material]: Buffer.from('object') }, { mtime: fixedArchiveTime() });
  const interrupted = join(base, 'interruption', id.startsWith('installer') ? 'data' : 'AI7/data');
  async function copy(folder: string) {
    await mkdir(join(folder, 'store'), { recursive: true });
    await mkdir(join(folder, 'objects'), { recursive: true });
    await writeFile(join(folder, database), db, { flag: 'wx' });
    await writeFile(join(folder, material), 'object', { flag: 'wx' });
  }
  return { interrupted, backupSha256: sha256(backup), files, copy,
    async stage() {
      for (const folder of [join(base, 'seed'), data, interrupted, join(base, 'rollback')]) await copy(folder);
      await writeFile(join(base, 'ordinary.ai7db'), backup);
    } };
}

type TestCell = `${'portable' | 'installer'}-${'empty' | '0.7.9'}`;
async function actionFixture(id: TestCell) {
  const { root, pair, guest, fresh, observe } = await transferFixture();
  const installer = id.startsWith('installer');
  const received = run(root, ['receive'], { pair, guest, fresh });
  const lease = { runId: 'bf9340dc-8f87-40ee-a868-5603364e4613', guestId: 'ai7-testbed-02', sessionId: 3,
    runnerPid: 400, runnerStartedAt: new Date(Date.now() - 90_000).toISOString(), rootId: received.rootId, cellId: id,
    background: true, exclusive: true, testAccount: true, offline: true,
    ...(installer && { installation: { clean: true, uninstallGuard: true } }) };
  const input = { pair, guest, received, lease, fresh: observe('prepare-' + id, 30) };
  const start = observe('first-start-' + id, 20);
  const base = join(root, id);
  const data = join(base, installer ? 'data' : 'AI7/data');
  const profile = join(base, 'profile');
  // Model the supervisor's exclusive, newly acquired cache in the toy root only.
  const cache = join(dirname(root), 'toy-cache');
  if (installer) await mkdir(cache);
  const stat = installer ? await lstat(cache, { bigint: true }) : null;
  const registration = sha256('owned shortcut and registration');
  const probe = { guestId: lease.guestId, sessionId: lease.sessionId, runnerPid: lease.runnerPid,
    cacheIsolated: true, registrationSha256: null as string | null,
    cacheEntries: [] as { name: string; size: number; sha256: string }[], cacheFileId: null as string | null,
    cacheId: stat && sha256(JSON.stringify([stat.dev, stat.ino, stat.birthtimeNs].map(String))), cacheVacated: false,
    runnerStartedAt: lease.runnerStartedAt, activeProcesses: [], redirected: false, installed: false };
  const window = { initialPid: installer ? 599 : 600, pid: 600, windowPid: 600, sessionId: 3,
    owned: true, interactive: true, selected: installer, stored: installer,
    chooserExit: installer ? 0 : null, dataMatches: true, fallback: false,
    closed: true, unsaved: false, exit: 0, remaining: 0, moved: false };
  const faults = { replaceStore: false, retainProgram: false, retainRegistration: false, damageData: false,
    extraCache: false, oldCache: false, replaceCache: false };
  const native = vi.fn(async (action: string): Promise<unknown> => {
    if (action === 'probe' || action === 'verify-uninstall') return { ...probe };
    if (action === 'install') {
      const bytes = Buffer.from('synthetic installer');
      await writeFile(join(cache, 'installer.exe'), bytes, { flag: 'wx' });
      const file = await lstat(join(cache, 'installer.exe'), { bigint: true });
      probe.cacheFileId = sha256(JSON.stringify([file.dev, file.ino, file.birthtimeNs].map(String)));
      probe.cacheEntries = [{ name: 'installer.exe', size: bytes.length, sha256: sha256(bytes) }];
      const folder = join(base, 'installed');
      for (const [name, bytes] of Object.entries(contents)) {
        if (!name.startsWith('AI7/app/')) continue;
        const path = join(folder, name.slice('AI7/app/'.length));
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, name.endsWith('channel.json') ? installed : bytes);
      }
      await writeFile(join(folder, 'Uninstall AI7.exe'), 'synthetic uninstaller');
      probe.installed = true;
      probe.registrationSha256 = registration;
      return { exit: 0, registered: true, owned: true, registrationSha256: registration };
    }
    if (action === 'first-start') {
      for (const folder of ['TEMP', 'TMP', 'APPDATA', 'LOCALAPPDATA']) await mkdir(join(profile, folder));
      if (installer) {
        await mkdir(join(profile, 'LOCALAPPDATA/ai7'));
        await writeFile(join(profile, 'LOCALAPPDATA/ai7/startup-data-location.json'), JSON.stringify({ version: 1, dataRoot: data }));
      }
      if (id.endsWith('empty')) {
        await mkdir(join(data, 'store'));
        initializeStore(join(data, database));
      } else updateVersion(data);
      return window;
    }
    if (action === 'review-export') {
      await toyExport(base, data, 'Alpha Beta');
      return { ...window, initialPid: window.pid, selected: false, chooserExit: null, sampleSha256: sample.sha256,
        steps: ['imported', 'whole-book', 'local-only', 'prepared', 'confirmed', 'settled', 'located', 'exported'] };
    }
    if (action === 'move') {
      await mkdir(join(base, 'moved'));
      await rename(join(base, 'AI7'), join(base, 'moved/AI7'));
      return { moved: true };
    }
    if (action === 'reopen') {
      const moved = (await readdir(base)).includes('moved');
      if (faults.replaceStore) {
        const path = join(moved ? join(base, 'moved/AI7/data') : data, database);
        const db = new DatabaseSync(path);
        db.exec('DROP TABLE store_versions');
        db.close();
        initializeStore(path, 'c2d80f54-9d11-43bf-a921-c752a47e392f');
      }
      return { ...window, initialPid: window.pid, chooserExit: null, selected: false, moved };
    }
    if (action === 'uninstall') {
      const retained = join(base, 'installer-cache');
      await rename(cache, retained);
      probe.cacheVacated = !faults.oldCache;
      if (faults.extraCache) await writeFile(join(retained, 'foreign'), 'unowned');
      if (faults.replaceCache) {
        await rename(join(retained, 'installer.exe'), join(dirname(root), 'previous-toy'));
        await writeFile(join(retained, 'installer.exe'), 'synthetic installer');
      }
      if (!faults.retainProgram) await rename(join(base, 'installed'), join(dirname(root), 'removed-toy'));
      if (!faults.retainRegistration) { probe.installed = false; probe.registrationSha256 = null; }
      if (faults.damageData) await unlink(join(data, database));
      return { exit: 0, owned: true, remaining: 0 };
    }
    throw new Error('unexpected action');
  });
  const prepare = (change = {}) => runGuestStage('prepare', id, { ...input, ...change }, { root, native });
  const launch = (prepared: unknown, change = {}) =>
    runGuestStage('first-start', id, { ...input, prepared, fresh: start, ...change }, { root, native });
  // The next independent observation must be strictly later than the close,
  // even if both calls would otherwise land on the same clock tick.
  const next = async (stage: string, history: object, change = {}, oldPair?: { batchSha256: string; artifactId: number }) => {
    await afterObservation();
    const fresh = observe(stage + '-' + id, 0);
    const old = oldPair && { pair: oldPair, fresh: { ...fresh, batchSha256: oldPair.batchSha256, artifactId: oldPair.artifactId } };
    return runGuestStage(stage, id, { ...input, ...history, fresh, ...(old && { old }), ...change }, { root, native, sample });
  };
  const finishReview = async (history: object) => {
    await mkdir(join(base, 'input'));
    await writeFile(join(base, 'input/sample1.docx'), sampleBytes);
    const approval = { expected, sampleSha256: sample.sha256, batchDigest: sha256('synthetic batch') };
    const reviewed = await next('review-export', { ...history, approval });
    return { ...history, approval, reviewed };
  };
  return { base, root, id, native, probe, input, prepare, launch, window, next, finishReview, faults, data, profile };
}

describe('L4 original pair preflight', () => {
  it('links four isolated offline lifecycles to one unsigned batch and refuses an incomplete handoff', async () => {
    const fixture = await guestFixture();
    const { root, observed, archive, entries } = fixture;
    const policySha = 'c'.repeat(40);
    const batch = { repository, sha: identity.sourceCommit, version: identity.softwareVersion, tag: 'v0.8.0', identity,
      runId: '123', attempt: '2', workflowSha, policySha, jobIds: observed.jobs.map((item) => item.id), journeys: ADMITTED_JOURNEYS,
      artifacts: observed.artifacts.map(({ id, name, digest }) => ({ id, name, digest })),
      assets: Object.entries(entries).map(([name, bytes]) => ({ name, size: bytes.length, sha256: sha256(bytes) })) };
    const batchDigest = sha256(JSON.stringify(batch));
    const cells = [];
    for (const id of ['portable-empty', 'installer-empty', 'portable-0.7.9', 'installer-0.7.9'] as const) {
      const { base, data, input, native, next, probe } = await actionFixture(id);
      const seed = id.endsWith('0.7.9') ? await toySeed(base, data, id) : undefined;
      const methods = native.getMockImplementation()!;
      const oldIdentity = { ...identity, softwareVersion: '0.7.9', sourceCommit: 'd'.repeat(40), buildNumber: 494 };
      const originals = [setup, portable].map((name) => ({ name: name.replace('0.8.0', '0.7.9'), artifactId: 15, size: 10, sha256: sha256(name) }));
      const sourceHash = sha256('earlier attempt');
      const oldBatch = sha256(JSON.stringify([sourceHash, 15, expiresAt, '0.7.9', 2, oldIdentity.sourceCommit, 494,
        originals.map(({ name, size, sha256 }) => [name, size, sha256])]));
      const oldPair = { ...input.pair, sourceSha256: sourceHash, artifactId: 15, identity: oldIdentity, originals, batchSha256: oldBatch };
      const approval = { expected, sampleSha256: sample.sha256, batchDigest, ...(seed && { seed: {
        origin: 'original-app', version: '0.7.9', cellId: id, rootId: input.received.rootId, runId: input.lease.runId,
        sampleSha256: sample.sha256, sourceBatchSha256: oldBatch, comparison, files: seed.files, backupSha256: seed.backupSha256 } }) };
      const done = { owned: true, remaining: 0, closed: true, exit: 0, dataMatches: true, fallback: false, comparison };
      native.mockImplementation(async (action: string) => {
        if (action === 'interrupt') {
          updateVersion(seed!.interrupted);
          return { ...done, interrupted: true, phase: 'update-in-progress', backupSha256: seed!.backupSha256 };
        }
        if (action === 'restore') {
          await seed!.copy(join(base, 'restored'));
          return { owned: true, source: 'ordinary-backup', unopened: true, backupSha256: seed!.backupSha256 };
        }
        if (action === 'inspect-restored') {
          updateVersion(join(base, 'restored'));
          return { ...done, version: identity.softwareVersion };
        }
        if (action === 'rollback') {
          const installer = id.startsWith('installer');
          return { ...done, version: '0.7.9', sourceCommit: oldIdentity.sourceCommit, channel: installer ? 'windows-installer' : 'windows-portable',
            originalSha256: originals[installer ? 0 : 1]!.sha256 };
        }
        return methods(action);
      });
      const history: Record<string, unknown> = {};
      async function approveInput() {
        await mkdir(join(base, 'input'));
        await writeFile(join(base, 'input/sample1.docx'), sampleBytes);
        history['approval'] = approval;
      }
      if (seed) history['approval'] = approval;
      history['prepared'] = await next('prepare', history);
      if (seed) {
        await approveInput();
        await seed.stage();
        await expect(next('seed', history)).rejects.toThrow(/input/);
        history['seeded'] = await next('seed', history, {}, oldPair);
      }
      history['started'] = await next('first-start', history);
      history['reopened'] = await next('reopen', history);
      if (!seed) await approveInput();
      const reviewed = await next('review-export', history);
      history['reviewed'] = reviewed;
      expect(JSON.stringify(reviewed)).not.toMatch(/Alpha|Beta|Gamma|testbed|sample1/);
      const final = id.startsWith('installer') ? 'uninstall' : 'move';
      if (seed) {
        await expect(next(final, history)).rejects.toThrow(/input/);
        native.mockResolvedValueOnce(probe)
          .mockResolvedValueOnce({ ...done, interrupted: true, phase: 'update-in-progress', backupSha256: seed.backupSha256 });
        await expect(next('recover', history)).rejects.toThrow(/interruption/);
        history['recovered'] = await next('recover', history);
        history['rolledBack'] = await next('rollback', history, {}, oldPair);
      }
      const doc = join(base, 'outward/review.docx');
      for (const body of ['Alpha', 'Alpha Beta Gamma']) {
        await writeFile(doc, outward(body));
        await expect(next(final, history)).rejects.toThrow(/export/);
      }
      await writeFile(doc, outward('Alpha Beta'));
      const receipt = await next(final, history);
      expect(receipt).toMatchObject({ stage: final, batchDigest, completed: [], exportSha256: reviewed.exportSha256 });
      cells.push({ id, rootId: receipt.rootId, leaseId: receipt.leaseId, approvalSha256: sha256(JSON.stringify(approval)), receipt });
    }
    await writeFile(join(root, 'archive.zip'), archive);
    // host-results requires an independent observation strictly after every close.
    await afterObservation();
    const request = { ...hostRequest(fixture, 0), cells, batch, policySha };
    expect(run(root, ['host-results'], { ...request, cells: cells.slice(1) }, 1).reason).toBe('cells');
    expect(run(root, ['host-results'], { ...request, batch: { ...batch, attempt: '3' } }, 1).reason).toBe('batch');
    const results = run(root, ['host-results'], request);
    expect(results.results).toHaveLength(2);
    expect(JSON.stringify(results)).not.toMatch(/success|issuedAt|grants|Alpha|Beta|Gamma/);
  }, 60_000);

  it('requires a new purpose and matching exclusive guest before unpacking just the original portable tree', async () => {
    const { root, base, input, probe, prepare, native } = await actionFixture('portable-empty');
    expect(run(root, ['prepare', 'portable-0.7.9'], input, 2).reason).toBe('arguments');
    expect(run(root, ['prepare', 'portable-empty'], { ...input, lease: {} }, 1).reason).toBe('lease');
    for (const lease of [{ ...input.lease, exclusive: false }, { ...input.lease, sessionId: 0 },
      { ...input.lease, rootId: sha256('other') }, { ...input.lease, command: 'forbidden' }]) {
      await expect(prepare({ lease })).rejects.toThrow(/lease/);
    }
    await expect(prepare({ fresh: { ...input.fresh, purpose: 'receive' } })).rejects.toThrow(/binding/);
    await expect(prepare({ fresh: { ...input.fresh, observedAt: input.received.observedAt } })).rejects.toThrow(/freshness/);
    expect(native).not.toHaveBeenCalled();
    for (const change of [{ runnerPid: 401 }, { activeProcesses: [100] }, { redirected: true }, { sessionId: 4 }]) {
      native.mockResolvedValueOnce({ ...probe, ...change });
      await expect(prepare()).rejects.toThrow(/ownership/);
    }
    expect(await readdir(root)).toEqual(['originals']);
    const result = await prepare();
    expect(result).toMatchObject({ stage: 'prepare', status: 'checked', id: 'portable-empty', completed: [] });
    expect(await readFile(join(base, 'AI7/app/AI7.exe'), 'utf8')).toBe('synthetic entry');
    expect(await readdir(join(base, 'AI7/data'))).toEqual([]);
    await expect(prepare()).rejects.toThrow(/isolation/);
    expect(native.mock.calls.every(([action]) => action === 'probe')).toBe(true);
  });

  it('requires installer-specific cleanup coverage, a clean machine and a newly registered installation', async () => {
    const { input, native, prepare, probe, base } = await actionFixture('installer-empty');
    await expect(prepare({ lease: { ...input.lease, installation: undefined } })).rejects.toThrow(/lease/);
    native.mockResolvedValueOnce({ ...probe, installed: true });
    await expect(prepare()).rejects.toThrow(/installation/);
    expect(native.mock.calls.map(([action]) => action)).toEqual(['probe']);
    const prepared = await prepare();
    expect(prepared).toMatchObject({ stage: 'prepare', id: 'installer-empty', completed: [], treeSha256: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(await readdir(join(base, 'profile'))).toEqual([]);
    expect(await readdir(join(base, 'data'))).toEqual([]);
  });

  it('does not trust an installer exit code with no owned registration', async () => {
    const { native, prepare, probe } = await actionFixture('installer-empty');
    native.mockResolvedValueOnce(probe).mockResolvedValueOnce({ exit: 0, registered: false, owned: false });
    await expect(prepare()).rejects.toThrow(/installation/);
    expect(native.mock.calls.map(([action]) => action)).toEqual(['probe', 'install']);
  });

  it.each(['installer-empty', 'portable-empty'] as const)('binds %s to a clean prepared tree and a later interactive window', async (id) => {
    const { native, probe, base, input, prepare, launch, window } = await actionFixture(id);
    const ready = await prepare();
    await expect(launch({ ...ready, leaseId: sha256('other') })).rejects.toThrow(/binding/);
    await expect(launch(ready, { fresh: input.fresh })).rejects.toThrow(/binding/);
    await expect(launch(ready, { lease: { ...input.lease, runnerPid: 402 } })).rejects.toThrow(/binding/);
    const app = join(base, id === 'installer-empty' ? 'installed' : 'AI7/app');
    const extra = join(app, 'unplanned.dll');
    await writeFile(extra, 'added');
    await expect(launch(ready)).rejects.toThrow(/tree/);
    await unlink(extra);
    const marker = join(app, 'resources/app/dist/notices/THIRD_PARTY_NOTICES.md');
    await writeFile(marker, 'swapped');
    await expect(launch(ready)).rejects.toThrow(/tree/);
    await writeFile(marker, 'notices');
    expect(native.mock.calls.some(([action]) => action === 'first-start')).toBe(false);
    const clock = vi.spyOn(Date, 'now');
    try {
      const expired = Date.now() + 301_000;
      native.mockResolvedValueOnce(probe).mockImplementationOnce(async () => {
        clock.mockReturnValue(expired);
        return window;
      });
      await expect(launch(ready)).rejects.toThrow(/freshness/);
    } finally { clock.mockRestore(); }
    for (const [patch, reason] of [
      [{ exit: 0, owned: false }, /window/], [{ windowPid: 700 }, /window/], [{ sessionId: 7 }, /window/],
      [{ interactive: false }, /interaction/], [{ fallback: true }, /location/], [{ dataMatches: false }, /location/],
      [{ closed: false }, /close/], [{ unsaved: true }, /unsaved/], [{ exit: 1 }, /close/], [{ remaining: 1 }, /close/],
      [{}, /store/],
      [id === 'installer-empty' ? { initialPid: 600 } : { initialPid: 601 }, /restart/],
      [id === 'installer-empty' ? { selected: false } : { stored: true }, /location/],
    ] as const) {
      native.mockResolvedValueOnce(probe).mockResolvedValueOnce({ ...window, ...patch });
      await expect(launch(ready)).rejects.toThrow(reason);
    }
    const result = await launch(ready);
    expect(result).toMatchObject({ stage: 'first-start', id, interactive: true, closed: true,
      stateSha256: expect.stringMatching(/^[a-f0-9]{64}$/), completed: [], scope: 'rehearsal' });
    expect(JSON.stringify(result)).not.toMatch(/runnerPid|windowPid|sessionId|testbed|[\\/]/);
  });
  it.each(['installer-empty', 'portable-empty'] as const)('reopens only the same closed %s and verifies its final disposition', async (id) => {
    const { base, data, profile, input, native, prepare, launch, next, finishReview, probe, root } = await actionFixture(id);
    const prepared = await prepare();
    const started = await launch(prepared);
    const history = { prepared, started };
    const installer = id === 'installer-empty';
    const final = installer ? 'uninstall' : 'move';
    const wrong = installer ? 'move' : 'uninstall';
    expect(run(root, [wrong, id], {}, 2).reason).toBe('arguments');
    await expect(next('reopen', history, { lease: { ...input.lease, runId: '9030303a-a13e-4af0-9900-00404d71ed38' } })).rejects.toThrow(/binding/);
    for (const patch of [{ closed: false }, { completed: [id] }, { rootId: sha256('another') }, { id: 'wrong' }]) {
      await expect(next('reopen', { prepared, started: { ...started, ...patch } })).rejects.toThrow(/binding/);
    }
    await expect(next('reopen', history, { fresh: { ...input.fresh, purpose: 'reopen-' + id } })).rejects.toThrow(/freshness/);
    await expect(next('reopen', history, { fresh: input.fresh })).rejects.toThrow(/binding/);
    const local = join(profile, 'LOCALAPPDATA/ai7');
    const invalid = join(local, installer ? 'startup-data-location.json' : 'production');
    if (installer) await writeFile(invalid, JSON.stringify({ version: 1, dataRoot: base }));
    else await mkdir(invalid, { recursive: true });
    await expect(next('reopen', history)).rejects.toThrow(/location|state/);
    if (installer) await writeFile(invalid, JSON.stringify({ version: 1, dataRoot: data }));
    else await rm(local, { recursive: true });
    expect(native.mock.calls.some(([action]) => action === 'reopen')).toBe(false);
    const reopened = await next('reopen', history);
    expect(reopened).toMatchObject({ stage: 'reopen', closed: true, interactive: true, completed: [] });
    // The terminal stage must see this cell's own approved review and verified export.
    await expect(next(final, { ...history, reopened })).rejects.toThrow(/input/);
    const reports = await finishReview({ ...history, reopened });
    await expect(next(final, { ...reports, reopened: started })).rejects.toThrow(/binding/);
    await expect(next(final, { ...reports, reopened: { ...reopened, stateSha256: sha256('borrowed') } })).rejects.toThrow(/state/);
    await expect(next(final, reports, { path: 'forbidden' })).rejects.toThrow(/input/);
    const foreign = join(data, 'foreign');
    await link(join(data, database), foreign);
    await expect(next(final, reports)).rejects.toThrow(/store|state/);
    await unlink(foreign);
    await writeFile(foreign, 'unknown');
    await expect(next(final, reports)).rejects.toThrow(/state/);
    await unlink(foreign);
    if (installer) {
      const registered = probe.registrationSha256;
      native.mockResolvedValueOnce({ ...probe, cacheEntries: [{ ...probe.cacheEntries[0], sha256: sha256('swapped') }] });
      await expect(next(final, reports)).rejects.toThrow(/installer-cache/);
      native.mockResolvedValueOnce({ ...probe, cacheId: sha256('replacement directory') });
      await expect(next(final, reports)).rejects.toThrow(/tree/);
      probe.registrationSha256 = sha256('different shortcut');
      await expect(next(final, reports)).rejects.toThrow(/tree|installation/);
      probe.registrationSha256 = registered;
      const uninstaller = join(base, 'installed/Uninstall AI7.exe');
      await writeFile(uninstaller, 'swapped');
      await expect(next(final, reports)).rejects.toThrow(/tree/);
      await writeFile(uninstaller, 'synthetic uninstaller');
    } else {
      await mkdir(join(base, 'moved'));
      await expect(next(final, reports)).rejects.toThrow(/tree/);
      await rm(join(base, 'moved'), { recursive: true });
    }
    native.mockResolvedValueOnce({ ...probe, activeProcesses: [800] });
    await expect(next(final, reports)).rejects.toThrow(/ownership/);
    expect(native.mock.calls.some(([action]) => action === final)).toBe(false);
    if (!installer) {
      // A success reply without a physical move cannot advance to another launch.
      native.mockResolvedValueOnce(probe).mockResolvedValueOnce({ moved: true });
      await expect(next(final, reports)).rejects.toThrow(/tree/);
      expect(native.mock.calls.filter(([action]) => action === 'reopen')).toHaveLength(1);
    }
    const result = await next(final, reports);
    expect(result).toMatchObject({ stage: final, completed: [], ...(installer ? { retained: true } : { moved: true, closed: true }) });
    expect(JSON.stringify(result)).not.toMatch(/runnerPid|windowPid|sessionId|testbed|[\\/]|c2d80f54/);
    expect(native.mock.calls.filter(([action]) => action === 'reopen')).toHaveLength(installer ? 1 : 2);
    expect(await readdir(base)).not.toContain(installer ? 'installed' : 'AI7');
    await expect(next(final, reports)).rejects.toThrow(/tree|installation/);
  }, 30_000);

  it('blocks an unisolated installer cache before invoking setup', async () => {
    const { prepare, native, probe } = await actionFixture('installer-empty');
    native.mockResolvedValueOnce({ ...probe, cacheEntries: [{ name: 'installer.exe' }] });
    await expect(prepare()).rejects.toThrow(/installer-cache/);
    probe.cacheIsolated = false;
    await expect(prepare()).rejects.toThrow(/installer-cache/);
    expect(native.mock.calls.map(([action]) => action)).toEqual(['probe', 'probe']);
    probe.cacheIsolated = true;
    await expect(prepare()).resolves.toMatchObject({ stage: 'prepare', completed: [] });
  });

  it.each(['retainProgram', 'retainRegistration', 'damageData', 'extraCache', 'oldCache', 'replaceCache'] as const)('refuses a zero-exit uninstaller with %s', async (fault) => {
    const { prepare, launch, next, finishReview, faults } = await actionFixture('installer-empty');
    const prepared = await prepare();
    const started = await launch(prepared);
    const reopened = await next('reopen', { prepared, started });
    const reports = await finishReview({ prepared, started, reopened });
    faults[fault] = true;
    const reason = fault === 'damageData' ? /retention/ : fault.endsWith('Cache') ? /installer-cache/ : /uninstall/;
    await expect(next('uninstall', reports)).rejects.toThrow(reason);
  });

  it('detects a silently recreated store on opening the moved portable even at the same version', async () => {
    const { prepare, launch, next, finishReview, faults } = await actionFixture('portable-empty');
    const prepared = await prepare();
    const started = await launch(prepared);
    const reopened = await next('reopen', { prepared, started });
    const reports = await finishReview({ prepared, started, reopened });
    faults.replaceStore = true;
    await expect(next('move', reports)).rejects.toThrow(/continuity/);
  });

  it('checks fresh host observations on both sides of download without relaying jobs or paths', async () => {
    const fixture = await guestFixture();
    const { root, archive, pin } = fixture;
    const prior = run(root, ['host-source'], { ...hostRequest(fixture, 60), purpose: 'download' });
    expect(prior).toMatchObject({ stage: 'host-source', artifactId: 10, purpose: 'download' });
    const request = { ...hostRequest(fixture, 50), prior };
    expect(run(root, ['host-pair'], { ...request, observedAt: prior.observedAt }, 1).reason).toBe('freshness');
    const changed = structuredClone(request);
    changed.observed.jobs[0]!.id = 42;
    expect(run(root, ['host-pair'], changed, 1).reason).toBe('binding');
    await writeFile(join(root, 'archive.zip'), Buffer.from('wrong'));
    expect(run(root, ['host-pair'], request, 1).reason).toBe('archive-digest');
    await writeFile(join(root, 'archive.zip'), archive);
    const checked = run(root, ['host-pair'], request);
    expect(checked).toMatchObject({ stage: 'host-pair', originals: pin.originals, identity, batchSha256: prior.batchSha256 });
    expect(JSON.stringify(checked)).not.toMatch(/jobs|steps|sidecars|inputs|excluded/);
  });

  it('accepts only the two originals on receipt and rechecks them in the independently selected cell', async () => {
    const { root, entries, guest, pair, fresh, observe } = await transferFixture();
    const receipt = { pair, fresh, guest };
    const extra = join(root, 'originals', provenance);
    await writeFile(extra, entries[provenance]!);
    expect(run(root, ['receive'], receipt, 1).reason).toBe('staged');
    await unlink(extra);
    const path = join(root, 'originals', portable);
    await writeFile(path, 'replaced');
    expect(run(root, ['receive'], receipt, 1).reason).toBe('staged');
    await writeFile(path, entries[portable]!);
    const received = run(root, ['receive'], receipt);
    expect(received).toMatchObject({ stage: 'receive', batchSha256: pair.batchSha256 });
    const id = 'installer-empty';
    const inspection = await prepareCell({ id, dataRoot: join(root, id, 'data'), profileRoot: join(root, id, 'profile'),
      entry: join(root, id, 'installed/AI7.exe') });
    const request = { pair, guest, received, inspection, fresh: observe(id, 30) };
    expect(run(root, ['cell', id], { ...request, fresh }, 1).reason).toBe('binding');
    expect(run(root, ['cell', id], { ...request, received: { ...received, rootId: sha256('other') } }, 1).reason).toBe('binding');
    await writeFile(path, 'replaced');
    expect(run(root, ['cell', id], request, 1).reason).toBe('staged');
    await writeFile(path, entries[portable]!);
    expect(run(root, ['cell', id], request)).toMatchObject({ stage: 'cell', id, batchSha256: pair.batchSha256 });
  });

  it('refuses missing, stale, future and extended observations, unexpected options and replay across boundaries', async () => {
    const { root, guest, pair, fresh } = await transferFixture();
    const input = { pair, guest, fresh };
    const iso = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();
    expect(run(root, ['receive'], { ...input, pair: { ...pair, validUntil: iso(-1) } }, 1).reason).toBe('freshness');
    for (const patch of [{ observedAt: undefined }, { validUntil: iso(-1) }, { observedAt: iso(10) },
      { validUntil: iso(301) }, { observedAt: pair.observedAt }]) {
      expect(run(root, ['receive'], { ...input, fresh: { ...fresh, ...patch } }, 1).reason).toBe('freshness');
    }
    for (const args of [['cell', '../installer-empty'], ['host-pair', 'custom.zip'], ['receive', '--run'], ['publish']]) {
      expect(run(root, args, {}, 2).reason).toBe('arguments');
    }
    for (const change of [{ pair: { ...pair, identity: { ...identity, buildNumber: 502 } } },
      { fresh: { ...fresh, batchSha256: sha256('other') } }, { fresh: { ...fresh, purpose: 'installer-empty' } },
      { pair: { ...pair, command: 'forbidden' } }, { fresh: { ...fresh, archivePath: 'forbidden' } }]) {
      expect(run(root, ['receive'], { ...input, ...change }, 1).reason).toBe('binding');
    }
    expect(run(root, ['receive'], input)).toMatchObject({ batchSha256: pair.batchSha256 });
  });

  it('identifies every cell on its own root without awarding an installation, recovery or release result', async () => {
    const { root: first, guest, pair, observe, entries } = await transferFixture();
    for (const id of ['installer-empty', 'installer-0.7.9', 'portable-empty', 'portable-0.7.9']) {
      const root = await mkdtemp(join(dirname(first), 'ai7-l4-'));
      await mkdir(join(root, 'originals'));
      for (const name of [setup, portable]) await writeFile(join(root, 'originals', name), entries[name]!);
      const received = run(root, ['receive'], { pair, guest, fresh: observe('receive', 40) });
      const portableCell = id.startsWith('portable');
      const base = join(root, id);
      const data = portableCell ? 'AI7/data' : 'data';
      const inspection = await prepareCell({ id, dataRoot: join(base, data), profileRoot: join(base, 'profile'),
        entry: join(base, portableCell ? 'AI7/app/AI7.exe' : 'installed/AI7.exe') });
      const request = { pair, guest, received, inspection, fresh: observe(id, 30) };
      const bytes = backupBytes();
      const seed = { cellId: id, files: seedFiles, backupSha256: sha256(bytes) };
      if (id.endsWith('0.7.9')) {
        for (const path of [join(base, 'seed'), inspection.dataRoot, join(base, 'interruption', data)]) await copyTo(path, 'closed seed');
        await writeFile(join(base, 'ordinary.ai7db'), bytes);
        expect(run(root, ['cell', id], request, 1).reason).toBe('input');
        Object.assign(request, { seed });
      }
      const report = run(root, ['cell', id], request);
      expect(report).toMatchObject({ stage: 'cell', id, rootId: received.rootId, batchSha256: pair.batchSha256 });
      expect(Object.keys(report).sort()).toEqual(['batchSha256', 'completed', 'id', 'observedAt', 'rootId', 'scope', 'stage', 'status']);
    }
  });
  it('selects only the pinned attempt and the exact successful Windows jobs before download', () => {
    const { pin, observed } = source();
    const full = observed.jobs[2]!;
    const pack = observed.jobs.at(-1)!;
    const changedJob = (item: typeof full, patch: Partial<typeof full>) =>
      observed.jobs.map(row => row === item ? { ...row, ...patch } : row);
    for (const changed of [
      { ...observed, jobs: changedJob(full, { run_attempt: 1 }) },
      { ...observed, jobs: changedJob(full, { name: full.name.replace('Windows J-01', 'Windows J-12') }) },
      { ...observed, jobs: changedJob(pack, { id: 499 }) },
      { ...observed, jobs: changedJob(pack, { steps: pack.steps.slice(0, -1) }) },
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
    for (const name of ['AI7/app/../../escape', 'AI7/app/file:stream', 'AI7/app/NUL.txt', 'AI7/data/old', 'AI7/DATA/old',
      'AI7/extra.exe', 'AI7/resources/extra', 'AI7/app/AI7.exe/child',
      'AI7/app/resources/channel.json', 'AI7/app/resources/app/dist/build-identity.json']) {
      expect(pair({ ...contents, [name]: Buffer.from('{}') }).verify).toThrow(/portable/);
    }
    expect(pair({ ...contents, 'AI7/data/': Buffer.alloc(0) }).verify).not.toThrow();
  });

  it('rejects ZIP links and a local header that redirects an allowed central name', () => {
    const { entries, verify } = pair();
    const linked = zipSync({ ...entries, [setup]: [entries[setup]!, { os: 3, attrs: 0o120777 << 16 }] }, { mtime: fixedArchiveTime() });
    const redirected = zipSync(entries, { mtime: fixedArchiveTime() });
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
    await expect(check(zipSync(rest, { mtime: fixedArchiveTime() }))).rejects.toThrow(/backup/);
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
