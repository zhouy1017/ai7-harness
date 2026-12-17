import { describe, expect, it } from 'vitest';
import type { ReviewDeliverableParticipant, ReviewDeliverableReading } from '../../src/service/production-documents.js';
import { comparedParagraphs, deliverableCoverage, deliverableCoverageLine, deliverableSections, placeRanges, sectionsAreExact } from '../../src/service/review/deliverable-comparison.js';
import { reviewCategoryKindDefinition } from '../../src/service/review/review-category-kind.js';
import { houseAnnotationWords } from '../../src/renderer/editorial-mark-labels.js';
import { learningDisclosureWords } from '../../src/renderer/learning-management-labels.js';
import { deliverableCoverageView, earlierFindings, reviewClauseLine, reviewNoFindingsLine, withoutDocumentIdentities } from '../../src/renderer/review-labels.js';
import { setTechnicalLayerVisible } from '../../src/renderer/technical-layer.js';
import { filler } from '../support/deliverable-review.js';

type Paragraph = ReviewDeliverableParticipant['paragraphs'][number];
const told = (position: number, text: string, more: Partial<Paragraph> = { graphemes: [...text].length }): Paragraph =>
  ({ ref: `deliverable/news-release/${position}`, position, text, truncated: false, ...more });
const participant = (paragraphs: Paragraph[], more: Partial<ReviewDeliverableParticipant> = {}): ReviewDeliverableParticipant => ({ documentId: 'd', typeId: 'news-release', typeLabel: '新闻稿',
  title: '新闻稿', versionLabel: '版本 1', revisionId: 'r', revisionDigest: 'a'.repeat(64), sourceDigest: 'b'.repeat(64), laterSaves: 0, omittedParagraphs: 0, paragraphs, ...more });
const whole = (paragraphs: Paragraph[], positions = paragraphs.at(-1)!.position): ReviewDeliverableParticipant => participant(paragraphs, { sections: deliverableSections(paragraphs, positions) });
const reading = (...participants: ReviewDeliverableParticipant[]): ReviewDeliverableReading => ({ participants, leftOut: [], unavailableReason: null });
const contract = (document: ReviewDeliverableParticipant) => reviewCategoryKindDefinition({ categoryId: 'cross-deliverable-consistency', label: '跨交付物一致性', output: 'annotation', riskPointsOnly: false,
  clauses: [{ clauseId: 'cross-deliverable-consistency/1', text: '比较。' }], procedure: { procedureId: 'ai7-review-procedure/cross-deliverable-consistency', title: '跨交付物一致性检查', version: '1' }, deliverables: [document] });
/** What a review froze before whole texts were compared: the beginning, a paragraph cut short, and a count of the rest. */
const EARLIER = participant([told(1, '首印五千册。', {}), told(2, '甲'.repeat(2_000), { truncated: true })], { omittedParagraphs: 3 });

describe('sections of one finalized text', () => {
  it('cover every paragraph exactly once, in order, the empty ones included', () => {
    const paragraphs = Array.from({ length: 150 }, (_, index) => told(index * 2 + 2, filler(index, 40 + index * 13)));
    const document = whole(paragraphs, 301), sections = document.sections!;
    expect(sections.flatMap((section) => paragraphs.slice(section.from, section.to))).toEqual(paragraphs);
    expect(sections.flatMap((section) => Array.from({ length: section.endPosition - section.startPosition + 1 }, (_, index) => section.startPosition + index)))
      .toEqual(Array.from({ length: 301 }, (_, index) => index + 1));
    expect(sections.every((section) => section.graphemes <= 5_000 && section.to - section.from <= 32)).toBe(true);
    expect(sectionsAreExact(document)).toBe(true);
    expect(sectionsAreExact({ ...document, paragraphs: paragraphs.map((paragraph, at) => at === 149 ? { ...paragraph, text: '改过。' } : paragraph) })).toBe(false);
  });

  it('take their turn so that the requests of a whole review carry every paragraph, each within its bounds', () => {
    const document = whole(Array.from({ length: 400 }, (_, index) => told(index + 1, filler(index, 200))));
    const carry = comparedParagraphs([document]);
    for (const requests of [1, 3, 40]) {
      const each = Array.from({ length: requests }, (_, index) => carry({ ordinal: index + 1, texts: ['望潮港的船。'] }, requests)[0]!);
      expect(placeRanges([...new Set(each.flat())].sort((left, right) => left - right))).toEqual([[0, 399]]);
      const sections = Math.ceil(document.sections!.length / requests);
      expect(each.every((places) => places.reduce((sum, place) => sum + document.paragraphs[place]!.graphemes!, 0) <= (sections + 1) * 5_000)).toBe(true);
    }
  });

  it('bring the paragraphs that share a name or count the same thing, with the other half of one cut in two', () => {
    const paragraphs = Array.from({ length: 200 }, (_, index) => told(index + 1, filler(index, 100)));
    paragraphs[150] = told(151, '船长顾远山在码头登记时只带了');
    paragraphs[151] = told(152, '九名水手。');
    const places = comparedParagraphs([whole(paragraphs)])({ ordinal: 1, texts: ['船长顾远山带着十二名水手离开。'] }, 40)[0]!;
    expect(places).toEqual(expect.arrayContaining([150, 151]));
  });
});

