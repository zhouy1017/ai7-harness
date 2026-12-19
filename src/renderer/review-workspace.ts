import { triageKeyAction } from './triage-keys.js';
import { historyRecovery } from './history-recovery.js';
import { houseAnnotationWords } from './editorial-mark-labels.js';
import { serviceWords } from './service-wording.js';
import { reviewScopeLine } from './workbench/facts.js';
import { clearReviewReturn } from './review-return.js';
import { navigation, rendererApi } from './navigation-generation.js';
import { createLaunchBarPresentation, syncLaunchModelSettings } from './components/launch-bar.js';
import { createBookBrief, createRunBrief } from './book-brief.js';
import { createTaskSkillChoices } from './components/task-skill-choices.js';
import { taskSkillPreviewLines } from './skill-library-labels.js';
import { createDispatchChooser, rememberedDispatchChoice } from './components/dispatch-chooser.js';
import { reviewTier, REVIEW_TIER_LABELS, type ReviewModelTiers, type RuntimeExecutionConfig } from '../shared/runtime-execution-config.js';
import { standingBatchSuggestions, withoutAnchorMarkers } from '../shared/review-basis.js';
import { QUOTATION_CHECK_LABEL, QUOTATION_CONTEXT_LABEL, quotationLine, reviewConstraintLine } from '../shared/quotation-wording.js';
import { reviewReportExportButton } from './review-report-export.js';
import { reviewSynthesisGenerateRow, reviewSynthesisNode } from './review-synthesis.js';
import { technicalWords, identityWords, technicalLayerVisible } from './technical-layer.js';
import { modelEffortWords } from './model-effort-labels.js';
import { createSheet, sheetContent } from './components/sheet.js';
import { readActionDefaults, rememberActionDefaults, readEvidenceAssuranceLevel, rememberEvidenceAssuranceLevel } from './action-defaults.js';
import {
  createReviewChoices, effectiveCategories, localCheckCategory, localOnly, openingScope, reviewSheetRequest, sheetChapters, sheetPreparationReason,
  type SheetSelection, type SheetState,
} from './review-sheet-choices.js';
import { hideToast, showToast } from './components/toast.js';
import { reportResult, type StatusSetter } from './notifications.js';
import { filterChoices, menuPanel, enhanceSelect } from './components/controls.js';
import { recordedReviewBasisWords, reviewBasisWords } from './review-basis.js';
import { reviewExcludedHeading, reviewConsequenceEstimate, reviewReadFailedLine, reviewPartMoreName,
  REVIEW_STATISTICS_TOTALS_WHOLE, REVIEW_PART_MORE, REVIEW_PART_REREAD, REVIEW_PAGE_FAILED, REVIEW_REREAD } from './review-labels.js';
import { learningReasonAskCard } from './analysis-feedback.js';
import { COMPARISON_CARD_CONCEALED, COMPARISON_APPLY_HINT, COMPARISON_APPLY_LABEL, COMPARISON_REDO_OPENED } from './model-comparison-labels.js';
import { createModelComparison } from './model-comparison.js';
import { createFindingFeedback, feedbackBatchLockedLine, feedbackBatchNothingLocked, originalApplyBlock } from './finding-feedback.js';
import { appendTaskPlanPage, retainTaskPlanPages } from './analysis-paging.js';
import { TASK_PAGE_FAILED, TASK_SELECTED_CHAPTER_NOT_LOADED, taskPageMore } from './analysis-paging-labels.js';
import { LEARNING_AUDIT_KIND_LABELS } from './learning-audit-labels.js';
import {
  MAX_BATCH_APPLY_SUGGESTIONS,
  REVIEW_FINDING_SEVERITIES,
  REVIEW_FINDING_SEVERITY_LABELS,
  REVIEW_FINDING_STATUSES,
  REVIEW_FINDING_STATUS_LABELS,
  REVIEW_SCOPE_KINDS,
  REVIEW_SCOPE_LABELS,
  type ReviewChapterOptionProjection,
  type ReviewFindingPageRequest,
  type ReviewFindingProjection,
  type ReviewReportProjection,
  type ReviewRunCategoryProjection,
  type ReviewRunProjection,
  type ReviewScopeKind,
  type CapturedProcedureApplicabilityEntryProjection,
  type CapturedProcedureRunProjection,
  type ReviewWorkspaceCategoryProjection,
  type ReviewWorkspaceProjection,
  type RendererApi,
  type ResearchEvidenceBookProjection,
  type ServiceWireJobProjection as ServiceJobProjection,
} from '../shared/protocol.js';
import { findingResearchLines, readFindingResearch, readFindingSources, type FindingSourceEntry } from './research-evidence-labels.js';
import { findingEvidenceList, findingRetainedSources } from './research-evidence.js';
import { NATIVE_WEB_SWITCH, NATIVE_WEB_UNVERIFIED } from './native-web-labels.js';
import { createNativeWebNotices } from './native-web-report.js';
import { mountEvidenceWorkspace, type EvidenceWorkspaceSurface } from './evidence-workspace.js';
import { FACT_SEVERITY_LABELS } from './evidence-workspace-labels.js';
import { renderFactCard, renderFactLens as factLens } from './fact-card.js';
import {
  type FactualVerificationLensFilters,
  type FactualVerificationLensProjection,
  type FactualVerificationResultProjection,
} from '../shared/protocol.js';
import { reportExportLabel } from '../shared/report-wording.js';
import { applyOnce } from './manuscript-apply.js';
import { openKeepUsage, RULE_NOTE_WORDS, ruleNoteParts } from './rule-note.js';
import { AGREED_PLACES_WORDS } from './agreed-places.js';
import { AGREEMENT_SETTLED, RULE_NOTE_SENTENCES } from '../shared/protocol/rule-note.js';
import { mountHouseWordList } from './house-word-list.js';
import { houseSavedAt } from './house-word-list-labels.js';
import { parseBookTerms, validBookTerms } from '../shared/protocol/deterministic.js';
import type { BookTermEntry } from '../shared/protocol/procedures.js';
import { openProcedureCapture } from './procedure-capture.js';
import {
  ProcedureChoiceRequests,
  procedureChoiceSelection,
  procedureSheetCloseStatus,
  settleProcedureChoice,
  procedurePreparationPin,
  ProcedureRecommendationSelection,
  mountProcedureRecommendation,
  type ProcedureChoiceOutcome,
} from './procedure-choice.js';
import {
  CAPTURE_ACTION,
  SHEET_PROCEDURE_LABEL,
  SHEET_PROCEDURE_NONE,
  SHEET_PROCEDURE_NONE_ENABLED,
  SHEET_PROCEDURE_VERSION_LABEL,
  sheetProcedureOption,
  sheetProcedureVersionOption,
  runProcedureLeftOutView,
  runProcedureLine,
  sheetProcedureLines,
} from './captured-procedure-labels.js';
import { localInstantLabel } from './plan-preview-labels.js';
import { mountManuscriptExport } from './manuscript-export.js';
import { exportOpenAccessibleName } from './manuscript-export-labels.js';
import { TASK_PLAN_OPEN_START, taskPlanSummaryLine } from './task-drawer-labels.js';
import {
  REVIEW_ACTION_LABELS,
  REVIEW_ANCHOR_CHANGED,
  REVIEW_BATCH_ALL_OR_NONE,
  REVIEW_BATCH_NOTHING,
  REVIEW_BATCH_REFUSED,
  REVIEW_BATCH_SETTLED,
  REVIEW_BLOCK_GONE,
  REVIEW_CANNOT_APPLY,
  REVIEW_CANNOT_CONVERT,
  REVIEW_CAPABILITY_REASON,
  REVIEW_CARD_HEADING,
  deliverableCoverageView,
  reviewCategoryPill,
  REVIEW_CHAPTER_FROM,
  REVIEW_CHAPTER_PLACEHOLDER,
  REVIEW_CHAPTER_TO,
  REVIEW_CONSEQUENCE_TERMS,
  REVIEW_CONTINUE_NOTE,
  REVIEW_INFLUENCE_HEADING,
  REVIEW_INFLUENCE_STOP_NOTE,
  REVIEW_SCOPE_CANCEL_NOTE,
  REVIEW_SCOPE_STOP_NOTE,
  reviewInfluenceLine,
  reviewInfluenceMaterialLine,
  reviewInfluenceMore,
  reviewMarkerRemediationLine,
  REVIEW_CONVERT_NOTE,
  REVIEW_CONVERT_RATIONALE,
  REVIEW_CONVERT_TO,
  REVIEW_CONVERT_TO_HINT,
  REVIEW_COVERAGE_HEADING,
  REVIEW_COVERAGE_PILLS,
  REVIEW_EXPORT_NEEDS_REPORT,
  REVIEW_FILTER_ALL,
  REVIEW_FILTER_LABELS,
  REVIEW_IGNORE_LABEL,
  REVIEW_LEDE,
  REVIEW_NOT_DO,
  REVIEW_NO_FILTERED_FINDINGS,
  reviewNoFindingsLine,
  earlierFindings,
  REVIEW_BATCH_DONE,
  REVIEW_SETTLED_DETAILS,
  REVIEW_UNDO,
  REVIEW_NO_RUNS,
  REVIEW_PLAN_HEADING,
  REVIEW_PROGRESS_HEADING,
  REVIEW_REPORT_HEADING,
  REVIEW_REPORT_NO_MUST_ITEMS,
  REVIEW_REPORT_OVERVIEW_COLUMNS,
  REVIEW_REPORT_STATISTICS_CHAPTER,
  REVIEW_REPORT_TOTAL,
  REVIEW_REPORT_WAIT_RUNNING,
  REVIEW_RESULTS_HEADING,
  REVIEW_RISK_POINT,
  REVIEW_RUNS_HEADING,
  REVIEW_RUN_STATE_PILLS,
  REVIEW_SCOPE_LEGEND,
  REVIEW_SEVERITY_PILLS,
  REVIEW_SHEET_TITLE,
  REVIEW_STATUS_LINES,
  REVIEW_STATUS_PILLS,
  REVIEW_WORKSPACE_UNAVAILABLE,
  reviewAuthorizedLine,
  reviewBatchAppliedLine,
  reviewBatchUndoneLine,
  REVIEW_BATCH_UNDO_FAILED,
  REVIEW_IGNORE_DEFAULT_REASON,
  reviewBatchCappedLine,
  reviewBatchExcludedLine,
  reviewBatchItemLine,
  reviewBatchReadyLine,
  reviewBatchScopeLine,
  reviewCategoryProgressLine,
  reviewChapterOptionLabel,
  reviewClauseLine,
  reviewCountsLine,
  reviewChangedScopeNotes,
  reviewCoverageChanges,
  reviewCoverageLastReview,
  reviewCreatedLine,
  reviewFilteredLine,
  reviewFindingLocation,
  reviewGenerateReportLabel,
  reviewGroupCountLine,
  reviewIgnoreReasonLine,
  reviewIgnoreReasonProblem,
  reviewLiveLine,
  reviewManuscriptLine,
  reviewPlanCategoriesLine,
  reviewQuote,
  reviewReplacementLine,
  reviewWrittenLine,
  reviewWrittenSourceLine,
  reviewWithheldLine,
  reviewReportAppendixLine,
  reviewReportConfigurationLine,
  reviewReportExcludedLine,
  reviewReportFindingHeading,
  reviewReportFindingLines,
  reviewReportGeneratedLine,
  reviewReportMustItemLine,
  reviewReportStateWords,
  reviewReportOmittedLine,
  reviewReportTotalsLine,
  reviewReportVersionLine,
  reviewRunHeading,
  reviewRunLine,
  reviewRunMetaLine,
  reviewMinuteLabel,
  reviewRunReportLine,
  reviewRunsTruncatedLine,
  reviewShownLine,
  reviewTotalLine,
  type ReviewAction,
  type ReviewPill,
} from './review-labels.js';

/**
 * ②B 审阅 (Issue #417; editor-surfaces §4, V2-UX-REV-001 to REV-013, MARK-010, FIND-002): the Book-level
 * review destination. One card holds the coverage matrix, the 审阅记录 and 新建审阅, and below them the
 * opened Review Run — each category's progress, its findings as
 * they become actionable (REV-008), and its versioned Report. 新建审阅 uses the shared non-modal sheet.
 *
 * Everything here reads the service's projection and asks the service again after every action: a
 * finding's status, a Run's state and every count come from the records, never from this surface. A
 * decision on a finding goes through the mark and Apply operations with the finding's mark, so the
 * manuscript and 审阅 are one record family; 忽略并说明 is the only review-owned disposition.
 */
export interface ReviewFocus {
  readonly reviewRunId: string;
  /** The finding to bring into view and focus once the Run is on screen; `null` for the Run alone. */
  readonly findingId: string | null;
}

export interface ReviewWorkspaceSurface {
  openNew(): void;
  /** Read the workspace for the first time; called once the destination is on screen. */
  start(): void;
  /** Read the workspace again: the Task Drawer's bar just approved the Run on show (Issue #420, S74a). */
  refresh(): void;
  /** Stop polling, close the sheet, and let nothing still in flight paint again: the screen is being replaced. */
  destroy(): void;
}

type ReviewApi = Partial<Pick<RendererApi, 'inspectBookSeries' | 'inspectHouseWordList' | 'saveHouseWordList' | 'skillLibrary' | 'inspectBookBrief' | 'updateBookBrief'>> & Pick<
  RendererApi,
  'getModelServiceSettings' | 'previewTaskLaunch' | 'launchReviewRun' | 'inspectReviewWorkspace' | 'prepareReviewRun' | 'continueReviewRun' | 'cancelReviewRun' | 'recordReviewFindingDisposition' | 'recordLearningReasonAsk' |
  'getTaskPlanPage' | 'searchReferableMaterials' | 'readAgreement' | 'recordAgreement' |
  'getBookWorkbenchRoute' | 'recordLearningSupervision' |
  // 模型自带的联网搜索与读取网页：一次运行的记录，以及编辑按下的改用 (Issue #1771).
  'inspectNativeWebSwitch' | 'switchFailedNativeWeb' |
  'generateReviewReport' | 'generateReviewSynthesis' | 'applyChangeSuggestion' | 'applyChangeSuggestionBatch' | 'getManuscriptApplyOutcome' | 'inspectApplyReceipt' |
  'recordChangeSuggestionDecision' | 'updateEditorialMark' | 'getEditorialMarkCard' | 'reverseAppliedChangeSuggestion' |
  // 撤销本批应用 as the batch's editor step (Issue #1654).
  'inspectEditorHistory' | 'undoManuscript' | 'getManuscriptWindowAt' |
  'reviewManuscriptExport' | 'chooseManuscriptExportDestination' | 'approveManuscriptExport' | 'revealManuscriptExport' |
  // 可复用工序 (Issue #65, S30; ADR 0087): capture from a finished Run, and 按已保存的工序 on 新建审阅.
  'inspectProcedureCapture' | 'saveCapturedProcedure' | 'saveDeveloperProposal' | 'inspectCapturedProcedureApplicability' | 'inspectCapturedProcedureRun' | 'recommendProcedures' | 'procedureLibrary' |
  // 事实核查's retained sources on its finding cards (Issue #425, S70).
  'inspectProposalWorkspace' | 'inspectResearchEvidence' |
  // The Fact-check Lens and the Evidence Workspace (Issue #901).
  'inspectFactualVerification' | 'inspectEvidenceWorkspace' | 'recordVerificationReviewDecision' | 'prepareCorrectionProposal' | 'saveCorrectionProposal' |
  // A source's 复制链接 and 在浏览器中打开 (Issue #1683).
  'openSourceInBrowser' | 'runEditorClipboardCommand' |
  // 审阅卡片的反馈 (#1770 C2).
  'inspectReviewFindingDialogue' | 'followUpReviewFinding' | 'adoptReviewFindingRevision' | 'rememberReviewFindingFeedback' |
  // 换模型试读 (#1937).
  'previewModelComparison' | 'startModelComparison' | 'stopModelComparison' | 'inspectModelComparison'
>;

export interface MountReviewWorkspaceOptions {
  /** The destination's panel: the surface appends its heading and its host, and the caller its persistent actions after them. */
  root: HTMLElement;
  bookId: string;
  bookTitle: string;
  focus: ReviewFocus | null;
  /** 运行此工序… from 知识库 (Issue #65, S30): the Captured Procedure the 新建审阅 sheet opens filled from, once the Book is read. */
  procedureId?: string | null;
  /** 去审阅 from 书系 (#1522): the categories the 新建审阅 sheet opens with chosen, once the Book is read. */
  categories?: ReadonlyArray<string> | null;
  api: ReviewApi;
  awaitServiceJob(initial: ServiceJobProjection, onProgress: (job: ServiceJobProjection) => void): Promise<ServiceJobProjection>;
  technicalDetails(gridClass: string | undefined, ...rows: ReadonlyArray<HTMLElement>): HTMLElement;
  /** The status line; `settle` ends an error this page raised once a read succeeds again (Issue #1592). */
  setStatus: StatusSetter;
  errorMessage(error: unknown, fallback: string): string;
  errorCode(error: unknown): string | null;
  /** 打开稿件 — the manuscript at the editor's last position, as the destination's own action opens it. */
  openManuscript(): Promise<void>;
  /** 回到原文: the manuscript at the finding's block, with the mark's card open when the mark still stands. */
  goToText(target: { ordinal?: number | undefined; manuscriptId: string; branchId: string; blockId: string; markId: string | null }): Promise<void>;
  /** 查看计划并开始 (S72 D4, S74a A5): a Review Run's plan opens in the Task Drawer, whose bar approves it. */
  openProposalWorkspace?(input: { manuscriptId: string; branchId: string; resultId: string | null }): void;
  openPlan(reviewRunId: string): void;
  openSearchSettings?(): void;
  openRules?(): void;
  /** The Run on show changed state: the drawer reads its plan again if it shows it. */
  registerCommands?(handlers: Record<string, () => void>): () => void;
  planChanged(): void;
  /** 开始审阅 recorded this Run's authorization from the sheet, as the drawer's 开始任务 would (ADR 0096 §3). */
  recorded?(reviewRunId: string): void;
  /** 在来源与证据中查看 (Issue #901): the Book's 来源与证据 view, brought to one retained source. */
  openSource?(evidenceId: string): void;
  /** 查看学习来源链 (Issue #912; LAUD-004): 学习回溯 opened at one material's Learning Lineage Explorer. */
  openLearningLineage?(bookId: string, materialKey: string, reviewRunId: string): void;
}

type Filters = Omit<ReviewFindingPageRequest, 'findingsAfterOrdinal' | 'excludedAfterOrdinal'>;
type FilterName = 'category' | 'severity' | 'status' | 'chapter';

interface IgnoreForm {
  readonly findingId: string;
  reason: string;
  problem: string | null;
}

interface ConvertForm {
  readonly findingId: string;
  readonly markId: string;
  readonly blockId: string;
  proposedText: string;
  rationale: string;
  problem: string | null;
}

/** 用这一条 of 换模型试读 (#1937): the card's own Apply, started from the trial's words and confirmed by the editor. */
interface TrialForm { readonly findingId: string; text: string }

interface BatchItem {
  readonly findingId: string;
  readonly markId: string;
  readonly blockId: string;
  readonly quote: string;
  readonly replacement: string;
}

interface BatchStrip {
  readonly categoryId: string;
  readonly items: ReadonlyArray<BatchItem>;
  readonly excluded: number; readonly locked: number; readonly nothing: string;
  readonly capped: boolean;
  /** 批量采纳机械修正 alone: how many of the listed suggestions rest on a table of each strength (ADR 0106 §7). */
  readonly strengths: ReadonlyArray<{ readonly label: string; readonly count: number }>;
  problem: string | null;
  /** The Effect was refused or its outcome is unknown: only 重新准备应用 is offered, never the same 确认应用 again. */
  refused: boolean;
  capability: boolean;
  unknown: boolean;
}

/** 运行此工序… names a Procedure Definition version as `id@version`; a Captured Procedure is named by its UUID alone. */
const PROCEDURE_DEFINITION_KEY = /^ai7-procedure\/[^@]+@[1-9][0-9]*$/u;

/** A step identity no step has: 撤销本批应用 when its batch is no longer the newest step, which the service refuses by name. */
const BATCH_STEP_GONE = '00000000-0000-4000-8000-000000000000';
const NO_FILTERS: Filters = { categoryId: null, severity: null, status: null, chapterBlockId: null };
const FILTER_KEYS: Readonly<Record<FilterName, keyof Filters>> = {
  category: 'categoryId',
  severity: 'severity',
  status: 'status',
  chapter: 'chapterBlockId',
};
/** The 章节 choices a long Book's workspace carries in part (Issue #996), read on by the sheet's range and the findings filter. */
const CHAPTER_PAGE_PATH = 'scopeOptions.chapters.chapters';
/**
 * The report's lists and the local check's 未生成批注 a workspace too large for one reply carries in part (Issue #1592),
 * read on in order with the opened Run's identity. (The report's referenced rules page too; this page does not show them.)
 */
const REPORT_PAGE_PATHS = {
  mustItems: 'run.report.record.mustItems.items',
  statistics: 'run.report.record.statistics.rows',
  findings: 'run.report.record.findings.entries',
  localExcluded: 'run.localCheck.excluded',
} as const;
/** A finding's mark that 回到原文 can open a card on: it still stands on the manuscript. */
const LIVE_MARK_STATUSES: ReadonlySet<string> = new Set(['open', 'resolved', 'applied']);
const CAPABILITY_CODE = 'AI7_EDITOR_CAPABILITY_INVALID';
/** How many pages 查看任务 reads to bring its finding into view, and the batch strip reads to list its category. */
const MAX_FOLLOW_PAGES = 40;
/** ②A's refresh interval while a Run executes. */
const POLL_MS = 250;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = identityWords(text, className);
  if (tag === 'button') node.className = `${node.className} btn`.trim();
  return node;
}

/** The finding card discloses the recorded rules on demand through native details/summary. */
export function findingReferencedRules(finding: Pick<ReviewFindingProjection, 'referencedRuleVersions'>): HTMLDetailsElement | null {
  if ((finding.referencedRuleVersions?.length ?? 0) === 0) return null;
  const disclosure = el('details', 'review-referenced-rules');
  disclosure.dataset['referencedRules'] = '';
  disclosure.append(el('summary', 'status-pill', '已参考规则'));
  const rules = el('ul');
  for (const rule of finding.referencedRuleVersions ?? []) rules.append(el('li', undefined,
    `${rule.text}${technicalWords(` · 本社审阅偏好 v${rule.ordinal} · ${rule.versionId} · 行 ${rule.lineIndex + 1}`)}`));
  disclosure.append(rules);
  return disclosure;
}

let identities = 0;
function uid(prefix: string): string {
  identities += 1;
  return `review-${prefix}-${identities}`;
}

function pillElement(text: string, pill: ReviewPill): HTMLElement {
  const node = el('span', `state-term status-pill review-pill review-pill-${pill.tone}`, text);
  node.dataset['pillTone'] = pill.tone;
  node.dataset['pillShape'] = pill.shape;
  return node;
}

/** What a projection is apart from the running category's measured progress, which changes with every poll. */
function openedRunId(projection?: ReviewWorkspaceProjection | null): string | null {
  return projection?.run?.reviewRunId ?? projection?.historical?.issue.reviewRunId ?? null;
}

function stableKeyOf(projection: ReviewWorkspaceProjection): string {
  const run = projection.run;
  return JSON.stringify(run === null ? projection : { ...projection, run: { ...run, categories: run.categories.map((category) => ({ ...category, progress: null })) } });
}

/** A control's identity across a re-render: what it does, and the finding, category, Run or field it belongs to. */
function focusKeyOf(node: HTMLElement): string {
  return [
    node.tagName,
    node.dataset['reviewAction'] ?? '',
    node.dataset['evidenceFocus'] ?? '',
    node.closest<HTMLElement>('[data-review-filter]')?.dataset['reviewFilter'] ?? '',
    node.dataset['filterValue'] ?? '',
    node.dataset['reviewField'] ?? '',
    node.closest<HTMLElement>('[data-finding-id]')?.dataset['findingId'] ?? '',
    node.closest<HTMLElement>('[data-review-category]')?.dataset['reviewCategory'] ?? '',
    node.closest<HTMLElement>('[data-review-run-id]')?.dataset['reviewRunId'] ?? '',
    node.closest<HTMLElement>('[data-review-page]')?.dataset['reviewPage'] ?? '',
  ].join('|');
}

// Session navigation hints, scoped by Book; never persisted as editorial authority.
type ReviewPlace = { runId: string | null; filters: Filters; pages: number; collapsed: string[];
  history: boolean; excluded: boolean; excludedPages: number; scroll: number; findingId: string | null;
  /** The finding card the editor left from and where it stood in the window then; the way back puts it there again. */
  anchor: { findingId: string; top: number } | null };
const reviewSessions = new WeakMap<Document, Map<string, ReviewPlace>>();

