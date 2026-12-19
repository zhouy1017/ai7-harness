import { launchLocalForSnapshot, inspectLaunchSnapshots } from '../support/task-launch.js';
import { setLibraryDecision } from '../support/library-materials.js';
import { BASELINE_ANALYSIS_TASK_GOAL } from '../../src/shared/protocol.js';
import { randomUUID } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canonicalJson, canonicalRecord, parseCanonicalJson, sha256Hex } from '../../src/service/analysis/canonical.js';
import {
  DATABASE_MERGE_TRIGGER_SQL,
  DatabaseMergeError,
  MAX_MERGE_BOOKS_LISTED,
  MERGE_TABLE_POLICY,
  MERGING_BOOKS_FILE,
  mergeBooks,
  mergeIntoStoreFile,
  planMerge,
  saveStoreFiles,
} from '../../src/service/database-merge.js';
import { EDITORIAL_WORKSPACE_PROFILE_DIGEST } from '../../src/service/editorial-workspace-profile.js';
import { resolveSourceCheckoutLaunchPolicy } from '../../src/service/launch-policy.js';
import { readBookPerson } from '../../src/service/people/book-person.js';
import type { BookPersonChange } from '../../src/shared/protocol/person-identity.js';
import { preMergeBackupFileName, replacementStagingFor, writeMergeReceipt, type ReplacementIntent } from '../../src/service/database-replacement.js';
import { NO_EDIT_QUALITY } from '../../src/service/edit-quality-signals.js';
import { HouseReviewPreferenceLedger, type HousePreferenceSource } from '../../src/service/house-review-preference.js';
import { EDITORIAL_LEARNING_SCHEMA_SQL, EditorialLearningLedger, importBookLearningControls } from '../../src/service/learning/ledger.js';
import { EditorialStore, StoreError } from '../../src/service/store.js';
import { MAX_DATABASE_REPLACEMENTS_LISTED } from '../../src/shared/protocol.js';
import { fixedArchiveTime } from '../../src/shared/archive-time.js';
import { J03_TASK_GOAL } from '../../src/shared/protocol.js';
import { ADMITTED_BASELINE_DOCX, composeRevisedDocx } from '../support/composed-fixture.js';
import { asEarlierRevision } from '../support/earlier-revision.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';
import { importSample1Book, pinEditorialWorkspaceProfileRevision2, recordMissingCredentialConnection } from '../support/sample1-baseline.js';
import { WRITING_REQUEST } from '../support/writing-task.js';
import { loadModelFixture } from '../../src/service/provider/model-fixture.js';
import { FACTUAL_REVIEW_TASK_GOAL } from '../../src/shared/protocol.js';
import { LATEST_SCHEMA_VERSION } from '../../src/service/task-authorization.js';
import { writeDatabasePackage } from '../../src/service/database-exports.js';
import { legacySampleService } from '../support/upgrade-sample1.js';

// Service-integration suite (L2) for merging a Book (Issue #434, plan slice S86d; V2-UX-DSTO-017; ADR 0079 §1.5) over two real
// stores: a Book with a manuscript and its history, an edit, a mark, a milestone, a 发稿版本, a Production Document delivered
// and a 图书交付包 is merged into another store with every record it owns, beside a Book there of the same title; the merged
// store opens and reads the Book exactly as the store it came from; a Book already here is not taken again; and a merge that
// cannot finish leaves the store as it was. The manuscripts are composed from exact `sample1`'s paragraphs.

let roots: ServiceTestRoots;
let otherRoot: string;

beforeEach(async () => {
  roots = await createSeededServiceTestRoots('ai7-service-database-merge-');
  otherRoot = join(dirname(roots.dataRoot), 'other-data');
});

afterEach(async () => {
  await roots.dispose();
});

async function compose(name: string, blocks: ReadonlyArray<number>): Promise<string> {
  const path = join(roots.inputRoot, `${name}-${randomUUID()}.docx`);
  await composeRevisedDocx(path, { source: ADMITTED_BASELINE_DOCX, title: name, paragraphs: blocks.map((block) => ({ runs: [{ text: { block } }] })) });
  return path;
}

async function importBook(store: EditorialStore, path: string): Promise<{ bookId: string; manuscriptId: string; branchId: string }> {
  const staged = await store.stageSelectedManuscript(randomUUID(), path);
  const review = store.prepareNewBookReview(staged.draftId, staged.draftVersion,
    { kind: 'new-book', choiceId: 'new-book', confirmedTitle: staged.titleSuggestion.value }, false);
  const commitId = randomUUID();
  const commit = await store.commitNewBookImport({ draftId: staged.draftId, expectedDraftVersion: review.draftVersion, reviewDigest: review.reviewDigest!, commitId });
  await store.acknowledgeImportCompletion(commitId);
  return { bookId: commit.bookId, manuscriptId: commit.manuscriptId, branchId: commit.branchId };
}

async function importSource(store: EditorialStore, bookId: string, path: string): Promise<string> {
  const staged = await store.stageSelectedManuscript(randomUUID(), path);
  const review = store.prepareSourceImportReview(staged.draftId, staged.draftVersion,
    { kind: 'existing-book', bookId, relationship: 'source-only', reuseSourceVersionId: null });
  const commitId = randomUUID();
  const commit = await store.commitSourceImport({ draftId: staged.draftId, expectedDraftVersion: review.draftVersion, reviewDigest: review.reviewDigest, commitId });
  await store.acknowledgeImportCompletion(commitId);
  return commit.sourceVersionId;
}

function emptyBook(store: EditorialStore, title: string, internalNumber: string | null = null): string {
  const creation = store.prepareBookCreation(title, internalNumber);
  return store.commitBookCreation({ ...creation.proposed, reviewDigest: creation.reviewDigest }).overview.book.bookId;
}

const TITLE = '合并组稿';

async function withStore<T>(dataRoot: string, run: (store: EditorialStore) => T | Promise<T>): Promise<T> {
  const store = await EditorialStore.open(dataRoot, roots.codeRoot);
  try { return await run(store); } finally { store.close(); }
}

async function manuscriptPackage(): Promise<string> {
  return withStore(roots.dataRoot, async (store) => {
    await importBook(store, await compose(TITLE, [1, 2]));
    return exportedFrom(store, 'AI7 数据库.ai7db');
  });
}

async function emptyBookPackage(titles: string[], name = 'AI7 数据库.ai7db', dataRoot = roots.dataRoot): Promise<string> {
  return withStore(dataRoot, async (store) => {
    for (const title of titles) emptyBook(store, title);
    return exportedFrom(store, name);
  });
}

async function prepareMerge(packagePath: string, at = T, dataRoot = otherRoot): Promise<string> {
  await withStore(dataRoot, async (store) => {
    await store.prepareDatabaseMerge((await store.inspectDatabaseImport(packagePath)).previewId, at);
  });
  return replacementStagingFor(dataRoot);
}

async function pendingMerge(dataRoot = otherRoot) {
  const staging = replacementStagingFor(dataRoot);
  const envelope = JSON.parse(await readFile(join(staging, 'intent.json'), 'utf8')) as { json: string };
  const intent = parseCanonicalJson(envelope.json) as ReplacementIntent;
  return { staging, intent, listed: { ...intent.mergeBooks!, path: join(staging, MERGING_BOOKS_FILE) } };
}

/** A Book with a manuscript and its history, a mark, a milestone, a 发稿版本, a Production Document delivered and a package. */
async function richBook(store: EditorialStore): Promise<{ bookId: string; manuscriptId: string; branchId: string }> {
  const book = await importBook(store, await compose(TITLE, [1, 2, 3, 4]));
  const target = { manuscriptId: book.manuscriptId, branchId: book.branchId };
  const window = store.getManuscriptWindow(book.manuscriptId, book.branchId, null);
  const block = window.blocks.find((candidate) => candidate.kind === 'paragraph')!;
  // An edit still in the journal, never saved as a revision: the working text the Book brings.
  const edited = store.flushJournalEdit({
    clientEditId: randomUUID(), ...target, baseRevisionId: window.revisionId, blockId: block.blockId, windowStartBlockId: window.blocks[0]!.blockId,
    baseBlockDigest: block.digest, expectedJournalSequence: window.journalSequence, fromGrapheme: 0, toGrapheme: 0, insertText: '合并前',
  }).window;
  const editedBlock = edited.blocks.find((candidate) => candidate.blockId === block.blockId)!;
  store.createEditorialMark({
    ...target, windowStartBlockId: edited.blocks[0]!.blockId, clientMarkId: randomUUID(), baseRevisionId: edited.revisionId,
    expectedJournalSequence: edited.journalSequence, blockId: block.blockId, baseBlockDigest: editedBlock.digest, fromGrapheme: 0, toGrapheme: 3,
    selectedText: [...editedBlock.text].slice(0, 3).join(''), kind: 'annotation', highlightColor: null, body: '合并时请保留这条批注', proposedText: null, rationale: null,
  });
  const milestone = await store.saveMilestone(book.manuscriptId, book.branchId, '一审稿', 'stage-archive', null, '');
  store.designatePublicationVersion({ bookId: book.bookId, milestoneId: milestone.milestoneId, scope: '纸质版首印', basis: '三审通过' });
  const sourceVersionId = await importSource(store, book.bookId, await compose('新闻稿初稿', [21, 22, 23]));
  const news = (await store.createProductionDocument({ bookId: book.bookId, typeId: 'news-release', sourceVersionId })).document!;
  await store.recordProductionDocumentDelivery({
    bookId: book.bookId, documentId: news.documentId, version: { kind: 'saved', revisionId: news.versions[0]!.revisionId },
    recipient: { kind: 'publicity', custom: null }, note: '首发稿',
  });
  const peer = (await store.createProductionDocument({ bookId: book.bookId, typeId: 'news-release', title: '独立通稿' })).document!;
  await store.recordProductionDocumentDelivery({ bookId: book.bookId, documentId: peer.documentId, version: { kind: 'saved', revisionId: peer.versions[0]!.revisionId }, recipient: { kind: 'editorial', custom: null }, note: null });
  for (const typeId of ['promotion-article', 'review-article', 'launch-materials', 'marketing-points']) {
    store.decideProductionDocumentType({ bookId: book.bookId, typeId, notForThisBook: true });
  }
  const bundle = store.inspectBookDeliveryPackage(book.bookId);
  store.prepareBookDeliveryPackage({ bookId: book.bookId, purpose: '交出版社存档', expectedContentDigest: bundle.content.digest });
  return book;
}

/** What the editor reads of one Book, in the terms every surface reads it. */
function readings(store: EditorialStore, book: { bookId: string; manuscriptId: string; branchId: string }): unknown {
  const window = store.getManuscriptWindow(book.manuscriptId, book.branchId, null);
  return {
    listed: store.listBooks(null).items.filter((item) => item.bookId === book.bookId).map((item) => ({ ...item })),
    window: { blocks: window.blocks.map((block) => [block.blockId, block.text]), marks: window.marks.map((mark) => [mark.markId, mark.kind, mark.fromGrapheme, mark.toGrapheme]) },
    deliverables: store.inspectBookDeliveryPackage(book.bookId),
    documents: store.inspectProductionDocuments(book.bookId),
  };
}

async function composeSingleWord(mode: string): Promise<string> {
  const path = join(roots.inputRoot, `word-public-merge-${mode}.docx`);
  await composeRevisedDocx(path, { source: ADMITTED_BASELINE_DOCX, title: '公开包中的 Word 图书', paragraphs: [
    { runs: [{ text: { block: 8, from: 0, to: 10 } }, { text: { block: 9, from: 0, to: 5 },
      revision: { kind: 'ins', author: '作者', date: '2026-10-25T00:00:00Z' } }] },
  ] });
  return path;
}

async function importWord(store: EditorialStore, path: string, mode: 'suggestions' | 'accepted-baseline', bookId?: string) {
  const staged = await store.stageSelectedManuscript(randomUUID(), path);
  if (bookId !== undefined) expect(store.getBookOverview(bookId).manuscriptState.state).toBe('empty');
  const target = bookId === undefined
    ? { kind: 'new-book' as const, choiceId: 'new-book' as const, confirmedTitle: staged.titleSuggestion.value }
    : { kind: 'existing-book' as const, bookId, relationship: 'first-manuscript' as const };
  const review = store.prepareNewBookReview(staged.draftId, staged.draftVersion, target, false, 'retain',
    { mode, learnFromEdits: true, acceptedBaselineConfirmed: mode === 'accepted-baseline' });
  if (review.reviewDigest === null) throw new Error('expected complete Word review');
  const commitId = randomUUID();
  const commit = await store.commitNewBookImport({ draftId: staged.draftId, expectedDraftVersion: review.draftVersion, reviewDigest: review.reviewDigest, commitId });
  await store.acknowledgeImportCompletion(commitId);
  return { commit, commitId };
}

const storeOf = (dataRoot: string): string => join(dataRoot, 'store', 'ai7.sqlite');

function withAttached<T>(target: string, source: string, run: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(storeOf(target));
  try {
    db.prepare('ATTACH DATABASE ? AS src').run(storeOf(source));
    try {
      return run(db);
    } finally {
      db.exec('DETACH DATABASE src');
    }
  } finally {
    db.close();
  }
}

/** A whole-manuscript search run to completion; answers how many times the query is found. */
function found(store: EditorialStore, book: { manuscriptId: string; branchId: string }, query: string): number {
  const created = store.createSearch(book.manuscriptId, book.branchId, query);
  for (;;) {
    const step = store.advanceSearch(created.searchId);
    if (step.done) return step.summary.totalMatches;
  }
}

/** Change a closed store's rows as no product path would: foreign keys off, and the relation's own triggers gone. */
function tamper(dataRoot: string, table: string, change: (db: DatabaseSync) => void): void {
  const db = new DatabaseSync(storeOf(dataRoot));
  try {
    db.exec('PRAGMA foreign_keys = OFF');
    const triggers = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'trigger' AND tbl_name = ?").all(table) as Array<{ name: string }>;
    for (const trigger of triggers) db.exec(`DROP TRIGGER "${trigger.name}"`);
    change(db);
  } finally {
    db.close();
  }
}

function withStoreRows<T>(root: string, run: (db: DatabaseSync) => T): T { const db = new DatabaseSync(storeOf(root)); try { return run(db); } finally { db.close(); } }

function titles(store: EditorialStore): string[] {
  return store.listBooks(null).items.map((item) => item.title).sort();
}

async function richMergeFixture() {
  const source = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  let book: { bookId: string; manuscriptId: string; branchId: string };
  let before: unknown;
  let bookBefore: unknown;
  let emptyId: string;
  let foundBefore: number;
  try {
    book = await richBook(source);
    bookBefore = readings(source, book);
    emptyId = emptyBook(source, '空白之书', 'AI7-0001');
    // Issue #922: a Custom Analysis Dimension belongs to the house, so a Book merge must leave its document history behind.
    const dimension = source.saveCustomAnalysisDimension({ dimensionId: null, title: '合并维度', questionTemplate: '本单元从哪里开始？' }).dimensions[0]!;
    source.enableCustomAnalysisDimension(dimension.versions[0]!.versionId);
    // The rich Book is in a Series here; the Series stays behind.
    const series = source.createSeries({ title: '合并书系', note: '' });
    const membership = source.previewSeriesMembershipChange({ seriesId: series.seriesId, bookId: book.bookId, kind: 'add' });
    source.changeSeriesMembership({ seriesId: series.seriesId, bookId: book.bookId, kind: 'add', previewDigest: membership.previewDigest });
    before = readings(source, book);
    foundBefore = found(source, book, '合并前');
  } finally {
    source.close();
  }
  const target = await EditorialStore.open(otherRoot, roots.codeRoot);
  try {
    emptyBook(target, TITLE);
    emptyBook(target, '本机之书', 'AI7-0001');
  } finally {
    target.close();
  }

  return { book, before, bookBefore, emptyId, foundBefore };
}

function ownedFiles(bookId: string) {
  return withAttached(otherRoot, roots.dataRoot, (db) => ({
    keys: (db.prepare(`SELECT DISTINCT co.relative_key AS k FROM src.content_objects co
      JOIN src.source_versions sv ON sv.object_digest = co.object_digest WHERE sv.book_id = ?`).all(bookId) as Array<{ k: string }>).map((row) => row.k),
    snapshots: (db.prepare('SELECT object_relative_key AS k FROM src.recovery_snapshots WHERE book_id = ?')
      .all(bookId) as Array<{ k: string }>).map((row) => row.k),
  }));
}