describe('earlier records and short documents', () => {
  it('keep the exact contract they were frozen under', () => {
    // Both digests were computed by the code before Issue #1938.
    expect(contract(EARLIER).promptContractDigest).toBe('d701b34e20f6c560fee62e098236504ada458a80c07a390071a13ffe9a4f7755');
    expect(contract(whole([told(1, '首印五千册。')])).promptContractDigest).toBe('7803ae93b8fd30a056cb9d19795e4b652dc1a4658a8bc1794183b11f352f71ae');
  });

  it('say what was read then, never the whole text', () => {
    const coverage = deliverableCoverage(reading(EARLIER), [{ ordinal: 1, code: null }]);
    expect(coverage).toMatchObject({ complete: false, documents: [{ sections: null, missing: [{ from: 2, to: 2 }, { from: 3, to: null, reason: '当时没有读后面的 3 段' }] }] });
    expect(deliverableCoverageView(coverage)).toEqual({ lead: '重新审阅时会比对全文。', folds: [],
      lines: [{ open: true, text: '新闻稿《新闻稿》版本 1：只比对了开头一部分；没有比对第 2 段（当时只读了这一段的开头）；没有比对第 3 段起（当时没有读后面的 3 段）' }] });
    expect(deliverableCoverage(reading(participant([told(1, '首印五千册。', {})])), [{ ordinal: 1, code: null }]).complete).toBe(true);
  });
});

it('says of a long document alone that its paragraphs were picked, also when every section was compared', () => {
  const long = { ...whole(Array.from({ length: 90 }, (_, index) => told(index + 1, filler(index, 200)))), title: '长稿' };
  // Two sections, and still whole in every request.
  const short = { ...whole(Array.from({ length: 40 }, (_, index) => told(index + 1, filler(index, 60)))), title: '短稿' };
  const lines = (...documents: ReviewDeliverableParticipant[]) => deliverableCoverageView(deliverableCoverage(reading(...documents),
    [{ ordinal: 1, code: null, compared: documents.map((document) => [[0, document.paragraphs.length - 1]]) }])).lines.map((line) => line.text);
  expect(lines(long, short)).toEqual(['新闻稿《长稿》版本 1：共 4 节，已比对 4 节', '新闻稿《短稿》版本 1：共 2 节，已比对 2 节',
    '《长稿》篇幅较长，按共有的人名、时间、数字和说法挑段对照，换了说法的矛盾可能漏掉。']);
  expect(lines(short)).toEqual(['新闻稿《短稿》版本 1：共 2 节，已比对 2 节']);
});

it('names a part outside the chosen manuscript range apart from one whose request failed', () => {
  const document = whole(Array.from({ length: 90 }, (_, index) => told(index + 1, filler(index, 200))));
  const coverage = deliverableCoverage(reading(document), [{ ordinal: 1, code: null, compared: [[[0, 24]]] }, { ordinal: 2, code: 'adapter-failure' }, { ordinal: 3, code: 'out-of-scope' }, { ordinal: 4, code: 'out-of-scope' }]);
  expect(coverage.documents[0]).toMatchObject({ sections: 4, comparedSections: 1,
    missing: [{ from: 26, to: 50, reason: '这一部分所在的比对没有完成' }, { from: 51, to: 90, reason: '这次选的稿件范围没有轮到这一部分' }] });
  expect(coverage).toMatchObject({ complete: false, openParts: 1, beyondRetry: true });
  const scattered = { ...coverage, documents: [{ ...coverage.documents[0]!, missing: [26, 40].map((from) => ({ from, to: from + 4, reason: '这一部分所在的比对没有完成' })) }] };
  expect(deliverableCoverageView(scattered).lines[0]!.text).toBe('新闻稿《新闻稿》版本 1：共 4 节，已比对 1 节；没有比对第 26–30 段、第 40–44 段（这一部分所在的比对没有完成）');
});

