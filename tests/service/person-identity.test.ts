import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { personRuleReaches, type BookPersonAnswer, type BookPersonChange, type BookPersonRole, type BookSignature } from '../../src/shared/protocol/person-identity.js';
import { baselineSchemaObjects } from '../../src/service/baseline-schema.js';
import { readBookPerson } from '../../src/service/people/book-person.js';
import { EditorialStore, StoreError } from '../../src/service/store.js';
import { configureDatabase } from '../../src/service/store-schema.js';
import { asEarlierRevision } from '../support/earlier-revision.js';
import { pinEditorialWorkspaceProfileRevision2 } from '../support/sample1-baseline.js';
import { writeSyntheticDocx } from '../support/synthetic-docx.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';

// 跨书身份 (Issue #1934; ADR 0116) over the real store. Every title, name and paragraph is authored here.

let roots: ServiceTestRoots, store: EditorialStore;
beforeEach(async () => {
  roots = await createSeededServiceTestRoots('ai7-person-identity-');
  store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
});
afterEach(async () => { vi.useRealTimers(); store.close(); await roots.dispose(); });

const code = (operation: () => unknown): string => {
  try { operation(); } catch (error) { if (error instanceof StoreError) return error.code; throw error; }
  return 'no-error';
};
async function reopen(): Promise<void> { store.close(); store = await EditorialStore.open(roots.dataRoot, roots.codeRoot); }
function database<Value>(work: (db: DatabaseSync) => Value): Value {
  const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'));
  try { configureDatabase(db); return work(db); } finally { db.close(); }
}

/** A Book with no manuscript, its 作者 and 责编 as given. */
function book(title: string, authors: string[] = [], editors: string[] = []): string {
  const creation = store.prepareBookCreation(title, null);
  const { bookId } = store.commitBookCreation({ ...creation.proposed, reviewDigest: creation.reviewDigest }).overview.book;
  people(bookId, authors, editors);
  return bookId;
}
function people(bookId: string, authors: string[], editors: string[] = []): void {
  store.updateBookPeople({ bookId, expectedVersion: store.getBookOverview(bookId).people.version, authors, editors, related: [] });
}
/** A Book with two authored chapters. */
async function chapteredBook(title: string): Promise<string> {
  const path = join(roots.inputRoot, `${randomUUID()}.docx`);
  await writeSyntheticDocx(path, { paragraphs: [{ text: '第一章', style: 'Heading1' }, { text: `${title}的第一段。` }, { text: '第二章', style: 'Heading1' }, { text: `${title}的第二段。` }] });
  const staged = await store.stageSelectedManuscript(randomUUID(), path);
  const review = store.prepareNewBookReview(staged.draftId, staged.draftVersion, { kind: 'new-book', choiceId: 'new-book', confirmedTitle: title }, false);
  const commitId = randomUUID();
  const commit = await store.commitNewBookImport({ draftId: staged.draftId, expectedDraftVersion: review.draftVersion, reviewDigest: review.reviewDigest!, commitId });
  await store.acknowledgeImportCompletion(commitId);
  return commit.bookId;
}

const persons = (bookId: string) => store.personIdentity('inspectBookPersons', { bookId });
const signature = (bookId: string, name: string, role: BookPersonRole = 'author') => persons(bookId).signatures.find((entry) => entry.role === role && entry.name === name)!;
const profile = (bookId: string, name: string, role: BookPersonRole = 'author') => store.personIdentity('inspectPersonProfile', { bookId, role, name });
const change = (bookId: string, name: string, act: BookPersonChange, role: BookPersonRole = 'author') =>
  store.personIdentity('changeBookPerson', { bookId, role, name, basis: persons(bookId).basis, change: act });
