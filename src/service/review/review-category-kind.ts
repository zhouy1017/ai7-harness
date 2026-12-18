import {
  EDITORIAL_REVIEW_CONTRACT_VERSION,
  REVIEW_CATEGORY_MODE_LABELS,
  REVIEW_CATEGORY_MODE_MEANINGS,
  REVIEW_CATEGORY_TASK_MODES,
  REVIEW_CATEGORY_UPDATE_MODES,
  reviewCategoryExpectedOutcome,
  reviewCategoryKindId,
  reviewCategoryModeGoal,
  type ReviewCategoryExcludedProjection,
  type ReviewCategoryFindingProjection,
  type ReviewCategoryIdentityProjection,
  type ReviewCategoryTaskMode,
} from '../../shared/protocol.js';
import {
  ASSURANCE_SAMPLING_PROMPT_CONTRACT,
  ASSURANCE_SAMPLING_PROMPT_CONTRACT_DIGEST,
  ASSURANCE_SAMPLING_RESULT_SCHEMA,
} from '../analysis/assurance-sampling-contract.js';
import { canonicalJson, sha256Hex } from '../analysis/canonical.js';
import { countByClass, modeIndex, type AnalysisKindDefinition, type AnalysisModeDefinition, type ModeRecomputeScope, type CrossUnitContext } from '../analysis/kind-definition.js';
import { PRE_ASSURANCE_SAMPLE } from '../analysis/reducers.js';
import { carryPositionalResult } from '../analysis/reused-result.js';
import {
  REVIEW_CATEGORY_RESULT_SET_REVISION_SCHEMA,
  REVIEW_CATEGORY_SUCCESSOR_REVISION_SCHEMA,
  REVIEW_CATEGORY_UNIT_RESULT_SCHEMA,
  buildReviewCategoryUnitMessage,
  carriedDeliverables,
  parseReviewCategoryUnitMessageHeader,
  parseReviewCategoryUnitResult,
  reviewCategoryContract,
  reviewCategoryContractDigest,
  reviewCategoryMessageBlockIds,
  reviewCategoryRequestDigest,
  type ReviewCategoryContractInput,
  type ReviewCategoryUnitResult,
  REVIEW_CATEGORY_UNIT_RESULT_SCHEMA_V1,
  REVIEW_CROSS_CHAPTER_CONTRACT_DIGEST,
  REVIEW_CROSS_CHAPTER_RESULT_SCHEMA,
  reviewCrossChapterMessage,
  reviewCrossChapterRequestDigest,
  reviewUnitFixtureContractDigest,
  parseReviewCrossChapterResult,
  type ReviewCrossChapterResult,
} from './review-category-contract.js';
import { deliverablesDigest, sameDeliverablePlace } from './deliverable-comparison.js';
import { RecentCache } from '../recent-cache.js';
import { applyReviewCrossChapter, reduceReviewCategory, reviewCrossChapterInput, type ReviewUnitOutcome } from './review-category-reducers.js';
import type { LocalToolsRule } from '../provider/local-tools.js';
import { ruleNamedToolSchemas } from '../provider/platform-tools.js';
import { mapTaskMaterialBase } from '../task-material-references.js';
import { withModelClarification } from '../provider/clarification-contract.js';
import { readThroughKindDefinition } from './read-through-kind.js';

/**
 * One Review Category as an analysis kind (Issue #417, plan slice S69): `editorial-review/<categoryId>`,
 * read under its frozen `ai7.editorial-review/1` or `/2`, on the same real path as the baseline and the factual kind —
 * Task Intent, input checkpoint, Coverage Manifest, Plan Envelope, standard Run Authorization, Run,
 * Result Set Revision — through the same ledger, execution owner, Egress Gate and adapter.
 *
 * There is one contract, one reducer and this one function for every category, because a category is
 * configuration and not code. What differs between two categories is exactly what the function is
 * given, and all of it lands in the frozen prompt contract, so the contract digest — and through it
 * the schema digest every revision pins — is the category's own.
 *
 * The reducer descriptor is shared by the whole family: how findings are located, merged and excluded
 * does not depend on the category.
 */
