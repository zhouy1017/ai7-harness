import type {
  AnalysisKindId,
  AnalysisReusePlanCounts,
  AnalysisReusePlanPredecessorUnitProjection,
  AnalysisReusePlanProjection,
  AnalysisReusePlanUnitProjection,
  AnalysisTaskMode,
  BaselineAnalysisSelectedRange,
  BaselineAnalysisUpdateMode,
  CoverageManifestProjection,
  ReviewScopePlanCounts,
  ReviewScopePlanProjection,
  ReviewScopePlanUnitProjection,
} from '../../shared/protocol.js';
import { canonicalRecord, requireAnalysis } from './canonical.js';
import { unitContentKeys } from './coverage-manifest.js';
import { BASELINE_ANALYSIS_CONTRACT_VERSION } from './identity.js';

/**
 * The deterministic reuse plan of one update Task: which units of the new Coverage Manifest reuse a
 * predecessor unit result and which are recomputed, and what became of every predecessor unit.
 *
 * Compatibility is content-exact and position-independent: a predecessor unit result serves a new
 * unit only when the predecessor unit closed (a gap is never reused), the predecessor revision was
 * produced under the same contract version, and the two units share the {@link unitContentKeys} key
 * (own block digests and overlap block digests, in order). Ordinal and position may differ; the
 * lineage remaps them. Every new unit is classified exactly once as `reused` or `recomputed`; every
 * predecessor unit is exactly once `reused` (by a successor), `bypassed` (compatible, but the mode
 * bypassed it), or `invalidated` (no compatible successor). The same inputs always yield the same
 * canonical plan and digest, which preparation records and execution re-derives.
 */
export const REUSE_PLAN_SCHEMA = 'ai7.baseline-manuscript-analysis.reuse-plan/1' as const;

export interface ReusePlanPredecessor {
  readonly revisionId: string;
  readonly ordinal: number;
  readonly digest: string;
  readonly contractVersion: string;
  readonly coverageManifestDigest: string;
  readonly manifest: CoverageManifestProjection;
  readonly unitStates: ReadonlyArray<{ readonly unitOrdinal: number; readonly state: 'closed' | 'gap' }>;
}

export interface ReusePlanInput {
  readonly procedureCompatible?: boolean;
  readonly mode: BaselineAnalysisUpdateMode;
  readonly selectedRange: BaselineAnalysisSelectedRange | null;
  readonly manifest: CoverageManifestProjection;
  readonly predecessor: ReusePlanPredecessor;
}

/** A selected range is an explicit editor choice over exact block positions of the Task Input revision. */
export function requireSelectedRange(range: BaselineAnalysisSelectedRange | null, totalBlocks: number): BaselineAnalysisSelectedRange {
  requireAnalysis(range !== null && Number.isSafeInteger(range.startPosition) && Number.isSafeInteger(range.endPosition) &&
    range.startPosition >= 1 && range.endPosition >= range.startPosition && range.endPosition <= totalBlocks,
  'ANALYSIS_SELECTED_RANGE_INVALID', '所选内容块范围不在任务输入修订版之内。');
  return { startPosition: range.startPosition, endPosition: range.endPosition };
}

/**
 * The units `重新分析所选范围` recomputes: every unit whose own range intersects the selected block
 * range, plus every unit whose overlap context comes from one of those units.
 */
export function selectedRangeClosure(manifest: CoverageManifestProjection, range: BaselineAnalysisSelectedRange): Set<number> {
  const intersecting = new Set<number>();
  for (const unit of manifest.units) {
    if (unit.endPosition >= range.startPosition && unit.startPosition <= range.endPosition) intersecting.add(unit.ordinal);
  }
  const closure = new Set(intersecting);
  for (const unit of manifest.units) {
    if (unit.overlapBlockIds.length === 0) continue;
    const source = manifest.units.find((candidate) => intersecting.has(candidate.ordinal) &&
      unit.overlapBlockIds.every((blockId) => candidate.blockIds.includes(blockId)));
    if (source !== undefined) closure.add(unit.ordinal);
  }
  return closure;
}

