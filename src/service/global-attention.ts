import type { GlobalAgentDialogueProjection } from '../shared/protocol.js';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import {
  BOOK_TASK_GROUP_KEYS,
  BOOK_TASK_RECENT_LIMIT,
  GLOBAL_ATTENTION_COUNTED_GROUPS,
  GLOBAL_ATTENTION_GROUP_KEYS,
  GLOBAL_ATTENTION_GROUP_LIMIT,
  GLOBAL_ATTENTION_RECENT_DAYS,
  GLOBAL_ATTENTION_RECENT_LIMIT,
  MODEL_SERVICE_ROUTES,
  type BaselineAnalysisRunState,
  type BaselineAnalysisTaskMode,
  type BookTaskGroupKey,
  type BookTaskItemProjection,
  type BookTasksProjection,
  type GlobalAttentionFactsProjection,
  type GlobalAttentionGroupKey,
  type GlobalAttentionItemProjection,
  type GlobalAttentionNextStep,
  type GlobalAttentionObjectProjection,
  type GlobalAttentionProjection,
  type GlobalAttentionStateKey,
  type GlobalAttentionTarget,
  type ResumableStopReason,
  type LibraryMaterialKind,
  type MaintenanceClassification,
  type MaintenanceNextStep,
  type ProcessingIndicatorProjection,
  type ProposalConflictKind,
  type ReviewRunCategoryState,
  type ReviewRunState,
  type ReviewScopeKind,
  type TaskPlanKind,
  type TaskIntentDraftOrigin,
  type UnconfirmedStageId,
} from '../shared/protocol.js';
import type { ProgressReader, RunProgress } from './analysis/baseline-analysis-store.js';
import type { WaitingFor } from './task-plan.js';
import type { LibraryMaterialAttentionReading } from './library-materials.js';
import type { LiveAnswer } from './dialogue/dialogue-history.js';

/**
 * 待我处理 (Issue #424, plan slice S78; editor-surfaces §8.1, V2-UX-ATTN-001 to 009, IA-007): the one place
 * the readings every owner takes of its own records become the four groups. The owners read — the import
 * and recovery relations here, the baseline ledger and the Review Run ledger in their own modules — and
 * nothing in this file or in those readings writes, claims or terminalizes anything (V2-UX-ATTN-008): a Run
 * a stopped service left executing is *read* as stopped, never recorded so.
 *
 * The Manuscript Conflicts are read by `proposal-conflicts.ts`, their owner.
 *
 * Composition is pure, so the grouping, the ordering, the bounds and the count are pinned by the unit suite
 * without a store. An item resolves by itself when its record moves on: only the Book's latest Task of a
 * kind is read for anything but a completion, so a newer Task of the same kind settles an older one's
 * item; a decision made removes its Plan Revision; a completion ages out after the recent window.
 */

type SqlRow = Record<string, SQLOutputValue>;

/**
 * The most records of one kind a read considers: every reading filters in SQL to the records that could need
 * the editor, and stops here, so one answer stays one bounded read whatever the library holds. The groups
 * list fewer still (`GLOBAL_ATTENTION_GROUP_LIMIT`, `GLOBAL_ATTENTION_RECENT_LIMIT`).
 */
export const GLOBAL_ATTENTION_READ_LIMIT = 500;

export class GlobalAttentionError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'GlobalAttentionError';
  }
}

// ---- the readings each owner takes of its own records --------------------------------------------------

/** An import whose commit outcome local evidence cannot prove, or whose abandonment cleanup is pending. */
export interface ImportAttentionReading {
  readonly kind: 'outcome-uncertain' | 'cleanup-pending';
  readonly draftId: string;
  readonly commitAttemptId: string | null;
  /** When the state began: the attempt turned uncertain, or the abandonment was requested. */
  readonly at: string;
  readonly sourceDisplayName: string;
  readonly relationship: 'first-manuscript' | 'source-only' | 'reimport' | null;
  /** The reviewed target: an existing Book, the title of a new one, or none. */
  readonly book: { readonly bookId: string | null; readonly title: string | null };
}

/** A Recovery Attention State that is pending or was deferred (稍后处理). */
export interface RecoveryAttentionReading {
  readonly attentionId: string;
  readonly attentionVersion: number;
  readonly status: 'pending' | 'deferred';
  readonly createdAt: string;
  readonly bookId: string;
  readonly bookTitle: string;
  readonly manuscriptId: string;
  readonly branchId: string;
  readonly branchName: string;
}

/**
 * A 修改建议 in conflict with the manuscript and not yet resolved (V2-UX-ATTN-002), read by `proposal-conflicts.ts`:
 * its own words changed while it was open (`suggestion`), or after its Apply (`reversal`).
 */
export interface ConflictAttentionReading {
  readonly markId: string;
  readonly conflictKind: ProposalConflictKind;
  /** When 暂不处理 was last recorded for it; `null` before any. */
  readonly deferredAt: string | null;
  /** When the suggestion last moved: its words drifting is what made it a conflict. */
  readonly updatedAt: string;
  readonly bookId: string;
  readonly bookTitle: string;
  readonly manuscriptId: string;
  readonly branchId: string;
}

/** The Book's latest baseline analysis Task, read by the baseline ledger. */
export interface AnalysisTaskAttentionReading {
  readonly customTitle?: string;
  readonly modelLabel?: string;
  readonly bookId: string;
  readonly bookTitle: string;
  readonly taskIntentId: string;
  readonly mode: BaselineAnalysisTaskMode;
  readonly createdAt: string;
  readonly run: null | {
    readonly runRecordId: string;
    readonly state: BaselineAnalysisRunState;
    readonly waitingIdle?: boolean;
    readonly idleYield?: boolean;
    /** When the Run's last recorded state was recorded. */
    readonly stateAt: string;
    /** When the Run was recorded. */
    readonly recordedAt: string;
    /** The execution owner's reading while the Run is in flight; `null` when nothing executes it. */
    readonly progress: RunProgress | null;
    /** The first question the Run asked that still waits for the editor's answer (Issue #422, S76d); `null` when none. */
    readonly openClarification?: null | { readonly requestId: string; readonly unitOrdinal: number; readonly raisedAt: string; readonly origin?: 'model' };
    /** An interrupted Run the Run Budget Ceiling stopped (Issue #51, S16a): 已停止 · 预算已达上限. */
    readonly budgetReached?: boolean;
    /** Whether the launch set that ceiling, under developer-live, rather than the editor's plan (Issue #541). */
    readonly launchSetsCeiling?: boolean;
    /** A resumable Run the provider's account limit stopped (Issue #51, S16b): 模型服务账户限额. */
    readonly accountLimited?: boolean;
    /** A resumable Run stopped on sent requests whose results cannot be known (Issue #51, S16c): 结果待确认. */
    readonly outcomeUnknown?: boolean;
    readonly stopReason?: ResumableStopReason;
    readonly resumeFailure?: string;
    /** A waiting Run blocked because its plan moved before it could start (Issue #536): 需要重新确认计划. */
    readonly planMoved?: boolean;
  };
  /** A prepared Task's pending Plan Revision that 重新确认计划 settles; `null` otherwise. */
  readonly planRevision: null | {
    /** `null` for a difference the ledger has not recorded yet: it is detected by the read. */
    readonly planRevisionId: string | null;
    /** When it was detected — or, for one not recorded yet, when the plan version it supersedes froze. */
    readonly at: string;
    readonly priorOrdinal: number;
    readonly changedFields: ReadonlyArray<string>;
  };
}

/**
 * 结果待确认 that Runs of one Task kind left on a Book and that reached their Task Outcome — completed, interrupted, failed or
 * cancelled (Issue #757; ATTN-002, NOTIF-004, CTRL-007), read by the store through each kind's ledger: how many ranges, which steps, and the plan they are listed on —
 * the Book's current Task of the kind, or its latest Review Run. Only what no later Run of the kind has read and the editor has
 * not kept as gaps (保留为缺口) is read.
 */
export interface UnconfirmedAttentionReading {
  readonly bookId: string;
  readonly bookTitle: string;
  readonly surface: TaskPlanKind;
  /** The Review Run whose plan lists them; `null` for every other kind, whose plan is the Book's current Task's. */
  readonly ref: string | null;
  readonly ranges: number;
  readonly steps: ReadonlyArray<UnconfirmedStageId>;
  /** When the latest of the Runs that sent them reached its outcome. */
  readonly at: string;
  /** Those Runs, for the technical layer. */
  readonly runRecordIds: ReadonlyArray<string>;
}

/**
 * A Run of a ledger Task of another kind — AI7 初评, 审稿意见, 按我的评分重写评语 or a 写作任务 — waiting to start once online, or
 * blocked because its plan moved while it waited (Issue #760, S74c). 待我处理 and the 任务 panel list nothing else of these
 * kinds: their own surfaces follow them, and only the wait is one the editor may have left behind.
 */
export interface WaitingTaskAttentionReading {
  readonly modelLabel?: string;
  readonly control?: AnalysisTaskAttentionReading;
  readonly kind: 'initial-evaluation' | 'readers-report' | 'evaluation-rewrite' | 'writing' | 'review-run';
  readonly bookId: string;
  readonly bookTitle: string;
  readonly taskIntentId: string;
  readonly runRecordId: string;
  /** `launch-blocked` is a waiting Run Reconnect Preflight blocked because this launch cannot start it (CONC-006). */
  readonly state: BaselineAnalysisRunState | 'plan-moved' | 'launch-blocked' | 'clarification';
  readonly ref?: string;
  readonly reviewOrdinal?: number;
  /** When the Run's last state was recorded. */
  readonly stateAt: string;
}

/** One completed baseline Task Outcome of the recent window. */
export interface AnalysisOutcomeAttentionReading {
  readonly customTitle?: string;
  readonly modelLabel?: string;
  readonly bookId: string;
  readonly bookTitle: string;
  readonly taskIntentId: string;
  readonly mode: BaselineAnalysisTaskMode;
  readonly outcomeId: string;
  readonly runRecordId: string;
  /** `cancelled` is read for a Book's 任务 panel alone (Issue #423, S77a); 待我处理 never lists one. */
  readonly classification: 'completed' | 'completed-with-gaps' | 'cancelled';
  readonly recordedAt: string;
  readonly revisionId: string | null;
  readonly revisionOrdinal: number | null;
  completion?: { gaps: number; total: number; reason: string | null };
}

