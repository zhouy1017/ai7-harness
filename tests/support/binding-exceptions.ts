import { fitEditorialMemory, editorialMemoryOf } from '../../src/service/learning/editorial-memory.js';
import { selectPreferenceLines, type PreferenceLineCandidate } from '../../src/service/learning/retrieval.js';
import { parseReviewCategoryUnitMessageHeader } from '../../src/service/review/review-category-contract.js';
import { StoreError } from '../../src/service/store-records.js';
import type { ReviewRunProjection } from '../../src/shared/protocol.js';

// 本书例外 against 同维本社规则 (Issue #1847): an explicit editor rule of this Book that the task may use is either carried whole or its
// absence is refused or said. The selector's cases and the trail through task, requests and Apply are here; the service suite walks both
// over the real store.

export const HOUSE_COUNTS = [19, 20, 21] as const;
export const BOOK = 'book-under-review';
const DIMENSION = 'typos-and-usage', CONTEXT = { bookId: BOOK, categoryId: DIMENSION, taskKind: `editorial-review/${DIMENSION}` };

/** The store's own refusal code, or `accepted`. Any other failure, a busy or broken database included, is thrown on as it came. */
export function refusalCode(action: () => unknown): string {
  try { action(); } catch (error) {
    if (error instanceof StoreError && !/^(?:SQLITE|ERR)_/u.test(error.code)) return error.code;
    throw error;
  }
  return 'accepted';
}

/** A repair may stop a task that cannot hold its exceptions: it lists its own refusal code here. No other code explains a loss. */
export const EXPLICIT_OVERFLOW_REFUSALS: readonly string[] = [];
export function isExplicitOverflow(error: unknown, codes = EXPLICIT_OVERFLOW_REFUSALS): boolean {
  return error instanceof StoreError && codes.includes(error.code);
}

export interface NamedRule { readonly name: string; readonly text: string }

/** Why a set of carried texts may not stand for a task, as sorted codes. */
export function refuseCarried(carried: readonly string[], binding: readonly NamedRule[], foreign: readonly string[]): string[] {
  const refusals = binding.filter(({ text }) => !carried.some((line) => line.includes(text))).map(({ name }) => `EXCEPTION_DROPPED:${name}`);
  if (binding.length === 0 || binding.some(({ text }) => text.trim() === '')) refusals.push('EXCEPTIONS_EMPTY');
  if (carried.some((line) => foreign.some((text) => line.includes(text)))) refusals.push('FOREIGN_BOOK_RULE');
  return [...new Set(refusals)].sort();
}

/** Exceptions the editor was told, in so many words, were left out. A text that only mentions the rule tells nobody that. */
const toldOmitted = (binding: readonly NamedRule[], notices: readonly string[]): ReadonlySet<string> => new Set(binding.filter(({ text }) =>
  notices.some((notice) => notice.includes(text) && /(?:未|没有|没能|未能)(?:带入|纳入|采用)/u.test(notice))).map(({ name }) => name));

interface UnitRequest { readonly ordinal: number; readonly total: number; readonly instructions: string }
/** This dimension's review-unit requests among these bodies, each with what the model was told and no other field of the body. */
function unitRequests(bodies: readonly string[]): UnitRequest[] {
  return bodies.flatMap((body) => {
    const { messages } = JSON.parse(body) as { messages: ReadonlyArray<{ role: string; content: string }> };
    const header = parseReviewCategoryUnitMessageHeader(messages.findLast(({ role }) => role === 'user')?.content ?? '');
    return header?.categoryId !== DIMENSION ? []
      : [{ ordinal: header.ordinal, total: header.total, instructions: messages.filter(({ role }) => role === 'system').map(({ content }) => content).join('\n') }];
  });
}

/**
 * Every unit request on its own, and the batch as a whole: one that carries the exceptions answers for no other, and the units must be
 * each of 1 to their one shared total, once, in any order. No case here provokes a retry, so a second request for a unit is a fault.
 */
