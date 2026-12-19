import { canonicalRecord } from '../../src/service/analysis/canonical.js';
import { resolveObservation } from '../../src/service/learning/synthesis-sources.js';
import { assess, evidenceFor } from '../../src/service/learning/governance.js';
import { graphemesOf } from '../../src/shared/mark-anchor.js';
import { readLearningMaterialEvent } from '../../src/service/learning/material-events.js';
import { seedModelEfforts } from '../support/model-effort-catalogue.js';
import { frozenReviewOptions, frozenReviewUnits, frozenReviewCeiling } from '../support/review-launch-inputs.js';
import { sample1SynthesisAnswer } from '../support/review-synthesis-answer.js';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { startQuickTasks } from '../support/quick-tasks.js';
import { launchPreviewProjection } from '../../src/service/task-launch-preview.js';
import { capturedMapAnswer, capturedOrdinaryExecution } from '../support/captured-ordinary-transport.js';
import { BASELINE_PROMPT_CONTRACT_DIGEST, parseUnitMessageHeader, unitRequestDigest } from '../../src/service/analysis/contract.js';
import { parseCrossUnitMessageHeader } from '../../src/service/analysis/cross-unit-contract.js';
import { parseAssuranceSamplingListedRefs } from '../../src/service/analysis/assurance-sampling-contract.js';
import { parseFactualReviewUnitMessageHeader } from '../../src/service/analysis/factual-review-contract.js';
import { parseReviewCategoryUnitMessageHeader, parseReviewCrossChapterMessage, REVIEW_CROSS_CHAPTER_RESULT_SCHEMA } from '../../src/service/review/review-category-contract.js';
import { withHouseReviewPreferenceFor } from '../support/policy-rules.js';
import { HouseReviewPreferenceLedger } from '../../src/service/house-review-preference.js';
import { HOUSE_PREFERENCE_CLOSED, HOUSE_PREFERENCE_NOT_RULE } from '../../src/service/task-plan.js';
import { editCategoryWeight, graphemeEditVolume } from '../../src/service/edit-quality-signals.js';
import { DEVELOPMENT_OPENCODE_GO_CREDENTIAL_REFERENCE } from '../../src/shared/protected-secret-identity.js';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { strFromU8, unzipSync } from 'fflate';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorialStore, StoreError } from '../../src/service/store.js';
import { REPORT_EXPORT_FORMATS, REPORT_FORMAT_LINES } from '../../src/service/manuscript-export.js';
import { CooperativeJobOwner } from '../../src/service/cooperative-jobs.js';
import { ALWAYS_ONLINE } from '../../src/service/connectivity.js';
import { DEVELOPER_LIVE_POLICY_BINDING, resolveSourceCheckoutLaunchPolicy } from '../../src/service/launch-policy.js';
import { BaselineAnalysisExecutionOwner } from '../../src/service/analysis/execution.js';
import { PROCEDURE_STEP_NOT_CHOSEN } from '../../src/service/captured-procedures.js';
import { RECONCILED_INTERRUPTED_DETAIL, type BaselineAnalysisStore } from '../../src/service/analysis/baseline-analysis-store.js';
import { graphemeCount, sliceGraphemes } from '../../src/service/analysis/factual-review-contract.js';
import { resolveFixtureEntry, loadModelFixture, reviewFixtureContractVersion, type ModelFixtureEntry, type ResolvedModelFixture } from '../../src/service/provider/model-fixture.js';
import { reviewCategoryKindDefinition } from '../../src/service/review/review-category-kind.js';
import { reviewBaselineSource } from '../../src/service/review/review-leads.js';
import { driveLaunchedReviewRun, ReviewRunDriver, type ReviewRunExecutionOwner } from '../../src/service/review/review-run-driver.js';
import {
  NEVER_REVIEWED_REASON,
  MAX_SELECTION_BLOCKS,
  SELECTION_BASE_REASON,
  SELECTION_GONE_REASON,
  SELECTION_MOVED_REASON,
  SELECTION_TOO_LONG_REASON,
  SELECTION_UNAVAILABLE_REASON,
} from '../../src/service/review/review-scope.js';
import { selectionExcludedLine, selectionOutsideLine, UNREAD_WALK_CUT_NOTE } from '../../src/service/review/review-runs.js';
import { oneActionStart } from '../../src/renderer/one-action-start.js';
import { CARRIED_GAP_REASON } from '../../src/service/analysis/reuse-plan.js';
import { ANALYSIS_LEDGER_TRIGGER_SQL } from '../../src/service/task-authorization.js';
import {
  BASELINE_ANALYSIS_TASK_GOAL,
  DEFAULT_MANUSCRIPT_EXPORT_OPTIONS,
  MAX_FRAME_BYTES,
  MAX_REVIEW_FINDINGS_PER_PAGE,
  MAX_REVIEW_RUN_SUMMARIES,
  type LaunchPolicyProjection,
  type ReviewCategoryProjection,
  type ReviewFindingPageRequest,
  type ReviewRunProjection,
  type ReviewRunScopeRequest,
  type ReviewWorkspaceProjection,
  type BookFindingsReadProjection,
  type ServiceJobProjection,
} from '../../src/shared/protocol.js';
import { ADMITTED_BASELINE_DOCX, composeRevisedDocx } from '../support/composed-fixture.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';
import { sample1Seed } from '../support/sample1-seed.js';
import { LITERARY_EXPRESSION, PLOT_CONSISTENCY, STYLE_AND_FORMAT, TYPOS_AND_USAGE } from '../support/review-categories.js';
import { makeJ13Series } from '../support/series-consistency.js';
import { importSample1Book, pinEditorialWorkspaceProfileRevision2, recordMissingCredentialConnection, requireExactSample1 } from '../support/sample1-baseline.js';

// One explicit model-request capability per test application.
// Registered first: the stack-ordered final hook runs after existing consumer teardown.
let requestGovernor: ModelRequestGovernor;
beforeEach(() => { requestGovernor = new ModelRequestGovernor(); });
afterEach(async () => { requestGovernor.close(); await requestGovernor.whenIdle(); });

// Service-integration suite (L2) for Review Runs (Issue #417, plan slice S69, Stage B): the real store,
// the Review Run ledger and its drive loop, every category ledger, the one execution owner, and the AI7
// local deterministic adapter over the authored fixtures — `sample1-review-cross-chapter-authored`, layered over the
// baseline's J-04 fixture so one store lifetime runs the baseline the leads come from, and
// `sample1-factual-authored` for 事实核查. The manuscript is exact `sample1` (ADR 0043); no Provider,
// socket, credential value or Effect beyond an editor's own Apply is involved. Assertions name counts,
// states and identities; manuscript text is compared, never printed.

const FIXTURES_ROOT = resolve(fileURLToPath(new URL('../fixtures/model/', import.meta.url)));
const INVALID_ENVELOPE = '{invalid';
const J04_EDIT_SUFFIX = '，J-04 结果集形成后的确认编辑';
const WHOLE: ReviewRunScopeRequest = { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null };
const CHANGED: ReviewRunScopeRequest = { kind: 'changed', fromChapterBlockId: null, toChapterBlockId: null };
/** 当前选区 with no selection handed over: a frame the boundary refuses, and the store too when it is reached directly. */
const SELECTION: ReviewRunScopeRequest = { kind: 'selection', fromChapterBlockId: null, toChapterBlockId: null };
const TYPOS = TYPOS_AND_USAGE.categoryId;
const STYLE = STYLE_AND_FORMAT.categoryId;
const LITERARY = LITERARY_EXPRESSION.categoryId;
const PLOT = 'plot-consistency';
const FACTUAL = 'factual-review';
/** The authored quotation that stands nowhere: its paragraph and reason, and none of the model's words as 原文 (#1862). */
const unmatched = (finding: ReviewRunProjection['findings'][number]): boolean => finding.output === 'annotation' && finding.replacement === null && finding.quote === '' &&
  finding.quotation?.level === 'context' && finding.quotation.reason === 'not-in-text' && (finding.quotation.context ?? '').length > 0;

/** Count every relation around a preview, without reading editorial payloads. */
function previewRowCounts(): unknown {
  const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
  try { return db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all().map(row =>
    [row.name, db.prepare(`SELECT count(*) n FROM "${String(row.name).replaceAll('"', '""')}"`).get()!.n]); }
  finally { db.close(); }
}

describe('review launch options and read-only preview (#1657)', () => {
  it('waits for quiet before admitting an idle launch', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      session.owner.setBackgroundIdle(false);
      const launched = session.store.launchReviewRun({ bookId: book.bookId, clientCommandId: randomUUID(), categoryIds: [TYPOS], scope: WHOLE, startWhen: 'idle' }, launchPolicy);
      expect(launched.projection.run!.state).toBe('waiting');
      await driveLaunchedReviewRun(session.driver, launched);
      expect(session.driver.driving).toBe(false);
      let loop: Promise<void> | null = null;
      const ready = session.owner.whenBackgroundIdle().then(() => session.store.admitIdleReview(launched.projection.run!.reviewRunId,
        () => { loop = session.driver.drive(launched.projection.run!.reviewRunId); }));
      await Promise.resolve();
      expect(loop).toBeNull();
      session.owner.setBackgroundIdle(true);
      await ready; await loop;
      expect(workspace(session, book, launched.projection.run!.reviewRunId).run!.state).toBe('settled');
    });
  });

  it('keeps the existing restart refusal for an idle approval that never began', async () => {
    const first = await open('sample1-review-cross-chapter-authored');
    let book!: Book, reviewRunId!: string;
    try {
      book = await importBook(first);
      reviewRunId = first.store.launchReviewRun({ bookId: book.bookId, clientCommandId: randomUUID(), categoryIds: [TYPOS], scope: WHOLE, startWhen: 'idle' }, launchPolicy).projection.run!.reviewRunId;
    } finally { await close(first); }
    const second = await open('sample1-review-cross-chapter-authored');
    try {
      second.store.reconcileStoppedReviewCategoryRuns();
      const before = previewRowCounts();
      second.store.admitIdleReview(reviewRunId, () => { throw new Error('must not restart'); });
      expect(previewRowCounts()).toEqual(before);
      expect(workspace(second, book, reviewRunId).run!.state).toBe('failed');
    } finally { await close(second); }
  });
  const choices: import('../../src/shared/protocol.js').PlanEditsProjection[] = [
    { removedSteps: [], disallowedAdaptations: [], runBudgetCeiling: { kind: 'tokens', maxTotalTokens: 10000 } },
    { removedSteps: [], disallowedAdaptations: ['safe-retry'] },
    { removedSteps: ['assurance-sampling'], disallowedAdaptations: [] },
    { removedSteps: ['assurance-sampling'], disallowedAdaptations: ['safe-retry'], runBudgetCeiling: { kind: 'tokens', maxTotalTokens: 10000 } },
  ];
  it.each(choices.flatMap(planEdits => [[TYPOS], [TYPOS, STYLE, FACTUAL]].map(categoryIds => ({ planEdits, categoryIds }))))
    ('freezes the same options as prepared, edited and authorized review: %j', async ({ planEdits, categoryIds }) => {
      await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
        const prepared = prepare(session, book, categoryIds, WHOLE);
        const plan = session.store.inspectTaskPlan({ bookId: book.bookId, kind: 'review-run', ref: prepared.reviewRunId });
        session.store.editTaskPlan({ bookId: book.bookId, kind: 'review-run', ref: prepared.reviewRunId,
          planEnvelopeDigest: plan.edit.planEnvelopeDigest!, ...planEdits });
        const edited = workspace(session, book, prepared.reviewRunId).run!;
        session.store.authorizeReviewRun(book.bookId, edited.reviewRunId, approvals(edited));
        const expected = frozenReviewOptions(roots.dataRoot, edited.reviewRunId);
        const another = await importSample1Book(session.store, roots.codeRoot, 'sample1 启动选项');
        await pinEditorialWorkspaceProfileRevision2(session.store, another.bookId);
        const launched = session.store.launchReviewRun({ bookId: another.bookId, clientCommandId: randomUUID(), categoryIds, scope: WHOLE, planEdits }, launchPolicy);
        expect(frozenReviewOptions(roots.dataRoot, launched.projection.run!.reviewRunId)).toEqual(expected);
      });
    });
  it.each([{ categoryIds: [TYPOS] }, { categoryIds: [TYPOS, STYLE, FACTUAL] }])('previews and freezes the same category choices: %j', async ({ categoryIds }) => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      const input = { clientCommandId: randomUUID(), categoryIds, scope: WHOLE, startWhen: 'idle' as const,
        planEdits: { removedSteps: ['assurance-sampling'] as const, disallowedAdaptations: ['safe-retry'] as const,
          runBudgetCeiling: { kind: 'tokens' as const, maxTotalTokens: 10000 } } };
      const before = previewRowCounts();
      const preview = session.store.previewTaskLaunch({ bookId: book.bookId, launch: { operation: 'launchReviewRun', input } }, launchPolicy);
      expect(previewRowCounts()).toEqual(before);
      const launched = session.store.launchReviewRun({ ...input, bookId: book.bookId }, launchPolicy);
      const run = launched.projection.run!;
      expect(frozenReviewCeiling(roots.dataRoot, run.reviewRunId, 'run-synthesis')).toEqual({ kind: 'tokens', maxTotalTokens: categoryIds.length === 3 ? 30000 : 10000 });
      const plan = session.store.inspectTaskPlan({ bookId: book.bookId, kind: 'review-run', ref: run.reviewRunId });
      expect(plan.boundary.adaptable.every(entry => entry.movable === false)).toBe(true);
      expect({ ...preview, bookBrief: undefined, startReceipt: undefined }).toEqual(launchPreviewProjection(plan, frozenReviewUnits(roots.dataRoot, run.reviewRunId)));
      expect(preview.adaptations.some(line => line.endsWith('不允许'))).toBe(true);
      expect(session.store.launchReviewRun({ ...input, bookId: book.bookId }, launchPolicy).repeated).toBe(true);
      expect(() => session.store.launchReviewRun({ ...input, bookId: book.bookId, startWhen: 'now' }, launchPolicy))
        .toThrowError(expect.objectContaining({ code: 'TASK_LAUNCH_COMMAND_CHANGED' }));
    });
  });

  it('refuses ask-first identically in launch and preview before writing', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      const input = { clientCommandId: randomUUID(), categoryIds: [TYPOS], scope: WHOLE,
        planEdits: { removedSteps: [], disallowedAdaptations: [], askFirstAdaptations: ['safe-retry'] as const } };
      const before = previewRowCounts();
      const refusal = expect.objectContaining({ code: 'REVIEW_RETRY_CHOICE_UNAVAILABLE', message: '审阅暂不支持“失败时先问你”；可以选自动重试或不重试。' });
      expect(() => session.store.previewTaskLaunch({ bookId: book.bookId, launch: { operation: 'launchReviewRun', input } }, launchPolicy)).toThrowError(refusal);
      expect(() => session.store.launchReviewRun({ ...input, bookId: book.bookId }, launchPolicy)).toThrowError(refusal);
      expect(previewRowCounts()).toEqual(before);
    });
  });

  it('previews a local review without writes, keeps old options and refuses only new model options', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      const input = { bookId: book.bookId, clientCommandId: randomUUID(), categoryIds: ['local-text-check'], scope: WHOLE,
        localCheck: { punctuation: 'chinese-prose' as const, numerals: 'off' as const, publication: 'unknown' as const,
          numeralRules: [], numeralsConfirmed: false, excludedRanges: [], doubledEllipsisBlockIds: [] } };
      const before = previewRowCounts();
      const preview = session.store.previewTaskLaunch({ bookId: book.bookId, launch: { operation: 'launchReviewRun', input } }, launchPolicy);
      expect(preview.units).toBeGreaterThan(0);
      expect(previewRowCounts()).toEqual(before);
      for (const options of [{ startWhen: 'idle' as const }, { planEdits: { removedSteps: [], disallowedAdaptations: [] } },
        { planEdits: { removedSteps: [], disallowedAdaptations: [], askFirstAdaptations: ['safe-retry'] as const } }]) {
        expect(() => session.store.launchReviewRun({ ...input, ...options }, launchPolicy)).toThrowError(expect.objectContaining({
          code: 'REVIEW_LAUNCH_OPTIONS_UNAVAILABLE', message: '这次审阅不使用模型，无需选择运行选项。' }));
        expect(() => session.store.previewTaskLaunch({ bookId: book.bookId, launch: { operation: 'launchReviewRun', input: { ...input, ...options } } }, launchPolicy))
          .toThrowError(expect.objectContaining({ code: 'REVIEW_LAUNCH_OPTIONS_UNAVAILABLE' }));
        expect(previewRowCounts()).toEqual(before);
      }
      const run = session.store.launchReviewRun({ ...input, executionConfig: { modelId: 'ignored-choice' }, rememberedChoice: true, startWhen: 'when-online' }, launchPolicy).projection.run!;
      expect({ ...preview, bookBrief: undefined, startReceipt: undefined }).toEqual(launchPreviewProjection(session.store.inspectTaskPlan({ bookId: book.bookId, kind: 'review-run', ref: run.reviewRunId }), frozenReviewUnits(roots.dataRoot, run.reviewRunId)));
    });
  });
});

let roots: ServiceTestRoots;
let launchPolicy: LaunchPolicyProjection;

beforeEach(async () => {
  roots = await createSeededServiceTestRoots('ai7-service-review-runs-');
  launchPolicy = await resolveSourceCheckoutLaunchPolicy(roots.codeRoot);
  expect(launchPolicy.integrityState).toBe('verified');
});

afterEach(async () => {
  await roots.dispose();
});

// Cases whose first act is the import start from a copy of one imported sample1 store (#1621); a case that imports a second Book,
// reopens a store or tests the import itself keeps `importSample1Book` or a plain `open`.
const seeded = sample1Seed({ title: 'L2 sample1 审阅记录' });

interface Session {
  readonly store: EditorialStore;
  readonly owner: BaselineAnalysisExecutionOwner;
  readonly driver: ReviewRunDriver;
  readonly fixture: ResolvedModelFixture;
  readonly responseEntries?: Map<string, ModelFixtureEntry>;
  readonly capture?: ReturnType<typeof capturedOrdinaryExecution>;
  /** The data root was copied from the sample1 seed: `importBook` hands back its Book instead of importing. */
  readonly seeded?: boolean;
}

interface Book {
  readonly bookId: string;
  readonly manuscriptId: string;
  readonly branchId: string;
}

async function open(fixtureIdentity: string, owner?: (inner: BaselineAnalysisExecutionOwner) => ReviewRunExecutionOwner, reviewVersion?: 1 | 2, seed = false): Promise<Session> {
  const fixture = await loadModelFixture(FIXTURES_ROOT, fixtureIdentity);
  if (seed) (await seeded()).place(roots.dataRoot);
  const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot, {
    induceUnprovableReconciliation: false,
    persistLegacyReviewedDraft: false,
    induceReimportProofTamper: false,
    induceAbandonObjectRemovalFailure: false,
    interruptAfterAbandonObjectRemoval: false,
    baselineAnalysisRoute: { fixtureIdentity: fixture.identity, fixtureSha256: fixture.sha256, fixtureLineage: fixture.lineage, reviewContractVersion: reviewVersion ?? reviewFixtureContractVersion(fixture) },
  });
  const executionOwner = new BaselineAnalysisExecutionOwner({ requestGovernor, ledger: store.baselineAnalysisLedger, launchPolicy, fixture, secretResolver: { resolve: async () => null } });
  const driver = new ReviewRunDriver(store.reviewRunDriveSteps, owner === undefined ? executionOwner : owner(executionOwner));
  return { store, owner: executionOwner, driver, fixture, seeded: seed };
}

/** The service entry's own shutdown order: the loop stops first, the owner interrupts, the loop records it. */
async function close(session: Session): Promise<void> {
  const stopped = session.driver.dispose();
  await session.owner.dispose();
  await stopped;
  try { session.capture?.assertMatched(); session.store.markCleanShutdown(); } finally { session.store.close(); }
}

async function importBook(session: Session): Promise<Book> {
  if (session.seeded) {
    const { book } = await seeded();
    // Recorded here, after the session's own route connection, as before the seed: the first connection becomes the fast role's.
    recordMissingCredentialConnection(session.store, 'L2 主编辑连接');
    return { bookId: book.bookId, manuscriptId: book.manuscriptId, branchId: book.branchId };
  }
  await requireExactSample1(roots.codeRoot);
  const imported = await importSample1Book(session.store, roots.codeRoot, 'L2 sample1 审阅记录');
  await pinEditorialWorkspaceProfileRevision2(session.store, imported.bookId);
  recordMissingCredentialConnection(session.store, 'L2 主编辑连接');
  return { bookId: imported.bookId, manuscriptId: imported.manuscriptId, branchId: imported.branchId };
}

async function withSession(fixtureIdentity: string, body: (session: Session) => Promise<void>, seed = false): Promise<void> {
  const session = await open(fixtureIdentity, undefined, undefined, seed);
  try { await body(session); } finally { await close(session); }
}

async function withBook(fixtureIdentity: string, body: (session: Session, book: Book) => Promise<void>): Promise<void> {
  await withSession(fixtureIdentity, async (session) => { await body(session, await importBook(session)); }, true);
}

/** Dynamic retry stimuli are ordinary transport bytes, never mutations under an admitted fixture hash. */
async function withCapturedReviewBook(body: (session: Session, book: Book) => Promise<void>, synthesisAnswer = sample1SynthesisAnswer,
  controls: Parameters<typeof capturedOrdinaryExecution>[5] = {}): Promise<void> {
  const fixture = await loadModelFixture(FIXTURES_ROOT, 'sample1-review-contract-v2-controls');
  const responseEntries = new Map(fixture.entries);
  (await seeded()).place(roots.dataRoot);
  const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot, { baselineAnalysisRoute: null,
    induceUnprovableReconciliation: false, persistLegacyReviewedDraft: false, induceReimportProofTamper: false,
    induceAbandonObjectRemovalFailure: false, interruptAfterAbandonObjectRemoval: false });
  const base = reviewCategoryKindDefinition(TYPOS_AND_USAGE);
  const capture = capturedOrdinaryExecution(store, roots.codeRoot, roots.dataRoot, requestGovernor, (request, message) => {
    const synthesis = sample1SynthesisAnswer(message) === undefined ? undefined : synthesisAnswer(message);
    if (synthesis !== undefined) return synthesis;
    const header = parseReviewCategoryUnitMessageHeader(message);
    if (request.stage === 'units' && header?.categoryId === TYPOS) return resolveFixtureEntry(responseEntries, header.ordinal,
      base.requestDigest(header.ordinal, header.unitDigest), request.attemptIndex)?.response;
    const content = request.stage === 'assurance-sampling' ? { schema: 'ai7.analysis.assurance-sampling-result/1', dispositions: parseAssuranceSamplingListedRefs(message)
      .map((ref) => ({ ref, disposition: '成立', reason: '合成回归抽样。' })) }
      : request.stage === 'run-report-reflection' ? { schema: 'ai7.analysis.run-report-reflection-result/1', items: [] } : null;
    return content === null ? undefined : { kind: 'unit-result', text: JSON.stringify(content), usage: { inputTokens: 10, outputTokens: 5 } };
  }, controls);
  seedModelEfforts(store, 'opencode-go', { 'account-future-model': ['low', 'high'] });
  launchPolicy = capture.policy;
  const session = { store, owner: capture.owner, driver: new ReviewRunDriver(store.reviewRunDriveSteps, capture.owner), fixture, capture, responseEntries, seeded: true };
  try { await body(session, await importBook(session)); } finally { await close(session); }
}


/** The baseline analysis the leads of 情节逻辑与前后一致 come from, settled through the same owner. */
async function runBaseline(session: Session, book: Book): Promise<void> {
  let progress = session.store.createBaselineAnalysisPreparationWork(book.bookId, BASELINE_ANALYSIS_TASK_GOAL, null, launchPolicy);
  while (!progress.done) progress = session.store.advanceBaselineAnalysisPreparationWork(progress.workId!);
  const prepared = progress.projection!;
  const authorized = session.store.authorizeBaselineAnalysis(book.bookId, prepared.taskIntent!.taskIntentId, prepared.planEnvelope!.digest);
  session.owner.admitAndDispatch(authorized.dispatchRunRecordId!);
  await session.owner.whenIdle();
  expect(session.store.inspectBaselineAnalysis(book.bookId).state).toBe('settled');
}

/** 先看计划: the preparation job run to its end, one cooperative step at a time. */
function prepare(session: Session, book: Book, categoryIds: ReadonlyArray<string>, scope: ReviewRunScopeRequest): ReviewRunProjection {
  let progress = session.store.createReviewRunPreparationWork(book.bookId, categoryIds, scope, launchPolicy);
  while (!progress.done) progress = session.store.advanceReviewRunPreparationWork(progress.workId!);
  const run = progress.projection!.run!;
  expect(run.state).toBe('prepared');
  return run;
}

function approvals(run: ReviewRunProjection): Array<{ categoryId: string; planEnvelopeDigest: string }> {
  return run.categories.filter((category) => category.planEnvelopeDigest !== null)
    .map((category) => ({ categoryId: category.categoryId, planEnvelopeDigest: category.planEnvelopeDigest! }));
}

/** 授权并开始审阅: the one approval, then the drive loop to its end. */
async function authorizeAndDrive(session: Session, book: Book, run: ReviewRunProjection): Promise<ReviewRunProjection> {
  session.store.authorizeReviewRun(book.bookId, run.reviewRunId, approvals(run));
  const loop = session.driver.drive(run.reviewRunId);
  // Driven until its loop ends (Issue #434 review: a replacement waits for this).
  expect(session.driver.driving).toBe(true);
  await loop;
  expect(session.driver.driving).toBe(false);
  return workspace(session, book, run.reviewRunId).run!;
}

function workspace(session: Session, book: Book, reviewRunId: string | null = null): ReviewWorkspaceProjection {
  return session.store.inspectReviewWorkspace(book.bookId, reviewRunId);
}

function storeError(operation: () => unknown): StoreError | null {
  try { operation(); return null; } catch (error) {
    if (error instanceof StoreError) return error;
    throw error;
  }
}

function storeCode(operation: () => unknown): string { return storeError(operation)?.code ?? 'no-error'; }
function storeMessage(operation: () => unknown): string { return storeError(operation)?.message ?? ''; }

function binding(session: Session, book: Book): { manuscriptId: string; branchId: string; windowStartBlockId: string } {
  return { manuscriptId: book.manuscriptId, branchId: book.branchId, windowStartBlockId: session.store.getManuscriptWindow(book.manuscriptId, book.branchId, null).blocks[0]!.blockId };
}

/** Real writer paths in one lifecycle; only the old version and public rows are used as the oracle. */
function findingsVersionWrites(current: () => Session, book: Book): Array<{ name: string; changed?: false; write: () => unknown | Promise<unknown> }> {
  const read = () => current().store.inspectBookFindings(book.bookId, { whole: true });
  const bind = () => binding(current(), book);
  let batchMarkId = '';
  return [
    { name: 'analysis revision with gaps', write: () => runBaseline(current(), book) },
    { name: 'review materialization', write: () => authorizeAndDrive(current(), book, prepare(current(), book, [TYPOS, STYLE], WHOLE)) },
    { name: 'batch apply', write: () => {
      const marks = read().items.flatMap((row) => row.suggestion?.batchAllowed ? [row.suggestion.markId] : []);
      expect(marks.length).toBeGreaterThan(1); batchMarkId = marks[0]!;
      return current().store.applyChangeSuggestionBatch({ ...bind(), markIds: marks, clientEffectId: randomUUID() });
    } },
    { name: 'batch undo', write: () => current().store.reverseAppliedChangeSuggestion({ ...bind(), markId: batchMarkId, clientEffectId: randomUUID() }) },
    { name: 'single apply', write: () => {
      const markId = read().items.find((row) => row.suggestion !== undefined)!.suggestion!.markId;
      return current().store.applyChangeSuggestion({ ...bind(), markId, clientEffectId: randomUUID(), interaction: 'accept-and-apply', editedText: null, reason: null });
    } },
    { name: 'mark handled', write: () => {
      const markId = read().items.find((row) => row.decision?.kind === 'ignore' && row.place?.markId !== null)!.place!.markId!;
      return current().store.updateEditorialMark({ ...bind(), markId, action: 'set-status', body: null, highlightColor: null, status: 'resolved', targetKind: null, proposedText: null, rationale: null });
    } },
    { name: 'row reject', write: () => {
      const decision = read().items.find((row) => row.decision?.kind === 'reject')!.decision!;
      if (decision.kind !== 'reject') throw new Error('missing reject fixture');
      return current().store.recordChangeSuggestionDecision({ ...decision.input, clientDecisionId: randomUUID() });
    } },
    { name: 'row ignore', write: () => {
      const decision = read().items.find((row) => row.decision?.kind === 'ignore')!.decision!;
      if (decision.kind !== 'ignore') throw new Error('missing ignore fixture');
      const input = decision.input;
      return current().store.recordReviewFindingDisposition(input.bookId, input.reviewRunId, input.findingId, input.reason);
    } },
    { name: 'journal edit on suggestion words', write: () => {
      const row = read().items.find((item) => item.suggestion !== undefined)!;
      const card = current().store.getEditorialMarkCard(book.manuscriptId, book.branchId, row.suggestion!.markId);
      const window = current().store.getManuscriptWindowAt(book.manuscriptId, book.branchId, { kind: 'block', blockId: card.blockId });
      const block = window.blocks.find((item) => item.blockId === card.blockId)!;
      return current().store.flushJournalEdit({ ...bind(), clientEditId: randomUUID(), baseRevisionId: window.revisionId, blockId: card.blockId,
        baseBlockDigest: block.digest, expectedJournalSequence: window.journalSequence, fromGrapheme: card.fromGrapheme + 1, toGrapheme: card.fromGrapheme + 1, insertText: '〔改〕' });
    } },
    { name: 'new evaluation risk', write: () => {
      const record = current().store.startEvaluation(book.bookId).record!;
      return current().store.saveEvaluation({ bookId: book.bookId, recordId: record.recordId, expectedEntries: record.entries, finalize: false,
        content: { ...record.content, risks: record.content.risks.map((risk, index) => index === 0 ? { ...risk, level: 'high', statement: '合成风险', reviewed: false } : risk) } });
    } },
    { name: 'reviewed evaluation risk', write: () => {
      const record = current().store.inspectEvaluation(book.bookId, null).record!;
      return current().store.saveEvaluation({ bookId: book.bookId, recordId: record.recordId, expectedEntries: record.entries, finalize: false,
        content: { ...record.content, risks: record.content.risks.map((risk) => ({ ...risk, reviewed: true })) } });
    } },
    { name: 'another Book import', changed: false, write: () => importSample1Book(current().store, roots.codeRoot, '另一份公开样书') },
  ];
}

function expectFindingsPoll(held: BookFindingsReadProjection, read: (since?: string) => BookFindingsReadProjection, name: string, changed = true): BookFindingsReadProjection {
  const polled = read(held.version), fresh = read();
  expect(polled.unchanged, name).toBe(!changed);
  expect(polled.version, name).not.toBe(held.version);
  expect(changed ? JSON.stringify(polled.items) === JSON.stringify(fresh.items) : polled.items.length === 0, name).toBe(true);
  return fresh;
}

function workingText(session: Session, book: Book): Map<string, string> {
  return new Map(session.store.baselineAnalysisLedger.readWorkingBlocks(book.branchId).map((block) => [block.blockId, block.text] as const));
}

function replaceBlockPrefix(session: Session, book: Book, blockId: string, insertText: string, remove = 256): void {
  const window = session.store.getManuscriptWindowAt(book.manuscriptId, book.branchId, { kind: 'block', blockId });
  const block = window.blocks.find((entry) => entry.blockId === blockId)!;
  session.store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId: book.manuscriptId, branchId: book.branchId, baseRevisionId: window.revisionId,
    blockId, windowStartBlockId: window.blocks[0]!.blockId, baseBlockDigest: block.digest, expectedJournalSequence: window.journalSequence,
    fromGrapheme: 0, toGrapheme: Math.min(remove, graphemeCount(block.text)), insertText });
}

/** Words written at the end of the paragraph at `position`, as the editor's journal writes them. */
function appendToBlockAt(session: Session, book: Book, position: number, words: string): void {
  const target = session.store.baselineAnalysisLedger.readWorkingBlocks(book.branchId).find((entry) => entry.position === position)!;
  const window = session.store.getManuscriptWindowAt(book.manuscriptId, book.branchId, { kind: 'block', blockId: target.blockId });
  const block = window.blocks.find((entry) => entry.blockId === target.blockId)!;
  session.store.flushJournalEdit({
    clientEditId: randomUUID(), manuscriptId: book.manuscriptId, branchId: book.branchId, baseRevisionId: window.revisionId, blockId: block.blockId,
    windowStartBlockId: window.blocks[0]!.blockId, baseBlockDigest: block.digest, expectedJournalSequence: window.journalSequence,
    fromGrapheme: target.graphemes, toGrapheme: target.graphemes, insertText: words,
  });
}

/** 选章 of the one chapter that starts at `position`. */
function chapterScope(session: Session, book: Book, position: number): ReviewRunScopeRequest {
  const chosen = workspace(session, book).scopeOptions.chapters.chapters.find((entry) => entry.position === position)!;
  return { kind: 'chapters', fromChapterBlockId: chosen.blockId, toChapterBlockId: chosen.blockId };
}

function appendToFirstBlock(session: Session, book: Book): void {
  appendToBlockAt(session, book, 1, J04_EDIT_SUFFIX);
}

function withDatabase<T>(body: (db: DatabaseSync) => T): T {
  const db = database();
  try { return body(db); } finally { db.close(); }
}

function database(): DatabaseSync {
  return new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'));
}

