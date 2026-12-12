import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBaselineSchema } from '../../src/service/baseline-schema.js';
import { ImportedSkillExecution } from '../../src/service/imported-skill-execution.js';
import { IMPORTED_SKILL_EXECUTION_SCHEMA_SQL, IMPORTED_SKILL_EXECUTION_TRIGGER_SQL, IMPORTED_SKILL_UPDATE_RULE_CONFIRMATION } from '../../src/service/imported-skill-schema.js';
import { ImportedSkillUpdates } from '../../src/service/imported-skill-updates.js';
import { acquireSkillFiles, ImportedSkills, type AcquiredSkillPackage, type SkillOrigin } from '../../src/service/imported-skills.js';
import { GitHubSkillInstaller, type GitHubSkillPreview, type KeptGitHubSkill } from '../../src/service/skill-github/install.js';
import { createGitHubSkillReader } from '../../src/service/skill-github/reader.js';
import { FakeGitHub, FIRST, sha, type RepositoryFiles } from '../support/fake-github.js';

const [SECOND, THIRD] = [sha('b'), sha('f')];
const ADDRESS = 'https://github.com/Synthetic/Skills/tree/main/One';
const LOCATOR = 'github.com/synthetic/skills/One';
const skill = (body = '先读 [体例](style.md)。', name = 'synthetic-check', version = '1'): string => `---\nname: ${name}\ndescription: Synthetic checking.\nversion: ${version}\n---\n\n${body}\n`;
const PACKAGE: RepositoryFiles = { 'One/SKILL.md': skill(), 'One/style.md': '体例一' };
const REVISED: RepositoryFiles = { ...PACKAGE, 'One/style.md': '体例二' };
/** The same files as a package held in memory, from whichever source a test names. */
const held = (source: string, files: RepositoryFiles = PACKAGE, origin?: SkillOrigin): AcquiredSkillPackage => acquireSkillFiles({
  source, ...(origin === undefined ? {} : { origin }), files: Object.entries(files).map(([path, text]) => ({ path: path.slice('One/'.length), bytes: Buffer.from(text) })),
});

const bookId = randomUUID();
let github: FakeGitHub;
let db: DatabaseSync;
let skills: ImportedSkills;
let updates: ImportedSkillUpdates;
let use: ImportedSkillExecution;
let installer: GitHubSkillInstaller;

beforeEach(() => {
  github = new FakeGitHub(PACKAGE);
  db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  createBaselineSchema(db);
  // The execution ledger is registered by its own slice (K2a); these tests hold before and after it.
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'imported_skill_execution_events'").get() === undefined) {
    for (const sql of [...Object.values(IMPORTED_SKILL_EXECUTION_SCHEMA_SQL), ...Object.values(IMPORTED_SKILL_EXECUTION_TRIGGER_SQL)]) db.exec(sql);
  }
  db.prepare("INSERT INTO books (book_id, stable_identity, title, created_at) VALUES (?, ?, '合成图书', 'now')").run(bookId, `book:${bookId}`);
  skills = new ImportedSkills(db);
  updates = new ImportedSkillUpdates(db, skills);
  use = new ImportedSkillExecution(db, skills, (taskId) => ({ taskId, bookId, requestedSkillIds: [], excludedSkillIds: [], tools: [] }));
  installer = new GitHubSkillInstaller(createGitHubSkillReader(github), skills, updates);
});
afterEach(() => db.close());

/** Skills, snapshots, revisions, states, selections, update events and opt-ins. */
const rows = (): number[] => ['imported_skills', 'imported_skill_snapshots', 'imported_skill_revisions', 'imported_skill_states', 'imported_skill_current_selections',
  'imported_skill_update_candidates', 'imported_skill_execution_events'].map((table) => Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n));
const NOTHING = [0, 0, 0, 0, 0, 0, 0];

