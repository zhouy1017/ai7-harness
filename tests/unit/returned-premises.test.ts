import { expect, it } from 'vitest';
import { graphemeCount } from '../../src/service/analysis/canonical.js';
import { blockDigest } from '../../src/service/manuscript/command-history.js';
import { comparePremises } from '../../src/service/returned/premises-drift.js';
import { passage } from '../../src/service/returned/premises-reading.js';
import type { ReturnedEvidence } from '../../src/shared/protocol/returned-premises.js';

const paragraph = (blockId: string, position: number, text: string, kind: 'heading' | 'paragraph' = 'paragraph') => ({
  blockId, position, text, kind, level: null, digest: blockDigest(kind, null, text), graphemes: graphemeCount(text),
});
const before = paragraph('before', 1, '此前'), far = paragraph('far', 2, '🔑有备份。'), next = paragraph('next', 3, '随后');
const original = [before, far, next];
const anchor: ReturnedEvidence = { role: 'counterexample', origin: 'read-back', blockId: far.blockId, position: far.position,
  fromGrapheme: 1, toGrapheme: 4, text: '有备份', digest: far.digest };

it('never transfers a deleted counterexample to a paragraph with identical text or an ambiguous occurrence', () => {
  const compare = (block: typeof far) => comparePremises(original, [before, block, next])(anchor);
  expect(compare(paragraph('copy', 2, far.text))).toMatchObject([{ cause: 'paragraph-deleted', after: null }]);
  expect(compare(paragraph('far', 2, '有备份，有备份。'))).toMatchObject([{ cause: 'ambiguous', after: { blockId: 'far' } }]);
  expect(compare(paragraph('far', 2, '没有了。'))).toMatchObject([{ cause: 'passage-removed' }]);
  expect(compare(paragraph('far', 2, '👩‍💻曾有备份。'))).toMatchObject([{ cause: 'paragraph-changed', after: { fromGrapheme: 2, toGrapheme: 5, text: '有备份' } }]);
  expect(compare(far)).toEqual([]);
});

it('names the actual changed neighbour and ignores a change beyond it', () => {
  const extra = paragraph('extra', 4, '补记');
  expect(comparePremises(original, [...original, extra])(anchor)).toEqual([]);
  const changes = comparePremises(original, [before, far, { ...extra, position: 3 }, { ...next, position: 4 }])(anchor);
  expect(changes).toMatchObject([{ cause: 'neighbour-changed', before: { blockId: next.blockId }, after: { blockId: extra.blockId } }]);
});

it('refuses a heading, a guessed quotation and a clipped range even if the intended words exist', () => {
  const read = (block: typeof far, range = anchor) => passage(new Map([[block.blockId, block]]), range);
  expect(read(paragraph('far', 2, far.text, 'heading'))).toBeNull();
  expect(read(far, { ...anchor, text: '有备用' })).toBeNull();
  expect(read(far, { ...anchor, text: '有备份。', toGrapheme: 99 })).toBeNull();
  expect(read(far)).toMatchObject({ blockId: 'far', position: 2, text: '有备份' });
});
