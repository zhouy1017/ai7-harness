import { denseReportReads } from '../support/dense-report-reads.js';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { ALWAYS_ONLINE } from '../../src/service/connectivity.js';
import { resolveSourceCheckoutLaunchPolicySync } from '../../src/service/launch-policy.js';
import { parseReviewCategoryUnitMessageHeader } from '../../src/service/review/review-category-contract.js';
import { ReviewRunDriver } from '../../src/service/review/review-run-driver.js';
import { decodeRequest } from '../../src/service/request-frames.js';
import { EditorialStore } from '../../src/service/store.js';
import { ownBlockIdsOf } from '../../src/service/provider/local-deterministic-adapter.js';
import { BASELINE_ANALYSIS_TASK_GOAL } from '../../src/shared/protocol.js';
import type { LocalCheckOptions } from '../../src/shared/protocol/procedures.js';
import { WRITING_REQUEST } from '../support/writing-task.js';
import { capturedOrdinaryExecution } from '../support/captured-ordinary-transport.js';
import { comprehensiveOffer, previewed } from '../support/comprehensive-review.js';
import { seedModelEfforts } from '../support/model-effort-catalogue.js';
import { answered, CHAPTERS, importReadThroughBook, readThroughAnswer } from '../support/read-through-book.js';
import { reimportVersion } from '../support/reimport-version.js';
import { LedgerSession } from '../support/review-ledger.js';
import { sample1Seed } from '../support/sample1-seed.js';
import { writeSyntheticDocx } from '../support/synthetic-docx.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';

// 全面审阅 starts only as its editor last read it (#1872): the recipients of the plan on screen, and the manuscript a 确认没有章名 was
// given for. Real store, offer, preview, launch and driver over authored books; the transport is in process.
const LOCAL: LocalCheckOptions = { punctuation: 'chinese-prose', numerals: 'off', publication: 'unknown', numeralRules: [], numeralsConfirmed: false,
  excludedRanges: [], doubledEllipsisBlockIds: [], tables: { characters: true, variantWords: true, houseWordList: null, bookTerms: [] } };
const offlineSeed = sample1Seed({ title: '离线启动' });
const PRO = ['opencode-go', 'kimi-k3'] as const;

let roots: ServiceTestRoots, governor: ModelRequestGovernor, store: EditorialStore, close: () => Promise<void>;
let capture: ReturnType<typeof capturedOrdinaryExecution>, driver: ReviewRunDriver;
async function open(answer = readThroughAnswer): Promise<void> {
  const opened = store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  const held = capture = capturedOrdinaryExecution(store, roots.codeRoot, roots.dataRoot, governor, answer);
  const driving = driver = new ReviewRunDriver(store.reviewRunDriveSteps, capture.owner);
  close = async () => { const stopped = driving.dispose(); await held.owner.dispose(); await stopped; opened.markCleanShutdown(); opened.close(); close = async () => undefined; };
}
/** The service's own opening: the saved connections are read again and none is saved anew, as the captured transport's setup does. */
async function restart(): Promise<void> {
  await close();
  const opened = store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  close = async () => { opened.markCleanShutdown(); opened.close(); close = async () => undefined; };
  const binding = store.getConfiguredModelRoleBinding('foreground-pro')!, policy = resolveSourceCheckoutLaunchPolicySync(roots.codeRoot, 'ordinary-production', binding);
  for (const ledger of [store.baselineAnalysisLedger, store.factualReviewLedger]) ledger.bindLaunch({ operationalScope: 'ordinary-production', policy, live: { ...binding, scope: 'ordinary-production', runBudgetCeiling: 'unset' } } as never);
}
const connect = (route: 'openai-platform') => { const saved = store.saveModelServiceConnection('合成另一连接', null, 'needs-attention', route); store.saveModelServiceConnection(saved.connectionName, saved.credentialReference, 'ready', route); };
const search = (id: 'search-tinyfish' | 'search-brave') => { store.saveSearchBackendCredential(id, store.getSearchBackendConnections().find((entry) => entry.backendId === id)?.credentialReference ?? null, 'ready'); store.selectSearchBackend(id); };
beforeEach(async () => {
  roots = await createSeededServiceTestRoots('ai7-comprehensive-start-'); governor = new ModelRequestGovernor();
  await open();
  store.selectMainRoleModel(...PRO);
  seedModelEfforts(store, PRO[0], { [PRO[1]]: ['low', 'high'] });
  connect('openai-platform'); search('search-tinyfish');
});
afterEach(async () => { await close(); governor.close(); await governor.whenIdle(); await roots.dispose(); });

function file<Value>(work: (db: DatabaseSync) => Value): Value {
  const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
  try { return work(db); } finally { db.close(); }
}
/** Everything a start writes. A refused one leaves each of these as it was, the manuscript's own 稿次 among them. */
const written = () => file((db) => ['review_runs', 'task_launch_snapshots', 'analysis_task_intents', 'analysis_plan_records', 'analysis_run_records', 'review_run_authorizations', 'manuscript_revisions', 'procedure_run_choices', 'review_ledgers']
  .map((table) => Number(db.prepare(`SELECT count(*) n FROM ${table}`).get()!.n)));
const code = (work: () => unknown): string => { try { work(); } catch (error) { return String((error as { code?: string }).code); } return 'started'; };
const plan = async (bookId: string, more: object = {}) => previewed(store, capture.policy, bookId, await comprehensiveOffer(store, bookId, LOCAL), more);
const start = (input: Awaited<ReturnType<typeof plan>>) => store.launchReviewRun(input, capture.policy);

/** The scans find nothing. Omit the deliberately unanchored fourth candidate so each round can close its ledger. */
const wholeAnswer: typeof readThroughAnswer = (request, message, tools) => {
  if (message.includes('ai7.editorial-review.cross-chapter-input/1')) return answered({ schema: 'ai7.editorial-review.cross-chapter-result/1', findings: [] });
  if (request.stage !== 'units') return readThroughAnswer(request, message, tools);
  const header = parseReviewCategoryUnitMessageHeader(message), unitOrdinal = request.unitOrdinal;
  if (header?.categoryId === 'read-through') return unitOrdinal === 4
    ? answered({ schema: 'ai7.read-through.window-result/1', unitOrdinal, ledger: [], candidates: [] }) : readThroughAnswer(request, message, tools);
  return header === null ? answered({ schema: 'ai7.factual-review.unit-result/2', unitOrdinal, assertions: [], corrections: [] })
    : answered({ schema: 'ai7.editorial-review.unit-result/2', unitOrdinal, findings: [] });
};

const ledgerOf = async (bookId: string, reviewRunId: string) =>
  (await store.wholeReview('inspectReviewLedger', { bookId, reviewRunId, revision: null }, false))!.ledger;

