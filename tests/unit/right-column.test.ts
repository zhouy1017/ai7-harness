import { afterEach, expect, it, vi } from 'vitest';
import { createRightColumn, mountColumnMeasure } from '../../src/renderer/right-column.js';

it('restores the previous column in reverse opening order and keeps the explicit comments choice', () => {
  const column = createRightColumn(true);
  column.replaceComments('navigation');
  column.replaceComments('analysis');
  column.replaceComments('drawer');
  expect(column.commentsVisible()).toBe(false);
  expect([column.suspended('navigation'), column.suspended('drawer')]).toEqual([true, false]);
  column.restoreComments('drawer');
  expect(column.state()).toEqual({ commentsOpen: true, commentsReplacedBy: 'analysis' });
  column.restoreComments('analysis');
  expect(column.state().commentsReplacedBy).toBe('navigation');
  column.restoreComments('navigation');
  expect(column.commentsVisible()).toBe(true);
  column.setCommentsOpen(false);
  column.replaceComments('drawer'); column.restoreComments('drawer');
  expect(column.commentsVisible()).toBe(false);
});

afterEach(() => vi.unstubAllGlobals());

/** One paragraph of text in the pane. `top` is where the line being read stands at scrollTop 1000, for the state and width laid out. */
function measuredColumn(paneVisible: boolean, reading?: { top: (state: string | undefined, width: number, height: number) => number; below?: (height: number) => number; above?: (width: number) => number; scrollTop?: number }) {
  const root: { dataset: Record<string, string | undefined> } = { dataset: { rightColumn: 'wide' } }, body = { dataset: {} };
  const prose = { clientWidth: 612, offsetHeight: 4000 };
  const start = reading?.scrollTop ?? 1000;
  const lineTop = (): number => reading!.top(root.dataset['rightColumn'], prose.clientWidth, prose.offsetHeight) - (editor.scrollTop - start);
  let node = { length: 10 };
  // A paragraph taller than the pane: its own top stands far above the line being read, and only the line counts.
  const block = { dataset: { blockId: 'reading' }, getBoundingClientRect: () => ({ top: lineTop() - (reading!.above?.(prose.clientWidth) ?? 700), bottom: lineTop() + 200, left: 0 }) };
  const listeners = new Map<string, () => void>(), heads: unknown[] = [block];
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  vi.stubGlobal('NodeFilter', { SHOW_TEXT: 4 });
  const editor = { querySelector: (selector: string) => selector === '.ProseMirror' ? prose : selector.includes('=') ? block : heads.at(-1), scrollTop: start, clientHeight: 600, scrollHeight: 9000, getBoundingClientRect: () => ({ top: 0, bottom: 600 }),
    querySelectorAll: () => (reading ? [...heads.slice(1), block] : []), contains: () => false,
    addEventListener: (type: string, listener: () => void) => listeners.set(type, listener), removeEventListener: (type: string) => listeners.delete(type) };
  const pane = { classList: { contains: () => false }, getBoundingClientRect: () => ({ width: 303 }) };
  // The permanent rail is also an aside; a broad tag query must see it even with the pane closed.
  const edge = { classList: { contains: () => false }, getBoundingClientRect: () => ({ width: 76 }) };
  const workspace = { querySelectorAll: () => [], querySelector: (selector: string) => selector === '.editor-edge' ? edge
    : paneVisible ? pane : selector.includes('aside') ? edge : null,
    getBoundingClientRect: () => ({ width: 888 }) };
  const values: Record<string, string> = { '--sidebar-full-width': '14rem', '--sidebar-icons-width': '56px', '--manuscript-min-measure': '28' };
  vi.stubGlobal('innerWidth', 1164);
  vi.stubGlobal('document', { documentElement: root, body, getSelection: () => null, addEventListener: (type: string, listener: () => void) => listeners.set(type, listener), removeEventListener: vi.fn(),
    caretPositionFromPoint: () => ({ offsetNode: node, offset: 4 }),
    createTreeWalker: () => { const left = [node]; return { nextNode: () => left.pop() ?? null }; },
    createRange: () => ({ setStart: vi.fn(), setEnd: vi.fn(), getBoundingClientRect: () => { const top = lineTop() + (reading!.below?.(prose.offsetHeight) ?? 0); return { top, bottom: top + 33, height: 33 }; } }) });
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
  const frames: Array<() => void> = [];
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => frames.push(callback));
  let resized = (): void => {};
  vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { resized = callback; } observe() {} disconnect() {} });
  vi.stubGlobal('MutationObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('getComputedStyle', (target: unknown) => target === root
    ? { fontSize: '16px', getPropertyValue: (key: string) => values[key] ?? '' }
    : target === editor ? { paddingLeft: '20px', paddingRight: '20px' }
      : target === body ? { paddingLeft: '224px', paddingRight: '0px' } : { fontSize: '17px' });
  const measure = mountColumnMeasure(workspace as unknown as HTMLElement, editor as unknown as HTMLElement);
  return { mode: root.dataset['rightColumn'], editor, prose, heads, redraw: () => { node = { length: 10 }; }, frames: (count: number) => { for (let at = 0; at < count; at += 1) for (const run of frames.splice(0)) run(); }, lineTop, ownsScroll: () => measure.ownsScroll(), destroy: () => measure.destroy(),
    /** The observer's own first call, at the width the text was mounted with. */
    settle: () => resized(),
    /** The text is laid out at another width, or the shell in another state, before the frame is painted. */
    reflow: (width: number, state?: string) => { prose.clientWidth = width; if (state !== undefined) root.dataset['rightColumn'] = state; resized(); },
    /** A selection change told before the observer has seen the new width. */
    select: (width: number) => { prose.clientWidth = width; listeners.get('selectionchange')?.(); },
    scrollTo: (top: number) => { editor.scrollTop = top; listeners.get('scroll')?.(); } };
}

