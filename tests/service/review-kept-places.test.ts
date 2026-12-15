import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { readReviewExceptions, reviewConstraintCheck } from '../../src/service/learning/review-constraints.js';
import { transact } from '../../src/service/manuscript/bounded-kernel.js';
import { ReviewLedgers } from '../../src/service/review/review-ledger.js';
import { graphemesOf } from '../../src/shared/mark-anchor.js';
import { refusalCode, suggestions } from '../support/binding-exceptions.js';
import { applyInput, CounterexampleReview, type ReviewBook } from '../support/counterexample-review.js';
import { ledgerDatabase } from '../support/review-ledger.js';

let session: CounterexampleReview, db: DatabaseSync;
beforeEach(async () => {
  session = await CounterexampleReview.open();
  session.answer = suggestions(2);
  db = session.store.backgroundLearning.host.authority;
});
afterEach(async () => {
  if (db.isOpen && db !== session.store.backgroundLearning.host.authority) db.close();
  await session.close();
});

async function reviewed() {
  const book = await session.importBook('合成本处保留');
  const run = await session.review(book);
  const first = run.findings[0]!, kept = run.findings[1]!;
  const { bookId, branchId } = book;
  if (Number(db.prepare('PRAGMA user_version').get()?.user_version) < 122) {
    const view = session.store.getManuscriptWindow(book.manuscriptId, branchId, null);
    expect(refusalCode(() => readReviewExceptions(db, { bookId, branchId, manuscriptRevisionId: view.revisionId,
      categoryId: 'punctuation', blockId: kept.blockId, fromGrapheme: kept.fromGrapheme, toGrapheme: kept.toGrapheme,
      replacement: kept.replacement! }))).toBe('REVIEW_LEDGER_UNAVAILABLE');
  }
  // #1880 installs the actual revision-122 relations until the baseline owns them.
  db = ledgerDatabase(session.roots);
  const ledger = new ReviewLedgers(db);
  const { ledgerId } = ledger.open(bookId, run.reviewRunId);
  const before = ledger.read(bookId, ledgerId);
  const member = before.members.find(item => item.sources.some(source => source.findingId === kept.findingId))!;
  expect(member.anchor.state).toBe('verbatim');
  const decide = (choice: 'keep-here' | 'withdraw') => {
    const current = new ReviewLedgers(db);
    current.decide({ bookId, ledgerId, expectedRevision: current.read(bookId, ledgerId).latestRevision,
      clientCommandId: randomUUID(), subject: { kind: 'member', id: member.memberId }, choice, note: null });
  };
  const input = { bookId, branchId, manuscriptRevisionId: before.key.manuscriptRevisionId, blockId: kept.blockId,
    fromGrapheme: kept.fromGrapheme, toGrapheme: kept.toGrapheme, replacement: kept.replacement!, categoryId: 'punctuation' };
  return { book, run, first, kept, decide, input };
}

/** New pending proposal with no relationship to the Review Run. */
function manual(book: ReviewBook, blockId: string, fromGrapheme: number, toGrapheme: number) {
  const { manuscriptId, branchId } = book;
  const window = session.store.getManuscriptWindow(manuscriptId, branchId, null);
  const block = window.blocks.find(entry => entry.blockId === blockId)!;
  const binding = { manuscriptId, branchId, windowStartBlockId: window.blocks[0]!.blockId };
  const { markId } = session.store.createEditorialMark({ ...binding, clientMarkId: randomUUID(), baseRevisionId: window.revisionId,
    expectedJournalSequence: window.journalSequence, blockId, baseBlockDigest: block.digest, fromGrapheme, toGrapheme,
    selectedText: graphemesOf(block.text).slice(fromGrapheme, toGrapheme).join(''), kind: 'change-suggestion',
    highlightColor: null, body: '', proposedText: '合成替换', rationale: '合成依据' });
  return () => session.store.applyChangeSuggestion({ ...binding, markId, clientEffectId: randomUUID(),
    interaction: 'accept-and-apply', editedText: null, reason: null });
}