// Describes occurrence selection and manuscript-slice quotation storage (#1471).
export const REVIEW_CATEGORY_REDUCER_DESCRIPTOR = {
  schema: 'ai7.editorial-review.reducers/2',
  stages: ['unit-validation', 'reference-integrity', 'finding-reduction', 'assurance-sampling'],
  referenceIntegrity: 'declared-block-first-message-search-first-ambiguous-match-or-whole-block-annotation',
  sourceRangeMapping: 'folded-utf16-code-units-to-source-graphemes',
  sourceRangeIntegrity: 'located-quotation-is-manuscript-grapheme-slice',
  wholeBlockAnnotation: 'unmatched-model-quote-kept-distinct',
  occurrence: 'optional-one-based-invalid-falls-back-to-ambiguous',
  punctuation: 'equivalent-punctuation-alignment',
  normalization: ['whitespace-collapse', 'fullwidth-halfwidth-ascii'],
  mergeRule: 'same-block-same-range-same-normalized-quotation-same-replacement',
  exclusionReasons: ['missing-block', 'not-exact-fetched'],
  certaintyPolicy: 'list-and-locate-never-decide',
} as const;

export const REVIEW_CATEGORY_REDUCER_DIGEST = sha256Hex(canonicalJson(REVIEW_CATEGORY_REDUCER_DESCRIPTOR));

const REVIEW_CATEGORY_REDUCER_STAGES = ['unit-validation', 'reference-integrity', 'finding-reduction'] as const;
const REVIEW_CATEGORY_CROSS_UNIT_ABSENT_REASON = '审阅类别没有跨单元归纳阶段。' as const;

const MODE_FACTS: Readonly<Record<ReviewCategoryTaskMode, { initial: boolean; recompute: ModeRecomputeScope }>> = {
  'review-first': { initial: true, recompute: 'everything' },
  'review-first-range': { initial: true, recompute: 'selected-range' },
  'review-again': { initial: false, recompute: 'everything' },
  'review-sync': { initial: false, recompute: 'changed' },
  'review-range': { initial: false, recompute: 'selected-range' },
};

/**
 * What a settled review Task tells its editor to do next. The execution owner's long-standing wording
 * names the baseline's three update actions, which a review category does not have.
 */
const REVIEW_SAFE_NEXT_ACTIONS = {
  completed: '在「审阅」中逐条处置发现；稿件变化后可只审改动过的章，或重新审阅所选范围或全书，每次都追加后继修订版。',
  'completed-with-gaps': '逐项查看缺口单元；缺口单元在下一次覆盖它的审阅中会重审，结果集修订版本身不会改写。已定位的发现仍可逐条处置。',
  failed: '核对运行失败原因；修复后可在「审阅」中重新准备并授权新的运行。',
  interrupted: '运行已在派发后中断；已完成单元的发现与缺口均已保留，续行需要在「审阅」中发起新的授权运行。',
  cancelled: '运行已按你的要求取消；已完成单元的发现与缺口均已保留，没有读到的单元记为未尝试。需要时可在「审阅」中发起新的授权运行。',
} as const;

/** The schema digest of one category: the contract version, the unit result schema, and the category's own frozen contract. */
export function reviewCategorySchemaDigest(promptContractDigest: string, version: 1 | 2 = 2): string {
  return sha256Hex(canonicalJson({
    contractVersion: version === 1 ? 'ai7.editorial-review/1' : EDITORIAL_REVIEW_CONTRACT_VERSION,
    unitResultSchema: version === 1 ? REVIEW_CATEGORY_UNIT_RESULT_SCHEMA_V1 : REVIEW_CATEGORY_UNIT_RESULT_SCHEMA,
    promptContractDigest,
  }));
}

