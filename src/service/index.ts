import { guidelineClauses, standardsTable, queryExpansion, retrievalRerank } from './fast-role/flash-task-contract.js';
import { bookFindingsChunk } from './book-findings-wire.js';
import { inspectMemory, memoryHistory, changeMemory } from './learning/governance.js';
import { inspectMemoryUse } from './learning/memory-use.js';
import { driveLaunchedLedgerRun } from './analysis/execution.js';
import { prepareQuickTask } from './quick-tasks.js';
import { controlOverviewTasks } from './task-overview.js';
import { inspectNativeWebSwitch, pressNativeWebSwitch } from './native-web-switch.js';
import { inspectSearchSuggestions } from './search-suggestions.js';
import { SEARCH_BACKENDS } from './provider/search-backends.js';
import { skillJourney } from './skill-github/journey.js';
import { createGitHubSkillReader } from './skill-github/reader.js';
import { refreshModelServiceModels } from './provider/model-discovery.js';
import { PROVIDER_ROUTE_PROFILES, providerModelsEndpoint } from './provider/deepseek-adapter.js';
import { modelServiceChannelOf, type ProxyProbeResult } from '../shared/protocol.js';
import { randomUUID } from 'node:crypto';
import { reviewFixtureContractVersion } from './provider/model-fixture.js';
import { prepareGlobalAgentDisclosure, startGlobalAgentTurn } from './dialogue/global-agent-session.js';
import { ImportedExemplarError } from './imported-exemplars.js';
import { dataVersionStartupRefusal } from '../shared/data-version-labels.js';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveDevelopmentSampleBook } from '../shared/data-root.js';
import {
  J04_MODEL_ADAPTER_CONTROL_PATTERN,
  PROVIDER_CACHE_ROOT_ARGUMENT,
  RUN_BUDGET_CEILING_ARGUMENT,
  TRUSTED_SCOPE_ARGUMENT,
  VALIDATION_CASE_ARGUMENT,
  VALIDATION_DELTA_ARGUMENT,
  BACKGROUND_QUIET_ARGUMENT,
  CALIBRATION_MIN_BOOKS_ARGUMENT,
  EDIT_JOURNAL_FAULT_CONTROL_ARGUMENT,
  EDIT_JOURNAL_FAULT_REFUSED_CODE,
  calibrationMinBooksForLaunch,
  editJournalFaultControlAdmitted,
  parseBackgroundQuietMs,
  parseTrustedLaunchForm,
  type J01ImportControl,
  type J03ForegroundExecutionControl,
  type J04ModelAdapterControl,
  type J08RecoveryControl,
  type LaunchPolicyProjection,
  type ReconnectPreflightProjection,
  type ServiceFailureResponse,
  type ServiceRequest,
  type ServiceResponse,
  type ServiceSuccessResponse,
  type TrustedLaunchForm,
} from '../shared/protocol.js';
import { armHostAllowanceSet, armSingleHostAllowance, armPerTicketHostAdmission, admitTicketHost, installNodeNetworkDenial } from '../shared/network-denial.js';
import { recordingHostAllowances } from './recording-launch.js';
import {
  DEVELOPER_LIVE_POLICY_BINDING,
  developerLiveBindingFor,
  ORDINARY_PRODUCTION_ALLOWED_BINDINGS,
  allowedProductionBindingOf,
  ordinaryProductionHostAllowances,
  modelServiceChannels,
  resolveDeveloperLiveLaunch,
  type ConfiguredProviderBinding,
  type DeveloperLiveRuntime,
  type OrdinaryProductionRuntime,
} from './launch-policy.js';
import { DATA_VERSION } from './data-version.js';
import { readBuiltIdentity } from '../shared/read-build-identity.js';
import { BACKUP_CHECK_INTERVAL_MS } from './scheduled-backups.js';
import { isSafeInteger, ProtocolError } from './request-frames.js';
import { controlledConnectivity, hostConnectivity, type TaskPlanConnectivity } from './connectivity.js';
import { REVIEW_WORKSPACE_PAGE_PATHS, type WaitingFor } from './task-plan.js';
import { controlledAnswerHold, controlledUnitHold } from './unit-hold.js';
import type { DialogueExecutionOwner } from './dialogue/dialogue-execution.js';
import type { AgentWorkspace } from './agent-workspace/workspace.js';
import { DialogueError } from './dialogue/dialogue-ledger.js';
import type { FastRoleExecutionOwner } from './fast-role/fast-role-execution.js';
import { FastRoleError } from './fast-role/fast-role-error.js';
import type { FastRoleRequests } from './fast-role/fast-role-suggestions.js';
import { HARNESS_SESSION_LOG_DIRECTORY } from './harness/session-log.js';
import { ensureCanonicalDataDirectory } from '../shared/data-root.js';
import { readBookTasks, readGlobalAttention } from './global-attention.js';
import { reconnectPreflight } from './reconnect-preflight.js';
import { LOCAL_DETERMINISTIC_ROUTE } from './provider/egress-gate.js';
import { proxyAwareFetch, probeProxy } from './provider/proxy-setting.js';
import type { DormantHarnessRuntime } from './runtime.js';
import type { EditorialStore, WaitingTaskRun } from './store.js';
import type { CooperativeJobOwner } from './cooperative-jobs.js';
import { REPLACEMENT_WAITING_MESSAGE, replacementBlockedBy, takenWhileReplacementWaits } from './replacement-gate.js';
import type { BaselineAnalysisExecutionOwner } from './analysis/execution.js';
import type { LaunchBinding, OrdinaryProductionLaunchBinding } from './analysis/baseline-analysis-store.js';
import { driveLaunchedReviewRun, type ReviewRunDriver } from './review/review-run-driver.js';
import type { BackgroundAnalysisDispatcher } from './background-analysis.js';

// Session-only, scoped to the open store; never written into the device setting or database.
const proxyProbes = new WeakMap<EditorialStore, ProxyProbeResult>();

function failureResponse(
  requestId: string,
  error: unknown,
  StoreErrorClass?: typeof import('./store.js').StoreError,
): ServiceFailureResponse {
  if ((StoreErrorClass && error instanceof StoreErrorClass) || error instanceof ProtocolError || error instanceof ImportedExemplarError || error instanceof FastRoleError) {
    return { id: requestId, ok: false, error: { code: error.code, message: error.message } };
  }
  return { id: requestId, ok: false, error: { code: 'SERVICE_REQUEST_FAILED', message: '服务请求失败。' } };
}

/**
 * Hand an approved Review Run to its drive loop (Issue #417, B2). The loop runs on its own and records
 * whatever each category comes to, so nothing awaits it here; only taking the Run can fail, at once,
 * and that refusal is the operation's answer. A store refusal is already coded, and a fatal store error
 * must reach the service's own handling unchanged.
 */
function driveReviewRun(reviewRuns: ReviewRunDriver, reviewRunId: string, resume = false,
  launched?: Parameters<typeof driveLaunchedReviewRun>[1]): void {
  try {
    void (launched === undefined ? resume ? reviewRuns.continue(reviewRunId) : reviewRuns.drive(reviewRunId) : driveLaunchedReviewRun(reviewRuns, launched));
  } catch (error) {
    if (error instanceof StoreErrorClass || !(error instanceof Error && 'code' in error && typeof error.code === 'string')) throw error;
    throw new StoreErrorClass(error.code, error.message.length > 0 ? error.message : '审阅未能开始。');
  }
}

/**
 * Connectivity Wait's two service-side facts (Issue #502): how the drawer's plan reads the device and the slot,
 * and Reconnect Preflight — one at a time, over every waiting Run.
 */
interface ConnectivityContext {
  planConnectivity: TaskPlanConnectivity;
  preflight(): Promise<ReconnectPreflightProjection>;
  /** What a Run in Connectivity Wait waits for now, as the drawer reads it: the network, a model connection, or the slot. */
  waitingFor(): Promise<WaitingFor>;
}

/**
 * A replacement is prepared only while nothing else would write (Issue #434 review): no Run executing, queued or finishing
 * its cancellation, no Review Run driven, no job under way and no database export writing. What any of them wrote after the
 * backup would be lost with the data the replacement replaces.
 */
function requireNothingRunning(
  store: EditorialStore,
  jobs: CooperativeJobOwner,
  analysisExecution: BaselineAnalysisExecutionOwner,
  reviewRuns: ReviewRunDriver,
  dialogues: DialogueExecutionOwner,
  background: BackgroundAnalysisDispatcher,
  fastRole: FastRoleContext,
): void {
  // A dialogue answering writes its outcome when it settles (Issue #52, S17a), so it holds a replacement back as a Run does;
  // so does a 润色这段 or 重新生成建议 request in flight, which writes its marks or draft when its answer arrives (Issue #842).
  // Connection probes and finding replies can still write after their model owners finish.
  const blocked = replacementBlockedBy({
    runsIdle: analysisExecution.idle && !dialogues.answering && !fastRole.owner.busy && fastRole.detachedWork?.() !== true,
    reviewRunsDriving: reviewRuns.driving, jobsBusy: jobs.busy,
    exportRunning: store.databaseExportRunning(), backgroundBusy: background.busy, indexing: store.materialIndexing(),
  });
  if (blocked !== null) throw new StoreErrorClass('DATABASE_REPLACEMENT_BUSY', blocked);
}

/** 润色这段 and 基于当前稿件重新生成建议 (Issue #842): the launch's fast-role owner and the requests it has made. */
interface FastRoleContext {
  readonly sendFinding: import('./review/finding-operations.js').FindingSend;
  /** 换模型试读 (#1937); `null` outside ordinary production, where nothing is sent for it. */
  readonly sendComparison: import('./review/model-comparison-execution.js').ComparisonSend | null;
  readonly owner: FastRoleExecutionOwner;
  readonly requests: FastRoleRequests;
  readonly detachedWork?: () => boolean;
}

/** New plans and turns resolve a current default, while starts and resumes of frozen plans keep their original effort. */
function taskEffortRole(operation: ServiceRequest['op']): 'foreground-pro' | 'foreground-flash' | 'underlying-flash' | null {
  switch (operation) {
    case 'prepareBaselineAnalysis': case 'prepareCustomAnalysis': case 'prepareInitialEvaluation':
    case 'prepareReadersReport': case 'prepareEvaluationRewrite': case 'prepareWritingTask': case 'prepareReviewRun':
    case 'startQuickTasks': case 'promoteTaskIntentDraft': case 'redoTaskPlan': return 'foreground-pro';
    case 'askAboutSelection': case 'continueDialogueAnswer': case 'regenerateDialogueAnswer':
    case 'prepareGlobalAgentTurn': case 'regenerateProposalConflictUnit': case 'polishSelection': return 'foreground-flash';
    case 'requestMaterialTranslation': return 'underlying-flash';
    default: return null;
  }
}

