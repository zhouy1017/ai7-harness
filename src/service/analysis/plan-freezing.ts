// Freezing one plan version: every component of the plan and the envelope that binds them. The caller holds the transaction.
import { freezeTaskBaselineSynopses, remainingSynopsisMessageBytes } from './baseline-synopsis.js';
import { withEditorialMemoryDefinition, type EditorialMemorySnapshot } from '../learning/editorial-memory.js';
import { noteProviderPlan } from '../review/start-receipt.js';
import { continuationCheck } from '../returned/continuation-plan.js';
import { withBookBrief, type BookBriefEnvelope } from '../book-brief-contract.js';
import { effectiveModelReasoningEffort, modelProfileFor } from '../provider/model-profile.js';
import { currentPreinstalledVersion, resolveProcedureForKind, procedureStopped, validateProcedureEdit } from '../procedures/editable.js';
import { withProcedureDefinition, procedureInstruction, procedureContent } from '../procedures/execution.js';
import { procedureIdForKind, FACTUAL_CLAIM_PROCEDURE_ID } from '../procedures/preinstalled.js';
import { recordProcedurePlanPin, resolveProcedureDefinition } from '../procedures/definition-store.js';
import { reviewCategoryKindDefinition } from '../review/review-category-kind.js';
import {
  BUILTIN_REVIEW_CATEGORY_CONFIGURATION,
  reviewCategoryEntry,
  reviewCategoryContractInput,
} from '../review/category-configuration.js';
import { type CompositionOptions, describeComposition, STOCK_TYPOS_FANOUT } from '../harness/primary-agent-harness.js';
import { toolSchemaPinForNewPlan } from '../provider/platform-tools.js';
import type { PinnedLocalToolSources } from '../retrieval/index.js';
import { kindResearchDeclaration, liveKindRule, kindLocalTools } from './live-kind-admission.js';
import type { AnalysisKindDefinition } from './kind-definition.js';
import {
  FACTUAL_REVIEW_KIND,
  type ProcedureDefinitionPin,
  BASELINE_ANALYSIS_KIND,
  type AnalysisProjection,
  type BaselineAnalysisPlanVersionProjection,
  type BaselineAnalysisProjection,
  type BaselineAnalysisResultSetRevisionProjection,
  type BaselineAnalysisSelectedRange,
  type LaunchPolicyProjection,
  type ModelCredentialOperationState,
} from '../../shared/protocol.js';
import { frozenWebFunctions, type FrozenSearchPlan } from './native-web-plan.js';
import { STOCK_TYPOS_LEAF_FIXTURE, STOCK_TYPOS_LEAF_LOCAL_TOOLS } from '../provider/model-fixture.js';
import { materialPlanInputsOfComponents, planBoundarySplit } from './plan-boundary.js';
import { randomUUID } from 'node:crypto';
import { withModelClarification } from '../provider/clarification-contract.js';
import { planEditCeiling, planEditsAreEmpty, withoutCeiling, type PlanEdits } from './plan-edits.js';
import { canonicalJson, canonicalRecord, parseCanonicalJson, requireAnalysis, sha256Hex } from './canonical.js';
import { deriveCoverageManifest, type ManifestBlockInput } from './coverage-manifest.js';
import { TASK_INPUT_CHECKPOINT_PURPOSE } from './identity.js';
import { DEVELOPER_LIVE_PROVIDER_PROCESSING_VERSION, ORDINARY_PRODUCTION_PROVIDER_PROCESSING_VERSION } from '../launch-policy.js';
import { requireSelectedRange, reusePlanRecord } from './reuse-plan.js';
import { ASSURANCE_SAMPLING_PROMPT_CONTRACT_DIGEST } from './assurance-sampling-contract.js';
import { LOCAL_DETERMINISTIC_MODEL, LOCAL_DETERMINISTIC_ROUTE } from '../provider/egress-gate.js';
import type { AnalysisPlanRecord, AnalysisProjectionShape, IntentFacts, ManuscriptCheckpointBinding } from './baseline-analysis-types.js';
import { NATIVE_CARRIER_DIGEST, SIDECAR_DIGEST, asString, launchSetsCeilingOf } from './run-state.js';
import { planPredecessor, revisionRowById, revisionRows, type RevisionHistoryHost } from './revision-history.js';
import { selectedPlanMetadata, planCeiling, type MaterialPlanInputsHost } from './material-plan-inputs.js';
import { updateProjection, type UpdateControlsHost } from './update-controls.js';

