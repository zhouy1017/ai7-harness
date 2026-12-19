import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BoundedManuscriptStore } from '../../src/service/bounded-manuscript.js';
import { EditorialStore } from '../../src/service/store.js';
import { MAX_OUTLINE_DISPLAY_UTF8_BYTES, MAX_OUTLINE_RESULTS, MAX_WINDOW_BLOCKS } from '../../src/shared/protocol.js';
import { ADMITTED_BASELINE_DOCX, composeManuscriptDocx } from '../support/composed-fixture.js';
import { importReadThroughBook } from '../support/read-through-book.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';

const TITLE = '组稿书稿标题';
const REPLACEMENT = '已替换文本';
const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' });
let roots: ServiceTestRoots;
let store: EditorialStore;
beforeEach(async () => {
  roots = await createSeededServiceTestRoots();
  store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
});
afterEach(async () => { store.close(); await roots.dispose(); });

async function importBook() {
  const path = join(roots.inputRoot, 'fixture.docx');
  await composeManuscriptDocx(path, { source: ADMITTED_BASELINE_DOCX, startBlock: 1, blocks: 40, title: TITLE });
  const staged = await store.stageSelectedManuscript(randomUUID(), path);
  const review = store.prepareNewBookReview(staged.draftId, staged.draftVersion,
    { kind: 'new-book', choiceId: 'new-book', confirmedTitle: TITLE }, false);
  const commitId = randomUUID();
  const book = await store.commitNewBookImport({ draftId: staged.draftId, expectedDraftVersion: review.draftVersion,
    reviewDigest: review.reviewDigest!, commitId });
  await store.acknowledgeImportCompletion(commitId);
  return { ...book, detectedBlockCount: staged.detectedBlockCount };
}
type Book = Awaited<ReturnType<typeof importBook>>;
const windowOf = (book: Book) => store.getManuscriptWindow(book.manuscriptId, book.branchId, null);
async function restart() {
  store.markCleanShutdown(); store.close();
  store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
}
function replace(book: Book) {
  const block = windowOf(book).blocks.find(block => /[\p{Script=Han}]{4}/u.test(block.text))!;
  const query = block.text.match(/[\p{Script=Han}]{4}/u)![0];
  const search = store.createSearch(book.manuscriptId, book.branchId, query);
  while (!store.advanceSearch(search.searchId).done) { /* cooperative batches */ }
  const matches = store.getSearchResults(search.searchId, null).totalMatches;
  const preview = store.prepareReplacement(search.searchId, REPLACEMENT, []);
  while (!store.advanceReplacementWork(preview.previewId).done) { /* prepare */ }
  const frozen = store.freezeReplacement(preview.previewId, []);
  while (!store.advanceReplacementWork(preview.previewId).done) { /* validate */ }
  return { query, matches, frozen, committed: store.commitReplacement(preview.previewId) };
}
function editFirstBlock(book: Book) {
  const view = windowOf(book), block = view.blocks[0]!;
  return store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId: book.manuscriptId, branchId: book.branchId,
    baseRevisionId: view.revisionId, blockId: block.blockId, windowStartBlockId: block.blockId,
    baseBlockDigest: block.digest, expectedJournalSequence: view.journalSequence,
    fromGrapheme: 0, toGrapheme: 0, insertText: REPLACEMENT });
}
const milestone = (book: Book) => store.saveMilestone(book.manuscriptId, book.branchId, '里程碑一', 'stage-archive', null,
  '由 L2 套件组稿的公开样书选段。');

