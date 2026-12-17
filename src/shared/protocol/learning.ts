import type { LearningEligibilityChoice, TrustedOperationalScope } from '../protocol.js';
import { FINDING_DIALOGUE_OPERATIONS, type ReviewFindingFeedbackTarget, type ReviewFindingIdentity } from './finding-dialogue.js';

/**
 * Where a Learning Material came from: a 修改建议 decided with the editor's reason or their own wording, a judgment of an
 * analysis result that says why, or a 审阅 finding the editor ignored and said why.
 */
export type LearningMaterialKind = 'proposal-decision' | 'analysis-feedback' | 'review-disposition' | 'word-tracked-edit';
export const LEARNING_MATERIAL_KINDS: readonly LearningMaterialKind[] = ['proposal-decision', 'analysis-feedback', 'review-disposition', 'word-tracked-edit'];

/**
 * What the Learning Eligibility ledger decides about: the three kinds 学习准入 shows a card for, and `readers-report-exemplar`
 * (Issue #429) — 范例's admission of one 审稿意见 at one exact version, decided from 范例 and listed by no card.
 */
export type LearningLedgerMaterialKind = LearningMaterialKind | 'readers-report-exemplar' | 'manual-edit-journal';

/** Stable identities are supplied by the original business writer. The Word digest identifies the source file across imports. */
export type LearningEventIdentity =
  | ({ readonly kind: 'review-finding' } & ReviewFindingIdentity)
  | { readonly kind: 'proposal-decision'; readonly proposalItemId: string }
  | { readonly kind: 'manual-edit-journal'; readonly commandGroupId: string }
  | { readonly kind: 'word-tracked-edit'; readonly sourceDigest: string }
  | { readonly kind: 'supervision-directive'; readonly directiveId: string };

export type LearningEventKind = LearningEventIdentity['kind'];
export type LearningOriginalReference = {
  readonly kind: 'finding' | 'review-plan' | 'manuscript-revision' | 'finding-turn' | 'finding-revision' |
    'proposal-decision' | 'review-disposition' | 'decision-feedback' | 'manual-command' | 'word-sample' |
    'word-import' | 'supervision-directive' | 'apply-effect';
  readonly id: string;
  readonly sha256: string;
};

export interface LearningMaterialAdmissionReference {
  readonly materialKey: string;
  readonly materialDigest: string;
}

export type LearningExplicitIntent =
  | { readonly kind: 'button'; readonly target: ReviewFindingFeedbackTarget }
  | { readonly kind: 'editor-words'; readonly source: LearningOriginalReference;
      readonly field: 'editor-question' | 'editor-reason' | 'directive-text'; readonly fromGrapheme: number; readonly toGrapheme: number }
  | { readonly kind: 'supervision'; readonly directiveId: string };

export interface LearningEventObservation {
  readonly originals: readonly LearningOriginalReference[];
  readonly materials: readonly LearningMaterialAdmissionReference[];
  readonly finalDecision: null | {
    readonly kind: 'accepted' | 'accepted-with-edit' | 'rejected' | 'ignored';
    readonly decision: LearningOriginalReference;
    readonly reason: LearningOriginalReference | null;
  };
  readonly explicitIntent: LearningExplicitIntent | null;
}

export interface LearningMaterialEvent {
  readonly schema: 'ai7.learning-material-event/1';
  readonly eventKey: string;
  readonly identity: LearningEventIdentity;
  readonly bookId: string;
  readonly businessTaskId: string;
  readonly editorialDimension: string;
  readonly operationalScope: TrustedOperationalScope;
  readonly recordedAt: string;
}

export type LearningControlReference =
  | { readonly kind: 'entry'; readonly entryId: string; readonly sha256: string }
  | { readonly kind: 'default'; readonly basis: { readonly policy: string; readonly mode: string; readonly version: number } };

export interface LearningEventVersion extends LearningEventObservation {
  readonly eventKey: string;
  readonly version: number;
  readonly admission: {
    readonly scope: 'book' | 'house';
    readonly controls: {
      readonly global: { readonly enabled: boolean; readonly reference: LearningControlReference };
      readonly book: { readonly excluded: boolean; readonly reference: LearningControlReference };
    };
    readonly decisionIds: readonly string[];
  };
  readonly recordedAt: string;
}

