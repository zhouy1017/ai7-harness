import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { composeSkillText } from '../../src/renderer/skill-drafts.js';
import { createBaselineSchema } from '../../src/service/baseline-schema.js';
import { ImportedSkillExecution } from '../../src/service/imported-skill-execution.js';
import { acquireSkillFiles, ImportedSkillError } from '../../src/service/imported-skills.js';
import { IMPORTED_SKILL_UPDATE_RULE_CONFIRMATION } from '../../src/service/imported-skill-schema.js';
import { skillIdentity } from '../../src/service/imported-skill-updates.js';
import { SkillAuthoring, type SkillDraftKey } from '../../src/service/skill-authoring.js';

const entries = (body = 'Check style.') => [
  { path: 'SKILL.md', text: '---\nname: synthetic-check\ndescription: Synthetic check.\n---\nRead [style](style.md).' },
  { path: 'style.md', text: body },
];
function external(body?: string) {
  const source = 'github.com/synthetic/example';
  const files = entries(body).map(({ path, text }) => ({ path, bytes: Buffer.from(text) }));
  return acquireSkillFiles({ source, files, origin: { kind: 'github', repository: 'synthetic/example', directory: '',
    commit: (body ? 'b' : 'a').repeat(40), digest: acquireSkillFiles({ source, files }).contentSha256, gaps: [] } });
}
const grant = { mode: 'automatic', scope: { kind: 'all-books' }, acceptedOmissions: [] } as const;
let folder: string;
let db: DatabaseSync;
let author: SkillAuthoring;
let use: ImportedSkillExecution;
/** Whether the experiences behind a learned draft still hold. */
let holds: boolean;
function open() {
  db = new DatabaseSync(join(folder, 'synthetic.db'));
  author = new SkillAuthoring(db, () => { if (!holds) throw new ImportedSkillError('SKILL_DRAFT_STALE', 'synthetic'); });
  use = new ImportedSkillExecution(db, author.skills, taskId => ({ taskId, bookId: 'synthetic', tools: [], requestedSkillIds: [], excludedSkillIds: [] }));
}
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'skill-draft-'));
  holds = true;
  open();
  db.exec('BEGIN');
  createBaselineSchema(db);
  db.exec('COMMIT');
});
afterEach(() => { db.close(); rmSync(folder, { recursive: true }); });
const save = (draft: SkillDraftKey) => author.confirm(draft, author.preview(draft, grant).reviewDigest, grant);

it('restores immutable translated drafts across reopen and binds confirmation to content and permissions', () => {
  const memories = [{ memoryId: randomUUID(), version: 3 }];
  const first = author.start({ entries: entries(), memories });
  const review = author.preview(first, grant);
  const second = author.revise(first, 'translate', entries('核对体例。'));
  expect(() => author.confirm(first, review.reviewDigest, grant)).toThrow();
  expect(author.skills.inspect(null, null).skills).toEqual([]);
  expect(use.pin('task', first.draftId)).toMatchObject({ ok: false });
  db.close();
  open();
  expect(author.pending()).toEqual([second]);
  expect(author.compare(second, 1)).toContainEqual(expect.objectContaining({ path: 'style.md', change: 'upstream' }));
  const restored = author.restore(second, 1);
  expect(restored).toMatchObject({ version: 3, digest: first.digest, memories });
  expect(author.inspect(second)).toEqual(second);
  expect(() => author.confirm(restored, author.preview(restored).reviewDigest, grant)).toThrow();
  const invalid = { ...grant, scope: { kind: 'books', bookIds: [] } } as const;
  expect(() => author.confirm(restored, author.preview(restored, invalid).reviewDigest, invalid)).toThrow();
  expect(author.skills.inspect(null, null).skills).toEqual([]);
  const { revision, status } = save(restored);
  expect(status.state).toBe('active');
  expect(author.exportEntries(revision.revisionId)).toEqual(entries());
  expect(author.pending()).toEqual([]);
  expect(() => save(restored)).toThrow();
});

