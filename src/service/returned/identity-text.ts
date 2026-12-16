import { graphemesOf } from '../../shared/mark-anchor.js';
import type { ReviewLedgerAnchor } from '../../shared/protocol/review-ledger.js';
import type { ReturnedCandidatePlace, ReturnedPlace, ReturnedPlaceComparison, ReturnedReasonCode } from '../../shared/protocol/returned-identity.js';

/**
 * One place looked for in another saved revision (Issue #1903). Pure: the two texts come in, and each is read on its own. A block
 * identity is carried for the reader and never compared, because an import keeps one on a paragraph it rewrote.
 */
export interface RevisionBlock { readonly blockId: string; readonly position: number; readonly kind: string; readonly level: number | null; readonly text: string }
interface Surroundings { readonly paragraph: string; readonly before: string; readonly after: string }
interface Range { readonly index: number; readonly fromGrapheme: number; readonly toGrapheme: number }

export const MAX_CANDIDATE_PLACES = 8;

export class RevisionWords {
  readonly #blocks: ReadonlyArray<RevisionBlock>;
  readonly #indexes: ReadonlyMap<string, number>;
  readonly #graphemes = new Map<number, string[]>();
  readonly #found = new Map<string, Range[]>();
  readonly #around = new Map<number, Surroundings>();

  /** `blocks` is a whole revision in its own order. */
  constructor(blocks: ReadonlyArray<RevisionBlock>) {
    this.#blocks = blocks;
    this.#indexes = new Map(blocks.map((block, index) => [block.blockId, index]));
  }

  block(blockId: string): RevisionBlock | null { return this.#blocks[this.#indexes.get(blockId) ?? -1] ?? null; }

  /** The recorded place, only when this revision holds exactly the recorded words there. */
  verified(anchor: ReviewLedgerAnchor): Range | null {
    const { state, blockId, fromGrapheme, toGrapheme, text, position } = anchor;
    if (state !== 'verbatim' || blockId === null || fromGrapheme === null || toGrapheme === null || !text) return null;
    const index = this.#indexes.get(blockId);
    if (index === undefined || this.#blocks[index]!.position !== position || fromGrapheme < 0 || toGrapheme <= fromGrapheme) return null;
    const words = this.#of(index).slice(fromGrapheme, toGrapheme);
    return words.length === toGrapheme - fromGrapheme && words.join('') === text ? { index, fromGrapheme, toGrapheme } : null;
  }

  /** Every place of exactly these words as whole characters, in manuscript order; overlapping ones count apart. */
  occurrences(words: string): ReadonlyArray<Range> {
    let found = this.#found.get(words);
    if (found !== undefined) return found;
    found = [];
    const wanted = graphemesOf(words);
    this.#blocks.forEach((block, index) => {
      if (!block.text.includes(words)) return;
      const graphemes = this.#of(index);
      for (let from = 0; from + wanted.length <= graphemes.length; from += 1) {
        if (wanted.every((grapheme, offset) => graphemes[from + offset] === grapheme)) found!.push({ index, fromGrapheme: from, toGrapheme: from + wanted.length });
      }
    });
    this.#found.set(words, found);
    return found;
  }

  place({ index, fromGrapheme, toGrapheme }: Range): ReturnedPlace {
    const { blockId, position } = this.#blocks[index]!;
    let heading = index;
    while (heading >= 0 && this.#blocks[heading]!.kind !== 'heading' && this.#blocks[heading]!.kind !== 'title') heading -= 1;
    return { blockId, position, fromGrapheme, toGrapheme, text: this.#of(index).slice(fromGrapheme, toGrapheme).join(''), chapterTitle: this.#blocks[heading]?.text ?? null };
  }

  /**
   * What stands around a place: its whole paragraph with its place in it, and the nearest written paragraph on each side. ADR 0113 §5
   * asks for a new check of a changed paragraph and of its neighbours, so all of it has to be the same. Blank paragraphs say nothing.
   */
  surroundings({ index, fromGrapheme }: Range): Surroundings & { readonly fromGrapheme: number } {
    let around = this.#around.get(index);
    if (around === undefined) {
      const written = (step: -1 | 1): string => {
        let beside = index + step;
        while (this.#blocks[beside] !== undefined && this.#blocks[beside]!.text.trim() === '') beside += step;
        return signature(this.#blocks[beside]);
      };
      this.#around.set(index, around = { paragraph: signature(this.#blocks[index]), before: written(-1), after: written(1) });
    }
    return { ...around, fromGrapheme };
  }

  #of(index: number): string[] {
    let graphemes = this.#graphemes.get(index);
    if (graphemes === undefined) this.#graphemes.set(index, graphemes = graphemesOf(this.#blocks[index]!.text));
    return graphemes;
  }
}

const signature = (block: RevisionBlock | undefined): string => block === undefined ? '' : JSON.stringify([block.kind, block.level, block.text]);

export interface ComparedPlace extends ReturnedPlaceComparison { readonly reasons: ReadonlyArray<ReturnedReasonCode> }

/** Words and context, judged apart. Two places that fit equally well on either side leave the choice to the editor. */
export function comparePlace(anchor: ReviewLedgerAnchor, before: RevisionWords, after: RevisionWords): ComparedPlace {
  const standing = anchor.blockId === null ? null : after.block(anchor.blockId);
  const sameBlock = standing === null ? null : { blockId: standing.blockId, position: standing.position };
  const none = { found: null, candidates: [], candidateCount: 0, sameBlock };
  const own = before.verified(anchor);
  if (own === null) return { ...none, old: null, words: 'unverified', context: 'unverified', reasons: ['old-place-unverified'] };
  const old = before.place(own), around = before.surroundings(own);
  const places = after.occurrences(old.text);
  if (places.length === 0) return { ...none, old, words: 'changed', context: 'unverified', reasons: ['words-missing'] };
  const alike = (now: ReturnType<RevisionWords['surroundings']>) => ({ sameParagraph: now.paragraph === around.paragraph && now.fromGrapheme === around.fromGrapheme,
    sameBefore: now.before === around.before, sameAfter: now.after === around.after });
  const compared = places.map((range) => {
    const same = alike(after.surroundings(range));
    return { range, same, score: Number(same.sameParagraph) * 2 + Number(same.sameBefore) + Number(same.sameAfter) };
  });
  const fits = compared.filter(({ score }) => score === 4);
  const twins = before.occurrences(old.text).filter((range) => Object.values(alike(before.surroundings(range))).every(Boolean));
  if (fits.length === 1 && twins.length === 1) return { old, found: after.place(fits[0]!.range), words: 'same', context: 'same', candidates: [], candidateCount: places.length, sameBlock, reasons: [] };
  // A stable order of the same input: the closest surroundings, then the manuscript's own order.
  const candidates = compared.sort((left, right) => right.score - left.score).slice(0, MAX_CANDIDATE_PLACES)
    .map(({ range, same }): ReturnedCandidatePlace => ({ ...after.place(range), ...same }));
  const repeated: ReturnedReasonCode[] = [...twins.length > 1 ? ['old-place-repeated' as const] : [], ...fits.length > 1 ? ['place-repeated' as const] : []];
  return { old, found: null, words: 'same', context: repeated.length > 0 && fits.length > 0 ? 'ambiguous' : 'changed', candidates, candidateCount: places.length, sameBlock,
    reasons: fits.length === 0 ? [...repeated, 'context-changed'] : repeated };
}