const same = (bookId: string, name: string, other: BookSignature, role?: BookPersonRole) => change(bookId, name, { kind: 'confirm', same: other }, role);
const own = (bookId: string, name: string, role?: BookPersonRole) => change(bookId, name, { kind: 'confirm', same: null }, role);
const briefPeople = (bookId: string) => store.inspectBookBrief({ bookId, reviewRunId: null }).brief.offeredPeople;
const answer = (bookId: string, role: BookPersonRole = 'author', blockId?: string): BookPersonAnswer => database((db) => readBookPerson(db, { bookId, role, ...(blockId === undefined ? {} : { blockId }) }));
const idOf = (bookId: string, role?: BookPersonRole): string => { const found = answer(bookId, role); if (found.state !== 'confirmed') throw new Error(found.state); return found.personId; };
const titlesOf = (bookId: string, name: string, role?: BookPersonRole): string[] => profile(bookId, name, role).books.filter((entry) => entry.current).map((entry) => entry.bookTitle).sort();

describe('who a signature is', () => {
  it('links nothing for an equal name, and finds both Books by the person once the editor says it is one', async () => {
    const first = book('身份之书甲', ['周一']), second = book('身份之书乙', ['周一']);
    expect([answer(first).state, answer(second).state, briefPeople(first)]).toEqual(['unlinked', 'unlinked', [{ field: 'authors', name: '周一' }]]);
    expect(signature(first, '周一')).toMatchObject({ position: 1, state: 'unlinked', otherBooks: 0, candidates: [{ bookId: second, bookTitle: '身份之书乙', name: '周一', confirmed: false, relation: 'open' }] });
    expect(same(first, '周一', { bookId: second, name: '周一' }).completionLabel).toBe('已确认是同一个人');
    expect(idOf(first)).toBe(idOf(second));
    expect(signature(second, '周一')).toMatchObject({ state: 'confirmed', otherBooks: 1, candidates: [{ relation: 'same' }] });
    expect(titlesOf(second, '周一')).toEqual(['身份之书乙', '身份之书甲']);
    expect(briefPeople(first)).toEqual([{ field: 'authors', name: '周一', sharedWith: 1 }]);
    await reopen();
    expect([idOf(first) === idOf(second), titlesOf(first, '周一')]).toEqual([true, ['身份之书乙', '身份之书甲']]);
  });

  it('keeps two people of one name apart: neither profile shows the other’s Book, and the pair is not offered as open again', () => {
    const first = book('身份之书甲', ['周一']), second = book('身份之书乙', ['周一']);
    const apart = change(first, '周一', { kind: 'distinguish', other: { bookId: second, name: '周一' } });
    expect(apart.completionLabel).toBe('已记为不是同一个人');
    // Nobody was confirmed by it, on either side, so no rule that follows a person can start.
    expect([first, second].map((bookId) => [answer(bookId).state, signature(bookId, '周一').state, code(() => profile(bookId, '周一'))])).toEqual(Array(2).fill(['unlinked', 'unlinked', 'BOOK_PERSON_UNCONFIRMED']));
    expect(database((db) => ['authors', 'book_person_links'].map((table) => db.prepare(`SELECT count(*) n FROM ${table}`).get()!.n))).toEqual([0, 0]);
    expect([signature(first, '周一').candidates[0]!.relation, signature(second, '周一').candidates[0]!.relation]).toEqual(['different', 'different']);
    own(first, '周一'); own(second, '周一');
    expect(idOf(first)).not.toBe(idOf(second));
    expect([titlesOf(first, '周一'), titlesOf(second, '周一')]).toEqual([['身份之书甲'], ['身份之书乙']]);
    expect(signature(first, '周一').candidates[0]!.relation).toBe('different');
  });

  it('keeps the editor’s word that two are different with the person it was said of, until the editor says otherwise', () => {
    const [a, b, c] = [book('区分之书甲', ['周一']), book('区分之书乙', ['周一']), book('区分之书丙', ['周一'])];
    change(a, '周一', { kind: 'distinguish', other: { bookId: b, name: '周一' } });
    expect(code(() => change(b, '周一', { kind: 'distinguish', other: { bookId: a, name: '周一' } }))).toBe('BOOK_PERSON_ALREADY');
    same(a, '周一', { bookId: c, name: '周一' });
    const relation = (from: string, to: string) => signature(from, '周一').candidates.find((entry) => entry.bookId === to)!.relation;
    expect([relation(c, b), relation(b, c)]).toEqual(['different', 'different']);
    expect([answer(b).state, personRuleReaches(answer(b), { personId: idOf(a), attachedAt: '2099-01-01T00:00:00.000Z' })]).toEqual(['unlinked', false]);
    // Reconsidered: one person after all. Withdrawing that later leaves the pair open, not told apart again.
    same(b, '周一', { bookId: a, name: '周一' });
    expect([idOf(b) === idOf(a), relation(a, b)]).toEqual([true, 'same']);
    change(b, '周一', { kind: 'withdraw' });
    expect(relation(b, a)).toBe('open');
    // A name that left the Book and came back is a new signature, and nothing was said of it.
    change(b, '周一', { kind: 'distinguish', other: { bookId: a, name: '周一' } });
    people(b, ['吴二']); people(b, ['周一']);
    expect(relation(b, a)).toBe('open');
  });

  it('counts every Book with the name, lists the undecided ones first, and says how many a search found', () => {
    const first = book('众多之书', ['周一']), others = Array.from({ length: 22 }, (_, index) => book(`同名之书${String(index + 1).padStart(2, '0')}`, ['周一']));
    expect(signature(first, '周一')).toMatchObject({ sameName: { total: 22, open: 22 } });
    expect(signature(first, '周一').candidates).toHaveLength(22);
    const newest = others.at(-1)!;
    change(first, '周一', { kind: 'distinguish', other: { bookId: newest, name: '周一' } });
    const seen = signature(first, '周一');
    expect([seen.sameName, seen.candidates.findIndex((entry) => entry.bookId === newest)]).toEqual([{ total: 22, open: 21 }, 21]);
    const find = (text: string) => store.personIdentity('findPersonSignatures', { bookId: first, role: 'author', name: '周一', text });
    expect([find('周一').total, find('同名之书01')]).toMatchObject([22, { total: 1, found: [{ bookTitle: '同名之书01' }] }]);
  }, 60_000);

  it('takes a pen name by the editor’s word alone, and never joins an author with an editor of the same name', () => {
    const first = book('身份之书甲', ['周一'], ['周一']), second = book('身份之书乙', ['合成笔名']);
    expect(signature(first, '周一').candidates).toEqual([]);
    expect(store.personIdentity('findPersonSignatures', { bookId: first, role: 'author', name: '周一', text: '笔名' }).found).toMatchObject([{ bookId: second, name: '合成笔名', relation: 'open' }]);
    same(first, '周一', { bookId: second, name: '合成笔名' });
    expect(profile(first, '周一')).toMatchObject({ signatures: ['周一', '合成笔名'], books: [{ bookTitle: '身份之书甲', name: '周一' }, { bookTitle: '身份之书乙', name: '合成笔名' }] });
    expect(store.getBookOverview(second).people.authors).toEqual(['合成笔名']);
    expect([answer(first, 'editor').state, code(() => same(first, '周一', { bookId: second, name: '合成笔名' }, 'editor'))]).toEqual(['unlinked', 'BOOK_PERSON_GONE']);
  });

  it('answers withdrawn at once, and refuses an act made on a view that has moved', () => {
    const first = book('身份之书甲', ['周一']), second = book('身份之书乙', ['周一']);
    const seen = persons(first).basis;
    same(first, '周一', { bookId: second, name: '周一' });
    expect(code(() => store.personIdentity('changeBookPerson', { bookId: first, role: 'author', name: '周一', basis: seen, change: { kind: 'withdraw' } }))).toBe('BOOK_PERSON_CHANGED');
    change(second, '周一', { kind: 'withdraw' });
    expect([answer(second).state, answer(first).state, signature(second, '周一').state]).toEqual(['withdrawn', 'confirmed', 'withdrawn']);
    expect(briefPeople(second)).toEqual([{ field: 'authors', name: '周一' }]);
    expect([titlesOf(first, '周一'), code(() => profile(second, '周一'))]).toEqual([['身份之书甲'], 'BOOK_PERSON_UNCONFIRMED']);
  });
});

