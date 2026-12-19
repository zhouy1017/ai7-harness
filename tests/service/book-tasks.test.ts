import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BaselineAnalysisStore } from '../../src/service/analysis/baseline-analysis-store.js';
import { AnalysisError } from '../../src/service/analysis/canonical.js';
import { EditorialStore } from '../../src/service/store.js';
import { resolveSourceCheckoutLaunchPolicy } from '../../src/service/launch-policy.js';
import { BaselineAnalysisExecutionOwner } from '../../src/service/analysis/execution.js';
import { loadModelFixture, type ResolvedModelFixture } from '../../src/service/provider/model-fixture.js';
import { ReviewRunDriver } from '../../src/service/review/review-run-driver.js';
import {
  BASELINE_ANALYSIS_MODE_GOALS,
  BASELINE_ANALYSIS_TASK_GOAL,
  MAX_FRAME_BYTES,
  type BaselineAnalysisProjection,
  type BaselineAnalysisUpdateRequest,
  type BookTaskGroupKey,
  type BookTasksProjection,
  type LaunchPolicyProjection,
  type ReviewRunProjection,
  type ReviewRunScopeRequest,
} from '../../src/shared/protocol.js';
import { TYPOS_AND_USAGE, STYLE_AND_FORMAT } from '../support/review-categories.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';
import {
  importSample1Book,
  pinEditorialWorkspaceProfileRevision2,
  recordMissingCredentialConnection,
  requireExactSample1,
} from '../support/sample1-baseline.js';

// One explicit model-request capability per test application.
// Registered first: the stack-ordered final hook runs after existing consumer teardown.
let requestGovernor: ModelRequestGovernor;
beforeEach(() => { requestGovernor = new ModelRequestGovernor(); });
afterEach(async () => { requestGovernor.close(); await requestGovernor.whenIdle(); });

// Service-integration suite (L2) for the 任务 panel (Issue #423, plan slice S77a; editor-surfaces §1 任务面, V2-UX-TASK-044):
// the real store over exact `sample1`, the one execution owner and the Review Run drive loop, with the AI7 local
// deterministic adapter where a Run has to execute. Each case reads one Book's Tasks as the product's own operations
// made them — a plan nobody started, a Run in flight, its completion, a Task cancelled before it read anything, a 审阅
// prepared and then on the manuscript — and proves the read writes nothing and names no other Book's Task.

const FIXTURES_ROOT = resolve(fileURLToPath(new URL('../fixtures/model/', import.meta.url)));
const WHOLE: ReviewRunScopeRequest = { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null };
const CONTROL = {
  induceUnprovableReconciliation: false,
  persistLegacyReviewedDraft: false,
  induceReimportProofTamper: false,
  induceAbandonObjectRemovalFailure: false,
  interruptAfterAbandonObjectRemoval: false,
  baselineAnalysisRoute: null,
};

let roots: ServiceTestRoots;
let launchPolicy: LaunchPolicyProjection;

beforeEach(async () => {
  roots = await createSeededServiceTestRoots('ai7-service-book-tasks-');
  launchPolicy = await resolveSourceCheckoutLaunchPolicy(roots.codeRoot);
  expect(launchPolicy.integrityState).toBe('verified');
});

afterEach(async () => {
  await roots.dispose();
});

function open(route: ResolvedModelFixture): Promise<EditorialStore> {
  return EditorialStore.open(roots.dataRoot, roots.codeRoot, {
    ...CONTROL,
    baselineAnalysisRoute: { fixtureIdentity: route.identity, fixtureSha256: route.sha256, fixtureLineage: route.lineage },
  });
}

function ownerOf(store: EditorialStore, fixture: ResolvedModelFixture): BaselineAnalysisExecutionOwner {
  return new BaselineAnalysisExecutionOwner({ requestGovernor, ledger: store.baselineAnalysisLedger, launchPolicy, fixture, secretResolver: { resolve: async () => null } });
}

async function importBook(store: EditorialStore, title: string, first: boolean): Promise<{ bookId: string }> {
  await requireExactSample1(roots.codeRoot);
  const imported = await importSample1Book(store, roots.codeRoot, title);
  await pinEditorialWorkspaceProfileRevision2(store, imported.bookId);
  // One Main Editorial Role connection for the whole store: a second one would move every prepared plan.
  if (first) recordMissingCredentialConnection(store, 'L2 主编辑连接');
  return imported;
}