async function dispatch(
  store: EditorialStore,
  harness: DormantHarnessRuntime,
  jobs: CooperativeJobOwner,
  analysisExecution: BaselineAnalysisExecutionOwner,
  reviewRuns: ReviewRunDriver,
  dialogues: DialogueExecutionOwner,
  fastRole: FastRoleContext,
  agentWorkspace: AgentWorkspace,
  request: Exclude<ServiceRequest, { op: 'testModelServiceConnection' }>,
  importControl: J01ImportControl | undefined,
  launchPolicy: LaunchPolicyProjection,
  connectivity: ConnectivityContext,
  background: BackgroundAnalysisDispatcher,
  /**
   * Re-read the configured model-service binding after a settings change (Issue #811) and answer the launch policy that
   * results: under ordinary-production the route new Tasks use; under every other scope the launch's own, unchanged.
   */
  modelServiceChanged: () => Promise<LaunchPolicyProjection> = async () => launchPolicy,
  probeBackend: (input: Extract<ServiceRequest, { op: 'probeSearchBackend' }>['input']) => Promise<import('../shared/protocol.js').SearchBackendProbeProjection> = async () => { throw new Error('SEARCH_PROBE_UNAVAILABLE'); },
  refreshModels: (route: import('../shared/protocol.js').ModelServiceRouteId) => Promise<import('../shared/protocol.js').ModelDiscoveryResult> = async () => ({ status: 'failure', code: 'MODEL_DISCOVERY_UNAVAILABLE', reason: '模型列表暂不可用' }),
  findingExecution?: import('./review/finding-operations.js').FindingExecution,
): Promise<ServiceSuccessResponse> {
  // Wait before even the ordinary preflight reads can meet an idle checkpoint's lock.
  if (request.op === 'flushJournalEdit') await store.waitForJournalCheckpoint();
  const analysisProgress = (runRecordId: string) => analysisExecution.progressFor(runRecordId);
  // 替换本机全部数据 waits for AI7's next start (Issue #434 review): until then nothing is written, so no change made meanwhile
  // is lost with the data the replacement replaces — only reads, a search, and 取消替换 are taken.
  if (store.replacementWaiting() && !takenWhileReplacementWaits(request.op)) {
    throw new StoreErrorClass('DATABASE_REPLACEMENT_WAITING', REPLACEMENT_WAITING_MESSAGE);
  }
  switch (request.op) {
    case 'inspectBackgroundLearningMemory':
      return { id: request.id, ok: true, op: request.op, result: inspectMemory(store.backgroundLearning.host, request.input) };
    case 'inspectBackgroundLearningMemoryHistory':
      return { id: request.id, ok: true, op: request.op, result: memoryHistory(store.backgroundLearning.host, request.input) };
    case 'changeBackgroundLearningMemory':
      return { id: request.id, ok: true, op: request.op, result: changeMemory(store.backgroundLearning.host, request.input) };
    case 'inspectLearningMemoryUse':
      return { id: request.id, ok: true, op: request.op, result: inspectMemoryUse(store.backgroundLearning.host.authority, request.input) };
    case 'inspectReviewFindingDialogue':
      return { id: request.id, ok: true, op: request.op, result: store.findingDialogue.inspect(request.input) };
    case 'followUpReviewFinding':
      return { id: request.id, ok: true, op: request.op, result: await store.findingDialogue.follow(request.input, fastRole.sendFinding, findingExecution) };
    case 'previewModelComparison':
      return { id: request.id, ok: true, op: request.op, result: store.modelComparison.preview(request.input) };
    case 'startModelComparison':
      return { id: request.id, ok: true, op: request.op, result: await store.modelComparison.start(request.input, fastRole.sendComparison, findingExecution) };
    // The request loop has ended the wait by now; what is left to say is what the record holds.
    case 'stopModelComparison':
    case 'inspectModelComparison':
      return { id: request.id, ok: true, op: request.op, result: store.modelComparison.inspect(request.input) };
    case 'rememberReviewFindingFeedback':
      return { id: request.id, ok: true, op: request.op, result: store.findingDialogue.remember(request.input) };
    case 'adoptReviewFindingRevision':
      return { id: request.id, ok: true, op: request.op, result: store.findingDialogue.adopt(request.input) };
  }
  const role = taskEffortRole(request.op);
  if (role !== null && launchPolicy.operationalScope === 'ordinary-production') store.requireCurrentModelRoleEffort(role);
  switch (request.op) {
    case 'ready':
      return { id: request.id, ok: true, op: request.op, result: harness.readiness };
    case 'getStartup':
      return { id: request.id, ok: true, op: request.op, result: await store.getStartup() };
    case 'resolveBookWorkbenchRoute':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.resolveBookWorkbenchRoute(request.input),
      };
    case 'getHistoricalRevision':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.getHistoricalRevision(request.input.revisionId, request.input.cursor),
      };
    case 'getSearchBackendSettings':
      return { id: request.id, ok: true, op: request.op, result: store.getSearchBackendSettings() };
    case 'selectSearchBackend':
      store.selectSearchBackend(request.input.backendId, request.input.role, request.input.alwaysUseSelectedBackend);
      return { id: request.id, ok: true, op: request.op, result: store.getSearchBackendSettings() };
    case 'saveSearchBackendCredential':
      return { id: request.id, ok: true, op: request.op, result: store.saveSearchBackendCredential(request.input.backendId, request.input.credentialReference, request.input.credentialOperationState) };
    case 'removeSearchBackendCredential':
      return { id: request.id, ok: true, op: request.op, result: store.saveSearchBackendCredential(request.input.backendId, null, 'missing') };
    case 'probeSearchBackend':
      return { id: request.id, ok: true, op: request.op, result: await probeBackend(request.input) };
    case 'selectFastRoleModel':
      store.selectFastRoleModel(request.input.route, request.input.modelId, request.input.reasoningEffort);
      await modelServiceChanged();
      return { id: request.id, ok: true, op: request.op, result: undefined };
    case 'selectBothRoleModels':
      store.selectBothRoleModels(request.input.route, request.input.modelId, request.input.reasoningEffort, request.input.fastReasoningEffort);
      await modelServiceChanged();
      return { id: request.id, ok: true, op: request.op, result: undefined };
    case 'selectUnderlyingModel':
      store.selectUnderlyingModel(request.input);
      await modelServiceChanged();
      return { id: request.id, ok: true, op: request.op, result: undefined };
    case 'selectMainRoleModel':
    case 'selectProModel':
      store.selectMainRoleModel(request.input.route, request.input.modelId, request.input.reasoningEffort);
      await modelServiceChanged();
      return { id: request.id, ok: true, op: request.op, result: undefined };
    case 'selectFlashModel':
      store.selectForegroundFlashModel(request.input.route, request.input.modelId, request.input.reasoningEffort);
      await modelServiceChanged();
      return { id: request.id, ok: true, op: request.op, result: undefined };
    case 'clearFlashModel':
      store.clearFlashModel();
      await modelServiceChanged();
      return { id: request.id, ok: true, op: request.op, result: undefined };
    case 'refreshModelServiceModels': {
      const result = await refreshModels(request.input.route);
      if (result.status === 'success') await modelServiceChanged();
      return { id: request.id, ok: true, op: request.op, result };
    }
    case 'getModelServiceStoredState':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: { connection: store.getModelServiceConnection(), connections: store.getModelServiceConnections(), launchPolicy, proxy: await store.getModelServiceProxy(), lastProxyProbe: proxyProbes.get(store) ?? null, channels: modelServiceChannels((route) => store.getModelServiceModels(route)), modelRoles: store.getModelRoles() },
      };
    case 'saveModelServiceProxy': {
      const { probeRoute, ...input } = request.input;
      const result = await store.saveModelServiceProxy(input);
      if (result.mode === 'proxy' && probeRoute !== undefined) {
        proxyProbes.set(store, await probeProxy(result, providerModelsEndpoint(PROVIDER_ROUTE_PROFILES[probeRoute])));
      } else proxyProbes.delete(store);
      return { id: request.id, ok: true, op: request.op, result };
    }
    case 'saveModelServiceConnection': {
      const result = store.saveModelServiceConnection(
        request.input.connectionName,
        request.input.credentialReference,
        request.input.credentialOperationState,
        request.input.route,
      );
      await modelServiceChanged();
      return { id: request.id, ok: true, op: request.op, result };
    }
    case 'selectModelServiceRoute': {
      // A settings change, never a fallback (Issue #811): new Tasks plan on this route; Runs under way keep their frozen binding.
      store.selectModelServiceRoute(request.input.route);
      const policy = await modelServiceChanged();
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: { connection: store.getModelServiceConnection(), connections: store.getModelServiceConnections(), launchPolicy: policy, proxy: await store.getModelServiceProxy(), channels: modelServiceChannels((route) => store.getModelServiceModels(route)), modelRoles: store.getModelRoles() },
      };
    }
    case 'setModelServiceCredentialState': {
      const result = store.setModelServiceCredentialState(
        request.input.credentialReference,
        request.input.credentialOperationState,
      );
      await modelServiceChanged();
      // A credential that became ready may be all a waiting Run waited for (OFF-009): look again, afterwards.
      queueMicrotask(() => void connectivity.preflight().catch(() => undefined));
      return { id: request.id, ok: true, op: request.op, result };
    }
    case 'getRecoveryComparison':
      return { id: request.id, ok: true, op: request.op, result: await store.getRecoveryComparison(request.input.attentionId) };
    case 'viewRecoveryCandidate':
      return {
        id: request.id, ok: true, op: request.op,
        result: await store.viewRecoveryCandidate(
          request.input.attentionId, request.input.expectedAttentionVersion,
          request.input.selection, request.input.target,
        ),
      };
    case 'deferRecovery':
      return {
        id: request.id, ok: true, op: request.op,
        result: await store.deferRecovery(request.input.attentionId, request.input.expectedAttentionVersion),
      };
    case 'restoreRecovery':
      return {
        id: request.id, ok: true, op: request.op,
        result: await store.restoreRecovery(
          request.input.restorationId, request.input.attentionId,
          request.input.expectedAttentionVersion, request.input.selection,
        ),
      };
    case 'getImportStartup':
      return { id: request.id, ok: true, op: request.op, result: await store.getImportStartup() };
    case 'importBundledSampleBook': {
      const exact = await resolveDevelopmentSampleBook(fileURLToPath(new URL('../../', import.meta.url)), 'source-checkout');
      if (request.input.selectedPath !== exact) throw new ProtocolError(request.id);
      return { id: request.id, ok: true, op: request.op, result: await store.stageSelectedManuscript(request.input.selectionToken, exact) };
    }
    case 'stageSelectedManuscript':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: await store.stageSelectedManuscript(request.input.selectionToken, request.input.selectedPath),
      };
    case 'returnImportToEditing':
      return { id: request.id, ok: true, op: request.op, result: store.returnImportToEditing(request.input.draftId, request.input.expectedDraftVersion) };
    case 'continueImportDraft':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: await store.continueImportDraft(request.input.draftId, request.input.expectedDraftVersion),
      };
    case 'reselectImportDraft':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: await store.reselectImportDraft(
          request.input.draftId,
          request.input.expectedDraftVersion,
          request.input.selectionToken,
          request.input.selectedPath,
        ),
      };
    case 'abandonImportDraft':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: await store.abandonImportDraft(request.input.draftId, request.input.expectedDraftVersion),
      };
    case 'prepareBookCreation':
      return {
        id: request.id, ok: true, op: request.op,
        result: store.prepareBookCreation(request.input.title, request.input.internalNumber),
      };
    case 'commitBookCreation':
      return { id: request.id, ok: true, op: request.op, result: store.commitBookCreation(request.input) };
    case 'getBookOverview':
      return {
        id: request.id, ok: true, op: request.op,
        result: store.getBookOverview(request.input.bookId, request.input.historyCursor),
      };
    case 'inspectEditorialWorkspaceProfile':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: await store.inspectEditorialWorkspaceProfile(request.input.bookId),
      };
    case 'installEditorialWorkspaceProfile':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: await store.installEditorialWorkspaceProfile(request.input.bookId),
      };
    case 'enableEditorialWorkspaceProfile':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: await store.enableEditorialWorkspaceProfile(request.input.bookId),
      };
    case 'inspectTaskAuthorization':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.inspectTaskAuthorization(request.input.bookId),
      };
    // The Task Drawer (Issue #418, plan slice S72): a read of the Task's plan in the editor's words. Its
    // authorization bar (Issue #420, S74a) is route-aware: a plan whose route sends to a model service is
    // offered 开始任务 only while the credential that route resolves is present.
    case 'getTaskPlanPage': {
      if (request.input.kind === 'book-tasks') {
        const tasks = await readBookTasks(store, request.input.bookId, analysisProgress, () => connectivity.waitingFor(), (attemptId) => dialogues.liveText(attemptId));
        return { id: request.id, ok: true, op: request.op, result: store.getTaskPlanPage(request.input, tasks) };
      }
      const plan = REVIEW_WORKSPACE_PAGE_PATHS.includes(request.input.path) || request.input.kind === 'task-intent-drafts' ? undefined
        : await store.inspectTaskPlanWithConnection({ ...request.input, kind: request.input.kind }, (binding) => analysisExecution.liveCredentialReadiness(binding), connectivity.planConnectivity, analysisProgress);
      return { id: request.id, ok: true, op: request.op, result: store.getTaskPlanPage(request.input, plan) };
    }
    case 'inspectTaskPlan':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: await store.inspectTaskPlanWithConnection(request.input, (binding) => analysisExecution.liveCredentialReadiness(binding), connectivity.planConnectivity, analysisProgress),
      };
    // 保留为缺口 (Issue #757; Manual Outcome Resolution): recorded, and the plan read again as the drawer reads it.
    case 'resolveUnconfirmedOutcomes': {
      const { digest, ...plan } = request.input;
      // The plan it was read on must still be the Book's plan of that Task, or nothing is recorded.
      store.inspectTaskPlan(plan);
      store.resolveUnconfirmedOutcomes(plan.bookId, plan.kind, digest);
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: await store.inspectTaskPlanWithConnection(plan, (binding) => analysisExecution.liveCredentialReadiness(binding), connectivity.planConnectivity, analysisProgress),
      };
    }
    case 'inspectForegroundExecutionBoundary':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.inspectForegroundExecutionBoundary(
          request.input.bookId,
          request.input.runRecordId,
          launchPolicy,
        ),
      };
    case 'prepareTaskAuthorization':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: jobs.startTaskAuthorizationPreparation(
          request.input.bookId,
          request.input.goal,
          launchPolicy,
        ),
      };
    case 'authorizeTaskAuthorization':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.authorizeTaskAuthorization(
          request.input.bookId,
          request.input.taskIntentId,
          request.input.planEnvelopeDigest,
        ),
      };
    case 'getBaselineAnalysisPage':
      return { id: request.id, ok: true, op: request.op, result: store.getBaselineAnalysisPage(request.input) };
    case 'getCoverageManifestUnits':
      return { id: request.id, ok: true, op: request.op, result: store.getCoverageManifestUnits(request.input) };
    case 'getAnalysisRevisionUnits':
      return { id: request.id, ok: true, op: request.op, result: store.getAnalysisRevisionUnits(request.input) };
    case 'getAnalysisRevisionOverview':
      return { id: request.id, ok: true, op: request.op, result: store.getAnalysisRevisionOverview(request.input) };
    case 'getAnalysisRunReportRows':
      return { id: request.id, ok: true, op: request.op, result: store.getAnalysisRunReportRows(request.input) };
    case 'getBaselineAnalysisRangePlan':
      return { id: request.id, ok: true, op: request.op, result: store.getBaselineAnalysisRangePlan(request.input) };
    case 'inspectBaselineAnalysis':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.inspectBaselineAnalysis(request.input.bookId, analysisProgress, request.input.revisionId),
      };
    case 'inspectBookFindings':
      return { id: request.id, ok: true, op: request.op, result: bookFindingsChunk(store.inspectBookFindings(request.input.bookId, request.input), request.input.whole === true) };
    case 'inspectParagraphAnalysis':
      return { id: request.id, ok: true, op: request.op, result: store.inspectParagraphAnalysis(request.input.bookId, request.input.manuscriptId, request.input.blockId, request.input.radius) };
    case 'previewTaskLaunch': {
      const launch = request.input.launch;
      return { id: request.id, ok: true, op: request.op, result: launch.operation === 'startScopedAiEdit'
        ? fastRoleCall(() => fastRole.requests.previewScopedEdit(request.input.bookId, launch.input))
        : store.previewTaskLaunch(request.input, launchPolicy) };
    }
    case 'launchBaselineAnalysis':
    case 'launchCustomAnalysis':
    case 'launchWritingTask':
    case 'launchInitialEvaluation':
    case 'launchReadersReport':
    case 'launchEvaluationRewrite': {
      const startWhen = connectivity.planConnectivity.reading() === 'offline' ? 'when-online' : 'now';
      const { ledger, repeated: _repeated, ...result } = request.op === 'launchBaselineAnalysis' ? store.launchBaselineAnalysis(request.input, launchPolicy, startWhen)
        : request.op === 'launchCustomAnalysis' ? store.launchCustomAnalysis(request.input, launchPolicy, startWhen)
        : request.op === 'launchWritingTask' ? store.launchWritingTask(request.input, launchPolicy, startWhen)
        : request.op === 'launchInitialEvaluation' ? store.launchInitialEvaluation(request.input, launchPolicy, startWhen)
        : request.op === 'launchReadersReport' ? store.launchReadersReport(request.input, launchPolicy, startWhen)
        : store.launchEvaluationRewrite(request.input, launchPolicy, startWhen);
      try { driveLaunchedLedgerRun(analysisExecution, { ...result, ledger }); }
      catch (error) {
        const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'EXECUTION_ADMISSION_FAILED';
        throw new StoreErrorClass(code, error instanceof Error ? error.message : '运行未能进入调度。');
      }
      if (ledger.currentRunState(result.runRecordId) === 'awaiting-connectivity') queueMicrotask(() => void connectivity.preflight().catch(() => undefined));
      return { id: request.id, ok: true, op: request.op, result };
    }
    case 'prepareBaselineAnalysis':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: jobs.startBaselineAnalysisPreparation(request.input.bookId, request.input.goal, request.input.update, launchPolicy, request.input.reconfirm, request.input.redoOf ?? null),
      };
    case 'authorizeBaselineAnalysis': {
      // The instance's concurrency governor (Issue #49, S14; CONC-007): the start is recorded, and the Run is admitted
      // at once while a place is free, or waits for one — 等待运行名额 — and is admitted in its turn. One this launch cannot
      // admit is blocked before dispatch with the reason, and the refusal answers the start as it always did.
      const authorized = store.authorizeBaselineAnalysis(
        request.input.bookId,
        request.input.taskIntentId,
        request.input.planEnvelopeDigest,
      );
      if (authorized.dispatchRunRecordId !== null) {
        try {
          // The Task's own ledger: the Book's baseline, or a 自定义分析维度 version's (Issue #922).
          analysisExecution.admitOrQueue(authorized.dispatchRunRecordId, authorized.ledger);
        } catch (error) {
          const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'EXECUTION_ADMISSION_FAILED';
          throw new StoreErrorClass(code, error instanceof Error ? error.message : '运行未能进入调度。');
        }
      }
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.inspectBaselineAnalysis(request.input.bookId, analysisProgress),
      };
    }
    // 联网后开始任务 (Issue #502; AUTH-004, OFF-005): the Run is recorded waiting, and Reconnect Preflight looks at
    // once — so a start made just as the network came back is admitted now rather than at the next look.
    case 'startBaselineAnalysisWhenOnline': {
      store.startBaselineAnalysisWhenOnline(request.input.bookId, request.input.taskIntentId, request.input.planEnvelopeDigest);
      // A look that fails leaves the Run waiting as recorded; the next look admits it.
      await connectivity.preflight().catch(() => undefined);
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.inspectBaselineAnalysis(request.input.bookId, analysisProgress),
      };
    }
    // 空闲时处理 (Issue #1089, F-17a; ADR 0095 §3): the kind's own Run Authorization recorded to start when idle — a ledger
    // Task's queued on the governor, a Review Run's approval driven once AI7 is idle. The answer is the plan.
    case 'startTaskWhenIdle': {
      background.nudge();
      const started = store.startTaskWhenIdle(request.input);
      if (started?.dispatchRunRecordId != null) analysisExecution.admitOrQueue(started.dispatchRunRecordId, started.ledger);
      if (request.input.kind === 'review-run') {
        const reviewRunId = request.input.ref;
        // A refused admission leaves the approval waiting as recorded; 取消任务 still ends it.
        void analysisExecution.whenBackgroundIdle().then(() => store.admitIdleReview(reviewRunId, () => driveReviewRun(reviewRuns, reviewRunId))).catch(() => {});
      }
      return { id: request.id, ok: true, op: request.op,
        result: await store.inspectTaskPlan({ bookId: request.input.bookId, kind: request.input.kind, ref: request.input.ref }, analysisProgress) };
    }
    // 联网后开始任务 for every other kind with a plan (Issue #760, S74c; AUTH-004, OFF-005): the kind's own Run Authorization is
    // recorded waiting, and Reconnect Preflight looks at once — so a start made just as the network came back begins now. The
    // answer is the plan, read as the drawer reads it.
    case 'startTaskWhenOnline': {
      store.startTaskWhenOnline(request.input);
      // A look that fails leaves the Run waiting as recorded; the next look starts it.
      await connectivity.preflight().catch(() => undefined);
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: await store.inspectTaskPlanWithConnection({ bookId: request.input.bookId, kind: request.input.kind, ref: request.input.ref },
          (binding) => analysisExecution.liveCredentialReadiness(binding), connectivity.planConnectivity, analysisProgress),
      };
    }
    case 'cancelWaitingTask': {
      // A ledger Task's Run waiting on the governor leaves its queue as it is cancelled (Issue #49, S14): nothing of it ran.
      const cancelled = store.cancelWaitingTask(request.input);
      if (cancelled.dequeue !== null) analysisExecution.dequeue(cancelled.dequeue);
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: await store.inspectTaskPlanWithConnection({ bookId: request.input.bookId, kind: request.input.kind, ref: request.input.ref },
          (binding) => analysisExecution.liveCredentialReadiness(binding), connectivity.planConnectivity, analysisProgress),
      };
    }
    case 'cancelWaitingBaselineAnalysis': {
      // A Run waiting on the governor leaves its queue as it is cancelled (Issue #49, S14): nothing of it ran.
      const waiting = store.inspectAnalysisTask(request.input.bookId, request.input.taskIntentId, analysisProgress).run;
      store.cancelWaitingBaselineAnalysis(request.input.bookId, request.input.taskIntentId);
      if (waiting !== null && waiting.state === 'authorized') analysisExecution.dequeue(waiting.runRecordId);
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.inspectBaselineAnalysis(request.input.bookId, analysisProgress),
      };
    }
    // 更新计划 (Issue #419, plan slice S73; PLAN-009, PLAN-011): the next plan version, as the editor left the plan.
    case 'editBaselineAnalysisPlan':
      return { id: request.id, ok: true, op: request.op, result: store.editBaselineAnalysisPlan(request.input, analysisProgress) };
    case 'editTaskPlan':
      return { id: request.id, ok: true, op: request.op, result: store.editTaskPlan(request.input, analysisProgress) };
    case 'redoTaskPlan':
      return { id: request.id, ok: true, op: request.op, result: jobs.startTaskRedo(request.input, launchPolicy) };
    case 'quickStartReviewRun': {
      const started = await store.quickStartReviewRun(request.input, {
        credentialReadiness: (binding) => analysisExecution.liveCredentialReadiness(binding), connectivity: connectivity.planConnectivity,
      }, analysisProgress);
      if (started.dispatch) driveReviewRun(reviewRuns, request.input.reviewRunId);
      return { id: request.id, ok: true, op: request.op, result: { outcome: started.outcome, reasons: started.reasons,
        projection: store.inspectReviewWorkspace(request.input.bookId, request.input.reviewRunId, analysisProgress) } };
    }
    case 'controlTaskRun': {
      if (request.input.action === 'resume') {
        const plan = await store.inspectTaskPlanWithConnection(request.input,
          (binding) => analysisExecution.liveCredentialReadiness(binding), connectivity.planConnectivity, analysisProgress);
        if (plan.runControl?.resume?.reason !== null) {
          throw new StoreErrorClass('TASK_RESUME_BLOCKED', plan.runControl?.resume?.reason ?? '这项任务现在不能续行。');
        }
      }
      const { runRecordId, ledger } = store.requestTaskRunControl(request.input);
      if (runRecordId !== null) {
        if (request.input.action === 'pause') analysisExecution.pauseRun(runRecordId, ledger);
        else if (request.input.action === 'cancel') analysisExecution.cancelRun(runRecordId, ledger);
        else if (request.input.kind === 'review-run') driveReviewRun(reviewRuns, request.input.ref, true);
        else {
          // As 续行 of a baseline Run: a refusal from the owner reaches the drawer in its own words, the Run left as it was.
          try {
            analysisExecution.resumeOrQueue(runRecordId, ledger);
          } catch (error) {
            const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'EXECUTION_ADMISSION_FAILED';
            throw new StoreErrorClass(code, error instanceof Error ? error.message : '续行未能进入调度。');
          }
        }
        if (request.input.kind === 'review-run' && request.input.action === 'cancel') {
          void store.finishCancelledReviewRunWhenDone(analysisExecution, runRecordId);
        }
      }
      return { id: request.id, ok: true, op: request.op, result: store.inspectTaskPlan(request.input, analysisProgress) };
    }
    // 提交回答 (Issue #422, S76d; CLAR-006): the answer is recorded; a Run that stopped for it goes on — at once when the
    // slot is free, or once it is. A Run still reading finds it at its next unit boundary, and a paused one at 续行.
    case 'answerBaselineAnalysisClarification': {
      // An answer that would take a waiting Run on is revalidated first, as 续行 is (CONT-015, CONT-016): while the Run
      // could not go on — the plan moved, its progress no longer reads back, the launch cannot carry it, the credential is
      // missing, or the device is offline — it is refused with the card's own reason, and nothing is recorded. A stale
      // answer is left to the store's own checks, which refuse it in their words.
      let blocked: string | null = null;
      try {
        const plan = await store.inspectTaskPlanWithConnection(
          store.clarificationPlanTarget(request.input.bookId, request.input.taskIntentId),
          (binding) => analysisExecution.liveCredentialReadiness(binding),
          connectivity.planConnectivity,
          analysisProgress,
        );
        const card = plan.clarifications.find((entry) => entry.requestId === request.input.requestId);
        if (plan.state.key === 'awaiting-clarification' && card?.state === 'open') blocked = card.answerable.reason;
      } catch {
        blocked = null;
      }
      if (blocked !== null) throw new StoreErrorClass('ANALYSIS_CLARIFICATION_BLOCKED', blocked);
      const answered = store.answerBaselineAnalysisClarification(request.input);
      if (answered.runState === 'awaiting-clarification') {
        try {
          analysisExecution.continueAnswered(answered.runRecordId, store.clarificationLedger(request.input.bookId, request.input.taskIntentId));
        } catch (error) {
          const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'EXECUTION_ADMISSION_FAILED';
          throw new StoreErrorClass(code, error instanceof Error ? error.message : '回答已记下，但这项任务未能按回答接着做。');
        }
      }
      return { id: request.id, ok: true, op: request.op, result: store.inspectBaselineAnalysis(request.input.bookId, analysisProgress) };
    }
    // 暂停 (Issue #422, S76b; CTRL-001): `pausing` is recorded, and the owner stops the Run at the next unit boundary —
    // or, holding no execution of it, settles it `paused` at once.
    case 'pauseBaselineAnalysisRun': {
      const runRecordId = store.requestBaselineAnalysisPause(request.input.bookId, request.input.taskIntentId);
      if (runRecordId !== null) analysisExecution.pauseRun(runRecordId, store.executionLedgerForRun(runRecordId));
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.inspectBaselineAnalysis(request.input.bookId, analysisProgress),
      };
    }
    // 续行 (CONT-015, CONT-016): the drawer's own revalidation decides — the plan, the kept progress, the slot, the
    // credential and the network — and only then does the same Run go on, under its own authorization.
    case 'resumeBaselineAnalysisRun': {
      const runRecordId = store.continuableBaselineAnalysisRun(request.input.bookId, request.input.taskIntentId);
      const plan = await store.inspectTaskPlanWithConnection(
        { bookId: request.input.bookId, kind: 'baseline-analysis', ref: request.input.taskIntentId },
        (binding) => analysisExecution.liveCredentialReadiness(binding),
        connectivity.planConnectivity,
        analysisProgress,
      );
      const reason = plan.runControl?.resume?.reason ?? '这项任务现在不能续行。';
      if (plan.runControl?.resume?.reason !== null) throw new StoreErrorClass('ANALYSIS_RESUME_BLOCKED', reason);
      try {
        analysisExecution.resumeOrQueue(runRecordId, store.executionLedgerForRun(runRecordId));
      } catch (error) {
        const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'EXECUTION_ADMISSION_FAILED';
        throw new StoreErrorClass(code, error instanceof Error ? error.message : '续行未能进入调度。');
      }
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.inspectBaselineAnalysis(request.input.bookId, analysisProgress),
      };
    }
    // 取消任务 (Issue #422; CTRL-004 to CTRL-008): `cancelling` is recorded, and the owner stops the Run at the next unit
    // boundary — or, holding no execution of it, settles it at once.
    case 'cancelBaselineAnalysisRun': {
      const runRecordId = store.requestBaselineAnalysisCancel(request.input.bookId, request.input.taskIntentId);
      if (runRecordId !== null) analysisExecution.cancelRun(runRecordId, store.executionLedgerForRun(runRecordId));
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.inspectBaselineAnalysis(request.input.bookId, analysisProgress),
      };
    }
    case 'runReconnectPreflight':
      return { id: request.id, ok: true, op: request.op, result: await connectivity.preflight() };
    // 快速开始 (Issue #421; TASK-017, TASK-020, TASK-026): after 先看计划's own preparation, the Task starts exactly as
    // 开始任务 would start it, under the rule version the editor clicked — or stays at its plan with the reason.
    case 'quickStartBaselineAnalysis': {
      const started = await store.quickStartBaselineAnalysis(
        request.input.bookId,
        request.input.taskIntentId,
        request.input.planEnvelopeDigest,
        request.input.ruleVersionId,
        { credentialReadiness: (binding) => analysisExecution.liveCredentialReadiness(binding), connectivity: connectivity.planConnectivity },
      );
      if (started.dispatchRunRecordId !== null) {
        // Through the governor as 开始任务's start goes (Issue #49, S14): a quick start falls back while every place is
        // taken, so it is admitted at once, and one this launch cannot admit is blocked before dispatch with the reason.
        try {
          analysisExecution.admitOrQueue(started.dispatchRunRecordId);
        } catch (error) {
          const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'EXECUTION_ADMISSION_FAILED';
          throw new StoreErrorClass(code, error instanceof Error ? error.message : '运行未能进入调度。');
        }
      }
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: { outcome: started.outcome, reasons: started.reasons, projection: store.inspectBaselineAnalysis(request.input.bookId, analysisProgress) },
      };
    }
    case 'setDefaultExecutionRule':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.setDefaultExecutionRule(request.input.bookId, request.input.taskIntentId, request.input.planEnvelopeDigest),
      };
    case 'inspectDefaultExecutionRules':
      return { id: request.id, ok: true, op: request.op, result: store.inspectDefaultExecutionRules() };
    // 知识库 › 审阅规范文件 (Issue #427, S79a).
    case 'inspectStandardTables':
      return { id: request.id, ok: true, op: request.op, result: await store.standardTables.inspectStandardTables(request.input) };
    case 'inspectStandardTable':
      return { id: request.id, ok: true, op: request.op, result: await store.standardTables.inspectStandardTable(request.input) };
    case 'previewStandardTableImport':
      return { id: request.id, ok: true, op: request.op, result: await store.standardTables.previewStandardTableImport(request.input) };
    case 'commitStandardTableImport':
      return { id: request.id, ok: true, op: request.op, result: await store.standardTables.commitStandardTableImport(request.input) };
    case 'saveStandardTable':
      return { id: request.id, ok: true, op: request.op, result: await store.standardTables.saveStandardTable(request.input) };
    case 'setStandardTableEnabled':
      return { id: request.id, ok: true, op: request.op, result: await store.standardTables.setStandardTableEnabled(request.input) };
    case 'deleteStandardTable':
      return { id: request.id, ok: true, op: request.op, result: await store.standardTables.deleteStandardTable(request.input) };
    case 'restorePreinstalledStandardTables':
      return { id: request.id, ok: true, op: request.op, result: await store.standardTables.restorePreinstalledStandardTables(request.input) };
    case 'inspectReviewGuidelines':
      return { id: request.id, ok: true, op: request.op, result: store.inspectReviewGuidelines(request.input.page) };
    case 'previewReviewGuidelineVersion':
      return { id: request.id, ok: true, op: request.op, result: request.input.previewId !== undefined
        ? store.readReviewGuidelinePreview(request.input.documentId, request.input.previewId, request.input.clausePage)
        : await store.previewReviewGuidelineVersion(request.input.documentId, request.input.path, request.input.formatConfirmed) };
    case 'importReviewGuidelineVersion':
      return { id: request.id, ok: true, op: request.op, result: store.importReviewGuidelineVersion(request.input.previewId) };
    // 知识库 › 范例 (Issue #427, S79b).
    case 'previewImportedExemplar':
      return { id: request.id, ok: true, op: request.op, result: await store.previewImportedExemplar(request.input.path) };
    case 'importEarlierExemplar':
      return { id: request.id, ok: true, op: request.op, result: await store.importEarlierExemplar(request.input) };
    case 'decideImportedExemplar':
      return { id: request.id, ok: true, op: request.op, result: store.decideImportedExemplar(request.input) };
    case 'inspectExemplars':
      return { id: request.id, ok: true, op: request.op, result: store.inspectExemplars(request.input.after) };
    case 'admitReadersReportExemplar':
      return { id: request.id, ok: true, op: request.op, result: store.admitReadersReportExemplar(request.input) };
    case 'skillLibrary':
      return { id: request.id, ok: true, op: request.op, result: store.skillLibrary.run(request.input) };
    case 'procedureLibrary':
      return { id: request.id, ok: true, op: request.op, result: store.procedureLibrary(request.input) };
    case 'inspectKnowledgeProcedures':
      return { id: request.id, ok: true, op: request.op, result: await store.inspectKnowledgeProcedures() };
    // 可复用工序 and 开发建议 (Issue #65, S30; ADR 0087): deterministic, provider-free; running one is an ordinary Review Run.
    case 'inspectCapturedProcedures':
      return { id: request.id, ok: true, op: request.op, result: store.inspectCapturedProcedures() };
    // 外部 Skill and 工序推荐 (Issue #66; ADR 0045, ADR 0090): inert records and a deterministic read; nothing here runs a Skill.
    case 'importSkillPackage':
      return { id: request.id, ok: true, op: request.op, result: await store.importSkillPackage(request.input) };
    case 'validateImportedSkill':
      return { id: request.id, ok: true, op: request.op, result: store.validateImportedSkill(request.input.revisionId) };
    case 'installImportedSkill':
      return { id: request.id, ok: true, op: request.op, result: store.installImportedSkill(request.input.revisionId, request.input.previewDigest) };
    case 'enableImportedSkill':
      return { id: request.id, ok: true, op: request.op, result: store.enableImportedSkill(request.input.revisionId, request.input.bookId, request.input.previewDigest) };
    case 'inspectImportedSkills':
      return { id: request.id, ok: true, op: request.op, result: store.inspectImportedSkills(request.input.revisionId, request.input.before) };
    // 外部 Skill updates (Issue #89; ADR 0045, ADR 0090 §3): local package, inert candidate, explicit adoption; no network, nothing executed.
    case 'checkImportedSkillUpdate':
      return { id: request.id, ok: true, op: request.op, result: await store.checkImportedSkillUpdate(request.input) };
    case 'inspectImportedSkillUpdate':
      return { id: request.id, ok: true, op: request.op, result: store.inspectImportedSkillUpdate(request.input.candidateId) };
    case 'adoptImportedSkillUpdate':
      return { id: request.id, ok: true, op: request.op, result: store.adoptImportedSkillUpdate(request.input) };
    case 'dismissImportedSkillUpdate':
      return { id: request.id, ok: true, op: request.op, result: store.dismissImportedSkillUpdate(request.input.candidateId) };
    case 'createImportedSkillUpdateRule':
      return { id: request.id, ok: true, op: request.op, result: store.createImportedSkillUpdateRule(request.input.skillId, request.input.confirmation) };
    case 'revokeImportedSkillUpdateRule':
      return { id: request.id, ok: true, op: request.op, result: store.revokeImportedSkillUpdateRule(request.input.skillId) };
    case 'rollbackImportedSkill':
      return { id: request.id, ok: true, op: request.op, result: store.rollbackImportedSkill(request.input.skillId, request.input.revisionId) };
    case 'recommendProcedures':
      return { id: request.id, ok: true, op: request.op, result: store.recommendProcedures(request.input) };
    case 'inspectCapturedProcedure':
      return { id: request.id, ok: true, op: request.op, result: store.inspectCapturedProcedure(request.input.procedureId, request.input.before) };
    case 'inspectDeveloperProposal':
      return { id: request.id, ok: true, op: request.op, result: store.inspectDeveloperProposal(request.input.proposalId, request.input.before) };
    case 'inspectDeveloperProposalVersion':
      return { id: request.id, ok: true, op: request.op, result: store.inspectDeveloperProposalVersion(request.input.proposalVersionId) };
    case 'inspectProcedureCapture':
      return { id: request.id, ok: true, op: request.op, result: store.inspectProcedureCapture(request.input.bookId, request.input.reviewRunId) };
    case 'saveCapturedProcedure':
      return { id: request.id, ok: true, op: request.op, result: store.saveCapturedProcedure(request.input) };
    case 'previewCapturedProcedureValidation':
      return { id: request.id, ok: true, op: request.op, result: store.previewCapturedProcedureValidation(request.input.versionId) };
    case 'enableCapturedProcedure':
      return { id: request.id, ok: true, op: request.op, result: store.enableCapturedProcedure(request.input.versionId, request.input.previewDigest) };
    case 'previewCapturedProcedureStop':
      return { id: request.id, ok: true, op: request.op, result: store.previewCapturedProcedureStop(request.input.procedureId, request.input.versionId) };
    case 'stopCapturedProcedure':
      return { id: request.id, ok: true, op: request.op, result: store.stopCapturedProcedure(request.input.procedureId, request.input.versionId, request.input.previewDigest) };
    // 自定义分析维度 (Issue #922, slice 7f): the house's documents in 知识库 › 工序与规则, and ②A's 自定义 tab over one Book. 运行
    // prepares the dimension's Task through the ordinary ②A path; its plan opens in the Task Drawer, whose 开始任务 authorizes it.
    case 'inspectCustomAnalysisDimensions':
      return { id: request.id, ok: true, op: request.op, result: store.inspectCustomAnalysisDimensions(request.input.bookId, analysisProgress) };
    case 'saveCustomAnalysisDimension':
      return { id: request.id, ok: true, op: request.op, result: store.saveCustomAnalysisDimension(request.input) };
    case 'enableCustomAnalysisDimension':
      return { id: request.id, ok: true, op: request.op, result: store.enableCustomAnalysisDimension(request.input.versionId) };
    case 'stopCustomAnalysisDimension':
      return { id: request.id, ok: true, op: request.op, result: store.stopCustomAnalysisDimension(request.input.versionId) };
    case 'prepareCustomAnalysis':
      return { id: request.id, ok: true, op: request.op, result: store.prepareCustomAnalysis(request.input, launchPolicy) };
    case 'inspectCapturedProcedureApplicability':
      return { id: request.id, ok: true, op: request.op, result: store.inspectCapturedProcedureApplicability(request.input.bookId, request.input.scope ?? null) };
    case 'inspectCapturedProcedureRun':
      return { id: request.id, ok: true, op: request.op, result: store.inspectCapturedProcedureRun(request.input.bookId, request.input.procedureId, request.input.versionId, request.input.scope ?? null) };
    case 'saveDeveloperProposal':
      return { id: request.id, ok: true, op: request.op, result: store.saveDeveloperProposal(request.input) };
    case 'writeDeveloperProposalFile':
      return { id: request.id, ok: true, op: request.op, result: await store.writeDeveloperProposalFile(request.input.proposalVersionId, request.input.destination) };
    case 'inspectLibraryMaterials':
      return { id: request.id, ok: true, op: request.op, result: store.inspectLibraryMaterials(request.input.after) };
    case 'inspectLibraryMaterial':
      return { id: request.id, ok: true, op: request.op, result: store.inspectLibraryMaterial(request.input.materialId) };
    case 'readLibraryDecisionReason':
      return { id: request.id, ok: true, op: request.op, result: store.readLibraryDecisionReason(request.input) };
    case 'searchReferableMaterials':
      return { id: request.id, ok: true, op: request.op, result: await store.searchReferableMaterials(request.input) };
    case 'inspectLibraryMaterialSegments':
      return { id: request.id, ok: true, op: request.op, result: store.inspectLibraryMaterialSegments(request.input) };
    // 相似段落检索 and 生成来源译文 (Issue #892).
    case 'queryMaterialVectors':
      return { id: request.id, ok: true, op: request.op, result: await store.searchLibraryMaterialVectors(request.input) };
    case 'requestMaterialTranslation':
      return { id: request.id, ok: true, op: request.op, result: store.requestMaterialTranslation(request.input.materialId) };
    case 'previewLibraryMaterial':
      return { id: request.id, ok: true, op: request.op, result: await store.previewLibraryMaterial(request.input.path) };
    case 'addLibraryMaterial':
      return { id: request.id, ok: true, op: request.op, result: await store.addLibraryMaterial(request.input) };
    case 'inspectResearchEvidence':
      return { id: request.id, ok: true, op: request.op, result: store.inspectResearchEvidence(request.input) };
    case 'saveEvidenceAsMaterial':
      return { id: request.id, ok: true, op: request.op, result: await store.saveEvidenceAsMaterial(request.input) };
    // Factual verification (Issue #901): the Fact-check Lens, the Evidence Workspace, the review decision and Correction Proposals.
    case 'inspectFactualVerification':
      return { id: request.id, ok: true, op: request.op, result: store.inspectFactualVerification(request.input) };
    case 'inspectEvidenceWorkspace':
      return { id: request.id, ok: true, op: request.op, result: store.inspectEvidenceWorkspace(request.input) };
    case 'inspectSourceAddress':
      return { id: request.id, ok: true, op: request.op, result: store.inspectSourceAddress(request.input) };
    case 'recordVerificationReviewDecision':
      return { id: request.id, ok: true, op: request.op, result: store.recordVerificationReviewDecision(request.input) };
    case 'prepareCorrectionProposal':
      return { id: request.id, ok: true, op: request.op, result: store.prepareCorrectionProposal(request.input) };
    case 'saveCorrectionProposal':
      return { id: request.id, ok: true, op: request.op, result: store.saveCorrectionProposal(request.input) };
    case 'decideLibraryMaterial':
      return { id: request.id, ok: true, op: request.op, result: store.decideLibraryMaterial(request.input) };
    case 'inspectEditorialLearning':
      return { id: request.id, ok: true, op: request.op, result: store.inspectEditorialLearning(request.input) };
    case 'inspectWordTrackedEditSample':
      return { id: request.id, ok: true, op: request.op, result: await store.inspectWordTrackedEditSample(request.input) };
    case 'recordLearningReasonAsk':
      return { id: request.id, ok: true, op: request.op, result: store.recordLearningReasonAsk(request.input, request.input.frequency) };
    case 'inspectLearningQueue':
      return { id: request.id, ok: true, op: request.op, result: store.backgroundLearning.inspect() };
    case 'authorizeBackgroundLearning':
      return { id: request.id, ok: true, op: request.op, result: store.backgroundLearning.authorize(request.input) };
    case 'changeEditorialLearning':
      return { id: request.id, ok: true, op: request.op, result: store.changeEditorialLearning(request.input) };
    case 'createEditorialMemory':
      return { id: request.id, ok: true, op: request.op, result: store.createEditorialMemory(request.input) };
    case 'acceptEditorialMemory':
      return { id: request.id, ok: true, op: request.op, result: store.acceptEditorialMemory(request.input) };
    case 'deactivateEditorialMemory':
      return { id: request.id, ok: true, op: request.op, result: store.deactivateEditorialMemory(request.input) };
    case 'reenableReviewPreference':
      return { id: request.id, ok: true, op: request.op, result: store.reviewPreferenceLifecycle(request.input, 'reactivate') };
    case 'deleteReviewPreference':
      return { id: request.id, ok: true, op: request.op, result: store.reviewPreferenceLifecycle(request.input, 'retire') };
    case 'inspectHouseReviewPreference':
      return { id: request.id, ok: true, op: request.op, result: store.inspectHouseReviewPreference() };
    case 'rebuildHouseReviewPreference':
      return { id: request.id, ok: true, op: request.op, result: store.rebuildHouseReviewPreference() };
    case 'inspectEditQualitySignals':
      return { id: request.id, ok: true, op: request.op, result: store.inspectEditQualitySignals(request.input.bookId, request.input.preferenceAfter ?? null) };
    case 'inspectLearningMaterials':
      return { id: request.id, ok: true, op: request.op, result: store.inspectLearningMaterials(request.input.bookId, request.input.after) };
    case 'inspectLearningMaterial':
      return { id: request.id, ok: true, op: request.op, result: store.inspectLearningMaterial(request.input.bookId, request.input.materialKey) };
    case 'decideLearningMaterial':
      return { id: request.id, ok: true, op: request.op, result: store.decideLearningMaterial(request.input) };
    case 'inspectFeedbackHistory':
      return { id: request.id, ok: true, op: request.op, result: store.inspectFeedbackHistory(request.input) };
    case 'inspectLearningAudit':
      return { id: request.id, ok: true, op: request.op, result: store.inspectLearningAudit(request.input) };
    case 'inspectLearningLineage':
      return { id: request.id, ok: true, op: request.op, result: store.inspectLearningLineage(request.input.bookId, request.input.materialKey) };
    case 'previewLearningRemediation':
      return { id: request.id, ok: true, op: request.op, result: store.previewLearningRemediation(request.input) };
    case 'recordLearningRemediation':
      return { id: request.id, ok: true, op: request.op, result: store.recordLearningRemediation(request.input) };
    case 'inspectEvaluationCalibration':
      return { id: request.id, ok: true, op: request.op, result: store.inspectEvaluationCalibration(request.input) };
    case 'recordPublicationActuals':
      return { id: request.id, ok: true, op: request.op, result: store.recordPublicationActuals(request.input) };
    case 'setEvaluationPreferences':
      return { id: request.id, ok: true, op: request.op, result: store.setEvaluationPreferences(request.input) };
    case 'inspectSeriesList':
      return { id: request.id, ok: true, op: request.op, result: store.inspectSeriesList(request.input.after) };
    case 'createSeries':
      return { id: request.id, ok: true, op: request.op, result: store.createSeries(request.input) };
    case 'inspectSeries':
      return { id: request.id, ok: true, op: request.op, result: store.inspectSeries(request.input.seriesId) };
    case 'previewSeriesMembershipChange':
      return { id: request.id, ok: true, op: request.op, result: store.previewSeriesMembershipChange(request.input) };
    case 'changeSeriesMembership':
      return { id: request.id, ok: true, op: request.op, result: store.changeSeriesMembership(request.input) };
    case 'inspectBookSeries':
      return { id: request.id, ok: true, op: request.op, result: store.inspectBookSeries(request.input.bookId, request.input.membershipsAfter ?? null) };
    case 'inspectSeriesMembers':
      return { id: request.id, ok: true, op: request.op, result: store.inspectSeriesMembers(request.input.seriesId, request.input.after) };
    case 'inspectSeriesCandidates':
      return { id: request.id, ok: true, op: request.op, result: store.inspectSeriesCandidates(request.input.seriesId, request.input.text, request.input.after) };
    case 'inspectSeriesHistory':
      return {
        id: request.id, ok: true, op: request.op,
        result: store.inspectSeriesHistory({ seriesId: request.input.seriesId, bookId: request.input.bookId }, request.input.after),
      };
    case 'inspectDataVersion':
      return { id: request.id, ok: true, op: request.op, result: { ...store.inspectDataVersion(), canRollbackUpgrade: await store.hasLocalUpgradeSource() } };
    // Only under this launch's verified External Export Policy, as every other export (Issue #434, S86a review), and off the
    // request: each answers at once with the export's activity, which the window follows (Issue #434 review, V2-UX-EXP-011).
    case 'prepareDatabaseExport':
      return {
        id: request.id, ok: true, op: request.op,
        result: store.startDatabaseExportPreparation(request.input.destination, launchPolicy.externalExport.currentExportEffectAvailable),
      };
    case 'approveDatabaseExport':
      return {
        id: request.id, ok: true, op: request.op,
        result: store.startDatabaseExportApproval(request.input.preparationId, launchPolicy.externalExport.currentExportEffectAvailable),
      };
    case 'inspectDatabaseExports':
      return { id: request.id, ok: true, op: request.op, result: store.inspectDatabaseExports() };
    case 'inspectScheduledBackups':
      return { id: request.id, ok: true, op: request.op, result: store.inspectScheduledBackups() };
    // 用量 (Issue #936, S11c): a read over the recorded Runs.
    case 'inspectUsage':
      return { id: request.id, ok: true, op: request.op, result: store.inspectUsage(request.input) };
    case 'setScheduledBackup':
      return { id: request.id, ok: true, op: request.op, result: await store.setScheduledBackup(request.input) };
    case 'inspectDatabaseImport':
      return { id: request.id, ok: true, op: request.op, result: await store.inspectDatabaseImport(request.input.source) };
    case 'prepareDatabaseReplacement':
      requireNothingRunning(store, jobs, analysisExecution, reviewRuns, dialogues, background, fastRole);
      return { id: request.id, ok: true, op: request.op, result: await store.prepareDatabaseReplacement(request.input.previewId) };
    case 'cancelDatabaseReplacement':
      return { id: request.id, ok: true, op: request.op, result: await store.cancelDatabaseReplacement(request.input.replacementId) };
    case 'inspectDatabaseReplacements':
      return { id: request.id, ok: true, op: request.op, result: await store.inspectDatabaseReplacements() };
    case 'rollBackDatabaseReplacement':
      requireNothingRunning(store, jobs, analysisExecution, reviewRuns, dialogues, background, fastRole);
      return { id: request.id, ok: true, op: request.op, result: await store.rollBackDatabaseReplacement(request.input.replacementId) };
    case 'prepareDatabaseMerge':
      return { id: request.id, ok: true, op: request.op, result: await store.prepareDatabaseMerge(request.input.previewId) };
    case 'cancelDatabaseExport':
      return { id: request.id, ok: true, op: request.op, result: store.cancelDatabaseExport(request.input.activityId) };
    case 'proposeSeriesKnowledge':
      return { id: request.id, ok: true, op: request.op, result: store.proposeSeriesKnowledge(request.input) };
    case 'inspectSeriesKnowledgeReview':
      return { id: request.id, ok: true, op: request.op, result: store.inspectSeriesKnowledgeReview(request.input) };
    case 'editSeriesKnowledgeCandidate':
      return { id: request.id, ok: true, op: request.op, result: store.editSeriesKnowledgeCandidate(request.input) };
    case 'promoteSeriesKnowledge':
      return { id: request.id, ok: true, op: request.op, result: store.promoteSeriesKnowledge(request.input) };
    case 'inspectSeriesKnowledgeItems':
      return { id: request.id, ok: true, op: request.op, result: store.inspectSeriesKnowledgeItems(request.input.seriesId, request.input.text, request.input.after) };
    case 'inspectSeriesKnowledgeCandidates':
      return { id: request.id, ok: true, op: request.op, result: store.inspectSeriesKnowledgeCandidates(request.input.seriesId, request.input.after) };
    case 'inspectSeriesKnowledgeConflicts':
      return { id: request.id, ok: true, op: request.op, result: store.inspectSeriesKnowledgeConflicts(request.input) };
    case 'inspectSeriesKnowledgeRevisions':
      return { id: request.id, ok: true, op: request.op, result: store.inspectSeriesKnowledgeRevisions(request.input.seriesId, request.input.itemId, request.input.before) };
    // 书系检索排除 (Issue #64, S29b).
    case 'inspectSeriesExclusionTargets':
      return { id: request.id, ok: true, op: request.op, result: store.inspectSeriesExclusionTargets(request.input) };
    case 'inspectSeriesExclusionHistory':
      return { id: request.id, ok: true, op: request.op, result: store.inspectSeriesExclusionHistory(request.input) };
    case 'previewSeriesExclusion':
      return { id: request.id, ok: true, op: request.op, result: store.previewSeriesExclusion(request.input) };
    case 'recordSeriesExclusion':
      return { id: request.id, ok: true, op: request.op, result: store.recordSeriesExclusion(request.input) };
    case 'inspectEvaluationProfiles':
      return { id: request.id, ok: true, op: request.op, result: store.inspectEvaluationProfiles(request.input.before ?? null) };
    case 'saveEvaluationProfile':
      return { id: request.id, ok: true, op: request.op, result: store.saveEvaluationProfile(request.input) };
    case 'inspectEvaluation':
      return { id: request.id, ok: true, op: request.op, result: store.inspectEvaluation(request.input.bookId, request.input.recordId, request.input.recordsBefore) };
    case 'startEvaluation':
      return { id: request.id, ok: true, op: request.op, result: store.startEvaluation(request.input.bookId, request.input.fromInitial, request.input.skipDamaged) };
    case 'saveEvaluation':
      return { id: request.id, ok: true, op: request.op, result: store.saveEvaluation(request.input) };
    // AI7 初评 (Issue #429, S81b1): prepared as a cooperative job whose plan the Task Drawer opens, and started from its bar
    // through the governor exactly as the baseline analysis is — admitted while a place is free, else waiting for one.
    case 'prepareInitialEvaluation':
      return { id: request.id, ok: true, op: request.op, result: jobs.startInitialEvaluationPreparation(request.input.bookId, launchPolicy, request.input.materialIds, null, request.input.seriesId ?? null) };
    case 'authorizeInitialEvaluation': {
      const authorized = store.authorizeInitialEvaluation(request.input.bookId, request.input.taskIntentId, request.input.planEnvelopeDigest);
      if (authorized.dispatchRunRecordId !== null) {
        try {
          analysisExecution.admitOrQueue(authorized.dispatchRunRecordId, authorized.ledger);
        } catch (error) {
          const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'EXECUTION_ADMISSION_FAILED';
          throw new StoreErrorClass(code, error instanceof Error ? error.message : '运行未能进入调度。');
        }
      }
      return { id: request.id, ok: true, op: request.op, result: store.inspectEvaluation(request.input.bookId, null) };
    }
    // 审稿意见 (Issue #429, S81c): drafted from the Book's latest 定稿 version, prepared as a cooperative job whose plan the Task
    // Drawer opens, and started from its bar through the governor on the ledger of the plan's contract, as 初评 is.
    case 'prepareReadersReport':
      return { id: request.id, ok: true, op: request.op, result: jobs.startReadersReportPreparation(request.input.bookId, request.input.template, launchPolicy, request.input.materialIds) };
    case 'authorizeReadersReport': {
      const authorized = store.authorizeReadersReport(request.input.bookId, request.input.taskIntentId, request.input.planEnvelopeDigest);
      if (authorized.dispatchRunRecordId !== null) {
        try {
          analysisExecution.admitOrQueue(authorized.dispatchRunRecordId, authorized.ledger);
        } catch (error) {
          const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'EXECUTION_ADMISSION_FAILED';
          throw new StoreErrorClass(code, error instanceof Error ? error.message : '运行未能进入调度。');
        }
      }
      return { id: request.id, ok: true, op: request.op, result: store.inspectEvaluation(request.input.bookId, null) };
    }
    case 'createReadersReportDraft':
      return { id: request.id, ok: true, op: request.op, result: store.createReadersReportDraft(request.input.bookId, request.input.revisionId) };
    // 按我的评分重写评语 (Issue #429, S81b2): asked of one version, prepared as a cooperative job whose plan the Task Drawer opens,
    // started from its bar through the governor on the ledger of the plan's contract, and decided by the editor — 采用 or 放弃.
    case 'prepareEvaluationRewrite':
      return { id: request.id, ok: true, op: request.op, result: jobs.startEvaluationRewritePreparation(request.input.bookId, request.input.recordId, launchPolicy) };
    case 'authorizeEvaluationRewrite': {
      const authorized = store.authorizeEvaluationRewrite(request.input.bookId, request.input.taskIntentId, request.input.planEnvelopeDigest);
      if (authorized.dispatchRunRecordId !== null) {
        try {
          analysisExecution.admitOrQueue(authorized.dispatchRunRecordId, authorized.ledger);
        } catch (error) {
          const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'EXECUTION_ADMISSION_FAILED';
          throw new StoreErrorClass(code, error instanceof Error ? error.message : '运行未能进入调度。');
        }
      }
      return { id: request.id, ok: true, op: request.op, result: store.inspectEvaluation(request.input.bookId, authorized.recordId) };
    }
    case 'decideEvaluationRewrite':
      return { id: request.id, ok: true, op: request.op, result: store.decideEvaluationRewrite(request.input.bookId, request.input.revisionId, request.input.decision) };
    // 写作任务 (Issue #432, S84a): one house type and the editor's words, prepared as a cooperative job whose plan the Task Drawer
    // opens, started from its bar through the governor on the ledger of the plan's contract, and a drafted result made the
    // type's document by the editor's 打开草稿.
    case 'inspectWritingTask':
      return { id: request.id, ok: true, op: request.op, result: store.inspectWritingTask(request.input.bookId) };
    case 'prepareWritingTask':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: jobs.startWritingPreparation(request.input.bookId, {
          typeId: request.input.typeId,
          audience: request.input.audience,
          channel: request.input.channel,
          requirements: request.input.requirements,
          materialIds: request.input.materialIds ?? [],
        }, launchPolicy),
      };
    case 'authorizeWritingTask': {
      const authorized = store.authorizeWriting(request.input.bookId, request.input.taskIntentId, request.input.planEnvelopeDigest);
      if (authorized.dispatchRunRecordId !== null) {
        try {
          analysisExecution.admitOrQueue(authorized.dispatchRunRecordId, authorized.ledger);
        } catch (error) {
          const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'EXECUTION_ADMISSION_FAILED';
          throw new StoreErrorClass(code, error instanceof Error ? error.message : '运行未能进入调度。');
        }
      }
      return { id: request.id, ok: true, op: request.op, result: store.inspectWritingTask(request.input.bookId) };
    }
    // 快速开始 of a writing Task (Issue #432, S84b): after 先看计划's own preparation, the Task starts exactly as 开始任务 would
    // start it, under the writing rule version the editor clicked, through the governor on its contract's ledger — or stays at
    // its plan with the reason.
    case 'quickStartWritingTask': {
      const started = await store.quickStartWritingTask(
        request.input.bookId,
        request.input.taskIntentId,
        request.input.planEnvelopeDigest,
        request.input.ruleVersionId,
        { credentialReadiness: (binding) => analysisExecution.liveCredentialReadiness(binding), connectivity: connectivity.planConnectivity },
      );
      if (started.dispatchRunRecordId !== null && started.ledger !== null) {
        try {
          analysisExecution.admitOrQueue(started.dispatchRunRecordId, started.ledger);
        } catch (error) {
          const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'EXECUTION_ADMISSION_FAILED';
          throw new StoreErrorClass(code, error instanceof Error ? error.message : '运行未能进入调度。');
        }
      }
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: { outcome: started.outcome, reasons: started.reasons, projection: store.inspectWritingTask(request.input.bookId) },
      };
    }
    case 'createWritingDraft':
      return { id: request.id, ok: true, op: request.op, result: store.createWritingDraft(request.input.bookId, request.input.revisionId, request.input.title) };
    case 'inspectAnalysisFeedback':
      return { id: request.id, ok: true, op: request.op, result: store.inspectAnalysisFeedback(request.input.bookId, request.input.revisionId) };
    case 'recordAnalysisFeedback':
      return { id: request.id, ok: true, op: request.op, result: store.recordAnalysisFeedback(request.input) };
    case 'deactivateDefaultExecutionRule':
      return { id: request.id, ok: true, op: request.op, result: store.deactivateDefaultExecutionRule(request.input.ruleId) };
    // 后台分析登记 (Issue #95, plan slice S39; ADR 0048): read with what it would do now; `登记` and `撤销登记` are the editor's
    // two decisions, and the dispatcher looks at once after either, so a backfill starts without waiting for the next tick.
    case 'inspectBackgroundAnalysisEnrollment':
      return { id: request.id, ok: true, op: request.op, result: store.inspectBackgroundAnalysisEnrollment(request.input.bookId, background.runtime(), request.input.kind) };
    case 'enrollBackgroundAnalysis': {
      const result = store.enrollBackgroundAnalysis(request.input.bookId, request.input.disclosureDigest, request.input.startingPoint,
        request.input.scope, request.input.ceilingTokens, background.runtime(), request.input.kind);
      background.nudge();
      return { id: request.id, ok: true, op: request.op, result };
    }
    case 'revokeBackgroundAnalysisEnrollment':
      return { id: request.id, ok: true, op: request.op, result: store.revokeBackgroundAnalysisEnrollment(request.input.bookId, request.input.enrollmentId, background.runtime()) };
    // `暂停` / `续行` (Issue #864): a resumed Enrollment is looked at once, as a new one is.
    case 'holdBackgroundAnalysisEnrollment': {
      const result = store.holdBackgroundAnalysisEnrollment(request.input.bookId, request.input.enrollmentId, request.input.hold, background.runtime());
      if (request.input.hold === 'resume') background.nudge();
      return { id: request.id, ok: true, op: request.op, result };
    }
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
    case 'inspectHouseWordList':
      return { id: request.id, ok: true, op: request.op, result: store.inspectHouseWordList(request.input) };
    case 'saveHouseWordList':
      return { id: request.id, ok: true, op: request.op, result: store.saveHouseWordList(request.input) };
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
    case 'inspectNativeWebSwitch':
      return { id: request.id, ok: true, op: request.op, result: inspectNativeWebSwitch(store.nativeWebSwitchHost(launchPolicy), request.input) };
    case 'inspectSearchSuggestions':
      return { id: request.id, ok: true, op: request.op, result: inspectSearchSuggestions(store.nativeWebSwitchHost(launchPolicy), request.input) };
    case 'switchFailedNativeWeb': {
      // 改用 (ADR 0110 §3, Issue #1771): the press becomes the ordinary launch of the same Task, with its checks, its wait for the network and its record.
      const pressed = pressNativeWebSwitch(store.nativeWebSwitchHost(launchPolicy), request.input);
      if (pressed.outcome !== 'launch') return { id: request.id, ok: true, op: request.op, result: pressed };
      const launched = await dispatch(store, harness, jobs, analysisExecution, reviewRuns, dialogues, fastRole, agentWorkspace,
        { id: request.id, op: pressed.launch.operation, input: { ...pressed.launch.input, bookId: request.input.bookId } } as Parameters<typeof dispatch>[8], importControl, launchPolicy, connectivity, background);
      const ref = launched.op === 'launchReviewRun' ? launched.result.run!.reviewRunId : (launched.result as { readonly taskIntentId: string }).taskIntentId;
      return { id: request.id, ok: true, op: request.op, result: { outcome: 'started', task: { kind: pressed.kind, ref } } };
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
      if (plan.runControl?.resume != null && plan.runControl.resume.reason !== null) throw new StoreErrorClass('TASK_RESUME_BLOCKED', plan.runControl.resume.reason);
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
    case 'listBooks':
      return { id: request.id, ok: true, op: request.op, result: store.listBooks(request.input.after, request.input.filter ?? null) };
    case 'updateBookPeople':
      return { id: request.id, ok: true, op: request.op, result: store.updateBookPeople(request.input) };
    case 'inspectBookPersons':
    case 'inspectPersonProfile':
    case 'findPersonSignatures':
    case 'changeBookPerson':
      return { id: request.id, ok: true, op: request.op, result: store.personIdentity(request.op, request.input) } as Extract<ServiceResponse, { ok: true }>;
    case 'inspectBookBrief':
      return { id: request.id, ok: true, op: request.op, result: store.inspectBookBrief(request.input) };
    case 'updateBookBrief':
      return { id: request.id, ok: true, op: request.op, result: store.updateBookBrief(request.input) };
    case 'offerComprehensiveReview':
    case 'inspectReviewLedger':
    case 'syncReviewLedger':
    case 'attachReviewLedgerRun':
    case 'decideReviewLedger':
    case 'inspectDelivery':
    case 'readDeliveryDraft':
    case 'changeDeliveryDraft':
    case 'previewAuthorOutline':
    case 'recordAuthorDelivery':
    case 'inspectEditorialContent':
    case 'chooseEditorialContent':
    case 'previewLightEdit':
    case 'prepareLightEdit':
    case 'confirmLightEdit':
    case 'exportAuthorOutline':
      return { id: request.id, ok: true, op: request.op,
        result: await store.wholeReview(request.op, request.input, launchPolicy.externalExport.currentExportEffectAvailable) } as Extract<ServiceResponse, { ok: true }>;
    case 'inspectReturnedReview':
    case 'previewReturnedLink':
    case 'confirmReturnedLink':
    case 'withdrawReturnedLink':
    case 'compareReturned':
    case 'readReturnedPremises':
    case 'previewReplyOutline':
    case 'exportReplyOutline':
    case 'listSentOutlines':
    case 'receiveReturnedOutline':
    case 'listReturnedReplies':
    case 'confirmReturnedReply':
    case 'readAgreement':
    case 'listLockedAgreements':
    case 'listAgreedPlaces':
    case 'recordAgreement':
    case 'acknowledgeAgreement':
    case 'openReturnedOutline':
    case 'confirmReturnedOutline':
    case 'inspectContinuation':
    case 'previewContinuation':
    case 'carryContinuation':
      return { id: request.id, ok: true, op: request.op,
        result: await store.returnedReview(request.op, request.input, launchPolicy) } as Extract<ServiceResponse, { ok: true }>;
    case 'prepareNewBookReview':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.prepareNewBookReview(
          request.input.draftId,
          request.input.expectedDraftVersion,
          request.input.target,
          request.input.acceptDegradation,
          request.input.textBoxDisposition,
          request.input.trackedChanges,
          request.input.structure,
        ),
      };
    case 'commitNewBookImport':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: await store.commitNewBookImport(request.input, {
          interruptAfterAttempt: importControl === 'before-commit' || importControl === 'uncertain-reconciliation',
        }),
      };
    case 'prepareSourceImportReview':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.prepareSourceImportReview(
          request.input.draftId,
          request.input.expectedDraftVersion,
          request.input.target,
        ),
      };
    case 'commitSourceImport':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: await store.commitSourceImport(request.input, {
          interruptAfterAttempt: importControl === 'before-commit' || importControl === 'uncertain-reconciliation',
        }),
      };
    case 'prepareManuscriptReimport':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: jobs.startReimportPreparation(
          request.input.draftId,
          request.input.expectedDraftVersion,
          request.input.target,
        ),
      };
    case 'getReimportMappingPage':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.getReimportMappingPage(
          request.input.draftId,
          request.input.expectedDraftVersion,
          request.input.after,
        ),
      };
    case 'getReimportLineageSourceVersionPage':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.getReimportLineageSourceVersionPage(request.input.bookId, request.input.after),
      };
    case 'acceptReimportDegradation':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.acceptReimportDegradation(request.input.draftId, request.input.expectedDraftVersion),
      };
    case 'resolveReimportMapping':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: jobs.startReimportResolution(
          request.input.draftId,
          request.input.expectedDraftVersion,
          request.input.groupId,
          request.input.verb,
        ),
      };
    case 'resolveAcknowledgedManuscriptReimportReplay':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.resolveAcknowledgedManuscriptReimportReplay(request.input),
      };
    case 'commitManuscriptReimport':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: await jobs.startReimportCommit(request.input, {
          interruptAfterAttempt: importControl === 'before-commit' || importControl === 'uncertain-reconciliation',
          interruptAfterCommit: importControl === 'after-commit-before-response',
          legacyResultWithoutPresentation: importControl === 'legacy-result-json-without-receipt',
        }),
      };
    case 'acknowledgeImportCompletion':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: await store.acknowledgeImportCompletion(request.input.commitId),
      };
    case 'getManuscriptWindow':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.getManuscriptWindow(request.input.manuscriptId, request.input.branchId, request.input.cursor),
      };
    case 'readManuscriptImageChunk':
      return { id: request.id, ok: true, op: request.op, result: store.readManuscriptImageChunk(request.input) };
    case 'flushJournalEdit':
      // A write the injection refuses never reaches the store (Issue #951, T0-1).
      journalFaultCall(() => editJournalFault?.beforeJournalWrite());
      return { id: request.id, ok: true, op: request.op, result: store.flushJournalEdit(request.input) };
    case 'setEditJournalFault': {
      const fault = editJournalFault;
      if (fault === undefined) throw new StoreErrorClass(EDIT_JOURNAL_FAULT_REFUSED_CODE, '写入故障注入只在开发测试启动中可用。');
      return { id: request.id, ok: true, op: request.op, result: journalFaultCall(() => fault.set(request.input.mode)) };
    }
    case 'createEditorialMark':
      return { id: request.id, ok: true, op: request.op, result: store.createEditorialMark(request.input) };
    case 'getEditorialMarkCard':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.getEditorialMarkCard(request.input.manuscriptId, request.input.branchId, request.input.markId),
      };
    case 'updateEditorialMark':
      return { id: request.id, ok: true, op: request.op, result: store.updateEditorialMark(request.input) };
    case 'recordChangeSuggestionDecision':
      return { id: request.id, ok: true, op: request.op, result: store.recordChangeSuggestionDecision(request.input) };
    case 'recordProposalDecisionReason':
      return { id: request.id, ok: true, op: request.op, result: store.recordProposalDecisionReason(request.input) };
    case 'recordProposalDecisionFeedback':
      return { id: request.id, ok: true, op: request.op, result: store.recordProposalDecisionFeedback(request.input) };
    case 'applyChangeSuggestion':
      return { id: request.id, ok: true, op: request.op, result: store.applyChangeSuggestion(request.input) };
    case 'applyChangeSuggestionBatch':
      return { id: request.id, ok: true, op: request.op, result: store.applyChangeSuggestionBatch(request.input) };
    case 'reverseAppliedChangeSuggestion':
      return { id: request.id, ok: true, op: request.op, result: store.reverseAppliedChangeSuggestion(request.input) };
    case 'getManuscriptRail':
      return { id: request.id, ok: true, op: request.op, result: store.getManuscriptRail(request.input.manuscriptId, request.input.branchId) };
    case 'findPendingMark':
      return { id: request.id, ok: true, op: request.op, result: store.findPendingMark(request.input) };
    case 'inspectProposalWorkspace':
      return { id: request.id, ok: true, op: request.op, result: store.inspectProposalWorkspace(request.input) };
    case 'saveProposalDecisionDraft':
      return { id: request.id, ok: true, op: request.op, result: store.saveProposalDecisionDraft(request.input) };
    case 'batchProposalDecisionDraft':
      return { id: request.id, ok: true, op: request.op, result: store.batchProposalDecisionDraft(request.input) };
    case 'recordProposalDecision':
      return { id: request.id, ok: true, op: request.op, result: store.recordProposalDecision(request.input) };
    case 'inspectApplyReceipt':
      return { id: request.id, ok: true, op: request.op, result: store.inspectApplyReceipt(request.input) };
    case 'prepareReverseApply':
      return { id: request.id, ok: true, op: request.op, result: store.prepareReverseApply(request.input) };
    case 'getManuscriptApplyOutcome':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.getManuscriptApplyOutcome(request.input.manuscriptId, request.input.branchId, request.input.clientEffectId),
      };
    // 稿件冲突 (Issue #57, plan slice S22): one read and two records, none of which writes the manuscript.
    case 'inspectProposalConflict':
      return { id: request.id, ok: true, op: request.op, result: store.inspectProposalConflict(request.input) };
    case 'saveProposalConflictDraft':
      return { id: request.id, ok: true, op: request.op, result: store.saveProposalConflictDraft(request.input) };
    case 'resolveProposalConflict':
      return { id: request.id, ok: true, op: request.op, result: store.resolveProposalConflict(request.input) };
    // 基于当前稿件重新生成建议 (Issue #842): checked at once, its one request answered beside this loop and read again below.
    case 'regenerateProposalConflictUnit':
      return { id: request.id, ok: true, op: request.op, result: fastRoleCall(() => fastRole.requests.regenerate(request.input)) };
    case 'recordManuscriptEntryPosition':
      store.recordManuscriptEntryPosition(
        request.input.manuscriptId,
        request.input.branchId,
        request.input.blockId,
        request.input.grapheme,
      );
      return { id: request.id, ok: true, op: request.op, result: { state: 'recorded' } };
    case 'listPriorWork':
      return { id: request.id, ok: true, op: request.op, result: store.listPriorWork() };
    case 'getManuscriptWindowAt':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.getManuscriptWindowAt(request.input.manuscriptId, request.input.branchId, request.input.target, request.input.marks),
      };
    case 'getOutline':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.getOutline(request.input.manuscriptId, request.input.branchId, request.input.cursor),
      };
    case 'startSearch':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: jobs.startSearch(request.input.manuscriptId, request.input.branchId, request.input.query),
      };
    case 'pollServiceJob':
      return { id: request.id, ok: true, op: request.op, result: jobs.poll(request.input.jobId) };
    case 'cancelServiceJob':
      return { id: request.id, ok: true, op: request.op, result: jobs.cancel(request.input.jobId) };
    case 'getSearchResults':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.getSearchResults(request.input.searchId, request.input.cursor),
      };
    case 'prepareReplacement':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.prepareReplacement(
          request.input.searchId,
          request.input.replacement,
          request.input.excludedMatchIds,
        ),
      };
    case 'freezeReplacement':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.freezeReplacement(request.input.previewId, request.input.excludedMatchIds),
      };
    case 'dismissReplacementPreview':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.dismissReplacementPreview(request.input.previewId),
      };
    case 'startReplacementCommit':
      return { id: request.id, ok: true, op: request.op, result: jobs.startReplacement(request.input.previewId) };
    case 'commitReplacement':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.commitReplacement(request.input.previewId),
      };
    // 全部替换 as per-occurrence revision cards (Issue #1411): one applied 修改建议 per occurrence.
    case 'commitReplacementRevisions':
      return { id: request.id, ok: true, op: request.op, result: store.commitReplacementRevisions(request.input) };
    case 'saveMilestone':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: await store.saveMilestone(
          request.input.manuscriptId,
          request.input.branchId,
          request.input.label,
          request.input.purposeKind,
          request.input.purpose,
          request.input.note,
        ),
      };
    // ⑥ 交付物 · 发稿 (Issue #414, plan slice S65): a Book-scoped read and one deterministic, local command.
    case 'inspectDeliverables':
      return { id: request.id, ok: true, op: request.op, result: store.inspectDeliverables(request.input.bookId) };
    case 'listBookVersions':
      return { id: request.id, ok: true, op: request.op, result: store.listBookVersions(request.input) };
    case 'viewBookVersion':
      return { id: request.id, ok: true, op: request.op, result: store.viewBookVersion(request.input) };
    case 'restoreBookVersion':
      return { id: request.id, ok: true, op: request.op, result: store.restoreBookVersion(request.input) };
    case 'designatePublicationVersion':
      return { id: request.id, ok: true, op: request.op, result: store.designatePublicationVersion(request.input) };
    case 'inspectProductionDocuments':
      return { id: request.id, ok: true, op: request.op, result: store.inspectProductionDocuments(request.input.bookId) };
    case 'inspectBookDeliveryPackage':
      return { id: request.id, ok: true, op: request.op, result: store.inspectBookDeliveryPackage(request.input.bookId, request.input.documents) };
    case 'prepareBookDeliveryPackage':
      return { id: request.id, ok: true, op: request.op, result: store.prepareBookDeliveryPackage(request.input) };
    // Its export (Issue #416, S67b): local only, and only under this launch's verified External Export Policy, as ④ 导出.
    case 'reviewBookDeliveryPackageExport':
      return {
        id: request.id, ok: true, op: request.op,
        result: await store.reviewBookDeliveryPackageExport(request.input, launchPolicy.externalExport.currentExportEffectAvailable),
      };
    case 'prepareBookDeliveryPackageArchiveExport':
      return { id: request.id, ok: true, op: request.op,
        result: await store.prepareBookDeliveryPackageArchiveExport(request.input, launchPolicy.externalExport.currentExportEffectAvailable) };
    case 'prepareBookDeliveryPackageExport':
      return {
        id: request.id, ok: true, op: request.op,
        result: await store.prepareBookDeliveryPackageExport(request.input, launchPolicy.externalExport.currentExportEffectAvailable),
      };
    case 'cancelBookDeliveryPackageArchiveExport':
    case 'cancelBookDeliveryPackageExport':
      return { id: request.id, ok: true, op: request.op,
        result: jobs.cancelPackageExport(request.input.jobId, request.op === 'cancelBookDeliveryPackageArchiveExport' ? 'archive' : 'folder') };
    case 'approveBookDeliveryPackageArchiveExport':
    case 'approveBookDeliveryPackageExport':
      return {
        id: request.id, ok: true, op: request.op,
        result: jobs.startPackageExport(request.input, launchPolicy.externalExport.currentExportEffectAvailable,
          request.op === 'approveBookDeliveryPackageArchiveExport' ? 'archive' : 'folder'),
      };
    case 'inspectMaintenanceCase':
      return { id: request.id, ok: true, op: request.op, result: store.inspectMaintenanceCase(request.input) };
    case 'listMaintenanceCases':
      return { id: request.id, ok: true, op: request.op, result: store.listMaintenanceCases(request.input) };
    case 'recordMaintenanceCase':
      return { id: request.id, ok: true, op: request.op, result: store.recordMaintenanceCase(request.input) };
    case 'appendMaintenanceCaseRevision':
      return { id: request.id, ok: true, op: request.op, result: store.appendMaintenanceCaseRevision(request.input) };
    case 'saveMaintenanceErrata':
      return { id: request.id, ok: true, op: request.op, result: store.saveMaintenanceErrata(request.input) };
    case 'saveProductionDocumentType':
      return { id: request.id, ok: true, op: request.op, result: store.saveProductionDocumentType(request.input) };
    case 'deleteProductionDocumentType':
      return { id: request.id, ok: true, op: request.op, result: store.deleteProductionDocumentType(request.input) };
    case 'reorderProductionDocumentTypes':
      return { id: request.id, ok: true, op: request.op, result: store.reorderProductionDocumentTypes(request.input) };
    case 'updateProductionDocumentMeta':
      return { id: request.id, ok: true, op: request.op, result: store.updateProductionDocumentMeta(request.input) };
    case 'renameProductionDocument':
      return { id: request.id, ok: true, op: request.op, result: store.renameProductionDocument(request.input) };
    case 'createProductionDocument':
      return { id: request.id, ok: true, op: request.op, result: await store.createProductionDocument(request.input) };
    case 'decideProductionDocumentType':
      return { id: request.id, ok: true, op: request.op, result: store.decideProductionDocumentType(request.input) };
    case 'saveProductionDocumentVersion':
      return { id: request.id, ok: true, op: request.op, result: await store.saveProductionDocumentVersion(request.input) };
    case 'recordProductionDocumentDelivery':
      return { id: request.id, ok: true, op: request.op, result: await store.recordProductionDocumentDelivery(request.input) };
    // A document's workflow phase (Issue #415, S66c): one deterministic move.
    case 'transitionProductionDocumentPhase':
      return { id: request.id, ok: true, op: request.op, result: store.transitionProductionDocumentPhase(request.input) };
    // 待我处理 (Issue #424, plan slice S78): a read across every Book. The one owner's progress reader and its
    // slot say which Run is in flight, exactly as the analysis inspections read them; nothing is written.
    // 全域智能体 (Issue #1083): no Book route. The disclosed state is the execution owner's own decision for the selected policy.
    case 'inspectGlobalAgent':
      return { id: request.id, ok: true, op: request.op, result: store.inspectGlobalAgent((id) => dialogues.liveText(id), globalDialogueAdmitted(dialogues, launchPolicy), globalDialogueAdmitted(dialogues, launchPolicy, true)) };
    case 'recordLearningSupervision':
      store.recordLearningSupervision(request.input);
      return { id: request.id, ok: true, op: request.op, result: store.inspectGlobalAgent((id) => dialogues.liveText(id), globalDialogueAdmitted(dialogues, launchPolicy), globalDialogueAdmitted(dialogues, launchPolicy, true)) };
    case 'prepareGlobalAgentTurn':
      return { id: request.id, ok: true, op: request.op, result: globalDialogueCall(() => prepareGlobalAgentDisclosure(store, dialogues, launchPolicy, request.input)) };
    case 'askGlobalAgent': {
      const turn = globalDialogueCall(() => startGlobalAgentTurn(store, dialogues, () => launchPolicy, { ...request.input, kind: 'ask' }, request.input.disclosureSha256));
      return { id: request.id, ok: true, op: request.op, result: store.inspectGlobalAgentDialogue(turn.dialogueId, (id) => dialogues.liveText(id)) };
    }
    case 'inspectGlobalAgentDialogue':
      return { id: request.id, ok: true, op: request.op, result: store.inspectGlobalAgentDialogue(request.input.dialogueId, (id) => dialogues.liveText(id)) };
    case 'stopGlobalAgentAnswer': {
      const attempt = store.globalAgentAttempt(request.input, 'stop');
      if (typeof attempt !== 'string') throw new StoreErrorClass('DIALOGUE_INVALID', '回答标识无效。');
      await dialogues.stop(attempt);
      return { id: request.id, ok: true, op: request.op, result: store.inspectGlobalAgentDialogue(request.input.dialogueId, (id) => dialogues.liveText(id)) };
    }
    case 'continueGlobalAgentAnswer':
    case 'regenerateGlobalAgentAnswer': {
      const turn = globalDialogueCall(() => startGlobalAgentTurn(store, dialogues, () => launchPolicy,
        { ...request.input, kind: request.op === 'continueGlobalAgentAnswer' ? 'continue' : 'regenerate' }, request.input.disclosureSha256));
      return { id: request.id, ok: true, op: request.op, result: store.inspectGlobalAgentDialogue(turn.dialogueId, (id) => dialogues.liveText(id)) };
    }
    case 'inspectGlobalAttention':
      return {
        id: request.id, ok: true, op: request.op,
        result: await readGlobalAttention(store, analysisProgress, analysisExecution.busy, () => connectivity.waitingFor(), analysisExecution.sendingRoutes),
      };
    case 'inspectTaskOverview':
      return { id: request.id, ok: true, op: request.op, result: store.inspectTaskOverview(analysisProgress, analysisExecution.capacity,
        (id) => analysisExecution.queuePosition(id), analysisExecution.queueFrozen, (id) => dialogues.liveText(id), await connectivity.waitingFor()) };
    case 'reorderQueuedRun':
      analysisExecution.reorderQueuedRun(request.input.runRecordId, request.input.position);
      return { id: request.id, ok: true, op: request.op, result: store.inspectTaskOverview(analysisProgress, analysisExecution.capacity,
        (id) => analysisExecution.queuePosition(id), analysisExecution.queueFrozen) };
    case 'controlAllTasks': {
      await controlOverviewTasks(request.input.action, {
        freeze: (value) => analysisExecution.freezeQueue(value),
        items: () => store.inspectTaskOverview(analysisProgress, analysisExecution.capacity, (id) => analysisExecution.queuePosition(id), true)
          .groups.find((group) => group.key === (request.input.action === 'pause' ? 'running' : 'paused'))!.items,
        control: async (item) => {
          if (item.target.kind === 'dialogue') {
            const dialogue = store.inspectDialogue(item.target.bookId, item.target.dialogueId, 0, (id) => dialogues.liveText(id));
            const latest = dialogue.attempts.at(-1);
            if (latest) await dispatch(store, harness, jobs, analysisExecution, reviewRuns, dialogues, fastRole, agentWorkspace,
              { id: request.id, op: request.input.action === 'pause' ? 'stopDialogueAnswer' : 'continueDialogueAnswer',
                input: { bookId: item.target.bookId, dialogueId: item.target.dialogueId, attemptId: latest.attemptId } }, importControl, launchPolicy, connectivity, background);
            return;
          }
          if (item.plan === null || item.plan.kind === 'fixed-task' || item.plan.ref === null || item.bookId === null) return;
          const input = item.plan.kind === 'baseline-analysis'
            ? { id: request.id, op: request.input.action === 'pause' ? 'pauseBaselineAnalysisRun' as const : 'resumeBaselineAnalysisRun' as const,
              input: { bookId: item.bookId, taskIntentId: item.plan.ref } }
            : { id: request.id, op: 'controlTaskRun' as const, input: { bookId: item.bookId, kind: item.plan.kind, ref: item.plan.ref, action: request.input.action } };
          await dispatch(store, harness, jobs, analysisExecution, reviewRuns, dialogues, fastRole, agentWorkspace,
            input, importControl, launchPolicy, connectivity, background);
        },
      }).catch((error: unknown) => { throw new StoreErrorClass('TASK_BULK_CONTROL_PARTIAL', error instanceof Error ? error.message : '部分任务未能处理，请查看任务列表。'); });
      return { id: request.id, ok: true, op: request.op, result: store.inspectTaskOverview(analysisProgress, analysisExecution.capacity, (id) => analysisExecution.queuePosition(id), analysisExecution.queueFrozen) };
    }
    case 'startQuickTasks': {
      if (request.input.tasks.length !== 1) throw new StoreErrorClass('QUICK_TASK_INVALID', '每次准备一项任务。');
      const result = prepareQuickTask(request.input.tasks[0]!, { store, jobs, policy: launchPolicy });
      return { id: request.id, ok: true, op: request.op, result };
    }
    // 就这段提问… (Issue #52, plan slice S17a; UI ADR 0014): no plan and no 开始任务 (the Owner, 2026-10-07) — asking records the
    // dialogue Task and starts its answer at once, and the answer streams into the owner's memory whether anyone watches or
    // not; a read joins the records to the Harness Session Ledger, and to what the answer in flight has streamed so far.
    case 'askAboutSelection': {
      dialogueReady(dialogues, store.dialogueSourceDigest(request.input.bookId, request.input.selection));
      const turn = store.askAboutSelection(request.input.bookId, { selection: request.input.selection, question: request.input.question });
      dialogueBegin(dialogues, turn);
      return { id: request.id, ok: true, op: request.op, result: store.inspectDialogue(request.input.bookId, turn.dialogueId, 0, (attemptId) => dialogues.liveText(attemptId)) };
    }
    case 'inspectDialogue':
      return {
        id: request.id, ok: true, op: request.op,
        result: store.inspectDialogue(request.input.bookId, request.input.dialogueId, request.input.afterFragment, (attemptId) => dialogues.liveText(attemptId)),
      };
    case 'stopDialogueAnswer': {
      const attemptId = store.answeringDialogueAttempt(request.input.bookId, request.input);
      await dialogues.stop(attemptId, request.input.cancel === true);
      return { id: request.id, ok: true, op: request.op, result: store.inspectDialogue(request.input.bookId, request.input.dialogueId, 0, (id) => dialogues.liveText(id)) };
    }
    case 'continueDialogueAnswer':
    case 'regenerateDialogueAnswer': {
      dialogueReady(dialogues, store.dialogueSourceDigest(request.input.bookId, request.input));
      const turn = store.nextDialogueAttempt(request.input.bookId, request.input, request.op === 'continueDialogueAnswer' ? 'continue' : 'regenerate');
      dialogueBegin(dialogues, turn);
      return { id: request.id, ok: true, op: request.op, result: store.inspectDialogue(request.input.bookId, request.input.dialogueId, 0, (id) => dialogues.liveText(id)) };
    }
    case 'convertDialogueToChangeSuggestion':
      return { id: request.id, ok: true, op: request.op, result: store.convertDialogueToChangeSuggestion(request.input.bookId, request.input) };
    // Task Intent Drafts (Issue #423, wave 10 slice 7a; #52 S17b): reads and appends of the editor's own drafts — no model call,
    // no transmission and no Run Record — and 准备计划, which starts the existing preparation of the kind the draft resolves to.
    case 'inspectTaskIntentDrafts':
      return { id: request.id, ok: true, op: request.op, result: store.inspectTaskIntentDrafts(request.input) };
    case 'saveTaskIntentDraft':
      return { id: request.id, ok: true, op: request.op, result: store.saveTaskIntentDraft(request.input) };
    case 'promoteTaskIntentDraft':
      return { id: request.id, ok: true, op: request.op, result: jobs.startTaskIntentDraftPromotion(request.input, launchPolicy) };
    case 'promoteAnswerToTaskIntentDraft':
      return { id: request.id, ok: true, op: request.op, result: store.promoteAnswerToTaskIntentDraft(request.input) };
    // Agent 工作区 (Issue #90, wave 13 slice 13a): a read; one proposal round as a dialogue turn under the workspace fragment;
    // 提交为修改建议 through the produced-mark path; 放弃, which records nothing. Nothing here applies anything.
    case 'inspectAgentWorkspace':
      return { id: request.id, ok: true, op: request.op, result: await agentWorkspaceCall(() => agentWorkspace.inspect(request.input.bookId)) };
    case 'proposeAgentWorkspaceChangeSet':
      return {
        id: request.id, ok: true, op: request.op,
        result: await agentWorkspaceCall(() => agentWorkspace.propose(request.input.bookId, { selection: request.input.selection, instruction: request.input.instruction })),
      };
    case 'promoteAgentWorkspaceProposals':
      return {
        id: request.id, ok: true, op: request.op,
        result: await agentWorkspaceCall(() => agentWorkspace.promote(request.input.bookId, { proposalSetId: request.input.proposalSetId })),
      };
    case 'discardAgentWorkspaceProposals':
      return {
        id: request.id, ok: true, op: request.op,
        result: await agentWorkspaceCall(() => agentWorkspace.discard(request.input.bookId, { proposalSetId: request.input.proposalSetId })),
      };
    // 润色这段 and 基于当前稿件重新生成建议 on the Fast Interaction Role (Issue #842): whether this launch can ask them, the polish
    // request — checked at once, answered beside this loop — and either request read again until it settles.
    case 'inspectFastInteractionRoutes':
      return { id: request.id, ok: true, op: request.op, result: fastRoleCall(() => fastInteractionRoutesOf(fastRole.owner, request.input.bookId)) };
    case 'polishSelection':
      return { id: request.id, ok: true, op: request.op, result: fastRoleCall(() => fastRole.requests.polish(request.input.bookId, { selection: request.input.selection })) };
    case 'inspectFastInteractionRequest':
      return { id: request.id, ok: true, op: request.op, result: fastRoleCall(() => fastRole.requests.inspect(request.input.bookId, request.input.requestId)) };
    // 🔒 锁定 and 就选中部分让 AI 修改 (Issue #1412): the locks of a manuscript branch, and a scoped edit checked and frozen at
    // once, answered beside this loop and applied only inside its frozen scope; read again until it settles.
    case 'inspectAiEditLocks':
      return { id: request.id, ok: true, op: request.op, result: store.inspectAiEditLocks(request.input) };
    case 'setAiEditLocks':
      return { id: request.id, ok: true, op: request.op, result: store.setAiEditLocks(request.input) };
    case 'startScopedAiEdit': {
      const { bookId, ...input } = request.input;
      return { id: request.id, ok: true, op: request.op, result: fastRoleCall(() => fastRole.requests.scopedEdit(bookId, input)) };
    }
    case 'inspectScopedAiEdit':
      return { id: request.id, ok: true, op: request.op, result: fastRoleCall(() => fastRole.requests.inspectScopedEdit(request.input.bookId, request.input.requestId)) };
    // ① 任务面 (Issue #423, plan slice S77a): the Book's Tasks, read as 待我处理 reads them.
    case 'inspectBookTasks':
      return {
        id: request.id, ok: true, op: request.op,
        result: await readBookTasks(store, request.input.bookId, analysisProgress, () => connectivity.waitingFor(), (attemptId) => dialogues.liveText(attemptId)),
      };
    // ④ 导出 (Issue #413, plan slice S64): local only, and only under this launch's verified External Export Policy.
    case 'reviewManuscriptExport':
      return {
        id: request.id, ok: true, op: request.op,
        result: await store.reviewManuscriptExport(request.input, launchPolicy.externalExport.currentExportEffectAvailable),
      };
    case 'prepareManuscriptExport':
      return {
        id: request.id, ok: true, op: request.op,
        result: await store.prepareManuscriptExport(request.input, launchPolicy.externalExport.currentExportEffectAvailable),
      };
    case 'approveManuscriptExport':
      return {
        id: request.id, ok: true, op: request.op,
        result: await store.approveManuscriptExport(request.input, launchPolicy.externalExport.currentExportEffectAvailable),
      };
    case 'inspectManuscriptExportReceipt':
      return { id: request.id, ok: true, op: request.op, result: store.inspectManuscriptExportReceipt(request.input) };
    case 'stageManuscriptExport':
      return {
        id: request.id, ok: true, op: request.op,
        result: await store.stageManuscriptExport(request.input, launchPolicy.externalExport.currentExportEffectAvailable),
      };
    case 'undoManuscript':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.undoManuscript(
          request.input.manuscriptId,
          request.input.branchId,
          request.input.expectedWorkingDigest,
          request.input.expectedStepId,
        ),
      };
    case 'inspectEditorHistory':
      return { id: request.id, ok: true, op: request.op, result: store.inspectEditorHistory(request.input.manuscriptId, request.input.branchId) };
    case 'redoManuscript':
      return {
        id: request.id,
        ok: true,
        op: request.op,
        result: store.redoManuscript(
          request.input.manuscriptId,
          request.input.branchId,
          request.input.expectedWorkingDigest,
        ),
      };
    case 'shutdown':
      return { id: request.id, ok: true, op: request.op, result: { state: 'stopping' } };
  }
}