export interface LearningEventVersionReference {
  readonly eventKey: string;
  readonly version: number;
}

export interface LearningEventProcessingEntry extends LearningEventVersionReference {
  readonly sequence: number;
  readonly state: 'incomplete' | 'queued' | 'processing' | 'processed' | 'held' | 'outcome-unknown' | 'withdrawn';
  readonly synthesisRunId: string | null;
  readonly recordedAt: string;
}

export interface LearningMemoryEvidence extends LearningEventVersionReference {
  readonly weight: 'supporting' | 'opposing';
}

export interface LearningSynthesisEvent extends LearningEventVersionReference {
  readonly synthesisRunId: string;
}

export type BackgroundLearningMemoryState = 'active' | 'held' | 'conflict' | 'inactive' | 'frozen' | 'retired';
export type BackgroundLearningMemoryBasis =
  | { readonly kind: 'explicit-instruction'; readonly event: LearningEventVersionReference; readonly intent?: LearningExplicitIntent }
  | { readonly kind: 'behaviour'; readonly independentEvents: number; readonly eligibleBooks: number }
  | { readonly kind: 'editor-action'; readonly actionId: string }
  | { readonly kind: 'pending' | 'conflict' | 'withdrawal'; readonly reason: string };

export interface BackgroundLearningMemoryVersion {
  readonly schema: 'ai7.global-editorial-memory/3';
  readonly itemId: string;
  readonly versionId: string;
  readonly ordinal: number;
  readonly previousVersionId: string | null;
  readonly operationalScope: TrustedOperationalScope;
  readonly rule: string;
  readonly conditions: readonly string[];
  readonly exceptions: readonly string[];
  readonly editorialDimension: string;
  readonly scope: { readonly kind: 'book'; readonly bookId: string } | { readonly kind: 'house' };
  readonly origin: 'automatic' | 'editor';
  readonly state: BackgroundLearningMemoryState;
  readonly basis: BackgroundLearningMemoryBasis;
  readonly evidence: readonly LearningMemoryEvidence[];
  readonly synthesisRunId: string | null;
  readonly recordedAt: string;
}

/** Which kind of original work one piece of evidence came from: a review card, a decided suggestion, a direct edit, a Word import or a direction. */
export type LearningMemorySourceOrigin = 'feedback' | 'decision' | 'manual' | 'word' | 'supervision';
/**
 * Why a recorded source counts for nothing now. `learning-off` covers every source at once; `superseded` means the source moved on
 * after this version read it; `book-only` supports no House rule; `memory-prompted` is an acceptance this same memory led to,
 * `no-reason` a rejection or an ignore the editor gave no reason for, and `author-return` what came with a file the editor confirmed
 * as the author's return.
 */
export type LearningMemorySourceUnavailable = 'learning-off' | 'excluded' | 'deferred' | 'withdrawn' | 'superseded' | 'held' |
  'outcome-unknown' | 'book-only' | 'memory-prompted' | 'no-reason' | 'author-return' | 'unproven';
/**
 * The existing entrance to the one material behind a source. `material` opens and decides in 学习准入 (`inspectLearningMaterial`,
 * `decideLearningMaterial`, with the source's Book). `signal` can only be stopped (`changeEditorialLearning`, `kind: 'material'`).
 */
export type LearningMemorySourceEntrance =
  | { readonly kind: 'material'; readonly materialKey: string }
  | { readonly kind: 'signal'; readonly signalId: string };
/** One recorded source of one memory version, in facts only: no words, digest, path or request leaves through it. */
export type LearningMemorySource = {
  readonly origin: LearningMemorySourceOrigin;
  readonly weight: LearningMemoryEvidence['weight'];
} & (
  | {
      readonly standing: 'counted';
      /** Sources with the same number are one independent piece of evidence, numbered from 1 within this version. */
      readonly independentGroup: number;
      readonly eligibility: 'book' | 'house';
      readonly recordedAt: string;
      /** `null` when the reader asked for one Book and the source is another Book's. */
      readonly book: { readonly bookId: string; readonly title: string } | null;
      readonly decision: 'accepted' | 'accepted-with-edit' | 'rejected' | 'ignored' | null;
      /** How the editor asked for it to last, only where the service proved it. */
      readonly explicit: LearningExplicitIntent['kind'] | null;
      /** `null` where no existing entrance reaches exactly this source, such as a Word import of several pairs. */
      readonly entrance: LearningMemorySourceEntrance | null;
    }
  | {
      readonly standing: 'unavailable';
      readonly reason: LearningMemorySourceUnavailable;
      /** When it was recorded and in which Book, so the editor can find it again; both absent for another Book's source, as above. */
      readonly recordedAt?: string;
      readonly book?: { readonly bookId: string; readonly title: string };
    }
);
/**
 * What one exact memory version rests on as it stands today, beside the version and never part of it. `observations` counts every
 * recorded source, `counted` those still eligible, and `independent` what those come to once shared decisions count once.
 */