async function preview(directory = 'One'): Promise<GitHubSkillPreview> {
  const catalog = await installer.discover(ADDRESS.replace(/One$/u, directory));
  if (catalog.status !== 'ok') throw Error(catalog.status);
  const result = await installer.preview(catalog, directory);
  if (result.status !== 'ok') throw Error(`${result.status} ${result.path}`);
  return result.preview;
}
async function install(directory?: string): Promise<KeptGitHubSkill> {
  const result = await installer.confirm(await preview(directory));
  if (result.status !== 'kept') throw Error(result.status);
  return result.kept;
}
/** The opt-in a caller makes over what keeping returned. */
function optIn({ skillId }: Pick<KeptGitHubSkill, 'skillId'>): string {
  const { revisionId, reviewDigest } = use.preview(skillId);
  return use.optIn({ skillId, revisionId, reviewDigest, mode: 'automatic', scope: { kind: 'books', bookIds: [bookId] }, acceptedOmissions: [] }).state;
}

describe('previewing and confirming a Skill from GitHub (#1772 K4b)', () => {
  it('writes nothing to preview, and keeps the exact commit and digest with an inert revision once confirmed', async () => {
    const shown = await preview();
    expect(shown).toMatchObject({ name: 'synthetic-check', verdict: 'compatible', installable: true, gaps: [], standing: { relation: 'new' }, source: { commit: FIRST, directory: 'One' } });
    expect(rows()).toEqual(NOTHING);
    const { skillId, revisionId } = await install();
    const revision = skills.revision(revisionId!);
    expect(revision).toMatchObject({ state: 'pending-validation', enabledBooks: [], sourcePath: LOCATOR, snapshotSha256: shown.source.digest });
    expect(skills.snapshot(revision.snapshotId).origin).toEqual({ kind: 'github', ...shown.source, gaps: [] });
    expect(use.preview(skillId).status.state).toBe('never');
    expect(rows()).toEqual([1, 1, 1, 0, 1, 0, 0]);
  });

  it('adds nothing for the same bytes at a later commit, keeps the commit first recorded and restores no permission', async () => {
    const first = await install();
    optIn(first);
    use.withdraw(first.skillId);
    const before = rows();
    github.push(PACKAGE, SECOND);
    expect(await preview()).toMatchObject({ source: { commit: SECOND }, standing: { relation: 'unchanged', revisionId: first.revisionId, recorded: { origin: { commit: FIRST } } } });
    expect(await install()).toMatchObject({ skillId: first.skillId, revisionId: first.revisionId, candidate: null });
    expect(rows()).toEqual(before);
    expect(use.preview(first.skillId).status.state).toBe('withdrawn');
  });

  it('returns a fresh preview and writes nothing when the pin or the bytes moved since it was shown', async () => {
    const shown = await preview();
    github.push(PACKAGE, SECOND);
    expect(await installer.confirm(shown)).toMatchObject({ status: 'changed', preview: { source: { commit: SECOND, digest: shown.source.digest } } });
    github.push(REVISED, THIRD);
    const changed = await installer.confirm(shown);
    if (changed.status !== 'changed') throw Error(changed.status);
    expect(changed.preview.source.digest).not.toBe(shown.source.digest);
    expect(rows()).toEqual(NOTHING);
    expect((await installer.confirm(changed.preview)).status).toBe('kept');
  });

  it('returns a fresh preview when the library moved since it was shown', async () => {
    const shown = await preview();
    await install();
    const before = rows();
    expect(await installer.confirm(shown)).toMatchObject({ status: 'changed', preview: { standing: { relation: 'unchanged' } } });
    expect(rows()).toEqual(before);
  });

  it('offers new bytes of a known source as an update candidate, though the manifest still claims the same version', async () => {
    const first = await install();
    github.push(REVISED, SECOND);
    expect((await preview()).standing).toMatchObject({ relation: 'update', skillId: first.skillId, recorded: null });
    const { skillId, revisionId, candidate } = await install();
    expect({ skillId, revisionId, candidate }).toMatchObject({ skillId: first.skillId, revisionId: null, candidate: { status: 'open', disposition: 'clean', incoming: { sourcePath: LOCATOR } } });
    expect(skills.snapshot(candidate!.incoming.snapshotId).origin).toMatchObject({ commit: SECOND });
    expect(skills.currentRevisionId(skillId)).toBe(first.revisionId);
  });

  it('keeps directories that differ only in case as different Skills', async () => {
    const first = await install();
    github.push({ 'one/SKILL.md': skill('另一个。') }, SECOND);
    const other = await install('one');
    expect(other.standing.relation).toBe('new');
    expect(other.skillId).not.toBe(first.skillId);
  });

  it('returns a version left behind as history, without making it current again', async () => {
    const first = await install();
    optIn(first);
    const pinned = use.pin('task', first.skillId);
    if (!pinned.ok) throw Error(pinned.code);
    const old = use.preview(first.skillId);
    github.push(REVISED, SECOND);
    const candidate = (await install()).candidate!;
    const adopted = updates.adopt(candidate.candidateId, { reviewDigest: candidate.reviewDigest, acceptItems: [], upstreamPaths: [] });
    github.push(PACKAGE, THIRD);
    expect(await install()).toMatchObject({ revisionId: first.revisionId, candidate: null, standing: { relation: 'earlier' } });
    expect(skills.currentRevisionId(first.skillId)).toBe(adopted.adoptedRevisionId);
    expect(use.loadReference(pinned.pin, 'style.md').ok).toBe(true);
    expect(use.pin('later', first.skillId).ok).toBe(false);
    updates.rollback(first.skillId, first.revisionId!);
    expect(() => use.optIn({ ...old, mode: 'automatic', scope: { kind: 'all-books' }, acceptedOmissions: [] })).toThrow();
    expect(use.pin('later', first.skillId).ok).toBe(false);
    use.withdraw(first.skillId);
    expect(use.loadInstructions(pinned.pin).ok).toBe(false);
  });

  it('names the Skill of another source that holds the same bytes, and takes over neither its record nor its permission', async () => {
    const local = skills.keep(held('synthetic-local'));
    const before = rows();
    const shown = await preview();
    expect(shown.standing).toEqual({ relation: 'other-source', skillId: local.skillId, revisionId: local.revisionId, selectionSequence: 1, recorded: { sourcePath: 'synthetic-local', origin: null } });
    expect(await installer.confirm(shown)).toMatchObject({ status: 'kept', kept: { skillId: local.skillId, standing: { relation: 'other-source' }, candidate: null } });
    expect(rows()).toEqual(before);
    expect(skills.revision(local.revisionId).sourcePath).toBe('synthetic-local');
    expect(use.preview(local.skillId).status.state).toBe('never');
  });

  it('keeps and opts in as one transaction, and takes both back when the opt-in fails', async () => {
    const shown = await preview();
    await expect(installer.confirm(shown, { within: (kept) => { optIn(kept); throw Error('synthetic failure'); } })).rejects.toThrow('synthetic failure');
    expect(rows()).toEqual(NOTHING);
    expect(await installer.confirm(shown, { within: optIn })).toMatchObject({ status: 'kept', within: 'active' });
    expect(rows()).toEqual([1, 1, 1, 0, 1, 0, 1]);
  });

  it('writes nothing when confirmation is cancelled or the source cannot be read again', async () => {
    const shown = await preview();
    const controller = new AbortController();
    github.answer = (path) => { if (path.endsWith('style.md')) controller.abort(); return undefined; };
    expect(await installer.confirm(shown, { signal: controller.signal })).toEqual({ status: 'cancelled' });
    github.answer = () => new Response(null, { status: 429 });
    expect(await installer.confirm(shown)).toEqual({ status: 'rate-limited' });
    expect(rows()).toEqual(NOTHING);
  });
});

