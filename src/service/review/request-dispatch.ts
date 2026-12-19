import type { LaunchPolicyProjection, ReconnectPreflightProjection, ReviewOperation, ServiceRequest, ServiceSuccessResponse } from '../../shared/protocol.js';
import type { BaselineAnalysisExecutionOwner } from '../analysis/execution.js';
import type { BackgroundAnalysisDispatcher } from '../background-analysis.js';
import type { TaskPlanConnectivity } from '../connectivity.js';
import type { CooperativeJobOwner } from '../cooperative-jobs.js';
import type { EditorialStore } from '../store.js';
import { StoreError } from '../store-records.js';
import { isReviewOperation } from './request-frames.js';
import { driveLaunchedReviewRun, type ReviewRunDriver } from './review-run-driver.js';

// 返稿续审 has its own frame. Its start uses the same driver and admission as a new review.
type Operation = ReviewOperation | 'launchContinuation';
type ReviewRequest = Extract<ServiceRequest, { op: Operation }>;

export function isReviewRequest(request: ServiceRequest): request is ReviewRequest {
  return request.op === 'launchContinuation' || isReviewOperation(request.op);
}

/**
 * Hand an approved Review Run to its drive loop (Issue #417, B2). The loop runs on its own and records
 * whatever each category comes to, so nothing awaits it here; only taking the Run can fail, at once,
 * and that refusal is the operation's answer. A store refusal is already coded, and a fatal store error
 * must reach the service's own handling unchanged.
 */
export function driveReviewRun(reviewRuns: ReviewRunDriver, reviewRunId: string, resume = false,
  launched?: Parameters<typeof driveLaunchedReviewRun>[1]): void {
  try {
    void (launched === undefined ? resume ? reviewRuns.continue(reviewRunId) : reviewRuns.drive(reviewRunId) : driveLaunchedReviewRun(reviewRuns, launched));
  } catch (error) {
    if (error instanceof StoreError || !(error instanceof Error && 'code' in error && typeof error.code === 'string')) throw error;
    throw new StoreError(error.code, error.message.length > 0 ? error.message : '审阅未能开始。');
  }
}

/** The service owns the lifetime of each of these objects, including the driver shutdown barrier. */
interface ReviewDispatchContext {
  store: EditorialStore;
  jobs: Pick<CooperativeJobOwner, 'startReviewRunPreparation'>;
  analysisExecution: Pick<BaselineAnalysisExecutionOwner, 'busy' | 'liveCredentialReadiness' | 'whenBackgroundIdle' | 'progressFor'>;
  reviewRuns: ReviewRunDriver;
  launchPolicy: LaunchPolicyProjection;
  connectivity: { planConnectivity: TaskPlanConnectivity; preflight(): Promise<ReconnectPreflightProjection> };
  background: Pick<BackgroundAnalysisDispatcher, 'nudge'>;
}

