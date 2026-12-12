import { randomUUID } from 'node:crypto';
import { afterEach, expect, it } from 'vitest';
import { inspectNativeWebSwitch, pressNativeWebSwitch, reviewReport, type NativeWebSwitchLaunch } from '../../src/service/native-web-switch.js';
import { armPerTicketHostAdmission } from '../../src/shared/network-denial.js';
import type { ServiceOperationMap } from '../../src/shared/protocol.js';
import type { NativeWebAbility, NativeWebSwitchResult, RunReportNativeWebProjection } from '../../src/shared/protocol/native-web.js';
import { claimText, claudeAnswer, claudeRead, claudeSearch, claudeText, NativeWebBook, ordinaryAnswer, PAGE, type SettledReview } from '../support/native-web-suite.js';
import { importSample1Book } from '../support/sample1-baseline.js';
import { finalizeAsJ11 } from '../support/readers-report.js';

// #1771 W3 (ADR 0110 §3): after a failure only the editor sends an ability elsewhere, under a fresh plan. The real store, plan,
// preview and launch on the admitted sample1; the transport is captured and every answer synthetic.
armPerTicketHostAdmission();

let book: NativeWebBook;
afterEach(async () => { await book?.close(); book = undefined!; });

const host = () => book.store.nativeWebSwitchHost(book.policy);
const inspect = ({ runRecordId }: Pick<SettledReview, 'runRecordId'>, fromStep?: number) => inspectNativeWebSwitch(host(), { bookId: book.bookId, runRecordId, ...(fromStep === undefined ? {} : { fromStep }) });
function press({ runRecordId }: Pick<SettledReview, 'runRecordId'>, ability: NativeWebAbility, digest: string, clientCommandId: string = randomUUID()): NativeWebSwitchResult | NativeWebSwitchLaunch {
  return pressNativeWebSwitch(host(), { bookId: book.bookId, runRecordId, ability, digest, clientCommandId });
}
/** Make the launch a press answers with, as the service's own dispatch does. */
function launched(pressed: NativeWebSwitchResult | NativeWebSwitchLaunch): string {
  if (pressed.outcome !== 'launch') throw new Error(`not started: ${pressed.outcome}`);
  return book.store.launchReviewRun({ ...pressed.launch.input, bookId: book.bookId } as ServiceOperationMap['launchReviewRun']['input'], book.policy).projection.run!.reviewRunId;
}
/** One factual review whose own search fails twice. */
async function failedSearch(settings: { readonly saved?: boolean } = { saved: true }): Promise<SettledReview> {
  book = await NativeWebBook.open('anthropic-claude', settings);
  book.reply = (wire, _nth, kind) => kind === 'claim' ? { native: 'failed', text: claimText(wire, []) } : null;
  const run = await book.check();
  book.sent = [];
  return run;
}

it('offers the saved service for a failed search and says the whole Task would start again', async () => {
  const failed = await failedSearch();
  const { offers, report } = inspect(failed);
  expect(offers).toMatchObject([{ ability: 'search', to: { source: 'configured-backend', backendId: 'search-tinyfish' },
    starts: { task: 'review-run', categoryId: 'factual-review' }, digest: expect.stringMatching(/^[0-9a-f]{64}$/u) }]);
  expect(offers[0]!.starts!.units).toBeGreaterThan(0);
  expect(report).toMatchObject({ runRecordId: failed.runRecordId, reportDigest: failed.report.reportDigest, firstStep: 0, nextStep: null });
  expect(report!.nativeWeb.unverified.map((part) => part.findingId)).toEqual(failed.findingIds);
  // Looking sends nothing and starts nothing.
  expect({ sent: book.sent, services: book.searchServices }).toEqual({ sent: [], services: [] });
  const workspace = book.store.inspectReviewWorkspace(book.bookId, failed.reviewRunId);
  expect(workspace.run!.categories.map((category) => category.nativeWebRunRecordId)).toEqual([failed.runRecordId]);
});