async function reviewWhole(bookId: string) {
  const before = capture.requests.length, { reviewRunId } = start(await plan(bookId)).projection.run!;
  await driver.drive(reviewRunId);
  const run = store.inspectReviewWorkspace(bookId, reviewRunId).run!;
  expect(run.categories.filter(c => c.state !== 'settled').map(c => [c.categoryId, c.state, c.detail])).toEqual([]);
  expect(run.state).toBe('settled');
  const ledger = await ledgerOf(bookId, reviewRunId);
  expect(ledger).toMatchObject({ complete: true, key: { primaryReviewRunId: reviewRunId, manuscriptRevisionId: run.manuscript.revisionId } });
  // 普通全面审阅 reads all five chapters again, even where a returned review could have carried a result.
  expect(capture.requests.slice(before).filter(r => r.stage === 'units')).toHaveLength(5 * CHAPTERS.length);
  for (const check of ledger.checks.filter(c => c.required && c.track === 'scan')) {
    expect(check.coverage.coveredBlocks).toBe(check.coverage.blocks);
    expect(check.intervals.every(i => i.source?.reviewRunId === reviewRunId && !i.source.reused)).toBe(true);
  }
  return run;
}

it('keeps a previous report and dense annotations readable during full review dispatch (#2017)', async () => {
  let probe: (() => void) | null = null;
  const failures: unknown[] = [];
  await close(); await open((request, message, tools) => {
    try { probe?.(); } catch (error) { failures.push(error); }
    return wholeAnswer(request, message, tools);
  });
  const book = await importReadThroughBook(store, roots.inputRoot);
  const { readReport, readMarks } = await denseReportReads(store, book, capture.policy, capture.owner, 640);
  readReport(); readMarks();
  let turn = 0;
  probe = () => {
    switch (++turn) {
      case 1: readReport(); break;
      case 2: readMarks(); break;
      case 3: readReport(); readMarks(); break;
      case 4: readMarks(); readReport(); break;
    }
  };
  const { reviewRunId } = start(await plan(book.bookId)).projection.run!;
  await driver.drive(reviewRunId);
  expect(turn).toBeGreaterThanOrEqual(4);
  expect(failures).toHaveLength(0);
  expect(store.inspectReviewWorkspace(book.bookId, reviewRunId).run!.state).toBe('settled');
  readMarks(); readReport();
});

it.each(['unchanged after reopening', 'edited', 'reimported'])('settles a second independent 全面审阅 on the same book, %s', async (change) => {
  await close(); await open(wholeAnswer);
  const { bookId, manuscriptId, branchId } = await importReadThroughBook(store, roots.inputRoot);
  const first = await reviewWhole(bookId);
  const blocks = () => store.getManuscriptWindow(manuscriptId, branchId, null).blocks;
  const original = blocks(), prior = store.inspectFactualReview(bookId).resultSetRevision!;
  if (change === 'edited') {
    const block = original[1]!;
    store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId, branchId, baseRevisionId: first.manuscript.revisionId, blockId: block.blockId, windowStartBlockId: original[0]!.blockId, baseBlockDigest: block.digest,
      expectedJournalSequence: first.manuscript.journalSequence, fromGrapheme: 0, toGrapheme: 0, insertText: '又' });
  } else if (change === 'reimported') {
    const path = join(roots.inputRoot, '返稿.docx');
    await writeSyntheticDocx(path, { paragraphs: [...CHAPTERS.flatMap(({ title, paragraphs }) =>
      [{ text: title, style: 'Heading1' }, ...paragraphs.map(text => ({ text }))]), { text: '门被重新锁好。' }] });
    await reimportVersion(store, bookId, path, false);
  } else {
    await close(); await open(wholeAnswer);
    const seen = await plan(bookId), before = written();
    expect(code(() => start({ ...seen, procedureDefinition: { ...seen.procedureDefinition!, digest: '0'.repeat(64) } }))).toBe('PROCEDURE_VERSION_MOVED');
    expect(code(() => start({ ...seen, categoryIds: [...seen.categoryIds].reverse() }))).toBe('PROCEDURE_MEMBERS_INVALID');
    expect(code(() => start({ ...seen, previewed: '0'.repeat(64) }))).toBe('REVIEW_PREVIEW_CHANGED');
    expect([written(), capture.requests]).toEqual([before, []]);
  }
  const second = await reviewWhole(bookId), unchanged = change === 'unchanged after reopening';
  expect(second.reviewRunId).not.toBe(first.reviewRunId);
  expect(second.manuscript.workingDigest === first.manuscript.workingDigest).toBe(unchanged);
  expect(store.inspectFactualReview(bookId).resultSetRevision!.update).toMatchObject({
    mode: 'review-again', predecessor: { revisionId: prior.revisionId },
    counts: { reused: 0, recomputed: 5, bypassed: unchanged ? 5 : 4, invalidated: unchanged ? 0 : 1 },
  });
  expect((await ledgerOf(bookId, first.reviewRunId)).key.manuscriptRevisionId).toBe(first.manuscript.revisionId);
  if (change === 'edited') {
    const undo = store.undoManuscript(manuscriptId, branchId, second.manuscript.workingDigest);
    expect(blocks().map(b => b.text)).toEqual(original.map(b => b.text));
    const restored = await reviewWhole(bookId);
    expect(restored.manuscript.workingDigest).toBe(undo.workingDigest);
    expect(restored.reviewRunId).not.toBe(first.reviewRunId);
  }
}, 90_000);

