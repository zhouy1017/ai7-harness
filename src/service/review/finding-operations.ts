import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { ApplyChangeSuggestionInput, FindingDialogueOperations, ReviewFindingDialogueProjection, ReviewFindingDialogueTurn,
  ReviewFindingIdentity, ReviewFindingRevision } from '../../shared/protocol.js';
import { isPublicSampleBookSourceDigest } from '../../shared/public-samplebooks.js';
import { canonicalJson } from '../analysis/canonical.js';
import { transact } from '../manuscript/bounded-kernel.js';
import { requireStore, StoreError, UUID_PATTERN } from '../store-records.js';
import { appendFindingTurn, findingHistory, marksHeldByRevision, readReviewFindingAdoption, readReviewFindingRevision } from './finding-dialogue.js';
import { findingContext, unavailable, type FindingContext } from './finding-context.js';
import { appliedWording } from './decided-wording.js';
import { findingMaterial } from './finding-material.js';
import { parseFindingAnswer, validField } from './finding-contract.js';
import type { FastRoleAnswer } from '../fast-role/fast-role-execution.js';
import type { ConfiguredProviderBinding } from '../launch-policy.js';

type Input<T extends keyof FindingDialogueOperations> = FindingDialogueOperations[T]['input'];
export interface FindingExecution {
  readonly signal: AbortSignal;
  beforeSend(): void;
  settle<T>(operation: () => T): Promise<T>;
}
export type FindingSend = (binding: ConfiguredProviderBinding, message: string, beforeSend: (current?: () => boolean) => void, signal?: AbortSignal) => Promise<FastRoleAnswer>;
type Apply = (input: ApplyChangeSuggestionInput, revision?: ReviewFindingRevision) => void;
const flights = new WeakMap<DatabaseSync, Set<string>>();

function requireOpen(card: FindingContext) {
  requireStore(!card.stale, 'REVIEW_FINDING_STALE', '原文已变，请重新审阅。');
  requireStore(card.pending, 'REVIEW_FINDING_NOT_PENDING', '这条发现已经处理。');
}

export class FindingOperations {
  constructor(private readonly db: DatabaseSync, private readonly apply: Apply) {}

  private card(input: ReviewFindingIdentity) {
    requireStore(typeof input.reviewRunId === 'string' && typeof input.findingId === 'string',
      'REVIEW_FINDING_INVALID', '缺少审阅发现。');
    return findingContext(this.db, input);
  }

  /** No version of this finding can be adopted any more: it has its own adoption, or a finding sharing its mark adopted a correction. */
  private adopted({ finding, source: { markId } }: FindingContext): boolean {
    return readReviewFindingAdoption(this.db, finding) !== null || markId !== null && marksHeldByRevision(this.db, [markId]).has(markId);
  }

  /** A card reviewed under developer-live is asked about only on an admitted Public SampleBook; whether it may be sent is its sender's decision (#1829). */
  private recorded({ manuscriptRevisionId }: FindingContext): boolean {
    return isPublicSampleBookSourceDigest(this.db.prepare('SELECT sv.source_digest FROM manuscript_revisions mr JOIN source_versions sv USING(source_version_id) WHERE mr.revision_id = ?')
      .get(manuscriptRevisionId)?.source_digest);
  }

  inspect(input: Input<'inspectReviewFindingDialogue'>): ReviewFindingDialogueProjection {
    const card = this.card(input);
    const history = findingHistory(this.db, card.finding);
    const after = input.afterTurnOrdinal ?? 0;
    requireStore(Number.isSafeInteger(after) && after >= 0, 'REVIEW_FINDING_INVALID', '对话位置无效。');
    const turns = history.turns.slice(after, after + 25);
    const page = new Set(turns.map(turn => turn.turnId));
    const { rememberedTarget, rememberUnavailable } = findingMaterial(this.db, card);
    const adoption = readReviewFindingAdoption(this.db, card.finding);
    const adoptedWording = adoption === null || adoption.revisionId !== null ? null : appliedWording(this.db, adoption.effectId, card.finding, card.source.replacement);
    return { finding: card.finding, turns, revisions: history.revisions.filter(r => page.has(r.turnId)), adoption, ...(adoptedWording === null ? {} : { adoptedWording }),
      rememberedTarget, rememberUnavailable, stale: card.stale, pending: card.pending && !this.adopted(card),
      nextTurnOrdinal: after + turns.length < history.turns.length ? after + turns.length : null };
  }

