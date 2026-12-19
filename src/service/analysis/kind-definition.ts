import { preOccurrenceFactualPrompt } from './factual-review-contract.js';
import { type SalvagedModelResult, graphemeCount, canonicalJson, sha256Hex } from './canonical.js';
import {
  BASELINE_ANALYSIS_CONTRACT_VERSION,
  BASELINE_ANALYSIS_KIND,
  BASELINE_ANALYSIS_MODE_GOALS,
  BASELINE_ANALYSIS_MODE_LABELS,
  BASELINE_ANALYSIS_MODE_MEANINGS,
  BASELINE_ANALYSIS_UPDATE_MODES,
  FACTUAL_REVIEW_CONTRACT_VERSION,
  FACTUAL_REVIEW_EXPECTED_OUTCOME,
  FACTUAL_REVIEW_KIND,
  FACTUAL_REVIEW_MODE_GOALS,
  FACTUAL_REVIEW_MODE_LABELS,
  FACTUAL_REVIEW_MODE_MEANINGS,
  FACTUAL_REVIEW_TASK_MODES,
  type AnalysisAssuranceAxis,
  type AnalysisConflictProjection,
  type AnalysisCoverageAxis,
  type AnalysisCrossUnitFindingProjection,
  type AnalysisGapProjection,
  type AnalysisKindId,
  type AnalysisReducerClosureAxis,
  type AnalysisReducerStageProjection,
  type AnalysisTaskMode,
  type CoverageManifestProjection,
  type CoverageManifestUnitProjection,
  type FactualReviewExcludedProjection,
  type FactualReviewFindingProjection,
  type TrustedOperationalScope,
  type EvidenceAssuranceLevel,
} from '../../shared/protocol.js';
import { FixtureReplayResearchCapability, type ResearchCapability } from '../capabilities/research.js';
import {
  ASSURANCE_SAMPLING_PROMPT_CONTRACT,
  ASSURANCE_SAMPLING_PROMPT_CONTRACT_DIGEST,
  ASSURANCE_SAMPLING_PROMPT_CONTRACT_V2,
  ASSURANCE_SAMPLING_PROMPT_CONTRACT_V2_DIGEST,
  ASSURANCE_SAMPLING_RESULT_SCHEMA,
  type AssuranceSamplingCandidate,
  type AssuranceSamplingPromptContract,
} from './assurance-sampling-contract.js';
import {
  BASELINE_PROMPT_CONTRACT,
  BASELINE_PROMPT_CONTRACT_DIGEST,
  BASELINE_PROMPT_CONTRACT_V1,
  BASELINE_PROMPT_CONTRACT_V2,
  BASELINE_PROMPT_CONTRACT_V2_DIGEST,
  BASELINE_PROMPT_CONTRACT_V1_DIGEST,
  BASELINE_UNIT_RESULT_SCHEMA,
  buildUnitMessage,
  parseUnitMessageHeader,
  parseUnitResult,
  unitRequestDigest,
  type BaselineUnitResult,
} from './contract.js';
import type { ManifestBlockInput } from './coverage-manifest.js';
import type { DynamicStageLimits, DynamicStageReadBack } from '../provider/dynamic-stage.js';
import {
  BASELINE_CROSS_UNIT_PROMPT_CONTRACT_DIGEST,
  BASELINE_CROSS_UNIT_PROMPT_CONTRACT_V1_DIGEST,
  BASELINE_CROSS_UNIT_RESULT_SCHEMA,
  CROSS_UNIT_FINDING_KINDS,
} from './cross-unit-contract.js';
import {
  BASELINE_ANALYSIS_EXPECTED_OUTCOME,
  BASELINE_ANALYSIS_TASK_GOAL,
  BASELINE_ANALYSIS_TASK_MODES,
} from './identity.js';
import {
  FACTUAL_REVIEW_PROMPT_CONTRACT,
  FACTUAL_REVIEW_PROMPT_CONTRACT_DIGEST,
  FACTUAL_REVIEW_RESULT_SET_REVISION_SCHEMA,
  FACTUAL_REVIEW_SUCCESSOR_REVISION_SCHEMA,
  FACTUAL_REVIEW_UNIT_RESULT_SCHEMA,
  buildFactualReviewUnitMessage,
  factualReviewMessageBlockIds,
  factualReviewRequestDigest,
  parseFactualReviewUnitMessageHeader,
  parseFactualReviewUnitResult,
  type FactualReviewUnitResult,
} from './factual-review-contract.js';
import { reduceFactualReview, type FactualUnitOutcome } from './factual-review-reducers.js';
import {
  FACTUAL_REVIEW_UNIT_RESULT_V2_SCHEMA,
  factualReviewPromptContractV2,
  factualReviewUnitRecordV2,
  factualReviewUnitResultOfRecordV2,
  parseFactualReviewUnitResultV2,
  type FactualReviewUnitResultV2,
} from './factual-review-contract-v2.js';
import { carryPositionalResult, remapReusedResult } from './reused-result.js';
import {
  PRE_ASSURANCE_SAMPLE,
  assuranceSamplingStage,
  reduceBaselineAnalysis,
  withSampledPrecision,
  type AssuranceSampleOutcome,
  type ClosedUnitOutcome,
  type GapUnitOutcome,
  type UnitOutcome,
} from './reducers.js';
import type { CrossUnitOutcome } from './reducers.js';
import { RUN_REPORT_REFLECTION_PROMPT_CONTRACT_DIGEST } from './run-report-contract.js';
import { ModelFixtureError, type ResolvedModelFixture } from '../provider/model-fixture.js';
import type { ProviderTestItemSlice } from '../provider/provider-result-cache.js';

/**
 * What one analysis kind is, as data the shared owners read.
 *
 * A Book may hold more than one kind of covered analysis (Issue #53). Both kinds travel the same real
 * path — Task Intent, input checkpoint, Coverage Manifest, Plan Envelope, standard Run Authorization,
 * Run, Result Set Revision — and the ledger, the execution owner, the Egress Gate, the adapter, and
 * the Provider Result Cache are the same owners for both. What differs is exactly this record: the
 * kind's identity and contract version, its Task modes and their fixed goal texts, the frozen prompt
 * contract its units are read under, the parser that admits a unit result, the reducer that turns
 * closed units into Result Set components, and the stages its closure reports.
 *
 * Nothing here is a copy of the baseline owner. The baseline definition is assembled from the modules
 * that already own its parts, so a change to the baseline contract still has exactly one home.
 */
export interface AnalysisModeDefinition {
  readonly mode: AnalysisTaskMode;
  readonly goal: string;
  readonly label: string;
  readonly meaning: string;
  /** A mode that starts a Result Set: it names no predecessor revision. */
  readonly initial: boolean;
  /** A mode that carries an explicitly selected block range. */
  readonly rangeBound: boolean;
  /**
   * Which units the mode means to read, in the one vocabulary every kind's modes share: every unit of
   * the manifest, only the units no compatible predecessor result serves, or the closure of the
   * selected range. The ledger offers, plans and admits a mode by this meaning rather than by its
   * name, which is what lets a kind bring its own mode names (Issue #417).
   */
  readonly recompute: ModeRecomputeScope;
}