/** One Review Run as the Review Run ledger reads it: the Book's latest, or one that completed recently. */
export interface HistoricalReviewReading {
  readonly bookId: string;
  readonly bookTitle: string;
  readonly createdAt: string;
  readonly issue: import('../shared/protocol/historical-reading.js').HistoricalReviewIssue;
}

export interface ReviewRunAttentionReading {
  readonly modelLabel?: string;
  readonly control?: AnalysisTaskAttentionReading;
  readonly bookId: string;
  readonly bookTitle: string;
  readonly reviewRunId: string;
  readonly ordinal: number;
  /** What the Run reads (Issue #423, S77b): a Run on the selection 就这段发起任务… handed over says so on its card. */
  readonly scopeKind?: ReviewScopeKind;
  /** The first and the last paragraph of that selection, by block identity, in the Run's manuscript (Issue #423, S77 deferred item d): the card's 跳到所选文字. */
  readonly selection?: { readonly manuscriptId: string; readonly fromBlockId: string; readonly toBlockId: string };
  readonly createdAt: string;
  readonly authorizedAt: string | null;
  readonly state: ReviewRunState;
  readonly waitingIdle?: boolean;
  readonly canContinue: boolean;
  readonly categories: ReadonlyArray<{
    readonly categoryId: string;
    readonly label: string;
    readonly state: ReviewRunCategoryState;
    /** Its state in words; 等待运行名额 while it waits for a place of the governor (Issue #632). */
    readonly stateLabel: string;
    /** The category has no terminal event yet: 继续审阅 would take it up. */
    readonly pending: boolean;
    /** Its findings are on the manuscript and part of what it compares was never compared (Issue #1938). */
    readonly incomplete?: true;
    readonly detail: string | null;
    /** The execution owner's reading of the category's Run while it is in flight. */
    readonly progress: RunProgress | null;
  }>;
  /** When the Run's last category event was recorded; `null` before any. */
  readonly lastEventAt: string | null;
}

/**
 * A 维护事项 whose next step is the editor's (Issue #426, S68b; MAINT-012), read by `maintenance-cases.ts`: not complete,
 * and its designation's maintenance not closed by an 归档.
 */
export interface MaintenanceAttentionReading {
  readonly caseId: string;
  readonly ordinal: number;
  readonly classification: MaintenanceClassification;
  readonly status: 'unresolved' | 'waiting';
  readonly nextStep: MaintenanceNextStep;
  /** When its newest revision was recorded. */
  readonly at: string;
  readonly bookId: string;
  readonly bookTitle: string;
  readonly publicationVersionId: string;
  readonly publicationOrdinal: number;
}

/**
 * One Book's Learning Material that waits for the editor (Issue #61, S26b): how many wait for a decision — or changed since
 * the one they had — and how many were left for later; the Book is one item, however many there are (LEARN-002).
 */
export interface LearningMaterialsAttentionReading {
  readonly bookId: string;
  readonly bookTitle: string;
  readonly pending: number;
  readonly deferred: number;
  /** When the newest of them was recorded. */
  readonly at: string;
}

/**
 * 索引完成 (Issue #428, S80a; ATTN-009): a 资料库 item whose Material Index was built on this machine within the recent window,
 * read by `material-index.ts` with where the item belongs from `library-materials.ts`.
 */
export interface MaterialIndexAttentionReading {
  readonly materialId: string;
  readonly indexId: string;
  readonly title: string;
  readonly kind: LibraryMaterialKind;
  readonly scope: 'none' | 'book' | 'house';
  readonly book: { readonly bookId: string; readonly title: string } | null;
  readonly outcome: 'complete' | 'unsupported' | 'failed';
  readonly recordedAt: string;
  readonly indexSha256: string;
}

export interface GlobalAttentionReadings {
  readonly reviewIssues?: readonly HistoricalReviewReading[];
  readonly globalDialogues?: ReadonlyArray<GlobalAgentDialogueProjection>;
  readonly applyOutcomes?: ReadonlyArray<GlobalAttentionItemProjection>;
  readonly imports: ReadonlyArray<ImportAttentionReading>;
  readonly recoveries: ReadonlyArray<RecoveryAttentionReading>;
  readonly conflicts: ReadonlyArray<ConflictAttentionReading>;
  readonly analysisTasks: ReadonlyArray<AnalysisTaskAttentionReading>;
  readonly analysisOutcomes: ReadonlyArray<AnalysisOutcomeAttentionReading>;
  /** Every other ledger kind's Runs waiting to start once online, or blocked because their plan moved (Issue #760). */
  readonly waitingTasks?: ReadonlyArray<WaitingTaskAttentionReading>;
  /** Each Book's latest Review Run. */
  readonly reviewRuns: ReadonlyArray<ReviewRunAttentionReading>;
  /** The Review Runs that reached the manuscript in every category within the recent window. */
  readonly reviewCompletions: ReadonlyArray<ReviewRunAttentionReading>;
  /** Every 维护事项 still waiting on the editor (Issue #426, S68b). */
  readonly maintenance: ReadonlyArray<MaintenanceAttentionReading>;
  /** Every 资料库 item still waiting for its attribution or Learning Eligibility (Issue #427, S79c; ATTN-009). */
  readonly libraryMaterials: ReadonlyArray<LibraryMaterialAttentionReading>;
  /** Every Book whose Learning Material waits for the editor (Issue #61, S26b; LEARN-002). */
  readonly learningMaterials: ReadonlyArray<LearningMaterialsAttentionReading>;
  /** The 资料库 items whose Material Index was built within the recent window (Issue #428, S80a; ATTN-009). */
  readonly materialIndexes?: ReadonlyArray<MaterialIndexAttentionReading>;
  /** 结果待确认 that completed Runs left, one reading per Book and Task kind (Issue #757; ATTN-002, NOTIF-004). */
  readonly unconfirmed?: ReadonlyArray<UnconfirmedAttentionReading>;
  /** Every Book's Task Intent Drafts not yet promoted (Issue #423, slice 7a): listed only as their own card. */
  readonly drafts?: ReadonlyArray<TaskIntentDraftAttentionReading>;
  /** Whether Runs hold every place of the execution owner's governor now (Issue #49, S14). */
  readonly busy: boolean;
  /** Book-owned writing/evaluation outcomes and dialogues share the notification reading. */
  readonly bookTasks?: ReadonlyArray<GlobalAttentionItemProjection>;
  /**
   * What a Run in Connectivity Wait waits for now, as the drawer reads it (Issue #502): the device's reading, the
   * live credential and the slot are the service's, the same for every waiting Run.
   */
  readonly waitingFor: WaitingFor;
}

/** The instant the recent window opens, for a reader that filters in SQL. */
export function recentWindowStart(now: Date): string {
  return new Date(now.getTime() - GLOBAL_ATTENTION_RECENT_DAYS * 24 * 60 * 60 * 1000).toISOString();
}

// ---- composition ---------------------------------------------------------------------------------------

const ACTIVE_RUN_STATES: ReadonlySet<BaselineAnalysisRunState> = new Set(['authorized', 'admitted', 'executing', 'cancelling', 'pausing']);

/**
 * A Run in Connectivity Wait, by what it waits for now (ATTN-004). One the next preflight admits is about to start, not in
 * the scheduler yet (Issue #539).
 */
const WAITING_STATES: Readonly<Record<WaitingFor, GlobalAttentionStateKey>> = {
  network: 'analysis-waiting-network',
  connection: 'analysis-waiting-connection',
  slot: 'analysis-waiting-slot',
  // Online, credential there, slot free: the next Reconnect Preflight admits it — until then it is not in the scheduler
  // (Issue #539), so it never reads as 已进入 AI7 调度器.
  admitting: 'analysis-waiting-admission',
};

/**
 * What a waiting Run waits for, as 待我处理 reads it (Issue #539): read only while a Run waits — the credential check it
 * makes is the keyring's, and a read of 待我处理 every few seconds must not make it for nothing. A check that fails does
 * not fail the whole read: it reads as waiting for the connection, since Reconnect Preflight makes the same check and
 * admits nothing while it fails — never as a Run about to start.
 */
export async function attentionWaitingFor(anyWaiting: boolean, read: () => Promise<WaitingFor>): Promise<WaitingFor> {
  if (!anyWaiting) return 'admitting';
  try {
    return await read();
  } catch {
    return 'connection';
  }
}

/** 待我处理 as the service answers it (Issue #539): what a waiting Run waits for is checked only while one waits. */
export async function readGlobalAttention(
  store: {
    waitingTaskRuns(bookId: null): ReadonlyArray<unknown>;
    inspectGlobalAttention(progress: ProgressReader, busy: boolean, waitingFor: WaitingFor): GlobalAttentionProjection;
  },
  progress: ProgressReader,
  busy: boolean,
  read: () => Promise<WaitingFor>,
  sending: ReadonlyArray<string> = [],
): Promise<GlobalAttentionProjection> {
  const projection = store.inspectGlobalAttention(progress, busy, await attentionWaitingFor(store.waitingTaskRuns(null).length > 0, read));
  // The execution owner's requests in the transport (ADR 0096 §3) join the answering dialogues the composition read.
  const channels = sendingChannels([...sending, ...(projection.processing.state === 'sending' ? projection.processing.channels : [])]);
  return channels.length === 0 ? projection : { ...projection, processing: { state: 'sending', channels } };
}

/** The routes named as channels, once each in 设置 › 模型服务's order; a route that is no model service is never named. */
function sendingChannels(routes: ReadonlyArray<string>): ReadonlyArray<(typeof MODEL_SERVICE_ROUTES)[number]> {
  return MODEL_SERVICE_ROUTES.filter((route) => routes.includes(route));
}