  async follow(input: Input<'followUpReviewFinding'>, send: FindingSend, execution?: FindingExecution) {
    execution?.signal.throwIfAborted();
    const card = this.card(input);
    const { finding, frozen, source } = card;
    const { clientCommandId, basedOnRevisionId, question } = input;
    requireStore(typeof clientCommandId === 'string' && UUID_PATTERN.test(clientCommandId) && validField(question) &&
      (basedOnRevisionId === null || typeof basedOnRevisionId === 'string'), 'REVIEW_FINDING_INVALID', '请填写有效的反馈。');
    const history = findingHistory(this.db, finding);
    const prior = history.turns.find(turn => turn.clientCommandId === clientCommandId);
    if (prior) {
      requireStore(prior.question === question && prior.basedOnRevisionId === basedOnRevisionId, 'REVIEW_COMMAND_CONFLICT', '这次发送已用于另一条反馈。');
      return this.inspect({ ...finding, afterTurnOrdinal: prior.ordinal - 1 });
    }
    requireOpen(card);
    requireStore(!this.adopted(card), 'REVIEW_FINDING_ALREADY_ADOPTED', '已采纳一个版本。');
    requireStore(frozen && (frozen.scope === 'ordinary-production' || frozen.scope === 'developer-live' && this.recorded(card)), 'REVIEW_MODEL_UNAVAILABLE', unavailable);
    const base = basedOnRevisionId === null ? null : readReviewFindingRevision(this.db, finding, basedOnRevisionId);
    requireStore(basedOnRevisionId === null || base, 'REVIEW_REVISION_INVALID', '找不到所选版本。');
    const message = canonicalJson({ original: { passage: card.passage, quote: source.quote, observation: source.note,
      replacement: source.replacement, basis: source.basis, clauseId: source.clauseId, stateLine: source.stateLine },
      turns: history.turns.map(({ turnId, question, answer, outcome, basedOnRevisionId }) => ({ turnId, question, answer, outcome, basedOnRevisionId })),
      revisions: history.revisions.map(({ revisionId, turnId, observation, replacement }) => ({ revisionId, turnId, observation, replacement })),
      basedOnRevisionId, question });
    requireStore(Buffer.byteLength(message) <= 128 * 1024, 'REVIEW_DIALOGUE_TOO_LONG', '对话超过可发送的长度，本次没有发送。');
    const key = canonicalJson(finding);
    const active = flights.get(this.db) ?? new Set<string>();
    flights.set(this.db, active);
    requireStore(!active.has(key), 'REVIEW_DIALOGUE_BUSY', '请等待上一条回复。');
    active.add(key);
    // Release this flight at cancellation even when transport ignores abort. Its eventual
    // finally must not delete the next flight on the same card.
    const release = () => active.delete(key);
    execution?.signal.addEventListener('abort', release, { once: true });
    const common = { ...finding, clientCommandId, basedOnRevisionId, question, binding: frozen.binding, ordinal: history.turns.length + 1 };
    let marker: string | undefined;
    try {
      let current = () => true;
      const fresh = () => {
        const now = this.card(finding);
        return now.pending && !now.stale && now.bookId === card.bookId && now.branchId === card.branchId &&
          now.digest === card.digest && now.frozen?.binding.bindingDigest === frozen.binding.bindingDigest &&
          !this.adopted(now) && current();
      };
      const beforeSend = (stillCurrent?: () => boolean) => {
        execution?.signal.throwIfAborted();
        execution?.beforeSend();
        if (stillCurrent) current = stillCurrent;
        requireStore(!marker, 'REVIEW_DUPLICATE_SEND', '不会自动重发。');
        requireStore(!this.db.isTransaction && fresh() && findingHistory(this.db, finding).nextRecord === history.nextRecord,
          'REVIEW_FINDING_STALE', '审阅发现或模型设置已变化，未发送。');
        const turnId = randomUUID();
        appendFindingTurn(this.db, { ...common, turnId, recordedAt: new Date().toISOString(),
          outcome: 'outcome-unknown', answer: null }, history.nextRecord, null, true);
        marker = turnId;
      };
      const result = await send(frozen.connection, message, beforeSend, execution?.signal);
      execution?.signal.throwIfAborted();
      const settle = () => {
        const facts = result.kind === 'answered' ? result.binding.provenance : result.provenance;
        if (!marker) throw new StoreError('REVIEW_MODEL_UNAVAILABLE', unavailable);
        const latest = findingHistory(this.db, finding);
        requireStore(latest.nextRecord === history.nextRecord + 1 && latest.turns.at(-1)?.turnId === marker,
          'REVIEW_COMMAND_CONFLICT', '对话记录已变化，请重新查看。');
        const valid = fresh();
        const parsed = valid && result.kind === 'answered' && result.binding.route === frozen.binding.route && result.binding.model === frozen.binding.model &&
          !facts?.failureCode ? parseFindingAnswer(result.text) : null;
        const turnId = randomUUID();
        const recordedAt = new Date().toISOString();
        const change = parsed?.revision;
        const revision = change && (change.observation !== (base ? base.observation : source.note) ||
            change.replacement !== (base ? base.replacement : source.replacement)) ? {
          ...finding, ...change, turnId, recordedAt, previousRevisionId: basedOnRevisionId, revisionId: randomUUID(),
          ordinal: history.revisions.length + 1 } : null;
        const turn: ReviewFindingDialogueTurn = { ...common, turnId, recordedAt, usage: facts?.usage ?? null,
          ...(parsed ? { outcome: revision ? 'revision' : 'explanation', answer: parsed.answer } as const
            : { outcome: 'outcome-unknown', answer: null } as const) };
        transact(this.db, () => {
          appendFindingTurn(this.db, turn, history.nextRecord + 1, revision);
          if (valid) findingMaterial(this.db, card).record();
        });
        return this.inspect({ ...finding, afterTurnOrdinal: history.turns.length });
      };
      return execution ? await execution.settle(settle) : settle();
    } finally {
      execution?.signal.removeEventListener('abort', release);
      if (!execution?.signal.aborted) release();
    }
  }