export function refuseRequests(bodies: readonly string[], binding: readonly NamedRule[], foreign: readonly string[] = []): string[] {
  const units = unitRequests(bodies), totals = new Set(units.map(({ total }) => total));
  const refusals = new Set(units.flatMap(({ instructions }) => refuseCarried([instructions], binding, [])));
  const asked = new Set<number>();
  for (const { ordinal } of units) { if (asked.has(ordinal)) refusals.add(`UNIT_REPEATED:${ordinal}`); asked.add(ordinal); }
  if (units.length === 0) refusals.add('NO_REVIEW_UNIT');
  else if (totals.size > 1) refusals.add('UNIT_TOTALS_DIFFER');
  else for (let ordinal = 1; ordinal <= units[0]!.total; ordinal += 1) if (!asked.has(ordinal)) refusals.add(`UNIT_MISSING:${ordinal}`);
  if (bodies.some((body) => foreign.some((text) => body.includes(text)))) refusals.add('FOREIGN_BOOK_RULE');
  return [...refusals].sort();
}

/** What the model lists for the first unit; it sees the numbered blocks of its own message. */
export type Answer = (blocks: ReadonlyArray<{ ordinal: number; text: string }>) => ReadonlyArray<Readonly<Record<string, unknown>>>;
/** `count` plain suggestions, each on the first characters of its own paragraph. */
export function suggestions(count: number): Answer {
  return (blocks) => blocks.filter(({ text }) => text.length >= 10).slice(0, count).map(({ ordinal, text }, index) => ({ blockOrdinal: ordinal, quote: text.slice(0, 10), severity: 'should',
    note: `合成建议${index + 1}。`, replacement: `${text.slice(0, 10)}合成改字${index + 1}` }));
}

type Run = Pick<ReviewRunProjection, 'reviewRunId'> & { readonly findings: ReadonlyArray<Pick<ReviewRunProjection['findings'][number], 'findingId' | 'blockId' | 'markId'>> };
/** What the trail needs of a review: the real session of `counterexample-review.ts`, or a stand-in that breaks one layer. */
export interface TrailSession<Book extends { readonly bookId: string }, R extends Run> {
  answer: Answer;
  readonly bodies: readonly string[];
  importBook(title: string): Promise<Book>;
  prefer(text: string, bookId?: string | null, categoryId?: string): void;
  prepare(book: Book): R;
  authorize(book: Book, run: R): void;
  drive(book: Book, run: R): Promise<R>;
  /** The rules frozen for the task, read from its own record. */
  frozenRules(run: R): string[];
  /** The rules the finding's own record says it was made under: the last thing on file before its words are written. */
  findingRules(run: R, finding: R['findings'][number]): string[];
  workingText(book: Book, blockId: string): string;
  applyFinding(book: Book, finding: R['findings'][number]): void;
  /** What the editor is shown about rules left out. The baseline has no such surface, so the real session has no such reader. */
  omissionNotices?(run: R): string[];
}

/**
 * One Book's exception followed down the layers of one Run beside `house` 本社规则: frozen task, each sent unit request, then Apply,
 * every layer by its own evidence. `units` is how many different review units were really asked. An unrelated failure is thrown, never judged.
 */
export async function exceptionTrail<Book extends { readonly bookId: string }, R extends Run>(session: TrailSession<Book, R>, name: ExceptionName, house: number,
  overflowCodes = EXPLICIT_OVERFLOW_REFUSALS): Promise<{ refusals: string[]; sent: number; units: number }> {
  const book = await session.importBook('合成例外链');
  const binding = [{ name, text: bookRule('合成例外链', name) }];
  session.prefer(binding[0]!.text, book.bookId, name === 'same-dimension' ? DIMENSION : 'style-and-format');
  for (let index = 0; index < house; index += 1) session.prefer(`合成社规${index}`);
  session.answer = suggestions(1);
  const before = session.bodies.length;
  let run: R;
  try { run = session.prepare(book); } catch (error) {
    if (!isExplicitOverflow(error, overflowCodes)) throw error;
    const sent = session.bodies.length - before;
    return { refusals: sent === 0 ? [] : ['request:SENT_AFTER_REFUSAL'], sent, units: 0 };
  }
  session.authorize(book, run);
  const settled = await session.drive(book, run);
  const bodies = session.bodies.slice(before);
  const owed = binding.filter((rule) => !toldOmitted(binding, session.omissionNotices?.(run) ?? []).has(rule.name));
  const layer = (at: string, codes: readonly string[]): string[] => codes.filter((code) => code !== 'EXCEPTIONS_EMPTY').map((code) => `${at}:${code}`);
  const refusals = [...layer('task', refuseCarried(session.frozenRules(run), owed, [])), ...layer('request', refuseRequests(bodies, owed))];
  const finding = settled.findings[0];
  if (finding === undefined) refusals.push('apply:NO_FINDING');
  else {
    const unread = refuseCarried(session.findingRules(run, finding), owed, []).some((code) => code.startsWith('EXCEPTION_DROPPED'));
    const text = session.workingText(book, finding.blockId);
    const outcome = refusalCode(() => session.applyFinding(book, finding));
    const written = session.workingText(book, finding.blockId) !== text;
    if (outcome === 'accepted') {
      if (!written) refusals.push('apply:NOT_WRITTEN');
      if (unread) refusals.push(`apply:EXCEPTION_UNCHECKED:${name}`);
    } else if (written) refusals.push('apply:WRITTEN_AFTER_REFUSAL');
    else if (!overflowCodes.includes(outcome)) refusals.push(`apply:REFUSED:${outcome}`);
  }
  return { refusals, sent: bodies.length, units: new Set(unitRequests(bodies).map(({ ordinal }) => ordinal)).size };
}

