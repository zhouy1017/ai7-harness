import { reviewReturnButton } from './review-return.js';
import { chapterStyleInput, mountChapterReview, STALE_CHAPTERS } from './review-chapters.js';
import { rendererErrorCode } from './error-words.js';
import { AGREEMENT_SETTLED } from '../shared/protocol/rule-note.js';
import { AGREED_PLACES_WORDS, mountAgreedPlaces } from './agreed-places.js';
import type { TaskLaunchRequest } from './task-drawer.js';
import { BookOwnershipFailure, sendJournalEdit } from './navigation-generation.js';
import { reviewReportExportButton } from './review-report-export.js';
import { showTransientNotice } from './notifications.js';
import { menuPanel } from './components/controls.js';
import { copyPlainText } from './clipboard-text.js';
import { icon } from './components/icon-sprite.js';
import { technicalWords, technicalDisclosure, technicalLayerVisible } from './technical-layer.js';
import { createSaveMenu } from './save-menu.js';
import { startNewVersionImport } from './import-entry.js';
import { mountManuscriptExport } from './manuscript-export.js';
import { SAVE_MENU_WORDS } from './save-menu-labels.js';
import { mountParagraphAnalysis } from './paragraph-analysis.js';
import { PARAGRAPH_ANALYSIS_WORDS } from './paragraph-analysis-labels.js';
import type { ParagraphAnalysisProjection } from '../shared/protocol.js';
import { consumeReturnPlace, preserveReturnPlace, readReturnPlace, type ReadingPlace } from './reading-return.js';
import type {
  ProposeSeriesKnowledgeInput,
  AskAboutSelectionInput,
  PolishSelectionInput,
  DialogueProjection,
  ManuscriptReimportCommitProjection,
  ManuscriptWindowProjection,
  ManuscriptRailProjection,
  OutlineProjection,
  ReplacementPreviewProjection,
  SearchResultsProjection,
  ServiceWireJobProjection as ServiceJobProjection,
} from '../shared/protocol.js';
import { MAX_REPLACEMENT_EXCLUSIONS, MAX_SEARCH_RESULTS, MILESTONE_PURPOSE_KINDS, MILESTONE_PURPOSE_LABELS, type MilestonePurposeKind } from '../shared/protocol.js';
import {
  OUTLINE_EMPTY_LINE, REPLACE_LAST_LINE, REPLACE_NOTHING_LINE, REPLACE_SAME_LINE, SEARCH_STALE_LINE, outlineNoMatchLine, replaceAllLabel,
  replacementRefusal, searchContextParts, searchHitsTitle, searchResultExcerpt, searchQueryRefusal,
} from './manuscript-search-labels.js';
import { replacementRevisionRationale } from '../shared/editor-revision-words.js';
import { AI_LOCK_SECTION_LABEL, AI_UNLOCK_SECTION_LABEL, setAiLocks, type ScopedAiEditHost } from './scoped-ai-edit.js';
import { DEFAULT_EDITOR_INPUT_MODE, getAutoApplyEditorRevisions, setAutoApplyEditorRevisions, INPUT_MODE_CHANGED, INPUT_MODE_CONFIRM_CHANGED, EDIT_METHODS, editMethod, type EditorInputMode } from './editor-input-mode.js';
import { shortcutHint } from './commands.js';
import { RETURN_CHIP_TITLE, returnChipArrived, returnChipLabel, returnChipPlace } from './task-panel-labels.js';
import {
  DOCUMENT_ACTION_LABELS,
  DOCUMENT_CHANGED_SINCE_VERSION,
  DOCUMENT_CURRENT_VERSION,
  DOCUMENT_STATUS_LINES,
  documentVersionSavedLine,
} from './production-document-labels.js';
import { documentStanding, renderDocumentLens, type ProductionDocumentContext } from './production-document-lens.js';
import { mountManuscriptSwitcher, type ManuscriptSwitcher } from './manuscript-switcher.js';
import type { ProductionDocumentProjection } from '../shared/protocol.js';
import {
  MILESTONE_FORM_WORDS,
  MILESTONE_PURPOSE_NOTE,
  milestoneFormBlockers,
  milestoneSaveReason,
} from './deliverables-labels.js';
import { DEFAULT_MILESTONE_PURPOSE, defaultMilestoneLabel } from './milestone-defaults.js';
import { mountBoundedEditor, type BoundedEditor, type EditorContinuity } from './editor.js';
import { focusMode, mountEditorModes, type EditorModes } from './editor-modes.js';
import { mountProtectionSurface, type ProtectionSurface } from './editor-protection.js';
import { PROTECTION_CLOSE_BLOCKED } from './editor-protection-labels.js';
import { type ViewPreferences, mountRegionSeparator } from './layout.js';
import { createRightColumn, mountColumnMeasure, type RightColumnReplacer } from './right-column.js';
import { type SelectionProcedureEntry, type SelectionTaskChoice, type SelectionTaskChoices, SELECTION_TASK_PICK_RANGE } from './selection-task-labels.js';
import { marksRefreshStep } from './marks-refresh.js';
import { mountEditorialMarks, type EditorialMarksSurface, type SelectionSpanReading } from './editorial-marks.js';
import type { ComposerRange } from './task-panel.js';
import { mountPositionRail, type PositionRail } from './position-rail.js';
import type { ReviewFocus } from './review-workspace.js';
import type { mountTaskDrawer } from './task-drawer.js';
import type { ShellPreferences } from './shell.js';
import type { RendererApi } from '../shared/protocol.js';
import type { CommandDispatcher } from './commands.js';
import { createDispatchChooser, rememberedDispatchChoice } from './components/dispatch-chooser.js';
import { workbenchCommands } from './workbench/adapters.js';
import type { MountWorkbenchPart, WorkbenchHost } from './workbench/contract.js';
import { localMemory } from './workbench/memory.js';
import { mountWorkbench, type WorkbenchSurface } from './workbench/mount.js';
import type { DeliveryKey, DeliveryScope } from '../shared/protocol/delivery-drafts.js';

export interface ManuscriptScreen {
  readonly bookId: string;
  readonly manuscriptId: string;
  readonly branchId: string;
  readingPlace(): ReadingPlace | null;
  /**
   * Move to that paragraph, leaving 回到<位置>: `true` once there, `false` when the move was refused (busy, or a return place
   * that could not be kept). The window at the paragraph is read before any return place is kept (Issue #423 review, P2-1), so
   * a paragraph that is gone throws — `WINDOW_NOT_FOUND` — and leaves no chip.
   */
  jump(target: { blockId: string; markId: string | null }): Promise<boolean>;
  /**
   * Bring the marks made meanwhile onto the window on screen (Issue #423 review, P2-6, P2-7): `true` once they are there, `false`
   * when the editor is busy, typing or has something open over the text, so the caller asks again later.
   */
  refreshMarks(): Promise<boolean>;
  openReturns(): void;
  /** 再选一段加入 (Issue #423, slice 7a): the words selected now as an exact span, or why there are none. */
  selectionSpan(): Promise<SelectionSpanReading | string>;
  /** 按现成工序准备…: the house's 工序 on those words, in the composer beside their paragraph. */
  composeProcedures(span: { readonly blockId: string; readonly fromGrapheme: number; readonly toGrapheme: number }): void;
  settle(): Promise<boolean>;
  isComposing(): boolean;
  closeSupportingPanel(): void;
  /** The drawer closed: bring back the 批注栏 it temporarily replaced (no preference write). */
  restoreSupportingPanel(): void;
  followReviewMarks(bookId: string, reviewRunId: string | undefined): void;
  interrupt(): void;
  blockedClose(): boolean;
  /** AI 写作 on 稿件's switcher reads again (Issue #1403): the Task Drawer started or recorded its Task. */
  openWriting(): void;
  refreshWriting(): void;
  destroy(): void;
}

interface ManuscriptScreenOptions {
  api: RendererApi;
  initialWindow: ManuscriptWindowProjection;
  bookTitle: string;
  recoveryAttentionId?: string | undefined;
  entryNotice?: string | undefined;
  openMarkId?: string | undefined;
  productionDocument?: ProductionDocumentContext | undefined;
  reimportNotice?: HTMLElement | undefined;
  persistenceStatus: HTMLElement;
  contextView: HTMLElement;
  viewPreferences: ViewPreferences;
  preferences: Pick<ShellPreferences, 'current' | 'viewAnalysis' | 'load'>;
  commandDispatcher: CommandDispatcher;
  taskDrawer: ReturnType<typeof mountTaskDrawer>;
  interrupted(): boolean;
  attach(content: HTMLElement, surface: ManuscriptScreen): void;
  setContextActions(...content: ReadonlyArray<HTMLElement>): void;
  setStatus(message: string, tone?: 'busy' | 'success' | 'error'): void;
  setCloseRisk(risk: boolean): void;
  errorMessage(error: unknown, fallback: string): string;
  recentlyActivatedControl(): HTMLElement | null;
  awaitServiceJob(initial: ServiceJobProjection, onProgress: (job: ServiceJobProjection) => void): Promise<ServiceJobProjection>;
  composerRangeOf(reading: SelectionSpanReading): ComposerRange;
  selectionTaskOffer(): Promise<SelectionTaskChoices>;
  selectionProcedureOffer(): Promise<SelectionProcedureEntry[]>;
  prepareSelectionTask(bookId: string, choice: SelectionTaskChoice, anchor: { readonly blockId: string }, chosenApart: ReadonlyArray<string>, returnFocus: () => HTMLElement | null): Promise<boolean>;
  renderEditorWindow(initialWindow: ManuscriptWindowProjection, bookTitle: string, recoveryAttentionId?: string, entryNotice?: string, openMarkId?: string, reimport?: ManuscriptReimportCommitProjection, productionDocument?: ProductionDocumentContext): void;
  renderBookAnalysis(bookId: string, bookTitle: string, revisionId?: string, focus?: { tab: 'entities' | 'events' | 'relationships' | 'settings' }): void;
  renderBookReview(bookId: string, bookTitle: string, focus: ReviewFocus | null): void;
  renderBookDeliverables(bookId: string, bookTitle: string): void;
  renderProposalConflict(target: { bookId: string; manuscriptId: string; branchId: string; markId: string; onDocument: boolean }, bookTitle: string): void;
  renderProposalWorkspace(input: { manuscriptId: string; branchId: string; resultId: string | null }, bookId: string, bookTitle: string): Promise<void>;
  returnToRecoveryComparison(attentionId: string): Promise<void>;
  /** 本书稿件 (Issue #1403): the Book's manuscript, and one of its derivative documents, opened on this surface. */
  openPrimaryManuscript(bookId: string, bookTitle: string): Promise<void>;
  openDerivativesWorkspace?(bookId: string, bookTitle: string): void;
  openProductionDocument(document: ProductionDocumentProjection, type: { typeId: string; label: string }, bookTitle: string, notice?: string | null): Promise<void>;
  openWritingPlan(bookId: string, taskIntentId: string, note?: string): void;
  openLaunch(request: TaskLaunchRequest): void;
  /** The review workbench's parts (Issue #1886); the primary manuscript's only, and an absent part offers no control. */
  workbench?: ManuscriptWorkbenchOptions | undefined;
}

/** What the shell hands the manuscript's workbench. Every part is the owner's own mount, called with this manuscript's scope. */
export interface ManuscriptWorkbenchOptions {
  /** `workbenchCommands(api, bookId)` unless given. */
  readonly commands?: ReturnType<typeof workbenchCommands>;
  readonly returned?: WorkbenchHost['returned'];
  /** 整理交付 (#1881). It stands until the Book, revision or review changes, and is destroyed only once its words are written. */
  mountDelivery?(root: HTMLElement, scope: DeliveryScope, resume?: Pick<DeliveryKey, 'view' | 'audience'>): {
    onDelivered?(listener: () => void): void;
    flush(): Promise<boolean>; refresh?(): Promise<boolean>; place?(): Pick<DeliveryKey, 'view' | 'audience'> | undefined; destroy(): void;
  };
  /** 轻改 (#1885): opened by the editor under the judgements, with this manuscript's editor seat. */
  mountLightEdit?(scope: WorkbenchEditorSeat['scope'] & { readonly reviewRunId: string; readonly revisionId: string }, editor: WorkbenchEditorSeat): {
    readonly panel: HTMLElement; preview(): Promise<void>; invalidate(): void; dispose(): void;
  };
}

/** The manuscript's side of a part that writes the text through the service: the editor alone keeps its selection, input and undo. */
export interface WorkbenchEditorSeat {
  readonly scope: { readonly bookId: string; readonly manuscriptId: string; readonly branchId: string };
  /** No composition, unsaved input or other write stands in the way. */
  ready(): boolean;
  locate(range: { readonly blockId: string; readonly fromGrapheme: number; readonly toGrapheme: number }): void;
  /** Takes the selection and scroll now; the answer puts them back when their paragraph is still on screen. */
  rememberSelection(): () => void;
  /** Holds the text read-only while `write` is at the service, so nothing is typed onto a manuscript about to change. */
  locked<T>(write: () => Promise<T>): Promise<T>;
  /** The service wrote the manuscript: the window, outline, rail and review facts are read again. Throws when the window is not. */
  changed(): Promise<void>;
}

/** One memory for the window, so the workbench of a Book reopened in this session finds its place without reading storage. */
let workbenchMemory: ReturnType<typeof localMemory> | undefined;

/** A Production Document's type and versions, read for a window that holds it (Issue #415, S66). */
export async function documentContextOf(api: RendererApi, window_: ManuscriptWindowProjection): Promise<ProductionDocumentContext> {
  const documents = await api.inspectProductionDocuments();
  const type = documents.types.find((entry) => entry.documents.some((document) => document.documentId === window_.manuscriptId));
  const document = type?.documents.find((entry) => entry.documentId === window_.manuscriptId);
  if (documents.bookId === window_.bookId && type !== undefined && document !== undefined) {
    return { typeId: type.typeId, typeLabel: type.label, document };
  }
  // A 审稿意见 draft (Issue #429, S81c) is no card of 交付物: 评估 names it, and it is drawn exactly as a document is.
  const draft = await readersReportDraftOf(api, window_.manuscriptId);
  if (draft === null) throw new Error('这份衍生稿件已不在这本书的交付物中。');
  return draft;
}

/** A 审稿意见 draft of the route's Book, as 评估 reads it, by its document identity; `null` for any other. */
async function readersReportDraftOf(api: RendererApi, documentId: string): Promise<ProductionDocumentContext | null> {
  const page = await api.inspectEvaluation({ recordId: null });
  const draft = page.readersReport.templates.find((entry) => entry.draft?.document.documentId === documentId)?.draft ?? null;
  return draft === null ? null : { typeId: draft.typeId, typeLabel: draft.typeLabel, document: draft.document };
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  if (tag === 'button') node.className = `${node.className} btn`.trim();
  return node;
}

function button(label: string, className: 'primary' | 'secondary' | 'quiet', action: () => void | Promise<void>): HTMLButtonElement {
  const node = element('button', className, label);
  node.type = 'button';
  node.addEventListener('click', () => void action());
  return node;
}

/** How long the entry notice stays before it removes itself (V2-UX-COPY-015). */
function panel(): HTMLElement { return element('section', 'page-content'); }