export interface LearningMemoryProvenance {
  readonly itemId: string;
  readonly versionId: string;
  readonly observations: number;
  readonly counted: number;
  readonly independent: { readonly supporting: number; readonly opposing: number; readonly books: number };
  readonly sources: readonly LearningMemorySource[];
  /** Continue with the history operation's `sourceOffset`; `null` at the end. */
  readonly nextSourceOffset: number | null;
  /**
   * The latest review that sent a request, of the rule's Book or of any Book for a House rule, and whether it carried any version of
   * this rule. The list of rules gives it; `null` before the first such review.
   */
  readonly lastReview?: { readonly title: string; readonly startedAt: string; readonly carried: boolean } | null;
}

/** What `changeBackgroundLearningMemory` refuses, each under its own code; nothing is changed. Any other failure keeps its own code. */
export const LEARNING_MEMORY_REFUSALS = {
  LEARNING_INPUT_INVALID: '没有改动：这次操作的内容不完整或不受支持。',
  LEARNING_MEMORY_NOT_FOUND: '没有改动：找不到这条审阅偏好，请重新查看。',
  LEARNING_MEMORY_MOVED: '没有改动：这条审阅偏好刚刚有变化，请看过现在的内容再操作。',
  LEARNING_MEMORY_ACTION_UNAVAILABLE: '没有改动：这条审阅偏好现在的状态不支持这样操作。',
  LEARNING_MEMORY_CONTENT_UNFIT: '没有改动：内容里带有稿件原文、人名、网址或长编号，请改写成概括的话。',
  LEARNING_MEMORY_EVIDENCE_UNAVAILABLE: '没有改动：它依据的来源已撤回、停用或有了变化，现在不能核对。',
} as const;
export type LearningMemoryRefusalCode = keyof typeof LEARNING_MEMORY_REFUSALS;

/**
 * What became of one background pass, in facts only. `refused`: an answer arrived and the service published nothing. `not-sent`:
 * nothing left the device, so its material waits again. `unknown`: the request may have arrived, so AI7 never sends it again by
 * itself and its reservation stays counted.
 */
export interface LearningPassStatus {
  readonly runId: string;
  readonly outcome: 'running' | 'completed' | 'refused' | 'not-sent' | 'unknown';
  readonly events: number;
  readonly startedAt: string;
  readonly reservedTokens: number;
  /** What the model service reported; `null` when it reported nothing, which is not zero. */
  readonly usedTokens: number | null;
  /** Whether the same material may be sent in a later pass without the editor. */
  readonly automaticRetry: boolean;
}

/**
 * The renewed grant (ADR 0109 §3): every admitted source kind and activation without asking, at these bindings, under this policy
 * and within this budget. A candidate-only `/1` envelope never reads as one.
 */
export interface BackgroundLearningGrant {
  readonly schema: 'ai7.enabled-learning-envelope/2';
  readonly budget: LearningCurationBudget;
  readonly policy: import('../protocol.js').SelectedPolicyIdentity;
  readonly tidying: EnabledLearningEnvelope['binding'];
  readonly synthesis: EnabledLearningEnvelope['binding'];
  readonly sourceKinds: readonly LearningEventKind[];
  readonly activation: 'automatic';
  readonly scope: 'eligible-local-books';
  readonly disclosure: string;
  readonly disableStopsLaterDispatchAndUse: true;
}

/** One pass's events, all of one Book. `explicit` and `word-import` are due at the next idle moment. */
export interface LearningBatch {
  readonly bookId: string;
  readonly trigger: 'explicit' | 'word-import' | 'threshold' | 'deadline';
  readonly events: readonly LearningEventVersionReference[];
}