/**
 * A material plan input moving under a prepared plan: the Main Editorial Role's Credential Reference is
 * re-enrolled, which every frozen plan names. Written beside the open store, as a re-enrolment would be.
 */
function reenrollCredential(): void {
  withDatabase((db) => {
    expect(db.prepare("UPDATE model_service_connections SET credential_reference = ? WHERE connection_id = 'main-editorial-deepseek-v4-pro'").run(randomUUID()).changes).toBe(1);
  });
}

/** The one owner, refusing its first hand-off as a launch without a route would. */
class RefusingFirstDispatch implements ReviewRunExecutionOwner {
  readonly #inner: BaselineAnalysisExecutionOwner;
  #refused = false;

  constructor(inner: BaselineAnalysisExecutionOwner) {
    this.#inner = inner;
  }

  admitAndDispatch(runRecordId: string, ledger: BaselineAnalysisStore): void {
    if (!this.#refused) {
      this.#refused = true;
      throw Object.assign(new Error('没有可执行的本地确定性路由。'), { code: 'EXECUTION_ROUTE_ABSENT' });
    }
    this.#inner.admitAndDispatch(runRecordId, ledger);
  }

  whenPlaceFree(): Promise<void> {
    return this.#inner.whenPlaceFree();
  }

  whenDone(runRecordId: string): Promise<void> {
    return this.#inner.whenDone(runRecordId);
  }
}

/** The one owner, holding the loop at its `gateAt`-th wait — for a place, or for a category Run — until the suite releases it. */
class GatedOwner implements ReviewRunExecutionOwner {
  readonly #inner: BaselineAnalysisExecutionOwner;
  readonly #gateAt: number;
  readonly reached: Promise<void>;
  readonly #gate: Promise<void>;
  #reach: () => void = () => {};
  #release: () => void = () => {};
  #waits = 0;

  constructor(inner: BaselineAnalysisExecutionOwner, gateAt: number) {
    this.#inner = inner;
    this.#gateAt = gateAt;
    this.reached = new Promise((resolve) => { this.#reach = resolve; });
    this.#gate = new Promise((resolve) => { this.#release = resolve; });
  }

  admitAndDispatch(runRecordId: string, ledger: BaselineAnalysisStore, options?: { resume?: boolean }): void {
    this.#inner.admitAndDispatch(runRecordId, ledger, options);
  }

  whenPlaceFree(): Promise<void> {
    return this.#wait(() => this.#inner.whenPlaceFree());
  }

  whenDone(runRecordId: string): Promise<void> {
    return this.#wait(() => this.#inner.whenDone(runRecordId));
  }

  async #wait(then: () => Promise<void>): Promise<void> {
    this.#waits += 1;
    if (this.#waits === this.#gateAt) {
      this.#reach();
      await this.#gate;
    }
    return then();
  }

  release(): void {
    this.#release();
  }
}

/**
 * The one owner with every place of its governor taken by other Books' Runs until the suite frees one (Issue #632): the loop's
 * first wait for a place holds there.
 */
class PlacesTakenOwner implements ReviewRunExecutionOwner {
  readonly #inner: BaselineAnalysisExecutionOwner;
  readonly reached: Promise<void>;
  readonly #freed: Promise<void>;
  #reach: () => void = () => {};
  #free: () => void = () => {};
  #taken = true;

  constructor(inner: BaselineAnalysisExecutionOwner) {
    this.#inner = inner;
    this.reached = new Promise((resolve) => { this.#reach = resolve; });
    this.#freed = new Promise((resolve) => { this.#free = resolve; });
  }

  get busy(): boolean {
    return this.#taken || this.#inner.busy;
  }

  admitAndDispatch(runRecordId: string, ledger: BaselineAnalysisStore): void {
    this.#inner.admitAndDispatch(runRecordId, ledger);
  }

  async whenPlaceFree(): Promise<void> {
    if (this.#taken) {
      this.#reach();
      await this.#freed;
    }
    return this.#inner.whenPlaceFree();
  }

  whenDone(runRecordId: string): Promise<void> {
    return this.#inner.whenDone(runRecordId);
  }

  free(): void {
    this.#taken = false;
    this.#free();
  }
}

function categoryEventTrail(reviewRunId: string): Array<[string, string]> {
  return withDatabase((db) => {
    return (db.prepare("SELECT category_id, state FROM review_run_category_events WHERE review_run_id = ? AND category_id <> 'run-synthesis' ORDER BY rowid").all(reviewRunId) as Array<{ category_id: string; state: string }>)
      .map((row) => [row.category_id, row.state]);
  });
}

/** Common arrangement; assertions stay at the public behavior each test names. */
async function withReviewedBook(categoryIds: ReadonlyArray<string>, body: (session: Session, book: Book, run: ReviewRunProjection) => Promise<void>): Promise<void> {
  await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
    const run = await authorizeAndDrive(session, book, prepare(session, book, categoryIds, WHOLE));
    await body(session, book, run);
  });
}

async function withBaselineBook(body: (session: Session, book: Book) => Promise<void>): Promise<void> {
  await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
    await runBaseline(session, book);
    await body(session, book);
  });
}

function selectionAt(session: Session, book: Book, from: number, to = from): ReviewRunScopeRequest {
  const blocks = session.store.baselineAnalysisLedger.readWorkingBlocks(book.branchId);
  return {
    kind: 'selection', fromChapterBlockId: blocks.find((block) => block.position === from)!.blockId,
    toChapterBlockId: blocks.find((block) => block.position === to)!.blockId
  };
}

it('repeats a completed selection review with its original categories and paragraphs (#1328)', async () => {
  await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
    const scope = selectionAt(session, book, 1);
    const original = await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], scope));
    expect(original.state).toBe('settled');
    await startQuickTasks({ tasks: [{ bookId: book.bookId, procedureId: 'repeat', repeat: { kind: 'review-run', ref: original.reviewRunId } }] }, {
      store: session.store, jobs: new CooperativeJobOwner(session.store), policy: launchPolicy, execution: session.owner,
      credentialReadiness: async () => null, connectivity: { reading: () => 'online', reachesNetwork: () => false, slotBusy: () => session.owner.busy },
      driveReview: (id) => { void session.driver.drive(id); },
    });
    const repeated = workspace(session, book).run!;
    expect(repeated.reviewRunId).not.toBe(original.reviewRunId);
    expect(repeated.categories.map((category) => category.categoryId)).toEqual([TYPOS]);
    expect(repeated.scope).toEqual(original.scope);
    expect(session.store.repeatTaskRequest(book.bookId, { kind: 'review-run', ref: repeated.reviewRunId })).toMatchObject({ scope });
  });
});

function reviewMarkCount(session: Session, book: Book): number {
  const ids = new Set<string>();
  let cursor: string | null = null;
  do {
    const window = session.store.getManuscriptWindow(book.manuscriptId, book.branchId, cursor);
    expect(window.marksTruncated).toBe(false);
    for (const mark of window.marks) if (session.store.getEditorialMarkCard(book.manuscriptId, book.branchId, mark.markId).source.origin === 'review-category') ids.add(mark.markId);
    cursor = window.nextCursor;
  } while (cursor !== null);
  return ids.size;
}

function reviewCard(session: Session, book: Book, reviewRunId: string) {
  return session.store.inspectBookTasks(book.bookId, () => null).groups.flatMap((group) => group.items)
    .find((entry) => entry.item.itemId === `review:${reviewRunId}`);
}

function selectionContext(session: Session, book: Book) {
  const blocks = session.store.baselineAnalysisLedger.readWorkingBlocks(book.branchId);
  const at = (position: number) => blocks.find((block) => block.position === position)!;
  const on = (from: string, to: string): ReviewRunScopeRequest => ({ kind: 'selection', fromChapterBlockId: from, toChapterBlockId: to });
  return { at, on };
}

/** The editor's mark actions used to arrange report versioning. */
function handleReviewFindings(session: Session, book: Book, run: ReviewRunProjection) {
  const [annotation, anotherAnnotation] = run.findings.filter((finding) => finding.categoryId === STYLE);
  const [applied, ignored] = run.findings.filter((finding) => finding.categoryId === TYPOS && finding.severity !== 'must');
  session.store.updateEditorialMark({
    ...binding(session, book), markId: annotation!.markId!, action: 'set-status', body: null,
    highlightColor: null, status: 'resolved', targetKind: null, proposedText: null, rationale: null
  });
  session.store.applyChangeSuggestion({ ...binding(session, book), markId: applied!.markId!, clientEffectId: randomUUID(), interaction: 'accept-and-apply', editedText: null, reason: null });
  return { annotation: annotation!, anotherAnnotation: anotherAnnotation!, applied: applied!, ignored: ignored! };
}

/** Place the named paragraphs beside the open store to exercise prepared-selection drift. */
function standBlocks(session: Session, book: Book, moves: ReadonlyArray<readonly [number, number]>): void {
  const blocks = session.store.baselineAnalysisLedger.readWorkingBlocks(book.branchId);
  withDatabase((db) => {
    db.exec('PRAGMA foreign_keys = OFF');
    // The paragraph read at `read` takes the order key of the one at `now` (Issue #1654: the order is the keys').
    const keyAt = new Map(blocks.map((block) => [block.position, Number((db.prepare('SELECT order_key FROM working_blocks WHERE branch_id = ? AND block_id = ?')
      .get(book.branchId, block.blockId) as { order_key: number }).order_key)] as const));
    const move = db.prepare('UPDATE working_blocks SET order_key = ? WHERE branch_id = ? AND block_id = ?');
    for (const [read] of moves) move.run(2 ** 52 + read, book.branchId, blocks.find((block) => block.position === read)!.blockId);
    for (const [read, now] of moves) move.run(keyAt.get(now)!, book.branchId, blocks.find((block) => block.position === read)!.blockId);
  });
}

async function stopBetweenCategories(): Promise<{ book: Book; reviewRunId: string }> {
  let gated = null as GatedOwner | null;
  const first = await open('sample1-review-cross-chapter-authored', (inner) => { gated = new GatedOwner(inner, 3); return gated; }, undefined, true);
  let book: Book;
  let reviewRunId: string;
  try {
    book = await importBook(first);
    const prepared = prepare(first, book, [TYPOS, STYLE], WHOLE);
    reviewRunId = prepared.reviewRunId;
    first.store.authorizeReviewRun(book.bookId, reviewRunId, approvals(prepared));
    const loop = first.driver.drive(reviewRunId);
    // Driven: the Run reads running while the loop holds it, and no second Run of the Book can be prepared.
    expect(workspace(first, book, reviewRunId).run!.state).toBe('running');
    expect(workspace(first, book).newReview.available).toBe(false);
    expect(storeCode(() => first.store.createReviewRunPreparationWork(book.bookId, [LITERARY], WHOLE, launchPolicy))).toBe('REVIEW_RUN_ACTIVE');
    // The first category is on the manuscript; the service stops before the second starts.
    await gated!.reached;
    const stopped = first.driver.dispose();
    gated!.release();
    await stopped;
    await loop;
    const stoppedRun = workspace(first, book, reviewRunId).run!;
    expect(stoppedRun.categories.map((category) => category.state)).toEqual(['settled', 'waiting']);
  } finally {
    await close(first);
  }

  return { book: book!, reviewRunId: reviewRunId! };
}

async function plantStoppedCategory(book: Book | undefined, planted: 'authorized' | 'admitted' | 'executing', earlierRuns: number) {
  // Only the first turn starts from the seed: a later turn opens the data root the earlier turns wrote, which is the point of the case.
  const first = await open('sample1-review-cross-chapter-authored', undefined, undefined, book === undefined);
  try {
    expect(withDatabase((db) => (db.prepare('SELECT COUNT(*) AS runs FROM review_runs').get() as { runs: number }).runs), 'Review Runs the earlier turns left in the store').toBe(earlierRuns);
    book ??= await importBook(first);
    const prepared = prepare(first, book, [TYPOS], WHOLE);
    const reviewRunId = prepared.reviewRunId;
    first.store.authorizeReviewRun(book.bookId, reviewRunId, approvals(prepared));
    const steps = first.store.reviewRunDriveSteps;
    const handOff = steps.start(reviewRunId, TYPOS)!;
    const runRecordId = handOff.runRecordId;
    if (planted !== 'authorized') {
      handOff.ledger.recordRunState(runRecordId, 'admitted', { detail: '已进入 AI7 调度器（单槽位）。' });
      steps.recordDispatch(reviewRunId, TYPOS, runRecordId);
    }
    if (planted === 'executing') handOff.ledger.recordRunState(runRecordId, 'executing', { detail: '正在执行。' });
    return { book, reviewRunId, runRecordId };
  } finally { await close(first); }
}

function addPagingFindings(run: ReviewRunProjection): number {
  const made = run.findings.length;
  expect(made).toBeGreaterThan(0);
  const clauseId = run.findings.find((finding) => finding.categoryId === TYPOS && finding.clauseRefs.length > 0)?.clauseRefs[0]?.clauseId ?? null;
  // Beside the findings the Run made, many more written as a materialization writes its rows: light
  // ones, so the count bounds a page, and ones as heavy as the contract lets a finding be — a whole
  // quotation, note and replacement and a cited clause — so the weight does. None became a mark.
  const light = 700;
  const heavy = 200;
  withDatabase((db) => {
    const insert = db.prepare(
      `INSERT INTO review_findings(review_run_id, finding_id, category_id, ordinal, kind_ref, severity, output, risk_point, block_id,
             from_grapheme, to_grapheme, quote, note, replacement, clause_ref, state_line, mark_id, anchor, canonical_json, sha256)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 0, 1, ?, ?, ?, ?, NULL, NULL, 'anchor-changed', '{}', ?)`,
    );
    for (let index = 0; index < light + heavy; index += 1) {
      const ordinal = made + index + 1;
      const weighty = index >= light;
      const suggestion = index % 3 !== 0;
      insert.run(
        run.reviewRunId, `rvf_${ordinal.toString(16).padStart(24, '0')}`, suggestion ? TYPOS : STYLE, ordinal,
        `rfd_${ordinal.toString(16).padStart(24, '0')}`, (['must', 'should', 'note'] as const)[index % 3]!, suggestion ? 'change-suggestion' : 'annotation',
        run.findings[0]!.blockId, weighty ? '审'.repeat(80) : '审阅页', weighty ? '说'.repeat(200) : '说明',
        suggestion ? (weighty ? '改'.repeat(200) : '改') : null, suggestion && weighty ? clauseId : null, 'f'.repeat(64),
      );
    }
  });
  const total = made + light + heavy;

  return total;
}

function findingPages(session: Session, book: Book, run: ReviewRunProjection, total: number, filters: Partial<ReviewFindingPageRequest>): ReviewWorkspaceProjection[] {
  const answers: ReviewWorkspaceProjection[] = [];
  let after: number | null = null;
  for (; ;) {
    const answer = session.store.inspectReviewWorkspace(book.bookId, run.reviewRunId, undefined, {
      findingsAfterOrdinal: after, categoryId: null, severity: null, status: null, chapterBlockId: null, ...filters,
    });
    answers.push(answer);
    expect(wireBytes(answer)).toBeLessThan(MAX_FRAME_BYTES);
    const opened = answer.run!;
    expect(opened.findings.length).toBeLessThanOrEqual(MAX_REVIEW_FINDINGS_PER_PAGE);
    // Every page counts every finding, whatever the filters (FIND-003: a filter is a view).
    expect(opened.findingCounts.pending + opened.findingCounts.handled + opened.findingCounts.ignored).toBe(total);
    if (!opened.findingsTruncated) return answers;
    expect(opened.findings.length).toBeGreaterThan(0);
    after = opened.findings.at(-1)!.ordinal;
  }
}

type Report = NonNullable<ReviewRunProjection['report']>;
async function withReportBook(body: (session: Session, book: Book, run: ReviewRunProjection, report: Report, outbox: string) => Promise<void>): Promise<void> {
  await withReviewedBook([TYPOS, STYLE], async (session, book, run) => {
    const report = session.store.generateReviewReport(book.bookId, run.reviewRunId).run!.report!;
    const outbox = join(roots.inputRoot, 'exports');
    await mkdir(outbox);
    await body(session, book, run, report, outbox);
  });
}

async function exportReport(session: Session, book: Book, report: Report, outbox: string, format: 'docx' | 'pdf' | 'markdown', fileName: string): Promise<Buffer> {
  const target = { kind: 'report' as const, reportId: report.reportId };
  const options = { ...DEFAULT_MANUSCRIPT_EXPORT_OPTIONS };
  const reviewed = await session.store.reviewManuscriptExport({ bookId: book.bookId, target, options, format }, true);
  const destination = join(outbox, fileName);
  const preparation = await session.store.prepareManuscriptExport({
    bookId: book.bookId, revisionId: reviewed.target.revisionId, target, options, reviewDigest: reviewed.reviewDigest, destination, format,
  }, true);
  expect(preparation.target.report?.reportId).toBe(report.reportId);
  const staged = await session.store.stageManuscriptExport({ bookId: book.bookId, preparationId: preparation.preparationId }, true);
  if (format === 'pdf') {
    const page = await readFile(staged.print!.pagePath, 'utf8');
    expect(page).toContain('<thead><tr><th scope="col">类别</th><th scope="col">状态</th><th scope="col">发现</th></tr></thead>');
    await writeFile(staged.print!.pdfPath, '%PDF-1.7\n% AI7 service suite stand-in\n%%EOF\n');
  } else {
    expect(staged.print).toBeNull();
  }
  const receipt = await session.store.approveManuscriptExport({ bookId: book.bookId, preparationId: preparation.preparationId }, true);
  expect(receipt).toMatchObject({ format, outcome: 'created', target: { kind: 'report', report: { version: 1 } } });
  return readFile(destination);
}

async function arrangePreferenceJudgments(session: Session, book: Book): Promise<void> {
  session.store.updateBookPeople({ bookId: book.bookId, expectedVersion: 0, authors: ['周一'], editors: ['郑三'], related: [{ roleId: 'proofreader', name: '王四' }] });
  const run = await authorizeAndDrive(session, book, prepare(session, book, [TYPOS, LITERARY], WHOLE));
  const marked = run.findings.filter((entry) => entry.categoryId === TYPOS && entry.markId !== null && entry.output === 'change-suggestion');
  // Three distinct 修改建议, each still open.
  const [kept, excluded, rejected] = marked.filter((entry, index) => marked.findIndex((other) => other.markId === entry.markId) === index && entry.status === 'pending');
  expect(kept && excluded && rejected).toBeTruthy();
  // 修改后接受 is weighted by its category (文学性与表达 3): the grapheme distance from what was proposed, and no more.
  const literary = run.findings.find((entry) => entry.categoryId === LITERARY && entry.markId !== null && entry.output === 'change-suggestion' &&
    entry.status === 'pending' && ![kept, excluded, rejected].some((other) => other!.blockId === entry.blockId))!;
  session.store.applyChangeSuggestion({ ...binding(session, book), markId: literary.markId!, clientEffectId: randomUUID(), interaction: 'accept-edited-and-apply', editedText: '〔文学改写〕', reason: null });
  expect(editCategoryWeight(LITERARY)).toBe(3);
  expect(session.store.inspectEditQualitySignals(book.bookId).categories.find((entry) => entry.categoryId === LITERARY))
    .toMatchObject({ applied: 1, surviving: 1, editVolume: 3 * graphemeEditVolume(literary.replacement!, '〔文学改写〕') });
  // 修改后接受 with a reason applies the editor's own words: each is Learning Material with an Apply target of its own.
  session.store.applyChangeSuggestion({ ...binding(session, book), markId: kept!.markId!, clientEffectId: randomUUID(), interaction: 'accept-edited-and-apply', editedText: '〔编辑改写〕', reason: '周一与王四认为按规范改' });
  session.store.applyChangeSuggestion({ ...binding(session, book), markId: excluded!.markId!, clientEffectId: randomUUID(), interaction: 'accept-edited-and-apply', editedText: '〔排除改写〕', reason: '排除的理由' });
  session.store.recordChangeSuggestionDecision({ ...binding(session, book), markId: rejected!.markId!, clientDecisionId: randomUUID(), disposition: 'rejected', editedText: null, reason: '郑三说不必改' });
  // The admitted decision's own applied text is written over; the excluded one's stands.
  const card = session.store.getEditorialMarkCard(book.manuscriptId, book.branchId, kept!.markId!);
  const window = session.store.getManuscriptWindowAt(book.manuscriptId, book.branchId, { kind: 'block', blockId: card.blockId });
  const block = window.blocks.find((entry) => entry.blockId === card.blockId)!;
  session.store.flushJournalEdit({
    clientEditId: randomUUID(), manuscriptId: book.manuscriptId, branchId: book.branchId, baseRevisionId: window.revisionId, blockId: block.blockId,
    windowStartBlockId: window.blocks[0]!.blockId, baseBlockDigest: block.digest, expectedJournalSequence: window.journalSequence,
    fromGrapheme: card.fromGrapheme, toGrapheme: card.toGrapheme, insertText: '〔再改〕'
  });
  const materials = session.store.inspectLearningMaterials(book.bookId).books[0]!.materials;
  const decide = (reason: string, choice: 'house' | 'excluded') => {
    const material = materials.find((entry) => entry.kind === 'proposal-decision' && entry.excerpt.some((line) => line.includes(reason)))!;
    session.store.decideLearningMaterial({ bookId: book.bookId, materialKey: material.materialKey, materialDigest: material.digest, expectedDecisions: 0, choice, note: null });
  };
  decide('周一与王四认为按规范改', 'house');
  decide('排除的理由', 'excluded');
  decide('郑三说不必改', 'house');
}

