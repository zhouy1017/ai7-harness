import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { parseAssuranceSamplingListedRefs } from '../../src/service/analysis/assurance-sampling-contract.js';
import { parseReviewCategoryUnitMessageHeader } from '../../src/service/review/review-category-contract.js';
import type { EditorialStore } from '../../src/service/store.js';
import type { CapturedOrdinaryAnswer } from './captured-ordinary-transport.js';
import { answered } from './read-through-book.js';
import { writeSyntheticDocx } from './synthetic-docx.js';

export const CATEGORY = 'cross-deliverable-consistency';
/** Authored words only. Each chapter tells one thing a deliverable may tell otherwise. */
export const CHAPTERS = [
  { title: '第一章 印数', paragraphs: ['《潮汐笔记》初版由海港书局承印，首印三千册，当年售罄。'] },
  { title: '第二章 航程', paragraphs: ['船长顾远山带着十二名水手离开了望潮港，驶向北方的冰湾。'] },
  { title: '第三章 归来', paragraphs: ['一九五二年冬天，沈若兰在灯塔下收到了那封迟来的信。'] },
];
/** Words no chapter shares, so nothing here is a lead by itself. */
export const filler = (index: number, length = 60): string =>
  `资料${index}：${'仓储盘点与装订进度按批次逐项登记，纸张湿度另附表格。'.repeat(Math.ceil(length / 26))}`.slice(0, length - 1) + '。';
export const PRINT_CONFLICT = { quote: '首印三千册', needle: '首印五千册', statement: '海港书局承印的《潮汐笔记》首印五千册，很快售罄。' };

/** One finalized document, written as a real Word file, taken in as source material and saved as a version. */
export async function finalizedDocument(store: EditorialStore, inputRoot: string, bookId: string, typeId: string, title: string, paragraphs: readonly string[]): Promise<string> {
  const path = join(inputRoot, `${title}-${randomUUID()}.docx`);
  await writeSyntheticDocx(path, { paragraphs: [title, ...paragraphs].map((text) => ({ text })) });
  const staged = await store.stageSelectedManuscript(randomUUID(), path);
  const review = store.prepareSourceImportReview(staged.draftId, staged.draftVersion, { kind: 'existing-book', bookId, relationship: 'source-only', reuseSourceVersionId: null });
  const commitId = randomUUID();
  const { sourceVersionId } = await store.commitSourceImport({ draftId: staged.draftId, expectedDraftVersion: review.draftVersion, reviewDigest: review.reviewDigest, commitId });
  await store.acknowledgeImportCompletion(commitId);
  const { documentId, branchId } = (await store.createProductionDocument({ bookId, typeId, sourceVersionId })).document!;
  store.renameProductionDocument({ bookId, documentId, title });
  const window = store.getManuscriptWindow(documentId, branchId, null), block = window.blocks[0]!;
  store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId: documentId, branchId, baseRevisionId: window.revisionId, blockId: block.blockId,
    windowStartBlockId: block.blockId, baseBlockDigest: block.digest, expectedJournalSequence: window.journalSequence, fromGrapheme: 0, toGrapheme: 0, insertText: '定' });
  await store.saveProductionDocumentVersion({ bookId, documentId, branchId });
  for (const action of ['start', 'complete'] as const) {
    const document = store.inspectProductionDocuments(bookId).types.flatMap((type) => type.documents).find((entry) => entry.documentId === documentId)!;
    store.transitionProductionDocumentPhase({ bookId, documentId, phaseId: 'finalization', action, expectedTransitions: document.workflow.transitions, reason: null });
  }
  return documentId;
}

export interface SentPassage { readonly ref: string; readonly text: string }
/** The deliverable passages one request carried, read from its own words. */
export function sentPassages(message: string): SentPassage[] {
  return message.split('\n').filter((line) => line.startsWith('{')).map((line) => JSON.parse(line) as Partial<SentPassage>)
    .filter((entry): entry is SentPassage => typeof entry.ref === 'string' && typeof entry.text === 'string');
}

/** A reader with nothing but the request: it reports a contradiction only where both sides stand in front of it. */
export function comparing(conflicts: ReadonlyArray<{ readonly quote: string; readonly needle: string }>): CapturedOrdinaryAnswer {
  return (_request, message) => {
    const header = parseReviewCategoryUnitMessageHeader(message);
    if (header !== null) {
      const blocks = message.split('\n').flatMap((line) => /^\[([1-9][0-9]*)\] \[blk_[0-9a-f]{24}\] \([^)]*\) (.*)$/u.exec(line)?.slice(1) ?? []);
      const findings = conflicts.flatMap(({ quote, needle }) => {
        const at = blocks.findIndex((text, index) => index % 2 === 1 && text.includes(quote));
        return at < 0 ? [] : sentPassages(message).filter((passage) => passage.text.includes(needle))
          .map((passage) => ({ quote, blockOrdinal: Number(blocks[at - 1]), severity: 'must', note: '与交付物说法不一。', clauseId: passage.ref }));
      });
      return answered({ schema: 'ai7.editorial-review.unit-result/2', unitOrdinal: header.ordinal, findings });
    }
    if (message.startsWith('保证抽样 ')) return answered({ schema: 'ai7.analysis.assurance-sampling-result/1',
      dispositions: parseAssuranceSamplingListedRefs(message).map((ref) => ({ ref, disposition: '成立', reason: '合成核对。' })) });
    return answered({ schema: 'ai7.analysis.run-report-reflection-result/1', items: [] });
  };
}
