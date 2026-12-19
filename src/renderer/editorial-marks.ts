import type { AgreedRefusal } from './agreed-places.js';
import { createDraftComposers } from './mark-draft-composers.js';
import { markDrafts, type DraftScope, type DraftPlace } from './mark-drafts.js';
import { editorialMarkCardMoreOpen as moreOpen, renderEditorialMarkCard, settleEditorialMarkCard, setEditorialMarkCardExpanded } from './editorial-mark-card.js';
import { EDITORIAL_MARK_CATEGORIES, editorialMarkFilterModel, type EditorialMarkCategoryKey } from '../shared/editorial-mark-category.js';
import { matchesEditorialMarkFilter, type EditorialMarkFilter } from './editorial-mark-filter.js';
import { windowStep } from './components/controls.js';
import { createMarksPaging } from './marks-paging.js';
import { showToast } from './components/toast.js';
import { shortcutHint } from './commands.js';
import { inTextEntry, triageKeyAction } from './triage-keys.js';
import { technicalDisclosure, technicalLayerVisible, technicalWords } from './technical-layer.js';
import { modelEffortWords } from './model-effort-labels.js';
import { readProposalWorkspace } from './proposal-workspace.js';
import { readFindingSources } from './research-evidence-labels.js';
import { originalApplyBlock } from './finding-feedback-labels.js';
import { findingEvidenceList } from './research-evidence.js';
import type { ApplyReceiptProjection, ProposalWorkspaceProjection } from '../shared/protocol.js';
import { MAX_DIALOGUE_QUESTION_CHARACTERS, SERIES_KNOWLEDGE_CLASSES, SERIES_KNOWLEDGE_CLASS_LABELS } from '../shared/protocol.js';
import type { AskAboutSelectionInput, DialogueProjection, DialogueSelectionInput, EditorialPolishProjection, FastInteractionRoutesProjection, PolishSelectionInput } from '../shared/protocol.js';
import {
  DIALOGUE_ASK,
  DIALOGUE_COMPOSER_TITLE,
  DIALOGUE_QUESTION_LABEL,
  DIALOGUE_SENDS_NOTE,
  DIALOGUE_STATUS,
  dialogueQuestionRefusal,
} from './dialogue-labels.js';
import type { BookSeriesProjection, ProposeSeriesKnowledgeInput, SeriesKnowledgeClass, SeriesKnowledgeProposalProjection, SeriesListCursor } from '../shared/protocol.js';
import {
  KNOWLEDGE_CLASS_LABEL,
  KNOWLEDGE_CONTENT_LABEL,
  KNOWLEDGE_MENU_GROUP,
  KNOWLEDGE_MENU_NOTE,
  KNOWLEDGE_PROPOSE,
  KNOWLEDGE_SUBJECT_LABEL,
  knowledgeMenuLabel,
} from './series-knowledge-labels.js';
import type { BoundedEditor } from './editor.js';
import { learningReasonAskCard } from './analysis-feedback.js';
import type {
  EditorClipboardCommand,
  EditorialMarkAnchorProjection,
  EditorialMarkCardProjection,
  EditorialMarkCommandProjection,
  EditorialMarkKind,
  ManuscriptApplyCommandProjection,
  ManuscriptMarksPage,
  ManuscriptWindowProjection,
  PersonalHighlightColor,
  ProposalItemDecisionProjection,
  RendererApi,
  ReviewFindingOfMarkProjection,
  UpdateEditorialMarkInput,
} from '../shared/protocol.js';
import {
  COMMENTS_TRIAGE_WORDS,
  bookPendingLabel,
  noFurtherPendingLine,
  pendingSearchStoppedLine,
  DECISION_REASON_ADD,
  DECISION_REASON_CANCEL,
  DECISION_REASON_CHIPS,
  DECISION_REASON_OWN,
  DECISION_REASON_PROMPTS,
  DECISION_REASON_REVISE,
  DECISION_REASON_STATUS,
  decisionReasonLine,
  HIGHLIGHT_COLOR_LABELS,
  INSERTION_CONVERT_REASON,
  MARK_KIND_LABELS,
  RESOLVE_CONFLICT_LABEL,
  REVERSAL_CORRECTION_LINE,
  SAFE_MERGE_LINE,
  markDriftNote,
  markIsHandled,
  houseAnnotationWords,
  markDisplayNote,
  markTimeLabel,
  selectionMenuReason,
} from './editorial-mark-labels.js';
import { applyOnce } from './manuscript-apply.js';
import { type EditorInputMode } from './editor-input-mode.js';
import {
  AI_LOCK_SELECTION_LABEL, AI_UNLOCK_SELECTION_LABEL, SCOPED_AI_EDIT_ENTRY_LABELS, SCOPED_AI_EDIT_MENU_LABEL, SCOPED_AI_EDIT_MENU_HINT, SCOPED_AI_EDIT_WORDS, openScopedAiEditComposer,
  selectionLockTargets, selectionLocked, setAiLocks, type ScopedAiEditHost,
} from './scoped-ai-edit.js';
import {
  EDITOR_REVISION_RATIONALE, QUICK_REVISE_APPLIED, QUICK_REVISE_FIELD, QUICK_REVISE_FIELD_HINT, QUICK_REVISE_HINT, QUICK_REVISE_LABEL,
  QUICK_REVISE_NOTE, QUICK_REVISE_RATIONALE, QUICK_REVISE_SPAN_HINT, QUICK_REVISE_SUBMIT, QUICK_REVISE_TITLE, QUICK_REVISE_UNCHANGED,
  REVERSE_REVISION_DONE, REVERSE_REVISION_LABEL, spanRevisionSegments, type RevisionSegment,
} from './editor-revisions.js';
import { spanGraphemes } from '../shared/selection-span.js';
import { REVIEW_VIEW_TASK_ABSENT, REVIEW_VIEW_TASK_RESOLVING, withoutDocumentIdentities } from './review-labels.js';
import { sheetChosenApartLine } from './captured-procedure-labels.js';
import {
  SELECTION_TASK_CHOSEN_APART_LEGEND,
  SELECTION_TASK_DOCUMENT_REASON,
  SELECTION_TASK_FIELD,
  SELECTION_TASK_NOTE,
  SELECTION_TASK_PICK_RANGE,
  SELECTION_TASK_PREPARE,
  SELECTION_TASK_STATUS,
  SELECTION_TASK_TITLE,
  selectionTaskContextLine,
  type SelectionProcedureEntry,
  type SelectionTaskChoice,
  type SelectionTaskChoices,
} from './selection-task-labels.js';

/**
 * The Editorial Mark surface of the manuscript (Issue #407; editor-surfaces.md §1 标记系统 and 右键菜单;
 * V2-UX-MARK-001 to 008, TASK-046). It owns three floating things over the text column — the
 * selection or mark menu, a composer, and the Mark Card — and nothing else: marks are drawn by the
 * editor as decorations, stored by the service, and every command answers with the window's marks.
 * Nothing here changes a character of the manuscript.
 */
/** The words selected now (Issue #423, slice 7a): the exact span, where its paragraph stands, and the window's revision. */
export interface SelectionSpanReading {
  readonly span: DialogueSelectionInput;
  readonly position: number | null;
  readonly revisionLabel: string;
  readonly journalSequence: number;
}

export interface EditorialMarksSurface {
  refreshComments(retryFailed?: boolean): void;
  /** Close whatever is floating: the blocks it was anchored to may be gone. */
  close(): void;
  /**
   * Another window of the manuscript was loaded (Issue #423 review, P2-3): menus close, and so does a Mark Card; a composer — with
   * what was chosen and written in it — stays, placed again below its paragraph, while that paragraph is still in the window.
   */
  reanchor(): void;
  /** Whether a menu, a Mark Card or a composer is open over the text (Issue #423 review, P2-7): a background reload waits for it. */
  holdsFloating(): boolean;
  /**
   * The words selected now, as the exact span a mark names (Issue #423, slice 7a; TASK-046's 再选一段加入): with the paragraph's
   * position and the revision and journal position the window stands at — or why nothing can be taken.
   */
  selectionSpan(): Promise<SelectionSpanReading | string>;
  /** 按现成工序准备… (Issue #423, slice 7a): the house's 工序 on those words, in the composer anchored to their paragraph (S77b). */
  composeProcedures(range: { readonly blockId: string; readonly fromGrapheme: number; readonly toGrapheme: number }): void;
  /** Open one mark's card, as a click on it would: 审阅's 回到原文 arrives at a finding's mark this way. */
  openMark(markId: string): Promise<void>;
  /** 修改此处 (Issue #1411): the selection's revision composer, prefilled with the selected words; `false` when nothing is selected. */
  quickRevise(): boolean;
  /**
   * The editor's own revision (Issue #1411): one 修改建议 of theirs on exactly these words — `编辑修订` unless they said why — applied
   * at once; its mark identity once applied, or `null` when it was not (the surface said why). Never for an AI result.
   */
  recordAndApplyEditorRevision(range: Omit<RevisionSegment, 'proposedText'>, proposedText: string, rationale?: string | null): Promise<string | null>;
  /** An applied revision's card brought forward in the 批注栏 (Issue #1411): opened, scrolled to and highlighted. */
  revealRevision(markId: string): Promise<void>;
  /** Asks about open suggestions left at places settled with the author (Issue #1935). */
  askAgreed(markIds: ReadonlyArray<string>): Promise<void>;
  /**
   * 让 AI 修改… (Issue #1412): with words selected, on 仅修改所选部分 for them (Issue #1523); with nothing selected, the unlocked
   * parts of the section the caret is in, or of the whole text.
   */
  composeScopedAiEdit(): void;
  /**
   * 上一条 / 下一条待处理 (Issue #1523): the pending card before or after the selected one (or the caret) that passes the pane's
   * filter, selected and focused — on this page, or on the nearest page beyond it that holds one; otherwise it says so.
   */
  stepPending(direction: 'next' | 'previous'): Promise<void>;
  /** The Book's pending places were read again: the header's count follows. */
  bookPendingChanged(): void;
  /**
   * Whether the pane's position is this surface's doing: a composer or a Mark Card is open — bringing
   * one into view may rest the pane at its edge — or one just closed and the pane, shorter by the
   * card's height, was put back where it now ends. Neither is the reader asking for the next window.
   */
  ownsScroll(): boolean;
  destroy(): void;
}

interface MountOptions {
  /** The manuscript's existing supporting slot; absent on embedded document editors. */
  comments?: { host: HTMLElement; enabled(): boolean };
  /** A mark whose item is a judgement of the review workbench (Issue #1886): its place stays on the text, its card stands there alone. */
  judged?: { holds(markId: string): boolean; open(markId: string): void };
  scroll: HTMLElement;
  host: HTMLElement;
  editor: BoundedEditor;
  api: Pick<
    RendererApi,
    'createEditorialMark' | 'getEditorialMarkCard' | 'getManuscriptWindowAt' | 'findPendingMark' | 'updateEditorialMark' | 'recordChangeSuggestionDecision' |
    'recordProposalDecisionReason' | 'recordProposalDecisionFeedback' | 'recordLearningReasonAsk' | 'runEditorClipboardCommand' | 'applyChangeSuggestion' | 'applyChangeSuggestionBatch' | 'reverseAppliedChangeSuggestion' |
    'inspectProposalWorkspace' | 'inspectApplyReceipt' | 'prepareReverseApply' | 'getManuscriptApplyOutcome' | 'inspectReviewFindingOfMark' |
    // A factual finding's sources on its card (Issue #1174), read as its review card reads them.
    'inspectFactualVerification' | 'inspectEvidenceWorkspace' | 'inspectResearchEvidence'
  >;
  /**
   * 查看任务 on a mark a Review Run produced (V2-UX-MARK-008): leave for 审阅 with that Run open and the
   * finding in view. Without it, 查看任务 stays disabled for every mark.
   */
  openReviewFinding?(target: ReviewFindingOfMarkProjection): void;
  /**
   * 解决冲突… on a 修改建议 in a Three-way Proposal Conflict (Issue #57): leave for 稿件冲突 on that mark.
   * Without it, the entry is not offered.
   */
  openConflict?(markId: string): void;
  openProposalWorkspace?(): void;
  /**
   * The Series the Book is in now (Issue #63, S28b): for each, the selection menu offers 提议为书系「…」的知识… on the selected
   * words. Without it — a Production Document, or a Book in no Series — the menu offers nothing of 书系.
   */
  seriesOf?(after: SeriesListCursor | null): Promise<Pick<BookSeriesProjection, 'memberships' | 'membershipsNext' | 'membershipCount'>>;
  proposeSeriesKnowledge?(input: ProposeSeriesKnowledgeInput): Promise<SeriesKnowledgeProposalProjection>;
  /**
   * 就这段提问… (Issue #52, S17a; TASK-046): the selected words of the Book's manuscript and the editor's question, sent as they
   * stand — no plan and no 开始任务. Without it (a Production Document) the item stays disabled with its reason.
   */
  askAboutSelection?(input: AskAboutSelectionInput): Promise<DialogueProjection>;
  /** The question was asked: its dialogue comes to the foreground beside the manuscript. */
  onAsked?(dialogue: DialogueProjection): void;
  /**
   * Legacy host wiring for the former standalone polish entry. I-1b uses the scoped-edit preset; callers may still supply
   * these callbacks until their next host wiring change.
   */
  polish?: {
    routes(): Promise<FastInteractionRoutesProjection>;
    polish(input: PolishSelectionInput): Promise<EditorialPolishProjection>;
    inspect(taskId: string): Promise<EditorialPolishProjection>;
    marks(): Promise<{ readonly journalSequence: number; readonly marks: ReadonlyArray<EditorialMarkAnchorProjection>; readonly truncated: boolean; readonly page: ManuscriptMarksPage | undefined } | null>;
  };
  /**
   * 就这段发起任务… (Issue #423, S77b; TASK-001, TASK-046): the Tasks the selected words' paragraph can start now, and the one
   * the editor chose prepared on that paragraph — its plan opened beside the manuscript. `prepare` answers whether the plan was
   * prepared. Without it (a Production Document) the item stays disabled with its reason.
   */
  startTaskOnSelection?: {
    /** The Book the manuscript is of, which the composer names (TASK-002). */
    readonly bookTitle: string;
    choices(): Promise<SelectionTaskChoices>;
    /**
     * The house's enabled 可复用工序 as each applies to a selection of this Book (Issue #423, S77 deferred item a): one menu
     * entry each, read again for every selection menu and drawn once read.
     */
    procedures(): Promise<ReadonlyArray<SelectionProcedureEntry>>;
    /** `chosenApart`: the categories of the chosen procedure's Series steps the editor ticked (REUSE-050); empty for any other choice. */
    prepare(choice: SelectionTaskChoice, anchor: { readonly blockId: string }, chosenApart: ReadonlyArray<string>): Promise<boolean>;
    /**
     * The Context-bound Task Composer (Issue #423, slice 7a; TASK-001): the menu's 就这段发起任务… hands it exactly the selected words;
     * the house's 常用工序 entries still open the composer that prepares at once. Without it, 就这段发起任务… opens that composer too.
     */
    compose?(reading: SelectionSpanReading): void;
  };
  busy(): boolean;
  /** The set of marks changed: whatever counts them elsewhere on the surface reads again. */
  marksChanged?(): void;
  /**
   * Run one write of the manuscript the way the surface runs every authoritative one — local edits
   * settled, the editor locked, the window reloaded from the service and checked against the state the
   * Effect Receipt names. `undefined` when it did not complete; the surface has then said why.
   */
  writeInlineRevision?(operation: () => Promise<EditorialMarkCommandProjection>): Promise<EditorialMarkCommandProjection | undefined>;
  writeManuscript<T extends ManuscriptApplyCommandProjection>(operation: () => Promise<T>, done: string): Promise<T | undefined>;
  /** What was settled with the author (Issue #1935): whether the last write was refused for it, and the bar that asks the editor. */
  agreed?: { refused(): boolean; ask(refusal: AgreedRefusal): Promise<void> };
  setStatus(message: string, tone?: 'busy' | 'success' | 'error'): void;
  errorMessage(error: unknown, fallback: string): string;
  /** The surface's current input mode. Clipboard input remains available in both modes. */
  inputMode?(): EditorInputMode;
  /** Open the 批注栏 for a card it should show; `false` where it cannot show now (专注模式), and the card floats instead. */
  revealComments?(): boolean;
  /**
   * 就选中部分让 AI 修改… and 🔒 锁定 (Issue #1412), on the Book's manuscript and on a derivative document alike: the request, the
   * lock calls and the reload after them are the scoped edit's own; `sectionOf` names the heading whose section holds a block.
   */
  scopedAiEdit?: {
    readonly host: ScopedAiEditHost;
    sectionOf(blockId: string): string | null;
    /** The toolbar's 让 AI 修改…, which names the scope it would open on as the caret and the selection move (Issue #1523). */
    readonly entry?: HTMLElement;
  };
  /**
   * The Book's pending marks in reading order — the position rail's list (Issue #1523): the header's count, and where 上一条 /
   * 下一条待处理 look beyond the loaded page. `read` answers `undefined` until that list was first read; `windowAt` reads the
   * page holding a paragraph without moving the text, and `go` brings it on screen, answering whether it arrived.
   */
  bookPending?: {
    read(): { readonly places: ReadonlyArray<{ readonly blockId: string; readonly proportion: number }>; readonly truncated: boolean } | undefined;
    windowAt(blockId: string): Promise<Pick<ManuscriptWindowProjection, 'blocks' | 'marks'>>;
    go(blockId: string): Promise<boolean>;
  };
}

/**
 * Window-only memory. Another Book, manuscript or branch fences every outstanding read, including failed reads. Within one, a card
 * already read stays on screen, enabled, and is read again in the background (Issue #1523): when its own mark or its paragraph
 * changed, and on every fresh marks snapshot the pane's own command did not cause — a mark's projection does not carry everything
 * its card shows (a reply, an edited body). Its content is replaced only when that read differs.
 */
