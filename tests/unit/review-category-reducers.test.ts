import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { deriveCoverageManifest, UNIT_BUDGET_GRAPHEMES, type ManifestBlockInput } from '../../src/service/analysis/coverage-manifest.js';
import { OUT_OF_SCOPE_GAP_REASON } from '../../src/service/analysis/reuse-plan.js';
import { REVIEW_CATEGORY_UNIT_RESULT_SCHEMA, REVIEW_CROSS_CHAPTER_RESULT_SCHEMA, parseReviewCategoryUnitResult, parseReviewCrossChapterResult, reviewCrossChapterRequestDigest, type ReviewUnitFinding } from '../../src/service/review/review-category-contract.js';
import { graphemeCount, locateQuotation, sliceGraphemes } from '../../src/service/analysis/factual-review-contract.js';
import { applyReviewCrossChapter, reduceReviewCategory, reviewCrossChapterInput, type ReviewUnitOutcome } from '../../src/service/review/review-category-reducers.js';
import type { ReviewBaselineSource } from '../../src/shared/protocol.js';
import { markRetrievalResult, prepareRetrievalResult } from '../../src/service/retrieval/result-validator.js';

// A review category's reduction over a synthetic manifest (Issue #417): Reference Integrity anchors
// every finding in the block it named or excludes it with the reason, duplicates merge, identities are
// content-derived, and a unit the plan left out of scope is a gap the Run did not lose.

function block(position: number, kind: ManifestBlockInput['kind'], text: string): ManifestBlockInput {
  return {
    blockId: `blk_${createHash('sha256').update(`review-block-${position}`).digest('hex').slice(0, 24)}`,
    position,
    kind,
    level: kind === 'heading' ? 1 : null,
    text,
    digest: createHash('sha256').update(text).digest('hex'),
    graphemes: graphemeCount(text),
  };
}

// Two sections, so two units; every finding below names a block of the first, which has no overlap.
const blocks = [
  block(1, 'heading', '合成的第一节'),
  block(2, 'paragraph', '清晨的集市上人来人往，卖菜的老人把秤杆擦得锃亮。'),
  block(3, 'paragraph', '他说明天再来，明天却下起了雨。'),
  block(4, 'paragraph', '码头边停着三艘渔船，其中一艘刚刚刷过桐油。'),
  block(5, 'paragraph', '账本上写着 2024 年买进 3 艘船。'),
  block(6, 'heading', '合成的第二节'),
  block(7, 'paragraph', '傍晚的风从河面吹过来。'),
];
const byId = new Map(blocks.map((entry) => [entry.blockId, entry] as const));
const manifest = deriveCoverageManifest({
  bookId: randomUUID(), manuscriptId: randomUUID(), branchId: randomUUID(), revisionId: randomUUID(),
  revisionLabel: 'r1', revisionDigest: 'e'.repeat(64), blocks,
});

function synthesisFixture() {
  const quoted = blocks[4]!;
  const localManifest = { ...manifest, units: manifest.units.map((unit) => unit.ordinal === 2 ? { ...unit, overlapBlockIds: [quoted.blockId] } : unit) };
  const outcomes: ReviewUnitOutcome[] = [1, 2].map((ordinal) => ({ state: 'closed', unitOrdinal: ordinal,
    result: { schema: REVIEW_CATEGORY_UNIT_RESULT_SCHEMA, unitOrdinal: ordinal,
      findings: [{ blockOrdinal: ordinal === 1 ? 5 : 1, quote: '2024', severity: 'should', note: '年份写法需统一。' }] } }));
  const baseline: ReviewBaselineSource = { resultSetId: 'baseline-set', revisionId: 'baseline-revision', digest: 'a'.repeat(64),
    manuscriptPin: manifest.manuscript, omitted: 0,
    leads: [{ ref: 'baseline-1', kind: 'timeline', text: '合成时间线线索。', ranges: [{ blockId: quoted.blockId, fromGrapheme: 6, toGrapheme: 10 }] }] };
  const input = { categoryId: 'style-and-format', manifest: localManifest, outcomes, blocks: byId, exactOccurrences: true };
  return { input, baseline, payload: reviewCrossChapterInput(input, baseline, 'c'.repeat(64)) };
}

