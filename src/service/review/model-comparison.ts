import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { graphemesOf } from '../../shared/mark-anchor.js';
import { MODEL_SERVICE_ROUTE_BINDINGS, modelServiceChannelOf } from '../../shared/protocol/model-service.js';
import { REVIEW_FINDING_SEVERITY_LABELS, type ReviewCategoryFindingProjection } from '../../shared/protocol/review-runs.js';
import type { ReviewFindingIdentity } from '../../shared/protocol/finding-dialogue.js';
import { REVIEW_UNCHECKED_DISCLOSURE, withoutAnchorMarkers } from '../../shared/review-basis.js';
import type { ModelComparisonItem, ModelComparisonOperations, ModelComparisonPassage, ModelComparisonPreviewProjection, ModelComparisonProjection,
  ModelComparisonRecipient } from '../../shared/protocol/model-comparison.js';
import { sentReasoningEffort, validRuntimeExecutionConfig, type RuntimeExecutionConfig } from '../../shared/runtime-execution-config.js';
import { aiLockedBlocks } from '../ai-edit-locks.js';
import type { BaselineAnalysisStore } from '../analysis/baseline-analysis-store.js';
import { canonicalJson, sha256Hex } from '../analysis/canonical.js';
import { deriveCoverageManifest, type ManifestBlockInput } from '../analysis/coverage-manifest.js';
import { FACTUAL_REVIEW_KIND } from '../analysis/factual-review-contract.js';
import type { AnalysisKindDefinition } from '../analysis/kind-definition.js';
import { kindLocalTools } from '../analysis/live-kind-admission.js';
import { requestTokenBound } from '../analysis/request-reservations.js';
import { readTaskSkillUsage } from '../analysis/unit-skills.js';
import { bookBriefDefinition, withBookBrief } from '../book-brief-contract.js';
import type { CompositionOptions } from '../harness/primary-agent-harness.js';
import { ImportedSkills } from '../imported-skills.js';
import { resolveSourceCheckoutLaunchPolicySync, type ConfiguredProviderBinding } from '../launch-policy.js';
import { editorialMemoryDefinition } from '../learning/editorial-memory.js';
import { proposedChangeCheck } from '../learning/review-constraints.js';
import { transact } from '../manuscript/bounded-kernel.js';
import { workingBlock } from '../manuscript/working-positions.js';
import { withProcedureDefinition } from '../procedures/execution.js';
import { PROVIDER_ROUTE_PROFILES } from '../provider/deepseek-adapter.js';
import type { RemoteExecutionRoute } from '../provider/egress-gate.js';
import type { LocalToolsRule } from '../provider/local-tools.js';
import { STOCK_TYPOS_LEAF_LOCAL_TOOLS } from '../provider/model-fixture.js';
import { modelProfileFor } from '../provider/model-profile.js';
import { ruleNamedToolSchemas } from '../provider/platform-tools.js';
import type { PinnedLocalToolSources, RetrievalIndex } from '../retrieval/index.js';
import { requireStore, StoreError, UUID_PATTERN } from '../store-records.js';
import type { LaunchChoice } from '../task-launch-snapshots.js';
import type { ReviewCategoryConfigurationEntry } from './category-configuration.js';
import { findingContext } from './finding-context.js';
import { readReviewFindingAdoption, marksHeldByRevision } from './finding-dialogue.js';
import type { FindingExecution } from './finding-operations.js';
import type { ReadThroughJudgment } from './read-through-judgments.js';
import { capacityOf, comparePairs, comparisonFailureReason, comparisonConditions, comparisonManualSteps, comparisonVerdict, replacementForCard, toolSupportOf } from './model-comparison-conditions.js';
import type { ComparisonSend } from './model-comparison-execution.js';
import { latestModelComparison, modelComparisonOfCommand, recordModelComparison, recordModelComparisonResult, type ModelComparisonRecord, type ModelComparisonResult,
  type StoredModelComparison } from './model-comparison-store.js';