/** The processing indicator as the records read it (ADR 0096 §3): an answering dialogue sends; a Connectivity Wait waits. */
function processingOf(dialogues: ReadonlyArray<GlobalAgentDialogueProjection>, items: ReadonlyArray<GlobalAttentionItemProjection>): ProcessingIndicatorProjection {
  const channels = sendingChannels(dialogues.flatMap((dialogue) => dialogue.attempts.at(-1)?.state === 'answering' && dialogue.provider ? [dialogue.provider.route] : []));
  if (channels.length > 0) return { state: 'sending', channels };
  return items.some((entry) => entry.state === 'analysis-waiting-network') ? { state: 'waiting-network' } : { state: 'local' };
}

function item(
  group: GlobalAttentionGroupKey,
  state: GlobalAttentionStateKey,
  fields: {
    modelLabel?: string;
    itemId: string;
    blocked: boolean;
    at: string;
    book: GlobalAttentionItemProjection['book'];
    object: GlobalAttentionObjectProjection;
    facts?: Partial<GlobalAttentionFactsProjection>;
    nextStep: GlobalAttentionNextStep;
    target: GlobalAttentionTarget;
    technical: GlobalAttentionItemProjection['technical'];
  },
): GlobalAttentionItemProjection {
  return {
    ...(fields.modelLabel === undefined ? {} : { modelLabel: fields.modelLabel }),
    itemId: fields.itemId,
    group,
    state,
    blocked: fields.blocked,
    at: fields.at,
    book: fields.book,
    object: fields.object,
    facts: {
      ...(fields.facts?.clarificationOrigin === undefined ? {} : { clarificationOrigin: fields.facts.clarificationOrigin }),
      ...(fields.facts?.stopReason === undefined ? {} : { stopReason: fields.facts.stopReason }),
      ...(fields.facts?.resumeFailure === undefined ? {} : { resumeFailure: fields.facts.resumeFailure }),
      ...(fields.facts?.dialogueCancelled === undefined ? {} : { dialogueCancelled: fields.facts.dialogueCancelled }),
      progress: fields.facts?.progress ?? null,
      categories: fields.facts?.categories ?? [],
      revisionOrdinal: fields.facts?.revisionOrdinal ?? null,
      ...(fields.facts?.completion === undefined ? {} : { completion: fields.facts.completion }),
    },
    nextStep: fields.nextStep,
    target: fields.target,
    technical: fields.technical,
  };
}

function progressFact(progress: RunProgress | null): GlobalAttentionFactsProjection['progress'] {
  return progress === null ? null : { stage: progress.stage, unitsSettled: progress.unitsSettled, unitsTotal: progress.unitsTotal,
    ...(progress.completedRequests === undefined ? {} : { completedRequests: progress.completedRequests,
      parallel: progress.inFlightUnits?.length ?? 0, stepStartedAt: progress.currentUnitStartedAt }) };
}

function importItem(reading: ImportAttentionReading): GlobalAttentionItemProjection {
  const uncertain = reading.kind === 'outcome-uncertain';
  return item('exceptions', uncertain ? 'import-outcome-uncertain' : 'import-cleanup-pending', {
    itemId: `import:${reading.draftId}`,
    // Either state stops the import where it stands: retry, abandonment and cleanup wait for the proof;
    // continuing and every new authoritative reference wait for the cleanup.
    blocked: true,
    at: reading.at,
    book: reading.book,
    object: { kind: 'import', sourceDisplayName: reading.sourceDisplayName, relationship: reading.relationship },
    nextStep: uncertain ? 'await-local-check' : 'retry-abandon-cleanup',
    target: { kind: 'import-recovery', draftId: reading.draftId },
    technical: [
      { key: 'import-draft', label: '导入草稿', value: reading.draftId },
      ...(reading.commitAttemptId === null ? [] : [{ key: 'commit-attempt', label: '提交尝试', value: reading.commitAttemptId }]),
      { key: 'state-at', label: '状态开始时间', value: reading.at },
    ],
  });
}

function recoveryItem(reading: RecoveryAttentionReading): GlobalAttentionItemProjection {
  return item('exceptions', reading.status === 'pending' ? 'recovery-pending' : 'recovery-deferred', {
    itemId: `recovery:${reading.attentionId}`,
    // Ordinary editing of the branch stays read-only until the editor decides at the comparison.
    blocked: true,
    at: reading.createdAt,
    book: { bookId: reading.bookId, title: reading.bookTitle },
    object: { kind: 'recovery', branchName: reading.branchName },
    nextStep: 'return-to-recovery',
    target: { kind: 'manuscript-recovery', attentionId: reading.attentionId },
    technical: [
      { key: 'recovery-attention', label: '恢复待确认状态', value: `${reading.attentionId} · 版本 ${reading.attentionVersion}` },
      { key: 'manuscript', label: '稿件', value: reading.manuscriptId },
      { key: 'branch', label: '分支', value: reading.branchId },
      { key: 'state-at', label: '状态开始时间', value: reading.createdAt },
    ],
  });
}

/**
 * A Manuscript Conflict (V2-UX-ATTN-002, ADR 0085): the suggestion cannot be accepted or applied — nor its Apply
 * reversed — until the conflict is resolved, so it blocks; 暂不处理 records the conflict and leaves it standing.
 */
function conflictItem(reading: ConflictAttentionReading): GlobalAttentionItemProjection {
  const deferred = reading.deferredAt !== null;
  const at = reading.deferredAt ?? reading.updatedAt;
  return item('exceptions', deferred ? 'manuscript-conflict-deferred' : 'manuscript-conflict', {
    itemId: `conflict:${reading.markId}`,
    blocked: true,
    at,
    book: { bookId: reading.bookId, title: reading.bookTitle },
    object: { kind: 'manuscript-conflict', conflictKind: reading.conflictKind },
    nextStep: 'resolve-conflict',
    target: { kind: 'manuscript-conflict', bookId: reading.bookId, manuscriptId: reading.manuscriptId, branchId: reading.branchId, markId: reading.markId },
    technical: [
      { key: 'mark', label: '修改建议', value: reading.markId },
      { key: 'conflict-kind', label: '冲突类型', value: reading.conflictKind },
      { key: 'manuscript', label: '稿件', value: reading.manuscriptId },
      { key: 'branch', label: '分支', value: reading.branchId },
      { key: 'state-at', label: '状态开始时间', value: at },
    ],
  });
}

/** The analysis Task's item, if its latest state asks for one; a settled Run is 最近完成's, read from its outcome. */
function analysisTaskItem(reading: AnalysisTaskAttentionReading, waitingFor: WaitingFor): GlobalAttentionItemProjection | null {
  const result = analysisTaskItemWithoutAttribution(reading, waitingFor);
  return result === null || reading.modelLabel === undefined ? result : { ...result, modelLabel: reading.modelLabel };
}

