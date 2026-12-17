// Changing a prepared plan before its Run: the Plan Revision that records a difference from what it froze, its settlement,
// and the editor's own plan edits. Each change and the plan version it yields share one transaction.
import {
  FACTUAL_REVIEW_KIND,
  BASELINE_ANALYSIS_KIND,
  type AnalysisProjection,
  type AnalysisTaskMode,
  type AnalysisReusePlanCounts,
  type BaselineAnalysisSelectedRange,
  type CoverageManifestProjection,
  type MaterialPlanInputsProjection,
  type ModelCredentialOperationState,
  type PlanRevisionDiffEntryProjection,
} from '../../shared/protocol.js';
import { diffMaterialPlanInputs, materialPlanInputsOfComponents, reusePlanCountsDiffEntry, sameMaterialPlanInputs } from './plan-boundary.js';
import { randomUUID } from 'node:crypto';
import { PLAN_CEILING_LAUNCH_REASON, canonicalPlanEdits, planEditCeiling, planEditAssuranceLevel, planEditDiff } from './plan-edits.js';
import { canonicalJson, canonicalRecord, isRecord, requireAnalysis } from './canonical.js';
import type { AnalysisTaskAttentionReading } from '../global-attention.js';
import type { IntentFacts, ManuscriptCheckpointBinding, PlanVersionFacts, SqlRow } from './baseline-analysis-types.js';
import { FACTUAL_POLICY_MINIMUM_REASON, asNumber, asString, launchSetsCeilingOf, levelBelowPolicyMinimum, transact } from './run-state.js';
import { revisionRows, planPredecessor, type RevisionHistoryHost } from './revision-history.js';
import { planVersionFacts, planVersionEdits, planRecords, planDigests, providerPlansDifferOnlyIn, planRevisionProjections, type PlanRecordsHost } from './plan-records.js';
import { currentMaterialInputs, bindsConnection, type MaterialPlanInputsHost } from './material-plan-inputs.js';
import { writePlanVersion, type PlanFreezingHost } from './plan-freezing.js';

export interface PlanRevisionsHost extends RevisionHistoryHost, PlanRecordsHost, MaterialPlanInputsHost, PlanFreezingHost {
  intentFacts(row: SqlRow): IntentFacts;
  latestIntentRow(bookId: string): SqlRow | undefined;
}

/** The reuse-plan counts a version would derive for the given range against the latest revision; `null` for a mode that carries no plan. */
function reusePlanCountsFor(host: PlanRevisionsHost, bookId: string, mode: AnalysisTaskMode, manifest: CoverageManifestProjection, selectedRange: BaselineAnalysisSelectedRange | null): AnalysisReusePlanCounts | null {
  if (!host.carriesPlan(mode)) return null;
  const latestRow = host.isInitial(mode) ? undefined : revisionRows(host, bookId).at(-1);
  if (latestRow === undefined && !host.isInitial(mode)) return null;
  return host.derivePlan(
    mode,
    host.definition.mode(mode).rangeBound ? selectedRange : null,
    manifest,
    latestRow === undefined ? null : planPredecessor(host, latestRow),
  ).counts;
}

/**
 * One immutable Plan Revision row. `supersedes` names the pending revisions on the same prior
 * version this one settles and `revert` marks the way back to the frozen inputs; both are omitted
 * when they do not apply, so an ordinary drift row keeps exactly the canonical bytes it has always
 * had and no existing row is touched to record either fact (Issue #281).
 */
