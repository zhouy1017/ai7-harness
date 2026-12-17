/** The surfaces that can temporarily replace the 批注栏 in the one right-hand column. */
export type RightColumnReplacer = 'navigation' | 'analysis' | 'drawer' | 'workbench';

export interface RightColumnState {
  /** The 批注栏 is explicitly open (the stored preference), not merely visible. */
  readonly commentsOpen: boolean;
  /** Which surface, if any, temporarily replaced the 批注栏. */
  readonly commentsReplacedBy: RightColumnReplacer | null;
}

export interface RightColumn {
  state(): RightColumnState;
  /** Whether the 批注栏 is on screen now: explicitly open and not temporarily replaced. */
  commentsVisible(): boolean;
  /** `replacer` is open but a later column temporarily replaced it in turn. */
  suspended(replacer: RightColumnReplacer): boolean;
  /** The editor opens or closes the pane themself: the one path that changes the stored preference. */
  setCommentsOpen(open: boolean): void;
  /** Another column opens and temporarily replaces the pane. No preference is written. */
  replaceComments(replacer: RightColumnReplacer): void;
  /** The replacing column closed: bring the pane back when that column was the one that replaced it. */
  restoreComments(replacer: RightColumnReplacer): void;
}

export function createRightColumn(commentsOpenInitially: boolean): RightColumn {
  let open = commentsOpenInitially;
  let stack: RightColumnReplacer[] = [];
  return {
    state: () => ({ commentsOpen: open, commentsReplacedBy: stack.at(-1) ?? null }),
    commentsVisible: () => open && stack.length === 0,
    suspended: (replacer) => stack.includes(replacer) && stack.at(-1) !== replacer,
    setCommentsOpen(next) {
      open = next;
      stack = [];
    },
    replaceComments(replacer) {
      if (stack.at(-1) !== replacer) { stack = stack.filter(item => item !== replacer); stack.push(replacer); }
    },
    restoreComments(replacer) {
      stack = stack.filter(item => item !== replacer);
    },
  };
}