describe('several names on one Book', () => {
  it('calls a co-signed Book unclear while one author stands confirmed, and knows a place only by confirmed chapters', async () => {
    const bookId = await chapteredBook('合著之书');
    people(bookId, ['周一', '吴二']);
    own(bookId, '周一');
    expect(answer(bookId).state).toBe('coauthors-unclear');
    own(bookId, '吴二');
    expect([answer(bookId).state, persons(bookId).answers.author]).toEqual(['coauthors-unclear', 'coauthors-unclear']);
    const { manuscriptId, branchId } = store.getBookOverview(bookId).manuscriptAnchor!;
    const blocks = store.getManuscriptWindow(manuscriptId, branchId, null).blocks;
    const [one, two] = blocks.filter((entry) => entry.kind === 'heading');
    const inFirst = blocks[blocks.indexOf(one!) + 1]!.blockId, inSecond = blocks[blocks.indexOf(two!) + 1]!.blockId;
    expect(persons(bookId).chapters.map((entry) => entry.title)).toEqual(expect.arrayContaining(['第一章', '第二章']));
    change(bookId, '周一', { kind: 'chapters', blockIds: [one!.blockId] });
    expect([answer(bookId, 'author', inFirst), answer(bookId, 'author', inSecond).state]).toMatchObject([{ state: 'confirmed', signatures: ['周一'] }, 'coauthors-unclear']);
    change(bookId, '吴二', { kind: 'chapters', blockIds: [one!.blockId, two!.blockId] });
    expect([answer(bookId, 'author', inFirst).state, answer(bookId, 'author', inSecond)]).toMatchObject(['coauthors-unclear', { state: 'confirmed', signatures: ['吴二'] }]);
  });

  it('keeps the earlier editor on the earlier manuscript version after the editor changes', async () => {
    const bookId = await chapteredBook('换责编之书');
    people(bookId, [], ['郑三']);
    own(bookId, '郑三', 'editor');
    const before = store.getBookOverview(bookId).manuscriptAnchor!.revisionId;
    people(bookId, [], ['王五']);
    expect(answer(bookId, 'editor').state).toBe('unlinked');
    expect(persons(bookId).former).toEqual([{ role: 'editor', name: '郑三', confirmed: true, until: { revisionId: before, createdAt: expect.any(String) } }]);
    expect(profile(bookId, '郑三', 'editor').books).toMatchObject([{ name: '郑三', current: false, from: { revisionId: before }, until: { revisionId: before } }]);
    own(bookId, '王五', 'editor');
    expect(profile(bookId, '王五', 'editor').books).toMatchObject([{ name: '王五', current: true, until: null }]);
    // The name coming back is a new signature: what was confirmed for the earlier stretch does not stand for it.
    people(bookId, [], ['王五', '郑三']);
    expect(signature(bookId, '郑三', 'editor').state).toBe('unlinked');
  });
});