export interface PlanFreezingHost extends RevisionHistoryHost, MaterialPlanInputsHost, UpdateControlsHost {
  asProjection(shape: AnalysisProjectionShape): AnalysisProjection;
  binding(bookId: string, checkpoint?: ManuscriptCheckpointBinding, enforceHead?: boolean): { manuscriptId: string; branchId: string; sourceVersionId: string; sourceDigest: string; credentialReference: string; credentialOperationState: ModelCredentialOperationState; };
  currentBookBrief(bookId: string): BookBriefEnvelope | null;
  currentEditorialMemory(bookId: string, base: AnalysisKindDefinition): EditorialMemorySnapshot | null;
  currentSearchPlan(definition: AnalysisKindDefinition, enrollmentVersionId: string | null, policy?: LaunchPolicyProjection | null): FrozenSearchPlan;
  planDefinition(edits: PlanEdits, _mode?: string): AnalysisKindDefinition;
  readRevisionBlocks(manuscriptId: string, revisionId: string): ManifestBlockInput[];
  shape(bookId: string): AnalysisProjectionShape;
}

function newCompositionOptions(host: PlanFreezingHost, bookId: string, leafMode = false, definition = host.definition, selected?: ProcedureDefinitionPin): CompositionOptions {
  const id = definition.factualClaims === undefined ? procedureIdForKind(host.definition.kind) : FACTUAL_CLAIM_PROCEDURE_ID;
  const resolved = selected === undefined ? id === null ? null : resolveProcedureDefinition(host.db, id, host.definition.contractVersion === 'ai7.editorial-review/1' ? 1 : currentPreinstalledVersion(id))
    : (({ document, executor }) => ({ document, pin: executor }))(resolveProcedureForKind(host.db, selected, host.definition.kind));
  const procedureOptions = resolved === null ? {} : { procedure: resolved.pin, stages: resolved.document.stages.map((stage, index) =>
    ({ ordinal: index + 1, stageType: stage.stageType, digest: sha256Hex(canonicalJson(stage)) })) };
  if (definition.structuredOnly === true) return { version: 2, ...procedureOptions };
  const stock = reviewCategoryEntry('typos-and-usage')!;
  const expected = withModelClarification(reviewCategoryKindDefinition(reviewCategoryContractInput(stock), 2, STOCK_TYPOS_LEAF_LOCAL_TOOLS));
  const localLeaf = host.route?.fixtureIdentity === STOCK_TYPOS_LEAF_FIXTURE;
  const productionLeaf = leafMode && host.launch.operationalScope === 'ordinary-production' &&
    host.launch.policy?.providerProcessing.subAgents !== undefined && host.definition.promptContractDigest === expected.promptContractDigest;
  if ((localLeaf || productionLeaf) && (selected === undefined || selected.procedureId === resolved?.pin.procedureId)) {
    requireAnalysis(leafMode && host.definition.promptContractDigest === expected.promptContractDigest &&
      resolved?.pin.procedureId === 'ai7-procedure/review-typos-and-usage' && resolved.pin.version === 2,
    'ANALYSIS_CHILD_PROFILE_REFUSED', '单元子代理只适用于固定的标准错字用词审阅。');
    return { version: 4, subagents: STOCK_TYPOS_FANOUT, ...procedureOptions, localTools: STOCK_TYPOS_LEAF_LOCAL_TOOLS,
      sources: { baseline: null, guidelines: stock.guidelineDocuments.map(({ documentId, version, clauses }) => ({ documentId, version, clauses })), terms: [] } };
  }
  const local = kindLocalTools(host.launch.policy, host.definition.kind);
  if (local?.declarations === undefined) return { version: 2, ...procedureOptions };
  const row = host.db.prepare(`SELECT r.* FROM analysis_result_set_revisions r JOIN analysis_result_sets s ON s.result_set_id = r.result_set_id
      WHERE s.book_id = ? AND s.kind = 'baseline-manuscript-analysis' ORDER BY r.ordinal DESC LIMIT 1`).get(bookId);
  let baseline: PinnedLocalToolSources['baseline'] = null;
  if (row !== undefined) {
    const json = asString(row.canonical_json);
    requireAnalysis(sha256Hex(json) === row.sha256, 'ANALYSIS_RECORD_INVALID', '基线记录摘要无效。');
    baseline = { revisionId: asString(row.revision_id), digest: asString(row.sha256), entities: [], events: [], settingClaims: [] };
  }
  const documents = liveKindRule(host.launch.policy, host.definition.kind)?.outboundDataCategories.includes('house-review-guideline-clause') === true
    ? BUILTIN_REVIEW_CATEGORY_CONFIGURATION.categories.flatMap((category) => category.guidelineDocuments) : [];
  let remaining = 40;
  const guidelines = [...new Map(documents.map((document) => [document.documentId, document])).values()].flatMap((document) => {
    if (remaining === 0) return [];
    const latest = host.db.prepare('SELECT * FROM review_guideline_versions WHERE document_id = ? ORDER BY ordinal DESC LIMIT 1').get(document.documentId);
    let clauses = document.clauses;
    let version = document.version;
    if (latest !== undefined) {
      const json = asString(latest.canonical_json);
      requireAnalysis(sha256Hex(json) === latest.sha256, 'ANALYSIS_RECORD_INVALID', '规范文件版本摘要无效。');
      const body = parseCanonicalJson(json) as { clauses: typeof clauses };
      clauses = body.clauses;
      version = asString(latest.version_id);
    }
    const admitted = clauses.filter((clause) => [...new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(clause.text)].length <= 300).slice(0, remaining);
    remaining -= admitted.length;
    return [{ documentId: document.documentId, version, clauses: admitted }];
  });
  return { version: 2, ...procedureOptions, sources: { baseline, guidelines, terms: [] } };
}