function analysisTaskItemWithoutAttribution(reading: AnalysisTaskAttentionReading, waitingFor: WaitingFor): GlobalAttentionItemProjection | null {
  const book = { bookId: reading.bookId, title: reading.bookTitle };
  const object: GlobalAttentionObjectProjection = { kind: 'analysis', mode: reading.mode, ...(reading.customTitle === undefined ? {} : { customTitle: reading.customTitle }) };
  const target: GlobalAttentionTarget = { kind: 'analysis', bookId: reading.bookId, taskIntentId: reading.taskIntentId };
  const run = reading.run;
  if (run === null) {
    const revision = reading.planRevision;
    if (revision === null) return null;
    return item('decisions', 'analysis-plan-revision', {
      itemId: `analysis:${reading.taskIntentId}`,
      // The plan cannot start until the decision is made (AUTH-006).
      blocked: true,
      at: revision.at,
      book,
      object,
      nextStep: 'reconfirm-plan',
      target: { kind: 'analysis-plan', bookId: reading.bookId, taskIntentId: reading.taskIntentId },
      technical: [
        { key: 'task-intent', label: '任务意图', value: reading.taskIntentId },
        { key: 'plan-revision', label: '计划修订', value: `${revision.planRevisionId ?? '计划读取时发现，尚未记录'} · 计划版本 ${revision.priorOrdinal} · ${revision.changedFields.join('、')}` },
        { key: 'state-at', label: '状态开始时间', value: revision.at },
      ],
    });
  }
  const technical = [
    { key: 'task-intent', label: '任务意图', value: reading.taskIntentId },
    { key: 'run-record', label: '运行记录', value: `${run.runRecordId} · ${run.state}` },
    { key: 'state-at', label: '状态记录时间', value: run.stateAt },
  ];
  const itemId = `analysis:${reading.taskIntentId}`;
  // A question the Run asked that waits for the editor (Issue #422, S76d; ATTN-003): a named decision in 等待你的决定,
  // counted, and blocking when the Run itself waits for it. It opens the plan, where the card is answered.
  const asked = run.openClarification ?? null;
  if (asked !== null) {
    return item('decisions', 'analysis-clarification', {
      itemId,
      blocked: run.state === 'awaiting-clarification',
      at: asked.raisedAt,
      book,
      object,
      facts: { ...(run.progress === null ? {} : { progress: progressFact(run.progress) }), ...(asked.origin === 'model' ? { clarificationOrigin: 'model' } : {}) },
      nextStep: 'answer-clarification',
      target: { kind: 'analysis-plan', bookId: reading.bookId, taskIntentId: reading.taskIntentId },
      technical: [...technical, { key: 'clarification', label: '澄清请求', value: `${asked.requestId} · 第 ${asked.unitOrdinal} 个阅读范围` }],
    });
  }
  // 等待运行名额 (Issue #49, S14; CONC-007): a start waiting on the governor for a place — 运行中与已暂停's, never an
  // exception, and never a ceiling's or an account limit's.
  if (run.state === 'authorized') {
    return item('active', run.waitingIdle === true ? 'analysis-waiting-idle' : 'analysis-waiting-capacity', { itemId, blocked: false, at: run.stateAt, book, object, nextStep: 'view-run', target, technical });
  }
  if (ACTIVE_RUN_STATES.has(run.state)) {
    if (run.progress !== null) {
      // 正在取消 stays visible wherever the editor looks until the Run has stopped (Issue #422, CTRL-005).
      const state = run.state === 'executing' ? 'analysis-running'
        : run.state === 'cancelling' ? 'analysis-cancelling'
          : run.state === 'pausing' ? 'analysis-pausing' : 'analysis-queued';
      return item('active', state, {
        itemId, blocked: false, at: run.recordedAt, book, object, facts: { progress: progressFact(run.progress) }, nextStep: 'view-run', target, technical,
      });
    }
    // Nothing executes it: the service stopped while it ran. It is read as stopped and left exactly as
    // recorded — terminalizing it is not a read's to do — and it keeps the Book from a new update Task.
    return item('exceptions', 'analysis-orphaned', { itemId, blocked: true, at: run.stateAt, book, object, nextStep: 'view-run', target, technical });
  }
  switch (run.state) {
    // A Run waiting to start once online is 运行中与已暂停's (ATTN-004), in the words of what it waits for; only a
    // missing model connection asks the editor to act.
    case 'awaiting-connectivity':
      return item('active', WAITING_STATES[waitingFor], {
        itemId, blocked: waitingFor === 'connection', at: run.stateAt, book, object, nextStep: 'view-run', target, technical,
      });
    case 'failed':
      return item('exceptions', 'analysis-failed', { itemId, blocked: false, at: run.stateAt, book, object, nextStep: 'view-run', target, technical });
    case 'interrupted':
      // 已停止 · 预算已达上限 (Issue #51, S16a; MODEL-016, MODEL-017): the way on is the plan's 调整预算并重做 — or, when the launch
      // set the ceiling under developer-live, 改计划重做 after a relaunch, as the drawer says (Issue #541).
      if (run.budgetReached === true) {
        return item('exceptions', 'analysis-budget-reached', {
          itemId, blocked: false, at: run.stateAt, book, object, nextStep: run.launchSetsCeiling === true ? 'redo' : 'adjust-budget-redo',
          target: { kind: 'analysis-plan', bookId: reading.bookId, taskIntentId: reading.taskIntentId }, technical,
        });
      }
      return item('exceptions', 'analysis-interrupted', { itemId, blocked: false, at: run.stateAt, book, object, nextStep: 'view-run', target, technical });
    case 'blocked-before-dispatch':
      // 需要重新确认计划 (Issue #536; OFF-008): the plan a waiting Run's authorization bound moved before it could start. It
      // is the editor's plan decision, as a Plan Revision is, and the plan's 重新准备 is the way on.
      if (run.planMoved === true) {
        return item('decisions', 'analysis-plan-moved', {
          itemId, blocked: true, at: run.stateAt, book, object, nextStep: 'reprepare',
          target: { kind: 'analysis-plan', bookId: reading.bookId, taskIntentId: reading.taskIntentId }, technical,
        });
      }
      return item('exceptions', 'analysis-blocked', { itemId, blocked: true, at: run.stateAt, book, object, facts: { ...(run.stopReason === undefined ? {} : { stopReason: run.stopReason }) }, nextStep: 'view-run', target, technical });
    // 结果待确认 (Issue #51, S16c; ATTN-002, NOTIF-004): a stopped Run that holds ranges whose sent requests' results cannot be
    // known is listed in 异常与结果待确认 whatever stopped it — unless an account limit needs the model service first — and
    // its next step is to see which ranges; never a repeat-shaped action.
    case 'paused':
    case 'resumable':
    case 'awaiting-clarification': {
      // 模型服务账户限额 (Issue #51, S16b; MODEL-018): an exception the editor resolves with the model service, then 续行.
      if (run.state === 'resumable' && run.accountLimited === true) {
        return item('exceptions', 'analysis-account-limit', {
          itemId, blocked: true, at: run.stateAt, book, object, nextStep: 'resolve-model-service',
          target: { kind: 'analysis-plan', bookId: reading.bookId, taskIntentId: reading.taskIntentId }, technical,
        });
      }
      if (run.outcomeUnknown === true) {
        return item('exceptions', 'analysis-outcome-unknown', {
          itemId, blocked: true, at: run.stateAt, book, object, facts: { stopReason: 'outcome-unknown' }, nextStep: 'view-unconfirmed',
          target: { kind: 'analysis-plan', bookId: reading.bookId, taskIntentId: reading.taskIntentId }, technical,
        });
      }
      // 运行中与已暂停 (Issue #422, S76b): a paused Run, and one AI7 stopped under, wait for the editor's 续行 or 取消任务; one
      // answered waits its turn in the slot to go on (S76d).
      const state = run.idleYield === true ? 'analysis-yielded' : run.state === 'paused' ? 'analysis-paused' : run.state === 'resumable' ? 'analysis-resumable' : 'analysis-queued';
      return item('active', state, { itemId, blocked: false, at: run.stateAt, book, object,
        facts: { ...(run.stopReason === undefined ? {} : { stopReason: run.stopReason }), ...(run.resumeFailure === undefined ? {} : { resumeFailure: run.resumeFailure }) },
        nextStep: run.stopReason === 'proxy-unreachable' || run.stopReason === 'model-service-unreachable' ? 'open-network-proxy' : 'view-run',
        target, technical });
    }
    default:
      return null;
  }
}

/**
 * 结果待确认 a Run that ended left (Issue #757; ATTN-002, NOTIF-004, CTRL-007; interaction-spec §1036): in 异常与结果待确认,
 * counted, never blocking — the Run's Task Outcome stands and nothing waits on it — and its next step is to see which ranges and
 * steps, where 保留为缺口 settles them; never a repeat-shaped action. It resolves by itself when a later Run of the kind reads
 * them; 取消任务 never settles it.
 */
function unconfirmedItem(reading: UnconfirmedAttentionReading): GlobalAttentionItemProjection {
  return item('exceptions', 'analysis-outcome-unconfirmed', {
    itemId: `unconfirmed:${reading.bookId}:${reading.surface}`,
    blocked: false,
    at: reading.at,
    book: { bookId: reading.bookId, title: reading.bookTitle },
    object: { kind: 'unconfirmed', taskKind: reading.surface, ranges: reading.ranges, steps: reading.steps },
    nextStep: 'view-unconfirmed',
    target: { kind: 'task-plan', bookId: reading.bookId, taskKind: reading.surface, ref: reading.ref },
    technical: [
      { key: 'run-records', label: '运行记录', value: reading.runRecordIds.join('、') },
      { key: 'state-at', label: '状态记录时间', value: reading.at },
    ],
  });
}

function analysisOutcomeItem(reading: AnalysisOutcomeAttentionReading): GlobalAttentionItemProjection {
  return { ...analysisOutcomeItemWithoutAttribution(reading), ...(reading.modelLabel === undefined ? {} : { modelLabel: reading.modelLabel }) };
}

function analysisOutcomeItemWithoutAttribution(reading: AnalysisOutcomeAttentionReading): GlobalAttentionItemProjection {
  const state = reading.classification === 'completed' ? 'analysis-completed'
    : reading.classification === 'cancelled' ? 'analysis-cancelled' : 'analysis-completed-with-gaps';
  return item('recent', state, {
    itemId: `analysis-outcome:${reading.outcomeId}`,
    blocked: false,
    at: reading.recordedAt,
    book: { bookId: reading.bookId, title: reading.bookTitle },
    object: { kind: 'analysis', mode: reading.mode, ...(reading.customTitle === undefined ? {} : { customTitle: reading.customTitle }) },
    facts: { revisionOrdinal: reading.revisionOrdinal, ...(reading.completion === undefined ? {} : { completion: reading.completion }) },
    nextStep: 'view-run',
    target: { kind: 'analysis', bookId: reading.bookId, taskIntentId: reading.taskIntentId },
    technical: [
      { key: 'task-outcome', label: '任务结果', value: `${reading.outcomeId} · ${reading.classification}` },
      { key: 'run-record', label: '运行记录', value: reading.runRecordId },
      ...(reading.revisionId === null ? [] : [{ key: 'result-set-revision', label: '结果集修订版', value: reading.revisionId }]),
      { key: 'completed-at', label: '完成时间', value: reading.recordedAt },
    ],
  });
}

const STOPPED_CATEGORY_STATES: ReadonlySet<ReviewRunCategoryState> = new Set(['failed', 'interrupted', 'refused']);

function categoryFact(category: ReviewRunAttentionReading['categories'][number]): GlobalAttentionFactsProjection['categories'][number] {
  return { label: category.label, state: category.state, stateLabel: category.stateLabel, detail: category.detail };
}

function reviewTechnical(reading: ReviewRunAttentionReading, at: string): GlobalAttentionItemProjection['technical'] {
  return [
    { key: 'review-run', label: '审阅记录', value: `${reading.reviewRunId} · 第 ${reading.ordinal} 次 · ${reading.state}` },
    ...(reading.authorizedAt === null ? [] : [{ key: 'authorized-at', label: '开始时间', value: reading.authorizedAt }]),
    { key: 'state-at', label: '状态记录时间', value: at },
  ];
}

/** A Review Run as the thing an item is about: its ordinal, and — for one on a selection (Issue #423, S77b) — that it is. */
function reviewObject(reading: ReviewRunAttentionReading): GlobalAttentionObjectProjection {
  return reading.scopeKind === 'selection' ? { kind: 'review', ordinal: reading.ordinal, onSelection: true } : { kind: 'review', ordinal: reading.ordinal };
}

/** The Book's latest Review Run's item, if its state asks for one; a Run that reached the manuscript is 最近完成's. */
function unreadableReview({ bookId, bookTitle, createdAt, issue }: HistoricalReviewReading): BookTaskItemProjection {
  const { reviewRunId, ordinal } = issue;
  const entry = item('exceptions', 'review-stopped', {
    itemId: `review:${reviewRunId}`, blocked: true, at: createdAt, book: { bookId, title: bookTitle },
    object: { kind: 'review', ordinal }, nextStep: 'view-review', target: { kind: 'review', bookId, reviewRunId }, technical: [],
  });
  return { item: { ...entry, historyIssue: issue }, result: issue.reportAvailable ? { kind: 'review-run', reviewRunId } : null };
}

function reviewRunItem(reading: ReviewRunAttentionReading, waitingFor: WaitingFor = 'admitting'): GlobalAttentionItemProjection | null {
  const result = reviewRunItemWithoutAttribution(reading, waitingFor);
  return result === null || reading.modelLabel === undefined ? result : { ...result, modelLabel: reading.modelLabel };
}

