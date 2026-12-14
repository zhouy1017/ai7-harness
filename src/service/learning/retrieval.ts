import { graphemesOf } from '../../shared/mark-anchor.js';
import { BACKGROUND_LEARNING } from './configuration.js';

/** Only governed preference lines enter this selector; reference-only memory/examples have no input here. */
export interface PreferenceLineCandidate {
  versionId: string;
  ordinal: number;
  lineIndex: number;
  text: string;
  bookId: string | null;
  categoryId: string;
  active: boolean;
  /** Unknown confidence is zero, rather than an invented probability. */
  confidence: number;
  recordedAt: string;
  /** Present only on a rule the background learning agent activated (ADR 0109); every other line is the editor's. */
  origin?: 'automatic';
}

/** ADR 0109 §3: at most this many whole memories per request, editor-authored and automatic together. Their text has no bound. */
export const EDITORIAL_MEMORY_REQUEST_LINES = BACKGROUND_LEARNING.request.maxMemories;

export interface EditorialMemoryContext {
  bookId: string | null;
  categoryId?: string;
  taskKind?: string;
}

const CORE = new Set(['typos-and-usage', 'style-and-format', 'literary-expression', 'punctuation', 'general']);
const WRITING = new Set([...CORE, 'publication-risk']);
const REVIEW_KIND = 'editorial-review/';

/** Book rules win ties; house rules are recalled by the actual task dimension. */
export function preferenceRelevant(line: PreferenceLineCandidate, context: EditorialMemoryContext): boolean {
  const kind = context.taskKind;
  if (kind === undefined) return line.categoryId === context.categoryId;
  if (kind === 'global-agent') return line.bookId === null;
  if (kind === 'editorial-dialogue' || kind === 'agent-workspace') return line.bookId === context.bookId || CORE.has(line.categoryId);
  if (kind.startsWith(REVIEW_KIND)) return line.categoryId === kind.slice(REVIEW_KIND.length) || line.categoryId === 'style-and-format' || line.categoryId === 'general';
  if (/writing|evaluation|readers-report/u.test(kind)) return WRITING.has(line.categoryId);
  if (kind.includes('factual')) return ['factual-review', 'academic-integrity', 'general'].includes(line.categoryId);
  return line.categoryId === context.categoryId || ['plot-consistency', 'academic-integrity', 'publication-risk', 'general'].includes(line.categoryId);
}

/** A rule of the task's own dimension is more relevant than one its dimension only touches. */
function ownDimension(line: PreferenceLineCandidate, context: EditorialMemoryContext): boolean {
  return line.categoryId === (context.taskKind?.startsWith(REVIEW_KIND) ? context.taskKind.slice(REVIEW_KIND.length)
    : context.categoryId ?? (context.taskKind?.includes('factual') ? 'factual-review' : undefined));
}

/** Whether a line may be used by this task at all: current, in scope and one well-formed line of text. */
export function preferenceEligible(line: PreferenceLineCandidate, context: EditorialMemoryContext): boolean {
  return line.active && line.versionId.length > 0 &&
    Number.isSafeInteger(line.ordinal) && line.ordinal >= 1 && Number.isSafeInteger(line.lineIndex) && line.lineIndex >= 0 &&
    preferenceRelevant(line, context) && (line.bookId === null || line.bookId === context.bookId) &&
    line.text.trim().length > 0 && line.text.isWellFormed() && !/[\r\n\p{Cc}\p{Zl}\p{Zp}]/u.test(line.text) &&
    Number.isFinite(line.confidence) && line.confidence >= 0 && line.confidence <= 1 && Number.isFinite(Date.parse(line.recordedAt));
}

/** One request's lines from everything eligible for it. */
export type PreferenceChoice = (candidates: readonly PreferenceLineCandidate[], context: EditorialMemoryContext) => readonly PreferenceLineCandidate[];

/** The same rule for the same scope, whatever version or position now records it. */
export function samePreferenceLine(a: PreferenceLineCandidate, b: PreferenceLineCandidate): boolean {
  return a.text === b.text && a.categoryId === b.categoryId && a.bookId === b.bookId && a.origin === b.origin;
}

/**
 * Whole lines in priority order: relevance, then the editor's rules before automatic ones, then this Book's before the house's.
 * `graphemes` is the bound of the historical developer-live selection alone; the current one has none.
 */
export function selectPreferenceLines(
  candidates: readonly PreferenceLineCandidate[],
  unit: EditorialMemoryContext,
  budget: { lines: number; graphemes?: number } = { lines: EDITORIAL_MEMORY_REQUEST_LINES },
): PreferenceLineCandidate[] {
  const first = (a: boolean, b: boolean): number => Number(b) - Number(a);
  const ranked = candidates.filter((line) => preferenceEligible(line, unit))
    .sort((a, b) => first(ownDimension(a, unit), ownDimension(b, unit)) || first(a.origin === undefined, b.origin === undefined) ||
      first(a.bookId !== null, b.bookId !== null) ||
      b.confidence - a.confidence || Date.parse(b.recordedAt) - Date.parse(a.recordedAt) ||
      a.versionId.localeCompare(b.versionId, 'en') || a.lineIndex - b.lineIndex);
  const selected: PreferenceLineCandidate[] = [];
  const seen = new Set<string>();
  let characters = 0;
  for (const line of ranked) {
    if (selected.length >= budget.lines) break;
    const key = `${line.versionId}/${line.lineIndex}`;
    const length = budget.graphemes === undefined ? 0 : graphemesOf(line.text).length;
    if (seen.has(key) || budget.graphemes !== undefined && characters + length > budget.graphemes) continue;
    seen.add(key);
    selected.push({ versionId: line.versionId, ordinal: line.ordinal, lineIndex: line.lineIndex, text: line.text,
      bookId: line.bookId, categoryId: line.categoryId, active: line.active, confidence: line.confidence, recordedAt: line.recordedAt,
      ...(line.origin === undefined ? {} : { origin: line.origin }) });
    characters += length;
  }
  return selected;
}
