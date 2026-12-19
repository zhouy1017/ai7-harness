import { expect } from 'vitest';
import type { EditorialStore } from '../../src/service/store.js';
import { ReviewRunDriver, type ReviewRunExecutionOwner } from '../../src/service/review/review-run-driver.js';

type Book = { bookId: string; manuscriptId: string; branchId: string };

/** #2017. Read a settled report and page through annotations during another task. The sizes are test inputs only. */
export async function denseReportReads(store: EditorialStore, book: Book, policy: Parameters<EditorialStore['createReviewRunPreparationWork']>[3],
  owner: ReviewRunExecutionOwner, count: number) {
  const { bookId, manuscriptId, branchId } = book;
  let work = store.createReviewRunPreparationWork(bookId, ['local-text-check'], { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null },
    policy, null, [], null, null, null, { punctuation: 'chinese-prose', numerals: 'off', publication: 'unknown', numeralRules: [], numeralsConfirmed: false, excludedRanges: [], doubledEllipsisBlockIds: [] });
  while (!work.done) work = store.advanceReviewRunPreparationWork(work.workId!);
  const run = work.projection!.run!.reviewRunId;
  store.authorizeReviewRun(bookId, run, store.inspectTaskPlan({ bookId, kind: 'review-run', ref: run }).start.categoryDigests);
  const driver = new ReviewRunDriver(store.reviewRunDriveSteps, owner);
  try { await driver.drive(run); } finally { await driver.dispose(); }
  const report = () => store.inspectReviewWorkspace(bookId, run).run?.report?.record;
  const saved = report();
  expect(saved).toBeTruthy();
  const block = store.getManuscriptWindow(manuscriptId, branchId, null).blocks.find(b => b.kind === 'paragraph' && /^[\u4e00-\u9fff]/u.test(b.text))!;
  const blockId = block.blockId;
  const ids = store.createProducedEditorialMarks(Array.from({ length: count }, (_, index) => ({
    manuscriptId, branchId, blockId, fromGrapheme: 0, toGrapheme: 1, pinnedText: block.text[0]!, kind: 'annotation' as const,
    body: '合成批注 ' + index, proposedText: null, rationale: null, atomicGroupId: null,
    sourceModelBinding: { route: 'ai7-local-deterministic' as const, model: 'local-text-check' },
    source: { kind: 'ai7' as const, origin: 'review-category' as const, label: '标点', taskId: null }, basis: [],
  })), created => created.map(id => id!));
  const readReport = () => expect(report()).toEqual(saved);
  const readMarks = () => {
    const target = { kind: 'window-start' as const, blockId };
    const seen = new Set<string>();
    let page = store.getManuscriptWindowAt(manuscriptId, branchId, target);
    for (;;) {
      page.marks.forEach(mark => seen.add(mark.markId));
      if (page.marksPage?.nextOrdinal == null) break;
      page = store.getManuscriptWindowAt(manuscriptId, branchId, target, { afterOrdinal: page.marksPage.nextOrdinal, digest: page.marksPage.digest });
    }
    expect(ids.filter(id => seen.has(id))).toHaveLength(count);
  };
  return { readReport, readMarks };
}