export function deriveReusePlan(input: ReusePlanInput): AnalysisReusePlanProjection {
  const { mode, manifest, predecessor } = input;
  const selectedRange = mode === 'reanalyze-range' ? requireSelectedRange(input.selectedRange, manifest.totalBlocks) : null;
  requireAnalysis(mode !== 'reanalyze-range' || input.selectedRange !== null, 'ANALYSIS_SELECTED_RANGE_INVALID', '重新分析所选范围需要一个明确的内容块范围。');
  requireAnalysis(mode === 'reanalyze-range' || input.selectedRange === null, 'ANALYSIS_SELECTED_RANGE_INVALID', '只有重新分析所选范围可以携带内容块范围。');
  const states = new Map(predecessor.unitStates.map((unit) => [unit.unitOrdinal, unit.state] as const));
  requireAnalysis(predecessor.manifest.units.every((unit) => states.has(unit.ordinal)) && states.size === predecessor.manifest.units.length,
    'ANALYSIS_RECORD_INVALID', '前一修订版的单元结果与其覆盖清单不一致。');
  const contractCompatible = input.procedureCompatible !== false && predecessor.contractVersion === BASELINE_ANALYSIS_CONTRACT_VERSION;
  const newKeys = unitContentKeys(manifest);
  const predecessorKeys = unitContentKeys(predecessor.manifest);
  const closedByKey = new Map<string, number[]>();
  const gapKeys = new Set<string>();
  predecessor.manifest.units.forEach((unit, index) => {
    const key = predecessorKeys[index]!;
    if (states.get(unit.ordinal) === 'closed') closedByKey.set(key, [...(closedByKey.get(key) ?? []), unit.ordinal]);
    else gapKeys.add(key);
  });
  const closure = selectedRange === null ? new Set<number>() : selectedRangeClosure(manifest, selectedRange);
  const consumed = new Map<number, { disposition: 'reused' | 'bypassed'; successorUnitOrdinal: number }>();
  const units: AnalysisReusePlanUnitProjection[] = manifest.units.map((unit, index) => {
    const contentKey = newKeys[index]!;
    const candidates = contractCompatible ? (closedByKey.get(contentKey) ?? []) : [];
    const candidate = candidates.find((ordinal) => !consumed.has(ordinal)) ?? null;
    const base = { unitOrdinal: unit.ordinal, startPosition: unit.startPosition, endPosition: unit.endPosition, contentKey };
    const bypassed: 'bypassed-whole-book' | 'bypassed-selected-range' | null = mode === 'reanalyze-book'
      ? 'bypassed-whole-book'
      : mode === 'reanalyze-range' && closure.has(unit.ordinal) ? 'bypassed-selected-range' : null;
    if (candidate !== null) {
      consumed.set(candidate, { disposition: bypassed === null ? 'reused' : 'bypassed', successorUnitOrdinal: unit.ordinal });
      if (bypassed === null) {
        return { ...base, disposition: 'reused', reason: 'compatible', reusedFrom: { revisionId: predecessor.revisionId, revisionOrdinal: predecessor.ordinal, unitOrdinal: candidate } };
      }
      return { ...base, disposition: 'recomputed', reason: bypassed, reusedFrom: null };
    }
    const reason: AnalysisReusePlanUnitProjection['reason'] = bypassed !== null
      ? bypassed
      : !contractCompatible ? 'contract-version-mismatch'
        : gapKeys.has(contentKey) ? 'predecessor-gap' : 'no-compatible-predecessor';
    return { ...base, disposition: 'recomputed', reason, reusedFrom: null };
  });
  const predecessorUnits: AnalysisReusePlanPredecessorUnitProjection[] = predecessor.manifest.units.map((unit) => {
    const use = consumed.get(unit.ordinal);
    return {
      unitOrdinal: unit.ordinal,
      state: states.get(unit.ordinal)!,
      disposition: use === undefined ? 'invalidated' : use.disposition,
      successorUnitOrdinal: use === undefined ? null : use.successorUnitOrdinal,
    };
  });
  const counts: AnalysisReusePlanCounts = {
    reused: units.filter((unit) => unit.disposition === 'reused').length,
    recomputed: units.filter((unit) => unit.disposition === 'recomputed').length,
    invalidated: predecessorUnits.filter((unit) => unit.disposition === 'invalidated').length,
    bypassed: predecessorUnits.filter((unit) => unit.disposition === 'bypassed').length,
  };
  return {
    schema: REUSE_PLAN_SCHEMA,
    mode,
    contractVersion: BASELINE_ANALYSIS_CONTRACT_VERSION,
    predecessor: {
      revisionId: predecessor.revisionId,
      ordinal: predecessor.ordinal,
      digest: predecessor.digest,
      contractVersion: predecessor.contractVersion,
      coverageManifestDigest: predecessor.coverageManifestDigest,
      unitCount: predecessor.manifest.units.length,
    },
    coverageManifestDigest: manifest.digest,
    selectedRange,
    recomputeClosure: Array.from(closure).sort((left, right) => left - right),
    units,
    predecessorUnits,
    counts,
  };
}