function prepare(store: EditorialStore, bookId: string, update: BaselineAnalysisUpdateRequest | null): BaselineAnalysisProjection {
  const goal = update === null ? BASELINE_ANALYSIS_TASK_GOAL : BASELINE_ANALYSIS_MODE_GOALS[update.mode];
  let progress = store.createBaselineAnalysisPreparationWork(bookId, goal, update, launchPolicy);
  while (!progress.done) progress = store.advanceBaselineAnalysisPreparationWork(progress.workId!);
  return progress.projection!;
}

/** Every row of every relation as one digest per relation: what a read must leave exactly as it found it. */
function relationDigests(): Record<string, string> {
  const database = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
  try {
    const tables = (database.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>)
      .map((row) => row.name);
    return Object.fromEntries(tables.map((table) => {
      const rows = database.prepare(`SELECT * FROM "${table}"`).all()
        .map((row) => JSON.stringify(row, (_key, value: unknown) => value instanceof Uint8Array ? Buffer.from(value).toString('hex') : value))
        .sort();
      return [table, createHash('sha256').update(rows.join('\n')).digest('hex')] as const;
    }));
  } finally {
    database.close();
  }
}

/** Read the panel twice around a digest of every relation: the two answers agree and nothing moved. */
function readWritingNothing(read: () => BookTasksProjection): BookTasksProjection {
  const before = relationDigests();
  const first = read();
  const second = read();
  expect(relationDigests()).toEqual(before);
  expect(second).toEqual(first);
  expect(Buffer.byteLength(JSON.stringify(first), 'utf8')).toBeLessThan(MAX_FRAME_BYTES);
  return first;
}

function states(projection: BookTasksProjection, key: BookTaskGroupKey): string[] {
  return projection.groups.find((group) => group.key === key)!.items.map((entry) => `${entry.item.state}/${entry.item.nextStep}`);
}