it('requires confirmation before a first ordinary review and rechecks the actual rule on the captured transport (#1963)', async () => {
  await close(); await open(wholeAnswer);
  store.selectMainRoleModel('opencode-go', store.baselineAnalysisLedger.launch.live!.model);
  const { bookId } = await importReadThroughBook(store, roots.inputRoot);
  const prepare = () => {
    let next = store.createReviewRunPreparationWork(bookId, ['style-and-format'], { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null }, capture.policy);
    while (!next.done) next = store.advanceReviewRunPreparationWork(next.workId!);
    const reviewRunId = next.projection!.run!.reviewRunId;
    const plan = store.inspectTaskPlan({ bookId, kind: 'review-run', ref: reviewRunId });
    return { bookId, reviewRunId, planEnvelopeDigest: plan.edit.planEnvelopeDigest! };
  };
  const first = prepare();
  const runtime = { credentialReadiness: async () => 'present' as const, connectivity: ALWAYS_ONLINE };
  expect(await store.quickStartReviewRun({ ...first, ruleVersionId: randomUUID() }, runtime)).toMatchObject({ outcome: 'fell-back', dispatch: false });
  const rule = store.setDefaultExecutionRule(bookId, first.reviewRunId, first.planEnvelopeDigest);
  const entry = store.inspectTaskOverview(() => null, 2, () => null, false).quickStarts!.find(item => item.bookId === bookId)!;
  expect(entry).toMatchObject({ ruleVersionId: rule.ruleVersionId, summary: expect.stringContaining(store.baselineAnalysisLedger.launch.live!.model) });
  expect(entry.summary).toMatch(/全书 · 预计阅读 \d+ 个范围 × 1 项/u);
  expect(() => store.quickTaskRule(bookId, rule.pattern)).toThrow();
  expect(store.quickTaskRule(bookId, entry.ruleVersionId!).ruleId).toBe(rule.ruleId);
  const input = { ...first, ruleVersionId: rule.ruleVersionId };
  expect(await store.quickStartReviewRun(input, { ...runtime, connectivity: { ...ALWAYS_ONLINE, reading: () => 'offline', reachesNetwork: () => true } }))
    .toMatchObject({ outcome: 'fell-back', dispatch: false });
  expect(await store.quickStartReviewRun(input, { ...runtime, credentialReadiness: async () => 'missing' }))
    .toMatchObject({ outcome: 'fell-back', dispatch: false });
  expect(capture.requests).toHaveLength(0);
  expect(await store.quickStartReviewRun(input, runtime)).toMatchObject({ outcome: 'started', dispatch: true });
  await driver.drive(first.reviewRunId);
  const ended = store.inspectReviewWorkspace(bookId, first.reviewRunId).run!;
  expect(ended.state, ended.categories[0]?.detail ?? '').toBe('settled');
  expect(capture.requests.length).toBeGreaterThan(0);
  expect(await store.quickStartReviewRun(input, runtime)).toMatchObject({ dispatch: false });
  const second = prepare();
  expect(await store.quickStartReviewRun({ ...second, ruleVersionId: rule.ruleVersionId }, runtime)).toMatchObject({ outcome: 'started', dispatch: true });
  await driver.drive(second.reviewRunId);
  const count = capture.requests.length;
  const third = prepare();
  let checked = false;
  expect(await store.quickStartReviewRun({ ...third, ruleVersionId: rule.ruleVersionId }, { ...runtime, credentialReadiness: async () => {
    checked = true;
    store.selectMainRoleModel('openai-platform', 'gpt-5.6-luna');
    return 'present';
  } })).toMatchObject({ outcome: 'fell-back', dispatch: false });
  expect(checked).toBe(true);
  expect(store.inspectReviewWorkspace(bookId, third.reviewRunId).run?.authorization).toBeNull();
  expect(capture.requests).toHaveLength(count);
});

it('does not resend a captured ambiguous ordinary review through a new command or a quick rule (#1963)', async () => {
  await close(); await open(() => ({ kind: 'outcome-unknown', message: 'synthetic interrupted response' }));
  store.selectMainRoleModel('opencode-go', store.baselineAnalysisLedger.launch.live!.model);
  const { bookId } = await importReadThroughBook(store, roots.inputRoot);
  const scope = { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null } as const;
  const categoryIds = ['style-and-format'];
  const prepare = () => {
    let next = store.createReviewRunPreparationWork(bookId, categoryIds, scope, capture.policy);
    while (!next.done) next = store.advanceReviewRunPreparationWork(next.workId!);
    const reviewRunId = next.projection!.run!.reviewRunId;
    const plan = store.inspectTaskPlan({ bookId, kind: 'review-run', ref: reviewRunId });
    return { bookId, reviewRunId, planEnvelopeDigest: plan.edit.planEnvelopeDigest! };
  };
  const first = prepare();
  const rule = store.setDefaultExecutionRule(bookId, first.reviewRunId, first.planEnvelopeDigest);
  const runtime = { credentialReadiness: async () => 'present' as const, connectivity: ALWAYS_ONLINE };
  expect(await store.quickStartReviewRun({ ...first, ruleVersionId: rule.ruleVersionId }, runtime)).toMatchObject({ dispatch: true });
  await driver.drive(first.reviewRunId);
  const count = capture.requests.length;
  expect(count).toBeGreaterThan(0);
  const request = { bookId, categoryIds, scope, clientCommandId: randomUUID() };
  const preview = store.previewTaskLaunch({ bookId, launch: { operation: 'launchReviewRun', input: request } }, capture.policy);
  const before = written();
  expect(code(() => start({ ...request, previewed: preview.startReceipt! }))).toBe('REVIEW_OUTCOME_UNCONFIRMED');
  expect(written()).toEqual(before);
  const second = prepare();
  expect(await store.quickStartReviewRun({ ...second, ruleVersionId: rule.ruleVersionId }, runtime)).toMatchObject({ outcome: 'fell-back', dispatch: false });
  const plan = store.inspectTaskPlan({ bookId, kind: 'review-run', ref: second.reviewRunId });
  const approve = () => store.authorizeReviewRun(bookId, second.reviewRunId, plan.start.categoryDigests);
  expect(code(approve)).toBe('REVIEW_OUTCOME_UNCONFIRMED');
  expect(store.inspectReviewWorkspace(bookId, second.reviewRunId).run?.authorization).toBeNull();
  expect(store.resolveUnconfirmedOutcomes(bookId, 'review-run', plan.unconfirmed!.digest).resolved).toBeGreaterThan(0);
  expect(await store.quickStartReviewRun({ ...second, ruleVersionId: rule.ruleVersionId }, runtime)).toMatchObject({ dispatch: false });
  expect(code(approve)).toBe('started');
  expect(capture.requests).toHaveLength(count);
});