describe('合并图书 over two real stores', () => {
  it.each(['suggestions', 'accepted-baseline'] as const)('carries Word %s through public package inspection and selected-Book merge under destination learning controls', async (mode) => {
    const existingBookId = await withStore(roots.dataRoot, (store) => {
      const bookId = emptyBook(store, '两处原有的图书');
      store.markCleanShutdown();
      return bookId;
    });
    cpSync(roots.dataRoot, otherRoot, { recursive: true });
    const source = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    let packagePath: string;
    let bookId: string;
    let detailInput: Parameters<EditorialStore['inspectWordTrackedEditSample']>[0];
    let detail: Awaited<ReturnType<EditorialStore['inspectWordTrackedEditSample']>>;
    try {
      ({ commit: { bookId } } = await importWord(source, await composeSingleWord(mode), mode));
      const signal = source.inspectEditorialLearning({ signalOffset: 0, itemOffset: 0 }).signals[0]!;
      if (signal.kind !== 'word-tracked-edit') throw new Error('expected real Word merge signal');
      detailInput = { bookId, sampleId: signal.source.sampleId, sampleDigest: signal.source.sampleDigest, after: null };
      detail = await source.inspectWordTrackedEditSample(detailInput);
      source.changeEditorialLearning({ kind: 'switch', enabled: false, expectedEntries: 0 });
      packagePath = await exportedFrom(source, `word-public-${mode}.ai7db`);
      source.markCleanShutdown();
    } finally { source.close(); }
    let target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      target.changeEditorialLearning({ kind: 'switch', enabled: false, expectedEntries: 0 });
      const ownControls = learningControls(target);
      const preview = await target.inspectDatabaseImport(packagePath);
      expect(preview).toMatchObject({ compatibility: 'compatible', contents: { books: 2, sourceVersions: 1 } });
      const waiting = await target.prepareDatabaseMerge(preview.previewId, T);
      expect(waiting.pending?.mergeBooks?.map((book) => book.title)).toEqual(['公开包中的 Word 图书']);
      expect(target.inspectEditorialLearning({ signalOffset: 0, itemOffset: 0 }).signals).toEqual([]);
      target.markCleanShutdown(); target.close();
      target = await EditorialStore.open(otherRoot, roots.codeRoot);
      expect(target.listBooks(null).items.map((book) => book.bookId).sort()).toEqual([existingBookId, bookId].sort());
      expect(learningControls(target)).toEqual(ownControls);
      expect(await target.inspectWordTrackedEditSample(detailInput)).toEqual(detail);
      expect(target.inspectEditorialLearning({ signalOffset: 0, itemOffset: 0 }).signals[0]!.currentEligibility).toBe('excluded');
      expect((await target.inspectDatabaseReplacements()).replacements[0]).toMatchObject({ kind: 'merge', outcome: 'applied', mergedCount: 1 });
      target.changeEditorialLearning({ kind: 'switch', enabled: true, expectedEntries: 1 });
      expect(target.inspectEditorialLearning({ signalOffset: 0, itemOffset: 0 }).signals[0]!.currentEligibility).toBe('house');
      const material = target.inspectLearningMaterials(bookId).books[0]!.materials[0]!;
      const input = { bookId, items: [{ materialKey: material.materialKey, materialDigest: material.digest, expectedDecisions: 0 }] };
      const exclusion = target.previewLearningRemediation(input);
      target.recordLearningRemediation({ ...input, previewDigest: exclusion.previewDigest });
      expect(target.inspectEditorialLearning({ signalOffset: 0, itemOffset: 0 }).signals[0]!.currentEligibility).toBe('excluded');
      expect(await target.inspectWordTrackedEditSample(detailInput)).toEqual(detail);
      target.markCleanShutdown();
    } finally { target.close(); }
  });

  it('names a policy for every relation of the store, and none it does not have', async () => {
    const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    store.close();
    const database = new DatabaseSync(storeOf(roots.dataRoot), { readOnly: true });
    try {
      const tables = (database.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[])
        .map((row) => row.name).sort();
      expect(Object.keys(MERGE_TABLE_POLICY).sort()).toEqual(tables);
      expect(MERGE_TABLE_POLICY.imported_skill_execution_events).toBe('house');
      expect(MERGE_TABLE_POLICY.imported_skill_drafts).toBe('house');
      expect(MERGE_TABLE_POLICY.imported_skill_retirements).toBe('house');
    } finally {
      database.close();
    }
  }, 180_000);

  it('merges a Book with every record it owns, beside a Book of the same title, and reads it as the store it came from', async () => {
    const { book, before, bookBefore, emptyId, foundBefore } = await richMergeFixture();
    const plan = withAttached(otherRoot, roots.dataRoot, (db) => planMerge(db));
    expect(plan.books.map((entry) => [entry.bookId, entry.title, entry.status, entry.internalNumberCleared])).toEqual([
      [book.bookId, TITLE, 'same-title', false],
      [emptyId, '空白之书', 'new', true],
    ]);
    expect(plan.notices).toEqual(['internal-number', 'series']);
    const { keys, snapshots } = ownedFiles(book.bookId);
    expect(keys.length).toBeGreaterThan(0);
    expect(snapshots.length).toBeGreaterThan(0);
    const counts = withAttached(otherRoot, roots.dataRoot, (db) => mergeBooks(db, [book.bookId, emptyId], { source: roots.dataRoot, target: otherRoot }));
    expect(counts.books).toBe(2);
    expect(counts.rows).toBeGreaterThan(50);
    expect(counts.files).toBeGreaterThan(0);
    for (const key of keys) expect(existsSync(join(otherRoot, 'objects', ...key.split('/')))).toBe(true);
    for (const key of snapshots) expect(existsSync(join(otherRoot, 'recovery-objects', ...key.split('/')))).toBe(true);

    let target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      expect(titles(target)).toEqual([TITLE, TITLE, '本机之书', '空白之书'].sort());
      expect(readings(target, book)).toEqual(bookBefore);
      expect(found(target, book, '合并前')).toBe(foundBefore);
      expect(foundBefore).toBeGreaterThan(0);
      expect(target.inspectSeriesList().series).toEqual([]);
      expect(target.inspectCustomAnalysisDimensions(null).dimensions).toEqual([]);
      expect(target.inspectBookSeries(book.bookId).memberships).toEqual([]);
      expect(target.listBooks(null).items.filter((item) => item.title === '空白之书').map((item) => item.internalNumber)).toEqual([null]);
      expect(target.listBooks(null).items.filter((item) => item.title === '本机之书').map((item) => item.internalNumber)).toEqual(['AI7-0001']);
      // A Book already here is not taken again, and nothing changes.
      const again = <T>(run: (db: DatabaseSync) => T): T => withAttached(otherRoot, roots.dataRoot, run);
      target.close();
      const replan = again((db) => planMerge(db));
      expect(replan.books.map((entry) => entry.status)).toEqual(['present', 'present']);
      expect(() => again((db) => mergeBooks(db, [book.bookId], { source: roots.dataRoot, target: otherRoot })))
        .toThrowError(expect.objectContaining({ code: 'DATABASE_MERGE_BOOK_PRESENT' }) as unknown as Error);
      // Nor is a Book whose id is here under another identity: it is refused before anything goes in, not inserted twice.
      const probe = join(dirname(otherRoot), 'probe-data');
      mkdirSync(join(probe, 'store'), { recursive: true });
      again((db) => db.prepare('VACUUM main INTO ?').run(storeOf(probe)));
      tamper(probe, 'books', (db) => db.prepare('UPDATE books SET stable_identity = ? WHERE book_id = ?').run(randomUUID(), book.bookId));
      expect(() => withAttached(probe, roots.dataRoot, (db) => mergeBooks(db, [book.bookId], { source: roots.dataRoot, target: probe })))
        .toThrowError(expect.objectContaining({ code: 'DATABASE_MERGE_BOOK_PRESENT' }) as unknown as Error);
      target = await EditorialStore.open(otherRoot, roots.codeRoot);
      expect(titles(target)).toEqual([TITLE, TITLE, '本机之书', '空白之书'].sort());
    } finally { target.close(); }
    await withStore(roots.dataRoot, (source) => {
      expect(readings(source, book)).toEqual(before);
      expect(source.inspectCustomAnalysisDimensions(null).dimensions[0]!.versions[0]!.state).toBe('enabled');
    });
  }, 180_000);

  it('leaves the store as it was when a merge cannot finish', async () => {
    const source = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    let book: { bookId: string; manuscriptId: string; branchId: string };
    try {
      book = await importBook(source, await compose(TITLE, [1, 2]));
    } finally {
      source.close();
    }
    let target = await EditorialStore.open(otherRoot, roots.codeRoot);
    target.close();
    // The file a Source Version names is gone from where the merge takes it.
    const key = withAttached(otherRoot, roots.dataRoot, (db) =>
      (db.prepare('SELECT relative_key FROM src.content_objects LIMIT 1').get() as { relative_key: string }).relative_key);
    await rm(join(roots.dataRoot, 'objects', ...key.split('/')));
    expect(() => withAttached(otherRoot, roots.dataRoot, (db) => mergeBooks(db, [book.bookId], { source: roots.dataRoot, target: otherRoot })))
      .toThrowError(DatabaseMergeError);
    target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      expect(titles(target)).toEqual([]);
    } finally {
      target.close();
    }
  }, 180_000);
});

/** Every file under `root`, by its path there; none when there is no `root`. */
async function filesUnder(root: string): Promise<string[]> {
  if (!existsSync(root)) return [];
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort();
}

describe('the files a merge takes (Issue #434 review)', () => {
  it('replaces a file cut short at a merged file\'s name, and leaves no copy in progress', async () => {
    const source = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    let book: { bookId: string; manuscriptId: string; branchId: string };
    try {
      book = await importBook(source, await compose(TITLE, [1, 2]));
    } finally {
      source.close();
    }
    (await EditorialStore.open(otherRoot, roots.codeRoot)).close();
    // An interrupted merge left the first half of a content object under its digest name.
    const row = withAttached(otherRoot, roots.dataRoot, (db) =>
      db.prepare('SELECT relative_key, object_digest FROM src.content_objects ORDER BY rowid LIMIT 1').get() as { relative_key: string; object_digest: string });
    const whole = await readFile(join(roots.dataRoot, 'objects', ...row.relative_key.split('/')));
    const planted = join(otherRoot, 'objects', ...row.relative_key.split('/'));
    await mkdir(dirname(planted), { recursive: true });
    await writeFile(planted, whole.subarray(0, Math.floor(whole.byteLength / 2)));
    const counts = withAttached(otherRoot, roots.dataRoot, (db) => mergeBooks(db, [book.bookId], { source: roots.dataRoot, target: otherRoot }));
    expect(counts.books).toBe(1);
    expect(sha256Hex(await readFile(planted))).toBe(row.object_digest);
    expect(await filesUnder(join(dirname(roots.dataRoot), 'copying'))).toEqual([]);
    const target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      expect(titles(target)).toEqual([TITLE]);
    } finally {
      target.close();
    }
  }, 180_000);

  it('refuses a package file that is not what its row records, and takes away every file it had put', async () => {
    const source = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    let book: { bookId: string; manuscriptId: string; branchId: string };
    try {
      book = await richBook(source);
    } finally {
      source.close();
    }
    (await EditorialStore.open(otherRoot, roots.codeRoot)).close();
    const before = await filesUnder(otherRoot);
    // The milestone's recovery object is copied after every content object, so the merge has put files when it meets it.
    const key = withAttached(otherRoot, roots.dataRoot, (db) =>
      (db.prepare('SELECT object_relative_key FROM src.recovery_snapshots ORDER BY rowid DESC LIMIT 1').get() as { object_relative_key: string }).object_relative_key);
    const recovery = join(roots.dataRoot, 'recovery-objects', ...key.split('/'));
    const bytes = await readFile(recovery);
    bytes[0] = bytes[0]! ^ 0xff;
    await writeFile(recovery, bytes);
    expect(() => withAttached(otherRoot, roots.dataRoot, (db) => mergeBooks(db, [book.bookId], { source: roots.dataRoot, target: otherRoot })))
      .toThrowError(expect.objectContaining({ code: 'DATABASE_MERGE_FILE_INVALID' }));
    expect(await filesUnder(otherRoot)).toEqual(before);
    expect(await filesUnder(join(dirname(roots.dataRoot), 'copying'))).toEqual([]);
    const target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      expect(titles(target)).toEqual([]);
    } finally {
      target.close();
    }
  }, 180_000);
});

const T = new Date(2026, 8, 26, 10, 0, 0);
const LATER = new Date(2026, 8, 26, 11, 0, 0);
const LATEST = new Date(2026, 8, 26, 12, 0, 0);

function code(error: unknown): unknown {
  return error instanceof StoreError ? error.code : error;
}

/** 导出数据库 of the store, into the input root. */
async function exportedFrom(store: EditorialStore, name: string): Promise<string> {
  const destination = join(roots.inputRoot, name);
  const preparation = await store.prepareDatabaseExport(destination, true);
  expect((await store.approveDatabaseExport(preparation.preparationId, true)).outcome).toBe('created');
  return destination;
}

function learningRows(dataRoot: string, table = 'editorial_learning_controls'): Array<Record<string, import('node:sqlite').SQLOutputValue>> {
  const db = new DatabaseSync(storeOf(dataRoot), { readOnly: true });
  try { return db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(); } finally { db.close(); }
}

function learningControls(store: EditorialStore) {
  const { enabled, controlEntries, excludedBooks, excludedMaterials } = learning(store);
  return { enabled, controlEntries, excludedBooks, excludedMaterials };
}

const learning = (store: EditorialStore) => store.inspectEditorialLearning({ signalOffset: 0, itemOffset: 0 });
function excludeBook(store: EditorialStore, bookId: string, excluded: boolean): void {
  store.changeEditorialLearning({ kind: 'book', bookId, excluded, expectedEntries: learning(store).controlEntries });
}
function learningSwitch(store: EditorialStore, enabled: boolean): void {
  store.changeEditorialLearning({ kind: 'switch', enabled, expectedEntries: learning(store).controlEntries });
}

/** The decision is synthetic; its manuscript anchor comes only from the admitted SampleBook composition. */
function learningDecision(store: EditorialStore, book: { manuscriptId: string; branchId: string }, from = 0): void {
  const window = store.getManuscriptWindow(book.manuscriptId, book.branchId, null);
  const block = window.blocks.find((entry) => entry.kind === 'paragraph' && [...entry.text].length > from + 2)!;
  const binding = { ...book, windowStartBlockId: window.blocks[0]!.blockId };
  const mark = store.createEditorialMark({ ...binding, clientMarkId: randomUUID(), baseRevisionId: window.revisionId,
    expectedJournalSequence: window.journalSequence, blockId: block.blockId, baseBlockDigest: block.digest,
    fromGrapheme: from, toGrapheme: from + 2, selectedText: [...block.text].slice(from, from + 2).join(''),
    kind: 'change-suggestion', highlightColor: null, body: '', proposedText: '公开合并建议', rationale: '统一用法' });
  store.recordChangeSuggestionDecision({ ...binding, markId: mark.markId, clientDecisionId: randomUUID(),
    disposition: 'rejected', editedText: null, reason: '公开合并理由' });
}

async function learningMergeFixture() {
  const source = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  const excluded = await importBook(source, await compose('学习排除图书', [1, 2]));
  const comparison = await importBook(source, await compose('学习恢复图书', [21, 22]));
  learningDecision(source, excluded); learningDecision(source, comparison);
  const excludedSignal = learning(source).signals.find((signal) => signal.source.bookId === excluded.bookId)!;
  const comparisonSignal = learning(source).signals.find((signal) => signal.source.bookId === comparison.bookId)!;
  learningDecision(source, comparison, 4);
  const materialSignal = learning(source).signals.find((signal) => ![excludedSignal.signalId, comparisonSignal.signalId].includes(signal.signalId))!;
  source.changeEditorialLearning({ kind: 'material', signalId: materialSignal.signalId });
  source.createEditorialMemory({ clientMemoryId: randomUUID(), signalId: comparisonSignal.signalId,
    title: '源出版社记忆', editorialDimension: '语言', confidence: 0.5 });
  excludeBook(source, excluded.bookId, true); excludeBook(source, comparison.bookId, true);
  excludeBook(source, excluded.bookId, false); excludeBook(source, comparison.bookId, false);
  excludeBook(source, excluded.bookId, true);
  learningSwitch(source, false);
  const packagePath = await exportedFrom(source, 'learning-exclusions.ai7db');
  const sourceControls = learningControls(source);
  const sourceSignals = learning(source).signals.map(({ signalId, source }) => ({ signalId, source }));
  source.markCleanShutdown(); source.close();

  const target = await EditorialStore.open(otherRoot, roots.codeRoot);
  const localBook = await importBook(target, await compose('本机排除图书', [41, 42]));
  learningDecision(target, localBook);
  const localSignal = learning(target).signals[0]!;
  target.changeEditorialLearning({ kind: 'material', signalId: localSignal.signalId });
  excludeBook(target, localBook.bookId, true); learningSwitch(target, false); learningSwitch(target, true);
  const destinationSignals = learning(target).signals;
  const preview = await target.inspectDatabaseImport(packagePath);
  await target.prepareDatabaseMerge(preview.previewId, T);
  target.markCleanShutdown(); target.close();
  return { excluded, comparison, excludedSignal, comparisonSignal, materialSignal, packagePath, sourceControls, sourceSignals, destinationSignals,
    localBookId: localBook.bookId, localMaterialKey: localSignal.source.materialKey };
}

