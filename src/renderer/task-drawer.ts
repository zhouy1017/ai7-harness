import { serviceWords, stateWords } from './service-wording.js';
import { LEDGER_TASK_LAUNCH_KINDS } from '../shared/runtime-execution-config.js';
import { createLaunchBarPresentation, launchBudgetControl, mountLaunchBar, type LaunchBar, type TaskLaunchOperation, type TaskLaunchRequest } from './components/launch-bar.js';
import { retainPollInteraction, pollControlEngaged, onPollControlEnd } from './poll-interaction.js';
import { reviewPlanReferenceField } from './task-material-selection.js';
import { evaluationPlanReferenceField } from './evaluation.js';
import { createButton } from './components/controls.js';
import { createTaskStatusCard, type TaskStatusCard } from './components/task-status-card.js';
import { technicalWords, identityWords, technicalLayerVisible } from './technical-layer.js';
import { taskPlanWording } from './task-drawer-labels.js';
import { runningWork } from './running-work.js';
import { taskCallPanel } from './task-call-details.js';
import { modelEffortWords } from './model-effort-labels.js';
import type {
  EvidenceAssuranceLevel,
  BaselineAnalysisGoal,
  BaselineAnalysisUpdateRequest,
  BookTaskItemProjection,
  ClarificationOptionId,
  CustomAnalysisPreparationPurpose,
  DefaultExecutionRuleReference,
  DialogueProjection,
  GlobalAttentionTarget,
  RendererApi,
  RunBudgetCeilingState,
  ServiceWireJobProjection as ServiceJobProjection,
  TaskPlanClarificationProjection,
  TaskPlanKind,
  TaskPlanProjection,
  TaskPlanRunControlProjection,
  ResumableStopReason,
} from '../shared/protocol.js';
import type { PreferencesRendererApi } from '../shared/preferences.js';
import { appendTaskPlanPage, retainTaskPlanPages } from './analysis-paging.js';
import { TASK_PAGE_FAILED, TASK_PAGE_NAMES, taskPageMore, taskPageShown, taskResendSummary } from './analysis-paging-labels.js';
import { isStartWhenOnlineTaskKind } from '../shared/protocol.js';
import { localInstantLabel, RUN_LIVENESS_STAGE_LABELS } from './plan-preview-labels.js';
import { mountTaskComposer, mountTaskPanel, type ComposerRange, type TaskComposerSeed } from './task-panel.js';
import { mountDialogue } from './dialogue.js';
import { DIALOGUE_TITLE } from './dialogue-labels.js';
import { mountRelaunch } from './task-relaunch.js';
import { TASK_COMPOSER_TITLES, TASK_PANEL_TITLE } from './task-panel-labels.js';
import {
  parseBudgetCeiling,
  TASK_PLAN_BUDGET_APPLY,
  TASK_PLAN_BUDGET_CANCEL,
  TASK_PLAN_BUDGET_HINT,
  TASK_PLAN_BUDGET_INPUT,
  TASK_PLAN_BUDGET_INVALID,
  TASK_PLAN_BUDGET_NOTE,
  TASK_PLAN_BUDGET_REMOVE,
  TASK_PLAN_BUDGET_SET,
  taskPlanBudgetEdited,
  TASK_BAR_CANCEL_CONFIRM,
  TASK_BAR_CANCEL_FAILED,
  TASK_BAR_CANCEL_IMPACT_HEADING,
  taskBarUnconfirmedHeading,
  taskBarUnconfirmedUnit,
  TASK_BAR_VIEW_UNCONFIRMED,
  unconfirmedHeading,
  UNCONFIRMED_KEEP_AS_GAP,
  UNCONFIRMED_KEEP_FAILED,
  UNCONFIRMED_KEPT_NOTE,
  unconfirmedLine,
  unconfirmedStatement,
  TASK_BAR_CANCEL_KEEP,
  TASK_BAR_CANCEL_RUN_FAILED,
  TASK_BAR_CANCELLED,
  TASK_BAR_CANCELLING_NOTE,
  TASK_BAR_CANCELLED_NOTE,
  TASK_BAR_PAUSE_FAILED,
  TASK_BAR_PAUSING_NOTE,
  TASK_BAR_RESUME_FAILED,
  taskBarResumeOutcome,
  TASK_PLAN_ACTIVITY_STALE,
  TASK_PLAN_ACTIVITY_TITLE,
  TASK_PLAN_ACTIVITY_UNREPORTED,
  taskBarContinuationNote,
  taskPlanActivityIsStale,
  taskPlanActivityRows,
  TASK_BAR_QUEUED_STATUS,
  TASK_BAR_SLOT_BUSY,
  TASK_BAR_START_FAILED,
  TASK_BAR_START_WHEN_LABEL,
  TASK_BAR_START_WHEN_OPTIONS,
  TASK_BAR_START_WHEN_ONLINE,
  TASK_BAR_IDLE_RECORDED,
  TASK_BAR_IDLE_RECORDING,
  TASK_BAR_SAVED,
  TASK_DRAWER_BACK,
  TASK_DRAWER_BACK_TITLE,
  TASK_DRAWER_CLOSE,
  TASK_DRAWER_FOOTER,
  taskDrawerFooter,
  TASK_DRAWER_LOADING,
  TASK_DRAWER_MODE_GROUP,
  TASK_DRAWER_MODE_KEY,
  TASK_DRAWER_MODES,
  TASK_DRAWER_SCREENS,
  TASK_DRAWER_TITLE,
  TASK_DRAWER_UNAVAILABLE,
  TASK_PLAN_AFTERWARDS,
  TASK_PLAN_BOUNDARY_COLUMNS,
  TASK_PLAN_CEILING_NOTE,
  TASK_PLAN_DEFAULT_RULE,
  TASK_PLAN_DEFAULT_RULE_FAILED,
  taskPlanDefaultRuleHeading,
  taskPlanDefaultRuleLead,
  TASK_PLAN_VIEW_RULES,
  taskPlanDefaultRuleCurrent,
  taskPlanDefaultRuleSet,
  taskPlanQuickStarted,
  TASK_PLAN_DRIFT_COLUMNS,
  TASK_PLAN_DRIFT_HEADING,
  TASK_PLAN_EDIT,
  TASK_PLAN_EDIT_REASON,
  taskPlanDraftSentence,
  TASK_PLAN_EDIT_ADAPTATION_WITHDRAWN,
  TASK_PLAN_EDIT_ADAPTATION_ASK_FIRST,
  taskPlanEditAskFirst,
  TASK_PLAN_CLARIFICATION_DEFER,
  TASK_PLAN_CLARIFICATION_FAILED,
  TASK_PLAN_CLARIFICATION_HEADING,
  TASK_PLAN_CLARIFICATION_RECOMMENDED,
  TASK_PLAN_CLARIFICATION_RECORD,
  TASK_PLAN_CLARIFICATION_REOPEN,
  TASK_PLAN_CLARIFICATION_SUBMIT,
  TASK_PLAN_CLARIFICATION_SUBMIT_REASON,
  TASK_PLAN_CLARIFICATION_SUBMITTED,
  taskBarQuestionsNote,
  TASK_PLAN_EDIT_ASK_FIRST_NOTE,
  TASK_PLAN_EDIT_RESTORE,
  TASK_PLAN_EDIT_STEP_REMOVED,
  TASK_PLAN_EDIT_TAG,
  TASK_BAR_PRODUCTION_STATEMENT,
  TASK_BAR_UPDATE_FAILED,
  TASK_BAR_REDO_CONFIRM,
  TASK_BAR_REDO_FAILED,
  TASK_BAR_REPREPARE_FAILED,
  TASK_BAR_REDO_HEADING,
  TASK_BAR_REDO_KEEP,
  TASK_BAR_REDOING_NOTE,
  taskPlanEditRemoveStep,
  taskPlanEditWithdraw,
  taskPlanLastEdit,
  TASK_PLAN_FULL_LINK,
  TASK_PLAN_GOAL_TERMS,
  TASK_PLAN_LOCKED,
  TASK_PLAN_MATERIALITY_LABELS,
  TASK_PLAN_NO_ADAPTATION,
  TASK_PLAN_NO_REFERENCE,
  TASK_PLAN_RESULT_TERMS,
  TASK_PLAN_SCOPE_TERMS,
  TASK_PLAN_SECTIONS,
  TASK_PLAN_SERVICE_TERMS,
  TASK_PLAN_STATE_PILLS,
  TASK_PLAN_TECHNICAL_NOT_DO,
  TASK_BAR_START_WHEN_ONLINE_OPERATIONS,
  taskBarView,
  taskDrawerModeOf,
  taskPlanChips,
  taskPlanCompactRows,
  taskPlanSavedLine,
  TASK_DRAWER_VIEW_NAMES,
  TASK_PLAN_FULL_LINK_ORDINARY,
  taskStatusEnded,
  taskStatusLines,
  taskStatusName,
  TASK_BAR_REDO,
  taskStatusOutcome,
  taskStatusRowEnded,
  type TaskStatusFacts,
  betweenReviewCategories, type TaskStatusRow,
  type TaskBarAction,
  type TaskDrawerMode,
  TASK_PLAN_ASSURANCE_HEADING,
  TASK_PLAN_ASSURANCE_NOTE,
  taskPlanAssuranceEdited,
} from './task-drawer-labels.js';

/**
 * The Task Drawer (Issue #418, plan slice S72; editor-surfaces §6 ③, V2-UX-PLAN-001 to 012): one
 * right-side panel for the plan of every Task that exists today — J-03's fixed task, the baseline analysis
 * and a Review Run. It is mounted once, at the shell, and shows its plan beside whichever central
 * destination of the same Book is on screen: the manuscript, 工作概览, ②A or ②B (D3). At 1120 px and wider
 * it takes a column and the central area makes room for it; below, it lies over the page. It shares the
 * one supporting side slot with 导航: opening one closes the other (IA).
 *
 * The plan itself records nothing, and the footer says so whatever the drawer shows (PLAN-007). Since Issue
 * #420 (S74a) the footer region is also the authorization bar (§6 常驻授权条, V2-UX-AUTH-001 to 007), which
 * never scrolls away (LAYER-005): the plan's one summary line, AUTH-003's statement, and `开始任务`, whose one
 * activation records exactly the plan on show through its kind's own authorization — J-03's fixed task
 * record-only (ADR 0055), the analysis into the one execution slot, a Review Run's one approval into its
 * drive loop. A changed plan offers `重新确认计划` and `查看计划修订` instead; a route whose model service is
 * not connected offers `去设置连接` beside the disabled start; once started, the same region is the Run's
 * state and the way to its surface (AUTH-007). While the Run runs the drawer reads the plan again on its own.
 * 精简 is the default and the editor's choice is remembered in this renderer's own storage (PLAN-010); every
 * exact identity is in 完整's 查看技术详情 (LAYER-001, LAYER-007).
 */
export interface TaskPlanRequest {
  readonly bookId: string;
  readonly kind: TaskPlanKind;
  /** The Task Intent or the Review Run; `null` reads the Book's current Task of the kind. */
  readonly ref: string | null;
}

export type { TaskLaunchOperation, TaskLaunchRequest } from './components/launch-bar.js';
export type { TaskStatusRow } from './task-drawer-labels.js';

export interface TaskDrawerSurface {
  openLaunch(request: TaskLaunchRequest, returnFocus: () => HTMLElement | null): void;
  /**
   * Show one Task's plan; `returnFocus` finds the control focus goes back to when the drawer closes. `note` is said
   * beside the bar's actions until the next one — why a quick start stopped at this plan (Issue #421).
   */
  open(request: TaskPlanRequest, returnFocus: () => HTMLElement | null, note?: string, how?: {
    readonly unconfirmed?: boolean; readonly cancel?: boolean; readonly view?: 'plan' | 'run'; readonly redo?: boolean;
    /** The Task's row in the 任务总览 when the opener holds it: the status card reads its model, duration and result from it and asks for no other (Issue #1527). */
    readonly row?: TaskStatusRow;
  }): void;
  /**
   * The Book's 任务 panel in the same slot (Issue #423, S77a; TASK-044): its Tasks in three groups. A plan opened from it
   * keeps `← 任务`, which comes back here.
   */
  openPanel(bookId: string, returnFocus: () => HTMLElement | null): void;
  /**
   * One dialogue of the Book in the same slot, in the foreground (Issue #52, S17a; DIALOG-009): its answer streams by complete
   * fragment while it is shown. `← 任务` goes back to the panel, which is the dialogue in the background.
   */
  openDialogue(bookId: string, dialogueId: string, returnFocus: () => HTMLElement | null): void;
  /**
   * The Context-bound Task Composer in the same slot (Issue #423, slice 7a; TASK-001 to 009): a new one on what `seed` carries, or
   * one draft of the Book. `← 任务` goes back to the panel; 收起 to wherever it was opened from.
   */
  openComposer(seed: TaskComposerSeed, returnFocus: () => HTMLElement | null): void;
  openDraft(bookId: string, draftId: string, returnFocus: () => HTMLElement | null): void;
  /** What the drawer shows now: one Task's plan, a Book's 任务 panel, a dialogue, the composer, or nothing. */
  view(): { readonly kind: 'plan'; readonly bookId: string; readonly task: Pick<TaskPlanRequest, 'kind' | 'ref'> }
    | { readonly kind: 'panel' | 'dialogue' | 'composer' | 'launch'; readonly bookId: string } | null;
  /** Read the plan on show again when it is one of `kind`'s: the surface that raised it just recorded something. */
  refresh(kind: TaskPlanKind): void;
  close(restoreFocus: boolean): void;
  setColumnVisible(visible: boolean): void;
  isOpen(): boolean;
  /** The central destination changed: stay beside a destination of the same Book, close for anything else. */
  followScreen(state: string, bookId: string | null): void;
  /** The local service is gone: every control is disabled, as the rest of the window's are. */
  interrupt(): void;
}

type DrawerApi = Pick<
  RendererApi,
  | TaskLaunchOperation
  | 'getModelServiceSettings'
  | 'inspectEvaluation'
  | 'previewTaskLaunch'
  | 'prepareInitialEvaluation'
  | 'prepareReadersReport'
  | 'inspectReviewWorkspace'
  | 'prepareReviewRun'
  | 'searchReferableMaterials'
  | 'inspectBookSeries'
  | 'inspectTaskOverview'
  | 'controlAllTasks'
  | 'startQuickTasks'
  | 'reorderQueuedRun'
  | 'launchReviewRun'
  | 'cancelReviewRun'
  | 'taskOverviewCall'
  | 'pollServiceJob'
  | 'inspectBookTasks'
  | 'inspectBaselineAnalysis'
  | 'inspectTaskPlan'
  | 'getTaskPlanPage'
  | 'resolveUnconfirmedOutcomes'
  | 'authorizeTaskAuthorization'
  | 'authorizeBaselineAnalysis'
  | 'authorizeReviewRun'
  | 'authorizeInitialEvaluation'
  | 'authorizeReadersReport'
  | 'authorizeEvaluationRewrite'
  | 'authorizeWritingTask'
  | 'prepareBaselineAnalysis'
  | 'prepareCustomAnalysis'
  | 'startBaselineAnalysisWhenOnline'
  | 'cancelWaitingBaselineAnalysis'
  | 'startTaskWhenOnline'
  | 'startTaskWhenIdle'
  | 'cancelWaitingTask'
  | 'cancelBaselineAnalysisRun'
  | 'pauseBaselineAnalysisRun'
  | 'resumeBaselineAnalysisRun'
  | 'editBaselineAnalysisPlan'
  | 'controlTaskRun'
  | 'editTaskPlan'
  | 'redoTaskPlan'
  | 'answerBaselineAnalysisClarification'
  | 'runReconnectPreflight'
  | 'setDefaultExecutionRule'
  | 'inspectDialogue'
  | 'stopDialogueAnswer'
  | 'continueDialogueAnswer'
  | 'regenerateDialogueAnswer'
  | 'convertDialogueToChangeSuggestion'
  | 'inspectTaskIntentDrafts'
  | 'saveTaskIntentDraft'
  | 'promoteTaskIntentDraft'
  | 'promoteAnswerToTaskIntentDraft'
> & Pick<PreferencesRendererApi, 'getPreferences'>;

export interface MountTaskDrawerOptions {
  openTaskOverview?(): void;
  /** The shell's own side panel, beside `#screen`. */
  readonly root: HTMLElement;
  /** The element whose `data-task-drawer` says whether the central area makes room for the drawer. */
  readonly shell: HTMLElement;
  readonly api: DrawerApi;
  readonly overviewApiForBook?: (bookId: string) => DrawerApi | undefined;
  technicalDetails(gridClass: string | undefined, ...rows: ReadonlyArray<HTMLElement>): HTMLElement;
  errorMessage(error: unknown, fallback: string): string;
  errorCode(error: unknown): string | null;
  setStatus(message: string, tone?: 'busy' | 'success' | 'error'): void;
  awaitServiceJob(initial: ServiceJobProjection, onProgress: (job: ServiceJobProjection) => void): Promise<ServiceJobProjection>;
  /** The one side slot (IA): the drawer is opening, so 导航 closes. */
  onOpen(): void;
  /** The one side slot closed: the manuscript brings the 批注栏 it temporarily replaced back (no preference write). */
  onClose?(): void;
  /** The bar started the Task or reconfirmed its plan: the surfaces of that kind on screen read it again. `ref` is the Task's plan. */
  onRecorded(kind: TaskPlanKind, bookId: string, ref?: string): void;
  /** 查看运行 / 查看运行记录 / 查看审阅: the started Task's own surface (AUTH-007). */
  openRunSurface(plan: TaskPlanProjection): void;
  /** 去设置连接: 设置's model-service connections (§10, MODEL-008). */
  openConnectionSettings(): void;
  /** 查看规则: 知识库 › 工序与规则, where every 默认执行规则 is listed and turned off (Issue #421). */
  openRules(): void;
  /** A 任务 panel card's own record (Issue #423, S77a): ②A for an analysis, ②B for a 审阅. */
  openTaskTarget(target: GlobalAttentionTarget): void;
  /** 查看结果 (TASK-045): the finished Task's result beside the text; `backToPanel` opens the panel again when it closes. */
  openTaskResult(entry: BookTaskItemProjection, backToPanel: () => void): void;
  /** 跳到所选文字 (Issue #423, S77 deferred item d): the caret moved to the first paragraph a selection Task was started on, or why not. */
  jumpToSelection(bookId: string, selection: { readonly manuscriptId: string; readonly fromBlockId: string; readonly toBlockId: string }): void;
  /**
   * 发起全书任务 (TASK-044): prepare the procedure's Task — and start it under its rule when `quick` names one. It answers the
   * Task whose plan the drawer shows next, with why a quick start stopped there; `null` keeps the panel.
   */
  configureBookTask?(bookId: string, kind: 'review' | 'writing'): void;
  startWholeBookTask(
    bookId: string,
    input: { goal: BaselineAnalysisGoal; update: BaselineAnalysisUpdateRequest | null; quick: DefaultExecutionRuleReference | null },
  ): Promise<{ ref: string; note?: string; started?: true } | null>;
  /** 回到所选文字 from a dialogue (Issue #52, S17a): the selected words in the manuscript. */
  dialogueJump(bookId: string, target: { readonly manuscriptId: string; readonly blockId: string }): void;
  /** 转为修改建议 made a 修改建议: the manuscript's marks read again. */
  dialogueConverted(dialogue: DialogueProjection, markId: string): void;
  /** 发起全书任务… (Issue #423, slice 7a): what a whole-Book composer of the Book carries — its title and the manuscript as it stands. */
  wholeBookSeed(bookId: string): Promise<TaskComposerSeed>;
  /** 再选一段加入 (TASK-046): the words selected in the Book's manuscript on screen now, or why there are none. */
  pickRange(bookId: string): Promise<ComposerRange | string>;
  /** 按现成工序准备…: the house's 工序 on the one paragraph, in the composer beside it that prepares at once. */
  openProcedures(bookId: string, range: ComposerRange): void;
  /** The manuscript's own edits are written before a Task Input revision is saved (TASK-039): `false` leaves the draft as it is. */
  settle(): Promise<boolean>;
  /** 返回继续 (TASK-006): the Book an unfinished draft was left on, opened again; `resume` brings the draft back beside it. */
  resumeDraft(bookId: string, resume: () => void): void;
}

/** How often the drawer reads a running Task's plan again, so the bar follows the Run to its end. */
const RUNNING_POLL_MS = 1_000;
/** How often a Run in Connectivity Wait is looked at again while the drawer shows it (Issue #502). */
const WAITING_POLL_MS = 2_000;
/** The diff table the bar's 查看计划修订 shows and hides; one drawer, so one table. */
const DRIFT_TABLE_ID = 'task-drawer-drift-table';
/** The Cancellation Impact Summary 取消任务 opens inline (Issue #422, CTRL-004); one bar, so one summary. */
const CANCEL_IMPACT_ID = 'task-drawer-cancel-impact';
/** 查看未确认的部分's list (Issue #51, S16c): the reading ranges 结果待确认 left unconfirmed. */
const UNCONFIRMED_ID = 'task-drawer-unconfirmed';
const REDO_SUMMARY_ID = 'task-drawer-redo-summary';
/** How the editor left an editable item (Issue #419; S76d): kept, left out or withheld, or asked first. */
type ItemEdit = 'kept' | 'removed' | 'ask-first';

/** The book co-pilot follows only screens of its own Book. Global destinations close it. */
const COPILOT_SCREENS: ReadonlyArray<string> = [
  ...TASK_DRAWER_SCREENS, 'proposal-workspace', 'proposal-conflict', 'book-findings', 'book-deliverables', 'book-sources', 'agent-workspace',
];

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = identityWords(text, className);
  if (tag === 'button') node.className = `${node.className} btn`.trim();
  return node;
}

function control(label: string, className: string, name: string): HTMLButtonElement {
  const node = el('button', className, label);
  node.type = 'button';
  node.dataset['taskDrawerControl'] = name;
  return node;
}