describe('bounded review cross-chapter synthesis', () => {
  it('groups one exact occurrence while preserving both original unit references and source pins', () => {
    const { payload, baseline } = synthesisFixture();
    expect(payload.findings).toHaveLength(1);
    expect(payload.findings[0]!.unitFindingRefs?.map((ref) => ref.unitOrdinal)).toEqual([1, 2]);
    expect(payload.findings[0]!.unitFindingRefs?.every((ref) => /^[0-9a-f]{64}$/u.test(ref.resultDigest))).toBe(true);
    expect(payload.baseline).toEqual(baseline);
    expect(payload.evidence[0]!.quote).toBe('2024');
    expect(reviewCrossChapterRequestDigest(payload)).not.toBe(reviewCrossChapterRequestDigest({ ...payload, baseline: { ...baseline, revisionId: 'later' } }));
  });

  it('keeps a grounded card and excludes an invented evidence reference without losing its sibling', () => {
    const { input, baseline } = synthesisFixture();
    const payload = reviewCrossChapterInput(input, { ...baseline, leads: [...baseline.leads, { ref: 'baseline-2', kind: 'timeline',
      text: '另一处合成线索。', ranges: [{ blockId: blocks[1]!.blockId, fromGrapheme: 0, toGrapheme: 2 }] }] }, 'c'.repeat(64));
    const entry = { anchorRef: 'e1', evidenceRefs: ['e1'], severity: 'should', note: '跨章年份写法不一致，请核对。', clauseId: 'style-and-format/2' };
    const parsed = parseReviewCrossChapterResult(JSON.stringify({ schema: REVIEW_CROSS_CHAPTER_RESULT_SCHEMA,
      findings: [{ ...entry, evidenceRefs: ['e1', 'e2'] }, entry, { ...entry, anchorRef: 'invented', evidenceRefs: ['invented'] }] }), payload, ['style-and-format/2']);
    expect(parsed.ok).toBe(true); if (!parsed.ok) return;
    const reduced = applyReviewCrossChapter(reduceReviewCategory(input), { state: 'closed', findings: [], usage: null,
      requestDigest: reviewCrossChapterRequestDigest(payload), result: parsed.result }, input.categoryId);
    expect(reduced.findings).toHaveLength(1);
    expect(reduced.findings[0]).toMatchObject({ sourceRange: payload.evidence[0]!.sourceRange, quote: '2024', note: entry.note });
    expect(reduced.findings[0]!.unitFindingRefs).toHaveLength(2);
    expect(reduced.findings[0]!.crossChapter?.baseline?.revisionId).toBe('baseline-revision');
    expect(reduced.findings[0]!.crossChapter?.evidence.map((evidence) => evidence.ref)).toEqual(['e1', 'e2']);
    expect(reduced.excluded).toHaveLength(1);
    expect(reduced.excluded[0]!.rawText).toContain('invented');
    expect(reduced.reducerClosure.state).toBe('closed-with-gaps');
  });

  it('drops unknown evidence only, adds its anchor and accepts an optional clause', () => {
    const { payload } = synthesisFixture();
    const parsed = parseReviewCrossChapterResult('说明```JSON\n{"schema":"other","extra":true,"findings":[' +
      JSON.stringify({ anchorRef: 'e1', evidenceRefs: ['unknown'], severity: '严重', note: '保留。' }) + ',{"anchorRef":', payload, []);
    expect(parsed).toMatchObject({ ok: true, result: { findings: [{ anchor: payload.evidence[0], evidence: [payload.evidence[0]], severity: 'must', clauseId: null }] } });
    expect(parsed.ok && parsed.result.salvaged).toContainEqual({ section: 'findings', index: 0, reason: 'evidence-normalized' });
  });

  it('withholds stale and out-of-scope baseline words from the model input', () => {
    const { input, baseline } = synthesisFixture();
    const stale = reviewCrossChapterInput(input, { ...baseline, manuscriptPin: { ...baseline.manuscriptPin, revisionDigest: 'b'.repeat(64) } }, 'c'.repeat(64));
    expect(stale.baseline?.leads).toEqual([]);
    expect(stale.omitted.baselineLeads).toBe(1);
    const narrow = reviewCrossChapterInput({ ...input, outcomes: [input.outcomes[0]!] }, { ...baseline,
      leads: [{ ...baseline.leads[0]!, ranges: [...baseline.leads[0]!.ranges, { blockId: blocks[6]!.blockId, fromGrapheme: 0, toGrapheme: 2 }] }] }, 'c'.repeat(64));
    expect(narrow.baseline?.leads).toEqual([]);
    expect(JSON.stringify(narrow)).not.toContain('合成时间线线索');
  });
});