describe('a package that is not complete (#1772 K4b)', () => {
  it('is not installable when its own SKILL.md relies on something missing or left behind', async () => {
    github.push({ 'One/SKILL.md': skill('先读 [体例](style.md)，再用 [词表](terms.json)。'), 'One/style.md': 'x' }, SECOND);
    expect(await preview()).toMatchObject({ verdict: 'needs-adaptation', installable: false, gaps: [{ path: 'terms.json', reason: 'missing', core: true }] });
    github.push({ 'One/SKILL.md': skill('运行 scripts/run.py 核对。'), 'One/scripts/run.py': 'print(1)' }, THIRD);
    const script = await preview();
    expect(script).toMatchObject({ compatibility: { verdict: 'missing-core' }, verdict: 'missing-core', installable: false });
    expect((await installer.confirm(script)).status).toBe('not-installable');
    expect(rows()).toEqual(NOTHING);
    // A historical archive can still be read. Its absent script cannot disappear from the execution check.
    const archived = skills.keep(held(LOCATOR, { 'One/SKILL.md': skill('运行 scripts/run.py 核对。') },
      { kind: 'github', ...script.source, gaps: script.gaps }));
    expect(use.preview(archived.skillId).compatibility).toEqual(script.compatibility);
    expect(() => optIn(archived)).toThrow(/不能启用/u);
    expect(use.pin('task', archived.skillId).ok).toBe(false);
  });

  it('is shown as partial when only a reference lacks something, and stays recorded so', async () => {
    const line = 'more.md：style.md 用到了它，没有一并取得。';
    github.push({ ...PACKAGE, 'One/style.md': '细则见 [续](more.md)。', 'One/more.md': 'x' }, SECOND);
    const shown = await preview();
    expect(shown).toMatchObject({ compatibility: { verdict: 'partial' }, verdict: 'partial', installable: true });
    const { skillId, revisionId } = await install();
    const review = use.preview(skillId);
    expect(review.compatibility).toEqual(shown.compatibility);
    const grant = (acceptedOmissions: string[]) => use.optIn({ ...review, mode: 'automatic', scope: { kind: 'all-books' }, acceptedOmissions });
    expect(() => grant([])).toThrow();
    expect(() => grant(['wrong'])).toThrow();
    expect(use.pin('task', skillId).ok).toBe(false);
    grant([line]);
    expect(() => grant([])).toThrow(/逐项确认/u);
    const result = use.pin('task', skillId);
    if (!result.ok) throw Error(result.code);
    expect(use.loadInstructions(result.pin)).toMatchObject({ ok: true, omissions: [line] });
    expect(use.loadReference(result.pin, 'more.md').ok).toBe(false);
    github.push({ ...PACKAGE, 'One/style.md': '细则见 [续](more.md)。', 'One/more.md': 'x' }, THIRD);
    expect((await preview()).compatibility.digest).not.toBe(review.compatibility.digest);
    expect(skills.revision(revisionId!).conversion.reviewRequired).toEqual([line]);
    expect(skills.validate(revisionId!)).toMatchObject({ state: 'restricted', reasons: [line] });
  });
});

