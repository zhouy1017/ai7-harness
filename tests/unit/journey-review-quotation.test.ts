import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { quotationLine, withheldReplacementLine } from '../../src/shared/quotation-wording.js';
import { MiniElement } from '../support/mini-dom.js';

const { annotationCard, applicableTypo, sampleFinding, secondOccurrence } =
  await import(new URL('../../e2e/review-quotation.mjs', import.meta.url).href);

const exact = {
  findingId: 'pinned', markId: 'm1', status: 'pending', markStatus: 'open', anchorState: 'exact', categoryId: 'typos-and-usage',
  output: 'change-suggestion', quote: '古怪', replacement: '奇怪', blockId: 'b', blockPosition: 42, fromGrapheme: 4, toGrapheme: 6,
  note: '合成建议', quotation: { level: 'verbatim' },
};
const repeated = {
  ...exact, findingId: 'uncertain', markId: 'm2', output: 'annotation', replacement: null, note: withheldReplacementLine('奇异'),
  quotation: { level: 'candidates', reason: 'repeated', placeCount: 2, places: [1, 2].map(occurrence => ({ position: 42, occurrence })) },
} as const;
const context = {
  ...repeated, findingId: 'paragraph', markId: 'm3', quote: '', note: '合成批注',
  quotation: { level: 'context', reason: 'not-in-text', context: '合成上下文。' },
} as const;

it('selects one open mark by its quotation and refuses ambiguous identities and invented words', () => {
  const select = (items: unknown[]) => sampleFinding(items, exact.categoryId, 42, 'context');
  expect(select([exact, context, repeated])).toBe(context);
  for (const invalid of [{ quote: '模型编写' }, { replacement: '改' }, { output: 'change-suggestion' }, { markId: null },
    { quotation: { level: 'context', reason: 'not-in-text' } }, { quotation: { level: 'unlocated' } }]) {
    expect(select([{ ...context, ...invalid }])).toBeNull();
  }
  expect(select([context, { ...context, findingId: 'other', markId: 'other' }])).toBeNull();
  expect(select([context, { ...exact, markId: context.markId }])).toBeNull();
});

it('keeps unsettled quotations and explicit exceptions out of Apply even on an exact mark', () => {
  expect(applicableTypo(exact)).toBe(true);
  for (const held of [{ quotation: undefined }, { quotation: repeated.quotation }, { quotation: context.quotation },
    { quotation: { level: 'unlocated', reason: 'revision-missing' } }, { constraintReason: '本处保留' },
    { originalApplyBlockedByRevision: true }, { note: '【未联网核查】【锚点不唯一】意见' }, { markStatus: 'resolved' }]) {
    expect(applicableTypo({ ...exact, ...held })).toBe(false);
  }
});

it('proves the second grapheme range and both disclosed places before batch application', () => {
  const text = '古怪与👩‍💻古怪';
  expect(secondOccurrence(text, exact, repeated)).toBe('古怪与👩‍💻奇怪');
  expect(secondOccurrence(text, { ...exact, fromGrapheme: 0, toGrapheme: 2 }, repeated)).toBeNull();
  expect(secondOccurrence(text, exact, { ...repeated, quotation: { ...repeated.quotation, places: repeated.quotation.places.slice().reverse() } })).toBeNull();
  expect(secondOccurrence(text, exact, { ...repeated, replacement: '奇异' })).toBeNull();
  expect(secondOccurrence(text, exact, { ...repeated, blockId: 'other' })).toBeNull();
  expect(secondOccurrence(text + '古怪', exact, repeated)).toBeNull();
});

it.each([context, repeated])('checks the corresponding card without an Apply or old note prefix ($findingId)', item => {
  const document = new MiniElement('main'), card = new MiniElement('article');
  card.className = 'review-finding';
  Object.assign(card.dataset, { findingId: item.findingId, markId: item.markId, output: item.output });
  document.append(card);
  const add = (className: string, text: string) => {
    const line = new MiniElement('p');
    line.className = className; line.textContent = text; card.append(line);
    return line;
  };
  add('review-finding-state', '原文核对：' + quotationLine(item.quotation));
  const note = add('review-finding-note', item.note);
  if (item.quotation.level === 'context') add('review-finding-basis', '所在段落（上下文，非引文）：' + item.quotation.context);
  else add('review-finding-quote', '「古怪」');
  const check = () => runInNewContext(annotationCard(item), { document });
  expect(check()).toBe(true);
  note.textContent = '【锚点不唯一】' + item.note;
  expect(check()).toBe(false);
  note.textContent = item.note;
  const apply = new MiniElement('button');
  apply.dataset['reviewAction'] = 'accept-apply'; card.append(apply);
  expect(check()).toBe(false);
});
