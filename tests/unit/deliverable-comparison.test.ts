import { describe, expect, it } from 'vitest';
import type { ReviewDeliverableParticipant, ReviewDeliverableReading } from '../../src/service/production-documents.js';
import { comparedParagraphs, deliverableCoverage, deliverableSections, placeRanges, sectionsAreExact } from '../../src/service/review/deliverable-comparison.js';
import { reviewCategoryKindDefinition } from '../../src/service/review/review-category-kind.js';
import { deliverableCoverageLines } from '../../src/renderer/review-labels.js';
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
    expect(deliverableCoverageLines(coverage).map((line) => line.text)).toEqual(['新闻稿《新闻稿》版本 1：只比对了开头一部分', '没有比对：新闻稿《新闻稿》版本 1 第 2 段（当时只读了这一段的开头）',
      '没有比对：新闻稿《新闻稿》版本 1 第 3 段起（当时没有读后面的 3 段）', '重新审阅时会比对全文。']);
    expect(deliverableCoverage(reading(participant([told(1, '首印五千册。', {})])), [{ ordinal: 1, code: null }]).complete).toBe(true);
  });
});

it('says of a long document alone that its paragraphs were picked, also when every section was compared', () => {
  const long = { ...whole(Array.from({ length: 90 }, (_, index) => told(index + 1, filler(index, 200)))), title: '长稿' };
  // Two sections, and still whole in every request.
  const short = { ...whole(Array.from({ length: 40 }, (_, index) => told(index + 1, filler(index, 60)))), title: '短稿' };
  const lines = (...documents: ReviewDeliverableParticipant[]) => deliverableCoverageLines(deliverableCoverage(reading(...documents),
    [{ ordinal: 1, code: null, compared: documents.map((document) => [[0, document.paragraphs.length - 1]]) }])).map((line) => line.text);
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
  expect(deliverableCoverageLines(scattered)[1]!.text).toBe('没有比对：新闻稿《新闻稿》版本 1 第 26–30 段、第 40–44 段（这一部分所在的比对没有完成）');
});