describe('the recipients of the plan the editor read', () => {
  it('binds every offered comprehensive review check to an explicit tier (#2014)', async () => {
    const { bookId } = await importReadThroughBook(store, roots.inputRoot);
    const flash = 'deepseek-v4.1-flash';
    seedModelEfforts(store, PRO[0], { [PRO[1]]: ['low', 'high'], [flash]: [] });
    const high = { modelConnectionId: store.getModelServiceRouteConnection(PRO[0])!.connectionId, modelId: PRO[1], reasoningEffort: 'off' };
    const reviewModelTiers = { high, medium: high, low: { ...high, modelId: flash } };
    const offered = await plan(bookId, { reviewModelTiers });
    expect(code(() => start({ ...offered, reviewModelTiers: { ...reviewModelTiers, low: high } }))).toBe('REVIEW_PREVIEW_CHANGED');
    expect(start(offered).projection.run?.authorization).not.toBeNull();
  });
  it('dispatches each check to its reviewed tier and never substitutes a missing or changed match (#2014)', async () => {
    await close(); await open(wholeAnswer);
    store.selectMainRoleModel(...PRO);
    const flash = 'deepseek-v4.1-flash';
    seedModelEfforts(store, PRO[0], { [PRO[1]]: ['low', 'high'], [flash]: [], 'unknown-effort': [] });
    const { bookId } = await importReadThroughBook(store, roots.inputRoot);
    const config = (modelId: string) => ({ modelId, modelConnectionId: store.getModelServiceRouteConnection(PRO[0])!.connectionId, reasoningEffort: 'off' });
    const tiers = { low: config(flash), high: config(PRO[1]) };
    const input = { bookId, categoryIds: ['typos-and-usage', 'literary-expression'], scope: { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null } as const, clientCommandId: randomUUID(), reviewModelTiers: tiers };
    const read = (reviewModelTiers: Partial<typeof tiers>) => store.previewTaskLaunch({ bookId, launch: { operation: 'launchReviewRun', input: { ...input, reviewModelTiers } } }, capture.policy);
    const before = written();
    expect(code(() => read({ low: tiers.low }))).toBe('REVIEW_MATCH_UNCONFIGURED');
    expect(code(() => read({ ...tiers, high: config('unknown-effort') }))).toBe('REVIEW_MATCH_CAPABILITY');
    const preview = read(tiers);
    expect(preview.reviewAssignments).toEqual(expect.arrayContaining([expect.stringMatching(/错别字.*deepseek-v4.1-flash.*外发.*全书.*预计阅读/u), expect.stringMatching(/文学性.*kimi-k3.*外发.*预计阅读/u)]));
    expect(code(() => start(input))).toBe('REVIEW_PREVIEW_REQUIRED');
    const approved = { ...input, previewed: preview.startReceipt! };
    expect(code(() => start({ ...approved, reviewModelTiers: { ...tiers, low: config(PRO[1]) } }))).toBe('REVIEW_PREVIEW_CHANGED');
    expect(code(() => start({ ...approved, executionConfig: config(PRO[1]) }))).toBe('REVIEW_MATCH_UNAVAILABLE');
    expect([written(), capture.requests]).toEqual([before, []]);
    const reference = store.getModelServiceRouteConnection(PRO[0])!.credentialReference;
    store.setModelServiceCredentialState(reference, 'needs-attention');
    expect(code(() => start(approved))).toBe('MODEL_CONNECTION_NEEDS_ATTENTION');
    expect([written(), capture.requests]).toEqual([before, []]);
    store.setModelServiceCredentialState(reference, 'ready');
    expect(code(() => start(approved))).toBe('REVIEW_MATCH_CAPABILITY');
    seedModelEfforts(store, PRO[0], { [PRO[1]]: ['low', 'high'], [flash]: [] });
    expect(code(() => start(approved))).toBe('REVIEW_PREVIEW_CHANGED');
    const confirmed = { ...input, previewed: read(tiers).startReceipt! };
    const { reviewRunId } = start(confirmed).projection.run!;
    store.selectMainRoleModel('openai-platform', 'gpt-5.6-luna');
    await driver.drive(reviewRunId);
    const run = store.inspectReviewWorkspace(bookId, reviewRunId).run!;
    expect(run.state, run.categories.map(category => category.detail).join(' ')).toBe('settled');
    const sent = sentFor(bookId, reviewRunId);
    expect([...new Set(sent.filter(item => item.category === 'typos-and-usage').map(item => item.wire.model))]).toEqual([flash]);
    expect([...new Set(sent.filter(item => item.category === 'literary-expression').map(item => item.wire.model))]).toEqual([PRO[1]]);
    expect(start(confirmed).repeated).toBe(true);
    expect(capture.requests).toHaveLength(sent.length);
  });
  it('binds the override to one review, rejects a prior receipt and dispatches the next with settings (#2013)', async () => {
    await close(); await open(wholeAnswer);
    store.selectMainRoleModel(...PRO);
    const { bookId } = await importReadThroughBook(store, roots.inputRoot);
    const input = { bookId, categoryIds: ['style-and-format'], scope: { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null } as const, clientCommandId: randomUUID() };
    const override = { modelConnectionId: store.getModelServiceRouteConnection(PRO[0])!.connectionId, modelId: 'deepseek-v4.1-flash', reasoningEffort: 'off' };
    const read = (executionConfig = {}) => {
      const request = { ...input, clientCommandId: randomUUID(), executionConfig };
      const preview = store.previewTaskLaunch({ bookId, launch: { operation: 'launchReviewRun', input: request } }, capture.policy);
      return { ...request, previewed: preview.startReceipt! };
    };
    const first = read(override);
    expect(code(() => start({ ...first, executionConfig: {} }))).toBe('REVIEW_PREVIEW_CHANGED');
    expect(capture.requests).toHaveLength(0);
    await driver.drive(start(first).projection.run!.reviewRunId);
    expect([...new Set(capture.wireRequests.map(request => request.model))]).toEqual([override.modelId]);
    const count = capture.wireRequests.length;
    const second = read();
    expect(second.previewed).not.toBe(first.previewed);
    await driver.drive(start(second).projection.run!.reviewRunId);
    expect([...new Set(capture.wireRequests.slice(count).map(request => request.model))]).toEqual([PRO[1]]);
  });
  it.each([
    ['the default model', () => store.selectMainRoleModel(PRO[0], 'deepseek-v4.1-flash'), () => store.selectMainRoleModel(...PRO)],
    ['the connection', () => store.selectMainRoleModel('openai-platform', 'gpt-5.6-luna'), () => store.selectMainRoleModel(...PRO)],
    ['思考强度', () => store.selectMainRoleModel(...PRO, 'high'), null],
    ['the key behind the same connection', () => { const { connectionName, credentialReference } = store.getModelServiceRouteConnection(PRO[0])!; store.saveModelServiceConnection(connectionName, credentialReference, 'ready', PRO[0]); }, null],
    ['the service that looks things up', () => search('search-brave'), null],
  ] as const)('refuses a start once %s has changed, records and sends nothing, and starts after the plan is read again', async (_name, change, back) => {
    const { bookId } = await importReadThroughBook(store, roots.inputRoot), seen = await plan(bookId), before = written();
    change();
    expect([code(() => start(seen)), code(() => start({ ...seen, clientCommandId: randomUUID() }))]).toEqual(['REVIEW_PREVIEW_CHANGED', 'REVIEW_PREVIEW_CHANGED']);
    expect([written(), capture.requests]).toEqual([before, []]);
    const again = await plan(bookId);
    expect(again.previewed).not.toBe(seen.previewed);
    // The receipt names the recipients, so it holds again exactly when they are what was read.
    if (back !== null) { back(); expect((await plan(bookId)).previewed).toBe(seen.previewed); change(); }
    expect(start(again).projection.run!.state).not.toBe('failed');
  });

  it('keeps an explicit choice through a changed default, and refuses a choice that is gone by its own name', async () => {
    const { bookId } = await importReadThroughBook(store, roots.inputRoot), explicit = { modelConnectionId: store.getModelServiceRouteConnection(PRO[0])!.connectionId, modelId: PRO[1], reasoningEffort: 'off' };
    const seen = await plan(bookId, { executionConfig: explicit }), before = written();
    store.selectMainRoleModel('openai-platform', 'gpt-5.6-luna');
    const { credentialReference } = store.getModelServiceRouteConnection(PRO[0])!;
    store.setModelServiceCredentialState(credentialReference, 'needs-attention');
    expect([code(() => start(seen)), written(), capture.requests]).toEqual(['MODEL_CONNECTION_NEEDS_ATTENTION', before, []]);
    // Ready again under another key is another recipient; the editor reads the plan once more.
    store.setModelServiceCredentialState(credentialReference, 'ready');
    expect([code(() => start(seen)), written()]).toEqual(['REVIEW_PREVIEW_CHANGED', before]);
    expect(capture.requests).toEqual([]);
    const again = await plan(bookId, { executionConfig: explicit }), { reviewRunId } = start(again).projection.run!;
    await driver.drive(reviewRunId);
    expect([...new Set(capture.wireRequests.map((request) => request.model))]).toEqual([PRO[1]]);
    expectWholePlanSent(again, reviewRunId);
  });

  // The steps of the chain above, each on its own line, and what its last check has to tell apart.
  const choice = (reasoningEffort: string) => ({ executionConfig: { modelConnectionId: store.getModelServiceRouteConnection(PRO[0])!.connectionId, modelId: PRO[1], reasoningEffort } });
  type Sent = { category: string | undefined; stage: string; ordinal: number | null; attempt: number; wire: (typeof capture.wireRequests)[number] };
  const userMessage = ({ wire }: Sent) => wire.messages.findLast((message) => message.role === 'user')!;
  /** Every request that reached the transport, under the category and the unit it was admitted for. */
  function sentFor(bookId: string, reviewRunId: string): Sent[] {
    const { categories } = store.inspectReviewWorkspace(bookId, reviewRunId).run!;
    const tasks = file((db) => new Map(db.prepare('SELECT run_record_id, task_intent_id FROM analysis_run_records').all().map((row) => [row.run_record_id, row.task_intent_id])));
    return capture.requests.map((request, at) => ({ stage: request.stage, ordinal: request.unitOrdinal, attempt: request.attemptIndex, wire: capture.wireRequests[at]!,
      category: categories.find((category) => category.taskIntentId !== null && category.taskIntentId === tasks.get(capture.runRecordIds.get(request.requestId)!))?.categoryId }));
  }
  /** The units read from the messages themselves. Another attempt at a unit already sent adds none; anything else sent twice does. */
  function unitsSent(sent: readonly Sent[]): string[] {
    const units = sent.filter(({ stage, wire }) => stage === 'units' && !wire.messages.some((message) => message.role === 'tool')).map((entry) => {
      const text = userMessage(entry).content, header = /^(?:审阅单元|事实核查单元) (\d+)\/\d+(?: · 类别 (\S+))? · 单元摘要 ([0-9a-f]{64})$/u.exec(text.split('\n')[0]!);
      const named = header === null ? 'no unit' : `${header[2] ?? 'factual-review'} ${header[1]}`, admitted = `${entry.category} ${entry.ordinal}`;
      return { attempt: entry.attempt, unit: `${admitted === named ? named : `${admitted} carrying ${named}`} ${header?.[3]} [${ownBlockIdsOf(text).join()}] ${entry.wire.model} ${entry.wire.reasoning_effort ?? 'off'}` };
    });
    return units.filter(({ attempt, unit }) => attempt === 1 || !units.some((earlier) => earlier.attempt === attempt - 1 && earlier.unit === unit)).map(({ unit }) => unit).sort();
  }
  /** Each model-backed check of the plan the editor read, over each unit frozen for it, which together are the whole manuscript. */
  function unitsPlanned({ bookId, categoryIds, executionConfig }: Awaited<ReturnType<typeof plan>>, reviewRunId: string): string[] {
    const { categories, manuscript } = store.inspectReviewWorkspace(bookId, reviewRunId).run!;
    const whole = store.getManuscriptWindow(manuscript.manuscriptId, manuscript.branchId, null).blocks.map((block) => block.blockId);
    return categoryIds.filter((categoryId) => categoryId !== 'local-text-check').flatMap((categoryId) => {
      const { units } = file((db) => JSON.parse(String(db.prepare("SELECT canonical_json FROM analysis_plan_records WHERE task_intent_id = ? AND component = 'coverage-manifest' ORDER BY plan_version DESC LIMIT 1")
        .get(categories.find((category) => category.categoryId === categoryId)!.taskIntentId!)!.canonical_json))) as { units: { ordinal: number; digest: string; blockIds: string[] }[] };
      expect(units.flatMap((unit) => unit.blockIds), categoryId).toEqual(whole);
      return units.map((unit) => `${categoryId} ${unit.ordinal} ${unit.digest} [${unit.blockIds.join()}] ${executionConfig!.modelId} ${executionConfig!.reasoningEffort}`);
    }).sort();
  }
  function expectWholePlanSent(read: Awaited<ReturnType<typeof plan>>, reviewRunId: string): void {
    capture.assertMatched();
    expect(unitsSent(sentFor(read.bookId, reviewRunId))).toEqual(unitsPlanned(read, reviewRunId));
  }

  it('starts the receipt read under an explicit choice once only the role default has changed, and sends every unit of it to that choice', async () => {
    const { bookId } = await importReadThroughBook(store, roots.inputRoot), seen = await plan(bookId, choice('high'));
    store.selectMainRoleModel('openai-platform', 'gpt-5.6-luna');
    expect((await plan(bookId, choice('high'))).previewed).toBe(seen.previewed);
    const { reviewRunId } = start(seen).projection.run!;
    await driver.drive(reviewRunId);
    expectWholePlanSent(seen, reviewRunId);
  });

  it('refuses an explicit choice whose connection lapsed by its own name, and records and sends nothing', async () => {
    const { bookId } = await importReadThroughBook(store, roots.inputRoot), seen = await plan(bookId, choice('off')), before = written();
    store.setModelServiceCredentialState(store.getModelServiceRouteConnection(PRO[0])!.credentialReference, 'needs-attention');
    expect([code(() => start(seen)), code(() => start({ ...seen, clientCommandId: randomUUID() }))]).toEqual(['MODEL_CONNECTION_NEEDS_ATTENTION', 'MODEL_CONNECTION_NEEDS_ATTENTION']);
    expect([written(), capture.requests]).toEqual([before, []]);
  });

  it('still refuses the receipt read before a lapsed connection was restored, and starts and sends the whole plan read again', async () => {
    const { bookId } = await importReadThroughBook(store, roots.inputRoot), seen = await plan(bookId, choice('off')), before = written();
    const { credentialReference } = store.getModelServiceRouteConnection(PRO[0])!;
    for (const state of ['needs-attention', 'ready'] as const) store.setModelServiceCredentialState(credentialReference, state);
    const again = await plan(bookId, choice('off'));
    expect([code(() => start(seen)), code(() => start({ ...seen, clientCommandId: randomUUID() }))]).toEqual(['REVIEW_PREVIEW_CHANGED', 'REVIEW_PREVIEW_CHANGED']);
    expect([written(), capture.requests]).toEqual([before, []]);
    const { reviewRunId } = start(again).projection.run!;
    await driver.drive(reviewRunId);
    expectWholePlanSent(again, reviewRunId);
  });

  it('tells a whole plan from one with a unit left out, sent twice, or sent as another, where every request still names the right model', async () => {
    const { bookId } = await importReadThroughBook(store, roots.inputRoot), seen = await plan(bookId, choice('off')), { reviewRunId } = start(seen).projection.run!;
    await driver.drive(reviewRunId);
    const sent = sentFor(bookId, reviewRunId), planned = unitsPlanned(seen, reviewRunId);
    const of = (category: string) => sent.filter((entry) => entry.category === category && entry.stage === 'units'), [first, second] = of('typos-and-usage') as [Sent, Sent], other = of('plot-consistency')[0]!;
    const instead = (put: Sent | null) => sent.flatMap((entry) => entry !== second ? [entry] : put === null ? [] : [put]);
    const saying = (content: string): Sent => ({ ...second, wire: { ...second.wire, messages: second.wire.messages.map((message) => message === userMessage(second) ? { ...message, content } : message) } });
    const [own, theirs] = [userMessage(second).content, userMessage(first).content];
    const wrong: Record<string, Sent[]> = {
      'one unit left out': instead(null),
      'a whole check left out': sent.filter((entry) => entry.category !== 'factual-review'),
      'one unit twice in place of another': instead(first),
      'every unit and one of them again': [...sent, first],
      'another unit under this one’s turn': instead(saying(theirs)),
      'another unit’s words under this one’s heading': instead(saying([own.split('\n')[0], ...theirs.split('\n').slice(1)].join('\n'))),
      'another check’s unit under this one’s turn': instead(saying(userMessage(other).content)),
      'a later attempt that is another unit': [...sent, { ...saying(theirs), attempt: 2 }],
    };
    for (const [name, requests] of Object.entries(wrong)) {
      expect([...new Set(requests.map(({ wire }) => wire.model))], name).toEqual([PRO[1]]);
      expect(unitsSent(requests), name).not.toEqual(planned);
    }
    expect(unitsSent(instead({ ...second, wire: { ...second.wire, model: 'gpt-5.6-luna' } }))).not.toEqual(planned);
    // The same unit tried once more is still the plan, however many requests that makes.
    for (const requests of [sent, [...sent, { ...second, attempt: 2 }]]) expect(unitsSent(requests)).toEqual(planned);
  });

  it('falls back to no other model for a remembered choice the editor read as something else', async () => {
    const { bookId } = await importReadThroughBook(store, roots.inputRoot), remembered = { modelConnectionId: store.getModelServiceRouteConnection('openai-platform')!.connectionId, modelId: 'gpt-5.6-luna' };
    const seen = await plan(bookId, { executionConfig: remembered, rememberedChoice: true }), before = written();
    store.setModelServiceCredentialState(store.getModelServiceRouteConnection('openai-platform')!.credentialReference, 'needs-attention');
    expect([code(() => start(seen)), written(), capture.requests]).toEqual(['MODEL_CONNECTION_NEEDS_ATTENTION', before, []]);
  });

  it('never starts 全面审阅 from an older request that names no plan, and leaves a single check and the local one as they were', async () => {
    const { bookId } = await importReadThroughBook(store, roots.inputRoot), { previewed: _seen, ...older } = await plan(bookId), before = written();
    const { localCheck: _local, ...bare } = older;
    for (const input of [older, { ...older, clientCommandId: randomUUID(), categoryIds: ['plot-consistency'] }, { ...bare, clientCommandId: randomUUID(), categoryIds: older.categoryIds.slice(1) }]) {
      expect(code(() => start(input as never))).toBe('REVIEW_PREVIEW_REQUIRED');
    }
    expect(code(() => store.createReviewRunPreparationWork(bookId, older.categoryIds, older.scope, capture.policy, null, [], null, null, null, LOCAL, undefined, older.procedureDefinition))).toBe('REVIEW_PREVIEW_REQUIRED');
    expect([written(), capture.requests]).toEqual([before, []]);
    const local = { bookId, clientCommandId: randomUUID(), categoryIds: ['local-text-check'], scope: older.scope, localCheck: LOCAL };
    await driver.drive(start(local as never).projection.run!.reviewRunId);
    const single = { bookId, clientCommandId: randomUUID(), categoryIds: ['read-through'], scope: older.scope };
    const receipt = store.previewTaskLaunch({ bookId, launch: { operation: 'launchReviewRun', input: single } }, capture.policy).startReceipt!;
    store.selectMainRoleModel('openai-platform', 'gpt-5.6-luna');
    // A single check that does name its plan is held to it too.
    expect(code(() => start({ ...single, previewed: receipt }))).toBe('REVIEW_PREVIEW_CHANGED');
    expect(code(() => start(single))).toBe('started');
    expect(capture.requests).toEqual([]);
  });

  it('answers a repeated command with the review it started, whatever was chosen since and after a restart', async () => {
    const { bookId } = await importReadThroughBook(store, roots.inputRoot), seen = await plan(bookId), first = start(seen), after = written();
    store.selectMainRoleModel('openai-platform', 'gpt-5.6-luna');
    expect(start(seen)).toMatchObject({ repeated: true, projection: { run: { reviewRunId: first.projection.run!.reviewRunId } } });
    expect(code(() => start({ ...seen, previewed: '0'.repeat(64) }))).toBe('TASK_LAUNCH_COMMAND_CHANGED');
    await restart();
    expect(start(seen)).toMatchObject({ repeated: true, projection: { run: { reviewRunId: first.projection.run!.reviewRunId } } });
    expect(written()).toEqual(after);
  });

  it('holds a plan read before a restart to the same recipients after it, and writes no credential into the receipt’s record', async () => {
    const { bookId } = await importReadThroughBook(store, roots.inputRoot), seen = await plan(bookId);
    await restart();
    expect(start(seen).repeated).toBe(false);
    const snapshot = file((db) => String(db.prepare('SELECT canonical_json FROM task_launch_snapshots').get()!.canonical_json));
    expect([snapshot.includes('synthetic-placeholder'), snapshot.includes(seen.previewed!)]).toEqual([false, false]);
  });
});