it('includes the screen gutters when deciding whether the full sidebar leaves the reading measure', () => {
  const view = measuredColumn(true);
  expect(view.mode).toBe('icons');
  view.destroy();
});

it('releases the automatic layout when only the permanent edge rail remains', () => {
  const view = measuredColumn(false);
  expect(view.mode).toBe('none');
  view.destroy();
});

it('keeps the line being read where it was when the window is made narrower and wider again (#1967)', () => {
  // Measured in a real window: the same line fell from 314 to 1337, out of a 646 px pane, and nothing moved the text back.
  const view = measuredColumn(false, { top: (_state, width) => width === 612 ? 314 : 1337 });
  view.settle();
  view.reflow(485);
  expect([view.lineTop(), view.editor.scrollTop]).toEqual([314, 2023]);
  view.reflow(612);
  expect([view.lineTop(), view.editor.scrollTop]).toEqual([314, 1000]);
  view.destroy();
});

it('keeps the line although its paragraph was drawn again with its marks meanwhile', () => {
  const view = measuredColumn(false, { top: (_state, width) => width === 612 ? 162 : -103 });
  view.settle();
  view.redraw();
  view.reflow(485);
  expect(view.lineTop()).toBe(162);
  view.destroy();
});

it('keeps it through every step of the sidebar\'s movement, not only the first', () => {
  const tops: Record<number, number> = { 612: 300, 593: 366, 581: 399, 556: 498 };
  const view = measuredColumn(false, { top: (_state, width) => tops[width]! });
  view.settle();
  for (const width of [593, 581, 556]) { view.reflow(width); expect(view.lineTop()).toBe(300); }
  view.destroy();
});

it('puts the line back before a selection change told in between takes a new one', () => {
  const view = measuredColumn(false, { top: (_state, width) => width === 612 ? 96 : 1488 });
  view.settle();
  view.select(485);
  view.reflow(485);
  expect(view.lineTop()).toBe(96);
  view.destroy();
});

it('keeps the first paragraph in view when something arrives above it and the width stays (#1967)', () => {
  const view = measuredColumn(false, { top: (_state, _width, height) => height === 4000 ? 300 : 366 });
  view.settle();
  view.prose.offsetHeight = 4066;
  view.reflow(612);
  expect(view.editor.scrollTop).toBe(1066);
  view.destroy();
});

