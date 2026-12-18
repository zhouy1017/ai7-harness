// How a finished result may be updated: the actions on offer with their derived counts, the plan of one selected range,
// and an update Task as its plan shows it. Reads only.
import type { FrozenContinuation } from '../returned/continuation-plan.js';
import type { AnalysisKindDefinition } from './kind-definition.js';
import {
  BASELINE_ANALYSIS_KIND,
  type AnalysisProjection,
  type AnalysisTaskMode,
  type AnalysisReusePlanCounts,
  type BaselineAnalysisProjection,
  type BaselineAnalysisRangeOptionProjection,
  type BaselineAnalysisResultSetRevisionProjection,
  type BaselineAnalysisSelectedRange,
  type BaselineAnalysisUpdateControlsProjection,
  type BaselineAnalysisUpdateMode,
  type BaselineAnalysisUpdateProjection,
  type CoverageManifestProjection,
  type ReviewCategoryUpdateControlsProjection,
  type ReviewCategoryUpdateProjection,
} from '../../shared/protocol.js';
import { requireAnalysis } from './canonical.js';
import { deriveCoverageManifest, type ManifestBlockInput } from './coverage-manifest.js';
import type { ReusePlanPredecessor, ScopePlanPredecessor } from './reuse-plan.js';
import type { AnalysisPlanRecord, IntentFacts, LiveReading, ProgressReader, SqlRow } from './baseline-analysis-types.js';
import { SUCCESSOR_BEHAVIOR, activeRunReason, asNumber, asString, changedModeUnavailableReason, providerConsequence } from './run-state.js';
import { revisionRowById, revisionBody, planPredecessor, type RevisionHistoryHost } from './revision-history.js';
import { planVersionFacts, inspectPlanRecords, type PlanRecordsHost } from './plan-records.js';

export interface UpdateControlsHost extends RevisionHistoryHost, PlanRecordsHost {
  derivePlan(mode: AnalysisTaskMode, selectedRange: BaselineAnalysisSelectedRange | null, manifest: CoverageManifestProjection, predecessor: ReusePlanPredecessor | ScopePlanPredecessor | null, definition?: AnalysisKindDefinition, continuation?: FrozenContinuation): AnalysisPlanRecord;
  inspect(bookId: string, progress?: ProgressReader, revisionId?: string | null): AnalysisProjection;
  isInitial(mode: AnalysisTaskMode): boolean;
  liveReading(providerPlan?: BaselineAnalysisProjection['providerResolutionPlan']): LiveReading;
  readWorkingBlocks(branchId: string): ManifestBlockInput[];
}

export function updateProjection(
  host: UpdateControlsHost,
  intent: IntentFacts,
  reusePlan: AnalysisPlanRecord | null,
  reusePlanDigest: string | null,
  latest: BaselineAnalysisResultSetRevisionProjection | null,
): BaselineAnalysisUpdateProjection | ReviewCategoryUpdateProjection {
  requireAnalysis(host.carriesPlan(intent.mode) && host.isInitial(intent.mode) === (intent.predecessorRevisionId === null),
    'ANALYSIS_RECORD_INVALID', '更新任务缺少前一修订版。');
  if (intent.predecessorRevisionId === null) {
    // A range-bound first Task (Issue #417): it starts the Result Set, so what authorization must
    // re-verify is not that a predecessor is still the latest revision but that there is still none.
    return {
      mode: intent.mode,
      modeLabel: host.recordedMode(intent.mode).label,
      meaning: host.recordedMode(intent.mode).meaning,
      predecessor: null,
      predecessorCurrent: latest === null,
      selectedRange: reusePlan === null ? intent.selectedRange : reusePlan.selectedRange,
      reusePlan,
      reusePlanDigest,
    } as ReviewCategoryUpdateProjection;
  }
  const predecessorRow = revisionRowById(host, intent.predecessorRevisionId);
  const body = revisionBody(host, predecessorRow);
  const pin = body.manuscriptPin as BaselineAnalysisResultSetRevisionProjection['manuscriptPin'];
  return {
    mode: intent.mode as BaselineAnalysisUpdateMode,
    modeLabel: host.recordedMode(intent.mode).label,
    meaning: host.recordedMode(intent.mode).meaning,
    predecessor: {
      revisionId: intent.predecessorRevisionId,
      ordinal: asNumber(predecessorRow.ordinal),
      digest: asString(predecessorRow.sha256),
      manuscriptPin: { revisionLabel: pin.revisionLabel, revisionId: pin.revisionId, revisionDigest: pin.revisionDigest },
    },
    predecessorCurrent: latest !== null && latest.revisionId === intent.predecessorRevisionId && latest.digest === asString(predecessorRow.sha256),
    // The current plan version's range; the intent row keeps the range first requested.
    selectedRange: reusePlan === null ? intent.selectedRange : reusePlan.selectedRange,
    reusePlan,
    reusePlanDigest,
    // The plan is the kind's own record version, and the mode one of the kind's own update modes.
  } as BaselineAnalysisUpdateProjection | ReviewCategoryUpdateProjection;
}