export type ModeRecomputeScope = 'everything' | 'changed' | 'selected-range';

/**
 * What a kind does with a unit its mode does not mean to read and no compatible predecessor result
 * serves. `recompute` is the baseline's answer and the only one there was: a Result Set Revision
 * covers the whole manuscript, so such a unit is read anyway. `leave-unreviewed` is a review
 * category's (Issue #417): the unit is never dispatched and settles as an `out-of-scope` gap, which is
 * what makes a first review of one range legal and keeps a range review from reading other chapters.
 */
export type OutOfScopePolicy = 'recompute' | 'leave-unreviewed';

/** The reduction every kind produces: the shared axes, the gaps, and the kind's own components. */
export interface AnalysisReductionResult {
  /** Checked notes the editor can read independently of a failed summary. Never grants execution. */
  readonly hasIndependentNotes?: boolean;
  readonly coverage: AnalysisCoverageAxis;
  readonly reducerClosure: AnalysisReducerClosureAxis;
  readonly assurance: AnalysisAssuranceAxis;
  readonly gaps: ReadonlyArray<AnalysisGapProjection>;
  /** The kind-specific keys of the Result Set Revision body, canonicalized with the shared ones. */
  readonly components: Readonly<Record<string, unknown>>;
  /** What the Run's terminal state row discloses as its conflict count; `0` for a kind with no conflict pass. */
  readonly conflictCount: number;
}

export interface AnalysisReductionInput {
  readonly manifest: CoverageManifestProjection;
  readonly outcomes: ReadonlyArray<ClosedUnitOutcome<unknown> | GapUnitOutcome>;
  readonly reusedUnitOrdinals: ReadonlySet<number>;
  /** The committed blocks of the Task Input revision; a kind that anchors quotations reads their text. */
  readonly blocks: ReadonlyMap<string, ManifestBlockInput>;
  /** The model-driven cross-unit reduction's outcome, for the one kind that declares the suboperation. */
  readonly crossUnit: CrossUnitOutcome;
}

export type UnitResultParseOutcome =
  | { readonly ok: true; readonly salvaged?: SalvagedModelResult['salvaged']; readonly result: unknown; readonly canonicalJson: string; readonly digest: string }
  | { readonly ok: false; readonly code: string; readonly detail: string };

/** The cross-unit suboperation of a kind that declares one (ADR 0066); `null` for a kind that does not. */
export interface CrossUnitContractBinding {
  /** Required for the baseline message builder, which refuses an absent form even under identity wrappers. */
  readonly baselineMessageFormat?: 'ranges' | 'rows';
  readonly promptContractDigest: string;
  readonly resultSchema: string;
  /**
   * A kind whose one book-level step is not the baseline's cross-unit reduction brings its own (Issue #429, S81b1): the name
   * its gaps read under, how few closed units it needs, the message, its request digest and its parser. The baseline kind
   * declares none of these and runs exactly the reduction it always ran.
   */
  readonly step?: CrossUnitStep;
}

/** One kind's own book-level step: the same one turn, one attempt and one admitted message as the baseline reduction. */
export interface CrossUnitStep {
  /** What the step is called in its gap readings, as `跨单元归纳` names the baseline's. */
  readonly label: string;
  readonly minimumClosedUnits: number;
  /** Why it did not run with fewer closed units than it needs. */
  readonly notEnoughReason: string;
  buildMessage(closed: ReadonlyArray<ClosedUnitOutcome<unknown>>, totalUnits: number, context?: CrossUnitContext): string;
  requestDigest(closed: ReadonlyArray<ClosedUnitOutcome<unknown>>, context?: CrossUnitContext): string;
  parse(text: string, closed: ReadonlyArray<ClosedUnitOutcome<unknown>>, context?: CrossUnitContext): { ok: true; result: unknown } | { ok: false; code: string; detail: string };
  /**
   * The step's own reading of a parsed answer it refused (Issue #432 review): an answer that parsed and was turned away by the
   * kind's rule — never "no parsable result". `null` keeps the common reading.
   */
  refusalReason?(code: string, detail: string): string | null;
  /**
   * The step is the Run's result itself (Issue #432 review): when it does not close, the Run completed with gaps, never
   * 已完成. A kind that declares nothing keeps its Run completed as before.
   */
  readonly requiredForCompletion?: boolean;
}

/** The already frozen Run input, used to prove cross-unit evidence against exact manuscript coordinates. */
export interface CrossUnitContext {
  readonly manifest: CoverageManifestProjection;
  readonly blocks: ReadonlyMap<string, ManifestBlockInput>;
  /** What a bounded dynamic stage fetched from the pinned revision (Issue #1884); absent on every other step. */
  readonly readBack?: DynamicStageReadBack | null;
}

/**
 * The assurance sampling suboperation of a kind that declares one (ADR 0066); `null` for a kind that
 * does not. The universe of the sample is whatever the kind calls a finding, so the kind — not the
 * execution owner and not the sampling contract — says which of its own reduction's components are
 * sampleable and how each one reads as a candidate.
 */
export interface AssuranceSamplingBinding {
  /** The frozen sampling prompt contract the kind's turns are written under, and its digest. */
  readonly prompt: AssuranceSamplingPromptContract;
  readonly promptContractDigest: string;
  readonly resultSchema: string;
  /** The sampleable findings of one reduction, in the order their `ref`s were assigned. */
  candidates(reduction: AnalysisReductionResult): ReadonlyArray<AssuranceSamplingCandidate>;
}

/**
 * The second reducer pass: fold one Run's assurance sample into the reduction it was drawn from.
 *
 * It adds the sample component, appends the sampling stage to the closure axis after the kind's last
 * stage, and re-labels the assurance axis. It touches nothing else — every finding component comes
 * through byte-identical, which is the whole promise of ADR 0066's "sampling never edits, deletes, or
 * reorders findings" and what the Journey asserts by reading the same revision both ways.
 *
 * The closure axis keeps the `state` and `label` its kind's reducers gave it. What the sampling did is
 * reported by its own stage row and by `assuranceSample.state`; the axis it feeds is the assurance
 * axis, which is where ADR 0066 puts it.
 */
export function applyAssuranceSample(reduction: AnalysisReductionResult, sample: AssuranceSampleOutcome): AnalysisReductionResult {
  return {
    ...reduction,
    assurance: withSampledPrecision(reduction.assurance, sample),
    reducerClosure: { ...reduction.reducerClosure, stages: [...reduction.reducerClosure.stages, assuranceSamplingStage(sample)] },
    components: { ...reduction.components, assuranceSample: sample },
  };
}

/** Internal research declaration; the selected rule and exact-model evidence resolve its effective value. */
export interface ResearchDeclaration {
  readonly webSearch: boolean;
  readonly searchEngine: 'user-selected-backend' | null;
}

