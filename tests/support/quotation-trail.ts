import { readDocx } from './outward-docx.js';

// The verbatim contract of a published 审阅报告 (Issue #1847): the column that promises 「与稿件逐字一致，可直接检索定位」 may hold only
// words standing in the exact revision the Run was pinned to. The judge reads the finished DOCX and the revision's own block texts,
// and takes neither the reducer's nor the report's account of them. It answers with codes and case names alone.

export interface QuotationCase {
  readonly name: string;
  /** A unique word of the finding's note: how its row is found in the file. */
  readonly tag: string;
  /** What the model quoted. */
  readonly quote: string;
  /** `verbatim`: the quotation stands in the pinned revision as `original`. `unfounded`: it does not, whatever the model says. */
  readonly standing: 'verbatim' | 'unfounded';
  /** The words the manuscript itself holds there, when they differ from what the model wrote. */
  readonly original?: string;
  /** The quotation stands more than once, so one place cannot be promised. */
  readonly repeated?: true;
}

const ORIGINAL_LABEL = '问题所对应的原文';
const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' });

/** How often `text` stands in one of the blocks as whole characters; half of a combined character is no occurrence. */
export function standingOccurrences(blocks: readonly string[], text: string): number {
  const wanted = [...segmenter.segment(text)].map((entry) => entry.segment);
  if (wanted.length === 0) return 0;
  return blocks.reduce((total, block) => {
    if (!block.includes(text)) return total;
    const held = [...segmenter.segment(block)].map((entry) => entry.segment);
    let found = 0;
    for (let at = 0; at + wanted.length <= held.length; at += 1) if (wanted.every((value, offset) => held[at + offset] === value)) found += 1;
    return total + found;
  }, 0);
}

/** Why this report's 原文 column may not be relied on, as sorted codes; `[]` is the only pass. */
export function refuseQuotations(docx: Uint8Array, pinnedBlocks: readonly string[], cases: readonly QuotationCase[]): string[] {
  const refusals = new Set<string>();
  if (cases.length === 0) refusals.add('CASES_EMPTY');
  if (!pinnedBlocks.some((text) => text.trim() !== '')) refusals.add('SOURCE_EMPTY');
  // The expectation is proved against the source first, so a wrong revision is named as one and never as a product result.
  for (const entry of cases) {
    const occurrences = standingOccurrences(pinnedBlocks, entry.original ?? entry.quote);
    if (entry.standing === 'unfounded' ? standingOccurrences(pinnedBlocks, entry.quote) > 0 : entry.repeated === true ? occurrences < 2 : occurrences !== 1) refusals.add(`SOURCE_MISMATCH:${entry.name}`);
  }
  if (refusals.size > 0) return [...refusals].sort();
  const { tables, problems } = readDocx(docx);
  if (problems.length > 0) return [...problems].sort();
  const rows = tables.flatMap((table) => {
    const original = table.find((row) => row[0] === ORIGINAL_LABEL);
    return original === undefined ? [] : [{ original: original[1] ?? '', words: table.flat().join('\n') }];
  });
  if (rows.length === 0) refusals.add('FINDINGS_MISSING');
  for (const { name, tag, quote, standing, original, repeated } of cases) {
    const own = rows.filter((row) => row.words.includes(tag));
    if (own.length > 1) refusals.add(`ROW_REPEATED:${name}`);
    // An unfounded quotation may leave the list altogether; a founded one may not.
    if (own.length === 0 && standing === 'verbatim') refusals.add(`ROW_MISSING:${name}`);
    for (const row of own) {
      if (standing === 'verbatim') {
        if (row.original !== (original ?? quote)) refusals.add(`ORIGINAL_DIFFERS:${name}`);
        if (repeated === true && !/不唯一|多处|待选/u.test(row.words)) refusals.add(`REPEAT_UNDISCLOSED:${name}`);
      } else if (row.original !== '' && (row.original.includes(quote) || quote.includes(row.original)) && standingOccurrences(pinnedBlocks, row.original) === 0) {
        refusals.add(`UNFOUNDED_AS_ORIGINAL:${name}`);
      }
    }
  }
  for (const row of rows) if (!cases.some(({ tag }) => row.words.includes(tag))) refusals.add('ROW_UNEXPECTED');
  return [...refusals].sort();
}

/**
 * The defect this baseline (0.7.9) is known to carry, and the only refusals the framework may accept for it: an unmatched model
 * quotation is kept by the reducer as a whole-paragraph annotation, stored as the finding's quotation, and printed as 原文. The repair
 * slice empties this list in the same change; until then the framework passing means the bad output was caught, never that it is right.
 */
export const KNOWN_QUOTATION_DEFECT: readonly string[] = ['UNFOUNDED_AS_ORIGINAL:earlier-revision', 'UNFOUNDED_AS_ORIGINAL:rewritten'];
