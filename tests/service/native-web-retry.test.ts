import { afterEach, expect, it } from 'vitest';
import { parseReviewCategoryUnitMessageHeader } from '../../src/service/review/review-category-contract.js';
import { armPerTicketHostAdmission } from '../../src/shared/network-denial.js';
import type { NativeRoute, WireRequest } from '../support/native-web-run.js';
import { claimText, claudeAnswer, claudeRead, claudeSearch, claudeText, NativeWebBook, PAGE, type SettledReview } from '../support/native-web-suite.js';

// #1771 W3 (ADR 0110 §3): a failed search or page reading of the model is tried exactly once more, whatever path the second try
// takes, and then the work goes on and says what stayed unchecked. Every case counts its requests.
armPerTicketHostAdmission();

const OTHER = 'https://archive.example.org/zun';
let book: NativeWebBook;
afterEach(async () => { await book?.close(); book = undefined!; });

const natives = (wires: readonly WireRequest[]): string[] => wires.map((wire) => wire.native.join());
const BOTH = 'web_search,web_fetch';
/** Every request was admitted once and paid for once, and no saved service took part. */
function expectNoHiddenWork(run: SettledReview, unpaid = 0): void {
  expect(book.charged(run)).toEqual({ admitted: book.requests, paid: book.requests - unpaid });
  expect(book.searchServices).toEqual([]);
}

it.each(['anthropic-claude', 'openai-platform'] satisfies NativeRoute[])('tries a failed search of %s once more in the same round and keeps what it brings', async (route) => {
  book = await NativeWebBook.open(route, { saved: true });
  book.reply = (wire, nth, kind) => kind === 'claim' && nth === 0 ? { native: 'failed', text: claimText(wire, []) } : null;
  const run = await book.check();
  expect(book.of('claim')).toHaveLength(2);
  expect(run.verdicts).toEqual(['证据支持']);
  expect(run.report.nativeWeb!.steps.map((step) => [step.states.search, step.retries])).toEqual([['failed', undefined], ['worked', ['search']]]);
  expect(run.report.nativeWeb).toMatchObject({ search: { state: 'worked' }, unverified: [] });
  expectNoHiddenWork(run);
});

it('counts the retry once over both rounds of a claim and leaves the claim unverified', async () => {
  book = await NativeWebBook.open('anthropic-claude', { saved: true });
  book.reply = (wire, _nth, kind) => kind === 'claim' ? { native: 'failed', text: claimText(wire, []) } : null;
  const run = await book.check();
  expect(book.of('claim')).toHaveLength(2);
  expect(run.verdicts).not.toContain('证据支持');
  expect(run.report.nativeWeb!.unverified).toEqual([{ ability: 'search', reason: 'failed', retried: true, unitOrdinal: null, claimId: expect.any(String) }]);
  expectNoHiddenWork(run);
});

it('lets a second round that fails use the one retry and starts no third', async () => {
  book = await NativeWebBook.open('anthropic-claude', { saved: true });
  book.reply = (wire, nth, kind) => kind === 'claim' ? { native: nth === 0 ? 'empty' : 'failed', text: claimText(wire, []) } : null;
  const run = await book.check();
  expect(book.of('claim')).toHaveLength(3);
  expect(run.report.nativeWeb!.steps.map((step) => step.states.search)).toEqual(['no-results', 'failed', 'failed']);
  expect(run.report.nativeWeb!.unverified).toMatchObject([{ ability: 'search', retried: true }]);
  expectNoHiddenWork(run);
});

it('tells no result and an unused search from a failure and retries neither', async () => {
  book = await NativeWebBook.open('anthropic-claude', { saved: true });
  book.reply = (wire, nth, kind) => kind === 'claim' ? { native: nth === 0 ? 'empty' : 'none', text: claimText(wire, []) } : null;
  const run = await book.check();
  // The claim's own two rounds and nothing more.
  expect(book.of('claim')).toHaveLength(2);
  expect(run.report.nativeWeb!.steps.map((step) => [step.states.search, step.retries])).toEqual([['no-results', undefined], ['not-called', undefined]]);
  expect(run.report.nativeWeb!.unverified).toEqual([]);
  expect(run.verdicts).not.toContain('证据支持');
  expectNoHiddenWork(run);
});

