import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { runReportDigest, type RunReportRecord } from '../../src/service/analysis/run-report.js';
import { BaselineAnalysisExecutionOwner, ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { parseFactualReviewUnitMessageHeader } from '../../src/service/analysis/factual-review-contract.js';
import { INITIAL_EVALUATION_UNIT_RESULT_SCHEMA, parseInitialEvaluationUnitMessageHeader } from '../../src/service/evaluation/initial-evaluation-contract.js';
import { ORDINARY_PRODUCTION_ALLOWED_BINDINGS, resolveSourceCheckoutLaunchPolicySync } from '../../src/service/launch-policy.js';
import { SEARCH_BACKENDS } from '../../src/service/provider/search-backends.js';
import { parseReviewCategoryUnitMessageHeader } from '../../src/service/review/review-category-contract.js';
import { ReviewRunDriver } from '../../src/service/review/review-run-driver.js';
import { inspectNativeWebSwitch } from '../../src/service/native-web-switch.js';
import { inspectSearchSuggestions } from '../../src/service/search-suggestions.js';
import { EditorialStore } from '../../src/service/store.js';
import { armPerTicketHostAdmission } from '../../src/shared/network-denial.js';
import type { LaunchPolicyProjection, RunReportProjection } from '../../src/shared/protocol.js';
import { researchStatusLine } from '../../src/shared/research-status.js';
import { answerWire, readWire, WIRE_USAGE, type NativeOutcome, type NativeRoute, type WireAnswer, type WireRequest } from '../support/native-web-run.js';
import { importSample1Book, pinEditorialWorkspaceProfileRevision2, requireExactSample1 } from '../support/sample1-baseline.js';
import { sample1Seed } from '../support/sample1-seed.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';
import { legacyFixtureService } from '../support/upgrade-sample1.js';

// #1771 W2b2: the model's own web tools through the real store, v39 policy, frozen plan, harness, gate, admission ledger and
// evidence. The transport is captured, the credential a placeholder, the page synthetic, the Book the admitted sample1.
armPerTicketHostAdmission();

const PAGE = 'https://museum.example.org/zun';
const HELD = '它现藏湖北省博物馆';
const seeded = sample1Seed({ title: 'sample1 模型自带联网' });
interface Sent { readonly kind: 'extraction' | 'claim' | 'unit' | 'summary' | 'other'; readonly wire: WireRequest }

let roots: ServiceTestRoots, store: EditorialStore, owner: BaselineAnalysisExecutionOwner, governor: ModelRequestGovernor, policy: LaunchPolicyProjection;
let bookId: string, route: NativeRoute;
let sent: Sent[], pages: string[], searchServices: string[];
let outcome: NativeOutcome;
let suggestions: string | undefined;
let claimTurn: ((wire: WireRequest, ordinal: number) => WireAnswer | null) | null;

beforeEach(() => { governor = new ModelRequestGovernor(); sent = []; pages = []; searchServices = []; outcome = 'found'; suggestions = undefined; claimTurn = null; owner = undefined!; store = undefined!; });
afterEach(async () => { await owner?.dispose(); store?.close(); governor.close(); await governor.whenIdle(); await roots?.dispose(); });

/** One exact quotation from the unit's own blocks, cut while the case runs. */
function quoteOf(unit: string): { quote: string; blockOrdinal: number } {
  const lines = unit.split('\n').filter((line) => /^\[blk_/u.test(line)), own = unit.slice(unit.indexOf('以下为本单元需要核查的内容块'));
  for (const [index, line] of lines.entries()) {
    const text = /^\[blk_[0-9a-f]{24}\] \([a-z]+(?: h\d)?\) (.{12,})$/u.exec(line)?.[1];
    if (text !== undefined && own.includes(line)) return { quote: text.slice(0, 8), blockOrdinal: index + 1 };
  }
  throw new Error('no synthetic quotation');
}

/** The claim a verification request names, whatever the native steps added after the frozen words. */
const claimOf = (user: string): string | null => /^\{"[^\n]*?"claimId":"([^"]+)"/u.exec(user)?.[1] ?? null;

function answerOf(wire: WireRequest): WireAnswer {
  const header = parseFactualReviewUnitMessageHeader(wire.user);
  if (header !== null) {
    sent.push({ kind: 'extraction', wire });
    return { text: JSON.stringify({ schema: 'ai7.factual-claim-extraction/1', unitOrdinal: header.ordinal, assertions: header.ordinal !== 1 ? [] : [{ ...quoteOf(wire.user),
      assertionClass: 'real-world-fact', category: '机构', severity: 'A', question: '该器物现藏何处？', basis: '合成依据。' }] }) };
  }
  const claimId = claimOf(wire.user);
  if (claimId !== null) {
    const ordinal = sent.filter((entry) => entry.kind === 'claim').length;
    sent.push({ kind: 'claim', wire });
    const own = claimTurn?.(wire, ordinal) ?? null;
    if (own !== null) return own;
    const searched = wire.native.some((name) => /search/u.test(name));
    return { ...(searched ? { native: outcome, page: PAGE, ...(suggestions === undefined ? {} : { suggestions }) } : {}), text: JSON.stringify({ schema: 'ai7.factual-claim-verification-result/1', claimId,
      evidenceRelations: outcome === 'found' ? [{ sourceRef: PAGE, relation: '支持', excerptRef: HELD, lineage: 'original' }] : [], corrections: [] }) };
  }
  const evaluated = parseInitialEvaluationUnitMessageHeader(wire.user);
  if (evaluated !== null) {
    sent.push({ kind: 'unit', wire });
    return { text: JSON.stringify({ schema: INITIAL_EVALUATION_UNIT_RESULT_SCHEMA, unitOrdinal: evaluated.ordinal, observations: [] }) };
  }
  const unit = parseReviewCategoryUnitMessageHeader(wire.user);
  if (unit !== null) {
    sent.push({ kind: 'unit', wire });
    return claimTurn?.(wire, unit.ordinal) ?? { text: JSON.stringify({ schema: 'ai7.editorial-review.unit-result/2', unitOrdinal: unit.ordinal, findings: [] }) };
  }
  sent.push({ kind: wire.user.includes('ai7.review.run-synthesis-input/1') ? 'summary' : 'other', wire });
  return { text: JSON.stringify({ schema: 'ai7.analysis.run-report-reflection-result/1', items: [{ suggestion: '复查核查结果。', basis: '合成回归账目。' }] }) };
}

const nativeFetch: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  if (url.href === PAGE) { pages.push(url.href); return new Response(`<html><head><meta charset="utf-8"></head><body><p>${HELD}。</p></body></html>`, { headers: { 'content-type': 'text/html; charset=utf-8' } }); }
  if (url.pathname.startsWith('/anthropic/') && route === 'deepseek-open-platform') {
    searchServices.push('search-deepseek');
    return Response.json({ content: [{ type: 'web_search_tool_result', tool_use_id: 's1', content: [{ type: 'web_search_result', url: PAGE, title: '馆藏' }] }], usage: { input_tokens: 5, output_tokens: 1 } });
  }
  const service = SEARCH_BACKENDS.find((entry) => entry.host === url.hostname && entry.id === 'search-tinyfish');
  if (service !== undefined) { searchServices.push(service.id); return Response.json({ results: [{ title: '馆藏', url: PAGE, snippet: '馆藏页。' }] }); }
  return answerWire(route, String(allowed().model), answerOf(readWire(route, JSON.parse(String(init!.body)) as Record<string, unknown>)));
};
const allowed = () => ORDINARY_PRODUCTION_ALLOWED_BINDINGS.find((entry) => entry.route === route)!;

async function open(chosen: NativeRoute, settings: { saved?: boolean; forced?: boolean } = {}): Promise<void> {
  route = chosen;
  roots = await createSeededServiceTestRoots('ai7-native-web-');
  const seed = await seeded();
  seed.place(roots.dataRoot);
  bookId = seed.book.bookId;
  store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  const connection = store.saveModelServiceConnection('合成模型连接', null, 'ready', route);
  store.selectModelServiceRoute(route);
  if (settings.saved === true) {
    store.saveSearchBackendCredential('search-tinyfish', store.getSearchBackendConnections().find((entry) => entry.backendId === 'search-tinyfish')!.credentialReference, 'ready');
    store.selectSearchBackend('search-tinyfish', undefined, settings.forced === true);
  }
  start(connection.credentialReference);
}

/** The launch the service makes for the open store, and the owner that sends for it. */
function start(credentialReference: string, earlier?: LaunchPolicyProjection): void {
  const binding = { ...allowed(), credentialReference };
  policy = earlier ?? resolveSourceCheckoutLaunchPolicySync(roots.codeRoot, 'ordinary-production', binding);
  const launch = { operationalScope: 'ordinary-production' as const, policy, live: { ...binding, scope: 'ordinary-production' as const, runBudgetCeiling: 'unset' as const } };
  store.baselineAnalysisLedger.bindLaunch(launch);
  store.factualReviewLedger.bindLaunch(launch);
  store.initialEvaluationLedger.bindLaunch(launch);
  owner = new BaselineAnalysisExecutionOwner({ requestGovernor: governor, ledger: store.factualReviewLedger, launchPolicy: policy, fixture: null,
    secretResolver: { resolve: async () => 'placeholder-not-a-credential' }, production: { scope: 'ordinary-production', nativeFetch }, currentLaunchPolicy: () => policy,
    productionPolicyFor: (frozen) => resolveSourceCheckoutLaunchPolicySync(roots.codeRoot, 'ordinary-production', frozen),
    researchEvidence: (evidence) => { store.recordResearchEvidence(evidence); }, factualRunStart: (start) => { store.recordFactualRunAssurance({ ...start, offline: false }); } });
}

/** One review of the whole Book through the ordinary launch, as the editor's press starts it. */
async function check(categoryId = 'factual-review'): Promise<{ report: RunReportProjection; runRecordId: string; results: ReadonlyArray<{ resultId: string; version: number; states: { factualVerification: string } }> }> {
  const reviewRunId = store.launchReviewRun({ bookId, clientCommandId: randomUUID(), categoryIds: [categoryId], scope: { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null },
    ...(categoryId === 'factual-review' ? { evidenceAssuranceLevel: 'standard' as const } : {}) }, policy).projection.run!.reviewRunId;
  const driver = new ReviewRunDriver(store.reviewRunDriveSteps, owner);
  try { await driver.driveLaunch(reviewRunId); } finally { await driver.dispose(); }
  const runRecordId = runOf();
  const report = store.executionLedgerForRun(runRecordId).inspect(bookId).taskOutcome!.report!;
  const { results } = store.inspectFactualVerification({ bookId, reviewRunId, after: null, chapterBlockId: null, outcome: null, severity: null, sourceCondition: null, actionNeed: null });
  return { report, runRecordId, results };
}
const of = (kind: Sent['kind']): WireRequest[] => sent.filter((entry) => entry.kind === kind).map((entry) => entry.wire);
function read<Value>(sql: string, ...values: string[]): Value {
  const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
  try { return Object.values(db.prepare(sql).get(...values)!)[0] as Value; } finally { db.close(); }
}
const runOf = (): string => read('SELECT run_record_id FROM analysis_run_records ORDER BY rowid LIMIT 1');
/** The model requests the Run's own ledger admitted, each before it was sent. */
const admitted = (runRecordId: string): number =>
  read("SELECT count(*) FROM analysis_run_states WHERE run_record_id = ? AND json_extract(canonical_json, '$.requestAdmission.data.event.kind') = 'admit'", runRecordId);
function expectEachRequestCountedOnce(report: RunReportProjection, runRecordId: string): void {
  // The review's closing summary is a Run of its own.
  const requests = sent.length - of('summary').length;
  expect(admitted(runRecordId)).toBe(requests);
  const stages = Object.entries(report.usagePerStage).filter(([stage]) => stage !== 'platform-tools').map(([, usage]) => usage as { inputTokens: number; outputTokens: number });
  expect(stages.reduce((sum, usage) => sum + usage.inputTokens, 0)).toBe(requests * WIRE_USAGE.input);
  expect(stages.reduce((sum, usage) => sum + usage.outputTokens, 0)).toBe(requests * WIRE_USAGE.output);
}

it.each([
  ['openai-platform', { native: ['web_search'], functions: ['webfetch'] }],
  ['anthropic-claude', { native: ['web_search', 'web_fetch'], functions: [] }],
  ['google-gemini', { native: ['google_search', 'url_context'], functions: [] }],
  ['deepseek-open-platform', { native: ['deepseek_web_search'], functions: [] }],
] as const)('checks a fact with the search of %s alone and keeps the original page itself', async (chosen, offered) => {
  await open(chosen);
  const { report, runRecordId, results } = await check();
  expect(results.map((result) => result.states.factualVerification)).toEqual(['证据支持']);
  // Only the verification of a claim may use the web; the extraction and the closing turns name no tool at all.
  for (const wire of [...of('extraction'), ...of('summary')]) expect(wire).toMatchObject({ native: [], functions: [] });
  expect(of('claim')).toHaveLength(1);
  expect(of('claim')[0]).toMatchObject(offered);
  // The provider's citation is not the original: this computer opened the cited page, once, and no saved service took part.
  expect(pages).toEqual([PAGE]);
  expect(searchServices).toEqual([]);
  expect(report.nativeWeb).toMatchObject({ route: chosen, model: allowed().model, search: { source: 'model-native', state: 'worked' }, continuations: 0 });
  expect(report.nativeWeb!.steps.flatMap((step) => step.sources.map((source) => source.url))).toContain(PAGE);
  expectEachRequestCountedOnce(report, runRecordId);
});

it('reports separate charges and the search suggestions Google requires', async () => {
  await open('google-gemini');
  const { report } = await check();
  expect(report.nativeWeb!.steps[0]!.searchSuggestions).toEqual({ state: 'provided' });
  expect(report.nativeWeb!.charges).toEqual({ searches: null, reads: null, basis: 'not-reported' });
});

// Issue #1771 W6: third-party HTML stays in the sealed record. Every reading of the Run that goes to a window has its state alone
// and the record's own digest, and only the read the main process makes answers the markup.
it('keeps Google\'s Search Suggestions in the sealed report and out of every reading a window gets', async () => {
  const SENTINEL = 'ONLY-IN-THE-SEALED-RECORD', html = `<div><a href="https://www.example.com/search?q=1">${SENTINEL}</a></div>`;
  await open('google-gemini');
  suggestions = html;
  const { report, runRecordId } = await check();
  const kept = JSON.parse(read<string>('SELECT canonical_json FROM analysis_task_outcomes WHERE run_record_id = ?', runRecordId)) as { report: RunReportRecord; reportDigest: string };
  const at = kept.report.nativeWeb!.steps.findIndex((step) => step.searchSuggestions?.state === 'provided');
  expect(kept.report.nativeWeb!.steps[at]!.searchSuggestions).toEqual({ state: 'provided', html });
  expect(runReportDigest(kept.report)).toBe(kept.reportDigest);

  const reviewRunId = read<string>('SELECT review_run_id FROM review_runs');
  const host = store.nativeWebSwitchHost(policy);
  const usage = store.inspectUsage({ range: 'all', groupBy: 'book', runRecordId });
  const readings = [store.executionLedgerForRun(runRecordId).inspect(bookId), store.inspectReviewWorkspace(bookId, reviewRunId), inspectNativeWebSwitch(host, { bookId, runRecordId }), usage,
    store.inspectFactualVerification({ bookId, reviewRunId, after: null, chapterBlockId: null, outcome: null, severity: null, sourceCondition: null, actionNeed: null })];
  for (const reading of readings) expect(JSON.stringify(reading)).not.toContain(SENTINEL);
  for (const shown of [report, usage.detail!.report!]) {
    expect(shown.reportDigest).toBe(kept.reportDigest);
    expect(shown.nativeWeb!.steps).toHaveLength(kept.report.nativeWeb!.steps.length);
    expect(shown.nativeWeb!.steps[at]!.searchSuggestions).toEqual({ state: 'provided' });
  }

  const identity = { bookId, runRecordId, reportDigest: usage.detail!.report!.reportDigest, step: at };
  expect(inspectSearchSuggestions(host, identity)).toEqual({ html });
  // The digest of what a window reads is not the record's: the missing HTML alone makes the difference.
  const { reportDigest: _recorded, ...reading } = usage.detail!.report!;
  const restored = { ...reading, nativeWeb: kept.report.nativeWeb } as RunReportRecord;
  const ofReading = runReportDigest(reading as unknown as RunReportRecord);
  expect([runReportDigest(restored) === kept.reportDigest, ofReading === kept.reportDigest]).toEqual([true, false]);
  expect(() => inspectSearchSuggestions(host, { ...identity, reportDigest: ofReading })).toThrow('运行报告已经更新');
});

it.each([['empty', 'no-results', '没有找到结果'], ['failed', 'failed', '没有成功'], ['none', 'not-called', '未执行检索']] as const)(
  'tells a search that came back %s apart and never turns to the saved service', async (native, state, words) => {
    await open('anthropic-claude', { saved: true });
    outcome = native;
    const { report, results } = await check();
    expect(report.nativeWeb!.search).toEqual({ source: 'model-native', state });
    expect(report.nativeWeb!.steps[0]!.failures).toEqual(native === 'failed' ? [{ ability: 'search', code: 'unavailable', address: null }] : []);
    expect(researchStatusLine(report)).toContain(words);
    expect(results.map((result) => result.states.factualVerification)).not.toContain('证据支持');
    // The claim's own second round asks the same native search again; nothing else is tried.
    expect(of('claim').map((wire) => wire.native.length)).toEqual([2, 2]);
    expect(searchServices).toEqual([]);
  });

it('continues a paused Claude turn with a fresh admission each time and charges nothing twice', async () => {
  await open('anthropic-claude');
  claimTurn = (_wire, ordinal) => ordinal < 2 ? { paused: true } : null;
  const { report, runRecordId, results } = await check();
  expect(of('claim').map((wire) => wire.continues)).toEqual([false, true, true]);
  expect(of('claim').every((wire) => wire.native.length === 2)).toBe(true);
  expect(results.map((result) => result.states.factualVerification)).toEqual(['证据支持']);
  expect(report.nativeWeb).toMatchObject({ continuations: 2, search: { state: 'worked' }, charges: { searches: 3, basis: 'provider-reported' } });
  expectEachRequestCountedOnce(report, runRecordId);
});

it('stops at the rule\'s number of continuations and says the search was not finished', async () => {
  await open('anthropic-claude');
  claimTurn = () => ({ paused: true });
  const { report, runRecordId } = await check();
  expect(of('claim')).toHaveLength(5);
  expect(report.nativeWeb!.search.state).toBe('unfinished');
  expect(researchStatusLine(report)).toContain('联网核查未完成');
  expectEachRequestCountedOnce(report, runRecordId);
});

it('sends no continuation once the editor has stopped the Run', async () => {
  await open('anthropic-claude');
  claimTurn = () => { owner.cancelRun(store.factualReviewLedger.inspect(bookId).run!.runRecordId, store.factualReviewLedger); return { paused: true }; };
  await check().catch(() => undefined);
  expect(of('claim')).toHaveLength(1);
});

it('uses the saved service by itself when the model has no search, and leaves every native tool out', async () => {
  await open('opencode-go', { saved: true });
  claimTurn = (wire) => wire.functionResults === 0 ? { call: { id: 'c1', name: 'websearch', arguments: { query: 'public museum collection fact' } } }
    : wire.functionResults === 1 ? { call: { id: 'c2', name: 'webfetch', arguments: { url: PAGE } } } : null;
  const { report, runRecordId } = await check();
  expect(of('claim').map(({ native, functions }) => ({ native, functions: [...functions].sort() }))).toEqual(Array(3).fill({ native: [], functions: ['webfetch', 'websearch'] }));
  expect(searchServices).toEqual(['search-tinyfish']);
  expect(report.nativeWeb).toBeUndefined();
  expectEachRequestCountedOnce(report, runRecordId);
});

it('keeps a forced service for search while the model still reads pages itself', async () => {
  await open('anthropic-claude', { saved: true, forced: true });
  claimTurn = (wire) => wire.functionResults === 0 ? { call: { id: 'c1', name: 'websearch', arguments: { query: 'public museum collection fact' } } } : null;
  const { report } = await check();
  expect(of('claim').map(({ native, functions }) => ({ native, functions }))).toEqual(Array(2).fill({ native: ['web_fetch'], functions: ['websearch'] }));
  expect(searchServices).toEqual(['search-tinyfish']);
  expect(report.nativeWeb).toMatchObject({ search: { source: 'configured-backend', state: null }, read: { source: 'model-native' } });
});

it('checks one requested claim again in the background with the model\'s own search and no saved service', async () => {
  await open('openai-platform');
  const [result] = (await check()).results;
  store.recordVerificationReviewDecision({ bookId, resultId: result!.resultId, resultVersion: result!.version, disposition: 'request-evidence', ownWords: null, reason: null });
  const runtime = { routeExecutable: true, placeFree: true, capacity: 2, editorWorkBusy: false, now: Date.now() + 60_000, quietMs: 30_000 };
  const { offer } = store.inspectBackgroundAnalysisEnrollment(bookId, runtime, 'factual-recheck');
  expect(offer.canEnroll, offer.reason ?? '').toBe(true);
  store.enrollBackgroundAnalysis(bookId, offer.disclosureDigest!, 'backfill', { kind: 'book', seriesId: null }, 20_000, runtime, 'factual-recheck');
  expect(store.nextFactualRecheck()).toMatchObject({ webAccess: { search: { source: 'model-native' } }, search: { backendId: 'openai-platform', selectionSource: 'model-channel' } });
  sent = []; pages = [];
  owner.setBackgroundIdle(true); owner.startFactualRecheck(store); await owner.whenIdle();
  expect(of('claim').map(({ native, functions }) => ({ native, functions }))).toEqual([{ native: ['web_search'], functions: ['webfetch'] }]);
  expect({ pages, searchServices }).toEqual({ pages: [PAGE], searchServices: [] });
  expect(store.inspectEvidenceWorkspace({ bookId, resultId: result!.resultId, sourcesAfter: null }).history).toHaveLength(2);
});

it('gives DeepSeek its search and its page reading in requests of their own, and repeats neither for an answer retry', async () => {
  await open('deepseek-open-platform');
  let invalid = 0;
  claimTurn = (wire, ordinal) => wire.native.length > 0 ? { native: ordinal === 1 ? 'found' : 'none', page: PAGE, text: '合成查找结果。' }
    : ordinal === 1 && invalid++ === 0 ? { text: '{invalid' } : null;
  const { report, runRecordId } = await check('academic-integrity');
  const first = of('unit').filter((wire) => parseReviewCategoryUnitMessageHeader(wire.user)!.ordinal === 1);
  expect(first.map((wire) => wire.native)).toEqual([['deepseek_web_search'], ['deepseek_read_url'], [], []]);
  // A native tool travels beside no function; the task's own request keeps its manuscript tools and neither web function.
  for (const wire of of('unit')) expect(wire.native.length === 0).toBe(wire.functions.length > 0);
  for (const name of ['websearch', 'webfetch']) expect(of('unit').flatMap((wire) => wire.functions)).not.toContain(name);
  // The page the search named is what the reading step opens, and both results reach the answer and its one retry.
  expect(first[1]!.user.split('\n').at(-1)).toBe(PAGE);
  expect(first[2]!.user).toContain('合成查找结果。');
  expect(first[3]!.user).toBe(first[2]!.user);
  // A unit whose search named no page has nothing to read.
  expect(of('unit').filter((wire) => wire.native.includes('deepseek_read_url'))).toHaveLength(1);
  expect(report.nativeWeb).toMatchObject({ search: { source: 'model-native', state: 'worked' }, continuations: 0 });
  expectEachRequestCountedOnce(report, runRecordId);
  expect(searchServices).toEqual([]);
});

it('joins a review unit\'s manuscript tools with the native tools the model combines', async () => {
  await open('anthropic-claude');
  const { report, runRecordId } = await check('academic-integrity');
  expect(new Set(of('unit').map((wire) => wire.native.join()))).toEqual(new Set(['web_search,web_fetch']));
  expect(of('unit')[0]!.functions).toContain('read_blocks');
  expect(of('unit')[0]!.functions).not.toContain('websearch');
  expect(of('unit')[0]!.functions).not.toContain('webfetch');
  expect(report.nativeWeb!.search.state).toBe('not-called');
  expectEachRequestCountedOnce(report, runRecordId);
});

it('carries no web tool of either kind in a review that may not use the web', async () => {
  await open('anthropic-claude', { saved: true });
  const { report, runRecordId } = await check('typos-and-usage');
  expect(of('unit').length).toBeGreaterThan(0);
  expect(JSON.stringify(of('unit').map(({ native, functions }) => [...native, ...functions]))).not.toMatch(/web/u);
  expect(report.nativeWeb).toBeUndefined();
  expectEachRequestCountedOnce(report, runRecordId);
});

it.each([['anthropic-claude', ['web_search', 'web_fetch'], 'not-called'], ['deepseek-open-platform', [], 'unavailable']] as const)(
  'evaluates a Book on %s with no request beyond the units, because its contract takes nothing from outside', async (chosen, native, state) => {
    await open(chosen);
    const launched = store.launchInitialEvaluation({ bookId, seriesId: null, materialIds: [], clientCommandId: randomUUID() }, policy);
    const ledger = store.executionLedgerForRun(launched.runRecordId);
    owner.admitAndDispatch(launched.runRecordId, ledger);
    await owner.whenIdle();
    const { report } = ledger.inspect(bookId).taskOutcome!;
    expect(new Set(of('unit').map((wire) => wire.native.join()))).toEqual(new Set([native.join()]));
    expect(of('unit')).toHaveLength(new Set(of('unit').map((wire) => parseInitialEvaluationUnitMessageHeader(wire.user)!.ordinal)).size);
    for (const name of ['websearch', 'webfetch']) expect(of('unit').flatMap((wire) => wire.functions)).not.toContain(name);
    expect(report!.nativeWeb!.search).toEqual({ source: 'model-native', state });
    expectEachRequestCountedOnce(report!, launched.runRecordId);
  });

it('runs a plan authorized under v38 exactly as it was frozen, with the search service it named and no native tool', async () => {
  // The shared seed already has today's schema. Create its equivalent with v38, which must open this root first.
  route = 'deepseek-open-platform';
  roots = await createSeededServiceTestRoots('ai7-native-web-');
  await requireExactSample1(roots.codeRoot);
  const earlier = await legacyFixtureService(roots.dataRoot, roots.codeRoot, '7bea0e75d2c5de10484f0b0c0f981c051628b662');
  store = await earlier.EditorialStore.open(roots.dataRoot, earlier.checkout) as unknown as EditorialStore;
  ({ bookId } = await importSample1Book(store, roots.codeRoot, 'sample1 模型自带联网'));
  await pinEditorialWorkspaceProfileRevision2(store, bookId);
  const { credentialReference } = store.saveModelServiceConnection('合成模型连接', null, 'ready', route);
  store.selectModelServiceRoute(route);
  start(credentialReference, await earlier.resolveSourceCheckoutLaunchPolicy(earlier.checkout, 'ordinary-production', { ...allowed(), credentialReference }));
  let work = store.createReviewRunPreparationWork(bookId, ['factual-review'], { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null }, policy);
  while (!work.done) work = store.advanceReviewRunPreparationWork(work.workId!);
  const { reviewRunId, categories } = work.projection!.run!;
  store.authorizeReviewRun(bookId, reviewRunId, categories.map((category) => ({ categoryId: category.categoryId, planEnvelopeDigest: category.planEnvelopeDigest! })));
  const steps = store.reviewRunDriveSteps;
  steps.begin(reviewRunId); steps.step(reviewRunId, 'factual-review');
  const { runRecordId } = steps.start(reviewRunId, 'factual-review')!;
  const provider = "SELECT canonical_json FROM analysis_plan_records WHERE component = 'provider-resolution-plan' ORDER BY rowid LIMIT 1";
  const frozen = read<string>(provider);
  expect(JSON.parse(frozen)).toMatchObject({ remoteBinding: { providerProcessing: { version: 'v38' } }, webToolsBackend: { backendId: 'search-deepseek', selectionSource: 'model-channel' } });
  expect(frozen).not.toContain('webAccess');
  await owner.dispose(); store.markCleanShutdown(); store.close();
  store = undefined!; owner = undefined!;
  store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  start(credentialReference);
  claimTurn = (wire) => wire.functionResults === 0 ? { call: { id: 'c1', name: 'websearch', arguments: { query: 'public museum collection fact' } } } : null;
  const ledger = store.executionLedgerForRun(runRecordId);
  owner.admitAndDispatch(runRecordId, ledger);
  await owner.whenIdle();
  const report = ledger.inspect(bookId).taskOutcome!.report!;
  expect(of('claim').length).toBeGreaterThan(1);
  for (const wire of of('claim')) expect({ native: wire.native, functions: [...wire.functions].sort() }).toEqual({ native: [], functions: ['webfetch', 'websearch'] });
  expect(searchServices).toContain('search-deepseek');
  expect(report).toMatchObject({ webToolsBackend: { backendId: 'search-deepseek' } });
  expect(report.nativeWeb).toBeUndefined();
  expect(admitted(runRecordId)).toBe(sent.length - of('summary').length);
  expect(read(provider)).toBe(frozen);
}, 120_000);
