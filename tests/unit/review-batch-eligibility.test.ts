import { expect, it } from 'vitest';
import { bookFindingsBatchSentence } from '../../src/shared/report-wording.js';
import { standingBatchSuggestions } from '../../src/shared/review-basis.js';

const suggestion = (markId: string, fromGrapheme: number, toGrapheme: number, held = false) => ({ note: '合成说明', markId, markStatus: 'open' as const,
  anchorState: 'exact' as const, replacement: '改', blockId: 'blk', fromGrapheme, toGrapheme, ...(held ? { originalApplyBlockedByRevision: true as const } : {}) });

it('takes a held suggestion out before overlaps are read, so it never disqualifies an eligible peer (#1770)', () => {
  const peer = suggestion('peer', 0, 4);
  const marks = (items: Parameters<typeof standingBatchSuggestions>[0], local: boolean) => standingBatchSuggestions(items, local).map((item) => item.markId);
  expect(marks([peer, suggestion('held', 2, 6, true)], true)).toEqual(['peer']);
  // Two eligible ones that overlap still both wait for a press of their own.
  expect(marks([peer, suggestion('other', 2, 6)], true)).toEqual([]);
  for (const local of [true, false]) expect(marks([suggestion('held', 2, 6, true)], local)).toEqual([]);
});

it('names what the Book batch leaves out only beside a batch that is offered (#1770)', () => {
  expect(bookFindingsBatchSentence(3, true)).toBe('将把当前筛选下的 3 条修改建议写入稿件。');
  expect(bookFindingsBatchSentence(3, false, 2)).toBe('将把所列 3 条修改建议写入稿件。另有 2 条已采纳过修正，不能再应用原建议，不在其中。');
  expect(bookFindingsBatchSentence(0, false, 2)).toBeNull();
});