it('never saves a learned draft whose experiences no longer hold or cannot be checked, whatever the editor changed since', () => {
  const memories = [{ memoryId: randomUUID(), version: 2 }, { memoryId: randomUUID(), version: 1 }];
  const { revision } = save(author.start({ entries: entries() }));
  const recorded = () => ['imported_skills', 'imported_skill_revisions', 'imported_skill_current_selections', 'imported_skill_execution_events', 'imported_skill_drafts']
    .map(table => Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n));
  const first = author.start({ source: { kind: 'edit', revisionId: revision.revisionId }, entries: entries('Learned'), memories });
  const head = author.restore(author.revise(author.revise(first, 'translate', entries('经验')), 'revise', entries('Edited')), 1);
  expect(head).toMatchObject({ version: 4, memories, source: first.source });
  const { reviewDigest } = author.preview(head, grant);
  const before = recorded();
  const unchecked = new SkillAuthoring(db);
  expect(unchecked.memoriesHold(head)).toBe(false);
  expect(() => unchecked.confirm(head, reviewDigest, grant)).toThrow(expect.objectContaining({ code: 'SKILL_DRAFT_STALE' }));
  holds = false;
  for (const chosen of [null, grant]) expect(() => author.preview(head, chosen)).toThrow(expect.objectContaining({ code: 'SKILL_DRAFT_STALE' }));
  expect(() => author.confirm(head, reviewDigest, grant)).toThrow(expect.objectContaining({ code: 'SKILL_DRAFT_STALE' }));
  expect(recorded()).toEqual(before);
  expect(author.skills.currentRevisionId(revision.skillId)).toBe(revision.revisionId);
  expect(use.pin('task', revision.skillId)).toMatchObject({ ok: true });
  expect(author.discard(head)).toMatchObject({ state: 'discarded', memories });
  holds = true;
  const kept = save(author.start({ entries: entries('Kept'), memories }));
  expect(author.provenance(kept.revision.revisionId).draft).toMatchObject({ state: 'pending', memories });
  expect(kept.draft.memories).toEqual(memories);
});

it('separates identical local bytes, leaves enabled revisions untouched on cancel and refuses stale selections and grants', () => {
  const base = author.skills.keep(external());
  const copy = author.start({ source: { kind: 'copy', revisionId: base.revisionId } });
  const { revision } = save(copy);
  expect(revision.snapshotSha256).toBe(base.snapshotSha256);
  expect(revision.skillId).not.toBe(base.skillId);
  expect(author.skills.keep(external()).revisionId).toBe(base.revisionId);
  expect(use.pin('task', base.skillId)).toMatchObject({ ok: false });
  const source = { kind: 'edit', revisionId: revision.revisionId } as const;
  const cancelled = author.start({ source, entries: entries('Cancelled') });
  author.discard(cancelled);
  expect(() => save(cancelled)).toThrow();
  expect(use.pin('task', revision.skillId)).toMatchObject({ ok: true });
  const edit = author.start({ source, entries: entries('Edited') });
  const stale = author.preview(edit, grant);
  use.withdraw(revision.skillId);
  expect(() => author.confirm(edit, stale.reviewDigest, grant)).toThrow();
  const other = author.start({ source });
  const changed = save(edit);
  expect(changed.revision.ordinal).toBe(2);
  expect(() => save(other)).toThrow();
  author.updates.rollback(revision.skillId, revision.revisionId);
  expect(() => save(other)).toThrow();
  expect(use.pin('task', revision.skillId)).toMatchObject({ ok: false });
});

it('compares all three versions and adopts only an explicitly resolved conflict', () => {
  const base = author.skills.keep(external());
  const draft = author.start({ source: { kind: 'edit', revisionId: base.revisionId }, entries: entries('Local') });
  const { revision } = save(draft);
  expect(revision.snapshotId).toBe(base.snapshotId);
  const { candidate } = author.updates.keep(base.skillId, external('New upstream'), randomUUID());
  const id = candidate!.candidateId;
  const review = author.compareUpdate(id);
  expect(review.original.origin?.commit).toBe('a'.repeat(40));
  expect(review.local.workingSha256).toBe(draft.digest);
  expect(review.upstream.origin?.commit).toBe('b'.repeat(40));
  expect(review.candidate.conflicts).toEqual(['style.md']);
  expect(() => author.resolveUpdate(id, review.reviewDigest, candidate!.acceptItems, [])).toThrow();
  const adopted = author.resolveUpdate(id, review.reviewDigest, candidate!.acceptItems, [{ path: 'style.md', choice: 'local' }]);
  const current = author.skills.revision(adopted.adoptedRevisionId!);
  expect(current.workingSha256).toBe(draft.digest);
  expect(current.snapshotSha256).toBe(review.upstream.contentSha256);
  expect(use.pin('task', base.skillId)).toMatchObject({ ok: false });
});