describe('a start whose plan has not changed', () => {
  const WHOLE = { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null } as const;
  type Single = { categoryIds: string[]; scope: typeof WHOLE; localCheck?: LocalCheckOptions; executionConfig?: object; rememberedChoice?: boolean };
  const read = (bookId: string, input: object) => store.previewTaskLaunch({ bookId, launch: { operation: 'launchReviewRun', input: { ...input, clientCommandId: randomUUID() } as never } }, capture.policy).startReceipt!;
  const runOf = (bookId: string, reviewRunId: string) => store.inspectReviewWorkspace(bookId, reviewRunId).run!;

  it.each([
    ['as it stands', {}],
    ['with the model choice a sheet sends beside it', { executionConfig: { modelId: PRO[1], reasoningEffort: 'off' }, rememberedChoice: true }],
  ])('starts the local check under its own plan and settles it without a request, %s', async (_name, beside) => {
    const { bookId, manuscriptId, branchId } = await importReadThroughBook(store, roots.inputRoot), local: Single = { categoryIds: ['local-text-check'], scope: WHOLE, localCheck: LOCAL, ...beside };
    const previewed = read(bookId, local), before = written();
    expect([code(() => start({ ...local, bookId, clientCommandId: randomUUID(), previewed: '0'.repeat(64) })), written()]).toEqual(['REVIEW_PREVIEW_CHANGED', before]);
    // It goes to nobody, so nothing about a model or an unsaved word makes its plan another.
    store.selectMainRoleModel('openai-platform', 'gpt-5.6-luna');
    const window = store.getManuscriptWindow(manuscriptId, branchId, null), block = window.blocks[1]!;
    store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId, branchId, baseRevisionId: window.revisionId, blockId: block.blockId, windowStartBlockId: window.blocks[0]!.blockId, baseBlockDigest: block.digest,
      expectedJournalSequence: window.journalSequence, fromGrapheme: 0, toGrapheme: 0, insertText: '又' });
    expect(read(bookId, local)).toBe(previewed);
    const { reviewRunId } = start({ ...local, bookId, clientCommandId: randomUUID(), previewed }).projection.run!;
    await driver.drive(reviewRunId);
    expect([runOf(bookId, reviewRunId).state, runOf(bookId, reviewRunId).categories.map((category) => [category.categoryId, category.state]), capture.requests]).toEqual(['settled', [['local-text-check', 'settled']], []]);
    // Started again from the task it left, as 重新开始 does.
    const relaunch = store.inspectTaskPlan({ bookId, kind: 'review-run', ref: reviewRunId }).relaunch!;
    if (relaunch.operation !== 'launchReviewRun') throw new Error(relaunch.operation);
    const { bookId: _book, ...again } = relaunch.input, next = start({ ...again, bookId, clientCommandId: randomUUID(), previewed: read(bookId, again) } as never).projection.run!;
    await driver.drive(next.reviewRunId);
    expect([runOf(bookId, next.reviewRunId).state, capture.requests]).toEqual(['settled', []]);
  });

  it.each([[['read-through']], [['typos-and-usage', 'plot-consistency']], [['factual-review']]])('starts %j under the plan just read, also over words not saved as a 稿次 yet', async (categoryIds) => {
    const { bookId, manuscriptId, branchId } = await importReadThroughBook(store, roots.inputRoot), single: Single = { categoryIds, scope: WHOLE };
    const window = store.getManuscriptWindow(manuscriptId, branchId, null), block = window.blocks[1]!;
    store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId, branchId, baseRevisionId: window.revisionId, blockId: block.blockId, windowStartBlockId: window.blocks[0]!.blockId, baseBlockDigest: block.digest,
      expectedJournalSequence: window.journalSequence, fromGrapheme: 0, toGrapheme: 0, insertText: '又' });
    const previewed = read(bookId, single);
    for (const startWhen of ['when-online', 'now'] as const) expect(read(bookId, { ...single, startWhen })).toBe(previewed);
    expect(code(() => start({ ...single, bookId, clientCommandId: randomUUID(), previewed } as never))).toBe('started');
  });
});