describe('the 任务 panel over the real store on exact sample1', () => {
  it('keeps in-flight reviews visible across Books and a later round, refreshing progress without any damaged records', async () => {
    const store = await open(await loadModelFixture(FIXTURES_ROOT, 'sample1-review-cross-chapter-authored'));
    const start = (bookId: string, categoryId: string) => {
      let work = store.createReviewRunPreparationWork(bookId, [categoryId], WHOLE, launchPolicy);
      while (!work.done) work = store.advanceReviewRunPreparationWork(work.workId!);
      const run = work.projection!.run!;
      store.authorizeReviewRun(bookId, run.reviewRunId, [{ categoryId, planEnvelopeDigest: run.categories[0]!.planEnvelopeDigest! }]);
      const steps = store.reviewRunDriveSteps;
      const { ledger, runRecordId } = steps.start(run.reviewRunId, categoryId)!;
      ledger.recordRunState(runRecordId, 'admitted', { detail: '已接收' });
      ledger.recordRunState(runRecordId, 'executing', { detail: '正在执行' });
      steps.recordDispatch(run.reviewRunId, categoryId, runRecordId);
      return runRecordId;
    };
    try {
      const first = (await importBook(store, '进行中甲', true)).bookId;
      const second = (await importBook(store, '进行中乙', false)).bookId;
      const a = start(first, TYPOS_AND_USAGE.categoryId), b = start(second, TYPOS_AND_USAGE.categoryId);
      let done = 1;
      const progress = (id: string) => ({ unitsSettled: id === a ? done : 0, unitsTotal: 8, currentUnitOrdinal: 2,
        currentUnitStartedAt: null, attemptState: null, completedAttempts: 1, longestSettledUnitMs: null, stage: 'units' as const });
      const read = () => store.inspectTaskOverview(progress, 3, () => null, false).groups.flatMap(group => group.items);
      expect(read().find(row => row.runRecordId === a)?.progress?.done).toBe(1);
      const c = start(first, STYLE_AND_FORMAT.categoryId);
      done = 3;
      const tasks = read();
      expect(tasks.map(row => row.runRecordId).sort()).toEqual([a, b, c].sort());
      expect(tasks.find(row => row.runRecordId === a)?.progress?.done).toBe(3);
      expect(store.inspectGlobalAttention(progress, true).groups.find(group => group.key === 'active')?.total).toBe(3);
      expect(store.inspectBookTasks(second, progress).groups.flatMap(group => group.items).map(row => row.item.book.bookId)).toEqual([second]);
    } finally { store.close(); }
  });

  it('isolates one unreadable plan across three Books, preserving a later round and only the original verified report', async () => {
    const fixture = await loadModelFixture(FIXTURES_ROOT, 'sample1-review-cross-chapter-authored');
    const store = await open(fixture), owner = ownerOf(store, fixture);
    const driver = new ReviewRunDriver(store.reviewRunDriveSteps, owner);
    const round = (bookId: string, category = TYPOS_AND_USAGE.categoryId) => {
      let work = store.createReviewRunPreparationWork(bookId, [category], WHOLE, launchPolicy);
      while (!work.done) work = store.advanceReviewRunPreparationWork(work.workId!);
      const run = work.projection!.run!;
      store.authorizeReviewRun(bookId, run.reviewRunId, run.categories.filter(c => c.planEnvelopeDigest !== null)
        .map(c => ({ categoryId: c.categoryId, planEnvelopeDigest: c.planEnvelopeDigest! })));
      return run;
    };
    try {
      const { bookId } = await importBook(store, '审阅甲', true);
      const old = round(bookId);
      await driver.drive(old.reviewRunId);
      const report = store.generateReviewReport(bookId, old.reviewRunId).run!.report!;
      const newer = round(bookId, STYLE_AND_FORMAT.categoryId);
      const second = round((await importBook(store, '审阅乙', false)).bookId);
      const third = round((await importBook(store, '审阅丙', false)).bookId);
      // Damage only the old synthetic test row. Restore the ledger trigger in the same transaction.
      const damage = (trigger: 'analysis_plan_records_no_delete' | 'review_reports_no_update', sql: string, id: string) => {
        const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'));
        try {
          const guard = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'trigger' AND name = ?").get(trigger)!;
          db.exec(`BEGIN; DROP TRIGGER ${trigger}`);
          expect(db.prepare(sql).run(id).changes).toBe(1);
          db.exec(String(guard.sql));
          db.exec('COMMIT');
        } finally { db.close(); }
      };
      damage('analysis_plan_records_no_delete',
        "DELETE FROM analysis_plan_records WHERE task_intent_id = ? AND component = 'run-source-scope'", old.categories[0]!.taskIntentId!);
      const taskList = () => store.inspectTaskOverview(() => null, 2, () => null, false).groups.flatMap(g => g.items);
      const overview = taskList();
      const attention = store.inspectGlobalAttention(() => null, false).groups.flatMap(g => g.items);
      const issue = { reason: 'incomplete', reviewRunId: old.reviewRunId, ordinal: 1, reportAvailable: true };
      expect(overview.find(row => row.attention.historyIssue)).toMatchObject({ state: 'waiting', plan: null, attention: { historyIssue: issue } });
      expect(attention.find(row => row.historyIssue)?.historyIssue).toEqual(issue);
      for (const run of [newer, second, third]) for (const rows of [overview, attention]) expect(rows.some(row => row.itemId === `review:${run.reviewRunId}`)).toBe(true);
      expect(store.inspectReviewWorkspace(bookId, null).run?.reviewRunId).toBe(newer.reviewRunId);
      expect(store.inspectReviewWorkspace(bookId, old.reviewRunId)).toMatchObject({ run: null, historical: { issue, report: { digest: report.digest } } });
      expect(() => store.inspectReviewWorkspace(bookId, second.reviewRunId)).toThrow(expect.objectContaining({ code: 'REVIEW_RUN_NOT_FOUND' }));
      damage('review_reports_no_update', "UPDATE review_reports SET sha256 = printf('%064d', 0) WHERE review_run_id = ?", old.reviewRunId);
      expect(store.inspectReviewWorkspace(bookId, old.reviewRunId).historical).toMatchObject({
        issue: { reason: 'report', reportAvailable: false }, report: null,
      });
      expect(taskList().find(row => row.attention.historyIssue)).toMatchObject({ result: null, plan: null });
      const original = BaselineAnalysisStore.prototype.frozenPlan;
      const fault = vi.spyOn(BaselineAnalysisStore.prototype, 'frozenPlan').mockImplementation(function (this: BaselineAnalysisStore, id, digest) {
        if (id === old.categories[0]!.taskIntentId) throw new AnalysisError('ANALYSIS_HISTORY_NOT_SETTLED', 'unknown');
        return original.call(this, id, digest);
      });
      expect(store.inspectReviewWorkspace(bookId, old.reviewRunId).historical?.issue.reason).toBe('unconfirmed');
      fault.mockImplementation(() => { throw new Error('database unavailable'); });
      expect(taskList).toThrow('database unavailable');
    } finally {
      vi.restoreAllMocks();
      await driver.dispose(); await owner.dispose(); store.close();
    }
  }, 300_000);

  it('follows one Book\'s baseline Tasks from a plan nobody started to a completion and a cancellation, lists no other Book\'s, and writes nothing', async () => {
    const fixture = await loadModelFixture(FIXTURES_ROOT, 'sample1-baseline-happy');
    const store = await open(fixture);
    const owner = ownerOf(store, fixture);
    const read = (bookId: string): BookTasksProjection => store.inspectBookTasks(bookId, (runRecordId) => owner.progressFor(runRecordId));
    try {
      const bookA = await importBook(store, 'L2 任务面 甲', true);
      const bookB = await importBook(store, 'L2 任务面 乙', false);

      // A plan prepared and not started: 等你处理, with 查看计划并开始 — and 待我处理 lists none of it.
      const prepared = prepare(store, bookA.bookId, null);
      const waiting = readWritingNothing(() => read(bookA.bookId));
      expect(waiting.groups.map((group) => group.key)).toEqual(['waiting', 'running', 'recent']);
      expect(states(waiting, 'waiting')).toEqual(['analysis-prepared/view-plan']);
      expect(waiting.groups[0]!.items[0]!.item.target).toEqual({ kind: 'analysis-plan', bookId: bookA.bookId, taskIntentId: prepared.taskIntent!.taskIntentId });
      expect([states(waiting, 'running'), states(waiting, 'recent'), waiting.running]).toEqual([[], [], false]);
      expect(store.inspectGlobalAttention((runRecordId) => owner.progressFor(runRecordId), owner.busy).groups.every((group) => group.items.length === 0)).toBe(true);
      // The other Book has nothing, and this Book's plan is not its.
      expect(readWritingNothing(() => read(bookB.bookId)).groups.every((group) => group.total === 0)).toBe(true);

      // Started: the one Run in flight is 进行中, and the panel follows it.
      owner.admitAndDispatch(store.authorizeBaselineAnalysis(bookA.bookId, prepared.taskIntent!.taskIntentId, prepared.planEnvelope!.digest).dispatchRunRecordId!);
      const inFlight = read(bookA.bookId);
      expect(inFlight.running).toBe(true);
      expect(states(inFlight, 'waiting')).toEqual([]);
      expect(states(inFlight, 'running')).toHaveLength(1);
      expect(['analysis-queued/view-run', 'analysis-running/view-run']).toContain(states(inFlight, 'running')[0]);
      await owner.whenIdle();

      // Finished: 最近完成, naming the revision it formed, which 查看结果 opens.
      const settled = store.inspectBaselineAnalysis(bookA.bookId);
      expect(settled.state).toBe('settled');
      const done = readWritingNothing(() => read(bookA.bookId));
      expect([states(done, 'waiting'), states(done, 'running'), done.running]).toEqual([[], [], false]);
      expect(states(done, 'recent')).toEqual(['analysis-completed/view-run']);
      expect(done.groups[2]!.items[0]!.result).toEqual({ kind: 'analysis-revision', revisionId: settled.resultSetRevision!.revisionId });
      expect(done.groups[2]!.items[0]!.item.facts.revisionOrdinal).toBe(1);

      // A second Task, left executing with nothing executing it and then cancelled: it read nothing, so it formed no
      // result, and it stands first in 最近完成 as 已取消 — which 待我处理 never lists.
      const again = prepare(store, bookA.bookId, { mode: 'reanalyze-book', selectedRange: null });
      const againId = again.taskIntent!.taskIntentId;
      const runRecordId = store.authorizeBaselineAnalysis(bookA.bookId, againId, again.planEnvelope!.digest).dispatchRunRecordId!;
      store.baselineAnalysisLedger.recordRunState(runRecordId, 'admitted', { detail: '已进入 AI7 调度器（单槽位）。' });
      store.baselineAnalysisLedger.recordRunState(runRecordId, 'executing', { detail: '执行绑定已持久化并核对；开始逐单元执行。' });
      expect(states(read(bookA.bookId), 'waiting')).toEqual(['analysis-orphaned/view-run']);
      expect(store.requestBaselineAnalysisCancel(bookA.bookId, againId)).toBe(runRecordId);
      expect(owner.cancelRun(runRecordId, store.baselineAnalysisLedger)).toBe('settled');
      const cancelled = readWritingNothing(() => read(bookA.bookId));
      expect(states(cancelled, 'recent')).toEqual(['analysis-cancelled/view-run', 'analysis-completed/view-run']);
      expect(cancelled.groups[2]!.items[0]!.result).toBeNull();
      expect(cancelled.groups[2]!.items[0]!.item.target).toEqual({ kind: 'analysis', bookId: bookA.bookId, taskIntentId: againId });
      expect(store.inspectGlobalAttention((id) => owner.progressFor(id), owner.busy).groups.flatMap((group) => group.items).map((item) => item.state))
        .not.toContain('analysis-cancelled');
      expect(readWritingNothing(() => read(bookB.bookId)).groups.every((group) => group.total === 0)).toBe(true);
      store.markCleanShutdown();
    } finally {
      await owner.dispose();
      store.close();
    }
  }, 300_000);

  it('lists a 审阅 prepared and not started in 等你处理, and once on the manuscript in 最近完成 with its Run as the result', async () => {
    const fixture = await loadModelFixture(FIXTURES_ROOT, 'sample1-review-cross-chapter-authored');
    const store = await open(fixture);
    const owner = ownerOf(store, fixture);
    const read = (bookId: string): BookTasksProjection => store.inspectBookTasks(bookId, (runRecordId) => owner.progressFor(runRecordId));
    try {
      const book = await importBook(store, 'L2 任务面 审阅', true);
      let progress = store.createReviewRunPreparationWork(book.bookId, [TYPOS_AND_USAGE.categoryId], WHOLE, launchPolicy);
      while (!progress.done) progress = store.advanceReviewRunPreparationWork(progress.workId!);
      const run: ReviewRunProjection = progress.projection!.run!;
      const prepared = readWritingNothing(() => read(book.bookId));
      expect(states(prepared, 'waiting')).toEqual(['review-prepared/view-plan']);
      expect(prepared.groups[0]!.items[0]!.item.target).toEqual({ kind: 'review-plan', bookId: book.bookId, reviewRunId: run.reviewRunId });
      expect(prepared.groups[0]!.items[0]!.item.facts.categories.map((category) => category.label)).toEqual([TYPOS_AND_USAGE.label]);

      store.authorizeReviewRun(book.bookId, run.reviewRunId, run.categories
        .filter((category) => category.planEnvelopeDigest !== null)
        .map((category) => ({ categoryId: category.categoryId, planEnvelopeDigest: category.planEnvelopeDigest! })));
      const driver = new ReviewRunDriver(store.reviewRunDriveSteps, owner);
      await driver.drive(run.reviewRunId);
      await driver.dispose();
      const done = readWritingNothing(() => read(book.bookId));
      expect([states(done, 'waiting'), states(done, 'running')]).toEqual([[], []]);
      expect(states(done, 'recent')).toEqual(['review-completed/view-review']);
      expect(done.groups[2]!.items[0]!.result).toEqual({ kind: 'review-run', reviewRunId: run.reviewRunId });
      store.markCleanShutdown();
    } finally {
      await owner.dispose();
      store.close();
    }
  }, 300_000);
});
