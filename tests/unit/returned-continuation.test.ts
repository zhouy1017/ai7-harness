import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { deriveCoverageManifest } from '../../src/service/analysis/coverage-manifest.js';
import { sha256Hex } from '../../src/service/analysis/canonical.js';
import { deriveScopePlan, type ScopePlanInput } from '../../src/service/analysis/reuse-plan.js';
import { affectedParagraphs } from '../../src/service/returned/continuation-evidence.js';

function book() {
  const manuscript = { bookId: randomUUID(), manuscriptId: randomUUID(), branchId: randomUUID() };
  return (words: string, replaced?: string) => deriveCoverageManifest({ ...manuscript, revisionId: randomUUID(), revisionLabel: 'r1', revisionDigest: sha256Hex(words),
    blocks: [...words].map((text, index) => ({ text, position: index + 1, blockId: 'blk_' + (text === replaced ? '新' : text).codePointAt(0)!.toString(16).padStart(24, '0'),
      digest: sha256Hex(text), kind: 'heading', level: 1, graphemes: 1 })) });
}

it('reuses a closed factual unit only on the delivered chain and never skips a remote dependency or its own gap', () => {
  const revision = book(), old = revision('甲乙丙丁戊己'), manifest = revision('甲乙丙丁戊庚');
  const input: ScopePlanInput = { kind: 'factual-review', contractVersion: 'v2', schemaDigest: 'v2', mode: 'review-again', recompute: 'everything',
    selectedRange: null, manifest, predecessor: { manifest: old, contractVersion: 'v2', schemaDigest: 'v2', revisionId: randomUUID(), ordinal: 1,
      coverageManifestDigest: old.digest, digest: sha256Hex('old'), unreviewedUnitOrdinals: [], unitStates: old.units.map(({ ordinal }) =>
        ({ unitOrdinal: ordinal, state: ordinal === 3 ? 'gap' : 'closed' })) } };
  const returned = { ...input, continuation: { source: input.predecessor!.revisionId, affected: [1, 5, 6] } };
  expect(deriveScopePlan(returned).units.filter(u => u.disposition === 'reused').map(u => u.unitOrdinal)).toEqual([2, 4]);
  expect(deriveScopePlan(input).counts.recomputed).toBe(6);
  const other = revision('甲乙丙丁戊庚', '乙');
  expect(deriveScopePlan({ ...returned, manifest: other }).units[1]?.disposition).toBe('recomputed');
  expect(deriveScopePlan({ ...returned, schemaDigest: 'v3' }).counts.recomputed).toBe(6);
  expect(deriveScopePlan({ ...returned, continuation: { ...returned.continuation, source: randomUUID() } }).counts.recomputed).toBe(6);
  const shifted = deriveScopePlan({ ...returned, manifest: revision('新甲乙丙丁戊庚'), continuation: { ...returned.continuation, affected: [1, 2, 6, 7] } });
  expect(shifted.units.filter(u => u.disposition === 'reused').map(u => [u.unitOrdinal, u.reusedFrom?.unitOrdinal])).toEqual([[3, 2], [5, 4]]);
});

it('includes both edges of a deletion, an insertion and a rewritten paragraph even when positions shift', () => {
  const blocks = (ids: string) => [...ids].map((id, index) => ({ blockId: id.toLowerCase(), digest: id, position: index + 1 }));
  const { before, after } = affectedParagraphs(blocks('abcdefghijkl'), blocks('abdefXghijKl'));
  expect([...before]).toEqual([2, 3, 4, 6, 7, 10, 11, 12]);
  expect([...after]).toEqual([2, 3, 5, 6, 7, 10, 11, 12]);
});
