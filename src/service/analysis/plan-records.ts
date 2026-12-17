// The frozen plan records of a Task: its plan versions, their components and digests, the Plan Revisions between them
// and what each version leaves out at the editor's word. Reads only; the ledger owns every write and transaction.
import { withEditorialMemoryDefinition, type EditorialMemorySnapshot } from '../learning/editorial-memory.js';
import { withBookBrief, type BookBriefEnvelope } from '../book-brief-contract.js';
import { resolveProcedureDefinition } from '../procedures/definition-store.js';
import { reviewCategoryKindDefinition } from '../review/review-category-kind.js';
import { reviewCategoryEntry, reviewCategoryContractInput } from '../review/category-configuration.js';
import {
  type CompositionOptions,
  describeComposition,
  STOCK_TYPOS_FANOUT, STOCK_TYPOS_LEAF,
} from '../harness/primary-agent-harness.js';
import type { AnalysisKindDefinition } from './kind-definition.js';
import type {
  AnalysisTaskMode,
  BaselineAnalysisPlanRevisionProjection,
  MaterialPlanInputsProjection,
  PlanRevisionDiffEntryProjection,
  PlanRevisionState,
  ExecutionRouteId,
} from '../../shared/protocol.js';
import { STOCK_TYPOS_LEAF_FIXTURE, STOCK_TYPOS_LEAF_LOCAL_TOOLS } from '../provider/model-fixture.js';
import { providerPlanPolicyMetadata, planRevisionLabel } from './plan-boundary.js';
import { withModelClarification } from '../provider/clarification-contract.js';
import type { DatabaseSync } from 'node:sqlite';
import { NO_PLAN_EDITS, planEditsOf, type PlanEdits } from './plan-edits.js';
import { AnalysisError, canonicalJson, canonicalRecord, isRecord, parseCanonicalJson, requireAnalysis, sha256Hex } from './canonical.js';
import { LOCAL_DETERMINISTIC_ROUTE } from '../provider/egress-gate.js';
import type { PlanVersionFacts, SqlRow } from './baseline-analysis-types.js';
import { asNumber, asString } from './run-state.js';

export interface PlanRecordsHost {
  readonly db: DatabaseSync;
  readonly definition: AnalysisKindDefinition;
  carriesPlan(mode: AnalysisTaskMode): boolean;
}

export function planVersionFacts(host: PlanRecordsHost, taskIntentId: string): PlanVersionFacts[] {
  return (host.db.prepare('SELECT * FROM analysis_plan_versions WHERE task_intent_id = ? ORDER BY ordinal').all(taskIntentId) as SqlRow[])
    .map((row) => planVersionOfRow(host, row));
}

function planVersionOfRow(host: PlanRecordsHost, row: SqlRow): PlanVersionFacts {
  const record = parseCanonicalJson(asString(row.canonical_json)) as Record<string, unknown>;
  requireAnalysis(record.planVersionId === row.plan_version_id && record.ordinal === row.ordinal && record.planEnvelopeDigest === row.plan_envelope_sha256,
    'ANALYSIS_RECORD_INVALID', '计划版本记录无效。');
  return {
    planVersionId: asString(row.plan_version_id),
    taskIntentId: asString(row.task_intent_id),
    ordinal: asNumber(row.ordinal),
    planRevisionId: row.plan_revision_id === null ? null : asString(row.plan_revision_id),
    planEnvelopeDigest: asString(row.plan_envelope_sha256),
    createdAt: asString(row.created_at),
  };
}

export function planVersionByEnvelopeDigest(host: PlanRecordsHost, planEnvelopeDigest: string): PlanVersionFacts | undefined {
  const row = host.db.prepare('SELECT * FROM analysis_plan_versions WHERE plan_envelope_sha256 = ?').get(planEnvelopeDigest) as SqlRow | undefined;
  return row === undefined ? undefined : planVersionOfRow(host, row);
}

export function envelopeDigestOfRun(host: PlanRecordsHost, runRecordId: string): string | undefined {
  const row = host.db.prepare(
    `SELECT a.plan_envelope_sha256 FROM analysis_run_records r
       JOIN analysis_run_authorizations a ON a.authorization_id = r.authorization_id
       WHERE r.run_record_id = ?`,
  ).get(runRecordId) as SqlRow | undefined;
  return row === undefined ? undefined : asString(row.plan_envelope_sha256);
}

/**
 * Every Plan Revision of a Task in detection order, each with how it was settled.
 *
 * The rows are append-only and their immutability triggers stand, so a settled revision is never
 * rewritten to say it is settled: the later row carries the fact and this read derives it (Issue
 * #281). A revision is `resolved` when a later plan version links back to it, `reverted` when it is
 * itself the way back to the inputs its prior version froze, `superseded` when a later revision on
 * the same prior version names it in `supersedes`, and `pending` only while none of the three holds
 * — which is what keeps an abandoned proposal from asking the editor to reconfirm it forever.
 */