describe('a Review Run over the real store on exact sample1', () => {
  it('keeps change-plan redo independent of the previous series selection', async () => {
    const session = await openLayeredSelection({}, true);
    try {
      const book = await importBook(session);
      const seriesId = makeJ13Series(session.store, book.bookId);
      let progress = session.store.createReviewRunPreparationWork(book.bookId, [TYPOS], WHOLE, launchPolicy,
        null, [], null, null, seriesId);
      while (!progress.done) progress = session.store.advanceReviewRunPreparationWork(progress.workId!);
      const run = progress.projection!.run!;
      expect(run.referenceInput?.seriesId).toBe(seriesId);
      session.store.authorizeReviewRun(book.bookId, run.reviewRunId, approvals(run));
      const handoff = session.store.reviewRunDriveSteps.start(run.reviewRunId, TYPOS)!;
      session.store.reviewRunDriveSteps.recordDispatch(run.reviewRunId, TYPOS, handoff.runRecordId);
      handoff.ledger.cancelWaiting(book.bookId, run.categories[0]!.taskIntentId!);
      session.store.finishCancelledReviewRun(handoff.runRecordId);
      const redo = session.store.redoTaskRequest({ bookId: book.bookId, kind: 'review-run', ref: run.reviewRunId });
      expect(redo).toMatchObject({ redoOf: run.reviewRunId, categoryIds: [TYPOS], scope: WHOLE });
      expect(redo).not.toHaveProperty('seriesId');
    } finally { await close(session); }
  });

  it('projects current scope units and repeat inputs for references without preparing or authorizing work', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      const before = workspace(session, book, null);
      expect(before.scopeUnitCounts!.whole).toBeGreaterThan(0);
      expect(before.scopeUnitCounts!.units).toHaveLength(before.scopeUnitCounts!.whole);
      expect(before.categories.find((entry) => entry.categoryId === STYLE)?.crossChapter).toBe(true);
      expect(before.runs).toHaveLength(0);
      const prepared = prepare(session, book, [TYPOS], WHOLE);
      const shown = workspace(session, book, prepared.reviewRunId);
      expect(shown.run!.authorization).toBeNull();
      expect(shown.run!.referenceInput).toMatchObject({ categoryIds: [TYPOS], scope: WHOLE, materialIds: [] });
      expect(shown.scopeUnitCounts).toEqual(before.scopeUnitCounts);
    });
  });
  it('settles cancellation only in the Review that dispatched a shared prepared Task', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      const first = prepare(session, book, [TYPOS], WHOLE);
      const second = prepare(session, book, [TYPOS], WHOLE);
      expect(second.categories[0]!.taskIntentId).toBe(first.categories[0]!.taskIntentId);
      session.store.authorizeReviewRun(book.bookId, second.reviewRunId, approvals(second));
      const handoff = session.store.reviewRunDriveSteps.start(second.reviewRunId, TYPOS)!;
      session.store.reviewRunDriveSteps.recordDispatch(second.reviewRunId, TYPOS, handoff.runRecordId);
      handoff.ledger.cancelWaiting(book.bookId, second.categories[0]!.taskIntentId!);
      const untouched = workspace(session, book, first.reviewRunId).run!.categories;
      session.store.finishCancelledReviewRun(handoff.runRecordId);
      expect(workspace(session, book, first.reviewRunId).run!.categories).toEqual(untouched);
      expect(workspace(session, book, second.reviewRunId).run!.categories[0]!.state).toBe('interrupted');
    });
  });

  it('marks the edited first paragraph in J-16 through its current authored review fixture', async () => {
    await withBook('sample1-agent-workspace-cross-chapter', async (session, book) => {
      await runBaseline(session, book);
      appendToBlockAt(session, book, 1, '〔离开前刚写下的字〕');
      const first = session.store.baselineAnalysisLedger.readWorkingBlocks(book.branchId)[0]!;
      const definition = reviewCategoryKindDefinition({ ...PLOT_CONSISTENCY, crossChapter: {
        baseline: reviewBaselineSource(session.store.inspectBaselineAnalysis(book.bookId).resultSetRevision),
      } });
      const run = await authorizeAndDrive(session, book, prepare(session, book, [PLOT], {
        kind: 'selection', fromChapterBlockId: first.blockId, toChapterBlockId: first.blockId,
      }));
      expect(run.findings.length).toBeGreaterThan(0);
      expect(run.findings.every((finding) => finding.blockId === first.blockId && finding.markId !== null)).toBe(true);
      const category = session.store.inspectReviewCategory(book.bookId, definition);
      expect(category.resultSetRevision!.crossChapterSynthesis).toMatchObject({ state: 'closed' });
      expect(category.taskOutcome!.report!.ifRedone.state).toBe('closed');
    });
  });

  it('reconstructs a saved v1 plan under v1 even after the launch switches to current v2 fixtures (#1084)', async () => {
    const legacy = await open('review-overlap-authored');
    const book = await importBook(legacy);
    let runRecordId = '';
    let taskIntentId = '';
    let envelopeDigest = '';
    try {
      await authorizeAndDrive(legacy, book, prepare(legacy, book, [TYPOS], WHOLE));
      const projection = legacy.store.inspectReviewCategory(book.bookId, reviewCategoryKindDefinition(TYPOS_AND_USAGE, 1));
      runRecordId = projection.run!.runRecordId;
      taskIntentId = projection.taskIntent!.taskIntentId;
      envelopeDigest = projection.planEnvelope!.digest;
    } finally { await close(legacy); }
    const current = await open('sample1-review-cross-chapter-authored');
    try {
      const ledger = current.store.executionLedgerForRun(runRecordId);
      expect(ledger.definition.contractVersion).toBe('ai7.editorial-review/1');
      const retained = ledger.inspect(book.bookId);
      expect(retained.taskIntent!.taskIntentId).toBe(taskIntentId);
      expect(retained.planEnvelope!.digest).toBe(envelopeDigest);
      expect(retained.planEnvelope!.procedure?.version).toBe(1);
    } finally { await close(current); }
  }, 300_000);

  it('refuses a terminal store missing its excluded findings relation (#1084)', async () => {
    const session = await open('review-overlap-authored');
    await close(session);
    const broken = database();
    try { broken.exec('DROP TABLE review_excluded_findings'); } finally { broken.close(); }
    await expect(open('review-overlap-authored')).rejects.toMatchObject({ code: 'SCHEMA_INVALID' });
  }, 300_000);

  it('counts a safe retry and one later contract retry separately, with no third contract retry (#1084)', async () => {
    await withCapturedReviewBook( async (session, book) => {
      const entries = session.responseEntries!;
      if (!(entries instanceof Map)) throw new Error('Expected mutable authored control entries');
      for (const [key, entry] of [...session.responseEntries!]) {
        if (entry.unitOrdinal !== 1) continue;
        if (entry.attempt === 1) entries.set(key, { ...entry, response: { kind: 'adapter-failure', code: 'PROVIDER_ERROR', message: 'Synthetic before-response server failure', status: 503 } });
        if (entry.attempt === 2 && entry.response.kind === 'unit-result') {
          entries.set(key, { ...entry, response: { ...entry.response, text: INVALID_ENVELOPE } });
          entries.set(key.replace(/#2$/u, '#3'), { ...entry, attempt: 3 });
        }
      }
      await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], WHOLE));
      const projection = session.store.inspectReviewCategory(book.bookId, reviewCategoryKindDefinition(TYPOS_AND_USAGE));
      expect(projection.resultSetRevision!.gaps).toEqual([]);
      expect(projection.run!.adaptations!.map((entry) => [entry.adaptationClass, entry.attemptIndex, entry.repetition])).toEqual([
        ['safe-retry', 2, 'byte-identical'], ['contract-retry', 3, 'byte-identical'],
      ]);
    });
  }, 300_000);

  it('closes a selection review with every finding rejected and visible in the appendix (#1311)', async () => {
    await withCapturedReviewBook(async (session, book) => {
      const entries = session.responseEntries!;
      for (const [key, entry] of entries) if (entry.unitOrdinal > 0 && entry.response.kind === 'unit-result') {
        entries.set(key, { ...entry, response: { ...entry.response, text: JSON.stringify({ schema: 'ai7.editorial-review.unit-result/2',
          unitOrdinal: entry.unitOrdinal, findings: [null, { quote: '合成引文', blockOrdinal: 999, severity: 'should', note: '合成排除项' }] }) } });
      }
      const run = await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], selectionAt(session, book, 92)));
      expect(run.categories[0]!.state).toBe('settled');
      expect(run.findings).toEqual([]);
      const revision = session.store.inspectReviewCategory(book.bookId, reviewCategoryKindDefinition(TYPOS_AND_USAGE)).resultSetRevision!;
      expect(revision.units.filter((unit) => unit.state === 'closed')).toHaveLength(2);
      expect(revision.gaps.every((gap) => gap.code === 'out-of-scope')).toBe(true);
      expect(revision.excluded).toHaveLength(4);
      expect(revision.excluded.map((finding) => finding.findingIndex)).toEqual([0, 1, 0, 1]);
      expect(revision.excluded.every((finding) => finding.rawText !== undefined)).toBe(true);
    });
  }, 300_000);

  it('clips oversized notes and retains the finding as a disclosed whole-block annotation', async () => {
    await withCapturedReviewBook(async (session, book) => {
      const entries = session.responseEntries!;
      if (!(entries instanceof Map)) throw new Error('Expected mutable authored control entries');
      for (const [key, entry] of [...entries]) {
        if (entry.unitOrdinal !== 1 || entry.attempt !== 2 || entry.response.kind !== 'unit-result') continue;
        const body = JSON.parse(entry.response.text) as { findings: Array<Record<string, unknown>> };
        body.findings.at(-1)!.note = '合成说明'.repeat(20_000);
        entries.set(key, { ...entry, response: { ...entry.response, text: JSON.stringify(body) } });
      }
      const run = await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], WHOLE));
      expect(run.excludedTotal).toBe(0);
      expect(run.findings.some((finding) => unmatched(finding) && finding.note === `【未联网核查】【引文未逐字匹配】${'合成说明'.repeat(50)}`)).toBe(true);
    });
  }, 300_000);

  it('settles a second invalid envelope without a third contract retry (#1084)', async () => {
    await withCapturedReviewBook(async (session, book) => {
      const entries = session.responseEntries!;
      if (!(entries instanceof Map)) throw new Error('Expected mutable authored control entries');
      for (const [key, entry] of [...session.responseEntries!]) if (entry.unitOrdinal === 1 && entry.attempt === 2 && entry.response.kind === 'unit-result')
        entries.set(key, { ...entry, response: { ...entry.response, text: INVALID_ENVELOPE } });
      await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], WHOLE));
      const projection = session.store.inspectReviewCategory(book.bookId, reviewCategoryKindDefinition(TYPOS_AND_USAGE));
      expect(projection.run!.adaptations).toHaveLength(1);
      expect(projection.resultSetRevision!.gaps).toEqual(expect.arrayContaining([expect.objectContaining({ unitOrdinal: 1, code: 'contract-invalid' })]));
    });
  }, 300_000);

  it('keeps the contract retry and the rejected sibling on J-04\'s review-time manuscript, after all three of its first-block edits (#1084)', async () => {
    await withBook('sample1-review-contract-v2-controls', async (session, book) => {
      // J-04's own suffixes, in its order (run-j04.mjs saveEditorSuffix): its Review Run reads unit 1 with all three in place.
      for (const suffix of [J04_EDIT_SUFFIX, '，J-04 计划版本形成后的确认编辑', '，J-04 快速开始前的确认编辑']) appendToBlockAt(session, book, 1, suffix);
      const settled = await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], WHOLE));
      expect(settled.categories[0]).toMatchObject({ state: 'settled', excludedCount: 0 });
      expect(settled.findings.some(unmatched)).toBe(true);
      const projection = session.store.inspectReviewCategory(book.bookId, reviewCategoryKindDefinition(TYPOS_AND_USAGE));
      expect(projection.run!.adaptations!.map((entry) => [entry.adaptationClass, entry.unitOrdinal])).toEqual([['contract-retry', 1]]);
      expect(projection.resultSetRevision!.gaps).toEqual([]);
    });
  }, 300_000);

  it('retries one invalid v2 envelope, keeps valid siblings, and persists the visible rejected finding without a mark (#1084)', async () => {
    const session = await open('sample1-review-contract-v2-controls', undefined, undefined, true);
    const book = await importBook(session);
    let runId = '';
    try {
      const prepared = prepare(session, book, [TYPOS], WHOLE);
      const settled = await authorizeAndDrive(session, book, prepared);
      runId = settled.reviewRunId;
      expect(settled.categories[0]!.state).toBe('settled');
      expect(settled.findings.length).toBeGreaterThan(0);
      expect(settled.findings.some(unmatched)).toBe(true);
      const ledger = session.store.reviewCategoryLedger(reviewCategoryKindDefinition(TYPOS_AND_USAGE));
      const projection = ledger.inspect(book.bookId);
      expect(projection.run!.adaptations).toHaveLength(1);
      expect(projection.run!.adaptations![0]).toMatchObject({ adaptationClass: 'contract-retry', unitOrdinal: 1, attemptIndex: 2, repetition: 'byte-identical' });
      const revision = projection.resultSetRevision!;
      expect(revision.gaps).toEqual([]);
      expect(revision.units[0]!.state).toBe('closed');
      expect(revision.provenance.adaptations).toEqual({ count: 1, unitOrdinals: [1] });
      const frozen = ledger.frozenPlan(projection.taskIntent!.taskIntentId, projection.planEnvelope!.digest).components['plan-envelope'] as Record<string, unknown>;
      expect(frozen.contractIdentity).toMatchObject({ contractId: 'ai7.editorial-review', version: 2 });
      expect(projection.planEnvelope!.procedure?.version).toBe(2);
      expect(settled.excluded).toHaveLength(settled.excludedTotal!);
      expect(JSON.stringify(settled.findings)).not.toContain('合成的无效发现');
      expect(JSON.stringify(revision)).toContain('合成的无效发现');
    } finally { await close(session); }
    const reopened = await open('sample1-review-contract-v2-controls');
    try { expect(workspace(reopened, book, runId).run!.findings.some(unmatched)).toBe(true); }
    finally { await close(reopened); }
  }, 300_000);

  it('materializes an overlap-misnumbered synthetic finding at its resolved block, applies and reverses it (#1022)', async () => {
    await withSession('review-overlap-authored', async (session) => {
      const book = await importBook(session);
      // Existing admitted synthetic-evidence pattern: tester edits of a fresh sample1 lineage,
      // with only these two authored paragraphs left in its pinned working representation.
      const paragraphs = ['甲'.repeat(1200), '开头👩‍💻Ａ　Ｂ结尾'];
      for (const [index, block] of session.store.baselineAnalysisLedger.readWorkingBlocks(book.branchId).entries()) {
        const replace = (fromGrapheme: number, toGrapheme: number, insertText: string): void => {
          const window = session.store.getManuscriptWindowAt(book.manuscriptId, book.branchId, { kind: 'block', blockId: block.blockId });
          const current = window.blocks.find((entry) => entry.blockId === block.blockId)!;
          session.store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId: book.manuscriptId, branchId: book.branchId, baseRevisionId: window.revisionId, blockId: block.blockId, windowStartBlockId: window.blocks[0]!.blockId, baseBlockDigest: current.digest, expectedJournalSequence: window.journalSequence, fromGrapheme, toGrapheme, insertText });
        };
        let remaining = graphemeCount(block.text);
        while (remaining > 0) { const from = Math.max(0, remaining - 256); replace(from, remaining, ''); remaining = from; }
        const words = paragraphs[index] ?? '';
        for (let offset = 0; offset < words.length; offset += 256) replace(offset, offset, words.slice(offset, offset + 256));
      }
      const settled = await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], WHOLE));
      const category = session.store.inspectReviewCategory(book.bookId, reviewCategoryKindDefinition(TYPOS_AND_USAGE, 1));
      expect(category.planEnvelope!.procedure?.version).toBe(1);
      expect(category.resultSetRevision!.units).toHaveLength(2);
      expect(category.resultSetRevision!.gaps).toEqual([]);
      expect(category.resultSetRevision!.findingCounts).toMatchObject({ listed: 2, located: 1, excluded: 1 });
      expect(category.resultSetRevision!.excluded.map((entry) => entry.reason)).toEqual(['quote-not-found']);
      expect(category.resultSetRevision!.excluded[0]).not.toHaveProperty('sourceRange');
      expect(category.resultSetRevision!.assuranceSample.state).toBe('closed');
      expect(category.taskOutcome!.report!.ifRedone.state).toBe('closed');
      expect(settled.findings).toHaveLength(1);
      const finding = settled.findings[0]!;
      const blocks = session.store.baselineAnalysisLedger.readWorkingBlocks(book.branchId);
      expect(finding).toMatchObject({ quote: 'Ａ　Ｂ', blockId: blocks[1]!.blockId, fromGrapheme: 3, toGrapheme: 6, anchorState: 'exact', status: 'pending' });
      const card = session.store.getEditorialMarkCard(book.manuscriptId, book.branchId, finding.markId!);
      expect(card.pinnedText === 'Ａ　Ｂ').toBe(true);
      const markedWindow = session.store.getManuscriptWindowAt(book.manuscriptId, book.branchId, { kind: 'block', blockId: finding.blockId });
      expect(markedWindow.marksTruncated).toBe(false);
      expect(markedWindow.marks.map((mark) => mark.markId)).toEqual([finding.markId]);
      const applied = session.store.applyChangeSuggestion({ ...binding(session, book), markId: finding.markId!, clientEffectId: randomUUID(), interaction: 'accept-and-apply', editedText: null, reason: null });
      expect(workingText(session, book).get(finding.blockId) === '开头👩‍💻丙结尾').toBe(true);
      expect(workingText(session, book).get(blocks[0]!.blockId) === paragraphs[0]).toBe(true);
      const reversed = session.store.reverseAppliedChangeSuggestion({ ...binding(session, book), markId: finding.markId!, clientEffectId: randomUUID() });
      expect(reversed.application.reversesEffectId).toBe(applied.application.effectId);
      expect(workingText(session, book).get(finding.blockId) === paragraphs[1]).toBe(true);
      expect(workingText(session, book).get(blocks[0]!.blockId) === paragraphs[0]).toBe(true);
    });
  });
  it('quick-starts only a matching review category-set rule and records that origin on its category Runs', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      const run = prepare(session, book, [TYPOS], WHOLE);
      const input = { bookId: book.bookId, reviewRunId: run.reviewRunId };
      const plan = session.store.inspectTaskPlan({ bookId: book.bookId, kind: 'review-run', ref: run.reviewRunId });
      const runtime = { credentialReadiness: async () => null, connectivity: ALWAYS_ONLINE };
      expect((await session.store.quickStartReviewRun({ ...input, planEnvelopeDigest: plan.edit.planEnvelopeDigest!, ruleVersionId: randomUUID() }, runtime)).outcome).toBe('fell-back');
      expect(session.store.inspectReviewWorkspace(book.bookId, run.reviewRunId).run!.authorization).toBeNull();
      const rule = session.store.setDefaultExecutionRule(book.bookId, run.reviewRunId, plan.defaultRule.planEnvelopeDigest!);
      expect(rule.taskKind).toBe('review-run');
      expect((await session.store.quickStartReviewRun({ ...input, planEnvelopeDigest: plan.edit.planEnvelopeDigest!, ruleVersionId: rule.ruleVersionId }, runtime)).outcome).toBe('started');
      await session.driver.drive(run.reviewRunId);
      const category = session.store.inspectReviewCategory(book.bookId, reviewCategoryKindDefinition(TYPOS_AND_USAGE));
      expect(category.authorization).toMatchObject({ origin: 'default-execution-rule', ruleVersionId: rule.ruleVersionId });
      const other = prepare(session, book, [STYLE], WHOLE);
      const otherPlan = session.store.inspectTaskPlan({ bookId: book.bookId, kind: 'review-run', ref: other.reviewRunId });
      expect((await session.store.quickStartReviewRun({ bookId: book.bookId, reviewRunId: other.reviewRunId,
        planEnvelopeDigest: otherPlan.edit.planEnvelopeDigest!, ruleVersionId: rule.ruleVersionId }, runtime)).outcome).toBe('fell-back');
      expect(session.store.inspectReviewWorkspace(book.bookId, other.reviewRunId).run!.authorization).toBeNull();
    });
  });

  it('starts a ready Review Run plan in one action, and previews a plan whose boundary moved before dispatch (ADR 0096 §3)', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      const run = prepare(session, book, [TYPOS], WHOLE);
      const plan = session.store.inspectTaskPlan({ bookId: book.bookId, kind: 'review-run', ref: run.reviewRunId });
      const decision = oneActionStart(plan);
      expect(decision).toEqual({ kind: 'authorize', planDigests: approvals(run) });
      session.store.authorizeReviewRun(book.bookId, run.reviewRunId, decision.kind === 'authorize' ? decision.planDigests : []);
      expect(workspace(session, book, run.reviewRunId).run!.authorization).not.toBeNull();
      // The plan stays one disclosure away: the drawer reads the started Run's plan, which offers no second start.
      expect(oneActionStart(session.store.inspectTaskPlan({ bookId: book.bookId, kind: 'review-run', ref: run.reviewRunId }))).toEqual({ kind: 'preview' });

      const moved = prepare(session, book, [STYLE], WHOLE);
      reenrollCredential();
      const movedPlan = session.store.inspectTaskPlan({ bookId: book.bookId, kind: 'review-run', ref: moved.reviewRunId });
      expect(movedPlan.start.readiness).toBe('changed');
      expect(oneActionStart(movedPlan)).toEqual({ kind: 'preview' });
      expect(workspace(session, book, moved.reviewRunId).run!.authorization).toBeNull();
    });
  });


  it('cancels a preparation without writing a Run and permits only one preparation per Book', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      const pending = session.store.createReviewRunPreparationWork(book.bookId, [TYPOS, STYLE], WHOLE, launchPolicy);
      expect(pending).toMatchObject({ done: false, completed: 1, total: 4, projection: null });
      expect(storeCode(() => session.store.createReviewRunPreparationWork(book.bookId, [TYPOS], WHOLE, launchPolicy))).toBe('REVIEW_RUN_PREPARING');
      expect(session.store.cancelReviewRunPreparationWork(pending.workId!)).toBe(true);
      expect(workspace(session, book).runs).toEqual([]);
    });
  }, 300_000);

  it('prepares categories in configuration order with their exact procedures and plans', async () => {
    await withBaselineBook(async (session, book) => {
      const prepared = prepare(session, book, [LITERARY, PLOT, STYLE, TYPOS], WHOLE);
      expect(prepared.preinstalledProcedures?.map((entry) => [entry.categoryId, entry.procedure.procedureId, entry.procedure.version])).toEqual(
        [TYPOS, STYLE, PLOT, LITERARY].map((categoryId) => [categoryId, `ai7-procedure/review-${categoryId}`, categoryId === STYLE ? 3 : 2]),
      );
      expect(prepared.preinstalledProcedures?.every((entry) => /^[a-f0-9]{64}$/u.test(entry.procedure.digest))).toBe(true);
      expect(prepared).toMatchObject({ ordinal: 1, label: '第 1 次', scope: { kind: 'whole', label: '全书', selectedRange: null }, authorization: null, canContinue: false });
      expect(prepared.categories.map((category) => [category.categoryId, category.state])).toEqual([
        [TYPOS, 'prepared'], [STYLE, 'prepared'], [PLOT, 'prepared'], [LITERARY, 'prepared'],
      ]);
      const typosPlan = prepared.categories[0]!;
      expect(typosPlan.plan).toMatchObject({ units: 8, recomputed: 8, reused: 0, unreviewed: 0, budgetCeilingLabel: '未设置任务预算上限' });
      expect(typosPlan.plan!.routeLabel).toContain('sample1-review-cross-chapter-authored');
      expect(typosPlan.modeLabel).toBe('全书审阅');
      expect(prepared.categories[2]).toMatchObject({ taskIntentId: expect.any(String), planEnvelopeDigest: expect.stringMatching(/^[a-f0-9]{64}$/u), plan: { units: 8 } });
      expect(approvals(prepared).map((approval) => approval.categoryId)).toEqual([TYPOS, STYLE, PLOT, LITERARY]);
    });
  }, 300_000);

  it('materializes each reviewed category in order with exactly its located findings', async () => {
    await withBaselineBook(async (session, book) => {
      const settled = await authorizeAndDrive(session, book, prepare(session, book, [LITERARY, PLOT, STYLE, TYPOS], WHOLE));
      expect(settled).toMatchObject({ state: 'settled', stateLabel: '已完成', canContinue: false });
      expect(settled.categories.every((category) => category.state === 'settled')).toBe(true);
      expect(categoryEventTrail(settled.reviewRunId)).toEqual([
        [TYPOS, 'dispatched'], [TYPOS, 'settled'], [TYPOS, 'materialized'],
        [STYLE, 'dispatched'], [STYLE, 'settled'], [STYLE, 'materialized'],
        [PLOT, 'dispatched'], [PLOT, 'settled'], [PLOT, 'materialized'],
        [LITERARY, 'dispatched'], [LITERARY, 'settled'], [LITERARY, 'materialized'],
      ]);
      for (const input of [TYPOS_AND_USAGE, STYLE_AND_FORMAT, LITERARY_EXPRESSION]) {
        const revision = session.store.inspectReviewCategory(book.bookId, reviewCategoryKindDefinition(input)).resultSetRevision!;
        const category = settled.categories.find((candidate) => candidate.categoryId === input.categoryId)!;
        expect(category.findingsCount).toBe(revision.findings.length);
        expect(category.excludedCount).toBe(revision.excluded.length);
        expect(category.excludedCount).toBe(0);
      }
      expect(settled.categories[0]!.excludedCount).toBe(0);
      expect(settled.categories.find((category) => category.categoryId === PLOT)!.findingsCount).toBe(4);
      expect(settled.findings.length).toBe(settled.categories.reduce((sum, category) => sum + category.findingsCount, 0));
      expect(settled.findings.every((finding) => finding.markId !== null && finding.anchorState === 'exact' && finding.status === 'pending')).toBe(true);
      expect(settled.findings.map((finding) => finding.ordinal)).toEqual(settled.findings.map((_finding, index) => index + 1));
      expect(settled.findingCounts.pending).toBe(settled.findings.length);
    });
  }, 300_000);

  it('binds every materialized finding to its manuscript mark and cited basis', async () => {
    await withBaselineBook(async (session, book) => {
      const run = await authorizeAndDrive(session, book, prepare(session, book, [LITERARY, PLOT, STYLE, TYPOS], WHOLE));
      const blocks = workingText(session, book);
      for (const finding of run.findings) {
        const card = session.store.getEditorialMarkCard(book.manuscriptId, book.branchId, finding.markId!);
        expect(card.pinnedText === sliceGraphemes(blocks.get(finding.blockId)!, finding.fromGrapheme, finding.toGrapheme)).toBe(true);
        expect(card.kind).toBe(finding.output);
        expect(card.source).toMatchObject({ kind: 'ai7', origin: 'review-category', label: finding.categoryLabel, modelLabel: 'AI7 本地检查' });
        const task = run.categories.find((category) => category.categoryId === finding.categoryId)!.taskIntentId;
        expect(card.source.taskId).toBe(task);
        if (finding.output === 'change-suggestion') {
          expect(card.suggestion).toMatchObject({ proposedText: finding.replacement, rationale: finding.note });
        } else {
          expect(card.body === finding.note).toBe(true);
        }
        if (finding.clauseRefs.length > 0) expect(card.basis[0]!.label).toBe(`条款 ${finding.clauseRefs[0]!.clauseId} · ${finding.clauseRefs[0]!.documentTitle}（第 1 版）`);
      }
    });
  }, 300_000);

  it('makes the reviewed categories current in the coverage matrix', async () => {
    await withBaselineBook(async (session, book) => {
      const settled = await authorizeAndDrive(session, book, prepare(session, book, [LITERARY, PLOT, STYLE, TYPOS], WHOLE));
      const after = workspace(session, book);
      expect(after.coverage.filter((row) => row.state === 'current').map((row) => row.categoryId)).toEqual([TYPOS, STYLE, PLOT, LITERARY]);
      expect(after.coverage.find((row) => row.categoryId === TYPOS)).toMatchObject({ lastRunOrdinal: 1, changedBlocks: 0, lastReviewedRevisionLabel: 'r1' });
      expect(after.runs).toHaveLength(1);
      expect(after.runs[0]).toMatchObject({ ordinal: 1, label: '第 1 次', scopeLabel: '全书', state: 'settled', reportVersion: null });
      expect(after.runs[0]!.categoryLabels).toEqual(['错别字与规范用语', '体例与格式', '情节逻辑与前后一致', '文学性与表达改进']);
      expect(after.run!.reviewRunId).toBe(settled.reviewRunId);
    });
  }, 300_000);
  it('reads aggregate findings without writing the store or its journal', async () => {
    await withReviewedBook([TYPOS, STYLE], async (session, book, run) => {
      const databaseBytes = readFileSync(join(roots.dataRoot, 'store', 'ai7.sqlite'));
      const walBytes = readFileSync(join(roots.dataRoot, 'store', 'ai7.sqlite-wal'));
      const aggregateBefore = session.store.inspectBookFindings(book.bookId);
      const direct = aggregateBefore.items.find((item) => item.suggestion !== undefined);
      expect(direct?.suggestion).toMatchObject({ manuscriptId: run.manuscript.manuscriptId, branchId: run.manuscript.branchId, batchAllowed: true });
      expect(direct?.suggestion?.markId).toBeTruthy();
      expect(aggregateBefore.items.filter((item) => item.target.kind === 'review').length).toBe(run.findingCounts.pending);
      expect(aggregateBefore.groups.some((group) => group.category === `review:${TYPOS}`)).toBe(true);
      expect(aggregateBefore.groups.some((group) => group.category === `review:${STYLE}`)).toBe(true);
      const aggregateAgain = session.store.inspectBookFindings(book.bookId, 1);
      const whole = session.store.inspectBookFindings(book.bookId, { whole: true });
      expect(session.store.inspectBookFindings(book.bookId, { whole: true, since: whole.version })).toMatchObject({ unchanged: true, items: [] });
      expect(whole.items).toEqual(aggregateBefore.items);
      aggregateAgain.items.filter((item) => item.category === `review:${TYPOS}`);
      expect(readFileSync(join(roots.dataRoot, 'store', 'ai7.sqlite')).equals(databaseBytes)).toBe(true);
      expect(readFileSync(join(roots.dataRoot, 'store', 'ai7.sqlite-wal')).equals(walBytes)).toBe(true);
    });
  }, 300_000);

  it('derives handled finding status from the manuscript mark and Apply', async () => {
    await withReviewedBook([TYPOS, STYLE], async (session, book, run) => {
      const { annotation, applied } = handleReviewFindings(session, book, run);
      const current = workspace(session, book, run.reviewRunId).run!;
      expect(current.findings.find((finding) => finding.findingId === annotation.findingId))
        .toMatchObject({ status: 'handled', statusLabel: '已处理', statusDetail: '已标记为已处理', markStatus: 'resolved' });
      expect(current.findings.find((finding) => finding.findingId === applied.findingId))
        .toMatchObject({ status: 'handled', statusDetail: '已接受并应用', markStatus: 'applied' });
    });
  }, 300_000);

  it('never hides real-store writes from a held version, another window, or a reopened store (#1669 B1)', async () => {
    let session: Session | null = await open('sample1-review-cross-chapter-authored', undefined, undefined, true);
    try {
      const book = await importBook(session);
      const current = (): Session => session!;
      const read = (since?: string): BookFindingsReadProjection => current().store.inspectBookFindings(book.bookId, { whole: true, ...(since === undefined ? {} : { since }) });
      let held = read();
      for (const step of findingsVersionWrites(current, book)) {
        await step.write();
        held = expectFindingsPoll(held, read, step.name, step.changed !== false);
        if (step.name === 'analysis revision with gaps') expect(held.items.some((row) => row.target.kind === 'gap')).toBe(true);
      }
      const otherWindow = read();
      const decision = held.items.find((row) => row.decision?.kind === 'ignore')!.decision!;
      if (decision.kind !== 'ignore') throw new Error('missing other-window fixture');
      const input = decision.input;
      current().store.recordReviewFindingDisposition(input.bookId, input.reviewRunId, input.findingId, input.reason);
      held = expectFindingsPoll(otherWindow, read, 'other window ignore');
      expect(held.items.some((row) => row.id === input.findingId)).toBe(false);
      await close(session); session = null;
      session = await open('sample1-review-cross-chapter-authored');
      expectFindingsPoll(held, read, 'reopened store');
    } finally { if (session !== null) await close(session); }
  }, 300_000);

  it('merges repeated suggestions newest first and closes their shared mark with one decision (#1669)', async () => {
    await withReviewedBook([TYPOS, STYLE], async (session, book, first) => {
      const second = await authorizeAndDrive(session, book, prepare(session, book, [TYPOS, STYLE], WHOLE));
      const third = await authorizeAndDrive(session, book, prepare(session, book, [TYPOS, STYLE], WHOLE));
      const merged = session.store.inspectBookFindings(book.bookId, { whole: true });
      const pending = third.findings.filter((finding) => finding.status === 'pending');
      expect(merged.total).toBe(pending.length);
      expect(merged.items.every((item) => item.place?.reviewRunId === third.reviewRunId)).toBe(true);
      expect(merged.groups.reduce((sum, group) => sum + group.count, 0)).toBe(merged.total);
      const ignored = merged.items.find((item) => item.decision?.kind === 'ignore')!;
      const input = ignored.decision!.input;
      if (!('findingId' in input)) throw new Error('missing ignore input');
      session.store.recordReviewFindingDisposition(input.bookId, input.reviewRunId, input.findingId, input.reason);
      const after = session.store.inspectBookFindings(book.bookId, { whole: true, since: merged.version });
      expect(after).toMatchObject({ unchanged: false, total: merged.total - 1 });
      expect(after.items.some((item) => item.id === ignored.id)).toBe(false);
      for (const run of [first, second, third]) expect(workspace(session, book, run.reviewRunId).run!.findings.find((finding) => finding.markId === ignored.place!.markId)?.status).toBe('ignored');
      expect(session.store.inspectEditorialLearning({ signalOffset: 0, itemOffset: 0 }).signals.filter((signal) => signal.kind === 'review-finding-ignored')).toHaveLength(1);
      const repeated = storeError(() => session.store.recordReviewFindingDisposition(input.bookId, input.reviewRunId, input.findingId, input.reason));
      expect(repeated).toMatchObject({ code: 'REVIEW_FINDING_NOT_PENDING', message: '这条发现已经忽略过。' });
    });
  }, 300_000);

  it('carries the review card place, existing reject input and filtered batch sentences (#1669)', async () => {
    await withReviewedBook([TYPOS, STYLE], async (session, book, run) => {
      const read = (filters = {}) => session.store.inspectBookFindings(book.bookId, { whole: true, filters });
      const whole = read();
      for (const row of whole.items) {
        const finding = run.findings.find((entry) => entry.findingId === row.id)!;
        expect(row.place).toEqual({ manuscriptId: book.manuscriptId, branchId: book.branchId, reviewRunId: run.reviewRunId,
          ordinal: finding.ordinal, blockId: finding.blockId, markId: finding.markId, blockExists: finding.blockPosition !== null });
      }
      const count = whole.items.filter((item) => item.suggestion?.batchAllowed).length;
      expect(whole.batch).toEqual({ count, sentence: `将把所列 ${count} 条修改建议写入稿件。` });
      for (const filters of [{ category: `review:${TYPOS}` }, { severity: '必须处理' }]) {
        const filtered = read(filters);
        expect(filtered.groups).toEqual(whole.groups);
        expect(filtered.batch.count).toBe(filtered.items.filter((item) => item.suggestion?.batchAllowed).length);
        expect(filtered.batch.sentence).toBe(filtered.batch.count ? `将把当前筛选下的 ${filtered.batch.count} 条修改建议写入稿件。` : null);
      }
      expect(read({ category: `review:${STYLE}` }).batch).toEqual({ count: 0, sentence: null });
      const reject = whole.items.find((item) => item.decision?.kind === 'reject')!.decision!;
      if (reject.kind !== 'reject') throw new Error('missing reject input');
      session.store.recordChangeSuggestionDecision({ ...reject.input, clientDecisionId: randomUUID() });
      expect(read().total).toBe(whole.total - 1);
    });
  }, 300_000);

  it('does one finding-view read per Run instead of every workspace on every aggregate page (#1669)', async () => {
    await withReviewedBook([TYPOS, STYLE], async (session, book, first) => {
      const second = await authorizeAndDrive(session, book, prepare(session, book, [TYPOS, STYLE], WHOLE));
      const third = await authorizeAndDrive(session, book, prepare(session, book, [TYPOS, STYLE], WHOLE));
      const workspaceSpy = vi.spyOn(session.store, 'inspectReviewWorkspace');
      const querySpy = vi.spyOn(StatementSync.prototype, 'all');
      try {
        const oldRead = () => [third, second, first].flatMap((identity) => {
          const findings = [];
          let after: number | null = null;
          for (;;) {
            const run: ReviewRunProjection = session.store.inspectReviewWorkspace(book.bookId, identity.reviewRunId, undefined,
              { findingsAfterOrdinal: after, categoryId: null, severity: null, status: null, chapterBlockId: null }).run!;
            findings.push(...run.findings.filter((finding) => finding.status === 'pending'));
            if (!run.findingsTruncated || run.findings.length === 0) return findings;
            after = run.findings.at(-1)!.ordinal;
          }
        });
        let offset = 0, total = 0;
        do { total = oldRead().length; offset += 40; } while (offset < total);
        const oldCalls = workspaceSpy.mock.calls.length;
        querySpy.mockClear(); workspaceSpy.mockClear();
        const merged = session.store.inspectBookFindings(book.bookId, { whole: true });
        const findingReads = () => querySpy.mock.contexts.filter(statement => statement instanceof StatementSync && /FROM review_findings f\s+LEFT JOIN editorial_marks em/u.test(statement.sourceSQL)).length;
        expect(findingReads()).toBe(3);
        expect(workspaceSpy).not.toHaveBeenCalled();
        console.info(`FINDINGS_COST/${JSON.stringify({ legacyWorkspaceReads: oldCalls, mergedFindingReads: findingReads() })}`);
        expect(oldCalls).toBeGreaterThanOrEqual(findingReads());
        querySpy.mockClear();
        expect(session.store.inspectBookFindings(book.bookId, { whole: true, since: merged.version })).toMatchObject({ unchanged: true, items: [] });
        expect(findingReads()).toBe(0);
      } finally { querySpy.mockRestore(); workspaceSpy.mockRestore(); }
    });
  }, 300_000);

  it('keeps no-mark findings distinct across Runs as in the report (#1669)', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      const original = session.store.baselineAnalysisLedger.readWorkingBlocks(book.branchId).filter((block) => block.kind === 'paragraph');
      const steps = session.store.reviewRunDriveSteps;
      const driver = new ReviewRunDriver({ ...steps, write: (runId, categoryId) => {
        if (categoryId === TYPOS) for (const block of original) replaceBlockPrefix(session, book, block.blockId, '〔编辑改稿〕');
        steps.write(runId, categoryId);
      } }, session.owner);
      const runs: ReviewRunProjection[] = [];
      try {
        for (let index = 0; index < 2; index++) {
          const prepared = prepare(session, book, [TYPOS], WHOLE);
          session.store.authorizeReviewRun(book.bookId, prepared.reviewRunId, approvals(prepared));
          await driver.drive(prepared.reviewRunId);
          runs.push(workspace(session, book, prepared.reviewRunId).run!);
          for (const block of original) replaceBlockPrefix(session, book, block.blockId, sliceGraphemes(block.text, 0, 256), graphemeCount('〔编辑改稿〕'));
        }
      } finally { await driver.dispose(); }
      const finding = runs[0]!.findings.find((entry) => entry.markId === null)!;
      expect(finding).toBeDefined();
      const other = runs[1]!.findings.find((entry) => entry.categoryId === finding.categoryId && entry.blockId === finding.blockId && entry.quote === finding.quote && entry.replacement === finding.replacement)!;
      expect(other.markId).toBeNull();
      expect(other.findingId).not.toBe(finding.findingId);
      const before = session.store.inspectBookFindings(book.bookId, { whole: true });
      expect(before.items.filter((row) => row.id === finding.findingId || row.id === other.findingId)).toHaveLength(2);
      const reviewed = await session.store.reviewManuscriptExport({ bookId: book.bookId, target: { kind: 'book-review-report' }, options: DEFAULT_MANUSCRIPT_EXPORT_OPTIONS, format: 'docx' }, true);
      await mkdir(roots.inputRoot, { recursive: true });
      await session.store.prepareManuscriptExport({ bookId: book.bookId, revisionId: reviewed.target.revisionId, target: { kind: 'report', reportId: reviewed.target.report!.reportId },
        options: DEFAULT_MANUSCRIPT_EXPORT_OPTIONS, reviewDigest: reviewed.reviewDigest, destination: join(roots.inputRoot, 'no-mark-report.docx'), format: 'docx' }, true);
      expect(workspace(session, book, runs[1]!.reviewRunId).run!.report!.record.totals!.pending).toBe(before.total);
      const row = before.items.find((entry) => entry.id === finding.findingId)!;
      expect(row.place).toMatchObject({ markId: null, blockExists: true });
      expect(row.decision?.kind).toBe('ignore');
      session.store.recordReviewFindingDisposition(book.bookId, runs[0]!.reviewRunId, finding.findingId, '编辑决定忽略');
      expect(session.store.inspectBookFindings(book.bookId, { whole: true, since: before.version }).items.some((entry) => entry.id === finding.findingId)).toBe(false);
      expect(workspace(session, book, runs[0]!.reviewRunId).run!.findings.find((entry) => entry.findingId === finding.findingId)!.status).toBe('ignored');
      expect(workspace(session, book, runs[1]!.reviewRunId).run!.findings.find((entry) => entry.findingId === other.findingId)!.status).toBe('pending');
      expect(session.store.inspectBookFindings(book.bookId, { whole: true }).items.some((entry) => entry.id === other.findingId)).toBe(true);
      expect(session.store.inspectEditorialLearning({ signalOffset: 0, itemOffset: 0 }).signals.filter((signal) => signal.kind === 'review-finding-ignored')).toHaveLength(1);
    });
  }, 300_000);

  it('carries the review card place and rejects with a stale window start after a paragraph join (#1669, #1754)', async () => {
    await withReviewedBook([TYPOS, STYLE], async (session, book, run) => {
      const blocks = session.store.baselineAnalysisLedger.readWorkingBlocks(book.branchId);
      const finding = run.findings.find((entry) => {
        const index = blocks.findIndex((block) => block.blockId === entry.blockId);
        return entry.output === 'change-suggestion' && index > 0 && blocks[index]!.kind === 'paragraph' && blocks[index - 1]!.kind === 'paragraph';
      })!;
      expect(finding).toBeDefined();
      const previous = blocks[blocks.findIndex((block) => block.blockId === finding.blockId) - 1]!;
      const window = session.store.getManuscriptWindowAt(book.manuscriptId, book.branchId, { kind: 'block', blockId: previous.blockId });
      const removed = window.blocks.find((block) => block.blockId === finding.blockId)!;
      session.store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId: book.manuscriptId, branchId: book.branchId, baseRevisionId: window.revisionId,
        blockId: previous.blockId, windowStartBlockId: window.blocks[0]!.blockId, baseBlockDigest: previous.digest, expectedJournalSequence: window.journalSequence,
        fromGrapheme: previous.graphemes, toGrapheme: previous.graphemes, insertText: '',
        structure: { kind: 'merge', mergedBlockId: finding.blockId, mergedBlockDigest: removed.digest } });
      const card = workspace(session, book, run.reviewRunId).run!.findings.find((entry) => entry.findingId === finding.findingId)!;
      expect(card.blockId).toBe(previous.blockId);
      expect(card.blockPosition).toBe(previous.position);
      const row = session.store.inspectBookFindings(book.bookId, { whole: true }).items.find((entry) => entry.id === finding.findingId)!;
      expect(row.place).toMatchObject({ blockId: card.blockId, blockExists: true, ordinal: card.ordinal });
      expect(row.decision?.kind).toBe('reject');
      const decision = row.decision;
      if (decision?.kind !== 'reject') throw new Error('missing current-block reject input');
      expect(decision.input.windowStartBlockId).toBe(previous.blockId);
      const stale = { ...decision.input, windowStartBlockId: removed.blockId, clientDecisionId: randomUUID() };
      const rejected = session.store.recordChangeSuggestionDecision(stale).card;
      expect(rejected?.blockId).toBe(previous.blockId);
      expect(rejected?.status).toBe('resolved');
      expect(rejected?.suggestion?.decision?.disposition).toBe('rejected');
      const retried = session.store.recordChangeSuggestionDecision(stale).card;
      expect(retried?.suggestion?.decision?.decisionId).toBe(rejected?.suggestion?.decision?.decisionId);
      const settled = workspace(session, book, run.reviewRunId).run!.findings.find((entry) => entry.findingId === finding.findingId);
      expect(settled?.status).toBe('handled');
    });
  }, 300_000);

  it('ignores a pending finding with its reason and one bound Quality Signal', async () => {
    await withReviewedBook([TYPOS, STYLE], async (session, book, run) => {
      const reviewRunId = run.reviewRunId;
      const { applied, ignored } = handleReviewFindings(session, book, run);
      expect(storeCode(() => session.store.recordReviewFindingDisposition(book.bookId, reviewRunId, ignored!.findingId, '   '))).toBe('REVIEW_REASON_REQUIRED');
      expect(storeCode(() => session.store.recordReviewFindingDisposition(book.bookId, reviewRunId, ignored!.findingId, '字'.repeat(501)))).toBe('REVIEW_REASON_TOO_LONG');
      expect(storeCode(() => session.store.recordReviewFindingDisposition(book.bookId, reviewRunId, applied!.findingId, '已经应用'))).toBe('REVIEW_FINDING_NOT_PENDING');
      const reason = '作者坚持保留这一写法，出版社体例允许。';
      const current = session.store.recordReviewFindingDisposition(book.bookId, reviewRunId, ignored!.findingId, `  ${reason}  `).run!;
      const aggregateAfter = session.store.inspectBookFindings(book.bookId);
      expect(aggregateAfter.items.some((item) => item.id === ignored!.findingId)).toBe(false);
      expect(aggregateAfter.items.filter((item) => item.target.kind === 'review').length).toBe(current.findingCounts.pending);
      expect(current.findings.find((finding) => finding.findingId === ignored.findingId)).toMatchObject({ status: 'ignored', statusLabel: '已忽略', ignoreReason: reason, markStatus: 'removed' });
      expect(storeCode(() => session.store.recordReviewFindingDisposition(book.bookId, reviewRunId, ignored!.findingId, reason))).toBe('REVIEW_FINDING_NOT_PENDING');
      expect(storeCode(() => session.store.getEditorialMarkCard(book.manuscriptId, book.branchId, ignored!.markId!))).toBe('MARK_NOT_FOUND');
      expect(current.findingCounts).toMatchObject({ handled: 2, ignored: 1, pending: current.findings.length - 3 });
      const signals = session.store.inspectEditorialLearning({ signalOffset: 0, itemOffset: 0 }).signals
        .filter((signal) => signal.kind === 'review-finding-ignored');
      expect(signals).toHaveLength(1);
      expect(signals[0]).toMatchObject({ kind: 'review-finding-ignored', source: { bookId: book.bookId, reviewRunId,
        findingId: ignored.findingId, markId: ignored.markId } });
      const materials = session.store.inspectLearningMaterials(book.bookId).books[0]!.materials;
      expect(materials.filter((material) => material.kind === 'review-disposition')).toHaveLength(1);
      expect(materials.find((material) => material.kind === 'review-disposition'))
        .toMatchObject({ target: { kind: 'review', bookId: book.bookId, reviewRunId, findingId: ignored.findingId }, excerpt: expect.arrayContaining([`你忽略了这条发现 · 原因：${reason}`]) });
    });
  }, 300_000);


  it('versions the recorded Report over current finding statuses without rewriting its first version', async () => {
    await withReviewedBook([TYPOS, STYLE], async (session, book, run) => {
      const reviewRunId = run.reviewRunId;
      const { anotherAnnotation, ignored } = handleReviewFindings(session, book, run);
      session.store.recordReviewFindingDisposition(book.bookId, reviewRunId, ignored.findingId, '保留体例');
      const must = run.findings.filter((finding) => finding.severity === 'must');
      expect(must.length).toBeGreaterThan(0);
      const first = session.store.generateReviewReport(book.bookId, reviewRunId).run!;
      expect(first.reportVersions.map((version) => version.version)).toEqual([1]);
      const report = first.report!;
      expect([report.record.overview.title, report.record.mustItems.title, report.record.categorySummaries.title, report.record.appendix.title])
        .toEqual(['概览表', '必须处理的事项', '各类别摘要', '附录']);
      expect(report.record.mustItems.items.map((item) => item.findingId).sort()).toEqual(must.map((finding) => finding.findingId).sort());
      expect(report.record.mustItems.items.every((item) => graphemeCount(item.quote) <= 80 && item.locationLabel.startsWith('内容块 '))).toBe(true);
      expect(report.record.overview.rows.find((row) => row.categoryId === TYPOS)!.counts).toMatchObject({ handled: 1, ignored: 1 });
      expect(report.record.schema).toBe('ai7.review.report/2');
      expect(report.record.statistics!.total).toBe(report.record.overview.rows.reduce((total, row) => total + row.counts.must + row.counts.should + row.counts.note, 0));
      expect(report.record.statistics!.rows.every((row) => /^(章节 \d+（内容块 \d+(–\d+)?）|章节之外|内容块已不在当前稿件中)$/u.test(row.label))).toBe(true);
      expect(report.record.findings!.omitted).toBe(0);
      expect(new Set(report.record.findings!.entries.flatMap((entry) => entry.findingIds)).size).toBe(report.record.statistics!.total);
      expect(report.record.appendix.categories.map((category) => [category.categoryId, category.procedure.version, category.guidelineDocuments[0]!.version]))
        .toEqual([[TYPOS, '1', '1'], [STYLE, '2', '1']]);
      expect(report.record.appendix.categories[0]!.adapterPin).toMatchObject({ route: 'ai7-local-deterministic', fixtureIdentity: 'sample1-review-cross-chapter-authored' });
      expect(report.record.appendix.configuration.digest).toBe(first.configurationDigest);
      session.store.updateEditorialMark({
        ...binding(session, book), markId: anotherAnnotation!.markId!, action: 'set-status', body: null, highlightColor: null, status: 'resolved',
        targetKind: null, proposedText: null, rationale: null,
      });
      const second = session.store.generateReviewReport(book.bookId, reviewRunId).run!;
      expect(second.reportVersions.map((version) => version.version)).toEqual([1, 2]);
      expect(second.reportVersions[0]!.digest).toBe(report.digest);
      expect(second.report!.version).toBe(2);
      expect(second.report!.record.overview.rows.find((row) => row.categoryId === STYLE)!.counts.handled).toBe(2);
      expect(workspace(session, book).runs[0]!.reportVersion).toBe(2);
    });
  }, 300_000);
  it('follows a finding\'s 修改建议 into the new version its conflict saved, and reads that version, never 已转为修改建议 (Issue #57)', async () => {
    await withReviewedBook([TYPOS], async (session, book, run) => {
      const finding = run.findings.find((candidate) => candidate.output === 'change-suggestion' && candidate.status === 'pending' && candidate.markId !== null)!;
      expect(finding).toBeDefined();
      const card = session.store.getEditorialMarkCard(book.manuscriptId, book.branchId, finding.markId!);
      // The editor types inside the words the finding's suggestion replaces: 原文已变, a suggestion conflict.
      const at = session.store.getManuscriptWindowAt(book.manuscriptId, book.branchId, { kind: 'block', blockId: card.blockId });
      const block = at.blocks.find((candidate) => candidate.blockId === card.blockId)!;
      session.store.flushJournalEdit({
        clientEditId: randomUUID(), manuscriptId: book.manuscriptId, branchId: book.branchId, baseRevisionId: at.revisionId, blockId: card.blockId,
        windowStartBlockId: at.blocks[0]!.blockId, baseBlockDigest: block.digest, expectedJournalSequence: at.journalSequence,
        fromGrapheme: card.fromGrapheme + 1, toGrapheme: card.fromGrapheme + 1, insertText: '〔改〕',
      });
      const conflict = session.store.inspectProposalConflict({ manuscriptId: book.manuscriptId, branchId: book.branchId, markId: finding.markId! });
      const draft = session.store.saveProposalConflictDraft({
        manuscriptId: book.manuscriptId, branchId: book.branchId, markId: finding.markId!, basisDigest: conflict.basisDigest,
        units: conflict.units.map((unit) => (unit.kind === 'same' ? { resolution: null, text: null } : { resolution: 'proposed', text: null })),
      });
      const saved = session.store.resolveProposalConflict({
        manuscriptId: book.manuscriptId, branchId: book.branchId, markId: finding.markId!, basisDigest: conflict.basisDigest,
        outcome: 'new-version', draftOrdinal: draft.draft.ordinal,
      });
      const read = (): typeof finding => workspace(session, book, run.reviewRunId).run!.findings.find((candidate) => candidate.findingId === finding.findingId)!;
      // The finding is the new version's: still pending, on the words it stands on now, and reached by its mark.
      expect(read()).toMatchObject({ status: 'pending', statusDetail: '待处理', markId: saved.newMarkId, markStatus: 'open', anchorState: 'exact' });
      expect(storeMessage(() => session.store.recordReviewFindingDisposition(book.bookId, run.reviewRunId, finding.findingId, '不再需要')))
        .toBe('这条发现已在稿件上保存为新的修改建议版本，请在稿件上处理它。');
      session.store.applyChangeSuggestion({ ...binding(session, book), markId: saved.newMarkId!, clientEffectId: randomUUID(), interaction: 'accept-and-apply', editedText: null, reason: null });
      expect(read()).toMatchObject({ status: 'handled', statusDetail: '已接受并应用', markId: saved.newMarkId, markStatus: 'applied' });
    });
  }, 300_000);

  it('reads 选章 by the analysis units of a manuscript without headings, and keeps only the leads anchored there', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      await runBaseline(session, book);
      const ready = workspace(session, book);
      // The leads read the baseline's whole result, never only the changed chapters.
      expect(ready.categories.find((category) => category.categoryId === PLOT)!.scopes.changed).toEqual({ available: false, unavailableReason: NEVER_REVIEWED_REASON });
      const options = ready.scopeOptions.chapters;
      // sample1 carries no heading styles, so its chapters are the analysis units every category reads by.
      expect(options).toMatchObject({ available: true, basis: 'analysis-units' });
      expect(options.chapters.map((chapter) => [chapter.position, chapter.endPosition])).toEqual([[1, 15], [16, 25], [26, 43], [44, 59], [60, 68], [69, 75], [76, 92], [93, 97]]);
      const scope: ReviewRunScopeRequest = { kind: 'chapters', fromChapterBlockId: options.chapters[1]!.blockId, toChapterBlockId: options.chapters[2]!.blockId };
      // Chapters out of order are no range at all.
      expect(storeCode(() => session.store.createReviewRunPreparationWork(book.bookId, [LITERARY], { ...scope, fromChapterBlockId: options.chapters[2]!.blockId, toChapterBlockId: options.chapters[1]!.blockId }, launchPolicy)))
        .toBe('REVIEW_SCOPE_INVALID');

      const prepared = prepare(session, book, [PLOT, LITERARY], scope);
      expect(prepared.scope).toEqual({ kind: 'chapters', label: '选章 · 段落 16–43', selectedRange: { startPosition: 16, endPosition: 43 }, selection: null });
      const literaryPlan = prepared.categories.find((category) => category.categoryId === LITERARY)!;
      expect(literaryPlan.modeLabel).toBe('所选范围审阅');
      expect(literaryPlan.plan!.unreviewed).toBeGreaterThan(0);
      expect(literaryPlan.plan!.recomputed + literaryPlan.plan!.unreviewed).toBe(8);

      const run = await authorizeAndDrive(session, book, prepared);
      expect(run.state).toBe('settled');
      // A range review's findings are the ones of the units it read, and nothing outside them.
      const revision = session.store.inspectReviewCategory(book.bookId, reviewCategoryKindDefinition(LITERARY_EXPRESSION));
      const read = new Set(revision.resultSetRevision!.lineage.filter((unit) => unit.kind === 'recomputed').flatMap((unit) => {
        const manifestUnit = revision.coverageManifest!.units[unit.unitOrdinal - 1]!;
        return [...manifestUnit.overlapBlockIds, ...manifestUnit.blockIds];
      }));
      const literary = run.findings.filter((finding) => finding.categoryId === LITERARY);
      expect(literary.length).toBeGreaterThan(0);
      expect(literary.every((finding) => read.has(finding.blockId))).toBe(true);
      // Current plot findings come from the read units plus the one grounded synthesis, within the chosen chapters.
      const leads = run.findings.filter((finding) => finding.categoryId === PLOT);
      expect(leads.map((finding) => finding.blockPosition).sort((left, right) => left! - right!)).toEqual([21, 28, 29]);
      expect(leads.every((finding) => finding.blockPosition! >= 16 && finding.blockPosition! <= 43)).toBe(true);
      // Each finding names the chapter it falls in, for the 章 filter.
      expect(run.findings.every((finding) => options.chapters.some((chapter) => chapter.blockId === finding.chapterBlockId))).toBe(true);
    });
  }, 300_000);


  it('previews the selection context and the paragraph alone to be marked (#423)', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      const { at, on } = selectionContext(session, book);
      const twenty = at(20);
      const first = prepare(session, book, [TYPOS], on(twenty.blockId, twenty.blockId));
      expect(first.scope).toEqual({
        kind: 'selection',
        label: '当前选区 · 段落 20–20',
        selectedRange: { startPosition: 20, endPosition: 20 },
        selection: { fromBlockId: twenty.blockId, toBlockId: twenty.blockId },
      });
      expect(first.categories[0]).toMatchObject({ modeLabel: '所选范围审阅' });
      const card = (reviewRunId: string): unknown => session.store.inspectBookTasks(book.bookId, () => null).groups.flatMap((group) => group.items)
        .find((entry) => entry.item.itemId === `review:${reviewRunId}`)?.item.object;
      expect(card(first.reviewRunId)).toEqual({ kind: 'review', ordinal: 1, onSelection: true });
      const plan = session.store.inspectTaskPlan({ bookId: book.bookId, kind: 'review-run', ref: first.reviewRunId });
      expect(plan.goal.sentence).toBe('按 1 类审阅所选段落：错别字与规范用语');
      expect(plan.scope.process).toMatch(/^《.+》第 20–20 段 · \d+ 字 · 1 个类别；读取 段落 15–43 作为上下文，只在所选段落上标出发现$/u);
      expect(plan.scope.notRead).toMatch(/^段落 15–43以外的正文；/u);
      expect(plan.notDo.editorial).toEqual(expect.arrayContaining(['不读段落 15–43以外的正文', '不在所选段落以外标出发现：所读范围里别处的发现只计数，不标在稿件上']));
      expect(plan.notDo.editorial).not.toContain('不读所选范围以外的正文');
    });
  }, 300_000);

  it('marks only selected paragraphs and counts outside findings without granting coverage (#423)', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      const { at, on } = selectionContext(session, book);
      const twenty = at(20), twentyOne = at(21);
      const first = prepare(session, book, [TYPOS], on(twenty.blockId, twenty.blockId));
      const empty = await authorizeAndDrive(session, book, first);
      expect(empty.state).toBe('settled');
      const revision = session.store.inspectReviewCategory(book.bookId, reviewCategoryKindDefinition(TYPOS_AND_USAGE));
      const recomputed = revision.resultSetRevision!.lineage.filter((unit) => unit.kind === 'recomputed').map((unit) => revision.coverageManifest!.units[unit.unitOrdinal - 1]!);
      expect(recomputed.map((unit) => [unit.startPosition, unit.endPosition])).toEqual([[16, 25], [26, 43]]);
      expect(empty.findings).toEqual([]);
      expect(empty.categories[0]?.stateLabel).toBe('已完成 · 本次无新发现');
      expect(empty.categories[0]!.detail).toBe('已形成 0 条发现：0 条在稿件上；所选范围外另有 5 处，未标记。');
      expect(selectionExcludedLine(2, ['检索引用未精确取文', '检索引用未精确取文'])).toBe('所读范围内另有 2 条发现未采用，列在排除附录中：检索引用未精确取文');
      expect(workspace(session, book).coverage.find((row) => row.categoryId === TYPOS)).toMatchObject({ state: 'never', lastRunOrdinal: null });
      expect(selectionOutsideLine(2)).toBe('所选范围外另有 2 处，未标记');
      expect(reviewCard(session, book, first.reviewRunId)!.item.object).toEqual({ kind: 'review', ordinal: 1, onSelection: true });
      expect(reviewMarkCount(session, book)).toBe(0);
      const second = await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], on(twentyOne.blockId, twentyOne.blockId)));
      expect(second.categories[0]?.stateLabel).toBe('已完成 · 发现可处理');
      expect(second.findings.map((finding) => [finding.blockId, finding.blockPosition, finding.markId !== null])).toEqual([[twentyOne.blockId, 21, true]]);
      expect(second.categories[0]!.detail).toBe('已形成 1 条发现：1 条在稿件上；所选范围外另有 4 处，未标记。');
      expect(reviewMarkCount(session, book)).toBe(1);
    });
  }, 300_000);

  it('anchors a baseline lead on the selected side of its finding (#423)', async () => {
    await withBaselineBook(async (session, book) => {
      const { at, on } = selectionContext(session, book);
      const twentyNine = at(29);
      const leads = await authorizeAndDrive(session, book, prepare(session, book, [PLOT], on(twentyNine.blockId, twentyNine.blockId)));
      expect(leads.findings.map((finding) => [finding.categoryId, finding.blockId, finding.blockPosition])).toEqual([[PLOT, twentyNine.blockId, 29]]);
      const twentyEight = at(28);
      const sides = await authorizeAndDrive(session, book, prepare(session, book, [PLOT], on(twentyEight.blockId, twentyEight.blockId)));
      expect(sides.findings.map((finding) => [finding.blockId, finding.blockPosition, finding.markId !== null])).toEqual([[twentyEight.blockId, 28, true]]);
    });
  }, 300_000);

  it('names a whole-manuscript Run on its task card without a selection', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      const whole = prepare(session, book, [STYLE], WHOLE);
      expect(whole.scope.selection).toBeNull();
      expect(reviewCard(session, book, whole.reviewRunId)!.item.object).toEqual({ kind: 'review', ordinal: 1 });
    });
  }, 300_000);

  it('takes no review from a 当前选区 Run: 只审改动过的章 waits for a chapter review, and what it left off is marked by the next Run in scope (Issue #423 review, P1-2, P1-3, P3-1)', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      const blocks = session.store.baselineAnalysisLedger.readWorkingBlocks(book.branchId);
      const twenty = blocks.find((block) => block.position === 20)!;
      const selection = await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], { kind: 'selection', fromChapterBlockId: twenty.blockId, toChapterBlockId: twenty.blockId }));
      expect(selection.findings).toEqual([]);
      expect(workspace(session, book).coverage.find((row) => row.categoryId === TYPOS)).toMatchObject({ state: 'never' });
      // After a selection Run alone, the category has reviewed no chapter: 只审改动过的章 is refused as on a Book never reviewed.
      appendToFirstBlock(session, book);
      const scopes = workspace(session, book).categories.find((category) => category.categoryId === TYPOS)!.scopes;
      expect(scopes.changed).toEqual({ available: false, unavailableReason: NEVER_REVIEWED_REASON });
      expect(storeMessage(() => session.store.createReviewRunPreparationWork(book.bookId, [TYPOS], CHANGED, launchPolicy))).toContain(NEVER_REVIEWED_REASON);

      // A 选章 of 内容块 44–59 reads its chapter and the next, whose context it supplies, and marks what it finds there; the typos
      // the selection Run left off on 15 and 21 lie outside its chapters and wait for a Run whose scope holds them.
      const chapters = workspace(session, book).scopeOptions.chapters.chapters;
      const fortyFour = chapters.find((chapter) => chapter.position === 44)!;
      const chosen = await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], { kind: 'chapters', fromChapterBlockId: fortyFour.blockId, toChapterBlockId: fortyFour.blockId }));
      expect(chosen.findings.map((finding) => finding.blockPosition).sort((left, right) => Number(left) - Number(right))).toEqual([56, 64]);
      expect(chosen.categories[0]!.detail).toBe('已形成 2 条发现：2 条在稿件上。');

      // The whole manuscript reviewed, then written in again: 只审改动过的章 is offered, reads what changed, and the category is current
      // with every typo on the manuscript, each once.
      const whole = await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], WHOLE));
      expect(whole.findings.map((finding) => [finding.blockPosition, finding.markId !== null]).sort((left, right) => Number(left[0]) - Number(right[0])))
        .toEqual(expect.arrayContaining([[10, true], [15, true], [21, true], [56, true], [64, true]]));
      expect(whole.findings).toHaveLength(8);
      const pinnedRepeated = whole.findings.find((finding) => finding.quote === '古怪' && finding.replacement === '奇怪')!;
      expect(pinnedRepeated.note).not.toContain('锚点不唯一');
      const repeatedText = workingText(session, book).get(pinnedRepeated.blockId)!;
      const second = repeatedText.indexOf('古怪', repeatedText.indexOf('古怪') + 2);
      expect(pinnedRepeated.fromGrapheme).toBe([...new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(repeatedText.slice(0, second))].length);
      for (const finding of whole.findings.filter((finding) => !finding.note.startsWith('【引文未逐字匹配】'))) {
        const text = workingText(session, book).get(finding.blockId)!;
        const slice = [...new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(text)].slice(finding.fromGrapheme, finding.toGrapheme).map((part) => part.segment).join('');
        expect(finding.quote).toBe(slice);
      }

      expect(whole.findings.filter((finding) => finding.output === 'annotation').map((finding) => finding.quotation!.level).sort()).toEqual(['candidates', 'context']);
      expect(whole.findings.filter((finding) => finding.note.includes('锚点不唯一'))).toEqual([
        expect.objectContaining({ quote: '古怪', output: 'annotation', replacement: null, note: expect.stringMatching(/^【锚点不唯一】.*改为「奇异」/u) }),
      ]);
      const firstMarks = new Map(chosen.findings.map((finding) => [finding.quote, finding.markId] as const));
      expect(whole.findings.filter((finding) => firstMarks.has(finding.quote)).every((finding) => finding.markId === firstMarks.get(finding.quote))).toBe(true);
      appendToFirstBlock(session, book);
      const synced = await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], CHANGED));
      expect(synced.state).toBe('settled');
      expect(workspace(session, book).coverage.find((row) => row.categoryId === TYPOS)).toMatchObject({ state: 'current', lastRunOrdinal: 4 });
      expect(reviewMarkCount(session, book)).toBe(8);
    });
  }, 300_000);

  it('measures 只审改动过的章 from no 当前选区 Run: after one, an edit made before it is never carried as unchanged (Issue #423 final review, P1-4)', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      const blocks = session.store.baselineAnalysisLedger.readWorkingBlocks(book.branchId);
      const twenty = blocks.find((block) => block.position === 20)!;
      const row = () => workspace(session, book).coverage.find((entry) => entry.categoryId === TYPOS)!;
      await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], WHOLE));
      // An edit at 内容块 56 after the whole review: the category needs reviewing again.
      appendToBlockAt(session, book, 56, '的的');
      expect(row()).toMatchObject({ state: 'needs-review' });
      // A 审阅这段 elsewhere, then another edit: the selection Run is no base for 只审改动过的章, which is refused with why, and the
      // matrix still says the category needs reviewing — it never reads 当前 over the edit at 56.
      await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], { kind: 'selection', fromChapterBlockId: twenty.blockId, toChapterBlockId: twenty.blockId }));
      appendToFirstBlock(session, book);
      const scopes = workspace(session, book).categories.find((category) => category.categoryId === TYPOS)!.scopes;
      expect(scopes.changed).toEqual({ available: false, unavailableReason: SELECTION_BASE_REASON });
      expect(storeMessage(() => session.store.createReviewRunPreparationWork(book.bookId, [TYPOS], CHANGED, launchPolicy))).toContain(SELECTION_BASE_REASON);
      expect(row()).toMatchObject({ state: 'needs-review' });
      // 审阅全书 reads the edit at 56 again; after it, 只审改动过的章 is the editor's again.
      const whole = await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], WHOLE));
      expect(whole.state).toBe('settled');
      expect(row()).toMatchObject({ state: 'current' });
      appendToFirstBlock(session, book);
      expect(workspace(session, book).categories.find((category) => category.categoryId === TYPOS)!.scopes.changed).toEqual({ available: true, unavailableReason: null });
    });
  }, 300_000);

  it('measures 只审改动过的章 per chapter from the latest Run that read it: an edit a 选章 left unread is read, never carried as unchanged (Issue #709)', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      // sample1's eight chapters are its eight units: 1–15, 16–25, 26–43, 44–59, 60–68, 69–75, 76–92 and 93–97.
      const row = () => workspace(session, book).coverage.find((entry) => entry.categoryId === TYPOS)!;
      const changedScope = () => workspace(session, book).categories.find((category) => category.categoryId === TYPOS)!.scopes.changed;
      const reusePlan = () => session.store.inspectReviewCategory(book.bookId, reviewCategoryKindDefinition(TYPOS_AND_USAGE)).update!.reusePlan!;
      await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], WHOLE));
      // Chapter A (16–25) is edited inside, then a 选章 of chapter B (44–59) reads B and the chapter its context runs into.
      appendToBlockAt(session, book, 20, '的的');
      const chosen = prepare(session, book, [TYPOS], chapterScope(session, book, 44));
      expect(chosen.categories[0]!.plan).toMatchObject({ recomputed: 2, reused: 5, unreviewed: 1 });
      expect(await authorizeAndDrive(session, book, chosen)).toMatchObject({ state: 'settled' });
      // The 选章's revision is current, and still chapter A's edit was never read: the category needs reviewing, the edited
      // block is counted, and 只审改动过的章 is offered for it.
      expect(row()).toMatchObject({ state: 'needs-review', lastRunOrdinal: 2, changedBlocks: 1 });
      expect(changedScope()).toEqual({ available: true, unavailableReason: null });
      // Chapter C (76–92) is edited too: 只审改动过的章 reads A and C, and reuses every other chapter.
      appendToBlockAt(session, book, 80, '的的');
      expect(row()).toMatchObject({ state: 'needs-review', changedBlocks: 2 });
      const synced = prepare(session, book, [TYPOS], CHANGED);
      expect(synced.categories[0]).toMatchObject({ modeLabel: '只审改动过的章', plan: { recomputed: 2, reused: 6, unreviewed: 0 } });
      expect(reusePlan().units.filter((unit) => unit.disposition === 'recomputed').map((unit) => [unit.startPosition, unit.reason]))
        .toEqual([[16, 'no-compatible-predecessor'], [76, 'no-compatible-predecessor']]);
      expect(await authorizeAndDrive(session, book, synced)).toMatchObject({ state: 'settled' });
      expect(row()).toMatchObject({ state: 'current', lastRunOrdinal: 3, changedBlocks: 0 });
      expect(changedScope().available).toBe(false);
    });
  }, 300_000);

  it('finds the Run that last read an edited chapter however many 选章 left it unread since, and reads it with nothing edited after them (Issue #709)', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      const reusePlan = () => session.store.inspectReviewCategory(book.bookId, reviewCategoryKindDefinition(TYPOS_AND_USAGE)).update!.reusePlan!;
      await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], WHOLE));
      appendToBlockAt(session, book, 20, '的的');
      await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], chapterScope(session, book, 44)));
      await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], chapterScope(session, book, 76)));
      // The latest revision is current; 只审改动过的章 still reads chapter 16–25, whose edit the whole review is the last to have read.
      expect(workspace(session, book).coverage.find((entry) => entry.categoryId === TYPOS)).toMatchObject({ state: 'needs-review', changedBlocks: 1 });
      const synced = prepare(session, book, [TYPOS], CHANGED);
      expect(synced.categories[0]!.plan).toMatchObject({ recomputed: 1, reused: 7, unreviewed: 0 });
      expect(reusePlan().units.filter((unit) => unit.disposition === 'recomputed').map((unit) => unit.startPosition)).toEqual([16]);
      expect(await authorizeAndDrive(session, book, synced)).toMatchObject({ state: 'settled' });
      expect(workspace(session, book).coverage.find((entry) => entry.categoryId === TYPOS)).toMatchObject({ state: 'current', changedBlocks: 0 });
    });
  }, 300_000);

  it('reads 需复审 for exactly what 只审改动过的章 reads again, and keeps a failed read a gap across a later 选章, which 只审改动过的章 retries (#711 review P2-1; Issue #716)', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      const row = () => workspace(session, book).coverage.find((entry) => entry.categoryId === TYPOS)!;
      const changedScope = () => workspace(session, book).categories.find((category) => category.categoryId === TYPOS)!.scopes.changed;
      const inspect = () => session.store.inspectReviewCategory(book.bookId, reviewCategoryKindDefinition(TYPOS_AND_USAGE));
      const gaps = () => inspect().resultSetRevision!.gaps.map((gap) => [gap.startPosition, gap.code, gap.reason]);
      // A read that failed: edited before the category's first review, chapter 16–25 is not one the fixture answers, so 审阅全书
      // leaves it a failed gap.
      appendToBlockAt(session, book, 20, '的的');
      expect(await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], WHOLE))).toMatchObject({ state: 'settled' });
      expect(gaps().map(([position, code]) => [position, code])).toEqual([[16, 'adapter-failure']]);
      // A 选章 elsewhere, and another after it, carry it as the gap it is — never relabelled out of scope — so coverage keeps
      // 「1 处缺口」. Nothing changed since: the matrix reads 当前 with no changed block, and 只审改动过的章 is not offered.
      for (const position of [44, 76]) {
        const chosen = prepare(session, book, [TYPOS], chapterScope(session, book, position));
        expect(chosen.categories[0]!.plan).toMatchObject({ unreviewed: 1 });
        expect(inspect().update!.reusePlan!.units.filter((unit) => unit.disposition === 'unreviewed').map((unit) => [unit.startPosition, unit.reason]))
          .toEqual([[16, 'predecessor-gap']]);
        await authorizeAndDrive(session, book, chosen);
        expect(gaps()).toEqual([[16, 'not-attempted', CARRIED_GAP_REASON]]);
        // The carrying Run itself ends 已完成 · 保留缺口: the carried gap is a gap of the Run, as every gap but `out-of-scope` is
        // (Issue #727 item 1), so a later filter that let `not-attempted` through as complete could not pass here.
        expect(inspect().taskOutcome).toMatchObject({ classification: 'completed-with-gaps' });
        expect(inspect().resultSetRevision!.coverage).toMatchObject({ gapCount: 1, label: expect.stringContaining('1 处缺口') });
        expect(row()).toMatchObject({ state: 'current', changedBlocks: 0, unavailableReason: null });
        expect(changedScope().available).toBe(false);
      }
      // An edit in another chapter makes the latest revision stale — that, not the walk, is what moves the row to 需复审 — and
      // 只审改动过的章 then retries the carried gap the way it retries any predecessor gap, beside the edited chapter.
      appendToBlockAt(session, book, 80, '的的');
      expect(row()).toMatchObject({ state: 'needs-review', changedBlocks: 1 });
      expect(changedScope()).toEqual({ available: true, unavailableReason: null });
      const synced = prepare(session, book, [TYPOS], CHANGED);
      expect(inspect().update!.reusePlan!.units.filter((unit) => unit.disposition === 'recomputed').map((unit) => [unit.startPosition, unit.reason]))
        .toEqual([[16, 'predecessor-gap'], [76, 'no-compatible-predecessor']]);
      await authorizeAndDrive(session, book, synced);
      // Both were read: the fixture answers neither edited chapter, so each is a read that failed, not a carry.
      expect(gaps().map(([position, code]) => [position, code])).toEqual([[16, 'adapter-failure'], [76, 'adapter-failure']]);
    });
  }, 300_000);

  it('keeps completed coverage when a 选章 under a new 规范文件 contract closes no units (#711 review P2-1, #1307)', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      const row = () => workspace(session, book).coverage.find((entry) => entry.categoryId === TYPOS)!;
      await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], WHOLE));
      const path = join(roots.inputRoot, '本社文字规范.txt');
      await writeFile(path, ['本社文字规范', '', '1. 指出错字、别字、多字与漏字，给出改正后的文字。', '2. 指出成分残缺与搭配不当，给出通顺的改法。'].join('\n'));
      const preview = await session.store.previewReviewGuidelineVersion('ai7-builtin/typos-and-usage', path);
      session.store.importReviewGuidelineVersion(preview.previewId);
      // The new contract reuses none of the old reading. This fixture cannot answer it, so the failed Run must not
      // replace completed coverage or count its unreviewed chapters as manuscript changes (#1307).
      const chosen = prepare(session, book, [TYPOS], chapterScope(session, book, 44));
      expect(chosen.categories[0]!.plan).toMatchObject({ reused: 0, unreviewed: 6 });
      // Inherited at integration-24: no fixture response was authored for this new guideline contract.
      const failed = await authorizeAndDrive(session, book, chosen);
      expect(failed.state).toBe('failed');
      expect(failed.categories[0]!.state).toBe('failed');
      expect(session.store.inspectTaskPlan({ bookId: book.bookId, kind: 'review-run', ref: failed.reviewRunId }).relaunch)
        .toMatchObject({ operation: 'launchReviewRun', cancelsFirst: null, summary: ['重新开始一项新任务，已完成的内容不会带入。'] });
      const projection = session.store.inspectReviewCategory(book.bookId, reviewCategoryKindDefinition(TYPOS_AND_USAGE));
      expect(projection.run!.transitions.some((entry) => entry.detail?.includes('确定性夹具没有该单元与请求摘要对应的响应'))).toBe(true);
      expect(row()).toMatchObject({ state: 'current', lastRunOrdinal: 1, changedBlocks: 0 });
      expect(workspace(session, book).categories.find((category) => category.categoryId === TYPOS)!.scopes.changed.available).toBe(false);
    });
  }, 300_000);

  it('reads an edited chapter no Run has read, across a 选章: never-read chapters stay unreviewed only until they are edited (#711 review P3-2)', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      const row = () => workspace(session, book).coverage.find((entry) => entry.categoryId === TYPOS)!;
      await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], chapterScope(session, book, 44)));
      appendToBlockAt(session, book, 20, '的的');
      await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], chapterScope(session, book, 76)));
      expect(row()).toMatchObject({ state: 'needs-review', changedBlocks: 1 });
      prepare(session, book, [TYPOS], CHANGED);
      const plan = session.store.inspectReviewCategory(book.bookId, reviewCategoryKindDefinition(TYPOS_AND_USAGE)).update!.reusePlan!;
      expect(plan.units.filter((unit) => unit.disposition === 'recomputed').map((unit) => unit.startPosition)).toEqual([16]);
      expect(plan.units.filter((unit) => unit.disposition === 'unreviewed').map((unit) => unit.startPosition)).toEqual([1, 26, 69]);
    });
  }, 300_000);

  it('walks the chain once per latest revision, however often the 审阅 screen reads it, and shares that walk between plan, gate and matrix (#711 review P2-2)', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      const ledger = session.store.reviewCategoryLedger(reviewCategoryKindDefinition(TYPOS_AND_USAGE));
      await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], WHOLE));
      appendToBlockAt(session, book, 20, '的的');
      for (const position of [44, 76, 44, 76]) await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], chapterScope(session, book, position)));
      const before = ledger.unreadWalksComputed;
      // The first read after the last Run walks once — the plan's gate and the matrix both read that one walk ...
      expect(workspace(session, book).coverage.find((entry) => entry.categoryId === TYPOS)).toMatchObject({ state: 'needs-review', changedBlocks: 1 });
      expect(ledger.unreadWalksComputed - before).toBeLessThanOrEqual(1);
      const walked = ledger.unreadWalksComputed;
      // ... and the poll's reads walk no more.
      for (let read = 0; read < 10; read += 1) workspace(session, book);
      session.store.inspectReviewCategory(book.bookId, reviewCategoryKindDefinition(TYPOS_AND_USAGE));
      expect(ledger.unreadWalksComputed).toBe(walked);
      // A new revision is walked once more.
      appendToBlockAt(session, book, 80, '的的');
      await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], CHANGED));
      for (let read = 0; read < 5; read += 1) workspace(session, book);
      expect(ledger.unreadWalksComputed - walked).toBe(1);
    });
  }, 300_000);

  it('reads each revision of the chain from SQLite once — one per Run while the ledger lives, and the whole chain once more after a reopen (Issue #727)', async () => {
    const definition = reviewCategoryKindDefinition(TYPOS_AND_USAGE);
    let book: Book;
    await withSession('sample1-review-cross-chapter-authored', async (first) => {
      book = await importBook(first);
      const ledger = first.store.reviewCategoryLedger(definition);
      await authorizeAndDrive(first, book, prepare(first, book, [TYPOS], WHOLE));
      // Chapter 16–25 edited and never read since keeps the walk going to the chain's first Run at every 选章: each Run's walk
      // reads its own new revision from SQLite and finds every earlier one kept.
      appendToBlockAt(first, book, 20, '的的');
      for (const position of [44, 76, 44, 76, 44]) await authorizeAndDrive(first, book, prepare(first, book, [TYPOS], chapterScope(first, book, position)));
      expect(first.store.inspectReviewCategory(book.bookId, definition).resultSetRevision).toMatchObject({ ordinal: 6 });
      expect(ledger.chainRevisionsRead).toBe(6);
      for (let read = 0; read < 5; read += 1) workspace(first, book);
      expect(ledger.chainRevisionsRead).toBe(6);
    }, true);
    // Opened again, the first read walks the chain cold — six reads, one a revision — and the poll's reads walk no more.
    await withSession('sample1-review-cross-chapter-authored', async (second) => {
      const ledger = second.store.reviewCategoryLedger(definition);
      expect(workspace(second, book!).coverage.find((entry) => entry.categoryId === TYPOS)).toMatchObject({ state: 'needs-review', changedBlocks: 1 });
      expect(ledger.chainRevisionsRead).toBe(6);
      for (let read = 0; read < 5; read += 1) workspace(second, book!);
      expect(ledger.chainRevisionsRead).toBe(6);
      await authorizeAndDrive(second, book!, prepare(second, book!, [TYPOS], chapterScope(second, book!, 76)));
      workspace(second, book!);
      expect(ledger.chainRevisionsRead).toBe(7);
    });
  }, 300_000);

  it('stops the walk at an earlier record it cannot read and says so, keeps the category, and asks a plan that no longer derives to be prepared again (#711 review P3-3, P3-4)', async () => {
    let book: Book;
    let reviewRunId: string;
    await withSession('sample1-review-cross-chapter-authored', async (first) => {
      book = await importBook(first);
      await authorizeAndDrive(first, book, prepare(first, book, [TYPOS], WHOLE));
      appendToBlockAt(first, book, 20, '的的');
      await authorizeAndDrive(first, book, prepare(first, book, [TYPOS], chapterScope(first, book, 44)));
      // 只审改动过的章 prepared after an edit at 80, not yet approved: it reads chapters 16–25 and 76–92 again.
      appendToBlockAt(first, book, 80, '的的');
      const synced = prepare(first, book, [TYPOS], CHANGED);
      expect(synced.categories[0]!.plan).toMatchObject({ recomputed: 2, unreviewed: 0 });
      reviewRunId = synced.reviewRunId;
    }, true);
    // The 全书's revision record is damaged beside the closed store: its coverage manifest no longer matches the digest it names.
    withDatabase((db) => {
      db.exec('DROP TRIGGER analysis_result_set_revisions_no_update');
      expect(db.prepare(`UPDATE analysis_result_set_revisions SET coverage_manifest_sha256 = ? WHERE ordinal = 1 AND result_set_id IN (
        SELECT result_set_id FROM analysis_result_sets WHERE kind = ?)`).run('f'.repeat(64), reviewCategoryKindDefinition(TYPOS_AND_USAGE).kind).changes).toBe(1);
      db.exec(ANALYSIS_LEDGER_TRIGGER_SQL['analysis_result_set_revisions_no_update']!);
    });
    await withSession('sample1-review-cross-chapter-authored', async (second) => {
      const read = workspace(second, book!);
      // The category stays on the screen; the walk stops at the record it cannot read, leaves what it had not settled
      // unread, and the row says what could not be checked.
      expect(read.categories.find((category) => category.categoryId === TYPOS)).toMatchObject({ available: true, unavailableReason: null });
      expect(read.coverage.find((entry) => entry.categoryId === TYPOS)).toMatchObject({ state: 'needs-review', changedBlocks: 1, unavailableReason: UNREAD_WALK_CUT_NOTE });
      // The plan prepared before no longer derives: it is never approved, and says to prepare again.
      expect(second.store.inspectReviewCategory(book!.bookId, reviewCategoryKindDefinition(TYPOS_AND_USAGE)).actions.canAuthorize).toBe(false);
      const stale = workspace(second, book!, reviewRunId!).run!;
      expect(storeMessage(() => second.store.authorizeReviewRun(book!.bookId, reviewRunId!, approvals(stale))))
        .toBe('「错别字与规范用语」的计划已经变化；请重新准备这次审阅。');
      // Prepared again, with nothing else moved, it is a new Task over the chain as it now reads — chapter 76–92 alone — and
      // its plan can be approved.
      const again = prepare(second, book!, [TYPOS], CHANGED);
      expect(again.categories[0]!.taskIntentId).not.toBe(stale.categories[0]!.taskIntentId);
      expect(again.categories[0]!.plan).toMatchObject({ recomputed: 1 });
      expect(second.store.inspectReviewCategory(book!.bookId, reviewCategoryKindDefinition(TYPOS_AND_USAGE)).actions.canAuthorize).toBe(true);
    });
  }, 300_000);

  it('leaves a chapter no Run has read unreviewed under 只审改动过的章, through any number of 选章 (Issue #709)', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      const row = () => workspace(session, book).coverage.find((entry) => entry.categoryId === TYPOS)!;
      const reusePlan = () => session.store.inspectReviewCategory(book.bookId, reviewCategoryKindDefinition(TYPOS_AND_USAGE)).update!.reusePlan!;
      // Two 选章, the first starting the category: 44–59 with 60–68, then 76–92 with 93–97. Chapters 1–43 and 69–75 were never read.
      await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], chapterScope(session, book, 44)));
      await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], chapterScope(session, book, 76)));
      expect(row()).toMatchObject({ state: 'current', changedBlocks: 0 });
      // An edit in a chapter a 选章 read: 只审改动过的章 reads that chapter alone and widens to no chapter nobody asked about.
      appendToBlockAt(session, book, 80, '的的');
      expect(row()).toMatchObject({ state: 'needs-review', changedBlocks: 1 });
      const synced = prepare(session, book, [TYPOS], CHANGED);
      expect(synced.categories[0]!.plan).toMatchObject({ recomputed: 1, reused: 3, unreviewed: 4 });
      expect(reusePlan().units.filter((unit) => unit.disposition === 'unreviewed').map((unit) => unit.startPosition)).toEqual([1, 16, 26, 69]);
    });
  }, 300_000);

  it('reviews a moved single-paragraph selection by its stable identity (#423)', async () => {
    await withBaselineBook(async (session, book) => {
      const { at, on } = selectionContext(session, book);

      const shifted = prepare(session, book, [PLOT], on(at(29).blockId, at(29).blockId));
      standBlocks(session, book, [[29, 28], [28, 29]]);
      const moved = await authorizeAndDrive(session, book, shifted);
      expect(moved.findings.map((finding) => [finding.categoryId, finding.blockId, finding.blockPosition])).toEqual([[PLOT, at(29).blockId, 28]]);
      standBlocks(session, book, [[29, 29], [28, 28]]);
    });
  }, 300_000);

  it('refuses a prepared selection whose paragraph was removed (#423)', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      const { at, on } = selectionContext(session, book);

      const gone = prepare(session, book, [TYPOS], on(at(30).blockId, at(30).blockId));
      withDatabase((db) => {
        db.exec('PRAGMA foreign_keys = OFF');
        db.prepare('DELETE FROM working_blocks WHERE branch_id = ? AND block_id = ?').run(book.branchId, at(30).blockId);
      });
      expect(session.store.inspectTaskPlan({ bookId: book.bookId, kind: 'review-run', ref: gone.reviewRunId }).drift?.reasons).toContain(SELECTION_MOVED_REASON);
      expect(storeMessage(() => session.store.authorizeReviewRun(book.bookId, gone.reviewRunId, approvals(gone)))).toBe(SELECTION_MOVED_REASON);
    });
  }, 300_000);

  it('refuses reversed selection ends and starts after their order is restored (#423)', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      const { at, on } = selectionContext(session, book);

      const pair = prepare(session, book, [TYPOS], on(at(40).blockId, at(41).blockId));
      standBlocks(session, book, [[40, 41], [41, 40]]);
      expect(storeCode(() => session.store.authorizeReviewRun(book.bookId, pair.reviewRunId, approvals(pair)))).toBe('REVIEW_PLAN_CHANGED');
      standBlocks(session, book, [[40, 41], [41, 40]]);
      expect(session.store.inspectTaskPlan({ bookId: book.bookId, kind: 'review-run', ref: pair.reviewRunId }).drift).toBeNull();
      session.store.authorizeReviewRun(book.bookId, pair.reviewRunId, approvals(pair));
      const loop = session.driver.drive(pair.reviewRunId);
      expect(reviewCard(session, book, pair.reviewRunId)!.item).toMatchObject({ state: 'review-running', object: { kind: 'review', ordinal: 1, onSelection: true } });
      await loop;
    });
  }, 300_000);

  it('reviews only what changed, names the marks it already made again, and moves the coverage matrix with the manuscript', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      const first = await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], WHOLE));
      expect(workspace(session, book).coverage.find((row) => row.categoryId === TYPOS)).toMatchObject({ state: 'current', lastRunOrdinal: 1, changedBlocks: 0 });

      appendToFirstBlock(session, book);
      const edited = workspace(session, book);
      expect(edited.coverage.find((row) => row.categoryId === TYPOS)).toMatchObject({ state: 'needs-review', stateLabel: '需复审', lastRunOrdinal: 1, changedBlocks: 1 });
      // What each category can read of the changed chapters: a reviewed one can, a never-reviewed one says why, the leads never do.
      const scopes = (categoryId: string) => edited.categories.find((category) => category.categoryId === categoryId)!.scopes;
      expect(scopes(TYPOS).changed).toEqual({ available: true, unavailableReason: null });
      expect(scopes(STYLE).changed).toEqual({ available: false, unavailableReason: NEVER_REVIEWED_REASON });
      expect(scopes(PLOT).changed).toEqual({ available: false, unavailableReason: NEVER_REVIEWED_REASON });
      // A selection 就这段发起任务… hands over (Issue #423, S77b) reads as 选章 does; the sheet itself holds none.
      expect(scopes(TYPOS).selection).toEqual({ available: true, unavailableReason: null });
      expect(scopes(PLOT).selection).toEqual({ available: true, unavailableReason: null });
      expect(edited.scopeOptions.selection).toEqual({ available: false, unavailableReason: SELECTION_UNAVAILABLE_REASON });
      expect(storeMessage(() => session.store.createReviewRunPreparationWork(book.bookId, [STYLE], CHANGED, launchPolicy))).toContain(NEVER_REVIEWED_REASON);
      expect(storeCode(() => session.store.createReviewRunPreparationWork(book.bookId, [TYPOS], SELECTION, launchPolicy))).toBe('REVIEW_SCOPE_INVALID');

      const prepared = prepare(session, book, [TYPOS], CHANGED);
      expect(prepared.categories[0]).toMatchObject({ modeLabel: '只审改动过的章', plan: { recomputed: 1, reused: 7 } });
      const second = await authorizeAndDrive(session, book, prepared);
      expect(second).toMatchObject({ ordinal: 2, state: 'settled' });
      // The findings of the one unit it read, each the same record the first Run made: the same mark, not a second one.
      const firstMarks = new Map(first.findings.map((finding) => [finding.quote, finding.markId] as const));
      expect(second.findings.length).toBeGreaterThan(0);
      expect(second.findings.every((finding) => finding.markId !== null && firstMarks.get(finding.quote) === finding.markId)).toBe(true);
      expect(reviewMarkCount(session, book)).toBe(first.findings.length);
      const after = workspace(session, book);
      expect(after.coverage.find((row) => row.categoryId === TYPOS)).toMatchObject({ state: 'current', lastRunOrdinal: 2, changedBlocks: 0 });
      expect(after.runs.map((run) => [run.ordinal, run.scopeLabel])).toEqual([[2, '只审改动过的章'], [1, '全书']]);
      // Nothing changed since: the ledger's own reason says so.
      expect(after.categories.find((category) => category.categoryId === TYPOS)!.scopes.changed.available).toBe(false);
    });
  }, 300_000);
  it('refuses an approval over a plan that moved, and refuses at its turn a category whose plan moved after the approval', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      const stale = prepare(session, book, [TYPOS, STYLE], WHOLE);
      reenrollCredential();
      expect(storeCode(() => session.store.authorizeReviewRun(book.bookId, stale.reviewRunId, approvals(stale)))).toBe('REVIEW_PLAN_CHANGED');
      // Preparing again reconfirms each moved plan as its Task's next plan version, and the older Run is superseded.
      const fresh = prepare(session, book, [TYPOS, STYLE], WHOLE);
      expect(fresh.ordinal).toBe(2);
      expect(fresh.categories.map((category) => category.taskIntentId)).toEqual(stale.categories.map((category) => category.taskIntentId));
      expect(fresh.categories.map((category) => category.planEnvelopeDigest)).not.toEqual(stale.categories.map((category) => category.planEnvelopeDigest));
      expect(storeCode(() => session.store.authorizeReviewRun(book.bookId, stale.reviewRunId, approvals(stale)))).toBe('REVIEW_RUN_SUPERSEDED');
      expect(storeCode(() => session.store.authorizeReviewRun(book.bookId, fresh.reviewRunId, approvals(stale)))).toBe('REVIEW_AUTHORIZATION_STALE');
      session.store.authorizeReviewRun(book.bookId, fresh.reviewRunId, approvals(fresh));
      // An approval repeated with the same digests records nothing new.
      session.store.authorizeReviewRun(book.bookId, fresh.reviewRunId, approvals(fresh));

      // The plans move again after the approval: each category is refused at its turn, with the ledger's reason.
      reenrollCredential();
      await session.driver.drive(fresh.reviewRunId);
      const run = workspace(session, book, fresh.reviewRunId).run!;
      expect(run).toMatchObject({ state: 'failed', canContinue: false });
      expect(run.categories.map((category) => category.state)).toEqual(['refused', 'refused']);
      expect(run.categories.every((category) => category.detail!.includes('plan-revision-required'))).toBe(true);
      expect(categoryEventTrail(fresh.reviewRunId)).toEqual([[TYPOS, 'refused'], [STYLE, 'refused']]);
      // No Run was recorded on either ledger: a refused approval never leaves a category authorized.
      expect(session.store.inspectReviewCategory(book.bookId, reviewCategoryKindDefinition(TYPOS_AND_USAGE)).run).toBeNull();
      expect(run.findings).toEqual([]);
      expect(workspace(session, book).runs.map((summary) => [summary.ordinal, summary.state])).toEqual([[2, 'failed'], [1, 'prepared']]);
    });
  }, 300_000);

  it('keeps going when one category cannot be dispatched, and ends that ledger Run instead of leaving it authorized', async () => {
    const session = await open('sample1-review-cross-chapter-authored', (inner) => new RefusingFirstDispatch(inner), undefined, true);
    try {
      const book = await importBook(session);
      const run = await authorizeAndDrive(session, book, prepare(session, book, [TYPOS, STYLE], WHOLE));
      expect(run).toMatchObject({ state: 'partial', stateLabel: '部分完成', canContinue: false });
      expect(run.categories[0]).toMatchObject({ categoryId: TYPOS, state: 'failed', findingsCount: 0 });
      expect(run.categories[0]!.detail).toContain('EXECUTION_ROUTE_ABSENT');
      expect(run.categories[1]).toMatchObject({ categoryId: STYLE, state: 'settled' });
      expect(run.categories[1]!.findingsCount).toBeGreaterThan(0);
      const typos = session.store.inspectReviewCategory(book.bookId, reviewCategoryKindDefinition(TYPOS_AND_USAGE));
      expect(typos.run!.state).toBe('failed');
      // The category is free for its next Task.
      const next = prepare(session, book, [TYPOS], WHOLE);
      expect(next.categories[0]!.taskIntentId).not.toBe(run.categories[0]!.taskIntentId);
    } finally {
      await close(session);
    }
  }, 300_000);

  it('continues a partial Run after restart and requires a fresh report for delivery', async () => {
    const { book, reviewRunId } = await stopBetweenCategories();
    await withSession('sample1-review-cross-chapter-authored', async (second) => {
      const partial = workspace(second, book, reviewRunId).run!;
      expect(partial).toMatchObject({ state: 'partial', stateLabel: '部分完成 · 可继续审阅', canContinue: true });
      expect(partial.categories[1]).toMatchObject({ state: 'waiting', detail: '尚未开始；继续审阅时从这一类接着审。' });
      // 图书交付包's work records (Issue #416, S67a): a report of the partial Run is a record of the Run as it stands.
      const workRecords = () => second.store.inspectBookDeliveryPackage(book.bookId).conditions.find((condition) => condition.key === 'work-records')!;
      second.store.generateReviewReport(book.bookId, reviewRunId);
      expect(workRecords()).toMatchObject({ met: true, stateLabel: '审阅报告 1 份', route: null });
      await second.driver.continue(reviewRunId);
      const finished = workspace(second, book, reviewRunId).run!;
      expect(finished).toMatchObject({ state: 'settled', canContinue: false });
      expect(finished.categories.map((category) => category.state)).toEqual(['settled', 'settled']);
      // 继续审阅 moved the Run past that report: it writes a Run that no longer is, so the package waits for a newer one
      // rather than freezing it, and takes the newer one once it is generated.
      expect(workRecords()).toMatchObject({ met: false, stateLabel: '第 1 次审阅尚未生成报告', route: 'review' });
      second.store.generateReviewReport(book.bookId, reviewRunId);
      expect(workRecords()).toMatchObject({ met: true, stateLabel: '审阅报告 1 份', route: null });
      expect(second.store.inspectBookDeliveryPackage(book.bookId).content.included.filter((item) => item.kind === 'review-report').map((item) => item.label))
        .toEqual(['审阅报告 · 第 1 次审阅 · 第 2 版']);
      expect(categoryEventTrail(reviewRunId)).toEqual([
        [TYPOS, 'dispatched'], [TYPOS, 'settled'], [TYPOS, 'materialized'],
        [STYLE, 'dispatched'], [STYLE, 'settled'], [STYLE, 'materialized'],
      ]);
      // Continuing a finished Run does nothing.
      await second.driver.continue(reviewRunId);
      expect(categoryEventTrail(reviewRunId)).toHaveLength(6);
    });
  }, 300_000);

  it('records an approval while full, names a category that waits for a place of the governor 等待运行名额, and drops it once the category has one (Issue #632)', async () => {
    let taken = null as PlacesTakenOwner | null;
    const session = await open('sample1-review-cross-chapter-authored', (inner) => { taken = new PlacesTakenOwner(inner); return taken; }, undefined, true);
    try {
      const book = await importBook(session);
      const prepared = prepare(session, book, [TYPOS, STYLE], WHOLE);
      session.store.authorizeReviewRun(book.bookId, prepared.reviewRunId, approvals(prepared), true);
      const loop = session.driver.drive(prepared.reviewRunId);
      await taken!.reached;
      const waiting = workspace(session, book, prepared.reviewRunId).run!;
      expect(waiting.state).toBe('running');
      expect(waiting.categories.map((category) => [category.state, category.stateLabel, category.detail])).toEqual([
        ['waiting', '等待运行名额', '运行名额已满：等待运行名额的任务先开始，有名额空出时这一类接着审；在此之前这一类什么都没有发送。'],
        ['waiting', '等待审阅', null],
      ]);
      // 待我处理 names the same wait for the category the Run is at.
      const attention = session.store.inspectGlobalAttention(() => null, true);
      const item = attention.groups.flatMap((group) => group.items).find((entry) => entry.itemId === `review:${prepared.reviewRunId}`)!;
      expect(item.state).toBe('review-running');
      expect(item.facts.categories.map((category) => category.stateLabel)).toEqual(['等待运行名额']);
      taken!.free();
      await loop;
      const finished = workspace(session, book, prepared.reviewRunId).run!;
      expect(finished.state).toBe('settled');
      expect(finished.categories.map((category) => category.stateLabel)).toEqual(['已完成 · 发现可处理', '已完成 · 发现可处理']);
    } finally {
      // A failed expectation must not leave the loop waiting for a place forever: shutdown waits for it.
      (taken as PlacesTakenOwner | null)?.free();
      await close(session);
    }
  }, 300_000);

  it('records a category the owner interrupted on shutdown as interrupted, and 继续审阅 goes on with the rest', async () => {
    let gated = null as GatedOwner | null;
    const first = await open('sample1-review-cross-chapter-authored', (inner) => { gated = new GatedOwner(inner, 2); return gated; }, undefined, true);
    let book: Book;
    let reviewRunId: string;
    try {
      book = await importBook(first);
      const prepared = prepare(first, book, [TYPOS, STYLE], WHOLE);
      reviewRunId = prepared.reviewRunId;
      first.store.authorizeReviewRun(book.bookId, reviewRunId, approvals(prepared));
      const loop = first.driver.drive(reviewRunId);
      // The first category's Run is executing when the service stops: the loop first, then the owner.
      await gated!.reached;
      const stopped = first.driver.dispose();
      await first.owner.dispose();
      gated!.release();
      await stopped;
      await loop;
      expect(categoryEventTrail(reviewRunId)).toEqual([[TYPOS, 'dispatched'], [TYPOS, 'interrupted']]);
    } finally {
      await close(first);
    }

    await withSession('sample1-review-cross-chapter-authored', async (second) => {
      expect(workspace(second, book, reviewRunId).run).toMatchObject({ state: 'partial', canContinue: true });
      await second.driver.continue(reviewRunId);
      const finished = workspace(second, book, reviewRunId).run!;
      expect(finished).toMatchObject({ state: 'partial', canContinue: false });
      expect(finished.categories.map((category) => category.state)).toEqual(['interrupted', 'settled']);
      expect(second.store.inspectReviewCategory(book.bookId, reviewCategoryKindDefinition(TYPOS_AND_USAGE)).run!.state).toBe('interrupted');
    });
  }, 300_000);

  it('ends a category Run a stopped service left executing, records it interrupted, and finishes the rest', async () => {
    let book: Book;
    let reviewRunId: string;
    await withSession('sample1-review-cross-chapter-authored', async (first) => {
      book = await importBook(first);
      const prepared = prepare(first, book, [TYPOS, STYLE], WHOLE);
      reviewRunId = prepared.reviewRunId;
      first.store.authorizeReviewRun(book.bookId, reviewRunId, approvals(prepared));
      // The hand-off reaches the ledger and the owner admits the Run; then the process dies under it.
      const steps = first.store.reviewRunDriveSteps;
      const handOff = steps.start(reviewRunId, TYPOS)!;
      handOff.ledger.recordRunState(handOff.runRecordId, 'admitted', { detail: '已进入 AI7 调度器（单槽位）。' });
      handOff.ledger.recordRunState(handOff.runRecordId, 'executing', { detail: '正在执行。' });
      steps.recordDispatch(reviewRunId, TYPOS, handOff.runRecordId);
    }, true);

    await withSession('sample1-review-cross-chapter-authored', async (second) => {
      const partial = workspace(second, book, reviewRunId).run!;
      expect(partial).toMatchObject({ state: 'partial', canContinue: true });
      expect(partial.categories.map((category) => category.state)).toEqual(['interrupted', 'waiting']);
      await second.driver.continue(reviewRunId);
      const finished = workspace(second, book, reviewRunId).run!;
      expect(finished).toMatchObject({ state: 'partial', canContinue: false });
      expect(finished.categories.map((category) => category.state)).toEqual(['interrupted', 'settled']);
      expect(finished.categories[0]!.detail).toContain('服务在这一类运行期间停止');
      // The category's ledger Run is ended, not left executing: the category can be reviewed again.
      expect(second.store.inspectReviewCategory(book.bookId, reviewCategoryKindDefinition(TYPOS_AND_USAGE)).run!.state).toBe('interrupted');
      expect(prepare(second, book, [TYPOS], WHOLE).categories[0]!.modeLabel).toBe('全书审阅');
    });
  }, 300_000);

  it('reconciles stopped admitted or executing categories while preserving explicit continuation (#657)', async () => {
    let book: Book | undefined;
    for (const [turn, planted] of (['authorized', 'admitted', 'executing'] as const).entries()) {
      const stopped = await plantStoppedCategory(book, planted, turn);
      book = stopped.book;
      const { reviewRunId, runRecordId } = stopped;
      const second = await open('sample1-review-cross-chapter-authored');
      const opened = book;
      try {
        const typos = (): ReviewCategoryProjection => second.store.inspectReviewCategory(opened.bookId, reviewCategoryKindDefinition(TYPOS_AND_USAGE));
        // Unreconciled, the category's Run reads as under way for good, and the Book cannot review that category again.
        expect(typos().run).toMatchObject({ runRecordId, state: planted });
        expect((() => {
          try {
            prepare(second, opened, [TYPOS], WHOLE);
            return 'prepared';
          } catch {
            return 'refused';
          }
        })()).toBe('refused');
        if (planted === 'authorized') {
          // A category whose turn came and that never reached the owner sent nothing. Its Review Run owns it, and
          // 继续审阅 — the editor's own choice — dispatches it, so the start leaves it as it is (ADR 0034).
          expect(second.store.reconcileStoppedReviewCategoryRuns()).toEqual({ settled: 0 });
          expect(typos().run).toMatchObject({ runRecordId, state: 'authorized' });
          await second.driver.continue(reviewRunId);
          const continued = workspace(second, opened, reviewRunId).run!;
          expect(continued.categories.map((category) => category.state)).toEqual(['settled']);
          expect(typos().run).toMatchObject({ runRecordId });
          expect(['completed', 'completed-with-gaps']).toContain(typos().run!.state);
        } else {
          expect(second.store.reconcileStoppedReviewCategoryRuns()).toEqual({ settled: 1 });
          expect(typos().run).toMatchObject({ runRecordId, state: 'resumable' });
          expect(typos().taskOutcome).toBeNull();
          expect(second.store.reconcileStoppedReviewCategoryRuns()).toEqual({ settled: 0 });
          // The same category Run resumes on its explicit continuation, then forms its original result.
          await second.driver.continue(reviewRunId);
          const continued = workspace(second, opened, reviewRunId).run!;
          expect(continued.categories.map((category) => category.state)).toEqual(['settled']);
          expect(typos().run).toMatchObject({ runRecordId, state: 'completed' });
        }
      } finally {
        await close(second);
      }
    }
  }, 300_000);


  it('executes first factual chapters and reruns only that range under development-ci', async () => {
    await withBook('sample1-factual-authored', async (session, book) => {
      const chapter = workspace(session, book).scopeOptions.chapters.chapters[0]!;
      const scope = { kind: 'chapters' as const, fromChapterBlockId: chapter.blockId, toChapterBlockId: chapter.blockId };
      const prepared = prepare(session, book, [FACTUAL], scope);
      expect(prepared.categories[0]!.plan).toMatchObject({ recomputed: 1, unreviewed: 7 });
      const first = await authorizeAndDrive(session, book, prepared);
      expect(first.state).toBe('settled');
      const revision = session.store.inspectFactualReview(book.bookId).resultSetRevision!;
      expect(revision.coverage).toMatchObject({ unitsClosed: 1, unitsOutOfScope: 7 });
      expect(revision.gaps.every(gap => gap.code === 'out-of-scope' && gap.startPosition > chapter.endPosition)).toBe(true);
      const rerun = await authorizeAndDrive(session, book, prepare(session, book, [FACTUAL], scope));
      expect(rerun.state).toBe('settled');
      expect(session.store.inspectFactualReview(book.bookId).resultSetRevision!.ordinal).toBe(2);
      expect(session.store.factualReviewLedger.inspectRevision(book.bookId, revision.revisionId).digest).toBe(revision.digest);
    });
  }, 300_000);

  it('checks facts as 事实核查 over the whole manuscript, tiers read as severities and every finding 未外部复核', async () => {
    await withBook('sample1-factual-authored', async (session, book) => {
      const before = workspace(session, book).categories.find((category) => category.categoryId === FACTUAL)!;
      expect(before.available).toBe(true);
      expect(before.scopes).toMatchObject({ whole: { available: true }, chapters: { available: true }, selection: { available: true } });
      expect(before.basis.searchEngine).toBe(true);

      const prepared = prepare(session, book, [FACTUAL], WHOLE);
      expect(prepared.categories[0]!.modeLabel).toBe('全书事实核查');
      expect(session.store.inspectTaskPlan({ bookId: book.bookId, kind: 'review-run', ref: prepared.reviewRunId }).service.decision).toContain('事实核查 · 未联网核查');
      const run = await authorizeAndDrive(session, book, prepared);
      expect(run.state).toBe('settled');
      expect(session.store.inspectTaskPlan({ bookId: book.bookId, kind: 'review-run', ref: run.reviewRunId }).service.decision).toContain('事实核查 · 未联网核查');
      const revision = session.store.inspectFactualReview(book.bookId).resultSetRevision!;
      expect(run.findings).toHaveLength(revision.findings.length);
      const tiers = new Map(revision.findings.map((finding) => [finding.quote, finding.severity] as const));
      for (const finding of run.findings) {
        expect(finding).toMatchObject({ output: 'annotation', stateLine: '未外部复核', replacement: null, status: 'pending' });
        expect(finding.severity).toBe({ A: 'must', B: 'should', C: 'note' }[tiers.get(finding.quote)!]);
        const card = session.store.getEditorialMarkCard(book.manuscriptId, book.branchId, finding.markId!);
        expect(card.kind).toBe('annotation');
        expect(card.body.startsWith('【未外部复核】')).toBe(true);
        expect(card.basis[0]!.label.startsWith('可核查依据')).toBe(true);
      }
      // Once checked, facts can be reviewed again by range without a supplement decision.
      const after = workspace(session, book);
      expect(after.categories.find((category) => category.categoryId === FACTUAL)).toMatchObject({ available: true, scopes: { chapters: { available: true }, selection: { available: true } } });
      expect(after.coverage.find((row) => row.categoryId === FACTUAL)!.state).toBe('current');
        const chapter = after.scopeOptions.chapters.chapters[0]!;
        const ranged = prepare(session, book, [FACTUAL], { kind: 'chapters', fromChapterBlockId: chapter.blockId, toChapterBlockId: chapter.blockId });
        expect(ranged.categories[0]!.plan).toMatchObject({ recomputed: 1, reused: 7, unreviewed: 0 });
        expect((await authorizeAndDrive(session, book, ranged)).state).toBe('settled');
      expect(prepare(session, book, [FACTUAL], selectionAt(session, book, 29)).state).toBe('prepared');
    });
  }, 300_000);
});

