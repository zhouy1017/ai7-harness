import { afterEach, expect, it, vi } from 'vitest';
import { trackReadingLine } from '../../src/renderer/reading-line.js';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

function page(scrollTop = 1000) {
  vi.useFakeTimers();
  let resize!: () => void;
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect() {}
  });
  let frame: (() => void) | undefined;
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => { frame = fn; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => { frame = undefined; });
  const paint = () => { const fn = frame; frame = undefined; fn?.(); };
  let width = 525;
  const editor = Object.assign(new EventTarget(), {
    scrollTop, scrollHeight: 5000, clientHeight: 600, getBoundingClientRect: () => ({ top: 0, bottom: 600, width }),
  });
  const block = {};
  const text = (nodeValue: string) => ({ nodeType: 3, nodeValue, parentElement: { closest: () => block } });
  let words = [text('合成段落第六个字')];
  let y = 139, busy = false;
  const range = {
    startContainer: words[0], setStart(node: ReturnType<typeof text>) { this.startContainer = node; }, setEnd: vi.fn(),
    getBoundingClientRect: vi.fn(() => ({ top: y + 1000 - editor.scrollTop, bottom: y + 1020 - editor.scrollTop, height: 20 })),
  };
  const hit = vi.fn(() => ({ offsetNode: words[0], offset: 5 }));
  vi.stubGlobal('Node', { TEXT_NODE: 3 });
  vi.stubGlobal('NodeFilter', { SHOW_TEXT: 4 });
  vi.stubGlobal('document', {
    createRange: () => range, getSelection: () => null, caretPositionFromPoint: hit,
    createTreeWalker: () => { let i = 0; return { nextNode: () => words[i++] }; },
  });
  const prose = { contains: (node: object) => node === block || words.some(word => word === node), getBoundingClientRect: () => ({ left: 0 }) };
  const placed = vi.fn();
  const tracking = trackReadingLine(editor as unknown as HTMLElement, prose as unknown as HTMLElement, placed, () => busy);
  paint();
  return { tracking, paint, editor, placed, range, hit, move: (top: number, next = width) => { y = top; width = next; resize(); },
    busy: (next: boolean) => { busy = next; }, dispatch: (type: string) => editor.dispatchEvent(new Event(type)),
    decorate: () => { words = [text('合成段落'), text('第六个字')]; } };
}

it('holds the same character through wrapping, a decoration redraw and a round trip (#1974)', () => {
  const p = page();
  for (const top of [174, 209, 244, 209, 174, 139]) {
    p.move(top); p.dispatch('scrollend'); p.paint();
    expect(p.range.getBoundingClientRect().top).toBe(139);
    if (top === 209) p.decorate();
  }
  expect(p.range.setEnd).toHaveBeenLastCalledWith(expect.objectContaining({ nodeValue: '第六个字' }), 2);
  expect(p.hit).toHaveBeenCalledTimes(1);
  expect(p.editor.scrollTop).toBe(1000);
  expect(p.placed).toHaveBeenCalledTimes(6);
  p.tracking.destroy();
});

it('corrects the 66px left by native anchoring before resize, but lets an actual wheel gesture win', () => {
  const p = page();
  p.editor.scrollTop = 800;
  p.move(139 - 266, 825);
  expect(p.editor.scrollTop).toBe(734);
  expect(p.range.getBoundingClientRect().top).toBe(139);
  p.dispatch('wheel');
  p.editor.scrollTop = 760;
  p.move(139, 525);
  expect(p.editor.scrollTop).toBe(760);
  p.tracking.destroy();
});

it('does not restore an edge reached under a floating form when its height disappears', () => {
  const p = page();
  p.busy(true);
  p.editor.scrollTop = p.editor.scrollHeight - p.editor.clientHeight;
  p.move(3539);
  p.dispatch('pointerup');
  p.dispatch('scrollend'); p.paint();
  vi.advanceTimersByTime(1500); p.paint();
  expect(p.hit).toHaveBeenCalledTimes(1);
  p.busy(false);
  p.editor.scrollHeight -= 240;
  p.editor.scrollTop -= 240;
  p.move(3420, 825);
  expect(p.placed).not.toHaveBeenCalled();
  expect(p.editor.scrollTop).toBe(4160);
  p.tracking.destroy();
});

it('samples the new line once a programmatic jump settles', () => {
  const p = page();
  p.busy(true);
  p.editor.scrollTop += 120;
  p.dispatch('scrollend'); p.paint();
  p.move(259);
  p.busy(false);
  vi.advanceTimersByTime(150); p.paint();
  p.move(325);
  expect(p.editor.scrollTop).toBe(1186);
  expect(p.placed).toHaveBeenCalledOnce();
  p.tracking.destroy();
});

it('keeps the newly visible text when a floating card closes and the pane reopens in the same frame', () => {
  const p = page();
  p.editor.scrollTop = 1080;
  p.dispatch('pointerup');
  p.tracking.beforeColumnChange();
  p.paint();
  p.move(339);
  expect(p.range.getBoundingClientRect().top).toBe(59);
  expect(p.editor.scrollTop).toBe(1280);
  p.tracking.destroy();
});

it('gives manual movement, pending jumps, a new page and the start of the manuscript priority', () => {
  const p = page();
  p.editor.scrollTop = 970;
  p.move(174);
  expect(p.editor.scrollTop).toBe(970);
  p.dispatch('scrollend'); p.paint();
  p.busy(true); p.move(199); p.busy(false);
  p.tracking.reset(); p.move(219); p.paint();
  expect(p.placed).not.toHaveBeenCalled();
  p.move(284); expect(p.editor.scrollTop).toBe(1035);
  p.move(219); expect(p.editor.scrollTop).toBe(970);
  p.tracking.destroy();
  const first = page(0);
  first.move(174);
  expect(first.editor.scrollTop).toBe(0);
  first.tracking.destroy();
});

it('does no line reads during a long scroll, selection drag, typing or composition and releases pending work', () => {
  const p = page();
  for (let i = 0; i < 2000; i++) {
    p.dispatch('scroll'); p.dispatch('selectionchange'); p.dispatch('input'); p.dispatch('keyup'); p.paint();
  }
  p.dispatch('compositionstart');
  p.move(174); vi.advanceTimersByTime(200); p.paint();
  expect(p.range.getBoundingClientRect).toHaveBeenCalledTimes(1);
  p.dispatch('compositionend'); vi.advanceTimersByTime(200); p.paint();
  expect(p.hit).toHaveBeenCalledTimes(2);
  p.dispatch('pointerup'); p.tracking.destroy();
  p.dispatch('scrollend'); p.paint();
  expect(p.hit).toHaveBeenCalledTimes(2);
});