export function reviewCategoryKindDefinition(input: ReviewCategoryContractInput, version: 1 | 2 = 2, tools?: LocalToolsRule): AnalysisKindDefinition {
  const names = tools?.declarations === undefined ? [] : ruleNamedToolSchemas(false, tools).map((schema) => schema.name);
  return compileReviewCategory(input, version, names);
}

// Historical prompt grammar: adding a future tool must not change any of these contracts.
const HISTORICAL_REVIEW_TOOL_NAMES = Object.freeze([
  'baseline_facts', 'exact_fetch', 'guideline_clause', 'read_blocks', 'retrieve', 'search_manuscript', 'term_table',
].sort((name, other) => name.localeCompare(other, 'en')));

/** Only the two tool-bearing grammars ever used for stock child plans. */
export function historicalStockToolDefinitions(input: ReviewCategoryContractInput): readonly [AnalysisKindDefinition, AnalysisKindDefinition] {
  return [compileReviewCategory(input, 2, HISTORICAL_REVIEW_TOOL_NAMES), compileReviewCategory(input, 2, HISTORICAL_REVIEW_TOOL_NAMES, false)];
}

/** Reconstruct known prompt bytes only; none of these objects grants tool or transmission authority. */
export function historicalReviewCategoryDefinitions(input: ReviewCategoryContractInput, version: 1 | 2): readonly AnalysisKindDefinition[] {
  if (version === 1) return [compileReviewCategory(input, 1, [])];
  if (version !== 2) throw new Error('REVIEW_CONTRACT_VERSION_UNSUPPORTED');
  const [tools, earlierTools] = historicalStockToolDefinitions(input);
  return [compileReviewCategory(input, 2, []), tools, compileReviewCategory(input, 2, [], false), earlierTools];
}

/**
 * A compiled category is a pure function of these inputs and reads nothing else, so it is kept by their content (Issue #1958):
 * whether a plan still stands is asked of the store every time and is never part of it. Each caller gets its own object, since
 * the owners attach their own readers to it.
 */
const COMPILED = new RecentCache<AnalysisKindDefinition>(64);
function compileReviewCategory(input: ReviewCategoryContractInput, version: 1 | 2, names: readonly string[], occurrencePrompt = version !== 1): AnalysisKindDefinition {
  const { deliverables, ...rest } = input;
  return { ...COMPILED.obtain(JSON.stringify([version, names, occurrencePrompt, Object.keys(input), rest, deliverables === undefined ? null : deliverablesDigest(deliverables)]),
    () => compiledReviewCategory(input, version, names, occurrencePrompt)) };
}