export function mountReviewWorkspace(options: MountReviewWorkspaceOptions): ReviewWorkspaceSurface {
  const reviewPlaces = reviewSessions.get(document) ?? new Map<string, ReviewPlace>();
  reviewSessions.set(document, reviewPlaces);
  const retained = options.focus === null ? reviewPlaces.get(options.bookId) : undefined;
  clearReviewReturn(options.bookId);
  let pendingNew = false;
  const { api, bookId } = options;
  let destroyed = false;
  let generation = 0;
  /** The read now in flight, if any: a decision that settles meanwhile is read again, never painted over by an older answer. */
  let readTicket: number | null = null;
  let pollTimer: number | undefined;
  let projection: ReviewWorkspaceProjection | null = null;
  let stableKey = '';
  let working = false;
  let card: HTMLElement | undefined;
  let focusFindingId: string | null = options.focus?.findingId ?? retained?.findingId ?? null;
  let restoreScroll = retained?.scroll;
  /**
   * Where the page stood when 回到原文 was pressed: what the way back returns to. Read then, since by the time 审阅 is left the
   * manuscript is already being drawn and the page may have moved.
   */
  let leaveScroll: number | undefined;
  let leaveAnchor: ReviewPlace['anchor'] = null;
  const scroller = (): Element | null => document.scrollingElement ?? options.root.parentElement;
  const pageScroll = (): number => scroller()?.scrollTop ?? 0;
  const cardOf = (findingId: string): HTMLElement | null => card?.querySelector<HTMLElement>(`article.review-finding[data-finding-id="${findingId}"]`) ?? null;
  /** Remembers where the page and the finding's card stand as a jump to the manuscript begins. */
  const rememberLeave = (findingId: string | null): void => {
    leaveScroll = pageScroll();
    const left = findingId === null ? null : cardOf(findingId);
    leaveAnchor = findingId === null || left === null ? null : { findingId, top: left.getBoundingClientRect().top };
  };
  /**
   * Back where the editor was (Issue #1525): the card they left at the place on screen it had then. Held while the return settles —
   * every paint and every change of the page's size puts it back — and let go at the editor's first scroll, click or key.
   */
  let anchor: ReviewPlace['anchor'] = retained?.anchor ?? null;
  const holdAnchor = (): boolean => {
    const held = anchor === null ? null : cardOf(anchor.findingId);
    const page = scroller();
    if (anchor === null || held === null || page === null) return false;
    const drift = held.getBoundingClientRect().top - anchor.top;
    if (Math.abs(drift) >= 1) page.scrollTop += drift;
    return true;
  };
  // A scroll the editor did not make (none of their wheel, pointer, key or touch came first) is undone while the return settles.
  const holdOnScroll = (): void => { holdAnchor(); };
  const releaseAnchor = (): void => {
    anchor = null;
    anchorWatch?.disconnect();
    for (const type of ['wheel', 'pointerdown', 'keydown', 'touchstart'] as const) document.removeEventListener(type, releaseAnchor, true);
    document.removeEventListener('scroll', holdOnScroll, true);
  };
  let anchorWatch: ResizeObserver | undefined;
  if (anchor !== null) {
    for (const type of ['wheel', 'pointerdown', 'keydown', 'touchstart'] as const) document.addEventListener(type, releaseAnchor, true);
    document.addEventListener('scroll', holdOnScroll, true);
    anchorWatch = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { holdAnchor(); }) : undefined;
  }
  let focusPages = 0;
  let focusRunHeading = false;
  let pendingProcedureId: string | null = options.procedureId ?? null;
  let pendingCategories: ReadonlyArray<string> | null = options.categories ?? null;
  const query: { reviewRunId: string | null; filters: Filters; pages: number } = {
    reviewRunId: options.focus?.reviewRunId ?? retained?.runId ?? null,
    filters: { ...(retained?.filters ?? NO_FILTERS) },
    pages: retained?.pages ?? 1,
  };
  /** The categories the editor folded closed, by category id; kept across redraws and the way back from a finding. */
  const collapsedGroups = new Set<string>(retained?.collapsed);
  let factFiltersOpen = false;
  let exportMenuOpen = false;
  /** Whether 切换历史记录 / 查看覆盖矩阵 is open; kept across redraws (Issue #1413 cluster 6). */
  let historyOpen = retained?.history ?? false;
  /** Whether 历史 is open: as the fold on screen shows it, or as last kept while none is drawn. */
  const historyShown = (): boolean => card?.querySelector<HTMLDetailsElement>('details.review-history-fold')?.open ?? historyOpen;
  const ui: { ignore: IgnoreForm | null; convert: ConvertForm | null; trial?: TrialForm | null; batch: BatchStrip | null; capabilityFindingId: string | null;
    applied?: { categoryId: string; count: number; skipped: number; locked?: number } | null; } = {
    ignore: null,
    convert: null,
    batch: null,
    capabilityFindingId: null,
  };
  let sheetState: SheetState | null = null;
  /** The editor closed the applied batch's strip with 完成: it is not shown again from the step while this page stands. */
  let batchDismissed = false;
  /** The Run and manuscript state the batch step was last read for (ollowBatchStep). */
  let batchStepReadFor: string | null = null;
  let estimateGeneration = 0;
  /** The Run whose 取消任务 waits for its confirmation (Issue #64, S29b); `null` while none does. */
  let scopeCancel: string | null = null;
  let sheetOpening = false;
  /** Redraws what follows from the sheet's choices in place; set while the sheet is open. */
  let sheetUpdate: () => void = () => undefined;
  /** A control a re-render has only just created and focus belongs on: a form's field once it opens, the strip once it is listed. */
  let pendingFocus: { findingId: string | null; field: string } | null = null;

  const host = el('div', 'review-host');
  host.dataset['reviewBookId'] = bookId;
  // The running progress is announced from one element that outlives every re-render; a live region that
  // is itself replaced is never heard.
  const live = el('p', 'review-live');
  live.setAttribute('role', 'status');
  live.setAttribute('aria-live', 'polite');
  const sheet = createSheet('review-sheet');
  let usage: HTMLDialogElement | undefined;
  const sheetTitleId = uid('sheet-title');
  sheet.setAttribute('aria-labelledby', sheetTitleId);
  host.append(live, sheet);
  options.root.append(host);

  // The 审阅报告's export (Issue #500, S64b part 2; ADR 0079 §3.4): ④ 导出's own card, drawn into one slot that every
  // render of the report section takes back under its actions, so a card open across a redraw keeps its state. It
  // belongs to the Run whose report it exports and closes when another Run is opened; an export changes nothing here.
  const exportSlot = el('div', 'review-report-export-slot');
  let exportRunId: string | null = null;
  const exporter = mountManuscriptExport({
    root: exportSlot,
    bookId,
    api,
    technicalDetails: options.technicalDetails,
    setStatus: options.setStatus,
    errorMessage: options.errorMessage,
    onChanged: () => undefined,
    openerOf: () => host.querySelector<HTMLElement>('.review-header-export > summary'),
  });

  const movePending = (direction: number): void => {
    if (working || sheet.open || !projection?.run) return;
    const findings = visiblePending(projection.run);
    const active = document.activeElement?.closest<HTMLElement>('article[data-finding-id]')?.dataset['findingId'];
    const index = findings.findIndex((entry) => entry.finding.findingId === active);
    const target = findings[index < 0 ? (direction > 0 ? 0 : findings.length - 1) : (index + direction + findings.length) % findings.length]?.article;
    target?.focus({ preventScroll: true }); target?.scrollIntoView({ block: 'nearest' });
  };
  /** The pending findings on show, in order: a card inside a collapsed category cannot take focus, so it is passed over. */
  const visiblePending = (run: ReviewRunProjection): Array<{ finding: ReviewFindingProjection; article: HTMLElement }> => run.findings.flatMap((finding) => {
    if (finding.status !== 'pending') return [];
    const article = card?.querySelector<HTMLElement>(`article[data-finding-id="${finding.findingId}"]`) ?? null;
    for (let fold = article?.closest<HTMLDetailsElement>('details') ?? null; fold !== null; fold = fold.parentElement?.closest<HTMLDetailsElement>('details') ?? null) {
      if (!fold.open) return [];
    }
    return article === null ? [] : [{ finding, article }];
  });
  const unregisterCommands = options.registerCommands?.({
    'view.nextPending': () => movePending(1),
    'view.previousPending': () => movePending(-1),
  });

  // ---- reading --------------------------------------------------------------------------------------

  const filtersInput = (): Filters => ({ ...query.filters });

  /**
   * The Book's retained external sources, read beside a Run that has 事实核查 (Issue #425, S70): each of its finding cards
   * lists the sources retained for it, or why there is none. A read that fails leaves the cards as they were.
   */
  let research = new Map<string, ResearchEvidenceBookProjection>();
  // Each factual finding's sources as its card lists them (Issue #1174): the result's, less the excluded, joined to 来源与证据.
  let evidence = new Map<string, FindingSourceEntry[]>();
  const reasonAsks = new Map<string, HTMLElement>();
  const offerReasonAsk = (findingId: string, decisionId: string | null | undefined): void => {
    if (!decisionId) return;
    void api.recordLearningReasonAsk({ action: 'offer', decisionId }).then((ask) => {
      if (ask === null || destroyed) return;
      reasonAsks.set(findingId, learningReasonAskCard(ask, api));
      if (projection?.run) paintFinding(projection.run, findingId);
    }).catch(() => {});
  };
  // 审阅卡片的反馈 (#1770 C2): a model-reviewed finding's dialogue, its versions and the one explicit Apply (finding-feedback.ts).
  // Applying is one of this page's actions, so the manuscript is written by one at a time; sending is not, and holds nothing.
  const findingFeedback = createFindingFeedback({
    api, setStatus: options.setStatus, errorMessage: options.errorMessage, working: () => working,
    workspaceReports: (error) => isCapabilityRefusal(error),
    adopt: (finding, perform, replacement) => {
      const shown = projection?.run?.findings.find((entry) => entry.findingId === finding.findingId);
      if (shown === undefined) return Promise.resolve();
      ui.capabilityFindingId = null;
      return act(REVIEW_STATUS_LINES.applying, REVIEW_STATUS_LINES.applyUnknown, async () => {
        if (!await perform()) return false;
        settleFinding(shown, { status: 'handled', statusLabel: REVIEW_FINDING_STATUS_LABELS.handled, statusDetail: REVIEW_SETTLED_DETAILS.applied, markStatus: 'applied',
          ...(replacement === null || replacement === shown.replacement ? {} : { written: { text: replacement, from: 'revision' } }) });
        return true;
      }, capabilityRefusal(shown), shown);
    },
  });
  // 换模型试读 (#1937): reads beside the card and writes nothing; what the editor takes from it goes through this card's own steps.
  const modelComparison = createModelComparison({
    api, root: host, settings: () => api.getModelServiceSettings(), setStatus: options.setStatus, errorMessage: options.errorMessage,
    use: ({ findingId }, text, note) => {
      const run = projection?.run, shown = run?.findings.find((entry) => entry.findingId === findingId);
      if (run == null || shown === undefined || working) return;
      ui.ignore = ui.convert = ui.trial = null;
      if (shown.output === 'annotation') { void openConvert(run, shown, { text, note }); return; }
      ui.trial = { findingId, text };
      pendingFocus = { findingId, field: 'trial-text' };
      paintFinding(run, findingId);
      applyPendingFocus();
    },
    changed: (findingId) => { if (!destroyed && projection?.run) paintFinding(projection.run, findingId); },
    returnToCard: ({ findingId }) => { card?.querySelector<HTMLElement>(`article[data-finding-id="${findingId}"]`)?.focus(); },
    redo: ({ findingId, categoryId, chapterBlockId }) => {
      const opener = card?.querySelector<HTMLElement>(`article[data-finding-id="${findingId}"]`);
      if (opener == null) return;
      void openSheet({ categories: [categoryId], scope: 'chapters', from: chapterBlockId, to: chapterBlockId }, opener);
      options.setStatus(COMPARISON_REDO_OPENED);
    },
  });
  /**
   * The Fact-check Lens (Issue #901; FACT-004/005/007): the 事实核查 category's Versioned Verification Results, a bounded page at a
   * time over the service's cursor, with its own filters; and the Evidence Workspace each open row holds, kept across repaints.
   */
  const NO_FACT_FILTERS: FactualVerificationLensFilters = { chapterBlockId: null, outcome: null, severity: null, sourceCondition: null, actionNeed: null };
  const fact: { reviewRunId: string | null; lens: FactualVerificationLensProjection | null; results: FactualVerificationResultProjection[]; next: number | null; pages: number;
    filters: FactualVerificationLensFilters; open: Map<string, EvidenceWorkspaceSurface> } = { reviewRunId: null, lens: null, results: [], next: null, pages: 1, filters: { ...NO_FACT_FILTERS }, open: new Map() };
  /** The finding a deep link arrived for: its fact card is drawn expanded once (Issue #1683 item 8). */
  let factArrival: string | null = options.focus?.findingId ?? null;
  const clearFactual = (reset: boolean): void => {
    for (const surface of fact.open.values()) surface.destroy();
    fact.open.clear();
    fact.lens = null;
    fact.results = [];
    fact.next = null;
    // A Lens painted for the cleared identity goes with it, even when no repaint follows: a pending or rejected read keeps the card.
    for (const section of Array.from(host.querySelectorAll<HTMLElement>('.fact-lens'))) section.remove();
    if (reset) {
      fact.reviewRunId = null;
      fact.pages = 1;
      fact.filters = { ...NO_FACT_FILTERS };
    }
  };
  const loadFactual = async (run: ReviewWorkspaceProjection['run'], ticket: number): Promise<void> => {
    const current = (): boolean => !destroyed && ticket === generation && host.isConnected;
    if (!current()) return;
    const factual = run?.categories.find((category) => category.categoryId === 'factual-review');
    if (run === null || factual === undefined || !(factual.state === 'settled' ||
      ((factual.state === 'failed' || factual.state === 'interrupted') && factual.findingsCount > 0))) {
      clearFactual(true);
      return;
    }
    if (fact.reviewRunId !== run.reviewRunId) clearFactual(true);
    fact.reviewRunId = run.reviewRunId;
    const filters = { ...fact.filters };
    const pages = fact.pages;
    try {
      let page = await api.inspectFactualVerification({ bookId, reviewRunId: run.reviewRunId, after: null, ...filters });
      if (!current()) return;
      if (page.bookId !== bookId || page.reviewRunId !== run.reviewRunId) { clearFactual(false); return; }
      const results = [...page.results];
      for (let count = 1; count < pages && page.nextCursor !== null; count += 1) {
        page = await api.inspectFactualVerification({ bookId, reviewRunId: run.reviewRunId, after: page.nextCursor, ...filters });
        if (!current()) return;
        if (page.bookId !== bookId || page.reviewRunId !== run.reviewRunId) { clearFactual(false); return; }
        results.push(...page.results);
      }
      fact.lens = page;
      fact.results = results.filter((result) => result.reviewRunId === run.reviewRunId);
      fact.next = page.nextCursor;
      const identities = new Set(fact.results.map((result) => result.resultId));
      for (const [id, surface] of fact.open) {
        if (identities.has(id)) continue;
        surface.destroy();
        fact.open.delete(id);
      }
    } catch {
      if (current()) clearFactual(false);
    }
  };
  const loadResearch = async (run: ReviewWorkspaceProjection['run']): Promise<void> => {
    const next = new Map<string, ResearchEvidenceBookProjection>();
    const task = run?.categories.find((category) => category.categoryId === 'factual-review')?.taskIntentId;
    if (run !== null && task != null) {
      for (const finding of run.findings.filter((entry) => entry.categoryId === 'factual-review')) {
        try { next.set(finding.findingId, await readFindingResearch(api, bookId, task, finding.findingId)); } catch { /* The read failure grants no source. */ }
      }
    }
    research = next;
    evidence = run === null || task == null ? new Map() : await readFindingSources(api, bookId, run.reviewRunId, next);
  };

  /**
   * Whether 在专用工作区审阅 is offered, by Run (Issue #1767). The button used to arrive after the card was drawn, take the end of
   * the Run's row, and move 开始审阅, 更多 and the export entry out from under the pointer. Now only a Run whose answer is not
   * known yet waits for it, before its first card; every later draw shows the answer it has and asks again behind the card, as
   * before, so no later read waits. Only the newest answer counts, and a read that a newer one has overtaken neither asks nor
   * is answered: the card on screen is drawn from an answer read for it. A changed answer draws the card again, and a refused
   * read offers nothing new.
   */
  const workspaceOffers = new Map<string, { offered: boolean; drawn: boolean }>();
  let offerAsk = 0;
  const askOffer = async (run: ReviewRunProjection, current: () => boolean = () => true): Promise<boolean> => {
    const ask = ++offerAsk;
    let offered = workspaceOffers.get(run.reviewRunId)?.offered ?? false;
    try {
      offered = (await api.inspectProposalWorkspace({ manuscriptId: run.manuscript.manuscriptId, branchId: run.manuscript.branchId, resultId: run.reviewRunId })).offerWorkspace;
    } catch { /* Nothing new is offered. */ }
    if (destroyed || ask !== offerAsk || !current()) return false;
    const known = workspaceOffers.get(run.reviewRunId);
    if (known?.offered === offered) return false;
    workspaceOffers.set(run.reviewRunId, { offered, drawn: false });
    return (known?.offered ?? false) !== offered;
  };
  const loadOffer = async (run: ReviewWorkspaceProjection['run'], ticket: number): Promise<void> => {
    const current = (): boolean => !destroyed && ticket === generation;
    if (run === null || !options.openProposalWorkspace || workspaceOffers.has(run.reviewRunId) || !current()) return;
    // A card of this Run that is already on screen (a Run just started) is drawn again with the answer.
    if (await askOffer(run, current)) stableKey = '';
  };
  /** A draw of the Run's card: an answer it is the first to show was only just read; any other is asked again behind it. */
  const followOffer = (run: ReviewRunProjection): void => {
    if (!options.openProposalWorkspace) return;
    const offer = workspaceOffers.get(run.reviewRunId);
    if (offer !== undefined && !offer.drawn) { offer.drawn = true; return; }
    void askOffer(run).then((changed) => { if (changed && projection?.run?.reviewRunId === run.reviewRunId) renderCard(projection); });
  };

  /** The workspace with as many pages of findings as the editor has asked to see, read one after another. */
  let excludedPages = retained?.excludedPages ?? 1;
  let excludedOpen = retained?.excluded ?? false;
  let synthesisDisclosure: { runId: string; open: boolean } | null = null;
  // What this opening has read of each category Run's own web tools (Issue #1771), for the one Review Run on screen. Nothing
  // here starts a task; only the editor's press on an offer the service made does.
  const nativeWeb = createNativeWebNotices({ bookId, api, openSearchSettings: options.openSearchSettings,
    onStarted: () => { options.setStatus(NATIVE_WEB_SWITCH.started, 'success'); refresh(true); },
    onRecord: () => { if (!destroyed && projection?.run != null && projection.run.reviewRunId === nativeWebRunId) markWebUnverified(projection.run); } });
  let nativeWebRunId: string | null = null;
  // 生成统合总结 (Issue #1506): one chooser per Run across redraws, and the command a retry repeats until it is answered.
  let synthesisGenerate: { runId: string; row: HTMLElement } | null = null;
  let synthesisCommand: { runId: string; input: string; id: string } | null = null;
  const load = async (ticket: number): Promise<ReviewWorkspaceProjection> => {
    let first = await api.inspectReviewWorkspace({ reviewRunId: query.reviewRunId, ...filtersInput(), ...(sheetState?.executionConfig === undefined ? {} : { executionConfig: sheetState.executionConfig }) });
    if (first.bookId !== bookId) {
      if (!destroyed && ticket === generation) clearFactual(true);
      return first;
    }
    if (first.run != null && excludedPages > 1) {
      const excluded = [...(first.run.excluded ?? [])];
      let nextOrdinal = first.run.excludedNextOrdinal;
      for (let page = 2; page <= excludedPages && nextOrdinal != null; page += 1) {
        const next = await api.inspectReviewWorkspace({ reviewRunId: first.run.reviewRunId, excludedAfterOrdinal: nextOrdinal });
        if (next.run?.reviewRunId !== first.run.reviewRunId) break;
        excluded.push(...(next.run.excluded ?? []));
        nextOrdinal = next.run.excludedNextOrdinal;
      }
      first = { ...first, run: { ...first.run, excluded, excludedNextOrdinal: nextOrdinal ?? null, excludedTruncated: nextOrdinal != null } };
    }
    const run = first.run;
    if (run === null || query.pages <= 1 || !run.findingsTruncated) { await loadOffer(run, ticket); await loadResearch(run); await loadFactual(run, ticket); return first; }
    const findings = [...run.findings];
    let truncated: boolean = run.findingsTruncated;
    for (let page = 2; page <= query.pages && truncated && findings.length > 0; page += 1) {
      const next = await api.inspectReviewWorkspace({ reviewRunId: run.reviewRunId, findingsAfterOrdinal: findings.at(-1)!.ordinal, ...filtersInput() });
      if (next.run?.reviewRunId !== run.reviewRunId) break;
      findings.push(...next.run.findings);
      truncated = next.run.findingsTruncated;
    }
    const result = { ...first, run: { ...run, findings, findingsTruncated: truncated } };
    await loadOffer(result.run, ticket);
    await loadResearch(result.run);
    await loadFactual(result.run, ticket);
    return result;
  };

  const clearPoll = (): void => {
    if (pollTimer !== undefined) window.clearTimeout(pollTimer);
    pollTimer = undefined;
  };

  const schedulePoll = (): void => {
    clearPoll();
    pollTimer = window.setTimeout(() => {
      pollTimer = undefined;
      refresh();
    }, POLL_MS);
  };

  /**
   * Read the workspace again and paint it. Every read has a ticket: an answer that comes back after a
   * newer read began, after the destination was left, or for another Book never paints over the screen.
   */
  function refresh(force = false): void {
    if (destroyed) return;
    clearPoll();
    if (force) stableKey = '';
    const ticket = ++generation;
    readTicket = ticket;
    if (fact.reviewRunId !== null && query.reviewRunId !== fact.reviewRunId) clearFactual(true);
    const settledRead = (): void => { if (readTicket === ticket) readTicket = null; };
    void load(ticket).finally(settledRead).then(
      (next) => {
        if (destroyed || ticket !== generation || !host.isConnected || next.bookId !== host.dataset['reviewBookId']) return;
        show(next);
      },
      (error) => {
        if (destroyed || ticket !== generation || !host.isConnected) return;
        // Any refused read stands at the bottom (Issue #1592); the card says what it shows is the last one read.
        rereadPending = false;
        markReadFailed(options.errorMessage(error, projection === null ? REVIEW_WORKSPACE_UNAVAILABLE : REVIEW_STATUS_LINES.refreshFailed));
        if (projection === null) {
          renderUnavailable(error);
          return;
        }
        if (projection.run?.state === 'running' || projection.run?.state === 'waiting') schedulePoll();
      },
    );
  }

  /** The next page of a list the workspace carries in part (Issues #996, #1592), appended exactly once; a changed list is refused. */
  async function readWorkspacePage(workspace: ReviewWorkspaceProjection, path: string): Promise<ReviewWorkspaceProjection> {
    const meta = workspace.listPages?.[path];
    if (meta === undefined || meta.nextOrdinal === null) throw new Error(TASK_PAGE_FAILED);
    const page = await api.getTaskPlanPage({ kind: 'review-run', ref: openedRunId(workspace), path,
      afterOrdinal: meta.nextOrdinal, digest: meta.digest });
    if (page.path !== path) throw new Error(TASK_PAGE_FAILED);
    return appendTaskPlanPage(workspace, page);
  }
  const readChapterPage = (workspace: ReviewWorkspaceProjection): Promise<ReviewWorkspaceProjection> => readWorkspacePage(workspace, CHAPTER_PAGE_PATH);

  /**
   * The lists whose next page is being read, and a failed page's words, by path (Issue #1592). The controls are drawn from
   * these, so a repaint meanwhile — a poll, an action on a finding — keeps the control held, and its failure said, as it was.
   */
  const pagesReading = new Set<string>();
  const pageFailures = new Map<string, string>();
  /** A list that changed between pages was read again: said once that read is on screen. */
  let rereadPending = false;

  /**
   * Read the next page of a list the workspace carries in part (Issues #996, #1592) and append it to the workspace on screen
   * when the answer arrives — exactly once, in order: a page that no longer continues that list (another Run, a changed list,
   * a page already appended) is dropped and its control is free again. A list that changed meanwhile reads the workspace
   * again; any other failure is said beside the control and in the status bar. `focus` names what takes focus once the list
   * is whole, when focus was on the control.
   */
  function readPartPage(path: string, focus: string): void {
    const asked = projection;
    const meta = asked?.listPages?.[path];
    if (asked === null || meta === undefined || meta.nextOrdinal === null || working) return;
    const runId = openedRunId(asked);
    pagesReading.add(path);
    const earlierFailure = pageFailures.get(path);
    pageFailures.delete(path);
    const control = card?.querySelector<HTMLButtonElement>(`[data-review-page="${path}"] button`);
    if (control) control.disabled = true;
    card?.querySelector(`[data-review-page="${path}"] .review-page-failed`)?.remove();
    const release = (): void => {
      pagesReading.delete(path);
      const free = card?.querySelector<HTMLButtonElement>(`[data-review-page="${path}"] button`);
      // While a finding action is in flight the control waits for it, and that action's end frees it.
      if (free) { if (working) free.dataset['workHeld'] = ''; else free.disabled = false; }
    };
    void api.getTaskPlanPage({ kind: 'review-run', ref: runId, path, afterOrdinal: meta.nextOrdinal, digest: meta.digest }).then((page) => {
      release();
      // The page that failed before has now been read: its error in the status bar is over.
      if (earlierFailure !== undefined) options.setStatus.settle(earlierFailure);
      const current = projection;
      const now = current?.listPages?.[path];
      if (destroyed || current === null || page.path !== path || openedRunId(current) !== runId || now === undefined ||
          now.digest !== meta.digest || now.nextOrdinal !== meta.nextOrdinal) return;
      const held = document.activeElement;
      const onControl = held === null || held === document.body || (held instanceof HTMLElement && held.closest(`[data-review-page="${path}"]`) !== null);
      const loaded = appendTaskPlanPage(current, page);
      projection = loaded;
      stableKey = stableKeyOf(loaded);
      renderCard(loaded);
      // Focus stays where the editor pressed: the list's next 显示更多, or the part once the list is whole.
      if (onControl && card?.contains(document.activeElement) !== true) {
        (card?.querySelector<HTMLElement>(`[data-review-page="${path}"] button`) ?? card?.querySelector<HTMLElement>(focus))?.focus();
      }
    }, (error: unknown) => {
      release();
      if (destroyed || openedRunId(projection) !== runId) return;
      if (options.errorCode(error) === 'TASK_PLAN_PAGE_CHANGED') {
        rereadPending = true;
        refresh(true);
        return;
      }
      const reason = options.errorMessage(error, REVIEW_PAGE_FAILED);
      pageFailures.set(path, reason);
      card?.querySelector(`[data-review-page="${path}"]`)?.append(pageFailedNode(reason));
      options.setStatus(reason, 'error');
    }).catch(() => { /* A repaint that failed leaves the card as it was. */ });
  }

  function pageFailedNode(reason: string): HTMLElement {
    const failed = el('span', 'review-page-failed', reason);
    failed.setAttribute('role', 'alert');
    return failed;
  }

  /**
   * How much of a list the part shows, and 显示更多 reading the next page of it (Issue #1592), or nothing for a list
   * already whole. A failed page is said beside the control, and the control stays for another try.
   */
  function partPaging(workspace: ReviewWorkspaceProjection, path: string, title: string, note?: string): HTMLElement | null {
    const meta = workspace.listPages?.[path];
    if (meta === undefined || meta.nextOrdinal === null) return null;
    const row = el('p', 'review-part-paging');
    row.dataset['reviewPage'] = path;
    row.append(el('span', undefined, `${reviewShownLine(meta.shown, meta.total)}${note ?? ''}`));
    const more = el('button', 'secondary', REVIEW_PART_MORE);
    more.type = 'button';
    more.dataset['reviewAction'] = 'more-part';
    more.setAttribute('aria-label', reviewPartMoreName(title));
    more.disabled = pagesReading.has(path);
    holdForWork(more);
    more.addEventListener('click', () => readPartPage(path, `[data-review-part-path="${path}"]`));
    row.append(more);
    const failure = pageFailures.get(path);
    if (failure !== undefined) row.append(pageFailedNode(failure));
    return row;
  }

  /**
   * A refused read leaves the last workspace on screen, never as if it were current (Issue #1592): the card carries the
   * reason until a read succeeds, through every repaint. The status bar and the card's alert hear it only when the words change.
   */
  let readFailure: string | null = null;
  let rereadPressed = false;
  function readFailedNote(reason: string): HTMLElement {
    const note = el('p', 'review-read-failed attention-note', reviewReadFailedLine(reason));
    note.setAttribute('role', 'alert');
    return note;
  }
  function markReadFailed(reason: string): void {
    // The editor's own 重新读取 hears its answer even when the words are the same as before.
    const changed = readFailure !== reason || rereadPressed;
    rereadPressed = false;
    readFailure = reason;
    if (changed) options.setStatus(reason, 'error');
    if (card === undefined || card.dataset['reviewState'] === 'unavailable') return;
    card.dataset['reviewRead'] = 'failed';
    const earlier = card.querySelector('.review-read-failed');
    if (earlier !== null && !changed) return;
    const putBack = screenPlace();
    if (earlier !== null) earlier.replaceWith(readFailedNote(reason));
    else card.prepend(readFailedNote(reason));
    putBack();
  }

  function show(next: ReviewWorkspaceProjection): void {
    const previous = projection;
    next = retainTaskPlanPages(next, previous);
    projection = next;
    if (next.run !== null) followBatchStep(next.run);
    // A failed page of another Run's list is not this Run's to say.
    if (openedRunId(previous) !== openedRunId(next)) pageFailures.clear();
    // A read that succeeds after refused ones ends the error they raised, silently, unless another has replaced it.
    if (readFailure !== null) options.setStatus.settle(readFailure);
    readFailure = null;
    rereadPressed = false;
    if (card !== undefined) {
      delete card.dataset['reviewRead'];
      const note = card.querySelector('.review-read-failed');
      if (note !== null) { const putBack = screenPlace(); note.remove(); putBack(); }
    }
    // The drawer beside 审阅 states where the Run stands; it reads the plan again when that changes.
    if (previous?.run !== null && previous?.run !== undefined && previous.run.reviewRunId === next.run?.reviewRunId &&
        previous.run.state !== next.run.state) options.planChanged();
    query.reviewRunId ??= openedRunId(next);
    paintRead(previous, next);
    updateLive(previous, next);
    if (sheet.open) sheetUpdate();
    // A Run waiting to start once online is read again too (Issue #760, S74c), so 审阅 follows it into running.
    if (next.run?.state === 'running' || next.run?.state === 'waiting') schedulePoll();
    if (rereadPending) {
      rereadPending = false;
      reportResult(options.setStatus, REVIEW_PART_REREAD);
    }
    // What looks for the card on screen waits for a held draw, and runs against it once drawn.
    if (heldPaint) shownWhileHeld = true;
    else afterShow(next);
  }

  /** The part of a read that looks for the card on screen: 查看任务's finding, the return's place, a sheet asked to open. */
  function afterShow(next: ReviewWorkspaceProjection): void {
    followFocus(next);
    if (anchor !== null && card !== undefined) {
      // The card the editor left, where it stood; failing that (gone from these pages), the page's own position.
      anchorWatch?.disconnect();
      anchorWatch?.observe(card);
      if (holdAnchor()) restoreScroll = undefined;
    }
    if (restoreScroll !== undefined) {
      const page = scroller();
      if (page) page.scrollTop = restoreScroll;
      restoreScroll = undefined;
    }

    if (pendingNew && card !== undefined) { pendingNew = false; const opener = card.querySelector<HTMLElement>('[data-review-action="new-review"]'); if (opener && next.newReview.available) void openSheet(null, opener); }
    // 运行此工序… from 知识库: the sheet opens filled from the procedure once this Book's workspace is on screen.
    if (pendingProcedureId !== null && card !== undefined) {
      const procedureId = pendingProcedureId;
      pendingProcedureId = null;
      const opener = card.querySelector<HTMLElement>('[data-review-action="new-review"]');
      if (opener !== null && next.newReview.available) void openSheet(null, opener, procedureId);
    }
    if (pendingCategories !== null && card !== undefined) {
      const categories = [...pendingCategories];
      pendingCategories = null;
      const opener = card.querySelector<HTMLElement>('[data-review-action="new-review"]');
      if (opener !== null && next.newReview.available) void openSheet({ categories, scope: null, from: null, to: null }, opener);
    }
  }

  /** A read on screen: its progress alone when nothing else changed, the whole card otherwise. */
  function paintRead(previous: ReviewWorkspaceProjection | null, next: ReviewWorkspaceProjection): void {
    const key = stableKeyOf(next);
    if (previous !== null && key === stableKey && card?.isConnected === true) {
      updateProgress(next);
    } else {
      stableKey = key;
      renderCard(next);
    }
  }

  /**
   * A control the editor is pressing is never replaced under the pointer or the key (Issue #1592): while a primary-button press, or
   * a Space key, that began on the card is down, every whole-card draw waits and the newest is drawn once, on the frame after the
   * release — after that press's click — as the 批注栏 holds its layout. A release anywhere, a cancelled press and the window
   * losing focus all end the hold.
   */
  let pressInCard = false;
  let heldPaint = false;
  let shownWhileHeld = false;
  const pressCard = (event: PointerEvent): void => {
    if (event.button === 0 && card !== undefined && card.contains(event.target as Node | null)) pressInCard = true;
  };
  const keyCard = (event: KeyboardEvent): void => {
    const target = event.target as HTMLElement | null;
    if (event.key === ' ' && !event.repeat && card !== undefined && card.contains(target) && target?.matches('button, summary, [role="button"]') === true) pressInCard = true;
  };
  const keyRelease = (event: KeyboardEvent): void => { if (event.key === ' ') releaseCard(); };
  const releaseCard = (): void => {
    if (!pressInCard) return;
    pressInCard = false;
    if (!heldPaint) return;
    window.requestAnimationFrame(() => {
      if (destroyed || pressInCard || !heldPaint || projection === null) return;
      heldPaint = false;
      renderCard(projection);
      if (shownWhileHeld) { shownWhileHeld = false; afterShow(projection); }
    });
  };
  host.addEventListener('pointerdown', pressCard, true);
  host.addEventListener('keydown', keyCard, true);
  document.addEventListener('pointerup', releaseCard, true);
  document.addEventListener('pointercancel', releaseCard, true);
  document.addEventListener('keyup', keyRelease, true);
  window.addEventListener('blur', releaseCard);

  /**
   * What stays where it stands on screen when the card is drawn again (Issues #1525, #1526): the control under the editor's
   * resting pointer inside the card — findings arriving above it must not walk it out from under the pointer — otherwise
   * the caller's own anchor (the focused card). Measured before the draw, put back once after it by one relative scroll; nothing
   * when it is off screen, gone, hidden or not the only control of its kind. The last input wins: a pointer move over the card
   * arms the pointer's place, and leaving the card, the window losing focus, a key or the wheel disarm it until the next move
   * (not `pointerover`, which a still pointer receives whenever what lies under it changes).
   */
  let pointerAt: { x: number; y: number } | null = null;
  const trackPointer = (event: PointerEvent): void => { pointerAt = { x: event.clientX, y: event.clientY }; };
  const leavePointer = (): void => { pointerAt = null; };
  host.addEventListener('pointermove', trackPointer, true);
  host.addEventListener('pointerleave', leavePointer);
  document.addEventListener('keydown', leavePointer, true);
  document.addEventListener('wheel', leavePointer, true);
  window.addEventListener('blur', leavePointer);
  const PLACE_CONTROLS = 'button, select, textarea, input, summary, a';
  const sameControls = (key: string): HTMLElement[] =>
    Array.from(card?.querySelectorAll<HTMLElement>(PLACE_CONTROLS) ?? []).filter((candidate) => focusKeyOf(candidate) === key);
  function screenPlace(fallback: HTMLElement | null = null): () => void {
    const hit = pointerAt === null ? null : document.elementFromPoint(pointerAt.x, pointerAt.y);
    const under = hit instanceof HTMLElement && card?.contains(hit) === true ? hit.closest<HTMLElement>(PLACE_CONTROLS) : null;
    const key = under === null ? null : focusKeyOf(under);
    const control = key !== null && sameControls(key).length === 1 ? under : null;
    const held = control ?? fallback;
    const box = held?.getBoundingClientRect();
    if (held === null || box === undefined || box.bottom <= 0 || box.top >= window.innerHeight) return () => undefined;
    return () => {
      const matches = control === null ? (held.isConnected ? [held] : []) : sameControls(key!);
      const page = scroller();
      if (matches.length !== 1 || !matches[0]!.checkVisibility() || page === null) return;
      const drift = matches[0]!.getBoundingClientRect().top - box.top;
      if (Math.abs(drift) >= 1) page.scrollTop += drift;
    };
  }

  /**
   * While a Run is running, its progress never gets shorter under the editor (#1526): at the page's end a shorter list would pull
   * the page down by the browser's clamp, which no scroll can put back. It keeps its tallest height at its width until the Run
   * stops running; a new width (the Task Drawer opened or closed) starts again from the list's own height. The floor is set
   * through the style object: the page's policy refuses inline style attributes.
   */
  let progressFloor: { runId: string; width: number; height: number } | null = null;
  function measureProgress(run: ReviewRunProjection | null): void {
    if (run === null || run.state !== 'running') { progressFloor = null; return; }
    const list = card?.dataset['reviewRunId'] === run.reviewRunId ? card.querySelector<HTMLElement>('ol.review-progress') : null;
    if (list === null) { if (progressFloor?.runId !== run.reviewRunId) progressFloor = null; return; }
    // The list's own height, read from its rows (they stand at its top) rather than by taking its floor away, which at the page's
    // end would let the browser clamp the scroll before the new list is in.
    const { top, width } = list.getBoundingClientRect();
    const last = list.lastElementChild?.getBoundingClientRect();
    const height = last === undefined ? 0 : last.bottom - top;
    const kept = progressFloor?.runId === run.reviewRunId && Math.abs(progressFloor.width - width) < 1 ? progressFloor.height : 0;
    progressFloor = { runId: run.reviewRunId, width, height: Math.max(kept, height) };
  }

  function renderUnavailable(error: unknown): void {
    const unavailable = el('section', 'review-workspace-card attention-note');
    unavailable.dataset['reviewState'] = 'unavailable';
    unavailable.append(el('h3', undefined, REVIEW_CARD_HEADING), el('p', undefined, options.errorMessage(error, REVIEW_WORKSPACE_UNAVAILABLE)));
    // The service may answer again (Issue #1592): one way to ask, keeping focus on it while the answer is still a refusal.
    const reread = el('button', 'secondary', REVIEW_REREAD);
    reread.type = 'button';
    reread.dataset['reviewAction'] = 'reread';
    reread.addEventListener('click', () => { reread.disabled = true; rereadPressed = true; refresh(true); });
    unavailable.append(reread);
    if (query.reviewRunId !== null) {
      unavailable.append(actionButton('open-run', 'quiet', () => openRun(null), '查看其他轮次'));
    }
    unavailable.append(el('p', 'field-note', '这次读取没有停止正在运行的任务。可先在「任务」查看进度，或核对原来的备份。'));
    const refocus = document.activeElement instanceof HTMLElement && document.activeElement.dataset['reviewAction'] === 'reread';
    swapCard(unavailable);
    if (refocus) reread.focus();
  }

  function swapCard(next: HTMLElement): void {
    if (card?.isConnected === true) card.replaceWith(next);
    else host.prepend(next);
    card = next;
  }

  /** Bring 查看任务's finding into view once it is on screen, reading further pages until it is. */
  function followFocus(next: ReviewWorkspaceProjection): void {
    if (focusRunHeading) {
      focusRunHeading = false;
      card?.querySelector<HTMLElement>('.review-run h4')?.focus();
    }
    if (focusFindingId === null || next.run === null) return;
    const article = card?.querySelector<HTMLElement>(`article.review-finding[data-finding-id="${focusFindingId}"]`);
    if (article) {
      focusFindingId = null;
      article.dataset['reviewFocused'] = 'true';
      article.scrollIntoView({ block: 'center' });
      article.focus({ preventScroll: true });
      return;
    }
    if (next.run.findingsTruncated && focusPages < MAX_FOLLOW_PAGES) {
      focusPages += 1;
      query.pages += 1;
      refresh();
      return;
    }
    focusFindingId = null;
  }

  function updateLive(previous: ReviewWorkspaceProjection | null, next: ReviewWorkspaceProjection): void {
    const run = next.run;
    let text = '';
    if (run !== null && run.state === 'running') {
      const current = run.categories.find((category) => category.state === 'running') ?? run.categories.find((category) => category.state === 'waiting') ?? null;
      text = reviewLiveLine(run.label, current);
    } else if (run !== null && previous?.run?.reviewRunId === run.reviewRunId && previous.run.state === 'running') {
      text = `${reviewRunHeading(run.label)} · ${serviceWords(run.stateLabel)}`;
    } else {
      return;
    }
    if (live.textContent !== text) live.textContent = text;
  }

  // ---- the card ---------------------------------------------------------------------------------------

  /** Paint the whole card, keep the control that had focus focused, and focus what an action just opened. */
  /** Whether the opened Run has findings on show, so they lead the page (Issue #1413 cluster 6). */
  function runHasResults(run: ReviewRunProjection): boolean {
    return run.state !== 'prepared' && run.findingCounts.must + run.findingCounts.should + run.findingCounts.note > 0;
  }

  function renderCard(next: ReviewWorkspaceProjection): void {
    if (pressInCard && card?.isConnected === true) { heldPaint = true; return; }
    paintCard(next);
    if (pendingFocus !== null && !working) applyPendingFocus();
  }

  function applyPendingFocus(): void {
    const target = pendingFocus;
    if (target === null || card === undefined) return;
    pendingFocus = null;
    if (target.field === 'batch') {
      card.querySelector<HTMLElement>('.review-batch-strip button:not(:disabled)')?.focus();
      return;
    }
    const article = card.querySelector<HTMLElement>(`article[data-finding-id="${target.findingId}"]`);
    if (target.field === 'card') article?.focus({ preventScroll: true });
    else article?.querySelector<HTMLElement>(target.field === 'agreement' ? '[data-rule-action]' : `[data-review-field="${target.field}"]`)?.focus();
  }

  function paintCard(next: ReviewWorkspaceProjection): void {
    const active = document.activeElement;
    const restore = active instanceof HTMLElement && card?.contains(active) === true
      ? {
          key: focusKeyOf(active),
          selection: active instanceof HTMLTextAreaElement ? [active.selectionStart, active.selectionEnd] as const : null,
        }
      : null;
    const putBack = screenPlace();
    const page = scroller();
    const stood = page?.scrollTop;
    measureProgress(next.run);
    const node = el('section', 'review-workspace-card');
    if (readFailure !== null) {
      node.dataset['reviewRead'] = 'failed';
      node.append(readFailedNote(readFailure));
    }
    const run = next.run;
    node.dataset['reviewState'] = run === null ? 'empty' : run.state;
    if (run !== null) {
      node.dataset['reviewRunId'] = run.reviewRunId;
      node.dataset['reviewRunOrdinal'] = String(run.ordinal);
    }
    node.setAttribute('aria-busy', run?.state === 'running' ? 'true' : 'false');
    const hasReviews = next.runs.length > 0 || !!next.historyIssues?.length || next.coverage.some((row) => row.lastRunOrdinal !== null);
    const hasFindings = next.runs.some((summary) => summary.findingCounts.must + summary.findingCounts.should + summary.findingCounts.note > 0);
    const newReviewReasonId = uid('new-review-reason');
    if (next.historical) {
      const { issue, report } = next.historical;
      const recovery = historyRecovery(issue);
      node.dataset['reviewState'] = 'historical';
      node.dataset['reviewRunId'] = issue.reviewRunId;
      const heading = el('div', 'review-workspace-heading');
      heading.append(el('h2', undefined, `第 ${issue.ordinal} 次审阅 · ${report ? '原报告（只读）' : recovery.pill}`));
      if (recovery.restart && next.newReview.available) {
        const start = actionButton('new-review', 'secondary', () => void openSheet(null, start), '另开一轮');
        holdForWork(start);
        heading.append(start);
      }
      if (recovery.verify) heading.append(actionButton('open-run', 'quiet', () => refresh(true), '核对任务状态'));
      node.append(heading, el('p', 'attention-note', recovery.line));
      if (report) node.append(renderReportRecord(next, report, []));
      node.append(renderRuns(next));
    } else if (!hasReviews) {
      const heading = el('div', 'review-workspace-heading');
      heading.append(el('h2', undefined, REVIEW_CARD_HEADING), pillElement('尚未审阅', { tone: 'neutral', shape: 'circle' }));
      node.classList.add('surface-empty');
      node.append(heading, el('p', 'lede', REVIEW_LEDE), renderNewReview(next, newReviewReasonId));
    } else if (run === null || run.state === 'prepared') {
      // A prepared review still has its own plan and the full history above it.
      const heading = el('div', 'review-workspace-heading');
      heading.append(el('h2', undefined, REVIEW_CARD_HEADING));
      if (run !== null) heading.append(pillElement(serviceWords(run.stateLabel), REVIEW_RUN_STATE_PILLS[run.state]));
      if (run === null) heading.append(renderHeaderExport(null, hasFindings));
      heading.append(renderNewReview(next, newReviewReasonId));
      node.append(heading);
      const changed = next.coverage.filter((row) => row.state === 'needs-review').length;
      if (changed > 0) node.append(el('p', 'attention-note review-coverage-warning', `稿件有改动，${changed} 类审阅需要复审。`));
      const history: HTMLElement[] = [];
      if (next.coverage.some((row) => row.lastRunOrdinal !== null) || next.runs.some((summary) => ['running', 'settled', 'partial', 'failed'].includes(summary.state))) {
        history.push(renderCoverage(next, newReviewReasonId));
      }
      history.push(renderRuns(next));
      node.append(...history);
    }
    if (run !== null) node.append(renderRun(next, run, hasFindings));
    swapCard(node);
    if (restore !== null) {
      const match = Array.from(node.querySelectorAll<HTMLElement>('button, select, textarea, input, [tabindex]'))
        .find((candidate) => focusKeyOf(candidate) === restore.key);
      // A control now inside a closed menu is reached by that menu's summary; one that is gone (「全部类别」 once used) hands
      // focus to the filters it stood with, never to the page.
      let closed = match?.closest<HTMLDetailsElement>('details') ?? null;
      while (closed !== null && closed.open) closed = closed.parentElement?.closest<HTMLDetailsElement>('details') ?? null;
      if (closed !== null) closed.querySelector<HTMLElement>('summary')?.focus({ preventScroll: true });
      else if (match !== undefined && !(match instanceof HTMLButtonElement && match.disabled)) {
        match.focus({ preventScroll: true });
        if (match instanceof HTMLTextAreaElement && restore.selection !== null) match.setSelectionRange(restore.selection[0], restore.selection[1]);
      } else if (match === undefined && restore.key.includes('|all-categories|')) {
        node.querySelector<HTMLElement>('.review-filters button[aria-pressed="true"]:not(:disabled)')?.focus({ preventScroll: true });
      }
    }
    // Every node of the card is new, so the engine's scroll anchoring has lost its anchor and moves the page as it takes another
    // (57 px after a recorded decision, though nothing changed size): the page stays where it stood, whether or not the editor's
    // focus or pointer is in the card, and `putBack` then makes the one move that is meant.
    if (page != null && stood !== undefined && page.scrollTop !== stood) page.scrollTop = stood;
    putBack();
  }

  const actionButton = (action: ReviewAction, tone: 'primary' | 'secondary' | 'quiet', run: () => void, label: string = REVIEW_ACTION_LABELS[action]): HTMLButtonElement => {
    const control = el('button', tone, label);
    control.type = 'button';
    control.dataset['reviewAction'] = action;
    control.addEventListener('click', run);
    return control;
  };

  /** An action shown disabled with its reason beside it, in words and not only in a tooltip. */
  const unavailableAction = (action: ReviewAction, reason: string, label: string = REVIEW_ACTION_LABELS[action]): HTMLElement => {
    const wrap = el('span', 'review-unavailable');
    const control = el('button', 'secondary', label);
    control.type = 'button';
    control.disabled = true;
    control.dataset['reviewAction'] = action;
    const why = el('span', undefined, reason);
    why.id = uid(`${action}-reason`);
    control.setAttribute('aria-label', label);
    control.setAttribute('aria-describedby', why.id);
    control.append(' · ', why);
    wrap.append(control);
    return wrap;
  };

  function renderCoverage(next: ReviewWorkspaceProjection, newReviewReasonId: string): HTMLElement {
    const section = el('section', 'review-coverage-section');
    const headingId = uid('coverage');
    const heading = el('h4', undefined, REVIEW_COVERAGE_HEADING);
    heading.id = headingId;
    const grid = el('ul', 'review-coverage');
    grid.setAttribute('aria-labelledby', headingId);
    for (const row of next.coverage) {
      const category = next.categories.find((candidate) => candidate.categoryId === row.categoryId);
      const item = el('li', 'review-coverage-card');
      item.dataset['reviewCategory'] = row.categoryId;
      item.dataset['coverage'] = row.state;
      const title = el('div', 'review-coverage-title');
      title.append(el('h5', undefined, row.label), pillElement(row.stateLabel, REVIEW_COVERAGE_PILLS[row.state]));
      const counts = row.lastRunOrdinal === null ? '尚无审阅记录' : [reviewCoverageLastReview(row), reviewCoverageChanges(row)].filter((text) => text !== '—').join(' · ');
      const act = el('p', 'review-coverage-hint');
      if (row.state === 'needs-review') {
        const changed = category?.scopes.changed;
        if (changed !== undefined && !changed.available) {
          act.append(document.createTextNode(serviceWords(changed.unavailableReason ?? '')));
        } else {
          const rereview = actionButton('rereview-changed', 'secondary', () => void openSheet({ categories: [row.categoryId], scope: 'changed', from: null, to: null }, rereview));
          rereview.dataset['reviewCategory'] = row.categoryId;
          if (!next.newReview.available) {
            rereview.disabled = true;
            rereview.setAttribute('aria-describedby', newReviewReasonId);
          }
          holdForWork(rereview);
          act.append(rereview);
        }
      } else if (row.state === 'unavailable' && row.unavailableReason !== null) {
        act.append(document.createTextNode(serviceWords(row.unavailableReason)));
      }
      // A reviewed category whose earlier records could not all be checked says so (Issue #709).
      if (row.state !== 'unavailable' && row.unavailableReason !== null) act.append(document.createTextNode(serviceWords(row.unavailableReason)));
      item.append(title, el('p', 'review-coverage-counts', counts));
      if (act.hasChildNodes()) item.append(act);
      grid.append(item);
    }
    section.append(heading, grid);
    return section;
  }

  function renderRuns(next: ReviewWorkspaceProjection): HTMLElement {
    const section = el('section', 'review-runs-section');
    const heading = el('h4', undefined, `${REVIEW_RUNS_HEADING}${next.runsTruncated ? ` · ${reviewRunsTruncatedLine(next.runs.length)}` : ''}`);
    section.append(heading);
    if (next.runs.length === 0 && !next.historyIssues?.length) {
      heading.append(` · ${REVIEW_NO_RUNS}`);
      return section;
    }
    const list = el('ol', 'review-runs');
    for (const issue of next.historyIssues ?? []) {
      const item = el('li');
      item.dataset['reviewRunId'] = issue.reviewRunId;
      const recovery = historyRecovery(issue);
      const opened = next.historical?.issue.reviewRunId === issue.reviewRunId;
      item.append(el('p', 'review-run-line', `第 ${issue.ordinal} 次审阅 · ${opened ? recovery.pill : recovery.line}`));
      if (opened) item.setAttribute('aria-current', 'true');
      else item.append(actionButton('open-run', 'quiet', () => openRun(issue.reviewRunId), recovery.action));
      list.append(item);
    }
    for (const summary of next.runs) {
      const item = el('li');
      item.dataset['reviewRun'] = String(summary.ordinal);
      item.dataset['reviewRunId'] = summary.reviewRunId;
      item.dataset['reviewRunState'] = summary.state;
      const opened = next.run?.reviewRunId === summary.reviewRunId;
      if (opened) item.setAttribute('aria-current', 'true');
      const created = el('span', 'review-run-created', reviewCreatedLine(localInstantLabel(summary.createdAt)));
      created.append(el('span', 'technical-identity', summary.createdAt));
      const details = el('span', 'review-run-details');
      details.append(el('span', 'review-run-counts', `${reviewCountsLine(summary.findingCounts)} · ${reviewRunReportLine(summary.reportVersion)}`), ' · ', created);
      const line = el('p', 'review-run-line', reviewRunLine(summary));
      if (summary.modelLabel) line.append(' · ', el('span', 'review-run-model', modelEffortWords(summary.modelLabel)));
      line.append(' · ', details);
      item.append(line);
      // 此结果使用的材料后来被排除 (Issue #64, S29b; SER-026), beside the Run in the list too.
      if (summary.historicalMarker !== null) item.append(el('span', 'review-historical-marker-label review-run-marker', serviceWords(summary.historicalMarker)));
      const open = actionButton('open-run', 'quiet', () => openRun(summary.reviewRunId));
      if (opened) open.disabled = true;
      item.append(open);
      list.append(item);
    }
    section.append(list);
    return section;
  }

  function renderNewReview(next: ReviewWorkspaceProjection, reasonId: string): HTMLElement {
    const row = el('div', 'button-row review-new-actions');
    const start = actionButton('new-review', 'primary', () => void openSheet(null, start));
    const local = actionButton('new-local-check', 'secondary', () => void openSheet({ categories: ['local-text-check'], scope: 'whole', from: null, to: null }, local));
    local.disabled = !next.newReview.available;
    holdForWork(local);
    const repeat = el('button', 'secondary', '按上次设置再审一次');
    repeat.type = 'button'; repeat.dataset['reviewRepeat'] = '';
    repeat.disabled = !next.newReview.available;
    holdForWork(repeat);
    repeat.addEventListener('click', () => void openSheet(null, repeat, null, true));
    const more = el('details', 'review-more');
    more.append(el('summary', undefined, '更多 ▾'), menuPanel(repeat, local));
    row.append(start, more);
    if (!next.newReview.available) {
      start.disabled = true;
      const why = el('span', 'review-unavailable-reason', serviceWords(next.newReview.unavailableReason ?? ''));
      why.id = reasonId;
      start.setAttribute('aria-label', start.textContent ?? '');
      start.setAttribute('aria-describedby', reasonId);
      start.append(' · ', why);
    } else {
      holdForWork(start);
    }
    return row;
  }

  function openRun(reviewRunId: string | null): void {
    if (exportRunId !== null && exportRunId !== reviewRunId) {
      exporter.close();
      exportRunId = null;
    }
    query.reviewRunId = reviewRunId;
    query.filters = { ...NO_FILTERS };
    query.pages = 1;
    ui.ignore = null;
    ui.convert = ui.trial = null;
    ui.batch = null;
    ui.capabilityFindingId = null;
    focusRunHeading = true;
    refresh(true);
  }

  // ---- the opened Run ---------------------------------------------------------------------------------

  /** 本次采用的简报 of the open Run: one node kept across redraws, so a poll neither closes it nor reads it again. */
  let runBrief: HTMLDetailsElement | null = null;
  function runBriefOf(reviewRunId: string): HTMLDetailsElement {
    if (runBrief?.dataset['briefRun'] !== reviewRunId) runBrief = createRunBrief({ bookId: options.bookId, reviewRunId, api, errorMessage: options.errorMessage });
    return runBrief!;
  }

  function renderRun(next: ReviewWorkspaceProjection, run: ReviewRunProjection, hasFindings: boolean): HTMLElement {
    const section = el('section', 'review-run');
    section.dataset['reviewRunId'] = run.reviewRunId;
    section.dataset['reviewRunState'] = run.state;
    const heading = el('div', 'review-run-heading');
    const title = el('h4', undefined, reviewRunHeading(run.label));
    title.tabIndex = -1;
    const status = pillElement(serviceWords(run.stateLabel), REVIEW_RUN_STATE_PILLS[run.state]);
    const leading = runHasResults(run);
    const meta = el('span', run.state === 'prepared' ? 'review-run-meta' : 'review-run-detail', `${reviewRunMetaLine(run.scope.label, run.manuscript.revisionLabel)} · ${reviewCreatedLine(reviewMinuteLabel(run.createdAt))}`);
    meta.append(el('span', 'technical-identity', run.createdAt));
    if (run.authorization !== null) {
      const authorized = el('span', 'review-run-authorized', reviewAuthorizedLine(reviewMinuteLabel(run.authorization.authorizedAt)));
      authorized.append(el('span', 'technical-identity', run.authorization.authorizedAt));
      meta.append(authorized);
    }
    if (run.state !== 'prepared') {
      // Keep the plan beside the fixed Run title, ahead of the changing state label.
      // Even at scrollTop=0 the first result must not move it out from under a resting pointer (#1852).
      const viewPlan = actionButton('view-plan', 'quiet', () => options.openPlan(run.reviewRunId), '查看计划');
      viewPlan.dataset['taskPlanOpen'] = 'review-run';
      // Multi-line revision and authorization details in this centered row moved
      // the button vertically when the first findings replaced them with one line.
      const summary = el('span', 'review-run-meta', `${run.scope.label.replaceAll('内容块', '段落')} · 创建于 ${reviewMinuteLabel(run.createdAt)}`);
      summary.title = summary.textContent;
      heading.append(title, viewPlan, status, summary);
      section.classList.add('review-run-leading');
      // One row (Issue #1524 6.1): the Run's state, name, scope and date share it with the history fold, the 新建审阅
      // actions and the one export entry. The synthesis header below keeps its own one-line behaviour (#1433 / #1510).
      const reasonId = uid('new-review-reason');
      const history: HTMLElement[] = [];
      if (next.coverage.some((row) => row.lastRunOrdinal !== null) || next.runs.some((summary) => ['running', 'settled', 'partial', 'failed'].includes(summary.state))) {
        history.push(renderCoverage(next, reasonId));
      }
      history.push(renderRuns(next));
      // What the fold on screen shows is what is kept: a toggle event that never reached its listener cannot lose it.
      historyOpen = historyShown();
      const fold = el('details', 'review-history-fold');
      fold.open = historyOpen;
      fold.addEventListener('toggle', () => { historyOpen = fold.open; });
      fold.append(el('summary', undefined, '历史 ▾'), el('p', 'review-history-categories', `本次选择 ${run.categories.length} 类`), meta);
      if (leading) fold.append(runBriefOf(run.reviewRunId));
      fold.append(...history);
      heading.append(fold);
      heading.append(renderNewReview(next, reasonId));
    } else {
      heading.append(status, title, meta);
    }
    heading.append(renderHeaderExport(run, hasFindings));
    appendProposalOffer(heading, run);
    followOffer(run);
    section.append(heading);
    if (run.state !== 'prepared') {
      const scope = reviewScopeLine(next);
      if (scope) section.append(el('p', 'field-note review-scope-line', scope));
      const changed = next.coverage.filter((row) => row.state === 'needs-review').length;
      if (changed > 0) section.append(el('p', 'attention-note review-coverage-warning', `稿件有改动，${changed} 类审阅需要复审。`));
    }
    if (!leading) section.append(runBriefOf(run.reviewRunId));
    if (run.synthesis !== undefined) {
      const summary = reviewSynthesisNode(run.synthesis, run.synthesis.modelLabel ?? run.modelLabel, (evidence) => {
        if (destroyed || evidence.blockId === null) return;
        const origin = navigation.read(host);
        let current = navigation.begin();
        options.setStatus(REVIEW_STATUS_LINES.openingText, 'busy');
        void (async () => {
          try {
            let finding = run.findings.find(entry => entry.findingId === evidence.findingId);
            let after: number | null = null;
            while (finding === undefined) {
              const page = await api.inspectReviewWorkspace({ reviewRunId: run.reviewRunId, findingsAfterOrdinal: after,
                categoryId: null, severity: null, status: null, chapterBlockId: null });
              if (!current.isCurrent() || !origin.isCurrent()) return;
              finding = page.run?.findings.find(entry => entry.findingId === evidence.findingId);
              const next = page.run?.findings.at(-1)?.ordinal;
              if (finding !== undefined || !page.run?.findingsTruncated || next == null || after !== null && next <= after) break;
              after = next;
            }
            if (finding !== undefined) focusFindingId = finding.findingId;
            rememberLeave(finding?.findingId ?? null);
            const jumping = options.goToText({ ordinal: finding?.ordinal, manuscriptId: run.manuscript.manuscriptId, branchId: run.manuscript.branchId,
              blockId: evidence.blockId!, markId: finding?.markId != null && finding.markStatus !== null && LIVE_MARK_STATUSES.has(finding.markStatus) ? finding.markId : null });
            current = navigation.route();
            await jumping;
          } catch (error) { if (current.isCurrent() && origin.isCurrent()) options.setStatus(options.errorMessage(error, REVIEW_STATUS_LINES.openTextFailed), 'error'); }
        })();
      }) as HTMLDetailsElement;
      if (run.usage !== undefined) summary.append(el('p', 'review-run-usage', `本次共进行了 ${run.usage.requests} 次模型调用。`));
      summary.open = synthesisDisclosure?.runId === run.reviewRunId && synthesisDisclosure.open;
      summary.addEventListener('toggle', () => { synthesisDisclosure = { runId: run.reviewRunId, open: summary.open }; });
      section.append(summary);
      if (run.synthesis.canGenerate === true) {
        const runId = run.reviewRunId;
        if (synthesisGenerate?.runId !== runId) synthesisGenerate = { runId, row: reviewSynthesisGenerateRow(run.synthesis.runChoice, async () => {
          const [settings, preferences] = await Promise.allSettled([api.getModelServiceSettings(), rendererApi.getPreferences()]);
          if (settings.status === 'rejected') throw settings.reason;
          return { settings: settings.value, favourites: preferences.status === 'fulfilled' ? preferences.value.values['model.favourites'] : {} };
        }, (config) => void generateSynthesis(runId, config)) };
        // The row is kept across redraws, so it takes the page's current working state each time it is put back.
        const generate = synthesisGenerate.row.querySelector<HTMLButtonElement>('[data-review-action="generate-synthesis"]');
        if (generate !== null) generate.disabled = working;
        section.append(synthesisGenerate.row);
      }
    }
    const nativeWeb = renderNativeWeb(run);
    if (nativeWeb !== null) section.append(nativeWeb);
    if (leading) section.append(renderResults(next, run));
    if (run.localCheck !== undefined) {
      const local = el('section', 'review-local-check');
      local.dataset['localCheck'] = run.localCheck.state;
      const localBoundary = run.localCheck.options.tables === undefined
        ? '本地文字检查按五项有限规则提示可能问题；无发现不表示整部标准合规'
        : '本机检查结果仅供复核，机械修正经你采纳后才会写入稿件并可撤销';
      // The boundary sentence is the technical layer's alone (Issue #1413 cluster 4); the basis used stays in ordinary mode.
      local.append(el('p', 'field-note', `${technicalLayerVisible ? `${localBoundary}；` : ''}本次数字依据：${run.localCheck.options.numerals === 'editor-convention' ? '编辑约定' : run.localCheck.options.numerals === 'off' ? '未启用' : run.localCheck.options.publication === 'within-scope' ? '编辑明确声明在适用范围内' : '不在适用范围内，未检查'}。`));
      if (technicalLayerVisible && Object.keys(run.localCheck.counts ?? {}).length > 0) {
        const counts = el('ul');
        for (const [rule, count] of Object.entries(run.localCheck.counts ?? {})) counts.append(el('li', undefined, `${rule}/v${count.version}：检查 ${count.checked} 段，排除上下文 ${count.exempt}，跳过 ${count.skipped}，未识别 ${count.notRecognized}，已检查无发现 ${count.noFinding}，发现 ${count.findings}，错误 ${count.error}，未启用 ${count.disabled}，不适用 ${count.outOfApplicability}。`));
        local.append(counts);
      }
      if (run.localCheck.excluded.length > 0) {
        const exclusions = el('ul');
        exclusions.setAttribute('aria-label', '未生成批注');
        for (const exclusion of run.localCheck.excluded) exclusions.append(el('li', undefined, `${exclusion.reason}${technicalWords(` · ${exclusion.candidateId}`)}`));
        exclusions.dataset['reviewPartPath'] = REPORT_PAGE_PATHS.localExcluded;
        exclusions.tabIndex = -1;
        local.append(el('strong', undefined, '未生成批注'), exclusions);
        const paging = partPaging(next, REPORT_PAGE_PATHS.localExcluded, '未生成批注');
        if (paging !== null) local.append(paging);
      }
      section.append(local);
      if (run.authorization !== null && (run.state === 'running' || run.canContinue)) {
        local.append(actionButton('scope-cancel', 'secondary', () => void cancelRun(run)));
      }
    }
    // The Captured Procedure version the Run was prepared from (ADR 0087 §4), and the steps it left out for this Book.
    if (run.procedure !== null) {
      const pin = el('div', 'review-procedure-pin');
      pin.dataset['procedureVersionId'] = run.procedure.versionId;
      pin.dataset['procedureVersion'] = String(run.procedure.version);
      pin.dataset['procedureStopped'] = String(run.procedure.stopped);
      pin.dataset['procedureMissing'] = String(run.procedure.missing);
      pin.append(el('p', 'field-note review-procedure-line', runProcedureLine(run.procedure)));
      if (run.procedure.leftOut.length > 0) {
        const leftOut = el('ul');
        for (const entry of run.procedure.leftOut) {
          // A Series step the editor did not choose (S31b; REUSE-050), told apart from one the Book could not take.
          const view = runProcedureLeftOutView(entry);
          const line = el('li', 'review-procedure-left-out', view.text);
          Object.assign(line.dataset, view.data);
          leftOut.append(line);
        }
        pin.append(leftOut);
      }
      section.append(pin);
    }
    if (run.state === 'prepared') {
      section.append(renderPlan(run));
    } else {
      section.append(renderProgress(run));
      if (run.canContinue) {
        const resume = el('div', 'review-continue');
        resume.append(el('p', 'attention-note', REVIEW_CONTINUE_NOTE), actionButton('continue', 'primary', () => void continueRun(run)));
        section.append(resume);
      }
      if (run.state === 'scope-changed') section.append(renderScopeStop(run));
      if (run.historicalMarker !== null) section.append(historicalMarker(run.historicalMarker, run));
      if (run.influence.length > 0) section.append(renderInfluence(run));
      if (!leading) section.append(renderResults(next, run));
      section.append(renderReport(next, run));
    }
    section.append(options.technicalDetails(
      'review-facts',
      el('dt', undefined, '开始于'), el('dd', undefined, localInstantLabel(run.createdAt)),
      el('dt', undefined, '授权于'), el('dd', undefined, run.authorization === null ? '尚未授权' : localInstantLabel(run.authorization.authorizedAt)),
      el('dt', undefined, '审阅记录'), el('dd', 'technical-identity', `${run.reviewRunId} · ${run.label}`),
      el('dt', undefined, '稿件 pin'), el('dd', 'technical-identity', `${technicalWords(run.manuscript.revisionLabel, '修订版')} · ${run.manuscript.revisionId} · 修订日志序号 ${run.manuscript.journalSequence} · ${run.manuscript.workingDigest}`),
      el('dt', undefined, '审阅配置摘要'), el('dd', 'technical-identity', run.configurationDigest),
      ...(run.procedure === null ? [] : [
        el('dt', undefined, '可复用工序'), el('dd', 'technical-identity', `${run.procedure.procedureId} · ${run.procedure.versionId} · ${run.procedure.documentSha256}`),
      ]),
      el('dt', undefined, '各类别的任务与计划'),
      el('dd', 'technical-identity', run.categories.map((category) => `${category.label} · ${category.taskIntentId ?? '无任务'} · ${category.planEnvelopeDigest ?? '无计划'}`).join('；')),
    ));
    return section;
  }

  /**
   * A prepared Run's plan (S72 D4): one line naming it and 查看计划并开始, which opens every category's plan
   * in the Task Drawer, whose authorization bar holds the Run's one approval (S74a A5). 返回修改 stays here:
   * it prepares the Run again from the choices it was made from.
   */
  function renderPlan(run: ReviewRunProjection): HTMLElement {
    const section = el('section', 'review-plans task-plan-summary');
    section.dataset['reviewCategories'] = run.categories.map((category) => category.categoryId).join(',');
    section.append(
      el('h5', undefined, REVIEW_PLAN_HEADING),
      el('p', 'task-plan-summary-line', taskPlanSummaryLine([reviewPlanCategoriesLine(run.categories.length), run.scope.label, technicalWords(`任务输入修订版 ${run.manuscript.revisionLabel}`, '基于当前稿件')])),
    );
    // A category that cannot go ahead says so here too: it is what the one approval would be refused for.
    for (const category of run.categories) {
      if (category.detail !== null) section.append(el('p', 'attention-note', `${category.label}：${serviceWords(category.detail)}`));
    }
    section.append(...deliverableCoverage(run));
    const actions = el('div', 'button-row review-plan-actions');
    const open = actionButton('view-plan', 'primary', () => options.openPlan(run.reviewRunId), TASK_PLAN_OPEN_START);
    open.dataset['taskPlanOpen'] = 'review-run';
    open.setAttribute('aria-controls', 'task-drawer');
    const revise = actionButton('revise', 'secondary', () => void openSheet(prefillOf(run), revise));
    holdForWork(open, revise);
    actions.append(open, revise);
    section.append(actions);
    return section;
  }

  /**
   * A Run a Series Retrieval Exclusion stopped (Issue #64, S29b; SER-024): why, and exactly 修改计划并重新授权 — the new-review
   * sheet with the Run's own choices, whose plan leaves the excluded material out and is approved in the drawer as any other —
   * and 取消任务, confirmed inline. Never 继续审阅.
   */
  function renderScopeStop(run: ReviewRunProjection): HTMLElement {
    const box = el('div', 'review-scope-stop');
    const influence = run.scopeStop === 'house-review-preference';
    if (influence) box.dataset['scopeStop'] = 'house-review-preference';
    box.append(el('p', 'attention-note', influence ? REVIEW_INFLUENCE_STOP_NOTE : REVIEW_SCOPE_STOP_NOTE));
    const actions = el('div', 'button-row');
    if (scopeCancel === run.reviewRunId) {
      box.append(el('p', 'field-note review-scope-cancel-note', REVIEW_SCOPE_CANCEL_NOTE));
      const confirm = actionButton('scope-cancel-confirm', 'primary', () => void cancelRun(run));
      const keep = actionButton('scope-cancel-keep', 'secondary', () => {
        scopeCancel = null;
        if (projection !== null) renderCard(projection);
        card?.querySelector<HTMLElement>('[data-review-action="scope-cancel"]')?.focus();
      });
      actions.append(confirm, keep);
    } else {
      // 重新执行（不含该影响）(Issue #912): the same sheet, whose new Run reads only the 本社审阅偏好 version current now.
      const redo = actionButton(influence ? 'influence-redo' : 'scope-redo', 'primary', () => openSheet(scopeRedoPrefill(run), redo));
      const cancel = actionButton('scope-cancel', 'secondary', () => {
        if (working) return;
        scopeCancel = run.reviewRunId;
        if (projection !== null) renderCard(projection);
        card?.querySelector<HTMLElement>('[data-review-action="scope-cancel-confirm"]')?.focus();
      });
      actions.append(redo, cancel);
    }
    holdForWork(...actions.querySelectorAll('button'));
    box.append(actions);
    // Escape keeps the Run while its 取消任务 waits for a confirmation, focus back on 取消任务 (J-14).
    box.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || scopeCancel !== run.reviewRunId) return;
      event.preventDefault();
      box.querySelector<HTMLButtonElement>('[data-review-action="scope-cancel-keep"]')?.click();
    });
    return box;
  }

  /** The Run's own choices for 修改计划并重新授权: its categories that can be chosen now, and its scope. */
  function scopeRedoPrefill(run: ReviewRunProjection): ReviewRunPrefill {
    const prefill = prefillOf(run);
    const available = new Set((projection?.categories ?? []).filter((category) => category.available).map((category) => category.categoryId));
    return { ...prefill, categories: prefill.categories.filter((categoryId) => available.has(categoryId)) };
  }

  /** The Historically Affected Result Marker (SER-026): beside the Run, its report and its findings, never in place of them. */
  function historicalMarker(marker: NonNullable<ReviewRunProjection['historicalMarker']>, run: ReviewRunProjection): HTMLElement {
    const box = el('div', 'review-historical-marker');
    const markerLine = el('p');
    markerLine.append(el('span', 'review-historical-marker-label', `${serviceWords(marker.label)} · ${serviceWords(marker.detail)}`));
    box.append(markerLine);
    // The marker links to the later remediation (Issue #912; LAUD-008): when, the material in 学习回溯, and the way on without it.
    const remediation = marker.remediation;
    if (remediation !== undefined) {
      box.dataset['remediationMaterial'] = remediation.materialKey;
      markerLine.append(' · ', el('span', 'review-marker-remediation', reviewMarkerRemediationLine(remediation.recordedAt, localInstantLabel)));
      const actions = el('div', 'button-row');
      if (options.openLearningLineage !== undefined) {
        actions.append(actionButton('influence-lineage', 'quiet', () => options.openLearningLineage!(remediation.bookId, remediation.materialKey, run.reviewRunId)));
      }
      if (run.state !== 'scope-changed') {
        const redo = actionButton('influence-redo', 'secondary', () => openSheet(scopeRedoPrefill(run), redo));
        actions.append(redo);
      }
      holdForWork(...actions.querySelectorAll('button'));
      box.append(actions);
    }
    return box;
  }

  /** 为什么会影响这个结果 (Issue #912; LAUD-004): each category's 本社审阅偏好 version and the materials behind it, closed until asked. */
  function renderInfluence(run: ReviewRunProjection): HTMLElement {
    const details = el('details', 'review-influence');
    details.append(el('summary', undefined, `${REVIEW_INFLUENCE_HEADING} · 审阅偏好仅供参考`));
    for (const entry of run.influence) {
      const group = el('div', 'review-influence-category');
      group.dataset['categoryId'] = entry.categoryId;
      group.dataset['versionOrdinal'] = String(entry.ordinal);
      const summary = el('p', 'review-influence-line', reviewInfluenceLine(entry));
      if (entry.moreMaterials > 0) summary.append(' · ', reviewInfluenceMore(entry.moreMaterials));
      group.append(summary);
      const list = el('ul', 'review-influence-materials');
      for (const material of entry.materials) {
        const item = el('li', undefined, reviewInfluenceMaterialLine(material, material.kind === null ? '学习材料' : LEARNING_AUDIT_KIND_LABELS[material.kind], localInstantLabel));
        if (material.withdrawnAt !== null) item.dataset['withdrawn'] = 'true';
        if (material.materialKey !== null && options.openLearningLineage !== undefined) {
          const key = material.materialKey;
          item.append(' ', actionButton('influence-lineage', 'quiet', () => options.openLearningLineage!(material.bookId, key, run.reviewRunId)));
        }
        list.append(item);
      }
      group.append(list);
      details.append(group);
    }
    return details;
  }

  /** The choices a prepared Run was made from, for 返回修改. */
  function prefillOf(run: ReviewRunProjection): ReviewRunPrefill {
    return reviewRunPrefill(run, projection?.scopeOptions.chapters.chapters ?? []);
  }

  /** What each category's Run did with the model's own web tools (ADR 0110, Issue #1771), with 未能联网核实 in the open. */
  function renderNativeWeb(run: ReviewRunProjection): HTMLElement | null {
    // Another Review Run's reads and offers are never carried over.
    if (nativeWebRunId !== run.reviewRunId) { nativeWeb.forget(); nativeWebRunId = run.reviewRunId; }
    const section = el('section', 'review-native-web');
    for (const category of run.categories) {
      const notice = nativeWeb.notice(category.nativeWebRunRecordId, category.label);
      if (notice === null) continue;
      notice.dataset['reviewCategory'] = category.categoryId;
      section.append(notice);
    }
    return section.childElementCount === 0 ? null : section;
  }

  /**
   * 未能联网核实 for one factual result, when its claim stays so in its category's Run as far as this opening has read that
   * Run. The Run's record names the result's own `findingId`, not the review finding's.
   */
  function webUnverifiedPill(run: ReviewRunProjection, findingId: string): HTMLElement | null {
    return run.categories.some((category) => nativeWeb.unverifiedFindings(category.nativeWebRunRecordId).has(findingId))
      ? el('span', 'state-term status-pill review-pill review-pill-attention review-web-unverified', NATIVE_WEB_UNVERIFIED) : null;
  }

  /** The fact cards already on screen when a Run's record arrives: each matching one says 未能联网核实 in its head, folded or open. */
  function markWebUnverified(run: ReviewRunProjection): void {
    for (const row of card?.querySelectorAll<HTMLElement>('li.fact-lens-row[data-fact-finding-id]') ?? []) {
      const pill = row.querySelector('.review-web-unverified') !== null ? null : webUnverifiedPill(run, row.dataset['factFindingId']!);
      if (pill !== null) row.querySelector('.fact-card-head')?.append(pill);
    }
  }

  /** The folds of a Run's comparison the editor opened, kept while the page is painted again. */
  const openedCoverage = new Set<string>();
  /**
   * 跨交付物一致性 names what the editor can do, then what is missing, then each deliverable (Issue #1938, #1958). It stands under
   * the progress list, which is redrawn as a Run moves and holds nothing to open.
   */
  function deliverableCoverage(run: ReviewRunProjection): HTMLElement[] {
    return run.categories.flatMap((category) => {
      if (category.deliverableCoverage === undefined) return [];
      const view = deliverableCoverageView(category.deliverableCoverage), box = el('div', 'review-deliverable-coverage');
      box.dataset['deliverablesComplete'] = String(category.deliverableCoverage.complete);
      if (view.lead !== null) box.append(el('p', 'attention-note', view.lead));
      const list = el('ul');
      list.append(...view.lines.map((line) => el('li', line.open ? 'review-deliverable-open' : undefined, line.text)));
      box.append(list, ...view.folds.map((fold, index) => {
        const details = el('details'), lines = el('ul'), key = `${run.reviewRunId}:${index}`;
        lines.append(...fold.lines.map((line) => el('li', undefined, line)));
        details.append(el('summary', undefined, fold.summary), lines);
        details.open = openedCoverage.has(key);
        details.addEventListener('toggle', () => { if (details.open) openedCoverage.add(key); else openedCoverage.delete(key); });
        return details;
      }));
      return [box];
    });
  }

  function progressList(run: ReviewRunProjection): HTMLElement {
    const list = el('ol', 'review-progress');
    if (run.state === 'running' && progressFloor?.runId === run.reviewRunId && progressFloor.height > 0) list.style.minHeight = `${progressFloor.height}px`;
    const now = Date.now();
    for (const category of run.categories) {
      const item = el('li');
      item.dataset['reviewCategory'] = category.categoryId;
      item.dataset['categoryState'] = category.state;
      if (category.progress !== null) item.dataset['reviewProgress'] = `${category.progress.unitsSettled}/${category.progress.unitsTotal}`;
      item.append(
        el('span', 'review-progress-label', category.label),
        pillElement(serviceWords(category.stateLabel), reviewCategoryPill(category)),
        el('span', 'review-progress-detail', reviewCategoryProgressLine(category, now)),
      );
      list.append(item);
    }
    return list;
  }

  function renderProgress(run: ReviewRunProjection): HTMLElement {
    const section = el('section', 'review-progress-section');
    section.append(el('h5', undefined, REVIEW_PROGRESS_HEADING), progressList(run), ...deliverableCoverage(run));
    return section;
  }

  /** Between re-renders only the measured progress moves; it is redrawn in place, and nothing focusable lives in it. */
  function updateProgress(next: ReviewWorkspaceProjection): void {
    const current = card?.querySelector('ol.review-progress');
    if (!current || next.run === null) return;
    measureProgress(next.run);
    current.replaceWith(progressList(next.run));
  }

  // ---- results ----------------------------------------------------------------------------------------

  function renderResults(next: ReviewWorkspaceProjection, run: ReviewRunProjection): HTMLElement {
    const section = el('section', 'review-results review-findings-first');
    const headingId = uid('results');
    const heading = el('h5', undefined, `${REVIEW_RESULTS_HEADING} · ${reviewTotalLine(run.findingCounts)}`);
    heading.id = headingId;
    section.setAttribute('aria-labelledby', headingId);
    heading.classList.add('visually-hidden');
    section.append(heading);
    const filters = el('div', 'review-filters');
    filters.setAttribute('role', 'group');
    filters.setAttribute('aria-label', '筛选发现');
    const filterSelect = (name: FilterName, choices: ReadonlyArray<readonly [string, string]>): HTMLElement => {
      const label = el('div', 'review-filter');
      label.append(el('span', undefined, REVIEW_FILTER_LABELS[name]));
      if (name === 'chapter') {
        const native = document.createElement('select');
        native.setAttribute('aria-label', REVIEW_FILTER_LABELS[name]);
        for (const [value, text] of [['', REVIEW_FILTER_ALL], ...choices]) native.append(new Option(text, value));
        native.value = query.filters.chapterBlockId ?? '';
        holdForWork(native);
        native.dataset['reviewFilter'] = name;
        native.addEventListener('change', () => { query.filters = { ...query.filters, chapterBlockId: native.value || null }; query.pages = 1; refresh(true); });
        label.append(native);
        enhanceSelect(native);
      } else {
        const choicesWithCounts = choices.map(([value, label]) => [value, `${label} ${name === 'severity' ? run.findingCounts[value as 'must' | 'should' | 'note'] : name === 'status' ? run.findingCounts[value as 'pending' | 'handled' | 'ignored'] : ''}`.trim()] as const);
        const select = filterChoices({ label: REVIEW_FILTER_LABELS[name], choices: [['', `${REVIEW_FILTER_ALL} ${run.findingCounts.pending + run.findingCounts.handled + run.findingCounts.ignored}`], ...choicesWithCounts],
          value: query.filters[FILTER_KEYS[name]] ?? '', disabled: false,
          change: (value) => {
            query.filters = { ...query.filters, [FILTER_KEYS[name]]: value === '' ? null : value } as Filters;
            query.pages = 1;
            refresh(true);
          },
        });
        select.dataset['reviewFilter'] = name;
        holdForWork(...select.querySelectorAll('button'));
        label.append(select);
      }
      return label;
    };
    const chapterPage = next.listPages?.[CHAPTER_PAGE_PATH];
    const chapterChoices: Array<readonly [string, string]> = next.scopeOptions.chapters.chapters.map((chapter) => [chapter.blockId, chapter.title] as const);
    // A chapter chosen from a later page stays chosen while the choices here are read only in part (Issue #996).
    const chosenChapter = query.filters.chapterBlockId;
    if (chapterPage?.nextOrdinal != null && chosenChapter !== null && !chapterChoices.some(([blockId]) => blockId === chosenChapter)) {
      chapterChoices.push([chosenChapter, TASK_SELECTED_CHAPTER_NOT_LOADED]);
    }
    filters.append(
      filterSelect('severity', REVIEW_FINDING_SEVERITIES.map((severity) => [severity, REVIEW_FINDING_SEVERITY_LABELS[severity]] as const)),
      filterSelect('status', REVIEW_FINDING_STATUSES.map((status) => [status, REVIEW_FINDING_STATUS_LABELS[status]] as const)),
      filterSelect('chapter', chapterChoices),
    );
    if (chapterPage !== undefined && chapterPage.nextOrdinal !== null) {
      const more = el('button', 'secondary', taskPageMore('章节', chapterPage.shown, chapterPage.total));
      more.type = 'button';
      more.dataset['reviewFilter'] = 'chapter-page';
      more.disabled = pagesReading.has(CHAPTER_PAGE_PATH);
      holdForWork(more);
      more.addEventListener('click', () => readPartPage(CHAPTER_PAGE_PATH, '[data-review-filter="chapter"]'));
      // The control is found by its list, as every list's 显示更多 is.
      const holder = el('span', 'review-chapter-page');
      holder.dataset['reviewPage'] = CHAPTER_PAGE_PATH;
      holder.append(more);
      const failure = pageFailures.get(CHAPTER_PAGE_PATH);
      if (failure !== undefined) holder.append(pageFailedNode(failure));
      filters.append(holder);
    }
    if (query.filters.categoryId !== null) {
      const all = actionButton('all-categories', 'quiet', () => { query.filters.categoryId = null; query.pages = 1; refresh(true); }, '全部类别');
      filters.prepend(all);
    }
    section.append(filters);
    if ((run.excludedTotal ?? 0) > 0) {
      const details = el('details', 'review-excluded');
      details.open = excludedOpen;
      details.addEventListener('toggle', () => { excludedOpen = details.open; });
      details.append(el('summary', '', reviewExcludedHeading(run.excludedTotal ?? 0)));
      for (const finding of run.excluded ?? []) {
        const item = el('div', 'review-excluded-entry');
        item.style.overflowWrap = 'anywhere';
        item.append(el('strong', undefined, `${finding.categoryLabel} · ${finding.reasonLabel}${technicalWords(` · 单元 ${finding.unitOrdinal}${finding.textPart === undefined ? '' : ` · 原文 ${finding.textPart.index}/${finding.textPart.total}`} · ${finding.reasonCode}`)}`),
          el('blockquote', undefined, finding.text));
        details.append(item);
      }
      if (run.excludedTruncated) {
        const more = el('button', 'secondary', '显示更多未列为发现的条目');
        more.type = 'button';
        more.addEventListener('click', () => { excludedPages += 1; refresh(true); });
        details.append(more);
      }
      section.append(details);
    }
    const filtered = Object.values(query.filters).some((value) => value !== null);
    if (filtered || run.findings.length === 0) {
      const empty = run.findings.length === 0 ? (filtered ? REVIEW_NO_FILTERED_FINDINGS : reviewNoFindingsLine(run)) : null;
      const filter = filtered ? reviewFilteredLine(run.findingsTotal) : null;
      const status = [filter, empty].filter((line): line is string => line !== null).map((line) => line.replace(/。$/u, '')).join('；');
      // Unfiltered, an empty Run says only that it has no findings: 「已显示 0 / 0 条」 would say nothing more.
      filters.append(el('span', `${filtered ? 'review-filtered' : ''}${empty === null ? '' : ' review-no-findings'}`.trim(), `${filtered ? `${reviewShownLine(run.findings.length, run.findingsTotal)} ` : ''}${status}。`));
    }
    for (const entry of earlierFindings(run)) {
      const earlier = el('p', 'attention-note review-earlier-findings', entry.line);
      earlier.append(' ', actionButton('open-earlier', 'quiet', () => openRun(entry.reviewRunId), entry.open));
      section.append(earlier);
    }
    for (const category of run.categories) {
      const findings = run.findings.filter((finding) => finding.categoryId === category.categoryId);
      // A category with nothing on show draws no heading: none found, or none matching the filters with every page read.
      const nothingShown = category.findingsCount === 0 || findings.length === 0 && !run.findingsTruncated;
      if (nothingShown && ui.batch?.categoryId !== category.categoryId && ui.applied?.categoryId !== category.categoryId) continue;
      section.append(renderGroup(run, category, findings));
    }
    if (run.findingsTruncated) {
      const more = el('div', 'button-row review-more');
      const button = actionButton('more-findings', 'secondary', () => {
        query.pages += 1;
        refresh(true);
      });
      holdForWork(button);
      button.append(` · ${reviewShownLine(run.findings.length, run.findingsTotal)}`);
      more.append(button);
      section.append(more);
    }
    return section;
  }

  // ---- the Fact-check Lens (Issue #901; V2-UX-FACT-004, FACT-005, FACT-007, FACT-008; Issue #1683 item 12.2) --------------

  function renderFactLens(run: ReviewRunProjection): HTMLElement {
    return factLens({ lens: fact.lens!, results: fact.results, filters: fact.filters, filtersOpen: factFiltersOpen, allLabel: REVIEW_FILTER_ALL,
      setFiltersOpen: (open) => { factFiltersOpen = open; }, headingId: uid('fact-lens'), hold: holdForWork, row: (result) => renderFactRow(run, result),
      filter: (name, value) => { fact.filters = { ...fact.filters, [name]: value } as FactualVerificationLensFilters; fact.pages = 1; refresh(true); },
      more: fact.next === null ? null : () => { fact.pages += 1; refresh(true); } });
  }

  /** 展开 / 收起: the row's Evidence Workspace, mounted once and kept across repaints until the card is collapsed. */
  function toggleFact(run: ReviewRunProjection, result: FactualVerificationResultProjection, jump: (target: { blockId: string; markId: string | null }) => Promise<void>): void {
    const current = fact.open.get(result.resultId);
    if (current !== undefined) {
      current.destroy();
      fact.open.delete(result.resultId);
      refresh(true);
      return;
    }
    const surface = mountEvidenceWorkspace({
      bookId, resultId: result.resultId, api, setStatus: options.setStatus, errorMessage: options.errorMessage, instant: localInstantLabel,
      openSource: (evidenceId) => options.openSource?.(evidenceId), goToText: jump, changed: () => refresh(true),
      prepareSupplementary: async (decisionId) => {
        const initial = await api.prepareReviewRun({ categoryIds: ['factual-review'], decisionId,
          scope: { kind: 'selection', fromChapterBlockId: result.blockId, toChapterBlockId: result.blockId } });
        const completed = await options.awaitServiceJob(initial, () => {});
        const prepared = completed.result;
        if (completed.kind !== 'review-run-preparation' || prepared === null || !('scopeOptions' in prepared) || prepared.run === null) throw new Error('补充核查计划没有准备完成。');
        query.reviewRunId = prepared.run.reviewRunId;
        refresh(true); options.openPlan(prepared.run.reviewRunId);
      },
    });
    fact.open.set(result.resultId, surface);
    void surface.load().then(() => {
      if (!destroyed && fact.reviewRunId === run.reviewRunId && fact.open.get(result.resultId) === surface) refresh(true);
    }, (error: unknown) => {
      if (!destroyed && fact.reviewRunId === run.reviewRunId && fact.open.get(result.resultId) === surface)
        options.setStatus(options.errorMessage(error, '无法读取证据工作区。'), 'error');
    });
  }

  function renderFactRow(run: ReviewRunProjection, result: FactualVerificationResultProjection): HTMLElement {
    const finding = run.findings.find((entry) => entry.findingId === result.reviewFindingId);
    const category = run.categories.find((entry) => entry.categoryId === 'factual-review')!;
    // From a row, the way back names the row's finding, as 回到原文 on its card does; a row with none offers no numbered return.
    const jump = (target: { blockId: string; markId: string | null }): Promise<void> => {
      if (finding !== undefined) focusFindingId = finding.findingId;
      rememberLeave(finding?.findingId ?? null);
      return options.goToText({ ordinal: finding?.ordinal, manuscriptId: run.manuscript.manuscriptId, branchId: run.manuscript.branchId, ...target });
    };
    // A card the editor arrives at for this finding (a deep link to it) arrives expanded, its sources shown there directly.
    if (factArrival === result.reviewFindingId && !fact.open.has(result.resultId)) { factArrival = null; toggleFact(run, result, jump); }
    // The finding's own actions (set A), each sending what its review card sends; 回到原文 is held for a stale anchor.
    const actions = (): Map<string, HTMLElement> => {
      const set = new Map<string, HTMLElement>(finding === undefined
        ? [['go-to-text', actionButton('go-to-text', 'quiet', () => void jump({ blockId: result.blockId, markId: result.markId }))]]
        : Array.from(renderFindingActions(run, finding).children, (node) => [(node as HTMLElement).dataset['reviewAction'] ?? node.querySelector<HTMLElement>('[data-review-action]')?.dataset['reviewAction'] ?? '', node as HTMLElement]));
      const go = set.get('go-to-text');
      for (const control of go === undefined ? [] : [go, ...go.querySelectorAll('button')]) if (control instanceof HTMLButtonElement) control.disabled ||= result.anchor.state === 'stale';
      if (set.get('convert-to-suggestion')?.classList.contains('review-unavailable')) set.delete('convert-to-suggestion');
      if (finding === undefined) holdForWork(...[...set.values()].filter((node): node is HTMLButtonElement => node instanceof HTMLButtonElement));
      return set;
    };
    const lead = (): HTMLElement[] => finding === undefined ? [el('span', 'state-term status-pill review-pill', FACT_SEVERITY_LABELS[result.severity])] : [
      pillElement(finding.severityLabel, REVIEW_SEVERITY_PILLS[finding.severity]), pillElement(finding.statusLabel, REVIEW_STATUS_PILLS[finding.status]),
      ...(finding.riskPoint ? [el('span', 'review-risk-point', REVIEW_RISK_POINT)] : [])];
    const note = (): HTMLElement[] => {
      if (finding === undefined) return [];
      const detail = serviceWords(finding.statusDetail);
      return [el('p', 'review-finding-note', houseAnnotationWords(finding.note)), ...[findingReferencedRules(finding)].filter((node): node is HTMLDetailsElement => node !== null),
        ...(finding.clauseRefs.length === 0 ? [el('p', 'review-finding-basis', reviewBasisWords(category.basis))] : finding.clauseRefs.map((clause) => el('p', 'review-finding-basis', reviewClauseLine(clause)))),
        ...(finding.stateLine !== null && finding.stateLine !== '未外部复核' ? [el('p', 'review-finding-state', houseAnnotationWords(finding.stateLine))] : []),
        ...(finding.anchorState === 'anchor-changed' ? [el('p', 'review-finding-state', REVIEW_ANCHOR_CHANGED)] : []),
        ...(finding.status !== 'pending' && detail !== serviceWords(finding.statusLabel) ? [el('p', 'review-finding-status-detail', detail)] : []),
        ...(finding.ignoreReason === null ? [] : [el('p', 'review-finding-ignore-reason', reviewIgnoreReasonLine(finding.ignoreReason))]),
        ...(finding.historicalMarker === null ? [] : [el('p', 'review-historical-marker-label review-finding-marker', serviceWords(finding.historicalMarker))])];
    };
    // A source's 来源译文 comes from the rows this card already read for its finding (Issue #1174), by card.
    const translations = new Map((evidence.get(result.reviewFindingId) ?? []).flatMap((entry) =>
      entry.identity !== undefined && 'cardId' in entry.identity && entry.translation !== null ? [[entry.identity.cardId, entry.translation] as const] : []));
    const after: HTMLElement[] = [];
    const reasonAsk = finding === undefined ? undefined : reasonAsks.get(finding.findingId);
    if (reasonAsk !== undefined && reasonAsk.dataset['learningAskState'] !== 'dismissed') after.push(reasonAsk);
    if (finding !== undefined && ui.capabilityFindingId === finding.findingId) after.push(capabilityNote());
    if (finding !== undefined && ui.ignore?.findingId === finding.findingId) after.push(renderIgnoreForm(run, finding, ui.ignore));
    if (finding !== undefined && ui.convert?.findingId === finding.findingId) after.push(renderConvertForm(run, finding, ui.convert));
    if (finding !== undefined) after.push(options.technicalDetails('review-facts',
      el('dt', undefined, '发现'), el('dd', 'technical-identity', `${finding.findingId} · 第 ${finding.ordinal} 条`),
      el('dt', undefined, '标记'), el('dd', 'technical-identity', finding.markId === null ? '无（原文已变）' : `${finding.markId} · ${finding.markStatus ?? '—'} · ${finding.anchorState}`),
      el('dt', undefined, '段落'), el('dd', 'technical-identity', `${finding.blockId} · 字素 ${finding.fromGrapheme}–${finding.toGrapheme}`)));
    const ignorable = finding !== undefined && finding.status === 'pending' && (finding.output === 'annotation' || finding.markId === null);
    const row = renderFactCard({ result, finding, quote: reviewQuote(finding?.quote || result.quote), workspace: fact.open.get(result.resultId), toggle: () => toggleFact(run, result, jump),
      actions, hooks: { lead, note, translation: (cardId) => translations.get(cardId) ?? null }, openIgnore: ignorable ? () => openIgnore(finding) : null,
      busy: () => working, hold: holdForWork, after });
    // The claim's own card says it, folded or open, from the category's one read (Issue #1771).
    row.dataset['factFindingId'] = result.findingId;
    const unverified = webUnverifiedPill(run, result.findingId);
    if (unverified !== null) row.querySelector('.fact-card-head')?.append(unverified);
    return row;
  }

  function renderGroup(run: ReviewRunProjection, category: ReviewRunCategoryProjection, findings: ReadonlyArray<ReviewFindingProjection>): HTMLElement {
    const group = el('section', 'review-group');
    group.dataset['reviewCategory'] = category.categoryId;
    const heading = el('div', 'review-group-heading');
    heading.append(el('h6', undefined, `${category.label} · ${reviewGroupCountLine(findings.length, category.findingsCount)}`));
    // V2-UX-REV-006: the batch belongs to a category configured for it (错别字与规范用语); 文学性与表达改进's
    // suggestions are accepted one by one.
    if (category.batchApply && category.output === 'change-suggestion' && category.state === 'settled') {
      const batch = actionButton('batch-prepare', 'secondary', () => void prepareBatch(run, category));
      if (category.categoryId === 'local-text-check') batch.textContent = '批量采纳机械修正';
      batch.setAttribute('aria-expanded', ui.batch?.categoryId === category.categoryId ? 'true' : 'false');
      holdForWork(batch);
      if (category.categoryId === 'local-text-check' && (run.localCheck?.listedStrengths ?? run.localCheck?.strengths)?.length) {
        heading.append(el('span', 'field-note', (run.localCheck!.listedStrengths ?? run.localCheck!.strengths)!.map(row => row.label + ' ' + row.count + ' 条').join(' · ')));
      }
      heading.append(batch);
    }
    const fold = el('details', 'review-category-fold');
    fold.open = ui.batch?.categoryId === category.categoryId || ui.applied?.categoryId === category.categoryId || findings.length > 0 && !collapsedGroups.has(category.categoryId);
    fold.addEventListener('toggle', () => { if (fold.open) collapsedGroups.delete(category.categoryId); else collapsedGroups.add(category.categoryId); });
    const summary = el('summary');
    summary.append(heading);
    fold.append(summary);
    const only = el('button', 'quiet', '只看此类');
    only.type = 'button';
    only.addEventListener('click', () => { query.filters.categoryId = category.categoryId; query.pages = 1; refresh(true); });
    heading.append(only);
    group.append(fold);
    const filteredLens = Object.values(fact.filters).some((value) => value !== null);
    const hasLens = category.categoryId === 'factual-review' && fact.lens !== null && (fact.results.length > 0 || filteredLens);
    if (hasLens) group.append(renderFactLens(run));
    if (ui.batch?.categoryId === category.categoryId) group.append(renderBatchStrip(run, ui.batch));
    else if (ui.applied?.categoryId === category.categoryId) group.append(renderAppliedBatch(run, ui.applied));
    const lensFindings = new Set(fact.results.map((result) => result.reviewFindingId));
    for (const finding of findings) {
      // A partial run can retain findings for which no evidence result was produced. Keep their actions available.
      if (!hasLens || !filteredLens && fact.next === null && !lensFindings.has(finding.findingId)) group.append(renderFinding(run, category, finding));
    }
    for (const child of Array.from(group.children)) if (child !== fold) fold.append(child);
    return group;
  }

  function renderFinding(run: ReviewRunProjection, category: ReviewRunCategoryProjection, finding: ReviewFindingProjection, showEvidence = true, hasVerification = false): HTMLElement {
    const article = el('article', 'review-finding');
    article.dataset['findingId'] = finding.findingId;
    article.dataset['severity'] = finding.severity;
    article.dataset['status'] = finding.status;
    article.dataset['markId'] = finding.markId ?? '';
    article.dataset['output'] = finding.output;
    article.tabIndex = 0;
    article.addEventListener('keydown', (event) => {
      // A key decides the card only while the card itself has focus: on one of its buttons or menus it is that control's key.
      if (event.target !== article) return;
      if (working || event.defaultPrevented || event.repeat) return;
      const action = triageKeyAction(event);
      const enter = event.key === 'Enter' && !event.isComposing && event.keyCode !== 229 && !event.ctrlKey && !event.altKey && !event.metaKey;
      const name = enter ? 'go-to-text' : action === 'accept' ? 'accept-apply' : action === 'reject' ? (finding.output === 'change-suggestion' ? 'reject' : 'ignore') : null;
      const control = name === null ? null : article.querySelector<HTMLButtonElement>(`[data-review-action="${name}"]`);
      if (control && !control.disabled) { event.preventDefault(); control.click(); }
    });
    const locationId = uid('finding');
    article.setAttribute('aria-labelledby', locationId);
    const heading = el('div', 'review-finding-heading');
    heading.append(
      pillElement(finding.severityLabel, REVIEW_SEVERITY_PILLS[finding.severity]),
      pillElement(finding.statusLabel, REVIEW_STATUS_PILLS[finding.status]),
    );
    if (finding.riskPoint) heading.append(el('span', 'review-risk-point', REVIEW_RISK_POINT));
    const location = el('span', 'review-finding-location', reviewFindingLocation(finding));
    location.id = locationId;
    heading.append(location);
    // A compact two-column card (Issue #1413 cluster 6): the words, the suggestion, why and where it stands on the left; the
    // one-line actions on the right.
    article.classList.add('is-split');
    const main = el('div', 'review-finding-main');
    main.append(heading, ...findingQuotation(finding));
    const concealed = modelComparison.conceals(finding.findingId);
    if (concealed) main.append(el('p', 'review-finding-state', COMPARISON_CARD_CONCEALED));
    else if (finding.written !== undefined) {
      // The words that stand come first; what AI7 had proposed is the history beside them (#1958 B1).
      main.append(el('p', 'review-finding-replacement', reviewWrittenLine(finding.written, finding.markStatus === 'applied')),
        el('p', 'review-finding-state', reviewWrittenSourceLine(finding.written, finding.replacement)));
    } else if (finding.replacement !== null) main.append(el('p', 'review-finding-replacement', reviewReplacementLine(finding.replacement)));
    if (!concealed) main.append(el('p', 'review-finding-note', houseAnnotationWords(finding.quotation === undefined ? finding.note : withoutAnchorMarkers(finding.note))));
    // The words and the rules are two questions: each says its own reason, and neither stands for the other.
    // A settled place asks while the finding is open. Once it is closed the card only says why it was left.
    const answered = finding.status !== 'pending' && finding.ruleNote?.agreement != null;
    if (finding.constraintReason !== undefined) main.append(el('p', 'review-finding-state', answered ? RULE_NOTE_SENTENCES.settled
      : finding.ruleNote === undefined ? reviewConstraintLine(serviceWords(finding.constraintReason)) : finding.constraintReason));
    if (!concealed && finding.withheldReplacement !== undefined) main.append(el('p', 'review-finding-replacement', reviewWithheldLine(finding.withheldReplacement)));
    if (finding.ruleNote !== undefined) main.append(...ruleNoteParts(answered ? { ...finding.ruleNote, agreement: null } : finding.ruleNote, { api, errorMessage: options.errorMessage,
      keep: () => keepSettled(run, finding),
      reopened: () => {
        options.setStatus(RULE_NOTE_WORDS.reopened, 'success');
        pendingFocus = { findingId: finding.findingId, field: 'card' };
        refresh(true);
      } }));
    const referencedRules = findingReferencedRules(finding);
    if (referencedRules !== null) main.append(referencedRules);
    if (finding.clauseRefs.length === 0) main.append(el('p', 'review-finding-basis', reviewBasisWords(category.basis)));
    for (const clause of finding.clauseRefs) main.append(el('p', 'review-finding-basis', reviewClauseLine(clause)));
    // Extraction's original non-verdict remains historical; this card's verified result owns the current three states.
    const stateLine = hasVerification && finding.stateLine === '未外部复核' ? null : finding.stateLine;
    const lines = [stateLine, finding.anchorState === 'anchor-changed' ? REVIEW_ANCHOR_CHANGED : null]
      .filter((line, index, all): line is string => line !== null && all.indexOf(line) === index);
    for (const line of lines) main.append(el('p', 'review-finding-state', houseAnnotationWords(line)));
    const retained = research.get(finding.findingId);
    const attached = category.categoryId === 'factual-review' ? evidence.get(finding.findingId) ?? [] : [];
    const sources = attached.length > 0 || category.categoryId !== 'factual-review' || retained === undefined ? null : findingResearchLines(retained, finding, localInstantLabel);
    if (showEvidence && attached.length > 0) main.append(findingEvidenceList(attached, options.openSource === undefined ? undefined : (evidenceId) => options.openSource?.(evidenceId)));
    if (showEvidence && sources !== null && retained !== undefined) {
      const list = findingRetainedSources(retained, finding, bookId);
      if (list !== null) main.append(list);
      else for (const line of sources) main.append(el('p', 'review-finding-source', line));
    }
    // The settled detail says what the pill does not; a detail that only repeats it is left out (review N9).
    const settledDetail = serviceWords(finding.statusDetail);
    if (finding.status !== 'pending' && settledDetail !== serviceWords(finding.statusLabel)) main.append(el('p', 'review-finding-status-detail', settledDetail));
    if (finding.ignoreReason !== null) main.append(el('p', 'review-finding-ignore-reason', reviewIgnoreReasonLine(finding.ignoreReason)));
    if (finding.historicalMarker !== null) main.append(el('p', 'review-historical-marker-label review-finding-marker', serviceWords(finding.historicalMarker)));
    const trial = modelComparison.notice(run.reviewRunId, finding);
    if (trial !== null) main.append(trial);
    const actions = renderFindingActions(run, finding);
    const controls = Array.from(actions.children).filter((child): child is HTMLElement => child instanceof HTMLElement);
    const primary = finding.output === 'annotation' ? controls.find((control) => control.dataset['reviewAction'] === 'ignore-now') : controls[1];
    if (primary !== undefined) actions.insertBefore(primary, controls[1] ?? null);
    // A 修改建议 keeps 拒绝 direct; one whose words changed (nothing left to accept) keeps 忽略 direct beside its disabled 接受并应用.
    const direct = finding.output !== 'change-suggestion' ? null : finding.markId === null ? 'ignore-now' : 'reject';
    const extras = controls.filter((control) => control !== controls[0] && control !== primary && control.dataset['reviewAction'] !== 'keep-usage'
      && !(direct !== null && control.dataset['reviewAction'] === direct));
    // Only what a model read under a review contract can be read again by another; 事实核查 is checked on the web, claim by claim.
    if (category.taskIntentId !== null && category.categoryId !== 'factual-review') actions.append(modelComparison.entry(run.reviewRunId, finding));
    if (extras.length > 0) {
      const more = el('details', 'review-more review-card-more');
      const summary = el('summary', undefined, '⋯');
      summary.setAttribute('aria-label', '更多发现操作');
      more.append(summary, menuPanel(...extras));
      actions.append(more);
    }
    article.append(main, actions);
    // 反馈 continues what a model said: a local check's finding has no such dialogue, and its card is as it was.
    if (category.taskIntentId !== null) findingFeedback.attach(article, actions, run.reviewRunId, finding);
    const reasonAsk = reasonAsks.get(finding.findingId);
    if (reasonAsk !== undefined && reasonAsk.dataset['learningAskState'] !== 'dismissed') article.append(reasonAsk);
    if (ui.capabilityFindingId === finding.findingId) article.append(capabilityNote());
    if (ui.ignore?.findingId === finding.findingId) article.append(renderIgnoreForm(run, finding, ui.ignore));
    if (ui.convert?.findingId === finding.findingId) article.append(renderConvertForm(run, finding, ui.convert));
    if (ui.trial?.findingId === finding.findingId) article.append(renderTrialForm(run, finding, ui.trial));
    article.append(options.technicalDetails(
      'review-facts',
      el('dt', undefined, '发现'), el('dd', 'technical-identity', `${finding.findingId} · 第 ${finding.ordinal} 条`),
      el('dt', undefined, '标记'), el('dd', 'technical-identity', finding.markId === null ? '无（原文已变）' : `${finding.markId} · ${finding.markStatus ?? '—'} · ${finding.anchorState}`),
      el('dt', undefined, '段落'), el('dd', 'technical-identity', `${finding.blockId} · 字素 ${finding.fromGrapheme}–${finding.toGrapheme}`),
    ));
    return article;
  }

  /** The manuscript's words, or why none are shown with the paragraph labelled as context; `到稿件` below is the next step (Issue #1862). */
  function findingQuotation(finding: ReviewFindingProjection): HTMLElement[] {
    const check = finding.quotation === undefined ? null : quotationLine(finding.quotation);
    const context = finding.quotation?.context;
    return [
      ...(finding.quote === '' ? [] : [el('blockquote', 'review-finding-quote', reviewQuote(finding.quote))]),
      ...(check === null ? [] : [el('p', 'review-finding-state', `${QUOTATION_CHECK_LABEL}：${check}`)]),
      ...(context === undefined ? [] : [el('p', 'review-finding-basis', `${QUOTATION_CONTEXT_LABEL}：${context}`)]),
    ];
  }

  function renderFindingActions(run: ReviewRunProjection, finding: ReviewFindingProjection): HTMLElement {
    const actions = el('div', 'button-row review-finding-actions');
    const add = (control: HTMLElement): void => {
      holdForWork(...(control instanceof HTMLButtonElement ? [control] : control.querySelectorAll('button')));
      actions.append(control);
    };
    add(finding.blockPosition === null
      ? unavailableAction('go-to-text', REVIEW_BLOCK_GONE)
      : actionButton('go-to-text', 'quiet', () => void goToText(run, finding)));
    if (finding.status === 'pending') {
      const standing = finding.markId !== null && finding.markStatus === 'open';
      if (finding.output === 'change-suggestion') {
        const held = finding.constraintReason ?? originalApplyBlock(finding);
        add(standing && finding.anchorState === 'exact' && held === null
          ? actionButton('accept-apply', 'primary', () => void acceptApply(run, finding))
          : unavailableAction('accept-apply', held === null ? REVIEW_CANNOT_APPLY : serviceWords(held)));
        if (standing) add(actionButton('reject', 'secondary', () => void rejectFinding(run, finding)));
      } else if (standing) {
        add(actionButton('mark-handled', 'secondary', () => void markHandled(run, finding)));
        add(finding.anchorState === 'exact'
          ? actionButton('convert-to-suggestion', 'secondary', () => void openConvert(run, finding, finding.withheldReplacement === undefined ? undefined : { text: finding.withheldReplacement }))
          : unavailableAction('convert-to-suggestion', REVIEW_CANNOT_CONVERT));
      }
      // 忽略并说明 is 批注's (editor-surfaces §4); a finding with nothing left on the manuscript to decide
      // on — its words changed before it could be marked — can be closed the same way.
      if (finding.output === 'annotation' || finding.markId === null) {
        // 忽略 is one click with the routine reason (Issue #1410 item 6); 忽略并备注… opens the note for one of the editor's own.
        add(actionButton('ignore-now', 'quiet', () => void ignoreNow(run, finding)));
        const ignore = actionButton('ignore', 'quiet', () => openIgnore(finding));
        ignore.setAttribute('aria-expanded', ui.ignore?.findingId === finding.findingId ? 'true' : 'false');
        add(ignore);
      }
      if (standing && finding.anchorState === 'exact') {
        add(actionButton('keep-usage', 'quiet', () => {
          if (usage?.open) { usage.focus(); return; }
          const origin = navigation.route();
          usage = openKeepUsage(host, { bookId, bookTitle: options.bookTitle, api, errorMessage: options.errorMessage,
            categoryId: finding.categoryId, categoryLabel: finding.categoryLabel, keep: () => keepSettled(run, finding),
            current: () => !destroyed && !working && origin.isCurrent() && projection?.bookId === bookId &&
              projection.run?.reviewRunId === run.reviewRunId && projection.run.findings.some(entry =>
                entry.findingId === finding.findingId && entry.markId === finding.markId && entry.status === 'pending' &&
                entry.anchorState === 'exact' && entry.markStatus === 'open'),
          });
        }));
      }
    }
    return actions;
  }

  function capabilityNote(): HTMLElement {
    const note = el('div', 'attention-note review-capability');
    note.setAttribute('role', 'alert');
    note.append(el('p', undefined, REVIEW_CAPABILITY_REASON), actionButton('open-manuscript', 'secondary', () => void options.openManuscript()));
    return note;
  }

  function renderIgnoreForm(run: ReviewRunProjection, finding: ReviewFindingProjection, form: IgnoreForm): HTMLElement {
    const wrap = el('div', 'review-inline-form review-ignore-form');
    const field = el('label', 'review-field');
    field.append(el('span', undefined, REVIEW_IGNORE_LABEL));
    const reason = el('textarea');
    reason.rows = 3;
    reason.value = form.reason;
    reason.placeholder = REVIEW_IGNORE_DEFAULT_REASON;
    reason.dataset['reviewField'] = 'ignore-reason';
    const problem = el('p', 'review-problem');
    problem.setAttribute('role', 'alert');
    problem.id = uid('ignore-problem');
    problem.hidden = form.problem === null;
    problem.textContent = form.problem ?? '';
    reason.setAttribute('aria-describedby', problem.id);
    reason.setAttribute('aria-invalid', form.problem === null ? 'false' : 'true');
    reason.addEventListener('input', () => {
      form.reason = reason.value;
    });
    field.append(reason);
    const confirm = actionButton('ignore-confirm', 'primary', () => void confirmIgnore(run, finding, form, reason, problem), '忽略并记录原因');
    const cancel = actionButton('ignore-cancel', 'quiet', () => closeInline('ignore', finding.findingId));
    holdForWork(confirm, cancel);
    const row = el('div', 'button-row');
    row.append(confirm, cancel);
    wrap.append(field, problem, row);
    wrap.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      closeInline('ignore', finding.findingId);
    });
    return wrap;
  }

  function renderConvertForm(run: ReviewRunProjection, finding: ReviewFindingProjection, form: ConvertForm): HTMLElement {
    const wrap = el('div', 'review-inline-form review-convert-form');
    const field = (label: string, value: string, name: 'convert-to' | 'convert-rationale', hint: string | null, update: (text: string) => void): HTMLElement => {
      const node = el('label', 'review-field');
      node.append(el('span', undefined, label));
      const input = el('textarea');
      input.rows = name === 'convert-to' ? 2 : 3;
      input.value = value;
      input.dataset['reviewField'] = name;
      input.addEventListener('input', () => update(input.value));
      node.append(input);
      if (hint !== null) input.placeholder = hint;
      return node;
    };
    const problem = el('p', 'review-problem');
    problem.setAttribute('role', 'alert');
    problem.hidden = form.problem === null;
    problem.textContent = form.problem ?? '';
    const confirm = actionButton('convert-confirm', 'primary', () => void confirmConvert(run, finding, form));
    const cancel = actionButton('convert-cancel', 'quiet', () => closeInline('convert', finding.findingId));
    holdForWork(confirm, cancel);
    const row = el('div', 'button-row');
    const consequence = el('span', 'review-convert-consequence', technicalWords(REVIEW_CONVERT_NOTE, ''));
    consequence.id = uid('convert-consequence');
    confirm.setAttribute('aria-describedby', consequence.id);
    row.append(consequence, confirm, cancel);
    wrap.append(
      field(REVIEW_CONVERT_TO, form.proposedText, 'convert-to', REVIEW_CONVERT_TO_HINT, (text) => { form.proposedText = text; }),
      field(REVIEW_CONVERT_RATIONALE, form.rationale, 'convert-rationale', null, (text) => { form.rationale = text; }),
      problem,
      row,
    );
    wrap.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      closeInline('convert', finding.findingId);
    });
    return wrap;
  }

  function renderTrialForm(run: ReviewRunProjection, finding: ReviewFindingProjection, form: TrialForm): HTMLElement {
    const wrap = el('div', 'review-inline-form review-trial-form'), field = el('label', 'review-field'), text = el('textarea');
    text.rows = 2;
    text.value = form.text;
    text.dataset['reviewField'] = 'trial-text';
    text.addEventListener('input', () => { form.text = text.value; });
    field.append(el('span', undefined, COMPARISON_APPLY_LABEL), text);
    const closeForm = (): void => { ui.trial = null; paintFinding(run, finding.findingId); card?.querySelector<HTMLElement>(`article[data-finding-id="${finding.findingId}"]`)?.focus(); };
    const confirm = actionButton('trial-apply', 'primary', () => void acceptApply(run, finding, form.text === finding.replacement ? null : form.text));
    const cancel = actionButton('trial-cancel', 'quiet', closeForm), row = el('div', 'button-row');
    holdForWork(confirm, cancel);
    row.append(el('span', 'review-convert-consequence', COMPARISON_APPLY_HINT), confirm, cancel);
    wrap.append(field, row);
    wrap.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !event.isComposing) { event.preventDefault(); closeForm(); } });
    return wrap;
  }

  /** 在专用工作区审阅 at the end of its row, drawn with the row from the answer the Run has. */
  function appendProposalOffer(host: HTMLElement, run: ReviewRunProjection): void {
    if (!options.openProposalWorkspace || workspaceOffers.get(run.reviewRunId)?.offered !== true) return;
    const input = { manuscriptId: run.manuscript.manuscriptId, branchId: run.manuscript.branchId, resultId: run.reviewRunId };
    const offer = el('button', 'secondary', '在专用工作区审阅'); offer.type = 'button'; offer.dataset['proposalWorkspaceOffer'] = 'true';
    offer.addEventListener('click', () => options.openProposalWorkspace?.(input)); host.append(offer);
  }

  /** The batch just applied: how many were written and left out, and 撤销本批应用. */
  function renderAppliedBatch(run: ReviewRunProjection, applied: NonNullable<typeof ui.applied>): HTMLElement {
    const node = el('section', 'review-batch-strip review-batch-applied');
    node.dataset['reviewCategory'] = applied.categoryId;
    node.dataset['reviewBatchState'] = 'applied';
    node.setAttribute('role', 'status');
    node.append(el('p', 'review-batch-scope', `${reviewBatchAppliedLine(applied.count, false)}${applied.skipped > 0 ? reviewBatchExcludedLine(applied.skipped) : ''}${feedbackBatchLockedLine(applied.locked ?? 0)}`));
    const row = el('div', 'button-row');
    const undo = actionButton('batch-undo', 'secondary', () => void undoBatch(run));
    const close = actionButton('batch-cancel', 'quiet', () => { ui.applied = null; batchDismissed = true; if (projection !== null) renderCard(projection); }, REVIEW_BATCH_DONE);
    holdForWork(undo, close);
    row.append(undo, close);
    node.append(row);
    return node;
  }

  function renderBatchStrip(run: ReviewRunProjection, strip: BatchStrip): HTMLElement {
    const node = el('section', 'review-batch-strip');
    node.dataset['reviewCategory'] = strip.categoryId;
    node.dataset['reviewBatchCount'] = String(strip.items.length);
    node.dataset['reviewBatchState'] = strip.refused ? 'refused' : strip.items.length === 0 ? 'empty' : 'ready';
    node.setAttribute('role', 'group');
    const scopeId = uid('batch-scope');
    node.setAttribute('aria-labelledby', scopeId);
    const row = el('div', 'button-row');
    const cancel = actionButton('batch-cancel', 'quiet', () => closeBatch(strip.categoryId));
    if (strip.items.length === 0) {
      const nothing = el('p', 'review-batch-scope', strip.nothing);
      nothing.id = scopeId;
      node.append(nothing);
    } else {
      // Whole sentences, one after another: what will be written (and of which strength), that it is all or none, what is left out.
      const scopeParts = [reviewBatchScopeLine(strip.items.length, strip.strengths), REVIEW_BATCH_ALL_OR_NONE];
      scopeParts.push(strip.excluded > 0 ? reviewBatchExcludedLine(strip.excluded) : '', feedbackBatchLockedLine(strip.locked));
      if (strip.capped) scopeParts.push(reviewBatchCappedLine(MAX_BATCH_APPLY_SUGGESTIONS));
      const scope = el('p', 'review-batch-scope', scopeParts.join(''));
      scope.id = scopeId;
      const items = el('ol', 'review-batch-items');
      for (const item of strip.items) {
        const line = el('li', undefined, reviewBatchItemLine(item.quote, item.replacement));
        line.dataset['findingId'] = item.findingId;
        line.dataset['markId'] = item.markId;
        items.append(line);
      }
      node.append(scope, items);
      if (strip.unknown) {
        node.append(el('p', 'review-problem', technicalWords('结果待确认；确认权威记录之前不能再次应用。', '正在确认上次修改的结果，请稍后再试。')));
        row.append(actionButton('open-manuscript', 'secondary', () => void options.openManuscript()));
      } else if (strip.refused || strip.capability) {
        const category = run.categories.find((candidate) => candidate.categoryId === strip.categoryId);
        row.append(actionButton('batch-reprepare', 'primary', () => {
          if (category !== undefined) void prepareBatch(run, category);
        }));
      } else {
        row.append(actionButton('batch-confirm', 'primary', () => void confirmBatch(run, strip)));
      }
    }
    if (strip.problem !== null) {
      const problem = el('p', 'review-problem', strip.problem);
      problem.setAttribute('role', 'alert');
      node.append(problem);
      if (strip.capability) node.append(actionButton('open-manuscript', 'secondary', () => void options.openManuscript()));
    }
    row.append(cancel);
    holdForWork(...row.querySelectorAll('button'));
    node.append(row);
    appendProposalOffer(node, run);
    node.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      closeBatch(strip.categoryId);
    });
    return node;
  }

  // ---- the 审阅报告 ----------------------------------------------------------------------------------

  function renderReport(next: ReviewWorkspaceProjection, run: ReviewRunProjection): HTMLElement {
    const section = el('section', 'review-report');
    const modelLabel = run.report?.record.run.modelLabel ?? run.modelLabel;
    if (modelLabel) section.append(el('p', 'review-report-model', modelEffortWords(modelLabel)));
    section.dataset['reportVersion'] = run.report === null ? '' : String(run.report.version);
    section.append(el('h5', undefined, `${REVIEW_REPORT_HEADING} · 旧版保留`));
    // The report is never rewritten: the marker stands beside it (Issue #64, S29b; SER-026).
    if (run.historicalMarker !== null) section.append(el('p', 'review-historical-marker-label review-report-marker', serviceWords(run.historicalMarker.label)));
    if (run.reportVersions.length > 0) {
      const versions = el('ol', 'review-report-versions');
      for (const version of run.reportVersions) {
        const item = el('li', undefined, reviewReportVersionLine(version.version, localInstantLabel(version.generatedAt)));
        item.dataset['reportVersionItem'] = String(version.version);
        item.append(el('span', 'technical-identity', version.generatedAt));
        versions.append(item);
      }
      section.append(versions);
    }
    const actions = el('div', 'button-row review-report-actions');
    const label = reviewGenerateReportLabel(run.report?.version ?? null);
    const report = run.report;
    actions.append(
      run.state === 'running'
        ? unavailableAction('generate-report', REVIEW_REPORT_WAIT_RUNNING, label)
        : actionButton('generate-report', 'secondary', () => void generateReport(run), label),
      // 将以上工序保存为可复用工序 (Issue #65, S30; ADR 0087 §2): on a finished Run only, and why not otherwise.
      run.capture.available
        ? captureAction(run)
        : unavailableAction('capture', run.capture.unavailableReason ?? '', CAPTURE_ACTION),
    );
    holdForWork(...actions.querySelectorAll('button'));
    section.append(actions);
    if (report !== null) section.append(exportSlot);
    if (run.report !== null) section.append(renderReportRecord(next, run.report, run.categories));
    return section;
  }

  function captureAction(run: ReviewRunProjection): HTMLButtonElement {
    const control = actionButton('capture', 'secondary', () => {
      if (destroyed || working) return;
      void openProcedureCapture({
        host,
        api,
        reviewRunId: run.reviewRunId,
        opener: control,
        setStatus: options.setStatus,
        errorMessage: options.errorMessage,
      });
    }, CAPTURE_ACTION);
    return control;
  }

  /** One export entry for every workspace state, with whole-book and versioned formats at one level. */
  function renderHeaderExport(run: ReviewRunProjection | null, hasFindings: boolean): HTMLElement {
    const report = run?.report ?? null;
    const label = run !== null && report !== null ? reportExportLabel(run.label, report.version) : null;
    const menu = (report !== null
      ? exporter.menu({ kind: 'report', reportId: report.reportId }, label)
      : el('details')) as HTMLDetailsElement;
    menu.classList.add('review-more', 'review-header-export');
    if (report === null) menu.append(el('summary', undefined, '导出 ▾'), menuPanel(unavailableAction('export-version', REVIEW_EXPORT_NEEDS_REPORT, '导出报告')));
    const summary = menu.querySelector<HTMLElement>('summary')!;
    summary.dataset['reviewAction'] = 'export';
    summary.setAttribute('aria-label', label === null ? '导出审阅报告' : exportOpenAccessibleName({ kind: 'report', label }));
    if (report !== null) summary.dataset['reportVersion'] = String(report.version);
    const panel = menu.querySelector<HTMLElement>(report === null ? '.ui-menu-panel' : '.export-menu-body')!;
    panel.prepend(reviewReportExportButton({ api, bookId, enabled: () => hasFindings, setStatus: options.setStatus, errorMessage: options.errorMessage }));
    menu.open = exportMenuOpen;
    menu.addEventListener('toggle', () => { exportMenuOpen = menu.open; });
    menu.addEventListener('click', (event) => {
      const target = event.target as HTMLElement;
      if (!target.closest('[data-export-format-action], [data-review-action="export-docx-report"]')) return;
      exportRunId = run?.reviewRunId ?? null;
      exportMenuOpen = false;
      menu.open = false;
      // The DOCX entry disables itself while it saves and its menu closes: focus stays on the menu's summary.
      if (target.closest('[data-review-action="export-docx-report"]')) summary.focus();
    });
    return menu;
  }

  function renderReportRecord(next: ReviewWorkspaceProjection, report: ReviewReportProjection, categories: ReviewRunProjection['categories']): HTMLElement {
    const record = report.record;
    const body = el('div', 'review-report-record');
    const part = (name: string, title: string, ...children: HTMLElement[]): HTMLElement => {
      const node = el('section', 'review-report-part');
      node.dataset['reportPart'] = name;
      node.append(el('h6', undefined, title), ...children);
      return node;
    };
    // A list carried in part says so and reads on (Issue #1592); its part takes focus once the list is whole.
    const paged = (node: HTMLElement, path: string, title: string, note?: string): HTMLElement => {
      if (next.historical) path = path.replace(/^run\./, 'historical.');
      node.dataset['reviewPartPath'] = path;
      node.tabIndex = -1;
      const paging = partPaging(next, path, title, note);
      if (paging !== null) node.append(paging);
      return node;
    };
    const table = el('table', 'review-report-table');
    const head = el('tr');
    for (const column of REVIEW_REPORT_OVERVIEW_COLUMNS) {
      const cell = el('th', undefined, column);
      cell.scope = 'col';
      head.append(cell);
    }
    const thead = el('thead');
    thead.append(head);
    const tbody = el('tbody');
    for (const row of record.overview.rows) {
      const tr = el('tr');
      tr.dataset['reviewCategory'] = row.categoryId;
      const name = el('th', undefined, row.label);
      name.scope = 'row';
      const state = el('td', undefined, serviceWords(row.stateLabel));
      state.dataset['label'] = REVIEW_REPORT_OVERVIEW_COLUMNS[1];
      const counts = el('td', undefined, reviewCountsLine(row.counts));
      counts.dataset['label'] = REVIEW_REPORT_OVERVIEW_COLUMNS[2];
      tr.append(name, state, counts);
      tbody.append(tr);
    }
    table.append(thead, tbody);
    const must = el('ol', 'review-report-list');
    if (record.mustItems.items.length === 0) must.append(el('li', undefined, REVIEW_REPORT_NO_MUST_ITEMS));
    for (const item of record.mustItems.items) {
      const line = el('li', undefined, reviewReportMustItemLine({ ...item, locationLabel: item.locationLabel.replaceAll('内容块', '段落') }));
      line.dataset['findingId'] = item.findingId;
      must.append(line);
    }
    const summaries = el('div', 'review-report-summaries');
    for (const entry of record.categorySummaries.entries) {
      const block = el('div', 'review-report-summary');
      block.dataset['reviewCategory'] = entry.categoryId;
      block.append(
        el('p', 'review-report-summary-title', `${entry.label} · ${reviewReportStateWords(entry.stateLine)}`),
        el('p', undefined, `${reviewCountsLine(entry.counts)} · ${recordedReviewBasisWords(entry, categories)} · ${reviewReportExcludedLine(entry.excludedCount)}`),
      );
      summaries.append(block);
    }
    // Version /2's derived parts (Issue #1174): the totals, the chapter × category table and the 发现详单; a /1 record has none.
    const derived: HTMLElement[] = [];
    if (record.statistics !== undefined) {
      const stats = el('table', 'review-report-table review-report-statistics');
      const header = el('tr');
      for (const column of [REVIEW_REPORT_STATISTICS_CHAPTER, ...record.statistics.categories.map((category) => category.label), REVIEW_REPORT_TOTAL]) {
        const cell = el('th', undefined, column);
        cell.scope = 'col';
        header.append(cell);
      }
      const statsHead = el('thead');
      statsHead.append(header);
      const statsBody = el('tbody');
      for (const row of [...record.statistics.rows, { label: REVIEW_REPORT_TOTAL, counts: record.statistics.totals, total: record.statistics.total }]) {
        const tr = el('tr');
        const name = el('th', undefined, row.label.replaceAll('内容块', '段落'));
        name.scope = 'row';
        tr.append(name, ...row.counts.map((count) => el('td', undefined, String(count))), el('td', undefined, String(row.total)));
        statsBody.append(tr);
      }
      stats.append(statsHead, statsBody);
      derived.push(paged(part('statistics', record.statistics.title, stats), REPORT_PAGE_PATHS.statistics, record.statistics.title, REVIEW_STATISTICS_TOTALS_WHOLE));
    }
    if (record.findings !== undefined) {
      const list = el('ol', 'review-report-list review-report-findings');
      for (const [index, entry] of record.findings.entries.entries()) {
        const item = el('li');
        item.dataset['findingIds'] = entry.findingIds.join(' ');
        item.append(el('p', 'review-report-summary-title', reviewReportFindingHeading(index + 1, entry)), ...reviewReportFindingLines({ ...entry, chapterLabel: entry.chapterLabel.replaceAll('内容块', '段落'), locationLabel: entry.locationLabel.replaceAll('内容块', '段落') }).map((line) => el('p', undefined, line)));
        if (entry.sources.length > 0) item.append(findingEvidenceList(entry.sources, options.openSource === undefined ? undefined : (evidenceId) => options.openSource?.(evidenceId), bookId));
        list.append(item);
      }
      const omitted = reviewReportOmittedLine(record.findings.omitted);
      const findings = part('findings', record.findings.title, list);
      if (omitted !== null) findings.querySelector('h6')?.append(' · ', el('span', undefined, omitted));
      derived.push(paged(findings, REPORT_PAGE_PATHS.findings, record.findings.title));
    }
    const appendix = el('ul', 'review-report-list');
    appendix.append(el('li', undefined, reviewReportConfigurationLine(record.appendix.configuration.version)));
    for (const category of record.appendix.categories) appendix.append(el('li', undefined, reviewReportAppendixLine(category)));
    const overview = part('overview', record.overview.title, table);
    if (record.totals !== undefined) overview.querySelector('h6')?.append(' · ', el('span', 'review-report-totals', reviewReportTotalsLine(record.totals)));
    body.append(
      ...(record.run.usage === undefined ? [] : [el('p', 'review-report-usage', `本次共进行了 ${record.run.usage.requests} 次模型调用。`)]),
      ...(record.synthesis === undefined ? [] : [reviewSynthesisNode(record.synthesis, record.synthesis.modelLabel ?? record.run.modelLabel)]),
      overview,
      paged(part('must-items', record.mustItems.title, must), REPORT_PAGE_PATHS.mustItems, record.mustItems.title),
      ...derived,
      part('category-summaries', record.categorySummaries.title, summaries),
      part('appendix', record.appendix.title, appendix, options.technicalDetails(
        'review-facts',
        el('dt', undefined, '报告'), el('dd', 'technical-identity', technicalWords(`${report.reportId} · 第 ${report.version} 版 · ${report.digest}`)),
        el('dt', undefined, '生成时刻'), el('dd', 'technical-identity', report.generatedAt),
        el('dt', undefined, '审阅配置'), el('dd', 'technical-identity', `${record.appendix.configuration.schema} · ${record.appendix.configuration.version} · ${record.appendix.configuration.digest}`),
        ...record.appendix.categories.flatMap((category) => [
          el('dt', undefined, category.label),
          el('dd', 'technical-identity', [
            `计划 ${category.planEnvelopeDigest ?? '无'}`,
            `结果集修订版 ${category.resultSetRevisionId ?? '无'}`,
            category.adapterPin === null ? '无适配器' : `${category.adapterPin.route} · ${category.adapterPin.model} · ${category.adapterPin.fixtureIdentity ?? '—'} · ${category.adapterPin.fixtureSha256 ?? '—'}`,
          ].join(' · ')),
        ]),
      )),
    );
    return body;
  }

  // ---- actions ------------------------------------------------------------------------------------------

  /**
   * One action at a time. An action on one finding that answers what became of it (`run` resolves `true`) repaints that finding
   * alone, keeping the loaded pages, filters and focus; one that throws or leaves nothing settled re-reads, as 0.7.2 did. Every
   * control disabled only because an action was in flight — the ones disabled here and the ones drawn meanwhile — is enabled
   * again on the card as it is now.
   */
  async function act(busy: string, failure: string, run: () => Promise<boolean | void>, onError?: (error: unknown) => boolean, localFinding?: ReviewFindingProjection): Promise<void> {
    if (destroyed || working) return;
    working = true;
    const startCard = card;
    // Holding the pressed control takes the focus off it. The card it stood on gets it back, to hand it on as any decided card does.
    const articleOf = (): HTMLElement | null => localFinding === undefined ? null : card?.querySelector<HTMLElement>(`article[data-finding-id="${localFinding.findingId}"]`) ?? null;
    const heldFocus = articleOf()?.contains(document.activeElement) === true;
    holdForWork(...card?.querySelectorAll<HTMLButtonElement>('button[data-review-action], [data-review-filter] button, [data-fact-filter] button') ?? []);
    options.setStatus(busy, 'busy');
    let settled = false;
    try {
      settled = (await run()) === true;
    } catch (error) {
      if (!(onError?.(error) ?? false)) options.setStatus(options.errorMessage(error, failure), 'error');
    } finally {
      working = false;
      if (localFinding === undefined || !settled || readTicket !== null) refresh(true);
      else {
        // A full repaint while the action was in flight drew every control held; draw the card again from what is now known.
        if (card !== startCard && projection !== null) renderCard(projection);
        if (heldFocus && (document.activeElement === null || document.activeElement === document.body)) articleOf()?.focus({ preventScroll: true });
        if (projection?.run) paintFinding(projection.run, localFinding.findingId);
      }
      for (const control of host.querySelectorAll<HTMLButtonElement | HTMLSelectElement>('[data-work-held]')) {
        control.disabled = false;
        delete control.dataset['workHeld'];
      }
    }
  }

  /** Disables what may not start while an action is in flight, marked so that the action's end enables exactly these again. */
  function holdForWork(...controls: Array<HTMLButtonElement | HTMLSelectElement>): void {
    if (!working) return;
    for (const control of controls) {
      if (control.disabled) continue;
      control.disabled = true;
      control.dataset['workHeld'] = '';
    }
  }

  /**
   * Repaints one finding in place: its card, or in the 事实核查 lens the whole row that holds it (three states, level, decision,
   * its Evidence Workspace). Which of its folds were open is carried by what they are, not where they stand. A decided finding that
   * had focus hands it to the next pending one, brought into view.
   */
  function paintFinding(run: ReviewRunProjection, id: string): void {
    const finding = run.findings.find((entry) => entry.findingId === id);
    const category = run.categories.find((entry) => entry.categoryId === finding?.categoryId);
    const old = card?.querySelector<HTMLElement>(`article[data-finding-id="${id}"]`);
    if (!finding || !category || !old) return;
    const row = old.closest<HTMLElement>('li.fact-lens-row');
    const before = row ?? old;
    const hadFocus = before.contains(document.activeElement);
    // The card's own ⋯ menu closes once one of its entries was chosen; other open folds (technical facts) stay open.
    const opened = new Set(Array.from(before.querySelectorAll<HTMLDetailsElement>('details')).filter((node) => node.open && !node.classList.contains('review-card-more'))
      .map((node) => node.className));
    let updated: HTMLElement;
    if (row !== null) {
      const result = fact.results.find((entry) => entry.resultId === row.dataset['factResultId']);
      if (result === undefined) {
        if (projection !== null) renderCard(projection);
        return;
      }
      updated = renderFactRow(run, result);
    } else {
      updated = renderFinding(run, category, finding);
    }
    for (const node of updated.querySelectorAll<HTMLDetailsElement>('details')) if (opened.has(node.className)) node.open = true;
    // A card the editor is not on (its reason prompt arriving, say) may change height; the card they are on stays where it is —
    // while it is on screen. Scrolled away from it, the editor is reading something else, which nothing here moves.
    const kept = hadFocus ? null : document.activeElement instanceof HTMLElement ? document.activeElement.closest<HTMLElement>('article.review-finding') : null;
    const putBack = screenPlace(kept);
    before.replaceWith(updated);
    putBack();
    if (hadFocus && finding.status !== 'pending') {
      const pending = visiblePending(run);
      const next = pending.find((entry) => entry.finding.ordinal > finding.ordinal) ?? pending[0];
      const target = next?.article ?? updated.querySelector<HTMLElement>('article.review-finding') ?? updated;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'nearest' });
    }
    applyPendingFocus();
  }

  function settleFinding(finding: ReviewFindingProjection, patch: Partial<ReviewFindingProjection>): void {
    const run = projection?.run;
    if (!run) return;
    const current = run.findings.find((entry) => entry.findingId === finding.findingId);
    if (!current) return;
    const before = current.status;
    delete current.written;
    Object.assign(current, patch);
    if (before !== current.status) {
      run.findingCounts[before] -= 1;
      run.findingCounts[current.status] += 1;
      const scope = card?.querySelector('.review-scope-line');
      if (scope && projection) scope.textContent = reviewScopeLine(projection);
      for (const control of card?.querySelectorAll<HTMLButtonElement>('[data-review-filter="status"] [data-filter-value]') ?? []) {
        const value = control.dataset['filterValue'] as 'pending' | 'handled' | 'ignored' | '';
        control.textContent = value === '' ? `${REVIEW_FILTER_ALL} ${run.findingCounts.pending + run.findingCounts.handled + run.findingCounts.ignored}`
          : `${REVIEW_FINDING_STATUS_LABELS[value]} ${run.findingCounts[value]}`;
      }
    }
  }

  async function rejectFinding(run: ReviewRunProjection, finding: ReviewFindingProjection): Promise<void> {
    if (finding.markId === null) return;
    const markId = finding.markId;
    const decide = (disposition: 'rejected' | 'withdrawn') => api.recordChangeSuggestionDecision({ ...binding(run, finding), markId,
      clientDecisionId: crypto.randomUUID(), disposition, editedText: null, reason: null });
    await act(REVIEW_STATUS_LINES.rejecting, REVIEW_STATUS_LINES.rejectFailed, async () => {
      const answer = await decide('rejected');
      if (answer.card === null) return false;
      settleFinding(finding, { status: 'handled', statusLabel: REVIEW_FINDING_STATUS_LABELS.handled, statusDetail: REVIEW_SETTLED_DETAILS.rejected, markStatus: answer.card.status });
      offerReasonAsk(finding.findingId, answer.card.suggestion?.decision?.decisionId);
      // An answer after the editor left 审阅 says nothing here: the decision stands on the manuscript card.
      if (destroyed) return true;
      options.setStatus(REVIEW_STATUS_LINES.rejected, 'success');
      // R is one key: its 撤销 withdraws the decision, as the mark card's 撤回 does, and the finding is pending again.
      undoToast(REVIEW_STATUS_LINES.rejected, () => void act(REVIEW_STATUS_LINES.withdrawingReject, REVIEW_STATUS_LINES.withdrawFailed, async () => {
        const withdrawn = await decide('withdrawn');
        if (withdrawn.card === null) return false;
        settleFinding(finding, { status: 'pending', statusLabel: REVIEW_FINDING_STATUS_LABELS.pending, statusDetail: REVIEW_SETTLED_DETAILS.pending, markStatus: withdrawn.card.status });
        options.setStatus(REVIEW_STATUS_LINES.rejectWithdrawn, 'success');
        return true;
      }, capabilityRefusal(finding), finding));
      return true;
    }, capabilityRefusal(finding), finding);
  }

  /** The toast that offers 撤销 for a decision just made; none once the editor has left 审阅, where its 撤销 could not act. */
  let toastShown = false;
  const undoToast = (message: string, undo: () => void): void => {
    if (destroyed) return;
    toastShown = true;
    showToast(message, { action: { label: REVIEW_UNDO, run: undo } });
  };

  const isCapabilityRefusal = (error: unknown): boolean => options.errorCode(error) === CAPABILITY_CODE;

  /** A manuscript action refused for the window's manuscript capability says so on the finding, with the way to it. */
  const capabilityRefusal = (finding: ReviewFindingProjection) => (error: unknown): boolean => {
    if (!isCapabilityRefusal(error)) return false;
    ui.capabilityFindingId = finding.findingId;
    options.setStatus(REVIEW_CAPABILITY_REASON, 'error');
    return true;
  };

  const binding = (run: ReviewRunProjection, finding: { blockId: string }): { manuscriptId: string; branchId: string; windowStartBlockId: string } => ({
    manuscriptId: run.manuscript.manuscriptId,
    branchId: run.manuscript.branchId,
    windowStartBlockId: finding.blockId,
  });

  async function goToText(run: ReviewRunProjection, finding: ReviewFindingProjection): Promise<void> {
    if (destroyed || working) return;
    // Where the card stands at the press itself, before anything this jump shows can move the page.
    rememberLeave(finding.findingId);
    focusFindingId = finding.findingId;
    options.setStatus(REVIEW_STATUS_LINES.openingText, 'busy');
    try {
      await options.goToText({
        ordinal: finding.ordinal,
        manuscriptId: run.manuscript.manuscriptId,
        branchId: run.manuscript.branchId,
        blockId: finding.blockId,
        markId: finding.markId !== null && finding.markStatus !== null && LIVE_MARK_STATUSES.has(finding.markStatus) ? finding.markId : null,
      });
    } catch (error) {
      if (focusFindingId === finding.findingId) focusFindingId = null;
      leaveScroll = undefined;
      leaveAnchor = null;
      options.setStatus(options.errorMessage(error, REVIEW_STATUS_LINES.openTextFailed), 'error');
    }
  }

  /** `editedText` is the editor's own confirmed wording in place of the proposal's; `null` applies the proposal as it stands. */
  async function acceptApply(run: ReviewRunProjection, finding: ReviewFindingProjection, editedText: string | null = null): Promise<void> {
    const markId = finding.markId;
    if (markId === null) return;
    ui.capabilityFindingId = null;
    await act(REVIEW_STATUS_LINES.applying, REVIEW_STATUS_LINES.applyUnknown, async () => {
      const applied = await applyOnce(
        run.manuscript,
        (clientEffectId) => api.applyChangeSuggestion({
          ...binding(run, finding), markId, clientEffectId, interaction: editedText === null ? 'accept-and-apply' : 'accept-edited-and-apply', editedText, reason: null,
        }),
        (input) => api.getManuscriptApplyOutcome(input),
        undefined,
        async (clientEffectId, recovery) => { options.setStatus(recovery === 'confirming' ? '正在确认应用结果' : '结果待确认', 'busy'); await api.inspectApplyReceipt({ manuscriptId: run.manuscript.manuscriptId, branchId: run.manuscript.branchId, clientEffectId, recovery }); },
      );
      const settled = applied.acknowledged || applied.outcome?.state === 'committed';
      if (settled) ui.trial = null;
      const model = applied.acknowledged ? applied.result.card?.suggestion?.decision?.fromTrial : undefined;
      if (settled) settleFinding(finding, { status: 'handled', statusLabel: REVIEW_FINDING_STATUS_LABELS.handled, statusDetail: REVIEW_SETTLED_DETAILS.applied, markStatus: 'applied',
        ...(editedText === null ? {} : { written: { text: editedText, ...(model === undefined ? { from: 'editor' as const } : { from: 'trial' as const, model }) } }) });
      // Without the answer's own card the record alone says where the words came from.
      if (settled && !applied.acknowledged && editedText !== null) refresh(true);
      if (applied.acknowledged) {
        options.setStatus(REVIEW_STATUS_LINES.applied, 'success');
        undoToast(REVIEW_STATUS_LINES.applied, () => void act(REVIEW_STATUS_LINES.undoingApply, REVIEW_STATUS_LINES.undoApplyFailed, async () => {
          const result = await applyOnce(run.manuscript, (clientEffectId) => api.reverseAppliedChangeSuggestion({ ...binding(run, finding), markId, clientEffectId }),
            (input) => api.getManuscriptApplyOutcome(input));
          if (!result.acknowledged && result.outcome?.state !== 'committed') throw result.failure;
          settleFinding(finding, { status: 'pending', statusLabel: REVIEW_FINDING_STATUS_LABELS.pending, statusDetail: REVIEW_SETTLED_DETAILS.pending, markStatus: 'open' });
          options.setStatus(REVIEW_STATUS_LINES.applyUndone, 'success');
          return true;
        }, undefined, finding));
        offerReasonAsk(finding.findingId, applied.result.card?.suggestion?.decision?.decisionId);
      } else if (isCapabilityRefusal(applied.failure)) {
        throw applied.failure;
      } else if (applied.outcome?.state === 'committed') {
        options.setStatus(REVIEW_STATUS_LINES.appliedRecovered, 'success');
      } else if (applied.outcome?.state === 'not-committed' && options.errorCode(applied.failure) === AGREEMENT_SETTLED) {
        // Settled since this card was read: the card read again carries the question, and the editor lands on it.
        options.setStatus(AGREED_PLACES_WORDS.notWritten, 'error');
        pendingFocus = { findingId: finding.findingId, field: 'agreement' };
      } else if (applied.outcome?.state === 'not-committed') {
        options.setStatus(options.errorMessage(applied.failure, REVIEW_STATUS_LINES.notApplied), 'error');
      } else {
        options.setStatus(REVIEW_STATUS_LINES.applyUnknown, 'error');
      }
      return settled;
    }, capabilityRefusal(finding), finding);
  }

  /** `保持原定` (Issue #1935): the finding is closed with no reason given, so nothing asks about it again and nothing is learnt from it. */
  async function keepSettled(run: ReviewRunProjection, finding: ReviewFindingProjection): Promise<void> {
    if (working) throw new Error(REVIEW_STATUS_LINES.keepBusy);
    let kept = false;
    await act(REVIEW_STATUS_LINES.keeping, RULE_NOTE_WORDS.keepFailed, async () => {
      if (finding.output === 'change-suggestion' && finding.markId !== null) {
        const answer = await api.recordChangeSuggestionDecision({ ...binding(run, finding), markId: finding.markId, clientDecisionId: crypto.randomUUID(), disposition: 'rejected', editedText: null, reason: null });
        if (answer.card === null) return false;
        settleFinding(finding, { status: 'handled', statusLabel: REVIEW_FINDING_STATUS_LABELS.handled, statusDetail: REVIEW_SETTLED_DETAILS.rejected, markStatus: answer.card.status });
      } else {
        const updated = await api.recordReviewFindingDisposition({ reviewRunId: run.reviewRunId, findingId: finding.findingId, disposition: 'ignored', reason: REVIEW_IGNORE_DEFAULT_REASON });
        const settled = updated.run?.findings.find((entry) => entry.findingId === finding.findingId);
        if (settled === undefined) return false;
        settleFinding(finding, settled);
      }
      kept = true;
      options.setStatus(RULE_NOTE_WORDS.kept, 'success');
      return true;
    }, capabilityRefusal(finding), finding);
    if (!kept) throw new Error(RULE_NOTE_WORDS.keepFailed);
  }

  async function markHandled(run: ReviewRunProjection, finding: ReviewFindingProjection): Promise<void> {
    const markId = finding.markId;
    if (markId === null) return;
    ui.capabilityFindingId = null;
    await act(REVIEW_STATUS_LINES.markingHandled, REVIEW_STATUS_LINES.markFailed, async () => {
      const answer = await api.updateEditorialMark({
        ...binding(run, finding), markId, action: 'set-status', body: null, highlightColor: null, status: 'resolved',
        targetKind: null, proposedText: null, rationale: null,
      });
      if (answer.card) settleFinding(finding, { status: 'handled', statusLabel: REVIEW_FINDING_STATUS_LABELS.handled, statusDetail: REVIEW_SETTLED_DETAILS.resolved, markStatus: answer.card.status });
      options.setStatus(REVIEW_STATUS_LINES.markedHandled, 'success');
      return answer.card !== null;
    }, capabilityRefusal(finding), finding);
  }

  async function openConvert(run: ReviewRunProjection, finding: ReviewFindingProjection, words?: { readonly text: string; readonly note?: string }): Promise<void> {
    const markId = finding.markId;
    if (markId === null) return;
    ui.capabilityFindingId = null;
    // The form starts from the mark's own words, exactly as the Mark Card's does: the text it stands on
    // and the 批注 it says.
    await act(REVIEW_STATUS_LINES.openingConvert, REVIEW_STATUS_LINES.convertFailed, async () => {
      const markCard = await api.getEditorialMarkCard({ manuscriptId: run.manuscript.manuscriptId, branchId: run.manuscript.branchId, markId });
      ui.ignore = null;
      ui.convert = { findingId: finding.findingId, markId, blockId: finding.blockId, proposedText: words?.text ?? markCard.pinnedText, rationale: words?.note ?? markCard.body, problem: null };
      options.setStatus(REVIEW_STATUS_LINES.convertOpened);
      pendingFocus = { findingId: finding.findingId, field: 'convert-to' };
      return true;
    }, capabilityRefusal(finding), finding);
  }

  async function confirmConvert(run: ReviewRunProjection, finding: ReviewFindingProjection, form: ConvertForm): Promise<void> {
    await act(REVIEW_STATUS_LINES.converting, REVIEW_STATUS_LINES.convertFailed, async () => {
      const answer = await api.updateEditorialMark({
        ...binding(run, finding), markId: form.markId, action: 'convert', body: null, highlightColor: null, status: null,
        targetKind: 'change-suggestion', proposedText: form.proposedText, rationale: form.rationale.trim().length > 0 ? form.rationale : null,
      });
      if (answer.card) settleFinding(finding, { status: 'handled', statusLabel: REVIEW_FINDING_STATUS_LABELS.handled, statusDetail: REVIEW_SETTLED_DETAILS.converted, markStatus: answer.card.status });
      ui.convert = null;
      options.setStatus(REVIEW_STATUS_LINES.converted, 'success');
      return answer.card !== null;
    }, (error) => {
      if (capabilityRefusal(finding)(error)) return true;
      announceReasonOnce(form, options.errorMessage(error, REVIEW_STATUS_LINES.convertFailed), options.setStatus);
      pendingFocus = { findingId: finding.findingId, field: 'convert-to' };
      return true;
    }, finding);
  }

  function openIgnore(finding: ReviewFindingProjection): void {
    if (working) return;
    ui.convert = null;
    ui.ignore = ui.ignore?.findingId === finding.findingId ? ui.ignore : { findingId: finding.findingId, reason: '', problem: null };
    pendingFocus = { findingId: finding.findingId, field: 'ignore-reason' };
    if (projection?.run) paintFinding(projection.run, finding.findingId);
    applyPendingFocus();
  }

  async function ignoreNow(run: ReviewRunProjection, finding: ReviewFindingProjection): Promise<void> {
    await act(REVIEW_STATUS_LINES.ignoring, REVIEW_STATUS_LINES.ignoreFailed, async () => {
      const updated = await api.recordReviewFindingDisposition({ reviewRunId: run.reviewRunId, findingId: finding.findingId, disposition: 'ignored', reason: REVIEW_IGNORE_DEFAULT_REASON });
      const settled = updated.run?.findings.find((entry) => entry.findingId === finding.findingId);
      if (settled) settleFinding(finding, settled);
      offerReasonAsk(finding.findingId, settled?.learningDecisionId);
      ui.ignore = null;
      options.setStatus(REVIEW_STATUS_LINES.ignored, 'success');
      return settled !== undefined;
    }, undefined, finding);
  }

  async function confirmIgnore(run: ReviewRunProjection, finding: ReviewFindingProjection, form: IgnoreForm, field: HTMLTextAreaElement, problemLine: HTMLElement): Promise<void> {
    form.reason = field.value.trim().length === 0 ? REVIEW_IGNORE_DEFAULT_REASON : field.value;
    const problem = reviewIgnoreReasonProblem(form.reason);
    if (problem !== null) {
      form.problem = problem;
      problemLine.textContent = problem;
      problemLine.hidden = false;
      field.setAttribute('aria-invalid', 'true');
      field.focus();
      return;
    }
    await act(REVIEW_STATUS_LINES.ignoring, REVIEW_STATUS_LINES.ignoreFailed, async () => {
      const updated = await api.recordReviewFindingDisposition({ reviewRunId: run.reviewRunId, findingId: finding.findingId, disposition: 'ignored', reason: form.reason.trim() });
      const settled = updated.run?.findings.find((entry) => entry.findingId === finding.findingId);
      if (settled) settleFinding(finding, settled);
      offerReasonAsk(finding.findingId, settled?.learningDecisionId);
      ui.ignore = null;
      options.setStatus(REVIEW_STATUS_LINES.ignored, 'success');
      return settled !== undefined;
    }, (error) => {
      announceReasonOnce(form, options.errorMessage(error, REVIEW_STATUS_LINES.ignoreFailed), options.setStatus);
      pendingFocus = { findingId: finding.findingId, field: 'ignore-reason' };
      return true;
    }, finding);
  }

  function closeInline(kind: 'ignore' | 'convert', findingId: string): void {
    if (kind === 'ignore') ui.ignore = null;
    else ui.convert = null;
    if (projection?.run) paintFinding(projection.run, findingId);
    const control = card?.querySelector<HTMLElement>(`article[data-finding-id="${findingId}"] [data-review-action="${kind === 'ignore' ? 'ignore' : 'convert-to-suggestion'}"]`);
    const closed = control?.closest<HTMLDetailsElement>('details.review-card-more:not([open])');
    // A collapsed fact card opened the form by its R key and shows no such control: focus goes back to the card.
    (closed?.querySelector<HTMLElement>('summary') ?? control ?? card?.querySelector<HTMLElement>(`article[data-finding-id="${findingId}"]`))?.focus();
  }

  /**
   * 接受并应用全部 prepares the strip: every pending 修改建议 of the category, read through the service's own
   * filter so nothing on another page is missed, and of those the ones that still stand where they were
   * found. The strip lists exactly what 确认应用 will send.
   */
  async function prepareBatch(run: ReviewRunProjection, category: ReviewRunCategoryProjection): Promise<void> {
    const mechanical = category.categoryId === 'local-text-check';
    await act(REVIEW_STATUS_LINES.batchPreparing, REVIEW_STATUS_LINES.batchPrepareFailed, async () => {
      const pending: ReviewFindingProjection[] = [];
      let strengths: BatchStrip['strengths'] = [];
      let after: number | null = null;
      for (let page = 0; page < MAX_FOLLOW_PAGES; page += 1) {
        const answer: ReviewWorkspaceProjection = await api.inspectReviewWorkspace({
          reviewRunId: run.reviewRunId, findingsAfterOrdinal: after, categoryId: category.categoryId, severity: null, status: 'pending', chapterBlockId: null,
        });
        const opened: ReviewRunProjection | null = answer.run;
        if (opened === null || opened.reviewRunId !== run.reviewRunId) break;
        pending.push(...opened.findings);
        if (mechanical) strengths = opened.localCheck?.strengths ?? [];
        if (!opened.findingsTruncated || opened.findings.length === 0) break;
        after = opened.findings.at(-1)!.ordinal;
      }
      const suggestions = pending.filter((finding) => finding.status === 'pending' && finding.output === 'change-suggestion'), free = suggestions.filter((finding) => originalApplyBlock(finding) === null);
      const standing = standingBatchSuggestions(free, mechanical), locked = suggestions.length - free.length, excluded = free.length - standing.length;
      const listed = standing.slice(0, MAX_BATCH_APPLY_SUGGESTIONS);
      ui.batch = {
        categoryId: category.categoryId,
        items: listed.map((finding) => ({ findingId: finding.findingId, markId: finding.markId!, blockId: finding.blockId, quote: finding.quote, replacement: finding.replacement! })),
        excluded, locked, nothing: feedbackBatchNothingLocked(locked, excluded > 0 ? reviewBatchExcludedLine(excluded) : '') ?? REVIEW_BATCH_NOTHING,
        capped: standing.length > listed.length,
        strengths,
        problem: null,
        refused: false,
        capability: false,
        unknown: false,
      };
      options.setStatus(listed.length === 0 ? ui.batch.nothing : reviewBatchReadyLine(listed.length), 'success');
      pendingFocus = { findingId: null, field: 'batch' };
    });
    // 接受并应用全部 applies in the same step (Issue #1410 item 5): what was left out is counted in the result, and
    // 撤销本批应用 takes the batch back. 批量采纳机械修正 stops at its strip first (ADR 0106 §7): the editor reads how many
    // suggestions it holds per strength, and 确认应用 there writes them.
    const strip = ui.batch;
    if (!mechanical && strip !== null && strip.categoryId === category.categoryId && strip.items.length > 0 && !strip.refused) await confirmBatch(run, strip);
  }

  /**
   * 撤销本批应用 is the batch's editor step (Issue #1654): Ctrl+Z on exactly that step, so it works after leaving the page and
   * after a restart. The service refuses it in plain words when a newer change stands after it.
   */
  async function undoBatch(run: ReviewRunProjection): Promise<void> {
    const last = ui.applied;
    if (!last) return;
    await act(REVIEW_STATUS_LINES.applying, REVIEW_BATCH_UNDO_FAILED, async () => {
      const scope = { manuscriptId: run.manuscript.manuscriptId, branchId: run.manuscript.branchId };
      const history = await api.inspectEditorHistory(scope);
      const step = history.undo !== null && history.undo.batch?.reviewRunIds.includes(run.reviewRunId) === true && history.undo.batch.categoryId === last.categoryId ? history.undo : null;
      const window = await api.getManuscriptWindowAt({ ...scope, target: { kind: 'start' } });
      const undone = await api.undoManuscript({ ...scope, expectedWorkingDigest: window.workingDigest, ...(step === null ? { expectedStepId: BATCH_STEP_GONE } : { expectedStepId: step.stepId }) });
      ui.applied = null;
      options.setStatus(undone.blocked ? undone.completionLabel : reviewBatchUndoneLine(last.count), undone.blocked ? 'error' : 'success');
    });
  }

  /**
   * The batch step Ctrl+Z would take next, when it is this Run's (Issue #1654): its strip with 撤销本批应用 stands again on entering
   * the page and after a restart. A strip the page holds is never taken away here; 撤销本批应用 names its step, and the service
   * refuses it in plain words once a newer change stands. It is read once per Run and manuscript state the page shows, not on
   * every refresh of the projection.
   */
  function followBatchStep(run: ReviewRunProjection): void {
    if (ui.batch !== null || ui.applied != null || batchDismissed) return;
    const state = `${run.reviewRunId} ${run.manuscript.workingDigest}`;
    if (state === batchStepReadFor) return;
    batchStepReadFor = state;
    void api.inspectEditorHistory({ manuscriptId: run.manuscript.manuscriptId, branchId: run.manuscript.branchId }).then((history) => {
      if (destroyed || ui.batch !== null || ui.applied != null || projection?.run?.reviewRunId !== run.reviewRunId) return;
      const step = history.undo;
      if (step === null || step.kind !== 'accept-batch' || step.batch?.reviewRunIds.includes(run.reviewRunId) !== true) return;
      ui.applied = { categoryId: step.batch.categoryId, count: step.changeCount, skipped: 0 };
      if (projection !== null) renderCard(projection);
    }).catch(() => {});
  }

  async function confirmBatch(run: ReviewRunProjection, strip: BatchStrip): Promise<void> {
    const first = strip.items[0];
    if (first === undefined) return;
    await act(REVIEW_STATUS_LINES.applying, REVIEW_STATUS_LINES.applyUnknown, async () => {
      const applied = await applyOnce(
        run.manuscript,
        (clientEffectId) => api.applyChangeSuggestionBatch({ ...binding(run, first), markIds: strip.items.map((item) => item.markId), clientEffectId }),
        (input) => api.getManuscriptApplyOutcome(input),
        undefined,
        async (clientEffectId, recovery) => { options.setStatus(recovery === 'confirming' ? '正在确认应用结果' : '结果待确认', 'busy'); await api.inspectApplyReceipt({ manuscriptId: run.manuscript.manuscriptId, branchId: run.manuscript.branchId, clientEffectId, recovery }); },
      );
      if (applied.acknowledged || applied.outcome?.state === 'committed') {
        ui.batch = null;
        ui.applied = { categoryId: strip.categoryId, count: strip.items.length, skipped: strip.excluded, locked: strip.locked };
        options.setStatus(`${reviewBatchAppliedLine(strip.items.length, !applied.acknowledged)}${strip.excluded > 0 ? reviewBatchExcludedLine(strip.excluded) : ''}${feedbackBatchLockedLine(strip.locked)}`, 'success');
        // The Apply is finished. Read its decisions in bounded pages; optional asks never hold the batch or its next action.
        void (async () => {
          const remaining = new Set(strip.items.map((item) => item.markId));
          let after: number | null = null;
          while (remaining.size > 0 && !destroyed) {
            const page = await api.inspectReviewWorkspace({ reviewRunId: run.reviewRunId, findingsAfterOrdinal: after });
            const settled = page.run;
            if (settled === null) return;
            for (const finding of settled.findings) {
              if (finding.markId !== null && remaining.delete(finding.markId)) offerReasonAsk(finding.findingId, finding.learningDecisionId);
            }
            if (!settled.findingsTruncated || settled.findings.length === 0) return;
            after = settled.findings.at(-1)!.ordinal;
          }
        })().catch(() => {});
        return;
      }
      // Refused — a suggestion drifted, or was decided meanwhile — or its outcome is unknown: the same
      // 确认应用 is never offered again; 重新准备应用 reads what stands now (V2-UX-EAPP-008).
      strip.refused = true;
      strip.unknown = applied.outcome === null;
      if (!applied.acknowledged && isCapabilityRefusal(applied.failure)) {
        strip.capability = true;
        strip.problem = REVIEW_CAPABILITY_REASON;
      } else {
        strip.problem = applied.outcome === null
          ? REVIEW_STATUS_LINES.applyUnknown
          : !applied.acknowledged && options.errorCode(applied.failure) === AGREEMENT_SETTLED ? REVIEW_BATCH_SETTLED
            : `${options.errorMessage(applied.failure, REVIEW_STATUS_LINES.notApplied)}${REVIEW_BATCH_REFUSED}`;
      }
      options.setStatus(strip.problem, 'error');
      pendingFocus = { findingId: null, field: 'batch' };
    });
  }

  /** 取消 and Escape: the strip goes, and with it the notice that asked for the confirmation while it still stands. */
  function closeBatch(categoryId: string): void {
    const strip = ui.batch;
    ui.batch = null;
    if (strip !== null) hideToast(serviceWords(strip.items.length === 0 ? strip.nothing : reviewBatchReadyLine(strip.items.length)));
    if (projection !== null) renderCard(projection);
    card?.querySelector<HTMLElement>(`section.review-group[data-review-category="${categoryId}"] [data-review-action="batch-prepare"]`)?.focus();
  }

  async function continueRun(run: ReviewRunProjection): Promise<void> {
    await act(REVIEW_STATUS_LINES.continuing, REVIEW_STATUS_LINES.continueFailed, async () => {
      await api.continueReviewRun({ reviewRunId: run.reviewRunId });
      options.setStatus(REVIEW_STATUS_LINES.continued, 'success');
    });
  }

  /** 取消任务 of a Run a Series Retrieval Exclusion stopped, once confirmed (Issue #64, S29b). */
  async function cancelRun(run: ReviewRunProjection): Promise<void> {
    await act(REVIEW_STATUS_LINES.cancelling, REVIEW_STATUS_LINES.cancelFailed, async () => {
      await api.cancelReviewRun({ reviewRunId: run.reviewRunId });
      scopeCancel = null;
      options.setStatus(REVIEW_STATUS_LINES.cancelled, 'success');
    });
  }

  /** 生成统合总结 (Issue #1506): a repeated click after a failure repeats the same command, which sends nothing twice. */
  async function generateSynthesis(reviewRunId: string, config: RuntimeExecutionConfig): Promise<void> {
    const input = JSON.stringify(config);
    if (synthesisCommand?.runId !== reviewRunId || synthesisCommand.input !== input) synthesisCommand = { runId: reviewRunId, input, id: crypto.randomUUID() };
    const clientCommandId = synthesisCommand.id;
    await act(REVIEW_STATUS_LINES.synthesizing, REVIEW_STATUS_LINES.synthesisFailed, async () => {
      const answer = await api.generateReviewSynthesis({ reviewRunId, clientCommandId, ...(Object.keys(config).length === 0 ? {} : { executionConfig: config }) });
      synthesisCommand = null; synthesisGenerate = null;
      options.setStatus(answer.launchNotice ?? (answer.run?.state === 'waiting' ? REVIEW_STATUS_LINES.synthesisWaiting : REVIEW_STATUS_LINES.synthesisStarted), 'success');
    });
  }

  async function generateReport(run: ReviewRunProjection): Promise<void> {
    await act(REVIEW_STATUS_LINES.reporting, REVIEW_STATUS_LINES.reportFailed, async () => {
      const answer = await api.generateReviewReport({ reviewRunId: run.reviewRunId });
      options.setStatus(reviewReportGeneratedLine(answer.run?.report?.version ?? run.reportVersions.length + 1), 'success');
    });
  }

  // ---- 新建审阅 ------------------------------------------------------------------------------------

  async function openSheet(
    prefill: { categories: string[]; scope: ReviewScopeKind | null; from: string | null; to: string | null; selection?: SheetSelection | null } | null,
    opener: HTMLElement,
    procedureId: string | null = null,
    immediate = false,
  ): Promise<void> {
    if (destroyed || projection === null || sheet.open || working || sheetOpening) return;
    sheetOpening = true;
    // Native close clears `open` before its queued close event cleans up the old form.
    // Preserve a quick reopen instead of letting that event clear the new form.
    if (sheetState !== null) await new Promise<void>((resolve) => sheet.addEventListener('close', () => resolve(), { once: true }));
    if (destroyed || projection === null) { sheetOpening = false; return; }
    const defaults = await readActionDefaults();
    // The 核查力度 last used on this computer, read with the rest so the control never changes after the sheet shows.
    const level = await readEvidenceAssuranceLevel();
    // 按已保存的工序 (Issue #65, S30): the house's enabled Captured Procedures, each as it applies to this Book (Issue #66,
    // S31b), read as the sheet opens. A sheet that cannot read them still opens, offering none.
    let procedures: ReadonlyArray<CapturedProcedureApplicabilityEntryProjection> = [];
    try {
      procedures = (await api.inspectCapturedProcedureApplicability()).procedures;
    } catch {
      procedures = [];
    }
    let seriesChoices: SheetState['seriesChoices'] = [];
    try { seriesChoices = (await api.inspectBookSeries?.({ bookId: options.bookId, membershipsAfter: null }))?.memberships ?? []; } catch { /* no selection is offered without a reading */ }
    sheetOpening = false;
    if (destroyed || projection === null || sheet.open) return;
    sheetState = {
      evidenceAssuranceLevel: level,
      dismissed: false,
      houseWordListWanted: false,
      houseWordListRequest: 0,
      houseWordListLoading: false,
      localOptions: { punctuation: 'chinese-prose', numerals: 'off', publication: 'unknown', numeralRules: [], numeralsConfirmed: false, excludedRanges: [], doubledEllipsisBlockIds: [],
        tables: { characters: true, variantWords: true, ...(projection.standardTables ? { tableIds: projection.standardTables.map(t => t.tableId) } : {}), bookTerms: projection.localBookTerms ?? [], houseWordList: null } },
      seriesId: null,
      seriesChoices,
      recommendation: new ProcedureRecommendationSelection(),
      categories: new Set(prefill?.categories ?? defaults.reviewCategories.filter((id) => projection!.categories.some((entry) => entry.categoryId === id && entry.available))),
      materialIds: new Set(),
      selection: prefill?.selection ?? null,
      scope: prefill?.scope ?? openingScope(defaults.reviewScope, projection.scopeOptions),
      from: prefill?.from ?? defaults.reviewFrom ?? projection.scopeOptions.chapters.chapters[0]?.blockId ?? null,
      to: prefill?.to ?? defaults.reviewTo ?? projection.scopeOptions.chapters.chapters.at(-1)?.blockId ?? null,
      problem: null,
      openerKey: focusKeyOf(opener),
      launched: false,
      procedures,
      procedure: null,
      requests: new ProcedureChoiceRequests(),
      definition: null,
    };
    renderSheet(projection, sheetState);
    sheet.show();
    if (immediate) {
      const state = sheetState;
      await state.choiceReady;
      if (!state.dismissed && sheetState === state) await startOrEstimateRun(state, 'start');
      return;
    }
    if (procedureId !== null && PROCEDURE_DEFINITION_KEY.test(procedureId)) {
      await chooseDefinition(sheetState, procedureId);
      return;
    }
    if (procedureId !== null) {
      await chooseProcedure(sheetState, procedureId);
      return;
    }
    // The brief may be skipped, so the first check is where the editor starts.
    Array.from(sheet.querySelectorAll<HTMLElement>('input:not(:disabled), button:not(:disabled)')).find((control) => control.closest('.book-brief') === null)?.focus();
  }

  /**
   * Fill the sheet from one Captured Procedure (ADR 0087 §4): the newest enabled version that validates — or, with `versionId`,
   * the exact eligible version the editor chose instead (Issue #66, S31; REUSE-054) — its steps this Book can take ticked and
   * every other category closed, the scope its slot. `''` returns the sheet to categories chosen by hand.
   */
  async function chooseProcedure(state: SheetState, procedureId: string, versionId: string | null = null): Promise<void> {
    if (projection === null || sheetState !== state) return;
    const ticket = state.requests.ask();
    let outcome: ProcedureChoiceOutcome;
    if (procedureId === '') {
      outcome = { kind: 'cleared' };
    } else {
      options.setStatus('正在读取所选的可复用工序…', 'busy');
      // Loading: 先看计划 and both selects wait, so nothing is prepared from the choice on screen before its answer.
      sheetUpdate();
      try {
        const run = await api.inspectCapturedProcedureRun({ procedureId, versionId });
        // A later choice superseded this one: its answer, not this, fills the sheet.
        if (sheetState !== state || destroyed || !state.requests.current(ticket)) return;
        outcome = { kind: 'answered', run };
      } catch (error) {
        if (sheetState !== state || destroyed || !state.requests.current(ticket)) return;
        // The choice the sheet held stays, its version and categories with it, and the reason is shown (Issue #684).
        outcome = { kind: 'failed', reason: options.errorMessage(error, '无法读取所选的可复用工序。') };
      }
    }
    // The choice settles into the sheet in one composed step (Issue #705 item 3): a reason is announced once, on the sheet's alert
    // line, and the status bar never repeats it (Issue #691).
    const settled = settleProcedureChoice(state, ticket, outcome, versionId !== null);
    if (state.procedure !== null && state.procedure.resolved?.runSourceScope !== 'series') state.seriesId = null;
    // An informational line that settles no error, arriving after a read (#1519): a plain notice, so a newer error stays.
    if (settled.status !== null) reportResult(options.setStatus, settled.status);
    renderSheet(projection, state);
    // Back on the selector the editor used, while the sheet still shows it.
    sheet.querySelector<HTMLElement>(`[data-review-field="${settled.focus}"]`)?.focus();
  }

  /** Fill the sheet from a composite version (Issue #1173): every member ticked, 确定性检查 first; the plan is still read before 开始. */
  async function chooseDefinition(state: SheetState, key: string): Promise<void> {
    if (projection === null || sheetState !== state || destroyed) return;
    const ticket = state.requests.ask();
    sheetUpdate();
    const at = key.lastIndexOf('@');
    try {
      const entry = (await api.procedureLibrary({ action: 'inspect' })).procedures.find((procedure) => procedure.procedureId === key.slice(0, at));
      const pin = entry?.versions.find((version) => version.version === Number(key.slice(at + 1)));
      const document = entry?.documents.find((candidate) => candidate.version === pin?.version);
      if (pin === undefined || document === undefined || entry === undefined) throw new Error('PROCEDURE_DEFINITION_UNAVAILABLE');
      if (projection === null || sheetState !== state || destroyed || !state.requests.current(ticket)) return;
      state.definition = { composite: document.members !== undefined, pin, title: document.title, categoryIds: document.members?.map((member) => member.categoryId) ?? [entry.executorKind.replace(/^editorial-review\//u, '')] };
      state.categories.clear();
      for (const categoryId of state.definition.categoryIds) state.categories.add(categoryId);
      state.scope ??= 'whole';
    } catch (error) {
      if (projection === null || sheetState !== state || destroyed || !state.requests.current(ticket)) return;
      state.problem = options.errorMessage(error, '无法读取所选工序版本；请在「知识库 › 工序与规则」重新运行此工序。');
    }
    state.requests.settle(ticket);
    renderSheet(projection, state);
  }

  function renderSheet(workspace: ReviewWorkspaceProjection, state: SheetState): void {
    const form = el('form', 'review-sheet-form');
    form.noValidate = true;
    const title = el('h3', undefined, REVIEW_SHEET_TITLE);
    title.id = sheetTitleId;
    form.append(title);

    // 按已保存的工序 (Issue #65, S30; ADR 0087 §4): fills the categories and the scope; the plan is still read before 开始审阅.
    const procedureField = el('div', 'review-sheet-procedure');
    const procedureLabel = el('label', 'review-field');
    const procedureSelect = el('select');
    const versionSelect = el('select');
    procedureSelect.dataset['reviewField'] = 'procedure';
    procedureSelect.append(new Option(state.procedures.length === 0 ? SHEET_PROCEDURE_NONE_ENABLED : SHEET_PROCEDURE_NONE, ''));
    // Each with the one version a new use takes and how much of it this Book can take (S31b; REUSE-053): said, never ruled out.
    for (const procedure of state.procedures) {
      const option = new Option(sheetProcedureOption(procedure), procedure.procedureId);
      option.dataset['procedureFit'] = procedure.fit;
      procedureSelect.append(option);
    }
    // The values the selectors show come from the procedure the sheet holds, so a failed choice puts back the editor's own (Issue #691).
    const selection = procedureChoiceSelection(state.procedure);
    procedureSelect.value = selection.procedureId;
    procedureSelect.disabled = state.procedures.length === 0;
    procedureSelect.addEventListener('change', () => void chooseProcedure(state, procedureSelect.value));
    procedureLabel.append(el('span', undefined, SHEET_PROCEDURE_LABEL), procedureSelect);
    procedureField.append(procedureLabel);
    if (state.procedure !== null) {
      procedureField.dataset['procedureId'] = state.procedure.procedureId;
      if (state.procedure.resolved !== null) {
        procedureField.dataset['procedureVersionId'] = state.procedure.resolved.versionId;
        procedureField.dataset['procedureVersion'] = String(state.procedure.resolved.version);
        procedureField.dataset['procedureLatestEligible'] = String(state.procedure.resolved.latestEligible);
        // The exact version (Issue #66, S31; REUSE-054): the latest eligible by default, any other eligible one by choice.
        const versionLabel = el('label', 'review-field');
        versionSelect.dataset['reviewField'] = 'procedure-version';
        const procedureId = state.procedure.procedureId;
        state.procedure.eligibleVersions.forEach((version, index) => versionSelect.append(new Option(sheetProcedureVersionOption(version.version, index === 0, index), version.versionId)));
        versionSelect.value = selection.versionId ?? '';
        versionSelect.addEventListener('change', () => void chooseProcedure(state, procedureId, versionSelect.value));
        versionLabel.append(el('span', undefined, SHEET_PROCEDURE_VERSION_LABEL), versionSelect);
        procedureField.append(versionLabel);
      }
      const procedureLines = sheetProcedureLines(state.procedure);
      if (procedureLines.length > 0) {
        const list = el('ul');
        for (const line of procedureLines) list.append(el('li', 'review-sheet-procedure-line', line));
        procedureField.append(list);
      }
    }

    if (state.definition !== null) {
      const labels = state.definition.categoryIds.map((categoryId) => workspace.categories.find((entry) => entry.categoryId === categoryId)?.label ?? categoryId);
      const line = el('span', 'review-sheet-definition', `按工序《${state.definition.title}》${technicalWords(`第 ${state.definition.pin.version} 版`)}依次审阅：${labels.join(' → ')}；成员不能单独增减。`);
      line.dataset['procedureDefinition'] = `${state.definition.pin.procedureId}@${state.definition.pin.version}`;
      form.append(line);
    }
    procedureField.hidden = state.definition !== null;
    // The local-check switch, the one-line model categories and 核查力度 under 事实核查 (Issue #1679).
    const choices = createReviewChoices({ workspace, state, nextId: uid, levelChanged: () => updateSheet(), changed: (categoryId) => {
      renderSheet(workspace, state);
      // The sheet is drawn again, so focus goes back to the control the editor just used.
      sheet.querySelector<HTMLInputElement>(`input[name="review-category"][value="${categoryId}"]`)?.focus({ preventScroll: true });
    } });
    const offeredCategories = [localCheckCategory(workspace), ...workspace.categories.filter((entry) => entry.categoryId !== 'local-text-check')];
    const localOptions = el('fieldset', 'review-local-options');
    localOptions.dataset['localCheckOptions'] = '';
    localOptions.append(el('legend', undefined, '本次本地检查选项'));
    const proseLabel = el('label', 'review-field');
    const prose = el('input'); prose.type = 'checkbox'; prose.dataset['localCheckProse'] = '';
    prose.checked = state.localOptions.punctuation === 'chinese-prose';
    prose.addEventListener('change', () => { state.localOptions = { ...state.localOptions, punctuation: prose.checked ? 'chinese-prose' : 'off' }; updateSheet(); });
    proseLabel.append(prose, el('span', undefined, `我确认所选范围为中文正文，启用${technicalWords(' P01–P03 ', '')}标点检查`));
    const numeralLabel = el('label', 'review-field');
    const numerals = el('select'); numerals.dataset['localCheckNumerals'] = '';
    // Internal rule codes are the developer layer's (Issue #1431 item 55); the national standard and its scope stay.
    for (const [value, label] of [['off', '数字检查关闭'], ['national-standard', `按国标有限条款检查${technicalWords(' N01、N02')}`], ['editor-convention', `按编辑约定检查${technicalWords(' N01、N02')}`]]) numerals.append(new Option(label, value));
    numerals.value = state.localOptions.numerals;
    numerals.addEventListener('change', () => {
      const value = numerals.value as typeof state.localOptions.numerals;
      // Choosing a basis is the choice of it and of N01、N02 (Issue #1410 item 16): no box to tick besides.
      state.localOptions = { ...state.localOptions, numerals: value, numeralRules: value === 'off' ? [] : ['N01', 'N02'], numeralsConfirmed: value !== 'off' }; updateSheet();
    });
    numeralLabel.append(el('span', undefined, '数字依据'), numerals);
    const publicationLabel = el('label', 'review-field');
    const publication = el('select'); publication.dataset['localCheckPublication'] = '';
    for (const [value, label] of [['unknown', '适用范围未确认'], ['within-scope', '我声明本次出版物/范围在 GB/T 15835 §1 适用范围内'], ['literary', '文艺类出版物（不适用国标数字选项）'], ['reprinted-classic', '重印古籍（不适用国标数字选项）']]) publication.append(new Option(label, value));
    publication.value = state.localOptions.publication;
    publication.addEventListener('change', () => { state.localOptions = { ...state.localOptions, publication: publication.value as typeof state.localOptions.publication }; updateSheet(); });
    publicationLabel.append(el('span', undefined, '出版物适用范围'), publication);
    const confirmationLabel = el('p', 'field-note', technicalWords('选择数字依据即按 N01、N02 检查；编辑约定不表示国标适用。', '编辑约定不表示国标适用。'));
    confirmationLabel.dataset['localCheckNumeralsNote'] = '';
    localOptions.append(proseLabel, numeralLabel, publicationLabel, confirmationLabel,
      el('p', 'field-note', '单省略号、缺零百分数、括号序号冗余标点和无附加条件的异形词可生成机械修正，其余为批注；排除代码、网址和邮件等。'));
    const tables = state.localOptions.tables!;
    if (workspace.standardTables) for (const table of workspace.standardTables) {
      const row = el('label', 'review-field'); const input = el('input'); input.type = 'checkbox';
      input.checked = tables.tableIds?.includes(table.tableId) ?? true;
      input.dataset['localTable'] = table.tableId;
      input.addEventListener('change', () => {
        const ids = new Set(state.localOptions.tables!.tableIds);
        if (input.checked) ids.add(table.tableId); else ids.delete(table.tableId);
        state.localOptions = { ...state.localOptions, tables: { ...state.localOptions.tables!, tableIds: [...ids] } };
        updateSheet();
      });
      row.append(input, el('span', undefined, table.name + '（' + table.label + '）')); localOptions.append(row);
    }
    else for (const [key, label] of [['characters', '通用规范汉字表（2013）及字形对照参考'], ['variantWords', '第一批异形词整理表（GF 1001-2001；附录仅供复核）']] as const) {
      const row = el('label', 'review-field'); const input = el('input'); input.type = 'checkbox'; input.checked = tables[key]; input.dataset['localTable'] = key;
      input.addEventListener('change', () => { state.localOptions = { ...state.localOptions, tables: { ...state.localOptions.tables!, [key]: input.checked } }; updateSheet(); });
      row.append(input, el('span', undefined, label)); localOptions.append(row);
    }
    // 本书词表 as a table (Issue #1431 item 56): a type, the adopted form and its variants per row; the entries the checker takes
    // are built here, and a pasted tab-separated list stays an optional import.
    const termsField = el('fieldset', 'review-field review-book-terms'); termsField.dataset['localBookTerms'] = '';
    termsField.append(el('legend', undefined, '本书术语、人名与地名表'), el('p', 'field-note', '列出的异写可机械替换为采用写法，并随本次审阅保存。'));
    const termRows = el('div', 'review-book-term-rows');
    const termProblem = el('span'); termProblem.setAttribute('role', 'alert'); let invalidTerms = false;
    const kindWords: ReadonlyArray<readonly [BookTermEntry['kind'], string]> = [['term', '术语'], ['person', '人名'], ['place', '地名']];
    const readTerms = (): void => {
      const entries = [...termRows.querySelectorAll<HTMLElement>('[data-book-term-row]')].map((row) => ({
        kind: row.querySelector<HTMLSelectElement>('select')!.value as BookTermEntry['kind'],
        preferred: row.querySelector<HTMLInputElement>('[data-book-term-field="preferred"]')!.value.trim(),
        variants: row.querySelector<HTMLInputElement>('[data-book-term-field="variants"]')!.value.split(/[、，,|]/u).map((variant) => variant.trim()).filter((variant) => variant !== ''),
      })).filter((entry) => entry.preferred !== '' || entry.variants.length > 0);
      invalidTerms = !validBookTerms(entries);
      termProblem.textContent = invalidTerms ? '请核对本书词表：每行需有采用写法和至少一种异写，写法不重复，每条最多 16 种异写，最多 500 条。' : '';
      if (!invalidTerms) state.localOptions = { ...state.localOptions, tables: { ...state.localOptions.tables!, bookTerms: entries } };
      updateSheet();
    };
    const addTermRow = (entry: BookTermEntry | null): void => {
      const row = el('div', 'review-book-term-row'); row.dataset['bookTermRow'] = '';
      const kind = el('select'); kind.setAttribute('aria-label', '类型');
      for (const [value, label] of kindWords) kind.append(new Option(label, value));
      kind.value = entry?.kind ?? 'term';
      const preferred = el('input'); preferred.dataset['bookTermField'] = 'preferred'; preferred.setAttribute('aria-label', '采用写法'); preferred.placeholder = '采用写法'; preferred.value = entry?.preferred ?? '';
      const variants = el('input'); variants.dataset['bookTermField'] = 'variants'; variants.setAttribute('aria-label', '异写'); variants.placeholder = '异写，多个用顿号分隔'; variants.value = entry?.variants.join('、') ?? '';
      const remove = el('button', 'quiet', '删除'); remove.type = 'button';
      remove.addEventListener('click', () => { row.remove(); readTerms(); });
      kind.addEventListener('change', readTerms); preferred.addEventListener('input', readTerms); variants.addEventListener('input', readTerms);
      row.append(kind, preferred, variants, remove); termRows.append(row);
    };
    for (const entry of tables.bookTerms) addTermRow(entry);
    const addTerm = el('button', 'secondary', '添加一行'); addTerm.type = 'button';
    addTerm.addEventListener('click', () => { addTermRow(null); termRows.lastElementChild?.querySelector<HTMLInputElement>('[data-book-term-field="preferred"]')?.focus(); });
    const paste = el('details'); paste.append(el('summary', undefined, '从文本导入'));
    const pasted = el('textarea'); pasted.setAttribute('aria-label', '粘贴的词表'); pasted.placeholder = '每行：类型、采用写法、异写，用制表符分隔';
    const importTerms = el('button', 'secondary', '导入'); importTerms.type = 'button';
    importTerms.addEventListener('click', () => {
      try { for (const entry of parseBookTerms(pasted.value)) addTermRow(entry); pasted.value = ''; paste.open = false; readTerms(); }
      catch (error) { termProblem.textContent = error instanceof Error ? error.message : '请核对粘贴的词表。'; }
    });
    paste.append(pasted, importTerms);
    termsField.append(termRows, addTerm, paste, termProblem);
    localOptions.append(termsField);
    let refreshHouse: (() => Promise<void>) | null = null;
    if (api.inspectHouseWordList !== undefined && api.saveHouseWordList !== undefined) {
      const houseChoice = el('label', 'review-field'); const house = el('input'); house.type = 'checkbox'; house.disabled = true; house.dataset['localHouseWordList'] = '';
      const houseStatus = el('span', undefined, '本社词表：正在读取');
      refreshHouse = async (): Promise<void> => {
        const request = ++state.houseWordListRequest;
        state.houseWordListLoading = true;
        house.disabled = true;
        updateSheet();
        try {
          const page = await api.inspectHouseWordList!({ versionId: null, entryOffset: 0, historyOffset: 0 });
          if (sheetState !== state || state.dismissed || destroyed || request !== state.houseWordListRequest) return;
          house.disabled = page.selected === null || page.selected.enabledCount === 0;
          house.checked = state.houseWordListWanted;
          state.localOptions = { ...state.localOptions, tables: { ...state.localOptions.tables!, houseWordList: state.houseWordListWanted && !house.disabled ? page.current : null } };
          houseStatus.textContent = page.selected === null ? '本社词表：尚无词条，可在下方编辑' : `本社词表（${houseSavedAt(page.selected.createdAt)}保存${technicalWords(` · 第${page.selected.ordinal}版`)}）· ${page.selected.enabledCount} 条启用；选中后仅生成批注`;
          house.onchange = () => { state.houseWordListWanted = house.checked; state.localOptions = { ...state.localOptions, tables: { ...state.localOptions.tables!, houseWordList: house.checked ? page.current : null } }; updateSheet(); };
        } catch {
          if (sheetState !== state || state.dismissed || destroyed || request !== state.houseWordListRequest) return;
          house.disabled = true; houseStatus.textContent = '本社词表读取失败，保留此前的选择；请重新打开检查选项。';
        } finally {
          if (sheetState === state && !state.dismissed && !destroyed && request === state.houseWordListRequest) {
            state.houseWordListLoading = false;
            updateSheet();
          }
        }
      };
      houseChoice.append(house, houseStatus); localOptions.append(houseChoice);
      const details = el('details'); details.append(el('summary', undefined, '编辑本社词表')); const host = el('div'); details.append(host); localOptions.append(details);
      const editor = mountHouseWordList({ root: host, api: { inspectHouseWordList: api.inspectHouseWordList, saveHouseWordList: api.saveHouseWordList }, setStatus: options.setStatus, onSaved: () => void refreshHouse?.() });
      details.addEventListener('toggle', () => { if (details.open) void editor.load(); });
      sheet.addEventListener('close', () => editor.destroy(), { once: true });
    }

    const scopes = el('fieldset', 'review-scope-options');
    scopes.append(el('legend', undefined, REVIEW_SCOPE_LEGEND));
    const scopeInputs = new Map<ReviewScopeKind, HTMLInputElement>();
    // What could not be checked for 只审改动过的章, said beside it as well as on the coverage row (Issue #716).
    const changedNote = el('small', 'field-note review-changed-scope-note');
    changedNote.dataset['reviewChangedScopeNote'] = '';
    changedNote.id = uid('changed-scope-note');
    for (const kind of REVIEW_SCOPE_KINDS) {
      const availability = scopeAvailability(workspace, state, kind);
      const label = el('label', 'review-scope-option');
      label.dataset['reviewScopeOption'] = kind;
      const input = el('input');
      input.type = 'radio';
      input.name = 'review-scope';
      input.value = kind;
      input.checked = state.scope === kind;
      input.disabled = !availability.available;
      const name = el('span', undefined, REVIEW_SCOPE_LABELS[kind]);
      label.append(input, name);
      if (!availability.available) {
        label.dataset['unavailableReason'] = availability.unavailableReason ?? '';
        input.dataset['unavailableReason'] = availability.unavailableReason ?? '';
        const why = el('span', undefined, ` · ${serviceWords(availability.unavailableReason ?? '')}`);
        why.id = uid('scope-reason');
        input.setAttribute('aria-describedby', why.id);
        why.className = 'visually-hidden'; label.title = serviceWords(availability.unavailableReason ?? '');
        name.append(why);
      }
      if (kind === 'changed') {
        input.setAttribute('aria-describedby', [input.getAttribute('aria-describedby'), changedNote.id].filter((id) => id !== null).join(' '));
      }
      input.addEventListener('change', () => {
        if (!input.checked) return;
        state.scope = kind;
        state.problem = null;
        updateSheet();
      });
      scopes.append(label);
      scopeInputs.set(kind, input);
    }
    scopes.append(changedNote);
    const chapterOptions = workspace.scopeOptions.chapters.chapters;
    const range = el('div', 'review-chapter-range');
    const chapterSelect = (which: 'from' | 'to'): HTMLSelectElement => {
      const label = el('label', 'review-field');
      label.append(el('span', undefined, which === 'from' ? REVIEW_CHAPTER_FROM : REVIEW_CHAPTER_TO));
      const select = el('select');
      select.dataset['reviewChapter'] = which;
      select.append(new Option(REVIEW_CHAPTER_PLACEHOLDER, ''));
      for (const chapter of chapterOptions) select.append(new Option(reviewChapterOptionLabel(chapter), chapter.blockId));
      const selected = which === 'from' ? state.from : state.to;
      if (workspace.listPages?.[CHAPTER_PAGE_PATH]?.nextOrdinal != null && selected !== null && !chapterOptions.some((chapter) => chapter.blockId === selected)) {
        select.append(new Option(TASK_SELECTED_CHAPTER_NOT_LOADED, selected));
      }
      select.value = (which === 'from' ? state.from : state.to) ?? '';
      select.addEventListener('change', () => {
        const value = select.value === '' ? null : select.value;
        if (which === 'from') state.from = value;
        else state.to = value;
        state.problem = null;
        updateSheet();
      });
      label.append(select);
      range.append(label);
      return select;
    };
    const fromSelect = chapterSelect('from');
    const toSelect = chapterSelect('to');
    const chapterPage = workspace.listPages?.[CHAPTER_PAGE_PATH];
    if (chapterPage !== undefined && chapterPage.nextOrdinal !== null) {
      const more = el('button', 'secondary', taskPageMore('章节', chapterPage.shown, chapterPage.total));
      more.type = 'button';
      more.dataset['reviewChapterPage'] = '';
      more.addEventListener('click', () => {
        more.disabled = true;
        void readChapterPage(workspace).then((loaded) => {
          if (destroyed || sheetState !== state || projection !== workspace) return;
          projection = loaded;
          renderSheet(projection, state);
          // Once the last choices are read the control is gone, so focus stays in the range it extended.
          (sheet.querySelector<HTMLElement>('[data-review-chapter-page]') ?? sheet.querySelector<HTMLElement>('[data-review-chapter="from"]'))?.focus();
        }).catch((error: unknown) => {
          if (destroyed || sheetState !== state) return;
          more.disabled = false;
          options.setStatus(options.errorMessage(error, TASK_PAGE_FAILED), 'error');
        });
      });
      range.append(more);
    }
    scopes.append(range);

    const networkNotice = el('p', 'review-network-notice');
    networkNotice.setAttribute('role', 'status');
    const networkSettings = actionButton('open-search-settings', 'quiet', () => { sheet.close(); options.openSearchSettings?.(); });
    const consequences = el('dl', 'review-consequences');
    const consequenceValues = REVIEW_CONSEQUENCE_TERMS.map((term, index) => {
      const value = el('dd');
      // 不会做 is the technical layer's alone (Issue #1413 cluster 4); the value is kept off the page in ordinary mode.
      if (index !== 2 || technicalLayerVisible) consequences.append(el('dt', undefined, term), value);
      return value;
    });
    const [readValue, sendValue, notDoValue, costValue] = consequenceValues as [HTMLElement, HTMLElement, HTMLElement, HTMLElement];
    readValue.dataset['consequence'] = 'read';
    sendValue.dataset['consequence'] = 'send';
    notDoValue.dataset['consequence'] = 'not-do';
    notDoValue.textContent = REVIEW_NOT_DO;
    costValue.dataset['consequence'] = 'cost';

    const problem = el('p', 'review-problem review-sheet-problem');
    problem.id = uid('sheet-problem');
    problem.setAttribute('role', 'alert');
    problem.tabIndex = -1;
    // An alert takes no name from its words; with one, it is read out when the focus rests on it.
    problem.setAttribute('aria-labelledby', problem.id);
    const progress = el('p', 'review-preparation-progress');
    progress.setAttribute('aria-live', 'polite');
    const start = actionButton('start', 'primary', () => void startOrEstimateRun(state, 'start'));
    const prepare = actionButton('prepare', 'quiet', () => void startOrEstimateRun(state));
    prepare.classList.add('text-link');
    const close = actionButton('close-sheet', 'quiet', () => sheet.close());
    const actions = el('div', 'button-row review-sheet-actions');
    const newChooser = state.chooser === undefined;
    const chooser = state.chooser ??= createDispatchChooser({ role: 'main-editorial', changed: config => { void updateExecutionChoice(state, config); } });
    if (newChooser) { state.choicePending = true; state.choiceReady = chooser.read(async () => {
      const reading = await rememberedDispatchChoice('review-run', () => api.getModelServiceSettings(), () => rendererApi.getPreferences());
      return state.executionConfig === undefined ? reading : { ...reading, selection: state.executionConfig };
    }, (config, remembered) => {
      if (state.dismissed) return;
      if (state.executionConfig === undefined) { state.executionConfig = config; state.rememberedChoice = remembered; }
      // 重新读取 answers after the sheet was drawn: the refusal it lifts goes with it.
      if (!state.choicePending) { state.problem = null; sheetUpdate(); }
    }).finally(() => { if (!state.dismissed) { state.choicePending = false; sheetUpdate();
      const bar = sheet.querySelector<HTMLElement>('.task-launch-bar'); if (bar !== null) syncLaunchModelSettings(bar); } }); }
    const timing = el('select'); timing.setAttribute('aria-label', '开始时间');
    for (const [value, title] of [['now', '立即'], ['when-online', '联网后开始']]) { const option = el('option', undefined, title); option.value = value!; timing.append(option); }
    timing.value = state.startWhen ?? 'now';
    timing.addEventListener('change', () => { state.startWhen = timing.value === 'when-online' ? 'when-online' : 'now'; delete state.clientCommandId; });
    const timingRow = el('label', undefined, '开始时间'); timingRow.append(timing, el('small', undefined, '只安排这一次审阅的开始时间。'));
    // The Skills enabled for this Book (Issue #1772): each follows its setting unless the editor names it for this one review.
    const skillLibrary = api.skillLibrary;
    if (skillLibrary !== undefined) state.skills ??= createTaskSkillChoices({ api: { skillLibrary }, bookId: options.bookId, changed: () => undefined });
    const skillPlan = el('div', 'review-skill-plan');
    const sheetOptions = el('div', 'task-launch-option-rows'); sheetOptions.append(timingRow, ...(state.skills === undefined ? [] : [state.skills.element]));
    const planContent = el('div'); planContent.append(consequences, skillPlan, prepare);
    prepare.textContent = '更新计划';
    const primaryActions = createLaunchBarPresentation(chooser.element, start, { title: '选项', content: sheetOptions }, planContent);
    const allocation = el('select'); allocation.setAttribute('aria-label', '审阅模型分配');
    for (const [value, title] of [['single', '统一指定'], ['smart', '智能分配']] as const) {
      const option = el('option', undefined, title); option.value = value; allocation.append(option);
    }
    allocation.value = state.smartAllocation ? 'smart' : 'single';
    allocation.addEventListener('change', () => {
      state.smartAllocation = allocation.value === 'smart';
      state.problem = null; delete state.previewed; delete state.estimate; delete state.clientCommandId;
      updateSheet();
    });
    if (workspace.confirmModelStart) primaryActions.prepend(allocation);
    syncLaunchModelSettings(primaryActions);
    const estimatePanel = primaryActions.querySelector<HTMLDetailsElement>('.task-launch-estimate')!;
    estimatePanel.addEventListener('toggle', () => { if (estimatePanel.open) void startOrEstimateRun(state); });
    // Directly under the bar and outside the part that scrolls, so a refusal is in view at any window height (Issue #1958).
    const confirmation = el('small'); confirmation.setAttribute('aria-live', 'polite');
    actions.append(procedureField, confirmation, primaryActions, problem, el('small', 'review-management-note', technicalWords('规范文件与工序在知识库里管理；这里只选用', '规范文件在知识库里管理；这里只选用')));
    const bar = el('div', 'review-sheet-bar'); bar.append(title, close);
    state.brief ??= createBookBrief({ bookId: options.bookId, mode: 'launch', api, setStatus: options.setStatus, errorMessage: options.errorMessage,
      changed: () => { estimateGeneration += 1; delete state.clientCommandId; delete state.estimate; delete state.previewed; state.problem = null; if (sheetState === state) sheetUpdate(); } });
    form.append(choices.element, localOptions, scopes, state.brief.element, networkNotice, networkSettings, progress, actions);
    form.addEventListener('submit', (event) => event.preventDefault());
    // Input precedes a checkbox's change handler: invalidate the estimate without repainting its not-yet-stored tick.
    for (const event of ['input', 'change']) form.addEventListener(event, (changed) => {
      estimateGeneration += 1; delete state.clientCommandId; delete state.estimate; delete state.skillLines; delete state.previewed;
      state.brief?.showUse(undefined);
      // The Skill choices clear their own preview when they change; any other change makes the plan they were read under stale.
      if (state.skills !== undefined && !(changed.target instanceof HTMLElement && state.skills.element.contains(changed.target))) state.skills.showPreview(undefined);
      updateConsequences();
    });

    function updateConsequences(): typeof offeredCategories {
      const effective = effectiveCategories(workspace, state);
      const from = chapterOptions.find((chapter) => chapter.blockId === state.from) ?? null;
      const to = chapterOptions.find((chapter) => chapter.blockId === state.to) ?? null;
      const selected = offeredCategories.filter((entry) => effective.includes(entry.categoryId));
      const estimate = reviewConsequenceEstimate(selected, state.scope, workspace, { from, to });
      readValue.textContent = estimate.read; sendValue.textContent = estimate.send;
      const confirm = workspace.confirmModelStart && !localOnly(state);
      const smart = confirm && state.smartAllocation;
      allocation.hidden = !confirm; allocation.disabled = state.launchPending === true;
      chooser.element.hidden = !!smart;
      confirmation.hidden = !confirm;
      const needs = smart ? selected.filter(item => !item.modelFree).map(item => {
        const tier = reviewTier(item.categoryId);
        return `${item.label} · ${tier ? REVIEW_TIER_LABELS[tier] + '档' : '请统一指定'}`;
      }).join('、') : '';
      confirmation.textContent = confirm ? state.previewed?.summary ?? [needs, estimate.read, estimate.cost].filter(Boolean).join(' · ') : '';
      start.textContent = confirm && !state.previewed?.receipt ? '查看计划'
        : workspace.connectivity === 'offline' && !localOnly(state) ? '联网后开始任务' : confirm ? '确认开始审阅' : '开始审阅';
      notDoValue.textContent = estimate.notDo; costValue.textContent = state.estimate ?? estimate.cost;
      skillPlan.replaceChildren(...(state.skillLines?.lines ?? []).map((line) => el('p', state.skillLines!.problem ? 'attention-note' : 'field-note', line)));
      return selected;
    }

    // Everything that follows from the choices, redrawn in place so a choice never moves the focus.
    function updateSheet(): void {
      const preparing = state.launchPending === true || state.choicePending === true;
      const filled = state.procedure?.resolved ?? null;
      const loading = state.requests.loading;
      const effective = effectiveCategories(workspace, state);
      choices.update({ effective, preparing });
      state.brief?.showCategories(effective.map((categoryId) => ({ categoryId, label: offeredCategories.find((entry) => entry.categoryId === categoryId)?.label ?? categoryId })));
      const skillsFor = effective.join('\n');
      if (state.skills !== undefined && effective.length > 0 && state.skillsFor !== skillsFor) { state.skillsFor = skillsFor; void state.skills.refresh({ kind: 'review', categoryIds: effective }); }
      const blocked = sheetPreparationReason(workspace, state);
      procedureField.dataset['procedureLoading'] = String(loading);
      const local = state.categories.has('local-text-check');
      localOptions.hidden = !local;
      confirmationLabel.hidden = state.localOptions.numerals === 'off';
      for (const [kind, input] of scopeInputs) input.disabled = !scopeAvailability(workspace, state, kind).available || preparing || (filled !== null && kind !== filled.scopeSlot);

      const notes = reviewChangedScopeNotes(workspace.coverage, state.categories);
      changedNote.textContent = notes.join(' ');
      changedNote.hidden = notes.length === 0;
      procedureSelect.disabled = preparing || loading || state.procedures.length === 0;
      versionSelect.disabled = preparing || loading || versionSelect.options.length < 2;
      range.hidden = state.scope !== 'chapters';
      fromSelect.disabled = state.scope !== 'chapters' || preparing;
      toSelect.disabled = state.scope !== 'chapters' || preparing;
      const selected = updateConsequences();
      const networkBlocked = selected.some((entry) => entry.networkUnavailable === true);
      networkNotice.hidden = !networkBlocked;
      networkSettings.hidden = !selected.some((entry) => entry.searchEngine) || options.openSearchSettings === undefined;
      networkNotice.textContent = networkBlocked ? '联网检索尚未就绪，请到设置中配置后再开始。' : '';
      problem.textContent = blocked ?? state.problem ?? '';
      problem.hidden = state.problem === null && blocked === null;
      progress.hidden = !preparing;
      progress.textContent = state.launchPending ? '正在启动审阅…' : state.choicePending ? '正在更新可用的审阅范围…' : '';
      prepare.disabled = preparing || loading || networkBlocked || blocked !== null || effective.length === 0 || state.scope === null;
      for (const control of [prepare, start]) {
        if (!problem.hidden) control.setAttribute('aria-describedby', problem.id);
        else control.removeAttribute('aria-describedby');
      }
      if (local && (invalidTerms || (state.localOptions.punctuation === 'off' && state.localOptions.numerals === 'off' && (state.localOptions.tables?.tableIds?.length === 0 || !state.localOptions.tables?.characters && !state.localOptions.tables?.variantWords) && state.localOptions.tables?.bookTerms.length === 0 && state.localOptions.tables?.houseWordList === null) || (state.localOptions.numerals !== 'off' && !state.localOptions.numeralsConfirmed))) prepare.disabled = true;
      start.disabled = prepare.disabled || state.launchPending === true || state.readingTiers === true;
      close.disabled = state.launchPending === true;

    }
    sheetUpdate = updateSheet;
    sheetContent(sheet, bar, Array.from(form.children).filter((node): node is HTMLElement => node instanceof HTMLElement && node !== actions), actions, form);
    queueMicrotask(chooser.refreshPanel);
    updateSheet();
    void refreshHouse?.();
  }

  /** A scope as the sheet offers it: 当前选区 once it holds a Run's selection, every other as the workspace says (P2-4). */
  function scopeAvailability(workspace: ReviewWorkspaceProjection, state: SheetState, kind: ReviewScopeKind): { available: boolean; unavailableReason: string | null } {
    if (state.categories.has('local-text-check') && kind === 'changed') return { available: false, unavailableReason: '本地文字检查请选择全书、选章或当前选区。' };
    if (kind === 'selection' && state.selection !== null) return { available: true, unavailableReason: null };
    return workspace.scopeOptions[kind];
  }

  async function updateExecutionChoice(state: SheetState, config: RuntimeExecutionConfig): Promise<void> {
    state.executionConfig = config; state.rememberedChoice = false;
    estimateGeneration += 1; delete state.estimate; delete state.previewed;
    delete state.clientCommandId;
    const ticket = state.choiceTicket = (state.choiceTicket ?? 0) + 1;
    state.choicePending = true;
    sheetUpdate();
    try {
      const next = await api.inspectReviewWorkspace({ reviewRunId: query.reviewRunId, executionConfig: config });
      if (destroyed || sheetState !== state || state.choiceTicket !== ticket) return;
      const focused = state.chooser?.element.contains(document.activeElement) ? document.activeElement : null;
      state.choicePending = false;
      // Chapters and report pages the editor already read stay read after a model choice.
      projection = retainTaskPlanPages(next, projection);
      renderSheet(projection, state);
      if (focused instanceof HTMLElement) queueMicrotask(() => {
        // renderSheet reopens the native chooser popover in its preceding microtask.
        if (document.activeElement === document.body || state.chooser?.element.contains(document.activeElement)) focused.focus({ preventScroll: true });
      });
    } catch (error) {
      if (destroyed || sheetState !== state || state.choiceTicket !== ticket) return;
      state.choicePending = false;
      state.problem = options.errorMessage(error, '无法读取本次模型可用的审阅范围。');
      sheetUpdate();
    }
  }

  async function startOrEstimateRun(state: SheetState, mode: 'preview' | 'start' = 'preview'): Promise<void> {
    if (destroyed || state.launchPending || state.choicePending || state.readingTiers || projection === null) return;
    const pressedFrom = document.activeElement;
    // Every refusal is drawn on the one line under the bar (Issue #1958). A refused 开始审阅 rests the focus there, since the button
    // went off while the start was on its way; an editor who has moved on since, or who asked only for the plan, stays put.
    const refused = (): void => {
      sheetUpdate();
      const at = document.activeElement;
      if (mode === 'start' && (at === null || at === document.body || at === pressedFrom)) sheet.querySelector<HTMLElement>('.review-sheet-problem')?.focus();
    };
    // The version on show is the version pinned, and never while a choice is still loading (S31 review P2-1; REUSE-054).
    const resolved = state.procedure?.resolved ?? null;
    const shown = resolved === null ? null : sheet.querySelector<HTMLSelectElement>('[data-review-field="procedure-version"]')?.value ?? null;
    const choice = procedurePreparationPin(resolved, shown, state.requests.loading);
    if (choice.refusal !== null) {
      state.problem = choice.refusal;
      refused();
      return;
    }
    const blocked = sheetPreparationReason(projection, state);
    if (blocked !== null) {
      state.problem = blocked;
      refused();
      return;
    }
    const request = reviewSheetRequest(projection, state, choice.pin);
    state.problem = 'problem' in request ? request.problem : null;
    if ('problem' in request) {
      refused();
      return;
    }
    // An edit of the brief left open is neither the Book's nor this review's: the editor says which before anything is sent.
    const unsaved = state.brief?.blocker() ?? null;
    if (unsaved !== null) {
      state.problem = unsaved;
      refused();
      return;
    }
    const { categoryIds, scope } = request;
    // 本地文字检查 alone asks no model, so it goes on whatever could not be read; every other review waits for who would receive it.
    const smart = projection.confirmModelStart && state.smartAllocation && !localOnly(state);
    const unread = smart || categoryIds.every((categoryId) => categoryId === 'local-text-check') ? null : state.chooser?.problem() ?? null;
    if (unread !== null) {
      state.problem = unread;
      refused();
      return;
    }
    let reviewModelTiers: ReviewModelTiers | undefined;
    if (smart) {
      const ticket = estimateGeneration;
      state.readingTiers = true;
      sheetUpdate();
      try {
        reviewModelTiers = (await rendererApi.getPreferences()).values['model.reviewTiers'] ?? {};
      } catch {
        state.problem = '无法读取审阅档位，请重试或统一指定模型。';
        delete state.previewed;
        return;
      } finally {
        state.readingTiers = false;
        if (!destroyed && !state.dismissed && sheetState === state) sheetUpdate();
      }
      if (destroyed || state.dismissed || sheetState !== state || ticket !== estimateGeneration) return;
    }
    const executionConfig = smart ? {} : state.executionConfig;
    const rememberedChoice = !smart && (state.rememberedChoice ?? false);
    const skills = state.skills?.read();
    const brief = state.brief?.launchChoice();
    const launchRequest = { ...request.launch, ...(reviewModelTiers === undefined ? {} : { reviewModelTiers }),
      ...(skills === undefined ? {} : { skills }), ...(brief === undefined ? {} : { brief }) };
    void rememberActionDefaults({ reviewCategories: categoryIds, reviewScope: scope.kind,
      reviewFrom: state.from, reviewTo: state.to }).catch(() => options.setStatus('未能记住本次审阅设置。', 'error'));
    // The 核查力度 in use is kept only when 事实核查 runs, and only by 先看计划 or 开始审阅 (取消 keeps nothing).
    if (categoryIds.includes('factual-review')) void rememberEvidenceAssuranceLevel(state.evidenceAssuranceLevel).catch(() => options.setStatus('未能记住本次审阅设置。', 'error'));
    const asked = JSON.stringify({ taskInput: launchRequest, executionConfig: executionConfig ?? {} });
    const previewed = state.previewed?.input === asked ? state.previewed.receipt : undefined;
    const confirm = projection.confirmModelStart && !localOnly(state);
    if (confirm && !previewed) mode = 'preview';
    const previewGeneration = mode === 'preview' ? ++estimateGeneration : null;
    try {
      if (mode === 'preview') {
        delete state.previewed;
        sheetUpdate();
        const preview = await api.previewTaskLaunch({ launch: { operation: 'launchReviewRun', input: {
          ...launchRequest, clientCommandId: crypto.randomUUID(), executionConfig: executionConfig ?? {}, rememberedChoice,
        } } });
        if (destroyed || state.dismissed || sheetState !== state || previewGeneration !== estimateGeneration) return;
        state.estimate = preview.estimate?.sentence ?? '用时暂无可靠估计。';
        state.previewed = { input: asked, receipt: preview.startReceipt,
          summary: [preview.reviewAssignments?.join('；') ?? preview.send, preview.scope, preview.usage, state.estimate].filter(Boolean).join(' · ') };
        state.brief?.showUse(preview.bookBrief);
        // What the Skill choices come to under this plan; a choice the plan cannot take is said as a problem and never as a start.
        const categoryLabel = (categoryId: string): string | null => projection?.categories.find((entry) => entry.categoryId === categoryId)?.label ?? null;
        state.skills?.showPreview(preview.skills, categoryLabel);
        if (preview.skills === undefined) delete state.skillLines;
        else state.skillLines = { lines: taskSkillPreviewLines(preview.skills, categoryLabel), problem: preview.skills.problem !== null };
        state.problem = preview.skills?.problem?.message ?? (confirm && !preview.startReceipt ? '无法核对这次审阅的接收方，请重新查看计划。' : null);
        sheetUpdate();
        options.setStatus('已显示审阅估计。', 'success');
        return;
      }
      options.setStatus(REVIEW_STATUS_LINES.launching, 'busy');
      state.launchPending = true;
      // The plan on show answers for this start only while the sheet still asks for the same: the service then holds it to its recipients.
      const taskInput = { ...launchRequest, ...(previewed === undefined ? {} : { previewed }) };
      const launchInput = JSON.stringify({ taskInput, executionConfig: executionConfig ?? {} });
      if (state.launchInput !== launchInput) delete state.clientCommandId;
      state.launchInput = launchInput;
      state.clientCommandId ??= crypto.randomUUID();
      sheetUpdate();
      const result = await api.launchReviewRun({ ...taskInput, clientCommandId: state.clientCommandId,
        ...(executionConfig === undefined ? {} : { executionConfig }), rememberedChoice });
      state.launchPending = false;
      if (result.run !== null) options.recorded?.(result.run.reviewRunId);
      if (result.run === null) throw new Error(REVIEW_STATUS_LINES.launchFailed);
      query.reviewRunId = result.run.reviewRunId;
      query.filters = { ...NO_FILTERS };
      query.pages = 1;
      ui.ignore = null;
      ui.convert = ui.trial = null;
      ui.batch = null;
      ui.capabilityFindingId = null;
      state.launched = true;
      if (sheet.open) sheet.close();
      generation += 1;
      clearFactual(true);
      stableKey = '';
      if (host.isConnected) show(result);
      options.setStatus(result.launchNotice ?? REVIEW_STATUS_LINES.started, 'success');

    } catch (error) {
      if (mode === 'preview' && (state.dismissed || sheetState !== state || previewGeneration !== estimateGeneration)) return;
      state.launchPending = false;
      if (destroyed) return;
      if (state.dismissed) {
        options.setStatus(options.errorMessage(error, REVIEW_STATUS_LINES.launchFailed), 'error');
        return;
      }
      // A newer version is on file: it is read and shown, and the next press starts under what is then on screen.
      if (options.errorCode(error) === 'BOOK_BRIEF_CHANGED') void state.brief?.refresh();
      // What the sheet showed is no longer who would receive it: only another 先看计划 says so now.
      if (options.errorCode(error) === 'REVIEW_PREVIEW_CHANGED') { delete state.estimate; if (confirm) delete state.previewed; }
      announceReasonOnce(state, options.errorMessage(error, REVIEW_STATUS_LINES.launchFailed), options.setStatus);
      refused();
    }
  }

  const escapeFromPage = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && !event.isComposing && sheet.open && !sheet.contains(event.target as Node)) {
      event.preventDefault(); sheet.close();
    }
  };
  document.addEventListener('keydown', escapeFromPage);
  sheet.addEventListener('close', () => {
    const state = sheetState;
    sheetState = null;
    if (state) {
      state.dismissed = true;
      state.brief?.destroy();
    }
    sheet.replaceChildren();
    sheetUpdate = () => undefined;
    if (destroyed || state === null) return;
    // A choice still loading as the sheet closes would leave 「正在读取…」 on the status bar (Issue #705 item 2).
    const closing = procedureSheetCloseStatus(state.requests);
    if (closing !== null) options.setStatus(closing);
    if (state.launched) return;
    const opener = card === undefined ? undefined : Array.from(card.querySelectorAll<HTMLElement>('button'))
      .find((candidate) => focusKeyOf(candidate) === state.openerKey && !(candidate as HTMLButtonElement).disabled);
    (opener ?? card?.querySelector<HTMLElement>('[data-review-action="new-review"]:not(:disabled)'))?.focus();
  });

  return {
    openNew: () => { pendingNew = true; if (projection) show(projection); },
    start: () => refresh(true),
    refresh: () => refresh(true),
    destroy: () => {
      reviewPlaces.set(bookId, { runId: projection?.run?.reviewRunId ?? query.reviewRunId, filters: { ...query.filters }, pages: query.pages,
        collapsed: [...collapsedGroups], history: historyShown(), excluded: excludedOpen, excludedPages,
        scroll: leaveScroll ?? pageScroll(), findingId: focusFindingId, anchor: leaveAnchor });
      releaseAnchor();
      destroyed = true;
      if (usage?.open) usage.close();
      findingFeedback.destroy();
      modelComparison.destroy();
      if (toastShown) hideToast();
      unregisterCommands?.();
      document.removeEventListener('keydown', escapeFromPage);
      host.removeEventListener('pointerdown', pressCard, true);
      host.removeEventListener('pointermove', trackPointer, true);
      host.removeEventListener('pointerleave', leavePointer);
      document.removeEventListener('keydown', leavePointer, true);
      document.removeEventListener('wheel', leavePointer, true);
      window.removeEventListener('blur', leavePointer);
      host.removeEventListener('keydown', keyCard, true);
      document.removeEventListener('pointerup', releaseCard, true);
      document.removeEventListener('pointercancel', releaseCard, true);
      document.removeEventListener('keyup', keyRelease, true);
      window.removeEventListener('blur', releaseCard);
      generation += 1;
      clearFactual(true);
      clearPoll();
      if (sheet.open) sheet.close();
      exporter.destroy();
    },
  };
}