/** The job owner polled as the renderer polls it through `pollServiceJob`, until the job ends. */
async function settleJob(jobs: CooperativeJobOwner, started: ServiceJobProjection): Promise<ServiceJobProjection[]> {
  const trail = [started];
  let job = started;
  // A job under way keeps the owner busy (Issue #434 review: a replacement waits for it), and one ended does not.
  expect(jobs.busy).toBe(started.state === 'queued' || started.state === 'running');
  while (job.state === 'queued' || job.state === 'running') {
    await new Promise((resolve) => setTimeout(resolve, 10));
    job = jobs.poll(job.jobId);
    trail.push(job);
  }
  expect(jobs.busy).toBe(false);
  return trail;
}

/** What a projection weighs as the service's response frame carries it. */
function wireBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

// Stage C (Issue #417): the service entry's dispatch is not importable, so these cases drive exactly what
// it calls — the cooperative job owner for 先看计划, the approval followed at once by the drive loop, the
// Book check before 继续审阅, and the mark lookup behind 查看任务.
describe('the 审阅 operations as the service entry dispatches them', () => {
  it('prepares a Review Run as a cooperative service job, cancels one without writing a Run, and completes a Run of the leads alone at once', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      const jobs = new CooperativeJobOwner(session.store);
      try {
        // A selection the store refuses fails at once, before any job exists.
        expect(storeCode(() => jobs.startReviewRunPreparation(book.bookId, ['series-consistency'], WHOLE, launchPolicy))).toBe('REVIEW_CATEGORY_UNAVAILABLE');

        // Cancelled while queued: the store abandons the preparation, so the Book can be prepared again.
        const cancelled = jobs.startReviewRunPreparation(book.bookId, [TYPOS, STYLE], WHOLE, launchPolicy);
        expect(cancelled).toMatchObject({ kind: 'review-run-preparation', state: 'queued', progress: { completed: 0, total: 4 }, result: null, failure: null });
        expect(jobs.cancel(cancelled.jobId)).toMatchObject({ state: 'cancelled', result: null, progress: { label: '审阅计划准备已取消' } });
        expect(workspace(session, book).runs).toEqual([]);

        // One category's plan per step, then the Run; the progress never goes back and ends at its total.
        const trail = await settleJob(jobs, jobs.startReviewRunPreparation(book.bookId, [TYPOS, STYLE], WHOLE, launchPolicy));
        const completed = trail.map((job) => job.progress.completed);
        expect(trail.every((job) => job.kind === 'review-run-preparation' && job.progress.total === 4)).toBe(true);
        expect(completed).toEqual([...completed].sort((left, right) => left - right));
        const done = trail.at(-1)!;
        expect(done).toMatchObject({ state: 'completed', progress: { completed: 4, total: 4, label: '审阅计划准备完成' }, failure: null });
        const prepared = done.result as ReviewWorkspaceProjection;
        expect(prepared.bookId).toBe(book.bookId);
        expect(prepared.run).toMatchObject({ ordinal: 1, state: 'prepared' });
        expect(prepared.run!.categories.map((category) => category.categoryId)).toEqual([TYPOS, STYLE]);
        // The completed job carries the workspace across the service boundary in one frame.
        expect(wireBytes(done)).toBeLessThan(MAX_FRAME_BYTES);

        // Plot review prepares its model plan through the same cooperative job.
        await runBaseline(session, book);
        const leads = (await settleJob(jobs, jobs.startReviewRunPreparation(book.bookId, [PLOT], WHOLE, launchPolicy))).at(-1)!;
        expect(leads).toMatchObject({ kind: 'review-run-preparation', state: 'completed', progress: { completed: 3, total: 3, label: '审阅计划准备完成' } });
        expect((leads.result as ReviewWorkspaceProjection).run).toMatchObject({ ordinal: 2, state: 'prepared', categories: [{ categoryId: PLOT, planEnvelopeDigest: expect.any(String) }] });
      } finally {
        jobs.dispose();
      }
    });
  }, 300_000);

  it('drives an approved Run before it answers, continues only a Run of the route\'s Book, and finds the Run a produced mark came from', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      const prepared = prepare(session, book, [TYPOS], WHOLE);
      // Approved and not yet driven, a Run reads partial: the answer is read only once the loop has taken it.
      session.store.authorizeReviewRun(book.bookId, prepared.reviewRunId, approvals(prepared));
      expect(workspace(session, book, prepared.reviewRunId).run).toMatchObject({ state: 'partial', canContinue: true });
      const loop = session.driver.drive(prepared.reviewRunId);
      expect(workspace(session, book, prepared.reviewRunId).run).toMatchObject({ state: 'running', canContinue: false });
      await loop;

      // 继续审阅 asks within the route's Book first: the loop itself knows no Book.
      const creation = session.store.prepareBookCreation('另一本书', null);
      const otherBookId = session.store.commitBookCreation({ ...creation.proposed, reviewDigest: creation.reviewDigest }).overview.book.bookId;
      expect(storeCode(() => session.store.requireReviewRunOfBook(otherBookId, prepared.reviewRunId))).toBe('REVIEW_RUN_NOT_FOUND');
      expect(storeCode(() => session.store.requireReviewRunOfBook(book.bookId, randomUUID()))).toBe('REVIEW_RUN_NOT_FOUND');
      expect(storeCode(() => session.store.requireReviewRunOfBook(book.bookId, prepared.reviewRunId))).toBe('no-error');

      const settled = workspace(session, book, prepared.reviewRunId).run!;
      expect(settled.state).toBe('settled');
      expect(settled.findings.length).toBeGreaterThan(0);
      // 查看任务: every produced mark names its Run and finding; a mark no Review Run made names none.
      for (const finding of settled.findings) {
        expect(session.store.reviewFindingOfMark(finding.markId!)).toEqual({ bookId: book.bookId, reviewRunId: prepared.reviewRunId, findingId: finding.findingId });
      }
      expect(session.store.reviewFindingOfMark(randomUUID())).toBeNull();
      // The settled workspace crosses the service boundary in one frame.
      expect(wireBytes(workspace(session, book, prepared.reviewRunId))).toBeLessThan(MAX_FRAME_BYTES);
    });
  }, 300_000);

  it('pages and filters all findings within the count and frame limits', async () => {
    await withReviewedBook([TYPOS, STYLE], async (session, book, run) => {
      const total = addPagingFindings(run);
      const everything = findingPages(session, book, run, total, {});
      const read = everything.flatMap((answer) => answer.run!.findings);
      expect(read.map((finding) => finding.ordinal)).toEqual(Array.from({ length: total }, (_value, index) => index + 1));
      expect(everything.every((answer) => answer.run!.findingsTotal === total)).toBe(true);
      expect(everything[0]!.run!.findings.length).toBe(MAX_REVIEW_FINDINGS_PER_PAGE);
      const heavyPage = everything.find((answer) => answer.run!.findings.some((finding) => finding.ordinal > run.findings.length + 700))!;
      expect(heavyPage.run!.findings.length).toBeLessThan(MAX_REVIEW_FINDINGS_PER_PAGE);
      expect(workspace(session, book, run.reviewRunId).run!.findings.map((finding) => finding.ordinal))
        .toEqual(everything[0]!.run!.findings.map((finding) => finding.ordinal));
      const byFilter = (filters: Partial<ReviewFindingPageRequest>, keep: (finding: (typeof read)[number]) => boolean): void => {
        const answers = findingPages(session, book, run, total, filters);
        const expected = read.filter(keep).map((finding) => finding.findingId);
        expect(answers.flatMap((answer) => answer.run!.findings.map((finding) => finding.findingId))).toEqual(expected);
        expect(answers.every((answer) => answer.run!.findingsTotal === expected.length)).toBe(true);
      };
      byFilter({ severity: 'must' }, (finding) => finding.severity === 'must');
      byFilter({ categoryId: STYLE }, (finding) => finding.categoryId === STYLE);
      byFilter({ categoryId: STYLE, severity: 'note', status: 'pending' }, (finding) => finding.categoryId === STYLE && finding.severity === 'note' && finding.status === 'pending');
      byFilter({ status: 'ignored' }, () => false);
      const chapter = everything[0]!.scopeOptions.chapters.chapters.find((option) => read.some((finding) => finding.chapterBlockId === option.blockId))!;
      byFilter({ chapterBlockId: chapter.blockId }, (finding) => finding.chapterBlockId === chapter.blockId);
      const past = session.store.inspectReviewWorkspace(book.bookId, run.reviewRunId, undefined, {
        findingsAfterOrdinal: total, categoryId: null, severity: null, status: null, chapterBlockId: null,
      }).run!;
      expect(past).toMatchObject({ findings: [], findingsTotal: total, findingsTruncated: false });
      expect(storeCode(() => session.store.inspectReviewWorkspace(book.bookId, run.reviewRunId, undefined, {
        findingsAfterOrdinal: 0, categoryId: null, severity: null, status: null, chapterBlockId: null,
      }))).toBe('REVIEW_PAGE_INVALID');
    });
  }, 300_000);

  it('lists the newest Review Runs only, and still opens an older one by its identity', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      await runBaseline(session, book);
      // The leads need no plan, so each of these Runs is prepared by one step.
      const prepared = Array.from({ length: MAX_REVIEW_RUN_SUMMARIES + 1 }, () => prepare(session, book, [PLOT], WHOLE));
      const latest = workspace(session, book);
      expect(latest.runs).toHaveLength(MAX_REVIEW_RUN_SUMMARIES);
      expect(latest.runsTruncated).toBe(true);
      expect(latest.runs.map((summary) => summary.ordinal)).toEqual(
        Array.from({ length: MAX_REVIEW_RUN_SUMMARIES }, (_value, index) => MAX_REVIEW_RUN_SUMMARIES + 1 - index));
      expect(latest.run!.ordinal).toBe(MAX_REVIEW_RUN_SUMMARIES + 1);
      const oldest = workspace(session, book, prepared[0]!.reviewRunId);
      expect(oldest.run).toMatchObject({ reviewRunId: prepared[0]!.reviewRunId, ordinal: 1 });
      expect(oldest.runs.some((summary) => summary.reviewRunId === prepared[0]!.reviewRunId)).toBe(false);
      expect(wireBytes(latest)).toBeLessThan(MAX_FRAME_BYTES);
    });
  }, 300_000);
});