describe('joining and dividing records', () => {
  it('stops everything a merge made applicable the moment it is undone, and keeps both histories', async () => {
    const [a, b, c] = [book('合并之书甲', ['周一']), book('合并之书乙', ['周一']), book('合并之书丙', ['周一'])];
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2030-01-01T08:00:00Z'));
    own(a, '周一'); own(b, '周一');
    const [first, second] = [idOf(a), idOf(b)], early = '2030-01-01T09:00:00.000Z', late = '2030-01-01T11:00:00.000Z';
    expect(code(() => same(a, '周一', { bookId: b, name: '周一' }))).toBe('BOOK_PERSON_MERGE_NEEDED');
    vi.setSystemTime(new Date('2030-01-01T10:00:00Z'));
    change(a, '周一', { kind: 'merge', same: { bookId: b, name: '周一' } });
    expect([idOf(a), idOf(b), titlesOf(a, '周一')]).toEqual([first, first, ['合并之书乙', '合并之书甲']]);
    const reaches = (bookId: string, personId: string, attachedAt: string): boolean => personRuleReaches(answer(bookId), { personId, attachedAt });
    // Each record's earlier rules keep the Books they had; only what is attached after the merge covers both.
    expect([reaches(a, first, early), reaches(b, first, early), reaches(b, second, early), reaches(a, second, early)]).toEqual([true, false, true, false]);
    expect([reaches(a, first, late), reaches(b, first, late)]).toEqual([true, true]);
    same(c, '周一', { bookId: b, name: '周一' });
    expect(idOf(c)).toBe(first);
    change(b, '周一', { kind: 'undo-merge', mergeId: profile(b, '周一').merges[0]!.mergeId });
    expect([idOf(a), idOf(b), idOf(c)]).toEqual([first, second, first]);
    expect([reaches(b, first, late), reaches(a, first, late)]).toEqual([false, true]);
    expect([titlesOf(a, '周一'), titlesOf(b, '周一')]).toEqual([['合并之书丙', '合并之书甲'], ['合并之书乙']]);
    expect(profile(b, '周一').merges).toMatchObject([{ mergedAt: '2030-01-01T10:00:00.000Z', undoneAt: '2030-01-01T10:00:00.000Z' }]);
    await reopen();
    expect([idOf(a), idOf(b)]).toEqual([first, second]);
  });

  it('assigns every Book again in a split, pauses the rules in doubt, and calls the one left open ambiguous', () => {
    const [a, b, c] = [book('拆分之书甲', ['周一']), book('拆分之书乙', ['周一']), book('拆分之书丙', ['周一'])];
    same(a, '周一', { bookId: b, name: '周一' }); same(c, '周一', { bookId: b, name: '周一' });
    const person = idOf(a), attachedAt = '2000-01-01T00:00:00.000Z';
    const split = (to: Array<[string, 'stay' | 'apart' | 'undecided']>) => change(a, '周一', { kind: 'split', assignments: to.map(([bookId, choice]) => ({ bookId, name: '周一', to: choice })) });
    expect(personRuleReaches(answer(a), { personId: person, attachedAt })).toBe(true);
    expect(code(() => split([[a, 'stay'], [b, 'apart']]))).toBe('BOOK_PERSON_SPLIT_INCOMPLETE');
    split([[a, 'stay'], [b, 'apart'], [c, 'undecided']]);
    expect([idOf(a) === person, idOf(b) === person, answer(c).state, signature(c, '周一').state]).toEqual([true, false, 'ambiguous', 'unsettled']);
    expect(personRuleReaches(answer(a), { personId: person, attachedAt })).toBe(false);
    same(c, '周一', { bookId: b, name: '周一' });
    expect([idOf(c) === idOf(b), titlesOf(a, '周一')]).toEqual([true, ['拆分之书甲']]);
  });

  it('changes no Book’s permission, learning choice, exclusion or visible preference by merging', async () => {
    const a = await chapteredBook('权限之书甲'), b = await chapteredBook('权限之书乙');
    people(a, ['周一'], ['郑三']); people(b, ['周一'], ['郑三']);
    await pinEditorialWorkspaceProfileRevision2(store, a);
    store.changeEditorialLearning({ kind: 'book', bookId: b, excluded: true, expectedEntries: store.inspectEditorialLearning({ signalOffset: 0, itemOffset: 0 }).controlEntries });
    const { sequence } = await store.wholeReview('inspectEditorialContent', { bookId: a }, false);
    await store.wholeReview('chooseEditorialContent', { bookId: a, groupId: 'K04', version: 1, ruleId: null, action: 'disable', reason: '本书停用', expectedSequence: sequence }, false);
    for (const role of ['author', 'editor'] as const) for (const bookId of [a, b]) own(bookId, role === 'author' ? '周一' : '郑三', role);
    const standing = async () => ({
      learning: store.inspectEditorialLearning({ signalOffset: 0, itemOffset: 0 }),
      books: await Promise.all([a, b].map(async (bookId) => ({ content: await store.wholeReview('inspectEditorialContent', { bookId }, false), brief: store.inspectBookBrief({ bookId, reviewRunId: null }), series: store.inspectBookSeries(bookId) }))),
      // Every other record of the store, so nothing is missed by what a screen happens to show.
      rows: database((db) => db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'working_block_search%' ORDER BY name").all().map((row) => String(row.name))
        .filter((name) => !['authors', 'editor_profiles', 'book_person_links', 'person_identity_events'].includes(name)).map((name) => [name, JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all())])),
    });
    const before = await standing();
    expect(before.books[0]!.content.groups.find((group) => group.groupId === 'K04')!.state).toBe('disabled');
    change(a, '周一', { kind: 'merge', same: { bookId: b, name: '周一' } });
    change(a, '郑三', { kind: 'merge', same: { bookId: b, name: '郑三' } }, 'editor');
    expect([idOf(a) === idOf(b), idOf(a, 'editor') === idOf(b, 'editor')]).toEqual([true, true]);
    const after = await standing();
    expect(after.learning).toEqual(before.learning);
    expect(after.books.map(({ content, series }) => ({ content, series }))).toEqual(before.books.map(({ content, series }) => ({ content, series })));
    expect(after.rows).toEqual(before.rows);
  }, 60_000);
});