describe('EditorialStore public editing behavior', () => {
  it('reports an empty start on a fresh data root', async () => {
    expect(await store.getStartup()).toEqual({ state: 'prior-work', priorWork: [] });
    expect(store.listBooks(null).items).toHaveLength(0);
  });
  it('imports a Book and pages its complete manuscript without gaps', async () => {
    const book = await importBook(), first = windowOf(book);
    expect(store.getBookOverview(book.bookId)).toMatchObject({ book: { title: TITLE },
      manuscriptState: { state: 'populated' }, primaryAction: { kind: 'open-manuscript' } });
    expect(first.position.totalBlocks).toBe(book.detectedBlockCount);
    expect(first.blocks).toHaveLength(MAX_WINDOW_BLOCKS);
    expect(first.blocks.every(block => block.kind === 'paragraph')).toBe(true);
    const next = store.getManuscriptWindow(book.manuscriptId, book.branchId, first.nextCursor);
    expect(next.position.totalBlocks).toBe(first.position.totalBlocks);
    expect(next.position.startBlock).toBeGreaterThan(first.position.startBlock);
    expect(next.position.startBlock).toBeLessThanOrEqual(first.position.endBlock + 1);
    expect(next.blocks.map(block => block.position)).toEqual(next.blocks.map((_, index) => next.position.startBlock + index));
    expect(next.position.endBlock).toBe(book.detectedBlockCount);
    expect(next.previousCursor).not.toBeNull();
  });
  it('pages the outline and locates graphemes on a query-only connection, refusing crossed and stale cursors', async () => {
    const title = '序章' + '字"👩‍💻'.repeat(230);
    const chapters = Array.from({ length: MAX_OUTLINE_RESULTS + 1 }, (_, index) =>
      ({ title: index === 0 ? title : `第${index}章`, paragraphs: ['甲👩‍💻乙'] }));
    const { manuscriptId, branchId } = await importReadThroughBook(store, roots.inputRoot, '合成分页', chapters);
    const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'));
    try {
      const reader = new BoundedManuscriptStore(db);
      db.exec('PRAGMA query_only = ON');
      const changes = db.prepare('SELECT total_changes() AS n');
      const before = changes.get();
      const outline = (cursor: string | null) => reader.getOutline(manuscriptId, branchId, cursor);
      const window = (cursor: string) => reader.getWindow(manuscriptId, branchId, { kind: 'cursor', cursor });
      const first = outline(null);
      expect(first.entries).toHaveLength(MAX_OUTLINE_RESULTS);
      expect(first.entries[0]!.displayTextTruncated).toBe(true);
      expect(Buffer.byteLength(JSON.stringify(first.entries[0]!.text))).toBeLessThanOrEqual(MAX_OUTLINE_DISPLAY_UTF8_BYTES);
      const last = outline(first.nextCursor);
      expect(last.entries.map(entry => entry.text)).toEqual([chapters.at(-1)!.title]);
      expect(last.nextCursor).toBeNull();
      expect(outline(last.previousCursor)).toEqual(first);

      const start = reader.getWindow(manuscriptId, branchId, { kind: 'start' });
      expect(start.blocks[0]!.text).toBe(title);
      expect(start.position.structureLabel).toBe(title);
      expect(window(window(start.nextCursor!).previousCursor!)).toEqual(start);
      const anchor = start.blocks.at(-1)!;
      const page = reader.getWindow(manuscriptId, branchId, { kind: 'window-start', blockId: anchor.blockId });
      expect(page.position.startBlock).toBe(anchor.position);
      expect(page.focusBlockId).toBeNull();
      const centred = reader.getWindow(manuscriptId, branchId, { kind: 'block', blockId: anchor.blockId });
      expect(centred.position.startBlock).toBeLessThan(anchor.position);
      expect(centred.focusBlockId).toBe(anchor.blockId);
      const heading = last.entries[0]!;
      const at = reader.getWindow(manuscriptId, branchId, { kind: 'character', character: heading.character });
      expect(at).toMatchObject({ focusBlockId: heading.blockId, focusGrapheme: 0, position: { structureLabel: heading.text } });
      expect(reader.getWindow(manuscriptId, branchId, { kind: 'proportion', proportion: 1 }))
        .toMatchObject({ focusBlockId: at.blocks.at(-1)!.blockId, focusGrapheme: 2 });
      const invalid = expect.objectContaining({ code: 'CURSOR_INVALID' });
      expect(() => outline(start.nextCursor)).toThrow(invalid);
      expect(() => window(first.nextCursor!)).toThrow(invalid);
      expect(() => reader.getWindow(manuscriptId, branchId, { kind: 'character', character: start.position.totalCharacters }))
        .toThrow(expect.objectContaining({ code: 'WINDOW_INVALID' }));
      expect(() => reader.getWindow(manuscriptId, branchId, { kind: 'proportion', proportion: -0.1 }))
        .toThrow(expect.objectContaining({ code: 'WINDOW_INVALID' }));
      expect(() => reader.getWindow(manuscriptId, branchId, { kind: 'block', blockId: 'blk_' + '0'.repeat(24) }))
        .toThrow(expect.objectContaining({ code: 'WINDOW_NOT_FOUND' }));
      expect(changes.get()).toEqual(before);

      // Another connection edits the body. Both old cursor kinds must expire together.
      const paragraph = start.blocks[1]!;
      store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId, branchId, baseRevisionId: start.revisionId,
        blockId: paragraph.blockId, windowStartBlockId: start.blocks[0]!.blockId, baseBlockDigest: paragraph.digest,
        expectedJournalSequence: start.journalSequence, fromGrapheme: 0, toGrapheme: 0, insertText: '新' });
      expect(() => outline(first.nextCursor)).toThrow(invalid);
      expect(() => window(start.nextCursor!)).toThrow(invalid);
      expect(outline(outline(null).nextCursor).entries[0]!.character).toBe(heading.character + 1);
      expect(reader.getWindow(manuscriptId, branchId, { kind: 'block', blockId: paragraph.blockId }).focusBlockId).toBe(paragraph.blockId);
      expect(changes.get()).toEqual(before);
    } finally { db.close(); }
  });
  it('replaces every frozen match through the public search workflow', async () => {
    const book = await importBook(), result = replace(book), view = windowOf(book);
    expect(result.matches).toBeGreaterThan(0);
    expect(result.frozen.includedMatches).toBe(result.matches);
    expect(result.committed.committedCount).toBe(result.matches);
    expect(view.workingDigest).toBe(result.committed.workingDigest);
    expect(view.blocks.some(block => block.text.includes(REPLACEMENT))).toBe(true);
    expect(view.blocks.some(block => block.text.includes(result.query))).toBe(false);
  });
  it('undoes and redoes a replacement as durable command history', async () => {
    const book = await importBook(), result = replace(book), replaced = windowOf(book);
    const undone = store.undoManuscript(book.manuscriptId, book.branchId, replaced.workingDigest);
    expect(undone).toMatchObject({ action: 'undo', canRedo: true });
    expect(windowOf(book).blocks.some(block => block.text.includes(result.query))).toBe(true);
    const redone = store.redoManuscript(book.manuscriptId, book.branchId, undone.workingDigest);
    expect(redone).toMatchObject({ action: 'redo', canUndo: true });
    expect(redone.workingDigest).not.toBe(undone.workingDigest);
    expect(windowOf(book).blocks.map(block => block.text)).toEqual(replaced.blocks.map(block => block.text));
  });
  it('restores the edited manuscript and milestone after a clean restart', async () => {
    const book = await importBook(); replace(book);
    const saved = await milestone(book);
    expect(saved.recoverySnapshot).toMatchObject({ blockCount: book.detectedBlockCount, verification: '已独立校验快照对象' });
    await restart();
    const startup = await store.getStartup();
    expect(startup.state).toBe('prior-work');
    if (startup.state !== 'prior-work') throw new Error('expected clean startup');
    expect(startup.priorWork).toHaveLength(1);
    expect(startup.priorWork[0]).toMatchObject({ bookId: book.bookId, bookTitle: TITLE,
      recoveryAttention: null, latestMilestone: { label: saved.label } });
    expect(windowOf(book).blocks.some(block => block.text.includes(REPLACEMENT))).toBe(true);
  });
  it('remembers the manuscript entry position after a restart', async () => {
    const book = await importBook();
    expect(store.readManuscriptEntryPosition(book.manuscriptId, book.branchId)).toBeNull();
    const focused = store.getManuscriptWindowAt(book.manuscriptId, book.branchId, { kind: 'character', character: 42 });
    store.recordManuscriptEntryPosition(book.manuscriptId, book.branchId, focused.focusBlockId!, focused.focusGrapheme!);
    await restart();
    expect(store.readManuscriptEntryPosition(book.manuscriptId, book.branchId)).toMatchObject({
      blockId: focused.focusBlockId, grapheme: focused.focusGrapheme, recordedRevisionId: focused.revisionId, state: 'exact' });
  });
  it('resolves an entry from a superseded revision to its nearest anchor', async () => {
    const book = await importBook(), before = windowOf(book), blockId = before.blocks[2]!.blockId;
    store.recordManuscriptEntryPosition(book.manuscriptId, book.branchId, blockId, 1);
    editFirstBlock(book); await milestone(book);
    const current = windowOf(book);
    expect(current.revisionId).not.toBe(before.revisionId);
    expect(store.readManuscriptEntryPosition(book.manuscriptId, book.branchId)).toMatchObject({
      blockId, grapheme: 1, recordedRevisionId: before.revisionId, state: 'nearest-anchor' });
    store.recordManuscriptEntryPosition(book.manuscriptId, book.branchId, blockId, 0);
    expect(store.readManuscriptEntryPosition(book.manuscriptId, book.branchId)).toMatchObject({
      blockId, grapheme: 0, recordedRevisionId: current.revisionId, state: 'exact' });
  });
  it('shows no manuscript anchor for an empty Book', () => {
    const draft = store.prepareBookCreation('空图书', null);
    const book = store.commitBookCreation({ ...draft.proposed, reviewDigest: draft.reviewDigest });
    expect(store.getBookOverview(book.overview.book.bookId).manuscriptAnchor).toBeNull();
  });
  it('presents the remembered anchor as a readable position and opens its block', async () => {
    const book = await importBook();
    expect(store.getBookOverview(book.bookId).manuscriptAnchor).toMatchObject({ revisionLabel: 'r1', journalSequence: 0, entry: null });
    const focused = store.getManuscriptWindowAt(book.manuscriptId, book.branchId, { kind: 'character', character: 42 });
    store.recordManuscriptEntryPosition(book.manuscriptId, book.branchId, focused.focusBlockId!, focused.focusGrapheme!);
    const entry = store.getBookOverview(book.bookId).manuscriptAnchor!.entry!;
    expect(entry.label).toContain('第 ' + entry.blockPosition + ' / ' + entry.totalBlocks + ' 个段落');
    expect(entry.label).not.toContain(entry.blockId);
    const entered = store.getManuscriptWindowAt(book.manuscriptId, book.branchId, { kind: 'block', blockId: entry.blockId });
    expect(entered.focusBlockId).toBe(entry.blockId);
    const block = entered.blocks.find(block => block.blockId === entry.blockId)!;
    const length = [...segmenter.segment(block.text)].length;
    store.recordManuscriptEntryPosition(book.manuscriptId, book.branchId, block.blockId, length);
    expect(store.readManuscriptEntryPosition(book.manuscriptId, book.branchId)).toMatchObject({ grapheme: length - 1 });
  });
  it('reports journaled edits on the Book overview', async () => {
    const book = await importBook(), before = windowOf(book);
    editFirstBlock(book);
    expect(store.getBookOverview(book.bookId).manuscriptAnchor).toMatchObject({
      journalSequence: before.journalSequence + 1, journalLabel: '已写入修订日志' });
  });
});