export interface LearningQueueProjection {
  readonly state: 'disabled' | 'awaiting-authorization' | 'waiting' | 'running' | 'blocked';
  /** Why a granted queue starts nothing; `null` in every other state. */
  readonly blockedBy: 'synthesis-unavailable' | 'budget' | null;
  /** What turning automatic learning on would grant now; `null` while a model or policy for it is missing. */
  readonly offer: { readonly digest: string; readonly disclosure: string } | null;
  readonly controlEntries: number;
  readonly grant: { readonly budget: LearningCurationBudget; readonly passesUsed: number; readonly reservedTokens: number } | null;
  readonly queued: number;
  readonly incomplete: number;
  readonly held: number;
  readonly outcomeUnknown: number;
  readonly nextEligibleAt: string | null;
  readonly currentRunId: string | null;
  readonly recentPasses: readonly { readonly runId: string; readonly state: string; readonly tokensUsed: number | null }[];
  /** `recentPasses` again by `runId`, with up to ten older passes whose outcome is still unknown. The service always gives it. */
  readonly passStatus?: readonly LearningPassStatus[];
}

export interface BackgroundLearningOperations {
  inspectLearningQueue: { input: Record<string, never>; output: LearningQueueProjection };
  authorizeBackgroundLearning: {
    input: { expectedEntries: number; offerDigest: string; budget: LearningCurationBudget };
    output: LearningQueueProjection;
  };
  inspectBackgroundLearningMemory: {
    input: { bookId: string | null; state?: BackgroundLearningMemoryState; after?: string };
    /** `provenance` follows `items` one for one; the service always gives it. */
    output: { items: readonly BackgroundLearningMemoryVersion[]; nextCursor: string | null; provenance?: readonly LearningMemoryProvenance[] };
  };
  inspectBackgroundLearningMemoryHistory: {
    /** `sourceOffset` answers only the newest version before `beforeOrdinal`, with its sources from there on. */
    input: { itemId: string; beforeOrdinal?: number; sourceOffset?: number };
    output: { versions: readonly BackgroundLearningMemoryVersion[]; nextBeforeOrdinal: number | null; provenance?: readonly LearningMemoryProvenance[] };
  };
  changeBackgroundLearningMemory: {
    input: { itemId: string; expectedVersionId: string } & (
      { action: 'edit'; rule: string; conditions: readonly string[]; exceptions: readonly string[] } |
      { action: 'deactivate' | 'freeze' | 'retire' | 'restore' }
    );
    output: BackgroundLearningMemoryVersion;
  };
  inspectLearningMemoryUse: {
    input: { runId: string };
    output: { versionIds: readonly string[] };
  };
}

export const LEARNING_FOUNDATION_OPERATIONS = [
  'inspectLearningQueue', 'authorizeBackgroundLearning', 'inspectBackgroundLearningMemory',
  'inspectBackgroundLearningMemoryHistory', 'changeBackgroundLearningMemory', 'inspectLearningMemoryUse',
  ...FINDING_DIALOGUE_OPERATIONS,
] as const satisfies readonly (keyof (BackgroundLearningOperations & import('./finding-dialogue.js').FindingDialogueOperations))[];

/**
 * What 质量与学习 may ask of background learning. The page is house-wide and names no Book: main always reads every Book's rules
 * with 本社's. Which versions a task carried (`inspectLearningMemoryUse`) is not offered here.
 */
export interface BackgroundLearningRendererApi {
  inspectLearningQueue(): Promise<LearningQueueProjection>;
  authorizeBackgroundLearning(input: BackgroundLearningOperations['authorizeBackgroundLearning']['input']): Promise<LearningQueueProjection>;
  inspectBackgroundLearningMemory(input: { state?: BackgroundLearningMemoryState; after?: string }):
    Promise<BackgroundLearningOperations['inspectBackgroundLearningMemory']['output']>;
  inspectBackgroundLearningMemoryHistory(input: BackgroundLearningOperations['inspectBackgroundLearningMemoryHistory']['input']):
    Promise<BackgroundLearningOperations['inspectBackgroundLearningMemoryHistory']['output']>;
  changeBackgroundLearningMemory(input: BackgroundLearningOperations['changeBackgroundLearningMemory']['input']): Promise<BackgroundLearningMemoryVersion>;
}
export const BACKGROUND_LEARNING_MEMORY_STATES: readonly BackgroundLearningMemoryState[] = ['active', 'held', 'conflict', 'inactive', 'frozen', 'retired'];
export const BACKGROUND_LEARNING_CHANNELS = {
  inspectLearningQueue: 'ai7:learning:inspect-queue', authorizeBackgroundLearning: 'ai7:learning:authorize-background',
  inspectBackgroundLearningMemory: 'ai7:learning:inspect-background-memory',
  inspectBackgroundLearningMemoryHistory: 'ai7:learning:inspect-background-memory-history',
  changeBackgroundLearningMemory: 'ai7:learning:change-background-memory',
} as const satisfies Record<keyof BackgroundLearningRendererApi, string>;