it('measures a later arrival from where the paragraphs stand after the text was wrapped anew', () => {
  // The first paragraph in view begins 700 px above the line; wrapping moves the two apart by two lines.
  const view = measuredColumn(false, { top: (_state, width) => width === 612 ? 300 : 420, above: (width) => width === 612 ? 700 : 766 });
  view.settle();
  view.reflow(485);
  expect(view.editor.scrollTop).toBe(1120);
  view.prose.offsetHeight = 3966;
  view.reflow(485);
  expect(view.editor.scrollTop).toBe(1120);
  view.destroy();
});

it('leaves another window of the text where its loader put it, at the very same offset', () => {
  // Paging back put the text at 777 again; the paragraphs both windows share stand 3871 px lower in this one.
  const view = measuredColumn(false, { top: (_state, _width, height) => height === 4000 ? 300 : 4171 });
  view.settle();
  view.heads.push({ dataset: { blockId: 'earlier' }, getBoundingClientRect: () => ({ top: -900, bottom: -800, left: 0 }) });
  view.prose.offsetHeight = 7871;
  view.reflow(612);
  expect(view.editor.scrollTop).toBe(1000);
  view.destroy();
});

it('leaves the page alone when a draft\'s row opens below the paragraph in view', () => {
  // Only the line in the middle of the pane moves down; the first paragraph in view stands where it stood.
  const view = measuredColumn(false, { top: () => 300, below: (height) => height - 4000 });
  view.settle();
  view.prose.offsetHeight = 4040;
  view.reflow(612);
  expect(view.editor.scrollTop).toBe(1000);
  view.destroy();
});

it('follows a scroll someone else made instead of pulling the text back', () => {
  const view = measuredColumn(false, { top: (_state, width) => width === 612 ? 300 : 420 });
  view.settle();
  // The browser keeps its own anchor, or an arrival lands, in the very frame the width changes.
  view.editor.scrollTop = 1500;
  view.reflow(485);
  expect(view.editor.scrollTop).toBe(1500);
  // The reader scrolls: from then on that is the place kept.
  view.scrollTo(1200);
  const line = view.lineTop();
  view.reflow(612);
  expect(view.lineTop()).toBe(line);
  view.destroy();
});

it('puts the line back once there is room again after the end of the loaded text held the page', () => {
  const tops: Record<number, number> = { 485: 300, 544: 100, 561: 60 };
  const view = measuredColumn(false, { top: (_state, width) => tops[width]! });
  view.prose.clientWidth = 485;
  view.settle(); view.scrollTo(1000);
  // The text is now shorter than the page was scrolled: the layout itself lowers scrollTop to the end of the text.
  view.editor.scrollHeight = 1450; view.editor.scrollTop = 850;
  view.reflow(544);
  view.editor.scrollHeight = 9000;
  view.reflow(561);
  expect(view.lineTop()).toBe(300);
  view.destroy();
});

it('stays at the top of the text when that is where the reader is', () => {
  const view = measuredColumn(false, { top: (_state, width) => width === 612 ? 300 : 420, scrollTop: 0 });
  view.settle();
  view.reflow(485);
  expect(view.editor.scrollTop).toBe(0);
  view.destroy();
});

it('owns the scroll that put the line back: for two frames, and only at that offset', () => {
  const view = measuredColumn(false, { top: (_state, width) => width === 612 ? 300 : 420 });
  view.settle();
  expect(view.ownsScroll()).toBe(false);
  view.reflow(485);
  expect(view.editor.scrollTop).toBe(1120);
  expect(view.ownsScroll()).toBe(true);
  // The reader scrolls on: that scroll is theirs.
  view.editor.scrollTop = 1200;
  expect(view.ownsScroll()).toBe(false);
  view.editor.scrollTop = 1120;
  view.frames(2);
  expect(view.ownsScroll()).toBe(false);
  view.destroy();
});
