import { describe, expect, it } from 'vitest';
import { askedItem, compareType, sameQuestion, type AskedItem, type FindingRecords, type LedgerItem, type NewReview } from '../../src/service/returned/identity-decision.js';
import { clauseOf } from '../../src/service/returned/identity.js';
import { comparePlace, RevisionWords, type RevisionBlock } from '../../src/service/returned/identity-text.js';
import type { ReturnedPlace } from '../../src/shared/protocol/returned-identity.js';
import type { ReviewLedgerAnchor, ReviewLedgerCheck, ReviewLedgerMemberProjection } from '../../src/shared/protocol/review-ledger.js';

const revision = (...texts: Array<string | RevisionBlock>): RevisionWords => new RevisionWords(texts.map((text, index) => typeof text === 'string'
  ? { blockId: `b${index + 1}`, position: index + 1, kind: 'paragraph', level: null, text } : { ...text, position: index + 1 }));
const block = (blockId: string, text: string, kind = 'paragraph', level: number | null = null): RevisionBlock => ({ blockId, position: 0, kind, level, text });
const anchor = (position: number, fromGrapheme: number, text: string, length = [...text].length): ReviewLedgerAnchor =>
  ({ state: 'verbatim', blockId: `b${position}`, position, fromGrapheme, toGrapheme: fromGrapheme + length, text, quotation: { level: 'verbatim' } });
const outcome = (place: ReturnType<typeof comparePlace>) => [place.words, place.context, place.found?.position ?? null, [...place.reasons]];

describe('the words and what stands around them (#1903)', () => {
  it('settles one place only when the paragraph, its point in it and both written neighbours are the same', () => {
    const before = revision('前', '花开，花落。', '', '后'), falls = anchor(2, 3, '花');
    expect(outcome(comparePlace(falls, before, revision('新段', '前', '', '花开，花落。', '后')))).toEqual(['same', 'same', 4, []]);
    expect(comparePlace(falls, before, revision('前', '花开，花落。', '后')).found).toMatchObject({ fromGrapheme: 3, toGrapheme: 4, text: '花' });
    // Rewritten beside the words, split after them, merged with the next, turned into a heading, moved alone, or a neighbour changed.
    for (const after of [revision('前', '花开了，花落。', '后'), revision('前', '花开，花落', '。', '后'), revision('前', '花开，花落。后'), revision('前', block('b2', '花开，花落。', 'heading', 1), '后'),
      revision('花开，花落。', '前', '后'), revision('前', '花开，花落。', '后来')]) expect(outcome(comparePlace(falls, before, after))).toEqual(['same', 'changed', null, ['context-changed']]);
    expect(outcome(comparePlace(falls, before, revision('前', '叶落。', '后')))).toEqual(['changed', 'unverified', null, ['words-missing']]);
  });

  it('chooses none of two equal places, on the returned side or on the delivered one', () => {
    const passage = ['甲', '静。', '乙'], once = revision(...passage, '丙'), twice = revision(...passage, ...passage);
    expect(outcome(comparePlace(anchor(2, 0, '静'), once, revision(...passage, ...passage, '丙')))).toEqual(['same', 'ambiguous', null, ['place-repeated']]);
    // One of two equal places was cut. The one that is left may be either.
    expect(outcome(comparePlace(anchor(5, 0, '静'), twice, once))).toEqual(['same', 'ambiguous', null, ['old-place-repeated']]);
    expect(outcome(comparePlace(anchor(2, 0, '静'), twice, twice))).toEqual(['same', 'ambiguous', null, ['old-place-repeated', 'place-repeated']]);
  });

  it('keeps the count of every place while it shows the closest ones first, in a stable order', () => {
    const before = revision('起', '静。', '止'), after = revision(...Array(12).fill('静而又静'), '起', '静。', '别处');
    const place = comparePlace(anchor(2, 0, '静'), before, after);
    expect([place.candidateCount, place.candidates.length, place.candidates[0]]).toEqual([25, 8, expect.objectContaining({ position: 14, sameParagraph: true, sameBefore: true, sameAfter: false })]);
    expect(comparePlace(anchor(2, 0, '静'), before, after)).toEqual(place);
  });

  it('reads whole characters, names the chapter, and takes the block identity as a lead only', () => {
    const family = '👨‍👩‍👧', before = revision(block('b1', '第一章', 'heading', 1), `${family}走了`, '尾');
    expect(comparePlace(anchor(2, 0, family, 1), before, before)).toMatchObject({ words: 'same', context: 'same', found: { toGrapheme: 1, chapterTitle: '第一章' } });
    expect(before.occurrences('👨')).toEqual([]);
    const reused = comparePlace(anchor(2, 1, '走了'), before, revision('别章', '留下', '尾'));
    expect([outcome(reused), reused.sameBlock]).toEqual([['changed', 'unverified', null, ['words-missing']], { blockId: 'b2', position: 2 }]);
  });

  it('does not start from a place the delivered text does not bear out', () => {
    const text = revision('甲乙丙');
    const wrong: ReviewLedgerAnchor[] = [anchor(1, 0, '乙'), anchor(1, 1, '乙丙丁'), { ...anchor(1, 1, '乙'), position: 2 }, { ...anchor(1, 1, '乙'), blockId: 'b9' }, { ...anchor(1, 1, '乙'), state: 'candidates' },
      { ...anchor(1, 1, '乙'), state: 'context', text: null }];
    for (const place of wrong) expect(outcome(comparePlace(place, text, text))).toEqual(['unverified', 'unverified', null, ['old-place-unverified']]);
  });
});

