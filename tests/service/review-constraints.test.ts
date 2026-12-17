import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { canonicalRecord } from '../../src/service/analysis/canonical.js';
import type { ReviewRunProjection } from '../../src/shared/protocol.js';
import { refusalCode, suggestions } from '../support/binding-exceptions.js';
import { CounterexampleReview, type ReviewBook } from '../support/counterexample-review.js';

// Where #1862 and #1863 meet, over the real store: a proposal the Book's rules or a decision at its place hold is recorded, read,
// listed and applied as held, comes back when the hold ends, and never changes what is said of its words.

type Finding = ReviewRunProjection['findings'][number];
const DECIDED = '这项修改与编辑在本处的决定冲突。请先核对本处决定。', CHANGED = '本书例外或本次采用的偏好已变化，请重新准备这一类审阅。';
const STOPPED = '这次审阅参考的审阅偏好或本书例外已停止使用或有了变化，不能继续。请重新准备这一类审阅，新的计划只用现在的偏好和例外；不再需要时可以取消任务。';
let session: CounterexampleReview;
beforeEach(async () => {
  session = await CounterexampleReview.open();
  session.answer = suggestions(2);
});
afterEach(async () => { await session.close(); });

const read = (book: ReviewBook, run: ReviewRunProjection): readonly Finding[] => session.store.inspectReviewWorkspace(book.bookId, run.reviewRunId).run!.findings;
const offered = (book: ReviewBook): string[] => session.store.inspectBookFindings(book.bookId).items.flatMap((item) => item.suggestion?.markId ?? []);
const marks = (): number => Number(session.rows('SELECT count(*) total FROM editorial_marks')[0]!.total);

/** The editor's own change at these words, decided and not yet applied. */
function decideAt(book: ReviewBook, finding: Finding, shift = 0): (disposition: 'accepted-with-edit' | 'withdrawn') => void {
  const view = session.store.getManuscriptWindow(book.manuscriptId, book.branchId, null);
  const block = view.blocks.find((entry) => entry.blockId === finding.blockId)!;
  const binding = { manuscriptId: book.manuscriptId, branchId: book.branchId, windowStartBlockId: view.blocks[0]!.blockId };
  const { markId } = session.store.createEditorialMark({ ...binding, clientMarkId: randomUUID(), baseRevisionId: view.revisionId, expectedJournalSequence: view.journalSequence,
    blockId: block.blockId, baseBlockDigest: block.digest, fromGrapheme: finding.fromGrapheme + shift, toGrapheme: finding.toGrapheme + shift, selectedText: finding.quote,
    kind: 'change-suggestion', highlightColor: null, body: '', proposedText: '合成另一个改法', rationale: '合成依据' });
  return (disposition) => { session.store.recordChangeSuggestionDecision({ ...binding, markId, clientDecisionId: randomUUID(), disposition,
    editedText: disposition === 'withdrawn' ? null : '本处合成定稿', reason: null }); };
}

