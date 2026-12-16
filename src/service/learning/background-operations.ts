import type {
  BackgroundLearningGrant, BackgroundLearningOperations, LearningBatch, LearningCurationBudget, LearningEventKind, LearningQueueProjection,
} from '../../shared/protocol/learning.js';
import { canonicalJson, isRecord, sha256Hex } from '../analysis/canonical.js';
import { curationEnvelope, type EditorialLearningStoreHost } from '../house-review-preference.js';
import { requireStore } from '../store-records.js';
import { claimLearningBatch, dueLearningBatch, inspectLearningEventQueue, recoverLearningBatches } from './background-queue.js';
import { BACKGROUND_LEARNING } from './configuration.js';
import { recordingCaseOf } from '../recording-entries.js';
import { validCurationBudget } from './curation.js';

const SOURCE_KINDS: readonly LearningEventKind[] = ['review-finding', 'proposal-decision', 'manual-edit-journal', 'word-tracked-edit', 'supervision-directive'];

/**
 * 自动学习's grant and queue (ADR 0109 §2–§3). An old `/1` authorization covers only its own candidate-only organizing, so until the
 * editor turns automatic learning on once, new events only collect here. Turning learning off, or any other switch entry, ends it.
 */
export class BackgroundLearning {
  /** `admitted`: the policy versions under which a granted pass may leave the device. */
  constructor(readonly host: EditorialLearningStoreHost, private readonly admitted: readonly string[] = BACKGROUND_LEARNING.synthesisPolicies) {}

  /** The one recording case that runs both automatic stages over its fixed synthetic events (#1829). */
  get recording(): boolean {
    const { launch } = this.host.baselineAnalysis;
    return launch.operationalScope === 'developer-live' && launch.liveForKind !== undefined &&
      launch.policy?.providerProcessing.admittedRules.some((rule) => rule.taskKinds.includes('learning-curation') && recordingCaseOf(rule) === 'automatic-learning') === true;
  }

  /** Events are the editor's, typed in an ordinary session; a recording launch reads that queue and adds nothing to it. */
  get #scope() { return this.recording ? 'ordinary-production' as const : this.host.baselineAnalysis.launch.operationalScope; }

  #admits(version: string, versions: readonly string[]): boolean { return this.recording || versions.includes(version); }