const preferenceSource = (bookId: string, bookTitle: string, categoryId: string, categoryLabel: string, reason: string): HousePreferenceSource => ({
  bookId, bookTitle, categoryId, categoryLabel, materialDigest: sha256Hex(`${bookId}/${categoryId}`), decisionId: randomUUID(),
  eligibilityDecisionId: randomUUID(), eligibility: 'house', operationalScope: 'ordinary-production', disposition: 'rejected', reason,
  attribution: { peopleVersion: 0, authors: [], editors: [] }, quality: NO_EDIT_QUALITY });
const withPreferences = <T>(run: (preferences: HouseReviewPreferenceLedger, db: DatabaseSync) => T): T => {
  const db = new DatabaseSync(storeOf(otherRoot));
  try { return run(new HouseReviewPreferenceLedger(db), db); } finally { db.close(); }
};

function verifyMergedPreferences(excludedId: string, comparisonId: string): { typos: string; style: string } {
  return withPreferences((preferences) => {
    const scope = 'ordinary-production';
    expect(preferences.history(scope)).toEqual([]);
    const version = preferences.rebuild(scope, [
      preferenceSource(excludedId, '学习排除图书', 'typos-and-usage', '错别字与规范用语', '保留作者用字'),
      preferenceSource(comparisonId, '学习恢复图书', 'style-and-format', '体例与格式', '体例从旧')])!;
    const line = (categoryId: string) => version.lines.find((entry) => entry.categoryId === categoryId)!;
    expect(line('typos-and-usage').sources.map((source) => source.bookId)).toEqual([excludedId]);
    expect(line('style-and-format').sources.map((source) => source.bookId)).toEqual([comparisonId]);
    expect(preferences.use(scope, comparisonId, 'style-and-format')).toMatchObject({
      versionId: version.versionId, lines: [line('style-and-format').text], sourceCount: 1 });
    // #1408: a category review also recalls the house's cross-category style line, never the excluded Book's own typos line.
    expect(preferences.use(scope, comparisonId, 'typos-and-usage')).toMatchObject({
      versionId: version.versionId, lines: [line('style-and-format').text], sourceCount: 1 });
    expect(preferences.use(scope, excludedId, 'style-and-format')).toBeNull();
    return { typos: line('typos-and-usage').text, style: line('style-and-format').text };
  });
}

describe('Book learning controls across database merge (#1115)', () => {
  it('exports, merges and reopens exclusions without granting capture or memory use, while a restored comparison Book works', async () => {
    const { excluded, comparison, excludedSignal, comparisonSignal, materialSignal, packagePath,
      sourceControls, sourceSignals, destinationSignals, localBookId, localMaterialKey } = await learningMergeFixture();
    let target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      const projection = learning(target);
      expect(projection.enabled).toBe(true);
      expect(projection.excludedBooks.map((book) => book.bookId).sort()).toEqual([localBookId, excluded.bookId].sort());
      expect(projection.signals.find((signal) => signal.signalId === excludedSignal.signalId)).toMatchObject({
        ...excludedSignal, currentEligibility: 'excluded' });
      expect(projection.signals.find((signal) => signal.signalId === comparisonSignal.signalId)?.currentEligibility).toBe('house');
      expect(projection.signals.find((signal) => signal.signalId === materialSignal.signalId)?.currentEligibility).toBe('excluded');
      expect(projection.items).toEqual([]); // House memory does not travel with its Book-owned source.
      expect(projection.controlEntries).toBe(8);
      expect(projection.signals).toEqual(expect.arrayContaining([...destinationSignals, ...sourceSignals.map((signal) => expect.objectContaining(signal))]));
      expect(projection.excludedMaterials).toContainEqual({ bookId: localBookId, materialKey: localMaterialKey });
      const memory = (signalId: string) => target.createEditorialMemory({ clientMemoryId: randomUUID(), signalId,
        title: '合并后记忆', editorialDimension: '语言', confidence: 0.5 });
      const refusal = (signalId: string): unknown => { try { memory(signalId); return null; } catch (error) { return code(error); } };
      expect(refusal(excludedSignal.signalId)).toBe('EDITORIAL_LEARNING_INVALID');
      expect(refusal(materialSignal.signalId)).toBe('EDITORIAL_LEARNING_INVALID');
      memory(comparisonSignal.signalId);
      expect(learning(target).items[0]!.usable).toBe(true);
      learningDecision(target, excluded);
      expect(learning(target).signals).toHaveLength(4);
      learningDecision(target, comparison);
      expect(learning(target).signals).toHaveLength(5);
      expect((await target.inspectDatabaseReplacements()).replacements[0]).toMatchObject({ kind: 'merge', outcome: 'applied', mergedCount: 2 });
      const again = await target.inspectDatabaseImport(packagePath);
      expect(code(await target.prepareDatabaseMerge(again.previewId, LATER).catch((error: unknown) => error))).toBe('DATABASE_MERGE_NOTHING');
      const beforeRestart = learning(target);
      target.markCleanShutdown(); target.close();
      target = await EditorialStore.open(otherRoot, roots.codeRoot);
      expect(learning(target)).toEqual(beforeRestart);
      await withStore(roots.dataRoot, (source) => expect(learningControls(source)).toEqual(sourceControls));
      target.markCleanShutdown();
    } finally { target.close(); }

    const scope = 'ordinary-production';
    const merged = verifyMergedPreferences(excluded.bookId, comparison.bookId);
    // Restoring the imported Book after its carried history lets the same line be used: the carried exclusion was the refusal.
    target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      excludeBook(target, excluded.bookId, false);
      expect(learning(target).excludedBooks.map((book) => book.bookId)).not.toContain(excluded.bookId);
      target.markCleanShutdown();
    } finally { target.close(); }
    // The category's own line leads the house's cross-category one (ADR 0109 §3).
    withPreferences((preferences) => expect(preferences.use(scope, comparison.bookId, 'typos-and-usage')?.lines).toEqual([merged.typos, merged.style]));
  }, 180_000);

  it('takes only selected new Books, never switches or already-present Book controls, and retains multi-hop provenance', async () => {
    let source = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    const present = emptyBook(source, '已有图书');
    const selected = emptyBook(source, '所选图书');
    const unselected = emptyBook(source, '未选图书');
    source.markCleanShutdown(); source.close();
    let target = await EditorialStore.open(otherRoot, roots.codeRoot); target.markCleanShutdown(); target.close();
    withAttached(otherRoot, roots.dataRoot, (db) => mergeBooks(db, [present], { source: roots.dataRoot, target: otherRoot }));
    source = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    excludeBook(source, present, true); excludeBook(source, selected, true); excludeBook(source, unselected, true);
    learningSwitch(source, true); source.markCleanShutdown(); source.close();
    target = await EditorialStore.open(otherRoot, roots.codeRoot);
    excludeBook(target, present, false); learningSwitch(target, false); target.markCleanShutdown(); target.close();
    const before = learningRows(otherRoot);
    withAttached(otherRoot, roots.dataRoot, (db) => mergeBooks(db, [selected], { source: roots.dataRoot, target: otherRoot }));
    target = await EditorialStore.open(otherRoot, roots.codeRoot);
    expect(learning(target)).toMatchObject({ enabled: false, controlEntries: 3, excludedBooks: [{ bookId: selected, title: '所选图书' }] });
    target.markCleanShutdown(); target.close();
    expect(learningRows(otherRoot).slice(0, 2)).toEqual(before);
    const thirdRoot = join(dirname(otherRoot), 'third-data');
    const third = await EditorialStore.open(thirdRoot, roots.codeRoot); third.markCleanShutdown(); third.close();
    withAttached(thirdRoot, otherRoot, (db) => mergeBooks(db, [selected], { source: otherRoot, target: thirdRoot }));
    const carried = learningRows(thirdRoot)[0]!;
    const firstHop = learningRows(otherRoot)[2]!;
    const origin = learningRows(roots.dataRoot).find((row) => row.book_id === selected)!;
    const provenance = JSON.parse(String(carried.canonical_json)).importedFrom;
    expect(provenance.sha256).toBe(firstHop.sha256);
    expect(canonicalJson(provenance.record)).toBe(firstHop.canonical_json);
    expect(provenance.record.importedFrom.sha256).toBe(origin.sha256);
    expect(canonicalJson(provenance.record.importedFrom.record)).toBe(origin.canonical_json);
    const reopened = await EditorialStore.open(thirdRoot, roots.codeRoot);
    try { expect(learning(reopened)).toMatchObject({ enabled: true, excludedBooks: [{ bookId: selected, title: '所选图书' }] }); }
    finally { reopened.close(); }
  });

  it('adds each hop’s source once, so a long merge chain grows linearly and still verifies back to the editor’s entry', () => {
    const bookId = randomUUID();
    const hops = 12;
    const sizes: number[] = [];
    let first: Record<string, import('node:sqlite').SQLOutputValue> | undefined;
    for (let hop = 0; hop <= hops; hop += 1) {
      const db = new DatabaseSync(join(dirname(otherRoot), `controls-hop-${hop}.sqlite`));
      try {
        db.exec(`CREATE TABLE books (book_id TEXT PRIMARY KEY); ${EDITORIAL_LEARNING_SCHEMA_SQL.editorial_learning_controls}`);
        db.prepare('INSERT INTO books VALUES (?)').run(bookId);
        if (hop === 0) new EditorialLearningLedger(db).change({ kind: 'book', bookId, excluded: true, expectedEntries: 0 });
        else {
          db.prepare('ATTACH DATABASE ? AS src').run(join(dirname(otherRoot), `controls-hop-${hop - 1}.sqlite`));
          expect(importBookLearningControls(db, (id) => id === bookId)).toBe(1);
          db.exec('DETACH DATABASE src');
        }
        const [row] = db.prepare('SELECT * FROM editorial_learning_controls').all();
        first ??= row;
        sizes.push(Buffer.byteLength(String(row!.canonical_json)));
        expect([...new EditorialLearningLedger(db).controls().excludedBooks]).toEqual([bookId]);
        if (hop === hops) {
          let origin = JSON.parse(String(row!.canonical_json));
          for (let step = 0; step < hops; step += 1) origin = origin.importedFrom.record;
          expect(canonicalJson(origin)).toBe(first!.canonical_json);
        }
      } finally { db.close(); }
    }
    // Escaped text would double every hop (seven megabytes at sixteen); an embedded record adds the same bytes each time.
    expect(new Set(sizes.slice(1).map((size, index) => size - sizes[index]!)).size).toBe(1);
  });

  it.each(['digest', 'gap', 'provenance', 'provenance-digest', 'collision', 'destination'] as const)('fails closed and rolls back Book/control rows for %s corruption', async (damage) => {
    const source = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    const bookId = emptyBook(source, '待合并图书'); excludeBook(source, bookId, true);
    source.markCleanShutdown(); source.close();
    const target = await EditorialStore.open(otherRoot, roots.codeRoot);
    learningSwitch(target, false); target.markCleanShutdown(); target.close();
    if (damage === 'destination') {
      tamper(otherRoot, 'editorial_learning_controls', (db) => db.exec("UPDATE editorial_learning_controls SET sha256 = printf('%064d', 0)"));
    } else {
      tamper(roots.dataRoot, 'editorial_learning_controls', (db) => {
        const row = db.prepare('SELECT * FROM editorial_learning_controls').get()!;
        const original = JSON.parse(String(row.canonical_json));
        if (damage === 'digest') { db.exec("UPDATE editorial_learning_controls SET sha256 = printf('%064d', 0)"); return; }
        if (damage === 'gap') original.ordinal = 2;
        if (damage === 'collision') original.entryId = learningRows(otherRoot)[0]!.entry_id;
        if (damage === 'provenance') original.importedFrom = {
          record: { ...original, value: false }, sha256: canonicalRecord({ ...original, value: false }).digest };
        if (damage === 'provenance-digest') original.importedFrom = { record: { ...original }, sha256: '0'.repeat(64) };
        const changed = canonicalRecord(original);
        db.prepare('UPDATE editorial_learning_controls SET entry_id = ?, ordinal = ?, canonical_json = ?, sha256 = ?')
          .run(original.entryId, original.ordinal, changed.json, changed.digest);
      });
    }
    const before = learningRows(otherRoot);
    expect(() => withAttached(otherRoot, roots.dataRoot, (db) => mergeBooks(db, [bookId], { source: roots.dataRoot, target: otherRoot }))).toThrow();
    expect(learningRows(otherRoot)).toEqual(before);
    expect(learningRows(otherRoot, 'books')).toEqual([]);
    expect(learningRows(otherRoot, 'database_merges')).toEqual([]);
  });

  it('rolls controls, signals and Books back if the receipt cannot commit, then retries once', async () => {
    const source = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    const book = await importBook(source, await compose('原子合并图书', [1, 2]));
    learningDecision(source, book); excludeBook(source, book.bookId, true);
    const packagePath = await exportedFrom(source, 'atomic-learning.ai7db');
    source.markCleanShutdown(); source.close();
    const target = await EditorialStore.open(otherRoot, roots.codeRoot);
    learningSwitch(target, false);
    await target.prepareDatabaseMerge((await target.inspectDatabaseImport(packagePath)).previewId, T);
    target.markCleanShutdown(); target.close();
    const before = learningRows(otherRoot);
    const staging = replacementStagingFor(otherRoot);
    const intent = JSON.parse(await readFile(join(staging, 'intent.json'), 'utf8')) as { json: string };
    const prepared = parseCanonicalJson(intent.json) as ReplacementIntent;
    const listed = { ...prepared.mergeBooks!, path: join(staging, MERGING_BOOKS_FILE) };
    saveStoreFiles(otherRoot, join(staging, 'store-before'));
    expect(() => mergeIntoStoreFile(otherRoot, join(staging, 'incoming'), listed, (db) => {
      expect(db.prepare('SELECT count(*) n FROM editorial_learning_controls').get()!.n).toBe(2);
      writeMergeReceipt(db, prepared, T);
      throw new Error('TEST_RECEIPT_ROLLBACK');
    })).toThrow('TEST_RECEIPT_ROLLBACK');
    expect(learningRows(otherRoot)).toEqual(before);
    expect(learningRows(otherRoot, 'learning_signals')).toEqual([]);
    expect(learningRows(otherRoot, 'books')).toEqual([]);
    expect(learningRows(otherRoot, 'database_merges')).toEqual([]);
    expect(mergeIntoStoreFile(otherRoot, join(staging, 'incoming'), listed, (db) => writeMergeReceipt(db, prepared, T))).toBe('merged');
    expect(learningRows(otherRoot)).toHaveLength(2);
    expect(mergeIntoStoreFile(otherRoot, join(staging, 'incoming'), listed)).toBe('already');
    expect(learningRows(otherRoot)).toHaveLength(2);
    const reopened = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      expect(learning(reopened)).toMatchObject({ enabled: false, controlEntries: 2,
        excludedBooks: [{ bookId: book.bookId, title: '原子合并图书' }] });
      expect((await reopened.inspectDatabaseReplacements()).replacements[0]).toMatchObject({ outcome: 'applied', mergedCount: 1 });
    } finally { reopened.close(); }
  }, 120_000);
});