function reviewRunItemWithoutAttribution(reading: ReviewRunAttentionReading, waitingFor: WaitingFor): GlobalAttentionItemProjection | null {
  const controlled = reading.control === undefined ? null : analysisTaskItem(reading.control, waitingFor);
  if (controlled !== null) return { ...controlled, itemId: `review:${reading.reviewRunId}`, object: reviewObject(reading),
    facts: { ...controlled.facts, categories: reading.categories.map(categoryFact) },
    nextStep: controlled.state === 'analysis-running' || controlled.state === 'analysis-queued' ? 'view-review' : controlled.nextStep,
    target: { kind: 'review', bookId: reading.bookId, reviewRunId: reading.reviewRunId } };
  const book = { bookId: reading.bookId, title: reading.bookTitle };
  const object = reviewObject(reading);
  const target: GlobalAttentionTarget = { kind: 'review', bookId: reading.bookId, reviewRunId: reading.reviewRunId };
  const itemId = `review:${reading.reviewRunId}`;
  const started = reading.authorizedAt ?? reading.createdAt;
  // A Run waiting to start once online (Issue #760, S74c; ATTN-004): 运行中与已暂停's, in the words of what it waits for, exactly
  // as a waiting baseline Run reads; only a missing model connection asks the editor to act.
  if (reading.state === 'waiting') {
    return item('active', reading.waitingIdle === true ? 'analysis-waiting-idle' : WAITING_STATES[waitingFor], {
      itemId, blocked: reading.waitingIdle !== true && waitingFor === 'connection', at: started, book, object, nextStep: 'view-review', target, technical: reviewTechnical(reading, started),
    });
  }
  // 需要重新确认计划 (OFF-008): its plan moved while it waited, so it never started — the editor's plan decision, as a baseline's is.
  if (reading.state === 'plan-moved') {
    const at = reading.lastEventAt ?? started;
    return item('decisions', 'analysis-plan-moved', {
      itemId, blocked: true, at, book, object, nextStep: 'view-review', target, technical: reviewTechnical(reading, at),
    });
  }
  if (reading.state === 'running') {
    const current = reading.categories.find((category) => category.state === 'running') ??
      reading.categories.find((category) => category.pending) ?? null;
    return item('active', 'review-running', {
      itemId, blocked: false, at: started, book, object,
      facts: { categories: current === null ? [] : [categoryFact(current)], progress: progressFact(current?.progress ?? null) },
      nextStep: 'view-review', target, technical: reviewTechnical(reading, started),
    });
  }
  if (reading.state === 'partial' && reading.canContinue) {
    // Stopped mid-way by a service that stopped; 继续审阅 goes on where it stopped, with the first category
    // left. It is never said to be 已暂停: no pause exists yet, so nothing here claims one.
    const next = reading.categories.find((category) => category.pending) ?? null;
    return item('active', 'review-continuable', {
      itemId, blocked: false, at: started, book, object,
      facts: { categories: next === null ? [] : [categoryFact(next)] },
      nextStep: 'continue-review', target, technical: reviewTechnical(reading, started),
    });
  }
  if (reading.state === 'failed' || reading.state === 'scope-changed' || (reading.state === 'partial' && !reading.canContinue)) {
    // Every category is finished and at least one never reached the manuscript: it failed, was interrupted,
    // or could not start. Nothing can continue it; a new 审阅 is the way on. A Run a Series Retrieval Exclusion stopped
    // (Issue #64, S29b) reads so too, its stopped category naming why; one the editor then cancelled asks nothing.
    const at = reading.lastEventAt ?? started;
    return item('exceptions', reading.state === 'failed' ? 'review-failed' : 'review-stopped', {
      itemId, blocked: false, at, book, object,
      facts: { categories: reading.categories.filter((category) => !category.pending && (category.incomplete === true || STOPPED_CATEGORY_STATES.has(category.state))).map(categoryFact) },
      nextStep: 'view-review', target, technical: reviewTechnical(reading, at),
    });
  }
  return null;
}

/**
 * A ledger Task of another kind whose Run waits to start once online, or whose plan moved meanwhile (Issue #760, S74c): the same
 * items a baseline Run's wait makes, on the Task's own plan in the Task Drawer, beside the surface that owns it.
 */
function waitingTaskItem(reading: WaitingTaskAttentionReading, waitingFor: WaitingFor): GlobalAttentionItemProjection {
  // Control readings carry only the four ledger kinds; a Review Run's model question (#865) comes without one.
  const kind = reading.kind;
  const controlled = reading.control === undefined || kind === 'review-run' ? null : analysisTaskItem(reading.control, waitingFor);
  if (controlled !== null && kind !== 'review-run') return { ...controlled, itemId: `task:${reading.taskIntentId}`,
    object: { kind: 'task', taskKind: kind },
    target: { kind: 'task-plan', bookId: reading.bookId, taskKind: kind, ref: reading.taskIntentId } };
  const fields = {
    ...(reading.modelLabel === undefined ? {} : { modelLabel: reading.modelLabel }),
    itemId: `task:${reading.taskIntentId}`,
    at: reading.stateAt,
    book: { bookId: reading.bookId, title: reading.bookTitle },
    object: reading.kind === 'review-run' ? { kind: 'review' as const, ordinal: reading.reviewOrdinal! } : { kind: 'task' as const, taskKind: reading.kind },
    nextStep: 'view-run' as const,
    target: { kind: 'task-plan', bookId: reading.bookId, taskKind: reading.kind, ref: reading.ref ?? reading.taskIntentId } as const,
    technical: [
      { key: 'task-intent', label: '任务意图', value: reading.taskIntentId },
      { key: 'run-record', label: '运行记录', value: `${reading.runRecordId} · ${reading.state}` },
      { key: 'state-at', label: '状态记录时间', value: reading.stateAt },
    ],
  };
  // A Run this launch could not start never ran either: an exception the editor acts on, as a baseline Run blocked so is (CONC-006).
  return reading.state === 'clarification' ? item('decisions', 'analysis-clarification', { ...fields, facts: { clarificationOrigin: 'model' }, nextStep: 'answer-clarification', blocked: true })
    : reading.state === 'plan-moved' ? item('decisions', 'analysis-plan-moved', { ...fields, blocked: true })
    : reading.state === 'launch-blocked' ? item('exceptions', 'analysis-blocked', { ...fields, blocked: true })
      : item('active', WAITING_STATES[waitingFor], { ...fields, blocked: waitingFor === 'connection' });
}

function reviewCompletionItem(reading: ReviewRunAttentionReading): GlobalAttentionItemProjection {
  const at = reading.lastEventAt ?? reading.authorizedAt ?? reading.createdAt;
  return item('recent', 'review-completed', {
    ...(reading.modelLabel === undefined ? {} : { modelLabel: reading.modelLabel }),
    itemId: `review:${reading.reviewRunId}`,
    blocked: false,
    at,
    book: { bookId: reading.bookId, title: reading.bookTitle },
    object: reviewObject(reading),
    facts: { categories: reading.categories.map(categoryFact) },
    nextStep: 'view-review',
    target: { kind: 'review', bookId: reading.bookId, reviewRunId: reading.reviewRunId },
    technical: reviewTechnical(reading, at),
  });
}

const MAINTENANCE_NEXT_STEPS: Readonly<Record<MaintenanceNextStep, GlobalAttentionNextStep>> = {
  'link-proposal': 'maintenance-link-proposal',
  'link-publication': 'maintenance-link-publication',
  'write-errata': 'maintenance-write-errata',
  conclude: 'maintenance-conclude',
};

/**
 * 维护事项待处理 (MAINT-012): a named decision of the editor's, returning to the case on its 发稿版本. It stops no other
 * work, so it never blocks; 撤回, 归档 and a complete case never come here. A 替代 or 再版 waits for its separately
 * designated version until one is linked (MAINT-007), whatever interim 仍未解决 it recorded, so it reads as waiting.
 */
function maintenanceItem(reading: MaintenanceAttentionReading): GlobalAttentionItemProjection {
  const waiting = reading.status === 'waiting' ||
    ((reading.classification === 'supersession' || reading.classification === 'reissue') && reading.nextStep === 'link-publication');
  return item('decisions', waiting ? 'maintenance-waiting' : 'maintenance-pending', {
    itemId: `maintenance:${reading.caseId}`,
    blocked: false,
    at: reading.at,
    book: { bookId: reading.bookId, title: reading.bookTitle },
    object: { kind: 'maintenance', classification: reading.classification, ordinal: reading.ordinal, publicationOrdinal: reading.publicationOrdinal },
    nextStep: MAINTENANCE_NEXT_STEPS[reading.nextStep],
    target: { kind: 'maintenance', bookId: reading.bookId, publicationVersionId: reading.publicationVersionId, caseId: reading.caseId },
    technical: [
      { key: 'maintenance-case', label: '维护事项', value: reading.caseId },
      { key: 'publication-version', label: '发稿版本', value: reading.publicationVersionId },
      { key: 'state-at', label: '状态开始时间', value: reading.at },
    ],
  });
}

/**
 * A 资料库 item waiting for the editor (ATTN-009, KB-007): no attribution yet, no Learning Eligibility decided under the one it
 * has, or eligibility left for later. It stops no other work, so it never blocks; the Book is the one it belongs to, when it
 * belongs to one.
 */
function libraryMaterialItem(reading: LibraryMaterialAttentionReading): GlobalAttentionItemProjection {
  return item('decisions', reading.state, {
    itemId: `library-material:${reading.materialId}`,
    blocked: false,
    at: reading.at,
    book: reading.book === null ? { bookId: null, title: null } : { bookId: reading.book.bookId, title: reading.book.title },
    object: { kind: 'library-material', title: reading.title, materialKind: reading.kind, scope: reading.scope },
    nextStep: reading.state === 'library-attribution-pending' ? 'set-library-attribution' : 'set-learning-eligibility',
    target: { kind: 'library-material', materialId: reading.materialId },
    technical: [
      { key: 'library-material', label: '资料', value: reading.materialId },
      { key: 'library-object', label: '文件摘要', value: reading.objectSha256 },
      { key: 'state-at', label: '状态开始时间', value: reading.at },
    ],
  });
}

/**
 * A Book's Learning Material in 等待你的决定 (Issue #61, S26b; LEARN-002, ATTN-009): one item for the Book, while any waits
 * for a decision, else while any was left for later. It stops no other work, so it never blocks.
 */