describe('the records through an upgrade', () => {
  it('opens a revision 123 library after a stopped upgrade with every name, search and version as it was', async () => {
    const first = book('旧库之书甲', ['周一', '吴二'], ['郑三']), second = book('旧库之书乙', ['周一']);
    people(first, ['吴二', '周一'], ['王五']);
    const reading = () => ({
      people: [first, second].map((bookId) => store.getBookOverview(bookId).people),
      found: (['author', 'editor'] as const).map((field) => ['周一', '郑三', '王五'].map((text) => store.listBooks(null, { field, text }).items.map((item) => item.title))),
      history: database((db) => db.prepare('SELECT * FROM book_people_versions ORDER BY book_id, version').all()),
    });
    const before = reading();
    store.close();
    database((db) => {
      // Later revisions add relations of their own.
      expect(asEarlierRevision(db, 123)).toEqual(expect.arrayContaining(['authors', 'book_person_links', 'editor_profiles', 'person_identity_events']));
      // A process that stops inside the step: its work is never committed.
      db.exec('BEGIN IMMEDIATE');
      for (const object of baselineSchemaObjects().filter((entry) => entry.name === 'authors')) db.exec(object.sql);
    });
    expect(database((db) => [db.prepare('PRAGMA user_version').get()!.user_version, db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'authors'").get()])).toEqual([123, undefined]);
    store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    await reopen();
    expect(reading()).toEqual(before);
    expect(persons(first).signatures.map((entry) => [entry.role, entry.position, entry.name, entry.state])).toEqual([['author', 1, '吴二', 'unlinked'], ['author', 2, '周一', 'unlinked'], ['editor', 1, '王五', 'unlinked']]);
    same(first, '周一', { bookId: second, name: '周一' });
    expect(reading()).toEqual(before);
  });

  it('refuses a damaged record instead of answering from it', async () => {
    const bookId = book('损坏之书', ['周一']);
    own(bookId, '周一');
    database((db) => {
      const guard = String(db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'book_person_links_no_update'").get()!.sql);
      expect(() => db.exec("UPDATE book_person_links SET recorded_at = 'x'")).toThrow(/BOOK_PERSON_LEDGER_IMMUTABLE/u);
      db.exec('DROP TRIGGER book_person_links_no_update'); db.exec("UPDATE book_person_links SET state = 'unsettled'"); db.exec(guard);
    });
    expect([code(() => persons(bookId)), code(() => answer(bookId))]).toEqual(['BOOK_PERSON_RECORD_INVALID', 'BOOK_PERSON_RECORD_INVALID']);
  });
});