function insertPlanRevision(host: PlanRevisionsHost, input: {
  taskIntentId: string;
  prior: PlanVersionFacts;
  priorInputs: MaterialPlanInputsProjection;
  proposed: MaterialPlanInputsProjection;
  diff: ReadonlyArray<PlanRevisionDiffEntryProjection>;
  trigger: 'prepare' | 'inspect' | 'reconfirm' | 'plan-edit';
  instant: string;
  supersedes?: ReadonlyArray<string>;
  revert?: true;
  /** Who made an edit (Issue #419, PLAN-011): the editor, recorded with the time. */
  actor?: 'editor';
}): string {
  const planRevisionId = randomUUID();
  const supersedes = input.supersedes === undefined || input.supersedes.length === 0 ? undefined : [...input.supersedes];
  const record = canonicalRecord({
    planRevisionId,
    taskIntentId: input.taskIntentId,
    priorPlanVersionId: input.prior.planVersionId,
    priorOrdinal: input.prior.ordinal,
    trigger: input.trigger,
    detectedAt: input.instant,
    prior: input.priorInputs,
    proposed: input.proposed,
    diff: input.diff,
    supersedes,
    revert: input.revert,
    actor: input.actor,
  });
  host.db.prepare(
    `INSERT INTO analysis_plan_revisions(plan_revision_id, task_intent_id, prior_plan_version_id, prior_ordinal, trigger_kind, detected_at, canonical_json, sha256)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(planRevisionId, input.taskIntentId, input.prior.planVersionId, input.prior.ordinal, input.trigger, input.instant, record.json, record.digest);
  return planRevisionId;
}

/**
 * A prepared, unauthorized Task prepared again (Issue #48). The same material inputs return the
 * frozen plan. Different inputs — a different `重新分析所选范围` range, or durable-state drift of the
 * Provider Binding, artifact pin, ceiling, category, or outcome — record one pending Plan Revision
 * with its field-level diff and the derived reuse-plan counts; the prepared version is thereby
 * superseded and cannot be authorized. `重新确认计划` (`reconfirm`) resolves the pending revision — or
 * records the live drift as one — and writes the next plan version on the same Task Intent.
 *
 * There is also a way back (Issue #281). Proposing the inputs the frozen version already holds — by
 * preparing again at them, or by reconfirming while they stand — records the revert as its own
 * append-only revision, settles the pending one, and restores the start action on the version that
 * was never replaced. No plan version is written for a revert: its envelope would repeat the frozen
 * one, and a plan version's envelope digest is unique. A second differing proposal settles the first
 * the same way, so at most one revision is ever pending on a version.
 */
export function revisePreparedPlan(
  host: PlanRevisionsHost,
  bookId: string,
  intent: IntentFacts,
  existing: AnalysisProjection,
  requestedRange: BaselineAnalysisSelectedRange | null,
  reconfirm: boolean,
): AnalysisProjection {
  const current = planVersionFacts(host, intent.taskIntentId).at(-1);
  requireAnalysis(current !== undefined && existing.planVersion !== null && existing.coverageManifest !== null, 'ANALYSIS_RECORD_INVALID', '任务计划缺少计划版本。');
  const stored = existing.planVersion.materialInputs;
  const pending = existing.planRevision;
  const instant = new Date().toISOString();
  const manifest = existing.coverageManifest;
  const proposed = currentMaterialInputs(host, bookId, intent.mode, requestedRange, manifest.units.length,
    planEditCeiling(planVersionEdits(host, intent.taskIntentId, current.ordinal)), undefined, intent.backgroundRunBudgetCeiling);
  const storedCounts = existing.update?.reusePlan?.counts ?? null;
  const countsFor = (inputs: MaterialPlanInputsProjection): AnalysisReusePlanCounts | null =>
    reusePlanCountsFor(host, bookId, intent.mode, manifest, inputs.selectedRange);
  const withDerived = (
    entries: PlanRevisionDiffEntryProjection[],
    priorCounts: AnalysisReusePlanCounts | null,
    proposedCounts: AnalysisReusePlanCounts | null,
  ): PlanRevisionDiffEntryProjection[] => {
    const derived = priorCounts === null || proposedCounts === null ? null : reusePlanCountsDiffEntry(priorCounts, proposedCounts);
    return derived === null ? entries : [...entries, derived];
  };
  const diffFor = (): PlanRevisionDiffEntryProjection[] =>
    withDerived(diffMaterialPlanInputs(stored, proposed), storedCounts, countsFor(proposed));
  // The pending revisions this proposal settles: every one still waiting on the frozen version.
  const pendingIds = existing.planRevisions
    .filter((entry) => entry.state === 'pending' && entry.planRevisionId !== null && entry.priorPlanVersionId === current.planVersionId)
    .map((entry) => entry.planRevisionId!);
  // The way back: the proposal restates the frozen version's own inputs while a revision is pending.
  // The record reads from the abandoned proposal back to what stands, which is what the editor sees.
  const insertRevert = (trigger: 'prepare' | 'reconfirm'): void => {
    const abandoned = pending!.proposed;
    const diff = withDerived(diffMaterialPlanInputs(abandoned, proposed), countsFor(abandoned), storedCounts);
    transact(host.db, () => insertPlanRevision(host, {
      taskIntentId: intent.taskIntentId, prior: current, priorInputs: abandoned, proposed, diff, trigger, instant, supersedes: pendingIds, revert: true,
    }));
  };
  if (!reconfirm) {
    if (sameMaterialPlanInputs(stored, proposed)) {
      if (pending === null || pendingIds.length === 0) return existing;
      insertRevert('prepare');
      return host.inspect(bookId);
    }
    if (pending !== null && pending.planRevisionId !== null && sameMaterialPlanInputs(pending.proposed, proposed)) return existing;
    const diff = diffFor();
    requireAnalysis(!diff.some((entry) => entry.field === 'predecessorRevision'), 'ANALYSIS_PREDECESSOR_DRIFT',
      '该任务的前一修订版已不再是结果集的最新修订版；请基于最新修订版重新准备更新。');
    transact(host.db, () => insertPlanRevision(host, {
      taskIntentId: intent.taskIntentId, prior: current, priorInputs: stored, proposed, diff, trigger: 'prepare', instant, supersedes: pendingIds,
    }));
    return host.inspect(bookId);
  }
  requireAnalysis(pending !== null, 'ANALYSIS_PLAN_REVISION_ABSENT', '当前计划没有待重新确认的计划修订。');
  requireAnalysis(existing.actions.canReconfirmPlan, 'ANALYSIS_PREDECESSOR_DRIFT', '该任务的前一修订版已不再是结果集的最新修订版；请基于最新修订版重新准备更新。');
  if (pendingIds.length > 0 && sameMaterialPlanInputs(stored, proposed)) {
    insertRevert('reconfirm');
    return host.inspect(bookId);
  }
  requireAnalysis(sameMaterialPlanInputs(pending.proposed, proposed), 'ANALYSIS_PLAN_REVISION_STALE', '计划修订已过期；请重新查看计划修订后再确认。');
  const checkpointRow = host.db.prepare('SELECT * FROM analysis_task_input_checkpoints WHERE task_intent_id = ?').get(intent.taskIntentId) as SqlRow | undefined;
  requireAnalysis(checkpointRow !== undefined, 'ANALYSIS_RECORD_INVALID', '任务输入固定点缺失。');
  const checkpoint: ManuscriptCheckpointBinding = {
    bookId,
    manuscriptId: asString(checkpointRow.manuscript_id),
    branchId: asString(checkpointRow.branch_id),
    revisionId: asString(checkpointRow.revision_id),
    revisionLabel: asString(checkpointRow.revision_label),
    revisionDigest: asString(checkpointRow.revision_digest),
    journalSequence: asNumber(checkpointRow.journal_sequence),
    createdForDirtyJournal: asNumber(checkpointRow.created_for_dirty_journal) === 1,
  };
  transact(host.db, () => {
    // A live drift has no stored row yet: recording it here names `inspect`, the read that detected
    // it, rather than the reconfirmation that is settling it (Issue #281).
    const planRevisionId = pending.planRevisionId ??
      insertPlanRevision(host, { taskIntentId: intent.taskIntentId, prior: current, priorInputs: stored, proposed, diff: diffFor(), trigger: 'inspect', instant });
    writePlanVersion(host, {
      intent,
      checkpoint,
      checkpointDigest: asString(checkpointRow.sha256),
      ordinal: current.ordinal + 1,
      selectedRange: proposed.selectedRange,
      planRevisionId,
      instant,
      // What the editor left out stays out: the new version answers the key-content change, not the edit.
      edits: planVersionEdits(host, intent.taskIntentId, current.ordinal),
    });
  });
  return host.inspect(bookId);
}

export function editPlan(
  host: PlanRevisionsHost,
  bookId: string,
  input: {
    taskIntentId: string;
    planEnvelopeDigest: string;
    removedSteps: unknown;
    disallowedAdaptations: unknown;
    askFirstAdaptations?: unknown;
    runBudgetCeiling?: unknown;
    evidenceAssuranceLevel?: unknown;
  },
): AnalysisProjection {
  const existing = host.inspect(bookId);
  const intentRow = host.latestIntentRow(bookId);
  requireAnalysis(intentRow !== undefined && existing.taskIntent !== null && existing.taskIntent.taskIntentId === input.taskIntentId,
    'ANALYSIS_PLAN_EDIT_STALE', '这项任务已不是这本书当前的任务；请重新打开它的计划。');
  const intent = host.intentFacts(intentRow);
  requireAnalysis(existing.authorization === null && existing.state === 'prepared',
    'ANALYSIS_PLAN_EDIT_STARTED', '任务已经开始，计划不能再改。');
  requireAnalysis(existing.planRevision === null, 'ANALYSIS_PLAN_REVISION_PENDING', '计划的关键内容已变化：先重新确认计划，你的改动会保留。');
  requireAnalysis(existing.planEnvelope !== null && existing.planEnvelope.digest === input.planEnvelopeDigest && existing.planVersion !== null,
    'ANALYSIS_PLAN_EDIT_STALE', '计划已经变了；请重新查看计划后再修改。');
  // The Evidence Assurance Level is a factual-review Task's term alone (Issue #901); left out, the version keeps its own.
  requireAnalysis(input.evidenceAssuranceLevel === undefined || host.definition.kind === FACTUAL_REVIEW_KIND,
    'ANALYSIS_PLAN_EDIT_INVALID', '只有事实核查任务有证据保证级别。');
  const next = canonicalPlanEdits({ ...input, evidenceAssuranceLevel: input.evidenceAssuranceLevel ?? existing.planVersion?.edits.evidenceAssuranceLevel }, host.definition.structuredOnly === true ? Number.MAX_SAFE_INTEGER : undefined);
  requireAnalysis(next !== null, 'ANALYSIS_PLAN_EDIT_INVALID', '这项修改不在这份计划可以改的范围内。');
  if (isRecord(intent.record.factualDecision)) requireAnalysis(planEditAssuranceLevel(next) === intent.record.factualDecision.level || planEditAssuranceLevel(next) === 'strict',
    'ANALYSIS_PLAN_EDIT_INVALID', '补充核查不能降低编辑决定要求的核查级别。');
  requireAnalysis(!levelBelowPolicyMinimum(planEditAssuranceLevel(next)), 'ANALYSIS_PLAN_EDIT_INVALID', FACTUAL_POLICY_MINIMUM_REASON);
  requireAnalysis(host.definition.assurance !== null || next.removedSteps.length === 0,
    'ANALYSIS_PLAN_EDIT_INVALID', '这项任务没有核对与抽检步骤，不能修改该步骤。');
  requireAnalysis(host.definition.kind === BASELINE_ANALYSIS_KIND || (next.askFirstAdaptations ?? []).length === 0,
    'ANALYSIS_PLAN_EDIT_INVALID', '这项任务暂不能把安全重试改成先问你。');
  requireAnalysis(!launchSetsCeilingOf(host.launch.live) || next.runBudgetCeiling === undefined, 'ANALYSIS_PLAN_EDIT_INVALID', PLAN_CEILING_LAUNCH_REASON);
  const current = planVersionFacts(host, intent.taskIntentId).at(-1);
  requireAnalysis(current !== undefined && current.ordinal === existing.planVersion.ordinal, 'ANALYSIS_RECORD_INVALID', '任务计划缺少计划版本。');
  const prior = planVersionEdits(host, intent.taskIntentId, current.ordinal);
  const diff = planEditDiff(prior, next);
  requireAnalysis(diff.length > 0, 'ANALYSIS_PLAN_EDIT_UNCHANGED', '计划没有改动。');
  const checkpointRow = host.db.prepare('SELECT * FROM analysis_task_input_checkpoints WHERE task_intent_id = ?').get(intent.taskIntentId) as SqlRow | undefined;
  requireAnalysis(checkpointRow !== undefined, 'ANALYSIS_RECORD_INVALID', '任务输入固定点缺失。');
  const checkpoint: ManuscriptCheckpointBinding = {
    bookId,
    manuscriptId: asString(checkpointRow.manuscript_id),
    branchId: asString(checkpointRow.branch_id),
    revisionId: asString(checkpointRow.revision_id),
    revisionLabel: asString(checkpointRow.revision_label),
    revisionDigest: asString(checkpointRow.revision_digest),
    journalSequence: asNumber(checkpointRow.journal_sequence),
    createdForDirtyJournal: asNumber(checkpointRow.created_for_dirty_journal) === 1,
  };
  const stored = existing.planVersion.materialInputs;
  // The connection's credential readiness is not key content: it may change after the plan froze, and the version an
  // edit writes keeps the one the edited version froze, so only the execution plan and the envelope differ.
  const priorProvider = planRecords(host, intent.taskIntentId, intent.mode, current.ordinal)['provider-resolution-plan'] as
    { remoteBinding: { credentialReadiness: ModelCredentialOperationState } };
  // The ceiling is a material input: the version this edit yields proposes the editor's (Issue #51, S16a).
  const proposed: MaterialPlanInputsProjection = { ...stored, runBudgetCeiling: !launchSetsCeilingOf(host.launch.live) ? planEditCeiling(next) : stored.runBudgetCeiling };
  const ceilingMoved = canonicalJson(stored.runBudgetCeiling) !== canonicalJson(proposed.runBudgetCeiling);
  const instant = new Date().toISOString();
  transact(host.db, () => {
    const planRevisionId = insertPlanRevision(host, {
      taskIntentId: intent.taskIntentId, prior: current, priorInputs: stored, proposed, diff, trigger: 'plan-edit', instant, actor: 'editor',
    });
    writePlanVersion(host, {
      intent,
      checkpoint,
      checkpointDigest: asString(checkpointRow.sha256),
      ordinal: current.ordinal + 1,
      selectedRange: stored.selectedRange,
      planRevisionId,
      instant,
      edits: next,
      credentialReadiness: priorProvider.remoteBinding.credentialReadiness,
    });
    const before = planDigests(host, intent.taskIntentId, current.ordinal);
    const after = planDigests(host, intent.taskIntentId, current.ordinal + 1);
    // A ceiling the editor moved moves the Provider Resolution Plan too — in that one field, and nothing else. A factual
    // Task's Evidence Assurance Level (Issue #901) moves its research declaration: the web tools backend the plan freezes and
    // the provider plan's naming of it, and nothing else.
    const levelMoved = planEditAssuranceLevel(prior) !== planEditAssuranceLevel(next);
    const providerMoved = (ceilingMoved || levelMoved) && !providerPlansDifferOnlyIn(host, intent.taskIntentId, current.ordinal, ceilingMoved, levelMoved);
    const moved = Object.keys({ ...before, ...after }).filter((component) =>
      component !== 'execution-plan' && component !== 'plan-envelope' && before[component] !== after[component] &&
      (component !== 'web-tools-backend' || !levelMoved) &&
      (component !== 'provider-resolution-plan' || !(ceilingMoved || levelMoved) || providerMoved));
    requireAnalysis(moved.length === 0, 'ANALYSIS_PLAN_EDIT_STALE', '这份计划准备之后，执行它的路由或所用工序已经变了；请重新准备这项任务再修改。');
  });
  return host.inspect(bookId);
}

/**
 * A prepared Task's pending Plan Revision, as `inspect` finds it: the latest stored one still pending on
 * the current version, else a live difference between the version's frozen material inputs and durable
 * state now. `null` when the plan stands, and when the only way on is a new Task — a difference in the
 * predecessor revision, which no reconfirmation settles (`canReconfirmPlan` is false for it).
 */
export function pendingPlanRevision(host: PlanRevisionsHost, intentRow: SqlRow): AnalysisTaskAttentionReading['planRevision'] {
  const intent = host.intentFacts(intentRow);
  const versions = planVersionFacts(host, intent.taskIntentId);
  const current = versions.at(-1);
  requireAnalysis(current !== undefined, 'ANALYSIS_RECORD_INVALID', '任务计划缺少计划版本。');
  const stored = planRevisionProjections(host, intent.taskIntentId, versions)
    .filter((entry) => entry.state === 'pending' && entry.priorPlanVersionId === current.planVersionId).at(-1);
  let revision: { planRevisionId: string | null; at: string; changedFields: ReadonlyArray<string> } | null = stored === undefined
    ? null
    : { planRevisionId: stored.planRevisionId, at: stored.detectedAt ?? current.createdAt, changedFields: stored.changedFields };
  if (revision === null && bindsConnection(host)) {
    const plan = planRecords(host, intent.taskIntentId, intent.mode, current.ordinal);
    const manifest = plan['coverage-manifest'] as CoverageManifestProjection;
    const frozen = materialPlanInputsOfComponents(plan, intent.record);
    const diff = diffMaterialPlanInputs(frozen, currentMaterialInputs(host, intent.bookId, intent.mode, frozen.selectedRange, manifest.units.length,
      planEditCeiling(planVersionEdits(host, intent.taskIntentId, current.ordinal)), undefined, intent.backgroundRunBudgetCeiling));
    revision = diff.length === 0 ? null : { planRevisionId: null, at: current.createdAt, changedFields: diff.map((entry) => entry.field) };
  }
  if (revision === null || revision.changedFields.includes('predecessorRevision')) return null;
  return { ...revision, priorOrdinal: current.ordinal };
}