it('starts a fresh plan with the one ability switched and leaves the failed Run, its plan and the settings as they were', async () => {
  const failed = await failedSearch();
  const before = { plan: book.plan(failed.runRecordId), settings: JSON.stringify(book.store.getSearchBackendSettings()) };
  book.reply = (wire, _nth, kind) => kind === 'claim' && wire.functionResults === 0 ? { call: { id: 'c1', name: 'websearch', arguments: { query: 'public museum collection fact' } } } : null;
  const again = await book.drive(launched(press(failed, 'search', inspect(failed).offers[0]!.digest)));
  expect(again.reviewRunId).not.toBe(failed.reviewRunId);
  // Every unit is worked again under the new plan; search goes to the saved service and reading stays with the model.
  expect(book.of('extraction').length).toBeGreaterThan(0);
  expect(book.of('claim')[0]).toMatchObject({ native: ['web_fetch'], functions: ['websearch'] });
  expect(book.searchServices).toEqual(['search-tinyfish']);
  expect(again.report.nativeWeb).toMatchObject({ search: { source: 'configured-backend', state: null }, read: { source: 'model-native' } });
  expect(JSON.parse(book.plan(again.runRecordId))).toMatchObject({ webAccess: { switched: { runRecordId: failed.runRecordId, abilities: ['search'] } } });
  expect({ plan: book.plan(failed.runRecordId), settings: JSON.stringify(book.store.getSearchBackendSettings()) }).toEqual(before);
  // The next ordinary start uses the model's own search again: one press never stands in for another Task.
  book.reply = () => null;
  const next = await book.check();
  expect(JSON.parse(book.plan(next.runRecordId)).webAccess).toMatchObject({ search: { source: 'model-native' } });
  expect(JSON.parse(book.plan(next.runRecordId)).webAccess.switched).toBeUndefined();
});

it('sends a failed page reading to this computer and keeps the model\'s own search', async () => {
  book = await NativeWebBook.open('anthropic-claude');
  book.reply = (wire, nth, kind) => kind === 'claim' ? claudeAnswer(book.model, [...claudeSearch(`s${nth}`, PAGE), ...claudeRead(`r${nth}`, PAGE, false), claudeText(claimText(wire, [PAGE]))], { searches: 1, reads: 1 }) : null;
  const failed = await book.check();
  const { offers } = inspect(failed);
  expect(offers).toMatchObject([{ ability: 'read', to: { source: 'this-computer' } }]);
  const reviewRunId = launched(press(failed, 'read', offers[0]!.digest));
  book.sent = [];
  book.reply = () => null;
  const again = await book.drive(reviewRunId);
  expect(book.of('claim')[0]).toMatchObject({ native: ['web_search'], functions: ['webfetch'] });
  expect(again.verdicts).toEqual(['证据支持']);
});

it('asks for setup first and starts nothing, then offers the service the editor saved', async () => {
  const failed = await failedSearch({ saved: false });
  const [offer] = inspect(failed).offers;
  expect(offer).toMatchObject({ ability: 'search', to: { source: 'setup-required', backendId: null }, starts: null });
  expect(press(failed, 'search', offer!.digest)).toEqual({ outcome: 'setup-required', backendId: null });
  book.saveService();
  // What the editor saw was a setup notice: it never becomes a start by itself.
  expect(press(failed, 'search', offer!.digest)).toEqual({ outcome: 'stale' });
  expect(inspect(failed).offers).toMatchObject([{ to: { source: 'configured-backend' } }]);
  expect(book.sent).toEqual([]);
});

it('answers stale for another digest and refuses an ability that did not fail or another Book\'s Run', async () => {
  const failed = await failedSearch();
  const { offers: [offer] } = inspect(failed);
  expect(press(failed, 'search', '0'.repeat(64))).toEqual({ outcome: 'stale' });
  expect(press(failed, 'read', offer!.digest)).toEqual({ outcome: 'not-permitted' });
  expect(() => pressNativeWebSwitch(host(), { bookId: randomUUID(), runRecordId: failed.runRecordId, ability: 'search', digest: offer!.digest, clientCommandId: randomUUID() })).toThrow('它不属于这本书');
  expect(() => inspectNativeWebSwitch(host(), { bookId: randomUUID(), runRecordId: failed.runRecordId })).toThrow('它不属于这本书');
});

it('answers a repeated press as the first one and offers no second start while the new Task is open', async () => {
  const failed = await failedSearch();
  const { offers: [offer] } = inspect(failed), command = randomUUID();
  const reviewRunId = launched(press(failed, 'search', offer!.digest, command));
  expect(press(failed, 'search', offer!.digest, command)).toEqual({ outcome: 'started', task: { kind: 'review-run', ref: reviewRunId } });
  expect(inspect(failed).offers).toEqual([]);
  expect(press(failed, 'search', offer!.digest)).toEqual({ outcome: 'stale' });
  expect(book.read<number>('SELECT count(*) FROM review_runs')).toBe(2);
  // The same command under any other launch is refused, never taken for the switch.
  expect(() => press(failed, 'read', offer!.digest, command)).toThrow('这次启动标识已用于另一项任务');
});