it('retires across restart, withdraws pinned use, blocks regrant, rollback, update and reimport, and retains audit', () => {
  const base = author.skills.keep(external());
  const { skillId } = base;
  const { revision } = save(author.start({ source: { kind: 'edit', revisionId: base.revisionId } }));
  const pin = use.pin('task', skillId);
  if (!pin.ok) throw new Error(pin.code);
  const pending = author.start({ source: { kind: 'edit', revisionId: revision.revisionId } });
  const stale = author.previewRetirement(skillId);
  const revised = author.revise(pending, 'revise', entries('Unconfirmed'));
  expect(() => author.retire(skillId, stale.reviewDigest)).toThrow();
  const shown = author.previewRetirement(skillId);
  db.exec("CREATE TEMP TRIGGER interrupted BEFORE INSERT ON imported_skill_retirements BEGIN SELECT RAISE(ABORT, 'interrupted'); END");
  expect(() => author.retire(skillId, shown.reviewDigest)).toThrow('interrupted');
  expect(author.pending()).toEqual([revised]);
  expect(use.pin('task', skillId)).toMatchObject({ ok: true });
  db.exec('DROP TRIGGER interrupted');
  author.retire(skillId, shown.reviewDigest);
  db.close();
  open();
  expect(use.loadInstructions(pin.pin)).toMatchObject({ ok: false });
  expect(use.pin('task', skillId)).toMatchObject({ ok: false });
  expect(author.skills.inspect(null, null).skills).toEqual([]);
  expect(author.skills.history(skillId)).toHaveLength(2);
  expect(author.skills.revision(base.revisionId)).toEqual(base);
  expect(author.pending()).toEqual([]);
  expect(author.provenance(revision.revisionId)).toMatchObject({ retirement: { skillId }, draft: { change: 'edit' } });
  expect(() => save(revised)).toThrow();
  expect(() => author.exportEntries(base.revisionId)).toThrow();
  expect(() => author.updates.rollback(skillId, base.revisionId)).toThrow();
  expect(() => author.updates.keep(skillId, external('new'), randomUUID())).toThrow();
  expect(() => author.skills.keep(external())).toThrow();
  expect(() => use.preview(skillId)).toThrow(expect.objectContaining({ code: 'SKILL_RETIRED' }));
  expect(() => use.optIn({ ...shown.current, ...grant })).toThrow(expect.objectContaining({ code: 'SKILL_RETIRED' }));
});

it.each(['../escape.md', 'C:/x.txt', 'NUL.txt', 'run.js', 'run.key.txt', 'STYLE.md'])('refuses unsafe or duplicate member %s', path => {
  expect(() => author.start({ entries: [...entries(), { path, text: 'Synthetic' }] })).toThrow();
  expect(author.pending()).toEqual([]);
});

it('rejects missing core resources at confirmation and unsafe text at admission', () => {
  const draft = author.start({ entries: [entries()[0]!] });
  expect(author.preview(draft).compatibility.verdict).not.toBe('compatible');
  expect(() => save(draft)).toThrow();
  expect(() => author.start({ entries: entries('\0') })).toThrow();
  expect(() => author.start({ entries: entries('a'.repeat(100000)) })).toThrow();
});

/** How every version of a Skill was made, newest first, and the one it is on. */
const made = (skillId: string) => author.skills.history(skillId).map(({ ordinal, origin, current }) => `${ordinal} ${origin}${current ? ' current' : ''}`);
const revisionRows = () => db.prepare('SELECT * FROM imported_skill_revisions ORDER BY revision_id').all();

