import { baseKeymap } from 'prosemirror-commands';
import { BookOwnershipFailure } from './navigation-generation.js';
import { keymap } from 'prosemirror-keymap';
import { Schema, type DOMOutputSpec, type Node as ProseMirrorNode } from 'prosemirror-model';
import { EditorState, Plugin, TextSelection, type Transaction } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { readSelectionSpan, type SpanSourceBlock } from '../shared/selection-span.js';
import { technicalWords } from './technical-layer.js';
import type { SelectionSpanBlockPin } from '../shared/protocol/selection-span.js';
import { MARK_DECORATIONS_META, markDecorationPlugin } from './mark-decorations.js';
import { EDITOR_MOTION_META, editorMotionPlugin } from './editor-motion.js';
import { newParagraphIdentity, structuralInput, structuralKey, type PendingStructure } from './editor-structure.js';
import { observeSourceImages, sourceBlockDom, sourceBlockView, sourceNodeKind } from './editor-source.js';
import { DEFAULT_EDITOR_INPUT_MODE, getAutoApplyEditorRevisions, type EditorInputMode } from './editor-input-mode.js';
import {
  bufferAdmits,
  bufferReachedLimit,
  unacknowledgedCharacters,
  classifyJournalFailure,
  retryDelayMs,
  type AtRiskExtent,
  type ProtectionView,
} from './editor-protection.js';
import { protectionFailureReason, PENDING_BUFFER_REFUSED, PROTECTION_BUFFER_REFUSED, protectionAckMismatchLine, atRiskLocation, readOnlyLine, type ProtectionCause, type ProtectionReadOnlyReason } from './editor-protection-labels.js';
import {
  MAX_BLOCK_CODE_UNITS,
  MAX_BLOCK_GRAPHEMES,
  MAX_EDIT_CODE_UNITS,
  MAX_EDIT_GRAPHEMES,
  MAX_WINDOW_BLOCKS,
  type EditorialMarkAnchorProjection,
  type JournalAcknowledgement,
  type JournalEditInput,
  type ManuscriptBlockProjection,
  type ManuscriptMarksPage,
  type ManuscriptWindowProjection,
  type RendererApi,
} from '../shared/protocol.js';

interface EditorUiState {
  dirty: boolean;
  interrupted: boolean;
  retryRequired: boolean;
  saving: boolean;
  journalSequence: number;
  workingDigest: string;
  composing: boolean;
  operationLocked: boolean;
  /** Editing Protection Mode (Issue #951; DUR-001 to DUR-012): `null` while every change is acknowledged. */
  protection: ProtectionView | null;
}

export interface BoundedEditor {
  setBlockStyle(kind: 'paragraph' | 'heading' | 'title', level: number | null): void;
  currentBlockStyle(): { kind: 'paragraph' | 'heading' | 'title'; level: number | null } | null;
  focus(): void;
  flush(): Promise<void>;
  captureContinuity(): EditorContinuity;
  /**
   * Where the reader is (Issue #1703): the caret while its paragraph shows in the pane. Once the reader has moved the pane by
   * hand and the caret is out of sight, or was left on another window by paging, the caret is not where they read: the
   * paragraph at the pane's middle answers, at its start.
   */
  readingPoint(): EditorPoint;
  /** Adopt the browser caret before decorating a completed click, even before selectionchange reaches the model. */
  followNativeCaret(): EditorPoint | null;
  captureNavigationContinuity(): EditorContinuity;
  /** `keepFocus`: the arrival leaves the keyboard with the control that commanded it — the position rail's track (Issue #1767). */
  loadWindow(windowProjection: ManuscriptWindowProjection, continuity?: EditorContinuity, keepFocus?: boolean): boolean;
  loadNavigationWindow(windowProjection: ManuscriptWindowProjection, continuity: EditorContinuity): boolean;
  selectRange(blockId: string, fromGrapheme: number, toGrapheme: number): boolean;
  highlightJump(blockId: string): void;
  highlightAppliedRange(blockId: string, fromGrapheme: number, toGrapheme: number): void;
  currentWindow(): ManuscriptWindowProjection;
  isComposing(): boolean;
  /**
   * Whether the scroll container is where this editor itself last put it and the `scroll` event for
   * that has not been seen yet. The surface pages at the pane's edges, and a restored position is not
   * the editor reaching an edge: read as one, it pages away from the window just restored (#474). The
   * browser revealing the caret when focus enters the text is the same kind of scroll for paging
   * (#485). Focus alone does not move the text when a card returns focus with preventScroll.
   */
  isOwnScroll(forAction?: 'paging' | 'reflow'): boolean;
  /**
   * The Editorial Marks this window draws (Issue #407). A window brings its own; a mark command
   * answers with the window's marks and they are set here. They are decorations: the document the
   * bounded transaction filter guards never changes for a mark.
   */
  setMarks(marks: ReadonlyArray<EditorialMarkAnchorProjection>, truncated: boolean, page: ManuscriptMarksPage | undefined): void;
  /** The mark whose card is open, and the replacement a Change Suggestion previews in place (预览 · 未应用). */
  setActiveMark(active: { markId: string; previewText: string | null } | null): void;
  /** Highlight a range linked to a supporting card without changing the active card's preview or the selection. */
  setLinkedMark(markId: string | null): void;
  setVisibleMarkIds(markIds: ReadonlySet<string> | null): void;
  /**
   * What the editor has selected, in the window's own vocabulary: one block and a grapheme range of
   * its durable text, or — across paragraphs (Issue #1176) — the exact span over the contiguous blocks
   * it covers, named by its first block's range. `unsettled` while any of those blocks holds text the
   * journal has not acknowledged; `across-note` when a note block lies inside it.
   */
  selectedRange(): EditorSelectedRange;
  setOperationLocked(locked: boolean): void;
  /** Both modes accept input; revision mode records cards and direct edit opts out. */
  inputMode(): EditorInputMode;
  setInputMode(mode: EditorInputMode): void;
  /** Editing Protection Mode as it stands, or `null` (Issue #951). */
  protection(): ProtectionView | null;
  /** 重试写入 (DUR-009): the same exact buffered edits again, at once; never a new or duplicate journal entry. */
  retryWrite(): void;
  /** 复制受影响内容 (DUR-009): the current text of every block holding unacknowledged input, in order. */
  affectedContent(): string;
  interrupt(): void;
  destroy(): void;
}

export type EditorSelectedRange =
  | { kind: 'none' }
  | { kind: 'across-note' }
  | { kind: 'unsettled' }
  | { kind: 'range'; blockId: string; blockDigest: string; fromGrapheme: number; toGrapheme: number; text: string }
  | { kind: 'span'; blockId: string; blockDigest: string; fromGrapheme: number; toGrapheme: number; text: string; span: ReadonlyArray<SelectionSpanBlockPin> };

export interface EditorPoint {
  blockId: string;
  grapheme: number;
}

export interface EditorContinuity {
  anchor: EditorPoint;
  head: EditorPoint;
  direction: 'forward' | 'backward';
  scrollAnchor: { blockId: string; offset: number };
  focused: boolean;
}

/**
 * The paragraph a reader is on (Issue #1703), from the pane's box and the rendered paragraphs' boxes in document order. The
 * caret's paragraph answers while any of it shows — and whenever the pane is not laid out, since nothing can be compared
 * then. Otherwise the first paragraph reaching the pane's middle answers: an arrival puts the paragraph it opens at there,
 * so coming back shows the same page, where the pane's top paragraph would come back half a page lower.
 */
export function readingBlockId(
  pane: { top: number; bottom: number },
  blocks: ReadonlyArray<{ blockId: string; top: number; bottom: number }>,
  caretBlockId: string | undefined,
): string | undefined {
  const caret = blocks.find((block) => block.blockId === caretBlockId);
  if (caret && (pane.bottom <= pane.top || (caret.bottom > pane.top && caret.top < pane.bottom))) return caret.blockId;
  const middle = (pane.top + pane.bottom) / 2;
  return (blocks.find((block) => block.bottom >= middle) ?? blocks.at(-1))?.blockId;
}

interface MountOptions {
  host: HTMLElement;
  scrollContainer: HTMLElement;
  platform: RendererApi['platform'];
  initialWindow: ManuscriptWindowProjection;
  flushJournalEdit(input: JournalEditInput, action: object): ReturnType<RendererApi['flushJournalEdit']>;
  readManuscriptImageChunk?: RendererApi['readManuscriptImageChunk'];
  onStateChange(state: EditorUiState): void;
  /** An autosave line has no tone: it is the live region's text only, neither a toast nor a bar. */
  onAnnouncement(message: string, tone?: 'busy' | 'success' | 'error'): void;
  onCommand(command: 'search' | 'replace' | 'undo' | 'redo' | 'previous-window' | 'next-window'): void;
  /** A different window was loaded: anything anchored to the blocks that were on screen is gone. */
  onWindowLoaded?(): void;
  /** The mode the text opens in; inline revision editing unless the caller says otherwise. */
  initialInputMode?: EditorInputMode;

}