/** The code a refused export call answers with. */
async function exportCode(operation: () => Promise<unknown>): Promise<string> {
  try {
    await operation();
  } catch (error) {
    if (error instanceof StoreError) return error.code;
    throw error;
  }
  return 'no-error';
}

describe('the 审阅报告 exported in the manuscript\'s formats (Issue #500, S64b part 2)', () => {
  it('previews the exact recorded report version and fidelity of each export format', async () => {
    await withReportBook(async (session, book, run, report) => {
      const target = { kind: 'report' as const, reportId: report.reportId };
      const review = (format: 'docx' | 'pdf' | 'markdown') => session.store.reviewManuscriptExport({ bookId: book.bookId, target, options: DEFAULT_MANUSCRIPT_EXPORT_OPTIONS, format }, true);
      const docx = await review('docx');
      expect(docx).toMatchObject({
        format: 'docx', savedForExport: false, restoration: 'regenerated', degraded: false,
        restorationLine: '审阅报告按第 1 版的记录写出：审阅说明、问题统计、建议优先处理的重点问题与逐项问题清单。',
        formatLine: REPORT_FORMAT_LINES.docx,
        suggestedFileName: 'L2 sample1 审阅记录 · 审阅报告 · 第 1 次审阅 · 第 1 版.docx',
        target: {
          kind: 'report', milestoneId: null, revisionId: run.manuscript.revisionId, revisionLabel: run.manuscript.revisionLabel,
          report: { reportId: report.reportId, version: 1, reviewRunId: run.reviewRunId, runLabel: '第 1 次' },
        },
        technical: { sourceVersionId: null, writerIdentity: 'ai7-report-docx/3', revisionDigest: report.digest },
      });
      expect(docx.formats).toEqual(REPORT_EXPORT_FORMATS);
      // A /2 record's DOCX is the published report (Issue #1430); PDF and Markdown keep the four parts 审阅 shows.
      const entries = report.record.findings!.entries;
      // The authored answers hold a mismatch, which the review of the file names before it is written (#1862).
      const unsettled = entries.filter((entry) => entry.quotation!.level !== 'verbatim').length;
      expect(unsettled).toBeGreaterThan(0);
      expect(docx.fidelity.map((row) => `${row.key}:${row.status}:${row.count}`)).toEqual([
        'report-explanation:preserved:2', `report-statistics:preserved:${entries.length}`,
        `report-priorities:preserved:${entries.filter((entry) => entry.priority === 'must').length}`, `report-findings:preserved:${entries.length}`, `report-quotations:preserved:${unsettled}`,
      ]);
      const must = report.record.mustItems.items.length;
      expect((await review('pdf')).fidelity.map((row) => `${row.key}:${row.status}:${row.count}`)).toEqual([
        'report-overview:preserved:2', `report-must-items:preserved:${must}`, `report-statistics:preserved:${report.record.statistics!.rows.length + 1}`,
        `report-findings:preserved:${entries.length}`, 'report-summaries:preserved:2', 'report-appendix:preserved:3', `report-quotations:preserved:${unsettled}`,
      ]);
      expect((await review('markdown')).fidelity[0]).toMatchObject({ key: 'report-overview', status: 'degraded' });
    });
  }, 300_000);

  it('exports the recorded report in each format and lists its version in deliverables', async () => {
    await withReportBook(async (session, book, run, report, outbox) => {
      const written = await exportReport(session, book, report, outbox, 'docx', '审阅报告.docx');
      const documentXml = strFromU8(unzipSync(written)['word/document.xml']!);
      // The statistics table, then one table per finding (Issue #1430).
      expect(documentXml.match(/<w:tbl>/gu)?.length).toBe(1 + report.record.findings!.entries.length);
      expect(documentXml).toContain('>二、问题统计<');
      expect(documentXml).toContain('>四、逐项问题清单<');
      const markdown = (await exportReport(session, book, report, outbox, 'markdown', '审阅报告.md')).toString('utf8');
      expect(markdown.startsWith('# L2 sample1 审阅记录 · 审阅报告\n\n第 1 次审阅 · ')).toBe(true);
      expect(markdown).toContain('\n\n## 概览表\n\n| 类别 | 状态 | 发现 |\n| --- | --- | --- |\n');
      expect((await exportReport(session, book, report, outbox, 'pdf', '审阅报告.pdf')).toString('latin1').startsWith('%PDF-')).toBe(true);
      const listed = session.store.inspectDeliverables(book.bookId).exports;
      expect(listed.map((record) => `${record.format}:${record.target.kind}:${record.target.report?.version}`)).toEqual(['pdf:report:1', 'markdown:report:1', 'docx:report:1']);
      expect(listed.every((record) => record.target.report?.reportId === report.reportId)).toBe(true);
    });
  }, 300_000);

  it('refuses export of a report that does not belong to the Book', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      expect(await exportCode(() => session.store.reviewManuscriptExport({ bookId: book.bookId, target: { kind: 'report', reportId: randomUUID() }, options: DEFAULT_MANUSCRIPT_EXPORT_OPTIONS }, true)))
        .toBe('EXPORT_TARGET_NOT_FOUND');
      // 导出审阅报告（DOCX） on a Book nothing has reviewed yet (Issue #1430).
      expect(await exportCode(() => session.store.reviewManuscriptExport({ bookId: book.bookId, target: { kind: 'book-review-report' }, options: DEFAULT_MANUSCRIPT_EXPORT_OPTIONS, format: 'docx' }, true)))
        .toBe('REVIEW_REPORT_UNAVAILABLE');
    });
  }, 300_000);

  it('exports the Book\'s findings as one published DOCX in one step, each quote whole (Issue #1430)', async () => {
    await withReportBook(async (session, book, run, report, outbox) => {
      const target = { kind: 'book-review-report' as const };
      const options = { ...DEFAULT_MANUSCRIPT_EXPORT_OPTIONS };
      // Without the export policy nothing is recorded.
      expect(await exportCode(() => session.store.reviewManuscriptExport({ bookId: book.bookId, target, options, format: 'docx' }, false))).toBe('EXPORT_POLICY_UNAVAILABLE');
      expect(workspace(session, book, run.reviewRunId).run!.report!.version).toBe(report.version);
      const reviewed = await session.store.reviewManuscriptExport({ bookId: book.bookId, target, options, format: 'docx' }, true);
      expect(reviewed).toMatchObject({
        suggestedFileName: `《${reviewed.bookTitle}》_审阅报告.docx`,
        restorationLine: '审阅报告汇总本书 1 次审阅的发现写出：审阅说明、问题统计、建议优先处理的重点问题与逐项问题清单。',
        target: { kind: 'report', report: { reviewRunId: run.reviewRunId, version: report.version + 1 } },
      });
      // Issue #1446: nothing is recorded until the save destination is chosen; a cancelled dialog leaves it so.
      expect(workspace(session, book, run.reviewRunId).run!.report!.version).toBe(report.version);
      const reportTarget = { kind: 'report' as const, reportId: reviewed.target.report!.reportId };
      const destination = join(outbox, reviewed.suggestedFileName);
      const preparation = await session.store.prepareManuscriptExport({ bookId: book.bookId, revisionId: reviewed.target.revisionId, target: reportTarget,
        options, reviewDigest: reviewed.reviewDigest, destination, format: 'docx' }, true);
      const recorded = workspace(session, book, run.reviewRunId).run!.report!.record;
      expect(recorded.version).toBe(report.version + 1);
      const entries = recorded.findings!.entries;
      expect(recorded.compilation).toEqual({ runCount: 1 });
      expect(recorded.manuscriptExtent!.chapterCount).toBeGreaterThan(0);
      expect(entries.map((entry) => entry.index)).toEqual(entries.map((_entry, index) => String(index + 1).padStart(3, '0')));
      const quotes = new Map(run.findings.map((finding) => [finding.findingId, finding.quote] as const));
      expect(entries.every((entry) => entry.originalText === quotes.get(entry.findingIds[0]!) && entry.categoryKey !== undefined && entry.chapterTitle !== undefined)).toBe(true);
      await session.store.stageManuscriptExport({ bookId: book.bookId, preparationId: preparation.preparationId }, true);
      const receipt = await session.store.approveManuscriptExport({ bookId: book.bookId, preparationId: preparation.preparationId }, true);
      expect(receipt).toMatchObject({ format: 'docx', outcome: 'created', destination });
      const documentXml = strFromU8(unzipSync(await readFile(destination))['word/document.xml']!);
      expect(documentXml).toContain(`>《${reviewed.bookTitle}》审阅报告<`);
      expect(documentXml.match(/w:fill="F7F7F7"/gu)?.length).toBe(entries.length);
      expect(documentXml.match(/<w:tbl>/gu)?.length).toBe(1 + entries.length);
    });
  }, 300_000);

  it('records a one-step report version only for a chosen destination and only when the findings changed (Issue #1446)', async () => {
    await withReportBook(async (session, book, run, report, outbox) => {
      const target = { kind: 'book-review-report' as const };
      const options = { ...DEFAULT_MANUSCRIPT_EXPORT_OPTIONS };
      const versions = (): number[] => workspace(session, book, run.reviewRunId).run!.reportVersions.map((recorded) => recorded.version);
      const exportOnce = async (fileName: string | null): Promise<string> => {
        const reviewed = await session.store.reviewManuscriptExport({ bookId: book.bookId, target, options, format: 'docx' }, true);
        const reportId = reviewed.target.report!.reportId;
        // `null` is the Save dialog cancelled: the main process prepares nothing.
        if (fileName === null) return reportId;
        const preparation = await session.store.prepareManuscriptExport({ bookId: book.bookId, revisionId: reviewed.target.revisionId,
          target: { kind: 'report', reportId }, options, reviewDigest: reviewed.reviewDigest, destination: join(outbox, fileName), format: 'docx' }, true);
        await session.store.stageManuscriptExport({ bookId: book.bookId, preparationId: preparation.preparationId }, true);
        expect(await session.store.approveManuscriptExport({ bookId: book.bookId, preparationId: preparation.preparationId }, true)).toMatchObject({ outcome: 'created' });
        return reportId;
      };
      await exportOnce(null);
      expect(versions()).toEqual([report.version]);
      const first = await exportOnce('一.docx');
      expect(versions()).toEqual([report.version, report.version + 1]);
      // Unchanged findings: the recorded version is exported again, cancelled or saved, and nothing new is recorded.
      expect(await exportOnce(null)).toBe(first);
      expect(await exportOnce('二.docx')).toBe(first);
      expect(versions()).toEqual([report.version, report.version + 1]);
      expect((await readFile(join(outbox, '二.docx'))).equals(await readFile(join(outbox, '一.docx')))).toBe(true);
      // A changed finding is one new version.
      session.store.recordReviewFindingDisposition(book.bookId, run.reviewRunId, run.findings[0]!.findingId, '不是错误');
      expect(await exportOnce('三.docx')).not.toBe(first);
      expect(versions()).toEqual([report.version, report.version + 1, report.version + 2]);
      expect(session.store.inspectDeliverables(book.bookId).exports.map((record) => record.target.report?.version))
        .toEqual([report.version + 2, report.version + 1, report.version + 1]);
    });
  }, 300_000);

  it('carries the exact exported report bytes in a frozen delivery archive (#953)', async () => {
    await withReportBook(async (session, book, run, report, outbox) => {
      const written = await exportReport(session, book, report, outbox, 'docx', '审阅报告.docx');
      const milestone = await session.store.saveMilestone(book.manuscriptId, book.branchId, '归档稿', 'stage-archive', null, '');
      session.store.designatePublicationVersion({ bookId: book.bookId, milestoneId: milestone.milestoneId, scope: '测试存档', basis: '测试记录' });
      for (const typeId of ['news-release', 'promotion-article', 'review-article', 'launch-materials', 'marketing-points']) {
        session.store.decideProductionDocumentType({ bookId: book.bookId, typeId, notForThisBook: true });
      }
      const bundle = session.store.inspectBookDeliveryPackage(book.bookId);
      const version = session.store.prepareBookDeliveryPackage({ bookId: book.bookId, purpose: '报告存档', expectedContentDigest: bundle.content.digest }).package.versions[0]!;
      const archiveReview = await session.store.reviewBookDeliveryPackageExport({ bookId: book.bookId, packageVersionId: version.packageVersionId,
        options: { includeAnnotations: true, includeSuggestions: true }, route: 'archive' }, true);
      const archivePath = join(outbox, '含审阅报告.zip');
      const preparedArchive = await session.store.prepareBookDeliveryPackageArchiveExport({ bookId: book.bookId, packageVersionId: version.packageVersionId,
        options: archiveReview.options, reviewDigest: archiveReview.reviewDigest, destination: archivePath }, true);
      const exportedArchive = await session.store.approveBookDeliveryPackageExport({ bookId: book.bookId, exportId: preparedArchive.exportId }, true);
      const reportMember = exportedArchive.export.files.find((file) => file.key === `report:${report.reportId}`)!;
      expect(reportMember.outcome).toBe('created');
      const archive = unzipSync(await readFile(archivePath));
      expect(Buffer.from(archive[reportMember.fileName]!).equals(written)).toBe(true);
    });
  }, 300_000);
});