const located: ReviewUnitFinding = { quote: '人来人往', blockOrdinal: 2, severity: 'should', note: '合成的说明。', replacement: '熙熙攘攘', clauseId: 'typos-and-usage/1' };
const findings: ReviewUnitFinding[] = [
  located,
  { quote: '明天', blockOrdinal: 3, severity: 'note', note: '出现两次，锚点不唯一。', replacement: '次日' },
  { quote: '不在此处的文字', blockOrdinal: 4, severity: 'must', note: '块中没有这段文字。', replacement: '任意' },
  // The same words and the same replacement again: one finding, listing where else it was reported.
  { ...located, severity: 'must' },
  // The same words with another replacement: a second finding.
  { ...located, replacement: '摩肩接踵' },
  // Full-width digits fold onto the ASCII the block holds, and the replacement is exactly that text.
  { quote: '２０２４', blockOrdinal: 5, severity: 'note', note: '数字用法。', replacement: '2024' },
];

function reduce(categoryId = 'typos-and-usage', second: ReviewUnitOutcome = { unitOrdinal: 2, state: 'closed', result: { schema: REVIEW_CATEGORY_UNIT_RESULT_SCHEMA, unitOrdinal: 2, findings: [] } }) {
  return reduceReviewCategory({
    categoryId,
    manifest,
    blocks: byId,
    outcomes: [{ unitOrdinal: 1, state: 'closed', result: { schema: REVIEW_CATEGORY_UNIT_RESULT_SCHEMA, unitOrdinal: 1, findings } }, second],
  });
}