function compiledReviewCategory(input: ReviewCategoryContractInput, version: 1 | 2, names: readonly string[], occurrencePrompt: boolean): AnalysisKindDefinition {
  if (input.readThrough !== undefined) {
    // Its tools are the stage's own declared ones, so a rule's tool list never changes these prompt bytes.
    const { readThrough, ...category } = input;
    const definition = readThroughKindDefinition(input, readThrough, compileReviewCategory(category, 2, []));
    return Object.assign(definition, { reviewToolInput: input, reviewToolPromptDigest: definition.promptContractDigest });
  }
  const contract = reviewCategoryContract(input, version, names, occurrencePrompt);
  const category = contract.category;
  const promptContractDigest = reviewCategoryContractDigest(contract);
  const clauseIds = category.clauses.map((clause) => clause.clauseId);
  const synthesis = version === 2 && input.crossChapter !== undefined;
  const baseline = structuredClone(input.crossChapter?.baseline ?? null);
  const synthesisInput = (closed: readonly import('../analysis/reducers.js').ClosedUnitOutcome<unknown>[], context?: CrossUnitContext) => {
    if (context === undefined) throw new Error('REVIEW_CROSS_CHAPTER_CONTEXT_REQUIRED');
    return reviewCrossChapterInput({ categoryId: category.categoryId, ...context, outcomes: closed as readonly ReviewUnitOutcome[] }, baseline, reviewUnitFixtureContractDigest(contract));
  };
  const deliverableRefs = category.deliverables?.flatMap((document) => document.paragraphs.map((paragraph) => paragraph.ref));
  const carried = carriedDeliverables(contract);
  const samePlace = carried === null ? undefined : sameDeliverablePlace(category.deliverables!);
  const identity: ReviewCategoryIdentityProjection = {
    categoryId: category.categoryId,
    label: category.label,
    output: category.output,
    riskPointsOnly: category.riskPointsOnly,
  };
  const modes: ReadonlyArray<AnalysisModeDefinition> = REVIEW_CATEGORY_TASK_MODES.map((mode) => ({
    mode,
    goal: reviewCategoryModeGoal(category.label, mode),
    label: REVIEW_CATEGORY_MODE_LABELS[mode],
    meaning: REVIEW_CATEGORY_MODE_MEANINGS[mode],
    initial: MODE_FACTS[mode].initial,
    rangeBound: MODE_FACTS[mode].recompute === 'selected-range',
    recompute: MODE_FACTS[mode].recompute,
  }));
  const executionSteps = ['派生覆盖清单', `逐单元执行编辑审阅契约 v${version} ·「${category.label}」`, '按内容块文本确定性定位每条引文', '归约为审阅发现', '形成结果集修订版'];
  const definition: AnalysisKindDefinition = {
    ...(version === 1 ? {} : { legacyReviewContract: reviewCategoryKindDefinition(input, 1) }),
    kind: reviewCategoryKindId(category.categoryId),
    ...(synthesis ? { reviewCrossChapter: { baseline } } : {}),
    contractVersion: contract.contractVersion,
    ...(version === 1 ? {} : { contractIdentity: { contractId: 'ai7.editorial-review' as const, version, digest: promptContractDigest, categoryConfiguration: { version: category.procedure.version, digest: sha256Hex(canonicalJson(category)) } } }),
    expectedOutcome: reviewCategoryExpectedOutcome(category.label),
    taskGoal: reviewCategoryModeGoal(category.label, 'review-first'),
    initialMode: 'review-first',
    modes,
    updateModes: REVIEW_CATEGORY_UPDATE_MODES,
    // A review reads what it was asked to read. A unit outside the scope with no reusable result stays
    // unreviewed and says so, rather than being sent because the ledger wanted a whole manuscript.
    outOfScope: 'leave-unreviewed',
    systemPrompt: contract.systemPrompt,
    promptContractDigest,
    ...(category.deliverables === undefined ? {} : { retriesUnfinished: true as const, livePromptContractDigest: () => reviewCategoryContractDigest(reviewCategoryContract(input, version, names, occurrencePrompt)) }),
    unitResultSchema: contract.responseSchema,
    revisionSchema: REVIEW_CATEGORY_RESULT_SET_REVISION_SCHEMA,
    successorRevisionSchema: REVIEW_CATEGORY_SUCCESSOR_REVISION_SCHEMA,
    schemaDigest: synthesis ? sha256Hex(canonicalJson({ unitSchemaDigest: reviewCategorySchemaDigest(promptContractDigest, version),
      crossChapterContractDigest: REVIEW_CROSS_CHAPTER_CONTRACT_DIGEST })) : reviewCategorySchemaDigest(promptContractDigest, version),
    reducerDigest: synthesis ? sha256Hex(canonicalJson({ predecessor: REVIEW_CATEGORY_REDUCER_DIGEST, mergeRule: 'exact-block-grapheme-occurrence-and-replacement', synthesis: REVIEW_CROSS_CHAPTER_CONTRACT_DIGEST }))
      : samePlace !== undefined ? sha256Hex(canonicalJson({ predecessor: REVIEW_CATEGORY_REDUCER_DIGEST, mergeRule: 'overlapping-range-and-adjacent-deliverable-paragraph' })) : REVIEW_CATEGORY_REDUCER_DIGEST,
    reducerStages: synthesis ? [...REVIEW_CATEGORY_REDUCER_STAGES, 'cross-unit-reduction', 'cross-chapter-consistency'] : REVIEW_CATEGORY_REDUCER_STAGES,
    executionSteps: synthesis ? [...executionSteps.slice(0, -1), '按精确位置跨单元归并并保留来源', '一次跨章一致性综合', executionSteps.at(-1)!] : executionSteps,
    updateExecutionSteps: ['派生覆盖清单并计算审阅范围计划', '按血缘复用内容一致的已审单元', ...executionSteps.slice(1, 4),
      ...(synthesis ? ['按精确位置跨单元归并并保留来源', '一次跨章一致性综合'] : []), '追加结果集修订版'],
    crossUnit: synthesis ? { promptContractDigest: REVIEW_CROSS_CHAPTER_CONTRACT_DIGEST, resultSchema: REVIEW_CROSS_CHAPTER_RESULT_SCHEMA,
      step: { label: '跨章一致性', minimumClosedUnits: 1, notEnoughReason: '没有已闭合单元，跨章一致性未执行。', requiredForCompletion: true,
        buildMessage: (closed, _total, context) => reviewCrossChapterMessage(synthesisInput(closed, context)),
        requestDigest: (closed, context) => reviewCrossChapterRequestDigest(synthesisInput(closed, context)),
        parse: (text, closed, context) => parseReviewCrossChapterResult(text, synthesisInput(closed, context), clauseIds) } } : null,
    crossUnitAbsentReason: REVIEW_CATEGORY_CROSS_UNIT_ABSENT_REASON,
    assurance: {
      prompt: ASSURANCE_SAMPLING_PROMPT_CONTRACT,
      promptContractDigest: ASSURANCE_SAMPLING_PROMPT_CONTRACT_DIGEST,
      resultSchema: ASSURANCE_SAMPLING_RESULT_SCHEMA,
      // A category's sampleable findings are the ones Reference Integrity located: an excluded finding
      // has no source range to re-read it against, and its exclusion is already its reading. The
      // candidate states what the finding says — and, for a 修改建议, what it proposes — because that is
      // the claim a re-read of the unit's blocks can uphold or not.
      candidates: (reduction) =>
        (reduction.components.findings as ReadonlyArray<ReviewCategoryFindingProjection>).map((finding) => ({
          ref: finding.findingId,
          unitOrdinal: finding.unitOrdinal,
          tier: finding.severity,
          text: (finding.replacement === null
            ? `「${finding.quote}」${finding.note}`
            : `「${finding.quote}」→「${finding.replacement}」${finding.note}`)
            + (category.deliverables === undefined ? '' : category.deliverables.flatMap((document) => document.paragraphs
              .filter((paragraph) => paragraph.ref === finding.clauseId)
              .map((paragraph) => `\n交付物（只读比对数据）：${canonicalJson({ documentId: document.documentId, title: document.title,
                version: document.versionLabel, revisionId: document.revisionId, ...paragraph })}`)).join('')),
        })),
    },
    assuranceAbsentReason: '',
    safeNextActions: REVIEW_SAFE_NEXT_ACTIONS,
    // A category's finding classes: the severity of every located finding, and the exclusion reason of
    // every finding that could not be anchored. Both are closed sets and neither carries a quotation.
    findingCounts: (reduction) => [
      ...countByClass(
        reduction.components.findings as ReadonlyArray<ReviewCategoryFindingProjection>,
        'finding',
        (finding) => finding.severity,
      ),
      ...countByClass(
        reduction.components.excluded as ReadonlyArray<ReviewCategoryExcludedProjection>,
        'excluded',
        (excluded) => excluded.reason,
      ),
    ],
    buildUnitMessage: (unit, totalUnits, blocksById) => buildReviewCategoryUnitMessage(contract, unit, totalUnits, blocksById, carried?.(unit, totalUnits, blocksById).places),
    // A message of another category is not this kind's: the header names the category it belongs to.
    parseUnitMessageHeader: (text) => {
      const header = parseReviewCategoryUnitMessageHeader(text);
      return header === null || header.categoryId !== category.categoryId
        ? null
        : { ordinal: header.ordinal, total: header.total, unitDigest: header.unitDigest };
    },
    requestDigest: (unitOrdinal, unitDigest) => reviewCategoryRequestDigest(promptContractDigest, category.categoryId, unitOrdinal, unitDigest),
    parseUnitResult: (text, unit, blocks, totalUnits) => {
      // A finding may cite only what its own request carried.
      const own = carried === null || blocks === undefined || totalUnits === undefined ? null : carried(unit, totalUnits, blocks);
      const refs = own?.refs ?? deliverableRefs;
      return parseReviewCategoryUnitResult(text, {
        version,
        unitOrdinal: unit.ordinal,
        blockCount: reviewCategoryMessageBlockIds(unit).length,
        output: category.output,
        clauseIds: [...clauseIds, ...(refs ?? [])],
        ...(refs === undefined ? {} : { deliverableRefs: refs }),
        ...(own === null ? {} : { compared: own.compared }),
      });
    },
    reduce: (reductionInput) => {
      const local = reduceReviewCategory({
        categoryId: category.categoryId,
        manifest: reductionInput.manifest,
        outcomes: reductionInput.outcomes as ReadonlyArray<ReviewUnitOutcome>,
        reusedUnitOrdinals: reductionInput.reusedUnitOrdinals,
        blocks: reductionInput.blocks,
        exactOccurrences: synthesis,
        ...(samePlace === undefined ? {} : { samePlace }),
      });
      const reduction = synthesis ? applyReviewCrossChapter(local, reductionInput.crossUnit, category.categoryId) : local;
      return {
        coverage: reduction.coverage,
        reducerClosure: reduction.reducerClosure,
        assurance: reduction.assurance,
        gaps: reduction.gaps,
        components: {
          category: identity,
          findings: reduction.findings,
          excluded: reduction.excluded,
          findingCounts: reduction.findingCounts,
          ...(synthesis ? { crossChapterSynthesis: { ...reductionInput.crossUnit,
            ...(reductionInput.crossUnit.state === 'closed' ? { result: reductionInput.crossUnit.result as ReviewCrossChapterResult } : {}) } } : {}),
        },
        // A review category runs no conflict pass; what it leaves unresolved are its findings.
        conflictCount: 0,
      };
    },
    unitRecord: (result) => {
      const unit = result as ReviewCategoryUnitResult;
      return { ...(unit.salvaged === undefined ? {} : { salvaged: unit.salvaged }), findings: unit.findings, ...(unit.rejected === undefined ? {} : { rejected: unit.rejected, acceptedIndexes: unit.acceptedIndexes }),
        ...(unit.compared === undefined ? {} : { compared: unit.compared }) };
    },
    unitResultOfRecord: (record, unitOrdinal): ReviewCategoryUnitResult => ({
      ...(record.salvaged === undefined ? {} : { salvaged: record.salvaged as NonNullable<ReviewCategoryUnitResult['salvaged']> }),
      schema: contract.responseSchema,
      unitOrdinal,
      ...(record.rejected === undefined ? {} : { rejected: record.rejected as NonNullable<ReviewCategoryUnitResult['rejected']>, acceptedIndexes: record.acceptedIndexes as number[] }),
      findings: record.findings as ReviewCategoryUnitResult['findings'],
      ...(record.compared === undefined ? {} : { compared: record.compared as NonNullable<ReviewCategoryUnitResult['compared']> }),
    }),
    // The contract names a block by its position in the unit message, which a reused unit keeps.
    remapReusedResult: (result, predecessorUnit, newUnit) => carryPositionalResult(result as ReviewCategoryUnitResult, predecessorUnit, newUnit),
    revisionComponents: (body) => ({
      category: body.category,
      findings: body.findings,
      excluded: body.excluded,
      findingCounts: body.findingCounts,
      ...(body.crossChapterSynthesis === undefined ? {} : { crossChapterSynthesis: body.crossChapterSynthesis }),
      assuranceSample: body.assuranceSample ?? PRE_ASSURANCE_SAMPLE,
    }),
    conflictCountOf: () => 0,
    mode: modeIndex(modes),
  };
  return Object.assign(definition, { reviewToolInput: input, reviewToolPromptDigest: promptContractDigest,
    ...(names.length === 0 ? {} : { numberedReviewContract: reviewCategoryKindDefinition(input, 2) }) });
}