describe('a Book’s own choices about the built-in content across a merge (#1882; ADR 0079 §1.5)', () => {
  type Choice = { bookId: string | null; groupId: 'K01' | 'K02' | 'K03' | 'K04'; action: 'enable' | 'disable' | 'withdraw'; ruleId?: string | null; reason: string };
  const content = (store: EditorialStore, bookId: string | null) => store.wholeReview('inspectEditorialContent', { bookId }, false);
  const choose = async (store: EditorialStore, { bookId, groupId, action, ruleId = null, reason }: Choice): Promise<void> => {
    const { sequence } = await content(store, bookId);
    await store.wholeReview('chooseEditorialContent', { bookId, groupId, version: 1, ruleId, action, reason, expectedSequence: sequence }, false);
  };
  const events = (root: string) => withDatabase(root, (db) => db.prepare('SELECT * FROM editorial_content_events ORDER BY sequence').all().map((row) => ({ ...row })));
  const withDatabase = <T>(root: string, run: (db: DatabaseSync) => T): T => { const db = new DatabaseSync(storeOf(root)); try { return run(db); } finally { db.close(); } };
  const close = (store: EditorialStore): void => { store.markCleanShutdown(); store.close(); };
  const state = async (store: EditorialStore, bookId: string | null, groupId: string) => (await content(store, bookId)).groups.find((group) => group.groupId === groupId)!.state;

  /** Two Books with interleaved choices beside the source house's own, and a destination with house choices of its own. */
  async function twoHouses() {
    const source = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    const selected = emptyBook(source, '所选图书'), unselected = emptyBook(source, '未选图书');
    const ruleId = (await content(source, null)).groups.find((group) => group.groupId === 'K01')!.rules[0]!.ruleId;
    await choose(source, { bookId: null, groupId: 'K02', action: 'disable', reason: '来源本社停用' });
    await choose(source, { bookId: selected, groupId: 'K04', action: 'disable', reason: '本书停用时序规则' });
    await choose(source, { bookId: unselected, groupId: 'K01', action: 'disable', reason: '另一本书停用' });
    await choose(source, { bookId: selected, groupId: 'K01', action: 'disable', ruleId, reason: '本书停用一条' });
    await choose(source, { bookId: selected, groupId: 'K03', action: 'enable', reason: '本书要用' });
    await choose(source, { bookId: null, groupId: 'K04', action: 'withdraw', reason: '来源本社撤回' });
    const target = await EditorialStore.open(otherRoot, roots.codeRoot);
    const local = emptyBook(target, '本机图书');
    await choose(target, { bookId: null, groupId: 'K03', action: 'withdraw', reason: '本机本社撤回' });
    await choose(target, { bookId: local, groupId: 'K02', action: 'disable', reason: '本机图书停用' });
    return { source, target, selected, unselected, local, ruleId };
  }

  it('brings the selected Book’s choices as the same events after the local ones, and lets no import touch the house', async () => {
    const { source, target, selected, unselected, local, ruleId } = await twoHouses();
    const packagePath = await exportedFrom(source, 'content-choices.ai7db');
    close(source);
    await target.prepareDatabaseMerge((await target.inspectDatabaseImport(packagePath)).previewId, T);
    close(target);
    const before = events(otherRoot), origin = events(roots.dataRoot);
    let opened = await EditorialStore.open(otherRoot, roots.codeRoot);
    // The public merge takes every Book of the package; each keeps its own order, and the two source house rows stay where they were.
    const carried = origin.filter((event) => event.book_id !== null);
    expect(events(otherRoot)).toEqual([...before, ...carried.map((event, at) => ({ ...event, sequence: before.length + at + 1 }))]);
    expect(await Promise.all([state(opened, selected, 'K04'), state(opened, unselected, 'K01'), state(opened, local, 'K02'), state(opened, null, 'K02'), state(opened, null, 'K04')])).toEqual(['disabled', 'disabled', 'disabled', 'ready', 'ready']);
    expect((await content(opened, selected)).groups.find((group) => group.groupId === 'K01')!.rules.find((rule) => rule.ruleId === ruleId)).toMatchObject({ enabled: false, decidedBy: 'book' });
    // The Book asked for K03 there; what this house withdrew stays withdrawn for it as well.
    expect([await state(opened, selected, 'K03'), await state(opened, null, 'K03')]).toEqual(['withdrawn', 'withdrawn']);
    // The joined ledger goes on as one: the next choice here follows it, also after a reopen.
    await choose(opened, { bookId: selected, groupId: 'K04', action: 'enable', reason: '在本机重新启用' });
    close(opened);
    opened = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      expect(await state(opened, selected, 'K04')).toBe('ready');
      expect(events(otherRoot).map((event) => event.sequence)).toEqual(Array.from({ length: before.length + carried.length + 1 }, (_, at) => at + 1));
    } finally { close(opened); }
  }, 120_000);

  it('takes nothing of a Book that was not chosen, and puts every row back when the source’s or this ledger’s record is damaged', async () => {
    const { source, target, selected } = await twoHouses();
    close(source); close(target);
    const before = events(otherRoot), books = () => withDatabase(otherRoot, (db) => Number(db.prepare('SELECT count(*) n FROM books').get()!.n)), had = books();
    const merge = () => withAttached(otherRoot, roots.dataRoot, (db) => mergeBooks(db, [selected], { source: roots.dataRoot, target: otherRoot }));
    const damage = (root: string, sql: string) => {
      const kept = events(root);
      tamper(root, 'editorial_content_events', (db) => db.exec(sql));
      expect(merge).toThrow();
      expect(books()).toBe(had);
      tamper(root, 'editorial_content_events', (db) => { db.exec('DELETE FROM editorial_content_events'); const put = db.prepare('INSERT INTO editorial_content_events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'); for (const row of kept) put.run(...Object.values(row) as never[]); });
    };
    damage(roots.dataRoot, 'DELETE FROM editorial_content_events WHERE sequence = 3');
    damage(otherRoot, 'UPDATE editorial_content_events SET sequence = 9 WHERE sequence = 2');
    // The same event already here under another Book is a conflict, never a second copy or a replacement.
    damage(otherRoot, `UPDATE editorial_content_events SET event_id = '${String(events(roots.dataRoot)[1]!.event_id)}' WHERE sequence = 2`);
    expect(events(otherRoot)).toEqual(before);
    merge();
    expect(events(otherRoot).slice(before.length).map((event) => [event.book_id, event.reason])).toEqual([[selected, '本书停用时序规则'], [selected, '本书停用一条'], [selected, '本书要用']]);
    expect(events(otherRoot).slice(0, before.length)).toEqual(before);
    // Once here, the Book is this data's own: asking again takes nothing twice and changes nothing.
    const merged = events(otherRoot);
    expect(merge).toThrow('已在本机');
    expect([events(otherRoot), books()]).toEqual([merged, had + 1]);
  }, 120_000);

  it('still merges two libraries from before these choices existed, and reads their Book as having made none', async () => {
    const source = await EditorialStore.open(roots.dataRoot, roots.codeRoot), selected = emptyBook(source, '旧库图书');
    close(source); close(await EditorialStore.open(otherRoot, roots.codeRoot));
    // A merge waiting through an upgrade runs before either store is brought forward.
    for (const root of [roots.dataRoot, otherRoot]) expect(withDatabase(root, (db) => asEarlierRevision(db, 121))).toContain('editorial_content_events');
    withAttached(otherRoot, roots.dataRoot, (db) => mergeBooks(db, [selected], { source: roots.dataRoot, target: otherRoot }));
    const opened = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      expect([titles(opened), events(otherRoot), (await content(opened, selected)).sequence]).toEqual([['旧库图书'], [], 0]);
      await choose(opened, { bookId: selected, groupId: 'K04', action: 'disable', reason: '升级后第一次选择' });
      expect(await state(opened, selected, 'K04')).toBe('disabled');
    } finally { close(opened); }
  }, 120_000);
});

describe('confirmed authors and editors across a merge (#1934; ADR 0116 §5)', () => {
  const EVENTS = 'person_identity_events';
  const people = (store: EditorialStore, title: string, name: string): string => {
    const bookId = emptyBook(store, title);
    store.updateBookPeople({ bookId, expectedVersion: 0, authors: [name], editors: [], related: [] });
    return bookId;
  };
  const act = (store: EditorialStore, bookId: string, name: string, change: BookPersonChange) =>
    store.personIdentity('changeBookPerson', { bookId, role: 'author', name, basis: store.personIdentity('inspectBookPersons', { bookId }).basis, change });
  const personOf = (root: string, bookId: string) => { const db = new DatabaseSync(storeOf(root)); try { const found = readBookPerson(db, { bookId, role: 'author' }); return found.state === 'confirmed' ? found.personId : found.state; } finally { db.close(); } };

  /** Source: 甲 and 乙 confirmed apart then merged, 丙 told apart from them. Destination: its own confirmed person of the same name. */
  async function twoLibraries() {
    const ids = await withStore(roots.dataRoot, (store) => {
      const [a, b, c] = ['来源甲', '来源乙', '来源丙'].map((title) => people(store, title, '周一')) as [string, string, string];
      for (const bookId of [a, b]) act(store, bookId, '周一', { kind: 'confirm', same: null });
      act(store, a, '周一', { kind: 'merge', same: { bookId: b, name: '周一' } });
      act(store, c, '周一', { kind: 'distinguish', other: { bookId: a, name: '周一' } });
      return { a, b, c };
    });
    const local = await withStore(otherRoot, (store) => { const bookId = people(store, '本机书', '周一'); act(store, bookId, '周一', { kind: 'confirm', same: null }); return bookId; });
    return { ...ids, local };
  }

  it('brings each Book’s person with the merges between them, and joins nobody here by an equal name', async () => {
    const { a, b, c, local } = await twoLibraries(), packagePath = await withStore(roots.dataRoot, (store) => exportedFrom(store, 'people.ai7db'));
    const here = personOf(otherRoot, local);
    await withStore(otherRoot, async (store) => { await store.prepareDatabaseMerge((await store.inspectDatabaseImport(packagePath)).previewId, T); });
    await withStore(otherRoot, (store) => {
      expect([personOf(otherRoot, a), personOf(otherRoot, b), personOf(otherRoot, c), personOf(otherRoot, local)]).toEqual([personOf(roots.dataRoot, a), personOf(roots.dataRoot, a), personOf(roots.dataRoot, c), here]);
      expect(new Set([personOf(otherRoot, a), personOf(otherRoot, c), here]).size).toBe(3);
      const { candidates } = store.personIdentity('inspectBookPersons', { bookId: a }).signatures[0]!;
      expect(Object.fromEntries(candidates.map((entry) => [entry.bookTitle, entry.relation]))).toEqual({ 来源乙: 'same', 来源丙: 'different', 本机书: 'open' });
      // The merge that came along is the editor's to undo here too.
      const { merges } = store.personIdentity('inspectPersonProfile', { bookId: a, role: 'author', name: '周一' });
      act(store, a, '周一', { kind: 'undo-merge', mergeId: merges[0]!.mergeId });
      expect(personOf(otherRoot, b)).not.toBe(personOf(otherRoot, a));
    });
  }, 120_000);

  it('leaves the house’s word about a Book that was not chosen behind, and still merges libraries from before these records', async () => {
    const { b, c, local } = await twoLibraries(), here = personOf(otherRoot, local);
    const merge = (bookId: string) => withAttached(otherRoot, roots.dataRoot, (db) => mergeBooks(db, [bookId], { source: roots.dataRoot, target: otherRoot }));
    merge(c);
    expect([personOf(otherRoot, c), personOf(otherRoot, local), learningRows(otherRoot, EVENTS)]).toEqual([personOf(roots.dataRoot, c), here, []]);
    // 乙 alone still stands for the person it was merged into, so a later Book of that person finds it.
    merge(b);
    expect([personOf(otherRoot, b), learningRows(otherRoot, EVENTS).map((row) => row.kind)]).toEqual([personOf(roots.dataRoot, b), ['merge']]);
    // 乙 is here already. A merge made there since, with someone only now arriving, joins nobody to them.
    const later = await withStore(roots.dataRoot, (store) => {
      const bookId = people(store, '来源丁', '周一');
      act(store, bookId, '周一', { kind: 'confirm', same: null });
      act(store, b, '周一', { kind: 'merge', same: { bookId, name: '周一' } });
      return bookId;
    });
    expect(personOf(roots.dataRoot, later)).toBe(personOf(roots.dataRoot, b));
    merge(later);
    expect(personOf(otherRoot, later)).not.toBe(personOf(otherRoot, b));
    for (const root of [roots.dataRoot, otherRoot]) { const db = new DatabaseSync(storeOf(root)); try { expect(asEarlierRevision(db, 123)).toContain('book_person_links'); } finally { db.close(); } }
    const old = await withStoreRows(roots.dataRoot, (db) => String(db.prepare("SELECT book_id FROM books WHERE title = '来源甲'").get()!.book_id));
    merge(old);
    expect(await withStore(otherRoot, (store) => store.personIdentity('inspectBookPersons', { bookId: old }).signatures.map((entry) => [entry.name, entry.state]))).toEqual([['周一', 'unlinked']]);
  }, 120_000);

  it('keeps every confirmed person through an export and a whole replacement', async () => {
    const { a, b, c, local } = await twoLibraries(), before = [a, b, c].map((bookId) => personOf(roots.dataRoot, bookId));
    const packagePath = await withStore(roots.dataRoot, (store) => exportedFrom(store, 'whole.ai7db'));
    await withStore(otherRoot, async (store) => { await store.prepareDatabaseReplacement((await store.inspectDatabaseImport(packagePath)).previewId, T); });
    await withStore(otherRoot, (store) => {
      expect([a, b, c].map((bookId) => personOf(otherRoot, bookId))).toEqual(before);
      expect(store.personIdentity('inspectPersonProfile', { bookId: b, role: 'author', name: '周一' }).books.map((book) => book.bookTitle)).toEqual(['来源甲', '来源乙']);
      expect(() => store.personIdentity('inspectBookPersons', { bookId: local })).toThrow('图书不存在');
    });
  }, 120_000);
});