/** The clean lifetime marker precedes potentially slow owner/checkpoint cleanup. */
async function prepareCleanShutdown(store: EditorialStore, stopOwners: () => Promise<void>): Promise<void> {
  store.markCleanShutdown(false);
  await stopOwners();
  await store.stopCheckpointWorker(true);
}

/** The Book-less dialogue's route (Issue #1083), refused before anything is recorded unless the selected policy admits one. */
function globalDialogueCall<T>(operation: () => T): T {
  try { return operation(); }
  catch (error) {
    if (error instanceof DialogueError) throw new StoreErrorClass(error.code, error.message);
    throw error;
  }
}

function globalDialogueAdmitted(dialogues: DialogueExecutionOwner, policy: LaunchPolicyProjection, scoped = false): boolean {
  try { if (scoped) dialogues.requireGlobalScopedReady(policy); else dialogues.requireGlobalReady(policy); return true; } catch (error) {
    if (error instanceof DialogueError) return false;
    throw error;
  }
}

/** A dialogue refusal from the execution owner, said as the store says its own; the Book's source decides a live route. */

function dialogueReady(dialogues: DialogueExecutionOwner, sourceDigest: string | null): void {
  try {
    dialogues.requireReady(sourceDigest);
  } catch (error) {
    if (error instanceof DialogueError) throw new StoreErrorClass(error.code, error.message);
    throw error;
  }
}