/** Canonical JSON and digest of a plan; what the `reuse-plan` plan component stores and the envelope pins. */
export function reusePlanRecord(plan: AnalysisReusePlanProjection | ReviewScopePlanProjection): { json: string; digest: string } {
  return canonicalRecord(plan);
}

// ---- the scope plan of a kind that leaves out-of-scope units unreviewed (Issue #417) ---------------

/**
 * The second record version of the reuse plan, written only for a kind whose definition declares
 * `outOfScope: 'leave-unreviewed'` — a review category. `deriveReusePlan` above is untouched and stays
 * the baseline kind's alone, so every `/1` record, and every digest J-04 derives from one, keeps its
 * bytes; this derivation shares the compatibility key, the range closure and the range check with it
 * and differs in exactly four ways.
 *
 * A third disposition. A new unit outside the mode's scope that no compatible closed predecessor unit
 * serves is `unreviewed` (`out-of-scope`): it is never dispatched, and the Run settles it as an
 * `out-of-scope` gap. The baseline recomputes such a unit, because a baseline revision always covers
 * the whole manuscript; a review must not, or 选章 would silently send other chapters. One whose last
 * read failed is `unreviewed` too, but with `predecessor-gap` (Issue #716): the Run carries it as the
 * lost gap it is ({@link CARRIED_GAP_REASON}), never as out of scope.
 *
 * A predecessor that may be absent. A first review of one range has none, which is what lets
 * chapter-by-chapter work start without a whole-book Run: every unit in the range's closure is
 * `recomputed` (`selected-range` — there is nothing to bypass) and every other unit is `unreviewed`.
 *
 * `changed` means changed. A unit whose content key matches a predecessor unit that was itself left
 * unreviewed has not changed since the predecessor saw it; it was never reviewed, and `只审改动过的章`
 * leaves it that way rather than quietly widening to every chapter nobody has asked about yet. A unit
 * whose predecessor failed is still retried, exactly as the baseline retries a predecessor gap. And
 * `changed` is measured per unit from the latest revision that read it (Issue #709): a unit a range Run
 * left unreviewed after its words changed — since an earlier Run read its place, or since they stood
 * unread there — is read again, never carried as unchanged because the range Run saw it last
 * (`changedUnreadUnitOrdinals`).
 *
 * Review v2 compares the framework version and the semantic category configuration identity, independent
 * of the prompt-byte digest that keys fixtures and caches. A changed clause or guideline version still
 * invalidates reuse. Historical v1 plans keep their schema-digest compatibility rule.
 */
export const SCOPE_PLAN_SCHEMA = 'ai7.analysis.reuse-plan/2' as const;

/** The exact reason of every `out-of-scope` gap, as an editor reads it. */
export const OUT_OF_SCOPE_GAP_REASON = '不在本次审阅范围内' as const;

/**
 * The reason of a gap a range Run carries (Issue #716): a unit outside its range whose last read failed. It is the gap it
 * was, never relabelled out of scope, so coverage keeps counting it and 只审改动过的章 retries it.
 *
 * A failed unit the editor then edits is carried no further, by design (Issue #727 item 4): its new content key matches
 * neither a closed nor a failed predecessor unit, so the next range Run labels it `out-of-scope` and the unread-changes walk
 * flags it changed — the row reads 需复审 instead of 「1 处缺口」, and 只审改动过的章 reads it (content-key matching, #711 P3-1).
 * The promise is kept through that path; the label's drop is not a regression.
 */