const at: ReturnedPlace = { blockId: 'b2', position: 2, fromGrapheme: 0, toGrapheme: 1, text: '静', chapterTitle: null };
const asked = (id: string, change: Partial<AskedItem['question']> = {}, more: Partial<AskedItem> = {}): AskedItem => ({ places: [at], complete: true, withdrawn: false, ruleLost: false, looseBlocks: [], ...more,
  question: { subject: { kind: 'member', id }, checkId: 'typos-and-usage', checkLabel: '错别字与规范用语', output: 'change-suggestion', rule: '指出错字。', replacement: '净', held: false, statement: '疑为错字', choice: null, ...change } });
const check = (state: 'done-no-findings' | 'unfinished'): ReviewLedgerCheck => ({ checkId: 'typos-and-usage', intervals: [{ startPosition: 1, endPosition: 3, state }] }) as unknown as ReviewLedgerCheck;
const review = (items: AskedItem[], state: 'done-no-findings' | 'unfinished' = 'done-no-findings'): NewReview => ({ items, checks: [check(state)] });
const old = asked('m1', { choice: 'keep-here' });
const type = (now: NewReview | null, from = old, others: AskedItem[] = [], outdated = false) => { const { verdict, matched, rivals, reasons } = compareType(from, others, outdated, now, [at], []); return [verdict, matched?.subject.id ?? null, rivals.length, ...reasons]; };