/** An Agent 工作区 refusal (Issue #90, slice 13a) — its own or the dialogue's — said as the store says its own. */
async function agentWorkspaceCall<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof Error && (error.name === 'AgentWorkspaceError' || error instanceof DialogueError) && 'code' in error && typeof error.code === 'string') {
      throw new StoreErrorClass(error.code, error.message);
    }
    throw error;
  }
}

/** A fast-role refusal (Issue #842), said as the store says its own. */
function fastRoleCall<T>(operation: () => T): T {
  try {
    return operation();
  } catch (error) {
    if (error instanceof FastRoleError) throw new StoreErrorClass(error.code, error.message);
    throw error;
  }
}

function dialogueBegin(dialogues: DialogueExecutionOwner, turn: Parameters<DialogueExecutionOwner['begin']>[0]): void {
  try {
    dialogues.begin(turn);
  } catch (error) {
    if (error instanceof DialogueError) throw new StoreErrorClass(error.code, error.message);
    throw error;
  }
}

function parseArguments(argv: string[]): {
  dataRoot: string;
  parentPid: number;
  launchForm: TrustedLaunchForm;
  importControl: J01ImportControl | undefined;
  foregroundExecutionControl: J03ForegroundExecutionControl | undefined;
  recoveryControl: J08RecoveryControl | undefined;
  modelAdapterControl: J04ModelAdapterControl | undefined;
  connectivityPath: string | undefined;
  unitHoldPath: string | undefined;
  answerHoldPath: string | undefined;
  backgroundQuietMs: number | undefined;
  /** J-11 only (Issue #429, EVAL-011a): the calibration gate in Books, 2–10. */
  calibrationMinBooks: number | undefined;
  /** J-02 only (Issue #951, T0-1): whether `setEditJournalFault` may arm the write-failure injection. */
  journalFaultArmed: boolean;
} {
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (
      !key ||
      !value ||
      values.has(key) ||
      (key !== '--data-root' && key !== '--parent-pid' && key !== '--j01-import-control' &&
        key !== '--j03-foreground-execution-control' && key !== '--j08-recovery-control' && key !== EDIT_JOURNAL_FAULT_CONTROL_ARGUMENT &&
        key !== '--j04-model-adapter' && key !== '--j04-connectivity-path' && key !== '--j10-unit-hold-path' && key !== '--j16-answer-hold-path' &&
        key !== BACKGROUND_QUIET_ARGUMENT && key !== CALIBRATION_MIN_BOOKS_ARGUMENT && key !== TRUSTED_SCOPE_ARGUMENT && key !== RUN_BUDGET_CEILING_ARGUMENT &&
        key !== PROVIDER_CACHE_ROOT_ARGUMENT && key !== VALIDATION_CASE_ARGUMENT && key !== VALIDATION_DELTA_ARGUMENT)
    ) {
      throw new ProtocolError();
    }
    values.set(key, value);
  }
  // The trusted launch form (ADR 0065): re-parsed here exactly as main parsed it; never read from the environment.
  const launchForm = parseTrustedLaunchForm({
    trustedOperationalScope: values.get(TRUSTED_SCOPE_ARGUMENT),
    runBudgetCeiling: values.get(RUN_BUDGET_CEILING_ARGUMENT),
    providerCacheRoot: values.get(PROVIDER_CACHE_ROOT_ARGUMENT),
    validationCase: values.get(VALIDATION_CASE_ARGUMENT),
    validationDelta: values.get(VALIDATION_DELTA_ARGUMENT),
  });
  if (launchForm === null || (launchForm.providerCacheRoot !== null && !isAbsolute(launchForm.providerCacheRoot))) throw new ProtocolError();
  const dataRoot = values.get('--data-root');
  const parentPidValue = values.get('--parent-pid');
  const parentPid = Number(parentPidValue);
  const importControlValue = values.get('--j01-import-control');
  const importControl =
    importControlValue === 'before-commit' ||
    importControlValue === 'after-commit-before-response' ||
    importControlValue === 'uncertain-reconciliation' ||
    importControlValue === 'legacy-result-json-without-receipt' ||
    importControlValue === 'legacy-reviewed-v2' ||
    importControlValue === 'tamper-reimport-proof-before-validation' ||
    importControlValue === 'abandon-object-delete-failure' ||
    importControlValue === 'after-abandon-object-delete-before-finalize'
      ? importControlValue
      : undefined;
  const foregroundExecutionControlValue = values.get('--j03-foreground-execution-control');
  const foregroundExecutionControl =
    foregroundExecutionControlValue === 'interrupt-before-foreground-boundary-response'
      ? foregroundExecutionControlValue
      : undefined;
  const recoveryControlValue = values.get('--j08-recovery-control');
  const recoveryControl = recoveryControlValue === 'interrupt-after-journal-ack'
    ? recoveryControlValue
    : undefined;
  // J-02's Edit Journal write-failure injection (Issue #951, T0-1): decided by the same rule main decides it by.
  const journalFaultArmed = editJournalFaultControlAdmitted(values.get(EDIT_JOURNAL_FAULT_CONTROL_ARGUMENT), process.env.AI7_E2E_JOURNEY,
    launchForm.trustedOperationalScope);
  const modelAdapterControlValue = values.get('--j04-model-adapter');
  const modelAdapterControl = modelAdapterControlValue !== undefined && J04_MODEL_ADAPTER_CONTROL_PATTERN.test(modelAdapterControlValue)
    ? modelAdapterControlValue
    : undefined;
  // J-04's connectivity control (Issue #502): a file the Journey writes, read at each reading. It rides beside the
  // model adapter — it simulates only whether that route's network is there — so it is exclusive of nothing.
  const connectivityPath = values.get('--j04-connectivity-path');
  // J-10's unit hold (Issue #422): a file the Journey writes, read before a unit settles; beside the adapter too. J-16
  // holds a Run in its 任务 panel with it (Issue #423), and J-09 several Books' Runs at once (Issue #49).
  const unitHoldPath = values.get('--j10-unit-hold-path');
  // J-16's answer hold (Issue #52, S17a): a file the Journey writes, read before each text delta of a dialogue answer.
  const answerHoldPath = values.get('--j16-answer-hold-path');
  // J-09's 后台分析登记 pace (Issue #95, S39): a shorter quiet period, beside the adapter, so the Journey waits on progress.
  const backgroundQuietValue = values.get(BACKGROUND_QUIET_ARGUMENT);
  const backgroundQuietMs = backgroundQuietValue === undefined ? null : parseBackgroundQuietMs(backgroundQuietValue);
  // J-11's calibration gate (Issue #429, EVAL-011a): J-11's own, development-ci only, beside the adapter, 2–10 Books — decided
  // by the same rule main decides it by.
  const calibrationMinBooksValue = values.get(CALIBRATION_MIN_BOOKS_ARGUMENT);
  const calibrationMinBooks = calibrationMinBooksForLaunch(calibrationMinBooksValue, process.env.AI7_E2E_JOURNEY);
  if (
    !dataRoot ||
    !isAbsolute(dataRoot) ||
    !Number.isSafeInteger(parentPid) ||
    parentPid <= 0 ||
    process.ppid !== parentPid ||
    (importControlValue !== undefined &&
      (importControl === undefined || process.env.AI7_E2E_JOURNEY !== 'J-01')) ||
    (foregroundExecutionControlValue !== undefined &&
      (foregroundExecutionControl === undefined || process.env.AI7_E2E_JOURNEY !== 'J-03')) ||
    (recoveryControlValue !== undefined &&
      (recoveryControl === undefined || process.env.AI7_E2E_JOURNEY !== 'J-08')) ||
    journalFaultArmed === null ||
    // The model adapter binds a Journey whose Runs execute: J-04's analysis, J-09's 运行中 and 最近完成, J-10's
    // cancelled Run (Issue #422), J-16's 任务 panel (Issue #423), J-11's 分析反馈 (Issue #94) and J-13's 书系一致性 (Issue #64)
    // and the Review Runs a Captured Procedure is captured from and run as (Issue #65), and J-07's 写作任务 (Issue #432).
    (modelAdapterControlValue !== undefined &&
      (modelAdapterControl === undefined ||
        (process.env.AI7_E2E_JOURNEY !== 'J-04' && process.env.AI7_E2E_JOURNEY !== 'J-09' && process.env.AI7_E2E_JOURNEY !== 'J-10' &&
          process.env.AI7_E2E_JOURNEY !== 'J-16' && process.env.AI7_E2E_JOURNEY !== 'J-11' && process.env.AI7_E2E_JOURNEY !== 'J-13' &&
          process.env.AI7_E2E_JOURNEY !== 'J-07'))) ||
    (connectivityPath !== undefined && (process.env.AI7_E2E_JOURNEY !== 'J-04' || !isAbsolute(connectivityPath))) ||
    // J-11 keeps a Run under way while ②A's follower is held (#641); J-13 holds a 书系一致性 Run while a Series Retrieval
    // Exclusion is recorded (Issue #64, S29b). J-04 holds its genuine retained-/1 Run before pausing (#1161).
    (unitHoldPath !== undefined && ((process.env.AI7_E2E_JOURNEY !== 'J-04' && process.env.AI7_E2E_JOURNEY !== 'J-09' && process.env.AI7_E2E_JOURNEY !== 'J-10' &&
      process.env.AI7_E2E_JOURNEY !== 'J-11' && process.env.AI7_E2E_JOURNEY !== 'J-13' && process.env.AI7_E2E_JOURNEY !== 'J-16') ||
      !isAbsolute(unitHoldPath))) ||
    (answerHoldPath !== undefined && (process.env.AI7_E2E_JOURNEY !== 'J-16' || !isAbsolute(answerHoldPath))) ||
    (backgroundQuietValue !== undefined && (process.env.AI7_E2E_JOURNEY !== 'J-09' || backgroundQuietMs === null || modelAdapterControl === undefined)) ||
    (calibrationMinBooksValue !== undefined && (calibrationMinBooks === null || calibrationMinBooks === undefined || modelAdapterControl === undefined)) ||
    [importControl, foregroundExecutionControl, recoveryControl, modelAdapterControl].filter(Boolean).length > 1 ||
    // developer-live is a human-attended developer-host launch: never a Journey launch, never with a Journey control.
    (launchForm.trustedOperationalScope !== 'development-ci' &&
      (process.env.AI7_E2E_JOURNEY !== undefined || importControlValue !== undefined || foregroundExecutionControlValue !== undefined ||
        recoveryControlValue !== undefined || modelAdapterControlValue !== undefined || connectivityPath !== undefined ||
        unitHoldPath !== undefined || answerHoldPath !== undefined || backgroundQuietValue !== undefined || calibrationMinBooksValue !== undefined))
  ) {
    throw new ProtocolError();
  }
  return {
    dataRoot, parentPid, launchForm, importControl, foregroundExecutionControl, recoveryControl, modelAdapterControl, connectivityPath, unitHoldPath,
    answerHoldPath, backgroundQuietMs: backgroundQuietMs ?? undefined, calibrationMinBooks: calibrationMinBooks ?? undefined, journalFaultArmed,
  };
}