export async function dispatchReviewRequest(
  request: ReviewRequest, context: ReviewDispatchContext,
): Promise<Extract<ServiceSuccessResponse, { op: Operation }>> {
  const { store, jobs, analysisExecution, reviewRuns, launchPolicy, connectivity, background } = context;
  const analysisProgress = (runRecordId: string) => analysisExecution.progressFor(runRecordId);
  switch (request.op) {
    // 审阅 (Issue #417, plan slice S69). Every answer that shows a Run reads the one owner's progress, so
    // a category executing now carries its Measured Run Progress.
    case 'inspectReviewWorkspace':
      // The page and the four filters of the results; a key the caller left out reads as none.
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: { ...store.inspectReviewWorkspace(request.input.bookId, request.input.reviewRunId, analysisProgress, {
          findingsAfterOrdinal: request.input.findingsAfterOrdinal ?? null,
          excludedAfterOrdinal: request.input.excludedAfterOrdinal ?? null,
          categoryId: request.input.categoryId ?? null,
          severity: request.input.severity ?? null,
          status: request.input.status ?? null,
          chapterBlockId: request.input.chapterBlockId ?? null,
        }, request.input.executionConfig), connectivity: connectivity.planConnectivity.reading() },
      };
    case 'quickStartReviewRun': {
      const started = await store.quickStartReviewRun(request.input, {
        credentialReadiness: (binding) => analysisExecution.liveCredentialReadiness(binding), connectivity: connectivity.planConnectivity,
      }, analysisProgress);
      if (started.dispatch) driveReviewRun(reviewRuns, request.input.reviewRunId);
      return { id: request.id, ok: true, op: request.op, result: { outcome: started.outcome, reasons: started.reasons,
        projection: store.inspectReviewWorkspace(request.input.bookId, request.input.reviewRunId, analysisProgress) } };
    }
    case 'launchReviewRun':
    case 'launchContinuation': {
      const startWhen = connectivity.planConnectivity.reading() === 'offline' ? 'when-online' : 'now';
      const launched = request.op === 'launchReviewRun' ? store.launchReviewRun(request.input, launchPolicy, startWhen) : await store.launchContinuation(request.input, launchPolicy, startWhen);
      if (request.input.startWhen === 'idle' && launched.projection.run?.state === 'waiting') {
        background.nudge();
        const reviewRunId = launched.projection.run.reviewRunId;
        void analysisExecution.whenBackgroundIdle().then(() => store.admitIdleReview(reviewRunId, () => driveReviewRun(reviewRuns, reviewRunId))).catch(() => {});
      }
      driveReviewRun(reviewRuns, launched.projection.run!.reviewRunId, false, launched);
      if (launched.projection.run?.state === 'waiting') queueMicrotask(() => void connectivity.preflight().catch(() => undefined));
      return { id: request.id, ok: true, op: request.op, result: { ...store.inspectReviewWorkspace(request.input.bookId, launched.projection.run!.reviewRunId, analysisProgress),
        connectivity: connectivity.planConnectivity.reading(),
        ...(launched.projection.launchNotice === undefined ? {} : { launchNotice: launched.projection.launchNotice }) } };
    }
    case 'generateReviewSynthesis': {
      // 生成统合总结 (Issue #1506): offline it waits for Reconnect Preflight exactly as a launched Run does; a replay drives nothing new.
      const launched = store.launchReviewSynthesis(request.input, launchPolicy, connectivity.planConnectivity.reading() === 'offline' ? 'when-online' : 'now');
      if (launched.projection.run?.state === 'waiting') queueMicrotask(() => void connectivity.preflight().catch(() => undefined));
      else if (!launched.repeated && !reviewRuns.isDriving(request.input.reviewRunId)) driveReviewRun(reviewRuns, request.input.reviewRunId);
      return { id: request.id, ok: true, op: request.op, result: { ...store.inspectReviewWorkspace(request.input.bookId, request.input.reviewRunId, analysisProgress),
        connectivity: connectivity.planConnectivity.reading(), ...(launched.projection.launchNotice === undefined ? {} : { launchNotice: launched.projection.launchNotice }) } };
    }
    case 'prepareReviewRun':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: jobs.startReviewRunPreparation(request.input.bookId, request.input.categoryIds, request.input.scope, launchPolicy,
          request.input.capturedProcedure ?? null, request.input.materialIds ?? [], null, null, request.input.seriesId ?? null, request.input.localCheck, request.input.decisionId,
          request.input.procedureDefinition ?? null),
      };
    case 'authorizeReviewRun':
      // The one approval, then the drive loop at once: an approved Run nobody drives reads `partial`, so
      // the answer is read only after the loop has taken the Run and reads it `running`. While other Runs hold
      // every place of the governor, a new approval is refused before it is written (Issue #420, S74a A2; #49, S14).
      store.authorizeReviewRun(request.input.bookId, request.input.reviewRunId, request.input.planDigests, analysisExecution.busy);
      driveReviewRun(reviewRuns, request.input.reviewRunId);
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.inspectReviewWorkspace(request.input.bookId, request.input.reviewRunId, analysisProgress),
      };
    case 'continueReviewRun': {
      // 继续审阅. The loop is service-internal and knows no Book, so the Run is first required to be the
      // route's Book's; the loop itself refuses a Run never approved or another Run of the Book in flight.
      store.requireReviewRunOfBook(request.input.bookId, request.input.reviewRunId);
      const plan = await store.inspectTaskPlanWithConnection({ bookId: request.input.bookId, kind: 'review-run', ref: request.input.reviewRunId },
        (binding) => analysisExecution.liveCredentialReadiness(binding), connectivity.planConnectivity, analysisProgress);
      if (plan.runControl?.resume != null && plan.runControl.resume.reason !== null) throw new StoreError('TASK_RESUME_BLOCKED', plan.runControl.resume.reason);
      driveReviewRun(reviewRuns, request.input.reviewRunId, plan.runControl?.resume != null);
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.inspectReviewWorkspace(request.input.bookId, request.input.reviewRunId, analysisProgress),
      };
    }
    case 'recordReviewFindingDisposition':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.recordReviewFindingDisposition(
          request.input.bookId,
          request.input.reviewRunId,
          request.input.findingId,
          request.input.reason,
          analysisProgress,
        ),
      };
    case 'generateReviewReport':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.generateReviewReport(request.input.bookId, request.input.reviewRunId, analysisProgress),
      };
    // 取消任务 of a Review Run a Series Retrieval Exclusion stopped (Issue #64, S29b): nothing of it is driven, so it is recorded.
    case 'cancelReviewRun':
      return { id: request.id, ok: true, op: request.op, result: store.cancelReviewRun(request.input.bookId, request.input.reviewRunId, analysisProgress) };
    case 'inspectReviewFindingOfMark': {
      // A mark of another Book answers exactly as a mark no Review Run produced.
      const found = store.reviewFindingOfMark(request.input.markId);
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: found !== null && found.bookId === request.input.bookId ? found : null,
      };
    }
  }
}