describe('the source as the identity of a Skill (#1772 K4b)', () => {
  it('leaves a renamed Skill and a local copy to the editor, whatever the update rule would take', async () => {
    const { skillId } = await install();
    updates.createRule(skillId, IMPORTED_SKILL_UPDATE_RULE_CONFIRMATION);
    const renamed = { ...PACKAGE, 'One/SKILL.md': skill(undefined, 'renamed') };
    github.push(renamed, SECOND);
    expect((await install()).candidate).toMatchObject({ status: 'open', disposition: 'authority-change', acceptItems: ['名称改变：synthetic-check → renamed'] });
    const local = held('synthetic-local', { ...PACKAGE, 'One/SKILL.md': skill(undefined, undefined, '2') });
    expect(updates.keep(skillId, local, randomUUID()).candidate).toMatchObject({ status: 'open', acceptItems: [`来源改变：${LOCATOR} → synthetic-local`] });
    github.push(REVISED, THIRD);
    expect((await install()).candidate).toMatchObject({ status: 'adopted', adoptedBy: 'rule' });
  });

  it('does not take a fork that declares the same name for an update', async () => {
    const { skillId } = await install();
    const source = 'github.com/fork/skills/One';
    const origin: SkillOrigin = { kind: 'github', repository: 'fork/skills', directory: 'One', commit: SECOND, digest: held(source, REVISED).contentSha256, gaps: [] };
    expect(() => updates.verify(skillId, held(source, REVISED, origin))).toThrow(/不是同一个 Skill/u);
    expect(skills.standing(held(source, REVISED, origin)).relation).toBe('new');
  });

  it('refuses an origin that is not the origin of these bytes', () => {
    const origin: SkillOrigin = { kind: 'github', repository: 'synthetic/skills', directory: 'One', commit: FIRST, digest: held(LOCATOR).contentSha256, gaps: [] };
    expect(held(LOCATOR, PACKAGE, origin).origin).toEqual(origin);
    expect(() => held(LOCATOR, REVISED, origin)).toThrow(/对不上/u);
    expect(() => held('github.com/synthetic/skills/one', PACKAGE, origin)).toThrow(/对不上/u);
  });
});