/**
 * The binding the editor configured (Issue #811): the route they chose, unless its credential was removed; else the default
 * Go route once its credential is ready; else none, and every model-calling action says 模型服务需设置.
 */
function configuredRoleBindingOf(store: EditorialStore): ConfiguredProviderBinding | null {
  return store.getConfiguredModelRoleBinding('main-editorial');
}

/** The launch binding a configured route gives the ledgers: its exact facts, and a Run ceiling left to the editor (S16a). */
function productionLaunchBindingOf(configured: ConfiguredProviderBinding | null, flash = false): OrdinaryProductionLaunchBinding | null {
  const allowed = flash ? allowedProductionBindingOf(configured, 'fast-interaction') : allowedProductionBindingOf(configured);
  return allowed === null || configured === null ? null : {
    scope: 'ordinary-production',
    route: allowed.route,
    model: allowed.model,
    endpoint: allowed.endpoint,
    credentialSlot: allowed.credentialSlot,
    credentialReference: configured.credentialReference,
    ...(configured.reasoningEffort === undefined ? {} : { reasoningEffort: configured.reasoningEffort }),
    runBudgetCeiling: 'unset',
  };
}

function parentIsAlive(parentPid: number): boolean {
  if (process.ppid !== parentPid) return false;
  try {
    process.kill(parentPid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

let StoreErrorClass: typeof import('./store.js').StoreError;
/** The Edit Journal write-failure injection (Issue #951, T0-1); unarmed unless J-02's armed launch made it. */
let editJournalFault: import('./bounded-manuscript.js').EditJournalFaultInjection | undefined;

/** A refusal of the injection, said as the store says its own refusals. */
function journalFaultCall<T>(call: () => T): T {
  try {
    return call();
  } catch (error) {
    if (error instanceof Error && error.name === 'BoundedStoreError' && 'code' in error && typeof error.code === 'string') {
      throw new StoreErrorClass(error.code, error.message);
    }
    throw error;
  }
}
/** The fast-role routes' reading (Issue #842), loaded with the owners after network denial is installed. */
let fastInteractionRoutesOf: typeof import('./fast-role/fast-role-suggestions.js').fastInteractionRoutes;

/** How often Reconnect Preflight looks again while the service runs (Issue #502): a local read, then nothing, when no Run waits. */
const RECONNECT_PREFLIGHT_INTERVAL_MS = 15_000;

/**
 * The startup step the service is entering, said on its stderr (Issue #675) as `AI7_SERVICE_STOPPED/…` already is: fixed
 * words only. Main reads them while it waits for this service to be ready and relays them only under an E2E Journey, so a
 * launch that waits past its budget can say where the service's own startup stood; otherwise main discards the stream.
 */
function reachServiceStartup(step: 'process' | 'store' | 'owners' | 'serving'): void {
  process.stderr.write(`AI7_SERVICE_STARTUP/${step}\n`);
}

async function run(): Promise<void> {
  if (process.argv[2] === '--storage-maintenance') {
    installNodeNetworkDenial();
    const { runStorageMaintenance } = await import('./storage-maintenance.js');
    await runStorageMaintenance(process.argv.slice(3), fileURLToPath(new URL('../', import.meta.url)));
    return;
  }
  // The native `fetch` is captured before the denial replaces the global; only the developer-live
  // `opencode-go` transport ever receives it, and only through the adapter's transmit step.
  const nativeFetch: typeof fetch = globalThis.fetch;
  const { dataRoot, parentPid, launchForm, importControl, foregroundExecutionControl, recoveryControl, modelAdapterControl, connectivityPath, unitHoldPath, answerHoldPath,
    backgroundQuietMs, calibrationMinBooks, journalFaultArmed } = parseArguments(process.argv.slice(2));
  const liveLaunch = launchForm.trustedOperationalScope === 'developer-live'
    ? resolveDeveloperLiveLaunch(launchForm, fileURLToPath(new URL('../../', import.meta.url))) : null;
  if (liveLaunch?.recordingProvider !== undefined) {
    armHostAllowanceSet(recordingHostAllowances(liveLaunch.recordingProvider));
  } else if (liveLaunch !== null) {
    const endpoint = new URL(DEVELOPER_LIVE_POLICY_BINDING.endpoint);
    armSingleHostAllowance({ host: endpoint.hostname, port: endpoint.port === '' ? 443 : Number(endpoint.port) });
  } else if (launchForm.trustedOperationalScope === 'ordinary-production') {
    // Ordinary production (Issue #811): the admitted bindings' endpoint hosts, so the editor may choose the route for their
    // next Task without restarting AI7. Which one a Run reaches is its frozen plan's, checked again by the Egress Gate.
    armHostAllowanceSet(ordinaryProductionHostAllowances());
  }
  if (launchForm.trustedOperationalScope === 'developer-live' || launchForm.trustedOperationalScope === 'ordinary-production') armPerTicketHostAdmission();
  installNodeNetworkDenial();
  reachServiceStartup('process');
  const [
    { EditorialStore, StoreError, StoreFatalError },
    { mountDormantHarness },
    { CooperativeJobOwner },
    { resolveSourceCheckoutLaunchPolicySync },
    { BaselineAnalysisExecutionOwner, ModelRequestGovernor },
    { loadLaunchFixture },
    { createKeyringSecretResolver },
    { ReviewRunDriver },
    { DialogueExecutionOwner, dialogueLiveRoute, productionDialogueRoute },
    { FastRoleExecutionOwner, fastRoleLiveRoutes, productionFastRoleRoutes, recordModelConnectionTest, testModelServiceConnection },
    { FastRoleRequests: FastRoleRequestsClass, fastInteractionRoutes },
    { BackgroundAnalysisDispatcher: BackgroundAnalysisDispatcherClass },
    { baselinePromptContractForLaunch },
    { materialTranslator, evidenceTranslator, MATERIAL_TRANSLATION_KIND },
    { AgentWorkspace: AgentWorkspaceClass },
    { ServiceRequestLoop },
    { modelComparisonSender },
  ] =
    await Promise.all([
      import('./store.js'),
      import('./runtime.js'),
      import('./cooperative-jobs.js'),
      import('./launch-policy.js'),
      import('./analysis/execution.js'),
      import('./provider/model-fixture.js'),
      import('./provider/keyring-secret-resolver.js'),
      import('./review/review-run-driver.js'),
      import('./dialogue/dialogue-execution.js'),
      import('./fast-role/fast-role-execution.js'),
      import('./fast-role/fast-role-suggestions.js'),
      import('./background-analysis.js'),
      import('./analysis/kind-definition.js'),
      import('./fast-role/material-translation-contract.js'),
      import('./agent-workspace/workspace.js'),
      import('./service-request-loop.js'),
      import('./review/model-comparison-execution.js'),
    ]);
  StoreErrorClass = StoreError;
  // The Edit Journal write-failure injection (Issue #951, T0-1): armed only by J-02's armed launch, refused everywhere else.
  const { EditJournalFaultInjection } = await import('./bounded-manuscript.js');
  editJournalFault = new EditJournalFaultInjection(journalFaultArmed);
  fastInteractionRoutesOf = fastInteractionRoutes;
  const requestGovernor = new ModelRequestGovernor();
  let stopping = false;
  let requestLoop: InstanceType<typeof ServiceRequestLoop> | undefined;
  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    requestLoop?.close();
    process.stdin.destroy();
  };
  const parentLease = setInterval(() => {
    if (!parentIsAlive(parentPid)) stop();
  }, 1_000);
  parentLease.unref();
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);

  let store: EditorialStore | undefined;
  let harness: DormantHarnessRuntime | undefined;
  let jobs: CooperativeJobOwner | undefined;
  let analysisExecution: BaselineAnalysisExecutionOwner | undefined;
  let reviewRuns: ReviewRunDriver | undefined;
  let dialogues: DialogueExecutionOwner | undefined;
  let fastRole: FastRoleContext | undefined;
  let agentWorkspace: AgentWorkspace | undefined;
  let preflightTimer: NodeJS.Timeout | undefined;
  let backupTimer: NodeJS.Timeout | undefined;
  let background: BackgroundAnalysisDispatcher | undefined;
  let transportFailure: 'proxy-unreachable' | 'model-service-unreachable' | null = null;
  let ownersStopped: Promise<void> | undefined;
  const stopOwners = (): Promise<void> => {
    ownersStopped ??= (async () => {
      if (preflightTimer !== undefined) clearInterval(preflightTimer);
      if (backupTimer !== undefined) clearInterval(backupTimer);
      store?.skillLibrary.stop();
      const backupsStopped = store?.stopScheduledBackups();
      // A database export under way stops as 取消导出 stops it, and leaves no package it was writing (Issue #434 review).
      const exportsStopped = store?.stopDatabaseExports();
      // The dispatcher starts nothing more: a preparation it has under way stops at its next step.
      await background?.dispose();
      await jobs?.dispose();
      // A dialogue answering is interrupted and settles 回答中断 while the store is still open (Issue #52, S17a).
      await dialogues?.dispose();
      // A 润色这段 or 重新生成建议 request in flight is interrupted and settles before the store closes (Issue #842).
      fastRole?.owner.dispose();
      await fastRole?.requests.settled();
      // The Review Run loop stops first and starts no further category; the owner then interrupts the
      // Run in flight, and the loop records what that Run came to before the store closes.
      const reviewRunsStopped = reviewRuns?.dispose();
      await analysisExecution?.dispose();
      await reviewRunsStopped;
      await harness?.dispose();
      requestGovernor.close();
      await requestGovernor.whenIdle();
      await backupsStopped;
      await exportsStopped;
    })();
    return ownersStopped;
  };

  try {
    const codeRoot = fileURLToPath(new URL('../', import.meta.url));
    const buildIdentity = await readBuiltIdentity(codeRoot);
    if (buildIdentity.dataVersion !== DATA_VERSION) throw new Error('AI7_BUILD_IDENTITY_MISMATCH');
    // Under ordinary-production the policy is resolved again with the editor's configured binding once the store is open, and
    // again after every model-service settings change (Issue #811); under every other scope it is the launch's, once.
    let launchPolicy = resolveSourceCheckoutLaunchPolicySync(codeRoot, launchForm.trustedOperationalScope, null, null, undefined, liveLaunch ?? undefined);
    // The developer-live runtime exists only when the requested scope actually verified; a denied policy
    // keeps the product provider-free exactly like development-ci, and the ceiling is never `unset` under
    // v5. The captured `fetch` travels with the launch facts and reaches no other owner. Either live scope reaches it through
    // the device's 网络代理 setting (Issue #854), read again for every request.
    const modelServiceFetch = proxyAwareFetch(nativeFetch, () => store!.getModelServiceProxy(), undefined, (failure) => { transportFailure = failure; });
    const developerLive: DeveloperLiveRuntime | null = launchPolicy.operationalScope === 'developer-live' && liveLaunch !== null
      ? { launch: liveLaunch, nativeFetch: modelServiceFetch }
      : null;
    // Ordinary production (Issue #811): the captured transport and nothing of development — no Provider Result Cache, no
    // Provider Test Ledger and no validation intent is ever constructed under this scope.
    const production: OrdinaryProductionRuntime | null = launchPolicy.operationalScope === 'ordinary-production'
      ? { scope: 'ordinary-production', nativeFetch: modelServiceFetch }
      : null;
    // Resolve the source checkout's replay before opening the store. Only the dedicated J-13 preset adds an offline reader.
    const skills = skillJourney(modelAdapterControl, process.env.AI7_E2E_JOURNEY, launchForm.trustedOperationalScope);
    const fixture = skills.adapter === undefined
      ? null
      // 结果待确认's stimulus (Issue #51, S16c): a fixture that ends a turn ambiguously binds only J-10's launch, and every
      // other launch naming one is refused here, before the store opens.
      : skills.replay(await loadLaunchFixture(resolve(codeRoot, '..', 'tests', 'fixtures', 'model'), skills.adapter, process.env.AI7_E2E_JOURNEY));
    // The baseline prompt contract this launch asks under (Issue #826): the current one, unless J-04 binds the recorded /1
    // Run's fixture, whose replay asks /1's questions; a fixture carrying /1 captures any other way is refused here.
    const baselinePromptContract = baselinePromptContractForLaunch({
      operationalScope: launchForm.trustedOperationalScope, journey: process.env.AI7_E2E_JOURNEY, fixture,
    });
    // Build provenance is not written into compatibility records or backup formats.
    const softwareVersion = buildIdentity.softwareVersion;
    reachServiceStartup('store');
    store = await EditorialStore.open(dataRoot, codeRoot, {
      softwareVersion,
      induceUnprovableReconciliation: importControl === 'uncertain-reconciliation',
      persistLegacyReviewedDraft: importControl === 'legacy-reviewed-v2',
      induceReimportProofTamper: importControl === 'tamper-reimport-proof-before-validation',
      induceAbandonObjectRemovalFailure: importControl === 'abandon-object-delete-failure',
      interruptAfterAbandonObjectRemoval: importControl === 'after-abandon-object-delete-before-finalize',
      baselineAnalysisRoute: fixture === null
        ? null
        : { fixtureIdentity: fixture.identity, fixtureSha256: fixture.sha256, fixtureLineage: fixture.lineage, reviewContractVersion: reviewFixtureContractVersion(fixture) },
      baselinePromptContract,
      // J-11's calibration gate (Issue #429, EVAL-011a): the product's ten Books in every other launch.
      ...(calibrationMinBooks === undefined ? {} : { calibrationMinAdjustments: calibrationMinBooks }),
    });
    await store.getModelServiceProxy();
    reachServiceStartup('owners');
    // Under ordinary-production the binding is the editor's configured route (Issue #811), read now and after every settings
    // change; a plan freezes whichever binding is configured when it is frozen, so a route switch reaches new Tasks only.
    const productionState: { live: OrdinaryProductionLaunchBinding | null; fast: ConfiguredProviderBinding | null } = { live: null, fast: null };
    const openedStore = store;
    void openedStore.startCheckpointWorker();
    const modelServiceChanged = async (): Promise<LaunchPolicyProjection> => {
      if (production === null) return launchPolicy;
      const configured = configuredRoleBindingOf(openedStore);
      productionState.fast = openedStore.getConfiguredModelRoleBinding('foreground-flash');
      launchPolicy = resolveSourceCheckoutLaunchPolicySync(codeRoot, 'ordinary-production', configured, productionState.fast,
        { pro: openedStore.getConfiguredModelRoleBinding('underlying-pro'), flash: openedStore.getConfiguredModelRoleBinding('underlying-flash') });
      productionState.live = launchPolicy.operationalScope === 'ordinary-production' && launchPolicy.providerProcessing.bindingState === 'configured'
        ? productionLaunchBindingOf(configured)
        : null;
      return launchPolicy;
    };
    await modelServiceChanged();
    // The ledger learns the trusted launch once, before any frame is served, so every plan it freezes
    // names the binding this launch actually bound rather than re-deriving one at dispatch.
    const launch: LaunchBinding = production !== null
      ? {
          operationalScope: 'ordinary-production',
          get policy() { return launchPolicy; },
          get live() { return productionState.live; },
          learningBinding: role => productionLaunchBindingOf(openedStore.getConfiguredModelRoleBinding(role), role === 'underlying-flash'),
        }
      : developerLive === null
      ? { operationalScope: 'development-ci', live: null, policy: launchPolicy, localFixtureRuntime: () => openedStore.localFixtureRuntime() }
      : {
          operationalScope: 'developer-live',
          policy: launchPolicy,
          live: developerLiveBindingFor(developerLive.launch),
          ...(developerLive.launch.recordingProvider === undefined ? {} : {
            liveForKind: (kind: string) => developerLiveBindingFor(developerLive.launch, kind),
            learningBinding: role => developerLiveBindingFor(developerLive.launch, role === 'underlying-pro' ? 'learning-curation' : 'learning-sample-tidying'),
          }),
        };
    store.baselineAnalysisLedger.bindLaunch(launch);
    // 事实核查 is a Review Category executed on the factual kind's own ledger (Issue #417), which the one
    // owner executes only under the launch it froze its plans for. The review-category ledgers are made
    // when first asked for and take the baseline ledger's binding then, which is this one.
    store.factualReviewLedger.bindLaunch(launch);
    // AI7 初评 (Issue #429, S81b1) is the evaluation kind's own ledger, which the one owner executes under the same launch.
    store.initialEvaluationLedger.bindLaunch(launch);
    harness = await mountDormantHarness();
    jobs = new CooperativeJobOwner(store);
    const [{ searchBackend }, { probeConfiguredSearchBackend, composeSearchCandidateProbe, SearchCandidateProbeRefusal }, { CredentialBroker }, { CONFIGURED_DEVELOPMENT_CREDENTIAL_REFERENCES }] = await Promise.all([
      import('./provider/search-backends/index.js'), import('./provider/search-service.js'), import('./provider/credential-broker.js'), import('../shared/provider-configuration.generated.js'),
    ]);
    const probeBroker = new CredentialBroker(createKeyringSecretResolver(), { developmentReferences: production === null ? 'admitted' : 'refused' });
    const probeBackend = async (input: { backendId: string; candidateId?: string }): Promise<import('../shared/protocol.js').SearchBackendProbeProjection> => {
      // The candidate connection test (Issue #1055): the selected policy's own purpose, refused by scope before anything is read.
      if (input.candidateId !== undefined) {
        return composeSearchCandidateProbe({ backendId: input.backendId, candidateId: input.candidateId, operationalScope: launchForm.trustedOperationalScope, launchPolicy,
          modelConnection: (backendId) => {
            const source = store!.getModelServiceConnections().find((entry) => entry.binding.providerId.startsWith(`${backendId.slice('search-'.length)}-`));
            return source == null ? undefined : { ...source, modelId: source.binding.modelId, credentialSlot: source.binding.credentialSlot };
          },
          connection: (backendId) => store!.getSearchBackendConnections().find((entry) => entry.backendId === backendId), broker: probeBroker, fetch: modelServiceFetch, admitHost: admitTicketHost,
        }).catch((error: unknown) => { throw error instanceof SearchCandidateProbeRefusal ? new StoreError(error.code, error.message) : error; });
      }
      const id = input.backendId;
      const adapter = searchBackend(id);
      if (!SEARCH_BACKENDS.some((entry) => entry.id === id && entry.shipped)) throw new StoreError('SEARCH_BACKEND_NOT_SHIPPED', '候选接口请使用测试连接。');
      if (launchForm.trustedOperationalScope === 'development-ci') {
        // Provider-free settings probe: the same adapter reads a synthetic public title and URL; no credential, host or native fetch.
        const hit = { title: 'World Book and Copyright Day', name: 'World Book and Copyright Day', url: 'https://www.unesco.org/en/days/world-book-and-copyright' };
        const hits = adapter.readResults(200, 'application/json', JSON.stringify({ results: [hit], web: { results: [hit] }, webPages: { value: [hit] }, content: [{ type: 'web_search_tool_result', content: [{ ...hit, type: 'web_search_result' }] }] }));
        return { backendId: id, reachable: true, latencyMs: 0, resultCount: hits?.length ?? 0, results: (hits ?? []).slice(0, 3).map((hit) => ({ title: hit.title, url: hit.url })), failure: null };
      }
      return probeConfiguredSearchBackend({ backendId: id, policy: launchPolicy,
        connection: store!.getSearchBackendConnections().find((entry) => entry.backendId === id),
        developmentReference: CONFIGURED_DEVELOPMENT_CREDENTIAL_REFERENCES[adapter.declaration.credentialSlot],
        broker: probeBroker, fetch: modelServiceFetch, admitHost: admitTicketHost,
      }).catch((error: unknown) => { throw error instanceof Error && 'code' in error && typeof error.code === 'string' ? new StoreError(error.code, error.message) : error; });
    };
    const guardedStore = store;
    const { frozenConnectionRefusal } = await import('./model-search-settings.js');
    analysisExecution = new BaselineAnalysisExecutionOwner({
      requestGovernor,
      ledger: store.baselineAnalysisLedger,
      launchPolicy,
      fixture,
      secretResolver: createKeyringSecretResolver(),
      developerLive,
      production,
      currentLaunchPolicy: () => launchPolicy,
      productionPolicyFor: (binding) => resolveSourceCheckoutLaunchPolicySync(codeRoot, 'ordinary-production', binding),
      connectionGuard: (frozen) => frozenConnectionRefusal(guardedStore.getModelServiceConnections(), frozen),
      unitHold: unitHoldPath === undefined ? null : controlledUnitHold(unitHoldPath),
      // The current-read guard over Series material (Issue #64, S29b; SER-023): asked before each reading range of every Run.
      seriesScopeGuard: (runRecordId) => guardedStore.seriesScopeGuard(runRecordId),
      // The current-read guard over 本社审阅偏好 (Issue #912; LAUD-008): a withdrawn material stops a Run that read it.
      influenceGuard: (runRecordId) => guardedStore.learningInfluenceGuard(runRecordId),
      materialGuard: (runRecordId, ledger) => guardedStore.materialGuard(runRecordId, ledger),
      retrievalIndex: (runRecordId, ledger) => guardedStore.retrievalIndexForRun(runRecordId, ledger),
      // External Evidence Retention (Issue #425, S70): each research unit's retained sources, kept as the unit settles.
      researchEvidence: (input) => { guardedStore.recordResearchEvidence(input); },
      sourceTranslator: evidenceTranslator(() => underlyingOwner),
      // The level a 事实核查 Run executes under, decided once as it starts (Issue #901; EASSURE-002, D9).
      factualRunStart: (input) => {
        guardedStore.recordFactualRunAssurance({ ...input,
          offline: (connectivityPath === undefined ? hostConnectivity() : controlledConnectivity(connectivityPath)) === 'offline' });
      },
    });
    // Startup reconciliation (Issue #422, S76b; CONT-014): a baseline Run this service's predecessor left under way has
    // nothing running it now. It settles 已暂停 or 任务已中断 · 可续行 before any request is read; one left cancelling is
    // finished by the owner, sending nothing.
    const reconciled = store.reconcileStoppedBaselineAnalysisRuns();
    store.baselineAnalysisLedger.reconcileCuration();
    try {
      store.backgroundLearning.recover();
    } catch {
      // The pass stays in flight in the queue, so no other starts; 学习设置 reports the damaged record.
    }
    for (const runRecordId of reconciled.cancelling) {
      try {
        analysisExecution.cancelRun(runRecordId, store.baselineAnalysisLedger);
      } catch {
        // The Run stays 正在取消 and is offered 取消任务 again, which settles it.
      }
    }
    // Legacy starts the governor had not admitted were blocked with why by reconciliation (ADR 0034). Committed one-step
    // launches retain the recorded start decision and restore their admission queue below (ADR 0104). A Run answered before
    // AI7 closed, and that was not yet taken on, is left 可续行 with its answer the same way (Issue #767).
    // Every ledger kind now keeps its continuation checkpoint; reconciliation leaves it for an explicit 续行.
    store.reconcileStoppedInitialEvaluationRuns();
    // A Review Run's category left authorized sent nothing and is 继续审阅's to dispatch, the editor's own choice.
    store.reconcileStoppedFactualReviewRuns();
    store.reconcileStoppedReviewCategoryRuns();
    // A damaged kind-specific record never prevents service startup; its owning surface reports the refusal.
    try {
      store.reconcileStoppedReadersReportRuns();
    } catch {
      // Reported where the 审稿意见 is read.
    }
    try {
      store.reconcileStoppedEvaluationRewriteRuns();
    } catch {
      // Reported where 评估 reads the rewrite.
    }
    try {
      store.reconcileStoppedWritingRuns();
    } catch {
      // Reported where 交付物 reads the writing Task.
    }
    try {
      store.reconcileStoppedCustomAnalysisRuns();
    } catch {
      // Reported where ②A's 自定义 tab reads the dimension.
    }
    // A Run of any other kind left cancelling is finished the same way, and its review category settles.
    void store.finishStoppedReviewCancellations(analysisExecution);
    try {
      for (const launched of store.pendingLaunchedLedgerRuns()) {
        try { driveLaunchedLedgerRun(analysisExecution, launched); }
        catch { /* Admission records its refusal; the task's ordinary controls remain available. */ }
      }
    } catch { /* An unreadable retained contract must not prevent the service and its task controls from opening. */ }
    // A Review Run's categories take a place of the one owner's governor one after another.
    reviewRuns = new ReviewRunDriver(store.reviewRunDriveSteps, analysisExecution);
    // Interactive Editorial Dialogue (Issue #52, S17a): its answers persist their Session logs — the Harness Session Ledger —
    // under the Agent Data Root. An answer the predecessor left in flight settles 回答中断 before any request is read.
    store.reconcileDialogueAttempts();
    dialogues = new DialogueExecutionOwner({
      requestGovernor,
      records: store,
      retrievalIndex: (dialogueId) => guardedStore.dialogueRetrievalIndex(dialogueId),
      fixture,
      sessionLogRoot: await ensureCanonicalDataDirectory(dataRoot, HARNESS_SESSION_LOG_DIRECTORY),
      // Under developer-live, the route the selected policy admits for the dialogue, if any (Issue #52, S17c).
      live: developerLive !== null
        ? dialogueLiveRoute(developerLive, launchPolicy, createKeyringSecretResolver())
        // Ordinary production (Issue #811): the route and reference the editor configured, read at each question.
        : production !== null
          ? productionDialogueRoute(production, () => launchPolicy, () => productionState.fast?.credentialReference ?? null, createKeyringSecretResolver(), () => productionState.fast?.reasoningEffort)
          : null,
      answerHold: answerHoldPath === undefined ? null : controlledAnswerHold(answerHoldPath),
    });
    // 润色这段 and 基于当前稿件重新生成建议 (Issue #842): the launch's fixture under development-ci, and under developer-live the
    // route the selected policy admits for each kind, if any.
    const fastRoleOwner = new FastRoleExecutionOwner({
      localFixtureRuntime: () => openedStore.localFixtureRuntime(),
      modelRoles: () => openedStore.getModelRoles(),
      requestGovernor,
      fixture,
      live: developerLive !== null
        ? fastRoleLiveRoutes(developerLive, launchPolicy, createKeyringSecretResolver())
        : production !== null
          ? productionFastRoleRoutes(production, () => launchPolicy, () => productionState.fast?.credentialReference ?? null, createKeyringSecretResolver(),
            (reference, route) => { const current = openedStore.getConfiguredModelRoleBinding('foreground-flash');
              return current?.credentialReference === reference && current.route === route.profile.route && current.model === route.modelProfile.model &&
                  current.endpoint === route.profile.endpoint && current.credentialSlot === route.profile.credentialSlot; },
            () => openedStore.getModelServiceConnections().find((connection) => connection.credentialReference === productionState.fast?.credentialReference)?.credentialUpdatedAt ?? null,
            () => productionState.fast?.reasoningEffort)
          : null,
    });
    fastRole = { owner: fastRoleOwner, sendComparison: production === null ? null
      : modelComparisonSender({ codeRoot, runtime: production, secretResolver: createKeyringSecretResolver(), requestGovernor }), sendFinding: async (binding, message, beforeSend, signal) => {
      // A recording launch answers here or refuses; it never reaches the ordinary sender below (#1829).
      if (developerLive?.launch.recordingProvider !== undefined) {
        const { recordingFindingSend } = await import('./review/recording-finding-send.js');
        return recordingFindingSend({ runtime: developerLive, policy: launchPolicy, owner: fastRoleOwner, secretResolver: createKeyringSecretResolver() })(binding, message, beforeSend, signal);
      }
      const current = () => signal?.aborted || openedStore.replacementFrozen() ? undefined : openedStore.getModelServiceConnections().find(c => c.credentialReference === binding.credentialReference &&
        c.credentialOperationState === 'ready' && c.binding.providerId === modelServiceChannelOf(binding.route) && c.binding.credentialSlot === binding.credentialSlot);
      const generation = current()?.credentialUpdatedAt; if (!production || !generation) throw new StoreErrorClass('REVIEW_MODEL_UNAVAILABLE', '原审阅使用的模型目前不可用，请检查模型服务设置。');
      const policy = resolveSourceCheckoutLaunchPolicySync(codeRoot, 'ordinary-production', binding, null);
      const owner = fastRoleOwner.fork(productionFastRoleRoutes(production, () => policy, () => binding.credentialReference,
        createKeyringSecretResolver(), (_, route) => !!current() && route.profile.route === binding.route &&
          route.profile.endpoint === binding.endpoint && route.modelProfile.model === binding.model,
        () => current()?.credentialUpdatedAt ?? null, () => binding.reasoningEffort), () => beforeSend(() => current()?.credentialUpdatedAt === generation));
      const stop = () => owner.dispose(); signal?.addEventListener('abort', stop, { once: true });
      try { return await owner.ask('review-finding-dialogue', message, 'review-finding-dialogue'); }
      finally { signal?.removeEventListener('abort', stop); owner.dispose(); }
    }, requests: new FastRoleRequestsClass(fastRoleOwner, store, () => new Date(), binding => {
      if (production === null || binding === null) return fastRoleOwner;
      const policy = resolveSourceCheckoutLaunchPolicySync(codeRoot, 'ordinary-production', null, binding);
      const unchanged = (): boolean => openedStore.getModelServiceConnections().some(connection => connection.credentialReference === binding.credentialReference && connection.credentialOperationState === 'ready');
      return fastRoleOwner.fork(productionFastRoleRoutes(production, () => policy, () => binding.credentialReference, createKeyringSecretResolver(),
        () => unchanged(), () => openedStore.getModelServiceConnections().find(connection => connection.credentialReference === binding.credentialReference)?.credentialUpdatedAt ?? null,
        () => binding.reasoningEffort));
    }), detachedWork: () => requestLoop?.detached === true };
    // Agent 工作区 (Issue #90, slice 13a): its rounds run on the dialogue's owner and are held in this service's memory only.
    agentWorkspace = new AgentWorkspaceClass(store, dialogues);
    // 生成来源译文 (Issue #892): the same owner, under the rule the selected policy names for the kind — none, under every
    // policy before one names it, which refuses it with 「当前策略未开放来源译文」.
    const recording = developerLive?.launch.recordingProvider !== undefined;
    const underlyingFlash = () => recording ? developerLiveBindingFor(developerLive!.launch, MATERIAL_TRANSLATION_KIND) : openedStore.getConfiguredModelRoleBinding('underlying-flash');
    const underlyingOwner = production === null ? fastRoleOwner : fastRoleOwner.fork(productionFastRoleRoutes(production, () => launchPolicy,
        () => underlyingFlash()?.credentialReference ?? null, createKeyringSecretResolver(),
        (reference, route) => { const now = underlyingFlash(); return now?.credentialReference === reference && now.route === route.profile.route && now.model === route.modelProfile.model; },
        () => openedStore.getModelServiceConnections().find(entry => entry.credentialReference === underlyingFlash()?.credentialReference)?.credentialUpdatedAt ?? null,
        () => openedStore.getConfiguredModelRoleBinding('underlying-flash')?.reasoningEffort));
    store.skillLibrary.connectModel(skills.author ?? fastRoleOwner);
    if (skills.reader) store.skillLibrary.connect(skills.reader);
    else if (launchForm.trustedOperationalScope !== 'development-ci') store.skillLibrary.connect(createGitHubSkillReader({ fetch: proxyAwareFetch(nativeFetch, () => openedStore.getModelServiceProxy()), admitHost: admitTicketHost }));
    if (production !== null || recording) store.useStandardTableFormatter({
      model: () => { const selected = underlyingFlash(); return selected && underlyingOwner.refusal('standards-table-formatting') === null ? selected.route + ' / ' + selected.model : null; },
      format: paragraphs => underlyingOwner.execute(standardsTable, paragraphs, 'standard-table-preview'),
    });
    if (production !== null || recording) store.useGuidelineFormatter({
      model: () => { const selected = underlyingFlash(); return selected && underlyingOwner.refusal('guideline-clause-formatting') === null ? selected.route + ' / ' + selected.model : null; },
      format: paragraphs => underlyingOwner.execute(guidelineClauses, paragraphs, 'guideline-preview'),
    });
    store.useRetrievalAssist({
      expand: async query => underlyingFlash() && underlyingOwner.refusal('retrieval-query-expansion') === null
        ? underlyingOwner.execute(queryExpansion, query, 'material-search-expansion')
        : null, // Not asked: nothing left the machine.
      rerank: async input => underlyingFlash() && underlyingOwner.refusal('retrieval-rerank') === null
        ? underlyingOwner.execute(retrievalRerank, input, 'material-search-rerank')
        : null,
    });
    store.useMaterialTranslator(materialTranslator(
      underlyingOwner,
      developerLive !== null ? 'developer-live' : production !== null ? 'ordinary-production' : 'development-ci',
      () => (launchPolicy.providerProcessing.admittedRules ?? []).filter((rule) => rule.taskKinds.includes(MATERIAL_TRANSLATION_KIND)).length,
    ));
    // Connectivity Wait (Issue #502). The reading is the device's own unless J-04's control names a file; the
    // live route reaches its model over the network, and so — under that control only — does J-04's route.
    const owner = analysisExecution;
    const openStore = store;
    const reviewDriver = reviewRuns;
    const reading = connectivityPath === undefined ? hostConnectivity : () => controlledConnectivity(connectivityPath);
    const reachesNetwork = (routeKind: string): boolean =>
      routeKind === DEVELOPER_LIVE_POLICY_BINDING.route ||
      (recording && launchPolicy.providerProcessing.admittedRules?.some(rule => rule.route === routeKind) === true) ||
      (production !== null && ORDINARY_PRODUCTION_ALLOWED_BINDINGS.some((binding) => binding.route === routeKind)) ||
      (connectivityPath !== undefined && routeKind === LOCAL_DETERMINISTIC_ROUTE);
    let preflightInFlight: Promise<ReconnectPreflightProjection> | null = null;
    const connectivity: ConnectivityContext = {
      planConnectivity: { reading, reachesNetwork, slotBusy: () => owner.busy, carriesStoppedRun: (runRecordId) => owner.carriesStoppedRun(runRecordId, openStore.executionLedgerForRun(runRecordId)) },
      // A waiting Run's route reaches its model over the network, or it would not wait: offline first, then a missing
      // credential, then the slot — the order the drawer reads them in.
      waitingFor: async () => reading() === 'offline'
        ? 'network'
        : (await owner.liveCredentialReadiness()) === 'missing' ? 'connection' : owner.busy ? 'slot' : 'admitting',
      // One at a time: a look already under way answers a second request for one.
      preflight: () => {
        // Every kind's waiting Runs (Issue #760, S74c), oldest first: a ledger Task's Run is admitted through the execution owner
        // on the ledger of its Task's contract, exactly as its immediate start is; a Review Run is handed to its drive loop, which
        // starts its categories one after another through the same owner.
        preflightInFlight ??= reconnectPreflight<WaitingTaskRun>({
          waitingRuns: () => openStore.waitingTaskRuns(null),
          stillWaiting: (run) => openStore.taskRunWaits(run),
          drift: (run) => openStore.taskPreflightDrift(run),
          block: (run, reasons, cause) => openStore.blockWaitingTaskRun(run, reasons, cause),
          reachesNetwork: developerLive !== null || production !== null || (connectivityPath !== undefined && fixture !== null),
          connectivity: reading,
          transportFailure: () => transportFailure,
          credentialReadiness: (run) => owner.liveCredentialReadiness(openStore.taskCredentialBinding({ bookId: run.bookId, kind: run.kind, ref: run.ref }, run.runRecordId)),
          slotBusy: () => owner.busy,
          admit: (run) => {
            if (run.kind === 'review-run') {
              openStore.admitWaitingReviewRun(run.ref, () => driveReviewRun(reviewDriver, run.ref));
              return;
            }
            owner.admitAndDispatch(run.runRecordId, openStore.waitingRunLedger({ ...run, kind: run.kind }), { afterReconnectPreflight: true });
          },
          frozen: () => openStore.replacementFrozen(),
        }).finally(() => {
          preflightInFlight = null;
        });
        return preflightInFlight;
      },
    };
    // OFF-013: a Run left waiting when AI7 last closed is looked at once the service is active again, and then
    // periodically while it runs — never by a launch of its own, which connectivity returning cannot cause.
    void connectivity.preflight().catch(() => undefined);
    // A waiting Run is not admitted while a replacement is prepared or waits: it would write what the replacement then loses
    // (Issue #434 review). A preflight under way checks again itself.
    preflightTimer = setInterval(() => {
      if (!openStore.replacementFrozen()) void connectivity.preflight().catch(() => undefined);
      if (!openStore.replacementFrozen()) {
        // A timer callback that throws would end the service: whatever one tick cannot read, it reads again on the next.
        try {
          for (const run of openStore.modelClarificationRuns()) {
            try {
              run.ledger.expireModelClarifications(run.runRecordId);
              const kept = new Set(run.ledger.unitCheckpoints(run.runRecordId).map((entry) => entry.unit.unitOrdinal));
              if (run.ledger.clarificationsOf(run.runRecordId).some((entry) => entry.origin === 'model' && entry.answer !== null && !kept.has(entry.unitOrdinal))) {
                owner.continueAnswered(run.runRecordId, run.ledger);
              }
            } catch { /* A busy or unavailable binding, or a record that does not read, is checked again next tick. */ }
          }
        } catch { /* The store itself could not be read this tick. */ }
      }
    }, RECONNECT_PREFLIGHT_INTERVAL_MS);
    preflightTimer.unref();
    // 定期自动备份 (Issue #434, S86b): asked at start, then hourly while the service runs; a backup is made only when one is due.
    void openStore.runScheduledBackupIfDue().catch(() => undefined);
    // 资料索引 (Issue #428, S80a): every 资料库 item still without its Material Index is built now, in the background, one at a
    // time — an item from before this revision, a merged Book's, or one a closing service stopped. While a replacement is
    // prepared or waits it builds nothing; 取消替换 starts what was held back (#729).
    try { openStore.startMaterialIndexing(); } catch { /* the next open tries again */ }
    backupTimer = setInterval(() => void openStore.runScheduledBackupIfDue().catch(() => undefined), BACKUP_CHECK_INTERVAL_MS);
    backupTimer.unref();
    // 后台分析登记 (Issue #95, S39; ADR 0048): the one standing origin of a Run AI7 starts by itself. It looks once the service
    // is active and then every few seconds; a Book it cannot start now is looked at again then, so nothing it would start
    // waits in a queue of its own — and after a restart it starts only what an Enrollment in force matches anew.
    const ownedJobs = jobs;
    background = new BackgroundAnalysisDispatcherClass({
      store: openStore, execution: owner, launchPolicy, editorWorkBusy: () => ownedJobs.busy, dispatchReady: () => reading() !== 'offline',
      curate: () => owner.startLearningCuration(openStore),
      // J-09's pace (Issue #95, S39): its quiet period, and a look four times as often, never less than a quarter second.
      ...(backgroundQuietMs === undefined ? {} : { quietMs: backgroundQuietMs, tickMs: Math.max(250, Math.round(backgroundQuietMs / 4)) }),
    });
    background.start();
    reachServiceStartup('serving');
    const serving = { store, harness, jobs, analysisExecution, reviewRuns, dialogues, fastRole, agentWorkspace, background };
    requestLoop = new ServiceRequestLoop({
      input: process.stdin, output: process.stdout, requestGovernor,
      failure: (id, error) => {
        if (error instanceof StoreFatalError) throw error;
        return failureResponse(id, error, StoreError);
      },
      onFatal: () => stop(),
      probe: (input, execution) => recording
        ? recordModelConnectionTest(developerLive!, launchPolicy, input, createKeyringSecretResolver(), execution)
        : testModelServiceConnection(openedStore, codeRoot, production, input, createKeyringSecretResolver(), execution),
      probeCompleted: async () => { await modelServiceChanged(); },
      // 替换本机全部数据 waits for AI7's next start (Issue #434 review): the probe writes its result, so it is refused as dispatch refuses it.
      admitProbe: () => {
        if (serving.store.replacementWaiting()) throw new StoreErrorClass('DATABASE_REPLACEMENT_WAITING', REPLACEMENT_WAITING_MESSAGE);
      },
      dispatch: async (request, findingExecution) => {
        if (request.op === 'shutdown') await prepareCleanShutdown(serving.store, stopOwners);
        let response: ServiceResponse;
        try {
          response = await dispatch(serving.store, serving.harness, serving.jobs, serving.analysisExecution, serving.reviewRuns,
            serving.dialogues, serving.fastRole, serving.agentWorkspace, request, importControl, launchPolicy, connectivity,
            serving.background, modelServiceChanged, probeBackend,
            (route) => refreshModelServiceModels(openedStore, production, route, createKeyringSecretResolver()), findingExecution);
        } catch (error) {
          if (error instanceof StoreFatalError) throw error;
          response = failureResponse(request.id, error, StoreError);
        }
        if ((request.op === 'commitNewBookImport' || request.op === 'commitSourceImport') &&
            importControl === 'after-commit-before-response') {
          throw new Error('E2E interruption after committed import and before response.');
        }
        if (request.op === 'commitSourceImport' && response.ok &&
            importControl === 'legacy-result-json-without-receipt') {
          serving.store.rewriteCommittedResultWithoutPresentationForTest(request.input.commitId);
          throw new Error('E2E interruption after legacy source result_json rewrite.');
        }
        if (request.op === 'inspectForegroundExecutionBoundary' && response.ok &&
            foregroundExecutionControl === 'interrupt-before-foreground-boundary-response') {
          throw new Error('E2E interruption before foreground boundary response.');
        }
        if (response.ok && (request.op === 'flushJournalEdit' || request.op.startsWith('authorize') || request.op.startsWith('prepare') || request.op.startsWith('launch'))) serving.background.nudge();
        return response;
      },
      afterResponse: (request, response) => {
        if (request.op === 'flushJournalEdit' && response.ok && recoveryControl === 'interrupt-after-journal-ack') {
          throw new Error('E2E interruption after acknowledged journal edit.');
        }
        if (request.op !== 'shutdown') serving.store.checkpointAfterResponse(process.stdin.readableLength === 0);
      },
    });
    await requestLoop.run();
  } finally {
    clearInterval(parentLease);
    if (preflightTimer !== undefined) clearInterval(preflightTimer);
    if (backupTimer !== undefined) clearInterval(backupTimer);
    process.removeListener('SIGTERM', stop);
    process.removeListener('SIGINT', stop);
    try {
      // A backup under way stops at once and removes what it wrote, so none is left half-made when the store closes (Issue
      // #434 review).
      await stopOwners();
      await store?.stopCheckpointWorker();
    } finally {
      store?.close();
    }
  }
}

await run().catch((error: unknown) => {
  // Only the bounded storage refusal words cross startup IPC (#967 review); every other error still emits its code alone.
  const code = typeof error === 'object' && error !== null && typeof (error as { code?: unknown }).code === 'string' &&
    /^[A-Z][A-Z0-9_]{0,63}$/u.test((error as { code: string }).code) ? (error as { code: string }).code : 'UNEXPECTED';
  const refusal = error instanceof Error ? dataVersionStartupRefusal(code, error.message) : null;
  process.stderr.write(`AI7_SERVICE_STOPPED/${code}${refusal === null ? '' : `/${JSON.stringify(refusal.message)}`}\n`);
  process.exitCode = 1;
});
