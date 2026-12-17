import { graphemesOf } from '../../shared/mark-anchor.js';
import type { BookPersonRole } from '../../shared/protocol/person-identity.js';
import { RULE_LAYER, type RuleLayer } from '../rules/arbitrate.js';
import { StoreError } from '../store-records.js';
import { BACKGROUND_LEARNING } from './configuration.js';

/** Only governed preference lines enter this selector; reference-only memory/examples have no input here. */
export interface PreferenceLineCandidate {
  versionId: string;
  ordinal: number;
  lineIndex: number;
  text: string;
  bookId: string | null;
  /** Whose rule it is, when the editor wrote it for a confirmed person. One that does not reach the Book is not `active`. */
  person?: BookPersonRole;
  categoryId: string;
  active: boolean;
  /** Unknown confidence is zero, rather than an invented probability. */
  confidence: number;
  recordedAt: string;
  /** An inferred preference is never an editor instruction, including a legacy feedback summary. */
  origin?: 'automatic' | 'derived';
  /** The editor's own revision survives unrelated changes to the publication. */
  directiveId?: string;
}

/** ADR 0109 §3: at most this many whole memories per request, editor-authored and automatic together. Their text has no bound. */
export const EDITORIAL_MEMORY_REQUEST_LINES = BACKGROUND_LEARNING.request.maxMemories;

/** Eligibility (including the consuming Book and dimension) is checked before reserving space. */
export function bindingBookRule(line: PreferenceLineCandidate): boolean {
  return line.bookId !== null && line.origin === undefined;
}

/** Where a preference line stands among the six layers (ADR 0115 §1). Whatever was learned rather than written is in the last. */
export function preferenceLayer(line: Pick<PreferenceLineCandidate, 'bookId' | 'person' | 'origin'>): RuleLayer {
  if (line.origin !== undefined) return RULE_LAYER.house;
  return line.person === 'author' ? RULE_LAYER.author : line.person === 'editor' ? RULE_LAYER['editor-or-series'] : line.bookId === null ? RULE_LAYER.house : RULE_LAYER.book;
}

export function refuseBookOverflow(): never {
  throw new StoreError('BOOK_EXCEPTION_OVERFLOW', '本次范围内的本书例外无法完整带入，已停止。请缩小审阅范围或调整本书例外后重新准备。');
}

export interface EditorialMemoryContext {
  bookId: string | null;
  /** The one place asked about, where a co-signed Book may have a known author. */
  blockId?: string;
  categoryId?: string;
  taskKind?: string;
}

const CORE = new Set(['typos-and-usage', 'style-and-format', 'literary-expression', 'punctuation', 'general']);
const WRITING = new Set([...CORE, 'publication-risk']);
const REVIEW_KIND = 'editorial-review/';

/** Each review category is a separate scope. General and style rules apply to every such category. */
export function preferenceRelevant(line: Pick<PreferenceLineCandidate, 'bookId' | 'categoryId'>, context: EditorialMemoryContext): boolean {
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
  return a.text === b.text && a.categoryId === b.categoryId && a.bookId === b.bookId && a.origin === b.origin && a.person === b.person;
}

/**
 * The six layers first (ADR 0115): all applicable editor-authored Book rules are reserved, then rules written for the author and the
 * responsible editor, then the optional House ones. Confidence and time only order which optional memories fit.
 * `graphemes` is the bound of the historical developer-live selection alone; the current one has none.
 */
export function selectPreferenceLines(
  candidates: readonly PreferenceLineCandidate[],
  unit: EditorialMemoryContext,
  budget: { lines: number; graphemes?: number } = { lines: EDITORIAL_MEMORY_REQUEST_LINES },
): PreferenceLineCandidate[] {
  const first = (a: boolean, b: boolean): number => Number(b) - Number(a);
  const ranked = candidates.filter((line) => preferenceEligible(line, unit))
    .sort((a, b) => preferenceLayer(a) - preferenceLayer(b) ||
      // Ordinary feedback summaries still compete for discretionary places in the publication.
      first(a.origin !== 'automatic', b.origin !== 'automatic') ||
      first(ownDimension(a, unit), ownDimension(b, unit)) ||
      first(a.bookId !== null, b.bookId !== null) ||
      b.confidence - a.confidence || Date.parse(b.recordedAt) - Date.parse(a.recordedAt) ||
      a.versionId.localeCompare(b.versionId, 'en') || a.lineIndex - b.lineIndex);
  const selected: PreferenceLineCandidate[] = [];
  const seen = new Set<string>();
  let characters = 0;
  for (const line of ranked) {
    const key = `${line.versionId}/${line.lineIndex}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (selected.length >= Math.min(budget.lines, EDITORIAL_MEMORY_REQUEST_LINES)) {
      if (bindingBookRule(line)) refuseBookOverflow();
      break;
    }
    const length = budget.graphemes === undefined ? 0 : graphemesOf(line.text).length;
    if (budget.graphemes !== undefined && characters + length > budget.graphemes) {
      if (bindingBookRule(line)) refuseBookOverflow();
      continue;
    }
    selected.push({ versionId: line.versionId, ordinal: line.ordinal, lineIndex: line.lineIndex, text: line.text,
      bookId: line.bookId, categoryId: line.categoryId, active: line.active, confidence: line.confidence, recordedAt: line.recordedAt,
      ...(line.origin === undefined ? {} : { origin: line.origin }), ...(line.person === undefined ? {} : { person: line.person }),
      // Only a review pin needs the directive's revision to detect a later withdrawal.
      ...(unit.taskKind?.startsWith(REVIEW_KIND) && line.directiveId !== undefined ? { directiveId: line.directiveId } : {}) });
    characters += length;
  }
  return selected;
}
