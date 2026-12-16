import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { deriveCoverageManifest, type ManifestBlockInput } from '../../src/service/analysis/coverage-manifest.js';
import { quotationRanges } from '../../src/service/analysis/factual-review-contract.js';
import { renderReportExport } from '../../src/service/report-export.js';
import { REVIEW_CATEGORY_UNIT_RESULT_SCHEMA, type ReviewUnitFinding } from '../../src/service/review/review-category-contract.js';
import { reduceReviewCategory } from '../../src/service/review/review-category-reducers.js';
import { judgeQuotation, type QuotationFacts, type QuotationSource } from '../../src/service/review/review-quotation.js';
import { reportEntryOf } from '../../src/service/review/review-report.js';
import { graphemesOf } from '../../src/shared/mark-anchor.js';
import { reviewVerbatimRate, type ReviewReportFindingEntry, type ReviewReportRecord } from '../../src/shared/protocol.js';
import { quotationLine } from '../../src/shared/quotation-wording.js';
import { standingOccurrences } from '../support/quotation-trail.js';
import { readDocx } from '../support/outward-docx.js';

// The one judgement of a finding's words (Issue #1862). Every text is authored here; expectations are stated, never read back.

const TEXTS = ['合成原句甲只此一处。', '合成重句一遍，合成重句一遍。', '合成字形café与👨‍👩‍👦同在。', '合成引号“如此”一句。', 'café cafe 合成。'];
const ids = TEXTS.map((_, index) => `blk_${createHash('sha256').update(`judge-${index}`).digest('hex').slice(0, 24)}`);
const sourceOf = (texts: readonly (string | null)[]): QuotationSource => {
  const blocks = texts.flatMap((text, index) => (text === null ? [] : [{ blockId: ids[index]!, text, position: index + 1 }]));
  return { block: (blockId) => blocks.find((block) => block.blockId === blockId) ?? null, blocks: () => blocks };
};
const SOURCE = sourceOf(TEXTS);
const facts = (over: Partial<QuotationFacts>): QuotationFacts => ({ blockId: ids[0]!, fromGrapheme: 0, toGrapheme: 9, quote: '合成原句甲只此一处', note: '请核对。', record: { level: 'verbatim' }, ...over });

describe('the judgement of stored words', () => {
  it('calls words verbatim only when the recorded revision holds them at the recorded range', () => {
    expect(judgeQuotation(facts({}), SOURCE)).toEqual({ words: '合成原句甲只此一处', quotation: { level: 'verbatim' } });
    // A changed character, a moved range, another revision's text and a removed block each fail for their own reason.
    expect(judgeQuotation(facts({}), sourceOf(['合成原句乙只此一处。']))).toEqual({ words: '', quotation: { level: 'context', reason: 'not-in-text', context: '合成原句乙只此一处。' } });
    expect(judgeQuotation(facts({ fromGrapheme: 1, toGrapheme: 10 }), SOURCE).quotation).toMatchObject({ level: 'context', reason: 'not-in-text' });
    expect(judgeQuotation(facts({ toGrapheme: 11 }), SOURCE)).toEqual({ words: '', quotation: { level: 'unlocated', reason: 'range-invalid' } });
    expect(judgeQuotation(facts({}), sourceOf([null, TEXTS[1]!]))).toEqual({ words: '', quotation: { level: 'unlocated', reason: 'block-missing' } });
    expect(judgeQuotation(facts({}), null)).toEqual({ words: '', quotation: { level: 'unlocated', reason: 'revision-missing' } });
    expect(quotationLine({ level: 'unlocated', reason: 'revision-missing' })).toContain('所审的稿件版本已无法读取');
  });

  it('answers with the manuscript’s own characters for width, punctuation and shortened leads', () => {
    expect(judgeQuotation(facts({ blockId: ids[3]!, fromGrapheme: 2, toGrapheme: 10, quote: '引号"如此"一句', note: '【锚点不唯一】（标点已与原稿对齐）请核对。', record: null }), SOURCE))
      .toEqual({ words: '引号“如此”一句', quotation: { level: 'verbatim', punctuationAligned: true } });
  });

  it('accepts an ellipsis only as the exact shortening a stored baseline lead carries', () => {
    const long = '长'.repeat(81), at = (text: string, quote: string) => judgeQuotation(facts({ fromGrapheme: 0, toGrapheme: graphemesOf(text).length, quote, note: '', record: null }), sourceOf([text]));
    expect(at(long, `${'长'.repeat(79)}…`)).toEqual({ words: long, quotation: { level: 'verbatim' } });
    // A short prefix, one character less or more, another start, and a shortening no 80-grapheme text was ever given.
    for (const [text, quote] of [['甲乙丙', '甲…'], [long, `${'长'.repeat(78)}…`], [long, `${'长'.repeat(80)}…`], [long, `短${'长'.repeat(78)}…`], ['长'.repeat(80), `${'长'.repeat(79)}…`]] as const) {
      expect(at(text, quote)).toEqual({ words: '', quotation: { level: 'context', reason: 'not-in-text', context: text } });
    }
  });

  it('reads an older guess as candidates with every place, and an older mismatch as context', () => {
    const guess = facts({ blockId: ids[1]!, fromGrapheme: 0, toGrapheme: 6, quote: '合成重句一遍', note: '【未联网核查】【锚点不唯一】请核对。', record: null });
    expect(judgeQuotation(guess, SOURCE)).toEqual({ words: '合成重句一遍', quotation: { level: 'candidates', reason: 'repeated', placeCount: 2,
      places: [{ position: 2, occurrence: 1 }, { position: 2, occurrence: 2 }] } });
    // The same place without the guess was named by its occurrence.
    expect(judgeQuotation({ ...guess, note: '请核对。' }, SOURCE).quotation).toEqual({ level: 'verbatim' });
    const mismatch = facts({ fromGrapheme: 0, toGrapheme: 10, quote: '合成原句甲仅此一处', note: '【引文未逐字匹配】请核对。', record: null });
    expect(judgeQuotation(mismatch, SOURCE)).toEqual({ words: '', quotation: { level: 'context', reason: 'not-in-text', context: TEXTS[0] } });
    // Without the marker the text itself still decides.
    expect(judgeQuotation({ ...mismatch, note: '请核对。' }, SOURCE).quotation.level).toBe('context');
  });
});