// ---- The house's 可复用工序 on a 当前选区 (Issue #423, S77 deferred items a and d) ------------------------------------------

const SERIES = 'series-consistency';
/** Selection/procedure business coverage uses one actual ordinary Store; local review/2 and Series/1 remain separate. */
async function openLayeredSelection(controls: Parameters<typeof capturedOrdinaryExecution>[5] = {}, seed = false): Promise<Session> {
  const fixture = await loadModelFixture(FIXTURES_ROOT, 'sample1-review-cross-chapter-authored'); // unchanged response bytes, not an admission pin
  if (seed) (await seeded()).place(roots.dataRoot);
  const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot, { baselineAnalysisRoute: null,
    induceUnprovableReconciliation: false, persistLegacyReviewedDraft: false, induceReimportProofTamper: false,
    induceAbandonObjectRemovalFailure: false, interruptAfterAbandonObjectRemoval: false });
  const search = store.saveSearchBackendCredential('search-tinyfish', null, 'needs-attention');
  store.saveSearchBackendCredential('search-tinyfish', search.credentialReference, 'ready'); store.selectSearchBackend('search-tinyfish');
  const capture = capturedOrdinaryExecution(store, roots.codeRoot, roots.dataRoot, requestGovernor, (request, message) => {
    const summary = sample1SynthesisAnswer(message); if (summary !== undefined) return summary;
    const baseline = parseUnitMessageHeader(message), review = parseReviewCategoryUnitMessageHeader(message), factual = parseFactualReviewUnitMessageHeader(message);
    if (request.stage === 'units' && baseline !== null) return resolveFixtureEntry(fixture.entries, baseline.ordinal,
      unitRequestDigest(BASELINE_PROMPT_CONTRACT_DIGEST, baseline.ordinal, baseline.unitDigest), request.attemptIndex)?.response;
    if (request.stage === 'cross-unit-reduction' && parseCrossUnitMessageHeader(message) !== null) return capturedMapAnswer(fixture.entries)(request, message);
    const content = request.stage === 'units' && review !== null ? { schema: 'ai7.editorial-review.unit-result/2', unitOrdinal: review.ordinal,
      findings: review.categoryId === PLOT && review.ordinal === 3 ? [{ quote: '梦中的那一声沉雷', blockOrdinal: 5, severity: 'note', note: '梦境与现场的衔接尚待后文核对。', clauseId: 'plot-consistency/1' }] : [] }
      : request.stage === 'units' && factual !== null ? { schema: store.factualReviewLedger.definition.unitResultSchema, unitOrdinal: factual.ordinal, assertions: [] }
        : request.stage === 'cross-unit-reduction' && parseReviewCrossChapterMessage(message) !== null ? { schema: REVIEW_CROSS_CHAPTER_RESULT_SCHEMA, findings: [] }
        : request.stage === 'assurance-sampling' ? { schema: 'ai7.analysis.assurance-sampling-result/1', dispositions: parseAssuranceSamplingListedRefs(message)
          .map((ref) => ({ ref, disposition: '成立', reason: '合成回归抽样。' })) }
          : request.stage === 'run-report-reflection' ? { schema: 'ai7.analysis.run-report-reflection-result/1', items: [] } : null;
    return content === null ? undefined : { kind: 'unit-result', text: JSON.stringify(content), usage: { inputTokens: 10, outputTokens: 5 } };
  }, { seriesScopeGuard: (id) => store.seriesScopeGuard(id), ...controls });
  seedModelEfforts(store, 'opencode-go', { 'account-future-model': ['low', 'high'] });
  launchPolicy = capture.policy;
  return { store, owner: capture.owner, driver: new ReviewRunDriver(store.reviewRunDriveSteps, capture.owner), fixture, capture, seeded: seed };
}

/** 先看计划 from a Captured Procedure version (ADR 0087 §4): the pin the sheet — or the selection composer — carries. */
function preparePinned(session: Session, book: Book, categoryIds: ReadonlyArray<string>, scope: ReviewRunScopeRequest, pin: { versionId: string; documentSha256: string }): ReviewRunProjection {
  let progress = session.store.createReviewRunPreparationWork(book.bookId, categoryIds, scope, launchPolicy, pin);
  while (!progress.done) progress = session.store.advanceReviewRunPreparationWork(progress.workId!);
  const run = progress.projection!.run!;
  expect(run.state).toBe('prepared');
  return run;
}


async function withSelectionProcedures(body: (session: Session, book: Book, context: Awaited<ReturnType<typeof selectionProcedures>>) => Promise<void>): Promise<void> {
  const session = await openLayeredSelection({}, true);
  try {
    const book = await importBook(session);
    await body(session, book, await selectionProcedures(session, book));
  } finally { await close(session); }
}

async function selectionProcedures(session: Session, book: Book) {
  const { store } = session;

  makeJ13Series(store, book.bookId);
  await runBaseline(session, book);
  const source = await authorizeAndDrive(session, book, prepare(session, book, [STYLE, PLOT, FACTUAL, SERIES], WHOLE));
  expect(source.state).toBe('settled');
  expect(source.categories.map((category) => category.state)).toEqual(['settled', 'settled', 'settled', 'settled']);
  const save = (categoryIds: ReadonlyArray<string>, title: string): { procedureId: string; versionId: string; documentSha256: string } => {
    const saved = store.saveCapturedProcedure({ bookId: book.bookId, reviewRunId: source.reviewRunId, categoryIds, scopeSlot: 'whole', title, procedureId: null });
    const version = saved.versions[0]!;
    store.enableCapturedProcedure(version.versionId, store.previewCapturedProcedureValidation(version.versionId).previewDigest);
    return { procedureId: saved.procedureId, versionId: version.versionId, documentSha256: version.technical.documentSha256 };
  };
  const steps = save([STYLE, PLOT], '体例线索复核');
  const factual = save([STYLE, FACTUAL], '含事实核查');
  const series = save([STYLE, SERIES], '书系复核');
  return { source, steps, factual, series };
}

describe('the house\'s 可复用工序 on a 当前选区 (Issue #423, S77 deferred items a and d; ADR 0087 §4; REUSE-046, REUSE-050)', () => {
  it('offers saved procedures for a selection without saving the selection itself (#423)', async () => {
    await withSelectionProcedures(async (session, book, { source, steps, factual, series }) => {
      const { store } = session;
      expect(storeMessage(() => store.saveCapturedProcedure({ bookId: book.bookId, reviewRunId: source.reviewRunId, categoryIds: [STYLE], scopeSlot: 'selection', title: '不能保存', procedureId: null })))
        .toBe('审阅范围的设定无效。');
      const onSelection = store.inspectCapturedProcedureApplicability(book.bookId, 'selection').procedures;
      expect(onSelection.map((entry) => [entry.title, entry.fit, entry.chosenApart, entry.leftOut.map((step) => step.label)])).toEqual([
        ['书系复核', 'all', ['书系一致性'], []], ['含事实核查', 'all', [], []], ['体例线索复核', 'all', [], []],
      ]);
      expect(storeCode(() => store.inspectCapturedProcedureApplicability(book.bookId, 'chapters'))).toBe('CAPTURED_PROCEDURE_INVALID');
      expect(storeCode(() => store.inspectCapturedProcedureRun(book.bookId, factual.procedureId, null, 'whole'))).toBe('CAPTURED_PROCEDURE_INVALID');
    });
  }, 300_000);

  it('offers factual steps for a first selection on another Book (#1401)', async () => {
    await withSelectionProcedures(async (session, book, { source, steps, factual, series }) => {
      const { store } = session;
      const other = await importSample1Book(store, roots.codeRoot, 'L2 书系外');
      await pinEditorialWorkspaceProfileRevision2(store, other.bookId);
      const otherWhole = store.inspectCapturedProcedureApplicability(other.bookId).procedures.find((entry) => entry.title === '含事实核查')!;
      const otherSelection = store.inspectCapturedProcedureApplicability(other.bookId, 'selection').procedures.find((entry) => entry.title === '含事实核查')!;
      expect(otherWhole.leftOut.map((step) => step.label)).not.toContain('事实核查');
      expect(otherSelection).toMatchObject({ fit: 'all', availableCount: 2, leftOut: [] });
      expect(store.inspectCapturedProcedureRun(other.bookId, factual.procedureId, null, 'selection').resolved!.steps[1])
        .toEqual({ categoryId: FACTUAL, label: '事实核查', available: true, unavailableReason: null, chosenApart: false });
      expect(store.inspectCapturedProcedureRun(other.bookId, steps.procedureId, null, 'selection').resolved!.steps[1])
        .toMatchObject({ categoryId: PLOT, available: true, unavailableReason: null });
    });
  }, 300_000);

  it('pins the exact saved procedure and selected paragraphs in the prepared task (#423)', async () => {
    await withSelectionProcedures(async (session, book, { source, steps, factual, series }) => {
      const { store } = session;
      const blocks = store.baselineAnalysisLedger.readWorkingBlocks(book.branchId);
      const twentyNine = blocks.find((block) => block.position === 29)!;
      const on = (blockId: string): ReviewRunScopeRequest => ({ kind: 'selection', fromChapterBlockId: blockId, toChapterBlockId: blockId });
      expect(storeCode(() => preparePinned(session, book, [STYLE, LITERARY], on(twentyNine.blockId), steps))).toBe('REVIEW_PROCEDURE_STEPS_INVALID');
      expect(storeCode(() => preparePinned(session, book, [STYLE], on(twentyNine.blockId), steps))).toBe('REVIEW_PROCEDURE_STEP_SKIPPED');
      const pinned = preparePinned(session, book, [STYLE, PLOT], on(twentyNine.blockId), steps);
      expect(pinned.procedure).toEqual({
        procedureId: steps.procedureId, versionId: steps.versionId, version: 1, title: '体例线索复核', documentSha256: steps.documentSha256, stopped: false, missing: false, leftOut: [],
      });
      expect(pinned.scope).toEqual({
        kind: 'selection', label: '当前选区 · 段落 29–29', selectedRange: { startPosition: 29, endPosition: 29 },
        selection: { fromBlockId: twentyNine.blockId, toBlockId: twentyNine.blockId },
      });
      expect(pinned.categories.map((category) => category.categoryId)).toEqual([STYLE, PLOT]);
      const card = (id: string) => reviewCard(session, book, id);
      expect(card(pinned.reviewRunId)).toMatchObject({
        item: { object: { kind: 'review', ordinal: 2, onSelection: true }, state: 'review-prepared' },
        selection: { manuscriptId: book.manuscriptId, fromBlockId: twentyNine.blockId, toBlockId: twentyNine.blockId },
      });
      expect(card(source.reviewRunId)!.selection).toBeUndefined();
    });
  }, 300_000);

  it('runs a pinned procedure on the selected paragraph without moving whole-book coverage (#423)', async () => {
    await withSelectionProcedures(async (session, book, { source, steps, factual, series }) => {
      const { store } = session;
      const twentyNine = session.store.baselineAnalysisLedger.readWorkingBlocks(book.branchId).find((block) => block.position === 29)!;
      const pinned = preparePinned(session, book, [STYLE, PLOT], selectionAt(session, book, 29), steps);
      const card = (id: string) => reviewCard(session, book, id);
      const coverageOf = (): Array<[string, string, number | null]> => workspace(session, book).coverage
        .filter((row) => row.categoryId === STYLE || row.categoryId === PLOT).map((row) => [row.categoryId, row.state, row.lastRunOrdinal]);
      const coverageBefore = coverageOf();
      expect(coverageBefore).toEqual([[STYLE, 'current', 1], [PLOT, 'current', 1]]);
      const ran = await authorizeAndDrive(session, book, pinned);
      expect(ran.state).toBe('settled');
      expect(ran.findings.length).toBeGreaterThan(0);
      expect(ran.findings.every((finding) => finding.blockId === twentyNine.blockId && finding.markId !== null)).toBe(true);
      expect(ran.findings.some((finding) => finding.categoryId === PLOT)).toBe(true);
      expect(ran.procedure).toMatchObject({ versionId: steps.versionId, stopped: false, missing: false });
      expect(coverageOf()).toEqual(coverageBefore);
      expect(card(ran.reviewRunId)).toMatchObject({ item: { state: 'review-completed' }, result: { kind: 'review-run', reviewRunId: ran.reviewRunId }, selection: { manuscriptId: book.manuscriptId, fromBlockId: twentyNine.blockId } });
      const wholePinned = preparePinned(session, book, [STYLE, PLOT], WHOLE, steps);
      expect([workspace(session, book, ran.reviewRunId).run!.scope.kind, workspace(session, book, wholePinned.reviewRunId).run!.scope.kind])
        .toEqual(['selection', 'whole']);
      expect(store.inspectCapturedProcedure(steps.procedureId, null).versions[0]).toMatchObject({ runCount: 1, preparedRunCount: 1 });
    });
  }, 300_000);

  it('leaves series review for the editor to choose on a selection (#423)', async () => {
    await withSelectionProcedures(async (session, book, { source, steps, factual, series }) => {
      const { store } = session;
      expect(store.inspectCapturedProcedureRun(book.bookId, series.procedureId, null, 'selection').resolved!.steps).toEqual([
        { categoryId: STYLE, label: '体例与格式', available: true, unavailableReason: null, chosenApart: false },
        { categoryId: SERIES, label: '书系一致性', available: true, unavailableReason: null, chosenApart: true },
      ]);
      const unchosen = preparePinned(session, book, [STYLE], selectionAt(session, book, 29), series);
      expect(unchosen.categories.map((category) => category.categoryId)).toEqual([STYLE]);
      expect(unchosen.procedure!.leftOut).toEqual([{ categoryId: SERIES, label: '书系一致性', reason: PROCEDURE_STEP_NOT_CHOSEN, byChoice: true }]);
      expect(unchosen.scope.kind).toBe('selection');
      const chosen = preparePinned(session, book, [STYLE, SERIES], selectionAt(session, book, 29), series);
      expect(chosen.categories.map((category) => category.categoryId)).toEqual([STYLE, SERIES]);
      expect(chosen.procedure!.leftOut).toEqual([]);
      expect(storeCode(() => preparePinned(session, book, [SERIES], selectionAt(session, book, 29), series))).toBe('REVIEW_PROCEDURE_STEP_SKIPPED');
    });
  }, 300_000);

  it('keeps the now available factual step in a saved selection procedure (#1401)', async () => {
    await withSelectionProcedures(async (session, book, { source, steps, factual, series }) => {
      const { store } = session;
      const partial = preparePinned(session, book, [STYLE, FACTUAL], selectionAt(session, book, 29), factual);
      expect(partial.procedure!.leftOut).toEqual([]);
      expect(partial.categories.map((category) => category.categoryId)).toEqual([STYLE, FACTUAL]);
    });
  }, 300_000);

  it('refuses a selection of a Production Document\'s manuscript: no Task reads a document (the Owner, 2026-10-09)', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      const { store } = session;
      // A news release made from a source import of two of sample1's paragraphs; its manuscript is a branch of its own.
      const path = join(roots.inputRoot, '新闻稿初稿.docx');
      await composeRevisedDocx(path, { source: ADMITTED_BASELINE_DOCX, title: '新闻稿初稿', paragraphs: [21, 22].map((block) => ({ runs: [{ text: { block } }] })) });
      const staged = await store.stageSelectedManuscript(randomUUID(), path);
      const review = store.prepareSourceImportReview(staged.draftId, staged.draftVersion, { kind: 'existing-book', bookId: book.bookId, relationship: 'source-only', reuseSourceVersionId: null });
      const commitId = randomUUID();
      const commit = await store.commitSourceImport({ draftId: staged.draftId, expectedDraftVersion: review.draftVersion, reviewDigest: review.reviewDigest, commitId });
      await store.acknowledgeImportCompletion(commitId);
      const document = (await store.createProductionDocument({ bookId: book.bookId, typeId: 'news-release', sourceVersionId: commit.sourceVersionId })).document!;
      const documentBlock = store.baselineAnalysisLedger.readWorkingBlocks(document.branchId)[0]!;
      expect(documentBlock.blockId).toMatch(/^blk_[0-9a-f]{24}$/u);
      // The document's paragraph is no paragraph of the Book's manuscript: refused as a selection that is gone, nothing prepared.
      expect(storeMessage(() => store.createReviewRunPreparationWork(book.bookId, [TYPOS], { kind: 'selection', fromChapterBlockId: documentBlock.blockId, toChapterBlockId: documentBlock.blockId }, launchPolicy)))
        .toBe(SELECTION_GONE_REASON);
      expect(workspace(session, book).runs).toEqual([]);
      expect(store.inspectBookTasks(book.bookId, () => null).groups.every((group) => group.total === 0)).toBe(true);
    });
  }, 300_000);
});