export interface AnalysisKindDefinition {
  /** Reading windows of this size, instead of the review units' (Issue #1884); another size is another Coverage Manifest. */
  readonly windowGraphemes?: number;
  /** 按章通读's frozen input: what its contract is derived again from when a launch is admitted. */
  readonly readThrough?: import('../review/read-through-contract.js').ReadThroughInput;
  /**
   * The kind's book-level step is a bounded dynamic stage (ADR 0113 §2): it may search and read back the pinned manuscript inside
   * these limits, and every request of the kind is held against the budget by its upper bound before it is sent.
   */
  readonly dynamicStage?: { readonly limits: DynamicStageLimits; readonly maxOutputTokens: number };
  /** A review-run summary consumes stored editorial outputs only, with no manuscript unit turns. */
  readonly structuredOnly?: boolean;
  readonly structuredInputKey?: string;
  /** A changed-only update also takes up what the last Run left unfinished, though nothing changed since (Issue #1938). */
  readonly retriesUnfinished?: true;
  readonly editorialMemorySourceKind?: string;
  /** A verified old result may be projected, never prepared or dispatched. */
  readonly historicalOnly?: true;
  /** The owning review ledger reconstructs a previous run's frozen material and preference wrappers. */
  readonly historicalDefinitionForDigest?: (digest: string) => AnalysisKindDefinition | null;
  /** A structured final member inherits its parent Run's frozen ceiling. */
  readonly inheritedBudgetCeiling?: import('../../shared/protocol.js').RunBudgetCeilingState;
  readonly priorBudgetUsage?: () => { inputTokens: number; outputTokens: number };
  readonly manuscriptTarget?: { readonly manuscriptId: string; readonly branchId: string };
  /** A structured final member sends its source member's frozen instructions through the ordinary procedure wrapper. */
  readonly inheritedProcedureInstruction?: Pick<import('../procedures/execution.js').ProcedureKindBinding, 'document' | 'pin'>;
  readonly procedureBinding?: import('../procedures/execution.js').ProcedureKindBinding;
  readonly factualClaims?: { readonly level: 'standard' | 'strict'; readonly verificationPrompt: string; readonly verificationPromptDigest: string };
  readonly reviewCrossChapter?: { readonly baseline: import('../../shared/protocol.js').ReviewBaselineSource | null };
  readonly legacyReviewContract?: AnalysisKindDefinition;
  readonly contractIdentity?: import('../../shared/protocol.js').ReviewContractIdentity;
  readonly seriesScopes?: ReadonlyArray<import('../../shared/protocol.js').FrozenSeriesScope>;
  readonly researchDeclaration?: ResearchDeclaration;
  /**
   * The Evidence Assurance Level a factual-review definition executes (Issue #901). Absent on every other kind, and on the two
   * factual definitions that predate the levels — v1 alone and v1 under the research wrap — which an earlier plan names.
   */
  readonly evidenceAssuranceLevel?: EvidenceAssuranceLevel;
  readonly platformToolBase?: AnalysisKindDefinition;
  /** The exact result contract beneath the optional provider clarification instruction /2. */
  readonly clarificationBase?: AnalysisKindDefinition;
  /** Optional exact Material Index pins, frozen into this Task’s execution plan (Issue #428). */
  readonly materialReferences?: {
    readonly sources: ReadonlyArray<import('../task-material-references.js').TaskMaterialSource>;
    readonly basePromptContractDigest: string;
  };
  readonly kind: AnalysisKindId;
  /** The Provider Test Ledger slice the kind's live validation items are numbered under; S40 when absent (#810 names S84). */
  readonly liveItemSlice?: ProviderTestItemSlice;
  /** Re-derive the live contract from the kind owner's frozen input, independently of the declared digest. */
  readonly livePromptContractDigest?: () => string;
  readonly contractVersion: string;
  readonly expectedOutcome: string;
  /** The goal text of the kind's initial mode: what `prepare` without an update request must carry. */
  readonly taskGoal: string;
  readonly initialMode: AnalysisTaskMode;
  readonly modes: ReadonlyArray<AnalysisModeDefinition>;
  /** The update modes an editor may prepare today; empty for a kind whose update surfaces are later work. */
  readonly updateModes: ReadonlyArray<AnalysisTaskMode>;
  /** What becomes of a unit outside the mode's scope that no compatible predecessor result serves. */
  readonly outOfScope: OutOfScopePolicy;
  readonly systemPrompt: string;
  readonly promptContractDigest: string;
  readonly unitResultSchema: string;
  readonly revisionSchema: string;
  readonly successorRevisionSchema: string;
  readonly schemaDigest: string;
  readonly reducerDigest: string;
  /** The stages the plan declares, in order; the closure axis reports the same list. */
  readonly reducerStages: ReadonlyArray<AnalysisReducerStageProjection['stage']>;
  readonly executionSteps: ReadonlyArray<string>;
  readonly updateExecutionSteps: ReadonlyArray<string>;
  readonly crossUnit: CrossUnitContractBinding | null;
  /** Why the cross-unit stage did not run, for a kind that declares no such stage. */
  readonly crossUnitAbsentReason: string;
  readonly assurance: AssuranceSamplingBinding | null;
  /** Why the sampling stage did not run, for a kind that declares no such stage. */
  readonly assuranceAbsentReason: string;
  /**
   * How many findings of each class this reduction produced, as the kind that owns them names its own
   * classes. The Run Report's accounting names these counts and nothing else about a finding: never a
   * description, a quotation, an entity, or a source range. The kind decides what a class is, because
   * only the kind knows — the baseline kind's are its cross-unit finding kinds and its deterministic
   * conflict kinds, the factual kind's are its severity tiers and its exclusions.
   */
  findingCounts(reduction: AnalysisReductionResult): ReadonlyArray<{ kind: string; count: number }>;
  buildUnitMessage(
    unit: CoverageManifestUnitProjection,
    totalUnits: number,
    blocksById: ReadonlyMap<string, Pick<ManifestBlockInput, 'blockId' | 'kind' | 'level' | 'text'>>,
  ): string;
  /** Recover the unit identity from a message this kind built; `null` for any other message. */
  parseUnitMessageHeader(text: string): { ordinal: number; total: number; unitDigest: string } | null;
  requestDigest(unitOrdinal: number, unitDigest: string): string;
  parseUnitResult(text: string, unit: CoverageManifestUnitProjection, blocks?: ReadonlyMap<string, Pick<ManifestBlockInput, 'text'>>, totalUnits?: number): UnitResultParseOutcome;
  reduce(input: AnalysisReductionInput): AnalysisReductionResult;
  /** The kind-specific keys one persisted unit result carries, beside the shared identity and lineage. */
  unitRecord(result: unknown): Record<string, unknown>;
  /** The inverse of `unitRecord`: one stored closed unit record read back as the kind's typed result, for reuse by lineage. */
  unitResultOfRecord(record: Readonly<Record<string, unknown>>, unitOrdinal: number): unknown;
  /**
   * Carry a reused predecessor result onto the successor unit the compatibility key matched it to.
   * How depends on how the kind's results cite a block: by identity, which must be remapped, or by
   * position in the unit message, which the key already proves unchanged.
   */
  remapReusedResult(result: unknown, predecessorUnit: CoverageManifestUnitProjection, newUnit: CoverageManifestUnitProjection): unknown;
  /**
   * What a settled Task tells its editor to do next, when the kind's own surfaces are not the
   * baseline's. Absent for the two kinds that read the execution owner's long-standing wording.
   */
  readonly safeNextActions?: Readonly<Record<'completed' | 'completed-with-gaps' | 'failed' | 'interrupted' | 'cancelled', string>>;
  /** The kind-specific keys of a stored revision body, read back for the projection. */
  revisionComponents(body: Readonly<Record<string, unknown>>): Record<string, unknown>;
  /** The unresolved-conflict count a stored revision discloses; `0` for a kind with no conflict pass. */
  conflictCountOf(body: Readonly<Record<string, unknown>>): number;
  mode(mode: AnalysisTaskMode): AnalysisModeDefinition;
}