describe('whole characters and occurrences', () => {
  it('offers only whole characters as places', () => {
    const text = TEXTS[4]!;
    expect(quotationRanges(text, 'cafe', false)).toEqual([{ fromGrapheme: 5, toGrapheme: 9 }]);
    expect(quotationRanges(text, 'cafe', false)).toHaveLength(standingOccurrences([text], 'cafe'));
    expect(quotationRanges(TEXTS[2]!, '👨', false)).toEqual([]);
    // A half-character match beside the whole one leaves the place unsettled (#1022), never verbatim.
    expect(reduce([{ blockOrdinal: 5, quote: 'cafe', replacement: '任意' }]).findings[0]).toMatchObject({ replacement: null, quotation: { level: 'candidates', candidateCount: 1 } });
  });
});

function reduce(entries: readonly (Omit<ReviewUnitFinding, 'severity' | 'note'> & { note?: string })[], rejected = 0, missing?: number) {
  const blocks = TEXTS.map((text, index): ManifestBlockInput => ({ blockId: ids[index]!, position: index + 1, kind: 'paragraph', level: null, text,
    digest: createHash('sha256').update(text).digest('hex'), graphemes: graphemesOf(text).length }));
  const manifest = deriveCoverageManifest({ bookId: randomUUID(), manuscriptId: randomUUID(), branchId: randomUUID(), revisionId: randomUUID(), revisionLabel: 'r1', revisionDigest: 'e'.repeat(64), blocks });
  return reduceReviewCategory({ categoryId: 'typos-and-usage', manifest, blocks: new Map(blocks.filter((_, index) => index !== missing).map((block) => [block.blockId, block])),
    outcomes: [{ unitOrdinal: 1, state: 'closed', result: { schema: REVIEW_CATEGORY_UNIT_RESULT_SCHEMA, unitOrdinal: 1,
      findings: entries.map((entry) => ({ severity: 'should' as const, note: '合成意见。', ...entry })),
      ...(rejected === 0 ? {} : { rejected: Array.from({ length: rejected }, (_, index) => ({ index: 90 + index, text: '{}', reasonCode: 'schema-invalid' as const })) }) } }] });
}

describe('the four levels of one reduction', () => {
  it('counts every parsed finding in exactly one level, merged members included, and parse failures apart', () => {
    const unique = { blockOrdinal: 1, quote: '合成原句甲只此一处', replacement: '合成原句甲仅此一处' };
    const reduction = reduce([unique, unique, { blockOrdinal: 2, quote: '合成重句一遍', replacement: '合成重句两遍' }, { blockOrdinal: 2, quote: '合成重句一遍', occurrence: 2, replacement: '合成重句两遍' },
      { blockOrdinal: 4, quote: '引号"如此"一句' }, { blockOrdinal: 1, quote: '合成旧稿独有一句', replacement: '任意' }, { blockOrdinal: 3, quote: '与👨' }], 2);
    const { quotations, listed, merged } = reduction.findingCounts;
    expect(quotations).toEqual({ verbatim: 4, candidates: 1, context: 1, unlocated: 1, unparsed: 2 });
    expect(quotations!.verbatim + quotations!.candidates + quotations!.context + quotations!.unlocated + quotations!.unparsed).toBe(listed);
    expect(merged).toBe(1);
    expect(reviewVerbatimRate(quotations!)).toBe(4 / 7);
    expect(reviewVerbatimRate({ verbatim: 0, candidates: 0, context: 0, unlocated: 0 })).toBeNull();
    // Only proved words keep a replacement; the guessed place stays apart from the selected one at the same words.
    expect(reduction.findings.map(({ quotation, replacement }) => [quotation!.level, replacement])).toEqual([
      ['verbatim', '合成原句甲仅此一处'], ['candidates', null], ['verbatim', '合成重句两遍'], ['verbatim', null], ['context', null]]);
    expect(reduction.assurance.label).toContain('3 条发现已定位引文 · 1 条位置待选 · 1 条只定位到段落');
  });

  it('never merges a guess with the same place once selected, and keeps two proposals of one guess', () => {
    const at = { blockOrdinal: 2, quote: '合成重句一遍' };
    const reduction = reduce([at, { ...at, occurrence: 1 }, { ...at, replacement: '甲' }, { ...at, replacement: '乙' }]);
    expect(reduction.findings.map((finding) => finding.quotation!.level)).toEqual(['candidates', 'verbatim', 'candidates', 'candidates']);
    expect(new Set(reduction.findings.map((finding) => finding.findingId)).size).toBe(4);
  });

  it('settles no place while a paragraph of the unit cannot be read', () => {
    const wrong = { blockOrdinal: 2, quote: '合成原句甲只此一处', replacement: '任意' };
    expect(reduce([wrong]).findings[0]).toMatchObject({ replacement: '任意', quotation: { level: 'verbatim' } });
    expect(reduce([wrong], 0, 3).findings[0]).toMatchObject({ replacement: null, quotation: { level: 'candidates', candidateCount: 1 } });
  });
});

