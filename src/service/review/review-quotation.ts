import type { DatabaseSync } from 'node:sqlite';
import { REVIEW_QUOTATION_LEVELS, type ReviewQuotationPlace, type ReviewQuotationProjection, type ReviewQuotationReason, type ReviewQuotationRecord,
  type ReviewReportRecord } from '../../shared/protocol.js';
import { reviewNoteAnchor } from '../../shared/review-basis.js';
import { isRecord, sha256Hex } from '../analysis/canonical.js';
import { graphemeCount, quotationRanges, sliceGraphemes } from '../analysis/factual-review-contract.js';
import { reportEntryOf, reportMustItemOf, reportQuote, reportSynthesisOf } from './review-report.js';

/**
 * The one judgement of a finding's words (Issue #1862; ADR 0113 §4): text is called the manuscript's only after it was read
 * from the exact revision the finding was made in, at the recorded block and grapheme range. Nothing here reads the working
 * manuscript, so a missing revision is said to be missing and never answered from today's text; nothing here writes.
 */
export interface JudgedQuotation {
  /** The manuscript's own words for `verbatim` and `candidates`; empty for the other two. */
  readonly words: string;
  readonly quotation: ReviewQuotationProjection;
}

/** The frozen text one finding was made in. */
export interface QuotationSource {
  block(blockId: string): { readonly text: string; readonly position: number } | null;
  blocks(): Iterable<{ readonly blockId: string; readonly text: string; readonly position: number }>;
}

export interface QuotationFacts {
  readonly blockId: string;
  readonly fromGrapheme: number;
  readonly toGrapheme: number;
  readonly quote: string;
  readonly note: string;
  /** The level recorded with the finding; `null` for one stored before Issue #1862, which is judged from its text alone. */
  readonly record: ReviewQuotationRecord | null;
}

type Range = { readonly blockId: string; readonly fromGrapheme: number; readonly toGrapheme: number };

export const MAX_QUOTATION_PLACES = 8;
const MAX_CACHED_JUDGEMENTS = 5_000;

const unlocated = (reason: ReviewQuotationReason): JudgedQuotation => ({ words: '', quotation: { level: 'unlocated', reason } });

/** Whether the recorded quotation is these words, up to the width, spacing and punctuation the locator itself accepts. */
function sameWords(words: string, quote: string): boolean {
  // A baseline lead is stored through `reportQuote`: whole up to 80 graphemes, otherwise its first 79 and 「…」. Only that exact
  // shortening of these words is accepted; any other ellipsis is text the manuscript does not hold.
  if (words === quote || reportQuote(words) === quote) return true;
  const whole = graphemeCount(words);
  return quotationRanges(words, quote, true).some((range) => range.fromGrapheme === 0 && range.toGrapheme === whole);
}

/** The same words across the whole revision, for a guess recorded without its places. */
function placesOfWords(source: QuotationSource, blockId: string, words: string, punctuation: boolean): Range[] {
  const block = source.block(blockId);
  const own = block === null ? [] : quotationRanges(block.text, words, punctuation).map((range) => ({ blockId, ...range }));
  if (own.length > 1) return own;
  return [...source.blocks()].flatMap((entry) => quotationRanges(entry.text, words, punctuation).map((range) => ({ blockId: entry.blockId, ...range })));
}

function placeOf(source: QuotationSource, range: Range, words: string): ReviewQuotationPlace | null {
  const block = source.block(range.blockId);
  if (block === null) return null;
  for (const punctuation of [false, true]) {
    const index = quotationRanges(block.text, words, punctuation).findIndex((entry) => entry.fromGrapheme === range.fromGrapheme && entry.toGrapheme === range.toGrapheme);
    if (index >= 0) return { position: block.position, occurrence: index + 1 };
  }
  return null;
}