/** The editor's mode, read from this renderer's storage; storage that is unavailable reads as none (精简). */
function storedMode(): TaskDrawerMode {
  try {
    return taskDrawerModeOf(window.localStorage.getItem(TASK_DRAWER_MODE_KEY));
  } catch {
    return 'compact';
  }
}

function rememberMode(mode: TaskDrawerMode): void {
  try {
    window.localStorage.setItem(TASK_DRAWER_MODE_KEY, mode);
  } catch {
    // A mode that cannot be remembered is still the one on screen; the next launch opens in 精简.
  }
}

let identities = 0;
function uid(prefix: string): string {
  identities += 1;
  return `task-drawer-${prefix}-${identities}`;
}

export function mountTaskDrawer(options: MountTaskDrawerOptions): TaskDrawerSurface {
  const { root, shell, api } = options;
  let request: TaskPlanRequest | null = null;
  let plan: TaskPlanProjection | null = null;
  let deferredPlan: TaskPlanProjection | null = null;
  /** The plan as last painted, so a read that brought nothing new repaints nothing the editor has open. */
  let painted = '';
  let returnFocus: () => HTMLElement | null = () => null;
  let mode: TaskDrawerMode = storedMode();
  /**
   * The editor's edits of each plan not yet made the plan (Issue #419, V2-UX-PLAN-011): per Task, each item's intended
   * state where it differs from the version shown. It lives outside every repaint — a read of the plan redraws the body
   * — so closing the drawer keeps it; only 更新计划, 撤销修改 or a restart of AI7 lets it go.
   */
  const editBuffers = new Map<string, Map<string, ItemEdit>>();
  /**
   * 设置上限… (Issue #51, S16a; MODEL-015): the ceiling the editor set on each plan and has not yet made the plan, kept like
   * the other edits; and the one ceiling form that is open, with what is typed in it, kept across repaints.
   */
  const budgetBuffers = new Map<string, RunBudgetCeilingState>();
  /** The 证据保证级别 the editor chose and has not yet made the plan (Issue #901), by Task. */
  const assuranceBuffers = new Map<string, EvidenceAssuranceLevel>();
  let budgetForm: { key: string; draft: string; error: string | null } | null = null;
  /**
   * 澄清卡 (Issue #422, S76d; INPUT-004): the choice and the note the editor has on each open question, kept outside every
   * repaint until they submit it; and the questions they set aside with 暂不回答, which records nothing (CLAR-007).
   */
  const clarificationDrafts = new Map<string, { optionId: ClarificationOptionId | null; noteOpen: boolean; note: string }>();
  const deferredQuestions = new Set<string>();
  let questionsPainted = '';
  let ticket = 0;
  let interrupted = false;
  let focusTitle = false;
  /** 立即 or 空闲时处理 (Issue #1089): the editor's explicit choice for this Task's start, back to 立即 on another Task. */
  let startWhen: 'now' | 'idle' = 'now';
  /**
   * The status card of a started Task in ordinary mode (Issue #1527), and what it reads beside the plan: the Task's overview row, once per
   * state the Task is in. The row names the model and thinking effort, how long a finished Run took, and the result 查看结果 opens.
   */
  let statusCard: TaskStatusCard | null = null;
  let statusFacts: { readonly key: string; readonly row: TaskStatusRow | null } | null = null;
  /** The row the opener handed in; the one read for the state a Task is in, which a reopening or a new state may ask for again. */
  let handedRow: { readonly kind: TaskPlanKind; readonly ref: string; readonly row: TaskStatusRow } | null = null;
  let statusRead: { readonly generation: number; readonly key: string } | null = null;
  let statusGeneration = 0;
  /** A start or a reconfirmation is under way: every bar action waits for it. */
  let working = false;
  /** Why the last start or reconfirmation was refused, beside the actions until the next one or a new plan. */
  let refusal: string | null = null;
  /** Whether 查看计划修订 shows the diff; kept across the reads of the same plan version. */
  let diffShown = false;
  /** Focus belongs on the bar once the action that had it is gone: the start just replaced by the Run's state. */
  let focusBar = false;
  /** Whether 取消任务's Cancellation Impact Summary is open; kept across the reads while the Run can still be cancelled. */
  let cancelConfirmShown = false;
  // 查看未确认的部分 (Issue #51, S16c): whether the list of unconfirmed ranges is open beside the bar.
  let unconfirmedShown = false;
  // …and (Issue #757) whether the list of what a completed Run left 结果待确认 is open in its block above the plan.
  let unconfirmedRecordShown = false;
  /** 改计划重做's summary is open (Issue #422, S76c). */
  let redoConfirmShown = false;
  /**
   * The redo the editor confirmed on a stopped Run: once that Run reads 已取消, the new Task is prepared. It lives outside
   * every repaint; if AI7 closes first, the cancelled Run still offers 改计划重做.
   */
  let redoPending: { ref: string; runRecordId: string } | null = null;
  /**
   * The next paint of the Task a redo prepared opens its editing: 完整, focused on the first thing that can change — or,
   * for 调整预算并重做 (Issue #51, S16a), on 设置上限….
   */
  let editOnOpen: 'first' | 'budget' | null = null;
  let preparedRedoRef: string | null = null;
  /** Said beside the bar's actions once the plan the drawer was opened on is painted (`open`'s `note`). */
  let pendingNote: string | null = null;
  let pollTimer: number | undefined;
  /**
   * What the slot shows (Issue #423, S77a): one Task's plan, the Book's 任务 panel, one dialogue (Issue #52, S17a), or the
   * Context-bound Task Composer (Issue #423, slice 7a).
   */
  let view: 'plan' | 'panel' | 'dialogue' | 'composer' | 'launch' = 'plan';
  /** Where 收起 takes the composer: back to the plan or the panel it was opened from, or closed. */
  let composerReturn: (() => void) | null = null;
  /** An unfinished draft — or unsaved words — left beside another Book (TASK-006): collapsed, never following the new Book. */
  let parked: null | { readonly bookId: string; readonly bookTitle: string; readonly draftId: string | null; readonly resume: () => void } = null;
  let panelBookId: string | null = null;
  /** The plan was opened from a card's 取消任务: its Cancellation Impact Summary opens once the plan is painted. */
  let unconfirmedOnOpen = false;
  let cancelOnOpen = false;
  let redoOnOpen = false;
  root.classList.add('task-drawer');
  root.setAttribute('aria-labelledby', 'task-drawer-title');
  let columnSuspended = false;
  root.hidden = true;
  root.dataset['taskDrawer'] = 'closed';
  root.dataset['taskDrawerMode'] = mode;
  shell.dataset['taskDrawer'] = 'closed';

  const header = el('header', 'task-drawer-head');
  // `← 任务` goes back to the Book's 任务 panel (Issue #423, S77a; TASK-044), in the same slot.
  const back = control(TASK_DRAWER_BACK, 'quiet task-drawer-back', 'tasks');
  back.title = TASK_DRAWER_BACK_TITLE;
  back.addEventListener('click', () => {
    const book = view === 'dialogue' ? panelBookId : request?.bookId ?? panelBookId;
    if (book !== null) surface.openPanel(book, returnFocus);
  });
  const title = el('h2', 'task-drawer-title', TASK_DRAWER_TITLE);
  title.id = 'task-drawer-title';
  title.tabIndex = -1;
  const pill = el('span', 'state-term status-pill review-pill task-drawer-pill');
  pill.setAttribute('role', 'status');
  const modes = el('div', 'task-drawer-modes');
  modes.setAttribute('role', 'group');
  modes.setAttribute('aria-label', TASK_DRAWER_MODE_GROUP);
  const modeButtons = (['compact', 'full'] as const).map((value) => {
    const button = control(TASK_DRAWER_MODES[value], 'task-drawer-mode', `mode-${value}`);
    button.dataset['taskDrawerMode'] = value;
    button.addEventListener('click', () => setMode(value, false));
    return button;
  });
  modes.append(...modeButtons);
  const close = control(TASK_DRAWER_CLOSE, 'quiet task-drawer-close', 'close');
  close.setAttribute('aria-label', TASK_DRAWER_CLOSE);
  close.title = TASK_DRAWER_CLOSE;
  close.textContent = '';
  close.classList.add('status-dismiss');
  close.addEventListener('click', () => surface.close(true));
  const identity = el('div', 'task-drawer-identity');
  const heading = el('div', 'task-drawer-heading');
  heading.append(title, pill);
  identity.append(back, heading);
  header.append(identity, modes, close);
  const body = el('div', 'task-drawer-body');
  /** The launch bar the drawer currently shows, so a new view or a re-open disposes the one it replaces (Issue #1545). */
  let launchBar: LaunchBar | null = null;
  const launchLifetimes = new WeakMap<object, string>();
  const inlineLaunches = new Map<string, { request: TaskLaunchRequest; bar: LaunchBar }>();
  function disposeLaunchBar(): void {
    if (launchBar !== null) { launchBar.dispose(); launchBar = null; }
  }
  // The open questions stand first in the body, and a repaint of the plan below them never removes them: a note being
  // written keeps its focus and its composition while the Run reads on (Issue #422, S76d).
  const questions = el('div', 'task-drawer-questions');
  questions.dataset['taskDrawerQuestions'] = '';
  // The footer region never scrolls with the plan (LAYER-005): PLAN-007's line, then the authorization bar.
  const foot = el('div', 'task-drawer-foot');
  const footer = el('p', 'task-drawer-footer', TASK_DRAWER_FOOTER);
  // Marked while it carries developer mode's sentence: the stylesheet never draws that to an ordinary editor, whatever was painted last.
  footer.dataset['developerLine'] = 'true';
  const bar = el('section', 'task-drawer-bar');
  bar.setAttribute('aria-label', '开始任务');
  bar.hidden = true;
  foot.append(footer, bar);
  root.replaceChildren(header, body, foot);

  const panel = mountTaskPanel({
    api,
    settle: options.settle,
    setStatus: options.setStatus,
    errorMessage: options.errorMessage,
    configure: (bookId, kind) => options.configureBookTask?.(bookId, kind),
    openNetworkProxySettings: () => options.openConnectionSettings(),
    openPlan: (kind, ref, cancel, redo, row, unconfirmed) => {
      if (panelBookId !== null) surface.open({ bookId: panelBookId, kind, ref }, returnFocus, undefined, { cancel, unconfirmed: unconfirmed === true, ...(redo === undefined ? {} : { redo }), ...(row === undefined ? {} : { row }) });
    },
    // A dialogue Task's 打开对话 brings its dialogue to the foreground in the same slot (TASK-044, DIALOG-011).
    openTarget: (target) => {
      if (target.kind === 'dialogue') surface.openDialogue(target.bookId, target.dialogueId, returnFocus);
      else options.openTaskTarget(target);
    },
    openResult: (entry) => {
      const book = panelBookId;
      const finder = returnFocus;
      surface.close(false);
      options.openTaskResult(entry, () => {
        if (book !== null && !interrupted) surface.openPanel(book, finder);
      });
    },
    // The panel stays beside the text: the jump moves the caret in the manuscript on screen, or opens it there.
    jumpToSelection: (entry) => {
      if (panelBookId !== null) options.jumpToSelection(panelBookId, entry.selection);
    },
    startWholeBook: async (input) => {
      const book = panelBookId;
      if (book === null) return;
      const next = await options.startWholeBookTask(book, input);
      if (next === null || next.started === true || root.hidden || view !== 'panel' || panelBookId !== book) return;
      surface.open({ bookId: book, kind: 'baseline-analysis', ref: next.ref }, returnFocus, next.note);
    },
    onRecorded: (book) => options.onRecorded('baseline-analysis', book),
    // 发起全书任务… (Issue #423, slice 7a): the composer on the whole Book, in the same slot; 收起 comes back here.
    openComposer: () => {
      const book = panelBookId;
      if (book === null) return;
      void options.wholeBookSeed(book).then((seed) => {
        if (root.hidden || view !== 'panel' || panelBookId !== book) return;
        surface.openComposer(seed, returnFocus);
        composerReturn = () => surface.openPanel(book, returnFocus);
      }, (error: unknown) => options.setStatus(options.errorMessage(error, '无法打开任务撰写。'), 'error'));
    },
    openDraft: (draftId) => {
      const book = panelBookId;
      if (book === null) return;
      surface.openDraft(book, draftId, returnFocus);
      composerReturn = () => surface.openPanel(book, returnFocus);
    },
    parked: () => parked,
    resumeParked: () => resumeParked(),
  });

  const composer = mountTaskComposer({
    api,
    setStatus: options.setStatus,
    errorMessage: options.errorMessage,
    awaitServiceJob: options.awaitServiceJob,
    pickRange: (book) => options.pickRange(book),
    // The house's 工序 prepare at once in the composer beside the paragraph: this one, transient, is done.
    openProcedures: (book, range) => {
      composerReturn = null;
      surface.close(false);
      options.openProcedures(book, range);
    },
    settle: () => options.settle(),
    openPlan: (book, kind, ref, view = 'plan') => surface.open({ bookId: book, kind, ref }, returnFocus, undefined, { view }),
    openNew: (seed) => {
      const back = composerReturn;
      surface.openComposer(seed, returnFocus);
      composerReturn = back;
    },
    close: () => {
      const back = composerReturn;
      composerReturn = null;
      if (back !== null && !interrupted) back();
      else surface.close(true);
    },
    onChanged: () => undefined,
  });

  /** 返回继续 (TASK-006): the Book the draft was left on, then the draft beside it, as it was. */
  function resumeParked(): void {
    const left = parked;
    if (left === null) return;
    options.resumeDraft(left.bookId, () => {
      parked = null;
      showComposer(left.bookId);
      left.resume();
      composerReturn = null;
    });
  }

  const dialogueSurface = mountDialogue({
    api,
    setStatus: options.setStatus,
    errorMessage: options.errorMessage,
    // 转为任务意图草稿 (Issue #52, S17b): the new draft in the composer, in the same slot; 收起 comes back to the dialogue.
    onPromoted: (draft) => {
      const dialogueId = dialogueSurface.current();
      surface.openDraft(draft.bookId, draft.draftId, returnFocus);
      composerReturn = dialogueId === null ? null : () => surface.openDialogue(draft.bookId, dialogueId, returnFocus);
    },
    jump: (target) => {
      if (panelBookId !== null) options.dialogueJump(panelBookId, target);
    },
    onConverted: (dialogue, markId) => options.dialogueConverted(dialogue, markId),
    onChanged: () => undefined,
  });

  /** The header and the footer of what the slot shows: the panel and a dialogue have no mode, no plan state and no bar. */
  function showView(): void {
    root.dataset['taskDrawerView'] = view;
    back.hidden = view === 'panel';
    title.textContent = view === 'panel' ? TASK_PANEL_TITLE : view === 'dialogue' ? DIALOGUE_TITLE : view === 'composer' ? TASK_COMPOSER_TITLES.draft : TASK_DRAWER_TITLE;
    modes.hidden = view !== 'plan';
    foot.hidden = view !== 'plan' && view !== 'launch';
    // The footer's sentence is developer mode's: ordinary mode keeps it for the queue's position alone (Issue #1527).
    footer.hidden = view === 'launch' || !technicalLayerVisible;
    // Leaving a dialogue is backgrounding it (DIALOG-010): nothing is read or shown, and its answer runs on unchanged.
    if (view !== 'dialogue') dialogueSurface.stop();
    if (view !== 'plan') {
      pill.hidden = true;
      delete root.dataset['taskPlanKind'];
      delete root.dataset['taskPlanRef'];
      delete root.dataset['taskPlanVersion'];
      delete root.dataset['taskPlanStart'];
      delete root.dataset['taskPlanState'];
    }
  }
  root.addEventListener('keydown', (event) => {
    // An Escape that ends an input method's composition belongs to it (J-14): 转为修改建议's form, 设置上限…'s field and every
    // other field in the slot keep it, and the slot stays open.
    if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || root.hidden) return;
    event.preventDefault();
    surface.close(true);
  });

  function syncModeButtons(): void {
    root.dataset['taskDrawerMode'] = mode;
    for (const button of modeButtons) button.setAttribute('aria-pressed', button.dataset['taskDrawerMode'] === mode ? 'true' : 'false');
  }
  syncModeButtons();

  function setMode(next: TaskDrawerMode, focusToggle: boolean): void {
    mode = next;
    root.dataset['taskDetailView'] = next === 'compact' ? 'run' : 'plan';
    rememberMode(next);
    syncModeButtons();
    if (plan !== null) paint(plan, true);
    if (focusToggle) modeButtons.find((button) => button.dataset['taskDrawerMode'] === next)?.focus();
  }

  function disableAll(): void {
    for (const node of root.querySelectorAll<HTMLButtonElement>('button')) node.disabled = true;
  }

  function clearPoll(): void {
    if (pollTimer !== undefined) window.clearTimeout(pollTimer);
    pollTimer = undefined;
  }

  /**
   * While the Run runs, read the plan again on a timer, so the bar follows it to its end wherever the editor is.
   * While it waits in Connectivity Wait, Reconnect Preflight looks first (Issue #502), so the Run the editor is
   * watching starts as soon as it can; the service also looks by itself, so nothing depends on the drawer.
   */
  function schedulePoll(next: TaskPlanProjection): void {
    clearPoll();
    scheduleActivityClock(next);
    const waiting = next.state.key === 'waiting';
    // 正在取消 and 正在暂停 are followed like 运行中 until the Run has stopped (Issue #422, CTRL-005); a stopped Run is
    // read again slowly, so 续行 is offered once what it waits for — the slot, the network, the provider's account limit
    // — is back, and so is one waiting for the editor's answer, which the service takes on by itself once the slot is
    // free (S76d).
    // A start waiting on the governor (Issue #49, S14) is read again slowly too, so the bar shows it once it is admitted.
    const stopped = next.state.key === 'paused' || next.state.key === 'resumable' || next.state.key === 'account-limit' || next.state.key === 'outcome-unknown' ||
      next.state.key === 'awaiting-clarification' ||
      next.state.key === 'queued';
    const followed = next.state.key === 'running' || next.state.key === 'cancelling' || next.state.key === 'pausing';
    if ((!followed && !waiting && !stopped) || interrupted || root.hidden) return;
    pollTimer = window.setTimeout(() => {
      pollTimer = undefined;
      if (!waiting) {
        read();
        return;
      }
      void api.runReconnectPreflight().catch(() => undefined).finally(() => read());
    }, waiting || stopped ? WAITING_POLL_MS : RUNNING_POLL_MS);
  }

  // ---- reading --------------------------------------------------------------------------------------

  function read(): void {
    const asked = request;
    if (asked === null) return;
    clearPoll();
    const mine = ++ticket;
    void api.inspectTaskPlan({ kind: asked.kind, ref: asked.ref }).then(
      (next) => {
        if (mine !== ticket || request !== asked || root.hidden) return;
        // The first answer names the Task a `null` ref meant, so later reads ask for that Task.
        request = { ...asked, ref: next.ref };
        paint(retainTaskPlanPages(next, plan), false);
      },
      (error) => {
        if (mine !== ticket || request !== asked || root.hidden) return;
        plan = null;
        painted = '';
        root.dataset['taskPlanState'] = 'unavailable';
        pill.textContent = '';
        pill.hidden = true;
        body.replaceChildren(el('p', 'attention-note task-drawer-unavailable', options.errorMessage(error, TASK_DRAWER_UNAVAILABLE)));
        const retry = control('重新读取', 'quiet', 'retry-read');
        retry.addEventListener('click', read);
        body.append(retry);
        if (asked.kind === 'review-run' && asked.ref !== null) {
          const reviewRunId = asked.ref;
          const history = control('查看审阅记录', 'secondary', 'open-review');
          history.addEventListener('click', () => options.openTaskTarget({ kind: 'review', bookId: asked.bookId, reviewRunId }));
          body.append(history);
        }
        bar.hidden = true;
        bar.replaceChildren();
        if (focusTitle) {
          focusTitle = false;
          title.focus();
        }
      },
    );
  }

  onPollControlEnd(root, () => {
    if (deferredPlan === null || plan === null || root.hidden || view !== 'plan' || interrupted || pollControlEngaged(root, false)) return;
    if (deferredPlan.ref !== plan.ref || deferredPlan.kind !== plan.kind) { deferredPlan = null; return; }
    const next = deferredPlan; deferredPlan = null; paint(next, false);
  });

  // ---- painting ---------------------------------------------------------------------------------------

  function paint(next: TaskPlanProjection, force: boolean): void {
    if (force && next === plan && deferredPlan !== null) next = deferredPlan;
    next = taskPlanWording(next);
    const key = JSON.stringify(next);
    const sameItem = plan !== null && plan.bookId === next.bookId && plan.ref === next.ref && plan.kind === next.kind;
    const sameVersion = sameItem && plan!.planVersion === next.planVersion;
    if (!force && key === painted && plan !== null) {
      tickActivity(next);
      schedulePoll(next);
      return;
    }
    if (sameItem && !force && pollControlEngaged(root, false)) { deferredPlan = next; schedulePoll(next); return; }
    deferredPlan = null;
    if (!sameVersion) {
      diffShown = false;
      unconfirmedRecordShown = false;
      refusal = null;
    }
    // The summary stays open only while there is still a Run 取消任务 can name.
    const cancellable = next.runControl?.cancel.reason === null || betweenReviewCategories(next);
    if (!cancellable || !sameItem || next.runControl?.runRecordId !== plan?.runControl?.runRecordId) cancelConfirmShown = false;
    // …and the unconfirmed list only while the Run stands at 结果待确认.
    if (next.runControl?.outcomeUnknown == null) unconfirmedShown = false;
    // A card's 取消任务 (Issue #423, S77a) opens the summary here, where the cancellation is confirmed; a Run that can no
    // longer be cancelled shows its bar instead, which says why.
    const focusUnconfirmed = unconfirmedOnOpen;
    if (unconfirmedOnOpen) {
      unconfirmedOnOpen = false;
      unconfirmedShown = next.runControl?.outcomeUnknown != null;
      unconfirmedRecordShown = next.unconfirmed != null;
    }
    let focusCancelImpact = false;
    if (cancelOnOpen) {
      cancelOnOpen = false;
      if (cancellable) {
        cancelConfirmShown = true;
        focusCancelImpact = true;
      }
    }
    if (next.redo === null || next.redo.summary.length === 0) redoConfirmShown = false;
    if (pendingNote !== null) {
      refusal = pendingNote;
      pendingNote = null;
    }
    const restoreInteraction = sameItem ? retainPollInteraction(root, sameVersion) : () => {};
    const technicalOpen = sameItem && body.querySelector<HTMLDetailsElement>('details.task-plan-technical')?.open === true;
    plan = next;
    painted = key;
    root.dataset['taskPlanKind'] = next.kind;
    root.dataset['taskPlanRef'] = next.ref;
    root.dataset['taskPlanState'] = next.state.key;
    root.dataset['taskPlanStart'] = next.start.readiness;
    if (next.planVersion === null) delete root.dataset['taskPlanVersion'];
    else root.dataset['taskPlanVersion'] = String(next.planVersion);
    const tone = next.runOutcome?.classification === 'completed-with-gaps' ? { tone: 'warn', shape: 'triangle' } : TASK_PLAN_STATE_PILLS[next.state.key];
    pill.hidden = false;
    pill.className = `state-term status-pill review-pill task-drawer-pill review-pill-${tone.tone}`;
    pill.dataset['pillTone'] = tone.tone;
    pill.dataset['pillShape'] = tone.shape;
    pill.dataset['busy'] = String(['running', 'pausing', 'cancelling'].includes(next.state.key));
    pill.textContent = serviceWords(next.runOutcome?.label ?? next.state.label);
    const active = document.activeElement;
    const restore = active instanceof HTMLElement && (body.contains(active) || bar.contains(active)) ? active.dataset['taskDrawerControl'] ?? null : null;
    paintQuestions(next);
    // Ordinary mode shows a started Task's 运行 view as one status card and its plan behind 查看计划; the title names the Task (Issue #1527).
    const card = statusViewOf(next);
    if (!technicalLayerVisible) title.textContent = taskStatusName(next);
    adoptHandedRow(next);
    if (card) {
      statusCard ??= createTaskStatusCard({ viewPlan: () => setMode('full', true) });
      readStatusFacts(next);
      paintStatus();
    }
    replaceBody(
      ...(next.runOutcome?.reason ? [el('p', 'attention-note', next.runOutcome.reason)] : []),
      ...(card ? [statusCard!.element] : next.runControl === null ? [] : [activityBlock(next.runControl)]),
      ...(next.clarifications.some((card) => card.state !== 'open') ? [clarificationRecord(next)] : []),
      ...(technicalLayerVisible && next.callDetails?.length
        ? [taskCallPanel(next.callDetails, async () => (await api.getPreferences()).values['usage.unitPrices'])] : []),
      ...(card ? [] : [goalBlock(next)]),
      // 结果待确认 (Issue #51, S16c; CONT-011): a Task that sends again a range whose earlier result could not be known says so
      // in its Plan Preview, in both modes, before it is started.
      ...(next.resend === null ? [] : [resendNote(next.resend)]),
      // 结果待确认 a completed Run of this kind left on the Book (Issue #757; ATTN-002, NOTIF-004): the list and 保留为缺口.
      ...(next.unconfirmed === null ? [] : [unconfirmedRecord(next.unconfirmed)]),
      ...(next.defaultRule.startedBy === null ? [] : [quickStartedBlock(next.defaultRule.startedBy)]),
      ...(next.drift === null ? [] : [driftBlock(next.drift)]),
      ...(card ? [] : [mode === 'compact' ? compactBlock(next) : fullBlock(next)]),
      ...Object.keys(next.listPages ?? {}).filter((path) => !path.startsWith('technical.') && path !== 'runControl.cancel.impact' &&
        (!card || /^(runControl|unconfirmed|resend|clarifications)/u.test(path))).flatMap((path) => {
        const button = pageControl(next, path, TASK_PAGE_NAMES[path] ?? path);
        return button === null ? [] : [button];
      }),
    );
    if (technicalOpen) {
      const details = body.querySelector<HTMLDetailsElement>('details.task-plan-technical');
      if (details) details.open = true;
    }
    paintBar(next);
    restoreInteraction();
    if (redoOnOpen) { redoOnOpen = false; if (next.relaunch) bar.querySelector<HTMLButtonElement>('[data-task-drawer-control="redo"]')?.click(); }
    const footerLine = taskDrawerFooter(next.start.readiness === 'started');
    footer.textContent = footerLine ?? '';
    footer.hidden = footerLine === null;
    if (technicalLayerVisible) footer.dataset['developerLine'] = 'true'; else delete footer.dataset['developerLine'];
    if (next.state.key === 'queued') void api.inspectTaskOverview().then((overview) => {
      if (plan !== next || root.hidden || view !== 'plan') return;
      const item = overview.groups.flatMap((group) => group.items).find((item) => item.bookId === next.bookId && item.plan?.kind === next.kind && item.plan.ref === next.ref);
      footer.hidden = false;
      delete footer.dataset['developerLine'];
      footer.replaceChildren(document.createTextNode(`已记录 · ${item?.queuePosition == null ? '排队中' : `排在第 ${item.queuePosition} 位`} · `));
      if (item?.runRecordId && item.queuePosition !== null) {
        const { runRecordId, queuePosition } = item;
        for (const [label, position] of [['上移', Math.max(1, queuePosition - 1)], ['置顶', 1]] as const) {
          const move = control(label, 'quiet', label === '上移' ? 'queue-up' : 'queue-top');
          move.disabled = working || queuePosition === 1;
          move.addEventListener('click', async () => {
            if (plan !== next || !beginWork()) return;
            const asked = request;
            try { await api.reorderQueuedRun({ runRecordId, position }); }
            catch (error) { if (plan === next) refusal = options.errorMessage(error, '无法更新队列顺序。'); }
            finally { painted = ''; endWork(asked); }
          });
          footer.append(move);
        }
      }
      const link = control('查看任务总览', 'quiet', 'overview'); link.addEventListener('click', () => options.openTaskOverview?.()); footer.append(link);
    }, () => {});
    if (interrupted) disableAll();
    if (focusCancelImpact && bar.querySelector<HTMLElement>(`#${CANCEL_IMPACT_ID} h4`) !== null) {
      focusTitle = false;
      bar.querySelector<HTMLElement>(`#${CANCEL_IMPACT_ID} h4`)!.focus();
    } else if (focusUnconfirmed && (unconfirmedShown || unconfirmedRecordShown)) {
      focusTitle = false;
      root.querySelector<HTMLElement>(unconfirmedShown ? `#${UNCONFIRMED_ID} h4` : '[data-task-drawer-control="unconfirmed-record-heading"]')?.focus();
    } else if (focusTitle) {
      focusTitle = false;
      title.focus();
    } else if (restore !== null && root.querySelector<HTMLElement>(`[data-task-drawer-control="${restore}"]:not(:disabled)`) !== null) {
      root.querySelector<HTMLElement>(`[data-task-drawer-control="${restore}"]:not(:disabled)`)!.focus();
    } else if (focusBar) {
      // The action that had focus is gone — the start the Run's state replaced — so focus goes to the bar's
      // first action, and to its state when it offers none; the state itself is announced as it changes.
      (bar.querySelector<HTMLElement>('button:not(:disabled)') ?? bar.querySelector<HTMLElement>('.task-bar-status') ?? title).focus();
    }
    focusBar = false;
    // The Task a redo prepared opens in its editing (Issue #422, S76c), as 返回修改 would open it.
    if (editOnOpen !== null && next.edit.editable) {
      // 调整预算并重做 lands on the redo bar's 本次用量; 改计划重做 on the plan's first edit, as before the bar (Issue #422, S76c).
      const budgetRedo = preparedRedoRef === next.ref && editOnOpen === 'budget';
      const target = budgetRedo ? '[data-task-launch-option="budget"]:not(:disabled)' : editOnOpen === 'budget' ? '[data-task-plan-edit="budget"]:not(:disabled)' : '[data-task-plan-edit]:not(:disabled)';
      editOnOpen = null;
      if (mode !== 'full') setMode('full', false);
      const focusTarget = (): void => (root.querySelector<HTMLElement>(target) ?? (budgetRedo ? bar.querySelector<HTMLElement>('[data-task-drawer-control^="start"]:not(:disabled)') : body.querySelector<HTMLElement>('[data-task-plan-edit]:not(:disabled)')) ?? title).focus();
      // The redo's 本次用量 sits in its options popover: focus it once the popover is shown, not before.
      const optionsPanel = budgetRedo ? bar.querySelector<HTMLDetailsElement>('.task-launch-options') : null;
      if (optionsPanel !== null && !optionsPanel.open) { optionsPanel.addEventListener('toggle', focusTarget, { once: true }); optionsPanel.open = true; }
      else focusTarget();
    }
    // The Run the editor redoes has stopped and reads 已取消: the new Task is prepared now.
    if (redoPending !== null && redoPending.ref === next.ref && next.state.key === 'cancelled-after-start' && next.redo !== null &&
        next.redo.prepare.redoOf === redoPending.runRecordId && !working && !interrupted) {
      queueMicrotask(() => void redoNow());
    }
    schedulePoll(next);
  }

  // ---- the status card of ordinary mode (Issue #1527) ---------------------------------------------------------

  /** Ordinary mode's 运行 view of a started Task; developer mode keeps the whole plan and the activity card. */
  function statusViewOf(next: TaskPlanProjection): boolean {
    return !technicalLayerVisible && mode === 'compact' && next.start.readiness === 'started';
  }

  function statusKey(next: TaskPlanProjection): string {
    return `${next.kind}:${next.ref}:${next.state.key}`;
  }

  /** The row read for this Task: in the state it is in now, or — for what its state does not change, the model — in any state of it. */
  function statusRow(next: TaskPlanProjection, anyState: boolean): TaskStatusRow | null {
    return statusFacts !== null && (anyState ? statusFacts.key.startsWith(`${next.kind}:${next.ref}:`) : statusFacts.key === statusKey(next)) ? statusFacts.row : null;
  }

  function statusFactsOf(next: TaskPlanProjection): TaskStatusFacts {
    const row = statusRow(next, false);
    return {
      modelLabel: statusRow(next, true)?.attention.modelLabel ?? null,
      outcome: row === null || !taskStatusRowEnded(row) ? null : taskStatusOutcome(row, next.kind),
    };
  }

  /**
   * The Task's row, for its model, when its running state began, how long it processed and what it formed: one read of the 任务总览 for
   * each state a Task is in, never one per poll. A read that failed is not asked again until the drawer is opened again or the Task is in
   * another state; one that settles after either is dropped.
   */
  function readStatusFacts(next: TaskPlanProjection): void {
    const key = statusKey(next);
    if (statusFacts?.key === key) return;
    if (statusRead?.generation === statusGeneration && statusRead.key === key) return;
    const mine = { generation: statusGeneration, key };
    statusRead = mine;
    const settle = (row: TaskStatusRow | null, failed: boolean): void => {
      if (mine.generation !== statusGeneration || plan === null || statusKey(plan) !== key || root.hidden) {
        if (statusRead === mine) statusRead = null;
        return;
      }
      if (failed) return;
      statusRead = null;
      statusFacts = { key, row };
      if (statusViewOf(plan)) paintStatus();
    };
    void api.inspectTaskOverview().then(
      (overview) => settle(overview.groups.flatMap((group) => group.items).find((item) =>
        item.bookId === next.bookId && item.plan?.kind === next.kind && item.plan.ref === next.ref) ?? null, false),
      () => settle(null, true),
    );
  }

  /** 查看结果 for a Task that ended and formed a result, or `null`. */
  function statusResult(next: TaskPlanProjection): (() => void) | null {
    const row = statusRow(next, false);
    if (row === null || !taskStatusRowEnded(row) || taskStatusOutcome(row, next.kind)?.kind !== 'result') return null;
    const asked = request;
    const finder = returnFocus;
    return () => {
      if (asked === null || working || interrupted) return;
      surface.close(false);
      // Closing the result brings the drawer back on the same Task, as 任务 does for a card.
      options.openTaskResult({ item: row.attention, result: row.result }, () => { if (!interrupted) surface.open(asked, finder, undefined, { view: 'run', row }); });
    };
  }

  /**
   * The opener's own row serves the state the drawer was opened in — while it says what the plan says — and no later one: a Task that
   * paused or resumed since is another state, whose row is read.
   */
  function adoptHandedRow(next: TaskPlanProjection): void {
    const handed = handedRow;
    handedRow = null;
    if (handed === null || handed.kind !== next.kind || handed.ref !== next.ref || taskStatusRowEnded(handed.row) !== taskStatusEnded(next)) return;
    statusFacts = { key: statusKey(next), row: handed.row };
  }

  function paintStatus(): void {
    if (plan === null || statusCard === null) return;
    statusCard.update(taskStatusLines(plan, statusFactsOf(plan), Date.now()), statusResult(plan));
  }

  /** The clock and the repeated read move the activity card, or the status card, in place. */
  function tickActivity(next: TaskPlanProjection): void {
    if (statusViewOf(next)) paintStatus();
    else if (next.runControl !== null) activityBlock(next.runControl);
  }

  /** The disabled action with its reason in words beside it, not only in a tooltip. */
  function unavailable(label: string, name: string, reason: string, className = 'quiet'): HTMLElement {
    const wrap = el('span', 'task-plan-unavailable');
    const button = control(label, className, name);
    button.disabled = true;
    const why = el('span', undefined, reason);
    why.id = uid(name);
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-describedby', why.id);
    button.append(' · ', why);
    wrap.append(button);
    return wrap;
  }

  /**
   * 结果待确认 a completed Run left (Issue #757; interaction-spec §1036): what is known and what is missing, 查看未确认的部分 for the
   * list — which sends and records nothing — and 保留为缺口, the editor's own determination, which records only that.
   */
  function unconfirmedRecord(listed: NonNullable<TaskPlanProjection['unconfirmed']>): HTMLElement {
    const section = el('section', 'task-plan-unconfirmed');
    section.dataset['taskPlanUnconfirmed'] = listed.digest;
    section.setAttribute('role', 'group');
    const heading = el('h4', undefined, unconfirmedHeading(listed));
    heading.id = uid('unconfirmed-record');
    heading.tabIndex = -1;
    heading.dataset['taskDrawerControl'] = 'unconfirmed-record-heading';
    section.setAttribute('aria-labelledby', heading.id);
    section.append(heading, el('p', 'attention-note', unconfirmedStatement(listed, plan?.listPages?.['unconfirmed.ranges']?.total)));
    const listId = uid('unconfirmed-list');
    const actions = el('div', 'button-row');
    const view = createButton();
    view.type = 'button';
    view.className = 'btn ' + ('secondary');
    view.textContent = TASK_BAR_VIEW_UNCONFIRMED;
    view.dataset['taskDrawerControl'] = 'view-unconfirmed-record';
    view.setAttribute('aria-controls', listId);
    view.setAttribute('aria-expanded', unconfirmedRecordShown ? 'true' : 'false');
    view.addEventListener('click', () => {
      unconfirmedRecordShown = !unconfirmedRecordShown;
      if (plan !== null) paint(plan, true);
    });
    const keep = createButton();
    keep.type = 'button';
    keep.className = 'btn ' + ('secondary');
    keep.textContent = UNCONFIRMED_KEEP_AS_GAP;
    keep.dataset['taskDrawerControl'] = 'keep-unconfirmed';
    keep.disabled = working || interrupted;
    keep.addEventListener('click', () => void keepUnconfirmed(listed.digest));
    actions.append(view, keep);
    section.append(actions);
    if (unconfirmedRecordShown) {
      const lines = el('ul', 'task-plan-list task-plan-unconfirmed-lines');
      lines.id = listId;
      for (const range of listed.ranges) {
        const line = el('li', undefined, unconfirmedLine({ unitOrdinal: range.unitOrdinal, earlierText: range.earlierText, rereadFailed: range.rereadFailed === true, category: range.category }));
        line.dataset['unconfirmedUnit'] = String(range.unitOrdinal);
        lines.append(line);
      }
      for (const step of listed.steps) {
        const line = el('li', undefined, unconfirmedLine({ stage: step.stage, category: step.category }));
        line.dataset['unconfirmedStep'] = step.stage;
        lines.append(line);
      }
      section.append(lines);
    }
    return section;
  }

  /** 保留为缺口 (Issue #757): exactly the list on show, by its digest; a list that moved since is refused in words. */
  async function keepUnconfirmed(digest: string): Promise<void> {
    const current = plan;
    const asked = request;
    if (current === null || current.unconfirmed?.digest !== digest || !beginWork()) return;
    for (const button of body.querySelectorAll<HTMLButtonElement>('.task-plan-unconfirmed button')) button.disabled = true;
    options.setStatus('正在记下…', 'busy');
    try {
      await api.resolveUnconfirmedOutcomes({ kind: current.kind, ref: current.ref, digest });
      unconfirmedRecordShown = false;
      options.setStatus(UNCONFIRMED_KEPT_NOTE, 'success');
      options.onRecorded(current.kind, current.bookId, current.ref);
    } catch (error) {
      refusal = options.errorMessage(error, UNCONFIRMED_KEEP_FAILED);
      options.setStatus(refusal, 'error');
    } finally {
      endWork(asked);
    }
  }

  function resendNote(resend: NonNullable<TaskPlanProjection['resend']>): HTMLElement {
    const statement = plan?.listPages?.['resend.statement']?.nextOrdinal != null
      ? taskResendSummary(plan.listPages['resend.units']?.total ?? resend.units.length) : resend.statement;
    const note = el('p', 'attention-note task-plan-resend', statement);
    note.dataset['taskPlanResend'] = resend.units.join(',');
    return note;
  }

  function goalBlock(next: TaskPlanProjection): HTMLElement {
    const section = el('section', 'task-plan-goal');
    const sentence = el('div', 'task-plan-sentence');
    const draft = next.goal.draft;
    if (draft === undefined) {
      // The 修改 that is never available is developer mode's; ordinary mode names no action it cannot take (Issue #1527).
      sentence.append(el('p', 'task-plan-sentence-text', next.goal.sentence), ...(technicalLayerVisible ? [unavailable(TASK_PLAN_EDIT, 'edit', TASK_PLAN_EDIT_REASON)] : []));
    } else {
      // A Task prepared from a Task Intent Draft (Issue #423, slice 7a): the editor's own sentence, and 修改 back to the composer.
      const asked = el('span', 'task-plan-sentence-text task-plan-draft-sentence', taskPlanDraftSentence(draft.sentence));
      asked.dataset['taskPlanDraft'] = draft.draftId;
      const edit = control(TASK_PLAN_EDIT, 'quiet', 'edit');
      edit.addEventListener('click', () => {
        const back = plan === null ? null : { bookId: plan.bookId, kind: plan.kind, ref: plan.ref };
        surface.openDraft(next.bookId, draft.draftId, returnFocus);
        composerReturn = back === null ? null : () => surface.open(back, returnFocus);
      });
      const context = el('p', 'task-plan-sentence-combined');
      context.append(asked, ' · ', el('span', 'task-plan-sentence-procedure', next.goal.sentence));
      sentence.append(context, edit);
    }
    const chips = el('ul', 'task-plan-chips');
    for (const chip of taskPlanChips(next.goal.chips)) {
      const item = el('li', `task-plan-chip task-plan-chip-${chip.key}`, chip.text);
      item.dataset['taskPlanChip'] = chip.key;
      chips.append(item);
    }
    // Ordinary mode words the saved revision as 基于当前稿件, which the revision chip already says.
    if (next.goal.savedForEdits && technicalLayerVisible) chips.append(el('li', 'task-plan-saved', taskPlanSavedLine(next.goal.chips.taskInputRevision)));
    if (next.edit.lastEdit !== null) chips.append(el('li', 'task-plan-edit-record', taskPlanLastEdit(next.edit.lastEdit)));
    section.append(sentence, chips);
    return section;
  }

  /**
   * The plan's key content changed (S72 D8): why, how it is settled, and the diff in the drawer's words.
   * The table is shown and hidden by the bar's 查看计划修订 (S74a A4), which is where the action lives now.
   */
  function driftBlock(drift: NonNullable<TaskPlanProjection['drift']>): HTMLElement {
    const section = el('section', 'attention-note task-plan-drift');
    section.dataset['taskPlanDrift'] = drift.entries.length === 0 ? 'reasons' : 'diff';
    section.append(el('h3', undefined, TASK_PLAN_DRIFT_HEADING));
    for (const reason of drift.reasons) section.append(el('p', undefined, reason));
    section.append(el('p', 'task-plan-drift-resolution', drift.resolution));
    if (drift.entries.length === 0) return section;
    const table = el('table', 'task-plan-drift-table');
    table.id = DRIFT_TABLE_ID;
    table.hidden = !diffShown;
    const head = el('tr');
    for (const column of TASK_PLAN_DRIFT_COLUMNS) {
      const cell = el('th', undefined, column);
      cell.scope = 'col';
      head.append(cell);
    }
    table.append(head);
    for (const entry of drift.entries) {
      const row = el('tr');
      row.dataset['driftField'] = entry.field;
      row.dataset['driftMateriality'] = entry.materiality;
      const cells: ReadonlyArray<readonly [string, string]> = [
        [TASK_PLAN_DRIFT_COLUMNS[0], entry.label],
        [TASK_PLAN_DRIFT_COLUMNS[1], entry.prior],
        [TASK_PLAN_DRIFT_COLUMNS[2], entry.proposed],
        [TASK_PLAN_DRIFT_COLUMNS[3], TASK_PLAN_MATERIALITY_LABELS[entry.materiality]],
      ];
      for (const [column, text] of cells) {
        const cell = el('td', undefined, text);
        cell.dataset['label'] = column;
        row.append(cell);
      }
      table.append(row);
    }
    section.append(table);
    return section;
  }

  function compactBlock(next: TaskPlanProjection): HTMLElement {
    const section = el('section', 'task-plan-compact');
    const rows = el('dl', 'task-plan-rows');
    for (const [term, text] of taskPlanCompactRows(next)) {
      const dt = el('dt', undefined, term);
      const dd = el('dd', undefined, text);
      dd.dataset['taskPlanRow'] = term;
      rows.append(dt, dd);
    }
    const full = control(technicalLayerVisible ? TASK_PLAN_FULL_LINK : TASK_PLAN_FULL_LINK_ORDINARY, 'quiet task-plan-full-link', 'full-link');
    full.addEventListener('click', () => setMode('full', true));
    section.append(...(technicalLayerVisible ? [el('p', 'research-status', next.service.decision)] : []), rows, full);
    return section;
  }

  function listOf(items: ReadonlyArray<string>, className: string): HTMLElement {
    const list = el('ul', className);
    for (const item of items) list.append(el('li', undefined, item));
    return list;
  }

  function planSection(index: number, ...content: ReadonlyArray<HTMLElement>): HTMLElement {
    const section = el('section', 'task-plan-section');
    section.dataset['taskPlanSection'] = String(index + 1);
    const heading = el('h3');
    heading.append(el('span', 'task-plan-section-number', String(index + 1)), TASK_PLAN_SECTIONS[index] ?? '');
    section.append(heading, ...content);
    return section;
  }

  function facts(rows: ReadonlyArray<readonly [string, string | HTMLElement]>): HTMLElement {
    const list = el('dl', 'task-plan-facts');
    for (const [term, value] of rows) {
      const dd = el('dd');
      if (typeof value === 'string') dd.textContent = value;
      else dd.append(value);
      dd.dataset['taskPlanTerm'] = term;
      list.append(el('dt', undefined, term), dd);
    }
    return list;
  }

  function fullBlock(next: TaskPlanProjection): HTMLElement {
    const whole = el('div', 'task-plan-full');
    const steps = el('ol', 'task-plan-steps');
    for (const step of next.steps) {
      const item = el('li');
      item.dataset['taskPlanItem'] = step.id;
      const removed = shownRemoved(next, step.id, step.removed);
      if (removed) item.classList.add('task-plan-item-removed');
      item.append(el('span', 'task-plan-step', step.label), el('span', 'task-plan-step-result', `→ ${step.result}`));
      if (step.removable) item.append(...editControls(next, step.id, step.label, step.removed, removed, 'step'));
      steps.append(item);
    }
    const usage = el('span');
    usage.append(next.service.usage);
    if (next.service.usageIsCeiling) usage.append(` · ${TASK_PLAN_CEILING_NOTE}`);
    const participation = [next.participation.during, ...(next.participation.after === null ? [] : [`${TASK_PLAN_AFTERWARDS}：${next.participation.after}`])];
    const changeReferences = (operation: () => Promise<string>): void => {
      if (plan?.ref !== next.ref || !beginWork()) return;
      const asked = request;
      for (const input of whole.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button, select')) input.disabled = true;
      void operation().then((ref) => {
        if (request?.ref === next.ref && request.bookId === next.bookId) request = { ...request, ref };
      }).catch((error: unknown) => {
        refusal = options.errorMessage(error, '未能更新参考资料。');
      }).finally(() => { options.onRecorded(next.kind, next.bookId, request?.ref ?? undefined); endWork(asked); });
    };
    const references = next.kind === 'review-run' ? reviewPlanReferenceField({ api, bookId: next.bookId, reviewRunId: next.ref, reference: next.scope.reference,
      awaitJob: (job) => options.awaitServiceJob(job, () => undefined), change: changeReferences })
      : next.kind === 'initial-evaluation' || next.kind === 'readers-report' ? evaluationPlanReferenceField({ api, bookId: next.bookId, ref: next.ref, kind: next.kind,
        reference: next.scope.reference, editable: next.state.key === 'ready', awaitJob: (job) => options.awaitServiceJob(job, () => undefined), change: changeReferences }) : null;
    whole.append(
      planSection(0, facts([[TASK_PLAN_GOAL_TERMS[0], next.goal.sentence], [TASK_PLAN_GOAL_TERMS[1], listOf(next.outcomes, 'task-plan-list')]])),
      planSection(1, facts([
        [TASK_PLAN_SCOPE_TERMS[0], next.scope.process],
        [TASK_PLAN_SCOPE_TERMS[1], references ?? (next.scope.reference.length === 0 ? TASK_PLAN_NO_REFERENCE : listOf(next.scope.reference, 'task-plan-list'))],
        [TASK_PLAN_SCOPE_TERMS[2], next.scope.send],
        // What is not read is an invariant row, kept for the developer layer (Issue #1431 item 38).
        ...(technicalLayerVisible ? [[TASK_PLAN_SCOPE_TERMS[3], next.scope.notRead] as const] : []),
      ])),
      planSection(2, steps, ...assuranceBlock(next)),
      planSection(3, listOf(participation, 'task-plan-list task-plan-participation')),
      planSection(4, facts([
        ...(!technicalLayerVisible ? [
          ['预计', next.estimate?.sentence ?? '用时暂无可靠估计。'] as const,
        ] : [
        [TASK_PLAN_SERVICE_TERMS[0], next.service.role],
        [TASK_PLAN_SERVICE_TERMS[1], next.service.provider],
        [TASK_PLAN_SERVICE_TERMS[2], next.service.decision],
        [TASK_PLAN_SERVICE_TERMS[3], next.service.send],
        [TASK_PLAN_SERVICE_TERMS[4], next.service.sendCategory],
        [TASK_PLAN_SERVICE_TERMS[5], usage],
        [TASK_PLAN_SERVICE_TERMS[6], next.service.duration],
        [TASK_PLAN_SERVICE_TERMS[7], next.service.budgetCeiling],
        [TASK_PLAN_SERVICE_TERMS[8], next.service.accountLimit],
        ] as const),
      ]), ...(technicalLayerVisible ? budgetBlock(next) : [])),
      // 会得到 / 不会做 repeats the goal's outcomes beside an invariant: the technical layer's alone (Issue #1413 cluster 4, #1431 item 38).
      ...(technicalLayerVisible ? [planSection(5, facts([
        [TASK_PLAN_RESULT_TERMS[0], listOf(next.outcomes, 'task-plan-list')],
        [TASK_PLAN_RESULT_TERMS[1], listOf(next.notDo.editorial, 'task-plan-list task-plan-not-do')],
      ]))] : []),
      boundaryBlock(next),
      defaultRuleBlock(next),
      technicalBlock(next),
    );
    return whole;
  }

  function boundaryBlock(next: TaskPlanProjection): HTMLElement {
    const section = el('section', 'task-plan-boundary');
    const adaptable = el('div', 'task-plan-boundary-column');
    adaptable.dataset['taskPlanBoundary'] = 'adaptable';
    const adaptations = el('ul', 'task-plan-list');
    // An adaptation moved into 先问你 (Issue #422, S76d) stands in the right column, where the editor sees it asked first.
    const asked: HTMLElement[] = [];
    for (const entry of next.boundary.adaptable) {
      // Ordinary mode lists only what the editor can choose (Issue #1431 item 39); the boundary model is the developer layer's.
      if (!technicalLayerVisible && !(entry.removable || entry.movable)) continue;
      const item = el('li');
      item.dataset['taskPlanItem'] = entry.id;
      const committed = committedEdit(entry);
      const shown = shownEdit(next, entry.id, committed);
      if (shown === 'removed') item.classList.add('task-plan-item-removed');
      item.append(el('span', 'task-plan-adaptation', serviceWords(entry.label)));
      if (entry.removable || entry.movable) item.append(...adaptationControls(next, entry, committed, shown));
      if (shown === 'ask-first') asked.push(item);
      else adaptations.append(item);
    }
    if (technicalLayerVisible && (next.boundary.adaptable.length === 0 || adaptations.childElementCount === 0)) adaptations.append(el('li', undefined, TASK_PLAN_NO_ADAPTATION));
    adaptable.append(el('h4', undefined, TASK_PLAN_BOUNDARY_COLUMNS[0]), adaptations);
    const askFirst = el('div', 'task-plan-boundary-column');
    askFirst.dataset['taskPlanBoundary'] = 'ask-first';
    const locked = el('ul', 'task-plan-list task-plan-locked');
    for (const item of technicalLayerVisible ? next.boundary.askFirst : []) {
      const entry = el('li');
      entry.append(el('span', 'task-plan-lock', TASK_PLAN_LOCKED), item);
      locked.append(entry);
    }
    const movedIn = el('ul', 'task-plan-list task-plan-asked');
    movedIn.append(...asked);
    const askFirstHeading = el('h4', undefined, TASK_PLAN_BOUNDARY_COLUMNS[1]);
    if (next.edit.editable && next.boundary.adaptable.some((entry) => entry.movable)) {
      askFirstHeading.append(' · ', el('span', 'task-plan-edit-note', TASK_PLAN_EDIT_ASK_FIRST_NOTE));
    }
    askFirst.append(askFirstHeading, ...(asked.length === 0 ? [] : [movedIn]), locked);
    if (technicalLayerVisible) section.append(adaptable, askFirst);
    else {
      if (adaptations.childElementCount > 0) section.append(adaptable);
      if (asked.length > 0) section.append(askFirst);
      section.hidden = section.childElementCount === 0;
    }
    return section;
  }

  /** 快速开始后 (S75 D5): which rule version started this Task, quietly, with the way to the rule. */
  function quickStartedBlock(startedBy: NonNullable<TaskPlanProjection['defaultRule']['startedBy']>): HTMLElement {
    const notice = el('div', 'task-plan-quick-started');
    notice.dataset['taskPlanQuickStarted'] = startedBy.ruleVersionId;
    const view = control(`${taskPlanQuickStarted(startedBy.name)} · ${TASK_PLAN_VIEW_RULES}`, 'quiet', 'view-rules');
    view.addEventListener('click', () => options.openRules());
    notice.append(view);
    return notice;
  }

  /**
   * `设为快速开始默认` (AUTH-009, TASK-019; Issue #421, #1410 item 19): on a plan a rule may come from it sets the rule in one
   * click, what the rule binds one disclosure away; on any other plan it is shown, disabled, with the reason. The Book's rule for the plan's pattern is named beside it, in force or turned off.
   */
  function defaultRuleBlock(next: TaskPlanProjection): HTMLElement {
    const rule = next.defaultRule;
    const section = el('section', 'task-plan-default-rule');
    const row = el('div', 'button-row');
    section.dataset['taskPlanDefaultRule'] = rule.canSet ? 'offered' : 'unavailable';
    if (rule.current !== null) {
      const line = el('span', 'task-plan-default-rule-current', taskPlanDefaultRuleCurrent(rule.current));
      line.dataset['defaultRuleState'] = rule.current.state;
      row.append(line);
    }
    if (!rule.canSet || rule.planEnvelopeDigest === null) {
      row.append(unavailable(TASK_PLAN_DEFAULT_RULE, 'default-rule', serviceWords(rule.reason) ?? TASK_PLAN_DEFAULT_RULE_FAILED));
      section.append(row);
      return section;
    }
    // One click sets the rule (Issue #1410 item 10/19): what it binds stays one disclosure away, never a second confirmation.
    const open = control(TASK_PLAN_DEFAULT_RULE, 'secondary', 'default-rule');
    const binds = el('dl', 'task-plan-facts task-plan-default-rule-binds');
    for (const row of rule.binds) {
      const value = el('dd', undefined, serviceWords(row.value));
      value.dataset['defaultRuleBind'] = row.label;
      binds.append(el('dt', undefined, row.label), value);
    }
    const detail = el('details', 'task-plan-default-rule-detail');
    detail.append(el('summary', undefined, taskPlanDefaultRuleHeading()), el('p', 'field-note', taskPlanDefaultRuleLead(next.kind)), binds);
    open.addEventListener('click', () => void setDefaultRule());
    if (working) open.disabled = true;
    row.append(open);
    section.append(row, detail);
    return section;
  }

  /** `设为默认`: the rule is set from exactly the plan on show, and every surface of the kind reads it again. */
  async function setDefaultRule(): Promise<void> {
    const current = plan;
    const asked = request;
    const planEnvelopeDigest = current?.defaultRule.planEnvelopeDigest ?? null;
    if (current === null || planEnvelopeDigest === null || !beginWork()) return;
    for (const button of body.querySelectorAll<HTMLButtonElement>('.task-plan-default-rule button')) button.disabled = true;
    options.setStatus('正在设为快速开始默认…', 'busy');
    try {
      const rule = await api.setDefaultExecutionRule({ taskIntentId: current.ref, planEnvelopeDigest });
      options.setStatus(taskPlanDefaultRuleSet(rule.name), 'success');
      options.onRecorded(current.kind, current.bookId, current.ref);
    } catch (error) {
      refusal = options.errorMessage(error, TASK_PLAN_DEFAULT_RULE_FAILED);
      options.setStatus(refusal, 'error');
    } finally {
      endWork(asked);
    }
  }

  function technicalBlock(next: TaskPlanProjection): HTMLElement {
    const rows: HTMLElement[] = [];
    for (const [index, row] of next.technical.entries()) {
      const value = el('dd', 'technical-identity', row.value);
      value.dataset['taskPlanTechnical'] = row.key;
      const more = pageControl(next, `technical.${index}.value`, row.label);
      rows.push(el('dt', undefined, row.label), value);
      if (more !== null) {
        const action = el('dd');
        action.append(more);
        rows.push(el('dt'), action);
      }
    }
    const notDo = el('dd', 'technical-identity', next.notDo.technical.join('；'));
    notDo.dataset['taskPlanTechnical'] = 'not-do';
    rows.push(el('dt', undefined, TASK_PLAN_TECHNICAL_NOT_DO), notDo);
    const disclosure = options.technicalDetails('task-plan-technical-facts', ...rows);
    disclosure.classList.add('task-plan-technical');
    disclosure.querySelector('summary')?.setAttribute('data-task-drawer-control', 'technical');
    return disclosure;
  }

  function pageControl(next: TaskPlanProjection, path: string, name: string): HTMLButtonElement | null {
    const meta = next.listPages?.[path];
    if (meta === undefined || meta.nextOrdinal === null) return null;
    const button = control(taskPageMore(name, meta.shown, meta.total), 'secondary', `page-${path.replaceAll('.', '-')}`);
    button.disabled = working || interrupted;
    button.addEventListener('click', () => {
      if (plan !== next) return;
      const focused = document.activeElement === button;
      button.disabled = true;
      clearPoll();
      ticket += 1;
      void api.getTaskPlanPage({ kind: next.kind, ref: next.ref, path, afterOrdinal: meta.nextOrdinal!, digest: meta.digest }).then((page) => {
        if (plan !== next || root.hidden) return;
        if (page.path !== path) throw new Error(TASK_PAGE_FAILED);
        // Disabling a focused button blurs it. Restore only if the editor has not moved focus elsewhere.
        const restoreFocus = focused && (document.activeElement === document.body || document.activeElement === button);
        const appended = appendTaskPlanPage(next, page);
        paint(appended, true);
        if (restoreFocus && path === 'runControl.cancel.impact') {
          const target = appended.listPages?.[path]?.nextOrdinal === null ? 'cancel-impact' : 'page-runControl-cancel-impact';
          bar.querySelector<HTMLElement>(`[data-task-drawer-control="${target}"]`)?.focus();
        }
      }).catch((error: unknown) => {
        if (plan !== next || root.hidden) return;
        button.disabled = false;
        if (focused && path === 'runControl.cancel.impact' && document.activeElement === document.body) button.focus();
        options.setStatus(options.errorMessage(error, TASK_PAGE_FAILED), 'error');
        schedulePoll(next);
      });
    });
    return button;
  }

  // ---- the authorization bar (Issue #420, S74a) -------------------------------------------------------

  /**
   * §6 常驻授权条: the plan's summary line, AUTH-003's statement and what this state offers (`taskBarView`),
   * with a refused start's reason beside the actions until the next attempt. Once the Task has started, the
   * same region states the Run and leads to its surface, and offers nothing that would start it again.
   */
  function paintBar(next: TaskPlanProjection): void {
    const view = taskBarView(next, pendingEdits(next));
    const redoing = redoPending !== null && redoPending.ref === next.ref && next.state.key === 'cancelling';
    bar.hidden = false;
    bar.dataset['taskBar'] = view.readiness;
    const parts: HTMLElement[] = [];
    // The pill in the header says the state and the status card the Task's summary; ordinary mode says neither a second time beside
    // the actions (Issue #1527).
    if (technicalLayerVisible && view.status !== null) {
      const status = el('p', 'state-term task-bar-status', view.status);
      status.dataset['pillTone'] = TASK_PLAN_STATE_PILLS[next.state.key].tone;
      status.dataset['busy'] = pill.dataset['busy'] ?? 'false';
      status.setAttribute('role', 'status');
      status.tabIndex = -1;
      parts.push(status);
    } else if (technicalLayerVisible) {
      const state = el('span', 'state-term task-bar-state', stateWords(next.state));
      state.dataset['pillTone'] = TASK_PLAN_STATE_PILLS[next.state.key].tone;
      parts.push(state);
    }
    if (technicalLayerVisible) parts.push(el('p', 'task-bar-summary', view.summary));
    if (view.statement !== null) parts.push(el('p', 'task-bar-statement', technicalLayerVisible ? view.statement : TASK_BAR_PRODUCTION_STATEMENT));
    let noteId: string | null = null;
    if (view.note !== null) {
      const note = el('p', 'task-bar-note', redoing ? TASK_BAR_REDOING_NOTE : view.note);
      note.dataset['taskBarNote'] = view.readiness;
      noteId = uid('bar-note');
      note.id = noteId;
      parts.push(note);
    }
    if (refusal !== null) {
      const refused = el('p', 'task-bar-refusal', refusal);
      refused.setAttribute('role', 'alert');
      parts.push(refused);
    }
    const actions = el('div', 'task-bar-actions');
    for (const action of view.actions) actions.append(barAction(action, noteId));
    const startAction = view.actions.find((action) => action.name === 'start' || action.name === 'start-when-online');
    let timing: HTMLSelectElement | null = null;
    // J-03's fixed Task only records its authorization and never dispatches: it has nothing to start when idle.
    if (startAction !== undefined && startAction.disabledReason === null && next.kind !== 'fixed-task' &&
        (next.start.readiness === 'ready' || next.start.readiness === 'offline')) {
      timing = el('select');
      timing.setAttribute('aria-label', TASK_BAR_START_WHEN_LABEL);
      timing.dataset['taskStartWhen'] = '';
      for (const [value, label] of TASK_BAR_START_WHEN_OPTIONS) {
        const option = el('option', undefined, label); option.value = value; option.selected = value === startWhen;
        timing.append(option);
      }
      const chosen = timing;
      timing.addEventListener('change', () => { startWhen = chosen.value === 'idle' ? 'idle' : 'now'; });
      actions.prepend(timing);
    }
    if (next.ref === preparedRedoRef && next.edit.editable && next.edit.budget !== null) {
      const ceiling = budgetBuffers.get(editKey(next)) ?? next.edit.budget.ceiling;
      const budget = launchBudgetControl(ceiling === 'unset' ? null : ceiling.maxTotalTokens);
      budget.disabled = !next.edit.budget.settable || working || interrupted;
      budget.addEventListener('change', () => {
        const value: RunBudgetCeilingState = budget.value === '' ? 'unset' : { kind: 'tokens', maxTotalTokens: Number(budget.value) };
        if (sameCeiling(value, next.edit.budget!.ceiling)) budgetBuffers.delete(editKey(next));
        else budgetBuffers.set(editKey(next), value);
      });
      const row = el('label', undefined, '本次用量'); row.append(budget, el('small', undefined, '达到上限后暂停，可调整后重新开始。'));
      if (!next.edit.budget.settable && next.edit.budget.reason !== null) row.append(el('p', 'task-launch-budget-reason', technicalWords(next.edit.budget.reason, next.edit.budget.reason.replace('开发者实时启动参数', '启动设置').replaceAll('预算上限', '用量上限'))));
      const optionRows = el('div', 'task-launch-option-rows'); optionRows.append(row);
      // The plain bar's start-time choice, the same select, among the redo's options.
      if (timing !== null) { const timingRow = el('label', undefined, TASK_BAR_START_WHEN_LABEL); timingRow.append(timing); optionRows.append(timingRow); }
      // Offline, the redo records its start to wait for the connection, as the plain bar's 联网后开始任务 does.
      const offline = next.start.readiness === 'offline';
      const begin = control(offline ? TASK_BAR_START_WHEN_ONLINE : '开始任务', 'primary', offline ? 'start-when-online' : 'start');
      begin.disabled = working || interrupted || !['ready', 'offline', 'record-only', 'no-route'].includes(next.start.readiness);
      begin.addEventListener('click', () => { if (pendingEdits(next) > 0) void updatePlan(true, true); else if (offline) void startWhenOnline(); else void start(); });
      // The fixed 「沿用本次计划的模型与思考强度」 line is retired (Issue #1680): the plan says its model where it states one.
      const model = el('span', 'task-launch-retained-model', modelEffortWords(next.work?.finished?.modelLabel ?? ''));
      const preview = el('div'); preview.append(el('p', undefined, next.scope.process), el('p', undefined, next.scope.send), listOf(next.steps.map(step => step.label), 'task-plan-list'));
      parts.push(createLaunchBarPresentation(model, begin, { title: '选项', content: optionRows }, preview));
      // 更新计划 stays beside the start, which itself revises then starts (保存并开始): the edited plan can be saved without starting.
      for (const action of view.actions.filter(action => !['start', 'start-when-online', 'update-and-start'].includes(action.name))) parts.push(barAction(action, noteId));
    } else parts.push(actions);

    const run = next.runControl;
    if (run?.outcomeUnknown?.units.length && unconfirmedShown) parts.push(unconfirmedBlock(run.outcomeUnknown.units));
    if (cancelConfirmShown && (run?.cancel.reason === null || betweenReviewCategories(next))) parts.push(cancelImpactBlock(run));
    if (next.redo !== null && next.redo.summary.length > 0 && redoConfirmShown) parts.push(redoSummaryBlock(next.redo));
    bar.replaceChildren(...parts);
    if (working) for (const button of bar.querySelectorAll<HTMLButtonElement>('button')) button.disabled = true;
  }

  function barAction(action: TaskBarAction, noteId: string | null): HTMLElement {
    if (action.disabledReason !== null) {
      // The start that waits for a connection says why in the note beside it; the others carry their own reason.
      if (action.name === 'start' && noteId !== null) {
        const start = control(action.label, action.tone, action.name);
        start.disabled = true;
        start.setAttribute('aria-describedby', noteId);
        return start;
      }
      return unavailable(action.label, action.name, action.disabledReason, action.tone);
    }
    const button = control(action.label, action.tone, action.name);
    switch (action.name) {
      case 'start':
        button.addEventListener('click', () => void start());
        break;
      case 'start-when-online':
        button.addEventListener('click', () => void startWhenOnline());
        break;
      case 'cancel-wait':
        button.addEventListener('click', () => void cancelWait());
        break;
      // 暂停 is one click and needs no confirmation (CTRL-001, CTRL-004); 续行 goes on after the service revalidates.
      case 'pause':
        button.addEventListener('click', () => void pauseRun());
        break;
      case 'resume':
        button.addEventListener('click', () => void resumeRun());
        break;
      // 取消任务 records nothing: it opens the Cancellation Impact Summary, whose confirmation does (CTRL-004).
      case 'cancel-run':
        button.setAttribute('aria-controls', CANCEL_IMPACT_ID);
        button.setAttribute('aria-expanded', cancelConfirmShown ? 'true' : 'false');
        button.addEventListener('click', () => {
          cancelConfirmShown = !cancelConfirmShown;
          if (plan !== null) paintBar(plan);
          bar.querySelector<HTMLElement>(cancelConfirmShown ? `#${CANCEL_IMPACT_ID} h4` : '[data-task-drawer-control="cancel-run"]')?.focus();
        });
        break;
      // 查看未确认的部分 (Issue #51, S16c): opens the list of unconfirmed ranges beside the bar; it sends and records nothing.
      case 'view-unconfirmed':
        button.setAttribute('aria-controls', UNCONFIRMED_ID);
        button.setAttribute('aria-expanded', unconfirmedShown ? 'true' : 'false');
        button.addEventListener('click', () => {
          unconfirmedShown = !unconfirmedShown;
          if (plan !== null) paintBar(plan);
          bar.querySelector<HTMLElement>(unconfirmedShown ? `#${UNCONFIRMED_ID} h4` : '[data-task-drawer-control="view-unconfirmed"]')?.focus();
        });
        break;
      case 'reconfirm-plan':
        button.addEventListener('click', () => void reconfirm());
        break;
      case 'reconfirm-and-start':
        button.addEventListener('click', () => void reconfirm(true));
        break;
      case 'view-plan-revision':
        button.setAttribute('aria-controls', DRIFT_TABLE_ID);
        button.setAttribute('aria-expanded', diffShown ? 'true' : 'false');
        button.addEventListener('click', () => {
          diffShown = !diffShown;
          const table = body.querySelector<HTMLElement>(`#${DRIFT_TABLE_ID}`);
          if (table) table.hidden = !diffShown;
          button.setAttribute('aria-expanded', diffShown ? 'true' : 'false');
          if (diffShown) table?.scrollIntoView({ block: 'nearest' });
        });
        break;
      case 'connect':
        button.addEventListener('click', () => options.openConnectionSettings());
        break;
      case 'save-draft':
        button.addEventListener('click', () => {
          options.setStatus(TASK_BAR_SAVED, 'success');
          surface.close(true);
        });
        break;
      case 'run-link':
        button.addEventListener('click', () => {
          if (plan !== null) options.openRunSurface(plan);
        });
        break;
      // 改计划重做 (Issue #422, S76c): a stopped Run opens its summary first; a Run already cancelled is redone at once.
      case 'redo':
        // 重新开始… (Issue #1680): the plan's relaunch, wherever it offers one; else the legacy redo of a plan with no recipe.
        if (plan?.relaunch != null) {
          const current = plan;
          button.addEventListener('click', () => openRelaunch(current));
        } else if ((plan?.redo?.summary.length ?? 0) > 0) {
          button.setAttribute('aria-controls', REDO_SUMMARY_ID);
          button.setAttribute('aria-expanded', redoConfirmShown ? 'true' : 'false');
          button.addEventListener('click', () => {
            redoConfirmShown = !redoConfirmShown;
            if (redoConfirmShown) cancelConfirmShown = false;
            if (plan !== null) paintBar(plan);
            bar.querySelector<HTMLElement>(redoConfirmShown ? `#${REDO_SUMMARY_ID} h4` : '[data-task-drawer-control="redo"]')?.focus();
          });
        } else {
          button.addEventListener('click', () => void redoNow());
        }
        break;
      // 需要重新确认计划 (Issue #536; OFF-008): the new plan for the same goal and range, opened to be read and started.
      case 'reprepare':
        button.addEventListener('click', () => void reprepareNow());
        break;
      // 返回修改 (Issue #419): the plan's editing — 完整, focused on the first thing that can change.
      case 'revise':
        button.addEventListener('click', () => {
          if (mode !== 'full') setMode('full', false);
          body.querySelector<HTMLElement>('[data-task-plan-edit]:not(:disabled)')?.focus();
        });
        break;
      case 'update-plan':
        button.addEventListener('click', () => void updatePlan());
        break;
      case 'update-and-start':
        button.addEventListener('click', () => void updatePlan(true));
        break;
      case 'discard-edits':
        button.addEventListener('click', () => {
          if (plan === null || working) return;
          editBuffers.delete(editKey(plan));
          budgetBuffers.delete(editKey(plan));
          assuranceBuffers.delete(editKey(plan));
          budgetForm = null;
          focusBar = true;
          paint(plan, true);
        });
        break;
    }
    return button;
  }

  // ---- the editable plan (Issue #419, plan slice S73; §6 可编辑, V2-UX-PLAN-011) -------------------------------

  function editKey(next: TaskPlanProjection): string {
    return `${next.kind}:${next.ref}`;
  }

  /** An item as the version shown has it: a step kept or left out; an adaptation allowed, withheld or asked first. */
  function committedEdit(entry: { removed: boolean; askFirst?: boolean }): ItemEdit {
    return entry.askFirst === true ? 'ask-first' : entry.removed ? 'removed' : 'kept';
  }

  /** An item as the editor now sees it: their pending edit where they made one, else the version shown. */
  function shownEdit(next: TaskPlanProjection, id: string, committed: ItemEdit): ItemEdit {
    return editBuffers.get(editKey(next))?.get(id) ?? committed;
  }

  function shownRemoved(next: TaskPlanProjection, id: string, committed: boolean): boolean {
    return shownEdit(next, id, committed ? 'removed' : 'kept') === 'removed';
  }

  /**
   * How many changes the editor has made and not yet made the plan. An intention the version shown already holds is
   * no pending edit — a version 更新计划 wrote clears it — and a started Task keeps none.
   */
  function pendingEdits(next: TaskPlanProjection): number {
    const key = editKey(next);
    if (next.start.readiness === 'started') {
      editBuffers.delete(key);
      budgetBuffers.delete(key);
      assuranceBuffers.delete(key);
      if (budgetForm?.key === key) budgetForm = null;
      return 0;
    }
    let count = 0;
    const buffer = editBuffers.get(key);
    if (buffer !== undefined) {
      const committed = new Map<string, ItemEdit>([
        ...next.steps.filter((step) => step.removable).map((step) => [step.id, committedEdit(step)] as const),
        ...next.boundary.adaptable.filter((entry) => entry.removable || entry.movable).map((entry) => [entry.id, committedEdit(entry)] as const),
      ]);
      for (const [id, state] of buffer) {
        if (committed.get(id) === undefined || committed.get(id) === state) buffer.delete(id);
      }
      if (buffer.size === 0) editBuffers.delete(key);
      count += buffer.size;
    }
    // The level is one change (Issue #901), gone once the version shown holds it.
    const level = assuranceBuffers.get(key);
    if (level !== undefined) {
      if (next.edit.assurance === undefined || level === next.edit.assurance.level) assuranceBuffers.delete(key);
      else count += 1;
    }
    // The ceiling is one change (Issue #51, S16a), gone once the version shown holds it. Like the other edits it waits
    // through a key-content change for the version 重新确认计划 writes.
    const ceiling = budgetBuffers.get(key);
    if (ceiling !== undefined) {
      if (next.edit.budget === null || sameCeiling(ceiling, next.edit.budget.ceiling)) budgetBuffers.delete(key);
      else count += 1;
    }
    return count;
  }

  /** One item's edit, kept until 更新计划 or 撤销修改; focus stays on the item, now on its other control. */
  function setItemEdit(next: TaskPlanProjection, id: string, committed: ItemEdit, state: ItemEdit): void {
    // The plan on show, which a read may have replaced since this control was drawn; never another Task's.
    if (plan === null || editKey(plan) !== editKey(next) || working || interrupted || !plan.edit.editable) return;
    const key = editKey(plan);
    const buffer = editBuffers.get(key) ?? new Map<string, ItemEdit>();
    if (state === committed) buffer.delete(id);
    else buffer.set(id, state);
    if (buffer.size === 0) editBuffers.delete(key);
    else editBuffers.set(key, buffer);
    paint(plan, true);
    body.querySelector<HTMLElement>(`[data-task-plan-item="${id}"] [data-task-plan-edit]`)?.focus();
  }

  /**
   * An editable item's mark and control (PLAN-011): left out, it says so beside 你改的 with 恢复; kept, it offers `×`,
   * whose glyph is drawn by the style sheet so the item's words stay the only text it holds. A plan that takes no edit
   * shows the mark and no control.
   */
  function editControls(next: TaskPlanProjection, id: string, label: string, committed: boolean, removed: boolean, kind: 'step' | 'adaptation'): HTMLElement[] {
    const parts: HTMLElement[] = [];
    if (removed) {
      parts.push(el('span', 'task-plan-edit-tag', `${TASK_PLAN_EDIT_TAG} · ${kind === 'step' ? TASK_PLAN_EDIT_STEP_REMOVED : TASK_PLAN_EDIT_ADAPTATION_WITHDRAWN}`));
    }
    if (!next.edit.editable) return parts;
    const button = createButton();
    button.type = 'button';
    button.dataset['taskPlanEdit'] = removed ? 'restore' : 'remove';
    if (removed) {
      button.className = 'btn ' + ('quiet task-plan-edit-restore');
      button.textContent = TASK_PLAN_EDIT_RESTORE;
    } else {
      const name = kind === 'step' ? taskPlanEditRemoveStep(label) : taskPlanEditWithdraw(label);
      button.className = 'btn ' + ('quiet task-plan-edit-remove');
      button.setAttribute('aria-label', name);
      button.title = name;
    }
    button.addEventListener('click', () => setItemEdit(next, id, committed ? 'removed' : 'kept', removed ? 'kept' : 'removed'));
    parts.push(button);
    return parts;
  }

  /**
   * An adaptation's mark and controls (PLAN-011, PLAN-012): allowed, it offers `×` (= 不允许) and 先问你; withheld or
   * asked first, it says so beside 你改的 with 恢复. A plan that takes no edit shows the mark and no control.
   */
  function adaptationControls(next: TaskPlanProjection, entry: TaskPlanProjection['boundary']['adaptable'][number], committed: ItemEdit, shown: ItemEdit): HTMLElement[] {
    const parts: HTMLElement[] = [];
    if (shown !== 'kept') {
      parts.push(el('span', 'task-plan-edit-tag', `${TASK_PLAN_EDIT_TAG} · ${shown === 'removed' ? TASK_PLAN_EDIT_ADAPTATION_WITHDRAWN : TASK_PLAN_EDIT_ADAPTATION_ASK_FIRST}`));
    }
    if (!next.edit.editable) return parts;
    if (shown !== 'kept') {
      const restore = createButton();
      restore.type = 'button';
      restore.dataset['taskPlanEdit'] = 'restore';
      restore.className = 'btn ' + ('quiet task-plan-edit-restore');
      restore.textContent = TASK_PLAN_EDIT_RESTORE;
      restore.addEventListener('click', () => setItemEdit(next, entry.id, committed, 'kept'));
      parts.push(restore);
      return parts;
    }
    if (entry.removable) {
      const name = taskPlanEditWithdraw(entry.label);
      const remove = createButton();
      remove.type = 'button';
      remove.dataset['taskPlanEdit'] = 'remove';
      remove.className = 'btn ' + ('quiet task-plan-edit-remove');
      remove.setAttribute('aria-label', name);
      remove.title = name;
      remove.addEventListener('click', () => setItemEdit(next, entry.id, committed, 'removed'));
      parts.push(remove);
    }
    if (entry.movable) {
      const move = createButton();
      move.type = 'button';
      move.dataset['taskPlanEdit'] = 'ask-first';
      // Its words are the style sheet's, as `×`'s glyph is, so the item's text stays the adaptation's own words; the
      // name says what it does.
      move.className = 'btn ' + ('quiet task-plan-edit-ask-first');
      move.setAttribute('aria-label', taskPlanEditAskFirst(entry.label));
      move.title = taskPlanEditAskFirst(entry.label);
      move.addEventListener('click', () => setItemEdit(next, entry.id, committed, 'ask-first'));
      parts.push(move);
    }
    return parts;
  }

  // ---- 设置上限… (Issue #51, plan slice S16a; §6 ⑤, V2-UX-MODEL-013, MODEL-015) ----------------------------------------

  function sameCeiling(left: RunBudgetCeilingState, right: RunBudgetCeilingState): boolean {
    return left === 'unset' || right === 'unset' ? left === right : left.maxTotalTokens === right.maxTotalTokens;
  }

  /**
   * The ceiling as the editor now sees it: theirs not yet made the plan, else the version's. None where the launch sets it
   * (developer-live), since the plan's edit never names that one.
   */
  function shownCeiling(next: TaskPlanProjection): RunBudgetCeilingState {
    const budget = next.edit.budget;
    if (budget === null || (!budget.settable && next.edit.editable)) return 'unset';
    return budgetBuffers.get(editKey(next)) ?? budget.ceiling;
  }

  /**
   * Section ⑤'s ceiling (MODEL-013, MODEL-015): what any ceiling leaves to the model service's own account; the editor's
   * ceiling not yet made the plan, beside 你改的 with 恢复; and 设置上限… — with 去掉上限 once there is one — whose form takes a
   * whole count of tokens. A plan that takes no edit shows the note alone, and one whose launch sets the ceiling says why.
   */
  function budgetBlock(next: TaskPlanProjection): HTMLElement[] {
    const budget = next.edit.budget;
    if (budget === null) return [];
    const key = editKey(next);
    const block = el('div', 'task-plan-budget');
    block.dataset['taskPlanBudget'] = 'ceiling';
    block.append(el('p', 'field-note task-plan-budget-note', TASK_PLAN_BUDGET_NOTE));
    const pending = budgetBuffers.get(key);
    if (pending !== undefined) {
      const line = el('p', 'task-plan-budget-edited');
      line.append(el('span', 'task-plan-edit-tag', `${TASK_PLAN_EDIT_TAG} · ${taskPlanBudgetEdited(pending)}`));
      if (next.edit.editable) {
        const restore = createButton();
        restore.type = 'button';
        restore.dataset['taskPlanEdit'] = 'budget-restore';
        restore.className = 'btn ' + ('quiet task-plan-edit-restore');
        restore.textContent = TASK_PLAN_EDIT_RESTORE;
        restore.addEventListener('click', () => setBudget(next, undefined));
        line.append(restore);
      }
      block.append(line);
    }
    if (!next.edit.editable) return [block];
    if (!budget.settable) {
      block.append(unavailable(TASK_PLAN_BUDGET_SET, 'budget', budget.reason ?? ''));
      return [block];
    }
    const open = budgetForm !== null && budgetForm.key === key;
    const actions = el('div', 'task-plan-budget-actions');
    const set = createButton();
    set.type = 'button';
    set.className = 'btn ' + ('quiet task-plan-budget-set');
    set.dataset['taskPlanEdit'] = 'budget';
    set.textContent = TASK_PLAN_BUDGET_SET;
    set.setAttribute('aria-expanded', open ? 'true' : 'false');
    set.addEventListener('click', () => {
      if (plan === null || editKey(plan) !== key || working || interrupted) return;
      budgetForm = open ? null : { key, draft: '', error: null };
      paint(plan, true);
      body.querySelector<HTMLElement>(open ? '[data-task-plan-edit="budget"]' : '[data-task-drawer-control="budget-input"]')?.focus();
    });
    actions.append(set);
    if (shownCeiling(next) !== 'unset') {
      const remove = createButton();
      remove.type = 'button';
      remove.className = 'btn ' + ('quiet task-plan-budget-remove');
      remove.dataset['taskPlanEdit'] = 'budget-remove';
      remove.textContent = TASK_PLAN_BUDGET_REMOVE;
      remove.addEventListener('click', () => setBudget(next, 'unset'));
      actions.append(remove);
    }
    block.append(actions);
    if (open && budgetForm !== null) block.append(budgetFormBlock(next, budgetForm));
    return [block];
  }

  /**
   * 证据保证级别 (Issue #901; EASSURE-001, EASSURE-008): the three levels of a 事实核查 Task as one radio group, each with its
   * consequence; a level below the policy minimum disabled with the requirement said beside it. A choice waits, like the other
   * edits, for 更新计划; nothing is shown for any other kind.
   */
  function assuranceBlock(next: TaskPlanProjection): HTMLElement[] {
    const assurance = next.edit.assurance;
    if (assurance === undefined) return [];
    const key = editKey(next);
    const shown = assuranceBuffers.get(key) ?? assurance.level;
    const block = el('fieldset', 'task-plan-assurance');
    block.dataset['taskPlanAssurance'] = shown;
    const legend = el('legend', undefined, `${TASK_PLAN_ASSURANCE_HEADING} · ${TASK_PLAN_ASSURANCE_NOTE}`);
    if (!assurance.settable && assurance.reason !== null) legend.append(' · ', assurance.reason);
    block.append(legend);
    const name = uid('assurance');
    for (const option of assurance.options) {
      const label = el('label', 'task-plan-assurance-option');
      const input = el('input');
      input.type = 'radio';
      input.name = name;
      input.value = option.level;
      input.checked = option.level === shown;
      input.disabled = !next.edit.editable || !assurance.settable || option.disabled || working || interrupted;
      input.dataset['taskPlanEdit'] = `assurance:${option.level}`;
      input.addEventListener('change', () => {
        if (plan === null || editKey(plan) !== key || working || interrupted) return;
        if (option.level === assurance.level) assuranceBuffers.delete(key);
        else assuranceBuffers.set(key, option.level);
        paint(plan, true);
        body.querySelector<HTMLElement>(`[data-task-plan-edit="assurance:${option.level}"]`)?.focus();
      });
      const text = el('span', 'task-plan-assurance-text');
      const consequence = [option.consequence, option.requirement].filter((line): line is string => line !== null)
        .map((line) => line.replace(/。$/u, '')).join('；');
      text.append(el('strong', undefined, option.label), ' · ', el('span', 'task-plan-assurance-consequence', `${consequence}。`));
      label.append(input, text);
      block.append(label);
    }
    const pending = assuranceBuffers.get(key);
    if (pending !== undefined) {
      const chosen = assurance.options.find((option) => option.level === pending);
      block.append(el('p', 'task-plan-assurance-edited', `${TASK_PLAN_EDIT_TAG} · ${taskPlanAssuranceEdited(chosen?.label ?? pending)}`));
    }
    return [block];
  }

  /**
   * The ceiling's form: one labelled field for a whole count of tokens, what the ceiling does, and why a value was not
   * taken. Enter sets it (never mid-composition), Escape closes the form and not the drawer; what is typed survives a repaint.
   */
  function budgetFormBlock(next: TaskPlanProjection, form: { key: string; draft: string; error: string | null }): HTMLElement {
    const group = el('div', 'task-plan-budget-form');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', TASK_PLAN_BUDGET_SET);
    const input = el('input', 'task-plan-budget-input');
    input.type = 'text';
    input.inputMode = 'numeric';
    input.autocomplete = 'off';
    input.id = uid('budget-input');
    input.dataset['taskDrawerControl'] = 'budget-input';
    input.value = form.draft;
    const label = el('label', undefined, `${TASK_PLAN_BUDGET_INPUT} · ${TASK_PLAN_BUDGET_HINT}`);
    label.htmlFor = input.id;
    input.setAttribute('aria-label', `${TASK_PLAN_BUDGET_INPUT} · ${TASK_PLAN_BUDGET_HINT}`);
    const described: string[] = [];
    const error = form.error === null ? null : el('span', 'task-plan-budget-error', form.error);
    if (error !== null) {
      error.id = uid('budget-error');
      error.setAttribute('role', 'alert');
      described.push(error.id);
      input.setAttribute('aria-invalid', 'true');
      label.append(' · ', error);
    }
    if (described.length > 0) input.setAttribute('aria-describedby', described.join(' '));
    input.addEventListener('input', () => {
      form.draft = input.value;
    });
    input.addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        applyBudgetForm(next, form);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        closeBudgetForm();
      }
    });
    const apply = control(TASK_PLAN_BUDGET_APPLY, 'primary', 'budget-apply');
    apply.addEventListener('click', () => applyBudgetForm(next, form));
    const cancel = control(TASK_PLAN_BUDGET_CANCEL, 'secondary', 'budget-cancel');
    cancel.addEventListener('click', () => closeBudgetForm());
    group.append(label, input, apply, cancel);
    return group;
  }

  /** 设定: a whole count of tokens becomes the editor's ceiling; anything else keeps the form open with why. */
  function applyBudgetForm(next: TaskPlanProjection, form: { key: string; draft: string; error: string | null }): void {
    const tokens = parseBudgetCeiling(form.draft);
    if (tokens === null) {
      form.error = TASK_PLAN_BUDGET_INVALID;
      if (plan !== null) paint(plan, true);
      body.querySelector<HTMLElement>('[data-task-drawer-control="budget-input"]')?.focus();
      return;
    }
    setBudget(next, { kind: 'tokens', maxTotalTokens: tokens });
  }

  function closeBudgetForm(): void {
    if (plan === null) return;
    budgetForm = null;
    paint(plan, true);
    body.querySelector<HTMLElement>('[data-task-plan-edit="budget"]')?.focus();
  }

  /** The editor's ceiling, kept until 更新计划 or 撤销修改 — `undefined` returns to the version's — with focus back on 设置上限…. */
  function setBudget(next: TaskPlanProjection, value: RunBudgetCeilingState | undefined): void {
    if (plan === null || editKey(plan) !== editKey(next) || working || interrupted || !plan.edit.editable || plan.edit.budget === null) return;
    const key = editKey(plan);
    if (value === undefined || sameCeiling(value, plan.edit.budget.ceiling)) budgetBuffers.delete(key);
    else budgetBuffers.set(key, value);
    budgetForm = null;
    paint(plan, true);
    body.querySelector<HTMLElement>('[data-task-plan-edit="budget"]')?.focus();
  }

  /** 更新计划 (PLAN-009, PLAN-011): the plan as the editor left it becomes the next version; a refusal is said beside the bar. */
  async function updatePlan(andStart = false, offlineWaits = false): Promise<void> {
    const current = plan;
    let startNext: 'now' | 'when-online' | null = null;
    const asked = request;
    // The edit's own version: 模型未连接 or 离线 withholds 开始任务's digest, and the edit sends nothing.
    const planEnvelopeDigest = current?.edit.planEnvelopeDigest ?? null;
    if (current === null || (current.kind !== 'baseline-analysis' && !isStartWhenOnlineTaskKind(current.kind)) || planEnvelopeDigest === null || !beginWork()) return;
    const removedSteps = current.steps.filter((step) => step.removable && shownRemoved(current, step.id, step.removed)).map((step) => step.id);
    const disallowedAdaptations = current.boundary.adaptable
      .filter((entry) => entry.removable && shownEdit(current, entry.id, committedEdit(entry)) === 'removed')
      .map((entry) => entry.id);
    // 先问你 (Issue #422, S76d): named only when something is asked first, as the plan's own record names it.
    const askFirstAdaptations = current.boundary.adaptable
      .filter((entry) => entry.movable && shownEdit(current, entry.id, committedEdit(entry)) === 'ask-first')
      .map((entry) => entry.id);
    // 设置上限… (Issue #51, S16a): the edit is the whole plan as the editor left it, so a ceiling set before is sent again.
    const ceiling = shownCeiling(current);
    // 证据保证级别 (Issue #901): a 事实核查 Task's plan sends the level it shows, as the whole plan the editor left.
    const level = current.edit.assurance === undefined ? undefined : assuranceBuffers.get(editKey(current)) ?? current.edit.assurance.level;
    options.setStatus('正在更新计划…', 'busy');
    try {
      const edits = {
        planEnvelopeDigest,
        removedSteps,
        disallowedAdaptations,
        ...(askFirstAdaptations.length === 0 ? {} : { askFirstAdaptations }),
        ...(ceiling === 'unset' ? {} : { runBudgetCeiling: ceiling }),
        ...(level === undefined ? {} : { evidenceAssuranceLevel: level }),
      };
      const updated = current.kind === 'baseline-analysis'
        ? await api.editBaselineAnalysisPlan({ ...edits, taskIntentId: current.ref })
        : await api.editTaskPlan({ ...edits, kind: current.kind, ref: current.ref });
      editBuffers.delete(editKey(current));
      budgetBuffers.delete(editKey(current));
      assuranceBuffers.delete(editKey(current));
      if (budgetForm?.key === editKey(current)) budgetForm = null;
      const ordinal = typeof updated.planVersion === 'number' ? updated.planVersion : updated.planVersion?.ordinal;
      options.setStatus(technicalWords(`计划已更新为第 ${ordinal ?? '?'} 版。`, '计划已更新。'), 'success');
      focusBar = true;
      options.onRecorded(current.kind, current.bookId, current.ref);
      // 保存并开始 (Issue #1431 item 40): the version just written starts in the same click, through the one start path.
      if (andStart) {
        const fresh = await api.inspectTaskPlan({ kind: current.kind, ref: current.ref });
        if (request !== null && request.ref === fresh.ref && request.kind === fresh.kind) {
          // This explicit revision must replace the old authorization digest even while its options are open.
          paint(retainTaskPlanPages(fresh, plan), true);
          // The redo bar's start offline: the revised plan waits for the connection, as 联网后开始任务 records it. 保存并开始 starts only when ready.
          startNext = fresh.start.readiness === 'ready' ? 'now' : offlineWaits && fresh.start.readiness === 'offline' ? 'when-online' : null;
        }
      }
    } catch (error) {
      refusal = options.errorMessage(error, TASK_BAR_UPDATE_FAILED);
      options.setStatus(refusal, 'error');
    } finally {
      endWork(asked);
    }
    if (startNext === 'now') await start();
    else if (startNext === 'when-online') await startWhenOnline();
  }

  /** Every bar action waits while one is under way; the bar is painted again when it ends. */
  function beginWork(): boolean {
    if (working || interrupted || plan === null || request === null) return false;
    working = true;
    refusal = null;
    for (const button of bar.querySelectorAll<HTMLButtonElement>('button')) button.disabled = true;
    return true;
  }

  /**
   * The action ended. A refusal is said at once beside the actions, which are offered again with focus back
   * on the one that was refused; either way the plan is read again — started, reconfirmed, or unchanged.
   */
  function endWork(asked: TaskPlanRequest | null): void {
    working = false;
    if (interrupted || root.hidden) return;
    // A read replaces the request object; compare the Task identity, not object identity.
    const sameTask = asked !== null && request !== null
      && asked.bookId === request.bookId && asked.kind === request.kind && asked.ref === request.ref;
    if (!sameTask) {
      // An old action must not put its refusal or focus into a different Task's drawer.
      refusal = null;
      focusBar = false;
    }
    if (refusal !== null && plan !== null) {
      paintBar(plan);
      bar.querySelector<HTMLElement>(
        '[data-task-drawer-control="start"]:not(:disabled), [data-task-drawer-control="start-when-online"]:not(:disabled), ' +
          '[data-task-drawer-control="reconfirm-plan"]:not(:disabled), [data-task-drawer-control="cancel-wait"]:not(:disabled), ' +
          '[data-task-drawer-control="cancel-run"]:not(:disabled), [data-task-drawer-control="pause"]:not(:disabled), ' +
          '[data-task-drawer-control="resume"]:not(:disabled), [data-task-drawer-control="reprepare"]:not(:disabled), ' +
          '[data-task-drawer-control="redo"]:not(:disabled)',
      )?.focus();
    }
    // `working` is not part of the projection cache key. Even an unchanged plan must repaint
    // after cancellation, an intervening read, or opening another Task while this action ran.
    // Keep successful actions disabled until the fresh authority read has completed.
    painted = '';
    if (request !== null) read();
  }

  /**
   * 开始任务 (AUTH-002, AUTH-004): one activation records the Run Authorization and the Run Record for exactly
   * the plan on show — the digests the bar read with it — through the kind's own authorization: J-03's
   * record-only, the analysis into the execution owner's governor, which admits it or has it wait for a place
   * (等待运行名额, Issue #49, S14), a Review Run's one approval into its drive loop. A refusal is said beside the
   * actions — every place taken, in the bar's own words.
   */
  async function start(): Promise<void> {
    if (startWhen === 'idle') return startWhenIdle();
    const current = plan;
    const asked = request;
    if (current === null || !beginWork()) return;
    const recordOnly = current.start.readiness === 'record-only' || current.start.readiness === 'no-route';
    options.setStatus(recordOnly ? '正在记录运行…' : '正在开始任务…', 'busy');
    try {
      let queued = false;
      if (current.kind === 'review-run') {
        await api.authorizeReviewRun({ reviewRunId: current.ref, planDigests: current.start.categoryDigests });
      } else {
        const planEnvelopeDigest = current.start.planEnvelopeDigest;
        if (planEnvelopeDigest === null) throw new Error(TASK_BAR_START_FAILED);
        if (current.kind === 'fixed-task') await api.authorizeTaskAuthorization({ taskIntentId: current.ref, planEnvelopeDigest });
        // AI7 初评 (Issue #429, S81b1) starts into the same governor as the baseline analysis.
        else if (current.kind === 'initial-evaluation') queued = (await api.authorizeInitialEvaluation({ taskIntentId: current.ref, planEnvelopeDigest })).initial.task?.state === 'queued';
        // 审稿意见 (Issue #429, S81c) likewise.
        else if (current.kind === 'readers-report') queued = (await api.authorizeReadersReport({ taskIntentId: current.ref, planEnvelopeDigest })).readersReport.task?.state === 'queued';
        // 按我的评分重写评语 (Issue #429, S81b2) likewise.
        else if (current.kind === 'evaluation-rewrite') queued = (await api.authorizeEvaluationRewrite({ taskIntentId: current.ref, planEnvelopeDigest })).rewrite.task?.state === 'queued';
        // 写作任务 (Issue #432, S84a) likewise.
        else if (current.kind === 'writing') queued = (await api.authorizeWritingTask({ taskIntentId: current.ref, planEnvelopeDigest })).task?.state === 'queued';
        else queued = (await api.authorizeBaselineAnalysis({ taskIntentId: current.ref, planEnvelopeDigest })).state === 'queued';
      }
      // The status line names the event, never a state the Run will leave (V2-UX-LIVE-004): the bar shows the state. A
      // start waiting for a place is recorded, and nothing has begun (CONC-007).
      options.setStatus(current.kind === 'fixed-task' ? technicalWords('已记录授权 · 未派发', '已记录 · 没有开始') : recordOnly ? technicalWords('已记录运行；派发前会被阻止', '已记录 · 现在没有可用的模型服务，没有开始') : queued ? TASK_BAR_QUEUED_STATUS : '已开始任务', 'success');
      focusBar = true;
      options.onRecorded(current.kind, current.bookId, current.ref);
    } catch (error) {
      refusal = options.errorCode(error) === 'EXECUTION_BUSY' ? TASK_BAR_SLOT_BUSY : options.errorMessage(error, TASK_BAR_START_FAILED);
      options.setStatus(refusal, 'error');
    } finally {
      endWork(asked);
    }
  }

  /**
   * 空闲时处理 (Issue #1089; ADR 0095 §3): the same activation records the exact Run Authorization for the plan on show,
   * marked to start when idle; nothing is sent and no place is taken until then, and the bar says 等待空闲 beside 取消.
   */
  async function startWhenIdle(): Promise<void> {
    const current = plan;
    const asked = request;
    if (current === null || current.kind === 'fixed-task' || !beginWork()) return;
    options.setStatus(TASK_BAR_IDLE_RECORDING, 'busy');
    try {
      await api.startTaskWhenIdle({ kind: current.kind, ref: current.ref,
        planEnvelopeDigest: current.start.planEnvelopeDigest, planDigests: current.start.categoryDigests });
      options.setStatus(TASK_BAR_IDLE_RECORDED, 'success');
      focusBar = true;
      options.onRecorded(current.kind, current.bookId, current.ref);
    } catch (error) {
      refusal = options.errorMessage(error, TASK_BAR_START_FAILED);
      options.setStatus(refusal, 'error');
    } finally { endWork(asked); }
  }

  /**
   * 联网后开始任务 (Issue #502; AUTH-002, AUTH-004, OFF-005): one activation records the exact Run Authorization and
   * Run Record for the plan on show — the digest the bar read with it — and the Run waits in Connectivity Wait.
   * Nothing is sent and nothing implies it began; the bar then says what it waits for, beside 取消.
   */
  async function startWhenOnline(): Promise<void> {
    if (startWhen === 'idle') return startWhenIdle();
    const current = plan;
    const asked = request;
    // The operation the bar offered the control by (#710 review P3-1): a kind without one never shows it.
    const operation = current === null ? null : TASK_BAR_START_WHEN_ONLINE_OPERATIONS[current.kind];
    if (current === null || operation === null || !beginWork()) return;
    options.setStatus('正在记录授权…', 'busy');
    try {
      const planEnvelopeDigest = current.start.planEnvelopeDigest;
      if (operation === 'startBaselineAnalysisWhenOnline') {
        if (planEnvelopeDigest === null) throw new Error(TASK_BAR_START_FAILED);
        await api.startBaselineAnalysisWhenOnline({ taskIntentId: current.ref, planEnvelopeDigest });
      } else {
        // Every other kind (Issue #760, S74c) binds exactly what its 开始任务 would: a Review Run's one approval of every
        // Task-backed category's digest, or a ledger Task's plan envelope.
        if (!isStartWhenOnlineTaskKind(current.kind)) throw new Error(TASK_BAR_START_FAILED);
        if (current.kind === 'review-run') {
          await api.startTaskWhenOnline({ kind: current.kind, ref: current.ref, planEnvelopeDigest: null, planDigests: current.start.categoryDigests });
        } else {
          if (planEnvelopeDigest === null) throw new Error(TASK_BAR_START_FAILED);
          await api.startTaskWhenOnline({ kind: current.kind, ref: current.ref, planEnvelopeDigest, planDigests: [] });
        }
      }
      options.setStatus('已记录授权 · 联网后开始', 'success');
      focusBar = true;
      options.onRecorded(current.kind, current.bookId, current.ref);
    } catch (error) {
      refusal = options.errorMessage(error, TASK_BAR_START_FAILED);
      options.setStatus(refusal, 'error');
    } finally {
      endWork(asked);
    }
  }

  /** 取消 while the Run waits (OFF-010): cancelled before it ever dispatched, directly — nothing ran to weigh first. */
  /**
   * The Cancellation Impact Summary (CTRL-004): the work that stops, what is kept, the Effects there are none of and
   * the turn not back yet, then the explicit confirmation, which is the one activation that records anything.
   */
  /** 改计划重做's summary (Issue #422, S76c): what stops, what is kept, what the new Task does; only its confirmation records. */
  function redoSummaryBlock(redo: NonNullable<TaskPlanProjection['redo']>): HTMLElement {
    const section = el('section', 'task-bar-cancel-impact task-bar-redo-summary');
    section.id = REDO_SUMMARY_ID;
    section.setAttribute('role', 'group');
    const heading = el('h4', undefined, TASK_BAR_REDO_HEADING);
    heading.id = uid('redo-summary');
    heading.tabIndex = -1;
    heading.dataset['taskDrawerControl'] = 'redo-summary';
    section.setAttribute('aria-labelledby', heading.id);
    const lines = el('ul', 'task-bar-cancel-lines');
    for (const line of redo.summary) lines.append(el('li', undefined, line));
    const confirm = control(TASK_BAR_REDO_CONFIRM, 'primary', 'confirm-redo');
    const keep = control(TASK_BAR_REDO_KEEP, 'secondary', 'keep-plan');
    confirm.addEventListener('click', () => void confirmRedo());
    keep.addEventListener('click', () => {
      redoConfirmShown = false;
      if (plan !== null) paintBar(plan);
      bar.querySelector<HTMLElement>('[data-task-drawer-control="redo"]')?.focus();
    });
    const actions = el('div', 'button-row');
    actions.append(confirm, keep);
    section.append(heading, lines, actions);
    if (working) for (const button of [confirm, keep]) button.disabled = true;
    return section;
  }

  /** The confirmed redo of a stopped Run: 取消任务 first, and the new Task once the Run reads 已取消 (see `paint`). */
  async function confirmRedo(): Promise<void> {
    const current = plan;
    const asked = request;
    if (current === null || current.redo === null || current.runControl === null || !beginWork()) return;
    options.setStatus('正在取消这次运行，然后准备新任务…', 'busy');
    try {
      await controlRun(current, 'cancel');
      redoPending = { ref: current.ref, runRecordId: current.runControl.runRecordId };
      redoConfirmShown = false;
      options.setStatus(TASK_BAR_REDOING_NOTE, 'success');
      focusBar = true;
      options.onRecorded(current.kind, current.bookId, current.ref);
    } catch (error) {
      refusal = options.errorMessage(error, TASK_BAR_REDO_FAILED);
      options.setStatus(refusal, 'error');
    } finally {
      endWork(asked);
    }
  }

  /**
   * The new Task of a redo (CONT-013): its own intent, plan and envelope, carrying what the cancelled Run read, prepared
   * from the exact request the plan names; the drawer then opens it, in its editing, for the editor to change and start.
   */
  async function redoNow(): Promise<void> {
    const current = plan;
    const asked = request;
    const redo = current?.redo ?? null;
    if (current === null || redo === null || !beginWork()) return;
    redoPending = null;
    options.setStatus('正在准备重新开始的新任务…', 'busy');
    let prepared: string | null = null;
    try {
      if (current.custom !== undefined && !('kind' in redo.prepare)) {
        prepared = await prepareCustom(current, 'redo', redo.prepare.update);
      } else {
        const initial = 'kind' in redo.prepare
          ? await api.redoTaskPlan({ kind: redo.prepare.kind, ref: redo.prepare.ref })
          : await api.prepareBaselineAnalysis({ goal: redo.prepare.goal, update: redo.prepare.update, reconfirm: false, redoOf: redo.prepare.redoOf });
        const completed = await options.awaitServiceJob(initial, (job) => options.setStatus(job.progress.label, job.state === 'failed' ? 'error' : 'busy'));
        if (completed.state === 'cancelled') {
          options.setStatus('重新开始的准备已取消；这次运行保持已取消。', 'success');
          return;
        }
        if (completed.result === null) throw new Error(TASK_BAR_REDO_FAILED);
        if ('taskIntent' in completed.result) prepared = completed.result.taskIntent?.taskIntentId ?? null;
        else if ('run' in completed.result && completed.result.run !== null && 'reviewRunId' in completed.result.run) prepared = completed.result.run.reviewRunId;
        else if ('kind' in redo.prepare) prepared = (await api.inspectTaskPlan({ kind: redo.prepare.kind, ref: null })).ref;
      }
      if (prepared === null) throw new Error(TASK_BAR_REDO_FAILED);
      options.setStatus('新任务已准备：可以先改计划，再开始。', 'success');
      options.onRecorded(current.kind, current.bookId, current.ref);
    } catch (error) {
      refusal = options.errorMessage(error, TASK_BAR_REDO_FAILED);
      options.setStatus(refusal, 'error');
    } finally {
      endWork(asked);
    }
    if (prepared !== null && !root.hidden) {
      preparedRedoRef = prepared;
      editOnOpen = current.state.key === 'budget-reached' ? 'budget' : 'first';
      surface.open({ bookId: current.bookId, kind: current.kind, ref: prepared }, returnFocus);
    }
  }

  /**
   * 重新准备 (Issue #536; OFF-008): a Run whose plan moved while it waited never ran, and its Task holds that one Run, so the
   * same goal over the same range is prepared as a new Task; the drawer then opens its plan, which starts only once the
   * editor starts it there.
   */
  async function reprepareNow(): Promise<void> {
    const current = plan;
    const asked = request;
    const again = current?.reprepare ?? null;
    if (current === null || again === null || !beginWork()) return;
    options.setStatus('正在另做一份计划…', 'busy');
    let prepared: string | null = null;
    try {
      if (current.custom !== undefined) {
        prepared = await prepareCustom(current, 'reprepare', again.prepare.update);
      } else {
        const initial = await api.prepareBaselineAnalysis({ goal: again.prepare.goal, update: again.prepare.update, reconfirm: false, redoOf: null });
        const completed = await options.awaitServiceJob(initial, (job) => options.setStatus(job.progress.label, job.state === 'failed' ? 'error' : 'busy'));
        if (completed.state === 'cancelled') {
          options.setStatus('另做一份计划已取消；这项任务保持原样。', 'success');
          return;
        }
        if (completed.kind !== 'baseline-analysis-preparation' || completed.result === null || !('coverageManifest' in completed.result)) {
          throw new Error(TASK_BAR_REPREPARE_FAILED);
        }
        prepared = completed.result.taskIntent?.taskIntentId ?? null;
      }
      options.setStatus('新计划已准备：看过之后再开始任务。', 'success');
      options.onRecorded(current.kind, current.bookId, current.ref);
    } catch (error) {
      refusal = options.errorMessage(error, TASK_BAR_REPREPARE_FAILED);
      options.setStatus(refusal, 'error');
    } finally {
      endWork(asked);
    }
    if (prepared !== null && !root.hidden) surface.open({ bookId: current.bookId, kind: current.kind, ref: prepared }, returnFocus);
  }

  /** 查看未确认的部分 (Issue #51, S16c): each range whose sent request's result cannot be known, and how often it was sent. */
  function unconfirmedBlock(units: NonNullable<TaskPlanRunControlProjection['outcomeUnknown']>['units']): HTMLElement {
    const section = el('section', 'task-bar-unconfirmed');
    section.id = UNCONFIRMED_ID;
    section.setAttribute('role', 'group');
    const heading = el('h4', undefined, taskBarUnconfirmedHeading());
    heading.id = uid('unconfirmed');
    heading.tabIndex = -1;
    // Named as the bar's controls are, so a repaint while the editor reads the list keeps focus on it.
    heading.dataset['taskDrawerControl'] = 'unconfirmed';
    section.setAttribute('aria-labelledby', heading.id);
    const lines = el('ul', 'task-bar-unconfirmed-lines');
    for (const unit of units) {
      const line = el('li', undefined, taskBarUnconfirmedUnit(unit.unitOrdinal, unit.attempts));
      line.dataset['unconfirmedUnit'] = String(unit.unitOrdinal);
      lines.append(line);
    }
    section.append(heading, lines);
    return section;
  }

  function cancelImpactBlock(run: TaskPlanRunControlProjection | null): HTMLElement {
    const section = el('section', 'task-bar-cancel-impact');
    section.id = CANCEL_IMPACT_ID;
    section.setAttribute('role', 'group');
    const heading = el('h4', undefined, TASK_BAR_CANCEL_IMPACT_HEADING);
    heading.id = uid('cancel-impact');
    heading.tabIndex = -1;
    // Named as the bar's controls are, so a repaint while the editor reads the summary keeps focus on it.
    heading.dataset['taskDrawerControl'] = 'cancel-impact';
    section.setAttribute('aria-labelledby', heading.id);
    const lines = el('ul', 'task-bar-cancel-lines');
    if (run !== null) {
      const tokens = run.cancel.recordedTokens;
      const usage = tokens === undefined ? '本次用量尚未核实' : technicalWords(`本次已记录用量 ${tokens} tokens`, `本次已记录用量 ${tokens} 个计费单位（按模型拆分的文字计算）`);
      lines.append(el('li', undefined, `${usage}。在途请求和重试可能仍计费，结果未知的请求不会自动重发。`));
      lines.append(el('li', undefined, '丢弃仅影响本次尚未形成成品的部分结果。两种选择都保留历史记录、用量和已采纳内容。'));
      for (const [index, line] of run.cancel.impact.entries()) lines.append(el('li', undefined, index === 0 ? `选择保留时，${line}` : line));
    } else lines.append(el('li', undefined, '这次审阅将结束，已经记录的结果会保留。'));
    const confirm = control(run === null ? TASK_BAR_CANCEL_CONFIRM : '取消并保留部分结果', 'primary', 'confirm-cancel-run');
    const discard = control('取消并丢弃部分结果', 'secondary', 'discard-cancel-run');
    const keep = control(TASK_BAR_CANCEL_KEEP, 'secondary', 'keep-running');
    confirm.addEventListener('click', () => void cancelRun(run, 'keep'));
    discard.addEventListener('click', () => void cancelRun(run, 'discard'));
    keep.addEventListener('click', () => {
      cancelConfirmShown = false;
      if (plan !== null) paintBar(plan);
      bar.querySelector<HTMLElement>('[data-task-drawer-control="cancel-run"]')?.focus();
    });
    const actions = el('div', 'button-row');
    actions.append(confirm, ...(run === null ? [] : [discard]), keep);
    section.append(heading, lines, actions);
    if (plan !== null && run !== null) {
      const path = 'runControl.cancel.impact';
      const meta = plan.listPages?.[path];
      const count = el('span', undefined, taskPageShown(TASK_PAGE_NAMES[path]!, meta?.shown ?? run.cancel.impact.length, meta?.total ?? run.cancel.impact.length));
      count.dataset['cancelImpactCount'] = '';
      count.setAttribute('aria-live', 'polite');
      heading.append(' · ', count);
      const more = pageControl(plan, path, TASK_PAGE_NAMES[path]!);
      if (more !== null) section.insertBefore(more, actions);
    }
    if (working) for (const button of [confirm, discard, keep]) button.disabled = true;
    return section;
  }

  /**
   * AUTH-011's activity card above the plan: the Run Liveness Signal in rows, measured and never estimated, with
   * LIVE-003's own words when the step has run longer than this Run can account for.
   */
  function activityBlock(run: TaskPlanRunControlProjection): HTMLElement {
    const previous = body.querySelector<HTMLElement>('.task-plan-activity');
    const state = run.cancelling ? 'cancelling' : run.pausing ? 'pausing'
      : run.continuation !== null ? 'stopped' : run.activity === null ? 'unreported' : 'running';
    const retained = previous?.dataset['runId'] === run.runRecordId && previous.dataset['taskPlanActivity'] === state;
    const section = retained ? previous : el('section', 'task-plan-activity');
    section.dataset['runId'] = run.runRecordId;
    section.setAttribute('aria-label', TASK_PLAN_ACTIVITY_TITLE);
    section.dataset['taskPlanActivity'] = state;
    const heading = el('h3', 'task-plan-activity-title', TASK_PLAN_ACTIVITY_TITLE);
    if (!retained) section.append(heading);
    const activity = run.activity;
    // A stopped Run: nothing is in flight, and what it kept is its continuation point (CONT-015).
    if (run.continuation !== null) {
      section.dataset['taskPlanActivityProgress'] = `${run.continuation.unitsSettled ?? 'unreadable'}/${run.continuation.unitsTotal}`;
      heading.append(' · ', el('span', 'task-plan-activity-status', taskBarContinuationNote(run.continuation.unitsSettled, run.continuation.unitsTotal, run.continuation.pendingAnswerUnits,
        plan?.listPages?.['runControl.continuation.pendingAnswerUnits']?.total)));
      if (retained) section.querySelector('h3')?.replaceWith(heading);
      return section;
    }
    if (activity === null) {
      heading.append(' · ', el('span', 'task-plan-activity-status', TASK_PLAN_ACTIVITY_UNREPORTED));
      return section;
    }
    const now = Date.now();
    let progress = section.querySelector<HTMLElement>('.task-plan-progress');
    if (progress === null) {
      // The five-stage chain repeats the stage the rows name: it is developer mode's alone (Issue #1527).
      const chain = el('ol', 'task-plan-stage-chain');
      for (const [stage, label] of technicalLayerVisible ? Object.entries(RUN_LIVENESS_STAGE_LABELS) : []) {
        const node = el('li', undefined, label.replace(/^正在/u, '').replace('分析已保存，正在', ''));
        node.dataset['stage'] = stage;
        chain.append(node);
      }
      progress = el('div', 'task-plan-progress');
      progress.setAttribute('role', 'progressbar');
      progress.setAttribute('aria-label', technicalWords('阅读范围进度', '任务进度'));
      progress.setAttribute('aria-valuemin', '0');
      progress.append(el('span', 'task-plan-progress-fill'));
      section.append(...(technicalLayerVisible ? [chain] : []), progress);
    }
    const measured = runningWork(activity);
    progress.setAttribute('aria-valuemax', String(measured.total));
    progress.setAttribute('aria-valuenow', String(measured.settled));
    progress.setAttribute('aria-valuetext', measured.text);
    (progress.firstElementChild as HTMLElement).style.width = `${measured.settled / measured.total * 100}%`;
    for (const node of section.querySelectorAll<HTMLElement>('[data-stage]')) {
      if (node.dataset['stage'] === activity.stage) node.setAttribute('aria-current', 'step');
      else node.removeAttribute('aria-current');
    }
    section.dataset['taskPlanActivityProgress'] = `${activity.unitsSettled}/${activity.unitsTotal}`;
    if (activity.currentUnitOrdinal !== null) section.dataset['taskPlanActivityUnit'] = String(activity.currentUnitOrdinal);
    else delete section.dataset['taskPlanActivityUnit'];
    if (activity.inFlightUnits !== undefined) section.dataset['taskPlanActivityUnits'] = activity.inFlightUnits.map((unit) => unit.unitOrdinal).join(',');
    else delete section.dataset['taskPlanActivityUnits'];
    if (taskPlanActivityIsStale(activity, now)) {
      section.dataset['runLiveness'] = 'stale';
      if (!section.querySelector('.attention-note')) section.append(el('p', 'attention-note', TASK_PLAN_ACTIVITY_STALE));
    } else {
      delete section.dataset['runLiveness'];
      section.querySelector('.attention-note')?.remove();
    }
    const facts = el('dl', 'task-plan-facts task-plan-activity-facts');
    for (const [term, value] of taskPlanActivityRows(activity, run.executingSince, now, run.update)) {
      const cell = el('dd', undefined, value);
      cell.dataset['taskPlanActivityRow'] = term;
      facts.append(el('dt', undefined, term), cell);
    }
    const oldFacts = section.querySelector('.task-plan-activity-facts');
    const cells = oldFacts?.querySelectorAll('dd');
    const newCells = facts.querySelectorAll('dd');
    if (cells && cells.length === newCells.length && [...cells].every((cell, index) => cell.dataset['taskPlanActivityRow'] === newCells[index]?.dataset['taskPlanActivityRow'])) {
      cells.forEach((cell, index) => { if (cell.textContent !== newCells[index]!.textContent) cell.textContent = newCells[index]!.textContent; });
    } else if (oldFacts) oldFacts.replaceWith(facts);
    else section.append(facts);
    return section;
  }

  let activityClock: number | undefined;
  function scheduleActivityClock(next: TaskPlanProjection): void {
    if (activityClock !== undefined) window.clearInterval(activityClock);
    activityClock = undefined;
    if (next.work?.workingSince == null && next.runControl?.activity == null) return;
    activityClock = window.setInterval(() => {
      if (root.hidden || view !== 'plan' || interrupted || plan === null || (plan.work?.workingSince == null && plan.runControl?.activity == null)) {
        window.clearInterval(activityClock);
        activityClock = undefined;
        return;
      }
      tickActivity(plan);
    }, 1_000);
  }

  /**
   * 确认取消任务 (Issue #422; CTRL-004, CTRL-005): the Run the summary named is cancelled. The service records
   * 正在取消 at once and the Run stops at the next unit boundary; the drawer follows it to 已取消.
   */
  type ControlRunResult = { cancelling: boolean; runRecordId: string | null; stopReason?: ResumableStopReason };
  async function controlRun(current: TaskPlanProjection, action: 'pause' | 'resume' | 'cancel'): Promise<ControlRunResult> {
    if (current.kind === 'baseline-analysis') {
      const result = action === 'pause' ? await api.pauseBaselineAnalysisRun({ taskIntentId: current.ref })
        : action === 'resume' ? await api.resumeBaselineAnalysisRun({ taskIntentId: current.ref })
          : await api.cancelBaselineAnalysisRun({ taskIntentId: current.ref });
      return { cancelling: result.run?.state === 'cancelling', runRecordId: result.run?.runRecordId ?? null,
        ...(result.run?.stopReason === undefined ? {} : { stopReason: result.run.stopReason }) };
    }
    if (!isStartWhenOnlineTaskKind(current.kind)) return { cancelling: false, runRecordId: null };
    const result = await api.controlTaskRun({ kind: current.kind, ref: current.ref, action });
    return { cancelling: result.runControl?.cancelling === true, runRecordId: result.runControl?.runRecordId ?? null,
      ...(result.runControl?.stopReason === undefined ? {} : { stopReason: result.runControl.stopReason }) };
  }

  /**
   * A resume response normally returns while the Run is admitted. Observe the next plan projection briefly so a
   * transport failure that settles the same Run back to resumable is reported as a repeated stop, rather than the
   * optimistic success that the first IPC projection necessarily carried.
   */
  async function observeImmediateResumeStop(current: TaskPlanProjection, reason: ResumableStopReason): Promise<boolean> {
    if (current.kind !== 'baseline-analysis' || current.runControl === null) return false;
    const runRecordId = current.runControl.runRecordId;
    const initialSpanCount = current.runControl.executionSpanCount ?? 0;
    const deadline = Date.now() + 1_000;
    while (Date.now() < deadline) {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 25));
      const next = await api.inspectTaskPlan({ kind: current.kind, ref: current.ref });
      const control = next.runControl;
      if (control?.runRecordId !== runRecordId) return false;
      if (next.state.key === 'resumable' && control.stopReason === reason && (control.executionSpanCount ?? 0) > initialSpanCount) return true;
      if (next.state.key !== 'running' && next.state.key !== 'resumable' && next.state.key !== 'cancelling' && next.state.key !== 'pausing') return false;
    }
    return false;
  }

  async function cancelRun(shown: TaskPlanRunControlProjection | null, partial: 'keep' | 'discard'): Promise<void> {
    const current = plan;
    const asked = request;
    if (current === null || !cancelConfirmShown || current.runControl?.runRecordId !== shown?.runRecordId ||
      (current.runControl === null && !betweenReviewCategories(current)) || !beginWork()) return;
    const generation = statusGeneration;
    options.setStatus('正在取消任务…', 'busy');
    try {
      let cancelling = false;
      const target = options.overviewApiForBook?.(current.bookId) ?? api;
      if (betweenReviewCategories(current)) await target.cancelReviewRun({ reviewRunId: current.ref });
      else if (shown !== null && (current.kind === 'baseline-analysis' || isStartWhenOnlineTaskKind(current.kind))) {
        const result = await target.controlTaskRun({ kind: current.kind, ref: current.ref, action: 'cancel',
          cancellation: { runRecordId: shown.runRecordId, partial } });
        cancelling = result.runControl?.cancelling === true;
      } else return;
      if (generation !== statusGeneration) return;
      cancelConfirmShown = false;
      // A Run under way stops at its next boundary; one nothing was running settled at once.
      options.setStatus(cancelling ? TASK_BAR_CANCELLING_NOTE : TASK_BAR_CANCELLED_NOTE, 'success');
      focusBar = true;
      options.onRecorded(current.kind, current.bookId, current.ref);
    } catch (error) {
      if (generation !== statusGeneration) return;
      refusal = options.errorMessage(error, TASK_BAR_CANCEL_RUN_FAILED);
      options.setStatus(refusal, 'error');
    } finally {
      endWork(asked);
    }
  }

  /** 暂停 (Issue #422, S76b; CTRL-001): the pause is recorded at once, and the drawer follows the Run to 已暂停. */
  async function pauseRun(): Promise<void> {
    const current = plan;
    const asked = request;
    if (current === null || current.runControl === null || !beginWork()) return;
    options.setStatus('正在暂停任务…', 'busy');
    try {
      await controlRun(current, 'pause');
      options.setStatus(TASK_BAR_PAUSING_NOTE, 'success');
      focusBar = true;
      options.onRecorded(current.kind, current.bookId, current.ref);
    } catch (error) {
      refusal = options.errorMessage(error, TASK_BAR_PAUSE_FAILED);
      options.setStatus(refusal, 'error');
    } finally {
      endWork(asked);
    }
  }

  /** 续行 (CONT-015): the same Run goes on from where it stopped; a refusal says what it waits for, beside the bar. */
  async function resumeRun(): Promise<void> {
    const current = plan;
    const asked = request;
    if (current === null || current.runControl === null || !beginWork()) return;
    options.setStatus('正在继续…', 'busy');
    try {
      const result = await controlRun(current, 'resume');
      const stopReason = current.runControl.stopReason;
      const repeated = stopReason !== undefined
        && result.runRecordId === current.runControl.runRecordId
        && (result.stopReason === stopReason || (current.state.key !== 'paused' && await observeImmediateResumeStop(current, stopReason)));
      const status = stopReason === undefined ? { message: '已继续，从已保存的进度接着读。', tone: 'success' as const }
        : taskBarResumeOutcome(stopReason, repeated);
      options.setStatus(status.message, status.tone);
      focusBar = true;
      options.onRecorded(current.kind, current.bookId, current.ref);
    } catch (error) {
      refusal = options.errorMessage(error, TASK_BAR_RESUME_FAILED);
      options.setStatus(refusal, 'error');
    } finally {
      endWork(asked);
    }
  }

  async function cancelWait(): Promise<void> {
    const current = plan;
    const asked = request;
    // The baseline's own operation (Issue #502), and every other kind's keyed by kind (Issue #760, S74c).
    if (current === null || (current.kind !== 'baseline-analysis' && !isStartWhenOnlineTaskKind(current.kind)) || !beginWork()) return;
    options.setStatus('正在取消…', 'busy');
    try {
      if (current.kind === 'baseline-analysis') await api.cancelWaitingBaselineAnalysis({ taskIntentId: current.ref });
      else if (isStartWhenOnlineTaskKind(current.kind)) await api.cancelWaitingTask({ kind: current.kind, ref: current.ref });
      options.setStatus(TASK_BAR_CANCELLED, 'success');
      focusBar = true;
      options.onRecorded(current.kind, current.bookId, current.ref);
    } catch (error) {
      refusal = options.errorMessage(error, TASK_BAR_CANCEL_FAILED);
      options.setStatus(refusal, 'error');
    } finally {
      endWork(asked);
    }
  }

  /**
   * 同类型重做 / 重新准备 / 重新确认 of a 自定义分析维度 Task (Issue #931): prepared again on its own dimension, on the version its plan
   * froze — never through the baseline's preparation — answering the Task whose plan the drawer shows next, which only 开始任务 starts.
   */
  async function prepareCustom(current: TaskPlanProjection, purpose: CustomAnalysisPreparationPurpose, update: BaselineAnalysisUpdateRequest | null): Promise<string> {
    const prepared = await api.prepareCustomAnalysis({ dimensionId: current.custom!.dimensionId, update, from: { taskIntentId: current.ref, purpose } });
    return prepared.taskIntentId;
  }

  /**
   * 重新确认计划 (V2-UX-PLAN-009, AUTH-006): prepares the next plan version of the same Task Intent from the
   * change the pending Plan Revision proposes, exactly as ②A did before the action moved into the bar. The
   * drawer then reads the next version, whose bar offers 开始任务 again.
   */
  async function reconfirm(andStart = false): Promise<void> {
    const current = plan;
    const asked = request;
    const input = current?.start.reconfirm ?? null;
    let startNext = false;
    if (current === null || input === null || !beginWork()) return;
    options.setStatus('正在按变化后的关键内容重新确认计划…', 'busy');
    try {
      if (current.custom !== undefined) {
        await prepareCustom(current, 'reconfirm', input.update);
        options.setStatus(technicalWords('计划已重新确认：看过之后再开始任务。', '计划已按变化更新。'), 'success');
      } else {
        const initial = await api.prepareBaselineAnalysis({ goal: input.goal, update: input.update, reconfirm: true });
        const completed = await options.awaitServiceJob(initial, (job) => options.setStatus(job.progress.label, job.state === 'failed' ? 'error' : 'busy'));
        if (completed.state === 'cancelled') {
          options.setStatus('重新确认计划已取消；原计划保持不变。', 'success');
          return;
        }
        if (completed.kind !== 'baseline-analysis-preparation' || completed.result === null || !('coverageManifest' in completed.result)) {
          throw new Error('重新确认计划未返回计划。');
        }
        options.setStatus(`计划已重新确认${technicalWords(`为版本 ${completed.result.planVersion?.ordinal ?? '?'}`)}。`, 'success');
      }
      focusBar = true;
      options.onRecorded(current.kind, current.bookId, current.ref);
      // 按新计划开始 (Issue #1431 item 41): the reconfirmed version starts in the same click, through the one start path.
      if (andStart) {
        const fresh = await api.inspectTaskPlan({ kind: current.kind, ref: current.ref });
        if (request !== null && request.ref === fresh.ref && request.kind === fresh.kind) {
          paint(retainTaskPlanPages(fresh, plan), false);
          startNext = fresh.start.readiness === 'ready';
        }
      }
    } catch (error) {
      refusal = options.errorMessage(error, '无法重新确认计划。');
      options.setStatus(refusal, 'error');
    } finally {
      endWork(asked);
    }
    if (startNext) await start();
  }

  // ---- Clarification Requests (Issue #422, plan slice S76d; CLAR-001 to CLAR-007, INPUT-001 to INPUT-004) ------

  /** The plan below the open questions: everything in the body after them goes, and they stay where they are. */
  function replaceBody(...children: HTMLElement[]): void {
    if (body.firstElementChild !== questions) body.prepend(questions);
    const retained = new Set<HTMLElement>([questions, ...children]);
    for (const child of [...body.children]) if (!retained.has(child as HTMLElement)) child.remove();
    children.forEach((child, index) => { if (body.children[index + 1] !== child) body.insertBefore(child, body.children[index + 1] ?? null); });
  }

  /**
   * The open questions of the Task's Run, first in the body: drawn again only when what they are changes — a question
   * asked or answered, its scope, 暂不回答, the note opened, or an action under way — never because the Run read on.
   */
  function paintQuestions(next: TaskPlanProjection): void {
    const open = next.clarifications.filter((card) => card.state === 'open');
    const key = JSON.stringify({
      ref: next.ref,
      open: open.map((card) => [card.requestId, card.scope, card.answerable.reason, deferredQuestions.has(card.requestId),
        clarificationDrafts.get(card.requestId)?.noteOpen ?? false]),
      working,
      interrupted,
    });
    if (key === questionsPainted) return;
    questionsPainted = key;
    const active = document.activeElement;
    const keep = active instanceof HTMLElement && questions.contains(active) ? active.dataset['taskDrawerControl'] ?? null : null;
    questions.replaceChildren(...open.map((card) => questionCard(next, card)));
    if (keep !== null) questions.querySelector<HTMLElement>(`[data-task-drawer-control="${keep}"]`)?.focus();
  }

  function repaintQuestions(focus: string | null): void {
    questionsPainted = '';
    if (plan !== null) paintQuestions(plan);
    if (focus !== null) questions.querySelector<HTMLElement>(`[data-task-drawer-control="${focus}"]`)?.focus();
  }

  /**
   * One open question as its card (CLAR-002, INPUT-002 to INPUT-004): the question and why it is asked, what waits and
   * what goes on, what an answer does, the choices — none chosen, 推荐 marked with its reason — the note that may
   * qualify a choice, and 提交回答, which alone records; 暂不回答 sets the card aside and records nothing.
   */
  function questionCard(next: TaskPlanProjection, card: TaskPlanClarificationProjection): HTMLElement {
    const id = card.requestId;
    if (deferredQuestions.has(id)) {
      const line = el('p', 'task-plan-clarification-deferred');
      line.dataset['taskPlanClarification'] = id;
      line.dataset['clarificationState'] = 'deferred';
      const reopen = control(TASK_PLAN_CLARIFICATION_REOPEN, 'secondary', `clarification-reopen:${id}`);
      reopen.addEventListener('click', () => {
        deferredQuestions.delete(id);
        repaintQuestions(`clarification-heading:${id}`);
      });
      line.append(el('span', undefined, taskBarQuestionsNote(1)), reopen);
      return line;
    }
    const draft = clarificationDrafts.get(id) ?? { optionId: null, noteOpen: false, note: '' };
    const section = el('section', 'task-plan-clarification');
    section.dataset['taskPlanClarification'] = id;
    section.dataset['clarificationState'] = 'open';
    section.setAttribute('role', 'group');
    const heading = el('h4', undefined, TASK_PLAN_CLARIFICATION_HEADING);
    heading.id = uid('clarification');
    heading.tabIndex = -1;
    heading.dataset['taskDrawerControl'] = `clarification-heading:${id}`;
    section.setAttribute('aria-labelledby', heading.id);
    const scope = el('p', 'task-plan-clarification-scope', card.scope);
    scope.dataset['clarificationScope'] = '';
    const choices = el('fieldset', 'task-plan-clarification-choices');
    choices.append(el('legend', 'task-plan-clarification-question', card.question));
    const submit = control(TASK_PLAN_CLARIFICATION_SUBMIT, 'primary', `clarification-submit:${id}`);
    const submitWhy = el('span', undefined, TASK_PLAN_CLARIFICATION_SUBMIT_REASON);
    submitWhy.id = uid('clarification-submit');
    submit.setAttribute('aria-label', TASK_PLAN_CLARIFICATION_SUBMIT);
    const submitReason = el('span');
    const submitReasonPrefix = el('span');
    submitReason.append(submitReasonPrefix, submitWhy);
    submit.append(submitReason);
    // A drawer whose service stopped offers nothing; the card says why it cannot be answered only when the Run says so.
    const blocked = card.answerable.reason ?? (interrupted ? '' : null);
    const ready = (): void => {
      const validText = card.origin !== 'model' || draft.optionId !== 'free-text' ||
        (draft.note.trim() !== '' && [...new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(draft.note)].length <= 500);
      submit.disabled = draft.optionId === null || !validText || working || blocked !== null;
      submitWhy.textContent = submit.disabled ? blocked ?? TASK_PLAN_CLARIFICATION_SUBMIT_REASON : '';
      submitWhy.hidden = !submit.disabled;
      submitReason.hidden = !submit.disabled;
      submitReasonPrefix.textContent = submit.disabled ? ' · ' : '';
      if (submit.disabled) submit.setAttribute('aria-describedby', submitWhy.id);
      else submit.removeAttribute('aria-describedby');
    };
    for (const option of card.options) {
      const choice = el('label', 'task-plan-choice');
      choice.dataset['clarificationOption'] = option.id;
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = `clarification-${id}`;
      input.value = option.id;
      input.checked = draft.optionId === option.id;
      input.disabled = blocked !== null;
      input.dataset['taskDrawerControl'] = `clarification-option:${id}:${option.id}`;
      // A choice stays editable until 提交回答 (INPUT-004); choosing records nothing and moves no Run.
      input.addEventListener('change', () => {
        if (!input.checked) return;
        draft.optionId = option.id;
        if (card.origin === 'model') { draft.noteOpen = false; draft.note = ''; }
        clarificationDrafts.set(id, draft);
        ready();
      });
      const text = el('span', 'task-plan-choice-text');
      text.append(el('span', 'task-plan-choice-label', option.label));
      if (option.recommended !== null) text.append(el('span', 'task-plan-choice-recommended', TASK_PLAN_CLARIFICATION_RECOMMENDED));
      if (card.origin !== 'model' || !option.id.startsWith('model-option-')) {
        const explanation = el('span', 'task-plan-choice-detail');
        if (option.recommended !== null) explanation.append(el('span', 'task-plan-choice-why', option.recommended.replace(/^推荐：/u, '').replace(/。$/u, '')), '；');
        explanation.append(el('span', 'task-plan-choice-consequence', option.consequence));
        text.append(' · ', explanation);
      }
      choice.append(input, text);
      choices.append(choice);
    }
    const noteToggle = control(card.note.label, 'quiet', `clarification-note-toggle:${id}`);
    noteToggle.setAttribute('aria-expanded', draft.noteOpen ? 'true' : 'false');
    noteToggle.disabled = blocked !== null;
    noteToggle.hidden = card.origin === 'model' && card.freeTextAllowed !== true;
    noteToggle.addEventListener('click', () => {
      draft.noteOpen = !draft.noteOpen;
      if (card.origin === 'model') draft.optionId = draft.noteOpen ? 'free-text' : null;
      clarificationDrafts.set(id, draft);
      repaintQuestions(draft.noteOpen ? `clarification-note:${id}` : `clarification-note-toggle:${id}`);
    });
    const explanation = el('p', 'field-note');
    explanation.append(el('span', 'task-plan-clarification-why', card.why.replace(/。$/u, '')), '；',
      el('span', 'task-plan-clarification-detail', card.detail.replace(/。$/u, '')), '；',
      el('span', 'task-plan-clarification-after', card.origin === 'model'
        ? '回答会发给模型并继续处理，已完成部分保留。' : '回答后继续归纳和抽样。'));
    const parts: HTMLElement[] = [heading, scope, choices, explanation, noteToggle];
    if (draft.noteOpen) {
      // The note is IME-safe: Enter writes into it and nothing is submitted but by 提交回答.
      const note = document.createElement('textarea');
      note.className = 'task-plan-clarification-note';
      note.rows = 3;
      if (card.origin !== 'model') note.maxLength = card.note.maxLength;
      note.value = draft.note;
      note.disabled = blocked !== null;
      note.dataset['taskDrawerControl'] = `clarification-note:${id}`;
      note.setAttribute('aria-label', card.note.label);
      note.placeholder = card.note.hint;
      note.setAttribute('aria-description', card.note.hint);
      note.addEventListener('input', () => {
        draft.note = note.value;
        clarificationDrafts.set(id, draft);
        ready();
      });
      parts.push(note);
    }
    const defer = control(TASK_PLAN_CLARIFICATION_DEFER, 'secondary', `clarification-defer:${id}`);
    defer.addEventListener('click', () => {
      deferredQuestions.add(id);
      repaintQuestions(`clarification-reopen:${id}`);
    });
    submit.addEventListener('click', () => void submitAnswer(next, card, draft));
    ready();
    const actions = el('div', 'button-row');
    actions.append(submit, defer);
    parts.push(actions);
    section.append(...parts);
    return section;
  }

  /** What the Run asked and how each question was answered, below the activity card (CLAR-005). */
  function clarificationRecord(next: TaskPlanProjection): HTMLElement {
    const section = el('section', 'task-plan-clarification-record');
    section.append(el('h4', undefined, TASK_PLAN_CLARIFICATION_RECORD));
    const list = el('ul', 'task-plan-list');
    for (const card of next.clarifications.filter((entry) => entry.state !== 'open')) {
      const item = el('li');
      item.dataset['taskPlanClarification'] = card.requestId;
      item.dataset['clarificationState'] = card.state;
      const line = el('span', undefined, `${card.question} · `);
      line.append(el('span', 'task-plan-clarification-answer', card.answer === null
        ? card.answerable.reason ?? ''
        : `${card.answer.line} · ${localInstantLabel(card.answer.answeredAt)}`));
      item.append(line);
      list.append(item);
    }
    section.append(list);
    return section;
  }

  /** 提交回答 (CLAR-005, CLAR-006): the choice and the note, recorded as the editor's answer; a refusal is said beside the bar. */
  async function submitAnswer(next: TaskPlanProjection, card: TaskPlanClarificationProjection, draft: { optionId: ClarificationOptionId | null; noteOpen: boolean; note: string }): Promise<void> {
    const current = plan;
    const asked = request;
    const optionId = draft.optionId;
    if (current === null || current.ref !== next.ref || optionId === null || !beginWork()) return;
    options.setStatus('正在提交回答…', 'busy');
    try {
      const note = draft.noteOpen && draft.note.trim().length > 0 ? draft.note.trim() : null;
      await api.answerBaselineAnalysisClarification({ taskIntentId: card.taskIntentId ?? current.ref, requestId: card.requestId, optionId,
        note: card.origin === 'model' && optionId !== 'free-text' ? null : note });
      clarificationDrafts.delete(card.requestId);
      deferredQuestions.delete(card.requestId);
      options.setStatus(TASK_PLAN_CLARIFICATION_SUBMITTED, 'success');
      focusBar = true;
      options.onRecorded(current.kind, current.bookId, current.ref);
    } catch (error) {
      refusal = options.errorMessage(error, TASK_PLAN_CLARIFICATION_FAILED);
      options.setStatus(refusal, 'error');
    } finally {
      endWork(asked);
    }
  }

  // ---- the surface --------------------------------------------------------------------------------------

  /** The composer of `bookId` in the slot, as it is held. */
  function showComposer(bookId: string): void {
    disposeLaunchBar();
    ticket += 1;
    clearPoll();
    panel.stop();
    view = 'composer';
    panelBookId = bookId;
    request = null;
    plan = null;
    painted = '';
    refusal = null;
    pendingNote = null;
    cancelOnOpen = false;
    root.hidden = false;
    root.dataset['taskDrawer'] = 'open';
    shell.dataset['taskDrawer'] = 'open';
    showView();
    questions.replaceChildren();
    questionsPainted = '';
    bar.hidden = true;
    bar.replaceChildren();
    body.replaceChildren(composer.element);
    options.onOpen();
    if (interrupted) disableAll();
  }

  /** Leaving the composer for another Book or screen (TASK-006): what it holds stays with its Book, collapsed, never followed. */
  function parkComposer(): void {
    const held = composer.held();
    composer.stop();
    if (held !== null && !held.promoted && (held.draftId !== null || held.unsaved)) {
      parked = { bookId: held.bookId, bookTitle: held.bookTitle, draftId: held.draftId, resume: composer.park() };
    }
  }

  /** The launch bar in the drawer's whole slot: a fresh launch, or 重新开始… of a plan (Issue #1680). */
  function showLaunch(bookId: string, heading: string, kind: string, finder: () => HTMLElement | null, mount: () => { lead: ReadonlyArray<HTMLElement>; bar: LaunchBar }): void {
    disposeLaunchBar();
    ticket += 1;
    clearPoll(); panel.stop(); dialogueSurface.stop();
    view = 'launch'; panelBookId = bookId; request = null; plan = null;
    for (const key of ['taskPlanKind', 'taskPlanRef', 'taskPlanStart', 'taskPlanState', 'taskDetailView']) delete root.dataset[key];
    returnFocus = finder;
    root.hidden = false; root.dataset['taskDrawer'] = 'open'; shell.dataset['taskDrawer'] = 'open';
    showView(); title.textContent = heading; modes.hidden = true;
    root.dataset['taskLaunchKind'] = kind; delete root.dataset['taskRelaunch'];
    const mounted = mount();
    launchBar = mounted.bar;
    body.replaceChildren(...mounted.lead, ...launchBar.body);
    bar.hidden = false; bar.replaceChildren(...launchBar.bar);
    options.onOpen(); title.focus();
    if (interrupted) disableAll();
  }

  /** 重新开始… (Issue #1680): the plan's relaunch recipe in the launch bar, with the model chooser; nothing is cancelled before 开始. */
  function openRelaunch(current: TaskPlanProjection): void {
    const relaunch = current.relaunch;
    if (relaunch == null) return;
    const finder = returnFocus;
    const source: TaskPlanRequest = { bookId: current.bookId, kind: current.kind, ref: current.ref };
    const scoped = options.overviewApiForBook?.(current.bookId);
    const heading = `${TASK_BAR_REDO} · ${taskStatusName(current)}`;
    showLaunch(current.bookId, heading, relaunch.operation === 'launchReviewRun' ? 'review-run' : LEDGER_TASK_LAUNCH_KINDS[relaunch.operation], finder, () => mountRelaunch({
      api: scoped ?? api, plan: current, relaunch,
      ...(scoped ? { readEvaluationReferences: () => scoped.taskOverviewCall({ operation: 'inspectEvaluationReferences', bookId: current.bookId, input: { recordId: null } }) } : {}), title: heading,
      errorMessage: options.errorMessage, errorCode: options.errorCode, setStatus: options.setStatus, settle: options.settle, onRecorded: options.onRecorded,
      openRun: (bookId, kind, ref, launchNotice) => surface.open({ bookId, kind, ref }, finder, launchNotice, { view: 'run' }),
      interrupted, openSettings: options.openConnectionSettings,
      onStale: (message) => { if (view === 'launch') surface.open(source, finder, message); },
    }));
    root.dataset['taskRelaunch'] = relaunch.operation;
  }

  const surface: TaskDrawerSurface = {
    openComposer(seed, finder) {
      returnFocus = finder;
      composerReturn = null;
      if (parked?.bookId === seed.bookId) parked = null;
      showComposer(seed.bookId);
      composer.openNew(seed);
    },
    openDraft(bookId, draftId, finder) {
      returnFocus = finder;
      composerReturn = null;
      if (parked?.bookId === bookId) parked = null;
      showComposer(bookId);
      composer.openDraft(bookId, draftId);
      title.focus();
    },
    openLaunch(next, finder) {
      if (next.mount !== undefined) {
        const discriminator = 'dimensionId' in next.input ? next.input.dimensionId : 'recordId' in next.input ? next.input.recordId : '';
        let lifetime = '';
        if (next.lifetime !== undefined) { lifetime = launchLifetimes.get(next.lifetime) ?? crypto.randomUUID(); launchLifetimes.set(next.lifetime, lifetime); }
        const key = `${next.bookId}:${next.operation}:${discriminator}:${lifetime}`;
        let entry = inlineLaunches.get(key);
        if (entry === undefined) {
          const mounted = mountLaunchBar({ api, request: next,
            errorMessage: options.errorMessage, errorCode: options.errorCode, setStatus: options.setStatus, settle: options.settle,
            onRecorded: (kind, bookId, ref) => { inlineLaunches.delete(key); options.onRecorded(kind, bookId, ref); },
            openRun: (bookId, kind, ref, notice) => { surface.open({ bookId, kind, ref }, finder, notice, { view: 'run' }); mounted.dispose(); },
            interrupted, ...(next.startLabel === undefined ? {} : { startLabel: next.startLabel }), openSettings: options.openConnectionSettings });
          entry = { request: next, bar: mounted }; inlineLaunches.set(key, entry);
        } else {
          const previous = entry.request.input;
          const input = { ...next.input, ...('materialIds' in previous ? { materialIds: previous.materialIds } : {}), ...('seriesId' in previous ? { seriesId: previous.seriesId } : {}) };
          for (const name of ['onStarted', 'beforeLaunch', 'readInput', 'inputEvents', 'startLabel', 'startDisabled'] as const) if (!(name in next)) delete entry.request[name];
          Object.assign(entry.request, next, { input });
          entry.bar.sync();
        }
        next.mount.id ||= `launch-bar-${crypto.randomUUID()}`;
        next.mount.dataset['taskLaunchKind'] = LEDGER_TASK_LAUNCH_KINDS[next.operation];
        next.mount.replaceChildren(...entry.bar.bar);
        queueMicrotask(() => { for (const [otherKey, other] of inlineLaunches) if (!other.request.mount?.isConnected) { other.bar.dispose(); inlineLaunches.delete(otherKey); } });
        return;
      }
      showLaunch(next.bookId, next.title, LEDGER_TASK_LAUNCH_KINDS[next.operation], finder, () => ({ lead: [], bar: mountLaunchBar({
        api, request: next,
        errorMessage: options.errorMessage, errorCode: options.errorCode, setStatus: options.setStatus, settle: options.settle, onRecorded: options.onRecorded,
        openRun: (bookId, kind, ref, launchNotice) => surface.open({ bookId, kind, ref }, finder, launchNotice, { view: 'run' }),
        interrupted, openSettings: options.openConnectionSettings,
      }) }));
    },
    open(next, finder, note, how) {
      delete root.dataset['taskLaunchKind']; delete root.dataset['taskRelaunch'];
      disposeLaunchBar();
      ticket += 1;
      panel.stop();
      view = 'plan';
      panelBookId = null;
      cancelOnOpen = how?.cancel === true;
      redoOnOpen = how?.redo === true;
      unconfirmedOnOpen = how?.unconfirmed === true;
      unconfirmedShown = false;
      unconfirmedRecordShown = false;
      root.dataset['taskDetailView'] = how?.view ?? 'plan';
      if (how?.view) { mode = how.view === 'run' ? 'compact' : 'full'; syncModeButtons(); }
      for (const button of modeButtons) {
        const value = button.dataset['taskDrawerMode'] as TaskDrawerMode;
        button.textContent = how?.view || !technicalLayerVisible ? TASK_DRAWER_VIEW_NAMES[value] : TASK_DRAWER_MODES[value];
      }
      showView();
      if (request?.ref !== next.ref || request?.bookId !== next.bookId || request?.kind !== next.kind) startWhen = 'now';
      request = next;
      returnFocus = finder;
      statusGeneration += 1;
      statusRead = null;
      // A read that found no row for the Task is not remembered into the next opening; a row that was found is.
      if (statusFacts?.row === null) statusFacts = null;
      handedRow = how?.row === undefined || next.ref === null ? null : { kind: next.kind, ref: next.ref, row: how.row };
      plan = null;
      deferredPlan = null;
      painted = '';
      refusal = null;
      pendingNote = note ?? null;
      diffShown = false;
      cancelConfirmShown = false;
      clearPoll();
      root.hidden = false;
      root.dataset['taskDrawer'] = 'open';
      shell.dataset['taskDrawer'] = 'open';
      root.dataset['taskPlanKind'] = next.kind;
      delete root.dataset['taskPlanRef'];
      delete root.dataset['taskPlanVersion'];
      delete root.dataset['taskPlanStart'];
      root.dataset['taskPlanState'] = 'loading';
      pill.textContent = TASK_DRAWER_LOADING;
      pill.hidden = false;
      questions.replaceChildren();
      questionsPainted = '';
      body.replaceChildren(questions);
      bar.hidden = true;
      bar.replaceChildren();
      options.onOpen();
      focusTitle = true;
      if (interrupted) disableAll();
      read();
    },
    openPanel(bookId, finder) {
      disposeLaunchBar();
      ticket += 1;
      clearPoll();
      view = 'panel';
      panelBookId = bookId;
      request = null;
      plan = null;
      deferredPlan = null;
      painted = '';
      refusal = null;
      pendingNote = null;
      cancelOnOpen = false;
      returnFocus = finder;
      root.hidden = false;
      root.dataset['taskDrawer'] = 'open';
      shell.dataset['taskDrawer'] = 'open';
      showView();
      questions.replaceChildren();
      questionsPainted = '';
      bar.hidden = true;
      bar.replaceChildren();
      body.replaceChildren(panel.element);
      options.onOpen();
      panel.show(bookId);
      title.focus();
      if (interrupted) disableAll();
    },
    openDialogue(bookId, dialogueId, finder) {
      disposeLaunchBar();
      ticket += 1;
      clearPoll();
      panel.stop();
      view = 'dialogue';
      panelBookId = bookId;
      request = null;
      plan = null;
      deferredPlan = null;
      painted = '';
      refusal = null;
      pendingNote = null;
      cancelOnOpen = false;
      returnFocus = finder;
      root.hidden = false;
      root.dataset['taskDrawer'] = 'open';
      shell.dataset['taskDrawer'] = 'open';
      showView();
      questions.replaceChildren();
      questionsPainted = '';
      bar.hidden = true;
      bar.replaceChildren();
      body.replaceChildren(dialogueSurface.element);
      options.onOpen();
      dialogueSurface.show(dialogueId);
      title.focus();
      if (interrupted) disableAll();
    },
    view() {
      if (root.hidden) return null;
      if (view === 'launch') return panelBookId === null ? null : { kind: 'launch', bookId: panelBookId };
      if (view === 'composer') return panelBookId === null ? null : { kind: 'composer', bookId: panelBookId };
      if (view === 'dialogue') return panelBookId === null ? null : { kind: 'dialogue', bookId: panelBookId };
      if (view === 'panel') return panelBookId === null ? null : { kind: 'panel', bookId: panelBookId };
      return request === null ? null : { kind: 'plan', bookId: request.bookId, task: { kind: request.kind, ref: request.ref } };
    },
    refresh(kind) {
      if (root.hidden || interrupted || view === 'dialogue' || view === 'composer' || view === 'launch') return;
      if (view === 'panel') {
        panel.refresh();
        return;
      }
      if (request === null || request.kind !== kind) return;
      read();
    },
    setColumnVisible(visible) {
      if (visible && !columnSuspended || !visible && root.hidden) return;
      const restoring = visible && root.hidden;
      columnSuspended = !visible;
      root.hidden = !visible;
      root.dataset['taskDrawer'] = visible ? 'open' : 'closed';
      shell.dataset['taskDrawer'] = visible ? 'open' : 'closed';
      if (restoring) { if (view === 'panel') panel.refresh(); else if (view === 'plan') read(); }
    },
    close(restoreFocus) {
      if (root.hidden && !columnSuspended) return;
      columnSuspended = false;
      disposeLaunchBar();
      ticket += 1;
      statusGeneration += 1;
      statusRead = null;
      clearPoll();
      panel.stop();
      dialogueSurface.stop();
      panelBookId = null;
      cancelOnOpen = false;
      request = null;
      plan = null;
      deferredPlan = null;
      painted = '';
      refusal = null;
      pendingNote = null;
      body.replaceChildren();
      bar.replaceChildren();
      root.hidden = true;
      root.dataset['taskDrawer'] = 'closed';
      shell.dataset['taskDrawer'] = 'closed';
      options.onClose?.();
      const target = restoreFocus ? returnFocus() : null;
      returnFocus = () => null;
      if (target !== null && target.isConnected) target.focus();
    },
    isOpen() {
      return !root.hidden;
    },
    followScreen(state, bookId) {
      for (const [key, entry] of inlineLaunches) {
        if (entry.request.bookId !== bookId || !entry.request.mount?.isConnected) { entry.bar.dispose(); inlineLaunches.delete(key); }
      }
      if (root.hidden) return;
      const book = view === 'plan' ? request?.bookId ?? null : panelBookId;
      const kept = state === 'task-overview' || bookId !== null && bookId === book && COPILOT_SCREENS.includes(state);
      // The composer stays beside its own Book (TASK-006): anything else collapses it, the draft left with its Book.
      if (view === 'composer') {
        if (!kept) {
          parkComposer();
          composerReturn = null;
          surface.close(false);
        }
        return;
      }
      if (!kept) {
        surface.close(false);
        return;
      }
      if (view === 'dialogue' || view === 'launch') return;
      if (view === 'panel') {
        panel.refresh();
        return;
      }
      read();
    },
    interrupt() {
      for (const entry of inlineLaunches.values()) entry.bar.interrupt();
      interrupted = true;
      launchBar?.interrupt();
      ticket += 1;
      clearPoll();
      panel.stop();
      dialogueSurface.stop();
      composer.stop();
      disableAll();
    },
  };
  return surface;
}