it('records a proposal against a decision here as an annotation with its reason, and offers it again once the decision is withdrawn', async () => {
  const book = await session.importBook('合成本处冲突复核');
  const first = await session.review(book), [target, other] = first.findings as [Finding, Finding];
  expect(offered(book).sort()).toEqual([target.markId, other.markId].sort());
  const decide = decideAt(book, target);
  decide('accepted-with-edit');
  const held = read(book, first).find((finding) => finding.findingId === target.findingId)!;
  expect(held).toMatchObject({ constraintReason: DECIDED, quote: target.quote, quotation: { level: 'verbatim' } });
  expect(offered(book)).toEqual([other.markId]);

  const second = await session.review(book);
  const again = second.findings.find((finding) => finding.quote === target.quote)!;
  expect(again).toMatchObject({ output: 'annotation', replacement: null, constraintReason: DECIDED, status: 'pending', quotation: { level: 'verbatim' } });
  // The open proposal of the first Run is not named again, and neither it nor the annotation can be applied.
  expect(again.markId).not.toBe(target.markId);
  expect(second.findings.find((finding) => finding.quote === other.quote)!.markId).toBe(other.markId);
  expect(second.categories[0]!.detail).toContain('1 条与本书规则或本处决定不符，只留批注');
  const before = session.workingText(book, target.blockId);
  for (const finding of [target, again]) expect(refusalCode(() => session.applyFinding(book, finding))).not.toBe('accepted');
  expect(session.workingText(book, target.blockId)).toBe(before);
  // A held finding read a third time names the same annotation.
  const total = marks();
  expect((await session.review(book)).findings.find((finding) => finding.quote === target.quote)!.markId).toBe(again.markId);
  expect(marks()).toBe(total);

  decide('withdrawn');
  await session.restart();
  expect(read(book, first).find((finding) => finding.findingId === target.findingId)).not.toHaveProperty('constraintReason');
  // What a Run recorded stays recorded; a new Run brings the original proposal back, once.
  expect(read(book, second).find((finding) => finding.findingId === again.findingId)!.constraintReason).toBe(DECIDED);
  const restored = (await session.review(book)).findings.find((finding) => finding.quote === target.quote)!;
  expect(restored).toMatchObject({ output: 'change-suggestion', replacement: target.replacement, markId: target.markId });
  expect(restored).not.toHaveProperty('constraintReason');
  expect(marks()).toBe(total);
  expect(refusalCode(() => session.applyFinding(book, restored))).toBe('accepted');
  expect(session.workingText(book, target.blockId)).not.toBe(before);
});

it('keeps what the editor ignored here ignored in the next Run, with its one mark and no way to apply it', async () => {
  const book = await session.importBook('合成本处保留');
  const first = await session.review(book), target = first.findings[0]!;
  session.store.recordReviewFindingDisposition(book.bookId, first.reviewRunId, target.findingId, '本处保留');
  const total = marks();
  const again = (await session.review(book)).findings.find((finding) => finding.quote === target.quote)!;
  expect(again).toMatchObject({ status: 'ignored', ignoreReason: '本处保留', markId: target.markId, output: 'annotation', replacement: null, constraintReason: DECIDED });
  expect(marks()).toBe(total);
  expect(offered(book)).not.toContain(target.markId);
  expect(refusalCode(() => session.applyFinding(book, again))).not.toBe('accepted');
});

it('follows a moved mark: the decision is looked for where Apply would write, not where the review first found the words', async () => {
  const book = await session.importBook('合成移位复核');
  const run = await session.review(book), target = run.findings[0]!;
  session.type(book, target.blockId, 0, '合成前插');
  const moved = read(book, run).find((finding) => finding.findingId === target.findingId)!;
  expect(moved).toMatchObject({ anchorState: 'exact', fromGrapheme: target.fromGrapheme + 4 });
  expect(moved).not.toHaveProperty('constraintReason');
  decideAt(book, target, 4)('accepted-with-edit');
  expect(read(book, run).find((finding) => finding.findingId === target.findingId)!.constraintReason).toBe(DECIDED);
  expect(offered(book)).not.toContain(target.markId);
  expect(refusalCode(() => session.applyFinding(book, target))).toBe('REVIEW_CONSTRAINT_CHANGED');
});

