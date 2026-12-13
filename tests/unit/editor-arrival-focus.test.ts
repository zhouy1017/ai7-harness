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