describe('本书例外与指导 across database merge (#1990)', () => {
  const create = (store: EditorialStore, bookId: string | null, text: string, actionId = randomUUID()) =>
    store.recordLearningSupervision({ operation: 'create', actionId, text, targets: [], categoryId: 'typos-and-usage',
      scope: bookId === null ? { kind: 'house' } : { kind: 'book', bookId }, effect: 'guide' });

  it('takes one Book rule of two directives, preserving local house rules and the source archive on a repeat', async () => {
    const { path, bookId, rule } = await withStore(roots.dataRoot, async source => {
      const bookId = emptyBook(source, TITLE);
      create(source, null, '来源全社用语');
      const rule = create(source, bookId, '本书保留方言').directives.find(entry => entry.scope.kind === 'book')!;
      return { path: await exportedFrom(source, 'preferences.ai7db'), bookId, rule };
    });
    const bytes = sha256Hex(await readFile(path));
    const local = await withStore(otherRoot, target => create(target, null, '本机全社用语'));
    await prepareMerge(path);
    await withStore(otherRoot, async target => {
      const { directives } = target.inspectGlobalAgent();
      expect(directives).toHaveLength(2);
      expect(directives).toContainEqual(local.directives[0]);
      expect(directives).toContainEqual(expect.objectContaining({ directiveId: rule.directiveId, actionId: rule.actionId }));
      expect(target.inspectHouseReviewPreference().current?.lines.map(line => [line.bookId, line.text]))
        .toEqual([[null, '本机全社用语'], [bookId, '本书保留方言']]);
      const preview = await target.inspectDatabaseImport(path);
      await expect(target.prepareDatabaseMerge(preview.previewId, T)).rejects.toMatchObject({ code: 'DATABASE_MERGE_NOTHING' });
      expect(target.inspectGlobalAgent().directives).toEqual(directives);
    });
    expect(sha256Hex(await readFile(path))).toBe(bytes);
  });

  it('replays corrections and guidance only for the selected Book', async () => {
    const bookId = await withStore(roots.dataRoot, source => {
      const bookId = emptyBook(source, TITLE);
      create(source, emptyBook(source, '他书'), '他书专属');
      const { itemId, revisionId, categoryId } = create(source, bookId, '旧说法').items.find(item => item.bookId === bookId)!;
      const scope = { kind: 'book' as const, bookId };
      source.recordLearningSupervision({ operation: 'correct', categoryId, scope, effect: 'guide', text: '修订说法', targets: [{ itemId, revisionId }] });
      source.recordLearningSupervision({ operation: 'supervise', categoryId, scope, effect: 'guide', text: '留意口语', targets: [] });
      return bookId;
    });
    await withStore(otherRoot, target => create(target, null, '本机全社用语'));
    withAttached(otherRoot, roots.dataRoot, db => mergeBooks(db, [bookId], { source: roots.dataRoot, target: otherRoot }));
    await withStore(otherRoot, target => {
      const global = target.inspectGlobalAgent();
      expect(global.items.map(item => item.text).sort()).toEqual(['本机全社用语', '修订说法'].sort());
      expect(global.directives).toHaveLength(4);
      expect(global.directives).toContainEqual(expect.objectContaining({ scope: { kind: 'book', bookId }, text: '留意口语' }));
    });
  });

  it('leaves the target intact if the new backup goes missing before restart (#1994)', async () => {
    const path = await emptyBookPackage([TITLE]);
    await withStore(otherRoot, target => emptyBook(target, '本地原书'));
    await prepareMerge(path);
    await rm(join(`${otherRoot}-backups`, preMergeBackupFileName(T)));
    await withStore(otherRoot, async target => {
      expect(titles(target)).toEqual(['本地原书']);
      expect((await target.inspectDatabaseReplacements()).replacements[0]).toMatchObject({ outcome: 'failed', backupPresent: false });
    });
  });

  it.each([
    '3cca32be5ab30a8cdb95d649ac7bd158cf772cfe', // 0.8.1 Alpha trial
    'c13a5881cdd6f4140694a4a211596cddc0b0b8b8', // also includes the history-reader repair
  ])('repairs only missing directions from the exact archive after a real 0.8.1 merge, once (#1994, %s)', async revision => {
    const { bookId, original, changed } = await withStore(roots.dataRoot, async source => {
      const bookId = emptyBook(source, TITLE);
      create(source, bookId, '原包本书例外');
      create(source, null, '原包全社设置');
      const original = await exportedFrom(source, 'original.ai7db');
      create(source, bookId, '另一份导出的例外');
      return { bookId, original, changed: await exportedFrom(source, 'changed.ai7db') };
    });
    const digest = sha256Hex(await readFile(original));
    const openPrevious = await legacySampleService(otherRoot, roots.codeRoot, revision);
    const previous = await openPrevious(otherRoot);
    try { await previous.prepareDatabaseMerge((await previous.inspectDatabaseImport(original)).previewId, T); }
    finally { previous.close(); }
    const merged = await openPrevious(otherRoot);
    try {
      expect(merged.inspectGlobalAgent().directives).toEqual([]);
      create(merged, bookId, '合并后新写的例外');
    } finally { merged.close(); }
    await withStore(otherRoot, async target => {
      const other = await target.inspectDatabaseImport(changed);
      expect(other.bookPreferences).toEqual({ total: 2, missing: 0, unmatched: 2, repairBooks: 0 });
      await expect(target.prepareDatabaseMerge(other.previewId, LATER)).rejects.toMatchObject({ code: 'DATABASE_MERGE_NOTHING' });
      const preview = await target.inspectDatabaseImport(original);
      expect(preview.bookPreferences).toEqual({ total: 1, missing: 1, unmatched: 0, repairBooks: 1 });
      expect(preview.books).toMatchObject([{ bookId, status: 'present', missingPreferences: 1 }]);
      const prepared = await target.prepareDatabaseMerge(preview.previewId, LATER);
      expect(prepared.pending).toMatchObject({ repairOnly: true, backupFileName: preMergeBackupFileName(LATER) });
      create(target, null, '准备后新写的全社设置');
    });
    await withStore(otherRoot, async target => {
      expect(target.listBooks(null).items.map(book => book.bookId)).toEqual([bookId]);
      expect(target.inspectHouseReviewPreference().current!.lines.map(line => line.text).sort())
        .toEqual(['合并后新写的例外', '准备后新写的全社设置', '原包本书例外'].sort());
      const again = await target.inspectDatabaseImport(original);
      expect(again.bookPreferences).toMatchObject({ missing: 0, repairBooks: 0 });
      await expect(target.prepareDatabaseMerge(again.previewId, LATER)).rejects.toMatchObject({ code: 'DATABASE_MERGE_NOTHING' });
      expect(target.inspectGlobalAgent().directives).toHaveLength(3);
    });
    expect(sha256Hex(await readFile(original))).toBe(digest);
  }, 120_000);

  it.each(['same title', 'action conflict', 'outside reference'])('refuses %s before any Book or instruction commits', async cause => {
    const action = randomUUID();
    const path = await withStore(roots.dataRoot, async source => {
      const bookId = emptyBook(source, TITLE);
      create(source, bookId, '本书专属', action);
      if (cause === 'outside reference') {
        const { itemId, revisionId, categoryId } = create(source, null, '全社用语').items.find(item => item.bookId === null)!;
        source.recordLearningSupervision({ operation: 'supervise', categoryId, scope: { kind: 'book', bookId },
          effect: 'guide', text: '指导引用全社用语', targets: [{ itemId, revisionId }] });
      }
      return exportedFrom(source, 'conflicts.ai7db');
    });
    await withStore(otherRoot, async target => {
      if (cause === 'same title') emptyBook(target, TITLE);
      const before = create(target, null, '本机全社用语', cause === 'action conflict' ? action : randomUUID());
      const preview = await target.inspectDatabaseImport(path);
      expect(preview.mergeRefusal).toContain('本书例外');
      await expect(target.prepareDatabaseMerge(preview.previewId, T)).rejects.toMatchObject({ code: 'DATABASE_MERGE_PREFERENCE_CONFLICT' });
      expect(target.inspectGlobalAgent()).toMatchObject({ books: before.books, directives: before.directives });
      expect((await target.inspectDatabaseReplacements()).pending).toBeNull();
    });
  });
});

describe('只导入其中的图书 over the store', () => {
  it('keeps a Task Intent draft when its Book is merged', async () => {
    const source = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    const bookId = emptyBook(source, '任务草稿合并');
    const draft = source.saveTaskIntentDraft({ bookId, draftId: null, expectedOrdinal: null, origin: 'composer-book', goal: '审阅本书', target: { kind: 'book' }, outcomeClass: 'review' });
    let path: string;
    try { path = await exportedFrom(source, 'drafts-merge.ai7db'); } finally { source.close(); }
    let target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try { const preview = await target.inspectDatabaseImport(path); await target.prepareDatabaseMerge(preview.previewId, T); }
    finally { target.close(); }
    target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try { expect(target.inspectTaskIntentDrafts({ bookId, draftId: draft.draftId }).drafts[0]!.version).toEqual(draft.version); }
    finally { target.close(); }
  });

  it('selected policy profile merge preserves exact frozen Book metadata without importing House authority', async () => {
    const fixture = await loadModelFixture(join(roots.codeRoot, 'tests/fixtures/model'), 'sample1-factual-authored');
    const control = { induceUnprovableReconciliation: false, persistLegacyReviewedDraft: false, induceReimportProofTamper: false,
      induceAbandonObjectRemovalFailure: false, interruptAfterAbandonObjectRemoval: false,
      baselineAnalysisRoute: { fixtureIdentity: fixture.identity, fixtureSha256: fixture.sha256, fixtureLineage: fixture.lineage } };
    let source = await EditorialStore.open(roots.dataRoot, roots.codeRoot, control);
    const book = await importSample1Book(source, roots.codeRoot, '合成本地策略合并图书');
    await pinEditorialWorkspaceProfileRevision2(source, book.bookId);
    recordMissingCredentialConnection(source, '来源本社合成连接');
    source.recordLearningSupervision({ operation: 'create', targets: [], scope: { kind: 'house' },
      categoryId: 'typos-and-usage', text: '来源本社的合成偏好。', effect: 'guide' });
    const policy = await resolveSourceCheckoutLaunchPolicy(roots.codeRoot);
    let work = source.createFactualReviewPreparationWork(book.bookId, FACTUAL_REVIEW_TASK_GOAL, policy);
    while (!work.done) work = source.advanceFactualReviewPreparationWork(work.workId!);
    const original = work.projection!.providerResolutionPlan!;
    expect(original.selectedPolicyIdentity).toEqual(policy.selectedPolicyIdentity);
    expect(original.localFixtureProfile).toBeUndefined();
    const packagePath = await exportedFrom(source, 'selected-policy-merge.ai7db');
    source.close();
    let target = await EditorialStore.open(otherRoot, roots.codeRoot, control);
    recordMissingCredentialConnection(target, '目标本社独立的合成连接');
    target.recordLearningSupervision({ operation: 'create', targets: [], scope: { kind: 'house' },
      categoryId: 'typos-and-usage', text: '目标本社保留的合成偏好。', effect: 'guide' });
    const targetHouse = target.inspectGlobalAgent();
    const preview = await target.inspectDatabaseImport(packagePath);
    expect(preview).toMatchObject({ compatibility: 'compatible', schemaRevision: LATEST_SCHEMA_VERSION, dataVersion: 2 });
    await target.prepareDatabaseMerge(preview.previewId, T);
    target.close();
    target = await EditorialStore.open(otherRoot, roots.codeRoot, control);
    try {
      expect(target.inspectFactualReview(book.bookId).providerResolutionPlan).toEqual(original);
      const global = target.inspectGlobalAgent();
      expect(global.items).toEqual(targetHouse.items);
      expect(global.sourceCandidates).toEqual(targetHouse.sourceCandidates);
      expect(global.history).toEqual(targetHouse.history);
      expect((await target.inspectDatabaseReplacements()).replacements[0]).toMatchObject({ outcome: 'applied', mergedCount: 1 });
    } finally { target.close(); }
    source = await EditorialStore.open(roots.dataRoot, roots.codeRoot, control);
    try { expect(source.inspectFactualReview(book.bookId).providerResolutionPlan).toEqual(original); }
    finally { source.close(); }
  }, 120_000);

  it('previews each Book as the merge would take it, merges at the next open onto the data as it is then, and records it', async () => {
    const source = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    let book: { bookId: string; manuscriptId: string; branchId: string };
    let before: unknown;
    let packagePath: string;
    try {
      book = await richBook(source);
      emptyBook(source, '空白之书');
      before = readings(source, book);
      packagePath = await exportedFrom(source, 'AI7 数据库.ai7db');
    } finally {
      source.close();
    }
    let target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      emptyBook(target, '空白之书');
      const preview = await target.inspectDatabaseImport(packagePath);
      expect(preview.books.map((entry) => [entry.title, entry.status])).toEqual([[TITLE, 'new'], ['空白之书', 'same-title']]);
      expect(preview.mergeNotices).toEqual([]);
      const waiting = await target.prepareDatabaseMerge(preview.previewId, T);
      expect(waiting.pending).toMatchObject({
        kind: 'merge', packageFileName: 'AI7 数据库.ai7db', backupFileName: preMergeBackupFileName(T),
        mergeBooks: [{ title: TITLE, status: 'new' }, { title: '空白之书', status: 'same-title' }], mergeNotices: [],
      });
      const backup = unzipSync(await readFile(join(`${otherRoot}-backups`, preMergeBackupFileName(T))));
      expect(parseCanonicalJson(strFromU8(backup['manifest.json']!))).toMatchObject({ origin: 'pre-merge-backup', contents: { books: 1 } });
      // A change made after the merge was prepared stays: the merge is applied onto the data as it is at the next open.
      emptyBook(target, '准备合并之后');
    } finally {
      target.close();
    }
    target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      expect(titles(target)).toEqual([TITLE, '准备合并之后', '空白之书', '空白之书'].sort());
      expect(readings(target, book)).toEqual(before);
      expect(existsSync(replacementStagingFor(otherRoot))).toBe(false);
      const recorded = await target.inspectDatabaseReplacements();
      expect(recorded).toMatchObject({ pending: null, total: 1, rollBackOf: null });
      expect(recorded.replacements[0]).toMatchObject({
        kind: 'merge', outcome: 'applied', packageFileName: 'AI7 数据库.ai7db', backupFileName: preMergeBackupFileName(T),
        mergedTitles: [TITLE, '空白之书'], backupPresent: true,
      });
      // A file whose Books are all here has nothing to merge.
      const again = await target.inspectDatabaseImport(packagePath);
      expect(again.books.map((entry) => entry.status)).toEqual(['present', 'present']);
      expect(code(await target.prepareDatabaseMerge(again.previewId, LATER).catch((error: unknown) => error))).toBe('DATABASE_MERGE_NOTHING');
      expect(existsSync(replacementStagingFor(otherRoot))).toBe(false);
    } finally {
      target.close();
    }
  }, 180_000);

  it('writes the backup before a merge alone in the backup location, beside 定期自动备份 (Issue #434, S86d restack)', async () => {
    const packagePath = await emptyBookPackage(['空白之书'], 'AI7 数据库.ai7db');
    const tomorrow = new Date(T.getTime() + 25 * 60 * 60 * 1000);
    const target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      await target.setScheduledBackup({ enabled: true, expectedOrdinal: 0 }, T);
      expect(await target.runScheduledBackupIfDue(T)).toBe(true);
      const preview = await target.inspectDatabaseImport(packagePath);
      // While the backup before the merge is being made, a 定期自动备份 check starts nothing: no sweep, no backup.
      const preparing = target.prepareDatabaseMerge(preview.previewId, LATER);
      expect(await target.runScheduledBackupIfDue(tomorrow)).toBe(false);
      expect((await preparing).pending).toMatchObject({ kind: 'merge', backupFileName: preMergeBackupFileName(LATER) });
      // Once it is written, the check runs as ever: a merge keeps what is saved before AI7 starts again, so nothing waits on it.
      expect(target.replacementWaiting()).toBe(false);
      expect(await target.runScheduledBackupIfDue(tomorrow)).toBe(true);
      const names = await readdir(`${otherRoot}-backups`);
      expect([names.includes(preMergeBackupFileName(LATER)), names.filter((name) => name.includes('.partial'))]).toEqual([true, []]);
      target.markCleanShutdown();
    } finally {
      target.close();
    }
  }, 180_000);

  it('leaves the data as it was when the merge cannot finish at the next open, and merges once however it is interrupted', async () => {
    const packagePath = await manuscriptPackage();
    let target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      emptyBook(target, '本机之书');
      await target.prepareDatabaseMerge((await target.inspectDatabaseImport(packagePath)).previewId, T);
    } finally {
      target.close();
    }
    // The files the merged Source Version names are gone from the staged package: the merge cannot finish.
    const incoming = join(replacementStagingFor(otherRoot), 'incoming');
    await rm(join(incoming, 'objects'), { recursive: true, force: true });
    target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      expect(titles(target)).toEqual(['本机之书']);
      // A merge that failed took nothing, and its record names no Book (Issue #434 review).
      expect((await target.inspectDatabaseReplacements()).replacements[0]).toMatchObject({ kind: 'merge', outcome: 'failed', mergedTitles: [], mergedCount: 0 });
      expect(existsSync(replacementStagingFor(otherRoot))).toBe(false);
      // Prepared again, and interrupted after its transaction committed: the next open finds the Book there and merges nothing twice.
      await target.prepareDatabaseMerge((await target.inspectDatabaseImport(packagePath)).previewId, LATER);
    } finally {
      target.close();
    }
    const { staging, intent: prepared, listed } = await pendingMerge();
    saveStoreFiles(otherRoot, join(staging, 'store-before'));
    // Journals beside the package's store are not the package: they are gone before the merge reads it (Issue #434 review).
    const journals = ['-journal', '-wal', '-shm'].map((suffix) => join(staging, 'incoming', 'store', `ai7.sqlite${suffix}`));
    for (const journal of journals) await writeFile(journal, 'not the verified store');
    // The merge commits its receipt with its Books, as the apply's own merge does.
    expect(mergeIntoStoreFile(otherRoot, join(staging, 'incoming'), listed, (db) => writeMergeReceipt(db, prepared, LATER))).toBe('merged');
    expect(journals.filter((journal) => existsSync(journal))).toEqual([]);
    await writeFile(join(staging, 'phase.json'), JSON.stringify('merging'));
    target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      expect(titles(target)).toEqual([TITLE, '本机之书'].sort());
      const recorded = await target.inspectDatabaseReplacements();
      expect(recorded.replacements.map((entry) => [entry.kind, entry.outcome])).toEqual([['merge', 'applied'], ['merge', 'failed']]);
      expect(existsSync(staging)).toBe(false);
      expect((await readdir(`${otherRoot}-backups`)).filter((name) => name.startsWith('AI7 合并前备份 ')).length).toBe(2);
    } finally {
      target.close();
    }
  }, 180_000);
});

