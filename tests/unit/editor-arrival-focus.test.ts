import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { expect, it } from 'vitest';

// Who holds the keyboard once a window has arrived (Issue #1767): the production window load, its restore and the reading
// point that forces a waiting restore, run together on doubles for the text view, the document and the frame clock.
const source = ts.createSourceFile('editor.ts', readFileSync(new URL('../../src/renderer/editor.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
function seam(name: string, action: boolean): string {
  let result = '';
  const visit = (node: ts.Node): void => {
    if (action ? ts.isPropertyAssignment(node) && node.name.getText(source) === name && ts.isArrowFunction(node.initializer)
      : ts.isVariableDeclaration(node) && node.name.getText(source) === name) result = action ? (node as ts.PropertyAssignment).initializer.getText(source) : node.getText(source);
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (!result) throw new Error(`Missing editor seam: ${name}`);
  return result;
}
const program = ts.transpileModule(`
  let destroyed=false, interrupted=false, saving=false, retryRequired=false, composing=false, readerMoved=false, smoothJump=false;
  let deferredNavigationContinuity, pendingRestore, windowProjection, baselines, retryPrepared;
  const revisionSessions=new Map(), changedBlocks=()=>[], baselineMap=()=>new Map();
  const windowIsDurable=()=>{}, announceState=()=>{}, applyEditableState=()=>{}, markOwnScroll=()=>{}, scrollToTarget=()=>{};
  const requireEditor=(value)=>{if(!value)throw new Error('invalid editor state');};
  const state={doc:{},selection:{anchor:1},tr:{setSelection:()=>({})},apply:()=>state};
  const makeState=()=>state, TextSelection={create:()=>({})};
  const positionAtPoint=()=>1, positionAtPointClampedToBlockEnd=()=>1, findBlockPosition=()=>({position:0}), pointAtPosition=()=>({blockId:'arrived',grapheme:0});
  const block={getBoundingClientRect:()=>({top:0})};
  const options={scrollContainer:{scrollTop:0,getBoundingClientRect:()=>({top:0})}};
  const text={querySelector:()=>block,focus:()=>{document.activeElement=text;}};
  const view={state,dom:text,updateState:()=>{},hasFocus:()=>document.activeElement===text,focus:()=>{document.activeElement=text;}};
  const ${seam('restoreContinuity', false)};
  const ${seam('settlePendingRestore', false)};
  return {text,loadWindow:${seam('loadWindow', true)},readingPoint:${seam('readingPoint', true)}};
`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

type Continuity = { anchor: object; head: object; scrollAnchor: { blockId: string; offset: number }; focused: boolean };
function mountArrival() {
  const track = { name: 'position-rail-track' };
  const page = { activeElement: track as object | null };
  const frames = new Map<number, () => void>();
  let handle = 0;
  const editor = Function('document', 'requestAnimationFrame', 'cancelAnimationFrame', program)(
    page, (run: () => void) => { frames.set(++handle, run); return handle; }, (frame: number) => { frames.delete(frame); },
  ) as { text: object; loadWindow(next: object, continuity?: Continuity, keepFocus?: boolean): boolean; readingPoint(): { blockId: string } };
  const arrive = (keepFocus?: boolean): void => {
    expect(editor.loadWindow({ focusBlockId: 'arrived', focusGrapheme: 0 }, undefined, keepFocus)).toBe(true);
  };
  /** The frame the restore waits for, as the browser runs it. */
  const frame = (): void => { for (const [id, run] of [...frames]) { frames.delete(id); run(); } };
  return { track, page, editor, arrive, frame, waiting: () => frames.size };
}

it.each(['forced by the position write', 'run by its own frame'])('leaves the keyboard on the rail track through an arrival %s, jump after jump (#1767)', (path) => {
  const { track, page, editor, arrive, frame, waiting } = mountArrival();
  for (let jump = 0; jump < 3; jump += 1) {
    arrive(true);
    if (path === 'run by its own frame') frame();
    // rememberEntryPosition reads the place the moment the window is on screen, which runs a restore still waiting.
    expect(editor.readingPoint().blockId).toBe('arrived');
    expect(waiting()).toBe(0);
    expect(page.activeElement).toBe(track);
  }
});

it('still gives an arrival from another control to the text, forced or on its frame', () => {
  const forced = mountArrival();
  forced.arrive();
  forced.editor.readingPoint();
  expect(forced.page.activeElement).toBe(forced.editor.text);
  const framed = mountArrival();
  framed.arrive(false);
  framed.frame();
  expect(framed.page.activeElement).toBe(framed.editor.text);
});

it('leaves a later command its focus after a rail arrival, and after any other arrival', () => {
  const later = { name: 'later-command' };
  for (const keepFocus of [true, false]) {
    const { page, editor, arrive, frame } = mountArrival();
    arrive(keepFocus);
    page.activeElement = later;
    frame();
    editor.readingPoint();
    expect(page.activeElement).toBe(later);
  }
});

it('keeps a paging arrival\'s focus rule: the text takes it back only where the reader held it there', () => {
  const place = { anchor: {}, head: {}, scrollAnchor: { blockId: 'arrived', offset: 0 } };
  for (const focused of [true, false]) {
    const { track, page, editor, frame } = mountArrival();
    if (focused) page.activeElement = editor.text;
    expect(editor.loadWindow({ focusBlockId: null, focusGrapheme: null }, { ...place, focused })).toBe(true);
    frame();
    expect(page.activeElement).toBe(focused ? editor.text : track);
  }
});

// Where an arrival leaves its paragraph (Issue #1845): the production mount restore and scrollToTarget, run on a pane double
// whose `scrollIntoView` follows the CSSOM rule — `block: 'center'` centres in the scrollport less its scroll padding. While
// the status bar shows, the text pane gets bottom padding and `scroll-padding-bottom` (#1710), and the restore can run on
// either side of that frame.
function mountStatement(): string {
  let result = '';
  const visit = (node: ts.Node): void => {
    if (ts.isIfStatement(node) && node.expression.getText(source) === 'windowProjection.focusBlockId !== null') result = node.getText(source);
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (!result) throw new Error('Missing editor seam: mount arrival');
  return result;
}
const placed = ts.transpileModule(`
  let destroyed=false, interrupted=false, saving=false, retryRequired=false, composing=false, readerMoved=false, smoothJump=false;
  let deferredNavigationContinuity, pendingRestore, baselines, retryPrepared;
  let windowProjection={focusBlockId:'arrived',focusGrapheme:0};
  const revisionSessions=new Map(), changedBlocks=()=>[], baselineMap=()=>new Map();
  const windowIsDurable=()=>{}, announceState=()=>{}, applyEditableState=()=>{}, markOwnScroll=()=>{};
  const requireEditor=(value)=>{if(!value)throw new Error('invalid editor state');};
  const state={doc:{},selection:{anchor:1},tr:{setSelection:()=>({})},apply:()=>state};
  const makeState=()=>state, TextSelection={create:()=>({})};
  const positionAtPoint=()=>1, positionAtPointClampedToBlockEnd=()=>1, findBlockPosition=()=>({position:0}), pointAtPosition=()=>({blockId:'arrived',grapheme:0});
  const text={querySelector:(selector)=>blocks[/data-block-id="([^"]+)"/.exec(selector)[1]],focus:()=>{document.activeElement=text;}};
  const view={state,dom:text,updateState:()=>{},hasFocus:()=>document.activeElement===text,focus:()=>{document.activeElement=text;}};
  const ${seam('scrollToTarget', false)};
  const ${seam('restoreContinuity', false)};
  const ${seam('settlePendingRestore', false)};
  return {text,mount:()=>{${mountStatement()}},loadWindow:${seam('loadWindow', true)},readingPoint:${seam('readingPoint', true)}};
`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

const VIEW = { top: 120, height: 600, content: 4000, statusPadding: 60, scrollPadding: 7.2 };
function placedArrival(blockTop: number) {
  const status = { shown: false };
  const reveals: ScrollIntoViewOptions[] = [];
  const pane = {
    scrollTop: 0, scrollLeft: 17, clientHeight: VIEW.height, clientTop: 0,
    get scrollHeight() { return VIEW.content + (status.shown ? VIEW.statusPadding : 0); },
    getBoundingClientRect: () => ({ top: VIEW.top }),
  };
  const box = (top: number) => ({ getBoundingClientRect: () => ({ top: VIEW.top + top - pane.scrollTop, height: 48 }),
    scrollIntoView(options: ScrollIntoViewOptions) {
      reveals.push(options);
      const region = pane.clientHeight - (status.shown ? VIEW.scrollPadding : 0);
      const rect = this.getBoundingClientRect();
      pane.scrollTop = Math.max(0, Math.min(pane.scrollHeight - pane.clientHeight, pane.scrollTop + rect.top - VIEW.top + rect.height / 2 - region / 2));
    } });
  const blocks = { arrived: box(blockTop), other: box(400) };
  const page = { activeElement: null as object | null, documentElement: { dataset: {} as Record<string, string> } };
  const frames = new Map<number, () => void>();
  let handle = 0;
  const editor = Function('document', 'window', 'requestAnimationFrame', 'cancelAnimationFrame', 'options', 'blocks', placed)(
    page, { matchMedia: () => ({ matches: false }) }, (run: () => void) => { frames.set(++handle, run); return handle; },
    (frame: number) => { frames.delete(frame); }, { scrollContainer: pane }, blocks,
  ) as { text: object; mount(): void; loadWindow(next: object): boolean; readingPoint(): { blockId: string } };
  const frame = (): void => { for (const [id, run] of [...frames]) { frames.delete(id); run(); } };
  /** The paragraph's distance from the pane's top edge, what J-16 compares between returns. */
  const offset = (): number => blocks.arrived.getBoundingClientRect().top - VIEW.top;
  return { status, reveals, pane, page, editor, frame, offset };
}
/** One return to the manuscript: the mount restore runs with the status bar shown or not, on its frame or forced by the entry position. */
function arriveAt(blockTop: number, shown: boolean, forced: boolean) {
  const arrival = placedArrival(blockTop);
  arrival.status.shown = shown;
  arrival.editor.mount();
  if (forced) expect(arrival.editor.readingPoint().blockId).toBe('arrived');
  else arrival.frame();
  return arrival;
}

it.each([[false, true], [true, false], [false, false], [true, true]])(
  'stands the paragraph at the same place whether the status bar padding was applied (%s, then %s) when the arrival ran (#1845)',
  (first, second) => {
    for (const forced of [false, true]) {
      const one = arriveAt(2000, first, forced);
      const two = arriveAt(2000, second, forced);
      expect(two.offset()).toBe(one.offset());
      expect(one.offset()).toBe((VIEW.height - 48) / 2);
      for (const arrival of [one, two]) {
        expect(arrival.pane.scrollLeft).toBe(17);
        expect(arrival.page.activeElement).toBe(arrival.editor.text);
      }
    }
  },
);

it('keeps an arrival within the pane\'s scroll range at the top and at the end, with and without the bar\'s padding', () => {
  for (const shown of [false, true]) {
    expect(arriveAt(100, shown, false).pane.scrollTop).toBe(0);
    const end = arriveAt(VIEW.content - 60, shown, false);
    expect(end.pane.scrollTop).toBe(end.pane.scrollHeight - VIEW.height);
  }
});

it('still lets a jump within the screen travel to the centre of the region the status bar leaves (#1710)', () => {
  const arrival = arriveAt(2000, true, false);
  expect(arrival.editor.loadWindow({ focusBlockId: 'other', focusGrapheme: 0 })).toBe(true);
  arrival.frame();
  expect(arrival.reveals.at(-1)).toEqual({ block: 'center', behavior: 'smooth' });
  expect(arrival.pane.scrollTop).toBe(400 - (VIEW.height - VIEW.scrollPadding - 48) / 2);
});