type Input<K extends keyof ModelComparisonOperations> = ModelComparisonOperations[K]['input'];
type Output<K extends keyof ModelComparisonOperations> = ModelComparisonOperations[K]['output'];

/** What this owner reads of the store. It writes its own two relations and nothing else. */
export interface ModelComparisonHost {
  readonly db: DatabaseSync;
  readonly codeRoot: string;
  readonly operationalScope: string;
  /** Maps the analysis and review ledgers' refusals to the store's own. */
  read<T>(operation: () => T): T;
  ledgerForRun(runRecordId: string): BaselineAnalysisStore;
  /** The category's configuration as the Review Run froze it. */
  categoryEntry(reviewRunId: string, categoryId: string): ReviewCategoryConfigurationEntry;
  /** The same category's contract without what the first reading can no longer use. */
  definitionWithout(reviewRunId: string, categoryId: string, dropMaterials: boolean): AnalysisKindDefinition;
  readonly guards: { material(runRecordId: string, ledger: BaselineAnalysisStore): string | null; influence(runRecordId: string): string | null; series(runRecordId: string): string | null };
  retrieval(input: { bookId: string; manuscriptId: string; revisionId: string; blockIds: ReadonlySet<string>; definition: AnalysisKindDefinition; sources: PinnedLocalToolSources | null }): RetrievalIndex;
  preferenceLines(taskIntentId: string): number;
  launchChoice(config: RuntimeExecutionConfig): LaunchChoice;
  /** The connection's generation while it is ready and still serves this binding; `null` otherwise. */
  connectionGeneration(binding: ConfiguredProviderBinding): string | null;
  modelLabel(route: string, modelId: string): string;
}

/** One trial reads a few places. More related evidence than this is counted and said, never dropped in silence. */
const MAX_PASSAGES = 12;
/** A whole trial's share for the tool rounds its frozen rule allows, over the bound of its first request. */
const TOOL_ROUNDS = 5;
const NOT_A_MODEL_FINDING = '这条不是由模型提出的，不能换模型试读。';
const FACTUAL = '事实核查要联网逐条查证，不能换模型试读。请重新审阅这一类。';
const SERIES_MOVED = '第一次参考的书系知识后来有改动，不能照原样再读。请重新审阅这一类。';
const DELIVERABLES_MOVED = '第一次比对的交付物后来有改动，不能照原样再读。请重新审阅这一类。';
const SCOPE = '这次打开的方式不发送到模型服务，不能换模型试读。';
const STALE = '原文已经改动，不能照原样再读。请重新审阅这一类。';
const SAME_MODEL = '这就是第一次用的模型。请换一个模型再试读。';
const CHOOSE = '请先选择要换用的模型。';
const CAPACITY = '这个模型一次装不下这几段和审阅要求，请换一个模型。';
const CHANGED = '看过说明之后，原文、参考依据、模型或连接有了变化，没有发送。请重新看一遍再开始。';

const flights = new WeakMap<DatabaseSync, Set<string>>();

export class ModelComparisons {
  constructor(private readonly host: ModelComparisonHost) {}