function learningMaterialsItem(reading: LearningMaterialsAttentionReading): GlobalAttentionItemProjection {
  return item('decisions', reading.pending > 0 ? 'learning-materials-pending' : 'learning-materials-deferred', {
    itemId: `learning-materials:${reading.bookId}`,
    blocked: false,
    at: reading.at,
    book: { bookId: reading.bookId, title: reading.bookTitle },
    object: { kind: 'learning-materials', pending: reading.pending, deferred: reading.deferred },
    nextStep: 'decide-learning-materials',
    target: { kind: 'learning-materials', bookId: reading.bookId },
    technical: [
      { key: 'learning-materials-book', label: '图书', value: reading.bookId },
      { key: 'learning-materials-counts', label: '学习材料', value: `待定 ${reading.pending} · 稍后决定 ${reading.deferred}` },
      { key: 'state-at', label: '状态开始时间', value: reading.at },
    ],
  });
}

/**
 * 索引完成 (ATTN-009, KB-009): a 资料库 item's Material Index built on this machine, in 最近完成 — however the build went, since a
 * build that could not read every layer is finished too, and its card says which layers it has. It asks nothing of the editor.
 */
function materialIndexItem(reading: MaterialIndexAttentionReading): GlobalAttentionItemProjection {
  return item('recent', 'indexing-completed', {
    itemId: `library-index:${reading.materialId}`,
    blocked: false,
    at: reading.recordedAt,
    book: reading.book === null ? { bookId: null, title: null } : { bookId: reading.book.bookId, title: reading.book.title },
    object: { kind: 'library-index', title: reading.title, materialKind: reading.kind, scope: reading.scope, outcome: reading.outcome },
    nextStep: 'view-material-index',
    target: { kind: 'library-material', materialId: reading.materialId },
    technical: [
      { key: 'library-material', label: '资料', value: reading.materialId },
      { key: 'material-index', label: '资料索引', value: reading.indexSha256 },
      { key: 'completed-at', label: '完成时间', value: reading.recordedAt },
    ],
  });
}

// ---- ordering ------------------------------------------------------------------------------------------

/** Code-point order, the same on every host; a missing title sorts first. */
function compareText(left: string | null, right: string | null): number {
  const a = left ?? '';
  const b = right ?? '';
  return a < b ? -1 : a > b ? 1 : 0;
}

function tieBreak(left: GlobalAttentionItemProjection, right: GlobalAttentionItemProjection): number {
  return compareText(left.book.title, right.book.title) || compareText(left.itemId, right.itemId);
}

/**
 * One group in its order (interaction-spec › Ordering and naming): blocked work first, then the oldest
 * first; 运行中与已暂停 keeps each Book's items together; 最近完成 lists the newest first. Ties fall to the
 * Book's title, then to the record's identity, so two reads of the same records order them the same way.
 */
export function orderGlobalAttentionItems(
  group: GlobalAttentionGroupKey,
  items: ReadonlyArray<GlobalAttentionItemProjection>,
): GlobalAttentionItemProjection[] {
  const sorted = [...items];
  if (group === 'recent') {
    sorted.sort((left, right) => compareText(right.at, left.at) || tieBreak(left, right));
    return sorted;
  }
  const blockedFirst = (left: GlobalAttentionItemProjection, right: GlobalAttentionItemProjection): number =>
    Number(right.blocked) - Number(left.blocked) || compareText(left.at, right.at) || tieBreak(left, right);
  if (group === 'active') {
    sorted.sort((left, right) =>
      compareText(left.book.title, right.book.title) || compareText(left.book.bookId, right.book.bookId) || blockedFirst(left, right));
    return sorted;
  }
  sorted.sort(blockedFirst);
  return sorted;
}

/**
 * The one item class of an unresolved Apply outcome (Issue #902, V2-UX-EREC-005): each Effect identity whose latest
 * recovery row is `unresolved` and that no verified receipt answers. A re-check that proves the outcome appends a
 * settled row, and a verified receipt removes the item; a read, nothing is written.
 */
export function readApplyOutcomeAttention(db: DatabaseSync, limit: number): ReadonlyArray<GlobalAttentionItemProjection> {
  const rows = db.prepare(`SELECT o.*, m.book_id, b.title FROM manuscript_outcome_recovery o
    JOIN manuscripts m ON m.manuscript_id = o.manuscript_id JOIN books b ON b.book_id = m.book_id
    WHERE o.state = 'unresolved' AND o.ordinal = (SELECT MAX(x.ordinal) FROM manuscript_outcome_recovery x WHERE x.client_effect_id = o.client_effect_id)
    AND NOT EXISTS(SELECT 1 FROM manuscript_effect_intents i JOIN manuscript_effect_receipts r ON r.effect_id = i.effect_id WHERE i.idempotency_key = o.client_effect_id)
    ORDER BY o.recorded_at DESC LIMIT ?`).all(limit) as SqlRow[];
  return rows.map((row) => item('exceptions', 'apply-outcome-unresolved', {
    itemId: `apply:${String(row.client_effect_id)}`, blocked: true, at: String(row.recorded_at),
    book: { bookId: String(row.book_id), title: String(row.title) }, object: { kind: 'apply-receipt' }, nextStep: 'view-apply-receipt',
    target: { kind: 'apply-receipt', bookId: String(row.book_id), manuscriptId: String(row.manuscript_id), branchId: String(row.branch_id), clientEffectId: String(row.client_effect_id) },
    technical: [{ key: 'application', label: '应用标识', value: String(row.client_effect_id) }],
  }));
}

/**
 * The four groups from the owners' readings (V2-UX-ATTN-001 to 007). Each group is ordered, then bounded —
 * 最近完成 to the completions of the last `GLOBAL_ATTENTION_RECENT_DAYS` days and at most
 * `GLOBAL_ATTENTION_RECENT_LIMIT`, every other group to `GLOBAL_ATTENTION_GROUP_LIMIT` — while each group's
 * `total` and the count keep every item, listed or not. The count is the first two groups' and nothing else.
 */
export function composeGlobalAttention(readings: GlobalAttentionReadings, now: Date): GlobalAttentionProjection {
  const since = recentWindowStart(now);
  const all: GlobalAttentionItemProjection[] = [
    ...(readings.bookTasks ?? []).filter((item) => item.group !== 'recent' || item.at >= since),
    ...(readings.applyOutcomes ?? []),
    ...(readings.globalDialogues ?? []).flatMap((dialogue) => {
      const latest = dialogue.attempts.at(-1);
      if (latest === undefined || latest.state !== 'answering' && (latest.settledAt ?? dialogue.askedAt) < since) return [];
      return [item(latest.state === 'answering' ? 'active' : 'recent', DIALOGUE_STATES[latest.state], {
        itemId: `global-dialogue:${dialogue.dialogueId}`, blocked: false, at: latest.settledAt ?? dialogue.askedAt,
        book: { bookId: null, title: null }, object: { kind: 'dialogue', question: dialogue.question }, nextStep: 'open-dialogue',
        target: { kind: 'global-agent-dialogue', dialogueId: dialogue.dialogueId }, technical: [],
      })];
    }),
    ...readings.imports.map(importItem),
    ...readings.recoveries.map(recoveryItem),
    ...readings.conflicts.map(conflictItem),
    ...readings.analysisTasks.flatMap((reading) => analysisTaskItem(reading, readings.waitingFor) ?? []),
    ...readings.analysisOutcomes.filter((reading) => reading.recordedAt >= since && reading.classification !== 'cancelled').map(analysisOutcomeItem),
    ...(readings.waitingTasks ?? []).map((reading) => waitingTaskItem(reading, readings.waitingFor)),
    ...(readings.reviewIssues ?? []).map(reading => unreadableReview(reading).item),
    ...readings.reviewRuns.flatMap((reading) => reviewRunItem(reading, readings.waitingFor) ?? []),
    ...readings.reviewCompletions
      .filter((reading) => reading.state === 'settled' && (reading.lastEventAt ?? '') >= since)
      .map(reviewCompletionItem),
    ...readings.maintenance.map(maintenanceItem),
    ...readings.libraryMaterials.map(libraryMaterialItem),
    ...readings.learningMaterials.map(learningMaterialsItem),
    ...(readings.materialIndexes ?? []).filter((reading) => reading.recordedAt >= since).map(materialIndexItem),
    ...(readings.unconfirmed ?? []).map(unconfirmedItem),
    ...(readings.drafts ?? []).map(draftItem),
  ];
  // One record is one item: a Review Run read both as a Book's latest and as a completion is listed once.
  const unique = Array.from(new Map(all.map((entry) => [`${entry.group}\n${entry.itemId}`, entry] as const)).values());
  const groups = GLOBAL_ATTENTION_GROUP_KEYS.map((key) => {
    const ordered = orderGlobalAttentionItems(key, unique.filter((entry) => entry.group === key));
    const limit = key === 'recent' ? GLOBAL_ATTENTION_RECENT_LIMIT : GLOBAL_ATTENTION_GROUP_LIMIT;
    return { key, items: ordered.slice(0, limit), total: ordered.length };
  });
  return {
    groups,
    actionableCount: groups.filter((group) => GLOBAL_ATTENTION_COUNTED_GROUPS.includes(group.key)).reduce((sum, group) => sum + group.total, 0),
    // A Run holds a place of the governor's, or waits for one (Issue #49, S14), or a Review Run is being driven — between
    // two categories it holds none — or a Run waits to start once online, which a reader follows until it starts (Issue #502).
    running: readings.busy || (readings.bookTasks ?? []).some((item) => item.state === 'dialogue-answering') || (readings.globalDialogues ?? []).some((dialogue) => dialogue.attempts.at(-1)?.state === 'answering') || readings.reviewRuns.some((reading) => reading.state === 'running' || reading.state === 'waiting') ||
      readings.analysisTasks.some((reading) => reading.run !== null && followedRun(reading.run)) ||
      (readings.waitingTasks ?? []).some((reading) => reading.state === 'awaiting-connectivity'),
    processing: processingOf(readings.globalDialogues ?? [], unique),
  };
}

// ---- ① 任务面: one Book's Tasks (Issue #423, plan slice S77a; V2-UX-TASK-044) -----------------------------------

