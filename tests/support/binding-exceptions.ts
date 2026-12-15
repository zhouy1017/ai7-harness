import { fitEditorialMemory, editorialMemoryOf } from '../../src/service/learning/editorial-memory.js';
import { selectPreferenceLines, type PreferenceLineCandidate } from '../../src/service/learning/retrieval.js';

// 本书例外 against 同维本社规则 (Issue #1847): an explicit editor rule of this Book that the task may use is either carried whole or its
// absence is refused or said. These are the selector's cases; the service suite asks the same of the frozen task, its request and Apply.

export const HOUSE_COUNTS = [19, 20, 21] as const;
export const BOOK = 'book-under-review';
const DIMENSION = 'typos-and-usage', CONTEXT = { bookId: BOOK, categoryId: DIMENSION, taskKind: `editorial-review/${DIMENSION}` };

/**
 * A repair may stop a task that cannot hold its exceptions. It lists its own refusal code here; any other failure stays an
 * unknown failure and is never read as a refusal.
 */
export const EXPLICIT_OVERFLOW_REFUSALS: readonly string[] = [];
export function isExplicitOverflow(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && EXPLICIT_OVERFLOW_REFUSALS.includes(String(error.code));
}

/** Why a set of carried texts may not stand for a task, as sorted codes. `notice` is everything the product shows about it. */
export function refuseCarried(carried: readonly string[], binding: ReadonlyArray<{ name: string; text: string }>, foreign: readonly string[], notice = ''): string[] {
  const refusals = binding.filter(({ text }) => !carried.some((line) => line.includes(text)) && !notice.includes(text)).map(({ name }) => `EXCEPTION_DROPPED:${name}`);
  if (binding.length === 0 || binding.some(({ text }) => text.trim() === '')) refusals.push('EXCEPTIONS_EMPTY');
  if (carried.some((line) => foreign.some((text) => line.includes(text)))) refusals.push('FOREIGN_BOOK_RULE');
  return [...new Set(refusals)].sort();
}

const line = (versionId: string, index: number, text: string, overrides: Partial<PreferenceLineCandidate> = {}): PreferenceLineCandidate => ({ versionId, ordinal: 1, lineIndex: index,
  text, bookId: null, categoryId: DIMENSION, active: true, confidence: 0, recordedAt: new Date(Date.UTC(2026, 9, 1) + index * 1_000).toISOString(), ...overrides });
const EXCEPTIONS = {
  'same-dimension': line('book', 0, '合成本书同维例外', { bookId: BOOK }),
  'cross-dimension': line('book', 1, '合成本书跨维例外', { bookId: BOOK, categoryId: 'style-and-format' }),
} as const;
type ExceptionName = keyof typeof EXCEPTIONS;
const FOREIGN = line('other', 0, '合成另一本书的例外', { bookId: 'another-book' });

interface SelectionCase { readonly name: string; readonly house: number; readonly exceptions: readonly ExceptionName[] }
/** `name` is what a refusal is reported under. */
export const SELECTION_CASES: readonly SelectionCase[] = HOUSE_COUNTS.flatMap((house): SelectionCase[] => [
  { name: `${house}-house`, house, exceptions: ['same-dimension'] },
  { name: `${house}-house`, house, exceptions: ['cross-dimension'] },
  { name: `${house}-house-both`, house, exceptions: ['same-dimension', 'cross-dimension'] },
]);

const ORDERS: ReadonlyArray<(lines: PreferenceLineCandidate[]) => PreferenceLineCandidate[]> = [
  (lines) => lines, (lines) => [...lines].reverse(), (lines) => [...lines.slice(lines.length / 2), ...lines.slice(0, lines.length / 2)]];

function carried(candidates: readonly PreferenceLineCandidate[], lines: number): string[] | 'refused' {
  try { return selectPreferenceLines(candidates, CONTEXT, { lines }).map((entry) => entry.text); }
  catch (error) { if (isExplicitOverflow(error)) return 'refused'; throw error; }
}

/** Every case over three input orders. An order that changes the answer is a refusal of its own. */
export function selectorRefusals(cases: readonly SelectionCase[] = SELECTION_CASES, lines = 20): string[] {
  const refusals = new Set<string>();
  if (cases.length === 0) refusals.add('CASES_EMPTY');
  for (const entry of cases) {
    const binding = entry.exceptions.map((name) => ({ name, text: EXCEPTIONS[name].text }));
    const candidates = [...Array.from({ length: entry.house }, (_, index) => line('house', index, `合成社规${index}`)), ...entry.exceptions.map((name) => EXCEPTIONS[name]), FOREIGN];
    const answers = ORDERS.map((order) => carried(order([...candidates]), lines));
    if (new Set(answers.map((answer) => JSON.stringify(answer))).size > 1) refusals.add(`ORDER_DEPENDENT@${entry.name}`);
    for (const answer of answers) if (answer !== 'refused') for (const code of refuseCarried(answer, binding, [FOREIGN.text])) refusals.add(`${code}@${entry.name}`);
  }
  return [...refusals].sort();
}

/** More exceptions than one request may carry: each of them binds, so leaving one out needs a refusal or a word about it. */
export function overCapacityRefusals(exceptions = 21): string[] {
  const own = Array.from({ length: exceptions }, (_, index) => line('book', index, `合成本书例外${index}号`, { bookId: BOOK }));
  const answer = carried(own, 20);
  return answer === 'refused' ? [] : own.some((entry) => !answer.includes(entry.text)) ? [`EXCEPTION_DROPPED:over-capacity@${exceptions}-exceptions`] : [];
}

/** The same question after the model's context is measured: a long exception first in order, short house rules behind it. */
export function contextFitRefusals(exceptionGraphemes: number): string[] {
  const own = line('book', 0, `合成本书长例外${'留'.repeat(exceptionGraphemes)}`, { bookId: BOOK });
  const chosen = editorialMemoryOf(selectPreferenceLines([line('house', 0, '合成短社规'), own], CONTEXT));
  let kept: readonly string[];
  try { kept = (fitEditorialMemory(chosen, 24_000, '合成系统说明', 0)?.lines ?? []).map((entry) => entry.text); }
  catch (error) { if (isExplicitOverflow(error)) return []; throw error; }
  return refuseCarried(kept, [{ name: 'long', text: own.text }], []).map((code) => `${code}@context`);
}

/**
 * What this baseline (0.7.9) is known to lose, and the only refusals the framework may accept for it. The selector ranks a rule of the
 * task's own dimension above every other one, so twenty house rules leave a Book's cross-dimension exception no place; nothing later
 * says so. The repair slice empties these lists in the same change.
 */
export const KNOWN_SELECTOR_DEFECT: readonly string[] = ['EXCEPTION_DROPPED:cross-dimension@19-house-both', 'EXCEPTION_DROPPED:cross-dimension@20-house',
  'EXCEPTION_DROPPED:cross-dimension@20-house-both', 'EXCEPTION_DROPPED:cross-dimension@21-house', 'EXCEPTION_DROPPED:cross-dimension@21-house-both'];
/** With one place in the request, every Book's cross-dimension exception goes and nothing says so. */
export const KNOWN_BUDGET_DEFECT: readonly string[] = HOUSE_COUNTS.flatMap((house) => [`EXCEPTION_DROPPED:cross-dimension@${house}-house`, `EXCEPTION_DROPPED:cross-dimension@${house}-house-both`]);
export const KNOWN_OVERFLOW_DEFECT: readonly string[] = ['EXCEPTION_DROPPED:long@context', 'EXCEPTION_DROPPED:over-capacity@21-exceptions'];