describe('a review category reduction', () => {
  it('resolves own-only and overlap-inclusive ordinals to the same exact range (#1022)', () => {
    const paragraphs = [block(1, 'paragraph', '甲'.repeat(UNIT_BUDGET_GRAPHEMES)), block(2, 'paragraph', '开头👩‍💻Ａ　Ｂ结尾')];
    const split = deriveCoverageManifest({ bookId: randomUUID(), manuscriptId: randomUUID(), branchId: randomUUID(), revisionId: randomUUID(), revisionLabel: 'r1', revisionDigest: 'e'.repeat(64), blocks: paragraphs });
    expect(split.units).toHaveLength(2);
    expect(split.units[1]!.overlapBlockIds).toEqual([paragraphs[0]!.blockId]);
    expect(locateQuotation(paragraphs[1]!.text, 'A B')).toEqual({ state: 'verified', fromGrapheme: 3, toGrapheme: 6 });
    const results = [1, 2].map((blockOrdinal) => reduceReviewCategory({
      categoryId: 'typos-and-usage', manifest: split, blocks: new Map(paragraphs.map((entry) => [entry.blockId, entry])),
      outcomes: [{ unitOrdinal: 2, state: 'closed', result: { schema: REVIEW_CATEGORY_UNIT_RESULT_SCHEMA, unitOrdinal: 2, findings: [{ quote: 'A B', blockOrdinal, severity: 'should', note: '合成重叠回归', replacement: '丙' }] } }],
    }));
    for (const result of results) {
      expect(result.excluded).toEqual([]);
      expect(result.findings).toHaveLength(1);
      expect(result.findings[0]!.quote).toBe('Ａ　Ｂ'); // Existing replay requests retain the model's already-verifiable quote.
      expect(result.findings[0]!.sourceRange).toEqual({ blockId: paragraphs[1]!.blockId, fromGrapheme: 3, toGrapheme: 6 });
      expect(sliceGraphemes(paragraphs[1]!.text, 3, 6)).toBe('Ａ　Ｂ');
    }
    expect(results[0]!.findings[0]!.findingId).toBe(results[1]!.findings[0]!.findingId);
    const duplicate = { quote: 'A B', severity: 'should' as const, note: '合成重叠回归', replacement: '丙' };
    const merged = reduceReviewCategory({
      categoryId: 'typos-and-usage', manifest: split, blocks: new Map(paragraphs.map((entry) => [entry.blockId, entry])),
      outcomes: [{ unitOrdinal: 2, state: 'closed', result: { schema: REVIEW_CATEGORY_UNIT_RESULT_SCHEMA, unitOrdinal: 2, findings: [1, 2].map((blockOrdinal) => ({ ...duplicate, blockOrdinal })) } }],
    });
    expect(merged.findings).toHaveLength(1);
    expect(merged.findings[0]!.findingId).toBe(results[0]!.findings[0]!.findingId);
    expect(merged.findings[0]!.mergedFrom).toEqual([{ unitOrdinal: 2, blockOrdinal: 2, findingOrdinal: 2 }]);
  });
  it.each([1, 2])('excludes a partial grapheme through declared and fallback locations: ordinal %i (#1022)', (blockOrdinal) => {
    const paragraphs = [block(1, 'paragraph', '甲'.repeat(UNIT_BUDGET_GRAPHEMES)), block(2, 'paragraph', '开头👩‍💻Ａ　Ｂ结尾')];
    const split = deriveCoverageManifest({ bookId: randomUUID(), manuscriptId: randomUUID(), branchId: randomUUID(), revisionId: randomUUID(), revisionLabel: 'r1', revisionDigest: 'e'.repeat(64), blocks: paragraphs });
    const reduction = reduceReviewCategory({
      categoryId: 'typos-and-usage', manifest: split, blocks: new Map(paragraphs.map((entry) => [entry.blockId, entry])),
      outcomes: [{ unitOrdinal: 2, state: 'closed', result: { schema: REVIEW_CATEGORY_UNIT_RESULT_SCHEMA, unitOrdinal: 2, findings: [{ quote: '💻', blockOrdinal, severity: 'should', note: '合成部分字素回归', replacement: '丙' }] } }],
    });
    expect(reduction.findings).toEqual([]);
    expect(reduction.excluded.map((entry) => entry.reason)).toEqual(['quote-not-found']);
    expect(reduction.excluded[0]).not.toHaveProperty('sourceRange');
  });
  it.each([
    { name: 'preserves a declared success even with another match', texts: ['目标', '目标'], ordinal: 1, state: 'verified' },
    { name: 'offers the places of a declared ambiguity without a replacement', texts: ['目标目标', '目标'], ordinal: 1, state: 'quote-ambiguous' },
    { name: 'refuses matches across blocks', texts: ['没有', '目标', '目标'], ordinal: 1, state: 'quote-ambiguous' },
    { name: 'refuses repeated matches within another block', texts: ['没有', '目标目标'], ordinal: 1, state: 'quote-ambiguous' },
    { name: 'refuses an absent quote', texts: ['没有', '仍然没有'], ordinal: 1, state: 'quote-not-found' },
    { name: 'fails closed with a missing declared record', texts: ['没有', '目标'], ordinal: 1, missing: 0, state: 'quote-not-found' },
    { name: 'fails closed with another missing envelope record', texts: ['没有', '目标', '目标'], ordinal: 1, missing: 2, state: 'quote-not-found' },
    { name: 'deduplicates envelope IDs', texts: ['没有', '目标'], ordinal: 1, repeatedId: true, state: 'verified' },
    { name: 'never searches outside the unit', texts: ['没有', '仍然没有'], ordinal: 1, outside: true, state: 'quote-not-found' },
    { name: 'rejects an identical resolved replacement', texts: ['没有', '目标'], ordinal: 1, replacement: '目标', state: 'replacement-identical' },
    { name: 'preserves Exact Fetch exclusion after recovery', texts: ['没有', '目标'], ordinal: 1, notFetched: true, state: 'not-exact-fetched' },
    { name: 'preserves Exact Fetch exclusion before whole-block fallback', texts: ['没有', '仍然没有'], ordinal: 1, notFetched: true, state: 'not-exact-fetched' },
  ])('$name (#1022)', ({ texts, ordinal, missing, repeatedId, outside, replacement, notFetched, state }) => {
    const inputs = texts.map((text, index) => block(index + 1, 'paragraph', text));
    const unit = { ...manifest.units[0]!, blockIds: inputs.map((entry) => entry.blockId), overlapBlockIds: repeatedId ? [inputs[1]!.blockId] : [] };
    const records = new Map(inputs.filter((_, index) => index !== missing).map((entry) => [entry.blockId, entry]));
    if (outside) { const extra = block(99, 'paragraph', '目标'); records.set(extra.blockId, extra); }
    const result = { schema: REVIEW_CATEGORY_UNIT_RESULT_SCHEMA, unitOrdinal: 1, findings: [{ quote: '目标', blockOrdinal: ordinal, severity: 'should' as const, note: '合成边界回归', replacement: replacement ?? '替换' }] };
    if (notFetched) markRetrievalResult(result, [{ collection: 'findings', ordinal: 0 }]);
    const reduction = reduceReviewCategory({ categoryId: 'typos-and-usage', manifest: { ...manifest, units: [unit] }, blocks: records, outcomes: [{ unitOrdinal: 1, state: 'closed', result }] });
    if (state !== 'not-exact-fetched') {
      expect(reduction.excluded).toEqual([]);
      expect(reduction.findings).toHaveLength(1);
      const finding = reduction.findings[0]!;
      if (state === 'quote-ambiguous') {
        expect(finding.note).toContain('锚点不唯一');
        expect(finding.replacement).toBeNull();
        expect(finding.quotation?.level).toBe('candidates');
      }
      if (state === 'replacement-identical') expect(finding.replacement).toBeNull();
      if (outside) expect(finding.blockId).not.toBe(block(99, 'paragraph', '目标').blockId);
    } else {
      expect(reduction.findings).toEqual([]);
      expect(reduction.excluded.map((entry) => entry.reason)).toEqual([state]);
    }
  });
  it('keeps a retrieval quotation without Exact Fetch in the existing excluded appendix (#893)', () => {
    const result = { schema: REVIEW_CATEGORY_UNIT_RESULT_SCHEMA, unitOrdinal: 1, findings: [{ ...located }] };
    markRetrievalResult(result, [{ collection: 'findings', ordinal: 0 }]);
    const reduction = reduceReviewCategory({ categoryId: 'typos-and-usage', manifest, blocks: byId, outcomes: [{ unitOrdinal: 1, state: 'closed', result }] });
    expect(reduction.findings.length).toBe(0);
    expect(reduction.excluded.map((item) => [item.reason, item.reasonLabel])).toEqual([['not-exact-fetched', '未经精确取文']]);
    expect(reduction.excluded[0]).not.toHaveProperty('sourceRange');
  });
  it('marks the cited finding, not its accepted neighbour, when a v2 sibling was rejected before it (#1084)', () => {
    const anchored = { ...located, retrievalAnchor: { candidateId: 'c'.repeat(64) } };
    const text = JSON.stringify({ schema: REVIEW_CATEGORY_UNIT_RESULT_SCHEMA, unitOrdinal: 1,
      findings: [{ ...located, replacement: located.quote }, anchored, { quote: '秤杆', blockOrdinal: 2, severity: 'note', note: '合成的说明。', replacement: '杆秤' }] });
    const validated = prepareRetrievalResult(text, null);
    expect(validated.rejected.map((entry) => [entry.collection, entry.ordinal])).toEqual([['findings', 1]]);
    const parsed = parseReviewCategoryUnitResult(validated.text, { unitOrdinal: 1, blockCount: 5, output: 'change-suggestion', clauseIds: ['typos-and-usage/1'] });
    if (!parsed.ok) throw new Error(parsed.code);
    expect(parsed.result.acceptedIndexes).toEqual([0, 1, 2]);
    markRetrievalResult(parsed.result, validated.rejected);
    const reduction = reduceReviewCategory({ categoryId: 'typos-and-usage', manifest, blocks: byId, outcomes: [{ unitOrdinal: 1, state: 'closed', result: parsed.result }] });
    expect(reduction.findings.map((finding) => finding.quote)).toEqual([located.quote, '秤杆']);
    expect(reduction.excluded.map((entry) => [entry.reason, entry.findingIndex ?? entry.quote])).toEqual([['not-exact-fetched', located.quote]]);
  });
  it('reads two units over the two synthetic sections', () => {
    expect(manifest.units).toHaveLength(2);
    expect(manifest.units[0]!.overlapBlockIds).toEqual([]);
    expect(manifest.units[0]!.blockIds).toEqual(blocks.slice(0, 5).map((entry) => entry.blockId));
  });

  it('preserves anchored and disclosed annotations while merging duplicates', () => {
    const reduction = reduce();
    expect(reduction.findings).toHaveLength(5);
    expect(reduction.findings[0]!.sourceRange).toEqual({ blockId: blocks[1]!.blockId, fromGrapheme: 6, toGrapheme: 10 });
    expect(reduction.findings[0]!.mergedFrom).toEqual([{ unitOrdinal: 1, blockOrdinal: 2, findingOrdinal: 4 }]);
    expect(reduction.findings.some((finding) => finding.note.includes('锚点不唯一'))).toBe(true);
    expect(reduction.findings.some((finding) => finding.note.includes('引文未逐字匹配') && finding.replacement === null)).toBe(true);
    expect(reduction.excluded).toEqual([]);
    expect(reduction.findingCounts).toMatchObject({ listed: 6, located: 6, excluded: 0, merged: 1 });
  });

  it('mints the same identities for the same findings, and never shares one across categories', () => {
    const once = reduce().findings.map((finding) => finding.findingId);
    expect(once.every((id) => /^rfd_[0-9a-f]{24}$/u.test(id))).toBe(true);
    expect(reduce().findings.map((finding) => finding.findingId)).toEqual(once);
    const other = reduce('literary-expression').findings.map((finding) => finding.findingId);
    expect(other.some((id) => once.includes(id))).toBe(false);
  });

  it('counts a unit left out of scope as unreviewed, not as a unit the Run lost', () => {
    const reduction = reduce('typos-and-usage', { unitOrdinal: 2, state: 'gap', code: 'out-of-scope', reason: OUT_OF_SCOPE_GAP_REASON });
    expect(reduction.gaps).toEqual([expect.objectContaining({ unitOrdinal: 2, code: 'out-of-scope', reason: '不在本次审阅范围内' })]);
    expect(reduction.coverage.unitsOutOfScope).toBe(1);
    expect(reduction.coverage.label).toBe('覆盖：部分 · 1/2 单元 · 1 个单元不在本次审阅范围内');
    expect(reduction.reducerClosure.stages[0]).toEqual({ stage: 'unit-validation', state: 'closed', inputCount: 1 });
  });
});