export const CARRIED_GAP_REASON = '上一次读这个单元没有成功；它不在本次审阅范围内，仍记为缺口，只审改动过的章或下一次覆盖它的审阅会重审。' as const;

export interface ScopePlanPredecessor extends ReusePlanPredecessor {
  /** The schema digest the predecessor revision pinned: the frozen category contract its units were read under. */
  readonly schemaDigest: string;
  readonly categoryConfigurationIdentity?: string;
  /** The predecessor units that were left unreviewed rather than lost: `out-of-scope` gaps. */
  readonly unreviewedUnitOrdinals: ReadonlyArray<number>;
  /**
   * Of {@link unreviewedUnitOrdinals}, the units left unreviewed although they changed since the category last read them
   * (Issue #709): a range Run — 选章 or 当前选区 — leaves every unit outside its range unreviewed, the unit an edit outside the
   * chosen chapters changed as well as the chapter nobody has asked about yet. `changed` is measured per unit from the latest
   * revision that read it (`walkUnreadChanges`), so these are read again. A unit whose words no Run of the chain has read —
   * a read that failed, or ran under another category contract, is no read — stays unreviewed until it is edited. Absent
   * reads as none.
   */
  readonly changedUnreadUnitOrdinals?: ReadonlyArray<number>;
}

export interface ScopePlanInput {
  /** Only the returned review's frozen whole-manuscript task, never an IPC scope or a range. */
  readonly continuation?: ContinuationScope;
  readonly procedureCompatible?: boolean;
  readonly kind: AnalysisKindId;
  readonly contractVersion: string;
  readonly schemaDigest: string;
  readonly categoryConfigurationIdentity?: string;
  readonly mode: AnalysisTaskMode;
  /** What the mode means to read, from the kind's own mode table. */
  readonly recompute: 'everything' | 'changed' | 'selected-range';
  readonly selectedRange: BaselineAnalysisSelectedRange | null;
  readonly manifest: CoverageManifestProjection;
  /** `null` exactly for a mode that starts the Result Set. */
  readonly predecessor: ScopePlanPredecessor | null;
}

export interface ContinuationScope {
  readonly source: string | null;
  /** New paragraph positions which must be read again even if the unit's words are unchanged. */
  readonly affected: readonly number[];
}