/** The Manuscript and Production Document screen owns all mutable editor coordination until destruction. */
export function mountManuscriptScreen(options: ManuscriptScreenOptions): void {
  const { api, initialWindow, bookTitle, recoveryAttentionId, entryNotice, openMarkId, productionDocument,
    persistenceStatus, viewPreferences, preferences, commandDispatcher, taskDrawer, setCloseRisk,
    recentlyActivatedControl, awaitServiceJob, composerRangeOf, selectionTaskOffer, selectionProcedureOffer,
    prepareSelectionTask, renderEditorWindow, renderBookAnalysis, renderBookReview, renderBookDeliverables,
    renderProposalConflict, renderProposalWorkspace, returnToRecoveryComparison } = options;
  const rendererErrorMessage = options.errorMessage;
  /** From how many changes an undo or redo says it is running (Issue #1654): 「正在撤销 2,000 处修改…」. */
  const LARGE_STEP_CHANGES = 20;
  let viewportObserver: ResizeObserver | undefined;
  let taskBadgeTimer: number | undefined;
  let taskBadgeReading = false;

  let destroyed = false;
  let columnMeasure: ReturnType<typeof mountColumnMeasure> | undefined;
  let workbench: WorkbenchSurface | undefined;
  let currentWindow = initialWindow;
  let editor: BoundedEditor | undefined;
  let editorialMarks: EditorialMarksSurface | undefined;
  let manuscriptRail: PositionRail | undefined;
  let editorModes: EditorModes | undefined;
  let protectionSurface: ProtectionSurface | undefined;
  let supportingSeparator: { destroy(): void } | undefined;
  let paragraphSelectionOff: (() => void) | undefined;
  let editorCommandsOff: (() => void) | undefined;
  // What destroy() ends is declared before the shell attaches this screen, so a mount that throws part way is still destroyed.
  let milestonePersistenceTimer: number | undefined;
  let milestonePersistenceRead = 0;
  let returnRequest = 0;
  let railRefreshTimer: number | undefined;
  // A departed screen no longer speaks on the shared status line. The window's close risk still follows its writes (DUR-010).
  const setStatus: ManuscriptScreenOptions['setStatus'] = (message, tone) => {
    if (!destroyed) options.setStatus(message, tone);
  };
  /**
   * A Review Run of the Book whose manuscript is on screen was started from the drawer (Issue #423 review, P2-6, P3-2): that Run —
   * by its identity — is followed while it runs, read in the projection's light form (no findings), more slowly the longer it
   * takes; once it stops, its marks are brought onto the window on screen, as soon as the editor is not in the middle of something.
   * A plan only edited or prepared is not followed. One follower at a time; leaving the manuscript ends it, and a Run still running
   * after two hours is left with a line saying where its marks will be.
   */
  let reviewMarksFollower = 0;
  let reviewMarksTimer: number | undefined;
  const REVIEW_MARKS_FOLLOW_LIMIT_MS = 2 * 60 * 60_000;
  /** A 审阅 followed for its marks that runs past the follower's limit (review P3-2): where its marks will be. */
  const REVIEW_MARKS_FOLLOW_STOPPED = '审阅仍在进行；完成后它标出的发现会在稿件里，重新打开稿件即可看到。';

  const content = panel();
  content.classList.add('editor-shell');
  // The manuscript is now a Book's entry surface, so it says which Book it belongs to exactly as the
  // overview does — a window is identified by the Book it holds, not by the surface it happens to show.
  content.dataset['bookId'] = initialWindow.bookId;
  const isDocument = productionDocument !== undefined;
  // 显示已修改标识 (Issue #1411): a per-viewer choice, shown by default.
  const APPLIED_MARKS_KEY = 'ai7.applied-marks';
  let appliedMarksShown = true;
  try { appliedMarksShown = globalThis.localStorage?.getItem(APPLIED_MARKS_KEY) !== 'hidden'; } catch { appliedMarksShown = true; }
  content.dataset['appliedMarks'] = appliedMarksShown ? 'shown' : 'hidden';
  if (productionDocument !== undefined) {
    // A derivative document of the Book's 稿件 (Issue #1403), never one of 交付物.
    content.dataset['manuscriptKind'] = 'derivative';
    content.dataset['documentId'] = productionDocument.document.documentId;
    content.dataset['documentTypeId'] = productionDocument.typeId;
  }
  const toolbar = element('header', 'editor-toolbar');
  const title = element('div');
  // A document names its version as its own ledger numbers it (`版本 N`), never the block store's revision label — the
  // version its text stands on now, so an edit says the text moved past it as soon as it is written.
  const versionOf = (windowNow: ManuscriptWindowProjection): string | undefined =>
    productionDocument === undefined ? undefined : documentStanding(productionDocument.document, windowNow.workingDigest).current?.label;
  const revisionWords = (windowNow: ManuscriptWindowProjection): string => {
    if (!isDocument) return technicalWords(`修订版 ${windowNow.revisionLabel.replace(/^r/u, '')}`, '当前稿件');
    if (!technicalLayerVisible) return '当前衍生稿件';
    const label = versionOf(windowNow);
    return label === undefined ? DOCUMENT_CHANGED_SINCE_VERSION : `${DOCUMENT_CURRENT_VERSION} ${label}`;
  };
  const positionWords = (windowNow: ManuscriptWindowProjection): string => {
    const block = windowNow.blocks.find((candidate) => candidate.blockId === windowNow.focusBlockId) ?? windowNow.blocks[0];
    if (block === undefined) return windowNow.position.label;
    return returnChipPlace(windowNow.position.structureLabel, block.position);
  };
  // A document's title says its type and its name, and is renamed in place (Issue #1404): the editor never leaves the text.
  const titleHeading = element('h2', 'document-title-heading');
  const headingWords = (name: string): string => productionDocument === undefined ? '稿件'
    : technicalLayerVisible ? `${name} · ${versionOf(initialWindow) ?? productionDocument.document.versions[0]?.label ?? ''}` : name;
  if (productionDocument !== undefined) {
    titleHeading.textContent = headingWords(productionDocument.document.title);
    const titleRow = element('div', 'document-title-row');
    const badge = element('span', 'document-type-badge', `[${productionDocument.typeLabel}]`);
    const rename = button('重命名', 'quiet', () => beginRename());
    rename.dataset['documentAction'] = 'rename';
    rename.setAttribute('aria-label', `重命名：${productionDocument.document.title}`);
    titleRow.append(badge, titleHeading, rename);
    title.append(titleRow);
    const beginRename = (): void => {
      if (titleRow.querySelector('.document-title-input') !== null) return;
      const input = element('input', 'document-title-input');
      input.type = 'text';
      input.maxLength = 80;
      input.value = productionDocument.document.title;
      input.setAttribute('aria-label', '稿件题目');
      const save = button('保存', 'secondary', () => void commitRename());
      save.dataset['documentAction'] = 'confirmRename';
      const cancel = button('取消', 'quiet', () => endRename());
      cancel.dataset['documentAction'] = 'cancelRename';
      const endRename = (): void => {
        input.remove(); save.remove(); cancel.remove();
        titleHeading.hidden = false;
        rename.hidden = false;
        rename.focus();
      };
      const commitRename = async (): Promise<void> => {
        const next = input.value.trim();
        if (next === '') {
          setStatus('稿件题目不能为空。', 'error');
          input.focus();
          return;
        }
        if (next === productionDocument.document.title) { endRename(); return; }
        input.disabled = save.disabled = cancel.disabled = true;
        try {
          const result = await api.renameProductionDocument({ documentId: productionDocument.document.documentId, title: next });
          if (destroyed) return;
          const renamed = result.document?.title ?? next;
          // Only the name moves: the text, its caret, its scroll and its open cards stay as they are.
          productionDocument.document = { ...productionDocument.document, title: renamed };
          titleHeading.textContent = headingWords(renamed);
          rename.setAttribute('aria-label', `重命名：${renamed}`);
          switcher?.renamed(result.documents);
          endRename();
          setStatus('稿件题目已保存', 'success');
        } catch (error) {
          input.disabled = save.disabled = cancel.disabled = false;
          setStatus(rendererErrorMessage(error, '题目无法保存'), 'error');
          input.focus();
        }
      };
      input.addEventListener('keydown', (event) => {
        if (event.isComposing) return;
        if (event.key === 'Enter') { event.preventDefault(); void commitRename(); }
        else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); endRename(); }
      });
      titleHeading.hidden = true;
      rename.hidden = true;
      titleHeading.after(input, save, cancel);
      input.focus();
      input.setSelectionRange(0, input.value.length);
    };
  }
  const meta = element('div', 'editor-meta');
  const position = element('span', 'editor-position', positionWords(initialWindow));
  position.setAttribute('title', initialWindow.position.structureLabel ?? positionWords(initialWindow));
  const revision = element('span', 'editor-revision', revisionWords(initialWindow));
  const journal = element('span', undefined, `修订日志序号 ${initialWindow.journalSequence}`);
  journal.dataset['editorTechnical'] = 'true';
  const recoveredState = element('strong', 'recovered-state-marker', '当前为恢复的工作状态');
  recoveredState.hidden = initialWindow.recoveredStateReview === null;
  // The toolbar's left side says where the reader is and how long the text is (Issue #1413 cluster 2).
  const wordCountWords = (windowNow: ManuscriptWindowProjection): string => `${windowNow.position.totalCharacters.toLocaleString('zh-CN')} 字`;
  const wordCount = element('span', 'editor-word-count', wordCountWords(initialWindow));
  meta.append(revision, position, wordCount, recoveredState);
  // 回到<位置> (Issue #423, S77a; TASK-045): the way back a jump left, in the context header until it is used.
  const chipHost = element('div', 'return-chip-host');
  chipHost.hidden = true;
  title.append(meta);
  const undo = button('撤销', 'quiet', () => void runHistory('undo'));
  const redo = button('重做', 'quiet', () => void runHistory('redo'));
  for (const [control, label, symbol, shortcut] of [[undo, '撤销', 'i-undo', shortcutHint('edit.undo') ?? 'Ctrl+Z'], [redo, '重做', 'i-redo', shortcutHint('edit.redo') ?? 'Ctrl+Shift+Z']] as const) {
    control.replaceChildren(icon(symbol));
    control.setAttribute('aria-label', label);
    control.title = `${label}（${shortcut}）`;
    control.classList.add('editor-history-icon');
  }
  undo.append('撤销上一步');
  undo.setAttribute('aria-label', '撤销上一步');
  undo.classList.add('editor-history-undo');
  const paragraphStyle = element('select');
  paragraphStyle.setAttribute('aria-label', '段落样式');
  for (const [value, label] of [['paragraph', '正文'], ['title', '书名标题'], ...Array.from({ length: 6 }, (_, i) => [`heading-${i + 1}`, `${i + 1} 级标题`])]) {
    const option = element('option', undefined, label);
    option.value = value!;
    paragraphStyle.append(option);
  }
  paragraphStyle.addEventListener('change', () => {
    const value = paragraphStyle.value;
    editor?.setBlockStyle(value.startsWith('heading-') ? 'heading' : value === 'title' ? 'title' : 'paragraph',
      value.startsWith('heading-') ? Number(value.slice(8)) : value === 'title' ? 1 : null);
    editor?.focus();
  });
  const retryAuthoritativeRefreshButton = button(technicalWords('重试权威刷新', '重新打开稿件'), 'quiet', () => void retryAuthoritativeRefresh());
  retryAuthoritativeRefreshButton.hidden = true;
  // Leaving for 审阅 is leaving the manuscript too: local edits are settled and the position is taken
  // first, exactly as for 分析. A Mark Card's 查看任务 leaves the same way, for its Review Run and finding.
  const leaveForReview = async (focus: ReviewFocus | null): Promise<boolean> => {
    setStatus('正在保存并打开审阅…', 'busy');
    try {
      if (!(await settleLocalEdit())) return false;
      await rememberEntryPosition();
      if (destroyed) return false;
      renderBookReview(currentWindow.bookId, bookTitle, focus);
      return true;
    } catch (error) {
      setStatus(rendererErrorMessage(error, '无法打开审阅。'), 'error');
      return false;
    }
  };
  // 解决冲突… leaves the manuscript for 稿件冲突 (Issue #57): local edits are settled and the position taken
  // first, so the comparison reads the durable text and 返回稿件 comes back to where the editor was.
  const leaveForConflict = async (markId: string): Promise<void> => {
    setStatus('正在保存并打开稿件冲突…', 'busy');
    try {
      if (!(await settleLocalEdit())) return;
      await rememberEntryPosition();
      if (destroyed) return;
      renderProposalConflict({ bookId: currentWindow.bookId, manuscriptId: currentWindow.manuscriptId, branchId: currentWindow.branchId, markId, onDocument: isDocument }, bookTitle);
    } catch (error) {
      setStatus(rendererErrorMessage(error, '无法打开稿件冲突。'), 'error');
    }
  };
  // The sidebar owns page navigation. The save menu can still reach the Book's deliverables.
  const leaveForDeliverables = async (): Promise<void> => {
    try {
      if (!(await settleLocalEdit())) return;
      await rememberEntryPosition();
      if (!destroyed) renderBookDeliverables(currentWindow.bookId, bookTitle);
    } catch (error) { setStatus(rendererErrorMessage(error, '无法打开交付物。'), 'error'); }
  };
  const toolbarActions = element('div', 'button-row');
  if (recoveryAttentionId) {
    const recovery = button('返回恢复待确认', 'secondary', async () => {
      setStatus('正在返回稿件恢复比较…', 'busy');
      try {
        await returnToRecoveryComparison(recoveryAttentionId);
      } catch (error) {
        setStatus(rendererErrorMessage(error, '无法返回恢复比较。'), 'error');
      }
    });
    recovery.dataset['recoveryReturn'] = recoveryAttentionId;
    toolbarActions.append(recovery);
  }
  // 保存为版本 (Issue #415): a document's working text becomes its next version; the manuscript's milestones stay its own.
  const saveVersion = button(DOCUMENT_ACTION_LABELS.saveVersion, 'secondary', () => void saveDocumentVersion());
  saveVersion.dataset['documentAction'] = 'saveVersion';
  const taskOnDocument = button('发起任务', 'primary', async () => {
    if (productionDocument === undefined || !(await settleLocalEdit())) return;
    try {
      const saved = await api.saveProductionDocumentVersion({ documentId: currentWindow.manuscriptId, branchId: currentWindow.branchId });
      const version = saved.document?.versions[0];
      if (version === undefined) throw new Error('无法固定稿件版本。');
      taskDrawer.openComposer({ bookId: currentWindow.bookId, bookTitle, origin: 'composer-deliverable', manuscript: null, ranges: [], outcomeClass: 'writing',
        deliverable: { manuscriptId: currentWindow.manuscriptId, branchId: currentWindow.branchId, revisionId: version.revisionId,
          label: `稿件 · ${productionDocument.typeLabel} · ${productionDocument.document.title} · ${version.label}` } }, () => editorHost.querySelector<HTMLElement>('.ProseMirror'));
    } catch (error) { setStatus(rendererErrorMessage(error, '无法发起稿件任务。'), 'error'); }
  });
  taskOnDocument.dataset['documentAction'] = 'start-task';
  toolbarActions.classList.add('editor-edit-actions');
  // Present the existing mode and auto-apply settings as one choice.
  let autoApplyRevisions = getAutoApplyEditorRevisions();
  const directEditKey = 'ai7.editor.directEditMode';
  let initialInputMode: EditorInputMode = DEFAULT_EDITOR_INPUT_MODE;
  try { if (globalThis.localStorage?.getItem(directEditKey) === 'true') initialInputMode = 'direct-edit'; } catch { /* Use the default when storage is unavailable. */ }
  const inputMenu = element('details', 'edit-method-menu');
  const inputModeToggle = element('summary', 'btn secondary editor-input-mode-toggle');
  inputModeToggle.dataset['editorInputModeToggle'] = 'true';
  inputModeToggle.setAttribute('aria-haspopup', 'true');
  const paintInputMode = (mode: EditorInputMode): void => {
    const choice = editMethod(mode, autoApplyRevisions);
    inputModeToggle.textContent = `${choice.title} ▾`;
    inputModeToggle.title = `改稿方式：${choice.description}`;
    inputModeToggle.setAttribute('aria-label', `改稿方式：${choice.title}`);
    inputModeToggle.dataset['inputMode'] = mode;
    inputModeToggle.dataset['autoApply'] = String(autoApplyRevisions);
    content.dataset['inputMode'] = mode;
    for (const item of inputMenu.querySelectorAll<HTMLElement>('[data-edit-method]')) {
      item.setAttribute('aria-checked', String(item.dataset['editMethod'] === choice.value));
    }
  };
  const choices = EDIT_METHODS.map((choice) => {
    const item = button('', 'quiet', () => {
      const returnFocus = document.activeElement === item;
      const close = (): void => { inputMenu.open = false; if (returnFocus) inputModeToggle.focus(); };
      if (editor !== undefined && editMethod(editor.inputMode(), autoApplyRevisions).value === choice.value) { close(); return; }
      const apply = (): void => {
        if (editor === undefined) return;
        if (choice.autoApply !== null) {
          autoApplyRevisions = choice.autoApply;
          setAutoApplyEditorRevisions(autoApplyRevisions);
        }
        editor.setInputMode(choice.mode);
        try { globalThis.localStorage?.setItem(directEditKey, String(choice.mode === 'direct-edit')); } catch { /* The choice still applies to this editor. */ }
        paintInputMode(editor.inputMode());
        setStatus(choice.value === 'confirm' ? INPUT_MODE_CONFIRM_CHANGED : INPUT_MODE_CHANGED[choice.mode], 'success');
        close();
      };
      if (choice.autoApply === null && !dirty && !saving && !retryRequired) apply();
      else void editor?.flush().then(apply);
    });
    item.dataset['editMethod'] = choice.value;
    item.setAttribute('role', 'menuitemradio');
    item.append(element('strong', undefined, choice.title), element('span', undefined, choice.description));
    return item;
  });
  const methodPanel = menuPanel(...choices);
  methodPanel.setAttribute('role', 'menu');
  methodPanel.setAttribute('aria-label', '改稿方式');
  inputMenu.append(inputModeToggle, methodPanel);
  paintInputMode(initialInputMode);
  const scopedAiEditEntry = button('让 AI 修改…', 'secondary', () => editorialMarks?.composeScopedAiEdit());
  scopedAiEditEntry.dataset['scopedAiEditEntry'] = 'true';
  toolbarActions.append(inputMenu, paragraphStyle, scopedAiEditEntry, ...(isDocument ? [saveVersion, taskOnDocument] : []), undo, redo, retryAuthoritativeRefreshButton);
  toolbar.append(title, toolbarActions);
  // 本书稿件 (Issue #1403): the manuscript and every derivative document of the Book, and 新建 / 导入衍生稿件, above the editor.
  let switcher: ManuscriptSwitcher | undefined;
  const leaveFor = async (open: () => Promise<void>): Promise<void> => {
    if (!(await settleLocalEdit())) return;
    await rememberEntryPosition();
    if (!destroyed) await open();
  };

  const workspace = element('div', 'editor-workspace');
  const navigator = element('aside', 'manuscript-navigator');
  navigator.setAttribute('aria-label', '稿件导航与查找');

  // 大纲 (Issue #1409): the whole Book's headings at the panel's full height, its own filter, the chapter being read marked.
  const outlineSection = element('section', 'navigator-section outline-section');
  outlineSection.append(element('h3', 'navigator-heading', '结构导航'));
  const outlineFilter = element('input', 'outline-filter-input');
  outlineFilter.type = 'search';
  outlineFilter.placeholder = '筛选章节标题…';
  outlineFilter.setAttribute('aria-label', '筛选章节标题');
  const outlineList = element('div', 'outline-list');
  let railProjection: ManuscriptRailProjection | undefined;
  outlineList.setAttribute('role', 'list');
  outlineList.setAttribute('aria-label', '章节');
  const outlineEmpty = element('p', 'field-note outline-empty', OUTLINE_EMPTY_LINE);
  outlineEmpty.hidden = true;
  const chapterReview = isDocument ? undefined : mountChapterReview(outlineSection,
    blockId => void navigate({ kind: 'block', blockId }), async (review, change, level) => {
      if (!editor || editor.protection()?.readOnly != null || options.interrupted() || !(await settleLocalEdit()) || !editor) return;
      const input = chapterStyleInput(review, change, level, editor.currentWindow());
      if (!input) { setStatus(STALE_CHAPTERS, 'error'); return; }
      const saved = await runAuthoritativeMutation(async () => {
        const receipt = await sendJournalEdit(api, input, input);
        return { revisionId: receipt.baseRevisionId, journalSequence: receipt.sequence, workingDigest: receipt.resultingWorkingDigest,
          completionLabel: '已调整标题层级，正文和标记位置保持不变。' };
      }, async result => {
        chapterReview?.applied(review, change, result);
        await loadOutline(true);
        await refreshSectionLocks();
        editorialMarks?.refreshComments();
        manuscriptRail?.refresh();
      });
      if (saved) setStatus(saved.completionLabel, 'success');
    });
  outlineSection.append(outlineFilter, outlineList, outlineEmpty);

  // 查找 and 替换 (Issue #1409): the find field with its count and ↑/↓, the replacement right below it, and two one-click actions.
  const searchSection = element('section', 'navigator-section search-section');
  searchSection.append(element('h3', 'navigator-heading', '全稿查找与替换'));
  const searchInput = element('input');
  searchInput.id = 'manuscript-search';
  searchInput.type = 'search';
  searchInput.placeholder = '查找稿件文字';
  searchInput.setAttribute('aria-label', '查找文字');
  const matchPosition = element('span', 'search-match-position');
  matchPosition.setAttribute('aria-live', 'polite');
  const previousMatch = button('↑', 'quiet', () => void stepMatch(-1));
  previousMatch.dataset['searchAction'] = 'prev-match';
  previousMatch.setAttribute('aria-label', '上一处匹配');
  previousMatch.title = '上一处（Shift+Enter）';
  const nextMatch = button('↓', 'quiet', () => void stepMatch(1));
  nextMatch.dataset['searchAction'] = 'next-match';
  nextMatch.setAttribute('aria-label', '下一处匹配');
  nextMatch.title = '下一处（Enter）';
  const findRow = element('div', 'search-find-row');
  findRow.append(searchInput, matchPosition, previousMatch, nextMatch);
  const replacementLabel = element('label', 'visually-hidden', '替换为');
  replacementLabel.htmlFor = 'manuscript-replacement';
  const replacementInput = element('input');
  replacementInput.id = 'manuscript-replacement';
  replacementInput.placeholder = '替换为…';
  const replaceRow = element('div', 'search-replace-row');
  replaceRow.append(replacementLabel, replacementInput);
  const searchButton = button('查找全稿', 'secondary', () => void runSearch());
  const cancelJob = button('取消当前操作', 'quiet', () => void cancelActiveServiceJob());
  cancelJob.hidden = true;
  const replaceCurrentButton = button('替换当前处', 'secondary', () => void replaceCurrent());
  replaceCurrentButton.dataset['replaceAction'] = 'current';
  const replaceAllButton = button(replaceAllLabel(null), 'primary', () => void replaceAll());
  replaceAllButton.dataset['replaceAction'] = 'all';
  const searchActions = element('div', 'button-row');
  searchActions.append(searchButton, replaceCurrentButton, replaceAllButton, cancelJob);
  const searchSummary = element('p', 'field-note', '查找范围：全稿。');
  searchSummary.setAttribute('aria-live', 'polite');
  const exclusionSummary = element(
    'p',
    'field-note replacement-exclusion-summary',
    '已排除 0 处。',
  );
  exclusionSummary.id = 'replacement-exclusion-summary';
  exclusionSummary.hidden = true;
  exclusionSummary.setAttribute('aria-live', 'polite');
  const searchResults = element('div', 'search-results');
  const resultPaging = element('div', 'button-row');
  const previousResults = button('上一组结果', 'quiet', () => void loadSearchResults(searchPage?.previousCursor ?? null, undefined, 'previous'));
  const nextResults = button('下一组结果', 'quiet', () => void loadSearchResults(searchPage?.nextCursor ?? null, undefined, 'next'));
  const returnFromSearch = button('返回查找前位置', 'quiet', () => void returnToSearchPosition());
  previousResults.hidden = true;
  nextResults.hidden = true;
  returnFromSearch.hidden = true;
  resultPaging.append(previousResults, nextResults, returnFromSearch);
  const replacementReview = element('section', 'replacement-review');
  replacementReview.hidden = true;
  // Everything about the results scrolls together under the fields and their buttons, so a short window never squeezes the
  // matches out (Issue #1958).
  const searchOutcome = element('div', 'search-outcome');
  searchOutcome.append(searchSummary, exclusionSummary, searchResults, resultPaging, replacementReview);
  searchSection.append(findRow, replaceRow, searchActions, searchOutcome);

  // 保存为里程碑版本 (V2-UX-MILE-003; Issue #1410 item 21): 标签, the purpose cards — the four frozen purposes and
  // 自行输入, which asks for the editor's own words — and an optional 说明. 阶段留档 is chosen to begin with and an empty
  // 标签 saves under a generated name, so opening the form and pressing 保存里程碑版本 is one step; every field stays
  // editable. A purpose states the next use only and grants nothing (MILE-009).
  const milestoneSection = element('details', 'navigator-section milestone-section');
  const milestoneSummary = element('summary', undefined, SAVE_MENU_WORDS.milestone);
  const milestoneLabel = element('label', undefined, MILESTONE_FORM_WORDS.label);
  milestoneLabel.htmlFor = 'milestone-label';
  const milestoneName = element('input');
  milestoneName.id = 'milestone-label';
  milestoneName.maxLength = 80;
  const purposeOptions = element('fieldset', 'milestone-purpose-options');
  purposeOptions.append(element('legend', undefined, `${MILESTONE_FORM_WORDS.purpose} · ${MILESTONE_PURPOSE_NOTE}`));
  const purposeRadios = MILESTONE_PURPOSE_KINDS.map((kind) => {
    const option = element('label', 'milestone-purpose-option');
    option.dataset['purposeKind'] = kind;
    const radio = element('input');
    radio.type = 'radio';
    radio.name = 'milestone-purpose';
    radio.value = kind;
    radio.checked = kind === DEFAULT_MILESTONE_PURPOSE;
    option.append(radio, element('span', undefined, MILESTONE_PURPOSE_LABELS[kind]));
    purposeOptions.append(option);
    return radio;
  });
  const customPurposeLabel = element('label', undefined, MILESTONE_FORM_WORDS.customPurpose);
  customPurposeLabel.htmlFor = 'milestone-purpose-custom';
  const customPurpose = element('input');
  customPurpose.id = 'milestone-purpose-custom';
  customPurpose.maxLength = 120;
  const noteLabel = element('label', undefined, MILESTONE_FORM_WORDS.note);
  noteLabel.htmlFor = 'milestone-note';
  const note = element('input');
  note.id = 'milestone-note';
  note.maxLength = 500;
  const milestoneButton = button(MILESTONE_FORM_WORDS.save, 'secondary', () => void saveMilestone());
  const milestoneReason = element('span', 'milestone-save-reason');
  milestoneReason.id = 'milestone-save-reason';
  milestoneButton.setAttribute('aria-label', milestoneButton.textContent ?? '');
  milestoneButton.setAttribute('aria-describedby', milestoneReason.id);
  const milestoneReasonLabel = element('span');
  const milestoneReasonPrefix = element('span');
  milestoneReasonLabel.append(milestoneReasonPrefix, milestoneReason);
  milestoneButton.append(milestoneReasonLabel);
  const chosenPurpose = (): MilestonePurposeKind | null => {
    const checked = purposeRadios.find((radio) => radio.checked);
    return checked === undefined ? null : checked.value as MilestonePurposeKind;
  };
  // An empty 标签 takes the purpose and the minute it is saved, e.g. 「阶段留档 · 2026-11-08 14:05」.
  const milestoneLabelValue = (): string => {
    const typed = milestoneName.value.trim();
    if (typed.length > 0) return milestoneName.value;
    const purpose = chosenPurpose();
    const words = purpose === null ? MILESTONE_PURPOSE_LABELS[DEFAULT_MILESTONE_PURPOSE]
      : purpose === 'custom' && customPurpose.value.trim().length > 0 ? customPurpose.value.trim().slice(0, 40) : MILESTONE_PURPOSE_LABELS[purpose];
    return defaultMilestoneLabel(words, new Date());
  };
  const milestoneBlockers = (): string[] =>
    milestoneFormBlockers({ label: milestoneLabelValue(), purposeKind: chosenPurpose(), customWords: customPurpose.value });
  // Whether the form is complete, and why not; it reads nothing and writes nothing.
  const syncMilestoneForm = (busy: boolean): void => {
    const custom = chosenPurpose() === 'custom';
    customPurposeLabel.hidden = !custom;
    customPurpose.hidden = !custom;
    const reason = milestoneSaveReason(milestoneBlockers());
    milestoneReason.textContent = reason ?? '';
    milestoneReason.hidden = reason === null;
    milestoneReasonLabel.hidden = reason === null;
    milestoneReasonPrefix.textContent = reason === null ? '' : ' · ';
    milestoneButton.disabled = busy || reason !== null;
    milestoneName.placeholder = milestoneLabelValue();
  };
  // Each milestone starts again from 阶段留档 and a generated 标签.
  const resetMilestoneForm = (busy: boolean): void => {
    milestoneName.value = '';
    for (const radio of purposeRadios) radio.checked = radio.value === DEFAULT_MILESTONE_PURPOSE;
    customPurpose.value = '';
    note.value = '';
    syncMilestoneForm(busy);
  };
  syncMilestoneForm(false);
  milestoneSection.append(
    milestoneSummary,
    milestoneLabel,
    milestoneName,
    purposeOptions,
    customPurposeLabel,
    customPurpose,
    noteLabel,
    note,
    milestoneButton,
  );
  const navigationModes = element('div', 'filter-choices navigation-modes');
  const outlineMode = button('大纲', 'quiet', () => showNavigationMode('outline'));
  const findMode = button('查找', 'quiet', () => showNavigationMode('find'));
  const replaceMode = button('替换', 'quiet', () => showNavigationMode('replace'));
  navigationModes.setAttribute('aria-label', '导航模式');
  navigationModes.append(outlineMode, findMode, replaceMode);
  const legend = element('div', 'navigation-legend');
  for (const [kind, label] of [['change-suggestion', '修改建议'], ['annotation', '批注'], ['editor-note', '备注']] as const) {
    const item = element('span', undefined, label);
    item.dataset['legendKind'] = kind;
    legend.append(item);
  }
  const navigationFooter = element('footer', 'navigation-footer', '按章节或标记回到原文。');
  navigator.append(navigationModes, outlineSection, searchSection, legend, navigationFooter);
  outlineFilter.addEventListener('input', () => { outlineCursor = -1; paintOutline(); });
  // Enter moves between the chapters the filter leaves (Shift+Enter back); it never starts a whole-manuscript search.
  outlineFilter.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    void stepOutline(event.shiftKey ? -1 : 1);
  });
  let navigationMode: 'outline' | 'find' | 'replace' = 'outline';
  function showNavigationMode(mode: typeof navigationMode): void {
    navigationMode = mode;
    for (const [control, active] of [[outlineMode, 'outline'], [findMode, 'find'], [replaceMode, 'replace']] as const) {
      control.setAttribute('aria-pressed', String(mode === active));
    }
    outlineSection.hidden = mode !== 'outline';
    searchSection.hidden = mode === 'outline';
    searchSection.dataset['mode'] = mode;
    replaceRow.hidden = replaceCurrentButton.hidden = replaceAllButton.hidden = mode !== 'replace';
    // 纳入替换 belongs to 替换 only: 查找 shows the matches alone.
    for (const inclusion of searchResults.querySelectorAll<HTMLElement>('.match-inclusion')) inclusion.hidden = mode !== 'replace';
    updateExclusionSummary();
    if (mode === 'outline') { paintOutline(); revealCurrentChapter(); }
  }
  const saveMenu = isDocument ? undefined : createSaveMenu(milestoneSection, () => void startNewVersionImport(initialWindow.bookId), () => void leaveForDeliverables());
  const exportRoot = element('aside', 'manuscript-export-slot'); content.append(exportRoot);
  const manuscriptExport = mountManuscriptExport({ root: exportRoot, bookId: initialWindow.bookId, api,
    setStatus, errorMessage: rendererErrorMessage, beforeExport: () => settleLocalEdit(), onChanged: () => undefined, openerOf: () => null });
  const exportMenu = manuscriptExport.menu(() => isDocument ? { kind: 'document', documentId: currentWindow.manuscriptId, revisionId: currentWindow.revisionId } : { kind: 'current' }, null);
  // 导出审阅报告（.docx） beside the manuscript's formats (Issue #1430), offered once the Book's review has findings.
  if (!isDocument) {
    let hasFindings = false;
    const reportButton = reviewReportExportButton({ api, bookId: initialWindow.bookId, enabled: () => hasFindings, setStatus, errorMessage: rendererErrorMessage,
      inMenu: true, beforeExport: () => settleLocalEdit(), onStart: () => { if (exportMenu instanceof HTMLDetailsElement) exportMenu.open = false; } });
    exportMenu.querySelector('.export-menu-options')?.before(reportButton);
    exportMenu.addEventListener('toggle', () => {
      if (!(exportMenu instanceof HTMLDetailsElement) || !exportMenu.open) return;
      void api.inspectReviewWorkspace({ reviewRunId: null }).then((workspace) => {
        hasFindings = workspace.runs.some((run) => run.findingCounts.must + run.findingCounts.should + run.findingCounts.note > 0);
        reportButton.disabled = !hasFindings;
      }).catch(() => { hasFindings = false; reportButton.disabled = true; });
    });
  }
  const analysisPanel = element('aside', 'manuscript-navigator paragraph-analysis-panel');
  analysisPanel.id = 'paragraph-analysis-panel';
  analysisPanel.setAttribute('aria-label', PARAGRAPH_ANALYSIS_WORDS.title);
  analysisPanel.hidden = true;
  // The outline and the search are one 导航 panel, opened on demand beside the manuscript and
  // closed by default, so the manuscript stays the central object (V2-UX-ED-015).
  navigator.id = 'manuscript-navigation-panel';
  navigator.hidden = true;

  const manuscript = element('main', 'manuscript-surface');
  const editorWindow = element('section', 'editor-window');
  const editorHost = element('div');
  editorWindow.append(editorHost);
  // A note block's 「引自第 X 段」 goes to the paragraph that refers to it (Issue #1204).
  const followNoteReference = async (blockId: string): Promise<void> => {
    // The note is visible before its arrival frames settle; an immediate explicit return must wait for them.
    while (edgeNavigation) {
      await navigationIdle;
      if (destroyed) return;
    }
    if (!destroyed) await navigate({ kind: 'block', blockId });
  };
  editorHost.addEventListener('click', (event) => {
    const reference = (event.target as Element | null)?.closest<HTMLElement>('[data-note-reference]')?.dataset['noteReference'];
    if (reference !== undefined) void followNoteReference(reference);
  });
  editorHost.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const reference = (event.target as Element | null)?.closest<HTMLElement>('[data-note-reference]')?.dataset['noteReference'];
    if (reference !== undefined) { event.preventDefault(); void followNoteReference(reference); }
  });
  const previousWindow = button('向前浏览', 'quiet', () => void navigateCursor('previous'));
  const nextWindow = button('向后浏览', 'quiet', () => void navigateCursor('next'));
  const windowActions = element('nav', 'window-actions');
  windowActions.setAttribute('aria-label', '稿件窗口');
  windowActions.append(previousWindow, nextWindow);
  const localThumb = element('div', 'local-thumb');
  localThumb.setAttribute('aria-hidden', 'true');
  // What was settled with the author: the editor's own typing is told once, and a write AI7 was refused asks here (Issue #1935).
  const agreedPlaces = isDocument ? null : mountAgreedPlaces({ api, bookId: initialWindow.bookId, branchId: initialWindow.branchId, setStatus, errorMessage: rendererErrorMessage,
    focusEditor: () => editorHost.querySelector<HTMLElement>('.ProseMirror')?.focus({ preventScroll: true }) });
  /** The last write of the manuscript was refused because its place was settled. */
  let refusedAsAgreed = false;
  const caretBlock = (): string | null => {
    const at = document.getSelection()?.anchorNode, node = at instanceof Element ? at : at?.parentElement;
    return node != null && editorHost.contains(node) ? node.closest<HTMLElement>('[data-block-id]')?.dataset['blockId'] ?? null : null;
  };
  const followCaret = (): void => { const blockId = caretBlock(); if (blockId !== null) agreedPlaces?.moved(blockId); };
  manuscript.append(editorWindow, localThumb, windowActions);
  if (agreedPlaces !== null) {
    // Below the text and in its flow: it neither covers the words nor moves the line the editor is reading.
    manuscript.append(agreedPlaces.element);
    editorHost.addEventListener('input', () => { const blockId = caretBlock(); if (blockId !== null) agreedPlaces.typed(blockId); });
    document.addEventListener('selectionchange', followCaret);
  }
  const updateScrollChrome = (): void => {
    const overflow = editorWindow.scrollHeight - editorWindow.clientHeight;
    previousWindow.hidden = currentWindow.previousCursor === null || (overflow > 0 && editorWindow.scrollTop > 24);
    nextWindow.hidden = currentWindow.nextCursor === null || (overflow > 0 && editorWindow.scrollTop < overflow - 24);
    localThumb.hidden = overflow <= 0;
    if (overflow > 0) {
      const height = Math.max(24, editorWindow.clientHeight ** 2 / editorWindow.scrollHeight);
      localThumb.style.height = `${height}px`;
      localThumb.style.transform = `translateY(${Math.max(0, Math.min(1, editorWindow.scrollTop / overflow)) * (editorWindow.clientHeight - height)}px)`;
    }
  };

  // The right edge (editor-surfaces §1 右缘一列): three entries and the one persistent whole-manuscript
  // control. The rail stays visible while the panel is closed; the pane's own scrollbar shows only
  // while it scrolls, so two scrollbars never stand side by side (V2-UX-ED-059).
  const edge = element('aside', 'editor-edge');
  edge.setAttribute('aria-label', '稿件导航');
  const navigationEntry = button('目录', 'quiet', () => setNavigationOpen(navigator.hidden === true));
  navigationEntry.dataset['edgeEntry'] = 'navigation';
  navigationEntry.setAttribute('aria-controls', navigator.id);
  navigationEntry.setAttribute('aria-expanded', 'false');
  navigationEntry.dataset['shortcutCommand'] = 'search.find';
  navigationEntry.dataset['shortcutBase'] = '正文目录与全稿查找';
  navigationEntry.title = `正文目录与全稿查找（${shortcutHint('search.find') ?? ''}）`;
  let localParagraphPanel: ReturnType<typeof mountParagraphAnalysis> | undefined;
  let analysisPositionSource: 'caret' | 'scroll' = 'caret';
  const analysisEntry = button('分析', 'quiet', () => localParagraphPanel?.toggle());
  analysisEntry.dataset['edgeEntry'] = 'analysis';
  analysisEntry.title = PARAGRAPH_ANALYSIS_WORDS.entry;
  // 任务 (Issue #423, S77a; TASK-044): the Book's 任务 panel in the side slot, and closed again from here.
  // Opening the panel temporarily replaces the 批注栏 through the drawer's onOpen → closeSupportingPanel; closing it restores it.
  const tasksEntry = button('任务', 'quiet', () => {
    const showing = taskDrawer.view();
    if (showing?.kind === 'panel' && showing.bookId === initialWindow.bookId) {
      taskDrawer.close(true);
      return;
    }
    taskDrawer.openPanel(initialWindow.bookId, () => tasksEntry);
  });
  tasksEntry.dataset['edgeEntry'] = 'tasks';
  tasksEntry.setAttribute('aria-controls', 'task-drawer');
  tasksEntry.dataset['shortcutCommand'] = 'view.openTasks';
  tasksEntry.dataset['shortcutBase'] = '这本书的任务';
  tasksEntry.title = `这本书的任务（${shortcutHint('view.openTasks') ?? ''}）`;
  const commentsPane = element('aside', 'manuscript-comments-pane');
  commentsPane.id = 'manuscript-comments-pane';
  commentsPane.setAttribute('aria-label', '批注栏');
  const commentsKey = `ai7.comments-pane.${initialWindow.bookId}`;
  const rightColumn = createRightColumn(globalThis.localStorage?.getItem(commentsKey) === 'true');
  const applyCommentsState = (): void => {
    const open = rightColumn.commentsVisible();
    if (commentsPane.hidden === open) columnMeasure?.beforeColumnChange();
    commentsPane.hidden = !open;
    const active = rightColumn.state().commentsReplacedBy;
    navigator.hidden = active !== 'navigation';
    analysisPanel.hidden = active !== 'analysis';
    navigationEntry.setAttribute('aria-expanded', String(active === 'navigation'));
    analysisEntry.setAttribute('aria-expanded', String(active === 'analysis'));
    workspace.dataset['navigation'] = active === 'navigation' ? 'open' : 'closed';
    workbench?.columnShows(active === 'workbench' ? 'workbench' : active === 'navigation' ? 'outline' : open ? 'comments' : null);
    taskDrawer.setColumnVisible(!rightColumn.suspended('drawer'));
    commentsEntry.setAttribute('aria-expanded', String(open));
    options.contextView.querySelector('[data-view-command="toggle-comments"]')?.setAttribute('aria-pressed', String(open));
  };
  const commentsEntry = button('批注', 'quiet', () => setCommentsOpen(!rightColumn.commentsVisible()));
  commentsEntry.dataset['edgeEntry'] = 'comments';
  commentsEntry.dataset['shortcutCommand'] = 'view.comments';
  commentsEntry.dataset['shortcutBase'] = '批注栏';
  commentsEntry.title = `批注栏（${shortcutHint('view.comments') ?? ''}）`;
  commentsEntry.setAttribute('aria-controls', commentsPane.id);
  const commentsFocusOff = focusMode.subscribe(() => editorialMarks?.refreshComments());
  const commentsHeading = element('header', 'manuscript-comments-heading');
  const commentsClose = button('×', 'quiet', () => { setCommentsOpen(false); commentsEntry.focus(); });
  commentsClose.setAttribute('aria-label', '关闭批注栏');
  commentsClose.title = '关闭批注栏';
  commentsHeading.append(element('strong', undefined, '批注'), commentsClose);
  commentsPane.append(commentsHeading);
  applyCommentsState();
  // The explicit path (the pane's ×, its edge entry, the 视图 command): writes the stored preference, and, on opening,
  // closes the other surfaces. The temporary replace/restore below never writes it.
  function setCommentsOpen(open: boolean, savePreference = true): void {
    rightColumn.setCommentsOpen(open);
    if (savePreference) globalThis.localStorage?.setItem(commentsKey, String(open));
    if (open) { taskDrawer.close(false); localParagraphPanel?.close(); setNavigationOpen(false); }
    applyCommentsState();
    editorialMarks?.refreshComments(open);
  }
  // A pane that comes back reads its cards again: they were not read, or were cleared by a marks change, while it was replaced.
  function switchColumn(change: () => void): void {
    const visible = rightColumn.commentsVisible();
    change();
    applyCommentsState();
    if (rightColumn.commentsVisible() !== visible) editorialMarks?.refreshComments();
  }
  function replaceComments(replacer: RightColumnReplacer): void { switchColumn(() => rightColumn.replaceComments(replacer)); }
  function restoreComments(replacer: RightColumnReplacer): void { switchColumn(() => rightColumn.restoreComments(replacer)); }
  const edgeEntries = element('div', 'edge-entries');
  for (const [entry, id] of [[navigationEntry, 'i-nav'], [analysisEntry, 'i-paragraph-analysis'], [tasksEntry, 'i-task'], [commentsEntry, 'i-comment']] as const) {
    const label = element('span', 'edge-label', entry.textContent ?? '');
    const badge = element('span', 'edge-badge');
    badge.setAttribute('aria-hidden', 'true');
    badge.hidden = true;
    entry.replaceChildren(icon(id), label, badge);
    entry.setAttribute('aria-label', label.textContent ?? '');
    entry.title ||= label.textContent ?? '';
  }
  const updateEdgeName = (entry: HTMLElement): void => {
    const badge = entry.querySelector<HTMLElement>('.edge-badge')!;
    entry.setAttribute('aria-label', `${entry.querySelector('.edge-label')!.textContent}${badge.hidden ? '' : ` · ${badge.dataset['count']}`}`);
  };
  // 审读工作台 (Issue #1886): the one action under the toolbar and the three tabs of the right column. The manuscript's only; a
  // derivative document keeps its own toolbar action and its 批注栏.
  if (!isDocument) {
    workbenchMemory ??= localMemory(globalThis.localStorage);
    const allocation = element('select'); allocation.setAttribute('aria-label', '全面审阅模型分配'); allocation.hidden = true;
    for (const [value, label] of [['single', '统一指定'], ['smart', '智能分配']] as const) {
      const option = element('option', undefined, label); option.value = value; allocation.append(option);
    }
    let choice: import('../shared/runtime-execution-config.js').RuntimeExecutionConfig = {};
    const chooser = createDispatchChooser({ role: 'main-editorial', changed: (config) => { choice = config; applyAllocation(); },
      unread: (problem) => { if (!destroyed) workbench?.store.setModelProblem(problem); } });
    const recipients = element('div'); recipients.append(allocation, chooser.element);
    function applyAllocation(): void {
      if (destroyed || !workbench) return;
      const smart = !allocation.hidden && allocation.value === 'smart';
      chooser.element.hidden = smart;
      const problem = chooser.problem();
      if (smart) workbench.store.setExecution({}, false, async () => {
        await preferences.load();
        return preferences.current['model.reviewTiers'] ?? {};
      });
      else if (problem) workbench.store.setModelProblem(problem);
      else workbench.store.setExecution(choice, false);
    }
    allocation.addEventListener('change', applyAllocation);
    const readDefaults = (): void => {
      allocation.hidden = true; allocation.value = 'single'; chooser.element.hidden = false;
      workbench?.store.setModelProblem('正在读取模型设置。');
      void chooser.read(() => rememberedDispatchChoice('review-run', () => api.getModelServiceSettings(),
        async () => { const notice = await preferences.load(); return { values: preferences.current, notice }; }).then(read => {
          allocation.hidden = read.settings.launchPolicy?.operationalScope !== 'ordinary-production'; return read;
        }), config => { choice = config; applyAllocation(); });
    };
    workbench = mountWorkbench({
      scope: { bookId: initialWindow.bookId, manuscriptId: initialWindow.manuscriptId, branchId: initialWindow.branchId },
      commands: options.workbench?.commands ?? workbenchCommands(api, initialWindow.bookId),
      memory: workbenchMemory,
      chooser: recipients,
      column: {
        showWorkbench: () => { focusMode.leave(); taskDrawer.close(false); localParagraphPanel?.close(); setNavigationOpen(false); replaceComments('workbench'); },
        hideWorkbench: () => restoreComments('workbench'),
        showComments: () => { focusMode.leave(); setCommentsOpen(true, false); },
        showOutline: () => { focusMode.leave(); showNavigationMode('outline'); setNavigationOpen(true); },
      },
      host: {
        settle: () => settleLocalEdit(),
        jump: (blockId) => surface.jump({ blockId, markId: null }).catch((error: unknown) => { setStatus(rendererErrorMessage(error, '无法移动到该稿件位置。'), 'error'); return false; }),
        openRun: (reviewRunId) => taskDrawer.open({ bookId: initialWindow.bookId, kind: 'review-run', ref: reviewRunId }, () => tasksEntry, undefined, { view: 'run' }),
        openSettings: () => document.querySelector<HTMLElement>('#app-sidebar [data-nav-settings]')?.click(),
        reimport: purpose => void startNewVersionImport(initialWindow.bookId, undefined, purpose),
        returned: options.workbench?.returned,
        started: (reviewRunId) => { readDefaults(); followReviewMarks(initialWindow.bookId, reviewRunId); void readTaskBadge(); },
        setStatus, errorMessage: rendererErrorMessage, errorCode: rendererErrorCode,
        ...workbenchParts(),
      },
    });
    readDefaults();
  }
  // A derivative document has its 批注栏 too (Issue #1405); 分析 and 任务 stay the manuscript's.
  edgeEntries.append(navigationEntry, ...(isDocument ? [commentsEntry] : [analysisEntry, tasksEntry, commentsEntry]));
  const railTrack = element('div', 'rail-track');
  railTrack.id = 'manuscript-position';
  const railColumn = element('div', 'rail-column');
  railColumn.append(railTrack);
  edge.append(edgeEntries, railColumn);
  // The document's workflow moves by the editor's commands in its lens (Issue #415, S66c); a refused move reads it again.
  const documentLens = productionDocument === undefined ? undefined : renderDocumentLens(productionDocument, {
    move: async (input) => (await api.transitionProductionDocumentPhase({ documentId: productionDocument.document.documentId, ...input })).document,
    read: async () => {
      const documents = await api.inspectProductionDocuments();
      return documents.types.find((type) => type.typeId === productionDocument.typeId)?.documents.find((doc) => doc.documentId === productionDocument.document.documentId) ??
        (await readersReportDraftOf(api, productionDocument.document.documentId))?.document ?? null;
    },
    setStatus,
    errorMessage: rendererErrorMessage,
  });
  if (documentLens !== undefined) workspace.classList.add('document-workspace');
  workspace.append(manuscript, ...(documentLens === undefined ? [] : [documentLens.element]), navigator, ...(isDocument ? [commentsPane] : [analysisPanel, commentsPane]), ...(workbench === undefined ? [] : [workbench.tabs, workbench.panel]), edge);

  const setNavigationOpen = (open: boolean): void => {
    // Keep the previous supporting column in memory so closing navigation restores it.
    if (open) replaceComments('navigation');
    else restoreComments('navigation');

    if (open && navigationMode === 'outline') { paintOutline(); revealCurrentChapter(); }
  };
  navigator.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    setNavigationOpen(false);
    navigationEntry.focus();
  });
  let scrollingTimer: number | undefined;
  editorWindow.addEventListener('scroll', () => {
    analysisPositionSource = 'scroll';
    localParagraphPanel?.refresh();
    editorWindow.dataset['scrolling'] = 'true';
    manuscript.dataset['scrolling'] = 'true';
    updateScrollChrome();
    if (scrollingTimer !== undefined) window.clearTimeout(scrollingTimer);
    scrollingTimer = window.setTimeout(() => {
      delete editorWindow.dataset['scrolling'];
      delete manuscript.dataset['scrolling'];
    }, 900);
  }, { passive: true });

  const identities = element('details', 'editor-identities');
  identities.dataset['editorTechnicalDisclosure'] = 'journal';
  identities.append(element('summary', undefined, '查看技术详情'));
  const identityGrid = element('dl', 'identity-grid');
  identityGrid.append(
    element('dt', undefined, '图书'),
    element('dd', undefined, '已绑定'),
    element('dt', undefined, '稿件'),
    element('dd', undefined, '主稿件'),
    element('dt', undefined, '分支'),
    element('dd', undefined, '主分支'),
    element('dt', undefined, '修订版'),
    element('dd', undefined, initialWindow.revisionLabel),
  );
  identities.append(identityGrid, journal);
  switcher = mountManuscriptSwitcher({
    bookId: initialWindow.bookId,
    bookTitle, toolbar: toolbarActions,
    api,
    currentDocumentId: productionDocument?.document.documentId ?? null,
    setStatus,
    errorMessage: rendererErrorMessage,
    awaitServiceJob,
    ...(options.openDerivativesWorkspace === undefined ? {} : { openWorkspace: () => leaveFor(async () => options.openDerivativesWorkspace!(initialWindow.bookId, bookTitle)) }),
    openPrimary: () => leaveFor(() => options.openPrimaryManuscript(initialWindow.bookId, bookTitle)),
    openDocument: (document, type, notice) => leaveFor(() => options.openProductionDocument(document, type, bookTitle, notice)),
    openLaunch: options.openLaunch,
    openWritingPlan: (ref, note) => options.openWritingPlan(initialWindow.bookId, ref, note),
  });
  content.append(switcher.element, toolbar, workspace, technicalDisclosure(identities));
  if (options.reimportNotice !== undefined) toolbar.after(options.reimportNotice);
  // The navigation owner's slot for the one action beside the text (#1883); the same place under the toolbar until it stands.
  if (workbench !== undefined) {
    const slot = content.querySelector<HTMLElement>('[data-manuscript-primary-action]');
    if (slot !== null) slot.append(workbench.lead); else (options.reimportNotice ?? toolbar).after(workbench.lead);
  }
  const toggleSaveMenu = (): void => {
    if (saveMenu !== undefined) (saveMenu.element as HTMLDetailsElement).open = !(saveMenu.element as HTMLDetailsElement).open;
  };
  const saveMenuKeydown = (event: KeyboardEvent): void => {
    // The bar's own 关闭 button keeps its keys; only the bar itself opens the menu.
    if (saveMenu !== undefined && event.target === persistenceStatus && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); persistenceStatus.click(); }
  };
  const surface: ManuscriptScreen = {
    bookId: initialWindow.bookId,
    manuscriptId: initialWindow.manuscriptId,
    branchId: initialWindow.branchId,
    // A mount that threw before its editor existed has no place to read and nothing to settle, so the shell can still leave it.
    readingPlace: () => (editor === undefined ? null : readingPlace()),
    jump,
    refreshMarks,
    openReturns: () => workbench?.openReturns(),
    selectionSpan: async () => editorialMarks === undefined ? SELECTION_TASK_PICK_RANGE : editorialMarks.selectionSpan(),
    composeProcedures: (span) => editorialMarks?.composeProcedures(span),
    settle: async () => (await workbench?.settle()) !== false && (editor === undefined ? !destroyed : settle()),
    isComposing: () => editor?.isComposing() === true,
    closeSupportingPanel: () => {
      replaceComments('drawer');
    },
    restoreSupportingPanel: () => {
      restoreComments('drawer');
    },
    followReviewMarks,
    interrupt: () => editor?.interrupt(),
    blockedClose: () => {
      if (editor?.protection() == null) return false;
      setStatus(PROTECTION_CLOSE_BLOCKED, 'error');
      protectionSurface?.openOptions(PROTECTION_CLOSE_BLOCKED);
      return true;
    },
    openWriting: () => switcher?.openWriting(),
    refreshWriting: () => switcher?.refreshWriting(),
    destroy,
  };
  // The shell captures/destroys the departing screen and installs this handle before DOM-dependent mounting and focus.
  options.attach(content, surface);
  // Only now has the shell decided whether the drawer stays beside this screen (it closes for another Book).
  if (taskDrawer.isOpen()) replaceComments('drawer'); else restoreComments('drawer');
  // 专注 and 视图 in the context header, and the protection surface first beside them (Issue #951; ED-004, DUR-003, VIEW-012).
  editorModes = mountEditorModes({
    host: options.contextView,
    view: viewPreferences,
    focus: focusMode,
    rail: true,
    openNavigation: () => setNavigationOpen(true),
    ...(isDocument ? { toggleComments: () => { focusMode.leave(); setCommentsOpen(!rightColumn.commentsVisible()); }, commentsOpen: () => rightColumn.commentsVisible() }
      : { openTasks: () => { taskDrawer.openPanel(initialWindow.bookId, () => tasksEntry); }, toggleComments: () => { focusMode.leave(); setCommentsOpen(!rightColumn.commentsVisible()); }, commentsOpen: () => rightColumn.commentsVisible() }),
    appliedMarks: {
      shown: () => appliedMarksShown,
      toggle: () => {
        appliedMarksShown = !appliedMarksShown;
        content.dataset['appliedMarks'] = appliedMarksShown ? 'shown' : 'hidden';
        try { globalThis.localStorage?.setItem(APPLIED_MARKS_KEY, appliedMarksShown ? 'shown' : 'hidden'); } catch { /* a per-viewer convenience only */ }
        setStatus(appliedMarksShown ? '已显示已修改标识。' : '已隐藏已修改标识；修订卡片仍在批注栏中。', 'success');
      },
    },
    setStatus,
    shortcutHint,
  });
  protectionSurface = mountProtectionSurface({
    host: editorModes.protectionHost,
    root: document.documentElement,
    retry: () => editor?.retryWrite(),
    affectedContent: () => editor?.affectedContent() ?? '',
    writeClipboard: (text) => copyPlainText(api, text),
    setStatus,
  });
  // The supporting slot's width (VIEW-007): one separator for 导航 or 分析, whichever is open.
  const separator = mountRegionSeparator({
    region: 'supportingWidth',
    view: viewPreferences,
    measure: () => (analysisPanel.hidden ? navigator : analysisPanel).getBoundingClientRect().width,
    announce: (message) => setStatus(message),
  });
  workspace.append(separator.element);
  supportingSeparator = separator;
  persistenceStatus.addEventListener('click', toggleSaveMenu);
  persistenceStatus.addEventListener('keydown', saveMenuKeydown);
  if (saveMenu !== undefined) {
    saveMenu.element.id = 'manuscript-save-menu';
    saveMenu.update(null, null);
    options.setContextActions(chipHost, saveMenu.element, exportMenu);
    persistenceStatus.setAttribute('role', 'button'); persistenceStatus.tabIndex = 0;
    persistenceStatus.setAttribute('aria-controls', saveMenu.element.id);
    saveMenu.element.addEventListener('toggle', () => {
      if (!destroyed) persistenceStatus.setAttribute('aria-expanded', String((saveMenu.element as HTMLDetailsElement).open));
    });
  }
  if (saveMenu === undefined) options.setContextActions(chipHost, exportMenu);

  if (!isDocument) {
    const currentBlock = (): string | null => {
      const focused = editor?.captureContinuity();
      return (analysisPositionSource === 'caret' ? focused?.head.blockId : focused?.scrollAnchor.blockId) ?? currentWindow.blocks[0]?.blockId ?? null;
    };
    localParagraphPanel = mountParagraphAnalysis({
      bookId: initialWindow.bookId,
      root: analysisPanel, entry: analysisEntry,
      read: async () => {
        const blockId = currentBlock(); if (blockId === null) return null;
        const result = await api.inspectParagraphAnalysis({ manuscriptId: initialWindow.manuscriptId, blockId, radius: 1 });
        if (blockId !== currentBlock()) { localParagraphPanel?.refresh(); return undefined; }
        return result;
      },
      lastViewed: () => preferences.current['analysis.lastViewedRevision'][initialWindow.bookId]?.ordinal ?? 0,
      viewed: (revision) => preferences.viewAnalysis(initialWindow.bookId, revision),
      notice: () => showTransientNotice(PARAGRAPH_ANALYSIS_WORDS.hint),
      beforeOpen: () => replaceComments('analysis'),
      onClose: () => restoreComments('analysis'),
      openItem: (item: ParagraphAnalysisProjection['items'][number], revisionId: string) => {
        void (async () => {
          if (authoritativeMutationBusy()) return;
          if (!(await settleLocalEdit())) return;
          await rememberEntryPosition();
          if (destroyed) return;
          renderBookAnalysis(initialWindow.bookId, bookTitle, revisionId, { tab: item.kind === 'settingClaims' ? 'settings' : item.kind });
        })().catch((error: unknown) => setStatus(rendererErrorMessage(error, PARAGRAPH_ANALYSIS_WORDS.openFailed), 'error'));
      },
    });
    const selectionChanged = (): void => {
      if (editorHost.contains(document.getSelection()?.anchorNode ?? null)) { analysisPositionSource = 'caret'; localParagraphPanel?.refresh(); }
    };
    document.addEventListener('selectionchange', selectionChanged);
    paragraphSelectionOff = () => document.removeEventListener('selectionchange', selectionChanged);
  }
  let dirty = false;
  let saving = false;
  let retryRequired = false;
  let editingInterrupted = false;
  let changedSinceMilestone: string | null = null;
  let milestoneReadDigest: string | undefined;
  const updatePersistenceMenu = (): void => saveMenu?.update({ dirty, saving, retryRequired, interrupted: editingInterrupted }, changedSinceMilestone);
  const refreshMilestonePersistence = (force = false): void => {
    if (destroyed || saveMenu === undefined || (!force && milestoneReadDigest === currentWindow.workingDigest)) return;
    milestoneReadDigest = currentWindow.workingDigest;
    changedSinceMilestone = null;
    updatePersistenceMenu();
    if (milestonePersistenceTimer !== undefined) window.clearTimeout(milestonePersistenceTimer);
    const request = ++milestonePersistenceRead;
    milestonePersistenceTimer = window.setTimeout(() => {
      if (!content.isConnected) return;
      void api.inspectDeliverables().then((page) => {
        if (!content.isConnected || request !== milestonePersistenceRead || page.manuscript?.manuscriptId !== currentWindow.manuscriptId ||
            page.manuscript.workingDigest !== currentWindow.workingDigest || page.manuscript.revisionId !== currentWindow.revisionId) return;
        const latest = page.publication.milestones[0];
        changedSinceMilestone = latest?.changedSince === true ? SAVE_MENU_WORDS.changedSinceMilestone(latest.label) : null;
        updatePersistenceMenu();
      }).catch(() => {
        if (content.isConnected && request === milestonePersistenceRead) { changedSinceMilestone = SAVE_MENU_WORDS.milestoneUnavailable; updatePersistenceMenu(); }
      });
    }, 250);
  };
  saveMenu?.element.addEventListener('toggle', () => { if ((saveMenu.element as HTMLDetailsElement).open) refreshMilestonePersistence(true); });
  let outlineEntries: ReadonlyArray<OutlineProjection['entries'][number]> | undefined;
  /** Headings whose sections are locked against AI edits (Issue #1412). */
  let lockedSections = new Set<string>();
  // 就选中部分让 AI 修改… and 🔒 (Issue #1412): what the scoped edit's composer and lock calls stand on.
  const scopedAiEditHost: ScopedAiEditHost = {
    api,
    preferences: async () => { const notice = await options.preferences.load(); return { values: options.preferences.current, notice }; },
    flush: async () => { await editor?.flush(); },
    current: () => editor?.currentWindow() ?? currentWindow,
    refresh: () => reloadWindow(),
    ...(agreedPlaces === null ? {} : { held: async (markIds) => { await editorialMarks?.askAgreed(markIds); } }),
    setStatus,
    errorMessage: rendererErrorMessage,
  };
  let outlineTruncated = false;
  let outlineRead = 0;
  /** Where Enter in the outline filter stands among the chapters it leaves; -1 before the first Enter. */
  let outlineCursor = -1;
  const MAX_OUTLINE_PAGES = 64;
  /** The match 替换当前处 and ↑/↓ stand on: an index into this page of results, and where the page starts among all matches. */
  let activeMatchIndex: number | null = null;
  let searchPageOffset = 0;
  let searchPage: SearchResultsProjection | undefined;
  let replacementPreview: ReplacementPreviewProjection | undefined;
  let activeJob: ServiceJobProjection | undefined;
  let serviceJobStarting = false;
  let cancellationRequestedJobId: string | undefined;
  let cancellationRequest: Promise<ServiceJobProjection> | undefined;
  let searchReturn: { window: ManuscriptWindowProjection; continuity: EditorContinuity } | undefined;
  let edgeNavigation = false;
  let navigationIdle: Promise<void> = Promise.resolve();
  let authoritativeMutationStarting = false;
  let authoritativeMutation = false;
  let searchInvalidation: Promise<void> | undefined;
  let searchPresentationStale = false;
  const excludedMatchIds = new Set<string>();

  const serviceJobBusy = (): boolean => serviceJobStarting || activeJob !== undefined;
  const authoritativeMutationBusy = (): boolean => authoritativeMutationStarting || authoritativeMutation;
  // Leaving for 待我处理 from the header is leaving the manuscript (Issue #424): local edits are settled and the
  // position is taken first, exactly as for 分析 and 审阅; while a write is under way, nothing leaves.
  const settle = async (): Promise<boolean> => {
    if (destroyed || authoritativeMutationBusy()) return false;
    if (!(await settleLocalEdit())) return false;
    await rememberEntryPosition();
    return !destroyed;
  };
  const updateExclusionSummary = (): void => {
    exclusionSummary.hidden = navigationMode !== 'replace' || searchPage === undefined || searchPage.totalMatches === 0;
    exclusionSummary.textContent =
      `已排除 ${excludedMatchIds.size.toLocaleString('zh-CN')} 处，至少保留 1 处。`;
    exclusionSummary.dataset['excludedCount'] = String(excludedMatchIds.size);
    exclusionSummary.dataset['exclusionLimit'] = String(MAX_REPLACEMENT_EXCLUSIONS);
  };

  const updateServiceControls = (): void => {
    const busy = serviceJobBusy();
    searchButton.disabled = authoritativeMutationBusy() || busy;
    replaceCurrentButton.disabled = replaceAllButton.disabled = authoritativeMutationBusy() || busy || editorialMarks === undefined;
    const fresh = searchPage !== undefined && !searchPresentationStale && searchPage.query === searchInput.value.normalize('NFC');
    replaceAllButton.textContent = replaceAllLabel(fresh && searchPage!.totalMatches > 0 ? searchPage!.totalMatches - excludedMatchIds.size : null);
    paintMatchPosition();
    searchInput.disabled = authoritativeMutationBusy() || busy;
    replacementInput.disabled = authoritativeMutationBusy() || busy;
    cancelJob.hidden = activeJob === undefined || (activeJob.state !== 'queued' && activeJob.state !== 'running');
    cancelJob.disabled = activeJob === undefined || (activeJob.state !== 'queued' && activeJob.state !== 'running');
    cancelJob.dataset['serviceJobId'] = activeJob?.jobId ?? '';
    for (const control of replacementReview.querySelectorAll<HTMLButtonElement>('button[data-replacement-action]')) {
      const dismiss = control.dataset['replacementAction'] === 'dismiss';
      control.disabled = authoritativeMutationBusy() || busy || (searchPresentationStale && !dismiss);
    }
  };

  const updateWindowChrome = (): void => {
    updatePersistenceMenu();
    refreshMilestonePersistence();
    position.textContent = positionWords(currentWindow);
    position.setAttribute('title', currentWindow.position.structureLabel ?? positionWords(currentWindow));
    revision.textContent = revisionWords(currentWindow);
    wordCount.textContent = wordCountWords(currentWindow);
    documentLens?.update(currentWindow.workingDigest);
    editorHost.dataset['journalSequence'] = String(currentWindow.journalSequence);
    journal.textContent = `修订日志序号 ${currentWindow.journalSequence}`;
    railTrack.dataset['windowPosition'] = String(Math.round(currentWindow.position.proportion * 1_000_000));
    recoveredState.hidden = currentWindow.recoveredStateReview === null;
    manuscriptRail?.setPosition(currentWindow.position.proportion);
    previousWindow.disabled = authoritativeMutationBusy() || currentWindow.previousCursor === null;
    nextWindow.disabled = authoritativeMutationBusy() || currentWindow.nextCursor === null;
    updateScrollChrome();
    if (!navigator.hidden && navigationMode === 'outline') paintOutline();
    else paintNavigationFooter();
  };

  const syncAuthoritativeMutationControls = (): void => {
    const busy = authoritativeMutationBusy();
    editorHost.dataset['authoritativeMutation'] = authoritativeMutation ? 'true' : 'false';
    undo.disabled = busy;
    redo.disabled = busy;
    railTrack.setAttribute('aria-disabled', String(busy));
    milestoneName.disabled = busy;
    for (const radio of purposeRadios) radio.disabled = busy;
    customPurpose.disabled = busy;
    note.disabled = busy;
    syncMilestoneForm(busy);
    setCloseRisk(busy || dirty || saving || retryRequired);
    updateServiceControls();
    updateWindowChrome();
  };

  const setAuthoritativeMutation = (locked: boolean): void => {
    const previous = authoritativeMutation;
    try {
      editor?.setOperationLocked(locked);
      authoritativeMutation = locked;
      syncAuthoritativeMutationControls();
    } catch (error) {
      authoritativeMutation = previous;
      try {
        editor?.setOperationLocked(previous);
        syncAuthoritativeMutationControls();
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], '稿件权威操作锁无法安全回滚。');
      }
      throw error;
    }
  };

  const publishAuthoritativeMutationStarting = (starting: boolean): void => {
    authoritativeMutationStarting = starting;
    syncAuthoritativeMutationControls();
  };

  async function settleLocalEdit(): Promise<boolean> {
    // The action the editor just used: under Editing Protection Mode its refusal is said beside it (DUR-005).
    if (destroyed) return false;
    const attempted = recentlyActivatedControl();
    if (editor?.isComposing()) {
      setStatus('请先完成当前输入法组合。', 'busy');
      return false;
    }
    if (dirty || saving || retryRequired) await editor?.flush();
    const settled = !destroyed && !dirty && !saving && !retryRequired;
    // Leaving, Apply, bulk replacement, undo/redo, a milestone and every other graph-changing command come through here: while
    // input is at risk none of them may discard, duplicate or fork it (DUR-005, ED-056).
    if (!settled && editor?.protection() != null) protectionSurface?.blockAction(attempted?.closest('.editing-protection-host') ? null : attempted);
    return settled;
  }

  /**
   * Remember where the editor is, so the next entry into this Book comes back here (V2-UX-RET-002).
   * It is taken when the editor arrives at a window and again when it leaves the manuscript — never
   * while typing — so it costs one write per place the editor goes to and none per keystroke, and a
   * product that stops between two of those moments still knows the window the editor was reading.
   *
   * The pair is the editor's own caret in the window projection's vocabulary, so what is read back
   * opens as a `block` target with no translation. A remembered position settles nothing, so a
   * failure to write one is not allowed to take the editor's place away from them: the surface keeps
   * working and the previous position stands.
   *
   * Paging and leaving await it, so the position is durable before the surface says where it arrived
   * and before the overview it leaves for is read — an editor who pages and closes the product in the
   * same breath still comes back to the window they moved to, and the overview never states a position
   * the editor has already moved off. Arriving does not await, because a window just fetched is the
   * position a caller already reached and nothing downstream reads it back.
   */
  /**
   * 保存为版本 (Issue #415): local edits are settled first, then the document's working text becomes its next version;
   * the surface opens again at the same place with the version it now stands on and the column's list refreshed.
   */
  async function saveDocumentVersion(): Promise<void> {
    if (productionDocument === undefined || authoritativeMutationBusy()) return;
    saveVersion.disabled = true;
    setStatus(DOCUMENT_STATUS_LINES.savingVersion, 'busy');
    try {
      if (!(await settleLocalEdit())) {
        saveVersion.disabled = false;
        return;
      }
      const before = productionDocument.document.versions[0]?.revisionId;
      const result = await api.saveProductionDocumentVersion({
        documentId: productionDocument.document.documentId,
        branchId: productionDocument.document.branchId,
      });
      if (result.document === null || result.document.documentId !== productionDocument.document.documentId) {
        throw new Error(DOCUMENT_STATUS_LINES.saveVersionFailed);
      }
      const anchorBlock = currentWindow.blocks[0]?.blockId;
      const reopened = await api.getManuscriptWindowAt({
        manuscriptId: currentWindow.manuscriptId,
        branchId: currentWindow.branchId,
        target: anchorBlock === undefined ? { kind: 'start' } : { kind: 'block', blockId: anchorBlock },
      });
      if (destroyed) return;
      renderEditorWindow(reopened, bookTitle, undefined, undefined, undefined, undefined, { ...productionDocument, document: result.document });
      const latest = result.document.versions[0];
      options.setStatus(latest === undefined || latest.revisionId === before
        ? DOCUMENT_STATUS_LINES.versionUnchanged
        : documentVersionSavedLine(latest.label), 'success');
    } catch (error) {
      saveVersion.disabled = false;
      setStatus(rendererErrorMessage(error, DOCUMENT_STATUS_LINES.saveVersionFailed), 'error');
    }
  }

  async function rememberEntryPosition(): Promise<void> {
    // Where the editor was belongs to the manuscript the Book opens into, never to a Production Document.
    if (!editor || options.interrupted() || isDocument) return;
    // The caret while the editor can see it. Read away from by the wheel, it is not where they read: the paragraph at the
    // middle of the page answers, so the way back opens on that page (Issue #1703). A window paged to by 向前浏览 / 向后浏览
    // leaves the caret behind and answers with its own first block until the reader moves the page.
    const point = editor.readingPoint();
    await api.recordManuscriptEntryPosition({
      manuscriptId: currentWindow.manuscriptId,
      branchId: currentWindow.branchId,
      blockId: point.blockId,
      grapheme: point.grapheme,
    }).catch(() => undefined);
  }

  type AuthoritativeResult = {
    revisionId: string;
    journalSequence: number;
    workingDigest: string;
    completionLabel: string;
  };

  type AuthoritativeRecovery = {
    target: Parameters<typeof api.getManuscriptWindowAt>[0]['target'];
    continuity: EditorContinuity;
    expected?: AuthoritativeResult;
    reconcile?: (result: AuthoritativeResult) => Promise<void>;
  };

  let pendingAuthoritativeRecovery: AuthoritativeRecovery | undefined;
  /** What asks for the next window load, recorded when it lands (Issue #423 review, P2-3). */
  let windowLoadCause = 'unnamed';

  const clearAuthoritativeRecovery = (): void => {
    pendingAuthoritativeRecovery = undefined;
    retryAuthoritativeRefreshButton.hidden = true;
    retryAuthoritativeRefreshButton.disabled = false;
  };

  async function refreshAuthoritativeEditor(
    target: Parameters<typeof api.getManuscriptWindowAt>[0]['target'],
    continuity: EditorContinuity,
    expected?: AuthoritativeResult,
    reopenLatest = false,
  ): Promise<boolean> {
    if (!editor) throw new Error('稿件编辑器不可用。');
    const binding = editor.currentWindow();
    const read = () => api.getManuscriptWindowAt({
      manuscriptId: binding.manuscriptId,
      branchId: binding.branchId,
      target,
    }).catch((error: unknown) => {
      if (!expected || target.kind !== 'window-start' || rendererErrorCode(error) !== 'WINDOW_NOT_FOUND') throw error;
      return api.getManuscriptWindowAt({ manuscriptId: binding.manuscriptId, branchId: binding.branchId, target: { kind: 'start' } });
    });
    const owned = (page: ManuscriptWindowProjection) => editor !== undefined && !options.interrupted() &&
      page.bookId === binding.bookId && page.manuscriptId === binding.manuscriptId && page.branchId === binding.branchId;
    let next = await read();
    if (!owned(next)) throw new Error('当前稿件已改变，请重新打开。');
    const moved = expected !== undefined && (
      next.revisionId !== expected.revisionId || next.journalSequence !== expected.journalSequence ||
      next.workingDigest !== expected.workingDigest
    );
    if (moved) {
      if (!reopenLatest || next.journalSequence < expected.journalSequence) throw new Error('保存的结果与刷新后的稿件不一致，请重新打开稿件。');
      const confirmed = await read();
      if (!owned(confirmed) || confirmed.revisionId !== next.revisionId || confirmed.journalSequence !== next.journalSequence ||
        confirmed.workingDigest !== next.workingDigest) throw new Error('稿件仍在变化，请再次重新打开。');
      next = confirmed;
    }
    if (!editor || options.interrupted()) throw new Error('稿件编辑器不可用。');
    windowLoadCause = 'authoritative';
    try {
      if (!editor.loadWindow(next, continuity)) throw new Error('权威窗口已返回，但编辑器未能安全装载。');
    } finally {
      // A load refused or thrown names nothing it did not do (Issue #423 review, P3-6).
      windowLoadCause = 'unnamed';
    }
    currentWindow = next;
    updateWindowChrome();
    return moved;
  }

  async function runAuthoritativeMutation<T extends AuthoritativeResult>(
    operation: () => Promise<T>,
    reconcile: (result: T) => Promise<void>,
  ): Promise<T | undefined> {
    if (authoritativeMutationBusy() || !editor) return undefined;
    refusedAsAgreed = false;
    publishAuthoritativeMutationStarting(true);
    if (editor.isComposing()) {
      setStatus('请先完成当前输入法组合。', 'busy');
      publishAuthoritativeMutationStarting(false);
      return undefined;
    }
    let continuity: EditorContinuity | undefined;
    let target: Parameters<typeof api.getManuscriptWindowAt>[0]['target'] | undefined;
    let result: T | undefined;
    try {
      if (!(await settleLocalEdit())) {
        return undefined;
      }
      continuity = editor.captureContinuity();
      target = { kind: 'window-start', blockId: editor.currentWindow().blocks[0]!.blockId };
      setAuthoritativeMutation(true);
      result = await operation();
      await refreshAuthoritativeEditor(target, continuity, result);
      await reconcile(result);
      clearAuthoritativeRecovery();
      setAuthoritativeMutation(false);
      return result;
    } catch (error) {
      refusedAsAgreed = agreedPlaces !== null && rendererErrorCode(error) === AGREEMENT_SETTLED;
      if (!authoritativeMutation || !target || !continuity) {
        if (authoritativeMutation) setAuthoritativeMutation(false);
        setStatus(rendererErrorMessage(error, technicalWords('待保存编辑未能排空；权威操作未开始。', '刚才的编辑尚未保存，这项操作没有开始。')), 'error');
        return undefined;
      }
      try {
        await refreshAuthoritativeEditor(target, continuity, result);
        if (result) await reconcile(result);
        clearAuthoritativeRecovery();
        setAuthoritativeMutation(false);
        if (result) {
          setStatus(technicalWords(`${result.completionLabel}；编辑器已从刷新中断中恢复。`, `${result.completionLabel}；稿件已重新打开。`), 'success');
          return result;
        }
        // Whoever asked for the write shows the question beside the text; here it is only said, and nothing is left busy.
        if (refusedAsAgreed) setStatus(AGREED_PLACES_WORDS.notWritten);
        else setStatus(rendererErrorMessage(error, technicalWords('权威操作未完成；编辑器已恢复到当前持久状态。', '操作未完成；稿件已恢复到最近保存的状态。')), 'error');
      } catch (refreshError) {
        pendingAuthoritativeRecovery = result
          ? { target, continuity, expected: result, reconcile: (value) => reconcile(value as T) }
          : { target, continuity };
        retryAuthoritativeRefreshButton.hidden = false;
        setStatus(
          technicalWords(`无法确认权威操作后的当前窗口；编辑区保持只读且保留可见缓冲区。请重试权威刷新。${refreshError instanceof Error ? refreshError.message : ''}`,
            '暂时无法显示最新稿件；在重新打开前暂不能编辑，屏幕上的文字仍保留。请点「重新打开稿件」。'),
          'error',
        );
      }
      return undefined;
    } finally {
      publishAuthoritativeMutationStarting(false);
      if (!authoritativeMutation && searchStateIsStale()) {
        try {
          await invalidateSearchState('待保存编辑已写入；先前搜索结果、替换预览和查找返回位置已失效。');
        } catch (error) {
          setStatus(rendererErrorMessage(error, '无法取消已失效的替换预览。'), 'error');
        }
      }
    }
  }

  async function retryAuthoritativeRefresh(): Promise<void> {
    const recovery = pendingAuthoritativeRecovery;
    if (!recovery || !authoritativeMutation) return;
    retryAuthoritativeRefreshButton.disabled = true;
    try {
      const moved = await refreshAuthoritativeEditor(recovery.target, recovery.continuity, recovery.expected, true);
      if (moved) {
        await invalidateSearchIfStale('稿件已有后续修改，已打开最新稿件。');
        await loadOutline(true);
      } else if (recovery.expected && recovery.reconcile) await recovery.reconcile(recovery.expected);
      clearAuthoritativeRecovery();
      setAuthoritativeMutation(false);
      setStatus(
        moved ? '原操作已保存；稿件后来又有修改，已重新打开最新稿件。' : recovery.expected
          ? technicalWords(`${recovery.expected.completionLabel}；权威窗口刷新已恢复。`, `${recovery.expected.completionLabel}；稿件已重新打开。`)
          : technicalWords('权威操作失败后已恢复到当前持久窗口。', '操作未完成；稿件已恢复到最近保存的状态。'),
        recovery.expected ? 'success' : 'error',
      );
    } catch (error) {
      retryAuthoritativeRefreshButton.disabled = false;
      setStatus(technicalWords(`权威窗口仍无法刷新；编辑区继续保持只读，请再次重试。${rendererErrorMessage(error, '')}`, '仍无法打开最新稿件，暂不能编辑；请再试一次。'), 'error');
    }
  }

  type NavigationRequest = {
    target: Parameters<typeof api.getManuscriptWindowAt>[0]['target'];
    continuity: EditorContinuity | undefined;
    preserveOffWindowContinuity: boolean;
  };

  async function navigate(
    targetOrPrepare: NavigationRequest['target'] | (() => NavigationRequest | undefined),
    continuity?: EditorContinuity,
    preserveOffWindowContinuity = false,
    onArrival?: () => boolean,
    keepFocus = false,
  ): Promise<boolean> {
    if (authoritativeMutationBusy() || edgeNavigation || !editor) return false;
    edgeNavigation = true;
    let resolveNavigationIdle = (): void => {};
    navigationIdle = new Promise<void>((resolve) => { resolveNavigationIdle = resolve; });
    // Released by this call alone and only once: a later navigation may already hold the guard again
    // by the time this one returns, and must not have it taken away.
    let guardHeld = true;
    const releaseGuard = (): void => {
      if (!guardHeld) return;
      guardHeld = false;
      edgeNavigation = false;
      resolveNavigationIdle();
    };
    try {
      if (!(await settleLocalEdit()) || !editor) return false;
      const navigation = typeof targetOrPrepare === 'function'
        ? targetOrPrepare()
        : { target: targetOrPrepare, continuity, preserveOffWindowContinuity };
      if (!navigation) return false;
      const binding = editor.currentWindow();
      const next = await api.getManuscriptWindowAt({
        manuscriptId: binding.manuscriptId,
        branchId: binding.branchId,
        target: navigation.target,
      });
      if (!editor) return false;
      windowLoadCause = `navigation-${navigation.target.kind}`;
      let loaded: boolean;
      try {
        loaded = navigation.preserveOffWindowContinuity && navigation.continuity
          ? editor.loadNavigationWindow(next, navigation.continuity)
          : editor.loadWindow(next, navigation.continuity, keepFocus);
      } finally {
        windowLoadCause = 'unnamed';
      }
      if (!loaded) return false;
      currentWindow = next;
      updateWindowChrome();
      if (navigation.target.kind === 'block' || navigation.target.kind === 'proportion') editor.highlightJump(next.focusBlockId ?? next.blocks[0]?.blockId ?? '');
      // A search range belongs to this loaded window. Apply it before a slow position write releases
      // the arrival to later paging; otherwise its continuation can select in a window already left.
      if (onArrival && !onArrival()) return false;
      // The position write starts the moment the window is on screen, and the status that names the
      // arrival still waits for it — the guard does not. `edgeNavigation` covers the window load and
      // the two frames in which the load's own scroll restoration fires `scroll` events this surface
      // must not read as the editor reaching an edge. Held across the write as well, it made every
      // paging command that arrived while the disk was busy vanish without a word: a second PageDown,
      // 向后浏览 or a scroll to the window's end was dropped rather than deferred (#474).
      const remembered = rememberEntryPosition();
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      releaseGuard();
      await remembered;
      // With the guard released a later navigation may already have put its own window on screen; its
      // arrival is then the one to name, and naming this one over it would state a place already left.
      if (!destroyed && currentWindow === next) {
        // Paging is not an action to confirm: the line stays in the live region only.
        setStatus(`已到达${positionWords(next)}。`);
      }
      return true;
    } catch (error) {
      setStatus(rendererErrorMessage(error, '无法移动到该稿件位置。'), 'error');
      return false;
    } finally {
      releaseGuard();
    }
  }

  // 回到<位置> (Issue #423, S77a; TASK-045): where this manuscript is read, the chip that goes back, and a result's jump.
  let returnPlace: ReadingPlace | null = null;
  let returnReadFailed = false;
  const loadReturnPlace = async (): Promise<void> => {
    const request = ++returnRequest;
    try {
      const retained = await readReturnPlace(initialWindow.manuscriptId, initialWindow.branchId);
      if (!chipHost.isConnected || request !== returnRequest) return;
      returnPlace = retained;
      returnReadFailed = false;
    } catch (error) {
      if (!chipHost.isConnected || request !== returnRequest) return;
      returnReadFailed = true;
      setStatus(rendererErrorMessage(error, '无法读取返回位置。'), 'error');
    }
  };
  const readingPlace = (): ReadingPlace | null => {
    if (!editor) return null;
    const windowNow = editor.currentWindow();
    const blocks = windowNow.blocks;
    // The paragraph being read, which is the caret's only while the caret shows (Issue #1703).
    const anchorId = editor.readingPoint().blockId;
    const index = Math.max(0, blocks.findIndex((block) => block.blockId === anchorId));
    const block = blocks[index];
    if (block === undefined) return null;
    let heading: string | null = null;
    for (let at = index; at >= 0; at -= 1) {
      const candidate = blocks[at]!;
      if (candidate.kind === 'title' || candidate.kind === 'heading') {
        heading = candidate.text;
        break;
      }
    }
    return {
      manuscriptId: windowNow.manuscriptId,
      branchId: windowNow.branchId,
      blockId: block.blockId,
      place: returnChipPlace(heading ?? windowNow.position.structureLabel, block.position),
    };
  };
  const landAt = (blockId: string): void => {
    if (document.activeElement?.matches('input, textarea, [contenteditable="true"]')) return;
    if (editor?.selectRange(blockId, 0, 0) === true) editor.focus();
  };
  function paintReturnChip(): void {
    const review = reviewReturnButton(currentWindow.manuscriptId, currentWindow.branchId);
    if (review) { chipHost.hidden = false; chipHost.replaceChildren(review); return; }
    const chip = returnPlace;
    chipHost.hidden = chip === null && !returnReadFailed;
    if (returnReadFailed) {
      const retry = button('重新读取返回位置', 'secondary', async () => {
        retry.disabled = true;
        await loadReturnPlace();
        if (chipHost.isConnected) paintReturnChip();
      });
      chipHost.replaceChildren(retry);
      return;
    }
    if (chip === null) {
      chipHost.replaceChildren();
      return;
    }
    const back = button(returnChipLabel(chip.place), 'secondary', async () => {
      back.disabled = true;
      // One disabled chip owns one pending return. A paging arrival must not discard that click.
      while (edgeNavigation) {
        await navigationIdle;
        if (!chipHost.isConnected) return;
      }
      if (!(await navigate({ kind: 'block', blockId: chip.blockId }))) {
        back.disabled = false;
        return;
      }
      const request = ++returnRequest;
      try {
        const retained = await consumeReturnPlace(chip);
        if (!chipHost.isConnected || request !== returnRequest) return;
        returnPlace = retained;
      } catch (error) {
        if (!chipHost.isConnected || request !== returnRequest) return;
        back.disabled = false;
        setStatus(rendererErrorMessage(error, '已到达原位置，但未能清除返回位置；可以重试。'), 'error');
        return;
      }
      if (!chipHost.isConnected) return;
      paintReturnChip();
      setStatus(returnChipArrived(chip.place), 'success');
      landAt(chip.blockId);
    });
    back.classList.add('return-chip');
    back.dataset['returnChip'] = chip.blockId;
    back.title = RETURN_CHIP_TITLE;
    chipHost.replaceChildren(back);
  }
  void loadReturnPlace().then(() => { if (chipHost.isConnected) paintReturnChip(); });

  async function navigateCursor(direction: 'previous' | 'next'): Promise<void> {
    await navigate(() => {
      if (!editor) return undefined;
      const cursor = direction === 'previous' ? editor.currentWindow().previousCursor : editor.currentWindow().nextCursor;
      if (!cursor) return undefined;
      const continuity = editor.captureNavigationContinuity();
      return { target: { kind: 'cursor', cursor }, continuity, preserveOffWindowContinuity: true };
    });
  }

  /** The chapter the editor is reading: the nearest outline heading at or above the caret, else the last one before the window. */
  function currentChapterId(): string | null {
    if (outlineEntries === undefined || outlineEntries.length === 0) return null;
    const headings = new Set(outlineEntries.map((entry) => entry.blockId));
    const blocks = currentWindow.blocks;
    const anchor = editor?.captureContinuity().anchor.blockId ?? currentWindow.focusBlockId ?? blocks[0]?.blockId;
    for (let at = Math.max(0, blocks.findIndex((block) => block.blockId === anchor)); at >= 0; at -= 1) {
      const block = blocks[at];
      if (block !== undefined && headings.has(block.blockId)) return block.blockId;
    }
    let found: string | null = null;
    for (const entry of outlineEntries) {
      if (entry.proportion > currentWindow.position.proportion + 1e-9) break;
      found = entry.blockId;
    }
    return found;
  }
  function paintOutline(): void {
    if (outlineEntries === undefined) return;
    const query = outlineFilter.value.trim().toLocaleLowerCase();
    const current = currentChapterId();
    const rows: HTMLButtonElement[] = [];
    const rowNodes: HTMLElement[] = [];
    for (const entry of outlineEntries) {
      if (query && !entry.text.toLocaleLowerCase().includes(query)) continue;
      const chapter = railProjection?.chapters.find((candidate) => candidate.blockId === entry.blockId);
      const marks = chapter === undefined ? 0 : chapter.annotations + chapter.suggestions + chapter.notes;
      const percent = Number.isFinite(entry.proportion) ? `${Math.round(entry.proportion * 100)}%` : '';
      const open = button('', 'quiet', () => void navigate({ kind: 'block', blockId: entry.blockId }));
      open.className = `${open.className} outline-entry`;
      const sectionLocked = lockedSections.has(entry.blockId);
      open.dataset['outlineBlock'] = entry.blockId;
      open.append(element('span', 'outline-title', entry.text));
      // A chapter's marks are one light count, and only where there are some.
      if (marks > 0) open.append(element('small', 'outline-marks', `${marks.toLocaleString('zh-CN')} 处标记`));
      if (percent !== '') open.append(element('span', 'outline-percent', percent));
      open.setAttribute('title', entry.text);
      open.setAttribute('aria-label', `${entry.text}${marks > 0 ? ` · ${marks} 处标记` : ''}${percent === '' ? '' : ` · ${percent}`}`);
      open.style.setProperty('--outline-depth', String(Math.max(0, entry.level - 1)));
      if (entry.blockId === current) {
        open.setAttribute('aria-current', 'location');
        open.className = `${open.className} is-current-chapter`;
      }
      if (sectionLocked) open.dataset['aiLocked'] = 'true';
      // 🔒 锁定本节 (Issue #1412): beside the heading, never inside its jump.
      const lock = button(sectionLocked ? AI_UNLOCK_SECTION_LABEL : AI_LOCK_SECTION_LABEL, 'quiet', () =>
        void setAiLocks(scopedAiEditHost, [{ kind: 'section', headingBlockId: entry.blockId }], !sectionLocked));
      lock.className = `${lock.className} outline-lock`;
      lock.dataset['aiLockSection'] = entry.blockId;
      lock.setAttribute('aria-pressed', String(sectionLocked));
      lock.setAttribute('aria-label', `${sectionLocked ? AI_UNLOCK_SECTION_LABEL : AI_LOCK_SECTION_LABEL}：${entry.text}`);
      const row = element('div', 'outline-row');
      row.setAttribute('role', 'listitem');
      row.append(open, lock);
      rows.push(open);
      rowNodes.push(row);
    }
    outlineList.replaceChildren(...rowNodes);
    outlineEmpty.hidden = rows.length > 0;
    outlineEmpty.textContent = outlineEntries.length === 0 ? OUTLINE_EMPTY_LINE : outlineNoMatchLine(outlineFilter.value.trim());
    if (outlineCursor >= rows.length) outlineCursor = -1;
    if (rows[outlineCursor] !== undefined) rows[outlineCursor]!.dataset['filterCursor'] = 'true';
    paintNavigationFooter();
  }
  function revealCurrentChapter(): void {
    if (!navigator.hidden) outlineList.querySelector<HTMLElement>('[aria-current="location"]')?.scrollIntoView?.({ block: 'nearest' });
  }
  async function stepOutline(direction: 1 | -1): Promise<void> {
    const rows = [...outlineList.querySelectorAll<HTMLButtonElement>('button[data-outline-block]')];
    if (rows.length === 0) return;
    outlineCursor = outlineCursor < 0 ? (direction === 1 ? 0 : rows.length - 1) : (outlineCursor + direction + rows.length) % rows.length;
    for (const [index, row] of rows.entries()) row.dataset['filterCursor'] = String(index === outlineCursor);
    const row = rows[outlineCursor]!;
    row.scrollIntoView?.({ block: 'nearest' });
    await navigate({ kind: 'block', blockId: row.dataset['outlineBlock']! });
    if (!destroyed) outlineFilter.focus({ preventScroll: true });
  }
  function paintNavigationFooter(): void {
    navigationFooter.textContent = outlineEntries === undefined ? '按章节或标记回到原文。'
      : `${outlineTruncated ? '已显示' : '共'} ${outlineEntries.length.toLocaleString('zh-CN')} 个章节标题 · 当前位置 ${Math.round(currentWindow.position.proportion * 100)}%`;
  }
  /** The sections locked against AI edits (Issue #1412), read with the outline; a read that fails leaves the last one. */
  async function readSectionLocks(): Promise<void> {
    try {
      const binding = editor?.currentWindow() ?? currentWindow;
      const locks = await api.inspectAiEditLocks({ manuscriptId: binding.manuscriptId, branchId: binding.branchId });
      lockedSections = new Set(locks.sectionHeadingBlockIds);
    } catch { /* the outline still shows; its lock buttons say what was last read */ }
  }
  /** The section locks read again — on arrival and after a lock change, never per keystroke — and the outline drawn with them. */
  async function refreshSectionLocks(): Promise<void> {
    await readSectionLocks();
    if (!destroyed) paintOutline();
  }
  /** The heading whose section holds `blockId`: the nearest outline heading at or above it in the window, else before the window. */
  function sectionOf(blockId: string): string | null {
    if (outlineEntries === undefined || outlineEntries.length === 0) return null;
    const headings = new Set(outlineEntries.map((entry) => entry.blockId));
    const blocks = currentWindow.blocks;
    for (let at = blocks.findIndex((block) => block.blockId === blockId); at >= 0; at -= 1) {
      if (headings.has(blocks[at]!.blockId)) return blocks[at]!.blockId;
    }
    let found: string | null = null;
    for (const entry of outlineEntries) {
      if (entry.proportion > currentWindow.position.proportion + 1e-9) break;
      found = entry.blockId;
    }
    return found;
  }
  /**
   * The window read again after a lock change or an applied scoped edit (Issue #1412): its text, its marks and its locks, with
   * the place kept; the outline's section locks follow.
   */
  async function reloadWindow(): Promise<void> {
    if (!editor || destroyed || !(await settleLocalEdit()) || !editor) return;
    const binding = editor.currentWindow();
    const first = binding.blocks[0];
    if (first === undefined) return;
    const continuity = editor.captureContinuity();
    const next = await api.getManuscriptWindowAt({ manuscriptId: binding.manuscriptId, branchId: binding.branchId, target: { kind: 'window-start', blockId: first.blockId } });
    if (!editor || destroyed) return;
    windowLoadCause = 'authoritative';
    let loaded: boolean;
    try { loaded = editor.loadWindow(next, continuity); } finally { windowLoadCause = 'unnamed'; }
    if (!loaded) return;
    currentWindow = next;
    updateWindowChrome();
    editorialMarks?.refreshComments();
    manuscriptRail?.refresh();
    await invalidateSearchIfStale('稿件已由 AI 局部修改；先前搜索结果和返回位置已失效。');
    await loadOutline();
    await refreshSectionLocks();
  }
  /** The whole outline, read page after page (Issue #1409): the filter and the current chapter see every heading of the Book. */
  async function loadOutline(propagateFailure = false): Promise<void> {
    const request = ++outlineRead;
    try {
      const binding = editor?.currentWindow() ?? currentWindow;
      const entries: OutlineProjection['entries'][number][] = [];
      let first: OutlineProjection | undefined;
      let cursor: string | null = null;
      for (let page = 0; page < MAX_OUTLINE_PAGES; page += 1) {
        const read: OutlineProjection = await api.getOutline({ manuscriptId: binding.manuscriptId, branchId: binding.branchId, cursor });
        if (destroyed || request !== outlineRead) return;
        first ??= read;
        entries.push(...read.entries);
        cursor = read.nextCursor;
        if (cursor === null) break;
      }
      if (first) chapterReview?.load(first.chapterReview, first.workingDigest);
      outlineEntries = entries;
      outlineTruncated = cursor !== null;
      paintOutline();
    } catch (error) {
      setStatus(rendererErrorMessage(error, '无法读取稿件结构。'), 'error');
      if (propagateFailure) throw error;
    }
  }

  const showJobProgress = (job: ServiceJobProjection): void => {
    activeJob = job;
    updateServiceControls();
    const progress = job.progress.total > 0 ? ` ${job.progress.completed.toLocaleString('zh-CN')} / ${job.progress.total.toLocaleString('zh-CN')}` : '';
    searchSummary.textContent = `${job.progress.label}${progress}`;
  };

  async function runOwnedServiceJob(start: () => Promise<ServiceJobProjection>): Promise<ServiceJobProjection> {
    if (serviceJobBusy()) throw new Error('已有一项全稿本地操作正在处理；请等待或取消当前操作。');
    serviceJobStarting = true;
    delete cancelJob.dataset['cancellationTargetJobId'];
    updateServiceControls();
    try {
      const initial = await start();
      serviceJobStarting = false;
      activeJob = initial;
      updateServiceControls();
      let completed = await awaitServiceJob(initial, showJobProgress);
      if (cancellationRequestedJobId === initial.jobId && cancellationRequest) {
        completed = await cancellationRequest;
      }
      return completed;
    } finally {
      if (activeJob && cancellationRequestedJobId === activeJob.jobId) {
        cancellationRequestedJobId = undefined;
        cancellationRequest = undefined;
      }
      serviceJobStarting = false;
      activeJob = undefined;
      updateServiceControls();
    }
  }

  async function cancelActiveServiceJob(): Promise<void> {
    const target = activeJob;
    if (!target || (target.state !== 'queued' && target.state !== 'running')) return;
    cancelJob.disabled = true;
    cancelJob.dataset['cancellationTargetJobId'] = target.jobId;
    cancellationRequestedJobId = target.jobId;
    const request = (async (): Promise<ServiceJobProjection> => {
      try {
        return await api.cancelServiceJob({ jobId: target.jobId });
      } catch (error) {
        const preview = replacementPreview;
        if (target.kind !== 'replacement' || !preview) throw error;
        const dismissal = await api.dismissReplacementPreview({ previewId: preview.previewId });
        if (dismissal.state !== 'cancelled') throw error;
        return {
          ...target,
          state: 'cancelled',
          result: null,
          failure: null,
          progress: { ...target.progress, label: '替换准备已取消' },
        };
      }
    })();
    cancellationRequest = request;
    try {
      const result = await request;
      if (activeJob?.jobId === target.jobId) showJobProgress(result);
      if (result.state === 'cancelled') {
        setStatus(result.progress.label, 'success');
      } else if (result.state === 'completed') {
        setStatus('本地操作已在取消请求到达前完成；未记录取消。', 'busy');
      } else if (result.state === 'failed') {
        setStatus(result.failure?.message ?? '本地操作已失败，未记录取消。', 'error');
      } else {
        setStatus('取消请求尚未成为终态；当前操作仍在处理。', 'busy');
      }
    } catch (error) {
      setStatus(rendererErrorMessage(error, '无法确认当前本地操作的取消状态。'), 'error');
    } finally {
      updateServiceControls();
    }
  }

  const setInclusionControlsLocked = (locked: boolean): void => {
    for (const control of searchResults.querySelectorAll<HTMLInputElement>('.match-inclusion input[type="checkbox"]')) {
      control.disabled = locked;
      control.setAttribute('aria-disabled', locked ? 'true' : 'false');
    }
    searchResults.dataset['inclusionLocked'] = locked ? 'true' : 'false';
  };

  const clearReplacementPresentation = (): void => {
    replacementPreview = undefined;
    replacementReview.hidden = true;
    replacementReview.replaceChildren();
    setInclusionControlsLocked(false);
    updateServiceControls();
  };

  async function dismissVisibleReplacementPreview(): Promise<void> {
    const preview = replacementPreview;
    if (!preview) return;
    const dismissal = await api.dismissReplacementPreview({ previewId: preview.previewId });
    if (dismissal.previewId !== preview.previewId || dismissal.state !== 'cancelled') {
      throw new Error('替换预览取消确认无效。');
    }
    if (replacementPreview?.previewId === preview.previewId) clearReplacementPresentation();
  }

  // After an edit the result set is marked stale, not discarded (ADR 0096 §3): its rows stay, read as past, and nothing acts on
  // them until 查找全稿 runs again; the replacement preview and the way back, bound to the exact state, are gone.
  const clearSearchPresentation = (message: string, stale = false): void => {
    searchPresentationStale = false;
    searchPage = undefined;
    searchReturn = undefined;
    activeMatchIndex = null;
    searchPageOffset = 0;
    excludedMatchIds.clear();
    updateExclusionSummary();
    clearReplacementPresentation();
    const keep = stale && searchResults.childElementCount > 0;
    if (keep) {
      for (const control of searchResults.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input')) control.disabled = true;
      searchResults.dataset['inclusionLocked'] = 'true';
      searchResults.dataset['searchStale'] = 'true';
    } else {
      searchResults.replaceChildren();
      delete searchResults.dataset['searchStale'];
    }
    previousResults.hidden = true;
    nextResults.hidden = true;
    returnFromSearch.hidden = true;
    searchSummary.textContent = keep ? `${SEARCH_STALE_LINE}${message}` : message;
    updateServiceControls();
  };

  async function invalidateSearchState(reason: string, terminalPreviewId?: string): Promise<void> {
    if (searchInvalidation) return searchInvalidation;
    searchPresentationStale = true;
    updateServiceControls();
    const pending = (async () => {
      previousResults.hidden = true;
      nextResults.hidden = true;
      returnFromSearch.hidden = true;
      setInclusionControlsLocked(true);
      searchSummary.textContent = reason;
      const preview = replacementPreview;
      if (preview && preview.previewId !== terminalPreviewId) await dismissVisibleReplacementPreview();
      clearSearchPresentation(reason, true);
    })();
    searchInvalidation = pending;
    try {
      await pending;
    } finally {
      if (searchInvalidation === pending) searchInvalidation = undefined;
    }
  }

  const searchStateIsStale = (): boolean => {
    if (!editor) return false;
    const persisted = searchPage ?? replacementPreview ?? searchReturn?.window;
    if (!persisted) return false;
    const binding = editor.currentWindow();
    return binding.revisionId !== persisted.revisionId ||
      binding.journalSequence !== persisted.journalSequence || binding.workingDigest !== persisted.workingDigest;
  };

  async function invalidateSearchIfStale(reason: string): Promise<void> {
    if (searchStateIsStale()) await invalidateSearchState(reason);
  }

  async function runSearch(): Promise<void> {
    if (navigationMode === 'outline') showNavigationMode('find');
    if (authoritativeMutationBusy() || serviceJobBusy()) return;
    const query = searchInput.value.normalize('NFC');
    const refusal = searchQueryRefusal(query);
    if (refusal !== null) {
      setStatus(refusal, 'error');
      searchInput.focus();
      return;
    }
    try {
      const completed = await runOwnedServiceJob(async () => {
        await dismissVisibleReplacementPreview();
        clearSearchPresentation('正在开始新的全稿查找…');
        const binding = editor?.currentWindow() ?? currentWindow;
        return api.startSearch({ manuscriptId: binding.manuscriptId, branchId: binding.branchId, query });
      });
      if (completed.state === 'cancelled') {
        searchSummary.textContent = '查找已取消；当前本地编辑不受影响。';
        return;
      }
      if (completed.kind !== 'search' || !completed.result || !('searchId' in completed.result)) {
        throw new Error('查找结果绑定无效。');
      }
      await loadSearchResults(null, completed.result.searchId);
    } catch (error) {
      setStatus(rendererErrorMessage(error, '全稿查找未完成。'), 'error');
    }
  }

  async function returnToSearchPosition(): Promise<void> {
    if (authoritativeMutationBusy() || !(await settleLocalEdit()) || !editor) return;
    // The match is already visible while its arrival is still settling. An immediate explicit return
    // waits for those frames, rather than being dropped by navigate's viewport-navigation guard.
    while (edgeNavigation) {
      await navigationIdle;
      if (destroyed) return;
    }
    if (!searchReturn) return;
    const binding = editor.currentWindow();
    if (
      binding.revisionId !== searchReturn.window.revisionId ||
      binding.journalSequence !== searchReturn.window.journalSequence ||
      binding.workingDigest !== searchReturn.window.workingDigest
    ) {
      setStatus('稿件已变化；查找前的精确选择与滚动锚点无法按原绑定恢复。', 'error');
      return;
    }
    const restored = await navigate(
      { kind: 'window-start', blockId: searchReturn.window.blocks[0]!.blockId },
      searchReturn.continuity,
    );
    if (restored) setStatus(`已返回查找前的精确选择与滚动位置；${positionWords(currentWindow)}。`, 'success');
  }

  async function loadSearchResults(cursor: string | null, searchId?: string, direction: 'next' | 'previous' | null = null): Promise<void> {
    const id = searchId ?? searchPage?.searchId;
    if (!id) return;
    const before = searchPage;
    const page = await api.getSearchResults({ searchId: id, cursor });
    const binding = editor?.currentWindow() ?? currentWindow;
    if (
      page.revisionId !== binding.revisionId || page.journalSequence !== binding.journalSequence ||
      page.workingDigest !== binding.workingDigest
    ) throw new Error('搜索结果已绑定到旧稿件状态，请重新查找。');
    searchPageOffset = cursor === null || before === undefined || before.searchId !== page.searchId ? 0
      : direction === 'next' ? searchPageOffset + before.results.length
        : direction === 'previous' ? Math.max(0, searchPageOffset - MAX_SEARCH_RESULTS) : searchPageOffset;
    activeMatchIndex = null;
    searchPage = page;
    searchPresentationStale = false;
    searchResults.replaceChildren();
    delete searchResults.dataset['searchStale'];
    searchSummary.textContent = `“${page.query}” · 范围：${page.scopeLabel} · 共 ${page.totalMatches.toLocaleString('zh-CN')} 处`;
    for (const [index, match] of page.results.entries()) {
      const row = element('article', 'search-result');
      row.dataset['matchId'] = match.matchId;
      const open = button('', 'quiet', () => void activateMatch(index));
      const context = element('span', 'search-result-context');
      // Each occurrence of the query in the words shown is marked (Issue #1409).
      const excerpt = searchResultExcerpt(match.context, page.query, match.fromGrapheme);
      for (const part of searchContextParts(excerpt, page.query)) {
        context.append(part.match ? element('mark', 'search-match-highlight', part.text) : document.createTextNode(part.text));
      }
      open.append(element('span', 'search-result-heading', match.headingLabel), context);
      open.setAttribute('aria-label', `${match.headingLabel}：${match.context}`);
      const includeLabel = element('label', 'match-inclusion');
      includeLabel.hidden = navigationMode !== 'replace';
      const include = element('input');
      include.type = 'checkbox';
      include.dataset['matchId'] = match.matchId;
      include.checked = !excludedMatchIds.has(match.matchId);
      include.setAttribute('aria-describedby', exclusionSummary.id);
      include.addEventListener('change', () => {
        if (replacementPreview) {
          include.checked = !excludedMatchIds.has(match.matchId);
          return;
        }
        if (include.checked) {
          excludedMatchIds.delete(match.matchId);
        } else if (excludedMatchIds.size >= MAX_REPLACEMENT_EXCLUSIONS) {
          include.checked = true;
          setStatus(`最多只能排除 ${MAX_REPLACEMENT_EXCLUSIONS.toLocaleString('zh-CN')} 处匹配。`, 'error');
        } else if (searchPage && excludedMatchIds.size + 1 >= searchPage.totalMatches) {
          include.checked = true;
          setStatus('至少保留一处精确匹配用于替换。', 'error');
        } else {
          excludedMatchIds.add(match.matchId);
        }
        updateExclusionSummary();
        updateServiceControls();
      });
      include.setAttribute('aria-label', `纳入替换：${match.headingLabel}：${excerpt}`);
      includeLabel.title = '纳入替换';
      includeLabel.append(include);
      row.append(includeLabel, open);
      searchResults.append(row);
    }
    previousResults.hidden = page.previousCursor === null;
    nextResults.hidden = page.nextCursor === null;
    setInclusionControlsLocked(replacementPreview !== undefined);
    updateExclusionSummary();
    updateServiceControls();
  }

  /** `m / N`, the ↑/↓ controls, the active result's frame and the 导航 badge (Issue #1409), from the results as they stand. */
  function paintMatchPosition(): void {
    const total = searchPage !== undefined && !searchPresentationStale ? searchPage.totalMatches : 0;
    const ordinal = activeMatchIndex === null ? null : searchPageOffset + activeMatchIndex;
    matchPosition.textContent = searchPage === undefined || searchPresentationStale ? '' : `${ordinal === null ? '–' : (ordinal + 1).toLocaleString('zh-CN')} / ${total.toLocaleString('zh-CN')}`;
    previousMatch.disabled = nextMatch.disabled = authoritativeMutationBusy() || serviceJobBusy() || (searchPage !== undefined && !searchPresentationStale && total === 0);
    for (const [index, row] of [...searchResults.querySelectorAll<HTMLElement>('.search-result')].entries()) {
      const active = !searchPresentationStale && index === activeMatchIndex;
      row.dataset['activeMatch'] = String(active);
      if (active) row.setAttribute('aria-current', 'true'); else row.removeAttribute('aria-current');
    }
    updateNavigationBadge();
  }

  /** The 导航 badge counts the active search's hits and nothing else; no search, or a stale one, shows none. */
  function updateNavigationBadge(): void {
    const badge = navigationEntry.querySelector<HTMLElement>('.edge-badge');
    if (badge === null) return;
    const count = searchPage !== undefined && !searchPresentationStale ? searchPage.totalMatches : 0;
    badge.dataset['count'] = String(count);
    badge.hidden = count === 0;
    badge.title = count === 0 ? '' : searchHitsTitle(count);
    updateEdgeName(navigationEntry);
  }

  /** One result made the active match: the editor selects its exact range, and focus goes back to the field that asked. */
  async function activateMatch(index: number, returnFocus: HTMLElement | null = null): Promise<void> {
    const match = searchPage?.results[index];
    if (match === undefined) return;
    activeMatchIndex = index;
    paintMatchPosition();
    searchResults.querySelector<HTMLElement>('.search-result[data-active-match="true"]')?.scrollIntoView?.({ block: 'nearest' });
    await jumpToSearchMatch(match);
    if (!destroyed && returnFocus !== null) returnFocus.focus({ preventScroll: true });
  }

  /** The match `ordinal` among all of them, reading the pages before it as needed. */
  async function activateOrdinal(ordinal: number, returnFocus: HTMLElement | null = null): Promise<void> {
    if (searchPage === undefined) return;
    if (ordinal < searchPageOffset) await loadSearchResults(null);
    while (searchPage !== undefined && ordinal >= searchPageOffset + searchPage.results.length && searchPage.nextCursor !== null) {
      await loadSearchResults(searchPage.nextCursor, undefined, 'next');
    }
    if (searchPage === undefined || searchPage.results.length === 0) return;
    await activateMatch(Math.min(ordinal - searchPageOffset, searchPage.results.length - 1), returnFocus);
  }

  /**
   * ↑ / ↓, Enter and Shift+Enter (Issue #1409): the next or previous match, across result pages and round from the last to the
   * first. A query that changed since the results were read is searched first, and its first match taken.
   */
  async function stepMatch(direction: 1 | -1, returnFocus: HTMLElement | null = null): Promise<void> {
    if (authoritativeMutationBusy() || serviceJobBusy()) return;
    const query = searchInput.value.normalize('NFC');
    if (searchPage === undefined || searchPresentationStale || searchPage.query !== query) {
      await runSearch();
      if (searchPage !== undefined && !searchPresentationStale && searchPage.totalMatches > 0) await activateMatch(0, returnFocus);
      return;
    }
    const total = searchPage.totalMatches;
    if (total === 0) return;
    const current = activeMatchIndex === null ? (direction === 1 ? -1 : 0) : searchPageOffset + activeMatchIndex;
    const next = (current + direction + total) % total;
    try {
      await activateOrdinal(next, returnFocus);
    } catch (error) {
      setStatus(rendererErrorMessage(error, '无法移动到该匹配。'), 'error');
    }
  }

  async function jumpToSearchMatch(match: SearchResultsProjection['results'][number]): Promise<void> {
    if (authoritativeMutationBusy() || !(await settleLocalEdit()) || !editor) return;
    const binding = editor.currentWindow();
    if (!searchPage || binding.revisionId !== searchPage.revisionId ||
        binding.journalSequence !== searchPage.journalSequence || binding.workingDigest !== searchPage.workingDigest) {
      setStatus('稿件已变化；请重新查找后再跳转到精确范围。', 'error');
      return;
    }
    if (!searchReturn) {
      searchReturn = { window: editor.currentWindow(), continuity: editor.captureContinuity() };
      returnFromSearch.hidden = false;
    }
    // Keep the click's return origin before waiting: a viewport arrival already in flight may land
    // meanwhile. The explicit search command follows it instead of vanishing behind its guard.
    while (edgeNavigation) {
      await navigationIdle;
      if (destroyed) return;
    }
    if (authoritativeMutationBusy() || !editor) return;
    const arrived = editor.currentWindow();
    if (!searchPage || arrived.revisionId !== searchPage.revisionId ||
        arrived.journalSequence !== searchPage.journalSequence || arrived.workingDigest !== searchPage.workingDigest) {
      setStatus('稿件已变化；请重新查找后再跳转到精确范围。', 'error');
      return;
    }
    const selected = await navigate({ kind: 'block', blockId: match.blockId }, undefined, false,
      () => editor?.selectRange(match.blockId, match.fromGrapheme, match.toGrapheme) === true);
    if (selected) editor?.highlightAppliedRange(match.blockId, match.fromGrapheme, match.toGrapheme);
    else {
      setStatus('无法在当前稿件状态中精确定位该匹配。', 'error');
    }
  }

  /** The replacement as it stands now, or why it cannot be sent. */
  const replacementWords = (): { query: string; replacement: string } | null => {
    const query = searchInput.value.normalize('NFC');
    const replacement = replacementInput.value.normalize('NFC');
    const refusal = searchQueryRefusal(query) ?? replacementRefusal(replacement) ?? (replacement === query ? REPLACE_SAME_LINE : null);
    if (refusal !== null) { setStatus(refusal, 'error'); return null; }
    return { query, replacement };
  };
  const searchIsFresh = (query: string): boolean => searchPage !== undefined && !searchPresentationStale && searchPage.query === query;

  /**
   * 替换当前处 (Issue #1409, #1411): the active match becomes one revision of the editor's — `编辑替换「A」→「B」`, applied at once
   * with its card — and the next match is taken. Before any match is active the first click takes the next one.
   */
  async function replaceCurrent(): Promise<void> {
    if (authoritativeMutationBusy() || serviceJobBusy() || editorialMarks === undefined || editor === undefined) return;
    const words = replacementWords();
    if (words === null) return;
    if (!searchIsFresh(words.query) || activeMatchIndex === null) { await stepMatch(1); return; }
    const match = searchPage!.results[activeMatchIndex]!;
    const ordinal = searchPageOffset + activeMatchIndex;
    const range = editor.selectedRange();
    if (range.kind !== 'range' || range.blockId !== match.blockId || range.fromGrapheme !== match.fromGrapheme || range.toGrapheme !== match.toGrapheme) {
      await activateMatch(activeMatchIndex);
      return;
    }
    const applied = await editorialMarks.recordAndApplyEditorRevision(range, words.replacement, replacementRevisionRationale(words.query, words.replacement));
    if (applied === null || destroyed) return;
    await runSearch();
    if (searchPage === undefined || searchPresentationStale || searchPage.totalMatches === 0) {
      setStatus(REPLACE_LAST_LINE, 'success');
      return;
    }
    // The occurrence just replaced is gone from the results unless the replacement holds the query again.
    const next = words.replacement.includes(words.query) ? ordinal + 1 : ordinal;
    await activateOrdinal(next % searchPage.totalMatches);
  }

  /** What a technical reader may open on a replacement (ADR 0096 §3): its scope, rule, counts and representative contexts. */
  function renderReplacementDetails(preview: ReplacementPreviewProjection): void {
    if (!technicalLayerVisible) return;
    const details = element('details', 'replacement-details');
    details.append(element('summary', undefined, '替换详情'));
    const scope = element('p', 'field-note', `范围：${preview.scopeLabel}${technicalWords(` · 绑定修订版 ${preview.revisionLabel} · 修订日志序号 ${preview.journalSequence}`)} · ${preview.matchingRule} · 纳入 ${preview.includedMatches} 处 · 排除 ${preview.excludedMatches} 处 · ${preview.inclusionRule}`);
    const exclusions = element('pre', 'replacement-exclusions', preview.excludedMatchIds.length > 0 ? preview.excludedMatchIds.join('\n') : '（无排除项）');
    exclusions.setAttribute('aria-label', '精确排除匹配标识清单');
    const contexts = element('ul');
    for (const match of preview.representativeContexts) contexts.append(element('li', undefined, `${match.headingLabel}：${match.context}`));
    details.append(element('p', undefined, `查找“${preview.query}”，替换为“${preview.replacement}”`), scope, exclusions, contexts);
    replacementReview.replaceChildren(details);
    replacementReview.hidden = false;
  }

  /**
   * One match of 全部替换 stands where the author and the editor settled the words, so none was written (Issue #1935). The matches are
   * as fresh as they were: the editor leaves the settled ones out and replaces the rest, or reopens the exchange.
   */
  async function askAboutMatches(searchId: string): Promise<void> {
    await dismissVisibleReplacementPreview();
    const matches: SearchResultsProjection['results'][number][] = [];
    for (let cursor: string | null = null, more = true; more;) {
      const read: SearchResultsProjection = await api.getSearchResults({ searchId, cursor });
      matches.push(...read.results.filter(({ matchId }) => !excludedMatchIds.has(matchId)));
      cursor = read.nextCursor; more = cursor !== null;
    }
    const exclude = (ids: readonly string[]): void => {
      for (const id of ids) excludedMatchIds.add(id);
      for (const box of searchResults.querySelectorAll<HTMLInputElement>('.match-inclusion input')) box.checked = !excludedMatchIds.has(box.dataset['matchId']!);
      updateExclusionSummary();
      updateServiceControls();
    };
    /** At least one match stays in, and the service takes a bounded list. */
    const fits = (ids: readonly string[]): boolean => ids.length < matches.length && excludedMatchIds.size + ids.length <= MAX_REPLACEMENT_EXCLUSIONS;
    await agreedPlaces!.ask({
      targets: matches.map(({ matchId, blockId, fromGrapheme, toGrapheme }) => ({ id: matchId, range: { blockId, fromGrapheme, toGrapheme } })),
      keep: async (ids) => { if (fits(ids)) exclude(ids); },
      skip: (ids) => {
        if (!fits(ids)) { setStatus(`最多只能排除 ${MAX_REPLACEMENT_EXCLUSIONS.toLocaleString('zh-CN')} 处匹配。`, 'error'); replaceAllButton.focus(); return; }
        exclude(ids);
        void replaceAll().then(() => { if (document.activeElement === document.body) replaceAllButton.focus(); });
      },
      back: () => replaceAllButton.focus(),
    });
  }

  /**
   * 全部替换（N 处） (Issue #1409, #1411): one click. The exact match set is prepared, frozen and validated against the state it was
   * found in, exactly as before, and then every included match is written as its own applied revision with its card, in one
   * transaction — all of them or none.
   */
  async function replaceAll(): Promise<void> {
    if (authoritativeMutationBusy() || serviceJobBusy() || editor === undefined) return;
    const words = replacementWords();
    if (words === null) return;
    if (!searchIsFresh(words.query)) await runSearch();
    if (!searchIsFresh(words.query)) return;
    const page = searchPage!;
    if (page.totalMatches === 0) { setStatus(REPLACE_NOTHING_LINE, 'error'); return; }
    const exclusions = [...excludedMatchIds];
    if (exclusions.length > MAX_REPLACEMENT_EXCLUSIONS || exclusions.length >= page.totalMatches) {
      setStatus('替换排除清单超出上限或没有保留任何精确匹配。', 'error');
      return;
    }
    let previewId: string | undefined;
    let committed = false;
    try {
      setStatus('正在替换…', 'busy');
      const prepared = await runOwnedServiceJob(async () => {
        await dismissVisibleReplacementPreview();
        const created = await api.prepareReplacement({ searchId: page.searchId, replacement: words.replacement, excludedMatchIds: exclusions });
        previewId = created.previewId;
        replacementPreview = created;
        setInclusionControlsLocked(true);
        return api.startReplacementCommit({ previewId: created.previewId });
      });
      if (prepared.state === 'cancelled') {
        clearReplacementPresentation();
        setStatus('替换已取消；稿件未发生替换。', 'success');
        return;
      }
      if (prepared.kind !== 'replacement' || !prepared.result || !('replacement' in prepared.result)) throw new Error('替换准备结果绑定无效。');
      replacementPreview = await api.freezeReplacement({ previewId: prepared.result.previewId, excludedMatchIds: [...prepared.result.excludedMatchIds] });
      renderReplacementDetails(replacementPreview);
      const frozenId = replacementPreview.previewId;
      const written = await runAuthoritativeMutation(async () => {
        const validated = await runOwnedServiceJob(() => api.startReplacementCommit({ previewId: frozenId }));
        if (validated.state === 'cancelled') throw new Error('替换已在写入前取消；稿件未发生替换。');
        if (validated.kind !== 'replacement' || validated.result !== null) throw new Error('冻结匹配复核结果绑定无效。');
        return api.commitReplacementRevisions({ previewId: frozenId, windowStartBlockId: editor!.currentWindow().blocks[0]!.blockId });
      }, async (result) => {
        committed = true;
        await invalidateSearchState('稿件已替换；先前搜索结果和返回位置已失效。', result.previewId);
        await loadOutline(true);
      });
      if (!written) {
        if (!authoritativeMutation && !committed && refusedAsAgreed) {
          try { await askAboutMatches(page.searchId); } catch (error) { setStatus(rendererErrorMessage(error, '没有替换；请重新查找后再试。'), 'error'); }
        } else if (!authoritativeMutation && !committed) {
          try { await invalidateSearchState('替换未提交；请重新查找后再试。'); } catch (error) { setStatus(rendererErrorMessage(error, '无法关闭未提交的替换预览。'), 'error'); }
        }
        return;
      }
      editorialMarks?.refreshComments();
      manuscriptRail?.refresh();
      setStatus(written.completionLabel, 'success');
      // The button that was pressed went inert while the manuscript was written. Give the keyboard to the text, where Ctrl+Z
      // takes the whole replacement back, unless the editor has gone elsewhere meanwhile (Issue #1958).
      const focused = document.activeElement;
      if (!destroyed && (focused === null || focused === document.body || navigator.contains(focused))) editor?.focus();
    } catch (error) {
      if (previewId !== undefined && !committed) {
        try {
          await api.dismissReplacementPreview({ previewId });
          if (replacementPreview?.previewId === previewId) clearReplacementPresentation();
        } catch {
          if (replacementPreview?.previewId === previewId) setInclusionControlsLocked(true);
        }
      }
      setStatus(rendererErrorMessage(error, '替换未完成。'), 'error');
    }
  }

  async function saveMilestone(): Promise<void> {
    if (authoritativeMutationBusy() || !editor) return;
    const purposeKind = chosenPurpose();
    const blockers = milestoneBlockers();
    if (purposeKind === null || blockers.length > 0) {
      setStatus(milestoneSaveReason(blockers) ?? '里程碑未保存。', 'error');
      (purposeKind === null ? purposeRadios[0]! : customPurpose).focus();
      return;
    }
    try {
      const saved = await runAuthoritativeMutation(() => {
        const binding = editor!.currentWindow();
        // A frozen purpose carries no words of its own; 自行输入 carries the editor's (Issue #414).
        return api.saveMilestone({
          manuscriptId: binding.manuscriptId,
          branchId: binding.branchId,
          label: milestoneLabelValue(),
          purposeKind,
          purpose: purposeKind === 'custom' ? customPurpose.value : null,
          note: note.value,
        });
      }, async () => {
        milestoneSection.open = false;
        resetMilestoneForm(authoritativeMutationBusy());
        await invalidateSearchIfStale('稿件修订版已变化；先前搜索结果和返回位置已失效。');
        await loadOutline(true);
      });
      if (!saved) return;
      refreshMilestonePersistence(true);
      setStatus(saved.completionLabel, 'success');
    } catch (error) {
      setStatus(rendererErrorMessage(error, '里程碑未保存。'), 'error');
    }
  }

  /**
   * Ctrl+Z and redo take back or replay one editor step (Issue #1654), an accepted 修改建议 included. A large step says so while
   * it runs; the answer names the step and its paragraph, and the view goes there. A step whose words changed since is set
   * aside by the service, which says where and why, in the error tone; nothing to undo or redo is said plainly. Words typed
   * just before are saved first, so they are the step Ctrl+Z takes back. The controls stand busy from the press on, the save
   * and the read of the step included, so no second press or command starts in between.
   */
  async function runHistory(action: 'undo' | 'redo'): Promise<void> {
    if (authoritativeMutationBusy() || !editor) return;
    const verb = action === 'undo' ? '撤销' : '重做';
    publishAuthoritativeMutationStarting(true);
    let next: Awaited<ReturnType<typeof api.inspectEditorHistory>> | null = null;
    try {
      if (!(await settleLocalEdit()) || !editor) return;
      const binding = editor.currentWindow();
      next = await Promise.resolve().then(() => api.inspectEditorHistory({ manuscriptId: binding.manuscriptId, branchId: binding.branchId })).catch(() => null);
    } finally {
      // runAuthoritativeMutation below marks them busy again in the same turn, before anything else can run.
      publishAuthoritativeMutationStarting(false);
    }
    if (!next) {
      setStatus('未能核对上一步，稿件没有改动。请重新读取后再试。', 'error');
      return;
    }
    const step = action === 'undo' ? next.undo : next.redo;
    if (step === null) {
      setStatus(`没有可${verb}的修改。`, 'success');
      return;
    }
    if (step.changeCount >= LARGE_STEP_CHANGES) setStatus(`正在${verb} ${step.changeCount.toLocaleString('zh-CN')} 处修改…`, 'busy');
    try {
      const result = await runAuthoritativeMutation(() => {
        const current = editor!.currentWindow();
        const input = { manuscriptId: current.manuscriptId, branchId: current.branchId, expectedWorkingDigest: current.workingDigest };
        return action === 'undo' ? api.undoManuscript({ ...input, expectedStepId: step.stepId }) : api.redoManuscript(input);
      }, async () => {
        await invalidateSearchIfStale('稿件历史状态已变化；先前搜索结果和返回位置已失效。');
        await loadOutline(true);
      });
      if (!result) return;
      // The view goes to the place: within the window the paragraph is brought into view where it stands; outside it the
      // window is opened there.
      if (!result.blocked && result.anchorBlockId !== null) {
        const shown = editorWindow.querySelector<HTMLElement>(`[data-block-id="${result.anchorBlockId}"]`);
        if (shown !== null) shown.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        else await navigate({ kind: 'block', blockId: result.anchorBlockId });
      }
      setStatus(result.completionLabel, result.blocked ? 'error' : 'success');
    } catch (error) {
      setStatus(rendererErrorMessage(error, `${verb}未完成。`), 'error');
    }
  }

  milestoneName.addEventListener('input', () => syncMilestoneForm(authoritativeMutationBusy()));
  for (const radio of purposeRadios) radio.addEventListener('change', () => syncMilestoneForm(authoritativeMutationBusy()));
  customPurpose.addEventListener('input', () => syncMilestoneForm(authoritativeMutationBusy()));
  let viewportWidth = editorWindow.clientWidth;
  let viewportHeight = editorWindow.clientHeight;
  let reflowScroll: { top: number } | undefined;
  const noteViewportResize = (): void => {
    updateScrollChrome();
    if (viewportWidth === editorWindow.clientWidth && viewportHeight === editorWindow.clientHeight) return;
    viewportWidth = editorWindow.clientWidth;
    viewportHeight = editorWindow.clientHeight;
    const mark = { top: editorWindow.scrollTop };
    reflowScroll = mark;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (reflowScroll === mark) reflowScroll = undefined;
    }));
  };
  viewportObserver = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(noteViewportResize);
  viewportObserver?.observe(editorWindow);
  editorWindow.addEventListener('scroll', () => {
    // Panel/status reflow can clamp the viewport at an edge. That scroll did not ask to change windows.
    // Read dimensions here as well: the browser may deliver scroll before its ResizeObserver callback.
    noteViewportResize();
    if (reflowScroll?.top === editorWindow.scrollTop) return;
    // Paging at an edge answers the reader's scroll. A position the editor restored itself — after an
    // arrival, a journal acknowledgement or an authoritative refresh — is not that, even when it rests
    // at the pane's top or bottom: the guards below lapse as soon as their operation ends, which can be
    // a frame before the restore's own `scroll` event arrives (#474). The Mark surface moves the pane too:
    // a card brought into view, or the pane settling once a card's height is gone. So does the column measure, putting the
    // reading block back after a right-hand column changed.
    if (authoritativeMutationBusy() || edgeNavigation || editor?.isComposing() || editor?.isOwnScroll() || editorialMarks?.ownsScroll() || columnMeasure?.ownsScroll()) return;
    const atStart = editorWindow.scrollTop <= 0 && currentWindow.previousCursor !== null;
    const atEnd = editorWindow.scrollTop + editorWindow.clientHeight >= editorWindow.scrollHeight - 1 && currentWindow.nextCursor !== null;
    if (!atStart && !atEnd) return;
    void navigateCursor(atStart ? 'previous' : 'next');
  });
  // Enter / Shift+Enter step through the matches (Issue #1409); a changed query is searched first. Focus stays in the field.
  searchInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing || authoritativeMutationBusy() || serviceJobBusy()) return;
    event.preventDefault();
    void stepMatch(event.shiftKey ? -1 : 1, searchInput);
  });
  searchInput.addEventListener('input', () => updateServiceControls());
  replacementInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing || authoritativeMutationBusy() || serviceJobBusy()) return;
    event.preventDefault();
    void (event.ctrlKey || event.metaKey ? replaceAll() : replaceCurrent());
  });

  function workbenchParts(): { mountDelivery?: MountWorkbenchPart; mountLightEdit?: MountWorkbenchPart } {
    const given = options.workbench;
    return {
      ...(given?.mountDelivery === undefined ? {} : { mountDelivery: (root, scope, resume) => {
        const held = given.mountDelivery!(root, { ...scope }, resume === null ? undefined : resume as Pick<DeliveryKey, 'view' | 'audience'>);
        held.onDelivered?.(() => void workbench?.store.readReturns());
        return { flush: () => held.flush(), refresh: () => void held.refresh?.(), destroy: () => held.destroy(), place: () => { const place = held.place?.(); return place === undefined ? undefined : { view: place.view, audience: place.audience }; } };
      } }),
      ...(given?.mountLightEdit === undefined ? {} : { mountLightEdit: (root, { runId, revisionId }) => {
        // Its preview reads the whole revision's mechanical items, so it is made when the editor asks for it.
        let held: ReturnType<NonNullable<ManuscriptWorkbenchOptions['mountLightEdit']>> | undefined;
        // The ledger's answer to this part's own write must not take away the 整批撤销 it offers for it.
        let writing = false;
        const open = button('核对机械修改…', 'secondary', () => {
          const seat = editorSeat();
          held = given.mountLightEdit!({ ...seat.scope, reviewRunId: runId, revisionId }, { ...seat, changed: async () => { writing = true; try { await seat.changed(); } finally { writing = false; } } });
          root.replaceChildren(held.panel);
          void held.preview();
        });
        open.dataset['lightEditOpen'] = '';
        root.replaceChildren(open);
        return { changed: () => { if (!writing) held?.invalidate(); }, destroy: () => { held?.dispose(); root.replaceChildren(); } };
      } }),
    };
  }

  function editorSeat(): WorkbenchEditorSeat {
    const ready = (): boolean => !destroyed && editor !== undefined && !editor.isComposing() && !dirty && !saving && !retryRequired && !authoritativeMutationBusy() && !edgeNavigation;
    return {
      scope: { bookId: initialWindow.bookId, manuscriptId: initialWindow.manuscriptId, branchId: initialWindow.branchId },
      ready,
      locate: ({ blockId, fromGrapheme, toGrapheme }) => void navigate({ kind: 'block', blockId }, undefined, false, () => editor?.selectRange(blockId, fromGrapheme, toGrapheme) === true)
        .then((found) => { if (found) editor?.highlightAppliedRange(blockId, fromGrapheme, toGrapheme); else if (!destroyed) setStatus('无法在当前稿件里精确定位这一处。', 'error'); },
          (error: unknown) => setStatus(rendererErrorMessage(error, '无法移动到该稿件位置。'), 'error')),
      rememberSelection: () => {
        const continuity = editor?.captureContinuity();
        return () => { if (continuity !== undefined && ready()) editor?.loadWindow(editor.currentWindow(), continuity); };
      },
      async locked(write) {
        if (!ready()) throw new Error('正文还有没写完的字，请完成后再试。');
        setAuthoritativeMutation(true);
        try { return await write(); } finally { setAuthoritativeMutation(false); }
      },
      async changed() {
        const first = editor?.currentWindow().blocks[0];
        if (first === undefined || !(await navigate({ kind: 'window-start', blockId: first.blockId }, editor!.captureContinuity()))) throw new Error('暂时无法显示最新稿件。');
        await invalidateSearchIfStale('稿件已改动；先前搜索结果和返回位置已失效。');
        await loadOutline(true);
        manuscriptRail?.refresh();
        await workbench?.store.refresh();
      },
    };
  }

  async function refreshMarks(): Promise<boolean> {
    if (!editor) return true;
    if (authoritativeMutationBusy() || edgeNavigation || editor.isComposing()) return false;
    if (!(await settleLocalEdit()) || !editor) return false;
    const binding = editor.currentWindow();
    const first = binding.blocks[0];
    if (first === undefined) return true;
    const next = await api.getManuscriptWindowAt({ manuscriptId: binding.manuscriptId, branchId: binding.branchId, target: { kind: 'window-start', blockId: first.blockId } });
    if (!editor) return true;
    // A save or a navigation that landed during the read makes the answer older than the screen: ask again (final review P3-1).
    if (editor.currentWindow() !== binding) return false;
    const step = marksRefreshStep(editor.currentWindow(), next, {
      floating: editorialMarks?.holdsFloating() === true,
      editor: authoritativeMutationBusy() || edgeNavigation || editor.isComposing(),
    });
    if (step === 'set-marks') {
      // The text is the text on screen: only the marks are new, so nothing open over the text is touched (review P2-7).
      editor.setMarks(next.marks, next.marksTruncated, next.marksPage);
      editorialMarks?.refreshComments();
      manuscriptRail?.refresh();
      const refreshed = [...(editorHost.dataset['marksRefreshed'] ?? '').split(',').filter((entry) => entry.length > 0), 'review-settled'].slice(-12);
      editorHost.dataset['marksRefreshed'] = refreshed.join(',');
      return true;
    }
    // The window itself moved on: it is loaded again only once nothing is open over the text, with the place taken now (P3-3).
    if (step === 'wait') return false;
    const continuity = editor.captureContinuity();
    windowLoadCause = 'review-settled';
    let loaded: boolean;
    try {
      loaded = editor.loadWindow(next, continuity);
    } finally {
      windowLoadCause = 'unnamed';
    }
    if (!loaded) return false;
    currentWindow = next;
    updateWindowChrome();
    return true;
  }

  async function jump(target: { blockId: string; markId: string | null }): Promise<boolean> {
    // The paragraph must stand in the manuscript before any return place is kept (Issue #423 review, P2-1): the words typed
    // just now are written first, so the read sees the manuscript as the editor has it, and a paragraph that is gone throws
    // here — to the caller's wording — leaving the return place, the chip and the window exactly as they were.
    if (!editor || !(await settleLocalEdit())) return false;
    const binding = editor.currentWindow();
    await api.getManuscriptWindowAt({ manuscriptId: binding.manuscriptId, branchId: binding.branchId, target: { kind: 'block', blockId: target.blockId } });
    // A move `navigate` would refuse without a word — a write in flight, a navigation under way — keeps and paints no return place (review P3-B).
    if (destroyed || authoritativeMutationBusy() || edgeNavigation) return false;
    const here = readingPlace();
    if (here !== null && here.blockId !== target.blockId) {
      const request = ++returnRequest;
      try {
        const retained = await preserveReturnPlace(here);
        if (!chipHost.isConnected || request !== returnRequest) return false;
        returnPlace = retained;
        returnReadFailed = false;
      } catch (error) {
        if (!chipHost.isConnected || request !== returnRequest) return false;
        returnReadFailed = true;
        paintReturnChip();
        setStatus(rendererErrorMessage(error, '无法保存返回位置，尚未跳转。'), 'error');
        return false;
      }
    }
    if (!(await navigate({ kind: 'block', blockId: target.blockId }))) { paintReturnChip(); return false; }
    if (!chipHost.isConnected) return false;
    paintReturnChip();
    if (target.markId !== null && editorialMarks !== undefined) await editorialMarks.openMark(target.markId);
    else landAt(target.blockId);
    return true;
  }

  editor = mountBoundedEditor({
    initialInputMode,
    host: editorHost,
    scrollContainer: editorWindow,
    platform: api.platform,
    initialWindow,
    flushJournalEdit: (input, action) => sendJournalEdit(api, input, action),
    readManuscriptImageChunk: (input) => api.readManuscriptImageChunk(input),
    onStateChange: (state) => {
      const closeRisk = authoritativeMutationBusy() || state.dirty || state.saving || state.retryRequired || (state.interrupted && state.dirty) ||
        (state.protection?.atRisk.characters ?? 0) > 0;
      // A write still in flight when the screen left settles the window's close risk; nothing on the departed screen changes.
      if (destroyed) {
        setCloseRisk(closeRisk);
        return;
      }
      dirty = state.dirty;
      saving = state.saving;
      retryRequired = state.retryRequired;
      editingInterrupted = state.interrupted;
      editorHost.dataset['editorPersistence'] = state.dirty || state.saving || state.retryRequired || state.interrupted ? 'pending' : 'confirmed';
      editorHost.dataset['journalSequence'] = String(state.journalSequence);
      journal.textContent = `修订日志序号 ${state.journalSequence}`;
      updatePersistenceMenu();
      // Editing Protection Mode (Issue #951): the header's protection surface, and the close guard while input is at risk (DUR-010).
      protectionSurface?.update(state.protection);
      setCloseRisk(closeRisk);
      if (editor) {
        const style = editor.currentBlockStyle();
        paragraphStyle.disabled = authoritativeMutationBusy() || state.interrupted || state.protection?.readOnly != null || style === null;
        if (style !== null) paragraphStyle.value = style.kind === 'heading' ? `heading-${style.level}` : style.kind;
        const editorWindowProjection = editor.currentWindow();
        const bindingChanged = editorWindowProjection.revisionId !== currentWindow.revisionId ||
          editorWindowProjection.journalSequence !== currentWindow.journalSequence ||
          editorWindowProjection.workingDigest !== currentWindow.workingDigest;
        if (bindingChanged) {
          currentWindow = editorWindowProjection;
          editorialMarks?.refreshComments();
          updateWindowChrome();
          void loadOutline();
          scheduleRailRefresh();
        }
        if (!authoritativeMutationBusy() && searchStateIsStale()) {
          void invalidateSearchState('稿件状态已变化；先前搜索结果、替换预览和查找返回位置已失效。').catch((error) => {
            setStatus(rendererErrorMessage(error, '无法取消已失效的替换预览。'), 'error');
          });
        }
      }
    },
    onAnnouncement: setStatus,
    onCommand: (command) => {
      if (command === 'search' || command === 'replace') {
        setNavigationOpen(true);
        showNavigationMode(command === 'replace' ? 'replace' : 'find');
        (command === 'search' ? searchInput : replacementInput).focus();
      }
      else if (command === 'undo' || command === 'redo') void runHistory(command);
      else void navigateCursor(command === 'previous-window' ? 'previous' : 'next');
    },
    // A window loaded keeps an open composer below its paragraph while it is still there (Issue #423 review, P2-3), and says what
    // loaded it — an authoritative refresh, or a navigation by its target — in the editor's `data-window-loads` (the last 12).
    onWindowLoaded: () => {
      columnMeasure?.resetReadingLine();
      analysisPositionSource = 'caret';
      localParagraphPanel?.refresh();
      editorialMarks?.reanchor();
      const loads = [...(editorHost.dataset['windowLoads'] ?? '').split(',').filter((entry) => entry.length > 0), windowLoadCause].slice(-12);
      editorHost.dataset['windowLoads'] = loads.join(',');
    },
  });
  // 查找, 查找结果 and 聚焦稿件 (Issue #936, plan slice 11c; KEY-002): the remappable commands of the manuscript on screen. The
  // dispatcher's Command Guard holds each back while an input method composes; they leave with the screen.
  editorCommandsOff = commandDispatcher.register({
    'edit.save': () => editor?.flush(),
    'edit.undo': () => runHistory('undo'),
    'edit.redo': () => runHistory('redo'),
    'edit.replace': () => { setNavigationOpen(true); showNavigationMode('replace'); replacementInput.focus(); },
    'edit.previousWindow': () => navigateCursor('previous'),
    'edit.nextWindow': () => navigateCursor('next'),
    'search.find': () => {
      setNavigationOpen(true);
      showNavigationMode('find');
      searchInput.focus();
    },
    'search.next': () => stepMatch(1),
    'search.previous': () => stepMatch(-1),
    'view.focusManuscript': () => editor?.focus(),
    // 专注模式 (Issue #951; ED-004): the same toggle as the header's 专注.
    'view.focusMode': () => focusMode.toggle(),
    'view.comments': () => { focusMode.leave(); setCommentsOpen(!rightColumn.commentsVisible()); },
    'view.previousPending': () => editorialMarks?.stepPending('previous'),
    'view.nextPending': () => editorialMarks?.stepPending('next'),
  });
  paintInputMode(editor.inputMode());
  // Typing moves every place behind the caret a little; the rail is read again once the typing rests,
  // never per keystroke, and its cost follows the chapters and marks, not the manuscript's length.
  const scheduleRailRefresh = (): void => {
    if (railRefreshTimer !== undefined) window.clearTimeout(railRefreshTimer);
    railRefreshTimer = window.setTimeout(() => {
      railRefreshTimer = undefined;
      manuscriptRail?.refresh();
    }, 1_200);
  };
  manuscriptRail = mountPositionRail({
    track: railTrack,
    api: api,
    binding: () => ({ manuscriptId: currentWindow.manuscriptId, branchId: currentWindow.branchId }),
    // A marker's paragraph gone between the rail's read and the click is said as the service says it.
    jumpToBlock: (blockId) => void surface.jump({ blockId, markId: null }).catch((error: unknown) => setStatus(rendererErrorMessage(error, '无法移动到该稿件位置。'), 'error')),
    // A jump commanded on the track leaves the keyboard there, so the next key moves the slider again (Issue #1767).
    jumpToProportion: (proportion) => navigate({ kind: 'proportion', proportion }, undefined, false, undefined, document.activeElement === railTrack),
    onRead: (rail) => {
      railProjection = rail;
      paintOutline();
      // The 批注 entry's badge and the 批注栏 header count the Book's pending marks (Issue #1523).
      updateCommentsBadge();
      editorialMarks?.bookPendingChanged();
      // The 导航 badge is the active search's hit count alone (Issue #1409); the marks are the 批注 entry's.
      updateNavigationBadge();
      const analysisBadge = analysisEntry.querySelector<HTMLElement>('.edge-badge')!;
      analysisBadge.dataset['count'] = String(rail.uncovered?.length ?? 0);
      analysisBadge.hidden = !rail.uncovered?.length;
      analysisBadge.title = '分析未覆盖处';
      updateEdgeName(analysisEntry);
    },
    onError: (error) => setStatus(rendererErrorMessage(error, '全稿位置轨未能更新。'), 'error'),
  });
  manuscriptRail.setPosition(initialWindow.position.proportion);
  manuscriptRail.refresh();
  const taskBadgeVisible = (): boolean => document.visibilityState !== 'hidden';
  let taskBadgePaused = false;
  const readTaskBadge = async (): Promise<void> => {
    if (taskBadgeReading || taskBadgePaused || destroyed || !taskBadgeVisible()) return;
    taskBadgeReading = true;
    let pollMs = 2_000;
    try {
      if (taskDrawer.view?.()?.kind === 'panel') return;
      const tasks = await api.inspectBookTasks();
      if (destroyed) return;
      if (!tasks.running) pollMs = 10_000;
      const count = tasks.groups.filter((group) => group.key !== 'recent').reduce((sum, group) => sum + group.total, 0);
      const badge = tasksEntry.querySelector<HTMLElement>('.edge-badge')!;
      badge.dataset['count'] = String(count);
      badge.hidden = count === 0;
      badge.title = `${count} 项进行中或等你处理的任务`;
      updateEdgeName(tasksEntry);
    } catch (error) {
      if (error instanceof BookOwnershipFailure) {
        taskBadgePaused = true;
        void error.recovered.then(() => { taskBadgePaused = false; if (!destroyed) void readTaskBadge(); });
        return;
      }
      // The task panel owns its retry/error surface; an unread count is never presented as zero.
      tasksEntry.querySelector<HTMLElement>('.edge-badge')!.hidden = true;
      updateEdgeName(tasksEntry);
    } finally {
      taskBadgeReading = false;
      if (!destroyed && !taskBadgePaused && taskBadgeVisible()) taskBadgeTimer = window.setTimeout(() => void readTaskBadge(), pollMs);
    }
  };
  function taskBadgeVisibility(): void {
    if (taskBadgeTimer !== undefined) window.clearTimeout(taskBadgeTimer);
    if (taskBadgeVisible()) void readTaskBadge();
  }
  if (!isDocument) {
    document.addEventListener('visibilitychange', taskBadgeVisibility);
    void readTaskBadge();
  }
  /** The Book's pending marks as the rail last read them (Issue #1523); nothing is shown before that first read. */
  function updateCommentsBadge(): void {
    const count = railProjection?.marks.length ?? 0;
    const badge = commentsEntry.querySelector<HTMLElement>('.edge-badge')!;
    badge.dataset['count'] = `${count}${railProjection?.marksTruncated === true ? '+' : ''}`;
    badge.hidden = count === 0;
    updateEdgeName(commentsEntry);
  }
  editorialMarks = mountEditorialMarks({
    comments: { host: commentsPane, enabled: () => rightColumn.commentsVisible() && !focusMode.active },
    ...(workbench === undefined ? {} : { judged: { holds: (markId: string) => workbench?.judges(markId) === true, open: (markId: string) => workbench?.openMark(markId) } }),
    scroll: editorWindow,
    host: editorHost,
    editor,
    api: api,
    busy: () => authoritativeMutationBusy() || serviceJobBusy(),
    // A mark changes what a Production Document's workflow waits on (N 条修改建议待处理), which its lens reads again.
    marksChanged: () => {
      manuscriptRail?.refresh();
      documentLens?.refresh();
    },
    openReviewFinding: (target) => void leaveForReview({ reviewRunId: target.reviewRunId, findingId: target.findingId }),
    openConflict: (markId) => void leaveForConflict(markId),
    openProposalWorkspace: () => void (async () => {
      try { if (!(await settleLocalEdit())) return; await rememberEntryPosition();
      if (destroyed) return;
      renderProposalWorkspace({ manuscriptId: currentWindow.manuscriptId, branchId: currentWindow.branchId, resultId: null }, initialWindow.bookId, bookTitle); }
      catch (error) { setStatus(rendererErrorMessage(error, '无法打开修改建议工作区。'), 'error'); }
    })(),
    // 书系知识 (Issue #63, S28b): a member Book's manuscript offers its selected words to each Series it is in; a Production
    // Document offers nothing of 书系.
    ...(isDocument ? {} : {
      seriesOf: (after) => api.inspectBookSeries({ bookId: initialWindow.bookId, membershipsAfter: after }),
      proposeSeriesKnowledge: (input: ProposeSeriesKnowledgeInput) => api.proposeSeriesKnowledge(input),
    }),
    // 就这段提问… (Issue #52, S17a): the Book's manuscript only; its dialogue comes to the foreground in the side slot.
    ...(isDocument ? {} : {
      askAboutSelection: (input: AskAboutSelectionInput) => api.askAboutSelection(input),
      onAsked: (dialogue: DialogueProjection) => taskDrawer.openDialogue(dialogue.bookId, dialogue.dialogueId, () => editorHost.querySelector<HTMLElement>('.ProseMirror')),
      // 润色这段 (Issue #842): the Book's manuscript only; the request is read again until it settles, and the new 修改建议 are
      // drawn from the window as the service holds it then.
      polish: {
        routes: () => api.inspectFastInteractionRoutes(),
        polish: (input: PolishSelectionInput) => api.polishSelection(input),
        inspect: async (taskId: string) => {
          const read = await api.inspectFastInteractionRequest({ requestId: taskId });
          if (read.kind !== 'editorial-polish') throw new Error('润色的结果不属于这次请求。');
          return read.polish;
        },
        marks: async () => {
          const shown = currentWindow;
          const read = await api.getManuscriptWindowAt({
            manuscriptId: shown.manuscriptId, branchId: shown.branchId, target: { kind: 'window-start', blockId: shown.blocks[0]!.blockId },
          });
          return read.blocks[0]?.blockId === shown.blocks[0]?.blockId ? { journalSequence: read.journalSequence, marks: read.marks, truncated: read.marksTruncated, page: read.marksPage } : null;
        },
      },
      // 就这段发起任务… (Issue #423, S77b): the Book's manuscript only; the prepared Task's plan opens in the side slot.
      startTaskOnSelection: {
        bookTitle,
        choices: selectionTaskOffer,
        procedures: selectionProcedureOffer,
        // The Context-bound Task Composer (Issue #423, slice 7a; TASK-001): exactly the selected words, in the side slot.
        compose: (reading: SelectionSpanReading) => taskDrawer.openComposer({
          bookId: initialWindow.bookId,
          bookTitle,
          origin: 'composer-selection',
          manuscript: { revisionLabel: reading.revisionLabel, journalSequence: reading.journalSequence, pending: false },
          ranges: [composerRangeOf(reading)],
        }, () => editorHost.querySelector<HTMLElement>('.ProseMirror')),
        prepare: (choice: SelectionTaskChoice, anchor: { readonly blockId: string }, chosenApart: ReadonlyArray<string>) =>
          prepareSelectionTask(initialWindow.bookId, choice, anchor, chosenApart, () => editorHost.querySelector<HTMLElement>('.ProseMirror')),
      },
    }),
    // An Apply is an authoritative write like a replacement or an undo: the window is reloaded from the
    // service and must show exactly the manuscript state the Effect Receipt names.
    writeManuscript: async (operation, done) => {
      const written = await runAuthoritativeMutation(async () => {
        const result = await operation();
        return { ...result, ...result.application.after, completionLabel: done };
      }, async () => {
        await invalidateSearchIfStale('稿件已由应用写入；先前搜索结果和返回位置已失效。');
        await loadOutline(true);
      });
      if (written) {
        setStatus(done, 'success');
        if (written.application.kind === 'apply' && written.card !== null) {
          editor?.highlightAppliedRange(written.card.blockId, written.card.fromGrapheme, written.card.toGrapheme);
        }
      }
      manuscriptRail?.refresh();
      return written;
    },
    ...(agreedPlaces === null ? {} : { agreed: { refused: () => refusedAsAgreed, ask: (refusal) => agreedPlaces.ask(refusal) } }),
    setStatus,
    errorMessage: rendererErrorMessage,
    inputMode: () => editor?.inputMode() ?? DEFAULT_EDITOR_INPUT_MODE,
    writeInlineRevision: async (operation) => runAuthoritativeMutation(async () => {
      const result = await operation();
      if (result.window === undefined) throw new Error('修订保存后无法读取稿件。');
      return { ...result, revisionId: result.window.revisionId, journalSequence: result.window.journalSequence,
        workingDigest: result.window.workingDigest, completionLabel: '已更新编辑修订。' };
    }, async () => { await loadOutline(true); }),
    scopedAiEdit: { host: scopedAiEditHost, sectionOf, entry: scopedAiEditEntry },
    // 上一条 / 下一条待处理 beyond the page (Issue #1523): the rail's list of the Book's pending marks, a page read where one stands, and the move.
    bookPending: {
      read: () => railProjection === undefined ? undefined : { places: railProjection.marks, truncated: railProjection.marksTruncated },
      windowAt: (blockId) => api.getManuscriptWindowAt({ manuscriptId: currentWindow.manuscriptId, branchId: currentWindow.branchId, target: { kind: 'block', blockId } }),
      go: (blockId) => navigate({ kind: 'block', blockId }),
    },
    // ✎ 已改 (Issue #1411): the 批注栏 opens on the revision's card, unless 专注模式 keeps it closed.
    onAnchorReveal: () => columnMeasure?.resetReadingLine(),
    revealComments: () => {
      if (focusMode.active) return false;
      if (!rightColumn.commentsVisible()) setCommentsOpen(true, false);
      return true;
    },
  });
  showNavigationMode('outline');
  updateWindowChrome();
  void loadOutline();
  void refreshSectionLocks();
  editor.focus();
  // Arriving is itself a position worth remembering: a manuscript opened and then left by closing the
  // product never reaches an exit this surface can see, and the entry is what should answer then.
  void rememberEntryPosition();
  setStatus(`已打开${positionWords(initialWindow)}。`);
  if (entryNotice !== undefined) showTransientNotice(entryNotice);
  // 审阅's 回到原文 arrives at a finding's mark: its card opens as a click on it would.
  if (openMarkId !== undefined) void editorialMarks.openMark(openMarkId);

  // A just-closed floating card owns two frames for paging only. The reader can open
  // the pane in those same frames. Actual scroll changes already supersede the line.
  columnMeasure = mountColumnMeasure(workspace, editorWindow, () =>
    !!(edgeNavigation || editor?.isComposing() || editor?.isOwnScroll('reflow') || editorialMarks?.holdsFloating()));
  if (workbench !== undefined) {
    let ledger = workbench.store.get().ledger;
    workbench.store.subscribe(() => { const next = workbench?.store.get().ledger ?? null; if (next !== ledger) { ledger = next; editorialMarks?.refreshComments(); } });
    workbench.start();
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    columnMeasure?.destroy();
    workbench?.destroy();
    workbench = undefined;
    taskDrawer.setColumnVisible(true);
    reviewMarksFollower += 1;
    if (reviewMarksTimer !== undefined) window.clearTimeout(reviewMarksTimer);
    viewportObserver?.disconnect();
    if (scrollingTimer !== undefined) window.clearTimeout(scrollingTimer);
    if (taskBadgeTimer !== undefined) window.clearTimeout(taskBadgeTimer);
    document.removeEventListener('visibilitychange', taskBadgeVisibility);
    document.removeEventListener('selectionchange', followCaret);
    if (milestonePersistenceTimer !== undefined) window.clearTimeout(milestonePersistenceTimer);
    if (railRefreshTimer !== undefined) window.clearTimeout(railRefreshTimer);
    milestonePersistenceRead += 1;
    returnRequest += 1;
    commentsFocusOff();
    switcher?.destroy();
    switcher = undefined;
    editorialMarks?.destroy();
    editorialMarks = undefined;
    manuscriptRail?.destroy();
    manuscriptRail = undefined;
    protectionSurface?.destroy();
    protectionSurface = undefined;
    supportingSeparator?.destroy();
    supportingSeparator = undefined;
    editorModes?.destroy();
    editorModes = undefined;
    editor?.destroy();
    editor = undefined;
    editorCommandsOff?.();
    editorCommandsOff = undefined;
    localParagraphPanel?.destroy();
    localParagraphPanel = undefined;
    paragraphSelectionOff?.();
    paragraphSelectionOff = undefined;
    persistenceStatus.removeEventListener('click', toggleSaveMenu);
    persistenceStatus.removeEventListener('keydown', saveMenuKeydown);
    saveMenu?.destroy();
    manuscriptExport.destroy();
    persistenceStatus.setAttribute('role', 'status');
    persistenceStatus.removeAttribute('tabindex');
    persistenceStatus.removeAttribute('aria-controls');
    persistenceStatus.removeAttribute('aria-expanded');
  }

  function followReviewMarks(bookId: string, reviewRunId: string | undefined): void {
    if (destroyed || initialWindow.bookId !== bookId || reviewRunId === undefined) return;
    if (reviewMarksTimer !== undefined) window.clearTimeout(reviewMarksTimer);
    const mine = ++reviewMarksFollower;
    const deadline = Date.now() + REVIEW_MARKS_FOLLOW_LIMIT_MS;
    let wait = 1_000;
    const following = (): boolean => !destroyed && mine === reviewMarksFollower;
    // Asked again more slowly the longer the editor keeps something open over the text (final review P3-2).
    let bringWait = 1_000;
    const bring = (): void => {
      if (!following()) return;
      const again = (): void => {
        if (!following()) return;
        reviewMarksTimer = window.setTimeout(bring, bringWait);
        bringWait = Math.min(5_000, bringWait + 1_000);
      };
      void surface.refreshMarks().then((done) => {
        if (!done) again();
      }, again);
    };
    const step = (): void => {
      if (!following()) return;
      if (Date.now() > deadline) {
        // A follower's own line is not an action's result: a toast, which clears no standing error.
        showTransientNotice(REVIEW_MARKS_FOLLOW_STOPPED);
        return;
      }
      void api.inspectReviewWorkspace({ reviewRunId, findingsAfterOrdinal: Number.MAX_SAFE_INTEGER }).then(
        (workspace) => {
          if (!following()) return;
          const state = workspace.run?.reviewRunId === reviewRunId ? workspace.run.state : null;
          // Only a Run that was started is followed: a plan reconfirmed or a rule set leaves it prepared.
          if (state === 'prepared' || state === null) return;
          if (state === 'running') {
            reviewMarksTimer = window.setTimeout(step, wait);
            wait = Math.min(5_000, wait + 1_000);
            return;
          }
          bring();
        },
        () => { if (following()) reviewMarksTimer = window.setTimeout(step, 2_000); },
      );
    };
    step();
  }
}