it('retries only the failed search inside an answered response and never drops what the answer already had', async () => {
  book = await NativeWebBook.open('anthropic-claude');
  book.reply = (wire, nth, kind) => kind !== 'claim' ? null
    : nth === 0 ? claudeAnswer(book.model, [...claudeSearch('s1', PAGE), ...claudeSearch('s2', null), claudeText(claimText(wire, [PAGE]))], { searches: 2 })
      : claudeAnswer(book.model, [...claudeSearch('s3', null), claudeText(claimText(wire, []))], { searches: 1 });
  const run = await book.check();
  expect(book.of('claim')).toHaveLength(2);
  // The second answer is worse than the first, so the finished first answer stands.
  expect(run.verdicts).toEqual(['证据支持']);
  expect(run.report.nativeWeb).toMatchObject({ search: { state: 'partly-failed' }, charges: { searches: 3 }, unverified: [{ ability: 'search', reason: 'failed', retried: true }] });
  expectNoHiddenWork(run);
});

it('retries a failed page reading by itself and never clears it with the original this computer keeps', async () => {
  book = await NativeWebBook.open('anthropic-claude');
  book.reply = (wire, nth, kind) => kind !== 'claim' ? null
    : claudeAnswer(book.model, [...(nth === 0 ? claudeSearch('s1', PAGE) : []), ...claudeRead(`r${nth}`, PAGE, false), claudeText(claimText(wire, [PAGE]))], { searches: nth === 0 ? 1 : 0, reads: 1 });
  const run = await book.check();
  expect(book.of('claim')[1]!.user).toContain(`没有打开的网页：\n${PAGE}`);
  expect(book.pages).toEqual([PAGE]);
  expect(run.verdicts).not.toContain('证据支持');
  expect(run.report.nativeWeb).toMatchObject({ search: { state: 'worked' }, read: { state: 'failed' }, unverified: [{ ability: 'read', reason: 'failed', retried: true }] });
  expectNoHiddenWork(run);
});

it('continues a paused retry without a further retry and counts each paused request once', async () => {
  book = await NativeWebBook.open('anthropic-claude');
  book.reply = (wire, nth, kind) => kind !== 'claim' ? null : nth === 0 ? { native: 'failed', text: claimText(wire, []) } : nth === 1 ? { paused: true } : null;
  const run = await book.check();
  expect(book.of('claim').map((wire) => wire.continues)).toEqual([false, false, true]);
  expect(run.verdicts).toEqual(['证据支持']);
  expect(run.report.nativeWeb).toMatchObject({ continuations: 1, unverified: [] });
  expectNoHiddenWork(run);
});

it.each(['anthropic-claude', 'deepseek-open-platform'] satisfies NativeRoute[])('sends a claim of %s again after a refusal that is safe to repeat, once', async (route) => {
  book = await NativeWebBook.open(route);
  book.reply = (_wire, nth, kind) => kind === 'claim' && nth === 0 ? new Response('{}', { status: 503 }) : null;
  const run = await book.check();
  expect(book.of('claim')).toHaveLength(2);
  expect(run.verdicts).toEqual(['证据支持']);
  expect(run.report.nativeWeb).toMatchObject({ search: { state: 'worked' }, unverified: [] });
  expectNoHiddenWork(run, 1);
});

it('stops after the repeated request is refused as well', async () => {
  book = await NativeWebBook.open('anthropic-claude', { saved: true });
  book.reply = (_wire, _nth, kind) => kind === 'claim' ? new Response('{}', { status: 503 }) : null;
  const run = await book.check();
  expect(book.of('claim')).toHaveLength(2);
  expect(run.report.nativeWeb!.unverified).toMatchObject([{ ability: 'search', reason: 'no-answer', retried: true }, { ability: 'read', reason: 'no-answer', retried: true }]);
  expect(run.report.nativeWeb!.steps).toHaveLength(2);
  expectNoHiddenWork(run, 2);
});