  remember(input: Input<'rememberReviewFindingFeedback'>) {
    const card = this.card(input);
    const history = findingHistory(this.db, card.finding);
    const { target } = input;
    requireStore(target?.kind === 'turn' ? history.turns.some(t => t.turnId === target.turnId && t.answer !== null)
      : target?.kind === 'revision' && history.revisions.some(r => r.revisionId === target.revisionId),
      'REVIEW_TARGET_INVALID', '找不到要记住的反馈。');
    return transact(this.db, () => ({ state: findingMaterial(this.db, card).record(target), target }));
  }

  adopt(input: Input<'adoptReviewFindingRevision'>) {
    const card = this.card(input);
    const { revisionId, clientCommandId } = input;
    requireStore(typeof clientCommandId === 'string' && UUID_PATTERN.test(clientCommandId) &&
      (revisionId === null || typeof revisionId === 'string'), 'REVIEW_FINDING_INVALID', '采纳请求无效。');
    const prior = readReviewFindingAdoption(this.db, card.finding);
    if (prior) {
      requireStore(prior.revisionId === revisionId && this.db.prepare('SELECT 1 FROM manuscript_effect_intents WHERE effect_id=? AND idempotency_key=?')
        .get(prior.effectId, clientCommandId), 'REVIEW_FINDING_ALREADY_ADOPTED', '已采纳一个版本。');
      return prior;
    }
    requireOpen(card);
    requireStore(!this.adopted(card), 'REVIEW_FINDING_ALREADY_ADOPTED', '已采纳一个版本。');
    const revision = revisionId === null ? undefined : readReviewFindingRevision(this.db, card.finding, revisionId);
    requireStore(card.source.markId && card.source.replacement !== null && (revisionId === null || revision?.replacement != null),
      'REVIEW_REVISION_INVALID', '这个版本没有可直接应用的修改建议。');
    this.apply({ manuscriptId: card.manuscriptId, branchId: card.branchId, windowStartBlockId: card.source.blockId,
      markId: card.source.markId, clientEffectId: clientCommandId, interaction: revision ? 'accept-edited-and-apply' : 'accept-and-apply',
      reason: null, editedText: revision?.replacement ?? null }, revision ?? undefined);
    const adoption = readReviewFindingAdoption(this.db, card.finding);
    requireStore(adoption && adoption.revisionId === revisionId, 'REVIEW_COMMAND_CONFLICT', '采纳操作与已有记录不一致。');
    return adoption;
  }
}