export function planRevisionProjections(host: PlanRecordsHost, taskIntentId: string, versions: ReadonlyArray<PlanVersionFacts>): BaselineAnalysisPlanRevisionProjection[] {
  const rows = host.db.prepare('SELECT * FROM analysis_plan_revisions WHERE task_intent_id = ? ORDER BY rowid').all(taskIntentId) as SqlRow[];
  const parsed = rows.map((row) => {
    const record = parseCanonicalJson(asString(row.canonical_json)) as Record<string, unknown>;
    const planRevisionId = asString(row.plan_revision_id);
    requireAnalysis(record.planRevisionId === planRevisionId && Array.isArray(record.diff) && isRecord(record.proposed), 'ANALYSIS_RECORD_INVALID', '计划修订记录无效。');
    const supersedes = record.supersedes === undefined ? [] : record.supersedes;
    requireAnalysis(Array.isArray(supersedes) && supersedes.every((entry) => typeof entry === 'string') &&
      (record.revert === undefined || record.revert === true), 'ANALYSIS_RECORD_INVALID', '计划修订记录无效。');
    return { row, record, planRevisionId, supersedes: supersedes as string[], revert: record.revert === true };
  });
  const settledByLater = new Set(parsed.flatMap((entry) => entry.supersedes));
  return parsed.map(({ row, record, planRevisionId, supersedes, revert }) => {
    const diff = record.diff as PlanRevisionDiffEntryProjection[];
    const changedFields = diff.map((entry) => entry.field);
    const resolvedBy = versions.find((entry) => entry.planRevisionId === planRevisionId);
    const priorOrdinal = asNumber(row.prior_ordinal);
    const state: PlanRevisionState = resolvedBy !== undefined ? 'resolved'
      : revert ? 'reverted'
        : settledByLater.has(planRevisionId) ? 'superseded' : 'pending';
    const nextOrdinal = resolvedBy?.ordinal ?? (revert ? priorOrdinal : null);
    return {
      planRevisionId,
      priorPlanVersionId: asString(row.prior_plan_version_id),
      priorOrdinal,
      nextOrdinal,
      trigger: asString(row.trigger_kind) as 'prepare' | 'inspect' | 'reconfirm' | 'plan-edit',
      detectedAt: asString(row.detected_at),
      changedFields,
      diff,
      proposed: record.proposed as unknown as MaterialPlanInputsProjection,
      state,
      supersedes,
      resolved: state !== 'pending',
      label: planRevisionLabel(priorOrdinal, nextOrdinal, changedFields, state),
    };
  });
}

/** What one plan version leaves out at the editor's word (Issue #419), read from its frozen execution plan. */
export function planVersionEdits(host: PlanRecordsHost, taskIntentId: string, ordinal: number): PlanEdits {
  const row = host.db.prepare(
    "SELECT canonical_json FROM analysis_plan_records WHERE task_intent_id = ? AND plan_version = ? AND component = 'execution-plan'",
  ).get(taskIntentId, ordinal) as SqlRow | undefined;
  if (row === undefined) return NO_PLAN_EDITS;
  try {
    return planEditsOf(parseCanonicalJson(asString(row.canonical_json)), host.definition.structuredOnly === true ? Number.MAX_SAFE_INTEGER : undefined);
  } catch {
    throw new AnalysisError('ANALYSIS_RECORD_INVALID', '计划记录的修改无效。');
  }
}

