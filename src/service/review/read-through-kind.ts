import type { ReviewCategoryFindingProjection } from '../../shared/protocol.js';
import { canonicalJson, isRecord, normalizeLine, sha256Hex } from '../analysis/canonical.js';
import { countByClass, type AnalysisKindDefinition, type CrossUnitContext } from '../analysis/kind-definition.js';
import type { ClosedUnitOutcome } from '../analysis/reducers.js';
import { carryPositionalResult } from '../analysis/reused-result.js';
import { reviewCategoryMessageBlockIds, reviewCategoryRequestDigest, type ReviewCategoryContractInput } from './review-category-contract.js';
import type { KnowledgeTimeline } from '../../shared/protocol/editorial-content.js';
import type { ReadThroughContent } from './read-through-content.js';
import { resolveReadThroughJudgments, type ReadThroughJudgment } from './read-through-judgments.js';
import { READ_THROUGH_CHECK_INPUT_SCHEMA, READ_THROUGH_CHECK_RESULT_SCHEMA, READ_THROUGH_MAX_OUTPUT_TOKENS, READ_THROUGH_STAGE_LIMITS, READ_THROUGH_WINDOW_GRAPHEMES,
  READ_THROUGH_WINDOW_RESULT_SCHEMA, parseReadThroughCheck, parseReadThroughWindow, readThroughCheckInput, readThroughSystemPrompt, readingState, readingTimeline, pinnedSource, type ReadThroughInput, type ReadThroughCheckInput,
  type ReadThroughCheckResult, type ReadThroughWindowResult } from './read-through-contract.js';

export const READ_THROUGH_RESULT_SCHEMA = 'ai7.read-through.result/1' as const;
const CHECK_LABEL = '回读核对与判断修订';

/**
 * What one revision keeps of the read-through beside the review family's own components, under `readingJudgments` and
 * `readingLedger`. The store's two record checks order keys by code unit and by locale; these names sort alike under both.
 */
export interface ReadThroughRecord {
  readonly schema: typeof READ_THROUGH_RESULT_SCHEMA;
  readonly windowGraphemes: number;
  readonly judgments: readonly ReadThroughJudgment[];
  /** 谁在何时知道, for the reader and for each person apart; `null` when the pinned K03 rule did not run. */
  readonly timeline: KnowledgeTimeline | null;
  /** The content this Run froze and what it could not check. A gap is never a check without findings. */
  readonly content: Pick<ReadThroughContent, 'pin' | 'gaps'> | null;
  readonly check: { readonly state: 'closed' | 'gap' | 'not-run'; readonly code: string | null; readonly reason: string | null;
    readonly readBack: ReadThroughCheckResult['readBack']; readonly omitted: ReadThroughCheckInput['omitted'] };
}

/**
 * 按章通读 as one more review kind: the same Task, Run, checkpoints, budget, gate and Result Set as every category, over its own
 * windows and with one bounded dynamic stage in place of the bounded synthesis. `base` is the category as its contract compiles
 * it, whose header, modes and identity this kind keeps.
 */