/**
 * Counts of one reduction component's members by the class each names, prefixed by the component so
 * two components' classes can never collide, and sorted by the resulting key so two Runs over the
 * same findings list them the same way — which is what makes the Run Report's accounting digest
 * stable. A class with no member is omitted rather than reported as zero: the accounting counts what
 * the Run produced, and a kind's class set is the kind's business, not the report's.
 */
export function countByClass<T>(
  items: ReadonlyArray<T>,
  component: string,
  classOf: (item: T) => string,
): Array<{ kind: string; count: number }> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const key = `${component}:${classOf(item)}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.keys()].sort().map((kind) => ({ kind, count: counts.get(kind)! }));
}

export function modeIndex(modes: ReadonlyArray<AnalysisModeDefinition>): (mode: AnalysisTaskMode) => AnalysisModeDefinition {
  const byMode = new Map(modes.map((entry) => [entry.mode, entry] as const));
  return (mode) => {
    const definition = byMode.get(mode);
    if (definition === undefined) throw new Error('ANALYSIS_MODE_UNKNOWN');
    return definition;
  };
}

// ---- baseline manuscript analysis ---------------------------------------------------------------

/** The reducer descriptor and schema digest the baseline revision pins; unchanged since Issue #274. */
export const BASELINE_REDUCER_DESCRIPTOR = {
  schema: 'ai7.baseline-manuscript-analysis.reducers/1',
  stages: ['unit-validation', 'section-reduction', 'contradiction-continuity', 'cross-unit-reduction', 'book-synthesis', 'assurance-sampling'],
  contradictionRules: ['alias-collision', 'entity-kind-divergence', 'setting-claim-divergence'],
  crossUnitFindingKinds: CROSS_UNIT_FINDING_KINDS,
  certaintyPolicy: 'report-only-never-resolve',
} as const;

export const BASELINE_REDUCER_DIGEST = sha256Hex(canonicalJson(BASELINE_REDUCER_DESCRIPTOR));
function baselineSchemaDigest(promptContractDigest: string, crossDigest = BASELINE_CROSS_UNIT_PROMPT_CONTRACT_DIGEST): string {
  return sha256Hex(canonicalJson({
    contractVersion: BASELINE_ANALYSIS_CONTRACT_VERSION,
    unitResultSchema: BASELINE_UNIT_RESULT_SCHEMA,
    promptContractDigest,
    crossUnitResultSchema: BASELINE_CROSS_UNIT_RESULT_SCHEMA,
    crossUnitPromptContractDigest: crossDigest,
  }));
}

export const BASELINE_SCHEMA_DIGEST = baselineSchemaDigest(BASELINE_PROMPT_CONTRACT_DIGEST);

/**
 * Which frozen prompt contract a baseline ledger asks its units under (Issue #826): the current /3, or /1 and /2 retained for the
 * one historical replay that must ask what was asked then. Frozen versions preserve historical requests; every new launch but the one {@link baselinePromptContractForLaunch} admits asks under the current one.
 */
export type BaselinePromptContractSelection = 'current' | 'retained-v1' | 'retained-v2';

/**
 * Each selection binds the unit prompt contract and the assurance sampling one together: the current baseline asks its
 * sampling turns under sampling /2, and the retained /1 under sampling /1, exactly as the recorded Run asked them.
 */
const BASELINE_PROMPT_CONTRACTS = {
  current: {
    prompt: BASELINE_PROMPT_CONTRACT, digest: BASELINE_PROMPT_CONTRACT_DIGEST,
    sampling: { prompt: ASSURANCE_SAMPLING_PROMPT_CONTRACT_V2, digest: ASSURANCE_SAMPLING_PROMPT_CONTRACT_V2_DIGEST },
  },
  'retained-v2': {
    prompt: BASELINE_PROMPT_CONTRACT_V2, digest: BASELINE_PROMPT_CONTRACT_V2_DIGEST,
    sampling: { prompt: ASSURANCE_SAMPLING_PROMPT_CONTRACT_V2, digest: ASSURANCE_SAMPLING_PROMPT_CONTRACT_V2_DIGEST },
  },
  'retained-v1': {
    prompt: BASELINE_PROMPT_CONTRACT_V1, digest: BASELINE_PROMPT_CONTRACT_V1_DIGEST,
    sampling: { prompt: ASSURANCE_SAMPLING_PROMPT_CONTRACT, digest: ASSURANCE_SAMPLING_PROMPT_CONTRACT_DIGEST },
  },
} as const;

/**
 * The recorded fixture of the one /1 Run AI7 keeps replaying (Issues #807, #387): the DeepSeek V4.1 Flash first baseline of
 * exact `sample1`, whose unit 1 answered its notes as bare strings. Its every entry was captured inside a /1 baseline Task.
 */
export const RETAINED_V2_RECORDED_FIXTURE_IDENTITY = 'sample1-recorded-v41-range' as const;
export const RETAINED_V1_RECORDED_FIXTURE_IDENTITY = 'sample1-recorded-v41-baseline' as const;
/** The only Journey that replays it (ADR 0044 §Replay: inside a complete Journey, never a service or unit suite). */
export const RETAINED_V1_JOURNEY = 'J-04' as const;
const RETAINED_V1_RECORDED_MODEL = 'deepseek-v4.1-flash';

/**
 * The prompt contract a launch's baseline ledger asks under, decided once at service startup from what the launch bound.
 * `retained-v1` exactly when a development-ci J-04 launch binds the admitted recorded fixture alone — no base — and every one
 * of its entries is a capture of the V4.1 model made inside a /1 baseline Task, under that Task's exact unit or stage contract. Any other
 * fixture carrying a /1 baseline capture, that fixture under another Journey or scope, or that identity with another, mixed
 * or missing provenance is refused before the store opens; a launch with no fixture, developer-live included, asks under the
 * current contract. Nothing here relaxes the adapter's own guard: a /1 Run is answered only because it asks /1's questions.
 */
export function baselinePromptContractForLaunch(launch: {
  readonly operationalScope: TrustedOperationalScope;
  readonly journey: string | undefined;
  readonly fixture: Pick<ResolvedModelFixture, 'identity' | 'lineage' | 'entries'> | null;
}): BaselinePromptContractSelection {
  const { fixture } = launch;
  if (fixture === null) return 'current';
  const refuse = (detail: string): never => {
    throw new ModelFixtureError('MODEL_FIXTURE_REFUSED', `夹具 ${fixture.identity} ${detail}`);
  };
  const entries = [...fixture.entries.values()];
  if (fixture.identity === RETAINED_V2_RECORDED_FIXTURE_IDENTITY) {
    if (launch.operationalScope !== 'development-ci' || launch.journey !== RETAINED_V1_JOURNEY ||
      fixture.lineage.length !== 1 || fixture.lineage[0]!.identity !== fixture.identity || entries.length === 0 ||
      !entries.every(({ capture }) => capture !== undefined && capture.taskPromptContractDigest === BASELINE_PROMPT_CONTRACT_V2_DIGEST &&
        capture.model === RETAINED_V1_RECORDED_MODEL && (
          capture.subject === 'unit' && capture.promptContractDigest === BASELINE_PROMPT_CONTRACT_V2_DIGEST ||
          capture.subject === 'reduction' && capture.promptContractDigest === BASELINE_CROSS_UNIT_PROMPT_CONTRACT_V1_DIGEST ||
          capture.subject === 'sampling' && capture.promptContractDigest === ASSURANCE_SAMPLING_PROMPT_CONTRACT_V2_DIGEST ||
          capture.subject === 'reflection' && capture.promptContractDigest === RUN_REPORT_REFLECTION_PROMPT_CONTRACT_DIGEST))) {
      refuse('只能在 development-ci 的 J-04 中按原契约 v2 重放完整来源的历史范围录制。');
    }
    return 'retained-v2';
  }
  const carriesV1 = entries.some((entry) => entry.capture?.taskPromptContractDigest === BASELINE_PROMPT_CONTRACT_V1_DIGEST);
  const historical = fixture.identity === RETAINED_V1_RECORDED_FIXTURE_IDENTITY;
  if (!historical && !carriesV1) return 'current';
  if (!historical) refuse('含基线提示契约 v1 下的录制条目；只有已准入的历史录制夹具按 v1 重放。');
  if (launch.operationalScope !== 'development-ci' || launch.journey !== RETAINED_V1_JOURNEY) {
    refuse(`只在 development-ci 的 ${RETAINED_V1_JOURNEY} 启动中按基线提示契约 v1 重放。`);
  }
  if (fixture.lineage.length !== 1 || fixture.lineage[0]!.identity !== fixture.identity) refuse('按 v1 重放时不得叠加其他夹具。');
  const exact = entries.length > 0 && entries.every((entry) => {
    const capture = entry.capture;
    if (capture === undefined || capture.taskPromptContractDigest !== BASELINE_PROMPT_CONTRACT_V1_DIGEST ||
      capture.model !== RETAINED_V1_RECORDED_MODEL) return false;
    switch (capture.subject) {
      case 'unit': return capture.promptContractDigest === BASELINE_PROMPT_CONTRACT_V1_DIGEST;
      case 'reduction': return capture.promptContractDigest === BASELINE_CROSS_UNIT_PROMPT_CONTRACT_V1_DIGEST;
      case 'sampling': return capture.promptContractDigest === ASSURANCE_SAMPLING_PROMPT_CONTRACT_DIGEST;
      case 'reflection': return capture.promptContractDigest === RUN_REPORT_REFLECTION_PROMPT_CONTRACT_DIGEST;
      default: return false;
    }
  });
  if (!exact) refuse('的录制来源不全是基线提示契约 v1 下的 V4.1 捕获。');
  return 'retained-v1';
}

const BASELINE_EXECUTION_STEPS = ['派生覆盖清单', '逐单元执行基线稿件分析契约 v1', '章节归约', '跨单元矛盾与连续性核对', '全书综合', '形成结果集修订版'] as const;
const BASELINE_UPDATE_EXECUTION_STEPS = ['派生覆盖清单并计算复用计划', '按血缘复用兼容单元', '仅对重算单元逐单元执行基线稿件分析契约 v1', '章节归约', '跨单元矛盾与连续性核对', '全书综合', '追加后继结果集修订版'] as const;
const BASELINE_REDUCER_STAGES = ['unit-validation', 'section-reduction', 'contradiction-continuity', 'book-synthesis'] as const;
/** How a revision recorded before Issue #274 reads: its Run had no cross-unit reduction to report. */
const PRE_CROSS_UNIT_REDUCTION = {
  state: 'not-run',
  reason: '该修订版由未包含跨单元归纳的运行产生。',
  requestDigest: null,
  usage: null,
  findingCount: 0,
} as const;

const BASELINE_MODES: ReadonlyArray<AnalysisModeDefinition> = BASELINE_ANALYSIS_TASK_MODES.map((mode) => ({
  mode,
  goal: BASELINE_ANALYSIS_MODE_GOALS[mode],
  label: BASELINE_ANALYSIS_MODE_LABELS[mode],
  meaning: BASELINE_ANALYSIS_MODE_MEANINGS[mode],
  initial: mode === 'first-baseline',
  rangeBound: mode === 'reanalyze-range',
  recompute: mode === 'sync-current' ? 'changed' : mode === 'reanalyze-range' ? 'selected-range' : 'everything',
}));

export function baselineAnalysisKindDefinition(promptContract: BaselinePromptContractSelection = 'current'): AnalysisKindDefinition {
  const contract = Object.hasOwn(BASELINE_PROMPT_CONTRACTS, promptContract) ? BASELINE_PROMPT_CONTRACTS[promptContract] : null;
  if (contract === null) throw new Error('ANALYSIS_PROMPT_CONTRACT_UNKNOWN');
  const promptContractDigest = contract.digest;
  const crossDigest = promptContract === 'current' ? BASELINE_CROSS_UNIT_PROMPT_CONTRACT_DIGEST : BASELINE_CROSS_UNIT_PROMPT_CONTRACT_V1_DIGEST;
  return {
    kind: BASELINE_ANALYSIS_KIND,
    contractVersion: BASELINE_ANALYSIS_CONTRACT_VERSION,
    expectedOutcome: BASELINE_ANALYSIS_EXPECTED_OUTCOME,
    taskGoal: BASELINE_ANALYSIS_TASK_GOAL,
    initialMode: 'first-baseline',
    modes: BASELINE_MODES,
    updateModes: BASELINE_ANALYSIS_UPDATE_MODES,
    // A baseline revision always covers the whole manuscript: a unit no predecessor result serves is read.
    outOfScope: 'recompute',
    systemPrompt: contract.prompt.systemPrompt,
    promptContractDigest,
    unitResultSchema: BASELINE_UNIT_RESULT_SCHEMA,
    revisionSchema: 'ai7.baseline-manuscript-analysis.result-set-revision/1',
    successorRevisionSchema: 'ai7.baseline-manuscript-analysis.result-set-revision/2',
    schemaDigest: baselineSchemaDigest(promptContractDigest, crossDigest),
    reducerDigest: BASELINE_REDUCER_DIGEST,
    reducerStages: BASELINE_REDUCER_STAGES,
    executionSteps: BASELINE_EXECUTION_STEPS,
    updateExecutionSteps: BASELINE_UPDATE_EXECUTION_STEPS,
    crossUnit: { baselineMessageFormat: promptContract === 'current' ? 'rows' : 'ranges', promptContractDigest: crossDigest, resultSchema: BASELINE_CROSS_UNIT_RESULT_SCHEMA },
    crossUnitAbsentReason: '',
    assurance: {
      prompt: contract.sampling.prompt,
      promptContractDigest: contract.sampling.digest,
      resultSchema: ASSURANCE_SAMPLING_RESULT_SCHEMA,
      // The baseline kind's sampleable findings are the model-driven cross-unit ones: the deterministic
      // conflicts are a string-matching pass whose reading a re-read of one unit could not settle. A
      // finding is anchored in its first side's unit, which is the unit the sample re-reads it against.
      candidates: (reduction) =>
        (reduction.components.crossUnitFindings as ReadonlyArray<AnalysisCrossUnitFindingProjection>).map((finding, index) => ({
          ref: String(index),
          unitOrdinal: finding.sides[0]!.unitOrdinal,
          tier: finding.confidence,
          text: finding.description,
        })),
    },
    assuranceAbsentReason: '',
    // The baseline kind's finding classes: the model-driven cross-unit kinds and the deterministic
    // conflict kinds, counted apart because they are produced by different passes and an editor
    // reading the Run Report distrusts them separately.
    findingCounts: (reduction) => [
      ...countByClass(
        reduction.components.crossUnitFindings as ReadonlyArray<AnalysisCrossUnitFindingProjection>,
        'cross-unit-finding',
        (finding) => finding.kind,
      ),
      ...countByClass(
        reduction.components.conflicts as ReadonlyArray<AnalysisConflictProjection>,
        'conflict',
        (conflict) => conflict.kind,
      ),
    ],
    buildUnitMessage: (unit, total, blocks) => buildUnitMessage(unit, total, blocks, contract.prompt),
    parseUnitMessageHeader,
    requestDigest: (unitOrdinal, unitDigest) => unitRequestDigest(promptContractDigest, unitOrdinal, unitDigest),
    parseUnitResult: (text, unit, blocks) => parseUnitResult(text, { unitOrdinal: unit.ordinal, blockIds: [...unit.overlapBlockIds, ...unit.blockIds],
      ...(blocks === undefined ? {} : { blockLengths: new Map([...unit.blockIds, ...unit.overlapBlockIds].map((id) => [id, graphemeCount(blocks.get(id)?.text ?? '')])) }) }),
    reduce: (input) => {
      const reduction = reduceBaselineAnalysis(
        input.manifest,
        input.outcomes as ReadonlyArray<UnitOutcome>,
        input.reusedUnitOrdinals,
        input.crossUnit,
      );
      return {
        coverage: reduction.coverage,
        reducerClosure: reduction.reducerClosure,
        assurance: reduction.assurance,
        gaps: reduction.gaps,
        components: {
          conflicts: reduction.conflicts,
          crossUnitFindings: reduction.crossUnitFindings,
          crossUnitReduction: reduction.crossUnitReduction,
          sections: reduction.sections,
          synthesis: reduction.synthesis,
        },
        conflictCount: reduction.conflicts.length,
      };
    },
    unitRecord: (result) => {
      const { schema: _schema, unitOrdinal: _unitOrdinal, ...rest } = result as Record<string, unknown>;
      return rest;
    },
    unitResultOfRecord: (record, unitOrdinal): BaselineUnitResult => ({
      ...(record.salvaged === undefined ? {} : { salvaged: record.salvaged as NonNullable<BaselineUnitResult['salvaged']> }),
      schema: BASELINE_UNIT_RESULT_SCHEMA,
      unitOrdinal,
      synopsis: record.synopsis as string,
      entities: record.entities as BaselineUnitResult['entities'],
      events: record.events as BaselineUnitResult['events'],
      relationships: record.relationships as BaselineUnitResult['relationships'],
      settingClaims: record.settingClaims as BaselineUnitResult['settingClaims'],
      conflicts: record.conflicts as BaselineUnitResult['conflicts'],
      unresolved: record.unresolved as BaselineUnitResult['unresolved'],
      confidence: record.confidence as BaselineUnitResult['confidence'],
    }),
    // The stored baseline result cites blocks by identity, so a reused result's ranges are remapped.
    remapReusedResult: (result, predecessorUnit, newUnit) => remapReusedResult(result as BaselineUnitResult, predecessorUnit, newUnit),
    revisionComponents: (body) => ({
      conflicts: body.conflicts,
      // A revision written before Issue #274 carries neither field; it is immutable history and is
      // read as what it is — a revision whose Run never ran the reduction — never rewritten to add them.
      crossUnitFindings: body.crossUnitFindings ?? [],
      crossUnitReduction: body.crossUnitReduction ?? PRE_CROSS_UNIT_REDUCTION,
      assuranceSample: body.assuranceSample ?? PRE_ASSURANCE_SAMPLE,
      sections: body.sections,
      synthesis: body.synthesis,
    }),
    conflictCountOf: (body) => (body.conflicts as ReadonlyArray<unknown> | undefined)?.length ?? 0,
    mode: modeIndex(BASELINE_MODES),
  };
}

// ---- factual review ------------------------------------------------------------------------------

// Describes occurrence selection and manuscript-slice quotation storage (#1471).
export const FACTUAL_REVIEW_REDUCER_DESCRIPTOR = {
  schema: 'ai7.factual-review.reducers/1',
  stages: ['unit-validation', 'reference-integrity', 'finding-reduction', 'assurance-sampling'],
  referenceIntegrity: 'deterministic-normalized-exact-match-in-committed-block',
  sourceRangeMapping: 'folded-utf16-code-units-to-source-graphemes',
  sourceRangeIntegrity: 'located-quotation-is-manuscript-grapheme-slice',
  occurrence: 'optional-one-based-invalid-falls-back-to-ambiguous',
  punctuation: 'equivalent-punctuation-alignment',
  normalization: ['whitespace-collapse', 'fullwidth-halfwidth-ascii'],
  findingClasses: ['real-world-fact', 'quotation'],
  mergeRule: 'same-block-same-range-same-normalized-quotation',
  exclusionReasons: ['quote-not-found', 'quote-ambiguous'],
  certaintyPolicy: 'list-and-locate-never-verify',
} as const;

export const FACTUAL_REVIEW_REDUCER_DIGEST = sha256Hex(canonicalJson(FACTUAL_REVIEW_REDUCER_DESCRIPTOR));
export const FACTUAL_REVIEW_SCHEMA_DIGEST = sha256Hex(canonicalJson({
  contractVersion: FACTUAL_REVIEW_CONTRACT_VERSION,
  unitResultSchema: FACTUAL_REVIEW_UNIT_RESULT_SCHEMA,
  promptContractDigest: FACTUAL_REVIEW_PROMPT_CONTRACT_DIGEST,
}));

const FACTUAL_REVIEW_EXECUTION_STEPS = ['派生覆盖清单', '逐单元执行事实核查契约 v1', '按内容块文本确定性校验每条引文', '归约为事实核查发现', '形成结果集修订版'] as const;
const FACTUAL_REVIEW_UPDATE_EXECUTION_STEPS = FACTUAL_REVIEW_EXECUTION_STEPS;
const FACTUAL_REVIEW_REDUCER_STAGES = ['unit-validation', 'reference-integrity', 'finding-reduction'] as const;
const FACTUAL_REVIEW_CROSS_UNIT_ABSENT_REASON = '本分析种类没有跨单元归纳阶段。' as const;

const FACTUAL_REVIEW_MODES: ReadonlyArray<AnalysisModeDefinition> = [...FACTUAL_REVIEW_TASK_MODES.map((mode) => ({
  mode,
  goal: FACTUAL_REVIEW_MODE_GOALS[mode],
  label: FACTUAL_REVIEW_MODE_LABELS[mode],
  meaning: FACTUAL_REVIEW_MODE_MEANINGS[mode],
  initial: mode === 'whole-manuscript',
  rangeBound: mode === 'range',
  recompute: mode === 'range' ? 'selected-range' as const : 'everything' as const,
})),
  { mode: 'review-first-range', goal: '核查所选范围的事实，范围外保持未核查。', label: '首次范围核查', meaning: '直接核查所选章节或选区，无需先核查全书。', initial: true, rangeBound: true, recompute: 'selected-range' },
  { mode: 'review-again', goal: '再次核查当前全书事实，保留此前核查历史。', label: '再次核查', meaning: '以新的明确授权重读全书并核查事实。', initial: false, rangeBound: false, recompute: 'everything' },
  { mode: 'review-range', goal: '核查所选范围的事实，沿用范围外可复用的结果。', label: '范围核查', meaning: '重新核查所选章节或选区，保留此前核查历史。', initial: false, rangeBound: true, recompute: 'selected-range' },
];

/**
 * The factual kind. Its research capability refuses under every scope this slice can run in, so the
 * definition takes the `development-ci` fixture-replay implementation with no fixtures admitted:
 * that is exactly what the slice ships, and its answer — `外部研究未获准` — is the same refusal every
 * other scope returns. A scope-bound capability arrives with the accepted egress (ADR 0074).
 */
export function factualReviewKindDefinition(research: ResearchCapability = new FixtureReplayResearchCapability(), occurrencePrompt = true): AnalysisKindDefinition {
  const contract = occurrencePrompt ? FACTUAL_REVIEW_PROMPT_CONTRACT : { ...FACTUAL_REVIEW_PROMPT_CONTRACT, systemPrompt: preOccurrenceFactualPrompt(FACTUAL_REVIEW_PROMPT_CONTRACT.systemPrompt) };
  const promptDigest = sha256Hex(canonicalJson(contract));
  return {
    kind: FACTUAL_REVIEW_KIND,
    contractVersion: FACTUAL_REVIEW_CONTRACT_VERSION,
    expectedOutcome: FACTUAL_REVIEW_EXPECTED_OUTCOME,
    taskGoal: FACTUAL_REVIEW_MODE_GOALS['whole-manuscript'],
    initialMode: 'whole-manuscript',
    modes: FACTUAL_REVIEW_MODES,
    updateModes: ['review-again', 'review-range'],
    outOfScope: 'leave-unreviewed',
    systemPrompt: contract.systemPrompt,
    promptContractDigest: promptDigest,
    unitResultSchema: FACTUAL_REVIEW_UNIT_RESULT_SCHEMA,
    revisionSchema: FACTUAL_REVIEW_RESULT_SET_REVISION_SCHEMA,
    successorRevisionSchema: FACTUAL_REVIEW_SUCCESSOR_REVISION_SCHEMA,
    schemaDigest: sha256Hex(canonicalJson({ contractVersion: FACTUAL_REVIEW_CONTRACT_VERSION, unitResultSchema: FACTUAL_REVIEW_UNIT_RESULT_SCHEMA, promptContractDigest: promptDigest })),
    reducerDigest: FACTUAL_REVIEW_REDUCER_DIGEST,
    reducerStages: FACTUAL_REVIEW_REDUCER_STAGES,
    executionSteps: FACTUAL_REVIEW_EXECUTION_STEPS,
    updateExecutionSteps: FACTUAL_REVIEW_UPDATE_EXECUTION_STEPS,
    crossUnit: null,
    crossUnitAbsentReason: FACTUAL_REVIEW_CROSS_UNIT_ABSENT_REASON,
    assurance: {
      prompt: ASSURANCE_SAMPLING_PROMPT_CONTRACT,
      promptContractDigest: ASSURANCE_SAMPLING_PROMPT_CONTRACT_DIGEST,
      resultSchema: ASSURANCE_SAMPLING_RESULT_SCHEMA,
      // The factual kind's sampleable findings are the ones Reference Integrity located: an excluded
      // assertion has no source range to re-read it against, and its exclusion is already its reading.
      candidates: (reduction) =>
        (reduction.components.findings as ReadonlyArray<FactualReviewFindingProjection>).map((finding) => ({
          ref: finding.findingId,
          unitOrdinal: finding.unitOrdinal,
          tier: finding.severity,
          text: `「${finding.quote}」${finding.question}`,
        })),
    },
    assuranceAbsentReason: '',
    // The factual kind's finding classes: the severity tier of every located finding, and the
    // exclusion reason of every assertion Reference Integrity could not locate. Both are closed sets
    // and neither carries a quotation.
    findingCounts: (reduction) => [
      ...countByClass(
        reduction.components.findings as ReadonlyArray<FactualReviewFindingProjection>,
        'finding',
        (finding) => finding.severity,
      ),
      ...countByClass(
        reduction.components.excluded as ReadonlyArray<FactualReviewExcludedProjection>,
        'excluded',
        (excluded) => excluded.reason,
      ),
    ],
    buildUnitMessage: buildFactualReviewUnitMessage,
    parseUnitMessageHeader: parseFactualReviewUnitMessageHeader,
    requestDigest: (unitOrdinal, unitDigest) => factualReviewRequestDigest(promptDigest, unitOrdinal, unitDigest),
    parseUnitResult: (text, unit) =>
      parseFactualReviewUnitResult(text, { unitOrdinal: unit.ordinal, blockCount: factualReviewMessageBlockIds(unit).length }),
    reduce: (input) => {
      const reduction = reduceFactualReview({
        manifest: input.manifest,
        outcomes: input.outcomes as ReadonlyArray<FactualUnitOutcome>,
        reusedUnitOrdinals: input.reusedUnitOrdinals,
        blocks: input.blocks,
        research,
      });
      return {
        coverage: reduction.coverage,
        reducerClosure: reduction.reducerClosure,
        assurance: reduction.assurance,
        gaps: reduction.gaps,
        components: {
          findings: reduction.findings,
          excluded: reduction.excluded,
          assertionCounts: reduction.assertionCounts,
          research: reduction.research,
        },
        // The factual kind runs no contradiction pass: its conflicts, when it gains any, are between
        // an assertion and external evidence, and no evidence has been gathered.
        conflictCount: 0,
      };
    },
    unitRecord: (result) => ({ assertions: (result as FactualReviewUnitResult).assertions, ...((result as FactualReviewUnitResult).salvaged === undefined ? {} : { salvaged: (result as FactualReviewUnitResult).salvaged }) }),
    unitResultOfRecord: (record, unitOrdinal): FactualReviewUnitResult => ({
      ...(record.salvaged === undefined ? {} : { salvaged: record.salvaged as NonNullable<FactualReviewUnitResult['salvaged']> }),
      schema: FACTUAL_REVIEW_UNIT_RESULT_SCHEMA,
      unitOrdinal,
      assertions: record.assertions as FactualReviewUnitResult['assertions'],
    }),
    // The factual contract names a block by its position in the unit message, which a reused unit keeps.
    remapReusedResult: (result, predecessorUnit, newUnit) => carryPositionalResult(result as FactualReviewUnitResult, predecessorUnit, newUnit),
    revisionComponents: (body) => ({
      findings: body.findings,
      excluded: body.excluded,
      assertionCounts: body.assertionCounts,
      research: body.research,
      // A revision recorded before Issue #275 carries no sample; it is read as the Run it was.
      assuranceSample: body.assuranceSample ?? PRE_ASSURANCE_SAMPLE,
    }),
    // The factual kind runs no conflict pass; its unresolved items are findings, counted in their own axis.
    conflictCountOf: () => 0,
    mode: modeIndex(FACTUAL_REVIEW_MODES),
  };
}

/** The baseline unit result type, re-exported so the execution owner can remap a reused unit by lineage. */
export type { BaselineUnitResult };

/** The factual executor's admitted research contract; its findings retain the existing unresolved evidence states until #425. */
export function withFactualResearch(definition: AnalysisKindDefinition): AnalysisKindDefinition {
  const base = definition.platformToolBase ?? definition;
  if (base.kind !== FACTUAL_REVIEW_KIND) throw new Error('FACTUAL_RESEARCH_KIND_INVALID');
  const systemPrompt = base.systemPrompt.replace('不调用任何工具、不引用外部资料。', '可以使用本次计划声明的 websearch 与 webfetch。') + '\n' + [
    '联网核查：在本分析单元内，先针对一条最需要核实的真实世界背景事实调用 websearch，再输出原契约要求的 JSON。',
    '查询用你自己概括的公开事实主题，不发送稿件原文、引文、标题、作者或文件名。每一条查询只执行一次，不为获得更好的答案重试。',
    '只在必要时用 webfetch 读取检索结果中的 https 来源。basis 可以用简短来源名称与 URL 说明检索所见；不要把模型知识当作证据。',
    '如果单元只包含虚构设定，可检索一条与其时代或制度有关的公共背景事实，但不得把虚构设定当作事实错误。',
    '保持原有 assertions JSON 结构与定位规则；外部证据的留存和支持判断由后续来源流程完成，你不作事实定论。',
  ].join('\n');
  const promptContractDigest = sha256Hex(canonicalJson({ basePromptContractDigest: base.promptContractDigest, systemPrompt, platformTools: 'websearch-webfetch/1' }));
  return { ...base, platformToolBase: base, systemPrompt, promptContractDigest,
    requestDigest: (unitOrdinal, unitDigest) => factualReviewRequestDigest(promptContractDigest, unitOrdinal, unitDigest),
  };
}

// ---- Evidence Assurance Levels (Issue #901) ------------------------------------------------------------------------------

const FACTUAL_VERIFICATION_EXECUTION_STEPS = ['派生覆盖清单', '逐单元执行事实核查契约 v2 并按计划声明的工具查找证据', '按内容块文本确定性校验每条引文',
  '归约为事实核查发现', '形成结果集修订版'] as const;

/**
 * The factual kind at one Evidence Assurance Level (Issue #901; ui-ux-v2 ADR 0004). 快速整理 is v1 itself, byte for byte and
 * with no research wrap: no platform or local tool is declared and no research instruction is sent. 标准核查 and 严格核查 are
 * Factual Review Contract v2 at that level — the same unit message, kind, contract version, modes, reducer and assurance
 * sampling, with the v2 system section, unit result and records. Whether a Run is handed the tools a v2 plan may declare is
 * still the selected rule's and the model's to say.
 */
export function factualReviewLevelDefinition(level: EvidenceAssuranceLevel, research: ResearchCapability = new FixtureReplayResearchCapability(), occurrencePrompt = true): AnalysisKindDefinition {
  const base = factualReviewKindDefinition(research, occurrencePrompt);
  if (level === 'quick') return { ...base, evidenceAssuranceLevel: 'quick', researchDeclaration: { webSearch: false, searchEngine: null } };
  const currentContract = factualReviewPromptContractV2(level);
  const contract = occurrencePrompt ? currentContract : { ...currentContract, systemPrompt: preOccurrenceFactualPrompt(currentContract.systemPrompt) };
  const promptContractDigest = sha256Hex(canonicalJson(contract));
  const schemaDigest = sha256Hex(canonicalJson({
    contractVersion: FACTUAL_REVIEW_CONTRACT_VERSION,
    unitResultSchema: FACTUAL_REVIEW_UNIT_RESULT_V2_SCHEMA,
    promptContractDigest,
  }));
  return {
    ...base,
    evidenceAssuranceLevel: level,
    systemPrompt: contract.systemPrompt,
    promptContractDigest,
    unitResultSchema: FACTUAL_REVIEW_UNIT_RESULT_V2_SCHEMA,
    schemaDigest,
    executionSteps: FACTUAL_VERIFICATION_EXECUTION_STEPS,
    updateExecutionSteps: FACTUAL_VERIFICATION_EXECUTION_STEPS,
    requestDigest: (unitOrdinal, unitDigest) => factualReviewRequestDigest(promptContractDigest, unitOrdinal, unitDigest),
    parseUnitResult: (text, unit) =>
      parseFactualReviewUnitResultV2(text, { unitOrdinal: unit.ordinal, blockCount: factualReviewMessageBlockIds(unit).length }),
    unitRecord: (result) => factualReviewUnitRecordV2(result as FactualReviewUnitResultV2),
    unitResultOfRecord: (record, unitOrdinal) => factualReviewUnitResultOfRecordV2(record, unitOrdinal),
    remapReusedResult: (result, predecessorUnit, newUnit) => carryPositionalResult(result as FactualReviewUnitResultV2, predecessorUnit, newUnit),
  };
}

/**
 * Every factual definition a frozen plan may name, by its prompt-contract digest: 标准核查 and 严格核查, and the two that
 * predate the levels — v1 alone (also 快速整理's bytes) and v1 under the research wrap (#744) — so that a plan executes, and
 * replays, under exactly the contract it froze.
 */
export function factualReviewDefinitionsByDigest(research: ResearchCapability = new FixtureReplayResearchCapability()): ReadonlyMap<string, AnalysisKindDefinition> {
  const base = factualReviewKindDefinition(research);
  return new Map([
    factualReviewLevelDefinition('standard', research),
    factualReviewLevelDefinition('strict', research),
    withFactualResearch(base),
    base,
    factualReviewLevelDefinition('standard', research, false),
    factualReviewLevelDefinition('strict', research, false),
    withFactualResearch(factualReviewKindDefinition(research, false)),
    factualReviewKindDefinition(research, false),
  ].map((definition) => [definition.promptContractDigest, definition] as const));
}