/** Keep layout state in memory; widths and the minimum measure belong to the stylesheet. */
export function mountColumnMeasure(workspace: HTMLElement, editor: HTMLElement): { destroy(): void; ownsScroll(): boolean } {
  const root = document.documentElement;
  const pixels = (value: string, rem: number): number => parseFloat(value) * (value.trim().endsWith('rem') ? rem : 1);
  // The block the editor is on: the selection's paragraph while it is in view, else the one across the middle of the text — or,
  // when the middle falls in the space between two paragraphs, the one just below it (the last one at the end of the text).
  const readingBlock = (view: DOMRect, blocks: readonly HTMLElement[]): HTMLElement | undefined => {
    const middle = (view.top + view.bottom) / 2;
    const focus = document.getSelection?.()?.focusNode ?? null;
    const selected = (focus?.nodeType === 1 ? focus as Element : focus?.parentElement)?.closest<HTMLElement>('[data-block-id]');
    if (selected && editor.contains(selected)) { const r = selected.getBoundingClientRect(); if (r.bottom > view.top && r.top < view.bottom) return selected; }
    return blocks.find((block) => block.getBoundingClientRect().bottom >= middle) ?? blocks.at(-1);
  };
  const blockOf = (blockId: string): HTMLElement | null => editor.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(blockId)}"]`);
  const texts = function* (block: HTMLElement): Generator<Text> {
    const walk = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node !== null; node = walk.nextNode()) yield node as Text;
  };
  /** Where the line of a paragraph's `index`-th character stands in the pane, or null when the paragraph is no longer so long. */
  const lineTop = (block: HTMLElement, index: number, view: DOMRect): number | null => {
    let left = index;
    for (const node of texts(block)) {
      if (left >= node.length) { left -= node.length; continue; }
      const range = document.createRange();
      range.setStart(node, left); range.setEnd(node, left + 1);
      const box = range.getBoundingClientRect();
      return box.height > 0 ? box.top - view.top : null;
    }
    return null;
  };
  // The text is laid out again when the window is resized, a column opens, or the sidebar glides to its other form over several
  // frames: every paragraph may wrap anew, and the line being read stays where it was. When the width stays and something above
  // arrives or goes, the first paragraph in view stays where it was, as it does when more marks are loaded. Both are remembered
  // while the text is at rest and put back before the new layout is painted (Issue #1967). They are remembered by paragraph and
  // character, since a paragraph's nodes are drawn again with its marks. The stylesheet turns the browser's own scroll anchor off
  // for this pane: it gives up when the pane is resized, and keeps a step it took for a layout the shell then replaced.
  let reading: { block: string; blockTop: number; index: number | null; top: number; first: string; firstTop: number; scrollTop: number; head: string | undefined } | undefined;
  const headId = (): string | undefined => editor.querySelector<HTMLElement>('[data-block-id]')?.dataset['blockId'];
  const remember = (): void => {
    const view = editor.getBoundingClientRect(), blocks = [...editor.querySelectorAll<HTMLElement>('[data-block-id]')];
    const block = readingBlock(view, blocks), first = blocks.find((item) => item.getBoundingClientRect().bottom > view.top + 1);
    reading = undefined;
    if (block === undefined || first === undefined) return;
    const box = block.getBoundingClientRect(), selection = document.getSelection?.() ?? null;
    const line = (target: Node | null | undefined, offset: number): { index: number; top: number } | null => {
      let index = 0;
      for (const node of texts(block)) {
        if (node !== target) { index += node.length; continue; }
        index += Math.max(0, Math.min(offset, node.length - 1));
        const top = lineTop(block, index, view);
        return top !== null && top >= 0 && top < view.bottom - view.top ? { index, top } : null;
      }
      return null;
    };
    const caret = line(selection?.focusNode, selection?.focusOffset ?? 0);
    // At the very top of the text the page simply stays at its top.
    if (caret === null && editor.scrollTop <= 0) return;
    const point = caret === null ? document.caretPositionFromPoint?.(box.left + 24, Math.min(Math.max((view.top + view.bottom) / 2, box.top + 2), box.bottom - 2)) : null;
    const at = caret ?? line(point?.offsetNode, point?.offset ?? 0);
    const blockTop = box.top - view.top;
    reading = { block: block.dataset['blockId']!, blockTop, index: at?.index ?? null, top: at?.top ?? blockTop,
      first: first.dataset['blockId']!, firstTop: first.getBoundingClientRect().top - view.top, scrollTop: editor.scrollTop, head: headId() };
  };
  // Where that correction rests is this measure's own scroll for the next two frames: at an edge of the loaded text it is not
  // the reader asking for the next page.
  let placed: { top: number } | undefined;
  const text = editor.querySelector<HTMLElement>('.ProseMirror');
  let width: number | undefined, height: number | undefined;
  // A scroll made since the line was remembered — the reader's or an arrival's — already says where to be.
  // Text grown shorter that can no longer be scrolled so far is not one: the line goes back as soon as there is room.
  const scrolledSince = (): boolean => reading === undefined || (editor.scrollTop !== reading.scrollTop &&
    !(editor.scrollTop < reading.scrollTop && editor.scrollTop + editor.clientHeight >= editor.scrollHeight - 1));
  const keepReadingLine = (): void => {
    const was = { width, height };
    width = text?.clientWidth; height = text?.offsetHeight;
    const wrapped = was.width !== width;
    if (was.width === undefined || (!wrapped && was.height === height) || reading === undefined || scrolledSince()) { remember(); return; }
    const view = editor.getBoundingClientRect();
    const block = blockOf(wrapped ? reading.block : reading.first);
    // Another window of the text has taken its place, and whoever loaded it said where it stands.
    if (reading.head !== headId() || block === null) { remember(); return; }
    const line = !wrapped || reading.index === null ? null : lineTop(block, reading.index, view);
    const moved = line !== null ? line - reading.top : block.getBoundingClientRect().top - view.top - (wrapped ? reading.blockTop : reading.firstTop);
    if (Math.abs(moved) >= 1) editor.scrollTop += moved;
    // The line stays the one being read through every frame of a glide; the paragraphs around it stand elsewhere now.
    const kept = reading;
    remember();
    if (wrapped) reading = { ...kept, first: reading?.first ?? kept.first, firstTop: reading?.firstTop ?? kept.firstTop, scrollTop: editor.scrollTop };
    if (Math.abs(moved) < 1) return;
    const mark = { top: editor.scrollTop };
    placed = mark;
    requestAnimationFrame(() => requestAnimationFrame(() => { if (placed === mark) placed = undefined; }));
  };
  const scrolled = (): void => { if (scrolledSince()) remember(); };
  editor.addEventListener('scroll', scrolled, { passive: true });
  // A new selection can be told between a new layout and its correction: put the old line back before taking the new one.
  const selected = (): void => { keepReadingLine(); remember(); };
  document.addEventListener('selectionchange', selected);
  const apply = (next: string): void => { if (root.dataset['rightColumn'] !== next) root.dataset['rightColumn'] = next; };
  const update = (): void => {
    const style = getComputedStyle(root), rem = parseFloat(style.fontSize);
    const drawer = document.body.dataset['taskDrawer'] === 'open';
    const panel = workspace.querySelector<HTMLElement>(':scope > .manuscript-comments-pane:not([hidden]), :scope > .manuscript-workbench:not([hidden]), :scope > .manuscript-navigator:not([hidden])');
    if (!drawer && !panel) { apply('none'); return; }
    const padding = getComputedStyle(editor);
    const minimum = parseFloat(style.getPropertyValue('--manuscript-min-measure')) * parseFloat(getComputedStyle(editor.querySelector('.ProseMirror') ?? editor).fontSize)
      + parseFloat(padding.paddingLeft) + parseFloat(padding.paddingRight);
    const column = drawer ? pixels(style.getPropertyValue('--task-drawer-width'), rem) : panel!.classList.contains('manuscript-navigator') ? pixels(style.getPropertyValue('--supporting-surface-width') || '21rem', rem) : panel!.getBoundingClientRect().width;
    const edge = workspace.querySelector('.editor-edge')!.getBoundingClientRect().width;
    const full = pixels(style.getPropertyValue('--sidebar-full-width'), rem);
    const icons = pixels(style.getPropertyValue('--sidebar-icons-width'), rem);
    const page = getComputedStyle(document.body);
    const area = workspace.getBoundingClientRect().width + parseFloat(page.paddingLeft) + parseFloat(page.paddingRight);
    const available = area - edge - column - minimum;
    const next = available >= full ? 'wide' : available >= icons ? 'icons' : 'overlay';
    apply(next);
  };
  const resize = new ResizeObserver(() => { update(); keepReadingLine(); });
  resize.observe(workspace); resize.observe(editor);
  if (text) resize.observe(text);
  const mutation = new MutationObserver(update);
  // Only the columns' own `hidden` matters; a subtree watch would also fire on every scroll and card relayout.
  for (const column of workspace.querySelectorAll(':scope > :is(.manuscript-comments-pane, .manuscript-workbench, .manuscript-navigator)')) mutation.observe(column, { attributes: true, attributeFilter: ['hidden'] });
  mutation.observe(document.body, { attributes: true, attributeFilter: ['data-task-drawer', 'style'] });
  mutation.observe(root, { attributes: true, attributeFilter: ['style'] });
  window.addEventListener('resize', update);
  update();
  return { ownsScroll: () => placed !== undefined && editor.scrollTop === placed.top, destroy: () => { resize.disconnect(); mutation.disconnect(); window.removeEventListener('resize', update); editor.removeEventListener('scroll', scrolled); document.removeEventListener('selectionchange', selected); delete root.dataset['rightColumn']; } };
}