interface BaselineBlock {
  readonly blockId: string;
  readonly position: number;
  readonly kind: ManuscriptBlockProjection['kind'];
  readonly level: number | null;
  text: string;
  digest: string;
}

const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' });
const CARET_NAVIGATION_KEYS = new Set(['arrowleft', 'arrowright', 'arrowup', 'arrowdown', 'home', 'end']);
/** The transaction meta of the editor's own Enter split or Backspace merge, the one structural change it admits. */
const STRUCTURE_META = 'ai7-structure';
/** A change the editor asked for by a command of its own (a paragraph style), which 阅读与修订模式 lets through. */
const EXPLICIT_EDIT_META = 'ai7-explicit-edit';

function graphemes(text: string): string[] {
  return Array.from(segmenter.segment(text), ({ segment }) => segment);
}

function blockDom(tag: string, node: ProseMirrorNode): DOMOutputSpec {
  const links = node.attrs['noteLinks'] as ManuscriptBlockProjection['noteLinks'];
  if (links?.length) return [tag, { 'data-block-id': String(node.attrs['blockId']) }, ['span', {}, 0],
    ...links.map((link): DOMOutputSpec => ['sup', { contenteditable: 'false', 'data-note-reference': link.blockId, role: 'link', tabindex: '0',
      'aria-label': `跳转到${link.part === 'footnote' ? '脚注' : '尾注'} ${link.ordinal}` }, String(link.ordinal)])];
  return [tag, { 'data-block-id': String(node.attrs['blockId']) }, 0];
}

const blockAttrs = {
  blockId: { validate: 'string' },
  position: { validate: 'number' },
  digest: { validate: 'string' },
  level: { default: null, validate: 'number|null' },
  noteLinks: { default: null },
  sourceDisplay: { default: null },
  sourceKind: { default: null },
};

/** What a note block's label says (Issue #1204): 「脚注 n · 引自第 X 段」, or 「注释」 where the window carries no note record. */
export function noteLabel(note: ManuscriptBlockProjection['note']): string {
  if (note === undefined) return '注释';
  const name = `${note.part === 'endnote' ? '尾注' : '脚注'} ${note.ordinal}`;
  return note.referencePosition === null ? name : `${name} · 引自第 ${note.referencePosition} 段`;
}

/**
 * A note block reads like a paragraph under its label; the label is not text of the block, and when the note names the paragraph
 * that refers to it, the label goes there (`data-note-reference`).
 */
function noteDom(node: ProseMirrorNode): DOMOutputSpec {
  const reference = node.attrs['noteReference'] as string | null;
  return ['div', { class: 'manuscript-note', 'data-block-kind': 'note' },
    ['span', { class: 'manuscript-note-label', contenteditable: 'false', ...(reference === null ? {} : { 'data-note-reference': reference, role: 'link', tabindex: '0' }) },
      String(node.attrs['noteLabel'])],
    ['p', { 'data-block-id': String(node.attrs['blockId']) }, 0]];
}

const ai7Schema = new Schema({
  nodes: {
    doc: { content: 'block*' },
    title: {
      group: 'block',
      content: 'text*',
      marks: '',
      attrs: blockAttrs,
      defining: true,
      toDOM: (node) => blockDom('h1', node),
    },
    heading: {
      group: 'block',
      content: 'text*',
      marks: '',
      attrs: blockAttrs,
      defining: true,
      toDOM: (node) => blockDom(`h${Math.min(6, Math.max(2, Number(node.attrs['level']) + 1))}`, node),
    },
    paragraph: {
      group: 'block',
      content: 'text*',
      marks: '',
      attrs: blockAttrs,
      toDOM: (node) => blockDom('p', node),
    },
    note: {
      group: 'block',
      content: 'text*',
      marks: '',
      attrs: { ...blockAttrs, noteLabel: { default: '注释', validate: 'string' }, noteReference: { default: null, validate: 'string|null' } },
      defining: true,
      toDOM: noteDom,
    },
    table: { group: 'block', content: 'text*', marks: '', atom: true, isolating: true, attrs: blockAttrs, toDOM: sourceBlockDom },
    image: { group: 'block', content: 'text*', marks: '', isolating: true, attrs: blockAttrs, toDOM: sourceBlockDom },
    text: { group: 'inline' },
  },
  marks: {},
});