describe('house preference review consumption (#911)', () => {
  it('automatically rebuilds eligible review feedback, stays neutral without policy admission, and freezes one pin per category Run', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      const first = await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], WHOLE));
      const finding = first.findings.find((entry) => entry.markId !== null)!;
      session.store.recordReviewFindingDisposition(book.bookId, first.reviewRunId, finding.findingId, '保留本书体例');
      const material = session.store.inspectLearningMaterials(book.bookId).books[0]!.materials.find((entry) => entry.kind === 'review-disposition')!;
      const decide = (choice: 'house' | 'book' | 'excluded' | 'deferred', expectedDecisions: number) => session.store.decideLearningMaterial({
        bookId: book.bookId, materialKey: material.materialKey, materialDigest: material.digest, expectedDecisions, choice, note: null,
      });
      decide('deferred', 0);
      expect(session.store.inspectHouseReviewPreference().current).toBeNull();
      decide('house', 1);
      const version = session.store.inspectHouseReviewPreference().current!;
      expect(version.sourceCount).toBe(1);
      expect(version.lines[0]!.sources[0]!.eligibilityDecisionId).toBeTruthy();
      const noPolicy = prepare(session, book, [TYPOS], WHOLE);
      expect(session.store.inspectTaskPlan({ bookId: book.bookId, kind: 'review-run', ref: noPolicy.reviewRunId }).scope.reference).toContain('本社审阅偏好未启用：当前策略未开放');
      const kind = reviewCategoryKindDefinition(TYPOS_AND_USAGE).kind;
      launchPolicy = withHouseReviewPreferenceFor(launchPolicy, kind);
      const admitted = prepare(session, book, [TYPOS], WHOLE);
      const plan = session.store.inspectTaskPlan({ bookId: book.bookId, kind: 'review-run', ref: admitted.reviewRunId });
      expect(plan.scope.reference.some((line) => line.includes('本社审阅偏好 v1'))).toBe(true);
      expect(plan.technical.some((line) => line.value.includes(version.versionId))).toBe(true);
      const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'));
      try {
        const pins = new HouseReviewPreferenceLedger(db);
        const task = admitted.categories[0]!.taskIntentId!;
        const pin = pins.pinned(task);
        expect(pin?.versionId).toBe(version.versionId);
        expect(db.prepare('SELECT count(*) AS n FROM review_run_preference_pins WHERE review_run_id = ?').get(admitted.reviewRunId)!.n).toBe(1);
        decide('excluded', 2);
        expect(session.store.inspectHouseReviewPreference().current!.ordinal).toBe(2);
        expect(pins.pinned(task)?.versionId).toBe(version.versionId);
        // Reopening the plan resolves the pinned definition, even after a newer empty house version.
        expect(session.store.inspectTaskPlan({ bookId: book.bookId, kind: 'review-run', ref: admitted.reviewRunId }).scope.reference.some((line) => line.includes('本社审阅偏好 v1'))).toBe(true);
        // The exclusion withdrew the pinned version's only material: the one approval is refused (Issue #912; LAUD-007).
        expect(() => session.store.authorizeReviewRun(book.bookId, admitted.reviewRunId, approvals(admitted))).toThrowError(/本社审阅偏好 v1 中有 1 条学习材料已停止今后使用/u);
      } finally { db.close(); }
    });
  }, 300_000);

  it('keeps a category Task\'s pinned version through the editor\'s plan revision, which the one approval then accepts (#911 review)', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      const first = await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], WHOLE));
      const finding = first.findings.find((entry) => entry.markId !== null)!;
      session.store.recordReviewFindingDisposition(book.bookId, first.reviewRunId, finding.findingId, '保留本书体例');
      const material = session.store.inspectLearningMaterials(book.bookId).books[0]!.materials.find((entry) => entry.kind === 'review-disposition')!;
      session.store.decideLearningMaterial({ bookId: book.bookId, materialKey: material.materialKey, materialDigest: material.digest, expectedDecisions: 0, choice: 'house', note: null });
      const version = session.store.inspectHouseReviewPreference().current!;
      launchPolicy = withHouseReviewPreferenceFor(launchPolicy, reviewCategoryKindDefinition(TYPOS_AND_USAGE).kind);
      const admitted = prepare(session, book, [TYPOS], WHOLE);
      const input = { bookId: book.bookId, kind: 'review-run' as const, ref: admitted.reviewRunId };
      let plan = session.store.inspectTaskPlan(input);
      const used = `错别字与规范用语：参考本社审阅偏好 v${version.ordinal}（来源：1 条已判定反馈）`;
      expect(plan.scope.reference).toContain(used);
      expect(plan.notDo.technical).toContain(HOUSE_PREFERENCE_NOT_RULE);
      expect(plan.scope.reference).not.toContain(HOUSE_PREFERENCE_CLOSED);
      plan = session.store.editTaskPlan({ ...input, planEnvelopeDigest: plan.edit.planEnvelopeDigest!, removedSteps: [], disallowedAdaptations: ['safe-retry'] });
      expect(plan.boundary.adaptable.find((entry) => entry.id === 'safe-retry')?.removed).toBe(true);
      expect(plan.scope.reference).toContain(used);
      const revised = workspace(session, book, admitted.reviewRunId).run!;
      expect(revised.categories[0]!.planEnvelopeDigest).not.toBe(admitted.categories[0]!.planEnvelopeDigest);
      // The revision is the same Task under the same contract: it reads the same pin, so its one approval stands.
      session.store.authorizeReviewRun(book.bookId, admitted.reviewRunId, approvals(revised));
      const report = session.store.generateReviewReport(book.bookId, admitted.reviewRunId).run!.report!;
      expect(report.record.categorySummaries.entries[0]!.basisStatement).toContain(`参考本社审阅偏好 v${version.ordinal}`);
    });
  }, 300_000);

  it('reads only admitted judgments made under its own scope (#911 review)', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      await arrangePreferenceJudgments(session, book);
      const record = session.store.inspectHouseReviewPreference();
      expect(record.operationalScope).toBe('development-ci');
      const version = record.current!;
      expect(version.sourceCount).toBe(2);
      expect(version.lines).toHaveLength(1);
      const text = version.lines[0]!.text;
      // #1408: the line is the editors' confirmed reasons alone; no mechanical tally or survival prefix reaches the model.
      for (const tally of ['采纳', '未采纳', '应用后', '注意编辑改写偏好']) expect(text).not.toContain(tally);
      expect(text).toContain('认为按规范改');
      expect(text).toContain('说不必改');
      for (const absent of ['周一', '郑三', '王四', '排除的理由']) expect(text).not.toContain(absent);
      expect(version.lines[0]!.sources[0]!.attribution).toMatchObject({ authors: ['周一'], editors: ['郑三'] });
      const original = session.store.baselineAnalysisLedger.launch;
      session.store.baselineAnalysisLedger.bindLaunch({ operationalScope: 'developer-live', policy: await resolveSourceCheckoutLaunchPolicy(roots.codeRoot, 'developer-live'), live: {
        route: DEVELOPER_LIVE_POLICY_BINDING.route, endpoint: DEVELOPER_LIVE_POLICY_BINDING.endpoint, model: DEVELOPER_LIVE_POLICY_BINDING.model,
        credentialSlot: DEVELOPER_LIVE_POLICY_BINDING.credentialSlot, credentialReference: DEVELOPMENT_OPENCODE_GO_CREDENTIAL_REFERENCE,
        runBudgetCeiling: { kind: 'tokens', maxTotalTokens: 500_000 } } });
      expect(session.store.rebuildHouseReviewPreference()).toMatchObject({ operationalScope: 'developer-live', current: null, history: [] });
      session.store.baselineAnalysisLedger.bindLaunch({ operationalScope: 'ordinary-production', policy: await resolveSourceCheckoutLaunchPolicy(roots.codeRoot, 'ordinary-production', null), live: null });
      expect(session.store.rebuildHouseReviewPreference()).toMatchObject({ operationalScope: 'ordinary-production', current: null, history: [] });
      session.store.baselineAnalysisLedger.bindLaunch(original);
      expect(session.store.rebuildHouseReviewPreference().current!.versionId).toBe(version.versionId);
    });
  }, 300_000);
});


function learnedCard({ reviewRunId, findingId }: { reviewRunId: string; findingId: string }) {
  const key = canonicalRecord({ kind: 'review-finding', reviewRunId, findingId }).digest;
  return withDatabase(db => readLearningMaterialEvent(db, key)?.version);
}

async function pendingSuggestion(session: Session, book: Book) {
  const run = await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], WHOLE));
  const finding = run.findings.find(f => f.status === 'pending' && f.replacement !== null && f.markId !== null)!;
  return { card: { reviewRunId: run.reviewRunId, findingId: finding.findingId }, markId: finding.markId!, blockId: finding.blockId, fromGrapheme: finding.fromGrapheme };
}

async function askCard(session: Session, card: { reviewRunId: string; findingId: string }, question = '请说明', answer = '合成说明') {
  const reply = await session.store.findingDialogue.follow({ ...card, question, basedOnRevisionId: null, clientCommandId: randomUUID() },
    async (binding, _message, beforeSend) => {
      beforeSend();
      return { kind: 'answered', binding: { kindId: 'review-finding-dialogue', promptContractDigest: 'a'.repeat(64),
        route: binding.route, model: binding.model, operationalScope: 'ordinary-production', policyRuleId: 'ordinary-production-review-finding-dialogue', fixtureSha256: null },
        text: JSON.stringify({ answer, revision: null }) };
    });
  return { kind: 'turn', turnId: reply.turns.at(-1)!.turnId } as const;
}

it('respects later editor restrictions while ignoring restrictions in AI answers', async () => {
  await withCapturedReviewBook(async (session, book) => {
    const { store } = session;
    const { card, markId } = await pendingSuggestion(session, book);
    await askCard(session, card, '以后全社统一检查错别字', '这次只改这本书，不要跨书使用');
    const check = (reason: string) => {
      store.recordChangeSuggestionDecision({ ...binding(session, book), markId, disposition: 'rejected', clientDecisionId: randomUUID(), editedText: null, reason });
      const key = learnedCard(card)!.materials.find(m => m.materialKey.startsWith('proposal-decision:'))!.materialKey;
      const material = store.inspectLearningMaterial(book.bookId, key);
      store.decideLearningMaterial({ bookId: book.bookId, materialKey: key, materialDigest: material.digest, expectedDecisions: material.decisions, choice: 'house', note: null });
      const version = learnedCard(card)!;
      expect(version.admission.scope).toBe('house');
      return resolveObservation(store.backgroundLearning.host, { eventKey: version.eventKey, version: version.version }, book.bookId);
    };
    expect(check('合成理由')).toMatchObject({ house: true, explicit: { kind: 'editor-words', field: 'editor-question' } });
    store.recordChangeSuggestionDecision({ ...binding(session, book), markId, disposition: 'withdrawn', clientDecisionId: randomUUID(), editedText: null, reason: null });
    expect(check('只限本书，不要用于所有书').house).toBe(false);
  });
});

it('holds a long marked dialogue intact and splits the other complete events across idle passes', async () => {
  await withCapturedReviewBook(async (session, book) => {
    const { store } = session;
    const { offer, controlEntries } = store.backgroundLearning.inspect();
    store.backgroundLearning.authorize({ expectedEntries: controlEntries, offerDigest: offer!.digest,
      budget: { maxPasses: 3, totalTokens: 600000, perPassTokens: 200000 } });
    const marked = [];
    for (const rounds of [6, 3, 3]) {
      const { card } = await pendingSuggestion(session, book);
      let target;
      for (let i = 0; i < rounds; i++) target = await askCard(session, card, '甲'.repeat(1500), '乙'.repeat(1500));
      expect(store.findingDialogue.remember({ ...card, target: target! }).state).toBe('recorded');
      marked.push({ card, target, key: learnedCard(card)!.eventKey });
    }
    for (const selected of marked.slice(1)) {
      const run = store.nextLearningCuration()!;
      expect(store.learningCurationCurrent(run)).toBe(true);
      expect(run.bundle).toMatchObject({ events: [{ eventKey: selected.key }] });
      store.baselineAnalysisLedger.settleCuration(run, 'failed', { transmitted: true, usage: null, proposals: 0, reason: '合成拒绝' });
    }
    expect(store.nextLearningCuration()).toBeNull();
    expect(store.backgroundLearning.inspect()).toMatchObject({ held: 3, queued: 0 });
    expect(learnedCard(marked[0]!.card)?.explicitIntent).toEqual({ kind: 'button', target: marked[0]!.target });
  });
}, 300_000);

it('keeps both cards on a shared mark through withdrawal, original Apply and undo (#1768)', async () => {
  await withCapturedReviewBook(async (session, book) => {
    const first = await pendingSuggestion(session, book);
    const { card, markId } = await pendingSuggestion(session, book);
    expect(markId).toBe(first.markId);
    expect(card.reviewRunId).not.toBe(first.card.reviewRunId);
    const { store } = session;
    const targets = [await askCard(session, first.card), await askCard(session, card)];
    const cards = [first.card, card];
    cards.forEach((entry, i) => store.findingDialogue.remember({ ...entry, target: targets[i]! }));
    const decisions = () => cards.map(entry => learnedCard(entry)!.finalDecision);
    for (const disposition of ['rejected', 'withdrawn'] as const) {
      store.recordChangeSuggestionDecision({ ...binding(session, book), markId, disposition, clientDecisionId: randomUUID(), editedText: null, reason: null });
      expect(decisions().map(d => d?.kind ?? null)).toEqual(Array(2).fill(disposition === 'withdrawn' ? null : 'rejected'));
    }
    const adopted = store.findingDialogue.adopt({ ...card, revisionId: null, clientCommandId: randomUUID() });
    expect(decisions()[0]?.kind).toBe('accepted');
    expect(decisions()[1]).toEqual(decisions()[0]);
    for (const entry of cards) expect(learnedCard(entry)!.originals).toContainEqual(expect.objectContaining({ kind: 'apply-effect', id: adopted.effectId }));
    const host = store.backgroundLearning.host;
    const refs = cards.map(entry => {
      const { eventKey, version } = learnedCard(entry)!;
      return { eventKey, version, weight: 'supporting' as const };
    });
    const rule = { scope: { kind: 'book' as const, bookId: book.bookId }, rule: '统一标点格式', editorialDimension: TYPOS, conditions: [], exceptions: [] };
    const assessNow = () => assess(rule.scope, evidenceFor(host, rule, refs, 'new'));
    const independentAcceptance = (offset: number) => {
      const view = store.getManuscriptWindow(book.manuscriptId, book.branchId, null);
      const block = view.blocks.find(b => b.blockId !== first.blockId && b.kind === 'paragraph' && graphemesOf(b.text).length > 10)!;
      store.createEditorialMark({ ...binding(session, book), clientMarkId: randomUUID(), baseRevisionId: view.revisionId,
        expectedJournalSequence: view.journalSequence, blockId: block.blockId, baseBlockDigest: block.digest,
        fromGrapheme: offset, toGrapheme: offset+1, selectedText: graphemesOf(block.text)[offset]!, kind: 'change-suggestion',
        highlightColor: null, body: '', proposedText: '合成建议', rationale: '合成理由' });
      const independent = String(host.authority.prepare('SELECT mark_id FROM editorial_marks ORDER BY rowid DESC LIMIT 1').get()!.mark_id);
      store.recordChangeSuggestionDecision({ ...binding(session, book), markId: independent, disposition: 'accepted-with-edit',
        clientDecisionId: randomUUID(), editedText: '合成改定', reason: null });
      const key = String(host.authority.prepare("SELECT event_key FROM learning_material_events WHERE kind='proposal-decision' ORDER BY rowid DESC LIMIT 1").get()!.event_key);
      refs.push({ eventKey: key, version: readLearningMaterialEvent(host.authority, key)!.version.version, weight: 'supporting' });
    };
    independentAcceptance(0);
    expect(assessNow()).toMatchObject({ state: 'held', basis: { independentEvents: 2 } });
    independentAcceptance(4);
    expect(assessNow()).toMatchObject({ state: 'active', basis: { independentEvents: 3 } });
    store.reverseAppliedChangeSuggestion({ ...binding(session, book), markId, clientEffectId: randomUUID() });
    expect(assessNow()).toMatchObject({ state: 'held', basis: { independentEvents: 2 } });
    expect(decisions()).toEqual([null, null]);
    cards.forEach((entry, i) => {
      const event = learnedCard(entry)!;
      expect(event.explicitIntent).toEqual({ kind: 'button', target: targets[i] });
      expect(event.originals.filter(r => r.kind === 'finding-turn').map(r => r.id)).toEqual([targets[i]!.turnId]);
    });
  });
});

it('keeps the current text without learning a rejection from a later button (#1768)', async () => {
  await withCapturedReviewBook(async (session, book) => {
    const { card, markId, blockId, fromGrapheme } = await pendingSuggestion(session, book);
    const target = await askCard(session, card);
    const { store } = session;
    const input = { ...binding(session, book), markId };
    store.recordChangeSuggestionDecision({ ...input, disposition: 'accepted-with-edit', clientDecisionId: randomUUID(), editedText: '合成改定', reason: null });
    expect(learnedCard(card)?.finalDecision?.kind).toBe('accepted-with-edit');
    const at = store.getManuscriptWindowAt(book.manuscriptId, book.branchId, { kind: 'block', blockId });
    const block = at.blocks.find(entry => entry.blockId === blockId)!;
    store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId: book.manuscriptId, branchId: book.branchId, baseRevisionId: at.revisionId,
      blockId, windowStartBlockId: at.blocks[0]!.blockId, baseBlockDigest: block.digest, expectedJournalSequence: at.journalSequence,
      fromGrapheme, toGrapheme: fromGrapheme + 1, insertText: '合成冲突' });
    store.resolveProposalConflict({ ...input, basisDigest: store.inspectProposalConflict(input).basisDigest, outcome: 'keep-current', draftOrdinal: null });
    expect(learnedCard(card)?.finalDecision).toBeNull();
    expect(store.findingDialogue.remember({ ...card, target }).state).toBe('recorded');
    expect(learnedCard(card)?.finalDecision).toBeNull();
    expect(store.findingDialogue.remember({ ...card, target }).state).toBe('already-recorded');
  });
});

it('blocks button intake for excluded Books and disabled learning (#1768)', async () => {
  await withCapturedReviewBook(async (session, book) => {
    const { card } = await pendingSuggestion(session, book);
    const { store } = session;
    const target = await askCard(session, card);
    const change = (input: { kind: 'switch'; enabled: boolean } | { kind: 'book'; bookId: string; excluded: boolean }) =>
      store.changeEditorialLearning({ ...input, expectedEntries: store.backgroundLearning.inspect().controlEntries });
    const dialogue = store.findingDialogue;
    const blocked = (reason: string) => {
      // Restoring a Book can re-admit its material as a new version. Compare across the button press only.
      const before = learnedCard(card)!;
      expect(before.explicitIntent).toBeNull();
      expect(dialogue.inspect(card)).toMatchObject({ rememberedTarget: null, rememberUnavailable: reason });
      expect(dialogue.remember({ ...card, target }).state).toBe('ineligible');
      expect(learnedCard(card)).toMatchObject({ version: before.version, explicitIntent: null });
    };

    change({ kind: 'book', bookId: book.bookId, excluded: true });
    blocked('本书已排除学习。');
    change({ kind: 'book', bookId: book.bookId, excluded: false });
    expect(dialogue.inspect(card).rememberUnavailable).toBeNull();
    change({ kind: 'switch', enabled: false });
    blocked('学习已关闭。');

    change({ kind: 'switch', enabled: true });
    expect(dialogue.inspect(card)).toMatchObject({ rememberedTarget: null, rememberUnavailable: null });
    const restored = learnedCard(card)!;
    expect(restored.explicitIntent).toBeNull();
    expect(dialogue.remember({ ...card, target }).state).toBe('recorded');
    expect(learnedCard(card)).toMatchObject({ version: restored.version + 1, explicitIntent: { kind: 'button', target } });
    expect(dialogue.remember({ ...card, target }).state).toBe('already-recorded');
    expect(learnedCard(card)?.version).toBe(restored.version + 1);
  });
});

it('answers only on request, retains versions and guards the original Apply after revised adoption (#1770)', async () => {
  await withCapturedReviewBook(async (session, book) => {
    const run = await authorizeAndDrive(session, book, prepare(session, book, [TYPOS], WHOLE));
    const finding = run.findings.find(f => f.status === 'pending' && f.replacement !== null && f.markId !== null)!;
    const card = { reviewRunId: run.reviewRunId, findingId: finding.findingId };
    const original = workingText(session, book);
    const questions: string[] = [];
    const send: import('../../src/service/review/finding-operations.js').FindingSend = async (binding, message, beforeSend) => {
      expect(binding.model === session.capture!.launch.live!.model).toBe(true);
      const request = JSON.parse(message);
      expect(request.original.quote === finding.quote && request.original.observation === finding.note).toBe(true);
      expect(request.turns.length).toBe(questions.length);
      questions.push(request.question);
      beforeSend();
      if (questions.length === 3) return { kind: 'failed', outcomeUnknown: true, code: 'OUTCOME_UNKNOWN', message: '' };
      return { kind: 'answered', binding: { kindId: 'review-finding-dialogue', promptContractDigest: 'a'.repeat(64),
        route: binding.route, model: binding.model, operationalScope: 'ordinary-production', policyRuleId: 'ordinary-production-review-finding-dialogue', fixtureSha256: null },
        text: JSON.stringify({ answer: '说明', revision: questions.length === 1 ? null : { observation: '修正', replacement: '合成修正' } }) };
    };
    const first = { ...card, question: '为什么', basedOnRevisionId: null, clientCommandId: randomUUID() };
    expect((await session.store.findingDialogue.follow(first, send)).revisions).toHaveLength(0);
    await session.store.findingDialogue.follow(first, send);
    const reply = await session.store.findingDialogue.follow({ ...first, question: '请修正', clientCommandId: randomUUID() }, send);
    const revisionId = reply.revisions[0]!.revisionId;
    const target = { kind: 'revision', revisionId } as const;
    expect(session.store.findingDialogue.remember({ ...card, target }).state).toBe('recorded');
    const version = learnedCard(card)!.version;
    expect(session.store.findingDialogue.remember({ ...card, target }).state).toBe('already-recorded');
    expect(learnedCard(card)!.version).toBe(version);
    await session.store.findingDialogue.follow({ ...first, basedOnRevisionId: revisionId, clientCommandId: randomUUID() }, send);
    expect(questions).toHaveLength(3);
    expect(session.store.findingDialogue.inspect(card).turns.map(t => t.outcome)).toEqual(['explanation', 'revision', 'outcome-unknown']);
    await session.store.findingDialogue.follow({ ...first, basedOnRevisionId: revisionId, clientCommandId: randomUUID() }, send);
    expect(learnedCard(card)!.originals.filter(r => r.kind === 'finding-turn')).toHaveLength(4);
    expect(learnedCard(card)?.explicitIntent).toEqual({ kind: 'button', target });
    expect(workingText(session, book).get(finding.blockId) === original.get(finding.blockId)).toBe(true);
    const cancellation = new AbortController();
    const expired = Promise.withResolvers<void>();
    const unsent = session.store.findingDialogue.follow({ ...first, clientCommandId: randomUUID() },
      async (binding, message, beforeSend) => {
        await expired.promise;
        beforeSend();
        return send(binding, message, beforeSend);
      }, { signal: cancellation.signal, beforeSend: () => {}, settle: async operation => operation() });
    cancellation.abort();
    const delayed = Promise.withResolvers<void>();
    const pending = { ...first, clientCommandId: randomUUID() };
    const late = session.store.findingDialogue.follow(pending, async (...args) => {
      const answer = await send(...args);
      await delayed.promise;
      return answer;
    });
    expired.resolve();
    await expect(unsent).rejects.toMatchObject({ name: 'AbortError' });
    const inFlight = session.store.findingDialogue.inspect(card).turns;
    expect(inFlight).toHaveLength(5);
    expect(inFlight.at(-1)?.outcome).toBe('outcome-unknown');
    const command = { ...card, revisionId, clientCommandId: randomUUID() };
    const adoption = session.store.findingDialogue.adopt(command);
    const adoptedVersion = learnedCard(card)!.version;
    delayed.resolve();
    const stale = await late;
    expect(stale.turns).toMatchObject([{ outcome: 'outcome-unknown', answer: null }]);
    expect(stale.revisions).toEqual([]);
    expect(learnedCard(card)!.version).toBe(adoptedVersion);
    await session.store.findingDialogue.follow(pending, send);
    expect(questions).toHaveLength(5);
    expect(session.store.findingDialogue.adopt(command)).toEqual(adoption);
    expect(learnedCard(card)?.finalDecision?.kind).toBe('accepted-with-edit');
    expect(workingText(session, book).get(finding.blockId)?.includes('合成修正')).toBe(true);
    session.store.reverseAppliedChangeSuggestion({ ...binding(session, book), markId: finding.markId!, clientEffectId: randomUUID() });
    expect(() => session.store.applyChangeSuggestion({ ...binding(session, book), markId: finding.markId!, clientEffectId: randomUUID(),
      interaction: 'accept-and-apply', editedText: null, reason: null })).toThrowError(expect.objectContaining({ code: 'REVIEW_FINDING_ALREADY_ADOPTED' }));
    expect(session.store.findingDialogue.inspect(card).adoption).toEqual(adoption);
    expect(learnedCard(card)).toMatchObject({ finalDecision: null, explicitIntent: { kind: 'button', target } });
  });
});