// #1435: all inputs below are public synthetic editorial examples.
describe('paragraph occurrence retention', () => {
  it.each([1, 2, undefined, 0, 1.5, 99])('keeps a change only on an explicitly selected repeated quotation (%s)', (occurrence) => {
    const result = reduceReviewCategory({ categoryId: 'typos-and-usage', manifest, blocks: byId,
      outcomes: [{ unitOrdinal: 1, state: 'closed', result: { schema: REVIEW_CATEGORY_UNIT_RESULT_SCHEMA,
        unitOrdinal: 1, findings: [{ ...findings[1]!, ...(occurrence === undefined ? {} : { occurrence }) }] } }] });
    const finding = result.findings[0]!;
    if (occurrence === 1 || occurrence === 2) {
      const start = occurrence === 2 ? 7 : 2;
      expect(finding).toMatchObject({ quote: '明天', replacement: '次日', quotation: { level: 'verbatim' }, sourceRange: { fromGrapheme: start, toGrapheme: start + 2 } });
      return;
    }
    // No valid occurrence: both places are offered, and the proposal stays words until the editor settles one.
    const blockId = blocks[2]!.blockId;
    expect(finding).toMatchObject({ quote: '明天', replacement: null, quotation: { level: 'candidates', candidateCount: 2,
      candidates: [{ blockId, fromGrapheme: 2, toGrapheme: 4 }, { blockId, fromGrapheme: 7, toGrapheme: 9 }] } });
    expect(finding.note).toContain('改为「次日」');
  });
  it('restores punctuation to the paragraph slice and retains the replacement', () => {
    const text = '他说「明天……再来——好吗」。';
    const localBlocks = new Map(byId);
    localBlocks.set(blocks[2]!.blockId, { ...blocks[2]!, text });
    const result = reduceReviewCategory({ categoryId: 'typos-and-usage', manifest, blocks: localBlocks,
      outcomes: [{ unitOrdinal: 1, state: 'closed', result: { schema: REVIEW_CATEGORY_UNIT_RESULT_SCHEMA,
        unitOrdinal: 1, findings: [{ quote: '"明天...再来--好吗"', blockOrdinal: 3,
          severity: 'should', note: '合成标点建议。', replacement: '明日再来。' }] } }] });
    expect(result.findings[0]).toMatchObject({ quote: '「明天……再来——好吗」', replacement: '明日再来。',
      sourceRange: { fromGrapheme: 2, toGrapheme: 14 } });
  });
});