it('never sends a request again whose outcome is unknown, because the provider may have run and billed it', async () => {
  book = await NativeWebBook.open('anthropic-claude', { saved: true });
  book.reply = (_wire, _nth, kind) => kind === 'claim' ? new Response(new ReadableStream({ start: (stream) => { stream.error(new Error('lost')); } }), { headers: { 'content-type': 'application/json' } }) : null;
  const run = await book.check();
  expect(book.of('claim')).toHaveLength(1);
  expect(run.report.nativeWeb!.unverified).toMatchObject([{ ability: 'search', reason: 'no-answer', retried: false }, { ability: 'read', reason: 'no-answer', retried: false }]);
  expect(book.searchServices).toEqual([]);
});

/** The requests of the first unit alone: the units of a review run beside each other. */
const firstUnit = (wires: readonly WireRequest[]): WireRequest[] => wires.filter((wire) => parseReviewCategoryUnitMessageHeader(wire.user)!.ordinal === 1);

it('sends a failed lookup step of its own once more and names only the pages that failed', async () => {
  book = await NativeWebBook.open('deepseek-open-platform');
  book.reply = (wire, _nth, kind) => {
    if (kind !== 'unit' || wire.native.length === 0 || firstUnit([wire]).length === 0) return null;
    const asked = firstUnit(book.of('unit')).length;
    return asked === 1 ? { native: 'failed', text: '没有成功。' } : asked === 2 ? { native: 'found', page: PAGE, text: '查找结果。' } : new Response('{}', { status: 503 });
  };
  const run = await book.check('academic-integrity');
  expect(natives(firstUnit(book.of('unit')))).toEqual(['deepseek_web_search', 'deepseek_web_search', 'deepseek_read_url', 'deepseek_read_url', '']);
  const task = firstUnit(book.of('unit')).at(-1)!.user;
  expect(task).toContain('查找结果。');
  expect(task).toContain('【网页阅读】没有完成');
  expect(run.report.nativeWeb!.unverified).toMatchObject([{ ability: 'read', reason: 'no-answer', retried: true, unitOrdinal: 1 }]);
  expectNoHiddenWork(run, 2);
});

it('leaves a failed tool out of every later request of the same unit, a retry of the answer\'s form included', async () => {
  book = await NativeWebBook.open('anthropic-claude');
  book.reply = (wire, _nth, kind) => kind === 'unit' && firstUnit([wire]).length === 1 && firstUnit(book.of('unit')).length <= 2 ? { native: 'failed', text: '{invalid' } : null;
  const run = await book.check('academic-integrity');
  // Two failed searches, then the retry of the form without search. Every other unit still has both tools.
  expect(natives(firstUnit(book.of('unit')))).toEqual([BOTH, BOTH, 'web_fetch']);
  expect(new Set(natives(book.of('unit').filter((wire) => firstUnit([wire]).length === 0)))).toEqual(new Set([BOTH]));
  expect(run.report.nativeWeb!.unverified).toEqual([{ ability: 'search', reason: 'failed', retried: true, unitOrdinal: 1, claimId: null }]);
  expectNoHiddenWork(run);
});

it('opens no address the provider only redirects through, and no data feed', async () => {
  book = await NativeWebBook.open('google-gemini');
  const redirect = 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/synthetic';
  book.reply = (wire, _nth, kind) => kind === 'claim' ? { native: 'found', page: OTHER, text: claimText(wire, [redirect]) } : null;
  const run = await book.check();
  expect(book.pages).not.toContain(redirect);
  expect(run.verdicts).not.toContain('证据支持');
  expect(run.report.nativeWeb!.steps[0]!.sources).toContainEqual({ url: redirect, title: 'museum.example.org', kind: 'provider-redirect' });
});

it('records which search really ran beside the evidence of each round', async () => {
  book = await NativeWebBook.open('anthropic-claude', { saved: true });
  await book.check();
  expect(book.evidence.map(({ unit }) => unit.searchSource)).toEqual(['model-native']);
  expect(book.store.inspectResearchEvidence({ bookId: book.bookId, after: null, staleAfterDays: null }).units).toMatchObject([{ searchSource: 'model-native' }]);
});