async function profileMergeFixture() {
  // J-03's Task is bound to exact `sample1` lineage: the Book is the admitted public input itself, imported whole.
  const launchPolicy = await resolveSourceCheckoutLaunchPolicy(roots.codeRoot);
  const source = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  let bookId: string;
  let profile: unknown;
  let task: unknown;
  let packagePath: string;
  try {
    ({ bookId } = await importBook(source, join(roots.codeRoot, 'SampleBooks', ADMITTED_BASELINE_DOCX)));
    await source.installEditorialWorkspaceProfile(bookId);
    await source.enableEditorialWorkspaceProfile(bookId);
    const credentialReference = randomUUID();
    source.saveModelServiceConnection('主编辑连接', credentialReference, 'needs-attention');
    source.setModelServiceCredentialState(credentialReference, 'missing');
    let progress = source.createTaskAuthorizationPreparationWork(bookId, J03_TASK_GOAL, launchPolicy);
    while (!progress.done) progress = source.advanceTaskAuthorizationPreparationWork(progress.workId!);
    const prepared = progress.projection!;
    source.authorizeTaskAuthorization(bookId, prepared.taskIntent!.taskIntentId, prepared.planEnvelope!.digest);
    profile = await source.inspectEditorialWorkspaceProfile(bookId);
    task = source.inspectTaskAuthorization(bookId);
    expect([(profile as { lifecycle: { state: string } }).lifecycle.state, (task as { state: string }).state]).toEqual(['enabled-for-book', 'authorized']);
    packagePath = await exportedFrom(source, 'AI7 数据库.ai7db');
  } finally {
    source.close();
  }
  return { bookId, profile, task, packagePath };
}