export const LEARNING_OPERATION_UNAVAILABLE = 'LEARNING_OPERATION_UNAVAILABLE' as const;
export type LearningOperationRefusal = { readonly code: typeof LEARNING_OPERATION_UNAVAILABLE; readonly message: string };

export function isLearningFoundationOperation(op: string): op is (typeof LEARNING_FOUNDATION_OPERATIONS)[number] {
  return LEARNING_FOUNDATION_OPERATIONS.some((operation) => operation === op);
}

/** Local reference-only learning. Text remains with the exact source record. */
export interface LearningSourceReference {
  bookId: string;
  manuscriptId: string;
  branchId: string;
  /** `null` for a 审阅 finding that carries no mark. */
  markId: string | null;
  decisionId: string;
  revisionId: string;
  journalSequence: number;
  blockDigest: string | null;
  materialKey: string;
  materialDigest: string;
  reasonRevision: number;
  reviewRunId: string | null;
  findingId: string | null;
  resultSetRevisionId: string | null;
}

export interface DecisionLearningSignal {
  signalId: string;
  kind: 'accepted' | 'accepted-with-edit' | 'rejected' | 'review-finding-ignored' | 'proactive-reason';
  ask?: {
    askId: string;
    state: 'offered' | 'suppressed' | 'answered' | 'dismissed';
    disposition: string;
    choice: string | null;
    text: string | null;
  };
  source: LearningSourceReference;
  rewriteDistance: number | null;
  attribution: { peopleVersion: number; authors: ReadonlyArray<string>; editors: ReadonlyArray<string> };
  eligibility: { choice: LearningEligibilityChoice; decisionId: string | null; basisVersion: number };
  recordedAt: string;
}

/** Local evidence from a Word import; it has no editorial decision or memory-source ancestry. */
export interface WordTrackedEditLearningSource {
  bookId: string;
  sampleId: string;
  sampleDigest: string;
  sourceVersionId: string;
  sourceDigest: string;
  graphDigest: string;
  importCommitId: string;
  admissionDigest: string;
  materialKey: string;
  materialDigest: string;
}
export interface WordTrackedEditLearningSignal {
  schema: 'ai7.word-import-learning-signal/1';
  signalId: string;
  kind: 'word-tracked-edit';
  source: WordTrackedEditLearningSource;
  rewriteDistance: null;
  ask?: never;
  attribution: DecisionLearningSignal['attribution'];
  eligibility: DecisionLearningSignal['eligibility'];
  recordedAt: string;
}
/** Exact producer pin retained at the manual journal transaction, never reconstructed from text similarity. */
export type ManualCommandRequestPin =
  | { readonly origin: 'journal-edit'; readonly windowStartBlockId: string }
  | { readonly origin: 'manual-search-replacement'; readonly previewId: string };
export interface ManualCommandSource {
  readonly bookId: string;
  readonly manuscriptId: string;
  readonly branchId: string;
  readonly baseRevisionId: string;
  readonly journalEntryId: string;
  readonly journalSequence: number;
  readonly clientEditId: string;
  readonly requestFingerprint: string;
  readonly durableAt: string;
  readonly commandGroupId: string;
  readonly commandKind: 'edit' | 'replacement';
  readonly commandOrdinal: number;
  readonly sourceGroupId: null;
  readonly beforeWorkingDigest: string;
  readonly afterWorkingDigest: string;
  readonly evidenceDigest: string;
  readonly memberCount: number;
  readonly request: ManualCommandRequestPin;
}
export interface ManualEditLearningSignal {
  schema: 'ai7.manual-edit-learning-signal/1';
  signalId: string;
  kind: 'manual-edit-journal';
  source: ManualCommandSource & { materialKey: string; materialDigest: string };
  operationalScope: TrustedOperationalScope;
  rewriteDistance: null;
  ask?: never;
  attribution: DecisionLearningSignal['attribution'];
  eligibility: DecisionLearningSignal['eligibility'];
  recordedAt: string;
}
export type LearningSignal = DecisionLearningSignal | WordTrackedEditLearningSignal | ManualEditLearningSignal;