/** Policy selects prompt bytes only for new plans; both earlier prompt contracts remain reproducible. */
export function withReviewLocalTools(definition: AnalysisKindDefinition, tools: LocalToolsRule | null): AnalysisKindDefinition {
  if (definition.contractVersion === 'ai7.editorial-review/1') return definition;
  const owned = definition as AnalysisKindDefinition & { reviewToolPromptDigest?: string; numberedReviewContract?: AnalysisKindDefinition; toolPromptPredecessor?: AnalysisKindDefinition };
  if (tools?.declarations === undefined) return owned.toolPromptPredecessor ??
    (owned.reviewToolPromptDigest === definition.promptContractDigest ? owned.numberedReviewContract ?? definition : definition);
  const material = mapTaskMaterialBase(definition, (base) => withReviewLocalTools(base, tools));
  if (material !== null) return material;
  const input = (definition as AnalysisKindDefinition & { reviewToolInput?: ReviewCategoryContractInput }).reviewToolInput;
  if (input === undefined) return definition;
  const numbered = reviewCategoryKindDefinition(input, 2);
  const next = reviewCategoryKindDefinition(input, 2, tools);
  // Other wrappers retain their own proof; only this owner's exact base can be replaced here.
  if (owned.reviewToolPromptDigest === definition.promptContractDigest || definition.promptContractDigest === numbered.promptContractDigest) {
    return next.kind === definition.kind && next.contractVersion === definition.contractVersion
      && next.promptContractDigest === definition.promptContractDigest && next.systemPrompt === definition.systemPrompt
      && next.schemaDigest === definition.schemaDigest ? definition : next;
  }
  return definition;
}
export function pinnedReviewDefinition(definition: AnalysisKindDefinition, digest: string): AnalysisKindDefinition {
  const numbered = (definition as AnalysisKindDefinition & { numberedReviewContract?: AnalysisKindDefinition }).numberedReviewContract;
  const predecessor = (definition as AnalysisKindDefinition & { toolPromptPredecessor?: AnalysisKindDefinition }).toolPromptPredecessor;
  const input = (definition as AnalysisKindDefinition & { reviewToolInput?: ReviewCategoryContractInput }).reviewToolInput;
  const resolve = (candidates: readonly (AnalysisKindDefinition | undefined)[]): AnalysisKindDefinition | undefined => {
    for (const candidate of candidates) {
      if (candidate === undefined) continue;
      if (candidate.promptContractDigest === digest) return candidate;
      if (candidate.clarificationBase === undefined) {
        const clarified = withModelClarification(candidate);
        if (clarified.promptContractDigest === digest) return clarified;
      }
    }
    return undefined;
  };
  // Most reads already name the current contract; reconstruct historical grammars only for an old pin.
  return resolve([definition, predecessor, numbered, definition.legacyReviewContract])
    ?? (input === undefined ? undefined : resolve(historicalReviewCategoryDefinitions(input, 2))) ?? definition;
}