export function readThroughKindDefinition(input: ReviewCategoryContractInput, frozen: ReadThroughInput, base: AnalysisKindDefinition): AnalysisKindDefinition {
  const clauseIds = input.clauses.map((clause) => clause.clauseId);
  const systemPrompt = readThroughSystemPrompt(input, frozen.content);
  const promptContractDigest = sha256Hex(canonicalJson({ contract: frozen.contract, content: frozen.content?.pin.digest ?? null, base: base.promptContractDigest, systemPrompt, windowGraphemes: READ_THROUGH_WINDOW_GRAPHEMES,
    maxOutputTokens: READ_THROUGH_MAX_OUTPUT_TOKENS, limits: READ_THROUGH_STAGE_LIMITS, results: [READ_THROUGH_WINDOW_RESULT_SCHEMA, READ_THROUGH_CHECK_RESULT_SCHEMA] }));
  const bound = (part: string): string => sha256Hex(canonicalJson({ part, promptContractDigest }));
  const checkDigest = bound('check');
  const checkInput = (closed: readonly ClosedUnitOutcome<unknown>[], context?: CrossUnitContext): ReadThroughCheckInput => {
    if (context === undefined) throw new Error('READ_THROUGH_CONTEXT_REQUIRED');
    const state = readingState(closed, context.manifest.units, context.blocks);
    return readThroughCheckInput(state, readingTimeline(frozen.content, state, pinnedSource(context.blocks)), new Set(closed.map((outcome) => outcome.unitOrdinal)), context.manifest.units);
  };
  const { legacyReviewContract: _legacy, reviewCrossChapter: _cross, ...family } = base;
  const steps = ['派生按章原文窗口与覆盖清单', '逐窗口通读原文并记读书账本', '检索线索、回读原文并寻找最强反例', '保留、降级或撤回判断'];
  return {
    ...family,
    ...(base.contractIdentity === undefined ? {} : { contractIdentity: { ...base.contractIdentity, digest: promptContractDigest } }),
    readThrough: frozen,
    windowGraphemes: READ_THROUGH_WINDOW_GRAPHEMES,
    dynamicStage: { limits: READ_THROUGH_STAGE_LIMITS, maxOutputTokens: READ_THROUGH_MAX_OUTPUT_TOKENS },
    systemPrompt,
    promptContractDigest,
    unitResultSchema: READ_THROUGH_WINDOW_RESULT_SCHEMA,
    schemaDigest: bound('schema'),
    reducerDigest: bound('reducer'),
    reducerStages: [...base.reducerStages, 'cross-chapter-consistency'],
    executionSteps: [...steps, '形成读书账本与结果集修订版'],
    updateExecutionSteps: [...steps, '追加读书账本与结果集修订版'],
    assurance: null,
    assuranceAbsentReason: '通读判断已由回读核对阶段逐条寻找反例，不另作抽样。',
    requestDigest: (ordinal, digest) => reviewCategoryRequestDigest(promptContractDigest, input.categoryId, ordinal, digest),
    parseUnitResult: (text, unit) => parseReadThroughWindow(text, { unitOrdinal: unit.ordinal, blockCount: reviewCategoryMessageBlockIds(unit).length, clauseIds }),
    unitRecord: (result) => { const { schema: _schema, unitOrdinal: _ordinal, ...window } = result as ReadThroughWindowResult; return { window }; },
    unitResultOfRecord: (record, unitOrdinal): ReadThroughWindowResult => ({ ...(record.window as Omit<ReadThroughWindowResult, 'schema' | 'unitOrdinal'>), schema: READ_THROUGH_WINDOW_RESULT_SCHEMA, unitOrdinal }),
    remapReusedResult: (result, predecessor, unit) => carryPositionalResult(result as ReadThroughWindowResult, predecessor, unit),
    crossUnit: { promptContractDigest: checkDigest, resultSchema: READ_THROUGH_CHECK_RESULT_SCHEMA,
      step: { label: CHECK_LABEL, minimumClosedUnits: 1, notEnoughReason: '没有读完任何原文窗口，回读核对未开始。', requiredForCompletion: true,
        buildMessage: (closed, _total, context) => canonicalJson(checkInput(closed, context)),
        requestDigest: (closed, context) => sha256Hex(canonicalJson({ contract: checkDigest, schema: READ_THROUGH_CHECK_INPUT_SCHEMA, input: checkInput(closed, context) })),
        parse: (text, closed, context) => parseReadThroughCheck(text, checkInput(closed, context), clauseIds, context?.readBack ?? null) } },
    reduce: (reduction) => {
      const closed = reduction.outcomes.filter((outcome): outcome is ClosedUnitOutcome<unknown> => outcome.state === 'closed');
      // The family's reducers own the coverage, closure and assurance axes; this kind has no unit findings of its own.
      const family = base.reduce({ ...reduction, crossUnit: { state: 'not-run', reason: '' }, outcomes: reduction.outcomes.map((outcome) => outcome.state === 'gap' ? outcome
        : { ...outcome, result: { schema: base.unitResultSchema, unitOrdinal: outcome.unitOrdinal, findings: [] } }) });
      const { units } = reduction.manifest, state = readingState(closed, units, reduction.blocks);
      const { crossUnit } = reduction;
      const judgments = resolveReadThroughJudgments(state, crossUnit, units, reduction.blocks, frozen.content);
      const timeline = readingTimeline(frozen.content, state, pinnedSource(reduction.blocks));
      const findings = judgments.flatMap((judgment): ReviewCategoryFindingProjection[] => judgment.findingId === null || judgment.primary === null ? [] : [{
        findingId: judgment.findingId, unitOrdinal: judgment.unitOrdinal, blockId: judgment.primary.blockId,
        sourceRange: { blockId: judgment.primary.blockId, fromGrapheme: judgment.primary.fromGrapheme, toGrapheme: judgment.primary.toGrapheme },
        quote: judgment.primary.text, severity: judgment.severity, note: normalizeLine(judgment.claim, 200), replacement: null, clauseId: judgment.clauseId, mergedFrom: [] }]);
      const open = judgments.filter((judgment) => !judgment.settled).length;
      const record: ReadThroughRecord = { schema: READ_THROUGH_RESULT_SCHEMA, windowGraphemes: READ_THROUGH_WINDOW_GRAPHEMES, judgments, timeline,
        content: frozen.content === null ? null : { pin: frozen.content.pin, gaps: frozen.content.gaps }, check: {
        state: crossUnit.state, code: crossUnit.state === 'gap' ? crossUnit.code : null, reason: crossUnit.state === 'closed' ? null : crossUnit.reason,
        readBack: crossUnit.state === 'closed' ? (crossUnit.result as ReadThroughCheckResult).readBack : null,
        omitted: readThroughCheckInput(state, timeline, new Set(closed.map((outcome) => outcome.unitOrdinal)), units).omitted } };
      const counts = family.components.findingCounts as import('../../shared/protocol.js').ReviewCategoryFindingCountsProjection;
      return { ...family,
        reducerClosure: { ...family.reducerClosure, stages: [...family.reducerClosure.stages, { stage: 'cross-chapter-consistency' as const,
          state: crossUnit.state === 'closed' ? open > 0 ? 'closed-with-gaps' as const : 'closed' as const : crossUnit.state === 'gap' ? 'closed-with-gaps' as const : 'not-run' as const, inputCount: judgments.length }] },
        assurance: { ...family.assurance, state: open > 0 || crossUnit.state !== 'closed' ? 'limited' : 'qualified', unresolvedItemCount: judgments.length,
          label: `语义/证据保证：${open > 0 || crossUnit.state !== 'closed' ? '有限' : '合格'} · ${judgments.length} 条判断 · ${open} 条待核 · 均待编辑处置` },
        components: { ...family.components, findings,
          findingCounts: { ...counts, listed: judgments.length, located: judgments.filter((judgment) => judgment.primary !== null).length,
            bySeverity: counts.bySeverity.map((row) => ({ severity: row.severity, count: judgments.filter((judgment) => judgment.severity === row.severity).length })) },
          readingLedger: state.entries, readingJudgments: record } };
    },
    findingCounts: (reduction) => countByClass((reduction.components.readingJudgments as ReadThroughRecord).judgments, 'judgment', (judgment) => judgment.standing),
    revisionComponents: (body) => ({ ...base.revisionComponents(body), readingLedger: Array.isArray(body.readingLedger) ? body.readingLedger : [], readingJudgments: isRecord(body.readingJudgments) ? body.readingJudgments : null }),
  };
}