/**
 * What the 任务 panel reads of one Book (TASK-044): the owners' readings 待我处理 takes, of this Book alone, with what the
 * panel adds — a baseline Task prepared and not started, a Review Run prepared and not started, and the Tasks the editor
 * cancelled — and 最近完成 without an age limit.
 */
export interface BookTaskReadings {
  readonly reviewIssues?: readonly HistoricalReviewReading[];
  readonly otherOutcomes?: ReadonlyArray<{ kind: 'initial-evaluation' | 'readers-report' | 'evaluation-rewrite' | 'writing'; outcome: AnalysisOutcomeAttentionReading }>;
  readonly bookId: string;
  readonly recentLimit?: number;
  readonly analysisTasks: ReadonlyArray<AnalysisTaskAttentionReading>;
  readonly analysisOutcomes: ReadonlyArray<AnalysisOutcomeAttentionReading>;
  /** The Book's other ledger kinds' Runs waiting to start once online, or blocked because their plan moved (Issue #760). */
  readonly waitingTasks?: ReadonlyArray<WaitingTaskAttentionReading>;
  readonly reviewRuns: ReadonlyArray<ReviewRunAttentionReading>;
  readonly reviewCompletions: ReadonlyArray<ReviewRunAttentionReading>;
  readonly waitingFor: WaitingFor;
  /** The Book's dialogue Tasks (Issue #52, S17a), each read as its latest answer stands. */
  readonly dialogues?: ReadonlyArray<DialogueTaskReading>;
  /** The Book's Task Intent Drafts not yet promoted (Issue #423, slice 7a). */
  readonly drafts?: ReadonlyArray<TaskIntentDraftAttentionReading>;
}

/**
 * One Task Intent Draft not yet promoted (Issue #423, slice 7a; TASK-004 to 006): the editor's own sentence, where it began, how
 * many ranges it pins, its latest version and since when. It is no Task: nothing is prepared, sent or started for it.
 */
export interface TaskIntentDraftAttentionReading {
  readonly bookId: string;
  readonly bookTitle: string;
  readonly draftId: string;
  readonly goal: string;
  readonly origin: TaskIntentDraftOrigin;
  readonly ranges: number;
  readonly ordinal: number;
  readonly at: string;
}

/** A draft's card: 等待你的决定 — the Book's 等你处理 — until 准备计划 makes it a Task; 继续编辑草稿 opens it on its Book. */
function draftItem(reading: TaskIntentDraftAttentionReading): GlobalAttentionItemProjection {
  return item('decisions', 'draft-unfinished', {
    itemId: `draft:${reading.draftId}`,
    blocked: false,
    at: reading.at,
    book: { bookId: reading.bookId, title: reading.bookTitle },
    object: { kind: 'draft', goal: reading.goal, origin: reading.origin, ranges: reading.ranges },
    nextStep: 'continue-draft',
    target: { kind: 'task-intent-draft', bookId: reading.bookId, draftId: reading.draftId },
    technical: [
      { key: 'task-intent-draft', label: '任务意图草稿', value: reading.draftId },
      { key: 'draft-version', label: '草稿版本', value: String(reading.ordinal) },
      { key: 'state-at', label: '保存时间', value: reading.at },
    ],
  });
}

/**
 * One dialogue Task as the 任务 panel reads it (Issue #52, S17a; TASK-044): its question from the Harness Session Ledger,
 * and its latest answer's state — answering, completed, or an Incomplete Dialogue Answer — and since when.
 */
export interface DialogueTaskReading {
  readonly cancelled?: boolean;
  readonly bookId: string;
  readonly bookTitle: string;
  readonly dialogueId: string;
  readonly question: string | null;
  readonly state: 'answering' | 'completed' | 'stopped' | 'interrupted' | 'failed';
  /** Whether the latest answer holds any complete fragment, which `回答` opens. */
  readonly answered: boolean;
  readonly attempts: number;
  readonly at: string;
}

const DIALOGUE_STATES: Readonly<Record<DialogueTaskReading['state'], GlobalAttentionStateKey>> = {
  answering: 'dialogue-answering',
  completed: 'dialogue-answered',
  stopped: 'dialogue-stopped',
  interrupted: 'dialogue-interrupted',
  failed: 'dialogue-failed',
};

/** A dialogue Task's card (TASK-044): in 进行中 while it answers, in 最近完成 once settled; it stops no other work. */
function dialogueTaskItem(reading: DialogueTaskReading): GlobalAttentionItemProjection {
  return item(reading.state === 'answering' || reading.state === 'stopped' && !reading.cancelled ? 'active' : 'recent', DIALOGUE_STATES[reading.state], {
    facts: reading.cancelled ? { dialogueCancelled: true } : {},
    itemId: `dialogue:${reading.dialogueId}`,
    blocked: false,
    at: reading.at,
    book: { bookId: reading.bookId, title: reading.bookTitle },
    object: { kind: 'dialogue', question: reading.question },
    nextStep: 'open-dialogue',
    target: { kind: 'dialogue', bookId: reading.bookId, dialogueId: reading.dialogueId },
    technical: [
      { key: 'dialogue', label: '对话', value: reading.dialogueId },
      { key: 'dialogue-attempts', label: '回答次数', value: String(reading.attempts) },
      { key: 'state-at', label: '状态开始时间', value: reading.at },
    ],
  });
}

/** 等你处理 holds 待我处理's two counted groups for the Book's Tasks; 进行中 its 运行中与已暂停; 最近完成 its own. */
const BOOK_TASK_GROUP_OF: Readonly<Record<GlobalAttentionGroupKey, BookTaskGroupKey>> = {
  exceptions: 'waiting',
  decisions: 'waiting',
  active: 'running',
  recent: 'recent',
};

/** A baseline Task whose plan is prepared and not started: the drawer's 查看计划并开始 is the way on (TASK-044). */
function preparedAnalysisItem(reading: AnalysisTaskAttentionReading): GlobalAttentionItemProjection {
  return item('decisions', 'analysis-prepared', {
    itemId: `analysis:${reading.taskIntentId}`,
    blocked: false,
    at: reading.createdAt,
    book: { bookId: reading.bookId, title: reading.bookTitle },
    object: { kind: 'analysis', mode: reading.mode, ...(reading.customTitle === undefined ? {} : { customTitle: reading.customTitle }) },
    nextStep: 'view-plan',
    target: { kind: 'analysis-plan', bookId: reading.bookId, taskIntentId: reading.taskIntentId },
    technical: [
      { key: 'task-intent', label: '任务意图', value: reading.taskIntentId },
      { key: 'prepared-at', label: '准备时间', value: reading.createdAt },
    ],
  });
}

/** A Review Run prepared and not started: its plan in the drawer, whose bar starts it. */
function preparedReviewItem(reading: ReviewRunAttentionReading): GlobalAttentionItemProjection {
  return item('decisions', 'review-prepared', {
    ...(reading.modelLabel === undefined ? {} : { modelLabel: reading.modelLabel }),
    itemId: `review:${reading.reviewRunId}`,
    blocked: false,
    at: reading.createdAt,
    book: { bookId: reading.bookId, title: reading.bookTitle },
    object: reviewObject(reading),
    facts: { categories: reading.categories.map(categoryFact) },
    nextStep: 'view-plan',
    target: { kind: 'review-plan', bookId: reading.bookId, reviewRunId: reading.reviewRunId },
    technical: reviewTechnical(reading, reading.createdAt),
  });
}

/**
 * Whether a reader follows a Run until it ends: one the execution owner holds — in flight, stopping, or stopped with its
 * cancellation waiting for a place — one waiting on the governor for a place (Issue #49, S14), one waiting to start
 * once online, and one answered and waiting its turn to go on (Issue #423 review). A Run left executing that nothing
 * holds is an exception's to name, and nothing moves it.
 */
function followedRun(run: NonNullable<AnalysisTaskAttentionReading['run']>): boolean {
  return run.progress !== null || run.state === 'authorized' || run.state === 'awaiting-connectivity' || run.state === 'awaiting-clarification';
}

/**
 * A Task the editor cancelled while it waited to start (Issue #423 review): its Run never ran, so no Task Outcome names it,
 * and it stands in 最近完成 as 已取消 with nothing formed, as a cancelled Run's outcome does.
 */
function cancelledBeforeStartItem(reading: AnalysisTaskAttentionReading, run: NonNullable<AnalysisTaskAttentionReading['run']>): GlobalAttentionItemProjection {
  return item('recent', 'analysis-cancelled', {
    ...(reading.modelLabel === undefined ? {} : { modelLabel: reading.modelLabel }),
    itemId: `analysis:${reading.taskIntentId}`,
    blocked: false,
    at: run.stateAt,
    book: { bookId: reading.bookId, title: reading.bookTitle },
    object: { kind: 'analysis', mode: reading.mode, ...(reading.customTitle === undefined ? {} : { customTitle: reading.customTitle }) },
    facts: { revisionOrdinal: null },
    nextStep: 'view-run',
    target: { kind: 'analysis', bookId: reading.bookId, taskIntentId: reading.taskIntentId },
    technical: [
      { key: 'task-intent', label: '任务意图', value: reading.taskIntentId },
      { key: 'run-record', label: '运行记录', value: `${run.runRecordId} · ${run.state}` },
      { key: 'state-at', label: '状态记录时间', value: run.stateAt },
    ],
  });
}

/**
 * The Book's 任务 panel from its readings (TASK-044): each Task is 待我处理's item for it, or the panel's own for the three
 * states 待我处理 does not list, placed in the group its item's group maps to. 等你处理 orders blocked work first and then
 * the oldest; 进行中 as 运行中与已暂停 does; 最近完成 the newest first, `BOOK_TASK_RECENT_LIMIT` of them. A finished Task
 * names the result `查看结果` opens: the revision an analysis formed — a cancelled one's partial revision too — or the
 * Review Run itself.
 */