/**
 * Freeze one plan version of a Task: the seven components (eight for an update Task) derived from
 * the checkpoint revision, the current Provider Binding, the artifact pin, and the version's own
 * selected range, plus the envelope that pins their digests, the prompt contract, the behavior
 * composition, the version ordinal, and the Plan Boundary Split; then the version row itself.
 * Version 1 is written with the checkpoint; a later version resolves a Plan Revision.
 */
export function writePlanVersion(host: PlanFreezingHost, input: {
  policy?: LaunchPolicyProjection;
  intent: IntentFacts;
  checkpoint: ManuscriptCheckpointBinding;
  checkpointDigest: string;
  ordinal: number;
  selectedRange: BaselineAnalysisSelectedRange | null;
  planRevisionId: string | null;
  instant: string;
  /** What the version leaves out at the editor's word (Issue #419); nothing for a plan AI7 proposed. */
  edits: PlanEdits;
  /**
   * The credential readiness an edit carries forward from the version it edits (Issue #419): readiness is not a
   * material input, so an edit leaves the provider component as it froze. Absent, the connection is read now.
   */
  credentialReadiness?: ModelCredentialOperationState;
  preview?: { blocks: ReadonlyArray<ManifestBlockInput>; consume: (projection: AnalysisProjection, components: Readonly<Record<string, unknown>>) => never };
}): { planVersionId: string; planEnvelopeDigest: string } {
  const { intent, checkpoint, ordinal, instant } = input;
  if (host.definition.structuredOnly !== true && host.route?.fixtureIdentity === STOCK_TYPOS_LEAF_FIXTURE) requireAnalysis(intent.mode === 'review-first' &&
    intent.selectedRange === null && intent.preparedByEnrollmentVersionId === null,
  'ANALYSIS_CHILD_PROFILE_REFUSED', '单元子代理只适用于标准前台全文首次审阅。');
  const taskIntentId = intent.taskIntentId;
  // A later version never re-validates the checkpoint against the working head: manuscript edits are non-material.
  const facts = input.preview === undefined ? host.binding(checkpoint.bookId, checkpoint, ordinal === 1) : host.binding(checkpoint.bookId);
  const blocks = input.preview?.blocks ?? host.readRevisionBlocks(checkpoint.manuscriptId, checkpoint.revisionId);
  const factualRange = host.definition.kind === FACTUAL_REVIEW_KIND && input.selectedRange !== null;
  const priorManifest = !factualRange || intent.predecessorRevisionId === null ? null
    : planPredecessor(host, revisionRowById(host, intent.predecessorRevisionId)).manifest;
  const positions = new Map(blocks.map(block => [block.blockId, block.position]));
  const manifest = deriveCoverageManifest({
    bookId: checkpoint.bookId,
    manuscriptId: checkpoint.manuscriptId,
    branchId: checkpoint.branchId,
    revisionId: checkpoint.revisionId,
    revisionLabel: checkpoint.revisionLabel,
    revisionDigest: checkpoint.revisionDigest,
    blocks, ...(host.definition.windowGraphemes === undefined ? {} : { windowGraphemes: host.definition.windowGraphemes }),
    ...(factualRange ? { exactRange: input.selectedRange!, priorRangeBoundaries: priorManifest?.units
      .filter(unit => unit.overlapBlockIds.length === 0)
      .flatMap(unit => { const position = positions.get(unit.blockIds[0]!); return position === undefined ? [] : [position]; }) ?? [] } : {}),
  });
  const live = host.launch.live;
  const production = live !== null && live.scope === 'ordinary-production' ? live : null;
  // The editor's ceiling is the plan's own outside developer-live (Issue #51, S16a); under it the launch sets the
  // ceiling, so a redo that copies a ceiling the editor once set keeps the rest of the edit and not the ceiling.
  const edits = !launchSetsCeilingOf(live) ? input.edits : withoutCeiling(input.edits);
  // The factual Task's level decides its contract and its research declaration (Issue #901); every other kind's is its own.
  const baseDefinition = host.planDefinition(edits, intent.mode);
  const selected = intent.record.procedure as ProcedureDefinitionPin | undefined;
  const document = selected === undefined ? null : resolveProcedureForKind(host.db, selected, baseDefinition.kind).document;
  if (selected !== undefined && document !== null) {
    const currentId = baseDefinition.factualClaims === undefined ? procedureIdForKind(baseDefinition.kind) : FACTUAL_CLAIM_PROCEDURE_ID;
    if (currentId !== null) validateProcedureEdit(resolveProcedureDefinition(host.db, currentId, currentPreinstalledVersion(currentId)).document,
      { procedureId: null, basedOn: selected, title: document.title, editorInstruction: document.editorInstruction, stages: document.stages });
  }
  const instruction = baseDefinition.inheritedProcedureInstruction ?? (selected === undefined || document === null ? null : { document, pin: selected });
  const unwrappedDefinition = instruction === null ? baseDefinition : withProcedureDefinition(baseDefinition, instruction.document, instruction.pin);
  // Plan edits keep their original brief and memory; a newly initiated task selects the Book's current ones.
  const firstEnvelope = ordinal === 1 ? undefined : host.db.prepare(
    "SELECT canonical_json FROM analysis_plan_records WHERE task_intent_id = ? AND plan_version = 1 AND component = 'plan-envelope'",
  ).get(taskIntentId);
  const first = firstEnvelope === undefined ? {} : parseCanonicalJson(asString(firstEnvelope.canonical_json)) as { editorialMemory?: EditorialMemorySnapshot; bookBrief?: BookBriefEnvelope };
  const bookBrief = ordinal === 1 ? host.currentBookBrief(checkpoint.bookId) : first.bookBrief ?? null;
  const briefedDefinition = withBookBrief(unwrappedDefinition, bookBrief);
  const memory = ordinal === 1 ? host.currentEditorialMemory(checkpoint.bookId, briefedDefinition) : first.editorialMemory ?? null;
  const definition = withEditorialMemoryDefinition(briefedDefinition, memory);
  if (selected !== undefined) requireAnalysis(!procedureStopped(host.db, selected), 'PROCEDURE_STOPPED', '所选工序版本已停用，请选择另一个版本。');
  if (selected !== undefined && document !== null && instruction !== null && procedureInstruction(instruction.document, instruction.pin) !== '' && live !== null && live.scope !== 'ordinary-production') {
    requireAnalysis(liveKindRule(host.launch.policy, definition.kind, ['editor-task-instruction'])?.editorTaskInstruction !== undefined,
      'PROCEDURE_INSTRUCTION_NOT_ADMITTED', '这项任务暂不支持带编辑指令的工序。');
  }
  const manuscriptPin = {
    bookId: checkpoint.bookId,
    manuscriptId: checkpoint.manuscriptId,
    revisionId: checkpoint.revisionId,
    revisionLabel: checkpoint.revisionLabel,
    revisionDigest: checkpoint.revisionDigest,
    sourceVersionId: facts.sourceVersionId,
    // Exact sample1 outside ordinary production, which #binding enforced; the editor's own Book's source under it (Issue #811).
    sourceDigest: facts.sourceDigest,
  };
  const artifactPin = {
    identity: '@ai7/editorial-workspace-profile',
    version: '1.0.0',
    nativeCarrierSha256: NATIVE_CARRIER_DIGEST,
    sidecarIdentity: 'ai7.editorial-workspace-profile.authority',
    sidecarRevision: 2,
    sidecarSha256: SIDECAR_DIGEST,
  };
  const sourceScopeBase = {
    bookId: checkpoint.bookId,
    manuscriptId: checkpoint.manuscriptId,
    taskInputRevision: { revisionId: checkpoint.revisionId, revisionDigest: checkpoint.revisionDigest },
    readableScopeKinds: [host.definition.manuscriptTarget === undefined ? 'current-book-primary-manuscript-revision' : 'current-book-production-document-revision'],
    ...(host.definition.seriesScopes === undefined ? {} : { readableScopeKinds: ['current-book-primary-manuscript-revision', 'series'],
      seriesScopes: host.definition.seriesScopes.map((scope) => ({ ...scope, members: scope.members.map((member) => member.bookId !== checkpoint.bookId ? member : {
        ...member, manuscriptId: checkpoint.manuscriptId, revisionId: checkpoint.revisionId, revisionDigest: checkpoint.revisionDigest, sourceVersionId: facts.sourceVersionId,
      }) })) }),
    sourceVersionEvidence: { sourceVersionId: facts.sourceVersionId, readable: false },
    ...(intent.intentDraftParagraphs === null ? {} : {
      draftRangeExpansion: {
        paragraphs: intent.intentDraftParagraphs,
        statement: `所选文字已扩展为所在的 ${intent.intentDraftParagraphs} 个完整段落；任务按包含这些段落的阅读范围处理。`,
      },
    }),
  };
  // The plan freezes whichever binding the launch bound: the denied production binding on the
  // deterministic route, or the selected developer-live binding. Both are frozen before authorization, never chosen
  // at dispatch, so an authorized Run can never transmit somewhere its plan did not name.
  const promptContractDigest = definition.promptContractDigest;
  const admittedToolRule = host.definition.kind === BASELINE_ANALYSIS_KIND || intent.preparedByEnrollmentVersionId !== null ? null
    : liveKindRule(host.launch.policy, host.definition.kind);
  const toolsProjection: unknown = admittedToolRule !== null && 'platformTools' in admittedToolRule ? admittedToolRule.platformTools : null;
  // A Task a 后台分析登记 prepared declares no research, as before the declaration existed (#744 keeps #887's guard).
  const researchDeclaration = admittedToolRule === null ? { webSearch: false, searchEngine: null } as const
    : kindResearchDeclaration(host.launch.policy, definition.kind, definition.researchDeclaration);
  const searchPlan = host.currentSearchPlan(definition, intent.preparedByEnrollmentVersionId, input.policy);
  const { webToolsBackend } = searchPlan;
  const leafMode = intent.mode === 'review-first' && intent.selectedRange === null && intent.preparedByEnrollmentVersionId === null;
  const planComposition = newCompositionOptions(host, checkpoint.bookId, leafMode, definition, selected);
  const localTools = live === null ? planComposition.localTools ?? false
    : intent.preparedByEnrollmentVersionId === null && definition.evidenceAssuranceLevel !== 'quick' && definition.factualClaims === undefined ? kindLocalTools(host.launch.policy, host.definition.kind) ?? false : false;
  const toolSchemaPin = toolSchemaPinForNewPlan(localTools);
  const composition = describeComposition(live?.route ?? LOCAL_DETERMINISTIC_ROUTE, live?.model ?? LOCAL_DETERMINISTIC_MODEL, promptContractDigest,
    { ...planComposition, ...toolSchemaPin, localTools, ...(live === null ? {} : {
      platformTools: webToolsBackend !== undefined && definition.factualClaims === undefined, ...frozenWebFunctions(searchPlan.webAccess),
      researchDeclaration: definition.factualClaims === undefined ? researchDeclaration : { webSearch: false, searchEngine: null },
    }) });
  const providerPlan = {
    ...selectedPlanMetadata(host, input.policy),
    ...searchPlan,
    role: 'Main Editorial Role',
    capabilities: [],
    remoteBinding: live === null
      ? {
          providerId: 'deepseek-open-platform',
          modelId: 'deepseek-v4-pro',
          adapterRevision: 1,
          configurationRevision: 1,
          approvedFallbackChain: [],
          credentialSlot: 'deepseek-api-key',
          credentialReference: facts.credentialReference,
          credentialReadiness: input.credentialReadiness ?? facts.credentialOperationState,
          providerProcessing: { operationalScope: 'development-ci', version: selectedPlanMetadata(host, input.policy).selectedPolicyIdentity?.providerProcessingVersion ?? 'v1',
            decision: 'deny', authorizedLiveTransmissionCount: 0 },
        }
      : {
          providerId: live.route,
          modelId: live.model,
          adapterRevision: 1,
          configurationRevision: 1,
          approvedFallbackChain: [],
          credentialSlot: live.credentialSlot,
          credentialReference: live.credentialReference,
          credentialReadiness: input.credentialReadiness ?? facts.credentialOperationState,
          providerProcessing: production !== null
            ? { operationalScope: 'ordinary-production', version: ORDINARY_PRODUCTION_PROVIDER_PROCESSING_VERSION, decision: 'eligible-only', authorizedLiveTransmissionCount: 'bounded-by-run' }
            : { operationalScope: 'developer-live', version: DEVELOPER_LIVE_PROVIDER_PROCESSING_VERSION, decision: 'eligible-only', authorizedLiveTransmissionCount: 'bounded-by-run' },
        },
    executionRoute: live !== null
      ? { kind: live.route, model: live.model, endpoint: live.endpoint,
          ...(effectiveModelReasoningEffort(modelProfileFor(live.route, live.model), live.reasoningEffort) === null ? {} :
            { reasoningEffort: effectiveModelReasoningEffort(modelProfileFor(live.route, live.model), live.reasoningEffort) }) }
      : host.route === null
        ? { kind: 'none', reason: 'j04-model-adapter-control-absent' }
        : {
            kind: LOCAL_DETERMINISTIC_ROUTE,
            model: LOCAL_DETERMINISTIC_MODEL,
            fixtureIdentity: host.route.fixtureIdentity,
            fixtureSha256: host.route.fixtureSha256,
            fixtureLineage: host.route.fixtureLineage,
          },
    outboundDataCategory: production !== null ? 'unpublished-excerpts' : 'public-or-synthetic',
    runBudgetCeiling: planCeiling(host, manifest.units.length, planEditCeiling(edits), intent.backgroundRunBudgetCeiling),
  };
  const returned = continuationCheck(host.db, definition, manifest, providerPlan, intent.predecessorRevisionId);
  let reusePlan: AnalysisPlanRecord | null = null;
  if (host.carriesPlan(intent.mode)) {
    const latestRow = revisionRows(host, checkpoint.bookId).at(-1);
    if (host.isInitial(intent.mode)) {
      // A range-bound first Task starts the Result Set: a revision that appeared since it was
      // prepared makes it an update of that revision, which is a different Task.
      requireAnalysis(intent.predecessorRevisionId === null && latestRow === undefined,
        'ANALYSIS_PREDECESSOR_DRIFT', '本图书已存在结果集修订版；请基于最新修订版重新准备更新。');
    } else {
      requireAnalysis(intent.predecessorRevisionId !== null, 'ANALYSIS_RECORD_INVALID', '更新任务缺少前一修订版。');
      requireAnalysis(latestRow !== undefined && asString(latestRow.revision_id) === intent.predecessorRevisionId,
        'ANALYSIS_PREDECESSOR_DRIFT', '该任务的前一修订版已不再是结果集的最新修订版；请基于最新修订版重新准备更新。');
    }
    reusePlan = host.derivePlan(
      intent.mode,
      host.definition.mode(intent.mode).rangeBound ? requireSelectedRange(input.selectedRange, manifest.totalBlocks) : null,
      manifest,
      latestRow === undefined ? null : planPredecessor(host, latestRow),
      definition, returned?.scope,
    );
  }
  returned?.record(reusePlan);
  // An update Run admits only the recomputed units' messages; a reused unit never forms a model-bound
  // payload, and neither does a unit a scope plan leaves unreviewed — which the scope says in so many
  // words, and only a scope plan says, so a baseline scope keeps the two lists it has always had.
  const planUnits: ReadonlyArray<{ unitOrdinal: number; disposition: 'reused' | 'recomputed' | 'unreviewed' }> = reusePlan?.units ?? [];
  const ordinalsOf = (disposition: 'reused' | 'recomputed' | 'unreviewed'): number[] =>
    planUnits.filter((unit) => unit.disposition === disposition).map((unit) => unit.unitOrdinal);
  const unreviewedCount = reusePlan !== null && 'unreviewed' in reusePlan.counts ? reusePlan.counts.unreviewed : null;
  const sourceScope = reusePlan === null ? sourceScopeBase : {
    ...sourceScopeBase,
    unitScope: {
      mode: reusePlan.mode,
      recomputedUnitOrdinals: ordinalsOf('recomputed'),
      reusedUnitOrdinals: ordinalsOf('reused'),
      ...(unreviewedCount === null ? {} : { unreviewedUnitOrdinals: ordinalsOf('unreviewed') }),
    },
  };
  noteProviderPlan(host.db, definition.kind, providerPlan);
  const dispatchAllowed = live !== null || host.route !== null;
  const stopCondition = production !== null
    ? `Provider Processing ${ORDINARY_PRODUCTION_PROVIDER_PROCESSING_VERSION} binds the configured ${production.route} under ordinary-production; the Coverage Manifest unit count and the plan's own Run Budget Ceiling, when set, bound every transmission`
    : live !== null
    ? `Provider Processing ${DEVELOPER_LIVE_PROVIDER_PROCESSING_VERSION} binds ${live.route} under developer-live; the Run Budget Ceiling and the Coverage Manifest unit count bound every transmission`
    : dispatchAllowed
      ? 'Provider Processing v1 denies the remote route; execution binds only ai7-local-deterministic'
      : 'Provider Processing v1 denies the remote route and no local deterministic route is bound';
  // An edited plan names what it leaves out; a plan AI7 proposed names nothing, so its record reads as before.
  const editorEdits = planEditsAreEmpty(edits) ? {} : { editorEdits: edits };
  const executionPlan = reusePlan === null
    ? { steps: definition.executionSteps, effects: [], unitCount: manifest.units.length, reducerStages: host.definition.reducerStages, stopCondition, ...editorEdits }
    : {
        steps: definition.updateExecutionSteps,
        effects: [],
        unitCount: manifest.units.length,
        recomputedUnitCount: reusePlan.counts.recomputed,
        reusedUnitCount: reusePlan.counts.reused,
        ...(unreviewedCount === null ? {} : { unreviewedUnitCount: unreviewedCount }),
        reducerStages: host.definition.reducerStages,
        stopCondition,
        ...editorEdits,
      };
  // The sampling contract, only when it is not /1 (Issue #826): every other plan's record reads exactly as before.
  const assurance = definition.assurance;
  const samplingPin = assurance !== null && assurance.promptContractDigest !== ASSURANCE_SAMPLING_PROMPT_CONTRACT_DIGEST
    ? { assurancePromptContractDigest: assurance.promptContractDigest }
    : {};
  const clarificationPin = unwrappedDefinition.clarificationBase === undefined ? {} : {
    clarificationBasePromptContractDigest: unwrappedDefinition.clarificationBase.promptContractDigest,
  };
  // A new task snapshots the matching baseline with its exact input revision. Edits and
  // predecessor tasks retain their first plan's context (including its absence).
  const firstExecution = ordinal === 1 ? undefined : host.db.prepare(
    "SELECT canonical_json FROM analysis_plan_records WHERE task_intent_id = ? AND plan_version = 1 AND component = 'execution-plan'",
  ).get(taskIntentId);
  const firstSynopsis = firstExecution === undefined ? {} : parseCanonicalJson(asString(firstExecution.canonical_json)) as import('../../shared/protocol/baseline-synopsis.js').FrozenBaselineSynopsisPlan;
  const synopsisPin = ordinal === 1 ? freezeTaskBaselineSynopses(host.db, definition.kind, checkpoint.bookId, checkpoint.revisionId, checkpoint.revisionDigest,
    remainingSynopsisMessageBytes(live === null ? null : modelProfileFor(live.route, live.model)?.context.tokens ?? null, definition.systemPrompt))
    : { ...(firstSynopsis.baselineSynopsisContext === undefined ? {} : { baselineSynopsisContext: firstSynopsis.baselineSynopsisContext }),
      ...(firstSynopsis.baselineSynopsisUnavailable === undefined ? {} : { baselineSynopsisUnavailable: firstSynopsis.baselineSynopsisUnavailable }) };
  const records: Record<string, { json: string; digest: string }> = {
    'manuscript-pin': canonicalRecord(manuscriptPin),
    'artifact-pin': canonicalRecord(artifactPin),
    'run-source-scope': canonicalRecord(composition.sources === undefined ? sourceScope : { ...sourceScope, localToolSources: composition.sources }),
    'coverage-manifest': canonicalRecord(manifest),
    'provider-resolution-plan': canonicalRecord(providerPlan),
    'execution-plan': canonicalRecord(host.definition.materialReferences === undefined ? { ...executionPlan, ...samplingPin, ...clarificationPin, ...synopsisPin } : {
      ...executionPlan,
      ...synopsisPin,
      ...samplingPin,
      ...clarificationPin,
      materialReferences: host.definition.materialReferences.sources,
      materialReferenceBasePromptContractDigest: host.definition.materialReferences.basePromptContractDigest,
    }),
  };
  if (webToolsBackend !== undefined) records['web-tools-backend'] = canonicalRecord(webToolsBackend);
  if (reusePlan !== null) records['reuse-plan'] = reusePlanRecord(reusePlan);
  const envelopeBase = {
    ...(intent.record.factualDecision === undefined ? {} : { factualDecision: intent.record.factualDecision }),
    providerStatus: production !== null
      ? 'remote-eligible-ordinary-production'
      : live !== null
      ? 'remote-eligible-developer-live'
      : dispatchAllowed ? 'remote-denied-local-deterministic' : 'remote-denied-no-route',
    dispatchAllowed,
    summary: production !== null
      ? `计划已冻结；ordinary-production · Provider Processing ${ORDINARY_PRODUCTION_PROVIDER_PROCESSING_VERSION} 绑定你配置的 ${production.route} · ${production.model}，每个单元实际调用`
      : live !== null
      ? `计划已冻结；developer-live · Provider Processing ${DEVELOPER_LIVE_PROVIDER_PROCESSING_VERSION} 允许绑定 ${live.route} · ${live.model}，实时传输受运行边界约束`
      : dispatchAllowed
        ? '计划已冻结；远程绑定被 Provider Processing v1 拒绝，执行绑定至 AI7 本地确定性模型适配器'
        : '计划已冻结；远程绑定被 Provider Processing v1 拒绝，且没有可执行的本地路由',
    ...(webToolsBackend === undefined ? {} : { webToolsBackendDigest: records['web-tools-backend']!.digest }),
    taskIntentId,
    checkpointDigest: input.checkpointDigest,
    manuscriptPinDigest: records['manuscript-pin']!.digest,
    artifactPinDigest: records['artifact-pin']!.digest,
    runSourceScopeDigest: records['run-source-scope']!.digest,
    coverageManifestDigest: manifest.digest,
    providerResolutionPlanDigest: records['provider-resolution-plan']!.digest,
    executionPlanDigest: records['execution-plan']!.digest,
    promptContractDigest,
    // Every reader of a frozen plan resolves the contract inside these wrappers from this one digest, whichever wrapper stands.
    ...(memory === null && bookBrief === null ? {} : { editorialMemoryBasePromptContractDigest: unwrappedDefinition.promptContractDigest }),
    ...(bookBrief === null ? {} : { bookBrief }),
    ...(memory === null ? {} : { editorialMemory: memory,
      ...(baseDefinition.editorialMemorySourceKind === undefined ? {} : { editorialMemorySourceKind: baseDefinition.editorialMemorySourceKind }) }),
    ...(definition.procedureBinding === undefined ? {} : { basePromptContractDigest: baseDefinition.promptContractDigest,
      ...(baseDefinition.inheritedProcedureInstruction === undefined ? {} : { inheritedProcedureInstruction: baseDefinition.inheritedProcedureInstruction }) }),
    ...(definition.contractIdentity === undefined ? {} : { contractIdentity: { ...definition.contractIdentity, digest: promptContractDigest } }),
    behaviorCompositionDigest: composition.digest,
    compositionVersion: composition.version,
    compositionOptions: { ...planComposition, ...toolSchemaPin },
    // The plan version and the Plan Boundary Split are part of the canonical envelope (Issue #48).
    planVersion: ordinal,
    boundary: planBoundarySplit(edits.disallowedAdaptations, edits.askFirstAdaptations ?? [], true,
      providerPlan.selectedPolicyIdentity !== undefined),
  };
  const envelope = canonicalRecord(reusePlan === null ? envelopeBase : {
    ...envelopeBase,
    updateMode: reusePlan.mode,
    // `null` only for a range-bound first Task's scope plan; a baseline plan always names its predecessor.
    predecessorRevisionId: reusePlan.predecessor?.revisionId ?? null,
    predecessorRevisionDigest: reusePlan.predecessor?.digest ?? null,
    reusePlanDigest: records['reuse-plan']!.digest,
  });
  if (input.preview !== undefined) {
    const components = Object.fromEntries(Object.entries(records).map(([key, value]) => [key, parseCanonicalJson(value.json)]));
    components['plan-envelope'] = parseCanonicalJson(envelope.json);
    const version: BaselineAnalysisPlanVersionProjection = { planVersionId: taskIntentId, ordinal, planEnvelopeDigest: envelope.digest,
      planRevisionId: null, createdAt: instant, edits, state: 'current' };
    const { compositionVersion: _compositionVersion, ...projectedEnvelope } = envelopeBase;
    input.preview.consume(host.asProjection({ ...host.shape(checkpoint.bookId), state: 'prepared', stateLabel: '计划就绪',
      taskIntent: { taskIntentId, goal: intent.goal, expectedOutcome: intent.expectedOutcome, createdAt: instant,
        mode: intent.mode, modeLabel: host.recordedMode(intent.mode).label, redoOf: null },
      checkpoint: { ...checkpoint, purpose: TASK_INPUT_CHECKPOINT_PURPOSE },
      manuscriptPin: components['manuscript-pin'] as BaselineAnalysisProjection['manuscriptPin'],
      artifactPin: components['artifact-pin'] as BaselineAnalysisProjection['artifactPin'],
      runSourceScope: components['run-source-scope'] as BaselineAnalysisProjection['runSourceScope'],
      coverageManifest: manifest, providerResolutionPlan: components['provider-resolution-plan'] as BaselineAnalysisProjection['providerResolutionPlan'],
      executionPlan: components['execution-plan'] as BaselineAnalysisProjection['executionPlan'],
      planEnvelope: { ...projectedEnvelope, digest: envelope.digest, procedure: selected ?? null, procedureContent: procedureContent(instruction?.document),
        providerStatus: envelopeBase.providerStatus as NonNullable<BaselineAnalysisProjection['planEnvelope']>['providerStatus'],
        boundary: envelopeBase.boundary, ...(composition.version === 1 ? {} : { compositionVersion: composition.version }) },
      planVersion: { ...version, materialInputs: materialPlanInputsOfComponents(components, intent.record) }, planVersions: [version],
      update: host.carriesPlan(intent.mode) ? updateProjection(host, intent, reusePlan, records['reuse-plan']?.digest ?? null,
        host.inspect(checkpoint.bookId).resultSetRevision as BaselineAnalysisResultSetRevisionProjection | null) : null,
      actions: { canPrepare: false, canAuthorize: dispatchAllowed, canReconfirmPlan: false } }), components);
  }
  const insert = host.db.prepare(
    'INSERT INTO analysis_plan_records(task_intent_id, plan_version, component, canonical_json, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  );
  for (const [component, record] of Object.entries(records)) insert.run(taskIntentId, ordinal, component, record.json, record.digest, instant);
  insert.run(taskIntentId, ordinal, 'plan-envelope', envelope.json, envelope.digest, instant);
  const planVersionId = randomUUID();
  const version = canonicalRecord({ planVersionId, taskIntentId, ordinal, planRevisionId: input.planRevisionId, planEnvelopeDigest: envelope.digest, createdAt: instant });
  host.db.prepare(
    `INSERT INTO analysis_plan_versions(plan_version_id, task_intent_id, ordinal, plan_revision_id, plan_envelope_sha256, created_at, canonical_json, sha256)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(planVersionId, taskIntentId, ordinal, input.planRevisionId, envelope.digest, instant, version.json, version.digest);
  if (composition.procedure !== undefined) recordProcedurePlanPin(host.db, taskIntentId, envelope.digest, (selected ?? composition.procedure).procedureId, (selected ?? composition.procedure).version);
  return { planVersionId, planEnvelopeDigest: envelope.digest };
}