export function judgeQuotation(facts: QuotationFacts, source: QuotationSource | null): JudgedQuotation {
  if (source === null) return unlocated('revision-missing');
  const block = source.block(facts.blockId);
  if (block === null) return unlocated('block-missing');
  const { fromGrapheme, toGrapheme } = facts;
  if (!Number.isSafeInteger(fromGrapheme) || !Number.isSafeInteger(toGrapheme) || fromGrapheme < 0 || toGrapheme <= fromGrapheme || toGrapheme > graphemeCount(block.text)) {
    return unlocated('range-invalid');
  }
  const words = sliceGraphemes(block.text, fromGrapheme, toGrapheme);
  const noted = reviewNoteAnchor(facts.note);
  if (facts.record?.level === 'context' || (facts.record === null && noted.unmatched) || !sameWords(words, facts.quote)) {
    return { words: '', quotation: { level: 'context', reason: 'not-in-text', context: block.text } };
  }
  const aligned = facts.record === null ? noted.punctuationAligned : facts.record.punctuationAligned === true;
  const punctuation = aligned ? { punctuationAligned: true as const } : {};
  const settled: JudgedQuotation = { words, quotation: { level: 'verbatim', ...punctuation } };
  if (facts.record === null ? !noted.guessed : facts.record.level === 'verbatim') return settled;
  const ranges = facts.record?.candidates ?? placesOfWords(source, facts.blockId, words, aligned);
  // An older note marks every punctuation alignment as a guess, also where the words stand once.
  if (facts.record === null && aligned && ranges.length === 1) return settled;
  const places = ranges.slice(0, MAX_QUOTATION_PLACES).flatMap((range) => placeOf(source, range, words) ?? [])
    .sort((left, right) => left.position - right.position || left.occurrence - right.occurrence);
  return { words, quotation: { level: 'candidates', reason: 'repeated', ...punctuation, places, placeCount: facts.record?.candidateCount ?? ranges.length } };
}

function recordOfQuotation(value: unknown): (ReviewQuotationRecord & { readonly revisionId?: string }) | null {
  return isRecord(value) && REVIEW_QUOTATION_LEVELS.some((level) => level === value.level) ? value as unknown as ReviewQuotationRecord & { revisionId?: string } : null;
}

/** Reads the judgement of stored findings, and of every quotation a recorded 审阅报告 version carries. Read-only throughout. */
export class ReviewQuotations {
  readonly #db: DatabaseSync;
  /** Findings and revisions are immutable, so one judgement stands while the store is open. */
  readonly #judged = new Map<string, JudgedQuotation>();
  /** The last frozen text read: a Run's findings share one, and a local plan holds a whole Book. */
  #source: { readonly key: string; readonly source: QuotationSource | null } | null = null;