it('says each version was made by a draft, an import, an adoption or a rule, whatever its files claim and wherever the Skill came from', () => {
  // A package that names the fields of a draft in its own text is still an import.
  const claim = acquireSkillFiles({ source: 'synthetic-claim', files: [{ path: 'SKILL.md',
    bytes: Buffer.from(`---\nname: claim\ndescription: Synthetic.\ndraftId: ${randomUUID()}\ndraftVersion: 1\nreviewDigest: ${'a'.repeat(64)}\n---\nText.`) }] });
  expect(made(author.skills.keep(claim).skillId)).toEqual(['1 import current']);

  const base = author.skills.keep(external());
  const { skillId } = base;
  const { revision: edited } = save(author.start({ source: { kind: 'edit', revisionId: base.revisionId }, entries: entries('Local') }));
  expect(made(skillId)).toEqual(['2 draft current', '1 import']);
  expect(author.skills.snapshot(edited.snapshotId).origin).toMatchObject({ kind: 'github', repository: 'synthetic/example' });
  const { candidate } = author.updates.keep(skillId, external('New upstream'), randomUUID());
  author.resolveUpdate(candidate!.candidateId, author.compareUpdate(candidate!.candidateId).reviewDigest, candidate!.acceptItems, [{ path: 'style.md', choice: 'upstream' }]);
  expect(made(skillId)).toEqual(['3 adopt current', '2 draft', '1 import']);
  const plain = (body: string) => acquireSkillFiles({ source: 'synthetic-ruled', files: entries(body).map(({ path, text }) => ({ path, bytes: Buffer.from(text) })) });
  const ruled = author.skills.keep(plain('Ruled one')).skillId;
  author.updates.createRule(ruled, IMPORTED_SKILL_UPDATE_RULE_CONFIRMATION);
  author.updates.keep(ruled, plain('Ruled two'), randomUUID());
  expect(made(ruled)).toEqual(['2 rule current', '1 import']);

  const copied = save(author.start({ source: { kind: 'copy', revisionId: base.revisionId } })).revision;
  const created = save(author.start({ entries: entries('New') })).revision;
  const learned = save(author.start({ entries: entries('Learned'), memories: [{ memoryId: randomUUID(), version: 2 }] })).revision;
  for (const revision of [copied, created, learned]) expect(made(revision.skillId)).toEqual(['1 draft current']);

  // Returning to a version says nothing new about how any of them was made, and rewrites none.
  const kept = revisionRows();
  author.updates.rollback(skillId, edited.revisionId);
  expect(made(skillId)).toEqual(['3 adopt', '2 draft current', '1 import']);
  author.updates.rollback(skillId, base.revisionId);
  db.close();
  open();
  expect(made(skillId)).toEqual(['3 adopt', '2 draft', '1 import current']);
  const history = author.skills.history(skillId);
  expect(history.map(({ selectedReason }) => selectedReason)).toEqual([null, null, 'rollback']);
  expect(Object.keys(history[1]!).sort()).toEqual(['createdAt', 'current', 'ordinal', 'origin', 'previousRevisionId', 'revisionId', 'selectedReason', 'sourceRevision', 'state', 'stateLabel']);
  expect(revisionRows()).toEqual(kept);
});

it('reads the escapes of a quoted name when a draft is saved, and leaves a kept package, its identity and its updates as they were', () => {
  const typed = `作者的 'style' "体例" \\ 核对`;
  const text = (body: string) => composeSkillText({ name: typed, description: 'Synthetic check.', body });
  const pkg = (body: string) => acquireSkillFiles({ source: 'synthetic-quoted', files: [{ path: 'SKILL.md', bytes: Buffer.from(text(body)) }] });
  const base = author.skills.keep(pkg('One.'));
  const identity = skillIdentity(base.files, base.snapshotSha256);
  const kept = revisionRows();
  const draft = author.start({ source: { kind: 'edit', revisionId: base.revisionId }, entries: [{ path: 'SKILL.md', text: text('One, edited.') }] });
  expect(author.preview(draft, grant).compatibility.name).toBe(typed);
  const { revision } = save(draft);
  expect(revision.name).toBe(typed);
  expect(author.exportEntries(revision.revisionId)).toEqual([{ path: 'SKILL.md', text: text('One, edited.') }]);
  expect(revisionRows().filter(({ revision_id }) => revision_id === base.revisionId)).toEqual(kept);
  expect(author.skills.revision(base.revisionId)).toEqual({ ...base, previewDigest: expect.any(String) });
  expect(skillIdentity(revision.files, revision.snapshotSha256)).toBe(identity);
  const { candidate } = author.updates.keep(base.skillId, pkg('Two.'), randomUUID());
  expect(candidate!.authorityChanges).toEqual([]);
  expect(candidate!.conflicts).toEqual(['SKILL.md']);
});