function rewriteOffPageMergeBook(): void {
  const ledger = new DatabaseSync(storeOf(otherRoot));
  try {
    ledger.exec('DROP TRIGGER database_merge_books_no_update');
    ledger.prepare("UPDATE database_merge_books SET title = '丁书' WHERE title = '乙书'").run();
    ledger.exec(DATABASE_MERGE_TRIGGER_SQL.database_merge_books_no_update!);
    // Twenty newer replacement records push it off the page 导入记录 lists: it is verified all the same.
    for (let index = 0; index < MAX_DATABASE_REPLACEMENTS_LISTED; index += 1) {
      const at = new Date(Date.now() + (index + 1) * 60 * 60 * 1000).toISOString();
      const stored = {
        replacementId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`, kind: 'replace', outcome: 'failed',
        packageFileName: `AI7 数据库 ${index}.ai7db`, packageSha256: 'a'.repeat(64), backupFileName: `AI7 替换前备份 ${index}.ai7db`,
        backupSha256: 'b'.repeat(64), preparedAt: at, recordedAt: at, failure: 'changed',
      };
      const record = canonicalRecord({ schema: 'ai7.database-replacement/1', ...stored });
      ledger.prepare(
        `INSERT INTO database_replacements(replacement_id, kind, outcome, package_file_name, package_sha256, backup_file_name, backup_sha256, prepared_at, recorded_at, canonical_json, sha256)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(stored.replacementId, stored.kind, stored.outcome, stored.packageFileName, stored.packageSha256, stored.backupFileName,
        stored.backupSha256, stored.preparedAt, stored.recordedAt, record.json, record.digest);
    }
  } finally {
    ledger.close();
  }
}

describe('what a merge refuses, puts back and brings forward', () => {
  it('refuses a Book whose records reference a Book not chosen', async () => {
    const source = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    let book: { bookId: string };
    let otherId: string;
    try {
      book = await richBook(source);
      otherId = emptyBook(source, '另一本');
    } finally {
      source.close();
    }
    const target = await EditorialStore.open(otherRoot, roots.codeRoot);
    target.close();
    // One of its marks names the other Book.
    tamper(roots.dataRoot, 'editorial_marks', (db) => db.prepare('UPDATE editorial_marks SET book_id = ? WHERE book_id = ?').run(otherId, book.bookId));
    expect(() => withAttached(otherRoot, roots.dataRoot, (db) => mergeBooks(db, [book.bookId], { source: roots.dataRoot, target: otherRoot })))
      .toThrowError(expect.objectContaining({ code: 'DATABASE_MERGE_CROSS_BOOK' }) as unknown as Error);
  }, 180_000);

  it('merges nothing from a staged package that lost records after its preparation, as what waited having changed', async () => {
    const source = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    let packagePath: string;
    try {
      const book = await importBook(source, await compose(TITLE, [1, 2]));
      await importSource(source, book.bookId, await compose('新闻稿初稿', [21, 22]));
      packagePath = await exportedFrom(source, 'AI7 数据库.ai7db');
    } finally {
      source.close();
    }
    let target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      emptyBook(target, '本机之书');
      await target.prepareDatabaseMerge((await target.inspectDatabaseImport(packagePath)).previewId, T);
    } finally {
      target.close();
    }
    // The staged package loses the commits its imports were recorded by, which no foreign key names. What waits is checked
    // again against what the preparation verified before anything merges (Issue #434 review), so nothing is merged.
    const incoming = join(replacementStagingFor(otherRoot), 'incoming');
    tamper(incoming, 'import_commits', (db) => db.exec('DELETE FROM import_commits'));
    target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      expect(titles(target)).toEqual(['本机之书']);
      expect((await target.inspectDatabaseReplacements()).replacements[0]).toMatchObject({ kind: 'merge', outcome: 'failed', failure: 'changed' });
      expect(existsSync(replacementStagingFor(otherRoot))).toBe(false);
    } finally {
      target.close();
    }
  }, 180_000);

  it('puts the store back when the merged data will not open at the next open, and records it as unopenable (Issue #644)', async () => {
    const source = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    let packagePath: string;
    try {
      const book = await importBook(source, await compose(TITLE, [1, 2]));
      await importSource(source, book.bookId, await compose('新闻稿初稿', [21, 22]));
      packagePath = await exportedFrom(source, 'AI7 数据库.ai7db');
    } finally {
      source.close();
    }
    let target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      emptyBook(target, '本机之书');
      await target.prepareDatabaseMerge((await target.inspectDatabaseImport(packagePath)).previewId, T);
    } finally {
      target.close();
    }
    // The merge runs as the apply runs it and commits, with its receipt; then the merged data loses the commits its imports were
    // recorded by, which no foreign key names, and the apply resumes at its open: the data fails the store's own check of its
    // import records, so the store's files go back as they were saved, and the merge is recorded as data that would not open.
    const staging = replacementStagingFor(otherRoot);
    const intent = JSON.parse(await readFile(join(staging, 'intent.json'), 'utf8')) as { json: string };
    const prepared = parseCanonicalJson(intent.json) as ReplacementIntent & { schema: string };
    const listed = { ...prepared.mergeBooks!, path: join(staging, MERGING_BOOKS_FILE) };
    saveStoreFiles(otherRoot, join(staging, 'store-before'));
    expect(mergeIntoStoreFile(otherRoot, join(staging, 'incoming'), listed, (db) => writeMergeReceipt(db, prepared, T))).toBe('merged');
    tamper(otherRoot, 'import_commits', (db) => db.exec('DELETE FROM import_commits'));
    await writeFile(join(staging, 'phase.json'), JSON.stringify('opening-merge'));
    target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      expect(titles(target)).toEqual(['本机之书']);
      expect((await target.inspectDatabaseReplacements()).replacements[0]).toMatchObject({ kind: 'merge', outcome: 'failed', failure: 'unopenable' });
      expect(existsSync(staging)).toBe(false);
    } finally {
      target.close();
    }
  }, 180_000);

  it('records a merge that could not finish writing its Books as such, not as data that would not open (Issue #644)', async () => {
    const packagePath = await manuscriptPackage();
    let target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      emptyBook(target, '本机之书');
      await target.prepareDatabaseMerge((await target.inspectDatabaseImport(packagePath)).previewId, T);
    } finally {
      target.close();
    }
    // What waits is exactly what was verified, but this data holds a folder at the name of a file the merge takes: putting the
    // file there fails, which is neither a conflict the rules name nor what waited having changed.
    const key = withAttached(otherRoot, roots.dataRoot, (db) =>
      (db.prepare('SELECT relative_key FROM src.content_objects LIMIT 1').get() as { relative_key: string }).relative_key);
    const occupied = join(otherRoot, 'objects', ...key.split('/'));
    await mkdir(occupied, { recursive: true });
    await writeFile(join(occupied, 'not-a-content-object.txt'), 'here before');
    target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      expect(titles(target)).toEqual(['本机之书']);
      expect((await target.inspectDatabaseReplacements()).replacements[0]).toMatchObject({
        kind: 'merge', outcome: 'failed', failure: 'unmergeable', mergedCount: 0, mergedTitles: [],
      });
      expect(existsSync(replacementStagingFor(otherRoot))).toBe(false);
      expect(await readFile(join(occupied, 'not-a-content-object.txt'), 'utf8')).toBe('here before');
      target.markCleanShutdown();
    } finally {
      target.close();
    }
  }, 180_000);

  it('verifies what waits again when it resumes a merge before its Books went in, and merges nothing that changed (Issue #434 review)', async () => {
    const packagePath = await manuscriptPackage();
    const prepared = (at: Date) => prepareMerge(packagePath, at);
    const phase = (staging: string, value: string): Promise<void> => writeFile(join(staging, 'phase.json'), JSON.stringify(value));
    await withStore(otherRoot, (store) => { emptyBook(store, '本机之书'); });
    let target: EditorialStore;
    let staging = await prepared(T);
    await phase(staging, 'saving-store');
    await writeFile(join(staging, 'incoming', 'extra.bin'), 'extra');
    target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      expect(titles(target)).toEqual(['本机之书']);
      expect((await target.inspectDatabaseReplacements()).replacements[0]).toMatchObject({ kind: 'merge', outcome: 'failed', failure: 'changed' });
    } finally { target.close(); }
    // Stopped once they were saved — here even after the merge went in — then a member of the package changed: the saved files
    // go back, and nothing is merged.
    staging = await prepared(LATER);
    saveStoreFiles(otherRoot, join(staging, 'store-before'));
    await phase(staging, 'merging');
    const { listed } = await pendingMerge();
    expect(mergeIntoStoreFile(otherRoot, join(staging, 'incoming'), listed)).toBe('merged');
    const member = join(staging, 'incoming', 'store', 'ai7.sqlite');
    const bytes = await readFile(member);
    await writeFile(member, Buffer.concat([bytes, Buffer.from('changed')]));
    target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      expect(titles(target)).toEqual(['本机之书']);
      expect((await target.inspectDatabaseReplacements()).replacements[0]).toMatchObject({ kind: 'merge', outcome: 'failed', failure: 'changed' });
    } finally { target.close(); }
    // The journals SQLite keeps beside the package's store while a merge reads it are not the package's: the merge goes on — and
    // a write-ahead log put there with committed rows, as another program could leave one, never reaches it (Issue #434 review).
    staging = await prepared(LATEST);
    saveStoreFiles(otherRoot, join(staging, 'store-before'));
    await phase(staging, 'merging');
    const packageStore = join(staging, 'incoming', 'store', 'ai7.sqlite');
    const clone = join(roots.inputRoot, 'clone.sqlite');
    copyFileSync(packageStore, clone);
    const writer = new DatabaseSync(clone);
    try {
      writer.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;');
      writer.prepare("UPDATE books SET title = '改过的书名'").run();
      copyFileSync(`${clone}-wal`, `${packageStore}-wal`);
      copyFileSync(`${clone}-shm`, `${packageStore}-shm`);
    } finally { writer.close(); }
    target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      expect(titles(target)).toEqual([TITLE, '本机之书'].sort());
      expect((await target.inspectDatabaseReplacements()).replacements[0]).toMatchObject({ kind: 'merge', outcome: 'applied' });
      target.markCleanShutdown();
    } finally { target.close(); }
  }, 180_000);

  it('keeps command history on selected-Book merge, where 撤销 and Enter work (#1175)', async () => {
    const source = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    let book: { bookId: string; manuscriptId: string; branchId: string };
    try {
      book = await importBook(source, await compose('撤销合并图书', [21, 22, 23]));
      const view = source.getManuscriptWindow(book.manuscriptId, book.branchId, null);
      source.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId: book.manuscriptId, branchId: book.branchId, baseRevisionId: view.revisionId,
        blockId: view.blocks[1]!.blockId, windowStartBlockId: view.blocks[0]!.blockId, baseBlockDigest: view.blocks[1]!.digest,
        expectedJournalSequence: view.journalSequence, fromGrapheme: 0, toGrapheme: 0, insertText: '〔合并前〕' });
      source.markCleanShutdown();
    } finally { source.close(); }
    const db = new DatabaseSync(storeOf(roots.dataRoot));
    const path = join(roots.inputRoot, 'history.ai7db');
    try {
      await writeDatabasePackage(db, roots.dataRoot, path, () => ({ dataVersion: 2, softwareVersion: '0.1.0', schemaRevision: LATEST_SCHEMA_VERSION,
        createdAt: T.toISOString(), origin: 'database-export', contents: { books: 1, sourceVersions: 1, libraryMaterials: 0, series: 0 } }));
    } finally { db.close(); }
    let target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      const preview = await target.inspectDatabaseImport(path);
      expect(preview).toMatchObject({ schemaRevision: LATEST_SCHEMA_VERSION, compatibility: 'compatible' });
      await target.prepareDatabaseMerge(preview.previewId, T);
      target.close(); target = await EditorialStore.open(otherRoot, roots.codeRoot);
      const merged = target.getManuscriptWindow(book!.manuscriptId, book!.branchId, null);
      expect(merged.blocks[1]!.text.startsWith('〔合并前〕')).toBe(true);
      target.undoManuscript(book!.manuscriptId, book!.branchId, merged.workingDigest);
      const undone = target.getManuscriptWindow(book!.manuscriptId, book!.branchId, null);
      expect(undone.blocks[1]!.text.startsWith('〔合并前〕')).toBe(false);
      const split = target.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId: book!.manuscriptId, branchId: book!.branchId,
        baseRevisionId: undone.revisionId, blockId: undone.blocks[1]!.blockId, windowStartBlockId: undone.blocks[0]!.blockId,
        baseBlockDigest: undone.blocks[1]!.digest, expectedJournalSequence: undone.journalSequence, fromGrapheme: 4, toGrapheme: 4, insertText: '',
        structure: { kind: 'split', newBlockId: `blk_${'0123456789ab'.repeat(2)}` } });
      expect(split.window.blocks).toHaveLength(merged.blocks.length + 1);
      target.markCleanShutdown();
    } finally { target.close(); }
  });

  it('keeps an imported Run exact without installing the source house procedure library (#1170)', async () => {
    const source = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    let bookId: string, procedure: { procedureId: string; version: number; digest: string }, promptDigest: string, path: string;
    try {
      ({ bookId } = await importSample1Book(source, roots.codeRoot, '合并工序公开样书'));
      await pinEditorialWorkspaceProfileRevision2(source, bookId); recordMissingCredentialConnection(source, '合并工序连接');
      const original = source.procedureLibrary({ action: 'inspect' }).procedures.find((entry) => entry.executorKind === 'baseline-manuscript-analysis')!;
      const created = source.procedureLibrary({ action: 'save', input: { procedureId: null,
        basedOn: { procedureId: original.procedureId, version: original.version, digest: original.digest },
        title: '源社工序', editorInstruction: '保留短句', stages: original.document.stages } }).procedures.find((entry) => entry.document.title === '源社工序')!;
      procedure = { procedureId: created.procedureId, version: created.version, digest: created.digest };
      source.procedureLibrary({ action: 'select', bookId, procedure });
      let work = source.createBaselineAnalysisPreparationWork(bookId, BASELINE_ANALYSIS_TASK_GOAL, null, await resolveSourceCheckoutLaunchPolicy(roots.codeRoot));
      while (!work.done) work = source.advanceBaselineAnalysisPreparationWork(work.workId!);
      const plan = work.projection!; promptDigest = plan.planEnvelope!.promptContractDigest;
      source.authorizeBaselineAnalysis(bookId, plan.taskIntent!.taskIntentId, plan.planEnvelope!.digest);
      path = await exportedFrom(source, 'pinned-procedure.ai7db'); source.markCleanShutdown();
    } finally { source.close(); }
    let target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      const preview = await target.inspectDatabaseImport(path!); await target.prepareDatabaseMerge(preview.previewId, T);
      target.close(); target = await EditorialStore.open(otherRoot, roots.codeRoot);
      expect(target.inspectBaselineAnalysis(bookId!).run!.procedure).toEqual(procedure!);
      expect(target.baselineAnalysisLedger.definitionForDigest(promptDigest!).systemPrompt).toContain('保留短句');
      expect(target.procedureLibrary({ action: 'inspect' }).procedures.some((entry) => entry.procedureId === procedure!.procedureId)).toBe(false);
      target.markCleanShutdown();
    } finally { target.close(); }
  });

  it('refuses to preview a file whose store does not read, as damaged, and stages nothing', async () => {
    const store = 'not a database';
    const manifest = canonicalRecord({
      schema: 'ai7.database-package/1', dataVersion: 1, softwareVersion: '0.1.0', schemaRevision: 58, createdAt: T.toISOString(),
      origin: 'database-export', contents: { books: 0, sourceVersions: 0, libraryMaterials: 0, series: 0 }, credentials: 'excluded',
      members: [{ path: 'store/ai7.sqlite', bytes: strToU8(store).byteLength, sha256: sha256Hex(store) }],
    });
    const packagePath = join(roots.inputRoot, '坏数据库.ai7db');
    await writeFile(packagePath, zipSync({ 'store/ai7.sqlite': strToU8(store), 'manifest.json': strToU8(manifest.json) }, { mtime: fixedArchiveTime() }));
    const target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      // The preview reads the package's store before offering anything (#620's review), so no plan is made of it.
      await expect(target.inspectDatabaseImport(packagePath)).rejects.toMatchObject({ code: 'DATABASE_PACKAGE_DAMAGED' });
      expect(existsSync(replacementStagingFor(otherRoot))).toBe(false);
    } finally {
      target.close();
    }
  }, 180_000);

  it("lists a package's first fifty Books and counts the rest, in the preview, the waiting merge and its record (Issue #434 review)", async () => {
    const source = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    let packagePath: string;
    try {
      for (let index = 1; index <= MAX_MERGE_BOOKS_LISTED + 5; index += 1) emptyBook(source, `书 ${String(index).padStart(3, '0')}`);
      packagePath = await exportedFrom(source, 'AI7 数据库.ai7db');
      source.markCleanShutdown();
    } finally {
      source.close();
    }
    const target = await EditorialStore.open(otherRoot, roots.codeRoot);
    // The order is the package's own — Books made in the same millisecond follow their ids — and every list keeps it.
    let listed: string[];
    try {
      const preview = await target.inspectDatabaseImport(packagePath);
      expect(preview.books).toHaveLength(MAX_MERGE_BOOKS_LISTED);
      listed = preview.books.map((book) => book.title);
      expect(new Set(listed).size).toBe(MAX_MERGE_BOOKS_LISTED);
      expect(preview.bookCounts).toEqual({ new: MAX_MERGE_BOOKS_LISTED + 5, present: 0, sameTitle: 0 });
      const waiting = await target.prepareDatabaseMerge(preview.previewId, LATER);
      expect(waiting.pending).toMatchObject({ kind: 'merge', mergeBooksTotal: MAX_MERGE_BOOKS_LISTED + 5 });
      expect(waiting.pending!.mergeBooks!.map((book) => book.title)).toEqual(listed);
      target.markCleanShutdown();
    } finally {
      target.close();
    }
    const merged = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      expect(merged.listBooks(null).items.length).toBeGreaterThan(0);
      const read = await merged.inspectDatabaseReplacements();
      expect(read.replacements[0]).toMatchObject({ kind: 'merge', outcome: 'applied', mergedCount: MAX_MERGE_BOOKS_LISTED + 5 });
      expect(read.replacements[0]!.mergedTitles).toEqual(listed!.slice(0, 10));
      merged.markCleanShutdown();
    } finally {
      merged.close();
    }
  }, 180_000);

  it('brings a Book its 编辑工作区方案 pins and its J-03 Task, to data without the 方案 or a connection and to data with its own (Issue #434 review)', async () => {
    const { bookId, profile, task, packagePath } = await profileMergeFixture();
    const carrier = (dataRoot: string): string => join(dataRoot, 'native-artifacts', 'sha256', 'ae', EDITORIAL_WORKSPACE_PROFILE_DIGEST, 'package.json');

    // Data that has neither installed the 方案 nor recorded a connection: the Book brings the 方案 whole, with its carrier.
    let target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      const preview = await target.inspectDatabaseImport(packagePath);
      expect([preview.books.map((entry) => entry.status), preview.mergeNotices]).toEqual([['new'], []]);
      await target.prepareDatabaseMerge(preview.previewId, T);
    } finally { target.close(); }
    target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      expect((await target.inspectDatabaseReplacements()).replacements[0]).toMatchObject({ kind: 'merge', outcome: 'applied' });
      expect(await target.inspectEditorialWorkspaceProfile(bookId)).toEqual(profile);
      expect(existsSync(carrier(otherRoot))).toBe(true);
      // Its Task reads as it was recorded, though this data has no connection of its own to run anything with.
      expect(target.getModelServiceConnection()).toBeNull();
      expect(target.inspectTaskAuthorization(bookId)).toEqual(task);
    } finally { target.close(); }

    // Data with the 方案 installed for a Book of its own and a connection under another credential reference keeps both.
    const thirdRoot = join(dirname(roots.dataRoot), 'third-data');
    target = await EditorialStore.open(thirdRoot, roots.codeRoot);
    let ownReference: string;
    let ownBookId: string;
    let ownProfile: Awaited<ReturnType<EditorialStore['inspectEditorialWorkspaceProfile']>>;
    try {
      ownBookId = emptyBook(target, '本机之书');
      await target.installEditorialWorkspaceProfile(ownBookId);
      await target.enableEditorialWorkspaceProfile(ownBookId);
      ownProfile = await target.inspectEditorialWorkspaceProfile(ownBookId);
      ownReference = target.saveModelServiceConnection('本机连接', randomUUID(), 'ready').credentialReference;
      await target.prepareDatabaseMerge((await target.inspectDatabaseImport(packagePath)).previewId, T);
    } finally { target.close(); }
    target = await EditorialStore.open(thirdRoot, roots.codeRoot);
    try {
      expect((await target.inspectDatabaseReplacements()).replacements[0]).toMatchObject({ kind: 'merge', outcome: 'applied' });
      expect(await target.inspectEditorialWorkspaceProfile(bookId)).toEqual(profile);
      expect(target.inspectTaskAuthorization(bookId)).toEqual(task);
      expect(target.getModelServiceConnection()?.credentialReference).toBe(ownReference);
      expect(await target.inspectEditorialWorkspaceProfile(ownBookId)).toEqual(ownProfile);
    } finally { target.close(); }
  }, 180_000);

  it('lists replacements and merges as one history, newest first, and offers 回退 for the latest replacement (Issue #434 review)', async () => {
    const source = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    let replacing: string;
    try {
      emptyBook(source, '替换来的书');
      replacing = await exportedFrom(source, 'AI7 数据库.ai7db');
    } finally {
      source.close();
    }
    const second = await EditorialStore.open(join(dirname(roots.dataRoot), 'second-data'), roots.codeRoot);
    let merging: string;
    try {
      emptyBook(second, '合并来的书');
      merging = await exportedFrom(second, 'AI7 另一台电脑.ai7db');
    } finally {
      second.close();
    }
    const opened = async (run: (store: EditorialStore) => Promise<void>): Promise<void> => {
      const store = await EditorialStore.open(otherRoot, roots.codeRoot);
      try {
        await run(store);
      } finally {
        store.close();
      }
    };
    // Replaced, exported with that replacement's record, and replaced again from the export: two replacements, the newer
    // the one 回退 offers.
    await opened(async (store) => { await store.prepareDatabaseReplacement((await store.inspectDatabaseImport(replacing)).previewId, T); });
    let replaced = '';
    await opened(async (store) => { replaced = await exportedFrom(store, 'AI7 替换之后.ai7db'); });
    await opened(async (store) => { await store.prepareDatabaseReplacement((await store.inspectDatabaseImport(replaced)).previewId, LATER); });
    let latest = '';
    await opened(async (store) => {
      const read = await store.inspectDatabaseReplacements();
      expect(read.replacements.map((entry) => entry.kind)).toEqual(['replace', 'replace']);
      latest = read.replacements[0]!.replacementId;
      expect(read.rollBackOf).toBe(latest);
      await store.prepareDatabaseMerge((await store.inspectDatabaseImport(merging)).previewId, LATEST);
    });
    // A merge after them is the newest record; 回退 still offers the latest replacement.
    await opened(async (store) => {
      const read = await store.inspectDatabaseReplacements();
      expect(read.replacements.map((entry) => [entry.kind, entry.outcome])).toEqual([['merge', 'applied'], ['replace', 'applied'], ['replace', 'applied']]);
      expect([read.total, read.replacements[1]!.replacementId, read.rollBackOf]).toEqual([3, latest, latest]);
      expect(titles(store)).toEqual(['合并来的书', '替换来的书']);
    });
  }, 180_000);

  it("merges only the Books its staged list names, as its intent names the list, and keeps each merge's Books as rows it verifies (Issue #434 review)", async () => {
    const packagePath = await emptyBookPackage(['甲书', '乙书'], 'AI7 数据库.ai7db');
    let target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      const waiting = await target.prepareDatabaseMerge((await target.inspectDatabaseImport(packagePath)).previewId, T);
      expect(waiting.pending).toMatchObject({ kind: 'merge', mergeBooksTotal: 2 });
      // A list changed since it was written lists no Book while it waits, though the count its intent names stays.
      const list = join(replacementStagingFor(otherRoot), MERGING_BOOKS_FILE);
      const lines = (await readFile(list, 'utf8')).split('\n');
      await writeFile(list, lines.map((line) => line.replace('乙书', '丙书')).join('\n'));
      expect((await target.inspectDatabaseReplacements()).pending).toMatchObject({ mergeBooks: [], mergeBooksTotal: 2 });
    } finally { target.close(); }
    // At the next start it merges nothing, and says what waited had changed.
    target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      expect(titles(target)).toEqual([]);
      expect((await target.inspectDatabaseReplacements()).replacements[0]).toMatchObject({ kind: 'merge', outcome: 'failed', failure: 'changed', mergedCount: 0, mergedTitles: [] });
      // Prepared again, with something that is not a file where its list goes: that is what waited having changed too.
      await target.prepareDatabaseMerge((await target.inspectDatabaseImport(packagePath)).previewId, LATER);
    } finally { target.close(); }
    const list = join(replacementStagingFor(otherRoot), MERGING_BOOKS_FILE);
    await rm(list);
    await mkdir(list);
    target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      expect(titles(target)).toEqual([]);
      expect((await target.inspectDatabaseReplacements()).replacements[0]).toMatchObject({ kind: 'merge', outcome: 'failed', failure: 'changed', mergedCount: 0 });
      // Prepared again and merged: its record names both Books, from rows of its own.
      await target.prepareDatabaseMerge((await target.inspectDatabaseImport(packagePath)).previewId, new Date(LATER.getTime() + 60_000));
    } finally { target.close(); }
    target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      expect(titles(target)).toEqual(['乙书', '甲书']);
      const record = (await target.inspectDatabaseReplacements()).replacements[0]!;
      expect([record.outcome, record.mergedCount, [...record.mergedTitles!].sort()]).toEqual(['applied', 2, ['乙书', '甲书']]);
      target.markCleanShutdown();
    } finally { target.close(); }
    // A row rewritten by hand is not the list the record names: 导入记录 does not read.
    rewriteOffPageMergeBook();
    target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      expect(code(await target.inspectDatabaseReplacements().catch((error: unknown) => error))).toBe('DATABASE_REPLACEMENT_RECORD_INVALID');
      target.markCleanShutdown();
    } finally { target.close(); }
  }, 180_000);

  it('says what stays behind only of the Books merging would take, never of a Book already here (Issue #434 review)', async () => {
    // A Book in a Series, exported alone; then the same data with another Book beside it.
    const source = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    let first: string;
    let both: string;
    try {
      const bookId = emptyBook(source, '甲书');
      const series = source.createSeries({ title: '合并书系', note: '' });
      const change = source.previewSeriesMembershipChange({ seriesId: series.seriesId, bookId, kind: 'add' });
      source.changeSeriesMembership({ seriesId: series.seriesId, bookId, kind: 'add', previewDigest: change.previewDigest });
      first = await exportedFrom(source, 'AI7 甲书.ai7db');
      emptyBook(source, '乙书');
      both = await exportedFrom(source, 'AI7 两本.ai7db');
    } finally {
      source.close();
    }
    let target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      const alone = await target.inspectDatabaseImport(first);
      expect(alone.mergeNotices).toEqual(['series']);
      await target.prepareDatabaseMerge(alone.previewId, T);
    } finally {
      target.close();
    }
    target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      // 甲书 is here now, its Series left behind; 乙书, the one Book merging would take, is in no Series.
      const next = await target.inspectDatabaseImport(both);
      expect([next.books.map((book) => [book.title, book.status]), next.mergeNotices]).toEqual([[['甲书', 'present'], ['乙书', 'new']], []]);
      target.markCleanShutdown();
    } finally {
      target.close();
    }
  }, 180_000);

  it('commits a merge and its receipt together, or neither (Issue #434 review)', async () => {
    const packagePath = await emptyBookPackage(['甲书'], 'AI7 数据库.ai7db');
    const target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      await target.prepareDatabaseMerge((await target.inspectDatabaseImport(packagePath)).previewId, T);
    } finally {
      target.close();
    }
    const staging = replacementStagingFor(otherRoot);
    const intent = parseCanonicalJson((JSON.parse(await readFile(join(staging, 'intent.json'), 'utf8')) as { json: string }).json) as ReplacementIntent;
    const listed = { ...intent.mergeBooks!, path: join(staging, MERGING_BOOKS_FILE) };
    // The receipt is written and then something stops the merge before it commits: neither the Book nor the receipt stays.
    expect(() => mergeIntoStoreFile(otherRoot, join(staging, 'incoming'), listed, (db) => {
      writeMergeReceipt(db, intent, LATER);
      throw new Error('stopped before the merge committed');
    })).toThrowError(DatabaseMergeError);
    const ledger = new DatabaseSync(storeOf(otherRoot), { readOnly: true });
    try {
      const count = (sql: string): number => (ledger.prepare(sql).get() as { n: number }).n;
      expect([count('SELECT count(*) AS n FROM books'), count('SELECT count(*) AS n FROM database_merges'), count('SELECT count(*) AS n FROM database_merge_books')])
        .toEqual([0, 0, 0]);
    } finally {
      ledger.close();
    }
    // Books merged with no receipt, as only something other than AI7 could leave them: the open is refused rather than a record
    // naming fewer Books than came in.
    saveStoreFiles(otherRoot, join(staging, 'store-before'));
    expect(mergeIntoStoreFile(otherRoot, join(staging, 'incoming'), listed)).toBe('merged');
    await writeFile(join(staging, 'phase.json'), JSON.stringify('merging'));
    expect(code(await EditorialStore.open(otherRoot, roots.codeRoot).then((opened) => {
      opened.close();
      return null;
    }, (error: unknown) => error))).toBe('DATABASE_MERGE_RECEIPT_MISSING');
  }, 180_000);

  /** A 资料库 item made of a file the suite writes itself — AI7's own words, never a manuscript. */
  async function libraryItem(store: EditorialStore, title: string, text: string): Promise<string> {
    const path = join(roots.inputRoot, `${title}-${randomUUID()}.txt`);
    await writeFile(path, text);
    const preview = await store.previewLibraryMaterial(path);
    return (await store.addLibraryMaterial({ previewId: preview.previewId, title, kind: 'book' })).materialId;
  }

  function attribute(store: EditorialStore, materialId: string, expectedDecisions: number, bookId: string | null): void {
    setLibraryDecision(store, {
      materialId, expectedDecisions, decision: { kind: 'attribution', attribution: bookId === null ? { scope: 'house' } : { scope: 'book', bookId } },
    });
  }

  it.each(['writing', 'review', 'evaluation'] as const)('warns about missing %s material pins before merging and after reopening (Issue #759)', async (kind) => {
    const source = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    let packagePath: string;
    try {
      const { bookId } = await importSample1Book(source, roots.codeRoot, '合成参考合并测试');
      await pinEditorialWorkspaceProfileRevision2(source, bookId);
      recordMissingCredentialConnection(source, '合成参考测试连接');
      const id = await libraryItem(source, '合成参考', '仅用于验证合并提示的合成资料。');
      attribute(source, id, 0, bookId);
      setLibraryDecision(source, { materialId: id, expectedDecisions: 1, decision: { kind: 'eligibility', choice: 'book', reason: null } });
      source.startMaterialIndexing();
      await source.settleMaterialIndexing();
      const policy = await resolveSourceCheckoutLaunchPolicy(roots.codeRoot);
      if (kind === 'writing') {
        let work = source.createWritingPreparationWork(bookId, { ...WRITING_REQUEST, materialIds: [id] }, policy);
        while (!work.done) work = source.advanceWritingPreparationWork(work.workId!);
        expect(work.projection!.taskIntent).not.toBeNull();
      } else if (kind === 'review') {
        let work = source.createReviewRunPreparationWork(bookId, ['typos-and-usage'], { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null }, policy, null, [id]);
        while (!work.done) work = source.advanceReviewRunPreparationWork(work.workId!);
        expect(work.projection!.run).not.toBeNull();
      } else {
        let work = source.createInitialEvaluationPreparationWork(bookId, policy, [id]);
        while (!work.done) work = source.advanceInitialEvaluationPreparationWork(work.workId!);
        expect(work.projection!.taskIntent).not.toBeNull();
      }
      packagePath = await exportedFrom(source, '合成参考.ai7db');
    } finally { source.close(); }
    let target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      const preview = await target.inspectDatabaseImport(packagePath);
      expect(preview.mergeNotices).toEqual(['writing-material']);
      expect(preview.mergeRefusal).toBeNull();
      await target.prepareDatabaseMerge(preview.previewId, T);
    } finally { target.close(); }
    target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      expect((await target.inspectDatabaseReplacements()).replacements[0]!.outcome).toBe('applied');
      expect((await target.inspectDatabaseImport(packagePath)).mergeNotices).toEqual([]);
      target.markCleanShutdown();
    } finally { target.close(); }
  }, 180_000);

  it("brings a Book's 资料库 items with their whole history and originals, and nothing of the house's (Issue #434 review; ADR 0079 §1.5)", async () => {
    const source = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    let packagePath: string;
    let itemId: string;
    try {
      const bookId = emptyBook(source, '甲书');
      itemId = await libraryItem(source, '甲书参考', '甲书的参考资料');
      attribute(source, itemId, 0, bookId);
      setLibraryDecision(source, { materialId: itemId, expectedDecisions: 1, decision: { kind: 'eligibility', choice: 'book', reason: '只用于本书' } });
      // The house's own item stays with the house.
      attribute(source, await libraryItem(source, '本社参考', '本社的参考资料'), 0, null);
      packagePath = await exportedFrom(source, 'AI7 数据库.ai7db');
    } finally {
      source.close();
    }
    let target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      const preview = await target.inspectDatabaseImport(packagePath);
      expect([preview.mergeNotices, preview.mergeRefusal]).toEqual([[], null]);
      await target.prepareDatabaseMerge(preview.previewId, T);
    } finally {
      target.close();
    }
    target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      const item = target.inspectLibraryMaterial(itemId);
      expect([item.attribution, item.eligibility?.choice, item.eligibility?.reason, item.decisionCount]).toEqual([
        expect.objectContaining({ scope: 'book', bookTitle: '甲书' }), 'book', '只用于本书', 4,
      ]);
      expect(target.inspectLibraryMaterials(null).materials.map((entry) => entry.title)).toEqual(['甲书参考']);
      // Its original came with it, whole, under its content's digest.
      const digest = item.source.sha256;
      expect(await readFile(join(otherRoot, 'library-objects', 'sha256', digest.slice(0, 2), `${digest}.txt`), 'utf8')).toBe('甲书的参考资料');
      target.markCleanShutdown();
    } finally {
      target.close();
    }
  }, 180_000);

  it('brings an item the editor marked 暂不使用 with its record, still not used and not waiting in 待我处理 (Issue #1671)', async () => {
    const source = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    let packagePath: string;
    let itemId: string;
    try {
      const bookId = emptyBook(source, '甲书');
      itemId = await libraryItem(source, '甲书参考', '甲书的参考资料');
      attribute(source, itemId, 0, bookId);
      setLibraryDecision(source, { materialId: itemId, expectedDecisions: 1, decision: { kind: 'not-used' } });
      packagePath = await exportedFrom(source, 'AI7 数据库.ai7db');
    } finally {
      source.close();
    }
    let target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      const preview = await target.inspectDatabaseImport(packagePath);
      expect([preview.mergeNotices, preview.mergeRefusal]).toEqual([[], null]);
      await target.prepareDatabaseMerge(preview.previewId, T);
    } finally {
      target.close();
    }
    target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      const item = target.inspectLibraryMaterial(itemId);
      expect([item.notUsed !== undefined, item.decisionCount, item.reference]).toEqual([true, 4, { state: 'pending' }]);
      expect(target.inspectGlobalAttention(() => null, false).groups.flatMap((group) => group.items).filter((entry) => entry.object.kind === 'library-material')).toEqual([]);
      target.markCleanShutdown();
    } finally {
      target.close();
    }
  }, 180_000);

  it('merges the Book without source-machine translation attempts and preserves destination attempts exactly', async () => {
    let calls = 0;
    const failedAttempt = async (store: EditorialStore, title: string) => {
      const materialId = await libraryItem(store, title, `${title}. This public synthetic reference paragraph is used only for the database merge test.`);
      store.startMaterialIndexing(); await store.settleMaterialIndexing();
      // A synthetic translator supplies closed metadata to exercise database ownership, not live model behavior.
      store.useMaterialTranslator({ refusal: () => null, translate: async () => {
        calls += 1;
        return { kind: 'failed', message: 'Public synthetic failure.', provenance: {
          role: 'Fast Interaction Role', route: 'openai-platform', model: 'gpt-5.6-luna', endpoint: 'https://api.openai.com/v1/responses',
          credentialSlot: 'openai-platform', credentialReference: randomUUID(), policyVersion: 'v25', bindingDigest: sha256Hex(title),
          usage: { inputTokens: 12, outputTokens: 3 }, failureCode: 'PUBLIC_SYNTHETIC_FAILURE',
        } };
      } });
      store.requestMaterialTranslation(materialId); await store.settleMaterialLayers();
      expect(store.inspectLibraryMaterial(materialId).index.translation?.lastAttempt?.outcome).toBe('failed');
      return materialId;
    };
    const source = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    let packagePath: string; let sourceItem: string; let bookId: string;
    try {
      bookId = emptyBook(source, '来源尝试所属图书');
      sourceItem = await failedAttempt(source, 'Public source attempt');
      attribute(source, sourceItem, 0, bookId);
      packagePath = await exportedFrom(source, 'public-attempt-merge.ai7db');
    } finally { source.close(); }
    const sourceAttempt = await withStore(roots.dataRoot, (store) => store.inspectLibraryMaterial(sourceItem).index.translation?.lastAttempt);
    let target = await EditorialStore.open(otherRoot, roots.codeRoot);
    let localItem: string;
    let localAttempt: NonNullable<ReturnType<EditorialStore['inspectLibraryMaterial']>['index']['translation']>['lastAttempt'];
    try {
      localItem = await failedAttempt(target, 'Public destination attempt');
      localAttempt = target.inspectLibraryMaterial(localItem).index.translation?.lastAttempt;
      const preview = await target.inspectDatabaseImport(packagePath);
      await target.prepareDatabaseMerge(preview.previewId, T);
    } finally { target.close(); }
    target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      expect((await target.inspectDatabaseReplacements()).replacements[0]?.outcome).toBe('applied');
      expect(target.listBooks(null).items.map((book) => book.bookId)).toContain(bookId);
      expect(target.inspectLibraryMaterial(sourceItem).index.translation).toBeNull();
      expect(target.inspectLibraryMaterial(localItem).index.translation?.lastAttempt).toEqual(localAttempt);
      expect(target.inspectLibraryMaterial(localItem).index.translation?.translated).toBe(0);
      await withStore(roots.dataRoot, (store) => expect(store.inspectLibraryMaterial(sourceItem).index.translation?.lastAttempt).toEqual(sourceAttempt));
      expect(calls).toBe(2);
    } finally { target.close(); }
  });

  it('refuses a merge whose 资料库 item is here already as another, says so before anything is prepared, and records one the data came to refuse meanwhile (Issue #434 review)', async () => {
    const source = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    let packagePath: string;
    try {
      const bookId = emptyBook(source, '甲书');
      attribute(source, await libraryItem(source, '甲书参考', '甲书的参考资料'), 0, bookId);
      packagePath = await exportedFrom(source, 'AI7 数据库.ai7db');
    } finally {
      source.close();
    }
    // Prepared while this data lacked the file, which its 资料库 then took as an item of its own meanwhile: at the next start
    // nothing is merged, and the record says the Book's records conflict with the data as it is.
    let target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      await target.prepareDatabaseMerge((await target.inspectDatabaseImport(packagePath)).previewId, T);
      await libraryItem(target, '本机的同一份', '甲书的参考资料');
    } finally {
      target.close();
    }
    target = await EditorialStore.open(otherRoot, roots.codeRoot);
    const refusedWords = '图书带来的资料《甲书参考》，本机资料库里已经有同一份文件，不能合并。';
    try {
      expect(titles(target)).toEqual([]);
      expect((await target.inspectDatabaseReplacements()).replacements[0]).toMatchObject({ kind: 'merge', outcome: 'failed', failure: 'conflict', mergedCount: 0 });
      expect(target.inspectLibraryMaterials(null).materials.map((entry) => entry.title)).toEqual(['本机的同一份']);
      // Previewed now, the merge says why it cannot be taken, and preparing it is refused in the same words.
      const preview = await target.inspectDatabaseImport(packagePath);
      expect(preview.mergeRefusal).toBe(refusedWords);
      const refused = await target.prepareDatabaseMerge(preview.previewId, LATER).catch((error: unknown) => error);
      expect([code(refused), (refused as Error).message]).toEqual(['DATABASE_MERGE_LIBRARY_DUPLICATE', refusedWords]);
      expect(existsSync(replacementStagingFor(otherRoot))).toBe(false);
      target.markCleanShutdown();
    } finally {
      target.close();
    }
  }, 180_000);

  async function libraryHistoryFixture() {
    // Both data folders hold the same 资料库 items, and 丙书: this one's copy was taken from the other, whole.
    let source = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    let shared: string;
    let held: string;
    let third: string;
    try {
      third = emptyBook(source, '丙书');
      shared = await libraryItem(source, '共同的资料', '两边都有的资料');
      held = await libraryItem(source, '丙书用过的资料', '丙书用过的资料');
      source.markCleanShutdown();
    } finally {
      source.close();
    }
    const diverged = join(dirname(roots.dataRoot), 'diverged-data');
    const fresh = join(dirname(roots.dataRoot), 'fresh-data');
    for (const copyRoot of [otherRoot, diverged, fresh]) cpSync(roots.dataRoot, copyRoot, { recursive: true });
    // Afterwards the shared item goes to a new Book there, and here, in the other copy, to the house.
    source = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    let packagePath: string;
    try {
      const bookId = emptyBook(source, '乙书');
      attribute(source, shared, 0, bookId);
      packagePath = await exportedFrom(source, 'AI7 数据库.ai7db');
      // The other item goes first to 丙书, which both copies hold, and then to 乙书.
      attribute(source, held, 0, third);
      attribute(source, held, 1, bookId);
    } finally {
      source.close();
    }
    let copy = await EditorialStore.open(diverged, roots.codeRoot);
    try {
      copy.decideLibraryMaterial({ materialId: shared, expectedDecisions: copy.inspectLibraryMaterial(shared).decisionCount, decision: { kind: 'eligibility', choice: 'deferred', reason: '本机暂不参考' } });
      copy.markCleanShutdown();
    } finally {
      copy.close();
    }
    return { shared, diverged, fresh, packagePath };
  }

  it('adds to an item this data already holds only the rest of its history, and refuses one whose history went another way or that a Book not merging held (Issue #434 review)', async () => {
    const { shared, diverged, fresh, packagePath: firstPackage } = await libraryHistoryFixture();
    let packagePath = firstPackage;
    let copy: EditorialStore;
    // Merged into the copy whose item has no decision since: the item gains the rest of its history, and is 乙书's.
    let target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      const preview = await target.inspectDatabaseImport(packagePath);
      expect([preview.bookCounts, preview.mergeRefusal]).toEqual([{ new: 1, present: 1, sameTitle: 0 }, null]);
      await target.prepareDatabaseMerge(preview.previewId, T);
    } finally { target.close(); }
    target = await EditorialStore.open(otherRoot, roots.codeRoot);
    try {
      expect(titles(target)).toEqual(['丙书', '乙书']);
      const item = target.inspectLibraryMaterial(shared);
      expect([item.attribution, item.decisionCount]).toEqual([expect.objectContaining({ scope: 'book', bookTitle: '乙书' }), 3]);
      expect(target.inspectLibraryMaterials(null).materials.map((entry) => entry.title).sort()).toEqual(['丙书用过的资料', '共同的资料']);
      target.markCleanShutdown();
    } finally { target.close(); }
    // Into the copy where the item went to the house instead: its history went another way, and nothing is prepared.
    copy = await EditorialStore.open(diverged, roots.codeRoot);
    try {
      expect((await copy.inspectDatabaseImport(packagePath)).mergeRefusal).toBe('图书带来的资料《共同的资料》在本机资料库里也有，但两边的记录不同，不能合并。');
      copy.markCleanShutdown();
    } finally { copy.close(); }
    // A package whose item also went to 丙书, a Book that stays here and does not merge, cannot bring that decision.
    const source = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    try {
      packagePath = await exportedFrom(source, 'AI7 数据库 2.ai7db');
    } finally { source.close(); }
    copy = await EditorialStore.open(diverged, roots.codeRoot);
    try {
      const refused = await copy.prepareDatabaseMerge((await copy.inspectDatabaseImport(packagePath)).previewId, T).catch((error: unknown) => error);
      expect(code(refused)).toBe('DATABASE_MERGE_LIBRARY_CONFLICT');
      copy.markCleanShutdown();
    } finally { copy.close(); }
    // Into a copy that took nothing since: the shared item could come, but not the one that also went to 丙书.
    copy = await EditorialStore.open(fresh, roots.codeRoot);
    try {
      expect((await copy.inspectDatabaseImport(packagePath)).mergeRefusal).toBe('图书带来的资料《丙书用过的资料》也归属过没有一起合并的图书，不能合并。');
      copy.markCleanShutdown();
    } finally { copy.close(); }
  }, 240_000);
});