  preview(input: Input<'previewModelComparison'>): Output<'previewModelComparison'> { return this.host.read(() => this.#plan(input, input.executionConfig ?? null).preview); }

  inspect(input: Input<'inspectModelComparison'>): Output<'inspectModelComparison'> {
    return this.host.read(() => {
      const { finding } = this.#card(input), latest = latestModelComparison(this.host.db, finding);
      return { finding, comparison: latest === null ? null : this.#projection(latest) };
    });
  }

  async start(input: Input<'startModelComparison'>, send: ComparisonSend | null, execution?: FindingExecution): Promise<Output<'startModelComparison'>> {
    const { db } = this.host;
    execution?.signal.throwIfAborted();
    requireStore(typeof input.clientCommandId === 'string' && UUID_PATTERN.test(input.clientCommandId) && typeof input.receipt === 'string', 'MODEL_COMPARISON_INVALID', '试读请求无效。');
    const prior = modelComparisonOfCommand(db, input.clientCommandId);
    if (prior !== null) {
      requireStore(prior.record.reviewRunId === input.reviewRunId && prior.record.findingId === input.findingId && prior.record.receipt === input.receipt, 'MODEL_COMPARISON_CONFLICT', '这次试读标识已用于另一次试读。');
      return this.host.read(() => this.#projection(prior));
    }
    const plan = this.host.read(() => this.#plan(input, input.executionConfig));
    const { preview, ready } = plan;
    requireStore(preview.blocked === null && ready !== null, 'MODEL_COMPARISON_UNAVAILABLE', preview.blocked ?? CHOOSE);
    requireStore(preview.receipt === input.receipt, 'MODEL_COMPARISON_CHANGED', CHANGED);
    requireStore(send !== null, 'MODEL_COMPARISON_UNAVAILABLE', SCOPE);
    const key = `${input.reviewRunId}/${input.findingId}`, active = flights.get(db) ?? new Set<string>();
    flights.set(db, active);
    requireStore(!active.has(key), 'MODEL_COMPARISON_BUSY', '这条意见正在试读，请等它读完。');
    active.add(key);
    const release = (): void => { active.delete(key); };
    execution?.signal.addEventListener('abort', release, { once: true });
    const stands = ready.stands;
    const comparisonId = randomUUID(), startedAt = new Date().toISOString();
    const record: ModelComparisonRecord = { ...ready.record, comparisonId, startedAt, clientCommandId: input.clientCommandId, receipt: input.receipt };
    /** Asked before every request: the recipient and its key, the rules' standing and the passages themselves. */
    const current = (): boolean => { try { return this.host.read(stands); } catch { return false; } };
    let recorded = false;
    try {
      const answer = await send({ definition: ready.definition, message: ready.message, binding: record.second.binding, localTools: ready.localTools, retrieval: ready.retrieval,
        usageCeiling: record.second.usageCeiling, current, signal: execution?.signal, beforeFirstSend: () => {
          execution?.beforeSend();
          requireStore(!db.isTransaction, 'MODEL_COMPARISON_BUSY', '请等待上一条操作完成。');
          transact(db, () => recordModelComparison(db, record));
          recorded = true;
        } });
      execution?.signal.throwIfAborted();
      const settle = (): ModelComparisonProjection => {
        const recordedAt = new Date().toISOString(), common = { recordedAt, requests: answer.requests, usage: answer.usage };
        const read = answer.kind === 'answered' && answer.text !== null ? this.host.read(() => ready.read(answer.text!)) : null;
        const result: ModelComparisonResult = read !== null ? { ...common, outcome: 'completed', code: null, ...read }
          : { ...common, outcome: answer.kind === 'answered' ? 'unreadable' : answer.kind, code: answer.code, items: [], unplaced: 0 };
        transact(db, () => recordModelComparisonResult(db, comparisonId, result));
        return this.host.read(() => this.#projection({ record, result }));
      };
      return execution === undefined ? settle() : await execution.settle(settle);
    } catch (error) {
      // A refusal before the first request leaves no record. Anything later stays the sent attempt it is, read back on return.
      if (recorded && !(error instanceof StoreError)) throw new StoreError('MODEL_COMPARISON_INTERRUPTED', '试读中断了，结果不明，不会自动重发。');
      throw error;
    } finally {
      execution?.signal.removeEventListener('abort', release);
      release();
    }
  }

  #card(input: ReviewFindingIdentity) {
    requireStore(typeof input?.reviewRunId === 'string' && typeof input.findingId === 'string', 'REVIEW_FINDING_INVALID', '缺少审阅发现。');
    return findingContext(this.host.db, input);
  }

  #recipient(binding: ConfiguredProviderBinding): ModelComparisonRecipient {
    const channel = modelServiceChannelOf(binding.route);
    return { providerLabel: channel === null ? binding.route : MODEL_SERVICE_ROUTE_BINDINGS[channel].providerLabel, modelLabel: this.host.modelLabel(binding.route, binding.model),
      effort: sentReasoningEffort(binding.reasoningEffort) };
  }

  /** Everything one trial is made of, derived from the first reading's own frozen records. A read: nothing is written or sent. */
  #plan(input: ReviewFindingIdentity, config: RuntimeExecutionConfig | null) {
    const { host } = this, { db } = host;
    const card = this.#card(input), { finding, frozen, source } = card;
    requireStore(frozen !== null, 'MODEL_COMPARISON_UNAVAILABLE', NOT_A_MODEL_FINDING);
    const entry = host.categoryEntry(finding.reviewRunId, source.categoryId);
    const ledger = host.ledgerForRun(frozen.runRecordId);
    requireStore(ledger.kind !== FACTUAL_REVIEW_KIND && ledger.kind.startsWith('editorial-review/'), 'MODEL_COMPARISON_UNAVAILABLE', FACTUAL);
    const plan = ledger.frozenPlan(frozen.taskId, frozen.binding.planEnvelopeDigest);
    const envelope = plan.components['plan-envelope'] as { promptContractDigest: string; compositionVersion?: number; compositionOptions?: CompositionOptions };
    const provider = plan.components['provider-resolution-plan'] as { runBudgetCeiling: unknown; webAccess?: unknown; webToolsBackend?: unknown };
    const original = ledger.definitionForRun(frozen.runRecordId, envelope.promptContractDigest);
    requireStore(original.promptContractDigest === envelope.promptContractDigest, 'REVIEW_RECORD_INVALID', '无法核对原审阅记录。');

    const { manuscriptId, revisionId } = plan.checkpoint;
    const all = ledger.readRevisionBlocks(manuscriptId, revisionId);
    const wanted = new Set([source.blockId, ...evidenceBlocks(source, ledger, card.bookId)]);
    const related = all.filter((block) => wanted.has(block.blockId) && block.blockId !== source.blockId);
    const kept = new Set([source.blockId, ...related.slice(0, MAX_PASSAGES - 1).map((block) => block.blockId)]);
    const blocks = all.filter((block) => kept.has(block.blockId));
    requireStore(blocks.some((block) => block.blockId === source.blockId), 'REVIEW_RECORD_INVALID', '无法核对原审阅记录。');
    const passages: ModelComparisonPassage[] = blocks.map((block) => ({ blockId: block.blockId, position: block.position, role: block.blockId === source.blockId ? 'disputed' : 'related', text: block.text }));
    const stale = card.stale || blocks.some((block) => workingBlock(db, card.branchId, block.blockId)?.digest !== block.digest);

    const materialChange = host.guards.material(frozen.runRecordId, ledger), influenceChange = host.guards.influence(frozen.runRecordId);
    const barred = host.guards.series(frozen.runRecordId) !== null ? SERIES_MOVED : materialChange !== null && entry.deliverables !== undefined ? DELIVERABLES_MOVED : null;
    const definition = materialChange === null && influenceChange === null ? original : rebuilt(original, host.definitionWithout(finding.reviewRunId, source.categoryId, materialChange !== null));

    const chosen = config === null ? null : this.#choose(config);
    const first: ConfiguredProviderBinding = frozen.connection, second = chosen?.binding ?? null;
    const model = second === null ? null : modelProfileFor(second.route as RemoteExecutionRoute, second.model);
    const firstTools = envelope.compositionVersion === 3 || envelope.compositionVersion === 4 ? STOCK_TYPOS_LEAF_LOCAL_TOOLS
      : kindLocalTools(resolveSourceCheckoutLaunchPolicySync(host.codeRoot, 'ordinary-production', first), definition.kind);
    const support = model === null ? 'to-check' as const : toolSupportOf(model);
    const localTools = support === 'unsupported' ? null : firstTools;
    const message = trialMessage(definition, blocks, { bookId: card.bookId, manuscriptId, branchId: card.branchId, revisionId });
    const answerTokens = second === null ? null : PROVIDER_ROUTE_PROFILES[second.route as RemoteExecutionRoute].maxOutputTokens;
    const schemas = localTools === null ? [] : ruleNamedToolSchemas(false, localTools);
    const bound = answerTokens === null ? null : requestTokenBound({ system: definition.systemPrompt, tools: schemas, messages: [{ role: 'user', content: message.text }] }, answerTokens);
    const usageCeiling = bound === null ? null : bound * (localTools === null ? 1 : 1 + TOOL_ROUNDS);
    const capacity = model === null ? 'to-check' as const : capacityOf(model.context.tokens, `${definition.systemPrompt}${JSON.stringify(schemas)}${message.text}`, answerTokens);
    const conditions = comparisonConditions({ manuscriptLabel: plan.checkpoint.revisionLabel.replace(/^r(\d+)$/u, '第 $1 稿'),
      categoryLabel: entry.label, passageCount: passages.length, omittedPassages: related.length + 1 - passages.length,
      clauses: entry.guidelineDocuments.reduce((count, document) => count + document.clauses.length, 0), brief: briefOf(original) !== null,
      preferences: { count: host.preferenceLines(frozen.taskId) + (editorialMemoryDefinition(original)?.memory.lines.length ?? 0), current: influenceChange === null },
      materials: { titles: original.materialReferences?.sources.map((material) => material.title) ?? [], current: materialChange === null },
      skills: this.#skills(frozen.runRecordId, card.bookId), tools: { first: firstTools !== null, second: support },
      web: provider.webAccess !== undefined || provider.webToolsBackend !== undefined, laterStages: original.crossUnit !== null || original.dynamicStage !== undefined,
      effort: { first: sentReasoningEffort(first.reasoningEffort), second: second === null ? sentReasoningEffort(first.reasoningEffort) : sentReasoningEffort(second.reasoningEffort) },
      capacity, budget: { first: ceilingOf(provider.runBudgetCeiling), second: usageCeiling } });
    const generation = second === null ? null : host.connectionGeneration(second);
    const blocked = host.operationalScope !== 'ordinary-production' ? SCOPE : stale ? STALE : barred !== null ? barred : chosen === null ? CHOOSE : chosen.refusal !== null ? chosen.refusal
      : second === null || model === null || generation === null ? '所选模型的连接现在不能使用，请在「设置 › 模型服务」处理后再试。'
        : second.route === first.route && second.model === first.model ? SAME_MODEL : capacity === 'too-small' ? CAPACITY : null;
    const facts = { finding, categoryLabel: entry.label, passages, omittedPassages: related.length + 1 - passages.length, conditions, verdict: comparisonVerdict(conditions) };
    const firstRecipient = this.#recipient(first), secondRecipient = second === null ? null : this.#recipient(second);
    const receipt = blocked !== null || second === null ? null : sha256Hex(canonicalJson({ finding, conditions, revisionId, blocks: blocks.map((block) => [block.blockId, block.digest]),
      contract: definition.promptContractDigest, message: sha256Hex(message.text), first: frozen.binding.bindingDigest, second, generation, usageCeiling }));
    const preview: ModelComparisonPreviewProjection = { ...facts, first: firstRecipient, second: secondRecipient, expectedUsage: usageCeiling, blocked, receipt };
    const ready = receipt === null || second === null || secondRecipient === null || generation === null ? null : {
      stands: (): boolean => host.connectionGeneration(second) === generation && host.guards.material(frozen.runRecordId, ledger) === materialChange &&
        host.guards.influence(frozen.runRecordId) === influenceChange && host.guards.series(frozen.runRecordId) === null &&
        blocks.every((block) => workingBlock(db, card.branchId, block.blockId)?.digest === block.digest),
      definition, message: message.text, localTools: localTools as LocalToolsRule | null, read: message.read,
      retrieval: (): RetrievalIndex => host.retrieval({ bookId: card.bookId, manuscriptId, revisionId, blockIds: kept, definition, sources: ledger.pinnedToolSources(card.bookId, envelope.compositionOptions) }),
      record: { schema: 'ai7.model-comparison/1' as const, ...finding, categoryId: source.categoryId, categoryLabel: entry.label, manuscript: { manuscriptId, branchId: card.branchId, revisionId },
        passages: blocks.map((block, index) => ({ blockId: block.blockId, position: block.position, role: passages[index]!.role, digest: block.digest })), omittedPassages: facts.omittedPassages,
        conditions, verdict: facts.verdict,
        first: { recipient: firstRecipient, runRecordId: frozen.runRecordId, taskIntentId: frozen.taskId, planEnvelopeDigest: frozen.binding.planEnvelopeDigest,
          bindingDigest: frozen.binding.bindingDigest, promptContractDigest: original.promptContractDigest },
        second: { recipient: secondRecipient, binding: second, credentialUpdatedAt: generation, promptContractDigest: definition.promptContractDigest, messageDigest: sha256Hex(message.text),
          tools: schemas.map((schema) => schema.name), usageCeiling } },
    };
    return { preview, ready };
  }

  /** The editor's own choice for this one reading. It is resolved and never stored as a default or a remembered choice. */
  #choose(config: RuntimeExecutionConfig): { binding: ConfiguredProviderBinding | null; refusal: string | null } {
    requireStore(validRuntimeExecutionConfig(config), 'MODEL_COMPARISON_INVALID', '试读请求无效。');
    if (this.host.operationalScope !== 'ordinary-production') return { binding: null, refusal: SCOPE };
    if (config.modelId === undefined || config.modelConnectionId === undefined) return { binding: null, refusal: CHOOSE };
    try { return { binding: this.host.launchChoice(config).binding, refusal: null }; } catch (error) {
      if (!(error instanceof StoreError)) throw error;
      return { binding: null, refusal: error.message };
    }
  }

  #skills(runRecordId: string, bookId: string): string[] {
    const used = [...new Set(readTaskSkillUsage(this.host.db, runRecordId, bookId).map((entry) => entry.revisionId))];
    const skills = used.length === 0 ? null : new ImportedSkills(this.host.db);
    return used.map((revisionId) => skills!.revision(revisionId).name);
  }

  #projection({ record, result }: StoredModelComparison): ModelComparisonProjection {
    const { db } = this.host, finding: ReviewFindingIdentity = { reviewRunId: record.reviewRunId, findingId: record.findingId };
    const card = this.#card(finding), ids = new Set(record.passages.map((passage) => passage.blockId));
    const texts = new Map(db.prepare(`SELECT block_id, text FROM manuscript_block_versions WHERE revision_id = ? AND block_id IN (SELECT value FROM json_each(?))`)
      .all(record.manuscript.revisionId, JSON.stringify([...ids])).map((row) => [String(row.block_id), String(row.text)] as const));
    const firstItems = db.prepare(`SELECT canonical_json FROM review_findings WHERE review_run_id = ? AND category_id = ? AND block_id IN (SELECT value FROM json_each(?)) ORDER BY ordinal`)
      .all(record.reviewRunId, record.categoryId, JSON.stringify([...ids])).map((row) => {
        const entry = JSON.parse(String(row.canonical_json)) as typeof card.source & { findingId: string; severity: keyof typeof REVIEW_FINDING_SEVERITY_LABELS };
        return { itemId: entry.findingId, blockId: entry.blockId, fromGrapheme: entry.fromGrapheme, toGrapheme: entry.toGrapheme, quote: entry.quote,
          note: withoutAnchorMarkers(entry.note.replace(REVIEW_UNCHECKED_DISCLOSURE, '')),
          severityLabel: REVIEW_FINDING_SEVERITY_LABELS[entry.severity], replacement: entry.replacement };
      });
    const secondItems = result?.items ?? [];
    const held = proposedChangeCheck(db, card.bookId, card.branchId), locked = aiLockedBlocks(db, card.branchId, [...ids]).locked;
    const judged = (item: Omit<ModelComparisonItem, 'touchesKept'>): ModelComparisonItem => ({ ...item,
      touchesKept: item.replacement === null ? null : locked.has(item.blockId) ? '这一段已锁定，不让 AI 改。' : held(item, item.replacement) });
    const stale = card.stale || record.passages.some((passage) => workingBlock(db, card.branchId, passage.blockId)?.digest !== passage.digest);
    const outcome = result?.outcome ?? (flights.get(db)?.has(`${record.reviewRunId}/${record.findingId}`) === true ? 'running' : 'outcome-unknown');
    const compared = outcome === 'completed' ? comparePairs(firstItems, secondItems) : { pairs: [], onlyFirst: [], onlySecond: [] };
    const second = secondItems.map(judged);
    // Every condition the card's own writing step asks for. The step itself checks them again before it writes.
    const open = outcome === 'completed' && !stale && card.pending && card.source.markId !== null && readReviewFindingAdoption(db, finding) === null && !marksHeldByRevision(db, [card.source.markId]).has(card.source.markId);
    return { finding, comparisonId: record.comparisonId, startedAt: record.startedAt, outcome, failure: outcome === 'failed' ? comparisonFailureReason(result!.code) : null, categoryLabel: record.categoryLabel, omittedPassages: record.omittedPassages,
      passages: record.passages.map(({ digest: _digest, ...passage }) => ({ ...passage, text: texts.get(passage.blockId) ?? '' })), conditions: record.conditions, verdict: record.verdict,
      first: { recipient: record.first.recipient, items: firstItems.map(judged) }, second: { recipient: record.second.recipient, items: second }, ...compared,
      manualSteps: outcome !== 'completed' ? [] : comparisonManualSteps({ first: firstItems, second: secondItems, ...compared, unplaced: result!.unplaced, noWebCheck: record.conditions.some((entry) => entry.id === 'web' && entry.state === 'different') }),
      usage: result?.usage ?? null, stale,
      usable: !open ? [] : second.flatMap((item) => {
        const text = item.touchesKept === null ? replacementForCard(card.source, item) : null;
        return text === null || text === card.source.quote ? [] : [{ itemId: item.itemId, text, note: item.note }];
      }) };
  }
}