export type LearningExampleText = { kind: 'text'; text: string } | { kind: 'paragraph-boundary' };
/** Only these fields reach curation. Operational source identities remain in the local manifest. */
export type QualifiedLearningExample = { exampleId: string; sourceRef: string } & (
  | { sourceKind: 'proposal-decision'; decision: 'accepted' | 'accepted-with-edit' | 'rejected'; editorialDimension: 'typos-and-usage';
      before: string; proposal: string; after: string; afterSemantics: 'chosen-text-not-apply-proof';
      reason: string | null; reasonSource: 'reason-field' | 'suggested' | 'free-text' | null; reasonRevision: number }
  | { sourceKind: 'manual-edit-journal'; before: readonly string[]; after: readonly string[]; operation: 'edit' | 'replacement' }
  | { sourceKind: 'word-tracked-edit'; before: readonly LearningExampleText[]; after: readonly LearningExampleText[];
      operation: 'insert' | 'delete' | 'replace' | 'move' | 'paragraph-boundary'; intakeMode: 'suggestions' | 'accepted-baseline' }
);
export interface LearningCurationSource {
  signalId: string;
  sourceKey: string;
  source: LearningSignal['source'];
  sourceKind: QualifiedLearningExample['sourceKind'];
  eligibility: 'book' | 'house';
  controls: LearningControlSnapshot;
  currentnessDigest: string;
}
export interface LearningCurationBundle {
  schema: 'ai7.qualified-learning-curation/1';
  bookId: string;
  signalIds: readonly string[];
  sources: readonly LearningCurationSource[];
  examples: readonly QualifiedLearningExample[];
  coverage: readonly { signalId: string; state: 'included' | 'held'; reason: string | null }[];
  state: 'ready' | 'held';
  supervisionDigest: string;
  emittedText: string | null;
  emittedDigest: string | null;
  digest: string;
}

/** Where a signal stands now: its eligibility, or `superseded` once a later decision or a revised reason replaced its source. */
export type LearningSignalStanding = LearningEligibilityChoice | 'superseded';

export interface LegacyEditorialMemoryVersion {
  schema?: 'ai7.global-editorial-memory/1';
  itemId: string;
  versionId: string;
  ordinal: number;
  supersedes: string | null;
  title: string;
  editorialDimension: string;
  positiveExamples: ReadonlyArray<LearningSourceReference>;
  negativeExamples: ReadonlyArray<LearningSourceReference>;
  confidence: number;
  /** `retired` (Issue #1655) is terminal: 删除 of a stopped entry. */
  activation: 'active' | 'inactive' | 'retired';
  signalIds: ReadonlyArray<string>;
  supervisionDirectiveRefs: ReadonlyArray<string>;
  actor: 'editor';
  recordedAt: string;
}