it('holds in the offline fixture launch too: the local check, one check and its later round each start under the plan just read', async () => {
  const apart = await createSeededServiceTestRoots('ai7-offline-start-');
  (await offlineSeed()).place(apart.dataRoot);
  const { book } = await offlineSeed(), session = await LedgerSession.open(apart, 'sample1-review-cross-chapter-authored');
  try {
    const go = async (input: object): Promise<string> => {
      const request = { ...input, clientCommandId: randomUUID() } as never;
      const { startReceipt } = session.store.previewTaskLaunch({ bookId: book.bookId, launch: { operation: 'launchReviewRun', input: request } }, session.policy);
      const { reviewRunId } = session.store.launchReviewRun({ ...(request as object), bookId: book.bookId, previewed: startReceipt } as never, session.policy).projection.run!;
      await session.driver.drive(reviewRunId);
      return session.store.inspectReviewWorkspace(book.bookId, reviewRunId).run!.state;
    };
    const scope = (kind: 'whole' | 'changed') => ({ kind, fromChapterBlockId: null, toChapterBlockId: null });
    expect(await go({ categoryIds: ['local-text-check'], scope: scope('whole'), localCheck: LOCAL })).toBe('settled');
    expect(await go({ categoryIds: ['typos-and-usage'], scope: scope('whole') })).not.toBe('waiting');
    session.append(book, 10, '（改）');
    expect(await go({ categoryIds: ['typos-and-usage'], scope: scope('changed') })).not.toBe('waiting');
  } finally { await session.close(); await apart.dispose(); }
});