/** The places the finding itself rests on, as the first reading's own result names them: its basis, a synthesis' evidence, a judgement's premises. */
function evidenceBlocks(source: ReturnType<typeof findingContext>['source'] & { readonly kindRef?: string; readonly resultSetRevisionId?: string | null }, ledger: BaselineAnalysisStore, bookId: string): string[] {
  const own = source.basis.flatMap((basis) => basis.blockId === null ? [] : [basis.blockId]);
  if (source.resultSetRevisionId == null) return own;
  const revision = ledger.inspectRevision(bookId, source.resultSetRevisionId) as unknown as { readonly findings?: readonly ReviewCategoryFindingProjection[]; readonly readingJudgments?: { readonly judgments: readonly ReadThroughJudgment[] } | null };
  const finding = revision.findings?.find((entry) => entry.findingId === source.kindRef), judgment = revision.readingJudgments?.judgments.find((entry) => entry.findingId === source.kindRef);
  return [...own, ...(finding?.crossChapter?.evidence ?? []).map((entry) => entry.sourceRange.blockId),
    ...(judgment?.premises ?? []).flatMap((premise) => premise.anchor === null ? [] : [premise.anchor.blockId]), ...(judgment?.counterexample == null ? [] : [judgment.counterexample.anchor.blockId])];
}

