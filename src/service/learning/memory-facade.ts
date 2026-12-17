import { supportsEditorialMemoryPolicy } from '../../shared/protocol.js';
import { referencedRules } from './rule-references.js';
import type { DatabaseSync } from 'node:sqlite';
import type { GlobalMemoryItem, HouseReviewPreferenceUse, HouseReviewPreferenceVersion, ReviewPreferenceLifecycleInput, StoredLearningSupervisionInput, TrustedOperationalScope } from '../../shared/protocol.js';
import type { WordTrackedEditLearningSource } from '../../shared/protocol/learning.js';
import { HouseReviewPreferenceLedger, housePreferenceLabel, preferenceNames, withoutNames } from '../house-review-preference.js';
import { EditorialLearningLedger } from './ledger.js';
import { recordDecisionMaterial, recordIgnoredFindingMaterial, recordManualMaterial, recordSupervisionMaterial, recordWordMaterial, reevaluateDecidedMaterials } from './material-sources.js';
import { reevaluateLearningEvents } from './material-events.js';
import { requireStore } from '../store-records.js';
import { LearningEligibilityError } from '../learning-eligibility.js';
import { editorialMemoryDigest, editorialMemoryOf, editorialMemoryPrompt, type EditorialMemorySnapshot, versionedReview } from './editorial-memory.js';
import { type PreferenceChoice, type PreferenceLineCandidate, preferenceEligible, samePreferenceLine, selectPreferenceLines } from './retrieval.js';
import { governedPreferences, preferenceItems, refuseReviewPreference, SupervisionDirectives } from './supervision-directives.js';

export { housePreferenceLabel, editorialMemoryDigest };
export type { EditorialMemorySnapshot };

/** Preserve the historical reading scope of polish, scoped edit and conflict regeneration. */
export function fastRoleMemoryContext(bookId: string): [string, string] { return [bookId, 'editorial-dialogue']; }

export function analysisUsesAutomaticMemory(scope: TrustedOperationalScope, version: string | null | undefined): boolean {
  return scope === 'ordinary-production' && supportsEditorialMemoryPolicy(version);
}

/** Both values always use the same already-selected snapshot; the existing digest algebra is unchanged. */
export function bindEditorialMemory(base: { systemPrompt: string; promptContractDigest: string }, memory: EditorialMemorySnapshot | null | undefined) {
  return { systemPrompt: editorialMemoryPrompt(base.systemPrompt, memory), promptContractDigest: editorialMemoryDigest(base.promptContractDigest, memory) };
}

/**
 * One operation's memory reads/writes. The caller owns the connection, read context and transaction.
 * Dependencies only read memory provenance or people names; no task owner is called from this seam.
 * No ledger/result cache is retained here: the existing factory controls its own read-proof lifetime.
 */
export class EditorialMemoryFacade {
  constructor(private readonly db: DatabaseSync,
    private readonly learning: () => EditorialLearningLedger = () => new EditorialLearningLedger(db),
    private readonly peopleNames: () => readonly string[] = () => []) {}

  #preferences() { return new HouseReviewPreferenceLedger(this.db, this.learning); }

  /**
   * `background` reads the active background memories once this task may carry memory at all. A review category pins its house
   * lines itself, so its snapshot holds the background versions of the same joint selection alone.
   */
  request(input: { operationalScope: TrustedOperationalScope; providerProcessingVersion: string | undefined; bookId: string | null; taskKind: string },
    background: () => readonly PreferenceLineCandidate[] = () => [], frozen?: EditorialMemorySnapshot | null): EditorialMemorySnapshot | null {
    if (input.operationalScope !== 'ordinary-production' || !supportsEditorialMemoryPolicy(input.providerProcessingVersion)) return null;
    const context = { bookId: input.bookId, taskKind: input.taskKind,
      ...(input.taskKind.startsWith('custom-analysis/') ? { categoryId: input.taskKind.slice('custom-analysis/'.length) } : {}) };
    const learned = background(), review = input.taskKind.startsWith('editorial-review/');
    if (review && learned.length === 0) return null;
    const house = this.#preferences().candidates(input.operationalScope, context, this.peopleNames());
    if (frozen != null) {
      // Review plans hold the background versions alone. A matching publication or a newer, identically worded
      // memory cannot stand in for a revoked version.
      const available = review ? learned : [...house, ...learned];
      return frozen.lines.every(line => available.some(now => (!review || now.versionId === line.versionId) &&
        samePreferenceLine(now, line) && preferenceEligible(now, context))) ? frozen : null;
    }
    const chosen = selectPreferenceLines([...house, ...learned], context);
    const lines = review ? chosen.filter((line) => learned.some((memory) => memory.versionId === line.versionId)) : chosen;
    return editorialMemoryOf(lines, versionedReview(context, chosen));
  }