describe('the kind of decision (#1903)', () => {
  it('compares the question, whatever IDs the two reviews gave it', () => {
    expect(sameQuestion(old, asked('other'))).toBe('same');
    for (const change of [{ checkId: 'style-and-format' }, { rule: '指出漏字。' }, { replacement: '静静' }, { output: 'annotation', replacement: null }, { subject: { kind: 'judgment', id: 'm1' } }] as const) expect(sameQuestion(old, asked('m1', change))).toBe('changed');
    // No proposal on either side: only the same statement under the same rule is the same question.
    const note = asked('m1', { output: 'annotation', replacement: null });
    expect([sameQuestion(note, asked('m2', { output: 'annotation', replacement: null })), sameQuestion(note, asked('m1', { output: 'annotation', replacement: null, statement: '语气突兀' }))]).toEqual(['same', 'unclear']);
    // A proposal withheld by the old decision is no difference, and proves nothing by itself either.
    const held = { output: 'annotation', replacement: null, held: true } as const;
    expect([sameQuestion(old, asked('m2', held)), sameQuestion(old, asked('m2', { ...held, statement: '语气突兀' })), sameQuestion(asked('m1', { rule: null }), asked('m2', { ...held, rule: null }))]).toEqual(['same', 'unclear', 'unclear']);
    expect([sameQuestion(old, asked('m2', { rule: null })), sameQuestion(asked('m1', { rule: null }, { ruleLost: true }), asked('m2', { rule: null }, { ruleLost: true }))]).toEqual(['unclear', 'unclear']);
  });

  it('reads a clause number only in the rules of its own review', () => {
    const rules = (text: string) => ({ guidelineDocuments: [{ clauses: [{ clauseId: 'series-knowledge/1.1', text }, { clauseId: 'series-knowledge/1.2', text: '续' }, { clauseId: 'series-knowledge/10', text: '旁条' }] }] });
    expect([clauseOf(rules('甲与乙是姐妹'), 'series-knowledge/1'), clauseOf(rules('丙生于北方'), 'series-knowledge/1')]).toEqual(['甲与乙是姐妹\n续', '丙生于北方\n续']);
    const deliverables = (documentId: string) => ({ deliverables: { participants: [{ documentId, paragraphs: [{ ref: 'deliverable/news/1', text: '同文' }] }] } });
    expect(clauseOf(deliverables('d1'), 'deliverable/news/1')).not.toBe(clauseOf(deliverables('d2'), 'deliverable/news/1'));
    expect([clauseOf(undefined, 'x/1'), clauseOf(rules('甲'), 'x/1')]).toEqual([null, null]);
    const member = { memberId: 'm', checkId: 'series-consistency', checkLabel: '', clauseRef: 'series-knowledge/1', note: '', output: 'annotation', replacement: null, stateLine: null, decision: null, anchor: anchor(1, 0, '静') } as unknown as ReviewLedgerMemberProjection;
    const records = (text: string | null): FindingRecords => ({ clauseText: () => text, held: () => false }), read = (item: LedgerItem, text: string | null) => askedItem(item, revision('静'), records(text));
    expect([sameQuestion(read(member, '甲与乙是姐妹'), read(member, '丙生于北方')), read(member, null).ruleLost]).toEqual(['changed', true]);
    const local = { ...member, checkId: 'local-text-check', clauseRef: null };
    expect([read({ ...local, stateLine: 'P02/v1 · 机械修正' }, null), read({ ...local, stateLine: '未能精确定位。' }, null)].map((item) => [item.question.rule, item.ruleLost])).toEqual([['P02', false], [null, true]]);
  });

  it('matches one new item, and chooses none between several on either side', () => {
    expect([type(review([asked('n1')])), type(review([asked('n1', { choice: 'keep-here' }), asked('n2', { checkId: 'style-and-format' })]))]).toEqual([['same', 'n1', 0], ['same', 'n1', 1]]);
    expect(type(review([asked('n1'), asked('n2')]))).toEqual(['ambiguous', null, 2, 'new-item-repeated']);
    expect(type(review([asked('n1')]), old, [asked('m2')])).toEqual(['ambiguous', null, 1, 'old-item-repeated']);
    expect(type(review([asked('n1', { choice: 'reject' })]))).toEqual(['changed', null, 1, 'new-decision-differs']);
    expect(type(review([asked('n1', { checkId: 'style-and-format' })]))).toEqual(['changed', null, 1, 'type-changed']);
    // One old item reported over a longer stretch, or one only its paragraph is known of: near, and not the same place.
    const longer = asked('n1', {}, { places: [{ ...at, toGrapheme: 3, text: '静悄悄' }] }), loose = asked('n1', {}, { places: [], complete: false, looseBlocks: ['b2'] });
    expect([type(review([longer])), type(review([loose]))]).toEqual(Array(2).fill(['unverified', null, 1, 'question-unclear']));
  });

  it('never takes silence, a missing review or an outdated decision for an answer', () => {
    expect([type(null), type(review([])), type(review([], 'unfinished')), type({ items: [], checks: [] })])
      .toEqual([['unverified', null, 0, 'new-review-missing'], ['unverified', null, 0, 'not-reported'], ['unverified', null, 0, 'new-check-unfinished'], ['unverified', null, 0, 'new-check-unfinished']]);
    const now = review([asked('n1')]);
    expect([type(now, old, [], true), type(now, asked('m1')), type(now, { ...old, withdrawn: true }), type(review([{ ...asked('n1'), withdrawn: true }]))])
      .toEqual([['unverified', null, 1, 'decision-outdated'], ['unverified', null, 1, 'not-decided'], ['unverified', null, 1, 'old-item-withdrawn'], ['unverified', null, 0, 'not-reported']]);
  });
});