export function composeBookTasks(readings: BookTaskReadings): BookTasksProjection {
  const own = <T extends { readonly bookId: string }>(list: ReadonlyArray<T>): T[] => list.filter((reading) => reading.bookId === readings.bookId);
  const entries: BookTaskItemProjection[] = [];
  const outcomeRuns = new Set(own(readings.analysisOutcomes).map((reading) => reading.runRecordId));
  for (const reading of own(readings.analysisTasks)) {
    const built = reading.run === null && reading.planRevision === null ? preparedAnalysisItem(reading) : analysisTaskItem(reading, readings.waitingFor);
    if (built !== null) entries.push({ item: built, result: null });
    else if (reading.run !== null && reading.run.state === 'cancelled' && !outcomeRuns.has(reading.run.runRecordId)) {
      entries.push({ item: cancelledBeforeStartItem(reading, reading.run), result: null });
    }
  }
  for (const reading of own(readings.analysisOutcomes)) {
    entries.push({
      item: analysisOutcomeItem(reading),
      result: reading.revisionId === null ? null : { kind: 'analysis-revision', revisionId: reading.revisionId },
    });
  }
  for (const { kind, outcome } of readings.otherOutcomes ?? []) {
    const built = analysisOutcomeItem(outcome);
    entries.push({ item: { ...built, itemId: `task-outcome:${outcome.runRecordId}`, object: { kind: 'task', taskKind: kind },
      target: { kind: 'task-plan', bookId: outcome.bookId, taskKind: kind, ref: outcome.taskIntentId } }, result: null });
  }
  // A selection Run's card carries the paragraphs it was started on, for 跳到所选文字 (Issue #423, S77 deferred item d).
  const onSelection = (reading: ReviewRunAttentionReading): Pick<BookTaskItemProjection, 'selection'> =>
    reading.selection === undefined ? {} : { selection: { manuscriptId: reading.selection.manuscriptId, fromBlockId: reading.selection.fromBlockId, toBlockId: reading.selection.toBlockId } };
  for (const reading of own(readings.waitingTasks ?? [])) entries.push({ item: waitingTaskItem(reading, readings.waitingFor), result: null });
  entries.push(...own(readings.reviewIssues ?? []).map(unreadableReview));
  for (const reading of own(readings.reviewRuns)) {
    const built = reading.state === 'prepared' && reading.authorizedAt === null ? preparedReviewItem(reading) : reviewRunItem(reading, readings.waitingFor);
    if (built !== null) entries.push({ item: built, result: null, ...onSelection(reading) });
  }
  for (const reading of own(readings.reviewCompletions).filter((reading) => reading.state === 'settled')) {
    entries.push({ item: reviewCompletionItem(reading), result: { kind: 'review-run', reviewRunId: reading.reviewRunId }, ...onSelection(reading) });
  }
  // A dialogue Task's 回答 opens its latest answer once that answer settled with something to read (TASK-044).
  for (const reading of own(readings.dialogues ?? [])) {
    entries.push({
      item: dialogueTaskItem(reading),
      result: reading.state !== 'answering' && reading.answered ? { kind: 'dialogue', dialogueId: reading.dialogueId } : null,
    });
  }
  // Its unfinished Task Intent Drafts wait in 等你处理 as their own card (Issue #423, slice 7a).
  for (const reading of own(readings.drafts ?? [])) entries.push({ item: draftItem(reading), result: null });
  // One record is one entry: a Review Run read both as the Book's latest and as a completion is listed once.
  const unique = Array.from(new Map(entries.map((entry) => [`${entry.item.group}\n${entry.item.itemId}`, entry] as const)).values());
  const groups = BOOK_TASK_GROUP_KEYS.map((key) => {
    const members = unique.filter((entry) => BOOK_TASK_GROUP_OF[entry.item.group] === key);
    // 等你处理 is ordered as 待我处理's counted groups are, 进行中 as its 运行中与已暂停, 最近完成 as its own.
    const order: GlobalAttentionGroupKey = key === 'waiting' ? 'decisions' : key === 'running' ? 'active' : 'recent';
    const byItem = new Map(members.map((entry) => [entry.item, entry] as const));
    const ordered = orderGlobalAttentionItems(order, members.map((entry) => entry.item)).map((entry) => byItem.get(entry)!);
    const limit = key === 'recent' ? readings.recentLimit ?? BOOK_TASK_RECENT_LIMIT : GLOBAL_ATTENTION_READ_LIMIT;
    return { key, items: ordered.slice(0, limit), total: ordered.length };
  });
  return {
    bookId: readings.bookId,
    groups,
    running: own(readings.analysisTasks).some((reading) => reading.run !== null && followedRun(reading.run)) ||
      own(readings.reviewRuns).some((reading) => reading.state === 'running' || reading.state === 'waiting') ||
      own(readings.waitingTasks ?? []).some((reading) => reading.state === 'awaiting-connectivity') ||
      own(readings.dialogues ?? []).some((reading) => reading.state === 'answering'),
  };
}

/** The 任务 panel as the service answers it: what a waiting Run of the Book waits for is checked only while one waits. */
export async function readBookTasks(
  store: {
    waitingTaskRuns(bookId: string | null): ReadonlyArray<unknown>;
    inspectBookTasks(bookId: string, progress: ProgressReader, waitingFor: WaitingFor, dialogueLive?: (attemptId: string) => LiveAnswer | null): BookTasksProjection;
  },
  bookId: string,
  progress: ProgressReader,
  read: () => Promise<WaitingFor>,
  dialogueLive: (attemptId: string) => LiveAnswer | null = () => null,
): Promise<BookTasksProjection> {
  return store.inspectBookTasks(bookId, progress, await attentionWaitingFor(store.waitingTaskRuns(bookId).length > 0, read), dialogueLive);
}

// ---- the import and recovery relations, read as they stand -----------------------------------------------

function invalid(): GlobalAttentionError {
  return new GlobalAttentionError('GLOBAL_ATTENTION_RECORD_INVALID', '待我处理读取的记录无效。');
}

function text(value: SQLOutputValue | undefined): string {
  if (typeof value !== 'string') throw invalid();
  return value;
}

function nullableText(value: SQLOutputValue | undefined): string | null {
  return value === null || value === undefined ? null : text(value);
}

function integer(value: SQLOutputValue | undefined): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw invalid();
  return value;
}

function relationshipOf(value: string | null): ImportAttentionReading['relationship'] {
  if (value === 'first-manuscript' || value === 'new-book-first-manuscript') return 'first-manuscript';
  if (value === 'source-only') return 'source-only';
  if (value === 'reimport') return 'reimport';
  return null;
}

function importBookOf(row: SqlRow): ImportAttentionReading['book'] {
  const existing = nullableText(row.reviewed_existing_book_id);
  if (nullableText(row.reviewed_target_kind) === 'existing-book' && existing !== null) {
    return { bookId: existing, title: nullableText(row.existing_title) };
  }
  return { bookId: null, title: nullableText(row.reviewed_title) };
}

/**
 * The imports 待我处理 names: an attempt already recorded `uncertain`, and a persisted abandonment whose
 * cleanup is not finished. A `prepared` attempt is one in flight, or one the next startup reconciles; its
 * reconciliation writes, so it is never attempted here. An ordinary unfinished draft is left out: startup
 * already routes to it.
 */
export function readImportAttention(db: DatabaseSync, limit: number): ImportAttentionReading[] {
  const uncertain = (db.prepare(
    `SELECT a.attempt_id, a.draft_id, a.uncertain_at, d.display_name, d.reviewed_title, d.reviewed_target_kind,
            d.reviewed_existing_book_id, d.reviewed_relationship, b.title existing_title
     FROM import_commit_attempts a
     JOIN import_drafts d ON d.draft_id = a.draft_id
     LEFT JOIN books b ON b.book_id = d.reviewed_existing_book_id
     WHERE a.state = 'uncertain'
     ORDER BY a.uncertain_at, a.attempt_id LIMIT ?`,
  ).all(limit) as SqlRow[]).map((row): ImportAttentionReading => ({
    kind: 'outcome-uncertain',
    draftId: text(row.draft_id),
    commitAttemptId: text(row.attempt_id),
    at: text(row.uncertain_at),
    sourceDisplayName: text(row.display_name),
    relationship: relationshipOf(nullableText(row.reviewed_relationship)),
    book: importBookOf(row),
  }));
  const cleanup = (db.prepare(
    `SELECT c.draft_id, c.requested_at, d.display_name, d.reviewed_title, d.reviewed_target_kind,
            d.reviewed_existing_book_id, d.reviewed_relationship, b.title existing_title
     FROM import_abandonment_cleanup_intents c
     JOIN import_drafts d ON d.draft_id = c.draft_id
     LEFT JOIN books b ON b.book_id = d.reviewed_existing_book_id
     ORDER BY c.requested_at, c.draft_id LIMIT ?`,
  ).all(limit) as SqlRow[]).map((row): ImportAttentionReading => ({
    kind: 'cleanup-pending',
    draftId: text(row.draft_id),
    commitAttemptId: null,
    at: text(row.requested_at),
    sourceDisplayName: text(row.display_name),
    relationship: relationshipOf(nullableText(row.reviewed_relationship)),
    book: importBookOf(row),
  }));
  return [...uncertain, ...cleanup];
}

/** Every Recovery Attention State still unresolved, pending or deferred, with its Book and branch. */
export function readRecoveryAttention(db: DatabaseSync, limit: number): RecoveryAttentionReading[] {
  return (db.prepare(
    `SELECT ra.attention_id, ra.attention_version, ra.status, ra.created_at, ra.book_id, b.title book_title,
            ra.manuscript_id, ra.branch_id, mb.name branch_name
     FROM recovery_attention ra
     JOIN books b ON b.book_id = ra.book_id
     JOIN manuscript_branches mb ON mb.branch_id = ra.branch_id
     WHERE ra.status IN ('pending', 'deferred')
     ORDER BY ra.created_at, ra.attention_id LIMIT ?`,
  ).all(limit) as SqlRow[]).map((row) => {
    const status = text(row.status);
    if (status !== 'pending' && status !== 'deferred') throw invalid();
    return {
      attentionId: text(row.attention_id),
      attentionVersion: integer(row.attention_version),
      status,
      createdAt: text(row.created_at),
      bookId: text(row.book_id),
      bookTitle: text(row.book_title),
      manuscriptId: text(row.manuscript_id),
      branchId: text(row.branch_id),
      branchName: text(row.branch_name),
    };
  });
}