it('holds every open proposal while a Book exception it used is withdrawn, and releases them when it stands again', async () => {
  const book = await session.importBook('合成例外失效'), text = '合成本书写法';
  session.prefer(text, book.bookId);
  const run = await session.review(book), before = run.findings.map(({ quote, quotation }) => ({ quote, quotation }));
  const entry = () => session.store.inspectGlobalAgent().items.find((item) => item.bookId === book.bookId && item.text === text)!;
  const { itemId, revisionId, categoryId } = entry();
  session.store.recordLearningSupervision({ operation: 'deactivate', targets: [{ itemId, revisionId }], scope: { kind: 'book', bookId: book.bookId }, categoryId, effect: 'guide', text: '' });
  await session.restart();
  const held = read(book, run);
  expect(held.map((finding) => finding.constraintReason)).toEqual([CHANGED, CHANGED]);
  // The rules say nothing about the words.
  expect(held.map(({ quote, quotation }) => ({ quote, quotation }))).toEqual(before);
  expect(offered(book)).toEqual([]);
  expect(refusalCode(() => session.applyFinding(book, held[0]!))).toBe('REVIEW_CONSTRAINT_CHANGED');
  session.store.reviewPreferenceLifecycle({ actionId: randomUUID(), itemId, expectedRevisionId: entry().row!.pin }, 'reactivate');
  const released = read(book, run);
  expect(released.every((finding) => finding.constraintReason === undefined)).toBe(true);
  expect(offered(book).sort()).toEqual(run.findings.map((finding) => finding.markId).sort());
  expect(refusalCode(() => session.applyFinding(book, released[0]!))).toBe('accepted');
});

it('stops an approved category whose rules changed before it began, says so, and sends nothing', async () => {
  const book = await session.importBook('合成启动前变化');
  const run = session.prepare(book);
  session.authorize(book, run);
  session.prefer('合成后来确认的写法', book.bookId);
  const stopped = await session.drive(book, run);
  expect(stopped.categories[0]!.detail).toBe(CHANGED);
  // 继续 names this reason and the way on, never the Series one.
  expect(() => session.store.reviewRunDriveSteps.begin(run.reviewRunId)).toThrowError(expect.objectContaining({ code: 'REVIEW_RUN_STOPPED', message: STOPPED }));
  expect(stopped.findings).toEqual([]);
  expect(session.bodies).toHaveLength(0);
  expect((await session.review(book)).findings.length).toBeGreaterThan(0);
});

it('states an unsettled place and a held rule side by side, neither in place of the other', async () => {
  const book = await session.importBook('合成两种原因');
  const run = await session.review(book), findingId = `rvf_${createHash('sha256').update('both').digest('hex').slice(0, 24)}`;
  await session.lend(async () => {
    const db = new DatabaseSync(join(session.roots.dataRoot, 'store', 'ai7.sqlite'));
    try {
      const row = db.prepare('SELECT * FROM review_findings WHERE review_run_id = ? AND finding_id = ?').get(run.reviewRunId, run.findings[0]!.findingId)!;
      const stored = JSON.parse(String(row.canonical_json)) as Record<string, unknown>;
      const range = { blockId: String(stored.blockId), fromGrapheme: Number(stored.fromGrapheme), toGrapheme: Number(stored.toGrapheme) };
      const { json, digest } = canonicalRecord({ ...stored, findingId, kindRef: findingId, ordinal: 9, output: 'annotation', replacement: null, markId: null, anchor: 'anchor-changed',
        constraintReason: CHANGED, quotation: { ...(stored.quotation as object), level: 'candidates', candidates: [range], candidateCount: 2 } });
      db.prepare(`INSERT INTO review_findings(review_run_id, finding_id, category_id, ordinal, kind_ref, severity, output, risk_point, block_id, from_grapheme, to_grapheme,
        quote, note, replacement, clause_ref, state_line, mark_id, anchor, canonical_json, sha256) VALUES (?, ?, ?, 9, ?, ?, 'annotation', 0, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, 'anchor-changed', ?, ?)`)
        .run(run.reviewRunId, findingId, String(row.category_id), findingId, String(row.severity), range.blockId, range.fromGrapheme, range.toGrapheme, String(stored.quote), String(stored.note), json, digest);
    } finally { db.close(); }
  });
  expect(read(book, run).find((finding) => finding.findingId === findingId)).toMatchObject({ constraintReason: CHANGED, replacement: null,
    quotation: { level: 'candidates', reason: 'repeated', placeCount: 2 }, quote: run.findings[0]!.quote });
});