  constructor(db: DatabaseSync) { this.#db = db; }

  /** One stored finding, by its row's identity, canonical record and digest. A finding's identity already names its Run. */
  judge(row: Readonly<Record<string, unknown>>): JudgedQuotation {
    const key = String(row.finding_id);
    const held = this.#judged.get(key);
    if (held !== undefined) return held;
    const judged = this.#read(String(row.review_run_id), String(row.canonical_json), String(row.sha256));
    if (this.#judged.size >= MAX_CACHED_JUDGEMENTS) this.#judged.clear();
    this.#judged.set(key, judged);
    return judged;
  }

  /** These findings of the Book one Run belongs to, read together; one the Book does not hold is `record-missing`. */
  judgeAll(reviewRunId: string, findingIds: Iterable<string>): (findingId: string) => JudgedQuotation {
    const judged = new Map<string, JudgedQuotation>(), missing: string[] = [];
    for (const id of new Set(findingIds)) {
      const held = this.#judged.get(id);
      if (held === undefined) missing.push(id); else judged.set(id, held);
    }
    if (missing.length > 0) for (const row of this.#db.prepare(`SELECT f.review_run_id, f.finding_id, f.canonical_json, f.sha256
      FROM review_runs own CROSS JOIN review_runs r ON r.book_id = own.book_id CROSS JOIN json_each(?) wanted
      CROSS JOIN review_findings f ON f.review_run_id = r.review_run_id AND f.finding_id = wanted.value WHERE own.review_run_id = ?`)
      .iterate(JSON.stringify(missing), reviewRunId)) judged.set(String(row.finding_id), this.judge(row));
    return (findingId) => judged.get(findingId) ?? unlocated('record-missing');
  }

  #read(reviewRunId: string, json: string, digest: string): JudgedQuotation {
    if (sha256Hex(json) !== digest) return unlocated('record-missing');
    const record = JSON.parse(json) as { blockId: string; fromGrapheme: number; toGrapheme: number; quote: string; note: string; resultSetRevisionId: string | null; quotation?: unknown };
    const recorded = recordOfQuotation(record.quotation);
    const key = record.resultSetRevisionId === null ? `local:${reviewRunId}` : recorded?.revisionId ?? this.#revisionOf(record.resultSetRevisionId);
    if (this.#source?.key !== key) this.#source = key === null ? null : { key, source: record.resultSetRevisionId === null ? this.#localSource(reviewRunId) : this.#revisionSource(key) };
    const source = this.#source?.source ?? null;
    return judgeQuotation({ blockId: record.blockId, fromGrapheme: record.fromGrapheme, toGrapheme: record.toGrapheme, quote: record.quote, note: record.note, record: recorded }, source);
  }

  #revisionOf(resultSetRevisionId: string): string | null {
    const row = this.#db.prepare('SELECT manuscript_revision_id FROM analysis_result_set_revisions WHERE revision_id = ?').get(resultSetRevisionId);
    return row === undefined ? null : String(row.manuscript_revision_id);
  }

  #revisionSource(revisionId: string): QuotationSource | null {
    if (this.#db.prepare('SELECT 1 FROM manuscript_block_versions WHERE revision_id = ? LIMIT 1').get(revisionId) === undefined) return null;
    return {
      block: (blockId) => {
        const row = this.#db.prepare('SELECT text, position FROM manuscript_block_versions WHERE revision_id = ? AND block_id = ?').get(revisionId, blockId);
        return row === undefined ? null : { text: String(row.text), position: Number(row.position) };
      },
      blocks: () => this.#db.prepare('SELECT block_id, text, position FROM manuscript_block_versions WHERE revision_id = ? ORDER BY position').all(revisionId)
        .map((row) => ({ blockId: String(row.block_id), text: String(row.text), position: Number(row.position) })),
    };
  }

  /** A local check reads the text its own plan froze, which may never have been a saved revision. */
  #localSource(reviewRunId: string): QuotationSource | null {
    const row = this.#db.prepare("SELECT json_extract(canonical_json, '$.localPlan.blocks') blocks FROM review_runs WHERE review_run_id = ?").get(reviewRunId);
    if (row === undefined || row.blocks === null) return null;
    const blocks = JSON.parse(String(row.blocks)) as Array<{ blockId: string; text: string; position: number }>;
    const byId = new Map(blocks.map((block) => [block.blockId, block]));
    return { block: (blockId) => byId.get(blockId) ?? null, blocks: () => blocks };
  }

  /**
   * A recorded report version as it may be shown or exported: the record stays as it is, and every quotation in it is read
   * again from the revision its finding names. What can no longer be proved is withheld with its reason.
   */
  report(record: ReviewReportRecord): ReviewReportRecord {
    const complete = record.compilation !== undefined;
    const judge = this.judgeAll(record.reviewRunId, [...record.mustItems.items.map((item) => item.findingId),
      ...(record.findings?.entries ?? []).flatMap((entry) => entry.findingIds.slice(0, 1)), ...(record.synthesis?.evidence ?? []).map((entry) => entry.findingId)]);
    return {
      ...record,
      ...(record.synthesis === undefined ? {} : { synthesis: reportSynthesisOf(record.synthesis, judge) }),
      mustItems: { ...record.mustItems, items: record.mustItems.items.map((item) => reportMustItemOf(item, judge(item.findingId))) },
      ...(record.findings === undefined ? {} : { findings: { ...record.findings,
        entries: record.findings.entries.map((entry) => reportEntryOf(entry, judge(entry.findingIds[0] ?? ''), complete)) } }),
    };
  }
}