it('switches an evaluation as a Task of its own and names for each result only the Run that made it', async () => {
  book = await NativeWebBook.open('anthropic-claude', { saved: true });
  book.reply = (_wire, _nth, kind) => kind === 'unit' ? { native: 'failed', text: '' } : null;
  const failed = await book.evaluate();
  const initial = () => book.store.inspectEvaluation(book.bookId, null).initial;
  // A Run that brought no result still has its account, on the Task.
  expect(initial()).toMatchObject({ task: { nativeWebRunRecordId: failed }, latest: null });
  const { offers } = inspect({ runRecordId: failed });
  expect(offers).toMatchObject([{ ability: 'search', starts: { task: 'initial-evaluation', categoryId: null } }]);
  const pressed = press({ runRecordId: failed }, 'search', offers[0]!.digest);
  if (pressed.outcome !== 'launch') throw new Error(pressed.outcome);
  book.reply = () => null;
  const again = await book.evaluate(pressed.launch.input as Parameters<NativeWebBook['evaluate']>[0]);
  expect(JSON.parse(book.plan(again)).webAccess).toMatchObject({ search: { source: 'configured-backend' }, switched: { runRecordId: failed } });
  expect(initial()).toMatchObject({ task: { nativeWebRunRecordId: again }, latest: { nativeWebRunRecordId: again } });
  // A later Run that fails takes the Task's place and leaves the earlier result with its own Run.
  book.reply = (_wire, _nth, kind) => kind === 'unit' ? { native: 'failed', text: '' } : null;
  const third = await book.evaluate();
  expect(initial()).toMatchObject({ task: { nativeWebRunRecordId: third }, latest: { nativeWebRunRecordId: again } });
});

/** Each Run brings its result although its own search failed twice. */
async function resultsWithFailedSearch(): Promise<void> {
  book = await NativeWebBook.open('anthropic-claude', { saved: true });
  book.reply = (wire, _nth, kind) => kind === 'unit' ? { ...ordinaryAnswer(wire).ordinary, native: wire.native.length === 0 ? 'none' : 'failed' } : null;
}
/** A replaced result still tells what its web tools did, and nothing starts again from there. */
function expectReplaced(runRecordId: string): void {
  const { offers, report } = inspect({ runRecordId });
  expect(offers).toEqual([]);
  expect(report!.nativeWeb.search.state).toBe('failed');
  expect(press({ runRecordId }, 'search', '0'.repeat(64))).toEqual({ outcome: 'stale' });
}

it('keeps the evaluation a version began from with its own Run after a later one', async () => {
  await resultsWithFailedSearch();
  const first = await book.evaluate();
  const { offers: [seen] } = inspect({ runRecordId: first });
  expect(seen).toMatchObject({ ability: 'search' });
  const { recordId } = finalizeAsJ11(book.store, book.bookId);
  const second = await book.evaluate();
  expect(book.store.inspectEvaluation(book.bookId, recordId)).toMatchObject({ record: { initial: { nativeWebRunRecordId: first } }, initial: { latest: { nativeWebRunRecordId: second } } });
  expectReplaced(first);
  expect(press({ runRecordId: first }, 'search', seen!.digest)).toEqual({ outcome: 'stale' });
  expect(inspect({ runRecordId: second }).offers).toMatchObject([{ ability: 'search' }]);

  // 审稿意见 never uses the web, so neither its Task nor its draft names an account.
  await book.report('author');
  const { task, templates: [author] } = book.store.inspectEvaluation(book.bookId, recordId).readersReport;
  const { draft } = book.store.createReadersReportDraft(book.bookId, author!.drafted!.revisionId).readersReport.templates[0]!;
  for (const shown of [task!, author!.drafted!, draft!]) expect(shown).not.toHaveProperty('nativeWebRunRecordId');
});

it('names for each writing type the Run of its own result, whatever type was written last', async () => {
  await resultsWithFailedSearch();
  const article = await book.write('promotion-article'), points = await book.write('marketing-points');
  const { task, types } = book.store.inspectWritingTask(book.bookId);
  expect(task).toMatchObject({ typeId: 'marketing-points', nativeWebRunRecordId: points });
  expect(types.filter((type) => type.drafted !== null).map((type) => [type.typeId, type.drafted!.nativeWebRunRecordId]).sort()).toEqual([['marketing-points', points], ['promotion-article', article]]);
  expectReplaced(article);
  expect(inspect({ runRecordId: points }).offers).toMatchObject([{ ability: 'search', starts: { task: 'writing' } }]);
});