describe('one-step review launch (#1455)', () => {
  it('explains a review cancellation refusal without naming only a series stop (#1656)', async () => {
    await withCapturedReviewBook(async (session, book) => {
      const run = session.store.launchReviewRun({ bookId: book.bookId, clientCommandId: randomUUID(), categoryIds: [TYPOS], scope: WHOLE }, launchPolicy).projection.run!;
      await session.driver.drive(run.reviewRunId);
      expect(() => session.store.cancelReviewRun(book.bookId, run.reviewRunId)).toThrowError(expect.objectContaining({ code: 'REVIEW_RUN_NOT_CANCELLABLE', message: '这次审阅不能在这里取消；如有正在运行或已暂停的任务，请从任务计划中取消。' }));
    });
  });
  it.each([false, true])('relaunches a finished review through its original request, remembered=%s (#1656)', async remembered => {
    await withCapturedReviewBook(async (session, book) => {
      const input = { bookId: book.bookId, clientCommandId: randomUUID(), categoryIds: [TYPOS], scope: WHOLE };
      const first = session.store.launchReviewRun(input, launchPolicy).projection.run!;
      expect(session.store.inspectTaskPlan({ bookId: book.bookId, kind: 'review-run', ref: first.reviewRunId }).relaunch).toBeNull();
      await session.driver.drive(first.reviewRunId);
      const definition = reviewCategoryKindDefinition(TYPOS_AND_USAGE);
      const before = session.store.inspectReviewCategory(book.bookId, definition);
      const recipe = session.store.inspectTaskPlan({ bookId: book.bookId, kind: 'review-run', ref: first.reviewRunId }).relaunch!;
      expect(recipe.operation).toBe('launchReviewRun');
      if (recipe.operation !== 'launchReviewRun') throw new Error('expected review launch');
      expect(recipe.input).toMatchObject({ categoryIds: input.categoryIds, scope: input.scope });
      // A remembered model that is gone starts nothing and gives way to no other (#1887); cleared, the role's own is used.
      if (remembered) expect(() => session.store.launchReviewRun({ ...recipe.input, clientCommandId: randomUUID(), rememberedChoice: true,
        executionConfig: { modelConnectionId: randomUUID(), modelId: 'removed-review-model' } }, launchPolicy)).toThrowError(expect.objectContaining({ code: 'MODEL_CONNECTION_REMOVED' }));
      const request = { ...recipe.input, clientCommandId: randomUUID(), executionConfig: remembered ? {} : { modelId: 'account-future-model', reasoningEffort: 'low' } };
      const launched = session.store.launchReviewRun(request, launchPolicy).projection;
      const next = launched.run!;
      const after = session.store.inspectReviewCategory(book.bookId, definition);
      expect(after.providerResolutionPlan!.executionRoute).toMatchObject(remembered ? { model: session.store.getConfiguredModelRoleBinding('main-editorial')!.model } : { model: 'account-future-model', reasoningEffort: 'low' });
      expect(launched.launchNotice).toBeUndefined();
      expect(after.planEnvelope!.promptContractDigest).toBe(before.planEnvelope!.promptContractDigest);
      expect(session.store.launchReviewRun(request, launchPolicy).projection.run!.reviewRunId).toBe(next.reviewRunId);
      expect(() => session.store.launchReviewRun({ ...request, clientCommandId: randomUUID() }, launchPolicy)).toThrowError(expect.objectContaining({ code: 'TASK_RELAUNCH_STALE' }));
      await session.driver.drive(next.reviewRunId);
    });
  });
  it('omits an unsent effort from the request, card, report and task row while keeping the role default', async () => {
    await withCapturedReviewBook(async (session, book) => {
      const binding = session.store.getConfiguredModelRoleBinding('main-editorial')!;
      session.store.selectMainRoleModel('opencode-go', binding.model, 'high');
      const defaults = session.store.getConfiguredModelRoleBinding('main-editorial')!;
      const label = session.store.getModelServiceModels('opencode-go').find(model => model.modelId === defaults.model)!.modelLabel;
      const launched = session.store.launchReviewRun({ bookId: book.bookId, clientCommandId: randomUUID(), categoryIds: [TYPOS], scope: WHOLE,
        executionConfig: { modelId: defaults.model, reasoningEffort: 'off' } }, launchPolicy).projection.run!;
      await session.driver.drive(launched.reviewRunId);
      const run = session.store.generateReviewReport(book.bookId, launched.reviewRunId).run!;
      expect(run.state).toBe('settled');
      expect(run.modelLabel).toBe(label);
      expect(run.report!.record.run.modelLabel).toBe(label);
      expect(session.capture!.wireRequests.length).toBeGreaterThan(0);
      expect(session.capture!.wireRequests.every(request => request.reasoning_effort === undefined)).toBe(true);
      const card = session.store.getEditorialMarkCard(book.manuscriptId, book.branchId, run.findings[0]!.markId!);
      expect(card.source.modelLabel).toBe(label);
      const task = session.store.inspectBookTasks(book.bookId, () => null).groups.flatMap(group => group.items)
        .find(entry => entry.item.target.kind === 'review' && entry.item.target.reviewRunId === launched.reviewRunId);
      expect(task!.item.modelLabel).toBe(label);
      expect(session.store.getConfiguredModelRoleBinding('main-editorial')).toEqual(defaults);
    });
  });
  it('starts once for a command and refuses changed inputs under that identity', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      const input = { bookId: book.bookId, clientCommandId: randomUUID(), categoryIds: [TYPOS], scope: WHOLE };
      const first = session.store.launchReviewRun(input, launchPolicy);
      const repeated = session.store.launchReviewRun(input, launchPolicy);
      expect(first.repeated).toBe(false);
      expect(repeated.repeated).toBe(true);
      expect(repeated.projection.run!.reviewRunId).toBe(first.projection.run!.reviewRunId);
      expect(() => session.store.launchReviewRun({ ...input, categoryIds: [STYLE] }, launchPolicy)).toThrowError(expect.objectContaining({ code: 'TASK_LAUNCH_COMMAND_CHANGED', message: expect.stringContaining('请重新发起') }));
      await session.driver.drive(first.projection.run!.reviewRunId);
      const finished = workspace(session, book, first.projection.run!.reviewRunId).run!;
      expect(finished.state).toBe('settled');
      expect(finished.findings.length).toBeGreaterThan(0);
    });
  });
  it('keeps concurrent launch choices and replay independent of later role settings', async () => {
    await withCapturedReviewBook(async (session, firstBook) => {
      const secondBook = await importSample1Book(session.store, roots.codeRoot, '并行审阅');
      await pinEditorialWorkspaceProfileRevision2(session.store, secondBook.bookId);
      const defaults = session.store.getConfiguredModelRoleBinding('main-editorial')!;
      const input = { bookId: firstBook.bookId, clientCommandId: randomUUID(), categoryIds: [TYPOS], scope: WHOLE,
        executionConfig: { modelId: defaults.model, reasoningEffort: 'high' } };
      const first = session.store.launchReviewRun(input, launchPolicy).projection.run!;
      const second = session.store.launchReviewRun({ ...input, bookId: secondBook.bookId, clientCommandId: randomUUID(),
        executionConfig: { modelId: 'account-future-model', reasoningEffort: 'low' } }, launchPolicy).projection.run!;
      expect(session.store.getConfiguredModelRoleBinding('main-editorial')).toEqual(defaults);
      const definition = reviewCategoryKindDefinition(TYPOS_AND_USAGE);
      expect(session.store.inspectReviewCategory(firstBook.bookId, definition).providerResolutionPlan!.executionRoute).toMatchObject({ model: defaults.model, reasoningEffort: 'high' });
      expect(session.store.inspectReviewCategory(secondBook.bookId, definition).providerResolutionPlan!.executionRoute).toMatchObject({ model: 'account-future-model', reasoningEffort: 'low' });
      session.store.selectMainRoleModel('opencode-go', defaults.model, 'off');
      expect(session.store.launchReviewRun(input, launchPolicy).projection.run!.reviewRunId).toBe(first.reviewRunId);
      await Promise.all([session.driver.drive(first.reviewRunId), session.driver.drive(second.reviewRunId)]);
      for (const [book, runId, effort] of [[firstBook, first.reviewRunId, 'high'], [secondBook, second.reviewRunId, 'low']] as const) {
        const run = session.store.generateReviewReport(book.bookId, runId).run!;
        expect(run.state).toBe('settled');
        expect(run.modelLabel).toContain(`@${effort}`);
        expect(run.report?.record.run.modelLabel).toContain(`@${effort}`);
        expect(workspace(session, book).runs.find(item => item.reviewRunId === runId)?.modelLabel).toContain(`@${effort}`);
        const task = session.store.inspectBookTasks(book.bookId, () => null).groups.flatMap(group => group.items)
          .find(entry => entry.item.target.kind === 'review' && entry.item.target.reviewRunId === runId);
        expect(task?.item.modelLabel).toContain(`@${effort}`);
        expect(run.findings.length).toBeGreaterThan(0);
        const card = session.store.getEditorialMarkCard(book.manuscriptId, book.branchId, run.findings[0]!.markId!);
        expect(card.source.modelLabel).toContain(`@${effort}`);
      }
    });
  });

  it('pins text typed after opening the surface and refuses vanished selected block identities', async () => {
    await withBook('sample1-review-cross-chapter-authored', async (session, book) => {
      const shown = session.store.getManuscriptWindow(book.manuscriptId, book.branchId, null);
      appendToFirstBlock(session, book);
      const current = session.store.getManuscriptWindow(book.manuscriptId, book.branchId, null);
      expect(current.journalSequence).toBeGreaterThan(shown.journalSequence);
      const launched = session.store.launchReviewRun({ bookId: book.bookId, clientCommandId: randomUUID(), categoryIds: [TYPOS], scope: WHOLE }, launchPolicy).projection.run!;
      expect(launched.manuscript.journalSequence).toBe(current.journalSequence);
      const second = await importSample1Book(session.store, roots.codeRoot, '选区检查');
      await pinEditorialWorkspaceProfileRevision2(session.store, second.bookId);
      const blocks = session.store.baselineAnalysisLedger.readWorkingBlocks(second.branchId);
      const first = blocks.find((block, index) => block.kind === 'paragraph' && blocks[index + 1]?.kind === 'paragraph')!;
      const gone = blocks.find(block => block.position === first.position + 1)!;
      const window = session.store.getManuscriptWindowAt(second.manuscriptId, second.branchId, { kind: 'block', blockId: first.blockId });
      session.store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId: second.manuscriptId, branchId: second.branchId,
        baseRevisionId: window.revisionId, blockId: first.blockId, windowStartBlockId: window.blocks[0]!.blockId,
        baseBlockDigest: first.digest, expectedJournalSequence: window.journalSequence, fromGrapheme: first.graphemes, toGrapheme: first.graphemes,
        insertText: '', structure: { kind: 'merge', mergedBlockId: gone.blockId, mergedBlockDigest: gone.digest } });
      expect(session.store.baselineAnalysisLedger.readWorkingBlocks(second.branchId).some(block => block.blockId === gone.blockId)).toBe(false);
      expect(() => session.store.launchReviewRun({ bookId: second.bookId, clientCommandId: randomUUID(), categoryIds: [TYPOS],
        scope: { kind: 'selection', fromChapterBlockId: gone.blockId, toChapterBlockId: gone.blockId } }, launchPolicy))
        .toThrowError(expect.objectContaining({ code: 'REVIEW_SCOPE_INVALID', message: expect.stringContaining('重新选择') }));
      expect(workspace(session, second).run).toBeNull();
    });
  });

  it('reads search availability for the task connection without changing role defaults or preparing a run', async () => {
    await withCapturedReviewBook(async (session, book) => {
      const defaults = session.store.getConfiguredModelRoleBinding('main-editorial');
      const connection = session.store.getModelServiceRouteConnection('deepseek-open-platform')!;
      session.store.saveModelServiceConnection(connection.connectionName, connection.credentialReference, 'ready', 'deepseek-open-platform');
      const before = workspace(session, book);
      const next = session.store.inspectReviewWorkspace(book.bookId, null, undefined, undefined,
        { modelConnectionId: connection.connectionId, modelId: connection.binding.modelId });
      expect(before.categories.find(category => category.categoryId === FACTUAL)!.networkUnavailable).toBe(true);
      const factual = next.categories.find(category => category.categoryId === FACTUAL)!;
      expect(factual.networkUnavailable).toBe(false);
      expect(factual.basis.modelChannelSearchLabel).toContain('DeepSeek');
      expect(next.run).toBeNull(); expect(next.runs).toHaveLength(0);
      expect(session.store.getConfiguredModelRoleBinding('main-editorial')).toEqual(defaults);
    });
  });

});


async function openLaunchedLifecycle(scope: 'development-ci' | 'ordinary-production', wrap?: (owner: BaselineAnalysisExecutionOwner) => ReviewRunExecutionOwner, seed = false): Promise<Session> {
  if (scope === 'development-ci') return open('sample1-review-cross-chapter-authored', wrap, undefined, seed);
  const session = await openLayeredSelection({}, seed);
  return wrap === undefined ? session : { ...session, driver: new ReviewRunDriver(session.store.reviewRunDriveSteps, wrap(session.owner)) };
}

describe.each(['development-ci', 'ordinary-production'] as const)('%s launched review lifecycle regressions (#1455)', scope => {
  it('cancels a review stopped between categories before relaunch (#1656)', async () => {
    const session = await openLaunchedLifecycle(scope, undefined, true);
    try {
      const book = await importBook(session);
      const first = session.store.launchReviewRun({ bookId: book.bookId, clientCommandId: randomUUID(), categoryIds: [TYPOS, STYLE], scope: WHOLE }, launchPolicy).projection.run!;
      const steps = session.store.reviewRunDriveSteps;
      const firstCategory = new ReviewRunDriver({ ...steps, begin: id => steps.begin(id).slice(0, 1) }, session.owner);
      try { await firstCategory.drive(first.reviewRunId); } finally { await firstCategory.dispose(); }
      expect(workspace(session, book, first.reviewRunId).run).toMatchObject({ state: 'partial', canContinue: true });
      const recipe = session.store.inspectTaskPlan({ bookId: book.bookId, kind: 'review-run', ref: first.reviewRunId }).relaunch!;
      expect(recipe.cancelsFirst).toEqual({ operation: 'cancelReviewRun', input: { bookId: book.bookId, reviewRunId: first.reviewRunId } });
      expect(recipe.summary).toEqual(['先取消这项未完成的任务，再重新开始。', '重新开始一项新任务，已完成的内容不会带入。']);
      if (recipe.operation !== 'launchReviewRun') throw new Error('expected review launch');
      const request = { ...recipe.input, clientCommandId: randomUUID() };
      const { bookId: _book, ...previewInput } = request;
      const beforePreview = previewRowCounts();
      const preview = session.store.previewTaskLaunch({ bookId: book.bookId, launch: { operation: 'launchReviewRun', input: previewInput } }, launchPolicy);
      expect(previewRowCounts()).toEqual(beforePreview);
      expect(() => session.store.launchReviewRun(request, launchPolicy)).toThrowError(expect.objectContaining({ code: 'TASK_RELAUNCH_STALE' }));
      session.store.cancelReviewRun(book.bookId, first.reviewRunId);
      expect(workspace(session, book, first.reviewRunId).run).toMatchObject({ state: 'cancelled', canContinue: false });
      const next = session.store.launchReviewRun(request, launchPolicy).projection.run!;
      const { reviewAssignments, ...planPreview } = preview;
      if (scope === 'ordinary-production') {
        expect(reviewAssignments?.map(line => line.split(' · ')[0])).toEqual(['错别字与规范用语', '体例与格式', '全书审阅统合总结']);
        expect(reviewAssignments?.every(line => line.includes('opencode-go / deepseek-v4.1-flash'))).toBe(true);
      } else expect(reviewAssignments).toBeUndefined();
      expect({ ...planPreview, bookBrief: undefined, startReceipt: undefined }).toEqual(launchPreviewProjection(session.store.inspectTaskPlan({ bookId: book.bookId, kind: 'review-run', ref: next.reviewRunId }), frozenReviewUnits(roots.dataRoot, next.reviewRunId)));
      await session.driver.drive(next.reviewRunId);
    } finally { await close(session); }
  });

  it('relaunches a paused review only after its own cancellation settles (#1656)', async () => {
    let gated: GatedOwner | null = null;
    const session = await openLaunchedLifecycle(scope, inner => (gated = new GatedOwner(inner, 2)), true);
    try {
      const book = await importBook(session);
      const first = session.store.launchReviewRun({ bookId: book.bookId, clientCommandId: randomUUID(), categoryIds: [TYPOS, STYLE], scope: WHOLE }, launchPolicy).projection.run!;
      const loop = session.driver.drive(first.reviewRunId); await gated!.reached;
      const paused = session.store.requestTaskRunControl({ bookId: book.bookId, kind: 'review-run', ref: first.reviewRunId, action: 'pause' });
      session.owner.pauseRun(paused.runRecordId!, paused.ledger); gated!.release(); await loop;
      const recipe = session.store.inspectTaskPlan({ bookId: book.bookId, kind: 'review-run', ref: first.reviewRunId }).relaunch!;
      expect(recipe.cancelsFirst?.operation).toBe('controlTaskRun');
      if (recipe.operation !== 'launchReviewRun') throw new Error('expected review launch');
      const request = { ...recipe.input, clientCommandId: randomUUID() };
      const { bookId: _book, ...previewInput } = request;
      const beforePreview = previewRowCounts();
      const preview = session.store.previewTaskLaunch({ bookId: book.bookId, launch: { operation: 'launchReviewRun', input: previewInput } }, launchPolicy);
      expect(previewRowCounts()).toEqual(beforePreview);
      expect(() => session.store.launchReviewRun(request, launchPolicy)).toThrowError(expect.objectContaining({ code: 'TASK_RELAUNCH_STALE' }));
      const cancelled = session.store.requestTaskRunControl({ bookId: book.bookId, kind: 'review-run', ref: first.reviewRunId, action: 'cancel' });
      session.owner.cancelRun(cancelled.runRecordId!, cancelled.ledger); await session.owner.whenIdle();
      session.store.finishCancelledReviewRun(cancelled.runRecordId!);
      expect(() => session.store.launchReviewRun({ ...request, relaunchOf: { ...request.relaunchOf!, revision: `0:0:0:${'a'.repeat(64)}` } }, launchPolicy))
        .toThrowError(expect.objectContaining({ code: 'TASK_RELAUNCH_STALE' }));
      const next = session.store.launchReviewRun(request, launchPolicy).projection.run!;
      expect(next.reviewRunId).not.toBe(first.reviewRunId);
      const { reviewAssignments, ...planPreview } = preview;
      if (scope === 'ordinary-production') {
        expect(reviewAssignments?.map(line => line.split(' · ')[0])).toEqual(['错别字与规范用语', '体例与格式', '全书审阅统合总结']);
        expect(reviewAssignments?.every(line => line.includes('opencode-go / deepseek-v4.1-flash'))).toBe(true);
      } else expect(reviewAssignments).toBeUndefined();
      expect({ ...planPreview, bookBrief: undefined, startReceipt: undefined }).toEqual(launchPreviewProjection(session.store.inspectTaskPlan({ bookId: book.bookId, kind: 'review-run', ref: next.reviewRunId }), frozenReviewUnits(roots.dataRoot, next.reviewRunId)));
      await session.driver.drive(next.reviewRunId);
    } finally { (gated as GatedOwner | null)?.release(); await close(session); }
  });

  it.each(['cancel', 'pause'] as const)('keeps undispatched categories free when the first category is %s', async (action) => {
    let gated: GatedOwner | null = null;
    const session = await openLaunchedLifecycle(scope, inner => (gated = new GatedOwner(inner, 2)), true);
    try {
      const book = await importBook(session);
      const input = { bookId: book.bookId, clientCommandId: randomUUID(), categoryIds: [TYPOS, STYLE], scope: WHOLE };
      const run = session.store.launchReviewRun(input, launchPolicy).projection.run!;
      const loop = session.driver.drive(run.reviewRunId);
      await gated!.reached;
      const stopped = session.store.requestTaskRunControl({ bookId: book.bookId, kind: 'review-run', ref: run.reviewRunId, action });
      if (action === 'cancel') session.owner.cancelRun(stopped.runRecordId!, stopped.ledger);
      else session.owner.pauseRun(stopped.runRecordId!, stopped.ledger);
      gated!.release(); await loop;
      expect(session.store.inspectTaskPlan({ bookId: book.bookId, kind: 'review-run', ref: run.reviewRunId }).relaunch)
        .toMatchObject({ operation: 'launchReviewRun' });
      const beforeReplay = categoryEventTrail(run.reviewRunId), sent = session.capture?.wireRequests.length;
      await driveLaunchedReviewRun(session.driver, session.store.launchReviewRun(input, launchPolicy));
      expect(categoryEventTrail(run.reviewRunId)).toEqual(beforeReplay);
      if (session.capture !== undefined) expect(session.capture.wireRequests).toHaveLength(sent!);
      expect(session.store.inspectReviewCategory(book.bookId, reviewCategoryKindDefinition(STYLE_AND_FORMAT)).run).toBeNull();
      if (action === 'cancel') {
        expect(workspace(session, book, run.reviewRunId).run!.categories[1]!.state).toBe('refused');
        const next = session.store.launchReviewRun({ bookId: book.bookId, clientCommandId: randomUUID(), categoryIds: [STYLE], scope: WHOLE }, launchPolicy).projection.run!;
        await session.driver.drive(next.reviewRunId);
        expect(workspace(session, book, next.reviewRunId).run!.state).toBe('settled');
      } else {
        await session.driver.continue(run.reviewRunId);
        expect(workspace(session, book, run.reviewRunId).run!.categories.every(category => category.state === 'settled')).toBe(true);
      }
    } finally { (gated as GatedOwner | null)?.release(); await close(session); }
  });

  it('cancels a launched run after restart and immediately launches an undispatched category again', async () => {
    let book!: Book, reviewRunId!: string;
    const first = await openLaunchedLifecycle(scope, undefined, true);
    try {
      book = await importBook(first);
      reviewRunId = first.store.launchReviewRun({ bookId: book.bookId, clientCommandId: randomUUID(), categoryIds: [TYPOS, STYLE], scope: WHOLE }, launchPolicy).projection.run!.reviewRunId;
      const steps = first.store.reviewRunDriveSteps, handoff = steps.start(reviewRunId, TYPOS)!;
      handoff.ledger.recordRunState(handoff.runRecordId, 'admitted', { detail: '测试中断前已进入调度。' });
      handoff.ledger.recordRunState(handoff.runRecordId, 'executing', { detail: '测试中断前正在运行。' });
      steps.recordDispatch(reviewRunId, TYPOS, handoff.runRecordId);
    } finally { await close(first); }
    const second = await openLaunchedLifecycle(scope);
    try {
      const cancelled = second.store.requestTaskRunControl({ bookId: book.bookId, kind: 'review-run', ref: reviewRunId, action: 'cancel' });
      if (cancelled.runRecordId !== null) second.owner.cancelRun(cancelled.runRecordId, cancelled.ledger);
      expect(workspace(second, book, reviewRunId).run!.categories[1]!.state).toBe('refused');
      const next = second.store.launchReviewRun({ bookId: book.bookId, clientCommandId: randomUUID(), categoryIds: [STYLE], scope: WHOLE }, launchPolicy).projection.run!;
      await second.driver.drive(next.reviewRunId);
      expect(workspace(second, book, next.reviewRunId).run!.state).toBe('settled');
    } finally { await close(second); }
  });
});

it('transmits a non-default channel and model with effort and stamps its card, report and task row', async () => {
    await withCapturedReviewBook(async (session, book) => {
      const chosen = session.store.getModelServiceRouteConnection('opencode-go')!;
      const defaultConnection = session.store.getModelServiceRouteConnection('deepseek-open-platform')!;
      session.store.saveModelServiceConnection(defaultConnection.connectionName, defaultConnection.credentialReference, 'ready', 'deepseek-open-platform');
      session.store.selectModelServiceRoute('deepseek-open-platform');
      const defaults = session.store.getConfiguredModelRoleBinding('main-editorial');
      const input = { bookId: book.bookId, clientCommandId: randomUUID(), categoryIds: [TYPOS], scope: WHOLE,
        executionConfig: { modelConnectionId: chosen.connectionId, modelId: 'account-future-model', reasoningEffort: 'high' } };
      const launched = session.store.launchReviewRun(input, launchPolicy).projection.run!;
      await session.driver.drive(launched.reviewRunId);
      expect(session.capture!.wireRequests.length).toBeGreaterThan(0);
      expect(session.capture!.wireRequests.every(request => request.model === 'account-future-model' && request.reasoning_effort === 'high')).toBe(true);
      const run = session.store.generateReviewReport(book.bookId, launched.reviewRunId).run!;
      expect(run.state).toBe('settled');
      expect(run.modelLabel).toBe('account-future-model@high');
      expect(run.report!.record.run.modelLabel).toBe('account-future-model@high');
      const card = session.store.getEditorialMarkCard(book.manuscriptId, book.branchId, run.findings.find(finding => finding.markId !== null)!.markId!);
      expect(card.source.modelLabel).toBe('account-future-model@high');
      expect(session.store.inspectBookTasks(book.bookId, () => null).groups.flatMap(group => group.items).find(entry => entry.item.target.kind === 'review' && entry.item.target.reviewRunId === run.reviewRunId)!.item.modelLabel).toBe('account-future-model@high');
      expect(session.store.getConfiguredModelRoleBinding('main-editorial')).toEqual(defaults);
    });
});


it('reconnects an offline ordinary review with every category on its launched model after defaults change (#1455)', async () => {
  const session = await openLayeredSelection({}, true);
  try {
    const book = await importBook(session), defaults = session.store.getConfiguredModelRoleBinding('main-editorial')!;
    const input = { bookId: book.bookId, clientCommandId: randomUUID(), categoryIds: [TYPOS, STYLE], scope: WHOLE,
      executionConfig: { modelId: 'account-future-model', reasoningEffort: 'high' } };
    const launched = session.store.launchReviewRun(input, launchPolicy, 'when-online');
    expect(launched.projection.run!.state).toBe('waiting');
    seedModelEfforts(session.store, 'opencode-go', { 'account-future-model': ['low'] });
    expect(() => session.store.launchReviewRun({ ...input, clientCommandId: randomUUID() }, launchPolicy)).toThrowError(expect.objectContaining({
      code: 'MODEL_EFFORT_INVALID', message: '之前选的强度现在不可用，请重新选择。',
    }));
    const repeated = session.store.launchReviewRun(input, launchPolicy);
    expect(repeated).toMatchObject({ repeated: true, projection: { run: { reviewRunId: launched.projection.run!.reviewRunId, state: 'waiting' } } });
    await driveLaunchedReviewRun(session.driver, repeated);
    expect(categoryEventTrail(launched.projection.run!.reviewRunId)).toEqual([]);
    expect(session.capture!.wireRequests).toHaveLength(0);
    session.store.selectMainRoleModel('opencode-go', defaults.model, 'off');
    const changedDefault = session.store.getConfiguredModelRoleBinding('main-editorial');
    const waiting = session.store.waitingTaskRuns(book.bookId).find(run=>run.kind==='review-run')!;
    expect(session.store.taskPreflightDrift(waiting)).toEqual([]);
    let driven = Promise.resolve();
    session.store.admitWaitingReviewRun(waiting.ref, () => { driven = session.driver.drive(waiting.ref); });
    await driven;
    const run = session.store.generateReviewReport(book.bookId, waiting.ref).run!;
    expect(run.state).toBe('settled');
    expect(run.modelLabel).toBe('account-future-model@high');
    expect(run.report!.record.run.modelLabel).toBe(run.modelLabel);
    for (const definition of [TYPOS_AND_USAGE, STYLE_AND_FORMAT]) {
      const category = session.store.inspectReviewCategory(book.bookId, reviewCategoryKindDefinition(definition));
      expect(category.providerResolutionPlan!.executionRoute).toMatchObject({ model: 'account-future-model', reasoningEffort: 'high' });
      expect(category.taskOutcome!.report!.modelLabel).toBe(run.modelLabel);
    }
    expect(session.capture!.wireRequests.length).toBeGreaterThan(0);
    expect(session.capture!.wireRequests.every(request=>request.model==='account-future-model' && request.reasoning_effort==='high')).toBe(true);
    expect(session.store.getConfiguredModelRoleBinding('main-editorial')).toEqual(changedDefault);
  } finally { await close(session); }
});

it('cancels an offline ordinary review before any category starts and immediately relaunches them (#1455)', async () => {
  const session = await openLayeredSelection({}, true);
  try {
    const book = await importBook(session);
    const input = { bookId: book.bookId, clientCommandId: randomUUID(), categoryIds: [TYPOS, STYLE], scope: WHOLE,
      executionConfig: { modelId: 'account-future-model', reasoningEffort: 'high' } };
    const waiting = session.store.launchReviewRun(input, launchPolicy, 'when-online').projection.run!;
    session.store.cancelWaitingTask({ bookId: book.bookId, kind: 'review-run', ref: waiting.reviewRunId });
    const cancelled = workspace(session, book, waiting.reviewRunId).run!;
    expect(cancelled.state).toBe('cancelled');
    expect(cancelled.categories.map(category=>category.state)).toEqual(['refused','refused']);
    expect(session.capture!.wireRequests).toHaveLength(0);
    const next = session.store.launchReviewRun({ ...input, clientCommandId: randomUUID() }, launchPolicy);
    await driveLaunchedReviewRun(session.driver, next);
    expect(workspace(session, book, next.projection.run!.reviewRunId).run!.state).toBe('settled');
  } finally { await close(session); }
});

it('continues an ordinary launched review after its running ledger view is evicted from the bounded cache (#1455)', async () => {
  const session = await openLayeredSelection({}, true);
  const gated = new GatedOwner(session.owner, 2), driver = new ReviewRunDriver(session.store.reviewRunDriveSteps, gated);
  try {
    const book = await importBook(session);
    const run = session.store.launchReviewRun({ bookId: book.bookId, clientCommandId: randomUUID(), categoryIds: [TYPOS, STYLE], scope: WHOLE,
      executionConfig: { modelId: 'account-future-model', reasoningEffort: 'high' } }, launchPolicy).projection.run!;
    const driving = driver.drive(run.reviewRunId); await gated.reached;
    // The bounded cache is keyed by Review Run. One other Book can supply all the entries needed to evict the held Run.
    const other = await importSample1Book(session.store, roots.codeRoot, 'L2 sample1 缓存中的审阅');
    await pinEditorialWorkspaceProfileRevision2(session.store, other.bookId);
    const evictingRuns = new Set<string>();
    for (let index = 0; index < 33; index += 1) {
      const launched = session.store.launchReviewRun({ bookId: other.bookId, clientCommandId: randomUUID(), categoryIds: [TYPOS], scope: WHOLE }, launchPolicy);
      const reviewRunId = launched.projection.run!.reviewRunId;
      session.store.inspectReviewWorkspace(other.bookId, reviewRunId);
      evictingRuns.add(reviewRunId);
    }
    expect(evictingRuns.size).toBe(33);
    const restored = session.store.inspectReviewWorkspace(book.bookId, run.reviewRunId).run!;
    expect(restored.state).toBe('running'); expect(restored.modelLabel).toBe('account-future-model@high');
    const defaults = session.store.getConfiguredModelRoleBinding('main-editorial')!;
    session.store.selectMainRoleModel('opencode-go', defaults.model, 'off');
    gated.release(); await driving;
    const settled = session.store.generateReviewReport(book.bookId, run.reviewRunId).run!;
    expect(settled.state).toBe('settled'); expect(settled.modelLabel).toBe('account-future-model@high');
    expect(settled.categories.every(category=>category.state==='settled')).toBe(true);
    expect(session.capture!.wireRequests.length).toBeGreaterThan(0);
    expect(session.capture!.wireRequests.every(request=>request.model==='account-future-model' && request.reasoning_effort==='high')).toBe(true);
  } finally { gated.release(); await close(session); }
});

it('replays a committed launch after restart and drives it once without a second send (#1455)', async () => {
  let book!: Book;
  const clientCommandId = randomUUID();
  let reviewRunId!: string;
  await withSession('sample1-review-cross-chapter-authored', async session => {
    book = await importBook(session);
    reviewRunId = session.store.launchReviewRun({ bookId: book.bookId, clientCommandId, categoryIds: [TYPOS, STYLE], scope: WHOLE }, launchPolicy).projection.run!.reviewRunId;
    // The process closes after commit, before it could acknowledge or start the driver.
  }, true);
  await withSession('sample1-review-cross-chapter-authored', async session => {
    const input = { bookId: book.bookId, clientCommandId, categoryIds: [TYPOS, STYLE], scope: WHOLE };
    const repeated = session.store.launchReviewRun(input, launchPolicy);
    expect(repeated.repeated).toBe(true);
    expect(repeated.projection.run!.reviewRunId).toBe(reviewRunId);
    await Promise.all([driveLaunchedReviewRun(session.driver, repeated), driveLaunchedReviewRun(session.driver, session.store.launchReviewRun(input, launchPolicy))]);
    const events = categoryEventTrail(reviewRunId);
    expect(events.filter(([, state]) => state === 'dispatched')).toHaveLength(2);
    expect(workspace(session, book, reviewRunId).run!.state).toBe('settled');
    await driveLaunchedReviewRun(session.driver, session.store.launchReviewRun(input, launchPolicy));
    expect(categoryEventTrail(reviewRunId)).toEqual(events);
  });
});

it('replays a shutdown-interrupted ordinary review without resending its ended category and keeps later categories on the launch binding (#1455)', async () => {
  let reached!: () => void, release!: () => void;
  const held = new Promise<void>(resolve => { reached = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
  let checkpointHeld = false;
  const first = await openLayeredSelection({ unitHold: async settled => {
    if (settled > 0 && !checkpointHeld) { checkpointHeld = true; reached(); await gate; }
  } }, true);
  const book = await importBook(first);
  const input = { bookId: book.bookId, clientCommandId: randomUUID(), categoryIds: [TYPOS, STYLE, PLOT], scope: WHOLE,
    executionConfig: { modelId: 'account-future-model', reasoningEffort: 'high' } };
  const run = first.store.launchReviewRun(input, launchPolicy).projection.run!;
  const loop = first.driver.driveLaunch(run.reviewRunId);
  try {
    await Promise.race([held, loop.then(() => { throw new Error('review-ended-before-checkpoint-hold'); })]);
  } finally {
    const closing = close(first); release(); await closing; await loop;
  }
  const earlierRequests = [...first.capture!.requests], earlierWire = [...first.capture!.wireRequests];
  const second = await openLayeredSelection();
  try {
    second.store.reconcileStoppedReviewCategoryRuns();
    const defaults = second.store.getConfiguredModelRoleBinding('main-editorial')!;
    second.store.selectMainRoleModel('opencode-go', defaults.model, 'off');
    const replay = second.store.launchReviewRun(input, launchPolicy);
    expect(replay).toMatchObject({ repeated: true });
    expect(replay.projection.run!.reviewRunId).toBe(run.reviewRunId);
    expect(second.store.reviewRunDriveSteps.launchDriveMode!(run.reviewRunId)).toBe('start');
    await driveLaunchedReviewRun(second.driver, replay);
    const resumed = workspace(second, book, run.reviewRunId).run!;
    // Ordinary non-factual categories end on shutdown; their kept partial result is never sent again.
    expect(resumed.state).toBe('partial');
    expect(resumed.categories.map(category => category.state)).toEqual(['interrupted', 'settled', 'settled']);
    const units = [...earlierRequests, ...second.capture!.requests].filter(request => request.stage === 'units');
    expect(new Set(units.map(request => request.requestDigest)).size).toBe(units.length);
    expect([...earlierWire, ...second.capture!.wireRequests].every(request => request.model === 'account-future-model' && request.reasoning_effort === 'high')).toBe(true);
    const sent = second.capture!.wireRequests.length;
    await driveLaunchedReviewRun(second.driver, second.store.launchReviewRun(input, launchPolicy));
    expect(second.capture!.wireRequests).toHaveLength(sent);
  } finally { await close(second); }
});

it('launches historical model-free baseline leads offline without a credential or waiting candidate (#1455)', async () => {
  // Explicitly reconstruct the retained v1 category owner; current v2 plot review remains model-backed.
  const session = await open('sample1-review-cross-chapter-authored', undefined, 1, true);
  try {
    const book = await importBook(session); await runBaseline(session, book);
    const policy = await resolveSourceCheckoutLaunchPolicy(roots.codeRoot, 'ordinary-production', null);
    session.store.baselineAnalysisLedger.bindLaunch({ operationalScope: 'ordinary-production', live: null, policy });
    session.store.waitingTaskRuns(null);
    const launched = session.store.launchReviewRun({ bookId: book.bookId, clientCommandId: randomUUID(), categoryIds: [PLOT], scope: WHOLE }, policy, 'when-online');
    expect(launched.projection.run!.categories[0]!.taskIntentId).toBeNull();
    expect(session.store.waitingTaskRuns(book.bookId)).toEqual([]);
    await driveLaunchedReviewRun(session.driver, launched);
    expect(workspace(session, book, launched.projection.run!.reviewRunId).run!.state).toBe('settled');
  } finally { await close(session); }
});
