import type { PremiseChange, PremiseParagraph, PremisePassage, ReturnedEvidence } from '../../shared/protocol/returned-premises.js';
import { manuscriptDrift } from '../review/review-ledger-coverage.js';
import { SourceParagraph } from '../editorial-content/manuscript-source.js';

export type Paragraph = PremiseParagraph & { readonly text: string; readonly kind: string };

const location = (block: Paragraph | undefined): PremiseParagraph | null => block === undefined ? null :
  { blockId: block.blockId, position: block.position, digest: block.digest };

const recovery = '对照原处与改动处，复核这项判断的依据。';

/** Match only inside the recorded paragraph. A copy elsewhere cannot stand for a deleted passage. */
function locate(block: Paragraph, text: string): PremisePassage | 'ambiguous' | null {
  if (!text || block.kind === 'title' || block.kind === 'heading') return null;
  const source = new SourceParagraph(block.blockId, block.position, block.kind, block.text);
  let match: PremisePassage | null = null;
  for (let at = block.text.indexOf(text); at >= 0; at = block.text.indexOf(text, at + 1)) {
    const range = source.anchor(at, at + text.length);
    if (range === null) continue;
    if (match !== null) return 'ambiguous';
    match = { ...location(block)!, fromGrapheme: range.fromGrapheme, toGrapheme: range.toGrapheme, text };
  }
  return match;
}

/** One drift calculation per manuscript pair, shared by every judgement and decision. */
export function comparePremises(original: readonly Paragraph[], returned: readonly Paragraph[]) {
  const drift = manuscriptDrift(original, returned);
  const byId = new Map(returned.map((block) => [block.blockId, block]));
  return (anchor: ReturnedEvidence): PremiseChange[] => {
    const block = byId.get(anchor.blockId), before = location(original[anchor.position - 1]);
    if (block === undefined) return [{ anchor, before, after: null, cause: 'paragraph-deleted', detail: '依据所在段落已删除或无法对应。', recovery }];
    if (drift.changed.has(block.blockId) || block.text !== original[anchor.position - 1]?.text) {
      const found = locate(block, anchor.text);
      if (found === 'ambiguous') return [{ anchor, before, after: location(block), cause: 'ambiguous', detail: '依据原字在改后段落有多处，无法唯一定位。', recovery }];
      if (found === null) return [{ anchor, before, after: location(block), cause: 'passage-removed', detail: '依据原字已删除或改写。', recovery }];
      return [{ anchor, before, after: found, cause: 'paragraph-changed', detail: '依据原字仍在，所在段落已经改动。', recovery }];
    }
    if (!drift.beside.has(block.blockId)) return [];
    return [-1, 1].flatMap((offset): PremiseChange[] => {
      const was = original[anchor.position - 1 + offset], now = returned[block.position - 1 + offset];
      if (was?.blockId === now?.blockId && was?.digest === now?.digest) return [];
      return [{ anchor, before: location(was), after: location(now), cause: 'neighbour-changed', detail: '依据相邻的段落已改动。', recovery }];
    });
  };
}
