/**
 * How far a finding's words can be called the manuscript's own (Issue #1862). One judgement, made from the exact revision the
 * finding was read in, is used by the card, the 审阅报告 and every file it exports to:
 *
 * - `verbatim`: the revision, block and grapheme range are known and hold exactly these words, at their one place or at the
 *   occurrence the review named. Only this level may be called 逐字 or joined to a batch.
 * - `candidates`: the words stand in the manuscript, more than once, and which place is meant is not known.
 * - `context`: the words do not stand there; only the paragraph is known. Its text may be shown, labelled as context.
 * - `unlocated`: nothing can be shown from that revision, and `reason` says why.
 */
export type ReviewQuotationLevel = 'verbatim' | 'candidates' | 'context' | 'unlocated';

export const REVIEW_QUOTATION_LEVELS: readonly ReviewQuotationLevel[] = ['verbatim', 'candidates', 'context', 'unlocated'];

export type ReviewQuotationReason = 'repeated' | 'not-in-text' | 'revision-missing' | 'block-missing' | 'range-invalid' | 'record-missing';

/** One place the words may stand: the paragraph of the reviewed revision, and which of its occurrences. */
export interface ReviewQuotationPlace {
  readonly position: number;
  readonly occurrence: number;
}

/** The judgement as it crosses to a card or into a report. The words themselves are the carrier's `quote`, empty below `candidates`. */
export interface ReviewQuotationProjection {
  readonly level: ReviewQuotationLevel;
  readonly reason?: ReviewQuotationReason;
  /** The review wrote the quotation with other punctuation; the words shown are the manuscript's. */
  readonly punctuationAligned?: true;
  /** `candidates` only: the first places, in manuscript order, and how many there are. */
  readonly places?: ReadonlyArray<ReviewQuotationPlace>;
  readonly placeCount?: number;
  /** `context` only: the paragraph the program read from the reviewed revision. Never a quotation. */
  readonly context?: string;
}

/** What a reduction or a stored finding keeps of the judgement; its ranges are read again from the revision before any use. */
export interface ReviewQuotationRecord {
  readonly level: 'verbatim' | 'candidates' | 'context';
  readonly punctuationAligned?: true;
  readonly candidates?: ReadonlyArray<{ readonly blockId: string; readonly fromGrapheme: number; readonly toGrapheme: number }>;
  readonly candidateCount?: number;
}

/** Parsed findings by level; the four add up to every finding that could be read, and `unparsed` counts the rest. */
export interface ReviewQuotationCountsProjection {
  readonly verbatim: number;
  readonly candidates: number;
  readonly context: number;
  readonly unlocated: number;
  readonly unparsed: number;
}

/** 逐字率: the first level alone over every parsed finding; `null` when there is none. */
export function reviewVerbatimRate(counts: Omit<ReviewQuotationCountsProjection, 'unparsed'>): number | null {
  const total = counts.verbatim + counts.candidates + counts.context + counts.unlocated;
  return total === 0 ? null : counts.verbatim / total;
}