/** The frozen plan components of one plan version of a Task; an update Task must also carry its `reuse-plan`. */
export function planRecords(host: PlanRecordsHost, taskIntentId: string, mode: AnalysisTaskMode | 'any', planVersion: number): Record<string, unknown> {
  const rows = host.db.prepare('SELECT component, canonical_json FROM analysis_plan_records WHERE task_intent_id = ? AND plan_version = ?').all(taskIntentId, planVersion) as SqlRow[];
  const records: Record<string, unknown> = {};
  for (const row of rows) records[asString(row.component)] = parseCanonicalJson(asString(row.canonical_json));
  const required = ['manuscript-pin', 'artifact-pin', 'run-source-scope', 'coverage-manifest', 'provider-resolution-plan', 'execution-plan', 'plan-envelope'];
  if (mode !== 'any' && host.carriesPlan(mode)) required.push('reuse-plan');
  for (const component of required) {
    requireAnalysis(records[component] !== undefined, 'ANALYSIS_RECORD_INVALID', '任务计划记录图不完整。');
  }
  requireAnalysis(isRecord(records['provider-resolution-plan']), 'ANALYSIS_RECORD_INVALID', '处理策略计划记录无效。');
  providerPlanPolicyMetadata(records['provider-resolution-plan']);
  const envelope = records['plan-envelope'] as Record<string, unknown>;
  const route = (records['provider-resolution-plan'] as { executionRoute?: { kind: string; model: string; fixtureIdentity?: string; fixtureSha256?: string } }).executionRoute;
  if ((host.definition.structuredOnly !== true && route?.fixtureIdentity === STOCK_TYPOS_LEAF_FIXTURE) || envelope.compositionVersion === 3 || envelope.compositionVersion === 4) {
    const stock = reviewCategoryEntry('typos-and-usage')!;
    const definition = withEditorialMemoryDefinition(withBookBrief(withModelClarification(reviewCategoryKindDefinition(reviewCategoryContractInput(stock), 2, STOCK_TYPOS_LEAF_LOCAL_TOOLS)),
      envelope.bookBrief as BookBriefEnvelope | undefined ?? null), envelope.editorialMemory as EditorialMemorySnapshot | undefined ?? null);
    const options = envelope.compositionOptions as CompositionOptions | undefined;
    const procedure = resolveProcedureDefinition(host.db, 'ai7-procedure/review-typos-and-usage', 2);
    requireAnalysis((envelope.compositionVersion === 3 || envelope.compositionVersion === 4) && route !== undefined && options?.version === envelope.compositionVersion &&
      (mode === 'any' || mode === 'review-first') && envelope.promptContractDigest === definition.promptContractDigest &&
      canonicalJson(options.subagents) === canonicalJson(options.version === 4 ? STOCK_TYPOS_FANOUT : STOCK_TYPOS_LEAF) &&
      canonicalJson(options.localTools) === canonicalJson(STOCK_TYPOS_LEAF_LOCAL_TOOLS) &&
      canonicalJson(options.sources) === canonicalJson({ baseline: null, guidelines: stock.guidelineDocuments.map(({ documentId, version, clauses }) => ({ documentId, version, clauses })), terms: [] }) &&
      procedure !== null && canonicalJson(options.procedure) === canonicalJson(procedure.pin) &&
      canonicalJson(options.stages) === canonicalJson(procedure.document.stages.map((stage, index) => ({ ordinal: index + 1, stageType: stage.stageType, digest: sha256Hex(canonicalJson(stage)) }))) &&
      (route.kind !== LOCAL_DETERMINISTIC_ROUTE || route.fixtureIdentity === STOCK_TYPOS_LEAF_FIXTURE),
    'ANALYSIS_CHILD_PROFILE_REFUSED', '冻结的单元子代理配置不属于固定标准审阅。');
    requireAnalysis(describeComposition(route.kind as ExecutionRouteId, route.model, definition.promptContractDigest, options).digest === envelope.behaviorCompositionDigest,
      'ANALYSIS_CHILD_PROFILE_REFUSED', '冻结的单元子代理组合摘要不一致。');
  }
  if (envelope.webToolsBackendDigest !== undefined) {
    const backend = records['web-tools-backend'];
    const provider = records['provider-resolution-plan'] as Record<string, unknown>;
    requireAnalysis(isRecord(backend) && canonicalRecord(backend).digest === envelope.webToolsBackendDigest && canonicalJson(backend) === canonicalJson(provider.webToolsBackend),
      'ANALYSIS_RECORD_INVALID', '联网检索冻结记录与计划信封不一致。');
  }
  return records;
}

export function planDigests(host: PlanRecordsHost, taskIntentId: string, planVersion: number): Record<string, string> {
  return Object.fromEntries((host.db.prepare('SELECT component, sha256 FROM analysis_plan_records WHERE task_intent_id = ? AND plan_version = ?').all(taskIntentId, planVersion) as SqlRow[])
    .map((row) => [asString(row.component), asString(row.sha256)]));
}

/** Whether one version's Provider Resolution Plan and the next differ in the Run Budget Ceiling alone (Issue #51, S16a). */
export function providerPlansDifferOnlyIn(host: PlanRecordsHost, taskIntentId: string, priorOrdinal: number, ceiling: boolean, tools: boolean): boolean {
  const sansCeiling = (ordinal: number): string => {
    const row = host.db.prepare(
      "SELECT canonical_json FROM analysis_plan_records WHERE task_intent_id = ? AND plan_version = ? AND component = 'provider-resolution-plan'",
    ).get(taskIntentId, ordinal) as SqlRow | undefined;
    requireAnalysis(row !== undefined, 'ANALYSIS_RECORD_INVALID', '任务计划记录图不完整。');
    const record = parseCanonicalJson(asString(row.canonical_json));
    requireAnalysis(isRecord(record), 'ANALYSIS_RECORD_INVALID', '任务计划记录图不完整。');
    const { webAccess: _access, webToolsBackend: _backend, searchCredentialReference: _reference, webToolsFallback: _fallback, ...rest } = record as Record<string, unknown>;
    const kept = tools ? rest : record;
    return canonicalJson(ceiling ? { ...kept, runBudgetCeiling: null } : kept);
  };
  return sansCeiling(priorOrdinal) === sansCeiling(priorOrdinal + 1);
}