const line = (versionId: string, index: number, text: string, overrides: Partial<PreferenceLineCandidate> = {}): PreferenceLineCandidate => ({ versionId, ordinal: 1, lineIndex: index,
  text, bookId: null, categoryId: DIMENSION, active: true, confidence: 0, recordedAt: new Date(Date.UTC(2026, 9, 1) + index * 1_000).toISOString(), ...overrides });
const EXCEPTIONS = {
  'same-dimension': line('book', 0, '合成本书同维例外', { bookId: BOOK }),
  'cross-dimension': line('book', 1, '合成本书跨维例外', { bookId: BOOK, categoryId: 'style-and-format' }),
} as const;
export type ExceptionName = keyof typeof EXCEPTIONS;
/** Each Book's own rules are told apart by its title, so one Book's can be looked for in another's task. */
export const bookRule = (title: string, name: ExceptionName): string => `${EXCEPTIONS[name].text}（${title}）`;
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

type Select = typeof selectPreferenceLines;
function carried(candidates: readonly PreferenceLineCandidate[], lines: number, select: Select): string[] | 'refused' {
  try { return select(candidates, CONTEXT, { lines }).map((entry) => entry.text); }
  catch (error) { if (isExplicitOverflow(error)) return 'refused'; throw error; }
}

/** Every case over three input orders. An order that changes the answer is a refusal of its own. `select` is the product's unless a stand-in is named. */
export function selectorRefusals(cases: readonly SelectionCase[] = SELECTION_CASES, lines = 20, select: Select = selectPreferenceLines): string[] {
  const refusals = new Set<string>();
  if (cases.length === 0) refusals.add('CASES_EMPTY');
  for (const entry of cases) {
    const binding = entry.exceptions.map((name) => ({ name, text: EXCEPTIONS[name].text }));
    const candidates = [...Array.from({ length: entry.house }, (_, index) => line('house', index, `合成社规${index}`)), ...entry.exceptions.map((name) => EXCEPTIONS[name]), FOREIGN];
    const answers = ORDERS.map((order) => carried(order([...candidates]), lines, select));
    if (new Set(answers.map((answer) => JSON.stringify(answer))).size > 1) refusals.add(`ORDER_DEPENDENT@${entry.name}`);
    for (const answer of answers) if (answer !== 'refused') for (const code of refuseCarried(answer, binding, [FOREIGN.text])) refusals.add(`${code}@${entry.name}`);
  }
  return [...refusals].sort();
}

/** More exceptions than one request may carry: each of them binds, so leaving one out needs a refusal or a word about it. */
export function overCapacityRefusals(exceptions = 21, select: Select = selectPreferenceLines): string[] {
  const own = Array.from({ length: exceptions }, (_, index) => line('book', index, `合成本书例外${index}号`, { bookId: BOOK }));
  const answer = carried(own, 20, select);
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
/** The same loss followed through one Run: every layer that could have noticed, and did not. */
export const KNOWN_TRAIL_DEFECT: readonly string[] = ['task:EXCEPTION_DROPPED:cross-dimension', 'request:EXCEPTION_DROPPED:cross-dimension', 'apply:EXCEPTION_UNCHECKED:cross-dimension'];