it('merges a custom derivative category and its document management state with its Book (#1427)', async () => {
  const source = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  const book = await importSample1Book(source, roots.codeRoot, '衍生类别合并');
  const category = source.saveProductionDocumentType({ name: '活动文案' }).types.at(-1)!;
  const doc = (await source.createProductionDocument({ bookId: book.bookId, typeId: category.typeId })).document!;
  source.updateProductionDocumentMeta({ bookId: book.bookId, documentId: doc.documentId, finalized: true });
  const path = await exportedFrom(source, 'derivative-categories.ai7db');
  source.close();
  await prepareMerge(path);
  const target = await EditorialStore.open(otherRoot, roots.codeRoot);
  try {
    expect(target.inspectProductionDocuments(book.bookId).types.find((type) => type.typeId === category.typeId))
      .toMatchObject({ label: '活动文案', documents: [{ documentId: doc.documentId, finalized: true }] });
  } finally { target.close(); }
});


it('keeps destination launch snapshots and excludes populated source snapshots during a Book merge (#1455)', async () => {
  const sourceBook = await withStore(roots.dataRoot, async store => {
    const book = await importBook(store, await compose('来源启动快照样书', [1, 2]));
    launchLocalForSnapshot(store, roots.codeRoot, book.bookId); return book;
  });
  const destinationCommand = await withStore(otherRoot, async store => {
    const book = await importBook(store, await compose('本机启动快照样书', [3, 4]));
    return launchLocalForSnapshot(store, roots.codeRoot, book.bookId);
  });
  withAttached(otherRoot, roots.dataRoot, db => mergeBooks(db, [sourceBook.bookId], { source: roots.dataRoot, target: otherRoot }));
  await withStore(otherRoot, store => expect(store.getBookOverview(sourceBook.bookId).book.title).toBe('来源启动快照样书'));
  await inspectLaunchSnapshots(otherRoot, db => {
    expect(db.prepare('SELECT client_command_id FROM task_launch_snapshots').all()).toEqual([{ client_command_id: destinationCommand }]);
    expect(() => db.exec('DELETE FROM task_launch_snapshots')).toThrow('TASK_LAUNCH_IMMUTABLE');
  });
  expect(await inspectLaunchSnapshots(roots.dataRoot, db => db.prepare('SELECT count(*) n FROM task_launch_snapshots').get()!.n)).toBe(1);
});