export class EditorialCardCache {
  readonly cards = new Map<string, EditorialMarkCardProjection>();
  #identity = '';
  #marks: ReadonlyArray<EditorialMarkAnchorProjection> | undefined;
  #blocks: ManuscriptWindowProjection['blocks'] | undefined;
  /** What each card was last read against: its mark as the window drew it, and its paragraph's digest. */
  #versions = new Map<string, string>();
  #reads = new Map<string, Promise<EditorialMarkCardProjection | undefined>>();
  #failed = new Set<string>();
  /** Cards on screen to read again, and those background reads in flight. */
  #due = new Set<string>();
  #checks = new Map<string, Promise<void>>();
  #epoch = 0;
  #activeReads = 0;
  #queuedReads: Array<{ markId: string; start(): void; cancel(): void }> = [];
  readonly #changed: (markId: string) => void;
  /** `changed`: a background read replaced a card on screen. */
  constructor(changed: (markId: string) => void = () => {}) { this.#changed = changed; }
  /** `fresh`: the snapshot is not the answer to the pane's own command, so every card on screen is read again in the background. */
  sync(window: Pick<ManuscriptWindowProjection, 'bookId' | 'manuscriptId' | 'branchId' | 'blocks' | 'marks'>, fresh = true): void {
    const identity = JSON.stringify([window.bookId, window.manuscriptId, window.branchId]);
    if (identity !== this.#identity) {
      this.#identity = identity;
      this.#versions.clear();
      this.clear();
    } else if (window.marks === this.#marks && window.blocks === this.#blocks) return;
    this.#marks = window.marks;
    this.#blocks = window.blocks;
    const digests = new Map(window.blocks.map((block) => [block.blockId, block.digest] as const));
    const versions = new Map(window.marks.map((mark) => [mark.markId, JSON.stringify([mark, digests.get(mark.blockId) ?? null])] as const));
    for (const markId of new Set([...this.cards.keys(), ...this.#reads.keys(), ...this.#failed, ...this.#versions.keys()])) {
      const changed = versions.get(markId) !== this.#versions.get(markId);
      if (!versions.has(markId)) this.invalidate(markId);
      else if (this.cards.has(markId)) { if (changed || fresh) this.#due.add(markId); }
      else if (changed || fresh) this.invalidate(markId);
    }
    this.#versions = versions;
  }
  clear(): void {
    this.#epoch++; this.cards.clear(); this.#reads.clear(); this.#failed.clear(); this.#due.clear(); this.#checks.clear();
    for (const read of this.#queuedReads.splice(0)) read.cancel();
  }
  failed(markId: string): boolean { return this.#failed.has(markId); }
  needsRead(markId: string, retryFailed: boolean): boolean {
    return this.#due.has(markId) || (retryFailed && this.failed(markId)) || (!this.cards.has(markId) && !this.#reads.has(markId));
  }
  invalidate(markId: string): void {
    this.cards.delete(markId); this.#reads.delete(markId); this.#failed.delete(markId); this.#due.delete(markId); this.#checks.delete(markId);
    this.#queuedReads = this.#queuedReads.filter(read => { if (read.markId !== markId) return true; read.cancel(); return false; });
  }
  /** One background read of a card on screen: it stays as it is unless the answer differs; a failure leaves it. */
  #check(markId: string, fetch: () => Promise<EditorialMarkCardProjection>): void {
    if (this.#checks.has(markId)) return;
    this.#due.delete(markId);
    const epoch = this.#epoch;
    const check: Promise<void> = new Promise<void>((resolve) => {
      this.#queuedReads.push({ markId, cancel: resolve, start: () => {
        const current = (): boolean => epoch === this.#epoch && this.#checks.get(markId) === check;
        void Promise.resolve().then(() => current() ? fetch() : undefined).then((card) => {
          const shown = this.cards.get(markId);
          if (!card || !current() || shown === undefined || JSON.stringify(card) === JSON.stringify(shown)) return;
          if (card.kind === 'personal-highlight') this.cards.delete(markId); else this.cards.set(markId, card);
          this.#changed(markId);
        }).catch(() => {}).finally(() => {
          const mine = current();
          if (mine) this.#checks.delete(markId);
          this.#activeReads--; this.#startReads(); resolve();
          if (mine && this.#due.has(markId)) this.#check(markId, fetch);
        });
      } });
    });
    this.#checks.set(markId, check);
    this.#startReads();
  }
  #startReads(): void {
    // The service admits 32 pending requests shared by the whole window. Leave room for editing and navigation.
    while (this.#activeReads < 4 && this.#queuedReads.length > 0) {
      this.#activeReads++;
      this.#queuedReads.shift()!.start();
    }
  }
  put(card: EditorialMarkCardProjection): void {
    // Replacing the pending entry prevents an older read from overwriting a command's returned card.
    this.invalidate(card.markId);
    if (card.kind === 'personal-highlight') this.cards.delete(card.markId);
    else this.cards.set(card.markId, card);
  }
  /**
   * The card as it is now, for an explicit open: a card held while its mark or paragraph changed is read again before it is
   * returned, so a card opened on purpose never shows a decision its words no longer allow.
   */
  async current(markId: string, fetch: () => Promise<EditorialMarkCardProjection>): Promise<EditorialMarkCardProjection | undefined> {
    while (this.cards.has(markId) && (this.#due.has(markId) || this.#checks.has(markId))) {
      if (!this.#checks.has(markId)) this.#check(markId, fetch);
      await this.#checks.get(markId);
    }
    return this.read(markId, fetch, true);
  }
  read(markId: string, fetch: () => Promise<EditorialMarkCardProjection>, retryFailed = false): Promise<EditorialMarkCardProjection | undefined> {
    if (retryFailed && this.#failed.has(markId)) this.invalidate(markId);
    const cached = this.cards.get(markId);
    if (cached) { if (this.#due.has(markId)) this.#check(markId, fetch); return Promise.resolve(cached); }
    const existing = this.#reads.get(markId);
    if (existing) return existing;
    const epoch = this.#epoch;
    const read = new Promise<EditorialMarkCardProjection | undefined>((resolve, reject) => {
      this.#queuedReads.push({ markId, cancel: () => resolve(undefined), start: () => {
        void Promise.resolve().then(() => epoch === this.#epoch && this.#reads.get(markId) === read ? fetch() : undefined).then(card => {
          if (!card || epoch !== this.#epoch || this.#reads.get(markId) !== read) { resolve(undefined); return; }
          if (card.kind !== 'personal-highlight') this.cards.set(markId, card);
          resolve(card);
        }).catch((error: unknown) => {
          if (epoch !== this.#epoch || this.#reads.get(markId) !== read) { resolve(undefined); return; }
          this.#failed.add(markId);
          reject(error);
        }).finally(() => { this.#activeReads--; this.#startReads(); });
      } });
    });
    this.#reads.set(markId, read);
    this.#startReads();
    return read;
  }
}

/** Last exposed point on one words fragment, in viewport coordinates. */
export function editorialCommentStart(words: Pick<DOMRectReadOnly, 'left' | 'right' | 'top' | 'height'>, pane?: Pick<DOMRectReadOnly, 'left' | 'right' | 'top' | 'bottom'>): { x: number; y: number } | undefined {
  if (words.right <= words.left || words.height <= 0) return undefined;
  // The connector leaves the bottom edge of the words and crosses the interline space, below other glyphs.
  const y = words.top + words.height - Math.min(0.5, words.height / 2);
  if (!pane || y < pane.top || y >= pane.bottom || words.right <= pane.left || words.left >= pane.right) return { x: words.right, y };
  if (words.right > pane.right) return { x: words.right, y };
  // Keep the centre strictly inside the exposed fragment, even for a sliver.
  if (words.left < pane.left) return { x: pane.left - Math.min(1, (pane.left - words.left) / 2), y };
  return undefined;
}

/** Keep the first-line endpoint; if covered, continue through later fragments in reading order. */
export function editorialCommentStartFromFragments(words: readonly Pick<DOMRectReadOnly, 'left' | 'right' | 'top' | 'height'>[], pane?: Pick<DOMRectReadOnly, 'left' | 'right' | 'top' | 'bottom'>): { x: number; y: number } | undefined {
  const top = words[0]?.top;
  const ordered = [...words.filter(rect => rect.top === top).sort((a, b) => b.right - a.right), ...words.filter(rect => rect.top !== top)];
  for (const rect of ordered) {
    const point = editorialCommentStart(rect, pane);
    if (point) return point;
  }
  return undefined;
}

/** Measured cards stay in anchor order and remain reachable in the pane's own scroll area. */
export function stackEditorialComments<T extends { desiredTop: number; measuredHeight: number }>(items: readonly T[], selectedIndex = -1, viewport?: { top: number; height: number }): Array<T & { top: number }> {
  let bottom = 8;
  const ordered = [...items].sort((a, b) => a.desiredTop - b.desiredTop);
  const placed = ordered.map((item) => {
    const top = Math.max(item.desiredTop, bottom);
    bottom = top + item.measuredHeight + 10;
    return { ...item, top };
  });
  const selected = items[selectedIndex];
  const pivot = selected === undefined ? -1 : ordered.indexOf(selected);
  if (pivot < 0) return placed;
  const chosen = placed[pivot]!;
  chosen.top = viewport ? Math.max(viewport.top, Math.min(chosen.desiredTop, viewport.top + Math.max(0, viewport.height - chosen.measuredHeight))) : chosen.desiredTop;
  for (let i = pivot - 1; i >= 0; i--) placed[i]!.top = Math.min(placed[i]!.desiredTop, placed[i + 1]!.top - placed[i]!.measuredHeight - 10);
  for (let i = pivot + 1; i < placed.length; i++) placed[i]!.top = Math.max(placed[i]!.desiredTop, placed[i - 1]!.top + placed[i - 1]!.measuredHeight + 10);
  return placed;
}

/** A place in reading order: the paragraph's position in the manuscript, the first grapheme, then the mark's identity. */
export type PendingKey = readonly [number, number, string];

export function comparePendingKeys(a: PendingKey, b: PendingKey): number {
  return a[0] - b[0] || a[1] - b[1] || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0);
}

/** A page's pending marks — what the Book's pending list counts — in reading order, the order the position rail lists them in. */
export function pendingInReadingOrder(window: Pick<ManuscriptWindowProjection, 'blocks' | 'marks'>): Array<{ mark: EditorialMarkAnchorProjection; key: PendingKey }> {
  const positions = new Map(window.blocks.map((block) => [block.blockId, block.position] as const));
  return window.marks.filter((mark) => mark.kind !== 'personal-highlight' && !markIsHandled(mark) && positions.has(mark.blockId))
    .map((mark) => ({ mark, key: [positions.get(mark.blockId)!, mark.fromGrapheme, mark.markId] as const }))
    .sort((a, b) => comparePendingKeys(a.key, b.key));
}

/** How far 上一条 / 下一条待处理 read beyond the page before they stop and say so: pages, and the cards a model or keyword filter reads. */
const MAX_PENDING_PAGES = 20;
const MAX_PENDING_CARDS = 60;
/** How often one step goes on past a mark decided or gone while its page loaded. */
const MAX_PENDING_WALKS = 3;

/** How a decision on a pane card was asked for: by key, or by pointer (Issue #1523). */
type DecisionInput = 'keyboard' | 'pointer';

/** Shared pointer/caret rule: shortest range, starts before ends, then window order. */
export function pickEditorialComment(marks: readonly EditorialMarkAnchorProjection[], blockId: string | undefined, grapheme: number): EditorialMarkAnchorProjection | undefined {
  const candidates = marks.filter(mark => mark.kind !== 'personal-highlight' && mark.blockId === blockId && grapheme >= mark.fromGrapheme && grapheme <= mark.toGrapheme);
  const starts = candidates.some(mark => mark.fromGrapheme === grapheme);
  return candidates.filter(mark => !starts || mark.toGrapheme !== grapheme || mark.fromGrapheme === grapheme)
    .sort((a, b) => (a.toGrapheme - a.fromGrapheme) - (b.toGrapheme - b.fromGrapheme))[0];
}


/** A composer whose paragraph left the window as another one was loaded (Issue #423 review, P2-3). */

interface FormField {
  name: 'body' | 'proposedText' | 'rationale' | 'reason' | 'subject' | 'knowledgeClass' | 'question' | 'procedure' | 'chosenApart';
  label: string;
  value: string;
  required: boolean;
  hint?: string;
  /** A closed choice, drawn as a select with none chosen (Issue #63, S28b). */
  options?: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  /**
   * Boxes none of which is ticked for the editor (Issue #423, S77 deferred item a; REUSE-050), each shown only while the field
   * `groupedBy` names holds its `group`; the value is the ticked, shown boxes' values, one per line.
   */
  checkboxes?: ReadonlyArray<{ readonly value: string; readonly label: string; readonly hint?: string; readonly group: string }>;
  groupedBy?: FormField['name'];
}

interface FormConfig {
  id: string;
  title: string;
  quote: string | null;
  fields: ReadonlyArray<FormField>;
  submitLabel: string;
  note?: string;
  draft?: { scope: DraftScope; place: DraftPlace };
  autofocus?: boolean;
  submit(values: Readonly<Record<FormField['name'], string>>): Promise<void | boolean>;
  cancel(): void;
}

export interface MenuItem {
  action: string;
  label: string;
  hint?: string;
  disabledReason?: string;
  swatch?: PersonalHighlightColor;
  /** The Series an entry of the 书系 group speaks for: its entries share one action, so a redraw keeps focus by this (Issue #642). */
  seriesId?: string;
  run?(): void;
  /**
   * An item shown disabled with its reason until this answers what it does; `null` keeps it disabled.
   * The menu's 查看任务 learns this way whether an AI7 mark came from a Review Run.
   */
  resolve?(): Promise<(() => void) | null>;
}

export interface MenuGroup {
  label: string;
  note?: string;
  items: ReadonlyArray<MenuItem>;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  if (tag === 'button') node.className = `${node.className} btn`.trim();
  return node;
}

const CONVERT_LABELS: Readonly<Record<EditorialMarkKind, string>> = {
  'change-suggestion': '提出修改建议',
  annotation: '转为批注',
  'editor-note': '转为备注',
  'personal-highlight': '加高亮',
};

/**
 * Where a menu asked for at a point goes so that it stays inside the window on every side. The point
 * can lie outside the window: the context-menu key speaks for a caret that may have been scrolled out
 * of view, above the window as easily as below it. A menu larger than the window starts at the margin.
 */
export function menuPlacement(
  at: { x: number; y: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 8,
): { left: number; top: number } {
  return {
    left: Math.max(margin, Math.min(at.x, viewport.width - margin - size.width)),
    top: Math.max(margin, Math.min(at.y, viewport.height - margin - size.height)),
  };
}

type SeriesChoice = { readonly seriesId: string; readonly title: string };
/** Words the AI7 actions take: one block's range, or the exact span across paragraphs (Issue #1176). */
type SelectedWords = Extract<ReturnType<BoundedEditor['selectedRange']>, { kind: 'range' | 'span' }>;

/**
 * The selection menu's 书系 group (Issue #63, S28b): one entry per Series the Book is in, then the chooser. A Book in no
 * Series has no group, and neither has one whose Series are not known yet: a group drawn before the editor's first read
 * answers would flash a chooser on a Book in no Series (Issue #642 review). The menu is drawn again once that read answers.
 */
export function seriesKnowledgeMenuGroup(
  membership: ReadonlyArray<SeriesChoice> | null,
  why: string | undefined,
  act: { compose(series: SeriesChoice): void; choose(): void },
): MenuGroup | null {
  if (membership === null || membership.length === 0) return null;
  return {
    label: KNOWLEDGE_MENU_GROUP,
    note: why ?? KNOWLEDGE_MENU_NOTE,
    items: [...membership.map((series): MenuItem => ({
      action: 'propose-series-knowledge',
      label: knowledgeMenuLabel(series.title),
      seriesId: series.seriesId,
      ...(why ? { disabledReason: why } : { run: () => act.compose(series) }),
    })), {
      action: 'choose-knowledge-series', label: '选择书系并提议知识…',
      ...(why ? { disabledReason: why } : { run: () => act.choose() }),
    }],
  };
}

/** Whether two readings of the Book's Series draw the same 书系 group: not known yet and in none both draw nothing. */
export function sameSeriesGroup(a: ReadonlyArray<SeriesChoice> | null, b: ReadonlyArray<SeriesChoice> | null): boolean {
  const left = a ?? [];
  const right = b ?? [];
  return left.length === right.length && left.every((series, index) => series.seriesId === right[index]!.seriesId && series.title === right[index]!.title);
}

/**
 * Whether two readings of the house's 可复用工序 draw the same entries of the AI7 任务 group (Issue #423, S77 deferred item a):
 * not known yet draws none and no note; known and none draws the note that there are none, so the two differ.
 */
export function sameProcedureEntries(a: ReadonlyArray<SelectionProcedureEntry> | null, b: ReadonlyArray<SelectionProcedureEntry> | null): boolean {
  if (a === null || b === null) return a === b;
  return a.length === b.length && a.every((entry, index) => JSON.stringify(entry) === JSON.stringify(b[index]));
}

/**
 * The latest answer of one read, as the editor last had it: `null` until the first read answers. Only the latest read's answer
 * counts, and a read that fails leaves the last answer standing — as `seriesMembership` reads the Book's Series.
 */
export function latestAnswer<T>(read: () => Promise<T>, alive: () => boolean = () => true): { current(): T | null; refresh(): Promise<void> } {
  let current: T | null = null;
  let asked = 0;
  return {
    current: () => current,
    async refresh(): Promise<void> {
      const mine = ++asked;
      const answer = await read().then((value) => ({ value }), () => null);
      if (answer !== null && alive() && mine === asked) current = answer.value;
    },
  };
}

/**
 * The Book's Series as the editor last read them (Issue #63, S28b; #642): `null` until the first read answers. Membership can
 * change while the editor is open — 加入书系 from another window — so each selection menu reads it again. Only the latest
 * read's answer counts, and a read that fails leaves the last answer standing.
 */
export function seriesMembership(
  read: () => Promise<{ readonly memberships: ReadonlyArray<SeriesChoice> }>,
  alive: () => boolean = () => true,
): { current(): ReadonlyArray<SeriesChoice> | null; refresh(): Promise<void> } {
  let current: ReadonlyArray<SeriesChoice> | null = null;
  let asked = 0;
  return {
    current: () => current,
    async refresh(): Promise<void> {
      const mine = ++asked;
      const page = await read().catch(() => null);
      if (page !== null && alive() && mine === asked) current = page.memberships;
    },
  };
}

/** Selection-menu mark actions; the AI group has its own unchanged owner. */
export function editorialMarkMenuGroup(why: string | undefined, act: {
  compose(kind: 'annotation' | 'editor-note' | 'change-suggestion'): void;
  highlight(color: PersonalHighlightColor): void;
}): MenuGroup {
  return { label: '编辑标记', ...(why ? { note: why } : {}), items: [
    ...([['change-suggestion', '提出修改建议', '替换原文，待接受'], ['annotation', '添加批注', '可导出'], ['editor-note', '添加备注', '仅自己可见']] as const).map(([kind, label, hint]): MenuItem => ({
      action: `add-${kind}`, label, hint, ...(why ? { disabledReason: why } : { run: () => act.compose(kind) }),
    })),
    ...([1, 2, 3] as const).map((color): MenuItem => ({ action: `add-highlight-${color}`, label: `加高亮 · ${HIGHLIGHT_COLOR_LABELS[color]}`, swatch: color,
      ...(why ? { disabledReason: why } : { run: () => act.highlight(color) }),
    })),
  ] };
}

export function mountEditorialMarks(options: MountOptions): EditorialMarksSurface {
  const { editor, api } = options;
  const layer = el('div', 'editorial-mark-layer');
  options.scroll.append(layer);
  // A composer and a Mark Card belong to their paragraph and scroll with it. A menu belongs to the
  // pointer: it floats over the window in a layer of its own, so opening one can never change the
  // text pane's scrollable area — a scrollbar the menu itself brought in used to resize the pane,
  // and the pane's resize closed the menu the moment it opened on a small window.
  const menuLayer = el('div', 'editorial-mark-menu-layer');
  document.body.append(menuLayer);
  let destroyed = false;
  let menu: HTMLElement | undefined;
  let floating: HTMLElement | undefined;
  let draftComposers: ReturnType<typeof createDraftComposers> | undefined;
  let floatingBlockId: string | undefined;
  /**
   * Composers asked for and not on screen yet (Issue #423 review, P2-3, P3-8): from the menu's choice, through the settled selection
   * every composer waits on and any read after it, to `openComposer`. Paging at the pane's edge waits while any is, as it waits for
   * an open composer. A count, since one asking can hold the selection's wait inside its own.
   */
  let composersPending = 0;
  /** The open composer's own refresh after a window load (P3-7): the 就这段发起任务 composer's context line. */
  let floatingRefresh: (() => void) | undefined;
  let openCardId: string | undefined;
  let inlinePreviewId: string | undefined;
  /**
   * The one reason row open on the card (Issue #61, S26a): the editor's own `补充原因…` / `改原因…`. Leaving the card ends it.
   * A decision no longer opens it by itself (Issue #1109): the learning ask below follows 经常 / 偶尔 / 关闭 instead.
   */
  let promptFor: { readonly markId: string; readonly decisionId: string; readonly mode: 'add' | 'revise' } | null = null;
  /** Offered learning asks by mark (Issue #1109), drawn again with their card until answered or dismissed; never re-requested. */
  const learningAsks = new Map<string, { readonly decisionId: string; readonly node: HTMLElement }>();
  let collapsedBeforeContextClick = true;
  const recoveryCards = new Map<string, ApplyReceiptProjection>();
  const setRecovery = (markId: string, receipt?: ApplyReceiptProjection): void => {
    if (receipt) recoveryCards.set(markId, receipt); else recoveryCards.delete(markId);
    scheduleCommentsLayout();
  };
  let working = false;
  const workingMarks = new Set<string>();
  /** The Series the Book is in (Issue #63, S28b): each selection menu reads them again and is drawn again when they moved (#642). */
  const seriesOf = options.seriesOf;
  const inSeries = seriesOf === undefined ? null : seriesMembership(() => seriesOf(null), () => !destroyed);
  void inSeries?.refresh();
  let closedAt: { top: number } | undefined;

  const cardCache = new EditorialCardCache(() => scheduleCommentsLayout());
  const commentNodes = new Map<string, { card: EditorialMarkCardProjection; node: HTMLElement; receipt?: ApplyReceiptProjection | undefined; readState?: string }>();
  const commentsScroll = el('div', 'manuscript-comments-scroll');
  // These nodes and this selection belong to the mounted pane, never to a polling/card redraw.
  const markFilter: EditorialMarkFilter = { selectedCategories: new Set(), selectedModels: new Set(), status: 'all', keyword: '' };
  const filterBar = el('div', 'editorial-mark-filters');
  filterBar.setAttribute('role', 'region');
  filterBar.setAttribute('aria-label', '筛选批注');
  const categoryChips = el('div', 'editorial-mark-filter-chips');
  categoryChips.setAttribute('role', 'group');
  categoryChips.setAttribute('aria-label', '批注分类（可多选）');
  const categoryButtons = new Map<EditorialMarkCategoryKey | 'all', HTMLButtonElement>();
  for (const key of ['all', ...Object.keys(EDITORIAL_MARK_CATEGORIES)] as Array<EditorialMarkCategoryKey | 'all'>) {
    const chip = el('button', 'quiet');
    chip.type = 'button';
    chip.dataset['markCategoryFilter'] = key;
    if (key !== 'all') chip.dataset['markCategory'] = key;
    chip.addEventListener('click', () => {
      if (key === 'all') markFilter.selectedCategories.clear();
      else if (!markFilter.selectedCategories.delete(key)) markFilter.selectedCategories.add(key);
      filterChanged();
    });
    categoryButtons.set(key, chip);
    categoryChips.append(chip);
  }
  const statusChips = el('div', 'editorial-mark-filter-chips');
  statusChips.setAttribute('role', 'group');
  statusChips.setAttribute('aria-label', '批注状态');
  for (const [status, label] of [['all', '全部'], ['open', '待处理'], ['handled', '已处理']] as const) {
    const chip = el('button', 'quiet', label);
    chip.type = 'button';
    chip.dataset['markStatusFilter'] = status;
    chip.addEventListener('click', () => { markFilter.status = status; filterChanged(); });
    statusChips.append(chip);
  }
  const search = el('input', 'editorial-mark-search');
  search.type = 'search';
  search.dataset['markSearchInput'] = '';
  search.placeholder = '搜索原文、修改建议或理由';
  search.setAttribute('aria-label', '搜索批注');
  search.addEventListener('input', () => { markFilter.keyword = search.value; filterChanged(); });
  const filterSummary = el('p', 'editorial-mark-filter-summary');
  filterSummary.setAttribute('role', 'status');
  filterSummary.setAttribute('aria-live', 'polite');
  const modelChips = el('div', 'editorial-mark-filter-chips');
  modelChips.setAttribute('role', 'group');
  modelChips.setAttribute('aria-label', '模型（可多选）');
  const modelButtons = new Map<string, HTMLButtonElement>();
  const filterPopover = el('div', 'editorial-mark-filter-popover');
  filterPopover.id = `comments-filter-${crypto.randomUUID()}`;
  filterPopover.setAttribute('popover', 'auto');
  filterPopover.setAttribute('aria-label', '筛选批注');
  // The chips count the page in view, and say so (Issue #1523); the header counts the Book.
  filterPopover.append(el('strong', undefined, COMMENTS_TRIAGE_WORDS.statusInView), statusChips, el('strong', undefined, COMMENTS_TRIAGE_WORDS.categoryInView), categoryChips,
    el('strong', undefined, '模型'), modelChips, search);
  const filterButton = el('button', 'quiet', '筛选');
  filterButton.type = 'button';
  filterButton.dataset['markFilterToggle'] = '';
  filterButton.setAttribute('popovertarget', filterPopover.id);
  filterButton.setAttribute('aria-controls', filterPopover.id);
  filterButton.setAttribute('aria-haspopup', 'true');
  filterButton.setAttribute('aria-expanded', 'false');
  filterButton.addEventListener('click', () => {
    const rect = filterButton.getBoundingClientRect();
    filterPopover.style.left = `${Math.max(8, Math.min(rect.right - 280, innerWidth - 288))}px`;
    filterPopover.style.top = `${rect.bottom + 4}px`;
  });
  filterPopover.addEventListener('toggle', () => {
    filterButton.setAttribute('aria-expanded', String(filterPopover.matches(':popover-open')));
    scheduleCommentsLayout();
  });
  const disclosureLine = el('p', 'editorial-mark-disclosure', '以下 AI 建议未联网核查');
  disclosureLine.hidden = true;
  disclosureLine.title = disclosureLine.textContent ?? '';
  const bookPending = el('span', 'manuscript-comments-book-pending');
  bookPending.dataset['commentsBookPending'] = '';
  bookPending.title = COMMENTS_TRIAGE_WORDS.bookPendingTitle;
  const stepButton = (direction: 'previous' | 'next', glyph: string): HTMLButtonElement => {
    const button = el('button', 'quiet manuscript-comments-step', glyph);
    button.type = 'button';
    button.dataset['pendingStep'] = direction;
    button.dataset['shortcutCommand'] = direction === 'next' ? 'view.nextPending' : 'view.previousPending';
    button.dataset['shortcutBase'] = COMMENTS_TRIAGE_WORDS[direction];
    button.setAttribute('aria-label', COMMENTS_TRIAGE_WORDS[direction]);
    const hint = shortcutHint(button.dataset['shortcutCommand']);
    button.title = hint === null ? COMMENTS_TRIAGE_WORDS[direction] : `${COMMENTS_TRIAGE_WORDS[direction]}（${hint}）`;
    button.addEventListener('click', () => void stepPending(direction));
    return button;
  };
  const heading = options.comments?.host.querySelector('.manuscript-comments-heading');
  const nextStep = stepButton('next', '↓');
  /** A pointer decision reached the page's end: 下一条待处理 is the one click on (Issue #1523); any step or other card ends the offer. */
  const offerNextStep = (offered: boolean): void => { if (offered) nextStep.dataset['offered'] = 'true'; else delete nextStep.dataset['offered']; };
  const addButtons = (['annotation', 'editor-note'] as const).map(kind => {
    const label = kind === 'annotation' ? '批注' : '备注';
    const add = el('button', 'quiet', `+ ${label}`); add.type = 'button'; add.dataset['commentsAdd'] = kind;
    add.addEventListener('click', () => {
      if (editor.selectedRange().kind === 'none') { options.setStatus(`先选中一段文字，再添加${label}。`, 'error'); return; }
      void composeNewMark(kind);
    }); return add;
  });
  for (const node of [bookPending, stepButton('previous', '↑'), nextStep, ...addButtons, filterButton]) {
    if (heading) heading.insertBefore(node, heading.lastElementChild);
    else filterBar.append(node);
  }
  /** 「已显示 N / M 条」 and 显示更多 while the window holds more marks than the pane has loaded (Issue #1604). */
  const paging = createMarksPaging({
    window: () => editor.currentWindow(),
    setMarks: (marks, truncated, page) => {
      // A later page can fill in applied badges above the reader. Preserve the visible paragraph,
      // accounting for any scroll adjustment the browser already made while drawing the badges.
      const top = options.scroll.getBoundingClientRect().top;
      const first = Array.from(options.host.querySelectorAll<HTMLElement>('[data-block-id]'))
        .find(block => block.getBoundingClientRect().bottom > top + 1);
      const before = first?.getBoundingClientRect().top;
      editor.setMarks(marks, truncated, page);
      if (first && before !== undefined) {
        const after = blockElement(first.dataset['blockId']!)?.getBoundingClientRect().top;
        if (after !== undefined && after !== before) options.scroll.scrollTop += after - before;
      }
    },
    read: (input) => api.getManuscriptWindowAt(input),
    changed: () => refreshComments(),
    alive: () => !destroyed,
    focusAfter: () => filterButton.focus(),
    errorMessage: (error, fallback) => options.errorMessage(error, fallback),
    setStatus: (message, tone) => options.setStatus(message, tone),
  });
  filterBar.append(filterSummary, filterPopover);
  const commentsCanvas = el('div', 'manuscript-comments-canvas');
  commentsCanvas.setAttribute('role', 'list');
  commentsCanvas.setAttribute('aria-label', '当前可见区域批注');
  commentsScroll.append(commentsCanvas);
  options.comments?.host.append(filterBar, disclosureLine, paging.row, commentsScroll);
  const leaders = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  leaders.classList.add('manuscript-comments-leaders');
  leaders.setAttribute('aria-hidden', 'true');
  options.comments?.host.parentElement?.append(leaders);
  let commentsFrame: number | undefined;
  let preservePanePositions = false;
  let commentsFocus: Element | null = null;
  let commentsFrameScroll = 0;
  let pressedComment: string | undefined;
  let pressedTextMark: EditorialMarkAnchorProjection | undefined;
  let textPointerDown = false;
  let pressSequence = 0;
  let layoutAfterPress = false;
  let activeComment: string | undefined;
  let hoveredComment: string | undefined;
  let suppressCommentSelection = false;
  let pendingMarkClick: { hitId: string | undefined; frame: number } | undefined;
  let markClickGeneration = 0;
  /** The card an applied revision's badge brought forward (Issue #1411), and whether it is still to be scrolled to. */
  let revealed: { readonly markId: string; readonly pending: boolean } | undefined;
  /** The pane position a reveal scrolled the text to: this surface's own movement, which never pages the window. */
  let revealScroll: { top: number } | undefined;
  let commentsReading = 0;
  let retryCards = false;
  let commentCardReads = 0;
  let commentsIdentity = '';
  const commentAnchor = (mark: EditorialMarkAnchorProjection): HTMLElement | null =>
    options.host.querySelector<HTMLElement>(`[data-mark-id="${CSS.escape(mark.markId)}"]`) ?? blockElement(mark.blockId);
  const clearInlinePreview = (): void => {
    if (inlinePreviewId === undefined) return;
    inlinePreviewId = undefined;
    if (openCardId === undefined) editor.setActiveMark(null);
  };
  const activateComment = (markId: string | undefined): void => {
    if (markId !== activeComment) offerNextStep(false);
    if (inlinePreviewId !== undefined && inlinePreviewId !== markId) clearInlinePreview();
    const previous = activeComment;
    activeComment = markId;
    for (const id of [previous, markId]) {
      const node = id !== undefined && commentNodes.get(id)?.node;
      if (node) node.dataset['active'] = node.dataset['selected'] = String(id === markId);
    }
    editor.setLinkedMark(activeComment ?? null);
    scheduleCommentsLayout();
  };
  const hoverComment = (markId: string | undefined): void => {
    if (hoveredComment === markId) return;
    const previous = hoveredComment;
    hoveredComment = markId;
    for (const id of [previous, markId]) {
      if (id === undefined) continue;
      const entry = commentNodes.get(id);
      if (entry) entry.node.dataset['hovered'] = String(id === markId);
      for (const node of options.host.querySelectorAll<HTMLElement>(`[data-mark-id="${CSS.escape(id)}"]`)) {
        if (id === markId) node.dataset['commentHovered'] = 'true';
        else delete node.dataset['commentHovered'];
      }
    }
  };
  const returnToCommentAnchor = (card: Pick<EditorialMarkCardProjection, 'blockId' | 'fromGrapheme'>): void => {
    editor.selectRange(card.blockId, card.fromGrapheme, card.fromGrapheme);
    editor.focus();
  };
  function openCommentReply(markId: string, focus = true): void {
    const scope = editor.currentWindow();
    const place = { kind: 'reply', markId } as const;
    const entry = commentNodes.get(markId);
    if (!entry) return;
    const existing = entry.node.querySelector<HTMLTextAreaElement>('[data-comment-reply]');
    if (existing) { if (focus) { existing.focus({ preventScroll: true }); existing.setSelectionRange(existing.value.length, existing.value.length); } return; }
    const form = el('form', 'manuscript-comments-reply');
    const input = el('textarea');
    input.rows = 2;
    input.dataset['commentReply'] = markId;
    input.value = markDrafts.read(scope, place);
    input.setAttribute('aria-label', '回复内容');
    const send = el('button', 'secondary', '发送回复');
    send.type = 'submit';
    send.dataset['markAction'] = 'send-reply';
    const problem = el('p', 'manuscript-comments-problem');
    problem.setAttribute('role', 'alert');
    const cancel = el('button', 'quiet', '取消'); cancel.type = 'button'; cancel.dataset['markAction'] = 'cancel-reply';
    cancel.addEventListener('click', () => { markDrafts.discard(scope, place); input.value = ''; form.remove(); entry.node.focus({ preventScroll: true }); scheduleCommentsLayout(); });
    form.append(input, send, cancel, problem);
    let generation = 0;
    let composing = false;
    input.addEventListener('input', () => { generation++; markDrafts.write(scope, place, input.value); scheduleCommentsLayout(); });
    input.addEventListener('compositionstart', () => { composing = true; form.dataset['composing'] = 'true'; generation++; markDrafts.write(scope, place, input.value); });
    input.addEventListener('compositionend', () => { composing = false; form.dataset['composing'] = 'false'; generation++; markDrafts.write(scope, place, input.value); scheduleCommentsLayout(); });
    form.addEventListener('focusout', scheduleCommentsLayout);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!input.value.trim() || send.disabled || composing || markDrafts.sending(scope, place)) return;
      if (!cardCache.cards.has(markId)) { problem.textContent = '批注正在更新，请稍候再发送。'; return; }
      send.disabled = true;
      form.dataset['sending'] = 'true';
      const body = input.value;
      const submitted = generation;
      markDrafts.write(scope, place, body);
      void markDrafts.send(scope, place, () => change(markId, 'reply', { body }, '已回复。', false)).then((done) => {
        if (done) {
          if (input.value === body && generation === submitted && !composing) input.value = '';
          problem.textContent = '';
        }
        else problem.textContent = '回复未发送，请查看状态提示后重试。';
      }).finally(() => { form.dataset['sending'] = 'false'; send.disabled = !cardCache.cards.has(markId); scheduleCommentsLayout(); });
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        form.requestSubmit();
      }
    });
    entry.node.append(form);
    if (focus) { input.focus({ preventScroll: true }); input.setSelectionRange(input.value.length, input.value.length); }
    scheduleCommentsLayout();
  }
  function filterChanged(): void {
    commentsFrameScroll = 0;
    commentsScroll.scrollTop = 0;
    for (const entry of commentNodes.values()) entry.node.style.top = '';
    scheduleCommentsLayout();
  }
  function scheduleCommentsLayout(): void {
    preservePanePositions = false;
    queueCommentsLayout();
  }
  function queueCommentsLayout(): void {
    if (destroyed || commentsFrame !== undefined || !options.comments) return;
    commentsFrame = requestAnimationFrame(() => { commentsFrame = undefined; layoutComments(); preservePanePositions = false; });
  }
  function scrollCommentsPane(): void {
    // Reading neighbouring cards must not snap the pane back to its selected card.
    if (commentsFrame === undefined) preservePanePositions = true;
    queueCommentsLayout();
  }
  /**
   * The text moved: the cards are laid out again, and the pane's own scroll stays where the reader left it (Issue #1523). With no
   * card selected the frame is measured from that scroll, so the cards meet their words again once the pane is back at its top.
   */
  function scrollCommentsText(): void {
    if (activeComment === undefined) commentsFrameScroll = commentsScroll.scrollTop;
    scheduleCommentsLayout();
  }
  function releaseCommentPress(): void {
    pressSequence++;
    const id = pressedComment;
    pressedComment = undefined;
    if (!destroyed && id !== undefined) activateComment(id);
    if (!destroyed && textPointerDown) {
      textPointerDown = false;
      pressedTextMark = undefined;
      commentSelection();
    }
    if (layoutAfterPress && !destroyed) { layoutAfterPress = false; scheduleCommentsLayout(); }
  }
  const cancelCommentPress = (): void => {
    pressSequence++; pressedComment = undefined; textPointerDown = false; pressedTextMark = undefined;
    if (layoutAfterPress && !destroyed) { layoutAfterPress = false; scheduleCommentsLayout(); }
  };
  const finishCommentPress = (): void => {
    if (pressedComment === undefined && !textPointerDown) return;
    const sequence = pressSequence;
    setTimeout(() => { if (pressSequence === sequence) releaseCommentPress(); }, 100);
  };
  function focusComment(mark: EditorialMarkAnchorProjection): void {
    if (pressedComment !== undefined) return;
    const rect = commentAnchor(mark)?.getBoundingClientRect();
    const viewport = options.scroll.getBoundingClientRect();
    if (rect && (rect.bottom < viewport.top || rect.top > viewport.bottom)) commentAnchor(mark)?.scrollIntoView({ block: 'center', behavior: 'instant' });
    activateComment(mark.markId);
  }
  /** The header counts the Book's pending marks, as the rail last read them; nothing is shown before that first read. */
  function paintBookPending(): void {
    const book = options.bookPending?.read();
    const text = book === undefined ? '' : bookPendingLabel(book.places.length, book.truncated);
    if (bookPending.textContent !== text) bookPending.textContent = text;
    bookPending.title = book === undefined ? COMMENTS_TRIAGE_WORDS.bookPendingTitle : `全书${book.truncated ? '至少' : ''}还有 ${book.places.length} 条修改建议、批注和备注待处理`;
    bookPending.setAttribute('role', 'note');
    bookPending.setAttribute('aria-label', bookPending.title);
  }
  function layoutComments(): void {
    paintBookPending();
    // Pages are being read back after a reload: the window holds only part of the list, so the pane keeps what it shows until the rest is there.
    if (paging.restoring()) return;
    if (pressedComment !== undefined || textPointerDown) { layoutAfterPress = true; return; }
    const visible = options.comments?.enabled() === true && options.comments.host.getClientRects().length > 0;
    leaders.replaceChildren();
    if (!visible) { hoverComment(undefined); editor.setVisibleMarkIds(null); return; }
    const currentWindow = editor.currentWindow();
    const marks = currentWindow.marks;
    const comments = marks.filter((mark) => mark.kind !== 'personal-highlight' && options.judged?.holds(mark.markId) !== true);
    const matching = new Set(comments.filter((mark) => matchesEditorialMarkFilter(mark, cardCache.cards.get(mark.markId) ?? commentNodes.get(mark.markId)?.card, markFilter)).map((mark) => mark.markId));
    if (inlinePreviewId !== undefined && !matching.has(inlinePreviewId)) clearInlinePreview();
    // A card still being read is not yet known to miss a model or keyword filter: a card just brought forward on a new page stays
    // selected until its words are read (Issue #1523).
    const unread = (markId: string): boolean => (markFilter.selectedModels.size > 0 || markFilter.keyword.trim() !== '')
      && !cardCache.cards.has(markId) && !commentNodes.has(markId) && comments.some((mark) => mark.markId === markId);
    if (activeComment !== undefined && !matching.has(activeComment) && !unread(activeComment)) activateComment(undefined);
    const filtering = markFilter.selectedCategories.size > 0 || markFilter.selectedModels.size > 0 || markFilter.status !== 'all' || markFilter.keyword.trim() !== '';
    editor.setVisibleMarkIds(filtering ? new Set([...matching, ...marks.filter((mark) => mark.kind === 'personal-highlight').map((mark) => mark.markId)]) : null);
    for (const [key, button] of categoryButtons) {
      const count = key === 'all' ? comments.length : comments.filter((mark) => mark.categoryKey === key).length;
      const label = key === 'all' ? '全部' : EDITORIAL_MARK_CATEGORIES[key].label;
      const text = `${label} (${count})`;
      if (button.textContent !== text) button.textContent = text;
      button.hidden = key !== 'all' && count === 0 && !markFilter.selectedCategories.has(key);
      button.setAttribute('aria-pressed', String(key === 'all' ? markFilter.selectedCategories.size === 0 : markFilter.selectedCategories.has(key)));
    }
    for (const button of statusChips.querySelectorAll<HTMLButtonElement>('button')) {
      const status = button.dataset['markStatusFilter'];
      const count = comments.filter(mark => status === 'all' || (status === 'handled' ? markIsHandled(mark) : !markIsHandled(mark))).length;
      button.textContent = `${status === 'all' ? '全部' : status === 'handled' ? '已处理' : '待处理'} ${count}`;
      button.setAttribute('aria-pressed', String(status === markFilter.status));
    }
    const sources = new Set(comments.flatMap(mark => {
      const card = cardCache.cards.get(mark.markId) ?? commentNodes.get(mark.markId)?.card;
      const model = card === undefined ? null : editorialMarkFilterModel(card.source);
      return model === null ? [] : [model];
    }));
    for (const source of new Set([...sources, ...markFilter.selectedModels])) {
      let button = modelButtons.get(source);
      if (!button) {
        // The chip is keyed by the recorded label and says it as the cards do.
        button = el('button', 'quiet', modelEffortWords(source));
        button.type = 'button'; button.dataset['markModelFilter'] = source; button.title = modelEffortWords(source);
        button.addEventListener('click', () => {
          if (!markFilter.selectedModels.delete(source)) markFilter.selectedModels.add(source);
          filterChanged();
        });
        modelButtons.set(source, button); modelChips.append(button);
      }
      button.setAttribute('aria-pressed', String(markFilter.selectedModels.has(source)));
    }
    for (const [source, button] of modelButtons) if (!sources.has(source) && !markFilter.selectedModels.has(source)) { button.remove(); modelButtons.delete(source); }
    const activeFilters = markFilter.selectedCategories.size + markFilter.selectedModels.size + (markFilter.keyword.trim() ? 1 : 0) + (markFilter.status === 'all' ? 0 : 1);
    filterButton.textContent = activeFilters ? `筛选 ${activeFilters}` : '筛选';
    filterSummary.hidden = !filtering;
    const summary = `筛选出 ${matching.size} 条 · 已载入 ${comments.length} 条${matching.size === 0 ? ' · 没有匹配的批注' : ''}`;
    if (filterSummary.textContent !== summary) filterSummary.textContent = summary;
    filterSummary.title = summary;
    const viewport = options.scroll.getBoundingClientRect();
    // Decorations can move after any edit. Index this frame's DOM once, keeping the first fragment in document order.
    const anchors = new Map<string, HTMLElement>(), blocks = new Map<string, HTMLElement>();
    for (const node of options.host.querySelectorAll<HTMLElement>('[data-mark-id]')) {
      const id = node.dataset['markId']!;
      if (!anchors.has(id)) anchors.set(id, node);
    }
    for (const node of options.host.querySelectorAll<HTMLElement>('[data-block-id]')) blocks.set(node.dataset['blockId']!, node);
    const bounds = new Map<HTMLElement, DOMRect>();
    const listed = [];
    for (const mark of comments) {
      if (!matching.has(mark.markId)) continue;
      const anchor = anchors.get(mark.markId) ?? blocks.get(mark.blockId);
      if (!anchor) continue;
      const rect = bounds.get(anchor) ?? anchor.getBoundingClientRect();
      bounds.set(anchor, rect);
      if (rect.bottom >= viewport.top - 200 && rect.top <= viewport.bottom + 200) listed.push({ mark, rect });
    }
    // Only the model list and full-text filter need cards outside the neighbourhood of the visible text.
    if (activeComment !== undefined && matching.has(activeComment)) readComment(currentWindow, activeComment);
    for (const { mark } of listed) readComment(currentWindow, mark.markId);
    if (filterButton.getAttribute('aria-expanded') === 'true' || markFilter.selectedModels.size || markFilter.keyword.trim()) {
      for (const mark of comments) readComment(currentWindow, mark.markId);
    }
    retryCards = false;
    disclosureLine.hidden = !listed.some(({ mark }) => {
      const card = cardCache.cards.get(mark.markId) ?? commentNodes.get(mark.markId)?.card;
      return card !== undefined && markDisplayNote(card.suggestion?.rationale ?? card.body).unchecked;
    });
    const base = commentsScroll.getBoundingClientRect();
    const frameScroll = activeComment === undefined ? commentsFrameScroll : commentsScroll.scrollTop || 0;
    const pendingNodes = new Map(Array.from(commentsCanvas.querySelectorAll<HTMLElement>('[data-comment-pending]'),
      node => [node.dataset['commentPending']!, node] as const));
    const items = [];
    const present = new Set<string>();
    for (const { mark, rect } of listed) {
      const freshCard = cardCache.cards.get(mark.markId);
      let entry = commentNodes.get(mark.markId);
      const card = freshCard ?? entry?.card;
      if (!card) {
        present.add(mark.markId);
        let pending = pendingNodes.get(mark.markId);
        if (!pending) {
          pending = el('article', 'manuscript-comments-card manuscript-comments-read');
          pending.tabIndex = 0; pending.dataset['commentPending'] = pending.dataset['commentCard'] = mark.markId;
          pending.dataset['expanded'] = String(mark.markId === activeComment);
          pending.addEventListener('pointerdown', (event) => { if (event.button === 0) { pressSequence++; pressedComment = mark.markId; } });
          pending.addEventListener('focusin', () => focusComment(mark));
          pending.addEventListener('click', () => activateComment(mark.markId));
          commentsCanvas.append(pending);
        }
        pending.dataset['expanded'] = String(mark.markId === activeComment);
        const failed = cardCache.failed(mark.markId);
        const state = failed ? 'failed' : 'pending';
        if (pending.dataset['readState'] !== state) {
          pending.dataset['readState'] = state;
          pending.replaceChildren(el('p', undefined, failed ? '批注读取失败。' : '正在读取批注…'));
          if (failed) {
            const retry = el('button', 'quiet', '重试读取'); retry.type = 'button'; retry.dataset['commentRetry'] = mark.markId;
            retry.addEventListener('click', () => refreshComments(true)); pending.append(retry);
          }
        }
        items.push({ mark, anchor: rect, node: pending, desiredTop: rect.top - base.top + commentsFrameScroll, measuredHeight: 0 });
        continue;
      }
      const pending = pendingNodes.get(mark.markId);
      const restoreFocus = pending?.contains(document.activeElement) === true;
      pending?.remove();
      const readState = freshCard ? 'ready' : cardCache.failed(mark.markId) ? 'failed' : 'pending';
      const stale = readState !== 'ready';
      present.add(mark.markId);
      if (!entry) {
        const node = el('article', 'manuscript-comments-card');
        node.tabIndex = 0;
        node.dataset['commentCard'] = mark.markId;
        entry = { card, node };
        commentNodes.set(mark.markId, entry);
        commentsCanvas.append(node);
        commentsResize.observe(node);
        node.addEventListener('pointerdown', (event) => { if (event.button === 0) { pressSequence++; pressedComment = mark.markId; } });
        node.addEventListener('pointerenter', () => hoverComment(mark.markId));
        node.addEventListener('pointerleave', () => hoverComment(undefined));
        node.addEventListener('focusin', () => focusComment(mark));
        node.addEventListener('click', (event) => {
          activateComment(mark.markId);
          const anchor = commentAnchor(mark);
          const bounds = anchor?.getBoundingClientRect();
          const viewport = options.scroll.getBoundingClientRect();
          if (bounds && (bounds.top < viewport.top || bounds.bottom > viewport.bottom)) anchor?.scrollIntoView({ block: 'center', behavior: 'instant' });
          if ((event.target as Element).closest('button, input, textarea, summary, a')) { scheduleCommentsLayout(); return; }
          const current = commentNodes.get(mark.markId)?.card;
          if (!current) return;
          if (cardCache.cards.get(mark.markId) !== current) return;
          closeFloating();
          inlinePreviewId = current.markId;
          const preview = current.suggestion && current.status !== 'applied' && current.anchorState === 'exact' && current.suggestion.decision?.disposition !== 'rejected';
          editor.setActiveMark({ markId: current.markId, previewText: preview ? current.suggestion!.decision?.editedText ?? current.suggestion!.proposedText : null });
        });
        node.addEventListener('keydown', (event) => {
          if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
          const current = commentNodes.get(mark.markId)?.card;
          if (!current) return;
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); suppressCommentSelection = true; activateComment(undefined); returnToCommentAnchor(editor.currentWindow().marks.find((entry) => entry.markId === mark.markId) ?? current); return; }
          if (event.target !== node) return;
          const ordered = Array.from(commentsCanvas.children).filter((child): child is HTMLElement => child instanceof HTMLElement && !child.hidden);
          if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && !event.altKey) {
            event.preventDefault();
            ordered[Math.max(0, Math.min(ordered.length - 1, ordered.indexOf(node) + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus();
          } else if (event.key === 'Enter') { event.preventDefault(); void openCard(mark.markId); }
          else {
            // The card's single keys (Issue #1523) press its own 接受并应用 or 拒绝, exactly as a click would.
            const triage = triageKeyAction(event);
            const control = triage === null ? null : node.querySelector<HTMLButtonElement>(`[data-mark-action="${triage === 'accept' ? 'accept-and-apply' : 'reject'}"]`);
            if (control) { event.preventDefault(); if (!control.disabled) pressFor(control, 'keyboard'); }
          }
        });
      }
      const receipt = recoveryCards.get(mark.markId);
      if (entry.card !== card || entry.receipt !== receipt || entry.readState !== readState || !entry.node.firstElementChild) {
        // Keep the actual reply form node: browser selection, IME and caret survive background refreshes.
        const reply = entry.node.querySelector<HTMLFormElement>('.manuscript-comments-reply');
        const focused = entry.node.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
        const action = focused?.dataset['markAction'];
        const more = entry.node.querySelector<HTMLDetailsElement>('.editorial-mark-more');
        if (more) moreOpen.set(mark.markId, more.open);
        const selection = focused instanceof HTMLTextAreaElement ? [focused.selectionStart, focused.selectionEnd] as const : null;
        const composed = composeCard(card, undefined, true);
        if (stale) {
          for (const control of composed.querySelectorAll<HTMLButtonElement>('button')) control.disabled = true;
          const status = el('p', 'manuscript-comments-refresh', readState === 'failed' ? '批注读取失败。' : '正在更新批注…');
          status.setAttribute('role', 'status');
          if (readState === 'failed') {
            const retry = el('button', 'quiet', '重试读取');
            retry.type = 'button';
            retry.dataset['commentRetry'] = mark.markId;
            retry.addEventListener('click', () => refreshComments(true));
            status.append(retry);
          }
          composed.append(status);
        }
        const previous = entry.node.firstElementChild;
        if (previous && previous !== reply) previous.replaceWith(composed);
        else entry.node.prepend(composed);
        entry.card = card;
        entry.receipt = receipt;
        entry.readState = readState;
        // The reply node never moved. Do not disturb its live IME/selection when it kept focus.
        if (focused && document.activeElement !== focused) {
          const target = reply?.contains(focused) ? focused : action ? entry.node.querySelector<HTMLElement>(`[data-mark-action="${CSS.escape(action)}"]`)
            : focused.tagName === 'SUMMARY' ? entry.node.querySelector<HTMLElement>('.editorial-mark-more summary') : entry.node;
          const enabled = target?.tagName !== 'BUTTON' || !(target as HTMLButtonElement).disabled;
          const restored = enabled ? target : null;
          (restored ?? (mark.markId === activeComment ? entry.node : null))?.focus({ preventScroll: true });
          if (selection && focused instanceof HTMLTextAreaElement) focused.setSelectionRange(...selection);
        }
      }
      if (card.kind === 'annotation' && markDrafts.read(editor.currentWindow(), { kind: 'reply', markId: mark.markId })) openCommentReply(mark.markId, false);
      const replyForm = entry.node.querySelector<HTMLFormElement>('.manuscript-comments-reply');
      const replyInput = replyForm?.querySelector<HTMLTextAreaElement>('[data-comment-reply]');
      const replyOpen = replyForm !== null && (Boolean(replyInput?.value.length) || replyForm.contains(document.activeElement) || replyForm.dataset['sending'] === 'true' || replyForm.dataset['composing'] === 'true');
      if (replyForm && !replyOpen) replyForm.remove();
      const expanded = mark.markId === activeComment || recoveryCards.has(mark.markId) || workingMarks.has(mark.markId) || replyOpen;
      setEditorialMarkCardExpanded(entry.node.querySelector<HTMLElement>('.editorial-mark-card')!, expanded);
      entry.node.dataset['expanded'] = String(expanded);
      entry.node.dataset['revalidating'] = String(stale);
      entry.node.setAttribute('aria-busy', String(readState === 'pending'));
      if (restoreFocus) entry.node.focus({ preventScroll: true });
      const replySend = replyForm?.querySelector<HTMLButtonElement>('[data-mark-action="send-reply"]');
      if (replySend) replySend.disabled = stale || replyForm?.dataset['sending'] === 'true';
      entry.node.hidden = false;
      entry.node.dataset['markCategory'] = mark.categoryKey;
      items.push({ mark, anchor: rect, node: entry.node, desiredTop: rect.top - base.top + frameScroll, measuredHeight: 0 });
    }
    const retained = new Set(marks.map(mark => mark.markId));
    for (const [id, entry] of commentNodes) {
      if (!present.has(id)) {
        // Offscreen drafts stay in memory only while their mark still belongs to this window.
        if (retained.has(id)) entry.node.hidden = true;
        else { if (inlinePreviewId === id) clearInlinePreview(); commentsResize.unobserve(entry.node); entry.node.remove(); commentNodes.delete(id); }
      }
    }
    for (const [id, pending] of pendingNodes) if (!present.has(id)) pending.remove();
    // Measure the complete stack together after expanding and replacing rows, before positioning any of them.
    for (const item of items) item.measuredHeight = item.node.getBoundingClientRect().height;
    const selectedIndex = items.findIndex(item => item.mark.markId === activeComment && item.anchor.bottom >= viewport.top && item.anchor.top <= viewport.bottom);
    const paneTop = commentsScroll.scrollTop || 0;
    const selectedNode = activeComment === undefined ? undefined : commentNodes.get(activeComment)?.node;
    const holdingControl = selectedNode !== undefined && selectedNode.getBoundingClientRect().height > commentsScroll.clientHeight && document.activeElement !== selectedNode && selectedNode.contains(document.activeElement);
    const focusMoved = document.activeElement !== commentsFocus;
    commentsFocus = document.activeElement;
    const holdingFrame = preservePanePositions || holdingControl || (activeComment === undefined && paneTop > 0);
    const placed = holdingFrame ? (() => {
      const existing = items.filter(item => Number.isFinite(Number.parseFloat(item.node.style.top)))
        .sort((a, b) => Number.parseFloat(a.node.style.top) - Number.parseFloat(b.node.style.top));
      let bottom = 8;
      const held = existing.map(item => {
        const top = Math.max(Number.parseFloat(item.node.style.top), bottom);
        bottom = top + item.measuredHeight + 10;
        return { ...item, top };
      });
      const positioned = new Set(existing);
      for (const item of items) if (!positioned.has(item)) {
        held.push({ ...item, top: bottom }); bottom += item.measuredHeight + 10;
      }
      if (holdingControl) {
        const pivot = existing.findIndex(item => item.node === selectedNode);
        if (pivot >= 0) {
          // A preceding card can finish reading at a different fractional height. Keep the
          // focused card at the position the reader chose and make room around it instead.
          held[pivot]!.top = Number.parseFloat(selectedNode!.style.top);
          for (let index = pivot - 1; index >= 0; index--) held[index]!.top = Math.min(held[index]!.top, held[index + 1]!.top - held[index]!.measuredHeight - 10);
          for (let index = pivot + 1; index < held.length; index++) held[index]!.top = held[index - 1]!.top + held[index - 1]!.measuredHeight + 10;
        }
      }
      return held;
    })() : stackEditorialComments(items, selectedIndex, { top: paneTop, height: commentsScroll.clientHeight });
    // Shift canvas and scroll together: cards above the selection remain reachable.
    const neededShift = Math.max(0, 8 - Math.min(...placed.map(item => item.top)));
    // Integer canvas/scroll shifts cancel exactly even where the engine rounds scrollTop.
    const shift = holdingControl ? Math.ceil(neededShift) : selectedIndex < 0 || preservePanePositions ? 0 : neededShift;
    for (const item of placed) item.top += shift;
    const forward = revealed?.pending ? placed.find(item => item.mark.markId === revealed!.markId) : undefined;
    if (forward && revealed) { revealed = { markId: revealed.markId, pending: false }; forward.node.focus({ preventScroll: true }); }
    else if (revealed?.pending && !revealScroll) {
      const mark = marks.find(item => item.markId === revealed!.markId);
      if (mark) { commentAnchor(mark)?.scrollIntoView?.({ block: 'center' }); revealScroll = { top: options.scroll.scrollTop }; scheduleCommentsLayout(); }
    }
    for (const [index, item] of placed.entries()) {
      item.node.style.top = `${item.top}px`;
      item.node.dataset['active'] = item.node.dataset['selected'] = String(item.mark.markId === activeComment);
      item.node.dataset['hovered'] = String(item.mark.markId === hoveredComment);
      if (item.mark.markId === activeComment) item.node.classList.add('editorial-mark-card-active');
      else item.node.classList.remove('editorial-mark-card-active');
      // A live reply must keep focus, selection and IME when preceding cards leave the buffer.
      // Unlike insertBefore, moveBefore keeps the connected card's browser editing state.
      if (commentsCanvas.children[index] !== item.node) commentsCanvas.moveBefore(item.node, commentsCanvas.children[index] ?? null);
    }
    // The final card may align near the viewport's top: retain blank space below it so the browser does not clamp
    // the requested scroll offset and push the pair apart. Manual pane reading keeps that existing canvas extent.
    const scrollFloor = holdingFrame ? Number.parseFloat(commentsCanvas.style.height) || 0
      : selectedIndex >= 0 ? paneTop + shift + commentsScroll.clientHeight : 0;
    commentsCanvas.style.height = `${Math.max(commentsScroll.clientHeight, scrollFloor, ...placed.map((item) => item.top + item.measuredHeight + 10))}px`;
    if (shift) commentsScroll.scrollTop = paneTop + shift;
    if (holdingControl && shift) commentsFrameScroll += shift;
    if (activeComment !== undefined && !preservePanePositions && !holdingControl) commentsFrameScroll = paneTop + shift;
    if (hoveredComment !== undefined) for (const node of options.host.querySelectorAll<HTMLElement>(`[data-mark-id="${CSS.escape(hoveredComment)}"]`)) node.dataset['commentHovered'] = 'true';
    const active = selectedIndex < 0 ? undefined : placed.find((item) => item.mark.markId === activeComment);
    if (active) {
      // Expansion can change the height after the stack measured it. Correct only cards
      // that fit their final visible box; taller cards retain the stack's head alignment.
      if (!preservePanePositions && (!holdingControl || focusMoved)) {
        const pane = commentsScroll.getBoundingClientRect();
        const box = (holdingControl ? document.activeElement! : active.node).getBoundingClientRect();
        if (box.height <= commentsScroll.clientHeight) {
          const focusRoom = holdingControl ? 5 : 0;
          const visibleTop = pane.top + focusRoom;
          const visibleBottom = pane.top + commentsScroll.clientHeight - focusRoom;
          const delta = box.bottom > visibleBottom ? box.bottom - visibleBottom : box.top < visibleTop ? box.top - visibleTop : 0;
          // Browser scroll offsets can round fractional pixels back outside the visible box.
          if (delta) {
            const step = delta > 0 ? Math.ceil(delta) : Math.floor(delta);
            commentsCanvas.style.height = `${Math.max(Number.parseFloat(commentsCanvas.style.height), commentsScroll.scrollTop + step + commentsScroll.clientHeight)}px`;
            commentsScroll.scrollTop += step;
          }
          commentsFrameScroll = commentsScroll.scrollTop;
        }
      }
      const origin = options.comments!.host.parentElement!.getBoundingClientRect();
      const target = active.node.getBoundingClientRect();
      if (target.bottom >= base.top && target.top <= base.bottom) {
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        const rects = Array.from(options.host.querySelectorAll<HTMLElement>(`[data-mark-id="${CSS.escape(active.mark.markId)}"]`)).flatMap(node => Array.from(node.getClientRects()));
        const pane = options.comments!.host;
        const overlay = getComputedStyle(pane).position === 'absolute';
        const visibleLines = rects.filter(rect => rect.bottom > viewport.top && rect.bottom <= viewport.bottom)
          .map(rect => ({ left: Math.max(rect.left, viewport.left), right: Math.min(rect.right, viewport.right), top: rect.top, height: rect.height }));
        const start = editorialCommentStartFromFragments(visibleLines, overlay ? pane.getBoundingClientRect() : undefined);
        if (start) {
          const x = start.x - origin.left;
          const y = start.y - origin.top;
          const endX = target.left - origin.left;
          const endY = Math.min(base.bottom, target.bottom, Math.max(base.top, target.top) + 12) - origin.top;
          line.dataset['commentLeader'] = active.mark.markId;
          line.dataset['markCategory'] = active.mark.categoryKey;
          const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
          dot.dataset['markCategory'] = active.mark.categoryKey;
          dot.setAttribute('cx', String(x)); dot.setAttribute('cy', String(y)); dot.setAttribute('r', '1.75');
          leaders.append(dot);
          line.setAttribute('d', `M ${x} ${y} v 2 H ${endX - 8} V ${endY} H ${endX}`);
          leaders.append(line);
        }
      }
    }
    commentsCanvas.dataset['loading'] = String(commentsReading > 0);
  }
  function refreshComments(retryFailed = false): void {
    const current = editor.currentWindow();
    const identity = JSON.stringify([current.bookId, current.manuscriptId, current.branchId]);
    if (identity !== commentsIdentity) {
      commentsIdentity = identity;
      draftComposers?.fold();
      draftComposers?.restore();
      for (const entry of commentNodes.values()) { commentsResize.unobserve(entry.node); entry.node.remove(); }
      commentNodes.clear();
      for (const node of commentsCanvas.querySelectorAll('[data-comment-pending]')) node.remove();
      activateComment(undefined);
    }
    // A reload that brought only the first page of a dense window reads the pages the editor had loaded again (Issue #1604).
    paging.observe();
    // While the pane's own command or Apply is under way the reload answers it; any other snapshot reads every card again.
    if (!paging.restoring()) cardCache.sync(current, !working);
    scheduleCommentsLayout();
    if (!options.comments?.enabled()) { activateComment(undefined); return; }
    retryCards ||= retryFailed;
  }
  function readComment(current: ManuscriptWindowProjection, markId: string): void {
    if (!cardCache.needsRead(markId, retryCards)) return;
    commentsReading++;
    void cardCache.read(markId, () => {
      commentsCanvas.dataset['cardReads'] = String(++commentCardReads);
      return api.getEditorialMarkCard({ manuscriptId: current.manuscriptId, branchId: current.branchId, markId });
    }, retryCards)
      .catch((error) => { if (!destroyed && current === editor.currentWindow()) options.setStatus(options.errorMessage(error, '批注内容未能读取。'), 'error'); })
      .finally(() => { commentsReading--; scheduleCommentsLayout(); });
  }
  const filtering = (): boolean => markFilter.selectedCategories.size > 0 || markFilter.selectedModels.size > 0 || markFilter.status !== 'all' || markFilter.keyword.trim() !== '';
  const passesFilter = (mark: EditorialMarkAnchorProjection, card = cardCache.cards.get(mark.markId) ?? commentNodes.get(mark.markId)?.card): boolean =>
    matchesEditorialMarkFilter(mark, card, markFilter);
  /** The same, with a card on the page read first when a model or keyword filter needs it and it was not read yet. */
  const passesFilterRead = async (mark: EditorialMarkAnchorProjection, page: ManuscriptWindowProjection): Promise<boolean> => {
    const known = cardCache.cards.get(mark.markId) ?? commentNodes.get(mark.markId)?.card;
    if (known !== undefined || (markFilter.selectedModels.size === 0 && markFilter.keyword.trim() === '')) return passesFilter(mark, known);
    const card = await cardCache.read(mark.markId, () => api.getEditorialMarkCard({ manuscriptId: page.manuscriptId, branchId: page.branchId, markId: mark.markId })).catch(() => undefined);
    return card !== undefined && passesFilter(mark, card);
  };
  /** Where the next step starts: the selected card, else the caret, else the page's start. */
  const stepOrigin = (): PendingKey => {
    const current = editor.currentWindow();
    const positions = new Map(current.blocks.map((block) => [block.blockId, block.position] as const));
    const active = activeComment === undefined ? undefined : current.marks.find((mark) => mark.markId === activeComment);
    if (active !== undefined && positions.has(active.blockId)) return [positions.get(active.blockId)!, active.fromGrapheme, active.markId];
    const head = editor.captureContinuity().head;
    const at = head.blockId === undefined ? undefined : positions.get(head.blockId);
    return at === undefined ? [current.blocks[0]?.position ?? 0, -1, ''] : [at, head.grapheme, ''];
  };
  /** A pending card brought forward: the pane opens on it, selected and focused, and the caret the arrival placed does not move it. */
  const bringPending = (markId: string): void => {
    if (options.judged?.holds(markId) === true) { options.judged.open(markId); return; }
    suppressCommentSelection = true;
    void revealRevision(markId);
  };
  /**
   * How a decision on a pane card was asked for (Issue #1523): its single key, or Enter / Space on its button — a click the browser
   * made with no pointer behind it — is the keyboard; anything else is the pointer. The card keys and the compact 接受 / 拒绝 press
   * the card's own button and say which it was.
   */
  let forwardedInput: DecisionInput | undefined;
  const keyedClick = (event: Event): boolean => event.isTrusted && (event as MouseEvent).detail === 0;
  const decisionInput = (event: Event): DecisionInput => {
    const forwarded = forwardedInput;
    forwardedInput = undefined;
    return forwarded ?? (keyedClick(event) ? 'keyboard' : 'pointer');
  };
  const pressFor = (control: HTMLButtonElement, input: DecisionInput): void => {
    forwardedInput = input;
    try { control.click(); } finally { forwardedInput = undefined; }
  };
  /** Where a page stands in the Book, as the rail's places count it: the middle of its characters. */
  const pageMiddle = (page: ManuscriptWindowProjection): number => {
    const total = page.position.totalCharacters;
    return total > 0 ? (page.position.startCharacter + page.position.endCharacter) / 2 / total : 0.5;
  };
  /** While a step loads another page, the caret the arrival places takes no card's selection (Issue #1523). */
  let jumping = 0;
  let stepping = false;
  async function stepPending(direction: 'next' | 'previous', from: PendingKey = stepOrigin()): Promise<void> {
    if (destroyed || stepping) return;
    stepping = true;
    offerNextStep(false);
    try {
      await walkPending(direction, from);
    } catch (error) {
      if (!destroyed) options.setStatus(options.errorMessage(error, COMMENTS_TRIAGE_WORDS.searchFailed), 'error');
    } finally {
      stepping = false;
    }
  }
  /**
   * The next (or previous) pending card after `from` that passes the filter: on this page, else on the nearest page beyond it that
   * holds one. A mark decided or gone while its page loaded is passed over, and the walk goes on from where it stood.
   */
  async function walkPending(direction: 'next' | 'previous', from: PendingKey): Promise<void> {
    // A category or model filter, or a window that holds marks the pane has not loaded, is answered by the service in one read,
    // however dense the stretch (Issue #1604). A keyword is on the card and keeps the probing; an ordinary window reads nothing more.
    const unloaded = editor.currentWindow().marksPage?.nextOrdinal != null;
    if (options.bookPending !== undefined && markFilter.keyword.trim() === '' && markFilter.status !== 'handled' && (unloaded || markFilter.selectedCategories.size > 0 || markFilter.selectedModels.size > 0)) {
      await walkFilteredPending(direction, from, options.bookPending);
      return;
    }
    const forward = direction === 'next';
    let origin = from;
    // One bound for the whole step: the pages read beyond the page, and the cards a model or keyword filter reads.
    const budget = { pages: 0, cards: 0 };
    const cardFilter = markFilter.selectedModels.size > 0 || markFilter.keyword.trim() !== '';
    for (let walk = 0; walk < MAX_PENDING_WALKS; walk++) {
      const start = editor.currentWindow();
      const moved = (): boolean => destroyed || editor.currentWindow().blocks[0]?.blockId !== start.blocks[0]?.blockId;
      const here = pendingInReadingOrder(start).filter(({ key }) => forward ? comparePendingKeys(key, origin) > 0 : comparePendingKeys(key, origin) < 0);
      let near: EditorialMarkAnchorProjection | undefined;
      for (const { mark } of forward ? here : here.reverse()) {
        if (await passesFilterRead(mark, start)) { near = mark; break; }
        if (moved()) return;
      }
      if (moved()) return;
      if (near !== undefined) { bringPending(near.markId); return; }
      const book = options.bookPending;
      const places = book?.read();
      if (book !== undefined && places === undefined) { options.setStatus(COMMENTS_TRIAGE_WORDS.readingPlaces, 'busy'); return; }
      if (book === undefined || places === undefined || markFilter.status === 'handled') { options.setStatus(noFurtherPendingLine(direction, filtering()), 'success'); return; }
      const found = await searchBeyondPage(start, forward, places.places, book.windowAt, moved, budget);
      if (found === 'moved') return;
      if (typeof found === 'number') { options.setStatus(pendingSearchStoppedLine(direction, found), 'success'); return; }
      if (found === null) { options.setStatus(noFurtherPendingLine(direction, filtering()), 'success'); return; }
      let arrived = false;
      jumping += 1;
      try {
        arrived = await book.go(found.mark.blockId);
        // A mark beyond the first page of a dense window is read before the pane looks for it.
        if (arrived && !destroyed) { const born = paging.generation(); await paging.hold(found.mark.markId); if (paging.generation() !== born) return; }
      } finally { jumping -= 1; }
      if (!arrived || destroyed) return;
      const now = editor.currentWindow().marks.find((mark) => mark.markId === found.mark.markId);
      if (now !== undefined && !markIsHandled(now)) {
        // A card's words may have changed while its page loaded: a model or keyword filter is judged on the card as it is now.
        if (cardFilter && budget.cards === MAX_PENDING_CARDS) { options.setStatus(pendingSearchStoppedLine(direction, budget.pages), 'success'); return; }
        const page = editor.currentWindow();
        const card = cardFilter ? (budget.cards += 1, await api.getEditorialMarkCard({ manuscriptId: page.manuscriptId, branchId: page.branchId, markId: now.markId })) : undefined;
        if (destroyed) return;
        if (passesFilter(now, card)) { bringPending(now.markId); return; }
      }
      origin = found.key;
    }
    options.setStatus(noFurtherPendingLine(direction, filtering()), 'success');
  }
  /**
   * 下一条 / 上一条待处理 under a category or model filter (Issue #1604): the service names the mark, the text goes to its paragraph,
   * and pages are read until the pane holds it, so the mark that is drawn is the mark that is handled. `null` is the end: nothing wraps.
   */
  async function walkFilteredPending(direction: 'next' | 'previous', from: PendingKey, book: NonNullable<MountOptions['bookPending']>): Promise<void> {
    const start = editor.currentWindow();
    const origin = start.blocks.find((block) => block.position === from[0]);
    const moved = (): boolean => destroyed || editor.currentWindow().blocks[0]?.blockId !== start.blocks[0]?.blockId;
    const { mark } = await api.findPendingMark({
      manuscriptId: start.manuscriptId, branchId: start.branchId,
      from: origin === undefined ? { blockId: start.blocks[0]!.blockId, grapheme: -1, markId: null } : { blockId: origin.blockId, grapheme: from[1], markId: from[2] === '' ? null : from[2] },
      direction, categories: [...markFilter.selectedCategories], models: [...markFilter.selectedModels],
    });
    if (moved()) return;
    if (mark === null) { options.setStatus(noFurtherPendingLine(direction, filtering()), 'success'); return; }
    let held = false;
    // The window the mark is held in: if the editor was anywhere else meanwhile, even if it came back, this step is over.
    let born = -1;
    jumping += 1;
    try {
      if (!editor.currentWindow().blocks.some((block) => block.blockId === mark.blockId) && !(await book.go(mark.blockId))) return;
      if (destroyed) return;
      born = paging.generation();
      held = await paging.hold(mark.markId);
    } finally { jumping -= 1; }
    if (destroyed || paging.generation() !== born) return;
    if (held) bringPending(mark.markId);
    else options.setStatus(COMMENTS_TRIAGE_WORDS.searchFailed, 'error');
  }
  /**
   * The pages beyond `start` that hold pending marks, nearest first, read without moving the text until one holds a mark that
   * passes the filter: that mark, with its card when the filter read it; `null` when none does; the number of pages read when
   * the search stopped at its bound.
   */
  async function searchBeyondPage(start: ManuscriptWindowProjection, forward: boolean, places: ReadonlyArray<{ readonly blockId: string; readonly proportion: number }>,
    windowAt: NonNullable<MountOptions['bookPending']>['windowAt'], moved: () => boolean, budget: { pages: number; cards: number },
  ): Promise<{ mark: EditorialMarkAnchorProjection; key: PendingKey; card: EditorialMarkCardProjection | undefined } | null | number | 'moved'> {
    const positions = start.blocks.map((block) => block.position);
    const first = Math.min(...positions), last = Math.max(...positions);
    const middle = pageMiddle(start);
    const ahead = forward ? places.filter((place) => place.proportion >= middle) : places.filter((place) => place.proportion <= middle).reverse();
    const seen = new Set(start.blocks.map((block) => block.blockId));
    const cardFilter = markFilter.selectedModels.size > 0 || markFilter.keyword.trim() !== '';
    for (const place of ahead) {
      if (seen.has(place.blockId)) continue;
      if (budget.pages === MAX_PENDING_PAGES) return budget.pages;
      budget.pages += 1;
      const page = await windowAt(place.blockId);
      if (moved()) return 'moved';
      for (const block of page.blocks) seen.add(block.blockId);
      const beyond = pendingInReadingOrder(page).filter(({ key }) => forward ? key[0] > last : key[0] < first);
      for (const { mark, key } of forward ? beyond : beyond.reverse()) {
        // A model or a keyword is on the card, read as the pane reads it; a category or a status is on the mark itself.
        if (cardFilter && budget.cards === MAX_PENDING_CARDS) return budget.pages;
        const card = cardFilter ? (budget.cards += 1, await api.getEditorialMarkCard({ manuscriptId: start.manuscriptId, branchId: start.branchId, markId: mark.markId })) : undefined;
        if (moved()) return 'moved';
        if (passesFilter(mark, card)) return { mark, key, card };
      }
    }
    return null;
  }
  /** A reply being written, or a composer open over the text: a keyboard decision does not carry the editor off this page. */
  const liveDraft = (): boolean => (floating?.dataset['markComposer'] !== undefined && floating.contains(document.activeElement))
    || Array.from(commentsCanvas.querySelectorAll<HTMLTextAreaElement>('[data-comment-reply]')).some((field) => document.activeElement === field && field.value.length > 0);
  /**
   * After a decision on a pane card (Issue #1523): never away from a field being typed in. A keyboard decision walks on as
   * 下一条待处理 does, across pages, from where the decided card stood. A pointer decision stays on the page: the next pending card
   * here, else the card stays and 下一条待处理 is offered — or, at the Book's end, that is said once.
   */
  function advanceAfter(decided: EditorialMarkCardProjection, input: DecisionInput): void {
    // The next pending card is looked for in the whole list: after the pages the editor had loaded are read back (Issue #1604).
    if (paging.restoring()) { void paging.settled().then(() => advanceAfter(decided, input)); return; }
    if (destroyed || !options.comments?.enabled() || (activeComment !== undefined && activeComment !== decided.markId) || inTextEntry(document.activeElement)) return;
    const current = editor.currentWindow();
    const now = current.marks.find((mark) => mark.markId === decided.markId);
    if (now !== undefined && !markIsHandled(now)) return;
    const at = current.blocks.find((block) => block.blockId === decided.blockId)?.position;
    if (at === undefined) return;
    const origin: PendingKey = [at, decided.fromGrapheme, decided.markId];
    if (input === 'keyboard' && !liveDraft()) { void stepPending('next', origin); return; }
    const next = pendingInReadingOrder(current).find(({ mark, key }) => mark.markId !== decided.markId && comparePendingKeys(key, origin) > 0 && passesFilter(mark));
    if (next !== undefined) { bringPending(next.mark.markId); return; }
    const middle = pageMiddle(current);
    const beyond = options.bookPending?.read()?.places.some((place) => place.proportion >= middle && !current.blocks.some((block) => block.blockId === place.blockId));
    if (beyond === true) { offerNextStep(true); options.setStatus(COMMENTS_TRIAGE_WORDS.pageEnd, 'success'); }
    else options.setStatus(noFurtherPendingLine('next', filtering()), 'success');
  }
  const commentsResize = new ResizeObserver(scheduleCommentsLayout);
  commentsResize.observe(options.scroll);
  commentsResize.observe(options.host);
  if (options.comments) commentsResize.observe(commentsScroll);
  /** 让 AI 修改所选 / 本节 / 全文…: where the caret or the selection stands in the text now; elsewhere the label keeps the last place. */
  const nameScopedAiEditEntry = (): void => {
    const scoped = options.scopedAiEdit;
    if (scoped?.entry === undefined) return;
    const anchor = document.getSelection()?.anchorNode ?? null;
    if (anchor === null || !options.host.contains(anchor)) return;
    const node = anchor as Node & { closest?: (selector: string) => HTMLElement | null };
    const blockId = (typeof node.closest === 'function' ? node.closest('[data-block-id]') : anchor.parentElement?.closest<HTMLElement>('[data-block-id]'))?.dataset['blockId'];
    const kind = editor.selectedRange().kind;
    const scope = kind === 'range' || kind === 'span' ? 'selected' : blockId !== undefined && scoped.sectionOf(blockId) !== null ? 'section' : 'document';
    if (scoped.entry.textContent !== SCOPED_AI_EDIT_ENTRY_LABELS[scope]) scoped.entry.textContent = SCOPED_AI_EDIT_ENTRY_LABELS[scope];
    scoped.entry.title = SCOPED_AI_EDIT_WORDS[scope];
  };
  const commentSelection = (): void => {
    nameScopedAiEditEntry();
    if (pendingMarkClick) { settleMarkClick(false); return; }
    if (!options.comments?.enabled()) return;
    if (textPointerDown) return;
    scheduleCommentsLayout();
    // Focusing a card leaves the editor's native selection in place; that retained selection does not own activation.
    if (!options.host.contains(document.activeElement) || !options.host.contains(document.getSelection()?.anchorNode ?? null)) return;
    if (jumping > 0 || suppressCommentSelection || document.getSelection()?.isCollapsed === false) return;
    const point = editor.captureContinuity().head;
    activateComment(pickEditorialComment(editor.currentWindow().marks, point.blockId, point.grapheme)?.markId);
  };
  document.addEventListener('selectionchange', commentSelection);
  options.scroll.addEventListener('scroll', scrollCommentsText, { passive: true });
  document.addEventListener('pointerup', finishCommentPress);
  document.addEventListener('pointercancel', cancelCommentPress);
  document.addEventListener('click', releaseCommentPress);
  window.addEventListener('blur', cancelCommentPress);
  commentsScroll.addEventListener('scroll', scrollCommentsPane, { passive: true });
  window.addEventListener('resize', scheduleCommentsLayout);

  /**
   * The proposal workspace a 修改建议 card reads for its 在专用工作区审阅 and atomic group (Issue #1178): read once for the marks the
   * window holds, not again for every card opened over them; a decision or a new window — new marks — reads it again.
   */
  let workspaceRead: { readonly marks: unknown; readonly read: Promise<ProposalWorkspaceProjection> } | null = null;
  const proposalWorkspace = (): Promise<ProposalWorkspaceProjection> => {
    const current = editor.currentWindow();
    if (workspaceRead?.marks !== current.marks) {
      const read = readProposalWorkspace(api, { manuscriptId: current.manuscriptId, branchId: current.branchId, resultId: null });
      workspaceRead = { marks: current.marks, read };
      read.catch(() => { if (workspaceRead?.read === read) workspaceRead = null; });
    }
    return workspaceRead.read;
  };

  const binding = (): { manuscriptId: string; branchId: string; windowStartBlockId: string } => {
    const current = editor.currentWindow();
    return { manuscriptId: current.manuscriptId, branchId: current.branchId, windowStartBlockId: current.blocks[0]!.blockId };
  };

  const blockElement = (blockId: string): HTMLElement | null =>
    options.host.querySelector<HTMLElement>(`[data-block-id="${blockId}"]`);

  /** Below the paragraph and aligned to the text column (V2-UX-MARK-003). */
  const placeBelowBlock = (node: HTMLElement, blockId: string, offset = 0): void => {
    const block = blockElement(blockId);
    const base = options.scroll.getBoundingClientRect();
    const rect = (block ?? options.host).getBoundingClientRect();
    const styles = { top: `${rect.bottom - base.top + options.scroll.scrollTop + 6 + offset}px`, left: `${rect.left - base.left + options.scroll.scrollLeft}px`, width: `${rect.width}px` };
    for (const key of ['top', 'left', 'width'] as const) if (node.style[key] !== styles[key]) node.style[key] = styles[key];
  };

  const closeMenu = (): void => {
    menu?.remove();
    menu = undefined;
  };

  const guardClosedScroll = (): void => {
    const mark = { top: options.scroll.scrollTop };
    closedAt = mark;
    requestAnimationFrame(() => requestAnimationFrame(() => { if (closedAt === mark) closedAt = undefined; }));
  };
  const closeFloating = (): void => {
    const wasFloating = floating !== undefined;
    const folded = draftComposers?.fold() ?? false;
    floatingRefresh = undefined;
    if (floating !== undefined) {
      const details = floating.querySelector<HTMLDetailsElement>('.editorial-mark-more');
      if (details && floating.dataset['markCard']) moreOpen.set(floating.dataset['markCard'], details.open);
      floating.remove();
    }
    if (wasFloating && !folded) guardClosedScroll();
    floating = undefined;
    floatingBlockId = undefined;
    promptFor = null;
    if (openCardId !== undefined) {
      openCardId = undefined;
      // Closing a suggestion removes the inline preview. Rewrapping its paragraph can move the
      // browser's scroll anchor by a line even though the editor has not moved in the text.
      const top = options.scroll.scrollTop;
      editor.setActiveMark(null);
      if (options.scroll.scrollTop !== top) options.scroll.scrollTop = top;
    }
  };

  const close = (): void => {
    closeMenu();
    closeFloating();
  };

  const refuseWhileBusy = (): boolean => {
    if ([...recoveryCards.values()].some((receipt) => receipt.state === 'confirming' || receipt.state === 'unresolved')) {
      options.setStatus('修改是否生效待确认，请先重新核对原来的修改结果。', 'error');
      return true;
    }
    if (!options.busy() && !working) return false;
    options.setStatus('稿件正在处理另一项操作，请稍候再试。', 'busy');
    return true;
  };

  const applyCommand = (result: EditorialMarkCommandProjection): void => {
    if (destroyed) return;
    editor.setMarks(result.marks, result.marksTruncated, result.marksPage);
    // The pane's own command: its card comes back with the answer, and the others need no second read for it. A dense window reads
    // its other pages back first, and its cards are looked at once the whole list is there.
    paging.observe();
    if (!paging.restoring()) cardCache.sync(editor.currentWindow(), false);
    if (result.card) {
      const card = result.card;
      cardCache.put(card);
      if (inlinePreviewId === card.markId || openCardId === card.markId) {
        const previews = card.suggestion !== null && card.status !== 'applied' && card.anchorState === 'exact' && card.suggestion.decision?.disposition !== 'rejected';
        editor.setActiveMark({ markId: card.markId, previewText: previews ? card.suggestion!.decision?.editedText ?? card.suggestion!.proposedText : null });
      }
    }
    refreshComments();
    options.marksChanged?.();
  };

  /** Run one mark command: refused while another is in flight, and every failure is said in words. */
  const command = async (run: () => Promise<void>, failure: string, markId?: string): Promise<boolean> => {
    if (destroyed || refuseWhileBusy()) return false;
    working = true;
    if (markId) { workingMarks.add(markId); scheduleCommentsLayout(); }
    try {
      await run();
      return true;
    } catch (error) {
      options.setStatus(options.errorMessage(error, failure), 'error');
      return false;
    } finally {
      working = false;
      if (markId) { workingMarks.delete(markId); scheduleCommentsLayout(); }
    }
  };

  const buildForm = (config: FormConfig): HTMLFormElement => {
    const form = el('form', 'editorial-mark-form');
    form.dataset['markForm'] = config.id;
    form.noValidate = true;
    form.append(el('h4', undefined, config.title));
    if (config.quote !== null) {
      const quote = el('blockquote', 'editorial-mark-quote', config.quote);
      quote.dataset['markQuote'] = 'pinned';
      form.append(quote);
    }
    const inputs = new Map<FormField['name'], HTMLTextAreaElement | HTMLSelectElement>();
    /** A field of boxes (REUSE-050): the boxes with the group each belongs to, and what shows them. */
    const boxGroups: Array<{ field: FormField; set: HTMLFieldSetElement; boxes: Array<{ box: HTMLInputElement; row: HTMLElement; group: string }> }> = [];
    for (const field of config.fields) {
      if (field.checkboxes !== undefined) {
        const set = el('fieldset', 'editorial-mark-field editorial-mark-checkboxes');
        set.dataset['markField'] = field.name;
        set.append(el('legend', undefined, field.label));
        const boxes = field.checkboxes.map((choice) => {
          const row = el('label', 'editorial-mark-checkbox');
          row.dataset['markChoiceGroup'] = choice.group;
          const box = el('input');
          box.type = 'checkbox';
          box.name = field.name;
          box.value = choice.value;
          box.dataset['markCheckbox'] = choice.value;
          row.append(box, el('span', undefined, choice.label));
          if (choice.hint) row.append(el('small', 'muted', choice.hint));
          set.append(row);
          return { box, row, group: choice.group };
        });
        boxGroups.push({ field, set, boxes });
        form.append(set);
        continue;
      }
      const label = el('label', 'editorial-mark-field');
      label.append(el('span', undefined, field.label));
      let input: HTMLTextAreaElement | HTMLSelectElement;
      if (field.options !== undefined) {
        const select = el('select');
        const none = el('option', undefined, '请选择');
        none.value = '';
        select.append(none, ...field.options.map((option) => {
          const node = el('option', undefined, option.label);
          node.value = option.value;
          return node;
        }));
        input = select;
      } else {
        const area = el('textarea');
        area.rows = field.name === 'subject' ? 1 : field.name === 'rationale' || field.name === 'reason' ? 2 : 3;
        input = area;
      }
      input.name = field.name;
      input.value = config.draft && field.name === 'body' ? markDrafts.read(config.draft.scope, config.draft.place) : field.value;
      if (config.draft && field.name === 'body') {
        const draft = config.draft;
        input.addEventListener('input', () => markDrafts.write(draft.scope, draft.place, input.value));
      }
      input.required = field.required;
      input.dataset['markField'] = field.name;
      label.append(input);
      if (field.hint) label.append(el('small', 'muted', field.hint));
      inputs.set(field.name, input);
      form.append(label);
    }
    // A box shows only while the field it is grouped by holds its group; a field with no box to show is hidden whole.
    const showBoxes = (): void => {
      for (const { field, set, boxes } of boxGroups) {
        const held = field.groupedBy === undefined ? null : inputs.get(field.groupedBy)?.value ?? null;
        for (const entry of boxes) entry.row.hidden = held !== null && entry.group !== held;
        set.hidden = boxes.every((entry) => entry.row.hidden);
      }
    };
    for (const { field } of boxGroups) {
      if (field.groupedBy !== undefined) inputs.get(field.groupedBy)?.addEventListener('change', showBoxes);
    }
    showBoxes();
    const problem = el('p', 'editorial-mark-problem');
    problem.setAttribute('role', 'alert');
    problem.hidden = true;
    const submit = el('button', 'primary', config.submitLabel);
    submit.type = 'submit';
    submit.dataset['markAction'] = 'submit';
    const cancel = el('button', 'quiet', '取消');
    cancel.type = 'button';
    cancel.dataset['markAction'] = 'cancel';
    cancel.addEventListener('click', () => { if (config.draft) markDrafts.discard(config.draft.scope, config.draft.place); config.cancel(); });
    const row = el('div', 'button-row');
    row.append(submit, cancel);
    // What the action will do is said before the button that does it.
    if (config.note) {
      const note = el('p', 'editorial-mark-form-note', config.note);
      note.dataset['markFormNote'] = config.id;
      form.append(note);
    }
    form.append(problem, row);
    // Ctrl/Cmd+Enter submits from any field (Issue #1411: 修改此处 applies with it); Enter alone stays a line break.
    form.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229 || (!(event.ctrlKey || event.metaKey) && !(config.id === 'reply' && !event.shiftKey))) return;
      event.preventDefault();
      form.requestSubmit();
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (submit.disabled || (config.draft && markDrafts.sending(config.draft.scope, config.draft.place))) return;
      const values = { body: '', proposedText: '', rationale: '', reason: '', subject: '', knowledgeClass: '', question: '', procedure: '', chosenApart: '' };
      for (const [name, input] of inputs) values[name] = input.value;
      for (const { field, boxes } of boxGroups) values[field.name] = boxes.filter((entry) => !entry.row.hidden && entry.box.checked).map((entry) => entry.box.value).join('\n');
      const missing = config.fields.find((field) => field.required && values[field.name].trim().length === 0);
      if (missing) {
        problem.textContent = `请填写「${missing.label}」。`;
        problem.hidden = false;
        inputs.get(missing.name)?.focus();
        return;
      }
      problem.hidden = true;
      draftComposers?.submitStarted(submit);
      submit.disabled = true;
      const sending = config.draft ? (markDrafts.write(config.draft.scope, config.draft.place, values.body), markDrafts.send(config.draft.scope, config.draft.place, async () => (await config.submit(values)) !== false)) : config.submit(values);
      void sending.finally(() => {
        submit.disabled = false;
      });
    });
    if (config.autofocus !== false) queueMicrotask(() => { const input = inputs.values().next().value; input?.focus({ preventScroll: true }); if (input instanceof HTMLTextAreaElement) input.setSelectionRange(input.value.length, input.value.length); });
    return form;
  };

  const openComposer = (blockId: string, config: FormConfig): void => {
    close();
    const composer = el('section', 'editorial-mark-composer');
    composer.setAttribute('role', 'dialog');
    composer.tabIndex = -1;
    composer.setAttribute('aria-label', config.title);
    composer.dataset['markComposer'] = config.id;
    composer.append(buildForm(config));
    placeBelowBlock(composer, blockId);
    layer.append(composer);
    floating = composer;
    floatingBlockId = blockId;
    if (config.draft && config.draft.place.kind !== 'reply') draftComposers?.attach(composer, config.draft.place);
    composer.scrollIntoView({ block: 'nearest' });
  };

  /** Make a mark on what is selected now; the journal is settled first so the range is durable text. */
  const createFromSelection = async (
    kind: EditorialMarkKind,
    content: { highlightColor: PersonalHighlightColor | null; body: string; proposedText: string | null; rationale: string | null },
    range: Extract<ReturnType<BoundedEditor['selectedRange']>, { kind: 'range' }>,
    done: string,
  ): Promise<boolean> => command(async () => {
    await editor.flush();
    const current = editor.currentWindow();
    const result = await api.createEditorialMark({
      ...binding(),
      clientMarkId: crypto.randomUUID(),
      baseRevisionId: current.revisionId,
      expectedJournalSequence: current.journalSequence,
      blockId: range.blockId,
      baseBlockDigest: range.blockDigest,
      fromGrapheme: range.fromGrapheme,
      toGrapheme: range.toGrapheme,
      selectedText: range.text,
      kind,
      ...content,
    });
    applyCommand(result);
    if (!destroyed) options.setStatus(done, 'success');
  }, '标记未能添加。');

  /** The words selected now, settled first — one block's range, or a span across paragraphs (Issue #1176); `null` once the reason was said. */
  const settledWords = async (): Promise<SelectedWords | null> => {
    composersPending += 1;
    try {
      await editor.flush();
    } finally {
      composersPending -= 1;
    }
    const range = editor.selectedRange();
    if (range.kind === 'range' || range.kind === 'span') return range;
    options.setStatus(selectionMenuReason(range.kind), 'error');
    return null;
  };
  /** The words selected now inside one paragraph, as a mark names them; a span is refused with the marks' reason. */
  const settledRange = async (): Promise<Extract<SelectedWords, { kind: 'range' }> | null> => {
    const words = await settledWords();
    if (words === null || words.kind === 'range') return words;
    options.setStatus(selectionMenuReason('span'), 'error');
    return null;
  };
  /** Those words as the service reads them, bound to the window as it stands: a span carries every block's pin. */
  const selectionInputOf = (range: SelectedWords): DialogueSelectionInput => {
    const current = editor.currentWindow();
    return {
      ...binding(),
      baseRevisionId: current.revisionId,
      expectedJournalSequence: current.journalSequence,
      blockId: range.blockId,
      baseBlockDigest: range.blockDigest,
      fromGrapheme: range.fromGrapheme,
      toGrapheme: range.toGrapheme,
      selectedText: range.text,
      ...(range.kind === 'span' ? { span: range.span } : {}),
    };
  };

  /**
   * 提议为书系「…」的知识… (Issue #63, S28b; SER-013): the selected words of this member Book's manuscript become a candidate
   * for a new item of the Series, citing the exact span at the revision and journal position they stand at now. The manuscript
   * is not changed, and nothing is Series Knowledge until the candidate is taken in by review on the Series' page.
   */
  const composeKnowledge = async (series: { readonly seriesId: string; readonly title: string }, pinnedRange?: Extract<ReturnType<BoundedEditor['selectedRange']>, { kind: 'range' }>): Promise<void> => {
    if (refuseWhileBusy() || options.proposeSeriesKnowledge === undefined) return;
    const propose = options.proposeSeriesKnowledge;
    const range = pinnedRange ?? await settledRange();
    if (range === null) return;
    openComposer(range.blockId, {
      id: 'propose-series-knowledge',
      title: knowledgeMenuLabel(series.title).replace('…', ''),
      quote: range.text,
      fields: [
        { name: 'subject', label: KNOWLEDGE_SUBJECT_LABEL, value: '', required: true },
        {
          name: 'knowledgeClass',
          label: KNOWLEDGE_CLASS_LABEL,
          value: '',
          required: true,
          options: SERIES_KNOWLEDGE_CLASSES.map((knowledgeClass) => ({ value: knowledgeClass, label: SERIES_KNOWLEDGE_CLASS_LABELS[knowledgeClass] })),
        },
        { name: 'body', label: KNOWLEDGE_CONTENT_LABEL, value: range.text, required: true },
      ],
      submitLabel: KNOWLEDGE_PROPOSE,
      note: KNOWLEDGE_MENU_NOTE,
      submit: async (values) => {
        try {
          await editor.flush();
          const current = editor.currentWindow();
          const result = await propose({
            seriesId: series.seriesId,
            target: { kind: 'new', subject: values.subject, knowledgeClass: values.knowledgeClass as SeriesKnowledgeClass },
            content: values.body,
            span: {
              ...binding(),
              baseRevisionId: current.revisionId,
              expectedJournalSequence: current.journalSequence,
              blockId: range.blockId,
              baseBlockDigest: range.blockDigest,
              fromGrapheme: range.fromGrapheme,
              toGrapheme: range.toGrapheme,
              selectedText: range.text,
            },
          });
          options.setStatus(result.completionLabel, 'success');
          closeFloating();
          editor.focus();
        } catch (error) {
          options.setStatus(options.errorMessage(error, '无法提议为书系知识。'), 'error');
        }
      },
      cancel: () => {
        closeFloating();
        editor.focus();
      },
    });
  };

  const composeNewMark = async (kind: 'annotation' | 'editor-note' | 'change-suggestion', keptRange?: Extract<SelectedWords, { kind: 'range' }>): Promise<void> => {
    if (refuseWhileBusy()) return;
    const range = keptRange ?? await settledRange();
    if (range === null) return;
    const scope = { ...editor.currentWindow() };
    const suggestion = kind === 'change-suggestion';
    openComposer(range.blockId, {
      id: `create-${kind}`,
      ...(!suggestion ? { draft: { scope, place: { kind, range } } } : {}),
      title: suggestion ? '提出修改建议' : kind === 'annotation' ? '添加批注' : '添加备注',
      quote: range.text,
      fields: suggestion
        ? [
            { name: 'proposedText', label: '改为', value: range.text, required: false, hint: '留空表示删去这段文字。' },
            { name: 'rationale', label: '修改理由 · 可选', value: '', required: false },
          ]
        : [{ name: 'body', label: kind === 'annotation' ? '批注内容' : '备注内容', value: '', required: true }],
      submitLabel: suggestion ? '提出修改建议' : kind === 'annotation' ? '添加批注' : '添加备注',
      note: suggestion
        ? '修改建议替换原文，待接受；提出后稿件本身不变。'
        : kind === 'annotation' ? '批注随稿件导出（导出时可选不含批注）。' : '备注仅自己可见：默认不随稿件导出（导出时可选含备注），也不会发送给模型。',
      submit: async (values) => {
        const made = await createFromSelection(
          kind,
          suggestion
            ? { highlightColor: null, body: '', proposedText: values.proposedText, rationale: values.rationale.trim().length > 0 ? values.rationale : null }
            : { highlightColor: null, body: values.body, proposedText: null, rationale: null },
          range,
          suggestion ? '已提出修改建议；稿件本身未改动。' : kind === 'annotation' ? '已添加批注。' : '已添加备注。',
        );
        if (made && !destroyed && (suggestion || draftComposers?.isOpen({ kind, range }))) {
          const returnFocus = floating?.contains(document.activeElement) || document.activeElement === document.body;
          closeFloating();
          if (returnFocus) editor.focus();
        }
        return made;
      },
      cancel: () => {
        closeFloating();
        editor.focus();
      },
    });
  };

  /** The editor's revision of each part of their selection, applied at once: one Effect, so one 撤销本次修改 takes it all back. */
  async function recordAndApplySegments(segments: ReadonlyArray<RevisionSegment>, rationale: string | null): Promise<string | null> {
    if (destroyed || refuseWhileBusy() || segments.length === 0) return null;
    const markIds: string[] = [];
    const recorded = await command(async () => {
      await editor.flush();
      const current = editor.currentWindow();
      for (const segment of segments) {
        const result = await api.createEditorialMark({
          ...binding(),
          clientMarkId: crypto.randomUUID(),
          baseRevisionId: current.revisionId,
          expectedJournalSequence: current.journalSequence,
          blockId: segment.blockId,
          baseBlockDigest: segment.blockDigest,
          fromGrapheme: segment.fromGrapheme,
          toGrapheme: segment.toGrapheme,
          selectedText: segment.text,
          kind: 'change-suggestion',
          highlightColor: null,
          body: '',
          proposedText: segment.proposedText,
          rationale: rationale?.trim() || EDITOR_REVISION_RATIONALE,
        });
        markIds.push(result.markId);
        applyCommand(result);
      }
    }, '修订未能记录。');
    if (!recorded || markIds.length !== segments.length) return null;
    const first = markIds[0]!;
    await writeManuscript(first, (clientEffectId) => markIds.length === 1
      ? api.applyChangeSuggestion({ ...binding(), markId: first, clientEffectId, interaction: 'accept-and-apply', editedText: null, reason: null })
      : api.applyChangeSuggestionBatch({ ...binding(), markIds, clientEffectId }), QUICK_REVISE_APPLIED, undefined, false, markIds);
    return editor.currentWindow().marks.find((mark) => mark.markId === first)?.status === 'applied' ? first : null;
  }

  const recordAndApplyEditorRevision: EditorialMarksSurface['recordAndApplyEditorRevision'] = (range, proposedText, rationale) =>
    recordAndApplySegments([{ ...range, proposedText }], rationale ?? null);

  /** 修改此处 (Issue #1411): the composer below the selection, prefilled with its words; 应用修改 records and applies the revision. */
  const composeQuickRevision = async (): Promise<void> => {
    if (refuseWhileBusy()) return;
    const words = await settledWords();
    if (words === null) return;
    const span = words.kind === 'span' ? words.span : null;
    openComposer(words.blockId, {
      id: 'quick-revise',
      title: QUICK_REVISE_TITLE,
      quote: null,
      fields: [
        { name: 'proposedText', label: QUICK_REVISE_FIELD, value: words.text, required: false, hint: span === null ? QUICK_REVISE_FIELD_HINT : QUICK_REVISE_SPAN_HINT },
        { name: 'rationale', label: QUICK_REVISE_RATIONALE, value: '', required: false },
      ],
      submitLabel: QUICK_REVISE_SUBMIT,
      note: QUICK_REVISE_NOTE,
      submit: async (values) => {
        const textOf = (blockId: string): string | undefined => editor.currentWindow().blocks.find((block) => block.blockId === blockId)?.text;
        const segments = span === null
          ? (values.proposedText === words.text ? QUICK_REVISE_UNCHANGED : [{ blockId: words.blockId, blockDigest: words.blockDigest, fromGrapheme: words.fromGrapheme,
              toGrapheme: words.toGrapheme, text: words.text, proposedText: values.proposedText }])
          : spanRevisionSegments(span, textOf, values.proposedText);
        if (typeof segments === 'string') { options.setStatus(segments, 'error'); return; }
        const applied = await recordAndApplySegments(segments, values.rationale.trim().length > 0 ? values.rationale : null);
        if (applied !== null) {
          closeFloating();
          editor.focus();
        }
      },
      cancel: () => {
        closeFloating();
        editor.focus();
      },
    });
    const field = floating?.querySelector<HTMLTextAreaElement>('[data-mark-field="proposedText"]');
    queueMicrotask(() => { field?.focus(); field?.select(); });
  };

  /** The 批注栏 opened on a card (an applied revision's, or a pending one), scrolled to and focused; its floating card where the pane cannot show. */
  async function revealRevision(markId: string): Promise<void> {
    if (destroyed) return;
    if (options.comments?.enabled() !== true && options.revealComments?.() !== true) { await openCard(markId); return; }
    // The pane lays the card out once it is read; the layout brings it forward then (see `layoutComments`), however long that takes.
    revealed = { markId, pending: true };
    revealScroll = undefined;
    closeFloating();
    activateComment(markId);
    refreshComments();
  }

  const update = (
    markId: string,
    action: UpdateEditorialMarkInput['action'],
    extra: Partial<Pick<UpdateEditorialMarkInput, 'body' | 'highlightColor' | 'status' | 'targetKind' | 'proposedText' | 'rationale'>>,
  ): Promise<EditorialMarkCommandProjection> => api.updateEditorialMark({
    ...binding(),
    markId,
    action,
    body: null,
    highlightColor: null,
    status: null,
    targetKind: null,
    proposedText: null,
    rationale: null,
    ...extra,
  });

  async function changeInlineRevision(markId: string, action: 'apply-inline-revision' | 'revert-inline-revision'): Promise<void> {
    if (refuseWhileBusy() || !options.writeInlineRevision) return;
    working = true;
    workingMarks.add(markId); scheduleCommentsLayout();
    try {
      const result = await options.writeInlineRevision(() => update(markId, action, {}));
      if (result) { applyCommand(result); refreshComments(); }
      else if (options.agreed?.refused() === true) await askAgreed([markId]);
    } catch (error) { options.setStatus(options.errorMessage(error, '修订未能更新。'), 'error'); }
    finally { working = false; workingMarks.delete(markId); scheduleCommentsLayout(); }
  }

  /** Apply one change to a mark and show what it became: its card, or nothing when it has none now. */
  const change = (
    markId: string,
    action: UpdateEditorialMarkInput['action'],
    extra: Parameters<typeof update>[2],
    done: string,
    reveal = true,
  ): Promise<boolean> => {
    const scope = { ...editor.currentWindow() };
    return command(async () => {
    const result = await update(markId, action, extra);
    if (action === 'remove' || action === 'convert') markDrafts.discard(scope, { kind: 'reply', markId });
    if (destroyed || editor.currentWindow().bookId !== scope.bookId || editor.currentWindow().manuscriptId !== scope.manuscriptId || editor.currentWindow().branchId !== scope.branchId) return;
    applyCommand(result);
    options.setStatus(done, 'success');
    if (reveal) {
      if (result.card !== null && result.card.kind !== 'personal-highlight') showCard(result.card);
      else closeFloating();
    }
  }, '标记未能更新。', markId);
  };

  const convertForm = (
    source: { markId: string; kind: EditorialMarkKind; blockId: string; pinnedText: string; body: string },
    target: EditorialMarkKind,
    cancel: () => void,
  ): FormConfig => {
    const suggestion = target === 'change-suggestion';
    return {
      id: `convert-${target}`,
      title: CONVERT_LABELS[target],
      quote: source.pinnedText,
      fields: suggestion
        ? [
            { name: 'proposedText', label: '改为', value: source.pinnedText, required: false, hint: '留空表示删去这段文字。' },
            { name: 'rationale', label: '修改理由 · 可选', value: source.kind === 'annotation' || source.kind === 'editor-note' ? source.body : '', required: false },
          ]
        : [{ name: 'body', label: target === 'annotation' ? '批注内容' : '备注内容', value: source.body, required: true }],
      submitLabel: CONVERT_LABELS[target],
      submit: async (values) => {
        await change(source.markId, 'convert', suggestion
          ? { targetKind: target, proposedText: values.proposedText, rationale: values.rationale.trim().length > 0 ? values.rationale : null }
          : { targetKind: target, body: values.body },
        `已${CONVERT_LABELS[target].replace('提出', '转为')}。`);
      },
      cancel,
    };
  };

  const copyMarkedText = (mark: Pick<EditorialMarkAnchorProjection, 'blockId' | 'fromGrapheme' | 'toGrapheme'>): void => {
    close();
    if (!editor.selectRange(mark.blockId, mark.fromGrapheme, mark.toGrapheme)) {
      options.setStatus('请先等待当前写入完成，再复制这段文字。', 'error');
      return;
    }
    void runClipboard('copy');
  };

  const runClipboard = async (clipboardCommand: EditorClipboardCommand): Promise<void> => {
    closeMenu();
    editor.focus();
    try {
      await api.runEditorClipboardCommand({ command: clipboardCommand });
    } catch (error) {
      options.setStatus(options.errorMessage(error, '文字处理未完成。'), 'error');
    }
  };

  const region = (name: string, title: string, ...children: Array<Node | string>): HTMLElement => {
    const section = el('section', 'editorial-mark-region');
    section.dataset['markRegion'] = name;
    section.append(el('h4', undefined, title), ...children);
    return section;
  };

  const actionButton = (action: string, label: string, tone: 'primary' | 'secondary' | 'quiet', run: (event: Event) => void): HTMLButtonElement => {
    const control = el('button', tone, label);
    control.type = 'button';
    control.dataset['markAction'] = action;
    control.addEventListener('click', run);
    return control;
  };

  const disabledAction = (action: string, label: string, reason: string): HTMLElement => {
    const wrap = el('span', 'editorial-mark-unavailable');
    const control = el('button', 'secondary', label);
    control.type = 'button';
    control.disabled = true;
    control.dataset['markAction'] = action;
    const why = el('small', 'muted', reason);
    why.id = `mark-reason-${action}-${crypto.randomUUID()}`;
    control.setAttribute('aria-describedby', why.id);
    wrap.append(control, why);
    return wrap;
  };

  // Which Review Run and finding a mark came from, asked once per mark while this surface stands: only a
  // later Review Run in 审阅 — a place this surface is gone from by then — can change the answer.
  const reviewLookups = new Map<string, Promise<ReviewFindingOfMarkProjection | null>>();
  const reviewFindingOf = (markId: string): Promise<ReviewFindingOfMarkProjection | null> => {
    let lookup = reviewLookups.get(markId);
    if (lookup === undefined) {
      const current = editor.currentWindow();
      lookup = api.inspectReviewFindingOfMark({ manuscriptId: current.manuscriptId, branchId: current.branchId, markId }).catch(() => {
        reviewLookups.delete(markId);
        return null;
      });
      reviewLookups.set(markId, lookup);
    }
    return lookup;
  };

  const TASK_CARD_REASON = '这条标记的来源任务还不能从这里打开。';
  /**
   * 查看任务 on a card (V2-UX-MARK-008). A mark a Review Run produced opens 审阅 on that Run with the
   * finding in view, once the Run is found; every other AI7 mark keeps the reason it waits for the Task
   * surface, and so does a review mark whose Run cannot be found.
   */
  const viewTaskAction = (card: EditorialMarkCardProjection): HTMLElement => {
    const openReview = options.openReviewFinding;
    if (card.source.origin !== 'review-category' || openReview === undefined) return disabledAction('view-task', '查看任务', TASK_CARD_REASON);
    const waiting = disabledAction('view-task', '查看任务', REVIEW_VIEW_TASK_RESOLVING);
    void reviewFindingOf(card.markId).then((found) => {
      if (destroyed || !waiting.isConnected) return;
      if (found === null) {
        const reason = waiting.querySelector('small');
        if (reason !== null) reason.textContent = REVIEW_VIEW_TASK_ABSENT;
        return;
      }
      waiting.replaceWith(actionButton('view-task', '查看任务', 'secondary', () => {
        close();
        openReview(found);
      }));
    });
    return waiting;
  };

  /** The mark menu's 查看任务 knows only that a mark is AI7's, so it asks, and comes alive for a review mark. */
  const viewTaskMenuResolver = (markId: string): Pick<MenuItem, 'resolve'> => {
    const openReview = options.openReviewFinding;
    if (openReview === undefined) return {};
    return {
      resolve: async () => {
        const found = await reviewFindingOf(markId);
        return found === null ? null : () => openReview(found);
      },
    };
  };

  const basisList = (card: EditorialMarkCardProjection): HTMLElement => {
    if (card.basis.length === 0) return el('p', 'muted', '这条标记没有附带依据与核查记录。');
    const list = el('ul', 'editorial-mark-basis');
    for (const basis of card.basis) {
      const item = el('li');
      item.append(el('strong', undefined, technicalWords(basis.label, withoutDocumentIdentities(houseAnnotationWords(basis.label)))));
      if (basis.quote !== null) item.append(el('span', 'editorial-mark-basis-quote', `「${basis.quote}」`));
      list.append(item);
    }
    return list;
  };

  /**
   * A review mark's factual sources (ADR 0095 §5; Issue #1174): once its Run and finding are found, the sources its review card
   * lists — the result's, less the excluded, with their retained 来源译文. Nothing for a mark with no factual result.
   */
  const findingEvidence = (card: EditorialMarkCardProjection): HTMLElement[] => {
    if (card.source.origin !== 'review-category') return [];
    const slot = el('div', 'editorial-mark-evidence');
    void reviewFindingOf(card.markId).then(async (found) => {
      if (found === null) return;
      const sources = (await readFindingSources(api, found.bookId, found.reviewRunId, undefined, found.findingId)).get(found.findingId) ?? [];
      if (sources.length > 0 && !destroyed && slot.isConnected) slot.replaceChildren(findingEvidenceList(sources));
    });
    return [slot];
  };

  /**
   * A Correction Proposal's factual lineage (Issue #901; CORR-012, EASSURE-012): the result version it came from with its three
   * states apart, the level, the sources checked and only candidates, the policy version — and 证据核查未完成 with what is
   * missing, kept on the card through decision, Apply and reversal. Nothing for any other mark.
   */
  const factualLineage = (card: EditorialMarkCardProjection): HTMLElement[] => {
    const lineage = card.factualCorrection;
    if (lineage === undefined) return [];
    const block = el('div', 'editorial-mark-factual');
    block.dataset['markFactualResult'] = lineage.resultId;
    block.dataset['markFactualVersion'] = String(lineage.resultVersion);
    if (lineage.assuranceLabel !== null) {
      const label = el('p', 'editorial-mark-factual-incomplete', lineage.assuranceLabel);
      label.dataset['markAssurance'] = 'incomplete';
      block.append(label);
      if (lineage.missingChecks.length > 0) block.append(el('p', 'muted', `尚缺：${lineage.missingChecks.join('、')}`));
    }
    const facts = el('dl', 'editorial-mark-factual-facts');
    for (const [term, value] of [
      ['事实核查结果', lineage.levelLabel],
      ['引文完整性', lineage.states.referenceIntegrity === 'verified' ? '引文已在原文中定位' : '引文未能定位'],
      ['断言支持', lineage.states.claimSupport],
      ['事实核查', lineage.states.factualVerification],
      ['来源', `已核对 ${lineage.checkedSources} 个 · 候选 ${lineage.candidateSources} 个`],
    ] as ReadonlyArray<readonly [string, string]>) facts.append(el('dt', undefined, term), el('dd', undefined, value));
    const technical = el('details', 'technical-details');
    technical.append(el('summary', undefined, '查看技术详情'), el('p', undefined, `结果 ${lineage.resultId} · 第 ${lineage.resultVersion} 版 · 核查政策 ${lineage.policyPin.document} · ${lineage.policyPin.sha256.slice(0, 12)}`));
    block.append(technicalDisclosure(technical));
    block.append(facts, el('p', 'muted', '核查结果是证据评估，不是事实定论；这条修改建议仍由你决定是否应用。'));
    return [block];
  };

  function composeCard(card: EditorialMarkCardProjection, form?: (cancel: () => void) => FormConfig, inline = false): HTMLElement {
    const cardAction = (action: string, label: string, tone: 'primary' | 'secondary' | 'quiet', run: (input: DecisionInput) => void): HTMLButtonElement =>
      actionButton(action, label, tone, (event) => {
        const input = decisionInput(event);
        if (inline && cardCache.cards.get(card.markId) !== card) { options.setStatus('批注正在更新，请稍候再操作。', 'busy'); return; }
        run(input);
      });
    if (!inline) closeMenu();
    // A decision on a pane card selects the next pending card once it is recorded (Issue #1523).
    const triaged = (input: DecisionInput, decided: Promise<unknown>): void => { if (inline) void decided.then(() => advanceAfter(card, input)); };
    if (promptFor !== null && promptFor.markId !== card.markId) promptFor = null;
    const previous = inline ? commentNodes.get(card.markId)?.node : floating?.dataset['markCard'] === card.markId ? floating : null;
    const active = previous?.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    const focusAction = active?.dataset['markAction'];
    const focusMore = active?.tagName === 'SUMMARY' && active.parentElement?.classList.contains('editorial-mark-more');
    const priorMore = previous?.querySelector<HTMLDetailsElement>('.editorial-mark-more');
    if (priorMore) moreOpen.set(card.markId, priorMore.open);
    let fitted: { before: number; after: number; page: ManuscriptWindowProjection } | undefined;
    const dismiss = cardAction(inline ? 'expand' : 'close', inline ? '展开' : '关闭', 'quiet', () => {
      if (inline) showCard(card);
      else {
        // A tall card can push the marked line completely out of sight. Undo just the
        // scroll used to fit it, while leaving a later scroll or navigation alone.
        const restore = fitted && options.scroll.scrollTop === fitted.after && editor.currentWindow() === fitted.page;
        closeFloating();
        if (fitted && restore) {
          options.scroll.scrollTop = fitted.before;
          guardClosedScroll();
        }
        editor.focus();
      }
    });
    const { panel, more, actions } = renderEditorialMarkCard(card, { technical: technicalLayerVisible, moreOpen, dismiss, pane: inline });
    panel.setAttribute('role', inline ? 'listitem' : 'dialog');
    panel.setAttribute('aria-label', `${MARK_KIND_LABELS[card.kind]}${inline ? '卡片' : '浮卡'}`);

    if (card.anchorState !== 'exact') {
      const drifted = el('p', 'editorial-mark-drifted', markDriftNote(card));
      drifted.dataset['markDrifted'] = 'true';
      more.append(drifted);
    }

    const reopen = (): void => showCard(card);
    const exact = card.anchorState === 'exact';
    const disposition = el('div', 'button-row');
    const convertOrExplain = (target: EditorialMarkKind): HTMLElement => exact
      ? cardAction(`convert-${target}`, CONVERT_LABELS[target], 'secondary', () => {
          if (card.kind === 'editor-note' && target === 'annotation') {
            void change(card.markId, 'convert', { targetKind: 'annotation' }, '已转为批注；它会随稿件导出。');
          } else if (card.kind === 'change-suggestion') {
            void change(card.markId, 'convert', { targetKind: 'annotation' }, '已转为批注。');
          } else {
            showCard(card, (cancel) => convertForm(card, target, cancel));
          }
        })
      : disabledAction(`convert-${target}`, CONVERT_LABELS[target], '原文已变，无法在这段文字上转换。');

    if (card.kind === 'change-suggestion' && card.suggestion !== null) {
      const suggestion = card.suggestion;
      const decision = suggestion.decision;
      // A conflict that is not resolved yet blocks the Apply; 解决冲突… stands beside what it blocks (Issue #57).
      const conflictOpen = card.conflict !== null && (card.conflict.state === 'unresolved' || card.conflict.state === 'deferred');
      const openConflict = options.openConflict;
      const resolveConflict = (): HTMLButtonElement[] => conflictOpen && openConflict !== undefined
        ? [cardAction('resolve-conflict', RESOLVE_CONFLICT_LABEL, 'primary', () => {
            close();
            openConflict(card.markId);
          })]
        : [];
      // ADR 0085 §2: said beside an available 接受并应用 or 应用到稿件, never beside a blocked one.
      const safeMerge = (): HTMLElement[] => {
        if (!exact || !card.changedElsewhere) return [];
        const line = el('p', 'editorial-mark-safe-merge', SAFE_MERGE_LINE);
        line.dataset['markSafeMerge'] = 'true';
        return [line];
      };
      const applied = card.status === 'applied' ? suggestion.application : null;
      const shown = decision?.editedText ?? suggestion.proposedText;
      // An insertion a file's author proposed stands at a point and replaces nothing (Issue #411).
      const inserts = suggestion.changeType === 'insert';
      more.append(
        el('p', 'muted', card.inlineRevision
          ? card.status === 'applied' ? '这处修改已保存并应用；可撤销本次修改。' : '正文正在显示你的修改；可应用修改或忽略/还原。'
          : applied !== null
          ? '这处修改已经写入稿件；正文里是应用后的文字。'
          : exact && decision?.disposition !== 'rejected'
            ? technicalWords(inserts
              ? '正文里在插入处显示要插入的文字（预览 · 未应用）；稿件本身仍是原文。'
              : '正文里显示的是替换后的样子（预览 · 未应用）；稿件本身仍是原文。', '待采纳的修改')
            : technicalWords('稿件本身仍是原文。', '尚未应用')),
        region('basis', '依据与核查', basisList(card), ...factualLineage(card), ...findingEvidence(card)),
      );
      const yours = actions;
      const pendingReceipt = recoveryCards.get(card.markId);
      if (pendingReceipt) {
        const state = el('p', 'editorial-mark-recorded', pendingReceipt.state === 'confirming' ? '正在确认修改是否生效' : pendingReceipt.state === 'unresolved' ? '修改是否生效待确认' : pendingReceipt.state === 'applied' ? '已接受' : '未写入稿件');
        state.dataset['applyReceiptState'] = pendingReceipt.state; yours.append(state, el('p', 'muted', pendingReceipt.reason));
      }
      // One decision system on the card (ADR 0096 §3): the draft dispositions live only in the proposal workspace, which the
      // card opens; an atomic group is decided there as a whole.
      if (applied === null && pendingReceipt?.state !== 'unresolved' && pendingReceipt?.state !== 'confirming') {
        const workspaceRow = el('div', 'button-row'); more.append(workspaceRow);
        void proposalWorkspace().then((workspace) => {
          if (!workspaceRow.isConnected) return;
          const item = workspace.items.find((entry) => entry.markId === card.markId); if (!item) return;
          if ((workspace.offerWorkspace || item.atomicGroupId !== null) && options.openProposalWorkspace) workspaceRow.append(cardAction('proposal-workspace', '在专用工作区审阅', 'secondary', () => options.openProposalWorkspace?.()));
          if (item.atomicGroupId !== null) {
            workspaceRow.append(el('p', 'muted', technicalWords(`原子组：${item.atomicReason ?? '依赖说明缺失'}；部分采纳会造成上述不一致。拆分需要新的提案版本。`,
              `这些修改需要一起处理${item.atomicReason === null ? '' : `：${item.atomicReason}`}`)));
            for (const member of workspace.items.filter((entry) => entry.atomicGroupId === item.atomicGroupId)) workspaceRow.append(el('p', 'muted', `${member.chapter} · 第 ${member.position} 段${technicalWords(` ${member.fromGrapheme}–${member.toGrapheme}`)}`));
          }
        }).catch(() => {});
      }

      if (card.inlineRevision) {
        const act = (action: 'apply-inline-revision' | 'revert-inline-revision') => changeInlineRevision(card.markId, action);
        if (card.status === 'open') disposition.append(cardAction('accept-and-apply', '应用修改', 'primary', (input) => triaged(input, act('apply-inline-revision'))));
        disposition.append(exact ? cardAction('reverse-revision', card.status === 'applied' ? REVERSE_REVISION_LABEL : '忽略/还原', 'secondary',
          () => void act('revert-inline-revision')) : disabledAction('reverse-revision', '这处文字又改过', '请先查看当前稿件。'));
        yours.append(disposition);
      } else if (pendingReceipt?.state === 'confirming' || pendingReceipt?.state === 'unresolved') {
        yours.append(el('p', 'muted', technicalWords('应用结果确认前不能再次应用。', '正在确认上次修改的结果，请稍后再试。')));
        // EREC-005: the editor's re-check reads the authoritative records by the same Effect identity; it dispatches nothing.
        if (pendingReceipt.state === 'unresolved') yours.append(cardAction('receipt-recheck', '重新核对应用结果', 'secondary', () => void api.inspectApplyReceipt({
          manuscriptId: binding().manuscriptId, branchId: binding().branchId, clientEffectId: pendingReceipt.clientEffectId, recovery: 'recheck',
        }).then(async (receipt) => {
          setRecovery(card.markId, receipt.state === 'unresolved' ? receipt : undefined);
          cardCache.invalidate(card.markId);
          options.setStatus(receipt.reason, receipt.state === 'unresolved' ? 'error' : 'success');
          await openCard(card.markId);
        }).catch((error) => options.setStatus(options.errorMessage(error, '无法重新核对应用结果。'), 'error'))));
      } else if (suggestion.atomicGroupId !== null && applied === null) {
        yours.append(el('p', 'muted', '本组只能记录一个整体处理；在修改建议工作区记录决定和准备应用。'));
      } else if (applied !== null) {
        // 已接受 (formerly 已应用) is said only of a verified Effect Receipt (V2-UX-EAPP-011, EREC-002); what it binds is one step away.
        const receipt = el('p', 'editorial-mark-recorded', `已接受 · 已写入稿件 · ${markTimeLabel(applied.committedAt)} · 你`);
        receipt.dataset['markApplication'] = applied.effectId;
        more.append(receipt);
        void api.inspectApplyReceipt({ manuscriptId: binding().manuscriptId, branchId: binding().branchId, clientEffectId: applied.effectId, recovery: 'settled' }).then((value) => { if (receipt.isConnected) receipt.dataset['applyReceiptState'] = value.state; }).catch(() => {});
        more.append(cardAction('receipt-manuscript', '在稿件中查看', 'quiet', () => { closeFloating(); editor.focus(); }), cardAction('receipt-proposal', '返回修改建议', 'quiet', reopen));
        if (decision) {
          yours.dataset['markReasonState'] = decision.reasonState;
          more.append(...reasonNodes(card, decision));
        }
        const credentials = el('details', 'editorial-mark-receipt');
        credentials.dataset['markReceipt'] = applied.receiptId;
        credentials.append(el('summary', undefined, technicalWords('查看完整凭据')));
        const bound = el('dl');
        for (const [term, value] of [
          ['应用（Effect）', applied.effectId],
          [technicalWords('提案决定'), decision?.decisionId ?? ''],
          ['应用批准（Effect Approval）', applied.approvalId],
          ['派发', applied.dispatchId],
          [technicalWords('应用凭据（Effect Receipt）'), `${applied.receiptId} · ${applied.receiptDigest}`],
          ['应用前的稿件', `${applied.before.revisionId} · 修订日志序号 ${applied.before.journalSequence} · ${applied.before.workingDigest}`],
          ['应用后的稿件', `${applied.after.revisionId} · 修订日志序号 ${applied.after.journalSequence} · ${applied.after.workingDigest}`],
          ['写入处数', String(applied.changeCount)],
        ] as ReadonlyArray<readonly [string, string]>) {
          bound.append(el('dt', undefined, term), el('dd', undefined, value));
        }
        credentials.append(bound, el('p', 'muted', technicalWords('凭据只证明这次写入发生了，不证明内容的对错。')));
        more.append(technicalDisclosure(credentials));
        if (form) {
          yours.append(buildForm(form(reopen)));
        } else if (exact) {
          // 撤销本次修改 (Issue #1411): one click writes the original back as a reversal Effect (Issue #1410 item 7: no prepared second step).
          disposition.append(cardAction('reverse-revision', REVERSE_REVISION_LABEL, 'secondary', () => void writeManuscript(card.markId,
            (clientEffectId) => api.reverseAppliedChangeSuggestion({ ...binding(), markId: card.markId, clientEffectId }), REVERSE_REVISION_DONE)));
          yours.append(disposition);
        } else {
          // Issue #1410 item 7: the one undo is 撤销本次修改; when the applied words changed again it says why it cannot act.
          disposition.append(disabledAction('reverse-revision', REVERSE_REVISION_LABEL, '应用后的文字又改过，不能直接撤销这次应用。'));
          yours.append(disposition);
          yours.append(...resolveConflict());
          if (card.conflict?.state === 'resolved' && card.conflict.outcome === 'new-version') {
            const correction = el('p', 'muted', REVERSAL_CORRECTION_LINE);
            correction.dataset['markCorrection'] = card.conflict.newMarkId ?? '';
            yours.append(correction);
          }
        }
      } else if (decision === null) {
        disposition.append(
          exact && originalApplyBlock(card) === null
            ? cardAction('accept-and-apply', '接受并应用', 'primary', (input) => triaged(input, writeManuscript(card.markId, (clientEffectId) => api.applyChangeSuggestion({
                ...binding(), markId: card.markId, clientEffectId, interaction: 'accept-and-apply', editedText: null, reason: null,
              }), '已接受这条修改建议。', null, !inline)))
            : disabledAction('accept-and-apply', '接受并应用', exact ? originalApplyBlock(card)! : '原文已变，无法应用这条修改建议。'),
          ...resolveConflict(),
          cardAction('reject', '拒绝', 'secondary', (input) => triaged(input, decide(card, 'rejected', null, null, !inline))),
          exact && originalApplyBlock(card) === null
            ? cardAction('accept-with-edit', '修改后接受', 'secondary', () => showCard(card, (cancel) => ({
                id: 'accept-with-edit',
                title: '修改后接受',
                quote: inserts ? null : suggestion.currentText,
                fields: [
                  {
                    name: 'proposedText', label: '编辑建议文本', value: suggestion.proposedText, required: false,
                    hint: inserts ? '填写要在此插入的文字。' : '留空表示删去这段文字。',
                  },
                  { name: 'reason', label: '为什么这样改？ · 可选', value: '', required: false },
                ],
                submitLabel: '接受修改后的版本并应用',
                submit: (values) => writeManuscript(card.markId, (clientEffectId) => api.applyChangeSuggestion({
                  ...binding(), markId: card.markId, clientEffectId, interaction: 'accept-edited-and-apply',
                  editedText: values.proposedText, reason: values.reason.trim().length > 0 ? values.reason : null,
                }), '已按你改定的文字应用。', null),
                cancel,
              })))
            : disabledAction('accept-with-edit', '修改后接受', exact ? originalApplyBlock(card)! : '原文已变，无法接受这条修改建议。'),
        );
        yours.append(disposition, ...safeMerge());
        more.append(inserts ? disabledAction('convert-annotation', CONVERT_LABELS.annotation, INSERTION_CONVERT_REASON) : convertOrExplain('annotation'));
        if (form) yours.append(buildForm(form(reopen)));
      } else {
        const recorded = el('p', 'editorial-mark-recorded', decision.disposition === 'rejected'
          ? card.conflict?.outcome === 'keep-current' ? '已拒绝 · 保留当前稿件' : '已拒绝 · 原文保留'
          : decision.disposition === 'deferred' ? '已记录 · 暂不决定' : '已接受 · 尚未写入稿件');
        recorded.dataset['markDecision'] = decision.disposition;
        if (decision.disposition === 'accepted-with-edit' || decision.disposition === 'accepted') {
          disposition.append(exact && originalApplyBlock(card) === null
            ? cardAction('apply-recorded', '应用到稿件', 'primary', () => void writeManuscript(card.markId, (clientEffectId) => api.applyChangeSuggestion({
                ...binding(), markId: card.markId, clientEffectId, interaction: 'apply-recorded-decision', editedText: null, reason: null,
              }), '已按你改定的文字应用。', decision.decisionId, !inline))
            : disabledAction('apply-recorded', '应用到稿件', exact ? originalApplyBlock(card)! : '原文已变，无法应用这条修改建议。'), ...resolveConflict());
        }
        // 保留当前稿件 resolved a conflict with this rejection; that resolution is final (Issue #57).
        if (card.conflict?.outcome !== 'keep-current') {
          more.append(cardAction('withdraw', '撤回', 'quiet', () => void decide(card, 'withdrawn', null, null)));
        }
        more.append(recorded);
        yours.append(disposition, ...(decision.disposition === 'accepted-with-edit' ? safeMerge() : []));
        yours.dataset['markReasonState'] = decision.reasonState;
        more.append(...reasonNodes(card, decision));
        if (form) yours.append(buildForm(form(reopen)));
      }
      if (card.source.kind === 'ai7') more.append(viewTaskAction(card));
    } else {
      if (card.kind === 'annotation' && (card.basis.length > 0 || card.source.kind === 'ai7')) more.append(region('basis', '依据', basisList(card), ...findingEvidence(card)));
      const yours = actions;
      if (card.kind === 'annotation') {
        disposition.append(
          cardAction('reply', '回复', 'secondary', () => { if (inline) { openCommentReply(card.markId); return; } showCard(card, (cancel) => ({
            id: 'reply',
            draft: { scope: { ...editor.currentWindow() }, place: { kind: 'reply', markId: card.markId } },
            title: '回复',
            quote: null,
            fields: [{ name: 'body', label: '回复内容', value: '', required: true }],
            submitLabel: '发送回复',
            submit: async (values) => change(card.markId, 'reply', { body: values.body }, '已回复。'),
            cancel,
          })); }),
          card.status === 'open'
            ? cardAction('resolve', '标记为已处理', 'secondary', (input) => triaged(input, change(card.markId, 'set-status', { status: 'resolved' }, '已标记为已处理。', !inline)))
            : cardAction('reopen', '重新打开', 'secondary', () => void change(card.markId, 'set-status', { status: 'open' }, '已重新打开。', !inline)),
        );
        more.append(convertOrExplain('change-suggestion'));
        if (card.source.kind === 'ai7') more.append(viewTaskAction(card));
      } else {
        more.append(convertOrExplain('annotation'), convertOrExplain('change-suggestion'));
      }
      if (card.source.kind === 'editor') {
        disposition.prepend(cardAction('edit', '编辑', 'secondary', () => showCard(card, (cancel) => ({
          id: 'edit',
          title: card.kind === 'annotation' ? '编辑批注' : '编辑备注',
          quote: null,
          fields: [{ name: 'body', label: card.kind === 'annotation' ? '批注内容' : '备注内容', value: card.body, required: true }],
          submitLabel: '保存',
          submit: async (values) => { await change(card.markId, 'edit-body', { body: values.body }, '已保存。'); },
          cancel,
        }))));
      }
      more.append(cardAction('remove', '删除', 'quiet', () => void change(card.markId, 'remove', {}, card.kind === 'annotation' ? '已删除批注。' : '已删除备注。')));
      yours.append(disposition);
      if (form) yours.append(buildForm(form(reopen)));
      more.append(el('p', 'muted', card.kind === 'annotation'
        ? '批注随稿件导出（导出时可选不含批注）。'
        : '默认不随稿件导出（导出时可选含备注），也不会发送给模型。'));
    }

    const technical = el('details', 'technical-details');
    technical.append(el('summary', undefined, '查看技术详情'));
    const identities = el('dl');
    const identityRows: Array<readonly [string, string]> = [
      ['标记标识', card.markId],
      ['标记时的修订版', `${card.pin.revisionLabel} · ${card.pin.revisionId}`],
      ['标记时的修订日志序号', String(card.pin.journalSequence)],
      ['标记时的段落摘要', card.pin.blockDigest],
      ['段落', `${card.blockId} · 字素 ${card.fromGrapheme}–${card.toGrapheme}`],
    ];
    if (card.suggestion) identityRows.push([technicalWords('提案修改项'), card.suggestion.itemId]);
    if (card.suggestion?.decision) identityRows.push([technicalWords('提案决定'), card.suggestion.decision.decisionId]);
    for (const [term, value] of identityRows) {
      identities.append(el('dt', undefined, term), el('dd', undefined, value));
    }
    technical.append(identities);
    more.append(technicalDisclosure(technical));
    settleEditorialMarkCard({ more, actions });

    if (inline) {
      // A compact 修改建议 offers 接受 and 拒绝 on hover and focus (Issue #1523): one click per decision, through the card's own buttons.
      const controls = (['accept-and-apply', 'reject'] as const).map((action) => panel.querySelector<HTMLButtonElement>(`[data-mark-action="${action}"]`));
      const preview = panel.querySelector<HTMLElement>('.editorial-mark-compact-preview');
      if (card.kind === 'change-suggestion' && preview !== null && controls.every((control) => control !== null && !control.disabled)) {
        const quick = el('div', 'editorial-mark-quick-actions');
        for (const [index, control] of controls.entries()) {
          const button = el('button', index === 0 ? 'primary' : 'secondary', index === 0 ? COMMENTS_TRIAGE_WORDS.quickAccept : COMMENTS_TRIAGE_WORDS.quickReject);
          button.type = 'button';
          button.dataset['markQuick'] = index === 0 ? 'accept' : 'reject';
          button.title = control!.textContent ?? '';
          button.addEventListener('click', (event) => { pressFor(control!, keyedClick(event) ? 'keyboard' : 'pointer'); });
          quick.append(button);
        }
        const line = el('div', 'editorial-mark-compact-line');
        preview.replaceWith(line);
        line.append(preview, quick);
      }
      return panel;
    }
    draftComposers?.fold();
    floating?.remove();
    placeBelowBlock(panel, card.blockId);
    layer.append(panel);
    floating = panel;
    floatingBlockId = card.blockId;
    openCardId = card.markId;
    const previews = card.suggestion !== null && card.status !== 'applied' && card.anchorState === 'exact' && card.suggestion.decision?.disposition !== 'rejected';
    inlinePreviewId = undefined;
    editor.setActiveMark({
      markId: card.markId,
      previewText: previews ? card.suggestion!.decision?.editedText ?? card.suggestion!.proposedText : null,
    });
    if (!form && card.kind === 'annotation' && markDrafts.read(editor.currentWindow(), { kind: 'reply', markId: card.markId })) {
      panel.append(buildForm({ id: 'reply', title: '回复', quote: null, autofocus: false,
        draft: { scope: { ...editor.currentWindow() }, place: { kind: 'reply', markId: card.markId } },
        fields: [{ name: 'body', label: '回复内容', value: '', required: true }], submitLabel: '发送回复',
        submit: values => change(card.markId, 'reply', { body: values.body }, '已回复。'), cancel: () => showCard(card),
      }));
    }
    // Fit the final card, including a retained reply: fitting before appending it leaves the field below the window.
    const before = options.scroll.scrollTop;
    panel.scrollIntoView({ block: 'nearest' });
    const after = options.scroll.scrollTop;
    if (after !== before) fitted = { before, after, page: editor.currentWindow() };
    if (!form) {
      const restore = focusMore ? more.querySelector<HTMLElement>('summary') : focusAction ? panel.querySelector<HTMLElement>(`[data-mark-action="${CSS.escape(focusAction)}"]`) : null;
      (restore ?? dismiss).focus({ preventScroll: true });
    }
    return panel;
  }

  function showCard(card: EditorialMarkCardProjection, form?: (cancel: () => void) => FormConfig): void {
    if (destroyed) return;
    composeCard(card, form);
  }

  /**
   * The reason under `你的处理` (Issue #61, S26a): as it stands, if one was given; the one row asking for it, while it is open;
   * otherwise the editor's own way to give or change it. Nothing here counts, reminds or asks again.
   */
  function reasonNodes(card: EditorialMarkCardProjection, decision: ProposalItemDecisionProjection): HTMLElement[] {
    const asking = promptFor !== null && promptFor.markId === card.markId && promptFor.decisionId === decision.decisionId ? promptFor.mode : null;
    const nodes: HTMLElement[] = [];
    if (decision.reasonState === 'given' && decision.reason !== null) {
      const reason = el('p', 'muted', decisionReasonLine(decision.reason, decision.reasonRevisedAt, markTimeLabel));
      reason.dataset['markReason'] = decision.reasonSource ?? '';
      nodes.push(reason);
      const source = el('p', 'muted', decision.reasonSource === 'suggested' ? '原因来源：你选择的选项' : '原因来源：你自行输入的文字');
      source.dataset['markReasonSource'] = decision.reasonSource ?? '';
      nodes.push(source);
    }
    if (asking !== null) {
      nodes.push(reasonChips(card, decision, asking));
    } else {
      const later = el('div', 'button-row editorial-mark-reason-later');
      const revising = decision.reasonState === 'given';
      later.append(actionButton(revising ? 'reason-revise' : 'reason-add', revising ? DECISION_REASON_REVISE : DECISION_REASON_ADD, 'quiet', () => {
        promptFor = { markId: card.markId, decisionId: decision.decisionId, mode: revising ? 'revise' : 'add' };
        showCard(card);
        floating?.querySelector<HTMLElement>('[data-mark-reasons] button')?.focus();
      }));
      nodes.push(later);
    }
    const ask = learningAsks.get(card.markId);
    if (ask !== undefined && (ask.decisionId !== decision.decisionId || ask.node.dataset['learningAskState'] !== undefined)) learningAsks.delete(card.markId);
    else if (ask !== undefined) nodes.push(ask.node);
    return nodes;
  }

  function reasonChips(card: EditorialMarkCardProjection, decision: ProposalItemDecisionProjection, mode: 'add' | 'revise'): HTMLElement {
    const disposition = decision.disposition;
    const wrap = el('div', 'editorial-mark-reasons');
    wrap.dataset['markReasons'] = disposition;
    wrap.dataset['markReasonMode'] = mode;
    const question = el('p', 'muted', DECISION_REASON_PROMPTS[disposition]);
    question.id = `mark-reason-question-${crypto.randomUUID()}`;
    wrap.setAttribute('role', 'group');
    wrap.setAttribute('aria-labelledby', question.id);
    wrap.append(question);
    const row = el('div', 'button-row');
    const finish = (result: EditorialMarkCommandProjection, status: string): void => {
      promptFor = null;
      applyCommand(result);
      options.setStatus(status, 'success');
      if (result.card) showCard(result.card);
    };
    const record = (reason: string, reasonSource: 'suggested' | 'free-text'): void => void command(async () => {
      if (mode === 'revise') {
        finish(await api.recordProposalDecisionFeedback({
          ...binding(), markId: card.markId, decisionId: decision.decisionId, expectedFeedback: decision.feedbackEntries, action: 'revise', reason, reasonSource,
        }), DECISION_REASON_STATUS.revised);
      } else {
        finish(await api.recordProposalDecisionReason({ ...binding(), markId: card.markId, decisionId: decision.decisionId, reason, reasonSource }), DECISION_REASON_STATUS.recorded);
      }
    }, DECISION_REASON_STATUS.failed);
    for (const chip of DECISION_REASON_CHIPS[disposition]) {
      const control = actionButton('reason-chip', chip, 'quiet', () => record(chip, 'suggested'));
      control.dataset['markReasonChip'] = chip;
      row.append(control);
    }
    row.append(actionButton('reason-own', DECISION_REASON_OWN, 'quiet', () => showCard(card, (cancel) => ({
      id: 'decision-reason',
      title: '你的原因',
      quote: null,
      fields: [{ name: 'reason', label: '原因', value: '', required: true }],
      submitLabel: '记下原因',
      submit: async (values) => record(values.reason, 'free-text'),
      cancel,
    }))));
    row.append(actionButton('reason-cancel', DECISION_REASON_CANCEL, 'quiet', () => {
      promptFor = null;
      showCard(card);
      floating?.querySelector<HTMLElement>(`[data-mark-action="${mode === 'revise' ? 'reason-revise' : 'reason-add'}"]`)?.focus({ preventScroll: true });
    }));
    wrap.append(row);
    return wrap;
  }

  /**
   * A decision just recorded may raise the learning ask (Issue #1109; ADR 0095 §7), which the service offers or withholds by the
   * persisted 经常 / 偶尔 / 关闭. The decision is already complete: a slow or failed ask delays no repaint, Apply or decision.
   */
  function notePrompt(before: string | null, after: EditorialMarkCardProjection | null): void {
    const decision = after?.suggestion?.decision ?? null;
    promptFor = null;
    if (after === null || decision === null || decision.decisionId === before) return;
    void api.recordLearningReasonAsk({ action: 'offer', decisionId: decision.decisionId }).then((ask) => {
      if (ask === null || destroyed) return;
      const node = learningReasonAskCard(ask, api);
      learningAsks.set(after.markId, { decisionId: decision.decisionId, node });
      if (openCardId !== after.markId || floating?.dataset['learningDecisionId'] !== decision.decisionId) return;
      floating?.querySelector<HTMLElement>('[data-mark-region="disposition"]')?.append(node);
    }).catch(() => {});
  }

  async function decide(
    card: EditorialMarkCardProjection,
    disposition: 'rejected' | 'accepted-with-edit' | 'withdrawn',
    editedText: string | null,
    reason: string | null,
    reveal = true,
  ): Promise<void> {
    const before = card.suggestion?.decision?.decisionId ?? null;
    await command(async () => {
      const result = await api.recordChangeSuggestionDecision({
        ...binding(),
        markId: card.markId,
        clientDecisionId: crypto.randomUUID(),
        disposition,
        editedText,
        reason,
      });
      if (destroyed) return;
      applyCommand(result);
      options.setStatus(
        disposition === 'rejected' ? '已拒绝这条修改建议；原文保留。'
          : disposition === 'withdrawn' ? '已撤回你的处理。'
            : '已记录「修改后接受」；稿件尚未改动。',
        'success',
      );
      notePrompt(before, result.card);
      if (reveal && result.card) showCard(result.card);
    }, '你的处理未能记录。', card.markId);
  }

  /**
   * One manuscript write through AI7 Apply, with its Effect identity made once and a lost acknowledgement
   * recovered by that same identity (`applyOnce`, shared with 审阅's results).
   */
  async function writeManuscript(
    markId: string,
    run: (clientEffectId: string) => Promise<ManuscriptApplyCommandProjection>,
    done: string,
    /** The decision an Apply starts from, when it may record a new one to ask about; `undefined` for a reversal. */
    decidedBefore?: string | null,
    reveal = true,
    /** Every mark of the one write, when there are several. */
    markIds: ReadonlyArray<string> = [markId],
  ): Promise<void> {
    if (destroyed || refuseWhileBusy()) return;
    working = true;
    workingMarks.add(markId); scheduleCommentsLayout();
    try {
      options.setStatus('正在应用到稿件…', 'busy');
      const applied = await applyOnce(
        editor.currentWindow(),
        (clientEffectId) => options.writeManuscript(() => run(clientEffectId), done),
        (input) => api.getManuscriptApplyOutcome(input),
        undefined,
        async (clientEffectId, state) => {
          const label = state === 'confirming' ? '正在确认应用结果' : '结果待确认';
          const status = el('p', 'editorial-mark-recorded', label); status.dataset['applyReceiptState'] = state;
          (floating?.querySelector('[data-mark-region="disposition"]') ?? layer).append(status); options.setStatus(label, 'busy');
          const receipt = await api.inspectApplyReceipt({ manuscriptId: editor.currentWindow().manuscriptId, branchId: editor.currentWindow().branchId, clientEffectId, recovery: state });
          setRecovery(markId, receipt); status.remove();
          if (receipt.state === 'applied' || receipt.state === 'not-applied') cardCache.invalidate(markId);
          if (state === 'unresolved') await openCard(markId);
        },
      );
      if (applied.acknowledged) {
        setRecovery(markId);
        if (decidedBefore !== undefined) notePrompt(decidedBefore, applied.result.card);
        applyCommand(applied.result);
        if (reveal && applied.result.card !== null) showCard(applied.result.card);
        if (decidedBefore !== undefined) showToast(done, { action: { label: '撤销', run: () => void writeManuscript(markId,
          (clientEffectId) => api.reverseAppliedChangeSuggestion({ ...binding(), markId, clientEffectId }), '已撤销本次应用。') } });
        return;
      }
      if (applied.outcome === null) throw applied.outcomeFailure;
      setRecovery(markId);
      if (applied.outcome.state === 'committed') options.setStatus(`${done}写入结果已从记录确认。`, 'success');
      // The records say it was not written: nothing is being confirmed any more, and why it was refused stands as it was said.
      else options.setStatus('');
      cardCache.invalidate(markId);
      const settled = applied.outcome.state === 'not-committed' && options.agreed?.refused() === true;
      if (!settled || openCardId === markId) await openCard(markId);
      // The question takes the place of the refusal, so it also takes the focus the card above was given.
      if (settled) { refreshComments(); await askAgreed(markIds); }
    } catch (error) {
      options.setStatus(options.errorMessage(error, '无法确认这次应用的结果；请重新打开这条修改建议查看。'), 'error');
    } finally {
      working = false;
      workingMarks.delete(markId); scheduleCommentsLayout();
    }
  }

  /** 保持原定 turns these suggestions down with no reason given: their cards and the counts follow, and nothing is learnt from it. */
  async function askAgreed(markIds: ReadonlyArray<string>): Promise<void> {
    if (options.agreed === undefined || destroyed) return;
    const { manuscriptId, branchId } = editor.currentWindow();
    const cards = await Promise.all(markIds.map((markId) => api.getEditorialMarkCard({ manuscriptId, branchId, markId })));
    await options.agreed.ask({
      targets: cards.map(({ markId, blockId, fromGrapheme, toGrapheme }) => ({ id: markId, range: { blockId, fromGrapheme, toGrapheme } })),
      keep: async (ids) => {
        for (const markId of ids) {
          const decide = (disposition: 'withdrawn' | 'rejected') => api.recordChangeSuggestionDecision({ ...binding(), markId, clientDecisionId: crypto.randomUUID(), disposition, editedText: null, reason: null });
          // An acceptance recorded earlier is taken back first: one suggestion holds one decision at a time.
          if (cards.find((card) => card.markId === markId)?.suggestion?.decision != null) await decide('withdrawn');
          const result = await decide('rejected');
          setRecovery(markId);
          applyCommand(result);
          if (openCardId === markId) closeFloating();
        }
      },
      back: (outcome) => {
        const apply = outcome === 'kept' ? null : (floating ?? commentNodes.get(markIds[0]!)?.node)?.querySelector<HTMLElement>('[data-mark-action="accept-and-apply"], [data-mark-action="apply-recorded"]');
        // A folded card keeps its buttons out of sight, and nothing there can take the focus.
        if (apply != null && apply.checkVisibility()) apply.focus(); else editor.focus();
      },
    });
  }

  const openCard = async (markId: string, form?: (card: EditorialMarkCardProjection, cancel: () => void) => FormConfig,
    stillRequested: () => boolean = () => true): Promise<void> => {
    if (destroyed) return;
    try {
      const current = editor.currentWindow();
      cardCache.sync(current);
      const card = await cardCache.current(markId, () => api.getEditorialMarkCard({ manuscriptId: current.manuscriptId, branchId: current.branchId, markId }));
      if (destroyed || !stillRequested()) return;
      const now = editor.currentWindow();
      if (now.bookId !== current.bookId || now.manuscriptId !== current.manuscriptId || now.branchId !== current.branchId) return;
      if (!card || now !== current) {
        options.setStatus('批注列表已更新，请重新打开这条批注。', 'error');
        return;
      }
      scheduleCommentsLayout();
      showCard(card, form ? (cancel) => form(card, cancel) : undefined);
    } catch (error) {
      options.setStatus(options.errorMessage(error, '无法打开这条标记。'), 'error');
    }
  };

  const showMenu = (kind: 'selection' | 'mark', title: string, groups: ReadonlyArray<MenuGroup>, at: { x: number; y: number }): void => {
    close();
    const panel = el('div', 'editorial-mark-menu');
    panel.setAttribute('role', 'menu');
    panel.setAttribute('aria-label', title);
    panel.dataset['markMenu'] = kind;
    const controls: HTMLButtonElement[] = [];
    for (const group of groups) {
      const section = el('div', 'editorial-mark-menu-group');
      section.setAttribute('role', 'group');
      section.setAttribute('aria-label', group.label);
      section.append(el('p', 'section-label', group.label));
      let swatchRow: HTMLElement | undefined;
      for (const item of group.items) {
        const control = el('button', 'editorial-mark-menu-item');
        control.type = 'button';
        control.setAttribute('role', 'menuitem');
        control.dataset['markAction'] = item.action;
        if (item.action === 'quick-revise') control.dataset['markQuickRevise'] = 'true';
        const caption = el('span', 'menu-caption');
        if (item.seriesId !== undefined) control.dataset['seriesId'] = item.seriesId;
        if (item.swatch !== undefined) {
          control.dataset['markColor'] = String(item.swatch);
          caption.append(el('span', 'editorial-mark-swatch'));
          control.setAttribute('aria-label', item.label);
          control.title = item.label;
          control.classList.add('editorial-mark-swatch-item');
        }
        caption.append(el('span', undefined, item.label));
        if (item.hint) caption.append(el('small', 'muted', item.hint));
        control.append(caption);
        const clipboardShortcuts: Readonly<Record<string, string>> = { cut: 'Ctrl+X', copy: 'Ctrl+C', paste: 'Ctrl+V', 'paste-plain-text': 'Ctrl+Shift+V' };
        const shortcut = clipboardShortcuts[item.action];
        const key = el('kbd', 'menu-shortcut', shortcut ?? '');
        key.setAttribute('aria-hidden', 'true');
        if (shortcut !== undefined) control.append(key);
        if (item.disabledReason !== undefined || item.run === undefined) {
          control.disabled = true;
          control.setAttribute('aria-disabled', 'true');
          if (item.disabledReason) control.title = item.disabledReason;
          void item.resolve?.().then((resolved) => {
            if (resolved === null || menu !== panel || !control.isConnected) return;
            control.disabled = false;
            control.removeAttribute('aria-disabled');
            control.removeAttribute('title');
            control.addEventListener('click', () => {
              closeMenu();
              resolved();
            });
          });
        } else {
          const run = item.run;
          control.addEventListener('click', () => {
            closeMenu();
            run();
          });
        }
        controls.push(control);
        if (item.swatch !== undefined) {
          if (!swatchRow) { swatchRow = el('div', 'editorial-mark-swatch-row'); swatchRow.append(el('span', undefined, item.action.startsWith('recolor-') ? '换颜色' : '加高亮')); section.append(swatchRow); }
          swatchRow.append(control);
        } else { swatchRow = undefined; section.append(control); }
      }
      if (group.note) section.append(el('small', 'muted', group.note));
      panel.append(section);
    }
    panel.addEventListener('keydown', (event) => {
      const enabled = controls.filter((control) => !control.disabled);
      const index = enabled.indexOf(document.activeElement as HTMLButtonElement);
      let next: HTMLButtonElement | undefined;
      if (event.key === 'ArrowDown') next = enabled[(index + 1) % enabled.length];
      else if (event.key === 'ArrowUp') next = enabled[(index - 1 + enabled.length) % enabled.length];
      else if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && enabled[index]?.dataset['markColor']) {
        const row = enabled[index]!.parentElement;
        const swatches = enabled.filter(control => control.parentElement === row);
        const at = swatches.indexOf(enabled[index]!);
        next = swatches[(at + (event.key === 'ArrowRight' ? 1 : swatches.length - 1)) % swatches.length];
      }
      else if (event.key === 'Home') next = enabled[0];
      else if (event.key === 'End') next = enabled.at(-1);
      else if (event.key === 'Escape' || event.key === 'Tab') {
        event.preventDefault();
        closeMenu();
        editor.focus();
        return;
      } else return;
      event.preventDefault();
      next?.focus();
    });
    panel.style.left = `${at.x}px`;
    panel.style.top = `${at.y}px`;
    menuLayer.append(panel);
    menu = panel;
    const rect = panel.getBoundingClientRect();
    const placed = menuPlacement(at, rect, { width: window.innerWidth, height: window.innerHeight });
    panel.style.left = `${placed.left}px`;
    panel.style.top = `${placed.top}px`;
    controls.find((control) => !control.disabled)?.focus({ preventScroll: true });
  };

  // Keep the existing action hooks; saved procedures remain in the selection task composer (#1539, I-1b). Its entry carries
  // the title of the draft it opens and says which outcome that draft starts on (stage 4/5 rework R4).
  const AI7_TASK_REASON = SELECTION_TASK_DOCUMENT_REASON;
  const VIEW_TASK_REASON = '这条标记的来源任务还不能从这里打开';
  const taskOnSelection = (selectionReason: string | undefined, run: () => void): MenuItem => ({
    action: 'task-on-selection',
    label: SELECTION_TASK_TITLE,
    hint: '默认审阅，也可改为分析、事实核查或写作。',
    ...(options.startTaskOnSelection === undefined ? { disabledReason: AI7_TASK_REASON }
      : selectionReason !== undefined ? { disabledReason: selectionReason } : { run }),
  });
  const aiTaskGroup = (selectionReason: string | undefined): MenuGroup => ({
    label: 'AI7 任务',
    items: [
      { action: 'scoped-ai-edit', label: SCOPED_AI_EDIT_MENU_LABEL, hint: SCOPED_AI_EDIT_MENU_HINT,
        ...(options.scopedAiEdit === undefined ? { disabledReason: AI7_TASK_REASON }
          : selectionReason !== undefined ? { disabledReason: selectionReason } : { run: () => void composeScopedOnSelection() }) },
      taskOnSelection(selectionReason, () => void composeTask()),
      {
        action: 'ask-on-selection', label: '问 AI 助手', hint: '带着选中文字提问或讨论，不直接改稿。',
        ...(options.askAboutSelection === undefined ? { disabledReason: AI7_TASK_REASON }
          : selectionReason !== undefined ? { disabledReason: selectionReason } : { run: () => void composeQuestion() }),
      },
    ],
  });

  /** Locking protects manuscript text; it is separate from the three AI requests. */
  const aiLockItems = (selectionReason: string | undefined): MenuItem[] => {
    const scoped = options.scopedAiEdit;
    if (scoped === undefined) return [];
    const range = editor.selectedRange();
    const words = range.kind === 'range' || range.kind === 'span' ? range : null;
    const reading = words === null ? null : selectionInputOf(words);
    const locked = reading !== null && selectionLocked(editor.currentWindow(), reading);
    return [
      { action: locked ? 'ai-unlock-selection' : 'ai-lock-selection', label: locked ? AI_UNLOCK_SELECTION_LABEL : AI_LOCK_SELECTION_LABEL,
        ...(selectionReason !== undefined || reading === null ? { disabledReason: selectionReason ?? '先选中文字' }
          : { run: () => void setAiLocks(scoped.host, selectionLockTargets(reading), !locked) }) },
    ];
  };
  /** The scoped edit's composer below a paragraph, closed once its request settles. */
  const openScopedComposer = (blockId: string, selection: DialogueSelectionInput | null, quote?: string): void => {
    const scoped = options.scopedAiEdit;
    if (scoped === undefined) return;
    close();
    const holder = el('section', 'editorial-mark-composer scoped-ai-edit-holder');
    holder.dataset['markComposer'] = 'scoped-ai-edit';
    placeBelowBlock(holder, blockId);
    layer.append(holder);
    floating = holder;
    floatingBlockId = blockId;
    openScopedAiEditComposer(scoped.host, {
      selection, ...(quote === undefined ? {} : { quote }), sectionHeadingBlockId: scoped.sectionOf(blockId), mount: holder,
      onSettled: () => { if (floating === holder) closeFloating(); },
    });
    holder.scrollIntoView?.({ block: 'nearest' });
  };
  const composeScopedOnSelection = async (): Promise<void> => {
    if (refuseWhileBusy()) return;
    const reading = await spanNow();
    if (reading === null) return;
    openScopedComposer(reading.span.blockId, reading.span, reading.span.selectedText);
  };

  /**
   * 就这段发起任务… (Issue #423, S77b; TASK-001 to 003, TASK-046): the composer anchored to the selected words' paragraph, which
   * it carries and nothing else, offering the Tasks that read a range now. 准备任务 prepares the chosen one on that paragraph
   * and its plan opens beside the manuscript, where it is started — or not.
   */
  const composeTask = async (preselect?: string, procedures = false): Promise<void> => {
    if (refuseWhileBusy() || options.startTaskOnSelection === undefined) return;
    const start = options.startTaskOnSelection;
    composersPending += 1;
    try {
      // 就这段发起任务… (Issue #423, slice 7a): the selected words go to the Context-bound Task Composer, and nothing else does.
      if (start.compose !== undefined && preselect === undefined && !procedures) {
        const reading = await spanNow();
        if (reading !== null && !destroyed) start.compose(reading);
        return;
      }
      await composeTaskNow(start, preselect);
    } finally {
      composersPending -= 1;
    }
  };
  /** The words selected now as the exact span a mark names, settled first; `null` once the reason was said. */
  const spanNow = async (): Promise<SelectionSpanReading | null> => {
    const range = await settledWords();
    if (range === null || destroyed) return null;
    const current = editor.currentWindow();
    return {
      span: selectionInputOf(range),
      position: current.blocks.find((block) => block.blockId === range.blockId)?.position ?? null,
      revisionLabel: current.revisionLabel,
      journalSequence: current.journalSequence,
    };
  };
  /** `preselect`: the 工序 the menu's own entry chose — one of the house's 可复用工序 — held in the field when it is still offered. */
  const composeTaskNow = async (start: NonNullable<MountOptions['startTaskOnSelection']>, preselect?: string): Promise<void> => {
    const range = await settledRange();
    if (range === null || destroyed) return;
    options.setStatus(SELECTION_TASK_STATUS.reading, 'busy');
    let offered: SelectionTaskChoices;
    try {
      offered = await start.choices();
    } catch (error) {
      options.setStatus(options.errorMessage(error, SELECTION_TASK_STATUS.unreadable), 'error');
      return;
    }
    if (destroyed) return;
    if (offered.refusal !== null || offered.choices.length === 0) {
      options.setStatus(offered.refusal ?? SELECTION_TASK_STATUS.unreadable, 'error');
      return;
    }
    const current = editor.currentWindow();
    const position = current.blocks.find((block) => block.blockId === range.blockId)?.position ?? null;
    if (position === null) {
      options.setStatus(SELECTION_TASK_STATUS.gone, 'error');
      return;
    }
    options.setStatus(SELECTION_TASK_STATUS.choose);
    // A procedure's Series steps are the editor's to tick (REUSE-049, REUSE-050): one box each, shown while that procedure is
    // chosen, each carrying the step's category (Issue #423 review, P3-3).
    const apartBoxes = offered.choices.flatMap((choice) => choice.kind === 'procedure'
      ? choice.chosenApart.map((step) => ({ value: step.categoryId, label: step.label, hint: sheetChosenApartLine(step.label), group: choice.value }))
      : []);
    openComposer(range.blockId, {
      id: 'task-on-selection',
      title: SELECTION_TASK_TITLE,
      quote: range.text,
      fields: [{
        name: 'procedure',
        label: SELECTION_TASK_FIELD,
        // Issue #1410 item 17: the first offered Task is chosen to begin with, so 开始任务 acts at once.
        value: preselect !== undefined && offered.choices.some((choice) => choice.value === preselect) ? preselect : offered.choices[0]?.value ?? '',
        required: true,
        hint: selectionTaskContextLine({
          bookTitle: start.bookTitle,
          revisionLabel: current.revisionLabel,
          journalSequence: current.journalSequence,
          graphemes: range.toGrapheme - range.fromGrapheme,
          position,
        }),
        options: offered.choices.map((choice) => ({ value: choice.value, label: choice.label })),
      }, ...(apartBoxes.length === 0 ? [] : [{
        name: 'chosenApart' as const,
        label: SELECTION_TASK_CHOSEN_APART_LEGEND,
        value: '',
        required: false,
        checkboxes: apartBoxes,
        groupedBy: 'procedure' as const,
      }])],
      submitLabel: SELECTION_TASK_PREPARE,
      note: SELECTION_TASK_NOTE,
      submit: async (values) => {
        const choice = offered.choices.find((candidate) => candidate.value === values.procedure);
        if (choice === undefined) {
          options.setStatus(SELECTION_TASK_STATUS.pickFirst, 'error');
          return;
        }
        // Words typed in the manuscript while the composer was open are written first, so the Task Input checkpoint pins the text
        // on screen (Issue #423 review, P3-5); the paragraph is named by its block identity, which the service resolves (P3-3).
        await editor.flush();
        const chosenApart = values.chosenApart.split('\n').filter((label) => label.length > 0);
        if (await start.prepare(choice, { blockId: range.blockId }, chosenApart) && !destroyed) closeFloating();
      },
      cancel: () => {
        closeFloating();
        editor.focus();
      },
    });
    // After a window load keeps this composer, its context line names the revision and journal position the window now stands at.
    floatingRefresh = () => {
      const hint = floating?.querySelector<HTMLElement>('[data-mark-field="procedure"]')?.closest('label')?.querySelector('small');
      const now = editor.currentWindow();
      const at = now.blocks.find((block) => block.blockId === range.blockId)?.position ?? null;
      if (hint === null || hint === undefined || at === null) return;
      hint.textContent = selectionTaskContextLine({
        bookTitle: start.bookTitle,
        revisionLabel: now.revisionLabel,
        journalSequence: now.journalSequence,
        graphemes: range.toGrapheme - range.fromGrapheme,
        position: at,
      });
    };
  };

  /**
   * 就这段提问… (Issue #52, S17a; TASK-046; the Owner, 2026-10-07): the question about the exact selected words, asked at once.
   * The composer says plainly what is sent — only the selected words and the question — and nothing in the manuscript changes.
   */
  const composeQuestion = async (): Promise<void> => {
    if (refuseWhileBusy() || options.askAboutSelection === undefined) return;
    const ask = options.askAboutSelection;
    const range = await settledWords();
    if (range === null) return;
    openComposer(range.blockId, {
      id: 'ask-about-selection',
      title: DIALOGUE_COMPOSER_TITLE,
      quote: range.text,
      fields: [{ name: 'question', label: DIALOGUE_QUESTION_LABEL, value: '', required: true }],
      submitLabel: DIALOGUE_ASK,
      note: DIALOGUE_SENDS_NOTE,
      submit: async (values) => {
        const refusal = dialogueQuestionRefusal([...values.question.trim()].length, MAX_DIALOGUE_QUESTION_CHARACTERS);
        if (refusal !== null) {
          options.setStatus(refusal, 'error');
          return;
        }
        try {
          await editor.flush();
          options.setStatus(DIALOGUE_STATUS.asking, 'busy');
          const dialogue = await ask({ selection: selectionInputOf(range), question: values.question });
          options.setStatus(DIALOGUE_STATUS.asked, 'success');
          closeFloating();
          options.onAsked?.(dialogue);
        } catch (error) {
          options.setStatus(options.errorMessage(error, DIALOGUE_STATUS.askFailed), 'error');
        }
      },
      cancel: () => {
        closeFloating();
        editor.focus();
      },
    });
  };

  /** Select any current member Series, one bounded page at a time, keeping the exact settled manuscript selection. */
  const chooseKnowledgeSeries = async (): Promise<void> => {
    if (refuseWhileBusy() || options.seriesOf === undefined) return;
    const read = options.seriesOf;
    const range = await settledRange();
    if (range === null || destroyed) return;
    close();
    const chooser = el('section', 'editorial-mark-composer');
    chooser.dataset['markComposer'] = 'choose-knowledge-series';
    chooser.setAttribute('role', 'dialog');
    chooser.setAttribute('aria-label', '选择书系并提议知识');
    chooser.append(el('h4', undefined, '选择书系并提议知识'), el('blockquote', 'editorial-mark-quote', range.text));
    const list = el('div', 'knowledge-series-choices');
    const status = el('p', 'muted');
    status.setAttribute('aria-live', 'polite');
    const row = el('div', 'button-row');
    const next = windowStep(el('button', 'quiet', '向后浏览书系'), 'after', '向后浏览书系');
    const reset = el('button', 'quiet', '回到第一页');
    const retry = el('button', 'quiet', '重试读取书系');
    const cancel = el('button', 'quiet', '取消');
    for (const control of [next, reset, retry, cancel]) control.type = 'button';
    row.append(next, reset, retry, cancel);
    chooser.append(status, list, row);
    layer.append(chooser);
    floating = chooser;
    floatingBlockId = range.blockId;
    placeBelowBlock(chooser, range.blockId);
    let after: SeriesListCursor | null = null;
    let nextAfter: SeriesListCursor | null = null;
    let failedAfter: SeriesListCursor | null = null;
    let failed = false;
    let loading = false;
    const active = (): boolean => !destroyed && floating === chooser && chooser.isConnected;
    const load = async (cursor: SeriesListCursor | null): Promise<void> => {
      if (loading || !active()) return;
      loading = true;
      for (const control of chooser.querySelectorAll<HTMLButtonElement>('button')) if (control !== cancel) control.disabled = true;
      status.textContent = '正在读取书系…';
      try {
        const page = await read(cursor);
        if (!active()) return;
        after = cursor;
        nextAfter = page.membershipsNext;
        failed = false;
        list.replaceChildren(...page.memberships.map((series) => {
          const select = el('button', 'quiet', series.title);
          select.type = 'button';
          select.dataset['seriesId'] = series.seriesId;
          select.addEventListener('click', () => { if (!loading && active()) void composeKnowledge(series, range); });
          return select;
        }));
        status.textContent = `共 ${page.membershipCount} 个书系 · 本页 ${page.memberships.length} 个`;
      } catch (error) {
        if (!active()) return;
        failed = true;
        failedAfter = cursor;
        status.textContent = options.errorMessage(error, '无法读取书系；可以重试。');
      } finally {
        loading = false;
        if (active()) {
          for (const control of chooser.querySelectorAll<HTMLButtonElement>('button')) control.disabled = false;
          next.disabled = nextAfter === null;
          reset.disabled = after === null;
          retry.hidden = !failed;
          (failed ? retry : list.querySelector<HTMLButtonElement>('button') ?? cancel).focus();
        }
      }
    };
    next.addEventListener('click', () => { if (nextAfter !== null) void load(nextAfter); });
    reset.addEventListener('click', () => void load(null));
    retry.addEventListener('click', () => void load(failedAfter));
    cancel.addEventListener('click', () => { closeFloating(); editor.focus(); });
    chooser.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.preventDefault(); closeFloating(); editor.focus(); } });
    chooser.scrollIntoView({ block: 'nearest' });
    await load(null);
  };

  let contextParagraph: string | null = null;
  const showSelectionMenu = (at: { x: number; y: number }, reread = true): void => {
    const range = editor.selectedRange();
    const markable = range.kind === 'range' || range.kind === 'unsettled';
    const why = markable ? undefined : selectionMenuReason(range.kind);
    const selected = range.kind === 'range' ? `已选 ${range.toGrapheme - range.fromGrapheme} 字`
      : range.kind === 'span' ? `已选 ${spanGraphemes(range)} 字 · ${range.span.length} 段` : range.kind === 'none' ? '未选中文字' : '已选中文字';
    const needsSelection = range.kind === 'none' ? '先选中文字' : undefined;
    const shown = inSeries?.current() ?? null;
    const paragraph = range.kind === 'none' && contextParagraph ? editor.currentWindow().blocks.find((block) => block.blockId === contextParagraph) : undefined;
    const taskGroup = aiTaskGroup(paragraph ? undefined : range.kind === 'range' || range.kind === 'span' ? undefined : why ?? selectionMenuReason(range.kind));
    if (paragraph) for (const item of taskGroup.items) {
      if (!item.run) continue;
      const run = item.run;
      item.run = () => { if (editor.selectRange(paragraph.blockId, 0, [...new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(paragraph.text)].length)) run(); };
    }
    const knowledge = inSeries === null || options.proposeSeriesKnowledge === undefined ? null
      : seriesKnowledgeMenuGroup(shown, why, { compose: (series) => void composeKnowledge(series), choose: () => void chooseKnowledgeSeries() });
    const writes = (run: () => void): Pick<MenuItem, 'run' | 'disabledReason'> => ({ run });
    // 修改此处 (Issue #1411) leads: the selected words, across paragraphs too, revised with a card and applied at once.
    const reviseReason = range.kind === 'range' || range.kind === 'span' ? undefined : range.kind === 'none' ? '先选中文字' : why ?? selectionMenuReason(range.kind);
    showMenu('selection', '稿件右键菜单', [
      ...(range.kind === 'none' ? [] : [{
        label: '修订',
        items: [{ action: 'quick-revise', label: QUICK_REVISE_LABEL, hint: QUICK_REVISE_HINT,
          ...(reviseReason !== undefined ? { disabledReason: reviseReason } : { run: () => void composeQuickRevision() }) }],
      }]),
      {
        label: range.kind === 'none' ? '文字处理' : `文字处理 · ${selected}`,
        items: [
          { action: 'cut', label: '剪切', ...(needsSelection ? { disabledReason: needsSelection } : writes(() => void runClipboard('cut'))) },
          { action: 'copy', label: '复制', ...(needsSelection ? { disabledReason: needsSelection } : { run: () => void runClipboard('copy') }) },
          { action: 'paste', label: '粘贴', ...writes(() => void runClipboard('paste')) },
          { action: 'paste-plain-text', label: '粘贴为纯文本', ...writes(() => void runClipboard('paste-plain-text')) },
        ],
      },
      ...(range.kind === 'none' ? [] : [editorialMarkMenuGroup(why, {
        compose: kind => void composeNewMark(kind),
        highlight: color => void (async () => {
          if (refuseWhileBusy()) return;
          const settled = await settledRange();
          if (settled === null) return;
          await createFromSelection('personal-highlight', { highlightColor: color, body: '', proposedText: null, rationale: null }, settled, '已加高亮。');
          editor.focus();
        })(),
      })]),
      // Across paragraphs (Issue #1176) the AI7 actions take the exact span; marks and 书系 knowledge stay in one paragraph.
      taskGroup,
      ...(options.scopedAiEdit === undefined || range.kind === 'none' ? [] : [{ label: '保护文字', items: aiLockItems(range.kind === 'span' ? undefined : why) }]),
      ...(knowledge === null ? [] : [knowledge]),
    ], at);
    if (!reread || inSeries === null) return;
    const drawn = menu;
    void inSeries.refresh().then(() => {
      if (drawn === undefined || menu !== drawn || sameSeriesGroup(shown, inSeries.current())) return;
      // The answer differs from what this menu shows: draw it again from the corner it stands at — it moves only if it no
      // longer fits the window — keeping the item the editor is on, a 书系 entry by its Series (Issue #642 review).
      const active = document.activeElement;
      const on = active instanceof HTMLElement && drawn.contains(active) ? active : null;
      const corner = { x: Number.parseFloat(drawn.style.left), y: Number.parseFloat(drawn.style.top) };
      showSelectionMenu(Number.isFinite(corner.x) && Number.isFinite(corner.y) ? corner : at, false);
      const seriesId = on?.dataset['seriesId'];
      const action = on?.dataset['markAction'];
      const target = seriesId !== undefined
        ? menu?.querySelector<HTMLButtonElement>(`[data-series-id="${CSS.escape(seriesId)}"]:not(:disabled)`)
        : action === undefined ? null : menu?.querySelector<HTMLButtonElement>(`[data-mark-action="${CSS.escape(action)}"]:not(:disabled)`);
      target?.focus({ preventScroll: true });
    });
  };

  const showMarkMenu = (mark: EditorialMarkAnchorProjection, at: { x: number; y: number }): void => {
    const exact = mark.anchorState === 'exact';
    const drifted = '原文已变，无法在这段文字上转换。';
    // A pending insertion stands at a point, with no text for a 批注 to stand on (Issue #411).
    const insertion = mark.insertedText !== null;
    const convert = (target: EditorialMarkKind): MenuItem => ({
      action: `convert-${target}`,
      label: CONVERT_LABELS[target],
      ...(insertion ? { disabledReason: INSERTION_CONVERT_REASON } : exact ? {
        run: () => {
          if (mark.kind === 'personal-highlight') {
            void (async () => {
              const current = editor.currentWindow();
              const card = await api.getEditorialMarkCard({ manuscriptId: current.manuscriptId, branchId: current.branchId, markId: mark.markId });
              openComposer(mark.blockId, convertForm(card, target, () => {
                closeFloating();
                editor.focus();
              }));
            })().catch((error: unknown) => options.setStatus(options.errorMessage(error, '无法打开这条标记。'), 'error'));
          } else if ((mark.kind === 'editor-note' && target === 'annotation') || mark.kind === 'change-suggestion') {
            void change(mark.markId, 'convert', { targetKind: target }, '已转为批注。');
          } else {
            void openCard(mark.markId, (card, cancel) => convertForm(card, target, cancel));
          }
        },
      } : { disabledReason: drifted }),
    });
    const common: MenuGroup = {
      label: '这段文字',
      items: [
        { action: 'copy-marked-text', label: '复制这段', run: () => copyMarkedText(mark) },
        // The marked words are the selection the composer carries (Issue #423, S77b).
        taskOnSelection(undefined, () => {
          close();
          if (!editor.selectRange(mark.blockId, mark.fromGrapheme, mark.toGrapheme)) {
            options.setStatus('请先等待当前写入完成，再就这段发起任务。', 'error');
            return;
          }
          void composeTask();
        }),
      ],
    };
    const title = `${MARK_KIND_LABELS[mark.kind]}${mark.sourceKind === 'ai7' ? ' · AI7' : mark.sourceKind === 'imported-author' ? ' · 导入文件的作者' : ' · 你'}`;
    let items: MenuItem[];
    if (mark.kind === 'personal-highlight') {
      items = [
        ...([1, 2, 3] as const).filter((color) => color !== mark.highlightColor).map((color): MenuItem => ({
          action: `recolor-${color}`,
          label: `换颜色 · ${HIGHLIGHT_COLOR_LABELS[color]}`,
          swatch: color,
          run: () => void change(mark.markId, 'recolor', { highlightColor: color }, '已换颜色。'),
        })),
        { action: 'remove', label: '取消高亮', run: () => void change(mark.markId, 'remove', {}, '已取消高亮。') },
        convert('editor-note'),
        convert('annotation'),
        convert('change-suggestion'),
      ];
    } else if (mark.kind === 'annotation') {
      items = [
        { action: 'open-card', label: '打开批注', run: () => void openCard(mark.markId) },
        mark.status === 'open'
          ? { action: 'resolve', label: '标记为已处理', run: () => void change(mark.markId, 'set-status', { status: 'resolved' }, '已标记为已处理。') }
          : { action: 'reopen', label: '重新打开', run: () => void change(mark.markId, 'set-status', { status: 'open' }, '已重新打开。') },
        convert('change-suggestion'),
        ...(mark.sourceKind === 'ai7' ? [
          { action: 'view-task', label: '查看任务', disabledReason: VIEW_TASK_REASON, ...viewTaskMenuResolver(mark.markId) },
          { action: 'view-basis', label: '看依据', run: () => void openCard(mark.markId) },
        ] : []),
        { action: 'remove', label: '删除', run: () => void change(mark.markId, 'remove', {}, '已删除批注。') },
      ];
    } else if (mark.kind === 'editor-note') {
      items = [
        { action: 'open-card', label: '打开备注', run: () => void openCard(mark.markId) },
        convert('annotation'),
        convert('change-suggestion'),
        { action: 'remove', label: '删除', run: () => void change(mark.markId, 'remove', {}, '已删除备注。') },
      ];
    } else {
      items = mark.inlineRevision ? [
        { action: 'open-card', label: '打开编辑修订', run: () => void openCard(mark.markId) },
        ...(mark.status === 'open' ? [{ action: 'accept-and-apply', label: '应用修改', run: () => void changeInlineRevision(mark.markId, 'apply-inline-revision') }] : []),
        { action: 'reverse-revision', label: mark.status === 'applied' ? REVERSE_REVISION_LABEL : '忽略/还原',
          ...(exact ? { run: () => void changeInlineRevision(mark.markId, 'revert-inline-revision') } : { disabledReason: '这处文字又改过，请先查看当前稿件。' }) },
      ] : [
        { action: 'open-card', label: '打开修改建议', run: () => void openCard(mark.markId) },
        mark.status === 'applied'
          // The menu's undo is the card's one click (Issue #1410 item 7); the service refuses it when the words changed again.
          ? { action: 'reverse-revision', label: REVERSE_REVISION_LABEL, run: () => void writeManuscript(mark.markId,
              (clientEffectId) => api.reverseAppliedChangeSuggestion({ ...binding(), markId: mark.markId, clientEffectId }), REVERSE_REVISION_DONE) }
          : mark.disposition === null && exact && originalApplyBlock(mark) === null
            ? {
                action: 'accept-and-apply', label: '接受并应用', // The card's own decision; asks why once as the card's does (Issue #61 review).
                run: () => void writeManuscript(mark.markId, (clientEffectId) => api.applyChangeSuggestion({
                  ...binding(), markId: mark.markId, clientEffectId, interaction: 'accept-and-apply', editedText: null, reason: null,
                }), '已接受这条修改建议。', null),
              }
            : { action: 'accept-and-apply', label: '接受并应用', disabledReason: !exact ? '原文已变，无法应用' : originalApplyBlock(mark) ?? '这条修改建议已经处理过',
                ...(exact && originalApplyBlock(mark) !== null ? { hint: originalApplyBlock(mark)! } : {}) },
        ...((mark.conflict === 'unresolved' || mark.conflict === 'deferred') && options.openConflict !== undefined
          ? [{ action: 'resolve-conflict', label: RESOLVE_CONFLICT_LABEL, run: () => options.openConflict!(mark.markId) }]
          : []),
        ...(mark.disposition === null && mark.status !== 'applied' ? [convert('annotation')] : []),
        ...(mark.sourceKind === 'ai7' ? [
          { action: 'view-task', label: '查看任务', disabledReason: VIEW_TASK_REASON, ...viewTaskMenuResolver(mark.markId) },
          { action: 'view-basis', label: '看依据', run: () => void openCard(mark.markId) },
        ] : []),
      ];
    }
    showMenu('mark', title, [{ label: title, items }, common], at);
  };

  /** The mark a pointer event landed on: the innermost one that has something to open. */
  const markAt = (target: EventTarget | null, includeHighlights: boolean): EditorialMarkAnchorProjection | undefined => {
    const marks = editor.currentWindow().marks;
    let node = target instanceof Element ? target.closest<HTMLElement>('[data-mark-id]') : null;
    while (node !== null) {
      const mark = marks.find((candidate) => candidate.markId === node!.dataset['markId']);
      if (mark !== undefined && (includeHighlights || mark.kind !== 'personal-highlight')) return mark;
      node = node.parentElement?.closest<HTMLElement>('[data-mark-id]') ?? null;
    }
    return undefined;
  };

  const onTextPointerDown = (event: PointerEvent): void => {
    if (event.button === 0) { pressSequence++; textPointerDown = true; suppressCommentSelection = false; pressedTextMark = markAt(event.target, false); }
  };
  const onMouseDown = (event: MouseEvent): void => {
    if (event.button === 0 && !textPointerDown) { pressSequence++; textPointerDown = true; suppressCommentSelection = false; pressedTextMark = markAt(event.target, false); }
    // Some platforms select the word under a context click before the menu opens; what decides the
    // menu is what was selected before that.
    if (event.button === 2) collapsedBeforeContextClick = editor.selectedRange().kind === 'none';
  };
  const onMarkHover = (event: PointerEvent): void => {
    if (!options.comments?.enabled()) return;
    hoverComment(event.type === 'pointerout' ? undefined : markAt(event.target, false)?.markId);
  };
  const onContextMenu = (event: MouseEvent): void => {
    event.preventDefault();
    contextParagraph = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-block-id]')?.dataset['blockId'] ?? null : null;
    const mark = collapsedBeforeContextClick ? markAt(event.target, true) : undefined;
    collapsedBeforeContextClick = true;
    if (mark) showMarkMenu(mark, { x: event.clientX, y: event.clientY });
    else showSelectionMenu({ x: event.clientX, y: event.clientY });
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') suppressCommentSelection = false;
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    event.preventDefault();
    const selection = window.getSelection();
    contextParagraph = selection?.anchorNode?.parentElement?.closest<HTMLElement>('[data-block-id]')?.dataset['blockId'] ?? null;
    const rects = selection !== null && selection.rangeCount > 0 ? selection.getRangeAt(0).getClientRects() : undefined;
    const rect = rects && rects.length > 0 ? rects[rects.length - 1]! : options.host.getBoundingClientRect();
    const at = { x: rect.right, y: rect.bottom };
    const mark = editor.selectedRange().kind === 'none' ? markAt(selection?.anchorNode?.parentElement ?? null, true) : undefined;
    if (mark) showMarkMenu(mark, at);
    else showSelectionMenu(at);
  };
  function cancelPendingMarkClick(): void {
    markClickGeneration++;
    if (pendingMarkClick) cancelAnimationFrame(pendingMarkClick.frame);
    pendingMarkClick = undefined;
  }
  function settleMarkClick(final: boolean): void {
    const pending = pendingMarkClick;
    if (!pending || destroyed) return;
    const native = window.getSelection();
    const collapsed = native?.isCollapsed === true && native.anchorNode !== null && options.host.contains(native.anchorNode);
    if (!collapsed && !final) return;
    cancelPendingMarkClick();
    if (!collapsed) return;
    const point = editor.followNativeCaret();
    if (!point) return;
    const generation = markClickGeneration;
    suppressCommentSelection = false;
    const hit = pending.hitId === undefined ? undefined : editor.currentWindow().marks.find(mark => mark.markId === pending.hitId);
    if (pending.hitId !== undefined && !hit) return;
    // Updating linked decorations can replace the down-target before click and retarget it to the paragraph.
    const mark = hit ? hit
      : options.comments?.enabled() ? pickEditorialComment(editor.currentWindow().marks, point.blockId, point.grapheme) : undefined;
    if (mark !== undefined && options.judged?.holds(mark.markId) === true) { closeFloating(); activateComment(undefined); options.judged.open(mark.markId); return; }
    if (options.comments?.enabled()) {
      if (!mark) { activateComment(undefined); return; }
      if (mark.anchorState === 'exact') { closeFloating(); activateComment(mark.markId); suppressCommentSelection = hit !== undefined; return; }
    }
    // A drifted one still opens its floating card, where its conflict is resolved.
    if (mark !== undefined && mark.kind === 'change-suggestion' && mark.status === 'applied' && mark.anchorState === 'exact') { void revealRevision(mark.markId); return; }
    if (mark !== undefined && mark.markId !== openCardId) void openCard(mark.markId, undefined, () => markClickGeneration === generation);
  }
  const onClick = (event: MouseEvent): void => {
    if (event.button !== 0) return;
    textPointerDown = false;
    if (layoutAfterPress) { layoutAfterPress = false; scheduleCommentsLayout(); }
    const downMark = pressedTextMark;
    pressedTextMark = undefined;
    // ✎ 已改 (Issue #1411): the badge, or the applied words themselves, bring the revision's card forward in the 批注栏.
    const badge = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-applied-mark-id]') : null;
    if (badge !== null) { event.preventDefault(); void revealRevision(badge.dataset['appliedMarkId']!); return; }
    // 🔒 (Issue #1412): the badge beside a locked block unlocks it.
    const lock = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-ai-lock-block]') : null;
    if (lock !== null && options.scopedAiEdit !== undefined) {
      event.preventDefault();
      void setAiLocks(options.scopedAiEdit.host, [{ kind: 'block', blockId: lock.dataset['aiLockBlock']! }], false);
      return;
    }
    const hit = markAt(event.target, false) ?? downMark;
    cancelPendingMarkClick();
    // A click inside a retained range may collapse it only after click dispatch. A drag keeps its range.
    pendingMarkClick = { hitId: hit?.markId, frame: requestAnimationFrame(() => settleMarkClick(true)) };
  };
  const onDocumentMouseDown = (event: MouseEvent): void => {
    cancelPendingMarkClick();
    if (event.target instanceof Node && (layer.contains(event.target) || menuLayer.contains(event.target))) return;
    closeMenu();
    if (floating !== undefined && !(event.target instanceof Element && event.target.closest('[data-mark-id]'))) closeFloating();
  };
  const onDocumentKeyDown = (event: KeyboardEvent): void => {
    cancelPendingMarkClick();
    // An Escape that ends an input method's composition belongs to the composition (J-14): the composer stays open.
    if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || (menu === undefined && floating === undefined)) return;
    event.preventDefault();
    close();
    editor.focus();
  };

  // The text column moves when the pane reflows and grows when its text does; what floats below a
  // paragraph follows it, and a menu opened at a pointer position that no longer means anything goes.
  const reflow = new ResizeObserver(() => {
    if (floating !== undefined && floatingBlockId !== undefined) placeBelowBlock(floating, floatingBlockId);
    draftComposers?.restore();
  });
  // A menu points at a place on screen: once the reader scrolls the text from under it — a wheel or a touch moving over
  // the pane — it points at nothing and goes (a drag on the pane's scrollbar is a mousedown, which closes it already).
  // The pane moving on its own leaves it standing (Issue #745): the editor revealing its caret as it takes focus, a card
  // brought into view, a window restored after an Apply, the text reflowing. Their `scroll` events arrive a frame after
  // the movement, often after the menu the reader just opened, and the menu acts on the selection, not on the point.
  const onReaderScroll = (): void => closeMenu();
  const onWindowResize = (): void => closeMenu();
  options.scroll.addEventListener('wheel', onReaderScroll, { passive: true });
  options.scroll.addEventListener('touchmove', onReaderScroll, { passive: true });
  window.addEventListener('resize', onWindowResize);
  reflow.observe(options.scroll);
  reflow.observe(options.host);

  document.addEventListener('pointerdown', cancelPendingMarkClick, true);
  document.addEventListener('beforeinput', cancelPendingMarkClick, true);
  window.addEventListener('blur', cancelPendingMarkClick);
  options.host.addEventListener('blur', cancelPendingMarkClick, true);
  options.host.addEventListener('mousedown', onMouseDown);
  options.host.addEventListener('pointerdown', onTextPointerDown, { capture: true });
  options.host.addEventListener('pointerover', onMarkHover);
  options.host.addEventListener('pointerout', onMarkHover);
  options.host.addEventListener('contextmenu', onContextMenu);
  options.host.addEventListener('keydown', onKeyDown);
  options.host.addEventListener('click', onClick);
  document.addEventListener('mousedown', onDocumentMouseDown);
  document.addEventListener('keydown', onDocumentKeyDown);

  draftComposers = createDraftComposers({
    scope: () => editor.currentWindow(), block: blockElement, layer, scroll: options.scroll, place: placeBelowBlock,
    expand: place => void composeNewMark(place.kind, { kind: 'range', ...place.range }),
    closed: () => { guardClosedScroll(); floating = undefined; floatingBlockId = undefined; },
  });
  const stopDrafts = markDrafts.subscribe(() => {
    for (const input of commentsCanvas.querySelectorAll<HTMLTextAreaElement>('[data-comment-reply]')) {
      if (input.closest('form')?.dataset['composing'] !== 'true') {
        const body = markDrafts.read(editor.currentWindow(), { kind: 'reply', markId: input.dataset['commentReply']! });
        if (input.value !== body) input.value = body;
      }
    }
    const floatingReply = floating?.querySelector<HTMLTextAreaElement>('[data-mark-form="reply"] textarea');
    if (floatingReply && openCardId) {
      const body = markDrafts.read(editor.currentWindow(), { kind: 'reply', markId: openCardId });
      if (floatingReply.value !== body) floatingReply.value = body;
    }
    draftComposers?.restore(); scheduleCommentsLayout();
  });
  const draftReflow = typeof MutationObserver === 'undefined' ? undefined : new MutationObserver(() => draftComposers?.restore());
  draftReflow?.observe(options.host, { childList: true, subtree: true });
  draftComposers.restore();
  refreshComments();

  return {
    refreshComments,
    close,
    reanchor: () => {
      refreshComments();
      closeMenu();
      draftComposers?.restore();
      if (floating === undefined) return;
      const blockId = floatingBlockId;
      if (floating.dataset['markComposer'] !== undefined && blockId !== undefined && blockElement(blockId) !== null) {
        placeBelowBlock(floating, blockId);
        floatingRefresh?.();
        return;
      }
      const composer = floating.dataset['markComposer'] !== undefined;
      closeFloating();
      if (composer) draftComposers?.restore();
    },
    holdsFloating: () => menu !== undefined || (floating !== undefined && (!draftComposers?.owns(floating) || floating.contains(document.activeElement))) || composersPending > 0,
    selectionSpan: async () => {
      if (!['range', 'span'].includes(editor.selectedRange().kind)) return SELECTION_TASK_PICK_RANGE;
      return (await spanNow()) ?? SELECTION_TASK_PICK_RANGE;
    },
    composeProcedures: (range) => {
      if (!editor.selectRange(range.blockId, range.fromGrapheme, range.toGrapheme)) {
        options.setStatus('请先等待当前写入完成，再就这段发起任务。', 'error');
        return;
      }
      void composeTask(undefined, true);
    },
    openMark: async (markId) => {
      const mark = editor.currentWindow().marks.find(item => item.markId === markId);
      if (options.judged?.holds(markId) === true) { options.judged.open(markId); return; }
      if (options.comments?.enabled() && mark?.anchorState === 'exact') { commentAnchor(mark)?.scrollIntoView?.({ block: 'center' }); closeFloating(); activateComment(markId); refreshComments(); }
      else await openCard(markId);
    },
    quickRevise: () => {
      const kind = editor.selectedRange().kind;
      if (kind !== 'range' && kind !== 'span') return false;
      void composeQuickRevision();
      return true;
    },
    recordAndApplyEditorRevision,
    revealRevision,
    askAgreed,
    // With words selected the composer opens on 仅修改所选部分 for them (Issue #1523); without, on the caret's section or the text.
    composeScopedAiEdit: () => {
      const selected = editor.selectedRange().kind;
      if (selected === 'range' || selected === 'span') { void composeScopedOnSelection(); return; }
      const blockId = editor.captureContinuity().head.blockId;
      if (blockId !== undefined) openScopedComposer(blockId, null);
    },
    stepPending,
    bookPendingChanged: paintBookPending,
    ownsScroll: () => composersPending > 0 || (floating !== undefined && (!draftComposers?.owns(floating) || floating.contains(document.activeElement))) || (closedAt !== undefined && options.scroll.scrollTop === closedAt.top) ||
      (revealScroll !== undefined && options.scroll.scrollTop === revealScroll.top),
    destroy: () => {
      destroyed = true;
      stopDrafts(); draftReflow?.disconnect(); draftComposers?.destroy();
      cardCache.clear();
      commentNodes.clear();
      commentsResize.disconnect();
      if (commentsFrame !== undefined) cancelAnimationFrame(commentsFrame);
      document.removeEventListener('selectionchange', commentSelection);
      options.scroll.removeEventListener('scroll', scrollCommentsText);
      document.removeEventListener('pointerup', finishCommentPress);
      document.removeEventListener('pointercancel', cancelCommentPress);
      document.removeEventListener('click', releaseCommentPress);
      window.removeEventListener('blur', cancelCommentPress);
      filterButton.remove();
      for (const add of addButtons) add.remove();
      if (heading) statusChips.remove();
      commentsScroll.removeEventListener('scroll', scrollCommentsPane);
      window.removeEventListener('resize', scheduleCommentsLayout);
      commentsScroll.remove();
      options.host.removeEventListener('pointerover', onMarkHover);
      options.host.removeEventListener('pointerdown', onTextPointerDown, { capture: true });
      options.host.removeEventListener('pointerout', onMarkHover);
      filterBar.remove();
      disclosureLine.remove();
      paging.row.remove();
      leaders.remove();
      editor.setLinkedMark(null);
      editor.setVisibleMarkIds(null);
      reflow.disconnect();
      options.scroll.removeEventListener('wheel', onReaderScroll);
      options.scroll.removeEventListener('touchmove', onReaderScroll);
      window.removeEventListener('resize', onWindowResize);
      close();
      cancelPendingMarkClick();
      document.removeEventListener('pointerdown', cancelPendingMarkClick, true);
      document.removeEventListener('beforeinput', cancelPendingMarkClick, true);
      window.removeEventListener('blur', cancelPendingMarkClick);
      options.host.removeEventListener('blur', cancelPendingMarkClick, true);
      options.host.removeEventListener('mousedown', onMouseDown);
      options.host.removeEventListener('contextmenu', onContextMenu);
      options.host.removeEventListener('keydown', onKeyDown);
      options.host.removeEventListener('click', onClick);
      document.removeEventListener('mousedown', onDocumentMouseDown);
      document.removeEventListener('keydown', onDocumentKeyDown);
      layer.remove();
      menuLayer.remove();
    },
  };
}