export function deriveScopePlan(input: ScopePlanInput): ReviewScopePlanProjection {
  const { mode, recompute, manifest, predecessor } = input;
  const continuation = mode === 'review-again' && recompute === 'everything' ? input.continuation : undefined;
  const affected = new Set(continuation?.affected);
  const returned = continuation !== undefined && continuation.source === predecessor?.revisionId;
  const rangeBound = recompute === 'selected-range';
  requireAnalysis(!rangeBound || input.selectedRange !== null, 'ANALYSIS_SELECTED_RANGE_INVALID', '所选范围审阅需要一个明确的内容块范围。');
  requireAnalysis(rangeBound || input.selectedRange === null, 'ANALYSIS_SELECTED_RANGE_INVALID', '只有所选范围审阅可以携带内容块范围。');
  // A plan with no predecessor is a first range review and nothing else: a whole first review carries
  // no plan at all, and `changed` has nothing to have changed from.
  requireAnalysis(predecessor !== null || rangeBound, 'ANALYSIS_RECORD_INVALID', '没有前一修订版的审阅计划只能是所选范围审阅。');
  const selectedRange = rangeBound ? requireSelectedRange(input.selectedRange, manifest.totalBlocks) : null;
  const states = new Map((predecessor?.unitStates ?? []).map((unit) => [unit.unitOrdinal, unit.state] as const));
  requireAnalysis(predecessor === null ||
    (predecessor.manifest.units.every((unit) => states.has(unit.ordinal)) && states.size === predecessor.manifest.units.length),
  'ANALYSIS_RECORD_INVALID', '前一修订版的单元结果与其覆盖清单不一致。');
  const contractCompatible = input.procedureCompatible !== false && predecessor !== null &&
    predecessor.contractVersion === input.contractVersion &&
    (input.kind.startsWith('editorial-review/')
      ? (predecessor.categoryConfigurationIdentity ?? predecessor.schemaDigest) === (input.categoryConfigurationIdentity ?? input.schemaDigest)
      : predecessor.schemaDigest === input.schemaDigest);
  const newKeys = unitContentKeys(manifest);
  const closedByKey = new Map<string, number[]>();
  const failedKeys = new Set<string>();
  const unreviewedKeys = new Set<string>();
  const changedUnreadKeys = new Set<string>();
  if (predecessor !== null) {
    const unreviewed = new Set(predecessor.unreviewedUnitOrdinals);
    const changedUnread = new Set(predecessor.changedUnreadUnitOrdinals ?? []);
    requireAnalysis([...changedUnread].every((ordinal) => unreviewed.has(ordinal)), 'ANALYSIS_RECORD_INVALID', '前一修订版的未读改动不在其未审单元之中。');
    const predecessorKeys = unitContentKeys(predecessor.manifest);
    predecessor.manifest.units.forEach((unit, index) => {
      const key = predecessorKeys[index]!;
      if (states.get(unit.ordinal) === 'closed') closedByKey.set(key, [...(closedByKey.get(key) ?? []), unit.ordinal]);
      else if (changedUnread.has(unit.ordinal)) changedUnreadKeys.add(key);
      else if (unreviewed.has(unit.ordinal)) unreviewedKeys.add(key);
      else failedKeys.add(key);
    });
  }
  // Exact factual manifests constrain execution to own blocks; untouched neighbours retain their
  // original overlap for reuse. Historical manifests keep their recorded overlap-closure semantics.
  const closure = selectedRange === null ? new Set<number>() : input.kind === 'factual-review' && manifest.parameters.rangeContext === 'exact'
    ? new Set(manifest.units.filter(unit => unit.startPosition <= selectedRange.endPosition && unit.endPosition >= selectedRange.startPosition).map(unit => unit.ordinal))
    : selectedRangeClosure(manifest, selectedRange);
  const consumed = new Map<number, { disposition: 'reused' | 'bypassed'; successorUnitOrdinal: number }>();
  const units: ReviewScopePlanUnitProjection[] = manifest.units.map((unit, index) => {
    const contentKey = newKeys[index]!;
    const candidates = contractCompatible ? (closedByKey.get(contentKey) ?? []) : [];
    const candidate = candidates.find((ordinal) => {
      if (consumed.has(ordinal)) return false;
      if (!returned) return true;
      // A repeated passage elsewhere is not the delivered unit. Keep its own and context identities too.
      const prior = predecessor!.manifest.units[ordinal - 1]!;
      return unit.headingBlockId === prior.headingBlockId && unit.headingText === prior.headingText && unit.headingLevel === prior.headingLevel &&
        unit.blockIds.every((id, at) => prior.blockIds[at] === id) && unit.overlapBlockIds.every((id, at) => prior.overlapBlockIds[at] === id);
    }) ?? null;
    const base = { unitOrdinal: unit.ordinal, startPosition: unit.startPosition, endPosition: unit.endPosition, contentKey };
    const inScope = returned ? candidate === null || unit.blockIds.some((_, at) => affected.has(unit.startPosition + at)) ||
      unit.overlapBlockIds.some((_, at) => affected.has(unit.startPosition - unit.overlapBlockIds.length + at))
      : recompute === 'everything' || (rangeBound && closure.has(unit.ordinal));
    if (returned && inScope) closure.add(unit.ordinal);
    if (inScope) {
      if (candidate !== null) consumed.set(candidate, { disposition: 'bypassed', successorUnitOrdinal: unit.ordinal });
      const reason: ReviewScopePlanUnitProjection['reason'] = recompute === 'everything'
        ? 'bypassed-whole-book'
        : predecessor === null ? 'selected-range' : 'bypassed-selected-range';
      return { ...base, disposition: 'recomputed', reason, reusedFrom: null };
    }
    if (candidate !== null) {
      consumed.set(candidate, { disposition: 'reused', successorUnitOrdinal: unit.ordinal });
      return { ...base, disposition: 'reused', reason: 'compatible', reusedFrom: { revisionId: predecessor!.revisionId, revisionOrdinal: predecessor!.ordinal, unitOrdinal: candidate } };
    }
    // Outside a range, nothing without a reusable result is read. A unit whose last read failed stays the
    // gap it is (Issue #716): carried as lost, not relabelled out of scope, so coverage keeps counting it
    // and 只审改动过的章 retries it the way it retries any predecessor gap.
    if (rangeBound && failedKeys.has(contentKey)) {
      return { ...base, disposition: 'unreviewed', reason: 'predecessor-gap', reusedFrom: null };
    }
    // Under `changed`, neither is a unit the predecessor saw with this very content and left unreviewed:
    // it has not changed — unless it changed since the category last read it, and only a range Run since
    // left it unread (Issue #709).
    if (rangeBound || (unreviewedKeys.has(contentKey) && !failedKeys.has(contentKey) && !changedUnreadKeys.has(contentKey))) {
      return { ...base, disposition: 'unreviewed', reason: 'out-of-scope', reusedFrom: null };
    }
    const reason: ReviewScopePlanUnitProjection['reason'] = !contractCompatible ? 'contract-version-mismatch'
      : failedKeys.has(contentKey) ? 'predecessor-gap' : 'no-compatible-predecessor';
    return { ...base, disposition: 'recomputed', reason, reusedFrom: null };
  });
  const predecessorUnits: AnalysisReusePlanPredecessorUnitProjection[] = (predecessor?.manifest.units ?? []).map((unit) => {
    const use = consumed.get(unit.ordinal);
    return {
      unitOrdinal: unit.ordinal,
      state: states.get(unit.ordinal)!,
      disposition: use === undefined ? 'invalidated' : use.disposition,
      successorUnitOrdinal: use === undefined ? null : use.successorUnitOrdinal,
    };
  });
  const counts: ReviewScopePlanCounts = {
    reused: units.filter((unit) => unit.disposition === 'reused').length,
    recomputed: units.filter((unit) => unit.disposition === 'recomputed').length,
    unreviewed: units.filter((unit) => unit.disposition === 'unreviewed').length,
    invalidated: predecessorUnits.filter((unit) => unit.disposition === 'invalidated').length,
    bypassed: predecessorUnits.filter((unit) => unit.disposition === 'bypassed').length,
  };
  return {
    schema: SCOPE_PLAN_SCHEMA,
    ...(continuation === undefined ? {} : { continuation }),
    kind: input.kind,
    mode,
    contractVersion: input.contractVersion,
    predecessor: predecessor === null ? null : {
      revisionId: predecessor.revisionId,
      ordinal: predecessor.ordinal,
      digest: predecessor.digest,
      contractVersion: predecessor.contractVersion,
      coverageManifestDigest: predecessor.coverageManifestDigest,
      unitCount: predecessor.manifest.units.length,
    },
    coverageManifestDigest: manifest.digest,
    selectedRange,
    recomputeClosure: Array.from(closure).sort((left, right) => left - right),
    units,
    predecessorUnits,
    counts,
  };
}

/**
 * 结果待确认 after the Run that left it ended (Issue #51, S16c; CONT-011): the units a reuse plan recomputes whose content — by
 * the content key the plan matches predecessors by — is the content of a predecessor unit kept as an `outcome-unknown` gap,
 * whatever the reason each is recomputed (a predecessor gap, the whole Book or a selected range bypassed, a contract change).
 * A block inserted or removed before the range moves its ordinal and positions and nothing else; no other gap is named.
 */
export function resendUnits(
  predecessorManifest: CoverageManifestProjection,
  unknownOrdinals: ReadonlySet<number>,
  plan: Pick<AnalysisReusePlanProjection, 'units'>,
): number[] {
  if (unknownOrdinals.size === 0) return [];
  const keys = unitContentKeys(predecessorManifest);
  const unknownKeys = new Set(predecessorManifest.units.flatMap((unit, index) => unknownOrdinals.has(unit.ordinal) ? [keys[index]!] : []));
  return plan.units.filter((unit) => unit.disposition === 'recomputed' && unknownKeys.has(unit.contentKey))
    .map((unit) => unit.unitOrdinal).sort((left, right) => left - right);
}