it('holds the old suggestion, a new overlapping proposal and the entire batch with learning off, then releases after withdrawal', async () => {
  session.store.changeEditorialLearning({ kind: 'switch', enabled: false, expectedEntries: 0 });
  const { book, run, first, kept, decide, input } = await reviewed();
  const check = () => reviewConstraintCheck(db, run.reviewRunId, kept.categoryId);
  const before = () => [first, kept].map(item => session.workingText(book, item.blockId));
  const original = before();
  const batch = () => session.store.applyChangeSuggestionBatch({ manuscriptId: book.manuscriptId, branchId: book.branchId,
    windowStartBlockId: first.blockId, markIds: [first.markId!, kept.markId!], clientEffectId: randomUUID() });
  expect(check()(kept)).toBeNull();
  const preview = readReviewExceptions(db, input);
  expect(preview.reason).toBeNull();
  decide('keep-here');
  db.close();
  // The older baseline refuses all extra relations at store startup. Reopen the ledger itself in either case.
  if (Number(session.store.backgroundLearning.host.authority.prepare('PRAGMA user_version').get()?.user_version) >= 122) await session.restart();
  db = ledgerDatabase(session.roots);
  expect(check()(kept)).toContain('本处保留');
  expect(check()(first)).toBeNull();
  const current = transact(db, () => readReviewExceptions(db, input));
  expect(current.reason).toContain('本处保留');
  expect(current.digest).not.toBe(preview.digest);
  expect(refusalCode(() => session.applyFinding(book, kept))).toBe('REVIEW_CONSTRAINT_CHANGED');
  expect(refusalCode(() => session.store.applyChangeSuggestion({ ...applyInput(book, kept),
    interaction: 'accept-edited-and-apply', editedText: '合成另改' }))).toBe('REVIEW_CONSTRAINT_CHANGED');
  expect(refusalCode(batch)).toBe('REVIEW_CONSTRAINT_CHANGED');
  const next = await session.review(book);
  expect(reviewConstraintCheck(db, next.reviewRunId, kept.categoryId)(kept)).toContain('本处保留');
  const apply = manual(book, kept.blockId, kept.fromGrapheme + 1, kept.toGrapheme);
  expect(refusalCode(apply)).toBe('REVIEW_CONSTRAINT_CHANGED');
  expect(before().every((value, i) => value === original[i])).toBe(true);
  expect(db.prepare('SELECT count(*) n FROM manuscript_effect_intents WHERE book_id=?').get(book.bookId)?.n).toBe(0);
  decide('withdraw');
  expect(check()(kept)).toBeNull();
  expect(readReviewExceptions(db, input).reason).toBeNull();
  expect(refusalCode(batch)).toBe('accepted');
  expect(before().every((value, i) => value !== original[i])).toBe(true);
});

it('follows the source mark across a checkpoint, leaves adjacent text free and stops an unresolved drift', async () => {
  const { book, kept, decide, input } = await reviewed();
  decide('keep-here');
  session.type(book, kept.blockId, 0, '合成');
  await session.milestone(book, '合成位置移动');
  const manuscriptRevisionId = session.store.getManuscriptWindow(book.manuscriptId, book.branchId, null).revisionId;
  expect(manuscriptRevisionId).not.toBe(input.manuscriptRevisionId);
  expect(readReviewExceptions(db, input).reason).toContain('无法核对');
  const shifted = { ...input, manuscriptRevisionId, fromGrapheme: input.fromGrapheme + 2, toGrapheme: input.toGrapheme + 2 };
  expect(readReviewExceptions(db, shifted).reason).toContain('本处保留');
  expect(refusalCode(() => session.applyFinding(book, kept))).toBe('REVIEW_CONSTRAINT_CHANGED');
  expect(readReviewExceptions(db, { ...shifted, fromGrapheme: 0, toGrapheme: 2 }).reason).toBeNull();
  expect(refusalCode(manual(book, kept.blockId, 0, 2))).toBe('accepted');
  session.type(book, kept.blockId, 6, '合成改写');
  const disputed = manual(book, kept.blockId, 4, 6);
  expect(readReviewExceptions(db, { ...shifted, fromGrapheme: 4, toGrapheme: 6 }).reason).toContain('位置已变化');
  expect(refusalCode(disputed)).toBe('REVIEW_CONSTRAINT_CHANGED');
  decide('withdraw');
  expect(refusalCode(disputed)).toBe('accepted');
});

it('binds mechanical preview to the real Book, version and eligible exceptions without borrowing another Book’s decision', async () => {
  const { book, decide, input } = await reviewed();
  const other = await session.importBook('合成另一书');
  session.prefer('合成另一本书的标点例外', other.bookId, 'style-and-format');
  session.prefer('合成无关维度', book.bookId, 'plot-consistency');
  const before = readReviewExceptions(db, input);
  expect(before).toMatchObject({ reason: null, rules: [] });
  expect(readReviewExceptions(db, { ...input, bookId: other.bookId }).reason).toContain('无法核对');
  const text = '合成标点例外';
  session.prefer(text, book.bookId, 'style-and-format');
  const after = transact(db, () => readReviewExceptions(db, input));
  expect(after.reason).toContain('逐项');
  expect(after.digest).not.toBe(before.digest);
  expect(after.rules).toMatchObject([{ text, versionId: session.store.inspectHouseReviewPreference().current!.versionId }]);
  const { itemId, revisionId, categoryId } = session.store.inspectGlobalAgent().items.find(entry => entry.text === text)!;
  session.store.recordLearningSupervision({ operation: 'deactivate', targets: [{ itemId, revisionId }],
    scope: { kind: 'book', bookId: book.bookId }, categoryId, effect: 'guide', text: '' });
  expect(readReviewExceptions(db, input)).toMatchObject({ reason: null, rules: [] });
  session.prefer('合成规范用语中的标点例外', book.bookId, 'typos-and-usage');
  expect(readReviewExceptions(db, { ...input, categoryId: 'local-text-check' }).reason).toContain('逐项');
  decide('keep-here');
  const unrelated = (await session.review(other)).findings[1]!;
  expect(refusalCode(() => session.applyFinding(other, unrelated))).toBe('accepted');
});