it('keeps a long list short: what to do first, five rows, and the rest under its count', () => {
  const documents = Array.from({ length: 16 }, (_, index) => ({ ...whole([told(1, filler(index, 60))]), title: `稿${index + 1}` }));
  const all = deliverableCoverage({ ...reading(...documents), leftOut: Array.from({ length: 7 }, (_, index) => ({ documentId: `l${index}`, title: `另${index + 1}`, reason: '本书不做' })) }, [{ ordinal: 1, code: 'adapter-failure' }]);
  const view = deliverableCoverageView(all);
  expect(view.lead).toBe('可以再审一次，从头比对。');
  expect(view.lines).toHaveLength(7);
  expect(view.lines.at(-1)!.text).toBe('没有参与：《另1》《另2》《另3》《另4》《另5》等 7 份（本书不做）');
  expect(view.folds.map((fold) => [fold.summary, fold.lines.length])).toEqual([['另有 11 份没有比完', 11], ['没有参与的 7 份（本书不做）', 7]]);
  const done = deliverableCoverageView(deliverableCoverage(reading(...documents), [{ ordinal: 1, code: null }]));
  expect([done.lead, done.lines, done.folds.map((fold) => fold.summary)]).toEqual([null, [], ['全文都已比对的 16 份，共 16 节']]);
});

it('counts a damaged document apart from the sections that were compared', () => {
  const coverage = deliverableCoverage({ ...reading(whole([told(1, '首印五千册。')])), leftOut: [{ documentId: 'x', title: '坏了的新闻稿', reason: '这份文档的记录已损坏，读不出来', owed: true }, { documentId: 'y', title: '海报', reason: '本书不做' }] }, [{ ordinal: 1, code: null }]);
  expect(deliverableCoverageLine(coverage)).toBe('交付物没有比完：参加比对的 1 节都已比对，另有 1 份没能参与。');
});

it('cites a deliverable by its title, version and paragraph, without an identity', () => {
  setTechnicalLayerVisible(false);
  const id = '2d32cac8-0000-4000-8000-000000000001';
  expect(reviewClauseLine({ clauseId: 'deliverable/news-release/65', documentTitle: `新闻稿《首发稿》版本 2 · 文档 ${id} · 修订 ${id} · 第 65 段（只读）`, text: '首印五千册。' }))
    .toBe('比对来源：新闻稿《首发稿》版本 2 · 第 65 段：首印五千册。');
  // As the annotation on the manuscript recorded it.
  expect(withoutDocumentIdentities(`交付物（只读） · 新闻稿《首发稿》版本 2 · 文档 ${id} · 修订 ${id} · 第 65 段（只读） · deliverable/news-release/2/65`)).toBe('交付物 · 新闻稿《首发稿》版本 2 · 第 65 段');
  expect(withoutDocumentIdentities('错别字与用法条款')).toBe('错别字与用法条款');
});

it('never says that a stopped review found nothing when it did', () => {
  expect(reviewNoFindingsLine({ categories: [{}, { unplacedFindings: 2 }] })).toBe('已找到 2 条发现，还没有放到稿件上。');
  expect(reviewNoFindingsLine({ categories: [{}] })).toBe('这次审阅还没有发现。');
});

it('names what earlier reviews found and nobody has decided, with the way to it', () => {
  const categories = [{ earlierFindings: [{ reviewRunId: 'b', ordinal: 2, pending: 1 }, { reviewRunId: 'a', ordinal: 1, pending: 3 }] }, { earlierFindings: [{ reviewRunId: 'a', ordinal: 1, pending: 1 }] }];
  expect(reviewNoFindingsLine({ categories })).toBe('这次没有新的发现。');
  expect(earlierFindings({ categories })).toEqual([{ reviewRunId: 'b', line: '第 2 次审阅找到的 1 条仍待处理。', open: '查看第 2 次审阅' }, { reviewRunId: 'a', line: '第 1 次审阅找到的 4 条仍待处理。', open: '查看第 1 次审阅' }]);
});

it('reads a rule by its title and a source by its edition outside the developer mode', () => {
  const note = 'V01/v1 · 辞书推荐（建议改） · 《现代汉语常用词表（第2版）》（2021 第2版） · 文字版取自 zispace/hanzi-words-cycb 仓库的提交 712fb0f0c420f6ceca0778ca46eb3cc3cbc5a9d8（文件「现代汉语常用词表（第2版）.tsv」），仅取词语与频序号。 · 收录“合成”；可能是不常用的写法，请核对';
  setTechnicalLayerVisible(false);
  expect(houseAnnotationWords(note)).toBe('辞书推荐（建议改） · 《现代汉语常用词表（第2版）》（2021 第2版） · 文字版取自公开整理的电子版，仅取词语与频序号。 · 收录“合成”；可能是不常用的写法，请核对');
  expect(houseAnnotationWords('C01/v2 · 请编辑复核')).toBe('请编辑复核');
  expect(houseAnnotationWords('有限条款检查 · N01/v1 · 小数点前补零。')).toBe('有限条款检查 · 小数点前补零。');
  expect(learningDisclosureWords('发送给 opencode-go · deepseek-v4.1-flash 整理，再由 opencode-go · deepseek-v4-pro 归纳。')).not.toMatch(/opencode-go|deepseek-v4/u);
  setTechnicalLayerVisible(true);
  expect(houseAnnotationWords(note)).toBe(note);
  setTechnicalLayerVisible(false);
});
