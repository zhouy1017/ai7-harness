// Opening an authorized Run's frozen plan for dispatch: every component is checked against its digest and against what the
// ledger holds now before one request may be sent. Reads only.
import { frozenContinuation, type FrozenContinuation } from '../returned/continuation-plan.js';
import { effectiveModelReasoningEffort, modelProfileFor } from '../provider/model-profile.js';
import type { CompositionOptions } from '../harness/primary-agent-harness.js';
import type { AnalysisKindDefinition } from './kind-definition.js';
import {
  isResultSetPolicyPin,
  type AnalysisTaskMode,
  type BaselineAnalysisProjection,
  type BaselineAnalysisSelectedRange,
  type CoverageManifestProjection,
  type LaunchPolicyProjection,
  type PlanBoundarySplitProjection,
} from '../../shared/protocol.js';
import type { WebAccessChoice } from '../provider/web-access.js';
import { providerPlanPolicyMetadata } from './plan-boundary.js';
import { planEditCeiling, planEditsOf, type PlanEdits } from './plan-edits.js';
import { AnalysisError, UUID_PATTERN, canonicalJson, parseCanonicalJson, requireAnalysis } from './canonical.js';
import { manifestDigestIsExact } from './coverage-manifest.js';
import { ORDINARY_PRODUCTION_ALLOWED_BINDINGS, ORDINARY_PRODUCTION_PROVIDER_PROCESSING_VERSION } from '../launch-policy.js';
import { DEVELOPMENT_CREDENTIAL_REFERENCES } from '../../shared/protected-secret-identity.js';
import { reusePlanRecord, type ReusePlanPredecessor, type ScopePlanPredecessor } from './reuse-plan.js';
import { LOCAL_DETERMINISTIC_ROUTE } from '../provider/egress-gate.js';
import type {
  AnalysisPlanRecord,
  ExecutionBindingRecord,
  ExecutionPlanFacts,
  ExecutionUpdateFacts,
  IntentFacts,
  ProductionPlanBinding,
  SqlRow,
} from './baseline-analysis-types.js';
import {
  REUSE_PLAN_DRIFT_REASON,
  asNumber,
  asString,
  authorizationOrigin,
  frozenAssurancePromptContractDigest,
  runBudgetCeilingStateOf,
} from './run-state.js';
import { planVersionByEnvelopeDigest, planRecords, planDigests, type PlanRecordsHost } from './plan-records.js';
import { planCeiling, type MaterialPlanInputsHost } from './material-plan-inputs.js';
import { revisionRows, revisionRowById, planPredecessor, type RevisionHistoryHost } from './revision-history.js';

export interface ExecutionPlanHost extends PlanRecordsHost, MaterialPlanInputsHost, RevisionHistoryHost {
  definitionForDigest(promptContractDigest: string): AnalysisKindDefinition;
  derivePlan(mode: AnalysisTaskMode, selectedRange: BaselineAnalysisSelectedRange | null, manifest: CoverageManifestProjection, predecessor: ReusePlanPredecessor | ScopePlanPredecessor | null, definition?: AnalysisKindDefinition, continuation?: FrozenContinuation): AnalysisPlanRecord;
  executionBindingOf(runRecordId: string): { attemptId: string; binding: ExecutionBindingRecord; bindingDigest: string; spanCount: number } | null;
  intentFacts(row: SqlRow): IntentFacts;
}