describe('a report row under its judgement', () => {
  const entry: ReviewReportFindingEntry = { findingIds: ['rvf_1'], categoryLabels: ['错别字与规范用语'], categoryLabel: '错别字与规范用语', severityLabel: '建议处理', statusLabel: '待处理', chapterLabel: '', locationLabel: '内容块 1',
    chapterTitle: '第一章', summary: '【引文未逐字匹配】合成意见。', rationale: '【引文未逐字匹配】合成意见。', originalText: '模型写出的文字', quote: '模型写出的文字', suggestedText: '改成这样', reason: '【引文未逐字匹配】合成意见。', sources: [] };
  const record = (row: ReviewReportFindingEntry): ReviewReportRecord => ({
    schema: 'ai7.review.report/2', reviewRunId: randomUUID(), version: 1, generatedAt: '2026-12-15T00:00:00.000Z',
    run: { ordinal: 1, label: '第 1 次', createdAt: '2026-12-15T00:00:00.000Z', scopeLabel: '全书', manuscript: { revisionId: randomUUID(), revisionLabel: 'r1', journalSequence: 0 } },
    overview: { title: '概览表', rows: [] }, mustItems: { title: '必须处理的事项', items: [] }, categorySummaries: { title: '各类别摘要', entries: [] },
    findings: { title: '发现详单', entries: [row], omitted: 0 }, appendix: { title: '附录', configuration: { schema: 's', version: '1', digest: 'a'.repeat(64) }, categories: [] } });
  const files = (row: ReviewReportFindingEntry) => (['docx', 'pdf', 'markdown'] as const).map((format) => {
    const { bytes, fidelity } = renderReportExport({ bookTitle: '合成书名', version: 1, generatedAt: '2026-12-15T00:00:00.000Z', record: record(row) }, format, { emit: true });
    return { text: format === 'docx' ? readDocx(bytes!).text.map((part) => part.text).join('\n') : new TextDecoder().decode(bytes!), row: fidelity.find((item) => item.key === 'report-quotations') };
  });

  it('writes the paragraph as labelled context, with no model words and no text to change to, in every format', () => {
    const judged = judgeQuotation(facts({ quote: '模型写出的文字', record: { level: 'context' } }), SOURCE);
    for (const file of files(reportEntryOf(entry, judged, true))) {
      expect(file.text).not.toContain('模型写出的文字');
      expect(file.text).not.toContain('改成这样');
      expect(file.text).not.toContain('引文未逐字匹配');
      expect(file.text).toContain('（未能逐字定位）');
      expect(file.text).toContain('所在段落（上下文，非引文）');
      expect(file.text).toContain(TEXTS[0]!.slice(0, 9));
      expect(file.row).toMatchObject({ count: 1 });
    }
  });

  it('keeps a proposal as words beside its places, and says nothing extra about a verbatim row', () => {
    const guessed = judgeQuotation(facts({ blockId: ids[1]!, toGrapheme: 6, quote: '合成重句一遍', record: { level: 'candidates' } }), SOURCE);
    const row = reportEntryOf(entry, guessed, true);
    expect(row).toMatchObject({ originalText: '合成重句一遍', suggestedText: null });
    for (const { text } of files(row)) {
      expect(text).toContain('第 2 段第 1、2 处');
      expect(text).toContain('选定位置前不能直接应用');
    }
    const settled = reportEntryOf({ ...entry, summary: '合成意见。', rationale: '合成意见。', reason: '合成意见。' }, judgeQuotation(facts({}), SOURCE), true);
    expect(settled).toMatchObject({ originalText: '合成原句甲只此一处', suggestedText: '改成这样', quotation: { level: 'verbatim' } });
    for (const file of files(settled)) { expect(file.row).toBeUndefined(); expect(file.text).not.toContain('原文核对'); }
  });
});