describe('anchoring repair regressions (#1435)', () => {
  function run(texts: string[], entries: ReviewUnitFinding[], exactOccurrences = false, categoryId = 'typos-and-usage') {
    const inputs = texts.map((text, index) => block(index + 1, 'paragraph', text));
    return reduceReviewCategory({ categoryId, exactOccurrences, manifest: { ...manifest,
      units: [{ ...manifest.units[0]!, blockIds: inputs.map((entry) => entry.blockId), overlapBlockIds: [] }] },
      blocks: new Map(inputs.map((entry) => [entry.blockId, entry])), outcomes: [{ unitOrdinal: 1, state: 'closed',
        result: { schema: REVIEW_CATEGORY_UNIT_RESULT_SCHEMA, unitOrdinal: 1, findings: entries } }] });
  }
  const entry: ReviewUnitFinding = { quote: '说“好”', blockOrdinal: 1, severity: 'should', note: '合成建议。', replacement: '说“再见”' };
  it('preserves exact recovery in another block before considering punctuation in the named block', () => {
    const result = run(['他说"好"就走了。', '她说“好”就留下。'], [entry]);
    expect(result.findings[0]).toMatchObject({ quote: entry.quote, note: entry.note, replacement: entry.replacement,
      sourceRange: { fromGrapheme: 1, toGrapheme: 5 } });
    expect(result.findings[0]!.blockId).toBe(block(2, 'paragraph', '').blockId);
  });
  it('retains both selected occurrences as distinct suggestions', () => {
    const result = run(['他慢慢的走，她轻轻的笑。'], [1, 2].map((occurrence) => ({ ...entry, quote: '的', replacement: '地', occurrence })));
    expect(result.findings.map((finding) => finding.sourceRange.fromGrapheme)).toEqual([3, 9]);
    expect(new Set(result.findings.map((finding) => finding.findingId)).size).toBe(2);
  });
  it('keeps unchanged annotation ids byte-identical to base 2f6f14df', () => {
    // Literal results from running the base reducer on these same public synthetic inputs.
    const fallback = run(['今天天气晴朗。'], [{ ...entry, quote: '并不存在', replacement: '替换' }]).findings[0]!;
    expect(fallback).toMatchObject({ findingId: 'rfd_b75a21bab65708d7870ae8c6', quote: '并不存在', replacement: null });
    const repeated = run(['没有', '目标目标'], [{ ...entry, quote: '目标', replacement: '替换' }]).findings[0]!;
    expect(repeated).toMatchObject({ findingId: 'rfd_2512d2f5cd41359ade23aef2', quote: '目标', replacement: null });
  });
  it.each([false, true])('retains both unmatched annotations and their original quotations (occurrence reduction %s)', (exactOccurrences) => {
    const result = run(['今天天气晴朗。'], [{ ...entry, quote: '第一条意见', note: '第一条理由' }, { ...entry, quote: '第二条意见', note: '第二条理由' }], exactOccurrences);
    expect(new Set(result.findings.map((finding) => finding.findingId)).size).toBe(2);
    if (!exactOccurrences) expect(result.findings.map((finding) => finding.findingId)).toEqual(['rfd_3423bd96273c1743d1d3cd44', 'rfd_94ce1533af38cd50d9d6b87f']);
    expect(result.findings.map(({ quote, note, replacement }) => ({ quote, note, replacement }))).toEqual([
      { quote: '第一条意见', note: '【引文未逐字匹配】第一条理由', replacement: null },
      { quote: '第二条意见', note: '【引文未逐字匹配】第二条理由', replacement: null },
    ]);
  });
  it.each([
    ['style-and-format', '并不存在', '短标题', 'rfd_281bc2664c3639e5fcd71224', 'rfd_9b6bc644135e4905239265e1'],
    ['style-and-format', '短标题', '并不存在', 'rfd_281bc2664c3639e5fcd71224', 'rfd_972a37c6c867ad52028a4e8a'],
    ['plot-consistency', '并不存在', '短标题', 'rfd_a1160689b4f94667d8eb44e7', 'rfd_ba5f2b608a26fac9c02eb548'],
    ['plot-consistency', '短标题', '并不存在', 'rfd_a1160689b4f94667d8eb44e7', 'rfd_64a463ccfe6b96c7cf048c0a'],
  ])('keeps %s whole-block finding ids unique with %s first', (categoryId, first, second, baseId, laterId) => {
    const result = run(['短标题'], [first, second].map((quote) => ({ quote, blockOrdinal: 1, severity: 'note', note: `核对${quote}` })), true, categoryId);
    expect(result.findings.map((finding) => finding.findingId)).toEqual([baseId, laterId]);
    expect(result.findings.map((finding) => finding.quote)).toEqual([first, second]);
    expect(new Set(result.findings.map((finding) => finding.findingId)).size).toBe(result.findings.length);
  });
  it.each([undefined, 1])('preserves the base id for a repeated width-folded annotation (%s)', (occurrence) => {
    for (const replacement of [undefined, 'Ａ　Ｂ']) {
      const result = run(['Ａ　Ｂ与Ａ　Ｂ。'], [{ quote: 'A B', blockOrdinal: 1, severity: 'note', note: '合成建议', ...(occurrence === undefined ? {} : { occurrence }), ...(replacement === undefined ? {} : { replacement }) }]);
      expect(result.findings[0]).toMatchObject({ findingId: 'rfd_c4f9ee4cbaf86e57b64918e5', quote: 'Ａ　Ｂ', replacement: null,
        sourceRange: { fromGrapheme: 0, toGrapheme: 3 } });
    }
  });
  it('offers places for a missing or invalid occurrence, and keeps a punctuation match for individual acceptance only', () => {
    for (const occurrence of [undefined, 1.5, 99]) {
      const result = run(['我的书放在桌上，他慢慢的走。'], [{ ...entry, quote: '的', replacement: '地', ...(occurrence === undefined ? {} : { occurrence }) }]);
      expect(result.findings[0]).toMatchObject({ replacement: null, quotation: { level: 'candidates', candidateCount: 2 },
        note: '【锚点不唯一】合成建议。（建议改法：改为「地」；选定位置前不能直接应用）', sourceRange: { fromGrapheme: 1, toGrapheme: 2 } });
    }
    const result = run(['他说「明天再来」。'], [{ ...entry, quote: '"明天再来"', replacement: '"次日再来"' }]);
    expect(result.findings[0]).toMatchObject({ quote: '「明天再来」', replacement: '"次日再来"', quotation: { level: 'verbatim', punctuationAligned: true }, note: '【锚点不唯一】（标点已与原稿对齐）合成建议。' });
  });
});

it('stores the manuscript slice without changing a normalized legacy finding id', () => {
  const run = (quote: string) => reduceReviewCategory({ categoryId: 'typos-and-usage', manifest, blocks: new Map([...byId, [blocks[0]!.blockId, { ...blocks[0]!, text: 'Ａ　Ｂ' }]]),
    outcomes: [{ unitOrdinal: 1, state: 'closed', result: { schema: REVIEW_CATEGORY_UNIT_RESULT_SCHEMA, unitOrdinal: 1,
      findings: [{ quote, blockOrdinal: 1, severity: 'should', note: '合成建议', replacement: '替换' }] } }] }).findings[0]!;
  expect(run('A B').quote).toBe('Ａ　Ｂ');
  expect(run('A B').findingId).toBe('rfd_b6d82dd5b5d0f37448fcc967');
  expect(run('Ａ　Ｂ').findingId).toBe('rfd_b6d82dd5b5d0f37448fcc967');
});