/**
 * The Analysis Update Controls of a kind that declares update modes. A kind with none — the factual
 * review, whose update surfaces are S18b's and S19's — offers no control rather than an empty one,
 * so nothing claims an editor could start an update this slice cannot plan.
 */
export function updateControlsFor(
  host: UpdateControlsHost,
  bookId: string,
  revision: BaselineAnalysisResultSetRevisionProjection | null,
  activeRun: BaselineAnalysisProjection['run'] | null,
): BaselineAnalysisUpdateControlsProjection | ReviewCategoryUpdateControlsProjection | null {
  if (revision === null || host.definition.updateModes.length === 0) return null;
  return updateControls(host, bookId, revision, activeRun);
}

/**
 * The Analysis Update Controls: the preview manifest is derived over the current working blocks of
 * the primary branch (exactly what the next Task Input checkpoint would pin), and every expected
 * count is a real reuse-plan derivation against the latest revision, never an estimate. The
 * baseline kind's range options carry none: `rangePlan` derives the one the editor picks (#988).
 *
 * The controls are keyed by the kind's own update modes and offered by what each mode means to
 * read: a mode that reads only what changed is on offer once something has, a range-bound mode
 * carries one option per structural unit, and a mode that reads everything always stands. For the
 * baseline kind that is exactly the three actions it has always had, in the order it declares them.
 */
function updateControls(
  host: UpdateControlsHost,
  bookId: string,
  latest: BaselineAnalysisResultSetRevisionProjection,
  activeRun: BaselineAnalysisProjection['run'] | null,
): BaselineAnalysisUpdateControlsProjection | ReviewCategoryUpdateControlsProjection {
  const blockedByActiveRun = activeRun !== null;
  const blockedReason = blockedByActiveRun ? activeRunReason(activeRun.state, host.definition.kind, activeRun.stopReason) : null;
  const head = host.workingHead(latest.manuscriptPin.manuscriptId, bookId);
  const blocks = host.readWorkingBlocks(head.branchId);
  const preview = deriveCoverageManifest({
    bookId,
    manuscriptId: latest.manuscriptPin.manuscriptId,
    branchId: head.branchId,
    revisionId: head.currentRevisionId,
    revisionLabel: head.currentRevisionLabel,
    revisionDigest: head.currentWorkingDigest,
    blocks, ...(host.definition.windowGraphemes === undefined ? {} : { windowGraphemes: host.definition.windowGraphemes }),
  });
  const predecessor = planPredecessor(host, revisionRowById(host, latest.revisionId));
  const expected = (mode: AnalysisTaskMode, selectedRange: BaselineAnalysisSelectedRange | null): AnalysisReusePlanCounts =>
    host.derivePlan(mode, selectedRange, preview, predecessor).counts;
  const freshness = latest.freshness.state === 'stale' ? 'stale' : 'current';
  const action = (mode: AnalysisTaskMode, available: boolean, unavailableReason: string | null, counts: AnalysisReusePlanCounts | null) => ({
    mode,
    label: host.definition.mode(mode).label,
    goal: host.definition.mode(mode).goal,
    meaning: host.definition.mode(mode).meaning,
    available: available && !blockedByActiveRun,
    unavailableReason: blockedReason ?? unavailableReason,
    expected: counts,
  });
  const options = (mode: AnalysisTaskMode): BaselineAnalysisRangeOptionProjection[] => preview.units.map((unit) => ({
    unitOrdinal: unit.ordinal,
    sectionOrdinal: unit.sectionOrdinal,
    headingText: unit.headingText,
    subUnitIndex: unit.subUnitIndex,
    subUnitCount: unit.subUnitCount,
    startPosition: unit.startPosition,
    endPosition: unit.endPosition,
    graphemes: unit.graphemes,
    label: `结构段 ${unit.sectionOrdinal}${unit.headingText === null ? '' : `「${unit.headingText}」`} · 单元 ${unit.ordinal}/${preview.units.length}（${unit.subUnitIndex}/${unit.subUnitCount}）· 段落 ${unit.startPosition}–${unit.endPosition} · ${unit.graphemes} 字素`,
    expected: host.definition.kind === BASELINE_ANALYSIS_KIND ? null : expected(mode, { startPosition: unit.startPosition, endPosition: unit.endPosition }),
  }));
  const actions = Object.fromEntries(host.definition.updateModes.map((mode) => {
    const definition = host.definition.mode(mode);
    if (definition.recompute === 'changed') {
      // Something changed since the latest revision, or since the category last read a unit a range Run then left
      // unread (Issue #709): the latest revision being current says nothing about an edit made before it outside its range.
      const changed = freshness === 'stale' || ('changedUnreadUnitOrdinals' in predecessor && (predecessor.changedUnreadUnitOrdinals?.length ?? 0) > 0) ||
        (host.definition.retriesUnfinished === true && 'unreviewedUnitOrdinals' in predecessor &&
          predecessor.unitStates.some((unit) => unit.state === 'gap' && !predecessor.unreviewedUnitOrdinals.includes(unit.unitOrdinal)));
      return [mode, action(mode, changed, changed ? null : changedModeUnavailableReason(definition.label), changed ? expected(mode, null) : null)];
    }
    if (definition.recompute === 'selected-range') return [mode, { ...action(mode, true, null, null), options: options(mode) }];
    return [mode, action(mode, true, null, expected(mode, null))];
  }));
  return {
    target: {
      revisionId: latest.revisionId,
      ordinal: latest.ordinal,
      digest: latest.digest,
      manuscriptPin: { revisionLabel: latest.manuscriptPin.revisionLabel, revisionId: latest.manuscriptPin.revisionId, revisionDigest: latest.manuscriptPin.revisionDigest },
      freshness,
    },
    working: {
      branchId: head.branchId,
      revisionLabel: head.currentRevisionLabel,
      journalSequence: head.currentJournalSequence,
      workingDigest: head.currentWorkingDigest,
      totalBlocks: preview.totalBlocks,
      unitCount: preview.units.length,
      sectionCount: preview.sectionCount,
    },
    blockedByActiveRun,
    blockedReason,
    actions,
    providerConsequence: providerConsequence(host.liveReading(), preview.units.length, host.definition.mode(host.definition.initialMode).label),
    successorBehavior: SUCCESSOR_BEHAVIOR,
    // Keyed by the kind's own update modes, which is the one thing the two controls shapes differ in.
  } as BaselineAnalysisUpdateControlsProjection | ReviewCategoryUpdateControlsProjection;
}