  /** The grant the current models and policy would give, at the same two roles the organizing already uses. */
  #offer(budget: LearningCurationBudget): BackgroundLearningGrant | null {
    const roles = curationEnvelope(this.host, budget);
    if (roles?.tidying === undefined || !this.#admits(roles.policy.providerProcessingVersion, BACKGROUND_LEARNING.synthesisPolicies) ||
      this.host.baselineAnalysis.launch.operationalScope !== 'ordinary-production' && !this.recording ||
      this.host.baselineAnalysis.launch.policy?.providerProcessing.version !== roles.policy.providerProcessingVersion) return null;
    const { binding: synthesis, tidying: { binding: tidying }, policy } = roles;
    return { schema: 'ai7.enabled-learning-envelope/2', budget, policy, tidying, synthesis, sourceKinds: SOURCE_KINDS, activation: 'automatic',
      scope: 'eligible-local-books', disableStopsLaterDispatchAndUse: true,
      disclosure: `空闲时，AI7 会把符合范围的审阅反馈、修改建议的处理和原因、直接修改、Word 修订和学习指令连同修改前后的文字，发送给 ${tidying.route} · ${tidying.model} 整理，再由 ${synthesis.route} · ${synthesis.model} 归纳。每次只处理一本书。证据足够的经验会自动启用，不逐条询问；你可以随时查看、修改或停用。关闭学习会停止收集、整理和使用；排除一本书会停止使用它的内容。` };
  }

  current(): { entryId: string; grant: BackgroundLearningGrant } | null {
    const held = this.host.memoryFacade().backgroundGrant();
    return held !== null && canonicalJson(this.#offer(held.grant.budget)) === canonicalJson(held.grant) ? held : null;
  }

  #spent({ entryId, grant: { budget } }: { entryId: string; grant: BackgroundLearningGrant }): boolean {
    const use = this.host.baselineAnalysis.curationBudgetUse(entryId);
    return use.passesUsed >= budget.maxPasses || use.reservedTokens + budget.perPassTokens > budget.totalTokens;
  }

  inspect(): LearningQueueProjection {
    const { host } = this;
    return host.learningCall(() => {
      const controls = host.memoryFacade().learningControls();
      const current = this.current();
      const offer = this.#offer({ maxPasses: 1, totalTokens: 1, perPassTokens: 1 });
      const queue = inspectLearningEventQueue(host.authority, this.#scope);
      const blockedBy = !controls.enabled || current === null || queue.currentRunId !== null ? null
        : !this.#admits(current.grant.policy.providerProcessingVersion, this.admitted) ? 'synthesis-unavailable' : this.#spent(current) ? 'budget' : null;
      return { ...queue, blockedBy, controlEntries: controls.entries,
        state: !controls.enabled ? 'disabled' : current === null ? 'awaiting-authorization' : queue.currentRunId !== null ? 'running'
          : blockedBy !== null ? 'blocked' : 'waiting',
        offer: offer === null ? null : { digest: offerDigest(offer), disclosure: offer.disclosure },
        grant: current === null ? null : { budget: current.grant.budget, ...host.baselineAnalysis.curationBudgetUse(current.entryId) } };
    });
  }

  authorize(input: BackgroundLearningOperations['authorizeBackgroundLearning']['input']): LearningQueueProjection {
    const { host } = this;
    return host.learningCall(() => host.transaction(host.authority, () => {
      requireStore(isRecord(input) && Number.isSafeInteger(input.expectedEntries) && validCurationBudget(input.budget),
        'LEARNING_INPUT_INVALID', '学习预算无效。');
      const offer = this.#offer(input.budget);
      requireStore(offer !== null, 'LEARNING_ENVELOPE_UNAVAILABLE', '自动学习需要的模型尚不可用，请先检查模型服务设置。');
      requireStore(input.offerDigest === offerDigest(offer), 'LEARNING_OFFER_CHANGED', '自动学习的模型或范围已经变化，请重新查看并确认。');
      host.memoryFacade().authorizeBackground(offer, input.expectedEntries);
      return this.inspect();
    }));
  }

  /**
   * Starts the next due pass once the caller has seen AI7 idle, or answers `null`: the grant must be current, its policy must admit
   * the synthesis, and the budget must cover another pass. `createRun` freezes the plan and records the Run and its authorization
   * under `entryId`, and the batch is claimed for that Run in the same transaction. `settleLearningBatch` ends it.
   */
  start(createRun: (pass: { batch: LearningBatch; entryId: string; grant: BackgroundLearningGrant }) => string, now = Date.now(),
    select?: (batch: LearningBatch, grant: BackgroundLearningGrant) => LearningBatch): string | null {
    const { host } = this;
    const reserve = () => {
      const current = host.replacementFrozen() ? null : this.current();
      if (current === null || !this.#admits(current.grant.policy.providerProcessingVersion, this.admitted) || this.#spent(current)) return null;
      const learning = host.memoryFacade();
      const due = dueLearningBatch(host.authority, { scope: this.#scope, now,
        standing: (bookId, materialKey) => learning.manualEditStanding(bookId, materialKey) });
      if (due === null) return null;
      const batch = select ? select(due, current.grant) : due;
      if (batch.events.length === 0) return null;
      const runId = createRun({ batch, ...current });
      claimLearningBatch(host.authority, batch, runId, new Date(now).toISOString());
      return runId;
    };
    // The idle owner selects the grant inside its reservation transaction. Direct starts open their own.
    return host.authority.isTransaction ? reserve() : host.learningCall(() => host.transaction(host.authority, reserve));
  }

  /** At service start, before anything new may run. */
  recover(): void {
    const { host } = this;
    host.learningCall(() => host.transaction(host.authority, () => recoverLearningBatches(host.authority)));
  }
}

/** What the editor agreed to, apart from the budget chosen with it. */
function offerDigest({ budget: _budget, ...offer }: BackgroundLearningGrant): string {
  return sha256Hex(canonicalJson(offer));
}