function requireEditor(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

/** The acknowledgement binds the exact edit sent, or it is a moved target (DUR-007): never an unavailable write to retry. */
function requireAcknowledgement(condition: boolean): asserts condition {
  if (!condition) throw Object.assign(new Error(protectionAckMismatchLine()), { code: 'EDITOR_ACK_MISMATCH' });
}

function validateText(text: string): void {
  requireEditor(
    text.length <= MAX_BLOCK_CODE_UNITS && graphemes(text).length <= MAX_BLOCK_GRAPHEMES,
    '稿件段落超出当前安全编辑范围。',
  );
}

function deriveEdit(baseText: string, nextText: string): Pick<JournalEditInput, 'fromGrapheme' | 'toGrapheme' | 'insertText'> {
  const base = graphemes(baseText);
  const next = graphemes(nextText);
  let prefix = 0;
  while (prefix < base.length && prefix < next.length && base[prefix] === next[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < base.length - prefix &&
    suffix < next.length - prefix &&
    base[base.length - 1 - suffix] === next[next.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const changedBase = base.length - suffix - prefix;
  const changedNext = next.slice(prefix, next.length - suffix);
  let insertCodeUnits = 0;
  let insertCount = 0;
  while (
    insertCount < changedNext.length &&
    insertCount < MAX_EDIT_GRAPHEMES &&
    insertCodeUnits + changedNext[insertCount]!.length <= MAX_EDIT_CODE_UNITS
  ) {
    insertCodeUnits += changedNext[insertCount]!.length;
    insertCount += 1;
  }
  const removed = Math.min(changedBase, MAX_EDIT_GRAPHEMES);
  requireEditor(removed > 0 || insertCount > 0, '本次修改无法形成安全的增量写入。');
  return {
    fromGrapheme: prefix,
    toGrapheme: prefix + removed,
    insertText: changedNext.slice(0, insertCount).join(''),
  };
}

function baselineMap(windowProjection: ManuscriptWindowProjection): Map<string, BaselineBlock> {
  requireEditor(
    windowProjection.blocks.length > 0 && windowProjection.blocks.length <= MAX_WINDOW_BLOCKS,
    '稿件窗口超出安全范围。',
  );
  const map = new Map<string, BaselineBlock>();
  let previousPosition = 0;
  for (const block of windowProjection.blocks) {
    requireEditor(
      /^blk_[0-9a-f]{24}$/.test(block.blockId) &&
        !map.has(block.blockId) &&
        block.position > previousPosition &&
        (block.kind === 'title' || block.kind === 'heading' || block.kind === 'paragraph' || block.kind === 'note'),
      '稿件窗口段落绑定无效。',
    );
    validateText(block.text);
    previousPosition = block.position;
    map.set(block.blockId, { ...block });
  }
  return map;
}

function createDocument(blocks: ReadonlyArray<ManuscriptBlockProjection>): ProseMirrorNode {
  return ai7Schema.node(
    'doc',
    null,
    blocks.map((block) =>
      ai7Schema.node(
        sourceNodeKind(block),
        {
          blockId: block.blockId,
          position: block.position,
          digest: block.digest,
          level: block.level,
          sourceDisplay: block.sourceDisplay ?? null,
          sourceKind: block.kind,
          noteLinks: block.noteLinks ?? null,
          ...(block.kind === 'note' ? { noteLabel: noteLabel(block.note), noteReference: block.note?.referenceBlockId ?? null } : {}),
        },
        block.text.length > 0 ? ai7Schema.text(block.text) : undefined,
      ),
    ),
  );
}

function findBlock(document: ProseMirrorNode, blockId: string): ProseMirrorNode | undefined {
  let found: ProseMirrorNode | undefined;
  document.forEach((node) => {
    if (node.attrs['blockId'] === blockId) found = node;
  });
  return found;
}

function findBlockPosition(document: ProseMirrorNode, blockId: string): { node: ProseMirrorNode; position: number } | undefined {
  let found: { node: ProseMirrorNode; position: number } | undefined;
  document.descendants((node, position) => {
    if (node.attrs['blockId'] === blockId) {
      found = { node, position };
      return false;
    }
    return found === undefined;
  });
  return found;
}

/**
 * The selection from `anchor` to `head` across paragraphs (Issue #1176): the exact span over every block between them, read
 * from their acknowledged text — `unsettled` while any holds input the journal has not acknowledged.
 */
function spanBetween(
  document: ProseMirrorNode,
  baselines: ReadonlyMap<string, { readonly text: string; readonly digest: string }>,
  anchor: EditorPoint,
  head: EditorPoint,
  settled: boolean,
): EditorSelectedRange {
  const blocks: SpanSourceBlock[] = [];
  let inside = false;
  let unsettled = !settled;
  document.forEach((node) => {
    const blockId = String(node.attrs['blockId']);
    if (blockId === anchor.blockId) inside = true;
    if (!inside) return;
    const baseline = baselines.get(blockId);
    if (baseline === undefined || node.textContent !== baseline.text) unsettled = true;
    blocks.push({ blockId, digest: baseline?.digest ?? '', kind: node.type.name, text: node.textContent });
    if (blockId === head.blockId) inside = false;
  });
  if (unsettled) return { kind: 'unsettled' };
  const reading = readSelectionSpan(blocks, anchor.grapheme, head.grapheme);
  if (reading.kind === 'none') return { kind: 'none' };
  if (reading.kind === 'note') return { kind: 'across-note' };
  const first = reading.kind === 'range' ? reading.pin : reading.pins[0]!;
  const range = { blockId: first.blockId, blockDigest: first.blockDigest, fromGrapheme: first.fromGrapheme, toGrapheme: first.toGrapheme, text: reading.text };
  return reading.kind === 'range' ? { kind: 'range', ...range } : { kind: 'span', ...range, span: reading.pins };
}

function pointAtPosition(document: ProseMirrorNode, position: number): EditorPoint {
  let fallback: EditorPoint | undefined;
  let found: EditorPoint | undefined;
  document.forEach((node, offset) => {
    const blockId = String(node.attrs['blockId']);
    const segments = graphemes(node.textContent);
    const contentStart = offset + 1;
    const contentEnd = contentStart + node.textContent.length;
    fallback = { blockId, grapheme: segments.length };
    if (found || position < contentStart || position > contentEnd) return;
    const codeUnits = Math.max(0, Math.min(node.textContent.length, position - contentStart));
    let consumed = 0;
    let grapheme = 0;
    while (grapheme < segments.length && consumed + segments[grapheme]!.length <= codeUnits) {
      consumed += segments[grapheme]!.length;
      grapheme += 1;
    }
    found = { blockId, grapheme };
  });
  requireEditor(found ?? fallback, '稿件选择位置无法解析。');
  return found ?? fallback!;
}

function positionAtPoint(document: ProseMirrorNode, point: EditorPoint): number | undefined {
  const found = findBlockPosition(document, point.blockId);
  if (!found) return undefined;
  const parts = graphemes(found.node.textContent);
  if (!Number.isSafeInteger(point.grapheme) || point.grapheme < 0 || point.grapheme > parts.length) return undefined;
  return found.position + 1 + parts.slice(0, point.grapheme).join('').length;
}

function positionAtPointClampedToBlockEnd(document: ProseMirrorNode, point: EditorPoint): number | undefined {
  const found = findBlockPosition(document, point.blockId);
  if (!found || !Number.isSafeInteger(point.grapheme) || point.grapheme < 0) return undefined;
  const parts = graphemes(found.node.textContent);
  return found.position + 1 + parts.slice(0, Math.min(point.grapheme, parts.length)).join('').length;
}

/** The text's own undo and redo keys under Ctrl (Command on macOS). Ctrl+Y redoes as Ctrl+Shift+Z does (Issue #1958). */
export function historyCommand(key: string, shift: boolean): 'undo' | 'redo' | null {
  if (key === 'z') return shift ? 'redo' : 'undo';
  return key === 'y' && !shift ? 'redo' : null;
}

export function mountBoundedEditor(options: MountOptions): BoundedEditor {
  let windowProjection = options.initialWindow;
  let baselines = baselineMap(windowProjection);
  let saving = false;
  let retryRequired = false;
  let retryPrepared: { input: JournalEditInput } | undefined;
  let editAction: object = {};
  let ownershipBlocked = false;
  // Optimistic structures in keystroke order. Each records the text it saw, so later typing cannot overtake its journal write.
  const structures: PendingStructure[] = [];
  let flushPromise: Promise<void> | undefined;
  let autoFlushTimer: number | undefined;
  let compositionWaiters: Array<() => void> = [];
  let destroyed = false;
  let interrupted = false;
  let composing = false;
  let operationLocked = false;
  let deferredNavigationContinuity: EditorContinuity | undefined;
  // The restore scheduled for the next frame and not yet run, and the pane position the last restore
  // left behind while its `scroll` event is still to come.
  let pendingRestore: { frame: number; run: () => void } | undefined;
  let ownScroll: { top: number } | undefined;
  let smoothJump = false;
  const endSmoothJump = (): void => { smoothJump = false; };
  options.scrollContainer.addEventListener('scrollend', endSmoothJump);
  options.scrollContainer.addEventListener('wheel', endSmoothJump, { passive: true });
  options.scrollContainer.addEventListener('pointerdown', endSmoothJump);
  options.scrollContainer.addEventListener('keydown', endSmoothJump);
  // Whether the reader has moved the pane by hand — the wheel, a touch, the scrollbar — since this screen last arrived at a
  // paragraph. Only then can the caret have been read away from (Issue #1703): a reflow or a scroll of the product's own
  // that leaves the caret out of sight is not the reader reading on.
  let readerMoved = false;
  const noteReaderMove = (event: Event): void => { if (event.type !== 'pointerdown' || event.target === options.scrollContainer) readerMoved = true; };
  for (const type of ['wheel', 'touchmove', 'pointerdown']) options.scrollContainer.addEventListener(type, noteReaderMove, { passive: true });
  // An arrival — the screen opening on its window — has no place on this screen to travel from: it stands at its paragraph at
  // once (Issue #1703), centred in the whole pane. It does not centre by the scroll padding the status bar gives the pane while
  // it shows (#1710): the arrival can run on either side of the bar's frame, and the same return would then stand the paragraph
  // half that padding higher or lower (Issue #1845). A jump within the screen still travels there.
  const scrollToTarget = (target: HTMLElement, arriving = false): void => {
    const pane = options.scrollContainer;
    const box = target.getBoundingClientRect();
    const desired = Math.max(0, Math.min(pane.scrollHeight - pane.clientHeight, pane.scrollTop + box.top - pane.getBoundingClientRect().top - pane.clientTop - (pane.clientHeight - box.height) / 2));
    smoothJump = !arriving && Math.abs(pane.scrollTop - desired) > 1 && document.documentElement.dataset['reducedMotion'] !== 'true' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (arriving) pane.scrollTop = desired;
    else target.scrollIntoView({ block: 'center', behavior: smoothJump ? 'smooth' : 'instant' });
  };
  const markOwnScroll = (): void => {
    const mark = { top: options.scrollContainer.scrollTop };
    ownScroll = mark;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (ownScroll === mark) ownScroll = undefined;
    }));
  };
  let activeMark: { markId: string; previewText: string | null } | undefined;
  let linkedMark: string | undefined;
  let visibleMarkIds: ReadonlySet<string> | null = null;
  // Focus has just entered the text and the browser's caret reveal, if it makes one, is still to be heard.
  let focusReveal: object | undefined;
  // Editing Protection Mode (Issue #951; DUR-001 to DUR-012): entered when a journal write is not acknowledged, left only when
  // the service has acknowledged the exact buffered sequence. While it holds, input continues into the bounded safety buffer —
  // the window's own unacknowledged text — until the buffer's soft limit, and then the Protective Read-only State begins.
  let protection: {
    cause: ProtectionCause;
    readOnly: ProtectionReadOnlyReason | null;
    attempts: number;
    retrying: boolean;
    nextRetryAt: number | null;
  } | undefined;
  let retryTimer: number | undefined;
  // The Last Durable Edit Boundary (DUR-003, DUR-011): the journal position the service last acknowledged, and when — an
  // acknowledgement's own instant, or the moment a window the service read was shown, which is durable at least by then.
  let lastDurable: { sequence: number; durableAt: string } = { sequence: windowProjection.journalSequence, durableAt: new Date().toISOString() };
  const windowIsDurable = (shown: ManuscriptWindowProjection): void => {
    if (shown.journalSequence !== lastDurable.sequence) lastDurable = { sequence: shown.journalSequence, durableAt: new Date().toISOString() };
  };

  let inputMode: EditorInputMode = options.initialInputMode ?? DEFAULT_EDITOR_INPUT_MODE;
  const revisionSessions = new Map<string, string>();
  const isEditable = (): boolean =>
    !operationLocked && deferredNavigationContinuity === undefined &&
    ((composing || view?.composing) || (!interrupted && (protection === undefined ? !retryRequired : protection.readOnly === null)));

  /** The At-risk Edit Extent of a document state: work bounded by the window, never by the manuscript (DUR-002, DUR-004). */
  const atRiskOf = (document: ProseMirrorNode): AtRiskExtent => {
    let characters = 0;
    let blocks = 0;
    let firstBlockPosition: number | null = null;
    document.forEach((node) => {
      const baseline = baselines.get(String(node.attrs['blockId']));
      if (!baseline) return;
      const pending = retryPrepared?.input.blockId === baseline.blockId ? retryPrepared.input : undefined;
      if (pending === undefined && node.textContent === baseline.text) return;
      const count = unacknowledgedCharacters(graphemes(baseline.text), graphemes(node.textContent),
        pending === undefined ? undefined : { ...pending, inserted: graphemes(pending.insertText) });
      if (count === 0) return;
      characters += count;
      blocks += 1;
      firstBlockPosition ??= baseline.position;
    });
    return {
      characters,
      blocks,
      firstBlockPosition,
      location: firstBlockPosition === null ? null : atRiskLocation(windowProjection.position.structureLabel, firstBlockPosition, blocks),
    };
  };

  const changedBlocks = (document: ProseMirrorNode): string[] => {
    const changed: string[] = [];
    document.forEach((node) => {
      const blockId = String(node.attrs['blockId']);
      if (node.textContent !== baselines.get(blockId)?.text) changed.push(blockId);
    });
    // A split or merge not yet acknowledged is unacknowledged work even where no text differs: an empty paragraph merged away.
    if (structures.length > 0 && !changed.includes(structures[0]!.blockId)) changed.unshift(structures[0]!.blockId);
    return changed;
  };

  /** While a split or merge is pending, the window keeps the structure it shows: text changes, blocks do not come or go. */
  const pendingStructureAdmits = (transaction: Transaction): boolean => {
    const before = transaction.before;
    const candidate = transaction.doc;
    if (candidate.childCount !== before.childCount) return false;
    let valid = true;
    candidate.forEach((node, _offset, index) => {
      const previous = before.child(index);
      if (node.attrs['blockId'] !== previous.attrs['blockId'] || node.type !== previous.type || node.attrs['level'] !== previous.attrs['level'] ||
        (node.type.name === 'table' && node.textContent !== previous.textContent) ||
        node.textContent.length > MAX_BLOCK_CODE_UNITS || graphemes(node.textContent).length > MAX_BLOCK_GRAPHEMES) valid = false;
    });
    return valid;
  };

  const candidateIsBounded = (transaction: Transaction): boolean => {
    if (!transaction.docChanged) return true;
    if (transaction.getMeta(STRUCTURE_META) === true) return isEditable();
    const candidate = transaction.doc;
    if (structures.length > 0 ? !pendingStructureAdmits(transaction) : candidate.childCount !== baselines.size) return false;
    let valid = true;
    if (structures.length === 0) candidate.forEach((node, _offset, index) => {
      const blockId = String(node.attrs['blockId']);
      const baseline = baselines.get(blockId);
      const expected = windowProjection.blocks[index];
      if (
        !baseline ||
        !expected ||
        blockId !== expected.blockId ||
        node.type.name !== sourceNodeKind(expected) ||
        (expected.sourceDisplay?.table !== null && expected.sourceDisplay?.table !== undefined && node.textContent !== baseline.text) ||
        Number(node.attrs['position']) !== baseline.position ||
        node.attrs['level'] !== baseline.level ||
        String(node.attrs['digest']) !== baseline.digest ||
        node.textContent.length > MAX_BLOCK_CODE_UNITS ||
        graphemes(node.textContent).length > MAX_BLOCK_GRAPHEMES
      ) {
        valid = false;
      } else if (node.textContent !== baseline.text) {
        try {
          deriveEdit(baseline.text, node.textContent);
        } catch {
          valid = false;
        }
      }
    });
    if (!valid) return false;
    if (!isEditable()) return false;
    // Bound pending input before the first failed acknowledgement too: failure cannot make an already oversized buffer safe.
    if (bufferAdmits(atRiskOf(candidate).characters, composing || view.composing)) return true;
    queueMicrotask(() => options.onAnnouncement(protection === undefined ? PENDING_BUFFER_REFUSED : PROTECTION_BUFFER_REFUSED, 'error'));
    return false;
  };

  const transactionFilter = new Plugin({ filterTransaction: candidateIsBounded });

  // The window's marks, drawn where they changed only (Issue #1178): `mark-decorations.ts`.
  const markPlugin = markDecorationPlugin({
    marks: () => windowProjection.marks,
    baselineText: (blockId) => baselines.get(blockId)?.text,
    draftBaseline: (blockId) => inputMode === 'reading-revision' ? baselines.get(blockId)?.text : undefined,
    active: () => activeMark,
    linked: () => linkedMark,
    visibleMarkIds: () => visibleMarkIds,
    locked: () => windowProjection.aiLockedBlockIds,
    generation: () => baselines,
  });
  const makeState = (blocks: ReadonlyArray<ManuscriptBlockProjection> = windowProjection.blocks): EditorState =>
    EditorState.create({
      schema: ai7Schema,
      doc: createDocument(blocks),
      plugins: [transactionFilter, markPlugin, editorMotionPlugin(), keymap(baseKeymap)],
    });

  let view: EditorView;

  const applyEditableState = (): void => {
    // A history write temporarily removes contenteditable. Keep its keyboard target
    // focusable through the lock so the next shortcut reaches the editor.
    if (deferredNavigationContinuity) view.dom.setAttribute('tabindex', '0');
    else if (operationLocked) view.dom.setAttribute('tabindex', '-1');
    view.setProps({ editable: isEditable });
    if (!deferredNavigationContinuity && !operationLocked) view.dom.removeAttribute('tabindex');
    view.dom.setAttribute('aria-readonly', isEditable() ? 'false' : 'true');
    view.dom.dataset['operationLocked'] = operationLocked ? 'true' : 'false';
    view.dom.dataset['inputMode'] = inputMode;
    // Whether an input method's composition is open in the text: a key command waits on it (#579).
    view.dom.dataset['composing'] = composing ? 'true' : 'false';
  };

  const captureRenderedContinuity = (): EditorContinuity => {
    settlePendingRestore();
    const selection = view.state.selection;
    const containerRect = options.scrollContainer.getBoundingClientRect();
    const rendered = Array.from(view.dom.querySelectorAll<HTMLElement>('[data-block-id]'));
    const visible = rendered.find((candidate) => candidate.getBoundingClientRect().bottom >= containerRect.top) ?? rendered[0];
    requireEditor(visible, '稿件滚动锚点无法解析。');
    const anchor = pointAtPosition(view.state.doc, selection.anchor);
    const head = pointAtPosition(view.state.doc, selection.head);
    return {
      anchor,
      head,
      direction: selection.anchor <= selection.head ? 'forward' : 'backward',
      scrollAnchor: {
        blockId: visible.dataset['blockId']!,
        offset: visible.getBoundingClientRect().top - containerRect.top,
      },
      focused: view.hasFocus(),
    };
  };

  const restoreContinuity = (
    state: EditorState,
    continuity: EditorContinuity | undefined,
    focusBlockId: string | null,
    focusGrapheme: number | null,
    deferMissing: boolean,
    clampPresentPoints = false,
    arriving = false,
    keepFocus = false,
  ): void => {
    let nextState = state;
    let selectionRestored = false;
    if (continuity) {
      const anchor = positionAtPoint(state.doc, continuity.anchor);
      const head = positionAtPoint(state.doc, continuity.head);
      const scrollAnchor = findBlockPosition(state.doc, continuity.scrollAnchor.blockId);
      if (anchor !== undefined && head !== undefined && scrollAnchor !== undefined) {
        nextState = state.apply(state.tr.setSelection(TextSelection.create(state.doc, anchor, head)));
        selectionRestored = true;
        deferredNavigationContinuity = undefined;
      } else if (clampPresentPoints && scrollAnchor !== undefined) {
        const clampedAnchor = positionAtPointClampedToBlockEnd(state.doc, continuity.anchor);
        const clampedHead = positionAtPointClampedToBlockEnd(state.doc, continuity.head);
        if (clampedAnchor !== undefined && clampedHead !== undefined) {
          nextState = state.apply(state.tr.setSelection(TextSelection.create(state.doc, clampedAnchor, clampedHead)));
          selectionRestored = true;
          deferredNavigationContinuity = undefined;
        } else if (deferMissing) {
          deferredNavigationContinuity = continuity;
        } else {
          deferredNavigationContinuity = undefined;
        }
      } else if (deferMissing) {
        deferredNavigationContinuity = continuity;
      } else {
        deferredNavigationContinuity = undefined;
      }
    } else {
      deferredNavigationContinuity = undefined;
    }
    if (!selectionRestored && focusBlockId !== null) {
      requireEditor(focusGrapheme !== null, '稿件焦点缺少精确字素位置。');
      const target = positionAtPoint(state.doc, { blockId: focusBlockId, grapheme: focusGrapheme });
      requireEditor(target !== undefined, '稿件焦点无法精确解析。');
      nextState = state.apply(state.tr.setSelection(TextSelection.create(state.doc, target)));
    }
    view.updateState(nextState);
    applyEditableState();
    // An arrival at a named paragraph starts the reading there; paging, or a reload that keeps the place, continues it.
    if (!continuity) readerMoved = false;
    // A restore superseded before its frame never runs: the later one speaks for the window now shown.
    if (pendingRestore) cancelAnimationFrame(pendingRestore.frame);
    const focusAtSchedule = document.activeElement;
    const run = (): void => {
      pendingRestore = undefined;
      if (destroyed) return;
      // Paging keeps the paragraph being read where it stood on screen even while the caret waits off-window
      // (Issue #1413 cluster 2): the next window overlaps this one by half, so the reading continues without a jump.
      const keepsAnchor = continuity !== undefined && (selectionRestored || deferMissing)
        && view.dom.querySelector(`[data-block-id="${continuity.scrollAnchor.blockId}"]`) !== null;
      const scrollId = keepsAnchor ? continuity?.scrollAnchor.blockId : focusBlockId;
      const target = scrollId ? view.dom.querySelector<HTMLElement>(`[data-block-id="${scrollId}"]`) : undefined;
      if (target && continuity && keepsAnchor) {
        const containerTop = options.scrollContainer.getBoundingClientRect().top;
        options.scrollContainer.scrollTop += target.getBoundingClientRect().top - containerTop - continuity.scrollAnchor.offset;
      } else if (target) {
        scrollToTarget(target, arriving);
      }
      // An explicit command can move focus while this arrival waits for its frame (for example, starting a document
      // phase just after saving a version). Restore the arrival, but do not reclaim focus from that later command.
      const focusUnchanged = document.activeElement === focusAtSchedule || view.hasFocus();
      if (!keepFocus && focusUnchanged && (continuity?.focused || (!continuity && focusBlockId !== null))) {
        if (deferredNavigationContinuity) view.dom.focus({ preventScroll: true });
        else view.focus();
      }
      // Where this restore left the pane is the editor's doing, not the reader's. The mark lapses two
      // frames on — past the frame that dispatches its `scroll` event, and past it even when the position
      // did not change and no event comes — so it never swallows the next scroll the reader makes.
      markOwnScroll();
    };
    pendingRestore = { frame: requestAnimationFrame(run), run };
  };

  /**
   * A position is captured from what is on screen, so every capture first runs a restore that is still
   * waiting for its frame. Otherwise an action taken in the same frame as an arrival records the pane
   * as it stood before the arrival was shown, and restoring that afterwards throws the editor to the
   * window's top while the caret stays where the arrival put it (#474).
   */
  const settlePendingRestore = (): void => {
    if (!pendingRestore) return;
    cancelAnimationFrame(pendingRestore.frame);
    pendingRestore.run();
  };

  const waitForComposition = async (): Promise<void> => {
    if (!composing && !view.composing) return;
    await new Promise<void>((resolve) => compositionWaiters.push(resolve));
  };

  const protectionView = (): ProtectionView | null => protection === undefined ? null : {
    cause: protection.cause,
    readOnly: protection.readOnly,
    lastDurable: { ...lastDurable },
    atRisk: atRiskOf(view.state.doc),
    retrying: protection.retrying,
    attempts: protection.attempts,
    nextRetryAt: protection.nextRetryAt,
    // No service operation can reconstruct and receipt the buffered payload while the journal is unavailable (DUR-009).
    salvageExport: 'unavailable',
  };

  const announceState = (): void => {
    // Read-only selection coordinates for the same bounded surface as data-window-loads. Keep
    // manuscript text out of diagnostics; browser checks resolve these pins against rendered blocks.
    const selection = view.state.selection;
    view.dom.dataset['selectionSnapshot'] = JSON.stringify({
      from: selection.from,
      to: selection.to,
      anchor: pointAtPosition(view.state.doc, selection.anchor),
      head: pointAtPosition(view.state.doc, selection.head),
    });
    options.onStateChange({
      dirty: changedBlocks(view.state.doc).length > 0,
      interrupted,
      retryRequired,
      saving,
      journalSequence: windowProjection.journalSequence,
      workingDigest: windowProjection.workingDigest,
      composing,
      operationLocked,
      protection: protectionView(),
    });
  };

  const clearRetryTimer = (): void => {
    if (retryTimer !== undefined) window.clearTimeout(retryTimer);
    retryTimer = undefined;
    if (protection) protection.nextRetryAt = null;
  };

  /** The automatic retry (DUR-006): the same prepared edit, so the service's idempotency makes it one entry however often it runs. */
  const scheduleRetry = (): void => {
    clearRetryTimer();
    if (!protection || protection.cause !== 'journal-unavailable' || destroyed || ownershipBlocked) return;
    const delay = retryDelayMs(protection.attempts);
    protection.nextRetryAt = Date.now() + delay;
    retryTimer = window.setTimeout(() => {
      retryTimer = undefined;
      void runRetry();
    }, delay);
  };

  /**
   * Input pauses at the buffer's soft limit once no composition is open: the Protective Read-only State (DUR-008). The editor's
   * own composition flag decides, since the view's lags a composition's end by the input method's last DOM change.
   */
  const checkBufferLimit = (): void => {
    if (!protection || protection.readOnly !== null) return;
    if (!bufferReachedLimit(atRiskOf(view.state.doc).characters, composing || view.composing)) return;
    protection.readOnly = 'capacity';
    applyEditableState();
  };

  const enterProtection = (cause: ProtectionCause): void => {
    const readOnly: ProtectionReadOnlyReason | null = cause === 'drift' ? 'drift' : cause === 'service-stopped' ? 'service-stopped' : protection?.readOnly ?? null;
    protection = { cause, readOnly, attempts: protection?.attempts ?? 0, retrying: false, nextRetryAt: null };
    if (cause === 'journal-unavailable') scheduleRetry();
    else clearRetryTimer();
    checkBufferLimit();
    applyEditableState();
  };

  /** Normal state returns only when the exact buffered sequence is acknowledged; nothing is recorded for it (DUR-006, DUR-012). */
  const settleProtection = (): void => {
    if (!protection) return;
    if (!retryRequired && changedBlocks(view.state.doc).length === 0) {
      clearRetryTimer();
      protection = undefined;
      applyEditableState();
      return;
    }
    protection.retrying = false;
    if (protection.cause === 'journal-unavailable' && retryTimer === undefined) scheduleRetry();
  };

  const runRetry = async (): Promise<void> => {
    if (!protection || destroyed) return;
    if (protection.cause !== 'journal-unavailable') {
      options.onAnnouncement(readOnlyLine(protection.cause), 'error');
      return;
    }
    clearRetryTimer();
    protection.retrying = true;
    protection.attempts += 1;
    announceState();
    await flush();
    settleProtection();
    announceState();
  };

  const textInput = (baseline: BaselineBlock, text: string): { input: JournalEditInput } => ({
    input: {
      clientEditId: crypto.randomUUID(),
      manuscriptId: windowProjection.manuscriptId,
      branchId: windowProjection.branchId,
      baseRevisionId: windowProjection.revisionId,
      blockId: baseline.blockId,
      windowStartBlockId: windowProjection.blocks[0]!.blockId,
      baseBlockDigest: baseline.digest,
      expectedJournalSequence: windowProjection.journalSequence,
      ...deriveEdit(baseline.text, text),
      ...(inputMode === 'reading-revision' ? { editorRevision: {
        sessionId: revisionSessions.get(baseline.blockId) ?? (() => {
          const span = deriveEdit(baseline.text, text);
          const previous = windowProjection.marks.find((mark) => mark.blockId === baseline.blockId && mark.inlineRevision &&
            mark.anchorState === 'exact' && mark.fromGrapheme <= span.toGrapheme && mark.toGrapheme >= span.fromGrapheme);
          const id = previous?.inlineRevision?.sessionId ?? crypto.randomUUID();
          revisionSessions.set(baseline.blockId, id); return id;
        })(),
        autoApply: getAutoApplyEditorRevisions(),
      } } : {}),
    },
  });

  /** The next write: a pending split or merge first — its paragraphs' texts as the key found them, then its own command. */
  const nextPrepared = (blockId: string): { input: JournalEditInput } => {
    if (structures.length > 0) {
      const pending = structures[0]!;
      const owed: Array<[string, string | undefined]> = [[pending.blockId, pending.preText]];
      if (pending.kind === 'merge') owed.push([pending.mergedBlockId, pending.mergedPreText]);
      if (pending.held !== null) owed.push([pending.held.blockId, pending.held.text]);
      for (const [id, text] of owed) {
        const baseline = baselines.get(id);
        requireEditor(baseline && text !== undefined, '待保存段落不存在。');
        if (baseline.text !== text) return textInput(baseline, text);
      }
      return {
        input: structuralInput(pending, {
          manuscriptId: windowProjection.manuscriptId, branchId: windowProjection.branchId, baseRevisionId: windowProjection.revisionId,
          expectedJournalSequence: windowProjection.journalSequence,
        }, {
          block: baselines.get(pending.blockId)!.digest,
          ...(pending.kind === 'merge' ? { merged: baselines.get(pending.mergedBlockId)!.digest } : {}),
        }, (text) => graphemes(text).length),
      };
    }
    const baseline = baselines.get(blockId);
    const current = findBlock(view.state.doc, blockId);
    requireEditor(baseline && current, '待保存段落不存在。');
    return textInput(baseline, current.textContent);
  };

  /**
   * Enter at the caret in a paragraph splits it; Backspace at a paragraph's start merges it into the paragraph before it
   * (Issue #1175). The document changes at once and the command is written behind it. Whether the key was this editor's.
   */
  const beginStructure = (key: 'Enter' | 'Backspace'): boolean => {
    const state = view.state;
    if (!state.selection.empty || !isEditable()) return false;
    const point = pointAtPosition(state.doc, state.selection.head);
    const found = findBlockPosition(state.doc, point.blockId);
    if (!found) return false;
    let index = 0;
    state.doc.forEach((node, _offset, at) => { if (node.attrs['blockId'] === point.blockId) index = at; });
    const previous = index > 0 ? state.doc.child(index - 1) : undefined;
    const kind = found.node.type.name === 'image' ? String(found.node.attrs['sourceKind']) : found.node.type.name;
    const previousKind = previous?.type.name === 'image' ? String(previous.attrs['sourceKind']) : previous?.type.name;
    if (key === 'Backspace' && (point.grapheme !== 0 || previousKind !== 'paragraph' || kind !== 'paragraph')) return false;
    const headingEnd = key === 'Enter' && ['heading', 'title'].includes(kind) && point.grapheme === graphemes(found.node.textContent).length;
    if (kind !== 'paragraph' && !headingEnd) {
      options.onAnnouncement(kind === 'table' ? '表格为只读内容；导出时从原文件完整恢复。'
        : kind === 'note' ? '注释不能分段；分段与合并只用于正文段落。' : '在标题末尾按 Enter 可新建正文段落。', 'error');
      return true;
    }
    const position = positionAtPoint(state.doc, point);
    requireEditor(position !== undefined, '稿件选择位置无法解析。');
    const blockAt = (at: number): string => String(state.doc.child(at).attrs['blockId']);
    const full = state.doc.childCount >= MAX_WINDOW_BLOCKS;
    if (key === 'Enter') {
      const last = index === state.doc.childCount - 1;
      const newBlockId = newParagraphIdentity();
      // In a full window the split pushes a block past an edge — the last, or the first when the split is in the last paragraph,
      // whose acknowledgement then comes with the window one block on so the new paragraph is in it.
      const heldIndex = full ? (last ? 0 : state.doc.childCount - 1) : -1;
      const held = heldIndex < 0 ? null : { blockId: blockAt(heldIndex), text: state.doc.child(heldIndex).textContent };
      const transaction = state.tr.split(position, 1, [{
        type: ai7Schema.nodes['paragraph']!,
        attrs: { blockId: newBlockId, position: Number(found.node.attrs['position']), digest: '', level: null },
      }]);
      if (held !== null) {
        const leaving = findBlockPosition(transaction.doc, held.blockId)!;
        transaction.delete(leaving.position, leaving.position + leaving.node.nodeSize);
      }
      transaction.setSelection(TextSelection.create(transaction.doc, findBlockPosition(transaction.doc, newBlockId)!.position + 1))
        .setMeta(STRUCTURE_META, true).scrollIntoView();
      view.dispatch(transaction);
      structures.push({
        kind: 'split', blockId: point.blockId, newBlockId, at: point.grapheme, preText: found.node.textContent,
        windowStartBlockId: blockAt(full && last ? 1 : 0), held,
      });
    } else {
      try {
        validateText(previous!.textContent + found.node.textContent);
      } catch {
        options.onAnnouncement('合并后的段落超出单段安全范围，没有合并。', 'error');
        return true;
      }
      const transaction = state.tr.join(found.position);
      transaction.setSelection(TextSelection.create(transaction.doc, found.position - 1)).setMeta(STRUCTURE_META, true).scrollIntoView();
      view.dispatch(transaction);
      structures.push({
        kind: 'merge', blockId: String(previous!.attrs['blockId']), mergedBlockId: point.blockId, preText: previous!.textContent,
        mergedPreText: found.node.textContent, windowStartBlockId: blockAt(0), held: null,
      });
    }
    announceState();
    void flush();
    return true;
  };

  const flush = (): Promise<void> => {
    if (destroyed || interrupted || protection?.cause === 'drift') return Promise.resolve();
    if (autoFlushTimer !== undefined) {
      window.clearTimeout(autoFlushTimer);
      autoFlushTimer = undefined;
    }
    if (flushPromise) return flushPromise;
    flushPromise = (async () => {
      let lastCompletion: JournalAcknowledgement['completionLabel'] | undefined;
      while (!destroyed && !interrupted) {
        if (composing || view.composing) break;
        const changed = changedBlocks(view.state.doc);
        if (changed.length === 0 && retryPrepared === undefined) break;
        const prepared = retryPrepared ?? nextPrepared(changed[0]!);
        const baseline = baselines.get(prepared.input.blockId);
        requireEditor(baseline, '待保存段落不存在。');
        // Keep the exact command from dispatch through acknowledgement, including while the visible text changes again.
        retryPrepared = prepared;
        saving = true;
        announceState();
        options.onAnnouncement(technicalWords('正在自动写入修订日志；可继续编辑当前窗口。', '正在保存…'));
        try {
          const ack = await options.flushJournalEdit(prepared.input, editAction);
          requireAcknowledgement(
            ack.clientEditId === prepared.input.clientEditId &&
              ack.branchId === windowProjection.branchId &&
              ack.baseRevisionId === windowProjection.revisionId &&
              ack.blockId === baseline.blockId &&
              ack.sequence === windowProjection.journalSequence + 1 &&
              ack.resultingBlockDigest === ack.window.blocks.find((block) => block.blockId === baseline.blockId)?.digest &&
              ack.resultingWorkingDigest === ack.window.workingDigest &&
              ack.window.journalSequence === ack.sequence &&
              ack.window.manuscriptId === prepared.input.manuscriptId &&
              ack.window.branchId === prepared.input.branchId &&
              ack.window.revisionId === prepared.input.baseRevisionId &&
              ack.window.blocks[0]?.blockId === prepared.input.windowStartBlockId,
          );
          if (prepared.input.structure !== undefined) structures.shift();
          await waitForComposition();
          const continuity = captureRenderedContinuity();
          const localText = new Map<string, string>();
          view.state.doc.forEach((node) => localText.set(String(node.attrs['blockId']), node.textContent));
          windowProjection = ack.window;
          // A later queued command may still owe text for a block already pushed beyond this acknowledgement's window.
          if (structures.length > 0) for (const block of windowProjection.blocks) baselines.set(block.blockId, { ...block });
          else baselines = baselineMap(windowProjection);
          // A paragraph written to its text ahead of a pending split or merge: the document keeps showing that structure.
          if (structures.length === 0) {
            const visibleBlocks = windowProjection.blocks.map((block) => ({ ...block, text: localText.get(block.blockId) ?? block.text }));
            const anchored = windowProjection.blocks.some((block) => block.blockId === continuity.scrollAnchor.blockId)
              ? continuity : { ...continuity, scrollAnchor: { blockId: continuity.head.blockId, offset: 0 } };
            restoreContinuity(makeState(visibleBlocks), anchored, null, null, false);
          }
          retryPrepared = undefined;
          retryRequired = false;
          ownershipBlocked = false;
          lastDurable = { sequence: ack.sequence, durableAt: ack.durableAt };
          applyEditableState();
          lastCompletion = ack.completionLabel;
          announceState();
        } catch (error) {
          retryPrepared = prepared;
          retryRequired = true;
          ownershipBlocked = error instanceof BookOwnershipFailure;
          // The journal did not acknowledge: Editing Protection Mode (DUR-001). A moved target stops replay (DUR-007).
          enterProtection(interrupted ? 'service-stopped' : classifyJournalFailure(error) === 'drift' ? 'drift' : 'journal-unavailable');
          // Only the specific cause belongs beside the persistent protection banner.
          options.onAnnouncement(protectionFailureReason(error), 'error');
          break;
        }
      }
      saving = false;
      settleProtection();
      announceState();
      if (lastCompletion && !retryRequired && changedBlocks(view.state.doc).length === 0) {
        options.onAnnouncement(technicalWords(lastCompletion, '已保存'));
      }
    })().catch((error: unknown) => {
      saving = false;
      retryRequired = true;
      // Nothing the editor can bind exactly: input pauses, and the content stays for 复制受影响内容 (DUR-007).
      enterProtection(interrupted ? 'service-stopped' : 'drift');
      announceState();
      options.onAnnouncement(protectionFailureReason(error), 'error');
    }).finally(() => {
      flushPromise = undefined;
    });
    return flushPromise;
  };

  const scheduleAutomaticFlush = (): void => {
    if (autoFlushTimer !== undefined) window.clearTimeout(autoFlushTimer);
    // Under protection the automatic retry's own pace writes, never a write per pause in typing (DUR-006).
    if (protection !== undefined) return;
    autoFlushTimer = window.setTimeout(() => {
      autoFlushTimer = undefined;
      void flush();
    }, 700);
  };

  view = new EditorView(options.host, {
    state: makeState(),
    nodeViews: { table: sourceBlockView, image: sourceBlockView },
    editable: isEditable,
    dispatchTransaction(transaction) {
      const previousBlock = pointAtPosition(view.state.doc, view.state.selection.head).blockId;
      const nextState = view.state.apply(transaction);
      if (nextState === view.state) return;
      view.updateState(nextState);
      if (transaction.docChanged) checkBufferLimit();
      announceState();
      if (transaction.docChanged) { editAction = {}; ownershipBlocked = false; scheduleAutomaticFlush(); }
      else if (inputMode === 'reading-revision' && transaction.selectionSet && !composing && !view.composing &&
        previousBlock !== pointAtPosition(transaction.doc, transaction.selection.head).blockId) void flush();
    },
    handleDOMEvents: {
      keydown(currentView, event) {
        // Reference links own Enter/Space at the surface; they must not split the last text selection first.
        if ((event.target as Element | null)?.closest('[data-note-reference]')) return true;
        const modifier =
          options.platform === 'darwin'
            ? event.metaKey && !event.ctrlKey
            : event.ctrlKey && !event.metaKey;
        const key = event.key.toLocaleLowerCase('en-US');
        if ((currentView.composing || event.isComposing) && (modifier || key === 'pageup' || key === 'pagedown')) {
          event.preventDefault();
          options.onAnnouncement('输入法组合尚未结束，命令已暂缓。', 'busy');
          announceState();
          return true;
        }
        const structural = structuralKey(event, composing || currentView.composing);
        if (structural !== null && beginStructure(structural)) {
          event.preventDefault();
          return true;
        }
        if (modifier && !event.altKey && key === 's' && !event.shiftKey) {
          event.preventDefault();
          void flush();
          return true;
        }
        const history = modifier && !event.altKey ? historyCommand(key, event.shiftKey) : null;
        if (history !== null) {
          event.preventDefault();
          options.onCommand(history);
          return true;
        }
        // 查找 is a remappable command (Issue #936, KEY-002): the window's dispatcher answers its chord, behind the same guard above.
        if (modifier && !event.altKey && key === 'h') {
          event.preventDefault();
          options.onCommand('replace');
          return true;
        }
        if (!modifier && !event.altKey && !event.shiftKey && (key === 'pageup' || key === 'pagedown')) {
          event.preventDefault();
          options.onCommand(key === 'pageup' ? 'previous-window' : 'next-window');
          return true;
        }
        if (deferredNavigationContinuity && !event.altKey && CARET_NAVIGATION_KEYS.has(key)) {
          deferredNavigationContinuity = undefined;
          applyEditableState();
          announceState();
          return false;
        }
        return false;
      },
      blur() { if (inputMode === 'reading-revision' && !composing && !view.composing) void flush(); return false; },
      mousedown(currentView, event) {
        if (!deferredNavigationContinuity) return false;
        const hit = currentView.posAtCoords({ left: event.clientX, top: event.clientY });
        if (!hit) {
          event.preventDefault();
          return true;
        }
        deferredNavigationContinuity = undefined;
        applyEditableState();
        currentView.dispatch(
          currentView.state.tr.setSelection(TextSelection.near(currentView.state.doc.resolve(hit.pos))).scrollIntoView(),
        );
        currentView.focus();
        announceState();
        event.preventDefault();
        return true;
      },
      focus() {
        // Focus that enters the text from outside — Tab, Shift+Tab, an assistive tool — makes the browser
        // reveal the caret, and with the caret in the window's first or last paragraph that rests the
        // pane at an edge. It is the browser's answer to the focus, not the reader's scroll: read as one,
        // a Tab into the text paged the window away (#485). Where the reveal lands is not known yet, so
        // the mark holds whatever the position; it lapses two frames on, as a restore's does. The
        // editor's own `focus()` prevents the scroll and a click puts the caret where it is seen, so
        // for them the mark hears nothing.
        const mark = {};
        focusReveal = mark;
        requestAnimationFrame(() => requestAnimationFrame(() => {
          if (focusReveal === mark) focusReveal = undefined;
        }));
        return false;
      },
      compositionstart() {
        composing = true;
        view.dom.dataset['composing'] = 'true';
        queueMicrotask(announceState);
        return false;
      },
      compositionend() {
        composing = false;
        view.dom.dataset['composing'] = 'false';
        // A composition that ended past the soft limit was never cut short; input pauses now (DUR-008), and again once the
        // input method's last change has reached the document.
        const settleComposition = (): void => {
          if (destroyed) return;
          if (composing || view.composing) {
            window.setTimeout(settleComposition, 20);
            return;
          }
          checkBufferLimit();
          applyEditableState();
          announceState();
          // An acknowledgement may arrive after compositionend but before ProseMirror clears its flag.
          // Release those waiters here too; no later compositionend is required to adopt a durable write.
          const waiting = compositionWaiters;
          compositionWaiters = [];
          for (const resolve of waiting) resolve();
        };
        queueMicrotask(settleComposition);
        scheduleAutomaticFlush();
        return false;
      },
    },
  });
  view.dom.setAttribute('role', 'textbox');
  view.dom.setAttribute('aria-label', '稿件编辑区');
  view.dom.setAttribute('aria-multiline', 'true');
  view.dom.setAttribute('data-testid', 'manuscript-editor');
  applyEditableState();
  announceState();
  // A window that names its own focus is one a caller asked to arrive at — the entry route's remembered
  // position, or a jump to an analysed range. Mounting honours it exactly as `loadWindow` does: without
  // this the editor would sit at the window's first block while the window it mounted says the caller
  // arrived somewhere else, and anything that then reads the caret back would read the wrong place.
  if (windowProjection.focusBlockId !== null) {
    restoreContinuity(makeState(), undefined, windowProjection.focusBlockId, windowProjection.focusGrapheme, false, false, true);
  }

  const stopSourceImages = options.readManuscriptImageChunk
    ? observeSourceImages(view.dom, options.readManuscriptImageChunk, () => windowProjection) : () => {};

  return {
    currentBlockStyle() {
      const point = pointAtPosition(view.state.doc, view.state.selection.head);
      const node = findBlock(view.state.doc, point.blockId);
      if (!node) return null;
      const kind = node.type.name === 'image' ? String(node.attrs['sourceKind']) : node.type.name;
      return kind === 'paragraph' || kind === 'heading' || kind === 'title' ? { kind, level: node.attrs['level'] as number | null } : null;
    },
    setBlockStyle(kind, level) {
      if (!isEditable()) return;
      const point = pointAtPosition(view.state.doc, view.state.selection.head);
      const found = findBlockPosition(view.state.doc, point.blockId);
      if (!found || !['paragraph', 'heading', 'title', 'image'].includes(found.node.type.name)) return;
      view.dispatch(view.state.tr.setNodeMarkup(found.position, ai7Schema.nodes[found.node.type.name === 'image' ? 'image' : kind],
        { ...found.node.attrs, level, sourceKind: kind }).setMeta(STRUCTURE_META, true).setMeta(EXPLICIT_EDIT_META, true));
      structures.push({ kind: 'style', blockId: point.blockId, blockKind: kind, level, preText: found.node.textContent,
        windowStartBlockId: String(view.state.doc.firstChild!.attrs['blockId']), held: null });
      announceState();
      void flush();
    },
    focus: () => view.focus(),
    flush: () => { editAction = {}; ownershipBlocked = false; return flush(); },
    captureContinuity: () => deferredNavigationContinuity ?? captureRenderedContinuity(),
    readingPoint: () => {
      settlePendingRestore();
      // Paging leaves the caret on a window no longer shown; a jump still travelling has put it where the pane is going.
      const caret = deferredNavigationContinuity ? undefined : pointAtPosition(view.state.doc, view.state.selection.anchor);
      if (caret && (!readerMoved || smoothJump)) return caret;
      const blocks = Array.from(view.dom.querySelectorAll<HTMLElement>('[data-block-id]'), (block) => {
        const box = block.getBoundingClientRect();
        return { blockId: block.dataset['blockId']!, top: box.top, bottom: box.bottom };
      });
      // A window paged to by a command, the pane not moved by hand, answers with its own first block, as since Issue #405.
      const blockId = readerMoved ? readingBlockId(options.scrollContainer.getBoundingClientRect(), blocks, caret?.blockId) : blocks[0]?.blockId;
      requireEditor(blockId !== undefined, '稿件阅读位置无法解析。');
      return caret?.blockId === blockId ? caret : { blockId, grapheme: 0 };
    },
    followNativeCaret: () => {
      const native = view.dom.ownerDocument.getSelection();
      if (!native?.isCollapsed || !native.anchorNode || !view.dom.contains(native.anchorNode)) return null;
      let position: number;
      try { position = view.posAtDOM(native.anchorNode, native.anchorOffset); } catch { return null; }
      const selection = TextSelection.near(view.state.doc.resolve(position));
      const point = pointAtPosition(view.state.doc, selection.head);
      // A decoration update would otherwise redraw the old range before the queued DOM-selection observer runs.
      if (!view.state.selection.eq(selection)) view.dispatch(view.state.tr.setSelection(selection));
      return point;
    },
    captureNavigationContinuity: () => deferredNavigationContinuity ?? captureRenderedContinuity(),
    loadWindow: (nextWindow, continuity, keepFocus = false) => {
      if (destroyed || interrupted || saving || retryRequired || changedBlocks(view.state.doc).length > 0 || composing) return false;
      revisionSessions.clear();
      windowProjection = nextWindow;
      baselines = baselineMap(nextWindow);
      retryPrepared = undefined;
      windowIsDurable(nextWindow);
      restoreContinuity(
        makeState(),
        continuity,
        nextWindow.focusBlockId,
        nextWindow.focusGrapheme,
        continuity !== undefined,
        true,
        false,
        keepFocus,
      );
      announceState();
      options.onWindowLoaded?.();
      return true;
    },
    loadNavigationWindow: (nextWindow, continuity) => {
      if (destroyed || interrupted || saving || retryRequired || changedBlocks(view.state.doc).length > 0 || composing) return false;
      revisionSessions.clear();
      windowProjection = nextWindow;
      baselines = baselineMap(nextWindow);
      retryPrepared = undefined;
      windowIsDurable(nextWindow);
      restoreContinuity(makeState(), continuity, nextWindow.focusBlockId, nextWindow.focusGrapheme, true);
      announceState();
      options.onWindowLoaded?.();
      return true;
    },
    selectRange: (blockId, fromGrapheme, toGrapheme) => {
      if (destroyed || interrupted || saving || retryRequired || changedBlocks(view.state.doc).length > 0 || composing) return false;
      const found = findBlockPosition(view.state.doc, blockId);
      if (!found) return false;
      const text = graphemes(found.node.textContent);
      if (
        !Number.isSafeInteger(fromGrapheme) ||
        !Number.isSafeInteger(toGrapheme) ||
        fromGrapheme < 0 ||
        toGrapheme < fromGrapheme ||
        toGrapheme > text.length
      ) return false;
      settlePendingRestore();
      deferredNavigationContinuity = undefined;
      applyEditableState();
      const from = found.position + 1 + text.slice(0, fromGrapheme).join('').length;
      const to = found.position + 1 + text.slice(0, toGrapheme).join('').length;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)).scrollIntoView());
      view.focus();
      markOwnScroll();
      return true;
    },
    currentWindow: () => windowProjection,
    highlightJump: (blockId) => {
      if (!destroyed) view.dispatch(view.state.tr.setMeta(EDITOR_MOTION_META, { blockId }));
    },
    highlightAppliedRange: (blockId, fromGrapheme, toGrapheme) => {
      if (!destroyed) view.dispatch(view.state.tr.setMeta(EDITOR_MOTION_META, { blockId, range: { fromGrapheme, toGrapheme } }));
    },
    isComposing: () => composing,
    isOwnScroll: (forAction = 'paging') =>
      smoothJump || (forAction === 'paging' && focusReveal !== undefined) || (ownScroll !== undefined && options.scrollContainer.scrollTop === ownScroll.top),
    setMarks: (marks, truncated, page) => {
      if (destroyed) return;
      const { marksPage: _held, ...rest } = windowProjection;
      windowProjection = { ...rest, marks, marksTruncated: truncated, ...(page === undefined ? {} : { marksPage: page }) };
      view.dispatch(view.state.tr.setMeta(MARK_DECORATIONS_META, true));
    },
    setActiveMark: (active) => {
      if (destroyed) return;
      activeMark = active ?? undefined;
      view.dispatch(view.state.tr.setMeta(MARK_DECORATIONS_META, true));
    },
    setLinkedMark: (markId) => {
      if (destroyed || linkedMark === (markId ?? undefined)) return;
      linkedMark = markId ?? undefined;
      view.dispatch(view.state.tr.setMeta(MARK_DECORATIONS_META, true));
    },
    setVisibleMarkIds: (markIds) => {
      if (destroyed || (markIds === null && visibleMarkIds === null) || (markIds !== null && visibleMarkIds !== null &&
        markIds.size === visibleMarkIds.size && [...markIds].every((id) => visibleMarkIds!.has(id)))) return;
      visibleMarkIds = markIds;
      view.dispatch(view.state.tr.setMeta(MARK_DECORATIONS_META, true));
    },
    selectedRange: (): EditorSelectedRange => {
      const selection = view.state.selection;
      if (selection.empty) return { kind: 'none' };
      const anchor = pointAtPosition(view.state.doc, selection.from);
      const head = pointAtPosition(view.state.doc, selection.to);
      if (anchor.blockId !== head.blockId) {
        let tableSelected = false;
        view.state.doc.nodesBetween(selection.from, selection.to, (node) => { if (node.type.name === 'table') tableSelected = true; });
        return tableSelected ? { kind: 'none' } : spanBetween(view.state.doc, baselines, anchor, head, !saving && !retryRequired);
      }
      const baseline = baselines.get(anchor.blockId);
      const block = findBlock(view.state.doc, anchor.blockId);
      if (block?.type.name === 'table') return { kind: 'none' };
      if (!baseline || !block || saving || retryRequired || block.textContent !== baseline.text) return { kind: 'unsettled' };
      if (head.grapheme <= anchor.grapheme) return { kind: 'none' };
      return {
        kind: 'range',
        blockId: anchor.blockId,
        blockDigest: baseline.digest,
        fromGrapheme: anchor.grapheme,
        toGrapheme: head.grapheme,
        text: graphemes(baseline.text).slice(anchor.grapheme, head.grapheme).join(''),
      };
    },
    protection: protectionView,
    retryWrite: () => {
      editAction = {};
      ownershipBlocked = false;
      if (protection && !protection.retrying) void runRetry();
    },
    affectedContent: () => {
      const affected: string[] = [];
      view.state.doc.forEach((node) => {
        if (node.textContent !== baselines.get(String(node.attrs['blockId']))?.text || retryPrepared?.input.blockId === node.attrs['blockId']) affected.push(node.textContent);
      });
      return affected.join('\n\n');
    },
    inputMode: () => inputMode,
    setInputMode: (mode) => {
      if (destroyed || mode === inputMode) return;
      revisionSessions.clear();
      inputMode = mode;
      applyEditableState();
      announceState();
    },
    setOperationLocked: (locked) => {
      if (locked) {
        requireEditor(!saving && !retryRequired && !composing && changedBlocks(view.state.doc).length === 0, '无法在未确认本地编辑时锁定稿件。');
      }
      operationLocked = locked;
      applyEditableState();
      announceState();
    },
    interrupt: () => {
      interrupted = true;
      saving = false;
      const waiting = compositionWaiters;
      compositionWaiters = [];
      for (const resolve of waiting) resolve();
      // The local service is gone: unacknowledged input stays visible and protected, and no more is taken (DUR-001).
      enterProtection('service-stopped');
      applyEditableState();
      announceState();
      options.onAnnouncement('本地业务服务已中断。', 'error');
    },
    destroy: () => {
      options.scrollContainer.removeEventListener('scrollend', endSmoothJump);
      options.scrollContainer.removeEventListener('wheel', endSmoothJump);
      options.scrollContainer.removeEventListener('pointerdown', endSmoothJump);
      options.scrollContainer.removeEventListener('keydown', endSmoothJump);
      for (const type of ['wheel', 'touchmove', 'pointerdown']) options.scrollContainer.removeEventListener(type, noteReaderMove);
      stopSourceImages();
      destroyed = true;
      if (pendingRestore) cancelAnimationFrame(pendingRestore.frame);
      pendingRestore = undefined;
      if (autoFlushTimer !== undefined) window.clearTimeout(autoFlushTimer);
      clearRetryTimer();
      const waiting = compositionWaiters;
      compositionWaiters = [];
      for (const resolve of waiting) resolve();
      view.destroy();
    },
  };
}