  reviewPreference(scope: TrustedOperationalScope, bookId: string, categoryId: string, choose?: PreferenceChoice) {
    return this.#preferences().use(scope, bookId, categoryId, this.peopleNames(), choose);
  }
  history(...args: Parameters<HouseReviewPreferenceLedger['history']>) { return this.#preferences().history(...args); }
  pinned(...args: Parameters<HouseReviewPreferenceLedger['pinned']>) { return this.#preferences().pinned(...args); }
  pinnedVersion(...args: Parameters<HouseReviewPreferenceLedger['pinnedVersion']>) { return this.#preferences().pinnedVersion(...args); }
  pinnedInfluence(...args: Parameters<HouseReviewPreferenceLedger['pinnedInfluence']>) { return this.#preferences().pinnedInfluence(...args); }
  pin(...args: Parameters<HouseReviewPreferenceLedger['pin']>) { return this.#preferences().pin(...args); }
  rebuild(...args: Parameters<HouseReviewPreferenceLedger['rebuild']>) { return this.#preferences().rebuild(...args); }
  refreshGovernance(...args: Parameters<HouseReviewPreferenceLedger['refreshGovernance']>) { return this.#preferences().refreshGovernance(...args); }
  governanceChanged(taskIntentId: string) { return this.#preferences().governanceChanged(taskIntentId, () => this.peopleNames()); }

  referencedRules(preference: HouseReviewPreferenceUse) { return referencedRules(preference); }

  names(preference: HouseReviewPreferenceVersion | null): string[] {
    return preferenceNames(preference?.governance?.baseLines ?? preference?.lines ?? [], this.peopleNames());
  }
  redact(text: string, names: readonly string[]) { return withoutNames(text, names); }
  directives(scope: TrustedOperationalScope) { return new SupervisionDirectives(this.db).history(scope); }
  recordSupervision(scope: TrustedOperationalScope, input: StoredLearningSupervisionInput, items: readonly GlobalMemoryItem[]) {
    const memoryTargets = new SupervisionDirectives(this.db).memoryTargets(input.targets);
    requireStore(memoryTargets.length === 0 || memoryTargets.length === input.targets.length, 'LEARNING_SUPERVISION_INVALID', '请分别治理记忆与偏好条目。');
    let directive;
    try { directive = new SupervisionDirectives(this.db).record(scope, input, items); } catch (error) {
      // A 删除-ed entry is listed nowhere, so its pin reads as stale: it is refused as deleted instead (Issue #1655).
      if (!(error instanceof LearningEligibilityError && error.code === 'LEARNING_SUPERVISION_STALE')) throw error;
      const retired = memoryTargets.length > 0 ? null : this.preferenceReplay(scope).retired;
      if (input.targets.some((pin) => retired === null ? this.learning().retired(pin.itemId) : retired.has(pin.itemId))) refuseReviewPreference('DELETED');
      throw error;
    }
    if (memoryTargets.length > 0) this.learning().govern(directive, memoryTargets);
    recordSupervisionMaterial(this.db, directive);
    this.#preferences().refreshGovernance(scope, this.peopleNames());
  }

  /**
   * The preference lines exactly as `inspectGlobalAgent` replays them, and every line a 删除 names: read from the directives
   * themselves, so a deleted group stays deleted after its derived line vanished from today's base.
   */
  preferenceReplay(scope: TrustedOperationalScope) {
    const preference = this.history(scope).at(-1) ?? null;
    const directives = new SupervisionDirectives(this.db);
    const legacy = directives.legacyDirectives(directives.history(scope));
    const base = preference === null ? null : { ...preference, lines: preference.governance?.baseLines ?? preference.lines };
    return { preference, entries: governedPreferences(preferenceItems(base), legacy),
      retired: new Set(legacy.filter((directive) => directive.operation === 'retire').flatMap((directive) => directive.targets.map((pin) => pin.itemId))) };
  }

  /**
   * 重新启用 / 删除 (Issue #1655): a memory entry appends to its own chain; a preference line is one directive over the replay
   * 审阅偏好 lists.
   */
  lifecycle(scope: TrustedOperationalScope, input: ReviewPreferenceLifecycleInput, action: 'reactivate' | 'retire'): void {
    const directives = new SupervisionDirectives(this.db);
    const memory = directives.memoryTargets([{ itemId: input.itemId, revisionId: input.expectedRevisionId }]).length > 0;
    const prior = directives.history(scope).find((directive) => directive.actionId === input.actionId);
    // One action id names one request across both owners: already used by the other one, it names something that changed.
    if (memory ? prior !== undefined : this.learning().actionUsed(input.actionId)) refuseReviewPreference('CHANGED');
    if (memory) {
      const state = this.learning().lifecycle(input, action, scope);
      if (state !== 'replayed') this.#preferences().refreshGovernance(scope, this.peopleNames());
      return;
    }
    if (prior !== undefined) {
      // The same action id answers the same request again; reused for another request, it names something that changed.
      if (prior.operation !== action || prior.targets[0]?.itemId !== input.itemId || prior.targets[0]?.revisionId !== input.expectedRevisionId) refuseReviewPreference('CHANGED');
      return;
    }
    const { entries, retired } = this.preferenceReplay(scope);
    if (retired.has(input.itemId)) refuseReviewPreference('DELETED');
    const entry = entries.get(input.itemId);
    if (entry === undefined) refuseReviewPreference('CHANGED');
    if (entry.item.revisionId !== input.expectedRevisionId) refuseReviewPreference(action === 'reactivate' && entry.last?.operation === 'reactivate' ? 'ALREADY_REENABLED' : 'CHANGED');
    if (entry.item.state === 'active') refuseReviewPreference('CHANGED');
    if (action === 'reactivate' && entry.merged) refuseReviewPreference('MERGED');
    const { item } = entry;
    directives.record(scope, { actionId: input.actionId, operation: action, targets: [{ itemId: item.itemId, revisionId: item.revisionId }],
      scope: item.bookId === null ? { kind: 'category', categoryId: item.categoryId } : { kind: 'book', bookId: item.bookId },
      text: '', categoryId: item.categoryId, effect: 'guide' }, [item], new Date(), true);
    this.#preferences().refreshGovernance(scope, this.peopleNames());
  }

  globalSourceBasis(scope: TrustedOperationalScope) {
    return { preference: this.history(scope).at(-1) ?? null, directives: this.directives(scope) };
  }

  /** Read raw memory/source facts at the original points; the Global Agent owns their projection. */
  globalSources(scope: TrustedOperationalScope, originalFields: boolean, basis: ReturnType<EditorialMemoryFacade['globalSourceBasis']>) {
    const names = originalFields ? [] : this.names(basis.preference);
    const legacyDirectives = new SupervisionDirectives(this.db).legacyDirectives(basis.directives);
    const learning = this.learning();
    // The old governance hook obtained a second read context here; preserve that read order.
    const revisions = this.learning().revisions(scope).map(entry => ({ ...entry,
      sourceRevision: entry.usable && entry.current.schema === 'ai7.global-editorial-memory/2'
        ? learning.sourcePinRevision(entry.current.itemId, entry.current.versionId) : null }));
    const legacy = [];
    for (let itemOffset: number | null = 0; itemOffset !== null;) {
      const page = learning.inspect({ signalOffset: 0, itemOffset });
      for (const entry of page.items) if (entry.current.schema !== 'ai7.global-editorial-memory/2' && entry.usable) legacy.push(entry.current);
      itemOffset = page.nextItemOffset;
    }
    return { names, legacyDirectives, revisions, legacy };
  }

  /** Each producer's local signal, and the learning event its source is or continues (ADR 0109), in the producer's transaction. */
  captureDecision(decisionId: string, scope: TrustedOperationalScope): void {
    const learning = this.learning();
    learning.captureDecision(decisionId);
    recordDecisionMaterial(this.db, decisionId, scope, learning.decisionMaterial(decisionId));
  }
  captureIgnoredFinding(bookId: string, reviewRunId: string, findingId: string, scope: TrustedOperationalScope): void {
    recordIgnoredFindingMaterial(this.db, bookId, reviewRunId, findingId, scope, this.learning().captureIgnoredFinding(bookId, reviewRunId, findingId));
  }
  captureManual(...args: Parameters<EditorialLearningLedger['captureManual']>): void {
    this.learning().captureManual(...args);
    recordManualMaterial(this.db, ...args);
  }
  captureWordImport(sources: readonly WordTrackedEditLearningSource[], scope: TrustedOperationalScope, recordedAt: string): void {
    recordWordMaterial(this.db, sources, scope, recordedAt);
  }
  /** After the editor decided about materials, or changed what a Book admits, in that decision's transaction. */
  reevaluateMaterials(bookId: string, materialKeys: readonly string[]): void {
    reevaluateDecidedMaterials(this.db, bookId, materialKeys, (decisionId) => this.learning().decisionMaterial(decisionId));
  }
  wordImportControlPins(...args: Parameters<EditorialLearningLedger['wordImportControlPins']>) { return this.learning().wordImportControlPins(...args); }
  wordImportControls(...args: Parameters<EditorialLearningLedger['wordImportControls']>) { return this.learning().wordImportControls(...args); }
  retainWordImportSamples(...args: Parameters<EditorialLearningLedger['retainWordImportSamples']>) { return this.learning().retainWordImportSamples(...args); }
  validateWordImportSamples(...args: Parameters<EditorialLearningLedger['validateWordImportSamples']>) { return this.learning().validateWordImportSamples(...args); }
  wordSampleImports(...args: Parameters<EditorialLearningLedger['wordSampleImports']>) { return this.learning().wordSampleImports(...args); }
  wordCurrentEligibility(...args: Parameters<EditorialLearningLedger['wordCurrentEligibility']>) { return this.learning().wordCurrentEligibility(...args); }
  wordCandidates(...args: Parameters<EditorialLearningLedger['wordCandidates']>) { return this.learning().wordCandidates(...args); }
  manualSourcePage(...args: Parameters<EditorialLearningLedger['manualSourcePage']>) { return this.learning().manualSourcePage(...args); }
  controls(...args: Parameters<EditorialLearningLedger['controls']>) { return this.learning().controls(...args); }
  backgroundGrant(...args: Parameters<EditorialLearningLedger['backgroundGrant']>) { return this.learning().backgroundGrant(...args); }
  authorizeBackground(...args: Parameters<EditorialLearningLedger['authorizeBackground']>) { return this.learning().authorizeBackground(...args); }
  learningControls() { return this.learning().controls(); }
  manualEditStanding(...args: Parameters<EditorialLearningLedger['manualEditStanding']>) { return this.learning().manualEditStanding(...args); }
  curationEnvelope(...args: Parameters<EditorialLearningLedger['curationEnvelope']>) { return this.learning().curationEnvelope(...args); }
  supervisionDigest(...args: Parameters<EditorialLearningLedger['supervisionDigest']>) { return this.learning().supervisionDigest(...args); }
  curationBooks(...args: Parameters<EditorialLearningLedger['curationBooks']>) { return this.learning().curationBooks(...args); }
  nextCuration(...args: Parameters<EditorialLearningLedger['nextCuration']>) { return this.learning().nextCuration(...args); }
  prepareCuration(...args: Parameters<EditorialLearningLedger['prepareCuration']>) { return this.learning().prepareCuration(...args); }
  proposeCuration(...args: Parameters<EditorialLearningLedger['proposeCuration']>) { return this.learning().proposeCuration(...args); }
  reasonAsk(...args: Parameters<EditorialLearningLedger['reasonAsk']>) { return this.learning().reasonAsk(...args); }
  adoption(...args: Parameters<EditorialLearningLedger['adoption']>) { return this.learning().adoption(...args); }
  change(...args: Parameters<EditorialLearningLedger['change']>): void {
    const material = this.learning().change(...args);
    if (args[0].kind === 'book') reevaluateLearningEvents(this.db, args[0].bookId, null);
    else if (material !== null) this.reevaluateMaterials(material.bookId, [material.materialKey]);
  }
  automaticAdmissionFor(...args: Parameters<EditorialLearningLedger['automaticAdmissionFor']>) { return this.learning().automaticAdmissionFor(...args); }
  automaticAdmissions(...args: Parameters<EditorialLearningLedger['automaticAdmissions']>) { return this.learning().automaticAdmissions(...args); }
  sourceSnapshot(...args: Parameters<EditorialLearningLedger['sourceSnapshot']>) { return this.learning().sourceSnapshot(...args); }
  validateSourceSnapshot(...args: Parameters<EditorialLearningLedger['validateSourceSnapshot']>) { return this.learning().validateSourceSnapshot(...args); }
  sourceWithdrawalAt(...args: Parameters<EditorialLearningLedger['sourceWithdrawalAt']>) { return this.learning().sourceWithdrawalAt(...args); }
  version(...args: Parameters<EditorialLearningLedger['version']>) { return this.learning().version(...args); }
  effectiveSources(...args: Parameters<EditorialLearningLedger['effectiveSources']>) { return this.learning().effectiveSources(...args); }
  currentSources(...args: Parameters<EditorialLearningLedger['currentSources']>) { return this.learning().currentSources(...args); }
  usable(...args: Parameters<EditorialLearningLedger['usable']>) { return this.learning().usable(...args); }
  sourcePinRevision(...args: Parameters<EditorialLearningLedger['sourcePinRevision']>) { return this.learning().sourcePinRevision(...args); }
  accept(...args: Parameters<EditorialLearningLedger['accept']>) {
    this.learning().accept(...args);
    this.#preferences().refreshGovernance(args[1], this.peopleNames());
  }
  govern(...args: Parameters<EditorialLearningLedger['govern']>) { return this.learning().govern(...args); }
  create(...args: Parameters<EditorialLearningLedger['create']>) { return this.learning().create(...args); }
  deactivate(input: Parameters<EditorialLearningLedger['deactivate']>[0], scope: TrustedOperationalScope) {
    this.learning().deactivate(input, scope);
    this.#preferences().refreshGovernance(scope, this.peopleNames());
  }
  activeMemoryCount(...args: Parameters<EditorialLearningLedger['activeMemoryCount']>) { return this.learning().activeMemoryCount(...args); }
  sourceKeys(...args: Parameters<EditorialLearningLedger['sourceKeys']>) { return this.learning().sourceKeys(...args); }
  revisions(...args: Parameters<EditorialLearningLedger['revisions']>) { return this.learning().revisions(...args); }
  candidateMemoryCount(...args: Parameters<EditorialLearningLedger['candidateMemoryCount']>) { return this.learning().candidateMemoryCount(...args); }
  affectedMemoryCount(...args: Parameters<EditorialLearningLedger['affectedMemoryCount']>) { return this.learning().affectedMemoryCount(...args); }
  inspect(...args: Parameters<EditorialLearningLedger['inspect']>) { return this.learning().inspect(...args); }
}