export interface LearningControlSnapshot {
  switchEntryId: string | null;
  bookEntryId: string | null;
}
export type EditorialMemoryAdmission = {
  kind: 'explicit'; decisionId: string; ordinal: number; basis: { policy: string; mode: string; version: number };
  materialDigest: string; controls: LearningControlSnapshot;
} | {
  kind: 'automatic'; basis: { policy: string; mode: 'opt-out-local'; version: 2 };
  signalId: string; materialDigest: string; controls: LearningControlSnapshot;
};
interface EditorialMemorySourceBase {
  sourceKey: string;
  feedbackKey: string;
  signalId: string;
  operationalScope: TrustedOperationalScope;
  eligibility: 'book' | 'house';
  admission: EditorialMemoryAdmission;
  attribution: LearningSignal['attribution'];
  bookTitle: string;
}
export type EditorialMemorySourceSnapshot = EditorialMemorySourceBase & (
  | { sourceKind?: never; source: LearningSourceReference; editorialDimension: string }
  | { sourceKind: 'manual-edit-journal'; source: ManualEditLearningSignal['source']; editorialDimension: null }
  | { sourceKind: 'word-tracked-edit'; source: WordTrackedEditLearningSource; editorialDimension: null }
);
export type EditorialMemoryApplicability = { kind: 'house' } | { kind: 'book'; bookId: string };
export interface EditorialMemoryVersion {
  /** Legacy-only projection field; never serialized on /2 records. */
  activation?: never;
  schema: 'ai7.global-editorial-memory/2';
  itemId: string; versionId: string; ordinal: number; supersedes: string | null; recordedAt: string;
  operationalScope: TrustedOperationalScope;
  applicability: EditorialMemoryApplicability;
  editorialDimension: string; title: string; confidence: number;
  state: 'proposed' | 'active' | 'inactive' | 'frozen' | 'retired';
  actor: 'editor' | 'AI7'; actionId: string;
  curation?: { taskIntentId: string; runRecordId: string; bundleDigest: string };
  /** `reactivate` restores a stopped entry; `retire` (state `retired`, terminal) deletes one (Issue #1655). */
  action: 'create' | 'accept' | 'merge' | 'correct' | 'deactivate' | 'freeze' | 'reactivate' | 'retire';
  signalIds: ReadonlyArray<string>;
  positiveExamples: ReadonlyArray<LearningSourceReference>;
  negativeExamples: ReadonlyArray<LearningSourceReference>;
  sources: ReadonlyArray<EditorialMemorySourceSnapshot>;
  parentVersions: ReadonlyArray<{ itemId: string; versionId: string }>;
  supervisionDirectiveRefs: ReadonlyArray<string>;
}
export type GlobalEditorialMemoryVersion = LegacyEditorialMemoryVersion | EditorialMemoryVersion;

export interface EditorialLearningProjection {
  curation?: { available: boolean; offerDigest: string | null; disclosure: string; envelope: EnabledLearningEnvelope | null; passesUsed: number; reservedTokens: number;
    recentRuns: ReadonlyArray<{ runRecordId: string; state: string; summary: string }> };
  basis: string;
  enabled: boolean;
  controlEntries: number;
  excludedBooks: ReadonlyArray<{ bookId: string; title: string }>;
  excludedMaterials: ReadonlyArray<{ bookId: string; materialKey: string }>;
  signals: ReadonlyArray<LearningSignal & { currentEligibility: LearningSignalStanding; bookTitle: string;
    memoryCandidate?: { editorialDimension: string; operationalScope: TrustedOperationalScope } | null }>;
  items: ReadonlyArray<{ current: GlobalEditorialMemoryVersion; usable: boolean; history: ReadonlyArray<GlobalEditorialMemoryVersion>;
    row: ReviewPreferenceRow; sources?: ReadonlyArray<EditorialMemorySourceSnapshot>; nextSourceOffset?: number | null; nextHistoryOffset?: number | null }>;
  nextSignalOffset: number | null;
  nextItemOffset: number | null;
  nextExclusionOffset: number | null;
}

export interface InspectEditorialLearningInput {
  signalOffset: number; itemOffset: number; exclusionOffset?: number;
  detailItemId?: string; historyOffset?: number; sourceOffset?: number;
}
export type ChangeEditorialLearningInput =
  | { kind: 'switch'; enabled: boolean; expectedEntries: number; offerDigest?: string; curation?: LearningCurationBudget }
  | { kind: 'book'; bookId: string; excluded: boolean; expectedEntries: number }
  | { kind: 'material'; signalId: string };

export interface LearningCurationBudget { maxPasses: number; totalTokens: number; perPassTokens: number }
export interface EnabledLearningEnvelope {
  schema: 'ai7.enabled-learning-envelope/1';
  tidying?: { binding: EnabledLearningEnvelope['binding']; contractDigest: string };
  budget: LearningCurationBudget;
  contractDigest: string;
  policy: import('../protocol.js').SelectedPolicyIdentity;
  binding: { route: import('./model-service.js').OrdinaryProductionRouteId; endpoint: string; model: string; reasoningEffort?: string; credentialSlot: import('../protocol.js').CredentialSlotId; credentialReference: string };
  sourceKinds: readonly ['proposal-decision', 'manual-edit-journal', 'word-tracked-edit'];
  scope: 'eligible-local-books';
  supervisionDigest: string;
  disclosure: string;
  disableStopsLaterDispatchAndUse: true;
}
export interface LegacyCreateEditorialMemoryInput {
  clientMemoryId: string;
  signalId: string;
  title: string;
  editorialDimension: string;
  confidence: number;
}
export type CreateEditorialMemoryInput = LegacyCreateEditorialMemoryInput | {
  schema: 'ai7.global-editorial-memory/2'; actionId: string; signalIds: ReadonlyArray<string>;
  applicability: EditorialMemoryApplicability; title: string; editorialDimension: string; confidence: number;
};
export interface AcceptEditorialMemoryInput { itemId: string; expectedVersionId: string; actionId: string }
export interface DeactivateEditorialMemoryInput { itemId: string; expectedVersionId: string; actionId?: string }