/**
 * A failure whose reason the surface shows on an alert line where the editor stands — the 新建审阅 sheet's, or an inline form's — is
 * announced there, once (Issue #691; #705 item 1): the reason goes on that line, and the status bar only drops its busy line,
 * never repeating the reason. The caller draws the line.
 */
export function announceReasonOnce(line: { problem: string | null }, reason: string, setStatus: (message: string) => void): void {
  line.problem = reason;
  setStatus('');
}

export { reviewSheetScope } from './review-sheet-choices.js';

export type ReviewRunPrefill = {
  categories: string[];
  scope: ReviewScopeKind;
  from: string | null;
  to: string | null;
  selection: { readonly fromBlockId: string; readonly toBlockId: string } | null;
};

/**
 * The choices a Run was made from, for 返回修改 and 修改计划并重新授权: its categories and scope — 选章 by its two chapters, and
 * 当前选区 by the paragraphs the Run kept (Issue #423 review, P2-4), which the sheet then holds.
 */
export function reviewRunPrefill(
  run: Pick<ReviewRunProjection, 'categories' | 'scope'>,
  chapters: ReadonlyArray<Pick<ReviewChapterOptionProjection, 'blockId' | 'position' | 'endPosition'>>,
): ReviewRunPrefill {
  const range = run.scope.selectedRange;
  return {
    categories: run.categories.map((category) => category.categoryId),
    scope: run.scope.kind,
    from: run.scope.kind === 'chapters' && range !== null ? chapters.find((chapter) => chapter.position === range.startPosition)?.blockId ?? null : null,
    to: run.scope.kind === 'chapters' && range !== null ? chapters.find((chapter) => chapter.endPosition === range.endPosition)?.blockId ?? null : null,
    selection: run.scope.kind === 'selection' ? run.scope.selection : null,
  };
}