export function loadExecutionPlan(host: ExecutionPlanHost, runRecordId: string): ExecutionPlanFacts {
  requireAnalysis(UUID_PATTERN.test(runRecordId), 'ANALYSIS_RUN_INVALID', '运行记录标识无效。');
  const run = host.db.prepare(
    `SELECT r.run_record_id, r.task_intent_id, a.plan_envelope_sha256, a.origin, a.canonical_json
       FROM analysis_run_records r
       JOIN analysis_run_authorizations a ON a.authorization_id = r.authorization_id
       WHERE r.run_record_id = ?`,
  ).get(runRecordId) as SqlRow | undefined;
  requireAnalysis(run !== undefined, 'ANALYSIS_RUN_INVALID', '运行记录不存在。');
  const intentRow = host.db.prepare('SELECT * FROM analysis_task_intents WHERE task_intent_id = ?').get(asString(run.task_intent_id)) as SqlRow | undefined;
  requireAnalysis(intentRow !== undefined, 'ANALYSIS_RECORD_INVALID', '任务意图缺失。');
  const intent = host.intentFacts(intentRow);
  // Who started the Run (Issue #864): a 后台分析登记's Run is only ever the Task its dispatcher created under that very version.
  const origin = authorizationOrigin(run);
  requireAnalysis(origin.origin !== 'background-analysis-enrollment' || intent.preparedByEnrollmentVersionId === origin.enrollmentVersionId,
    'ANALYSIS_RECORD_INVALID', '运行授权的来源与任务意图不一致。');
  const checkpointRow = host.db.prepare('SELECT * FROM analysis_task_input_checkpoints WHERE task_intent_id = ?').get(intent.taskIntentId) as SqlRow | undefined;
  requireAnalysis(checkpointRow !== undefined, 'ANALYSIS_RECORD_INVALID', '任务输入固定点缺失。');
  // The Run executes exactly the plan version its authorization bound, never a later one.
  const version = planVersionByEnvelopeDigest(host, asString(run.plan_envelope_sha256));
  requireAnalysis(version !== undefined && version.taskIntentId === intent.taskIntentId, 'ANALYSIS_RECORD_INVALID', '运行授权绑定的计划版本缺失。');
  const plan = planRecords(host, intent.taskIntentId, intent.mode, version.ordinal);
  const digests = planDigests(host, intent.taskIntentId, version.ordinal);
  const manifest = plan['coverage-manifest'] as CoverageManifestProjection;
  requireAnalysis(manifestDigestIsExact(manifest), 'ANALYSIS_RECORD_INVALID', '覆盖清单记录无效。');
  const providerPlan = plan['provider-resolution-plan'] as NonNullable<BaselineAnalysisProjection['providerResolutionPlan']>;
  const selectedMetadata = providerPlanPolicyMetadata(providerPlan);
  const retainedBinding = host.executionBindingOf(runRecordId);
  if (retainedBinding !== null) requireAnalysis(
    retainedBinding.binding.policyPin.operationalScope === providerPlan.remoteBinding.providerProcessing.operationalScope &&
    retainedBinding.binding.policyPin.providerProcessingVersion === providerPlan.remoteBinding.providerProcessing.version &&
    (selectedMetadata.selectedPolicyIdentity === undefined || retainedBinding.binding.policyPin.activePolicySetVersion === selectedMetadata.selectedPolicyIdentity.activePolicySetVersion),
  'ANALYSIS_RECORD_INVALID', '执行绑定的策略 pin 与冻结计划不一致。');
  const localFixtureRuntime = selectedMetadata.localFixtureProfile === undefined ? null : host.launch.localFixtureRuntime?.();
  requireAnalysis(selectedMetadata.localFixtureProfile === undefined || localFixtureRuntime !== undefined && localFixtureRuntime !== null &&
    canonicalJson(localFixtureRuntime.selectedPolicyIdentity) === canonicalJson(selectedMetadata.selectedPolicyIdentity),
  'ANALYSIS_RECORD_INVALID', '冻结计划的本地夹具策略目录缺失或不一致。');
  const runBudgetCeiling = runBudgetCeilingStateOf(providerPlan.runBudgetCeiling);
  // The route the plan froze must still be the route this launch binds. A developer-live plan
  // cannot execute under a provider-free launch, and a deterministic plan cannot execute live.
  const live = host.launch.live;
  let productionBinding: ProductionPlanBinding | null = null;
  if (host.launch.operationalScope === 'ordinary-production') {
    // Ordinary production (Issue #811): the Run keeps the binding its plan froze — one of the two allowed routes, exactly, on
    // a production connection's own Credential Reference — whatever route the editor has configured since.
    const route = providerPlan.executionRoute;
    const allowed = ORDINARY_PRODUCTION_ALLOWED_BINDINGS.find((binding) => route.kind === binding.route && 'endpoint' in route &&
      route.endpoint === binding.endpoint && providerPlan.remoteBinding.credentialSlot === binding.credentialSlot);
    const reference = providerPlan.remoteBinding.credentialReference;
    requireAnalysis(allowed !== undefined && providerPlan.remoteBinding.providerProcessing.operationalScope === 'ordinary-production' &&
      UUID_PATTERN.test(reference) && !DEVELOPMENT_CREDENTIAL_REFERENCES.has(reference.toLowerCase()),
    'ANALYSIS_ROUTE_STALE', '冻结计划不是正式使用下可执行的模型服务路线。');
    requireAnalysis('model' in route, 'ANALYSIS_ROUTE_STALE', '冻结计划缺少模型。');
    productionBinding = { route: allowed.route, model: route.model, endpoint: allowed.endpoint, credentialSlot: allowed.credentialSlot,
      ...('reasoningEffort' in route && typeof route.reasoningEffort === 'string' ? { reasoningEffort: route.reasoningEffort } : {}) };
  } else if (live !== null && live.scope !== 'ordinary-production') {
    const route = providerPlan.executionRoute;
    requireAnalysis(route.kind === live.route && route.model === live.model && route.endpoint === live.endpoint &&
      ('reasoningEffort' in route ? route.reasoningEffort ?? null : null) ===
        effectiveModelReasoningEffort(modelProfileFor(live.route, live.model), live.reasoningEffort), 'ANALYSIS_ROUTE_STALE', '当前启动的实时路由与冻结计划不一致。');
    requireAnalysis(providerPlan.remoteBinding.credentialReference === live.credentialReference &&
      canonicalJson(runBudgetCeiling) === canonicalJson(planCeiling(host, manifest.units.length, 'unset', intent.backgroundRunBudgetCeiling)),
    'ANALYSIS_ROUTE_STALE', '当前启动的凭据引用或运行预算上限与冻结计划不一致。');
  } else {
    requireAnalysis(providerPlan.executionRoute.kind === LOCAL_DETERMINISTIC_ROUTE, 'ANALYSIS_ROUTE_ABSENT', '计划没有可执行的本地路由。');
    requireAnalysis(host.route !== null && host.route.fixtureIdentity === providerPlan.executionRoute.fixtureIdentity &&
      host.route.fixtureSha256 === providerPlan.executionRoute.fixtureSha256, 'ANALYSIS_ROUTE_STALE', '当前启动的本地路由与冻结计划不一致。');
  }
  let frozenPolicyPin = retainedBinding?.binding.policyPin;
  if (frozenPolicyPin === undefined && productionBinding !== null && selectedMetadata.selectedPolicyIdentity !== undefined) {
    // Authorization freezes the version before dispatch creates the first execution binding.
    const processing = providerPlan.remoteBinding.providerProcessing;
    const pin = { operationalScope: processing.operationalScope, providerProcessingVersion: processing.version,
      activePolicySetVersion: selectedMetadata.selectedPolicyIdentity.activePolicySetVersion, liveTransmissions: processing.authorizedLiveTransmissionCount };
    requireAnalysis(isResultSetPolicyPin(pin), 'ANALYSIS_RECORD_INVALID', '冻结计划的策略 pin 无效。');
    frozenPolicyPin = pin;
  }
  let retainedPolicy: LaunchPolicyProjection | null = null;
  if (frozenPolicyPin !== undefined && productionBinding !== null && (selectedMetadata.selectedPolicyIdentity === undefined ||
      frozenPolicyPin.providerProcessingVersion !== ORDINARY_PRODUCTION_PROVIDER_PROCESSING_VERSION)) {
    retainedPolicy = host.launch.retainedPolicyFor?.(frozenPolicyPin,
      { ...productionBinding, credentialReference: providerPlan.remoteBinding.credentialReference }) ?? null;
    requireAnalysis(retainedPolicy !== null, 'ANALYSIS_RECORD_INVALID', '历史执行绑定缺少准确的已核实策略阅读。');
  }
  const envelope = plan['plan-envelope'] as Record<string, unknown>;
  const artifactPin = plan['artifact-pin'] as { nativeCarrierSha256: string; sidecarSha256: string };
  // What the editor left out (Issue #419), read from the execution plan and matched by the adaptations the envelope's
  // split names, which the Run Authorization bound: the two are written together and never disagree. Only a class the
  // editor withdrew is looked for — the split's words, and a class a later release adds, are not a plan's to answer.
  let editorEdits: PlanEdits;
  try {
    editorEdits = planEditsOf(plan['execution-plan'], host.definition.structuredOnly === true ? Number.MAX_SAFE_INTEGER : undefined);
  } catch {
    throw new AnalysisError('ANALYSIS_RECORD_INVALID', '计划记录的修改无效。');
  }
  const split = envelope.boundary as PlanBoundarySplitProjection | undefined;
  // Only the classes the editor withdrew, or moved into 先问你 (Issue #422, S76d), are looked for: neither may be in the
  // adaptable list, and each moved one is in the split's own.
  const withdrawn: ReadonlyArray<string> = editorEdits.disallowedAdaptations;
  const asked: ReadonlyArray<string> = editorEdits.askFirstAdaptations ?? [];
  requireAnalysis(split === undefined || (!split.adaptable.some((entry) => withdrawn.includes(entry.adaptationClass) || asked.includes(entry.adaptationClass)) &&
    asked.every((adaptationClass) => (split.askFirst ?? []).some((entry) => entry.adaptationClass === adaptationClass))),
    'ANALYSIS_RECORD_INVALID', '计划信封与计划修改不一致。');
  // Outside developer-live the ceiling the Run is held to is the one the editor set in this version, or none (Issue #51).
  // A 后台分析登记's Task is held to its Book's share under every scope (Issue #864).
  requireAnalysis((live !== null && intent.backgroundRunBudgetCeiling === null) ||
    canonicalJson(runBudgetCeiling) === canonicalJson(planCeiling(host, manifest.units.length, planEditCeiling(editorEdits), intent.backgroundRunBudgetCeiling)),
    'ANALYSIS_RECORD_INVALID', '计划的预算上限与计划修改不一致。');
  let update: ExecutionUpdateFacts | null = null;
  if (host.carriesPlan(intent.mode)) {
    const latestRow = revisionRows(host, intent.bookId).at(-1);
    let predecessor: ReusePlanPredecessor | ScopePlanPredecessor | null = null;
    if (host.isInitial(intent.mode)) {
      // A range-bound first Task still starts the Result Set at dispatch, or it does not start.
      requireAnalysis(intent.predecessorRevisionId === null && latestRow === undefined,
        'ANALYSIS_PREDECESSOR_DRIFT', '本图书已存在结果集修订版；未开始执行。');
    } else {
      requireAnalysis(intent.predecessorRevisionId !== null, 'ANALYSIS_RECORD_INVALID', '更新任务缺少前一修订版。');
      const predecessorRow = revisionRowById(host, intent.predecessorRevisionId);
      requireAnalysis(latestRow !== undefined && asString(latestRow.revision_id) === intent.predecessorRevisionId,
        'ANALYSIS_PREDECESSOR_DRIFT', '该任务的前一修订版已不再是结果集的最新修订版；未开始执行。');
      predecessor = planPredecessor(host, predecessorRow);
    }
    const stored = plan['reuse-plan'] as AnalysisPlanRecord;
    const rederived = host.derivePlan(intent.mode, stored.selectedRange, manifest, predecessor, host.definitionForDigest(asString(envelope.promptContractDigest)), frozenContinuation(stored));
    const record = reusePlanRecord(rederived);
    requireAnalysis(record.digest === digests['reuse-plan'] && canonicalJson(stored) === record.json && envelope.reusePlanDigest === record.digest,
      'ANALYSIS_REUSE_PLAN_DRIFT', REUSE_PLAN_DRIFT_REASON);
    update = {
      mode: intent.mode,
      selectedRange: stored.selectedRange,
      predecessor: predecessor === null ? null : {
        revisionId: predecessor.revisionId,
        ordinal: predecessor.ordinal,
        digest: predecessor.digest,
        coverageManifestDigest: predecessor.coverageManifestDigest,
        manifest: predecessor.manifest,
      },
      reusePlan: rederived,
      reusePlanDigest: record.digest,
    };
  }
  return {
    bookId: intent.bookId,
    taskIntentId: intent.taskIntentId,
    runRecordId,
    ...(intent.record.factualDecision === undefined ? {} : { factualDecision: intent.record.factualDecision as import('../factual-verification.js').FactualRecheckSelection }),
    planVersionId: version.planVersionId,
    planVersionOrdinal: version.ordinal,
    origin: origin.origin,
    startWhen: (parseCanonicalJson(asString(run.canonical_json)) as { startWhen?: 'now' | 'idle' }).startWhen ?? 'now',
    checkpoint: {
      bookId: intent.bookId,
      manuscriptId: asString(checkpointRow.manuscript_id),
      branchId: asString(checkpointRow.branch_id),
      revisionId: asString(checkpointRow.revision_id),
      revisionLabel: asString(checkpointRow.revision_label),
      revisionDigest: asString(checkpointRow.revision_digest),
      journalSequence: asNumber(checkpointRow.journal_sequence),
      createdForDirtyJournal: asNumber(checkpointRow.created_for_dirty_journal) === 1,
    },
    manifest,
    manifestDigest: manifest.digest,
    ...((plan['execution-plan'] as NonNullable<BaselineAnalysisProjection['executionPlan']>).baselineSynopsisContext === undefined ? {} : {
      baselineSynopsisContext: (plan['execution-plan'] as NonNullable<BaselineAnalysisProjection['executionPlan']>).baselineSynopsisContext,
    }),
    planEnvelopeDigest: asString(run.plan_envelope_sha256),
    runSourceScopeDigest: asString(digests['run-source-scope']),
    ...(providerPlan.webAccess === undefined ? {} : { webAccess: providerPlan.webAccess as WebAccessChoice }),
    ...(providerPlan.webToolsBackend === undefined ? {} : { webToolsBackend: providerPlan.webToolsBackend, searchCredentialReference: providerPlan.searchCredentialReference! }), ...(providerPlan.webToolsFallback === undefined ? {} : { webToolsFallback: providerPlan.webToolsFallback }),
    providerResolutionPlanDigest: asString(digests['provider-resolution-plan']),
    credentialReference: providerPlan.remoteBinding.credentialReference,
    sourceDigest: (plan['manuscript-pin'] as { sourceDigest: string }).sourceDigest,
    // The deterministic fixture facts; `null` on the live route, which replays no fixture.
    route: host.route,
    ...selectedMetadata,
    ...(frozenPolicyPin === undefined ? {} : { retainedPolicyPin: frozenPolicyPin }),
    ...(retainedPolicy === null ? {} : { retainedPolicy }),
    ...(localFixtureRuntime == null ? {} : { localFixtureRuntime }),
    productionBinding,
    artifactPin: { nativeCarrierSha256: artifactPin.nativeCarrierSha256, sidecarRevision: 2, sidecarSha256: artifactPin.sidecarSha256 },
    promptContractDigest: asString(envelope.promptContractDigest),
    behaviorCompositionDigest: asString(envelope.behaviorCompositionDigest),
    ...(envelope.compositionVersion === 2 || envelope.compositionVersion === 3 || envelope.compositionVersion === 4 ? { compositionOptions: envelope.compositionOptions as CompositionOptions } : {}),
    assurancePromptContractDigest: frozenAssurancePromptContractDigest(plan['execution-plan'] as Record<string, unknown>),
    runBudgetCeiling,
    update,
    editorEdits,
  };
}