const briefOf = (definition: AnalysisKindDefinition) => bookBriefDefinition(editorialMemoryDefinition(definition)?.base ?? definition);

/** The first reading's own procedure and brief over the contract without what has moved. */
function rebuilt(original: AnalysisKindDefinition, base: AnalysisKindDefinition): AnalysisKindDefinition {
  const brief = briefOf(original), procedure = (brief?.base ?? editorialMemoryDefinition(original)?.base ?? original).procedureBinding;
  return withBookBrief(procedure === undefined ? base : withProcedureDefinition(base, procedure.document, procedure.pin), brief?.envelope ?? null);
}

function ceilingOf(value: unknown): number | null {
  return typeof value === 'object' && value !== null && 'maxTotalTokens' in value && typeof value.maxTotalTokens === 'number' ? value.maxTotalTokens : null;
}

/** The passages as one reading unit of the frozen contract, and the reader of its answer: the contract's own parser and reducer. */
function trialMessage(definition: AnalysisKindDefinition, blocks: readonly ManifestBlockInput[], source: { bookId: string; manuscriptId: string; branchId: string; revisionId: string }) {
  // Headings would each open a unit of their own. All the passages are read together, as places that answer one another.
  const manifest = deriveCoverageManifest({ ...source, revisionLabel: 'r1',
    revisionDigest: sha256Hex(canonicalJson(blocks.map((block) => block.digest))), windowGraphemes: Number.MAX_SAFE_INTEGER,
    blocks: blocks.map((block, index) => ({ ...block, position: index + 1, kind: 'paragraph' as const, level: null })) });
  const byId = new Map(blocks.map((block) => [block.blockId, block] as const)), unit = manifest.units[0]!;
  const read = (text: string): Pick<ModelComparisonResult, 'items' | 'unplaced'> | null => {
    // This reading is the only request: what it may cite is what its own message carried, not what another part of a review would.
    const parsed = definition.parseUnitResult(text, unit, byId, manifest.units.length);
    if (!parsed.ok) return null;
    const { components } = definition.reduce({ manifest, outcomes: [{ unitOrdinal: unit.ordinal, state: 'closed', result: parsed.result }], reusedUnitOrdinals: new Set(),
      blocks: byId, crossUnit: { state: 'not-run', reason: '' } });
    const excluded = components.excluded as readonly unknown[] | undefined, reading = components.readingJudgments as { readonly judgments: readonly ReadThroughJudgment[] } | undefined;
    // 按章通读 makes a card only of what it read back and checked. A trial has no such step, which its conditions say, and shows what was raised.
    const findings = reading === undefined ? (components.findings as readonly ReviewCategoryFindingProjection[]).map((entry) => ({ ...entry, itemId: entry.findingId,
      place: entry.quotation === undefined || entry.quotation.level === 'verbatim' ? entry.sourceRange : null }))
      : reading.judgments.map((entry) => ({ itemId: entry.judgmentKey, place: entry.primary, note: entry.claim, severity: entry.severity, replacement: null }));
    const items = findings.flatMap(({ itemId, place, note, severity, replacement }): ModelComparisonResult['items'][number][] => {
      const block = place === null ? undefined : byId.get(place.blockId);
      if (place === null || block === undefined) return [];
      // Only the manuscript's own words are shown as a quotation, whatever the answer wrote.
      const { blockId } = place, fromGrapheme = place.fromGrapheme ?? 0, toGrapheme = place.toGrapheme ?? graphemesOf(block.text).length;
      const quote = graphemesOf(block.text).slice(fromGrapheme, toGrapheme).join('');
      return quote === '' ? [] : [{ itemId, blockId, fromGrapheme, toGrapheme, quote, note: withoutAnchorMarkers(note), severityLabel: REVIEW_FINDING_SEVERITY_LABELS[severity], replacement }];
    });
    return { items, unplaced: findings.length - items.length + (excluded?.length ?? 0) };
  };
  return { text: definition.buildUnitMessage(unit, manifest.units.length, byId), read };
}
