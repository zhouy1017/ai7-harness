import { createHash, randomUUID } from 'node:crypto';
import { deriveCoverageManifest, type ManifestBlockInput } from '../../src/service/analysis/coverage-manifest.js';
import { renderReportExport } from '../../src/service/report-export.js';
import { REVIEW_CATEGORY_UNIT_RESULT_SCHEMA } from '../../src/service/review/review-category-contract.js';
import { reduceReviewCategory } from '../../src/service/review/review-category-reducers.js';
import { buildReviewReport } from '../../src/service/review/review-report.js';
import { graphemesOf } from '../../src/shared/mark-anchor.js';
import type { QuotationCase } from './quotation-trail.js';

// The short verbatim contract of Issue #1847: one model answer through the product's own reduction, report and DOCX writer, without a
// store. The service suite walks the same cases through persistence and a restart; this one is what a change to a reducer runs first.

/** Neutral authored words. The last earlier sentence stood in a former revision and was written out of this one. */
export const PINNED_TEXTS: readonly string[] = ['合成原句甲只此一处。', '合成重句一遍，合成重句一遍。', '合成字形café与👨‍👩‍👦同在。', '合成引号“如此”一句。'];
export const EARLIER_TEXTS: readonly string[] = ['合成旧稿独有一句。', ...PINNED_TEXTS.slice(1)];

/** `at` is the block the model named, from 1. */
export const QUOTATION_CASES: ReadonlyArray<QuotationCase & { readonly at: number }> = [
  { name: 'unique', tag: '意见甲', at: 1, quote: '合成原句甲只此一处', standing: 'verbatim' },
  { name: 'aligned-punctuation', tag: '意见乙', at: 4, quote: '引号"如此"一句', original: '引号“如此”一句', standing: 'verbatim' },
  { name: 'repeated', tag: '意见丙', at: 2, quote: '合成重句一遍', standing: 'verbatim', repeated: true },
  { name: 'combined-characters', tag: '意见丁', at: 3, quote: 'café与👨‍👩‍👦', standing: 'verbatim' },
  { name: 'half-character', tag: '意见戊', at: 3, quote: '合成字形cafe', standing: 'unfounded' },
  { name: 'rewritten', tag: '意见己', at: 1, quote: '合成原句甲仅此一处', standing: 'unfounded' },
  { name: 'earlier-revision', tag: '意见庚', at: 1, quote: '合成旧稿独有一句', standing: 'unfounded' },
];

export const founded = (cases: typeof QUOTATION_CASES): typeof QUOTATION_CASES => cases.filter(({ standing }) => standing === 'verbatim');

/** One unit's answer holding every case, as the model would list them. */
export const modelFindings = (cases: typeof QUOTATION_CASES) => cases.map(({ at, quote, tag }) =>
  ({ blockOrdinal: at, quote, severity: 'should' as const, note: `${tag}：请编辑核对。` }));

/** The published DOCX of one answer over these blocks. */
export function printQuotations(texts: readonly string[], cases: typeof QUOTATION_CASES): Uint8Array {
  const blocks = texts.map((text, index): ManifestBlockInput => ({ blockId: `blk_${createHash('sha256').update(`quotation-${index}`).digest('hex').slice(0, 24)}`,
    position: index + 1, kind: 'paragraph', level: null, text, digest: createHash('sha256').update(text).digest('hex'), graphemes: graphemesOf(text).length }));
  const manifest = deriveCoverageManifest({ bookId: randomUUID(), manuscriptId: randomUUID(), branchId: randomUUID(), revisionId: randomUUID(),
    revisionLabel: 'r2', revisionDigest: 'e'.repeat(64), blocks });
  const reduction = reduceReviewCategory({ categoryId: 'typos-and-usage', manifest, blocks: new Map(blocks.map((block) => [block.blockId, block])),
    outcomes: [{ unitOrdinal: 1, state: 'closed', result: { schema: REVIEW_CATEGORY_UNIT_RESULT_SCHEMA, unitOrdinal: 1, findings: modelFindings(cases) } }] });
  const record = buildReviewReport({
    reviewRunId: randomUUID(), version: 1, generatedAt: '2026-12-15T00:00:00.000Z', complete: true,
    run: { ordinal: 1, label: '第 1 次', createdAt: '2026-12-15T00:00:00.000Z', scopeLabel: '全书', manuscript: { revisionId: randomUUID(), revisionLabel: 'r2', journalSequence: 0 } },
    configuration: { schema: 'ai7.review.category-configuration/1', version: '1', digest: 'a'.repeat(64) },
    categories: [{ categoryId: 'typos-and-usage', label: '错别字与规范用语', output: 'change-suggestion', state: 'settled', stateLabel: '已完成', stateLine: '已完成',
      basisStatement: '依据：合成条款。', excludedCount: reduction.excluded.length, guidelineDocuments: [], procedure: { procedureId: 'p', title: '合成工序', version: '1' },
      planEnvelopeDigest: null, resultSetRevisionId: null, adapterPin: null }],
    findings: reduction.findings.map((finding) => ({ findingId: finding.findingId, categoryId: 'typos-and-usage', severity: finding.severity, status: 'pending' as const,
      quote: finding.quote, note: finding.note, replacement: finding.replacement, locationLabel: '内容块',
      place: { blockId: finding.blockId, position: blocks.findIndex((block) => block.blockId === finding.blockId) + 1, fromGrapheme: finding.sourceRange.fromGrapheme, toGrapheme: finding.sourceRange.toGrapheme } })),
  });
  return renderReportExport({ bookTitle: '合成书名', version: 1, generatedAt: record.generatedAt, record }, 'docx', { emit: true }).bytes!;
}