/**
 * What 审阅偏好 draws for one row, memory and preference alike (Issue #1655). Retired rows are absent. `pin` is the entry's own
 * revision, sent as `expectedRevisionId`; `reenable` is set only for a `disabled` row; `pausedInUse` is an enabled memory whose
 * material stopped (today's `usable: false`), never a preference line.
 */
export interface ReviewPreferenceRow {
  readonly group: 'pending' | 'enabled' | 'disabled';
  readonly changedAt: string;
  readonly origin: 'editor' | 'ai';
  readonly reenable: { readonly standing: 'allowed' | 'merged' | 'material-stopped'; readonly sentence: string } | null;
  readonly pin: string;
  readonly pausedInUse: boolean;
}
/** 重新启用 / 删除 of one stopped 审阅偏好 row, by the row's `pin`; the same `actionId` acts once. */
export interface ReviewPreferenceLifecycleInput { itemId: string; expectedRevisionId: string; actionId: string }
export interface ReviewPreferenceLifecycleOperations {
  acceptEditorialMemory: { input: AcceptEditorialMemoryInput; output: EditorialLearningProjection };
  deactivateEditorialMemory: { input: DeactivateEditorialMemoryInput; output: EditorialLearningProjection };
  reenableReviewPreference: { input: ReviewPreferenceLifecycleInput; output: EditorialLearningProjection };
  deleteReviewPreference: { input: ReviewPreferenceLifecycleInput; output: EditorialLearningProjection };
}
export interface ReviewPreferenceLifecycleRendererApi {
  acceptEditorialMemory(input: AcceptEditorialMemoryInput): Promise<EditorialLearningProjection>;
  deactivateEditorialMemory(input: DeactivateEditorialMemoryInput): Promise<EditorialLearningProjection>;
  reenableReviewPreference(input: ReviewPreferenceLifecycleInput): Promise<EditorialLearningProjection>;
  deleteReviewPreference(input: ReviewPreferenceLifecycleInput): Promise<EditorialLearningProjection>;
}

export interface LearningReasonAskProjection {
  askId: string;
  decisionId: string;
  question: string;
  options: ReadonlyArray<string>;
}
export type LearningReasonAskFrequency = 'often' | 'occasionally' | 'off';
export const LEARNING_REASON_OPTIONS: Readonly<Record<string, readonly string[]>> = {
  rejected: ['证据不足', '方向不合适', '保持作者风格'],
  'accepted-with-edit': ['语言更准确', '保持作者风格'],
  accepted: ['语言更准确', '保持作者风格'],
  ignored: ['证据不足', '方向不合适', '保持作者风格'],
};
/** The shell supplies the persisted frequency; a renderer cannot override it. */
export type LearningReasonAskInput =
  | { action: 'offer'; decisionId: string }
  | { action: 'answer'; askId: string; choice: string | null; text: string | null }
  | { action: 'dismiss'; askId: string };

export interface PreferenceAdoptionCounts {
  findings: number;
  accepted: number;
  rejected: number;
  rate: number | null;
}
export interface PreferenceAdoptionProjection {
  bookId: string;
  bookTitle: string;
  versionId: string | null;
  ordinal: number | null;
  referenced: PreferenceAdoptionCounts;
  unreferenced: PreferenceAdoptionCounts;
  mostlyRejected: boolean;
}
export interface PreferenceAdoptionCursor { bookId: string; versionId: string | null }

/** Exact local rule snapshot from the request producing the finding; no examples or names. */
export interface ReferencedRuleVersion {
  versionId: string;
  ordinal: number;
  lineIndex: number;
  text: string;
}