it('keeps the Run of an opened writing draft on its document after a different Task', async () => {
  await resultsWithFailedSearch();
  const { store, bookId } = book, article = await book.write('promotion-article');
  const drafted = store.inspectWritingTask(bookId).types.find((type) => type.typeId === 'promotion-article')!.drafted!;
  const { document } = store.createWritingDraft(bookId, drafted.revisionId);
  expect(document.nativeWebRunRecordId).toBe(article);
  const manual = (await store.createProductionDocument({ bookId, typeId: 'promotion-article', sourceVersionId: null })).document!;
  const points = await book.write('marketing-points');
  expect(store.inspectWritingTask(bookId).task).toMatchObject({ nativeWebRunRecordId: points });

  const listed = (of: string) => new Map(store.inspectProductionDocuments(of).types.flatMap((type) => type.documents).map((entry) => [entry.documentId, entry]));
  expect(listed(bookId).get(document.documentId)!.nativeWebRunRecordId).toBe(article);
  expect(listed(bookId).get(manual.documentId)).not.toHaveProperty('nativeWebRunRecordId');
  expectReplaced(article);
  // Another Book lists no such document and may not read this one's Run.
  const other = await importSample1Book(store, book.roots.codeRoot, '另一本书');
  await store.createProductionDocument({ bookId: other.bookId, typeId: 'promotion-article', sourceVersionId: null });
  expect([...listed(other.bookId).values()].map((entry) => 'nativeWebRunRecordId' in entry)).toEqual([false]);
  expect(() => inspectNativeWebSwitch(host(), { bookId: other.bookId, runRecordId: article })).toThrow('它不属于这本书');
});

it('offers nothing for a search that worked, found nothing or was never used', async () => {
  book = await NativeWebBook.open('anthropic-claude', { saved: true });
  for (const native of ['found', 'empty', 'none'] as const) {
    book.reply = (wire, _nth, kind) => kind === 'claim' ? { native, page: PAGE, text: claimText(wire, native === 'found' ? [PAGE] : []) } : null;
    const run = await book.check();
    const { offers, report } = inspect(run);
    expect(offers).toEqual([]);
    expect(report!.nativeWeb.unverified).toEqual([]);
  }
});

it('pages the sealed steps in their order, without third-party HTML and without an unsafe address', () => {
  const page = { url: 'https://museum.example.org/a', title: '页', kind: 'page' as const }, unsafe = { ...page, url: 'http://127.0.0.1/x' };
  const step = { step: 'with-task' as const, states: { search: 'worked' as const }, failures: [{ ability: 'read' as const, code: 'x', address: 'file:///c:/x' }], sources: [unsafe, page],
    citations: [{ source: unsafe, answer: null }], searchSuggestions: { state: 'provided' as const, html: '<div>合成建议</div>' }, charges: { searches: 1, reads: 0, basis: 'provider-reported' as const },
    continuations: 0, unitOrdinal: 1, claimId: null, attemptIndex: 1 };
  const steps = Array.from({ length: 5 }, (_, index) => ({ ...step, attemptIndex: index, failures: [...step.failures, { ability: 'read' as const, code: 'y'.repeat(100_000), address: null }] }));
  const nativeWeb = { route: 'r', model: 'm', search: { source: 'model-native', state: 'worked' }, read: { source: 'model-native', state: 'failed' }, charges: step.charges, continuations: 0, unverified: [], steps } satisfies RunReportNativeWebProjection;
  const seen: number[] = [];
  for (let from: number | null = 0; from !== null;) {
    const shown = reviewReport('run', { digest: 'd', nativeWeb }, from);
    expect(Buffer.byteLength(JSON.stringify(shown))).toBeLessThan(300_000);
    expect(shown.firstStep).toBe(seen.length);
    seen.push(...shown.nativeWeb.steps.map((entry) => entry.attemptIndex));
    expect(JSON.stringify(shown)).not.toMatch(/合成建议|127\.0\.0\.1|file:/u);
    expect(shown.nativeWeb.steps[0]!.sources.map((source) => source.url)).toEqual([null, page.url]);
    from = shown.nextStep;
  }
  expect(seen).toEqual([0, 1, 2, 3, 4]);
});