export function coverageManifestFor(host: UpdateControlsHost, bookId: string, taskIntentId: string): CoverageManifestProjection {
  const row = host.db.prepare('SELECT * FROM analysis_task_intents WHERE task_intent_id = ? AND book_id = ? AND kind = ?')
    .get(taskIntentId, bookId, host.definition.kind) as SqlRow | undefined;
  requireAnalysis(row !== undefined, 'ANALYSIS_TASK_NOT_FOUND', '没有找到这项分析任务。');
  const version = planVersionFacts(host, taskIntentId).at(-1);
  requireAnalysis(version !== undefined, 'ANALYSIS_PLAN_MISSING', '分析计划尚未准备。');
  return inspectPlanRecords(host, taskIntentId, 'any', version.ordinal)['coverage-manifest'] as CoverageManifestProjection;
}

export function rangePlan(host: UpdateControlsHost, bookId: string, unitOrdinal: number): { selectedRange: BaselineAnalysisSelectedRange; expected: AnalysisReusePlanCounts } {
  const latest = host.inspect(bookId).resultSetRevision as BaselineAnalysisResultSetRevisionProjection | null;
  requireAnalysis(latest !== null, 'ANALYSIS_REVISION_NOT_FOUND', '还没有可更新的分析结果。');
  const head = host.workingHead(latest.manuscriptPin.manuscriptId, bookId);
  const preview = deriveCoverageManifest({ bookId, manuscriptId: latest.manuscriptPin.manuscriptId,
    branchId: head.branchId, revisionId: head.currentRevisionId, revisionLabel: head.currentRevisionLabel,
    revisionDigest: head.currentWorkingDigest, blocks: host.readWorkingBlocks(head.branchId),
    ...(host.definition.windowGraphemes === undefined ? {} : { windowGraphemes: host.definition.windowGraphemes }) });
  const unit = preview.units.find((entry) => entry.ordinal === unitOrdinal);
  requireAnalysis(unit !== undefined, 'ANALYSIS_RANGE_INVALID', '所选阅读范围已改变，请重新选择。');
  const selectedRange = { startPosition: unit.startPosition, endPosition: unit.endPosition };
  const predecessor = planPredecessor(host, revisionRowById(host, latest.revisionId));
  return { selectedRange, expected: host.derivePlan('reanalyze-range', selectedRange, preview, predecessor).counts };
}