describe('a book without chapter titles', () => {
  const PLAIN = [{ title: '', paragraphs: CHAPTERS.flatMap((chapter) => chapter.paragraphs) }];
  async function plain(title = '合成不分章') {
    const { writeSyntheticDocx } = await import('../support/synthetic-docx.js'), { importRehearsalDocx } = await import('../support/upgrade-rehearsal.js');
    const path = join(roots.inputRoot, `${title}.docx`);
    await writeSyntheticDocx(path, { paragraphs: PLAIN[0]!.paragraphs.map((text) => ({ text })) });
    return importRehearsalDocx(store, path, title);
  }
  const ask = (bookId: string, confirmedWithoutChapters: string | null) => store.wholeReview('offerComprehensiveReview', { bookId, localCheck: LOCAL, confirmedWithoutChapters }, false);
  function edit({ manuscriptId, branchId }: { manuscriptId: string; branchId: string }, insertText = '又'): void {
    const window = store.getManuscriptWindow(manuscriptId, branchId, null), block = window.blocks[0]!;
    store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId, branchId, baseRevisionId: window.revisionId, blockId: block.blockId, windowStartBlockId: block.blockId, baseBlockDigest: block.digest,
      expectedJournalSequence: window.journalSequence, fromGrapheme: 0, toGrapheme: 0, insertText });
  }

  it('is planned and started only as its editor confirmed that exact text, and asks again after an edit', async () => {
    const book = await plain(), { bookId } = book, asked = await ask(bookId, null);
    if (asked.state !== 'needs-confirmation') throw new Error(asked.state);
    const seen = await plan(bookId), { confirmedWithoutChapters, ...unconfirmed } = seen, before = written();
    expect(confirmedWithoutChapters).toBe(asked.manuscript);
    const read = (input: object) => code(() => { const { bookId: _book, previewed: _seen, ...rest } = input as typeof seen; store.previewTaskLaunch({ bookId, launch: { operation: 'launchReviewRun', input: rest } }, capture.policy); });
    for (const input of [unconfirmed, { ...seen, confirmedWithoutChapters: 'f'.repeat(64) }]) expect([read(input), code(() => start({ ...input, clientCommandId: randomUUID() }))]).toEqual(['COMPREHENSIVE_REVIEW_UNCONFIRMED', 'COMPREHENSIVE_REVIEW_UNCONFIRMED']);
    edit(book);
    expect([read(seen), code(() => start(seen)), (await ask(bookId, confirmedWithoutChapters!)).state]).toEqual(['COMPREHENSIVE_REVIEW_UNCONFIRMED', 'COMPREHENSIVE_REVIEW_UNCONFIRMED', 'needs-confirmation']);
    expect([written(), capture.requests]).toEqual([before, []]);
    const again = await plan(bookId);
    expect(again.confirmedWithoutChapters).not.toBe(confirmedWithoutChapters);
    expect(start(again).projection.run!.categories).toHaveLength(6);
  });

  it('lends its confirmation to no other book and to no chapter that is missing', async () => {
    const first = await plain(), second = await plain('合成另一部不分章'), broken = await importReadThroughBook(store, roots.inputRoot, '合成缺章', CHAPTERS.filter((_, at) => at !== 2));
    const seen = await plan(first.bookId), before = written();
    expect(code(() => start({ ...seen, bookId: second.bookId }))).toBe('COMPREHENSIVE_REVIEW_UNCONFIRMED');
    const blocked = await ask(broken.bookId, null);
    expect(blocked).toMatchObject({ state: 'blocked', manuscript: expect.stringMatching(/^[0-9a-f]{64}$/u) as string });
    const confirmed = blocked.state === 'ready' ? '' : blocked.manuscript!;
    expect((await ask(broken.bookId, confirmed)).state).toBe('blocked');
    expect(code(() => start({ ...seen, bookId: broken.bookId, confirmedWithoutChapters: confirmed }))).toBe('COMPREHENSIVE_REVIEW_BLOCKED');
    expect([written(), capture.requests]).toEqual([before, []]);
  });

  it('is offered again with the confirmation it was started under while the text is the same, and without it once the text moved', async () => {
    await close(); await open(wholeAnswer);
    const book = await plain(), { bookId } = book, { reviewRunId } = start(await plan(bookId)).projection.run!;
    await driver.drive(reviewRunId);
    const again = () => { const relaunch = store.inspectTaskPlan({ bookId, kind: 'review-run', ref: reviewRunId }).relaunch!; if (relaunch.operation !== 'launchReviewRun') throw new Error(relaunch.operation); return relaunch; };
    // This transport left the final cross-chapter response unconfirmed even though the individual scans settled.
    const pending = store.inspectTaskPlan({ bookId, kind: 'review-run', ref: reviewRunId });
    expect(pending.unconfirmed?.steps.map(step => step.stage)).toEqual(['cross-unit-reduction']);
    expect(pending.relaunch).toBeNull();
    expect(store.resolveUnconfirmedOutcomes(bookId, 'review-run', pending.unconfirmed!.digest).resolved).toBe(1);
    expect(store.inspectReviewWorkspace(bookId, reviewRunId).run!.categories.every(category => category.state === 'settled')).toBe(true);
    const { bookId: _book, ...input } = again().input;
    expect(input.confirmedWithoutChapters).toMatch(/^[0-9a-f]{64}$/u);
    const preview = store.previewTaskLaunch({ bookId, launch: { operation: 'launchReviewRun', input: { ...input, clientCommandId: randomUUID() } } }, capture.policy);
    expect(code(() => start({ ...input, bookId, clientCommandId: randomUUID() } as never))).toBe('REVIEW_PREVIEW_REQUIRED');
    edit(book);
    expect(again().input.confirmedWithoutChapters).toBeUndefined();
    expect(code(() => start({ ...input, bookId, clientCommandId: randomUUID(), previewed: preview.startReceipt! } as never))).toBe('COMPREHENSIVE_REVIEW_UNCONFIRMED');
  });
});

it('takes a receipt and a confirmation as exact digests on a review’s start, and on nothing prepared the older way', () => {
  const uuid = randomUUID(), base = { bookId: uuid, clientCommandId: randomUUID(), categoryIds: ['read-through'], scope: { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null } };
  const frame = (op: string, input: object) => () => decodeRequest(Buffer.from(JSON.stringify({ id: randomUUID(), op, input })));
  const digest = 'b'.repeat(64);
  expect(frame('launchReviewRun', { ...base, previewed: digest, confirmedWithoutChapters: digest })).not.toThrow();
  for (const bad of [{ previewed: null }, { previewed: digest.slice(1) }, { previewed: digest.toUpperCase() }, { confirmedWithoutChapters: true }, { confirmedWithoutChapters: null }]) expect(frame('launchReviewRun', { ...base, ...bad })).toThrow();
  // The six ledger tasks name the plan they were read for the same way; what is prepared the older way names none.
  for (const [op, input] of [['launchBaselineAnalysis', { goal: BASELINE_ANALYSIS_TASK_GOAL, update: null }], ['launchCustomAnalysis', { dimensionId: randomUUID(), update: null }], ['launchWritingTask', WRITING_REQUEST],
    ['launchInitialEvaluation', {}], ['launchReadersReport', { template: 'author' }], ['launchEvaluationRewrite', { recordId: randomUUID() }]] as const) {
    const task = { bookId: uuid, clientCommandId: randomUUID(), ...input };
    expect(frame(op, task), op).not.toThrow();
    expect(frame(op, { ...task, previewed: digest }), op).not.toThrow();
    for (const bad of [null, true, digest.slice(1), digest.toUpperCase()]) expect(frame(op, { ...task, previewed: bad }), op).toThrow();
    const { clientCommandId: _id, ...prepared } = task;
    expect(frame(op.replace('launch', 'prepare'), { ...prepared, ...(op === 'launchBaselineAnalysis' ? { reconfirm: false } : {}), previewed: digest }), op).toThrow();
  }
  const { clientCommandId: _command, ...prepare } = base;
  expect(frame('prepareReviewRun', prepare)).not.toThrow();
  expect(frame('prepareReviewRun', { ...prepare, confirmedWithoutChapters: digest })).toThrow();
});
