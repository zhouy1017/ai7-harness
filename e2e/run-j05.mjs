import { legacy081, undoLabel } from './editorial-version.mjs';
import { inspectCommission, openLocalSheet, previewLocal, startLocal } from './short-scenes.mjs';
import { IMPORT_LANDING } from './short-navigation.mjs';
import { LOCAL_CHECK_CARDS_CARRY_NO_FEEDBACK } from './finding-feedback.mjs';
import { chooseImportTarget } from './import-page.mjs';
import { draftClick, draftKey, draftGeometry, draftSelect, draftWheelToAnchor, markDraftKept, draftReviewRunIds, draftReviewRunsUnchanged } from './mark-drafts.mjs';
import { chooseDispatch, pointerClick, settledPoint } from './dispatch-chooser.mjs';
import { pressReviewControl } from './launch-review-sheet.mjs';
import { commentsPaneForms, commentsSelectMark, commentsTriageForms } from './comments-pane.mjs';
import { commentsMarksPaging, railJump } from './marks-paging.mjs';
import { chooseJadeOnMarkedManuscript, jadeKeptAcrossRestart, restoreDefaultPalette } from './palette-pass.mjs';
import { createHash, randomBytes } from 'node:crypto';
import { recoverSyntheticCredentialCleanupState, removeSyntheticCredentialWithElectron } from './credential-cleanup.mjs';
import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { arch, platform, release, tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ADMITTED_BASELINE_DOCX, composeAdmittedDocx } from './composed-docx.mjs';
import { READING_REVISION, DIRECT_EDIT, statusBarClear, statusBarOverlaps, applyRendererDiagnostics, attachProductOutput, awaitRunRootReleased, installJourneyCancellationCleanup, journeyCheckFailure, localDebugEnabled, recordDebugDetail, reportJourneyFailure, settleOnBrowserDisconnect, SIDEBAR_LIBRARY_READY, SIDEBAR, sidebarNavigate, runJ14DarkPass } from './controller.mjs';

// J-05, first slice (Issue #407): Editorial Marks on the manuscript. An editor marks exact text with a
// highlight, a 批注, a 备注 and a 修改建议, reads each on its Mark Card with its source, previews a
// suggestion in place without the manuscript changing, records a Proposal Decision apart from any
// change to the text, converts marks along the allowed routes, keeps typing while the marks follow
// the text or disclose 原文已变, and finds everything again after a restart. Issue #408 adds the Apply:
// 接受并应用 writes the text with its Effect Receipt, 修改后接受 writes the editor's wording, a drifted target is
// refused, 撤销本次修改 reverses with one click and a new Effect, and an acknowledgement that never arrives is answered
// from the records without a second write.
//
// The input is composed at run time from the one admitted Public SampleBook under the content rule in
// docs/agents/ci-test-boundaries.md; every string this runner types is authored here, and every
// comparison of manuscript text happens inside the page and comes back as a boolean.

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DEBUG_SELECTORS = new Set(['DEBUG', 'DEBUG_FILE', 'PWDEBUG', 'PWDEBUGIMPL']);
const EXCERPT = Object.freeze({ source: ADMITTED_BASELINE_DOCX, startBlock: 1, blocks: 40, title: '标记旅程甲' });
const ANNOTATION_BODY = '此处称谓与前文不一致，请核对。';
const ANNOTATION_REPLY = '已与作者确认，沿用此处写法。';
const NOTE_BODY = '备注：这一段留到二校再看。';
const NOTE_EDITED = '备注：这一段二校时与第三章对读。';
const SUGGESTED_TEXT = '〔建议文字〕';
const SUGGESTED_REASON = '与全书用法统一。';
const ACCEPTED_TEXT = '〔编辑改定〕';
const ACCEPTED_REASON = '更贴近作者的语气。';
const CONVERTED_NOTE = '由高亮转来的备注。';
const CONVERTED_SUGGESTION = '〔转换建议〕';
const APPLIED_TEXT = '〔一键应用〕';
const LOST_ACK_TEXT = '〔确认未达〕';
const TYPED_BEFORE = '新增';
const TYPED_INSIDE = '改';
const REVISED_TEXT = '〔编辑修订〕';
// Issue #1175: where Enter splits the structure paragraph, and the words an Apply between the split and its 撤销 writes.
const STRUCTURE_SPLIT_AT = 12;
const STRUCTURE_APPLIED_TEXT = '〔分段后应用〕';
// Four ranges inside one paragraph and one inside another, in graphemes of the durable text. The
// paragraphs are chosen at run time so that in their first 80 code units a grapheme is a code unit.
const RANGES = Object.freeze({ highlight: [2, 8], annotation: [10, 16], note: [18, 24], suggestion: [26, 32], second: [3, 9], applied: [20, 26] });

let location = 'entry';
let electronExecutable;

function at(next) {
  location = next;
  if (localDebugEnabled()) recordDebugDetail('J-05', `at ${next}`);
}
function requireJourney(condition, name, detail) {
  if (condition) return;
  const error = journeyCheckFailure('J-05', name);
  if (detail !== undefined) error.detail = detail;
  throw error;
}
function inside(parent, child) {
  const relation = relative(parent, child);
  return relation === '' || (!relation.startsWith(`..${sep}`) && relation !== '..' && !isAbsolute(relation));
}

function parseJourney() {
  const args = process.argv.slice(2);
  if (args[0] === '--') args.shift();
  requireJourney(args.length === 2 && args[0] === '--journey' && args[1] === 'J-05', 'cli');
  requireJourney(process.versions.node === '24.18.1', 'node-runtime');
  requireJourney(
    (platform() === 'win32' && arch() === 'x64' && Number(release().split('.')[2]) >= 26_100) ||
      (platform() === 'darwin' && arch() === 'arm64' && Number(release().split('.')[0]) >= 24),
    'host-runtime',
  );
  requireJourney(localDebugEnabled() || !Object.keys(process.env).some((name) => DEBUG_SELECTORS.has(name.toUpperCase())), 'debug-environment');
}

function productEnvironment(executable) {
  const selected = { AI7_E2E_JOURNEY: 'J-05' };
  if (process.env.AI7_E2E_WINDOW !== undefined) selected.AI7_E2E_WINDOW = process.env.AI7_E2E_WINDOW;
  const names = process.platform === 'win32'
    ? ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'PATHEXT', 'ComSpec', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE']
    : ['HOME', 'TMPDIR', 'LANG', 'LC_ALL'];
  for (const name of names) if (process.env[name] !== undefined) selected[name] = process.env[name];
  if (process.platform === 'win32') {
    const systemRoot = process.env.SystemRoot ?? process.env.WINDIR;
    requireJourney(systemRoot && isAbsolute(systemRoot), 'product-environment');
    selected.PATH = [dirname(executable), resolve(systemRoot, 'System32'), resolve(systemRoot)].join(delimiter);
  } else selected.PATH = [dirname(executable), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(delimiter);
  return selected;
}

async function createLoopbackSentinel() {
  let observedRequests = 0;
  let runtimeFault = false;
  let closed = false;
  const server = createServer((_request, response) => {
    observedRequests += 1;
    response.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Length': '21', 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('AI7_LOOPBACK_SENTINEL');
  });
  server.on('error', () => { runtimeFault = true; });
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', () => rejectListen(journeyCheckFailure('J-05', 'loopback-listen')));
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const address = server.address();
  if (!(address !== null && typeof address === 'object' && address.address === '127.0.0.1' &&
      Number.isSafeInteger(address.port) && address.port > 0)) {
    await new Promise((resolveClose) => server.close(() => resolveClose()));
    throw journeyCheckFailure('J-05', 'loopback-address');
  }
  server.unref();
  return {
    url: `http://127.0.0.1:${address.port}/j05-network-probe`,
    healthy: () => server.listening && !runtimeFault,
    observedRequests: () => observedRequests,
    close: async () => {
      if (closed) return;
      closed = true;
      await new Promise((resolveClose, rejectClose) => {
        server.close((error) => error ? rejectClose(journeyCheckFailure('J-05', 'loopback-close')) : resolveClose());
      });
      requireJourney(!runtimeFault, 'loopback-runtime');
    },
  };
}

async function attachRenderer(browser) {
  const guard = (request) => settleOnBrowserDisconnect(browser, request);
  const root = await guard(browser.newBrowserCDPSession());
  const deadline = Date.now() + 60_000;
  let target;
  while (Date.now() < deadline) {
    const pages = (await guard(root.send('Target.getTargets'))).targetInfos.filter((item) => item.type === 'page');
    if (pages.length === 1) { target = pages[0]; break; }
    requireJourney(pages.length === 0, 'renderer-target-count');
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  requireJourney(target, 'renderer-target-timeout');
  const { sessionId } = await guard(root.send('Target.attachToTarget', { targetId: target.targetId, flatten: false }));
  let nextId = 1;
  const pending = new Map();
  root.on('Target.receivedMessageFromTarget', ({ sessionId: incoming, message }) => {
    if (incoming !== sessionId) return;
    let response;
    try { response = JSON.parse(message); } catch { return; }
    if (typeof response.id !== 'number') return;
    const completion = pending.get(response.id);
    if (!completion) return;
    pending.delete(response.id);
    if (response.error) completion.reject(journeyCheckFailure('J-05', 'renderer-cdp-response'));
    else completion.resolve(response.result);
  });
  const send = async (method, params = {}) => {
    const id = nextId++;
    const response = new Promise((resolveResponse, rejectResponse) => {
      const timeout = setTimeout(() => { pending.delete(id); rejectResponse(journeyCheckFailure('J-05', 'renderer-cdp-timeout')); }, 60_000);
      timeout.unref();
      pending.set(id, {
        resolve: (value) => { clearTimeout(timeout); resolveResponse(value); },
        reject: (error) => { clearTimeout(timeout); rejectResponse(error); },
      });
    });
    await guard(root.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method, params }) }));
    return response;
  };
  await send('Runtime.enable');
  await applyRendererDiagnostics('J-05', send);
  return {
    send,
    evaluate: async (expression) => {
      const response = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      requireJourney(!response.exceptionDetails, 'renderer-evaluate', localDebugEnabled() ? response.exceptionDetails : undefined);
      return response.result.value;
    },
  };
}

async function waitFor(renderer, expression, name, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await renderer.evaluate(`Promise.resolve(${expression}).then((value)=>Boolean(value))`)) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  throw journeyCheckFailure('J-05', name);
}
async function assertRenderer(renderer, expression, name) {
  requireJourney(await renderer.evaluate(`Promise.resolve(${expression}).then((value)=>Boolean(value))`), name);
}
/** Ask the page which of a step's named states it is in. */
async function probe(renderer, expression) {
  const state = await renderer.evaluate(expression);
  requireJourney(typeof state === 'string', 'probe-state');
  return state;
}
/** The same question, asked until the page answers 'ready' or the step's patience runs out. */
async function settle(renderer, expression, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  let state = await probe(renderer, expression);
  while (state !== 'ready' && Date.now() < deadline) {
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
    state = await probe(renderer, expression);
  }
  return state;
}
async function triageClick(renderer, selector) {
  await pointerClick(renderer, waitFor, selector, 'review-triage-pointer');
}
async function click(renderer, label, name) {
  if (label === '保存') { await renderer.evaluate(`document.querySelector('[data-testid="manuscript-editor"]').dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true }))`); return; }
  await assertRenderer(renderer, `(() => { const button = Array.from(document.querySelectorAll('button')).find((item) => (item.textContent === ${JSON.stringify(label)} || item.getAttribute('aria-label') === ${JSON.stringify(label)})); if (!(button instanceof HTMLButtonElement) || button.disabled) return false; button.click(); return true; })()`, name);
}
// Settings > Help remains compatible with the one-step Settings Local switch (#1376 / #1382).
async function markTechnicalMode(renderer, visible, name) {
  await sidebarNavigate(renderer, SIDEBAR.settings, `${name}-settings`);
  await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')`, `${name}-settings-ready`);
  await click(renderer, '帮助', `${name}-help`);
  await waitFor(renderer, `document.querySelector('.help-developer-mode input')?.disabled===false`, `${name}-toggle-ready`);
  await assertRenderer(renderer, `(() => { const toggle=document.querySelector('.help-developer-mode input'); if(!toggle||toggle.disabled)return false; if(toggle.checked!==${JSON.stringify(visible)})toggle.click(); return true; })()`, `${name}-toggle`);
  await waitFor(renderer, `document.documentElement.dataset.technicalLayerVisible===${JSON.stringify(String(visible))}`, `${name}-mode`);
}
async function fill(renderer, selector, value, name) {
  await assertRenderer(renderer, `(() => { const input = document.querySelector(${JSON.stringify(selector)}); if (!(input instanceof HTMLInputElement)) return false; input.value=${JSON.stringify(value)}; input.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`, name);
}
const CTRL = 2;
const SHIFT = 8;
/** A chord as a keyboard sends it, with its code and virtual key (Ctrl+Z, Ctrl+Shift+Z). */
async function pressChord(renderer, key, code, virtualKey, modifiers) {
  const chord = { key, code, windowsVirtualKeyCode: virtualKey, nativeVirtualKeyCode: virtualKey, modifiers };
  await renderer.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...chord });
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', ...chord });
}
/** The caret brought into view by the editor's own keys, as an editor would at a small window: one step right and back. */
async function caretIntoView(renderer) {
  await pressChord(renderer, 'ArrowRight', 'ArrowRight', 39, 0);
  await pressChord(renderer, 'ArrowLeft', 'ArrowLeft', 37, 0);
}
/**
 * A paragraph in the engine's own geometry (wave rule, Issue #1662): its first line inside the window and inside the editor's
 * visible box, and the element under that line's middle is the paragraph — no scripted scroll in between.
 */
const paragraphInView = (blockIdJson) => `(() => { const block = window.__j05.block(${blockIdJson}); const box = document.querySelector('[data-testid="manuscript-editor"]')?.closest('.editor-window') ?? document.querySelector('[data-testid="manuscript-editor"]')?.parentElement; const rect = block?.getClientRects()[0]; const view = box?.getBoundingClientRect(); if (!rect || !view) return false; const x = rect.left + Math.min(rect.width / 2, 40), y = rect.top + Math.min(rect.height / 2, 8); return rect.top >= 0 && rect.top < innerHeight && rect.left >= 0 && rect.left < innerWidth && y >= Math.max(0, view.top) && y < Math.min(innerHeight, view.bottom) && block.contains(document.elementFromPoint(x, y)); })()`;
/** The 1-based paragraph number the service gives a block of the 标记旅程甲 manuscript. */
async function paragraphOf(renderer, blockId) {
  return renderer.evaluate(`(async () => { const work = (await window.ai7.listPriorWork()).find((entry) => entry.bookTitle === ${JSON.stringify(EXCERPT.title)}); const page = await window.ai7.getManuscriptWindowAt({ manuscriptId: work.manuscriptId, branchId: work.branchId, target: { kind: 'block', blockId: ${JSON.stringify(blockId)} } }); return page.blocks.find((block) => block.blockId === ${JSON.stringify(blockId)})?.position ?? null; })()`);
}
async function press(renderer, key, modifiers = 0) {
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', key, modifiers });
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', key, modifiers });
}
/** Enter as a keyboard sends it: only a key that carries its text activates the focused control. */
async function pressEnter(renderer) {
  const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', ...enter, text: '\r', unmodifiedText: '\r' });
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', ...enter });
}

// Everything the page needs to act like a hand on the manuscript: read a block's durable text (a
// preview's words are not the manuscript's), put a selection or a caret into it by offset, right-click
// an element the way a pointer does, and act on the floating Mark surface by its data attributes.
const PAGE_HELPERS = `(() => {
  if (window.__j05) return true;
  const editor = () => document.querySelector('[data-testid="manuscript-editor"]');
  const block = (id) => editor()?.querySelector('[data-block-id="' + id + '"]') ?? null;
  const durable = (root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => node.parentElement?.closest('[data-mark-preview], .inline-track-del') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    return nodes;
  };
  const point = (root, offset) => {
    let left = offset;
    for (const node of durable(root)) {
      if (left <= node.data.length) return [node, left];
      left -= node.data.length;
    }
    return null;
  };
  const layer = () => document.querySelector('.editorial-mark-layer');
  window.__j05 = {
    text: (id) => { const root = block(id); return root ? durable(root).map((node) => node.data).join('') : null; },
    place: (id, from, to) => {
      const root = block(id);
      if (!root) return false;
      editor().focus();
      const start = point(root, from);
      const end = point(root, to);
      if (!start || !end) return false;
      const range = document.createRange();
      range.setStart(start[0], start[1]);
      range.setEnd(end[0], end[1]);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return selection.toString().length === to - from;
    },
    rightClick: (element, atRightEdge = false) => {
      if (!(element instanceof HTMLElement)) return false;
      const rect = element.getBoundingClientRect();
      const init = { bubbles: true, cancelable: true, button: 2, buttons: 2, clientX: atRightEdge ? rect.right - 4 : rect.left + Math.min(10, rect.width / 2), clientY: rect.top + Math.min(24, rect.height / 2) };
      element.dispatchEvent(new MouseEvent('mousedown', init));
      element.dispatchEvent(new MouseEvent('mouseup', { ...init, buttons: 0 }));
      element.dispatchEvent(new MouseEvent('contextmenu', { ...init, buttons: 0 }));
      return true;
    },
    block,
    mark: (kind, id) => Array.from(block(id)?.querySelectorAll('.editorial-mark[data-mark-kind="' + kind + '"]') ?? []),
    markText: (kind, id) => window.__j05.mark(kind, id).map((node) => durable(node).map((part) => part.data).join('')).join(''),
    menu: () => document.querySelector('.editorial-mark-menu-layer [data-mark-menu]'),
    item: (action) => document.querySelector('.editorial-mark-menu-layer [data-mark-menu] [data-mark-action="' + action + '"]'),
    card: () => layer()?.querySelector('[data-mark-card]') ?? null,
    composer: () => layer()?.querySelector('[data-mark-composer]') ?? null,
    act: (action) => {
      const control = layer()?.querySelector('[data-mark-card] [data-mark-action="' + action + '"], [data-mark-composer] [data-mark-action="' + action + '"]');
      if (!(control instanceof HTMLButtonElement) || control.disabled) return false;
      const more = control.closest('details.editorial-mark-more');
      if (more && !more.open) more.open = true;
      control.click();
      return true;
    },
    write: (field, value) => {
      const input = layer()?.querySelector('[data-mark-field="' + field + '"]');
      if (!(input instanceof HTMLTextAreaElement)) return false;
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    },
    status: () => document.querySelector('#persistence-status')?.textContent ?? '',
    notice: () => document.querySelector('[data-toast]')?.textContent ?? '',
  };
  return true;
})()`;

async function importAndOpen(renderer, title) {
  await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'import-landing');
  await assertRenderer(renderer, SIDEBAR_LIBRARY_READY, 'sidebar-library-entry');
  await click(renderer, '导入稿件', 'import-start');
  await waitFor(renderer, `document.querySelector('[data-import-target-choices]')`, 'import-target');
  await chooseImportTarget(renderer, waitFor, 'new-book', 'import-target-select');
  await assertRenderer(renderer, `(() => { const radio=document.querySelector('input[aria-label="作为首份稿件导入"]'); if (!(radio instanceof HTMLInputElement)) return false; radio.click(); return radio.checked; })()`, 'import-relationship-select');
  await fill(renderer, '#book-title', title, 'import-title');
  await click(renderer, '查看导入详情', 'import-review');
  await waitFor(renderer, `document.querySelector('[data-screen="review"]')`, 'import-review-ready');
  await click(renderer, '新建图书并导入稿件', 'import-commit');
  await waitFor(renderer, IMPORT_LANDING, 'import-committed', 180_000);
  await waitFor(renderer, `document.documentElement.dataset.ai7ImportCompletionAcknowledged === 'true'`, 'import-acknowledged', 180_000);
  await waitFor(renderer, `document.querySelector('[data-screen="editor"]') && document.querySelector('[data-testid="manuscript-editor"] > [data-block-id]')`, 'import-editor');
  // J-14 dark pass (#935): 深色 through 设置 › 外观, this screen checked, then 跟随系统 again; back through the sidebar.
  await runJ14DarkPass({ renderer, journey: 'J-05', at, representative: '#screen[data-screen="editor"] .editor-window', returnTo: SIDEBAR.section('manuscript') });
  await waitFor(renderer, `document.querySelector('[data-screen="editor"]') && document.querySelector('[data-testid="manuscript-editor"] > [data-block-id]')`, 'import-editor-after-dark-pass');
}

/** Wait until nothing typed is waiting for the journal, and no mark command is in flight. */
async function selectInlineRevision(renderer, name) {
  // A pending window restoration can replace a programmatic range before the editor reads it.
  // Retry placement until the actual editor selection acknowledges the requested range.
  await waitFor(renderer, `(() => { const value=document.querySelector('[data-testid="manuscript-editor"]')?.dataset.selectionSnapshot; if(!value)return false; const selection=JSON.parse(value); if(selection.anchor.blockId===window.__j05RevBlock && selection.head.blockId===window.__j05RevBlock && selection.anchor.grapheme===4 && selection.head.grapheme===8)return true; window.__j05.place(window.__j05RevBlock,4,8); return false; })()`, `${name}-editor-selection`);
}

async function settled(renderer, name) {
  await waitFor(renderer, `document.querySelector('[data-editor-persistence]')?.dataset.editorPersistence === 'confirmed' && document.documentElement.dataset.ai7CloseRisk !== 'true'`, name);
}

/**
 * Open a menu with the pointer. The editor reads a selection a tick after the page sets it, and a slow
 * runner makes that tick long, so the menu is asked for again until it shows what was prepared.
 */
async function rightClickUntil(renderer, prepare, target, ready, name) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    await assertRenderer(renderer, prepare, `${name}-prepare`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 80));
    await assertRenderer(renderer, `window.__j05.rightClick(${target})`, `${name}-right-click`);
    if (await renderer.evaluate(`Boolean(${ready})`)) return;
    await press(renderer, 'Escape');
    await new Promise((resolveWait) => setTimeout(resolveWait, 120));
  }
  throw journeyCheckFailure('J-05', name);
}

async function openSelectionMenu(renderer, blockId, from, to, name) {
  await rightClickUntil(
    renderer,
    `window.__j05.place(${JSON.stringify(blockId)}, ${from}, ${to})`,
    `window.__j05.block(${JSON.stringify(blockId)})`,
    `window.__j05.menu()?.dataset.markMenu === 'selection' && window.__j05.menu().textContent.includes('已选 ${to - from} 字')`,
    name,
  );
}

async function chooseMenuItem(renderer, action, name) {
  await assertRenderer(renderer, `(() => { const item = window.__j05.item(${JSON.stringify(action)}); if (!(item instanceof HTMLButtonElement) || item.disabled) return false; item.click(); return true; })()`, name);
}

/**
 * A pointer puts the caret down before its click arrives, and the editor reads that caret a tick
 * later; a click made by the page is asked again until the editor has.
 */
async function openMarkCard(renderer, kind, blockId, name) {
  const deadline = Date.now() + 20_000;
  // ✎ 已改 (Issue #1411): a click on applied words brings their card forward in the 批注栏, so an applied mark's floating card opens
  // from the mark's own menu (打开修改建议), as a reader without a pointer would.
  while (Date.now() < deadline && await renderer.evaluate(`(() => { const mark = window.__j05.mark(${JSON.stringify(kind)}, ${JSON.stringify(blockId)})[0]; return mark?.dataset.markStatus === 'applied' && mark.dataset.markAnchor === 'exact'; })()`)) {
    await assertRenderer(renderer, `window.__j05.place(${JSON.stringify(blockId)}, 0, 0)`, `${name}-caret`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 80));
    await assertRenderer(renderer, `window.__j05.rightClick(window.__j05.mark(${JSON.stringify(kind)}, ${JSON.stringify(blockId)})[0])`, `${name}-menu`);
    const menu = Date.now() + 1_500;
    while (Date.now() < menu && !(await renderer.evaluate(`window.__j05.menu()?.dataset.markMenu === 'mark' && window.__j05.item('open-card')?.disabled === false`))) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 50));
    }
    await renderer.evaluate(`window.__j05.item('open-card')?.click()`);
    const settle = Date.now() + 1_500;
    while (Date.now() < settle) {
      if (await renderer.evaluate(`window.__j05.card()?.dataset.markKind === ${JSON.stringify(kind)}`)) return;
      await new Promise((resolveWait) => setTimeout(resolveWait, 50));
    }
  }
  while (Date.now() < deadline) {
    await assertRenderer(renderer, `window.__j05.mark(${JSON.stringify(kind)}, ${JSON.stringify(blockId)}).length > 0 && window.__j05.place(${JSON.stringify(blockId)}, 0, 0)`, `${name}-caret`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 80));
    await assertRenderer(renderer, `window.__j05.mark(${JSON.stringify(kind)}, ${JSON.stringify(blockId)})[0].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })) || true`, `${name}-click`);
    const settle = Date.now() + 1_500;
    while (Date.now() < settle) {
      if (await renderer.evaluate(`window.__j05.card()?.dataset.markKind === ${JSON.stringify(kind)}`)) return;
      await new Promise((resolveWait) => setTimeout(resolveWait, 50));
    }
  }
  throw journeyCheckFailure('J-05', `${name}-card`);
}

async function openMarkMenu(renderer, kind, blockId, name) {
  await rightClickUntil(
    renderer,
    `window.__j05.place(${JSON.stringify(blockId)}, 0, 0)`,
    `window.__j05.mark(${JSON.stringify(kind)}, ${JSON.stringify(blockId)})[0]`,
    `window.__j05.menu()?.dataset.markMenu === 'mark'`,
    name,
  );
}

async function main() {
  parseJourney();
  let loopback;
  let loopbackAcquisition;
  let runRoot;
  let runRootAcquisition;
  let browser;
  let browserAcquisition;
  let tempParent;
  let journeyCompleted = false;
  let fastCredentialSaved = false;
  let fastCredentialReference;
  let fastDataRoot;
  let fastExecutable;
  const closeOwnedBrowser = async () => {
    const ownedBrowser = browser ?? (browserAcquisition === undefined ? undefined : await browserAcquisition.catch(() => undefined));
    await ownedBrowser?.close().catch(() => undefined);
    browser = undefined;
  };
  const cancellation = installJourneyCancellationCleanup(async () => {
    await closeOwnedBrowser();
    if (fastCredentialSaved && fastDataRoot !== undefined && runRoot !== undefined) {
      const recovered = fastCredentialReference === undefined ? await recoverSyntheticCredentialCleanupState('J-05', fastDataRoot, runRoot)
        : { kind: 'reference', credentialReference: fastCredentialReference };
      if (recovered.kind === 'reference') await removeSyntheticCredentialWithElectron('J-05', fastExecutable, productEnvironment(fastExecutable), recovered.credentialReference);
    }
    const ownedLoopback = loopback ?? (loopbackAcquisition === undefined ? undefined : await loopbackAcquisition.catch(() => undefined));
    await ownedLoopback?.close().catch(() => undefined);
    loopback = undefined;
    const ownedRoot = runRoot ?? (runRootAcquisition === undefined ? undefined : await runRootAcquisition.catch(() => undefined));
    if (ownedRoot !== undefined) {
      requireJourney(tempParent !== undefined && dirname(ownedRoot) === tempParent && basename(ownedRoot).startsWith('ai7-j05-e2e-') && (await realpath(ownedRoot)) === ownedRoot, 'cleanup-target');
      await awaitRunRootReleased('J-05', ownedRoot);
      await rm(ownedRoot, { recursive: true, force: true });
      runRoot = undefined;
    }
  }, closeOwnedBrowser);
  try {
    at('controller-loopback-sentinel');
    cancellation.throwIfRequested();
    loopbackAcquisition = createLoopbackSentinel();
    loopback = await loopbackAcquisition;
    cancellation.throwIfRequested();
    at('controller-imports');
    const denial = resolve(ROOT, 'dist', 'shared', 'network-denial.mjs');
    requireJourney(existsSync(denial), 'controller-network-denial-carrier');
    (await import(pathToFileURL(denial).href)).installNodeNetworkDenial();
    ({ electronExecutable } = await import('../tools/electron-runtime.mjs'));
    const { createCanonicalExternalDataRoot, ensureCanonicalDataDirectory } = await import(pathToFileURL(resolve(ROOT, 'dist', 'shared', 'data-root.mjs')).href);
    const { chromium } = await import('playwright-core');
    tempParent = await realpath(tmpdir());
    const checkout = await realpath(ROOT);
    requireJourney(!inside(checkout, tempParent) && !inside(tempParent, checkout), 'temp-boundary');
    cancellation.throwIfRequested();
    runRootAcquisition = mkdtemp(join(tempParent, 'ai7-j05-e2e-'));
    runRoot = await runRootAcquisition;
    cancellation.throwIfRequested();
    requireJourney(dirname(runRoot) === tempParent && basename(runRoot).startsWith('ai7-j05-e2e-'), 'temp-root');
    const inputs = resolve(runRoot, 'composed-inputs');
    await mkdir(inputs);
    const manuscript = resolve(inputs, 'marks.docx');
    await composeAdmittedDocx(manuscript, EXCERPT);
    const metadata = await lstat(manuscript);
    requireJourney(metadata.isFile() && !metadata.isSymbolicLink() && metadata.size > 1_000, 'fixture-composed');
    const dataRoot = await createCanonicalExternalDataRoot(resolve(runRoot, 'data'), checkout);
    const shellRoot = await ensureCanonicalDataDirectory(dataRoot, 'shell');
    const executable = electronExecutable();
    fastDataRoot = dataRoot; fastExecutable = executable;
    const launch = async ({ picker, loseFirstApplyAcknowledgement = false } = {}) => {
      const args = [
        '--disable-background-networking', '--disable-component-update', '--disable-default-apps', '--disable-domain-reliability',
        '--disable-sync', '--metrics-recording-only', '--no-first-run', '--remote-debugging-pipe', `--user-data-dir=${shellRoot}`,
        resolve(ROOT, 'dist', 'main', 'index.cjs'), '--data-root', dataRoot, '--launcher-pid', String(process.pid),
      ];
      if (picker) args.push('--j05-picker-path', picker);
      if (loseFirstApplyAcknowledgement) args.push('--j05-apply-control', 'lose-first-acknowledgement');
      requireJourney(!args.some((argument) => /--inspect|--remote-debugging-port|^https?:|^wss?:/i.test(argument)), 'pipe-only-product-transport');
      cancellation.throwIfRequested();
      browserAcquisition = chromium.launch({ executablePath: executable, headless: false, ignoreDefaultArgs: true, args, env: productEnvironment(executable), timeout: 60_000 });
      browser = await browserAcquisition;
      attachProductOutput('J-05', browser, 'launch');
      cancellation.throwIfRequested();
      return attachRenderer(browser);
    };
    const close = async () => { await browser.close(); browser = undefined; };

    at('import-and-open');
    let renderer = await launch({ picker: manuscript });
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady === 'true'`, 'product-ready');
    await renderer.send('Page.setBypassCSP', { enabled: true });
    try {
      const fetchRejected = await renderer.evaluate(`(async()=>{try{await fetch(${JSON.stringify(loopback.url)});return false}catch{return true}})()`);
      requireJourney(fetchRejected === true && loopback.healthy() && loopback.observedRequests() === 0, 'renderer-network-denial');
    } finally {
      await renderer.send('Page.setBypassCSP', { enabled: false });
    }
    await loopback.close();
    at('selected-fast-text-scope-refusal');
    const fastSecret = randomBytes(48).toString('base64url');
    fastCredentialSaved = true;
    fastCredentialReference = await renderer.evaluate(`window.ai7.saveModelServiceCredential({connectionName:'J05 selected Fast',secret:${JSON.stringify(fastSecret)}}).then(settings=>settings.routeChoice.routes.find(route=>route.route==='deepseek-open-platform')?.connection?.credentialReference)`);
    requireJourney(typeof fastCredentialReference==='string','dispatch-placeholder-reference');
    await renderer.evaluate(`window.ai7.selectFastRoleModel({route:'deepseek-open-platform',modelId:'deepseek-flash'})`);
    // Reuse J-12's product-authored catalogue choice; the placeholder credential remains the existing cleanup owner's.
    await markTechnicalMode(renderer, true, 'dispatch-catalogue');
    await sidebarNavigate(renderer, SIDEBAR.settings, 'dispatch-catalogue-settings');
    await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')`, 'dispatch-catalogue-settings-ready');
    await waitFor(renderer, `document.querySelector('[data-custom-model-id]')`, 'dispatch-catalogue-field');
    await fill(renderer, '[data-custom-model-id]', 'j05-dispatch-alternative', 'dispatch-catalogue-alternative');
    await assertRenderer(renderer, `(() => {const button=document.querySelector('[data-action="select-main-role-model"]');if(!(button instanceof HTMLButtonElement)||button.disabled)return false;button.click();return true;})()`, 'dispatch-catalogue-save');
    await waitFor(renderer, `window.ai7.getModelServiceSettings().then(settings=>settings.roles.find(role=>role.roleId==='main-editorial')?.binding?.modelId==='j05-dispatch-alternative')`, 'dispatch-catalogue-ready');
    // #1379 explicitly exercises the ordinary card branch.
    await markTechnicalMode(renderer, false, 'mark-ordinary');
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'mark-ordinary-library');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'mark-ordinary-library-ready');
    await importAndOpen(renderer, EXCERPT.title);
    await assertRenderer(renderer, PAGE_HELPERS, 'page-helpers');
    at('selected-fast-text-scope-refusal');
    // The selected Fast binding remains in Settings; the Book header keeps its title and processing indication.
    await renderer.evaluate(`window.ai7.getModelServiceSettings().then((settings)=>{
      const role=settings.roles.find((item)=>item.roleId==='fast-interaction');
      window.__j05FastSelected=role.binding.providerId==='deepseek-open-platform' && role.connection.fastSelected===true;
    })`);
    requireJourney(await renderer.evaluate(`Boolean(window.__j05FastSelected)`), 'selected-fast-exact-recorded-choice');
    await assertRenderer(renderer, `document.querySelector('#context-title')?.textContent===${JSON.stringify(EXCERPT.title)} && document.querySelector('#processing-indicator')?.textContent==='本地处理' && !document.querySelector('#context-header').textContent.includes('模型') && !document.querySelector('#context-header').textContent.includes('deepseek-flash')`, 'book-header-title-and-processing');
    requireJourney(await renderer.evaluate(`window.ai7.listPriorWork().then(async (work)=>{
      const book=work.find((item)=>item.bookTitle===${JSON.stringify(EXCERPT.title)});
      const routes=await window.ai7.inspectFastInteractionRoutes({bookId:book.bookId});
      return JSON.stringify(routes).includes('当前运行范围未允许');
    })`), 'selected-fast-ci-text-task-refused');
    await sidebarNavigate(renderer, SIDEBAR.section('review'), 'dispatch-chooser-entry');
    await waitFor(renderer, `document.querySelector('[data-review-action="new-review"]')?.disabled===false`, 'dispatch-chooser-entry-ready');
    await renderer.evaluate(`window.ai7.getModelServiceSettings().then(settings=>{window.__j05RolesBefore=JSON.stringify(settings.roles)})`);
    try {
      for (const viewport of [{ width: 1280, height: 800 }, { width: 1008, height: 681 }]) {
        at(viewport.width === 1280 ? 'dispatch-chooser-wide' : 'dispatch-chooser-gate');
        await renderer.send('Emulation.setDeviceMetricsOverride', { ...viewport, deviceScaleFactor: 1, mobile: false });
        await assertRenderer(renderer, `(() => { document.querySelector('[data-review-action="new-review"]').click();return true; })()`, 'dispatch-chooser-open-sheet');
        await waitFor(renderer, `document.querySelector('dialog.review-sheet[open] .dispatch-chooser select')?.options.length>0`, 'dispatch-chooser-models-ready');
        // 0.7.9 wording follow-up (#1616): in ordinary mode the sheet names AI7's fixed fact-check document 事实核查规则, never 契约.
        await assertRenderer(renderer, `(() => { const basis=Array.from(document.querySelectorAll('dialog.review-sheet[open] .review-category-basis')).map(node=>node.textContent.trim());
          return document.documentElement.dataset.technicalLayerVisible==='false' && basis.includes('事实核查规则 · 断言列举与引文定位') && !basis.some(text=>text.includes('契约')); })()`, 'dispatch-chooser-fact-basis-words');
        const chosenLabel = await chooseDispatch(renderer, waitFor, 'dialog.review-sheet .dispatch-chooser', 'dispatch-review-pointer');
        requireJourney(chosenLabel.startsWith('模型 '), 'dispatch-chooser-choice-retained');
        await chooseDispatch(renderer, waitFor, 'dialog.review-sheet .dispatch-chooser', 'dispatch-review-reset', { reset: true });
        await waitFor(renderer, `document.querySelector('dialog.review-sheet .review-preparation-progress')?.hidden===true`, 'dispatch-chooser-reset-ready');
        requireJourney(await renderer.evaluate(`window.ai7.getModelServiceSettings().then(settings=>JSON.stringify(settings.roles)===window.__j05RolesBefore)`), 'dispatch-chooser-keeps-role-defaults');
        await assertRenderer(renderer, `(() => { document.querySelector('dialog.review-sheet [data-review-action="close-sheet"]').click();return true; })()`, 'dispatch-chooser-close-sheet');
      }
    } finally { await renderer.send('Emulation.clearDeviceMetricsOverride'); }
    await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), 'dispatch-chooser-back-to-text');
    await waitFor(renderer, `document.querySelector('[data-testid="manuscript-editor"] > [data-block-id]')`, 'dispatch-chooser-back-ready');
    await renderer.evaluate(`window.ai7.removeModelServiceCredential()`);
    fastCredentialSaved = false;
    fastCredentialReference = undefined;
    at('selection-menu-empty');

    // Two paragraphs long enough to mark, whose first 80 code units are 80 graphemes.
    const blocks = await renderer.evaluate(`(() => { const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' }); return Array.from(document.querySelectorAll('[data-testid="manuscript-editor"] > p[data-block-id]')).filter((node) => { const head = (node.textContent ?? '').slice(0, 80); return head.length === 80 && Array.from(segmenter.segment(head)).length === 80; }).slice(0, 2).map((node) => node.dataset.blockId); })()`);
    requireJourney(Array.isArray(blocks) && blocks.length === 2 && blocks.every((id) => /^blk_[0-9a-f]{24}$/.test(id)), 'markable-paragraphs');
    const [first, second] = blocks;
    await assertRenderer(renderer, `document.querySelectorAll('.editorial-mark').length === 0 && document.querySelector('.editorial-mark-layer')?.children.length === 0`, 'no-marks-at-start');
    // What the manuscript held before any mark, kept in the page so later comparisons stay booleans.
    await assertRenderer(renderer, `(() => { window.__j05Original = { first: window.__j05.text(${JSON.stringify(first)}), second: window.__j05.text(${JSON.stringify(second)}) }; return typeof window.__j05Original.first === 'string'; })()`, 'original-text-kept');

    at('selection-menu-empty');
    // With nothing selected the 编辑标记 group is absent; clipboard shortcuts keep their column and paste stays available.
    await rightClickUntil(
      renderer,
      `window.__j05.place(${JSON.stringify(first)}, 0, 0)`,
      `window.__j05.block(${JSON.stringify(first)})`,
      `window.__j05.menu()?.dataset.markMenu === 'selection' && !window.__j05.menu().querySelector('[role="group"][aria-label="编辑标记"]')`,
      'empty-menu',
    );
    await assertRenderer(renderer, `(() => { const menu = window.__j05.menu(); const groups = Array.from(menu.querySelectorAll('[role="group"]')).map((group) => group.getAttribute('aria-label')); const disabled = (action) => window.__j05.item(action)?.disabled === true; return groups.length === 2 && groups[0] === '文字处理' && groups[1] === 'AI7 任务' && !window.__j05.item('add-annotation') && !window.__j05.item('add-editor-note') && !window.__j05.item('add-change-suggestion') && !window.__j05.item('add-highlight-1') && disabled('cut') && disabled('copy') && window.__j05.item('paste')?.disabled === false && window.__j05.item('paste-plain-text')?.disabled === false && !menu.textContent.includes('先选中一段文字') && window.__j05.item('copy')?.querySelector('.menu-shortcut')?.textContent === 'Ctrl+C'; })()`, 'empty-menu-hides-mark-group');
    await press(renderer, 'Escape');
    await waitFor(renderer, `window.__j05.menu() === null && document.activeElement === document.querySelector('[data-testid="manuscript-editor"]')`, 'escape-returns-focus', 15_000);

    at('selection-menu-cross-paragraph');
    // A selection across paragraphs is one exact span (Issue #1176): a mark lives inside one paragraph, so the mark entries are
    // refused by name; the three AI entries take the span, and polish is offered inside 让 AI 修改 (#1539 I-1b).
    await rightClickUntil(
      renderer,
      `(() => { const a = window.__j05.block(${JSON.stringify(first)}); const b = window.__j05.block(${JSON.stringify(second)}); const range = document.createRange(); range.setStart(a.firstChild, 2); range.setEnd(b.firstChild, 2); document.querySelector('[data-testid="manuscript-editor"]').focus(); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); return !selection.isCollapsed; })()`,
      `window.__j05.block(${JSON.stringify(first)})`,
      `(() => { const menu = window.__j05.menu(); const enabled = (action) => window.__j05.item(action)?.disabled === false; const polish = window.__j05.item('preset-polish'); return menu?.textContent.includes('同一段落') && /已选 [0-9]+ 字 · [0-9]+ 段/u.test(menu.textContent) && window.__j05.item('add-annotation')?.disabled === true && window.__j05.item('add-change-suggestion')?.disabled === true && enabled('copy') && enabled('ask-on-selection') && enabled('task-on-selection') && polish === null && enabled('scoped-ai-edit'); })()`,
      'cross-paragraph-span',
    );
    await press(renderer, 'Escape');

    at('selection-menu-groups');
    // I-1b: the selection keeps editing, mark and lock actions; three explained AI entries lead to editing, review and dialogue.
    // Saved procedures remain behind review and polish belongs to the scoped-edit composer.
    await openSelectionMenu(renderer, first, RANGES.highlight[0], RANGES.highlight[1], 'selection-menu-open');
    await assertRenderer(renderer, `(() => { const enabled = (action) => window.__j05.item(action)?.disabled === false; const polish = window.__j05.item('preset-polish'); const waiting = polish === null && enabled('scoped-ai-edit') && window.__j05.item('preset-names') === null && window.__j05.item('preset-continuity') === null && enabled('ask-on-selection') && enabled('task-on-selection'); const labels = Array.from(window.__j05.menu().querySelectorAll('[role="menuitem"]')).map((item) => item.firstElementChild?.nextElementSibling?.textContent ?? item.firstElementChild?.textContent); const guarded = (action) => enabled(action); return enabled('quick-revise') && window.__j05.item('quick-revise').dataset.markQuickRevise === 'true' && guarded('cut') && enabled('copy') && guarded('paste') && guarded('paste-plain-text') && enabled('scoped-ai-edit') && enabled('ai-lock-selection') && enabled('add-change-suggestion') && enabled('add-annotation') && enabled('add-editor-note') && enabled('add-highlight-1') && enabled('add-highlight-3') && waiting && window.__j05.menu().querySelectorAll('[aria-label="AI7 任务"] .menu-caption small').length === 3 && !labels.includes('加入任务范围') && !labels.includes('在稿件中搜索') && document.activeElement === window.__j05.item('quick-revise'); })()`, 'selection-menu-groups');
    // #1539 I-12: three direct AI actions; saved procedures are chosen in the task composer.
    await assertRenderer(renderer, `(() => { const group = window.__j05.menu().querySelector('[aria-label="AI7 任务"]'); return JSON.stringify(Array.from(group.querySelectorAll('[role="menuitem"]')).map((item) => item.dataset.markAction)) === '["scoped-ai-edit","task-on-selection","ask-on-selection"]' && document.activeElement === window.__j05.item('quick-revise') && window.__j05.menu().querySelectorAll('[data-mark-action^="procedure:"]').length === 0; })()`, 'selection-menu-procedures-none');

    at('selection-menu-keys');
    await press(renderer, 'ArrowDown');
    await assertRenderer(renderer, `document.activeElement === window.__j05.item('cut')`, 'menu-arrow-moves');
    await press(renderer, 'End');
    await assertRenderer(renderer, `document.activeElement === window.__j05.item('ai-lock-selection')`, 'menu-end-skips-disabled');

    at('selection-menu-swatches');
    await draftKey(renderer,'Escape',27);
    await draftSelect(renderer,requireJourney,waitFor,first,RANGES.highlight[0],RANGES.highlight[1],'swatches-selection');
    await draftClick(renderer,requireJourney,waitFor,`[data-testid="manuscript-editor"] [data-block-id="${first}"]`,'swatches-real-menu','right');
    await waitFor(renderer,`window.__j05.menu()?.dataset.markMenu==='selection'`,'swatches-real-open');
    // The existing menu has a 320px scroll cap. Reach its row by real keys before measuring it.
    await draftKey(renderer,'Home',36);
    for(let step=0;step<8;step++) await draftKey(renderer,'ArrowDown',40);
    await draftKey(renderer,'ArrowUp',38);
    await draftGeometry(renderer, '[data-mark-action="add-highlight-2"]', () => assertRenderer(renderer, `(() => {const items=[1,2,3].map(color=>window.__j05.item('add-highlight-'+color)),rects=items.map(node=>node.getBoundingClientRect()),menu=window.__j05.menu().getBoundingClientRect();return rects.every(r=>Math.abs(r.top-rects[0].top)<=1&&r.left>=menu.left&&r.right<=menu.right&&r.top>=0&&r.bottom<=innerHeight&&r.left>=0&&r.right<=innerWidth)&&Array.from(window.__j05.menu().querySelector('[aria-label="AI7 任务"]').querySelectorAll('[role="menuitem"]')).map(node=>node.dataset.markAction).join('|')==='scoped-ai-edit|task-on-selection|ask-on-selection';})()`, 'selection-swatches-row'), {waitFor,name:'selection-swatches-row'});
    await assertRenderer(renderer, `document.activeElement===window.__j05.item('add-editor-note')`, 'swatches-before-yellow');
    for(const color of [1,2,3]) { await draftKey(renderer,'ArrowDown',40); await assertRenderer(renderer, `document.activeElement===window.__j05.item('add-highlight-${color}')`, 'swatches-down-order'); }
    await draftKey(renderer,'ArrowLeft',37);
    await assertRenderer(renderer, `document.activeElement===window.__j05.item('add-highlight-2')`, 'swatches-left');
    at('mark-highlight');
    await draftClick(renderer,requireJourney,waitFor,'[data-mark-action="add-highlight-2"]','highlight-choose');
    await waitFor(renderer, `window.__j05.mark('personal-highlight', ${JSON.stringify(first)}).length > 0 && window.__j05.notice().includes('已加高亮')`, 'highlight-drawn');
    await assertRenderer(renderer, `(() => { const mark = window.__j05.mark('personal-highlight', ${JSON.stringify(first)})[0]; const block = window.__j05.block(${JSON.stringify(first)}); return mark.dataset.markColor === '2' && mark.dataset.markSource === 'editor' && mark.dataset.markAnchor === 'exact' && window.__j05.markText('personal-highlight', ${JSON.stringify(first)}) === window.__j05Original.first.slice(${RANGES.highlight[0]}, ${RANGES.highlight[1]}) && block.dataset.markLine === 'personal-highlight' && getComputedStyle(block).borderLeftWidth === '3px' && getComputedStyle(mark).backgroundColor === 'rgb(255, 224, 194)' && window.__j05.text(${JSON.stringify(first)}) === window.__j05Original.first; })()`, 'highlight-exact-and-colored');
    // A highlight has no card: a click on it opens nothing.
    await assertRenderer(renderer, `window.__j05.place(${JSON.stringify(first)}, 0, 0)`, 'highlight-caret');
    await new Promise((resolveWait) => setTimeout(resolveWait, 150));
    await assertRenderer(renderer, `window.__j05.mark('personal-highlight', ${JSON.stringify(first)})[0].dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 })) || true`, 'highlight-click');
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
    await assertRenderer(renderer, `window.__j05.card() === null`, 'highlight-has-no-card');

    await markDraftKept(renderer,requireJourney,waitFor,at,first);
    at('comments-header-add');
    await draftClick(renderer,requireJourney,waitFor,'[data-edge-entry="comments"]','header-pane-open');
    await waitFor(renderer, `!document.querySelector('.manuscript-comments-pane').hidden`, 'header-pane-ready');
    await draftGeometry(renderer, '.manuscript-comments-heading', () => assertRenderer(renderer, `(() => {const row=document.querySelector('.manuscript-comments-heading'),r=row.getBoundingClientRect(),controls=Array.from(row.children),boxes=controls.map(node=>node.getBoundingClientRect()),count=row.querySelector('[data-comments-book-pending]');return count.getBoundingClientRect().width>=24&&row.offsetHeight<=35&&boxes.every((b,i)=>b.top>=r.top&&b.bottom<=r.bottom&&b.left>=r.left&&b.right<=r.right&&b.left>=0&&b.right<=innerWidth&&boxes.every((other,j)=>j===i||b.right<=other.left||b.left>=other.right));})()`, 'header-add-one-line'), {waitFor,name:'header-add-one-line'});
    await draftSelect(renderer,requireJourney,waitFor,first,0,0,'header-caret');
    await draftClick(renderer,requireJourney,waitFor,'[data-comments-add="editor-note"]','header-no-selection');
    await draftGeometry(renderer, '#persistence-status', async () => {
    await waitFor(renderer, `(() => {const status=document.querySelector('#persistence-status'),line=status?.querySelector('.status-line');if(!status||status.hidden||status.dataset.tone!=='error'||!line||line.textContent!=='先选中一段文字，再添加备注。'||window.__j05.composer())return false;const style=getComputedStyle(status),r=line.getBoundingClientRect();return style.visibility==='visible'&&Number(style.opacity)>0&&r.width>0&&r.height>0&&r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight;})()`, 'header-no-selection-reason');
    });
    // Issue #1710: the refusal stays in the bar while the note form opens over the text. The form stops above the bar, so every
    // press below is on the form's own controls (each press checks the hit at its control's centre, with no scroll made for it).
    const composerClearOfBar = async (name) => {
      try { await waitFor(renderer, `window.__j05.composer() !== null && ${statusBarClear(['[data-mark-composer]'])}`, name, 10_000); }
      catch { requireJourney(false, name, await renderer.evaluate(statusBarOverlaps(['[data-mark-composer]']))); }
    };
    await draftSelect(renderer,requireJourney,waitFor,first,RANGES.note[0],RANGES.note[1],'header-note-selection');
    await draftClick(renderer,requireJourney,waitFor,'[data-comments-add="editor-note"]','header-note-open');
    await waitFor(renderer, `document.activeElement===document.querySelector('[data-mark-composer="create-editor-note"] textarea')`, 'header-note-focused');
    await composerClearOfBar('header-note-clear-of-the-refusal');
    await draftClick(renderer,requireJourney,waitFor,'[data-mark-composer] [data-mark-quote]','header-empty-note-inside');
    await assertRenderer(renderer,`window.__j05.composer()?.dataset.markComposer==='create-editor-note'&&document.querySelector('[data-mark-composer] textarea').value===''`,'header-empty-note-kept');
    await draftClick(renderer,requireJourney,waitFor,'[data-mark-composer] textarea','header-note-field-focus');
    await draftClick(renderer,requireJourney,waitFor,'[data-mark-composer] [data-mark-action="cancel"]','header-note-cancel');
    await waitFor(renderer,`!window.__j05.composer()&&!document.querySelector('[data-mark-draft-row="editor-note"]')`,'header-note-cancelled');
    // The refusal is still there to read, and × closes it.
    await waitFor(renderer, `(() => {const status=document.querySelector('#persistence-status');return !status.hidden&&status.dataset.tone==='error'&&status.querySelector('.status-line')?.textContent==='先选中一段文字，再添加备注。';})()`, 'header-no-selection-still-said');
    await draftClick(renderer,requireJourney,waitFor,'#persistence-status .status-dismiss','header-no-selection-dismiss');
    await waitFor(renderer,`document.querySelector('#persistence-status').hidden`,'header-no-selection-dismissed');
    await draftSelect(renderer,requireJourney,waitFor,first,34,35,'header-annotation-selection');
    await draftClick(renderer,requireJourney,waitFor,'[data-comments-add="annotation"]','header-annotation-choose');
    await waitFor(renderer, `document.activeElement===document.querySelector('[data-mark-composer="create-annotation"] textarea')`, 'header-annotation-focused');
    await renderer.send('Input.insertText',{text:'公开合成栏头批注'});
    await draftKey(renderer,'Escape',27);
    await waitFor(renderer,`!window.__j05.composer()&&document.querySelectorAll('[data-mark-draft-row="annotation"]').length===1`,'header-annotation-folded');
    // Reopening must submit the kept 34–35 span, even after the live selection has moved elsewhere.
    await draftSelect(renderer,requireJourney,waitFor,first,0,0,'header-annotation-other-caret');
    await draftClick(renderer,requireJourney,waitFor,'[data-mark-draft-row="annotation"]','header-annotation-reopen');
    await waitFor(renderer,`document.activeElement===document.querySelector('[data-mark-composer="create-annotation"] textarea')`,'header-annotation-restored-focused');
    await assertRenderer(renderer,`document.querySelector('[data-mark-composer="create-annotation"] textarea')?.value==='公开合成栏头批注'`,'header-annotation-restored-words');
    // Issue #1710, the other order: the form is open when its own 添加批注 fails. The fault is armed apart from the press (the next
    // press of 添加批注 finds no identity for the new mark); the bar then appears and the form is brought back above it, words kept.
    await assertRenderer(renderer, `(() => {
      const arm = (event) => {
        if (!(event.target instanceof Element) || event.target.closest('[data-mark-composer] [data-mark-action="submit"]') === null) return;
        document.removeEventListener('click', arm, true);
        const original = Crypto.prototype.randomUUID;
        Crypto.prototype.randomUUID = function () { Crypto.prototype.randomUUID = original; throw new Error('J-05 armed fault'); };
      };
      document.addEventListener('click', arm, true);
      return true;
    })()`, 'header-annotation-fault-armed');
    await draftClick(renderer,requireJourney,waitFor,'[data-mark-composer] [data-mark-action="submit"]','header-annotation-failing-submit');
    await waitFor(renderer, `(() => {const status=document.querySelector('#persistence-status');return !status.hidden&&status.dataset.tone==='error'&&status.querySelector('.status-line')?.textContent==='标记未能添加。'&&document.documentElement.dataset.statusBar==='shown'&&document.querySelector('[data-mark-composer="create-annotation"] textarea')?.value==='公开合成栏头批注'&&window.__j05.mark('annotation',${JSON.stringify(first)}).length===0;})()`, 'header-annotation-failure-said');
    await composerClearOfBar('header-annotation-clear-of-its-failure');
    await draftClick(renderer,requireJourney,waitFor,'[data-mark-composer] textarea','header-annotation-field-again');
    await draftKey(renderer,'Tab',9);
    await waitFor(renderer,`document.activeElement===document.querySelector('[data-mark-composer] [data-mark-action="submit"]')`,'header-annotation-submit-focused');
    await draftKey(renderer,'Enter',13,2); await draftKey(renderer,'Enter',13,2);
    await waitFor(renderer, `(() => {const nodes=window.__j05.mark('annotation',${JSON.stringify(first)}),ids=[...new Set(nodes.map(node=>node.dataset.markId))];if(ids.length!==1)return false;globalThis.__headerAnnotationId=ids[0];return !window.__j05.composer();})()`, 'header-annotation-exactly-one');
    await assertRenderer(renderer, `(async()=>{const work=(await window.ai7.listPriorWork()).find(item=>item.bookId===document.querySelector('.editor-shell').dataset.bookId),page=await window.ai7.getManuscriptWindowAt({manuscriptId:work.manuscriptId,branchId:work.branchId,target:{kind:'block',blockId:${JSON.stringify(first)}}});const matches=page.marks.filter(mark=>mark.kind==='annotation'&&mark.blockId===${JSON.stringify(first)}&&mark.fromGrapheme===34&&mark.toGrapheme===35);return page.marksTruncated===false&&matches.length===1&&matches[0].markId===globalThis.__headerAnnotationId;})()`, 'header-annotation-service-once');
    await waitFor(renderer,`document.activeElement===document.querySelector('[data-testid="manuscript-editor"]')`,'header-annotation-focus-returned');
    await draftSelect(renderer,requireJourney,waitFor,first,0,0,'header-caret');
    const headerMark=await renderer.evaluate('globalThis.__headerAnnotationId');
    await draftClick(renderer,requireJourney,waitFor,`.editor-window [data-mark-id="${headerMark}"]`,'header-annotation-menu','right');
    await draftClick(renderer,requireJourney,waitFor,'[data-mark-menu="mark"] [data-mark-action="remove"]','header-annotation-remove');
    await waitFor(renderer,`window.__j05.mark('annotation',${JSON.stringify(first)}).length===0`,'header-annotation-removed');
    await draftClick(renderer,requireJourney,waitFor,'.manuscript-comments-heading [aria-label="关闭批注栏"]','header-pane-reset');
    at('mark-annotation');
    await renderer.evaluate(`(() => {globalThis.__annotationMenuPressed=false;const pressed=event=>{if(event.isTrusted&&event.target.closest?.('[data-mark-menu] [data-mark-action="add-annotation"]')){globalThis.__annotationMenuPressed=true;document.removeEventListener('click',pressed,true);}};document.addEventListener('click',pressed,true);return true;})()`);
    await draftSelect(renderer,requireJourney,waitFor,first,RANGES.annotation[0],RANGES.annotation[1],'annotation-menu-selection');
    await draftClick(renderer,requireJourney,waitFor,`[data-testid="manuscript-editor"] [data-block-id="${first}"]`,'annotation-menu','right');
    await waitFor(renderer,`window.__j05.menu()?.dataset.markMenu==='selection'`,'annotation-menu-ready');
    // Reach the kept menu action with real keys, never scripted menu scrolling.
    const annotationMenuFocused=`document.activeElement===document.querySelector('[data-mark-menu] [data-mark-action="add-annotation"]')`;
    await draftKey(renderer,'Home',36);
    for(let step=0;step<40&&!(await renderer.evaluate(annotationMenuFocused));step++)await draftKey(renderer,'ArrowDown',40);
    requireJourney(await renderer.evaluate(annotationMenuFocused),'annotation-menu-focused');
    // Passing the following item and returning avoids the browser's fractional bottom-edge scroll rounding.
    await draftKey(renderer,'ArrowDown',40); await draftKey(renderer,'ArrowUp',38);
    requireJourney(await renderer.evaluate(annotationMenuFocused),'annotation-menu-focus-returned');
    await draftClick(renderer,requireJourney,waitFor,'[data-mark-menu] [data-mark-action="add-annotation"]','annotation-choose');
    await assertRenderer(renderer,`globalThis.__annotationMenuPressed===true`,'annotation-menu-real-press');
    await waitFor(renderer, `window.__j05.composer()?.dataset.markComposer === 'create-annotation' && document.activeElement?.dataset.markField === 'body'`, 'annotation-composer');
    await assertRenderer(renderer, `window.__j05.composer().querySelector('[data-mark-quote]')?.textContent === window.__j05Original.first.slice(${RANGES.annotation[0]}, ${RANGES.annotation[1]}) && window.__j05.composer().textContent.includes('批注随稿件导出')`, 'annotation-composer-quotes-selection');
    await assertRenderer(renderer, `window.__j05.act('submit')`, 'annotation-empty-submit');
    await waitFor(renderer, `window.__j05.composer()?.querySelector('[role="alert"]')?.hidden === false && window.__j05.mark('annotation', ${JSON.stringify(first)}).length === 0`, 'annotation-empty-refused');
    await renderer.send('Input.insertText',{text:ANNOTATION_BODY});
    await draftWheelToAnchor(renderer,requireJourney,waitFor,'[data-mark-composer] [data-mark-action="submit"]','annotation-submit-place');
    await assertRenderer(renderer,`document.querySelector('[data-mark-composer] textarea')?.value===${JSON.stringify(ANNOTATION_BODY)}&&document.activeElement===document.querySelector('[data-mark-composer] textarea')`,'annotation-submit-words-focus');
    await draftClick(renderer,requireJourney,waitFor,'[data-mark-composer] [data-mark-action="submit"]','annotation-pointer-submit');
    await waitFor(renderer, `window.__j05.composer() === null && window.__j05.mark('annotation', ${JSON.stringify(first)}).length > 0`, 'annotation-drawn');
    await waitFor(renderer,`document.activeElement===document.querySelector('[data-testid="manuscript-editor"]')`,'annotation-focus-returned');
    await assertRenderer(renderer, `window.__j05.block(${JSON.stringify(first)}).dataset.markLine === 'annotation' && window.__j05.markText('annotation', ${JSON.stringify(first)}) === window.__j05Original.first.slice(${RANGES.annotation[0]}, ${RANGES.annotation[1]})`, 'annotation-line-outranks-highlight');
    await openMarkCard(renderer, 'annotation', first, 'annotation-open');
    await assertRenderer(renderer, `(() => { const card = window.__j05.card(); return card.getAttribute('role') === 'dialog' && card.querySelector('[data-mark-source]')?.dataset.markSource === 'editor' && card.querySelector('[data-mark-source]').textContent.startsWith('你 · ') && card.querySelector('[data-mark-body]')?.textContent === ${JSON.stringify(ANNOTATION_BODY)} && card.querySelector('[data-mark-state]')?.textContent === '待处理' && card.textContent.includes('批注随稿件导出') && !card.querySelector('details.technical-details')?.textContent && window.__j05.mark('annotation', ${JSON.stringify(first)})[0].classList.contains('editorial-mark-active'); })()`, 'annotation-card-decision-layer');
    // The card sits below its paragraph and keeps to the text column.
    await assertRenderer(renderer, `(() => { const card = window.__j05.card().getBoundingClientRect(); const block = window.__j05.block(${JSON.stringify(first)}).getBoundingClientRect(); return Math.abs(card.left - block.left) <= 2 && Math.abs(card.width - block.width) <= 2 && card.top >= block.bottom - 1; })()`, 'annotation-card-aligned-to-text-column');
    await assertRenderer(renderer, `(() => { const card=window.__j05.card(); return Array.from(card.querySelectorAll('[data-mark-block]')).map((block)=>block.dataset.markBlock).join('|')==='author|body|quote|more|actions' && !card.querySelector('.editorial-mark-more').open && card.querySelector('.editorial-mark-more [data-mark-action="remove"]') && !card.querySelector('[data-mark-action="reply"]').closest('details'); })()`, 'annotation-ordinary-hierarchy');
    await assertRenderer(renderer, `(() => { const more=window.__j05.card().querySelector('.editorial-mark-more'); more.open=true; return window.__j05.act('reply'); })()`, 'annotation-reply-open');
    await waitFor(renderer, `window.__j05.card()?.querySelector('[data-mark-form="reply"]')`, 'annotation-reply-form');
    await assertRenderer(renderer, `window.__j05.write('body', ${JSON.stringify(ANNOTATION_REPLY)}) && window.__j05.act('submit')`, 'annotation-reply-submit');
    await waitFor(renderer, `window.__j05.card()?.querySelector('[data-mark-region="replies"]')?.textContent.includes(${JSON.stringify(ANNOTATION_REPLY)})`, 'annotation-replied');
    await assertRenderer(renderer, `window.__j05.card().querySelector('.editorial-mark-more').open`, 'annotation-more-survives-reply');
    await assertRenderer(renderer, `window.__j05.act('resolve')`, 'annotation-resolve');
    await waitFor(renderer, `window.__j05.card()?.querySelector('[data-mark-state]')?.textContent === '已处理' && window.__j05.mark('annotation', ${JSON.stringify(first)})[0]?.dataset.markStatus === 'resolved' && window.__j05.block(${JSON.stringify(first)}).dataset.markLine === 'personal-highlight'`, 'annotation-resolved-leaves-the-margin');
    await assertRenderer(renderer, `window.__j05.act('reopen')`, 'annotation-reopen');
    await waitFor(renderer, `window.__j05.mark('annotation', ${JSON.stringify(first)})[0]?.dataset.markStatus === 'open'`, 'annotation-reopened');
    await press(renderer, 'Escape');
    await waitFor(renderer, `window.__j05.card() === null && document.querySelectorAll('.editorial-mark-active').length === 0`, 'annotation-card-closed');

    at('mark-editor-note');
    await openSelectionMenu(renderer, first, RANGES.note[0], RANGES.note[1], 'note-menu');
    await chooseMenuItem(renderer, 'add-editor-note', 'note-choose');
    await waitFor(renderer, `window.__j05.composer()?.dataset.markComposer === 'create-editor-note'`, 'note-composer');
    await assertRenderer(renderer, `window.__j05.composer().textContent.includes('不会发送给模型') && window.__j05.write('body', ${JSON.stringify(NOTE_BODY)}) && window.__j05.act('submit')`, 'note-submit');
    await waitFor(renderer, `window.__j05.mark('editor-note', ${JSON.stringify(first)}).length > 0 && window.__j05.composer() === null`, 'note-drawn');
    await openMarkCard(renderer, 'editor-note', first, 'note-open');
    await assertRenderer(renderer, `(() => { const card = window.__j05.card(); return card.querySelector('[data-mark-state]').textContent === '仅自己可见' && card.textContent.includes('默认不随稿件导出（导出时可选含备注），也不会发送给模型') && card.querySelector('[data-mark-action="resolve"]') === null && card.querySelector('[data-mark-action="reply"]') === null; })()`, 'note-is-private');
    await assertRenderer(renderer, `window.__j05.act('edit')`, 'note-edit-open');
    await waitFor(renderer, `window.__j05.card()?.querySelector('[data-mark-form="edit"] [data-mark-field="body"]')?.value === ${JSON.stringify(NOTE_BODY)}`, 'note-edit-form');
    await assertRenderer(renderer, `window.__j05.write('body', ${JSON.stringify(NOTE_EDITED)}) && window.__j05.act('submit')`, 'note-edit-submit');
    await waitFor(renderer, `window.__j05.card()?.querySelector('[data-mark-body]')?.textContent === ${JSON.stringify(NOTE_EDITED)} && window.__j05.card().querySelector('[data-mark-form]') === null`, 'note-edited');
    await press(renderer, 'Escape');

    await assertRenderer(renderer, `(async () => { const work=(await window.ai7.listPriorWork()).find((item)=>item.bookTitle===${JSON.stringify(EXCERPT.title)}); await window.ai7.updateBookPeople({bookId:work.bookId,expectedVersion:0,authors:[],editors:['卡片责编'],related:[]}); return true; })()`, 'mark-registered-editor');
    at('mark-change-suggestion');
    await openSelectionMenu(renderer, first, RANGES.suggestion[0], RANGES.suggestion[1], 'suggestion-menu');
    await chooseMenuItem(renderer, 'add-change-suggestion', 'suggestion-choose');
    await waitFor(renderer, `window.__j05.composer()?.dataset.markComposer === 'create-change-suggestion'`, 'suggestion-composer');
    await assertRenderer(renderer, `window.__j05.composer().querySelector('[data-mark-field="proposedText"]').value === window.__j05Original.first.slice(${RANGES.suggestion[0]}, ${RANGES.suggestion[1]}) && window.__j05.write('proposedText', ${JSON.stringify(SUGGESTED_TEXT)}) && window.__j05.write('rationale', ${JSON.stringify(SUGGESTED_REASON)}) && window.__j05.act('submit')`, 'suggestion-submit');
    await waitFor(renderer, `window.__j05.mark('change-suggestion', ${JSON.stringify(first)}).length > 0 && window.__j05.composer() === null`, 'suggestion-drawn');
    await assertRenderer(renderer, `window.__j05.block(${JSON.stringify(first)}).dataset.markLine === 'change-suggestion' && document.querySelector('[data-mark-preview]') === null && window.__j05.text(${JSON.stringify(first)}) === window.__j05Original.first && window.__j05.notice().includes('稿件本身未改动')`, 'suggestion-changes-no-text');
    await openMarkCard(renderer, 'change-suggestion', first, 'suggestion-open');
    // 预览 · 未应用: the replacement shows in place, labelled, while the manuscript stays the original.
    await assertRenderer(renderer, `(() => { const preview = document.querySelector('[data-mark-preview]'); const mark = window.__j05.mark('change-suggestion', ${JSON.stringify(first)})[0]; return preview?.querySelector('.editorial-mark-preview-text')?.textContent === ${JSON.stringify(SUGGESTED_TEXT)} && preview.querySelector('.editorial-mark-preview-label')?.textContent === '预览 · 未应用' && preview.contentEditable === 'false' && mark.classList.contains('editorial-mark-previewed') && getComputedStyle(mark).textDecorationLine.includes('line-through') && window.__j05.text(${JSON.stringify(first)}) === window.__j05Original.first; })()`, 'suggestion-previews-in-place');
    await assertRenderer(renderer, `(async () => { const work = (await window.ai7.listPriorWork()).find((entry) => entry.bookTitle === ${JSON.stringify(EXCERPT.title)}); const page = await window.ai7.getManuscriptWindowAt({ manuscriptId: work.manuscriptId, branchId: work.branchId, target: { kind: 'start' } }); window.__j05Journal = page.journalSequence; return page.blocks.find((block) => block.blockId === ${JSON.stringify(first)})?.text === window.__j05Original.first && page.marks.length === 4 && page.marksTruncated === false; })()`, 'suggestion-durable-text-unchanged');
    await assertRenderer(renderer, `(() => { const card = window.__j05.card(); const blocks = Array.from(card.querySelectorAll('[data-mark-block]')).map((block) => block.dataset.markBlock); const accept = card.querySelector('[data-mark-action="accept-and-apply"]'); return document.documentElement.dataset.technicalLayerVisible==='false' && blocks.join('|')==='author|original|proposed|rationale|more|actions' && card.querySelector('[data-mark-source]').textContent.startsWith('卡片责编 · ') && !card.querySelector('.editorial-mark-more').open && card.querySelector('.editorial-mark-more [data-mark-region="basis"]') && card.querySelector('.editorial-mark-more [data-mark-action="convert-annotation"]') && !accept.closest('details') && card.querySelector('[data-mark-region="content"] del')?.textContent === window.__j05Original.first.slice(${RANGES.suggestion[0]}, ${RANGES.suggestion[1]}) && card.querySelector('[data-mark-region="content"] ins')?.textContent === ${JSON.stringify(SUGGESTED_TEXT)} && card.querySelector('[data-mark-region="rationale"]').textContent.includes(${JSON.stringify(SUGGESTED_REASON)}) && accept?.disabled === false && accept.textContent === '接受并应用' && accept.classList.contains('primary') && card.querySelector('[data-mark-action="reject"]')?.disabled === false && card.querySelector('[data-mark-action="accept-with-edit"]')?.disabled === false && card.querySelector('[data-mark-decision]') === null && card.querySelector('[data-mark-state]').textContent === '待处理'; })()`, 'suggestion-card-ordinary-hierarchy');

    // A card that opens below the pane's edge is brought into view, and that scroll is the surface's own:
    // the pane does not take it for the reader reaching the window's end.
    await waitFor(renderer, `(() => { const card = window.__j05.card().getBoundingClientRect(); const pane = document.querySelector('.editor-window').getBoundingClientRect(); return (card.bottom <= pane.bottom + 2 || card.top <= pane.top + 2) && document.querySelector('[data-testid="manuscript-editor"] > [data-block-id]')?.dataset.blockId !== undefined && window.__j05.block(${JSON.stringify(first)}) !== null; })()`, 'card-brought-into-view', 10_000);

    at('rail-lanes');
    // The right edge's rail marks where the open 修改建议, 批注 and 备注 stand, each kind in its own lane; a
    // highlight carries no meaning and draws nothing there (Issue #409).
    await press(renderer, 'Escape');
    await waitFor(renderer, `(() => { const kinds = Array.from(document.querySelectorAll('.rail-marker')).map((marker) => marker.dataset.railKind + ':' + marker.dataset.railLane).sort(); return kinds.join('|') === 'annotation:2|change-suggestion:1|editor-note:3' && document.querySelector('.rail-track').dataset.railMarks === '3'; })()`, 'rail-shows-the-three-kinds', 15_000);
    await assertRenderer(renderer, `(() => { const track = document.querySelector('.rail-track'); const markers = Array.from(track.querySelectorAll('.rail-marker')); const lefts = new Set(markers.map((marker) => Math.round(marker.getBoundingClientRect().left))); const entries = Array.from(document.querySelectorAll('.edge-entries button')).map((entry) => entry.textContent + ':' + entry.disabled); return lefts.size === 3 && markers.every((marker) => marker.getAttribute('aria-label').includes('处')) && track.dataset.railAnalysed === 'false' && track.querySelectorAll('.rail-gap').length === 0 && entries.join('|') === '${legacy081 ? '导航' : '目录'}:false|分析:false|任务:false|批注:false' && document.querySelector('#manuscript-navigation-panel').hidden === true; })()`, 'rail-lanes-and-edge-entries');
    await openMarkCard(renderer, 'change-suggestion', first, 'rail-suggestion-card-again');

    at('suggestion-decisions');
    await assertRenderer(renderer, `window.__j05.act('reject')`, 'reject');
    await waitFor(renderer, `window.__j05.card()?.querySelector('[data-mark-decision]')?.dataset.markDecision === 'rejected' && document.querySelector('[data-mark-preview]') === null`, 'rejected-recorded');
    // Synchronized delta with Issue #1109 (revision 7): a decision no longer opens the reason row by itself, and the default 偶尔
    // does not ask on a first eligible decision. The editor's own 补充原因… opens the same unpressed reasons, recorded as before.
    await assertRenderer(renderer, `window.__j05.card()?.querySelector('[data-mark-reasons]') === null && window.__j05.act('reason-add')`, 'reason-add');
    await assertRenderer(renderer, `(() => { const card = window.__j05.card(); const mark = window.__j05.mark('change-suggestion', ${JSON.stringify(first)})[0]; const chips = Array.from(card.querySelectorAll('[data-mark-reason-chip]')); return card.querySelector('[data-mark-decision]').textContent === '已拒绝 · 原文保留' && mark.dataset.markStatus === 'resolved' && mark.dataset.markDisposition === 'rejected' && chips.length >= 2 && chips.every((chip) => chip.getAttribute('aria-pressed') !== 'true') && card.querySelector('[data-mark-action="reason-own"]') !== null && card.querySelector('[data-mark-action="reject"]') === null && window.__j05.block(${JSON.stringify(first)}).dataset.markLine === 'annotation'; })()`, 'rejected-keeps-original-and-offers-reasons');
    await assertRenderer(renderer, `(() => { const group = window.__j05.card().querySelector('[data-mark-reasons]'); const question = group?.querySelector('p'); return group?.getAttribute('role') === 'group' && question?.textContent.trim().length > 0 && document.getElementById(group.getAttribute('aria-labelledby')) === question; })()`, 'reason-options-labelled-by-question');
    await assertRenderer(renderer, `(() => { const chip = window.__j05.card().querySelector('[data-mark-reason-chip="方向不合适"]'); if (!chip) return false; chip.click(); return true; })()`, 'reason-chip');
    await waitFor(renderer, `window.__j05.card()?.querySelector('[data-mark-reason]')?.dataset.markReason === 'suggested' && window.__j05.card().querySelector('[data-mark-reasons]') === null`, 'reason-recorded-once');
    await assertRenderer(renderer, `window.__j05.act('withdraw')`, 'withdraw');
    await waitFor(renderer, `window.__j05.card()?.querySelector('[data-mark-decision]') === null && window.__j05.card().querySelector('[data-mark-state]').textContent === '待处理' && document.querySelector('[data-mark-preview]') !== null`, 'withdrawn-returns-to-undecided');
    await assertRenderer(renderer, `window.__j05.act('accept-with-edit')`, 'accept-with-edit-open');
    await waitFor(renderer, `window.__j05.card()?.querySelector('[data-mark-form="accept-with-edit"] [data-mark-field="proposedText"]')?.value === ${JSON.stringify(SUGGESTED_TEXT)}`, 'accept-with-edit-form');
    await assertRenderer(renderer, `window.__j05.card().querySelector('[data-mark-form] label:last-of-type span').textContent.startsWith('为什么这样改？ · 可选') && window.__j05.card().querySelector('[data-mark-form] [data-mark-action="submit"]').textContent === '接受修改后的版本并应用' && window.__j05.write('proposedText', ${JSON.stringify(ACCEPTED_TEXT)}) && window.__j05.write('reason', ${JSON.stringify(ACCEPTED_REASON)}) && window.__j05.act('submit')`, 'accept-with-edit-submit');
    await waitFor(renderer, `window.__j05.card()?.querySelector('[data-mark-application]') && window.__j05.mark('change-suggestion', ${JSON.stringify(first)})[0]?.dataset.markStatus === 'applied'`, 'accept-with-edit-applied');
    // One interaction recorded the decision and its reason, approved the Effect and wrote the text; 已应用 is said of the receipt.
    await assertRenderer(renderer, `(() => { const card = window.__j05.card(); window.__j05Original.first = window.__j05Original.first.slice(0, ${RANGES.suggestion[0]}) + ${JSON.stringify(ACCEPTED_TEXT)} + window.__j05Original.first.slice(${RANGES.suggestion[1]}); const terms = Array.from(card.querySelectorAll('[data-mark-receipt] dt')).map((term) => term.textContent); return card.querySelector('[data-mark-state]').textContent === '已接受' && card.querySelector('[data-mark-application]').textContent.startsWith('已接受 · 已写入稿件') && card.querySelector('[data-mark-reason]')?.dataset.markReason === 'reason-field' && card.querySelector('[data-mark-reason]').textContent.includes(${JSON.stringify(ACCEPTED_REASON)}) && card.querySelector('[data-mark-reasons]') === null && card.querySelector('[data-mark-region="content"] ins').textContent === ${JSON.stringify(ACCEPTED_TEXT)} && document.querySelector('[data-mark-preview]') === null && card.querySelector('[data-mark-receipt]') === null && terms.length === 0 && !/[0-9a-f]{8}-[0-9a-f-]{27}|[0-9a-f]{64}/i.test(card.textContent) && card.querySelector('[data-mark-action="reverse-revision"]')?.disabled === false && card.querySelector('[data-mark-action="prepare-reverse"]') === null && card.querySelector('[data-mark-action="accept-and-apply"]') === null && window.__j05.text(${JSON.stringify(first)}) === window.__j05Original.first && window.__j05.markText('change-suggestion', ${JSON.stringify(first)}) === ${JSON.stringify(ACCEPTED_TEXT)}; })()`, 'accepted-with-edit-is-applied-with-its-receipt');
    await assertRenderer(renderer, `(async () => { const work = (await window.ai7.listPriorWork()).find((entry) => entry.bookTitle === ${JSON.stringify(EXCERPT.title)}); const page = await window.ai7.getManuscriptWindowAt({ manuscriptId: work.manuscriptId, branchId: work.branchId, target: { kind: 'start' } }); const wrote = page.journalSequence === window.__j05Journal + 1; window.__j05Journal = page.journalSequence; return wrote && page.blocks.find((block) => block.blockId === ${JSON.stringify(first)})?.text === window.__j05Original.first; })()`, 'apply-wrote-the-manuscript-once');
    // 撤销 takes back the committed Apply as its own editor step (Issue #1654; ADR 0105 §1): the words before it stand again and
    // the status names the step. 重做 writes the edited words once more (a new governed Effect), so the stages after it see the Apply.
    await press(renderer, 'Escape');
    at('apply-undone-by-ctrl-z');
    await assertRenderer(renderer, `(() => { window.__j05AppliedText = window.__j05.text(${JSON.stringify(first)}); return window.__j05AppliedText === window.__j05Original.first; })()`, 'apply-text-before-undo');
    const firstParagraph = await paragraphOf(renderer, first);
    requireJourney(Number.isSafeInteger(firstParagraph), 'apply-undo-paragraph-known');
    await assertRenderer(renderer, `window.__j05.place(${JSON.stringify(first)}, 0, 0)`, 'apply-undo-caret');
    await caretIntoView(renderer);
    await new Promise((resolveWait) => setTimeout(resolveWait, 120));
    await waitFor(renderer, paragraphInView(JSON.stringify(first)), 'apply-undo-paragraph-in-view-before-ctrl-z', 10_000);
    await pressChord(renderer, 'z', 'KeyZ', 90, CTRL);
    const firstPlace = `（第 ${Number(firstParagraph).toLocaleString('zh-CN')} 段）`;
    await waitFor(renderer, `(window.__j05.status() + window.__j05.notice()).includes(${JSON.stringify(`已撤销：接受修改建议${firstPlace}`)}) && window.__j05.text(${JSON.stringify(first)}) !== window.__j05AppliedText && !window.__j05.text(${JSON.stringify(first)}).includes(${JSON.stringify(ACCEPTED_TEXT)}) && document.querySelector('[data-testid="manuscript-editor"]')?.parentElement?.dataset.authoritativeMutation === 'false'`, 'apply-is-undone-by-ctrl-z', 15_000);
    await waitFor(renderer, paragraphInView(JSON.stringify(first)), 'apply-undo-view-at-the-place', 10_000);
    await settled(renderer, 'apply-undo-settled');
    await waitFor(renderer, paragraphInView(JSON.stringify(first)), 'apply-redo-paragraph-in-view-before-press', 10_000);
    await pressChord(renderer, 'z', 'KeyZ', 90, CTRL | SHIFT);
    await waitFor(renderer, `(window.__j05.status() + window.__j05.notice()).includes(${JSON.stringify(`已重做：接受修改建议${firstPlace}`)}) && window.__j05.text(${JSON.stringify(first)}) === window.__j05Original.first && window.__j05.mark('change-suggestion', ${JSON.stringify(first)})[0]?.dataset.markStatus === 'applied' && document.querySelector('[data-testid="manuscript-editor"]')?.parentElement?.dataset.authoritativeMutation === 'false'`, 'apply-is-redone-by-history', 15_000);
    await settled(renderer, 'apply-redo-settled');
    // The undo and the redo are one journal entry each (each its own governed Effect); the stages after count from here.
    await assertRenderer(renderer, `(async () => { const work = (await window.ai7.listPriorWork()).find((entry) => entry.bookTitle === ${JSON.stringify(EXCERPT.title)}); const page = await window.ai7.getManuscriptWindowAt({ manuscriptId: work.manuscriptId, branchId: work.branchId, target: { kind: 'start' } }); const wrote = page.journalSequence === window.__j05Journal + 2; window.__j05Journal = page.journalSequence; return wrote; })()`, 'apply-undo-and-redo-wrote-twice');
    await openMarkCard(renderer, 'change-suggestion', first, 'applied-card-again');
    // Preserve the developer disclosure checks without assuming the whole Journey runs in that mode.
    await markTechnicalMode(renderer, true, 'mark-developer-roundtrip');
    await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), 'mark-developer-manuscript');
    await waitFor(renderer, `document.querySelector('[data-testid="manuscript-editor"]')`, 'mark-developer-editor');
    await openMarkCard(renderer, 'change-suggestion', first, 'mark-developer-card');
    await assertRenderer(renderer, `(() => { const card=window.__j05.card(); card.querySelector('.editorial-mark-more').open=true; const receipt=card.querySelector('[data-mark-receipt]'); const collection=document.querySelector('[data-technical-collection]'); return receipt!==null && (collection ? collection.open===false && receipt.hidden : receipt.open===false); })()`, 'mark-developer-more');
    await assertRenderer(renderer, `(() => { const summary = document.querySelector('[data-technical-collection] > summary') ?? window.__j05.card().querySelector('details.technical-details > summary'); if (!(summary instanceof HTMLElement)) return false; summary.click(); return true; })()`, 'technical-identities-open');
    await waitFor(renderer, `window.__j05.card().querySelector('details.technical-details dl')?.checkVisibility() === true && window.__j05.card().querySelector('[data-mark-receipt] dl')?.checkVisibility() === true`, 'technical-identities-visible');
    await assertRenderer(renderer, `(() => { const details = window.__j05.card().querySelector('details.technical-details'); const terms = Array.from(details.querySelectorAll('dt')).map((term) => term.textContent); const receiptTerms = Array.from(window.__j05.card().querySelectorAll('[data-mark-receipt] dt')).map(term => term.textContent); return terms.includes('提案修改项') && terms.includes('提案决定') && terms.includes('标记时的修订版') && ['应用（Effect）', '提案决定', '应用批准（Effect Approval）', '派发', '应用凭据（Effect Receipt）', '应用前的稿件', '应用后的稿件'].every((term) => receiptTerms.includes(term)); })()`, 'technical-identities-are-one-step-away');
    await assertRenderer(renderer, `(() => { const summary = document.querySelector('[data-technical-collection] > summary') ?? window.__j05.card().querySelector('details.technical-details > summary'); summary.click(); return true; })()`, 'technical-identities-close');
    await waitFor(renderer, `window.__j05.card().querySelector('details.technical-details dl')?.checkVisibility() === false && window.__j05.card().querySelector('[data-mark-receipt] dl')?.checkVisibility() === false`, 'technical-identities-hidden');
    await press(renderer, 'Escape');

    await markTechnicalMode(renderer, false, 'mark-ordinary-roundtrip');
    await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), 'mark-ordinary-manuscript');
    await waitFor(renderer, `document.querySelector('[data-testid="manuscript-editor"]')`, 'mark-ordinary-editor');

    at('apply-accept-and-apply');
    // 接受并应用: one click on a suggestion the editor has not decided. The text is written, the mark stands on it.
    await openSelectionMenu(renderer, second, RANGES.applied[0], RANGES.applied[1], 'apply-menu');
    await chooseMenuItem(renderer, 'add-change-suggestion', 'apply-suggestion-choose');
    await waitFor(renderer, `window.__j05.composer()?.dataset.markComposer === 'create-change-suggestion'`, 'apply-suggestion-composer');
    await assertRenderer(renderer, `window.__j05.write('proposedText', ${JSON.stringify(APPLIED_TEXT)}) && window.__j05.act('submit')`, 'apply-suggestion-submit');
    await waitFor(renderer, `window.__j05.mark('change-suggestion', ${JSON.stringify(second)}).length > 0 && window.__j05.composer() === null`, 'apply-suggestion-drawn');
    await openMarkCard(renderer, 'change-suggestion', second, 'apply-card');
    await assertRenderer(renderer, `window.__j05.act('accept-and-apply')`, 'accept-and-apply');
    await waitFor(renderer, `window.__j05.card()?.querySelector('[data-mark-application]') && window.__j05.text(${JSON.stringify(second)}) === window.__j05Original.second.slice(0, ${RANGES.applied[0]}) + ${JSON.stringify(APPLIED_TEXT)} + window.__j05Original.second.slice(${RANGES.applied[1]})`, 'accept-and-apply-wrote-the-text');
    await assertRenderer(renderer, `(() => { const card = window.__j05.card(); const mark = window.__j05.mark('change-suggestion', ${JSON.stringify(second)})[0]; return card.querySelector('[data-mark-state]').textContent === '已接受' && mark.dataset.markStatus === 'applied' && mark.dataset.markDisposition === 'accepted' && window.__j05.markText('change-suggestion', ${JSON.stringify(second)}) === ${JSON.stringify(APPLIED_TEXT)} && window.__j05.block(${JSON.stringify(second)}).dataset.markLine === 'applied' && window.__j05.block(${JSON.stringify(second)}).dataset.markRevised === 'true' && window.__j05.block(${JSON.stringify(second)}).querySelector('.editorial-mark-applied-badge') !== null && window.__j05.notice().includes('已接受这条修改建议'); })()`, 'accept-and-apply-recorded-and-receipted');
    await assertRenderer(renderer, `(async () => { const work = (await window.ai7.listPriorWork()).find((entry) => entry.bookTitle === ${JSON.stringify(EXCERPT.title)}); const page = await window.ai7.getManuscriptWindowAt({ manuscriptId: work.manuscriptId, branchId: work.branchId, target: { kind: 'start' } }); const wrote = page.journalSequence === window.__j05Journal + 1; window.__j05Journal = page.journalSequence; return wrote; })()`, 'accept-and-apply-wrote-once');

    at('apply-reverse');
    // Issue #1410 item 7: 撤销本次修改 is one click and one new Effect; no prepared second step.
    await assertRenderer(renderer, `window.__j05.text(${JSON.stringify(second)}).includes(${JSON.stringify(APPLIED_TEXT)}) && window.__j05.act('reverse-revision')`, 'reverse-one-click');
    await waitFor(renderer, `window.__j05.text(${JSON.stringify(second)}) === window.__j05Original.second && window.__j05.card()?.querySelector('[data-mark-state]')?.textContent === '待处理' && window.__j05.mark('change-suggestion', ${JSON.stringify(second)})[0]?.dataset.markStatus === 'open'`, 'reverse-wrote-the-original-back');
    await assertRenderer(renderer, `(async () => { const work = (await window.ai7.listPriorWork()).find((entry) => entry.bookTitle === ${JSON.stringify(EXCERPT.title)}); const page = await window.ai7.getManuscriptWindowAt({ manuscriptId: work.manuscriptId, branchId: work.branchId, target: { kind: 'start' } }); const wrote = page.journalSequence === window.__j05Journal + 1; window.__j05Journal = page.journalSequence; return wrote && window.__j05.card().querySelector('[data-mark-action="accept-and-apply"]')?.disabled === false && document.querySelector('[data-mark-preview]') !== null; })()`, 'reverse-is-one-new-write-and-the-suggestion-is-open-again');
    await press(renderer, 'Escape');

    at('apply-drift-refused');
    // Text typed into the words a suggestion would replace: the suggestion says 原文已变 and cannot be applied.
    await assertRenderer(renderer, `window.__j05.place(${JSON.stringify(second)}, ${RANGES.applied[0] + 2}, ${RANGES.applied[0] + 2}) && ${DIRECT_EDIT} && document.execCommand('insertText', false, ${JSON.stringify(TYPED_INSIDE)})`, 'type-inside-suggestion');
    await settled(renderer, 'drift-settled');
    await openMarkCard(renderer, 'change-suggestion', second, 'drifted-suggestion');
    await assertRenderer(renderer, `(() => { const card = window.__j05.card(); const accept = card.querySelector('[data-mark-action="accept-and-apply"]'); return card.dataset.markAnchor === 'drifted' && accept?.disabled === true && document.getElementById(accept.getAttribute('aria-describedby'))?.textContent.includes('原文已变') && card.querySelector('[data-mark-action="accept-with-edit"]')?.disabled === true && document.querySelector('[data-mark-preview]') === null; })()`, 'drifted-suggestion-cannot-be-applied');
    await press(renderer, 'Escape');
    await click(renderer, undoLabel, 'undo-drift');
    await waitFor(renderer, `window.__j05.text(${JSON.stringify(second)}) === window.__j05Original.second && window.__j05.mark('change-suggestion', ${JSON.stringify(second)}).every((mark) => mark.dataset.markAnchor === 'exact')`, 'undo-makes-the-suggestion-exact-again');
    await assertRenderer(renderer, `(async () => { const work = (await window.ai7.listPriorWork()).find((entry) => entry.bookTitle === ${JSON.stringify(EXCERPT.title)}); const page = await window.ai7.getManuscriptWindowAt({ manuscriptId: work.manuscriptId, branchId: work.branchId, target: { kind: 'start' } }); window.__j05Journal = page.journalSequence; return true; })()`, 'journal-read-after-drift');
    // The suggestion leaves the way an undecided one may: as a comment, which is then deleted.
    await openMarkCard(renderer, 'change-suggestion', second, 'retire-suggestion');
    await assertRenderer(renderer, `window.__j05.act('convert-annotation')`, 'retire-to-annotation');
    await waitFor(renderer, `window.__j05.card()?.dataset.markKind === 'annotation'`, 'retired-to-annotation');
    await assertRenderer(renderer, `window.__j05.act('remove')`, 'retire-remove');
    await waitFor(renderer, `window.__j05.card() === null && window.__j05.block(${JSON.stringify(second)}).querySelectorAll('.editorial-mark').length === 0`, 'second-paragraph-clean-before-conversions');

    at('mark-conversions');
    await openSelectionMenu(renderer, second, RANGES.second[0], RANGES.second[1], 'second-menu');
    await chooseMenuItem(renderer, 'add-highlight-1', 'second-highlight');
    await waitFor(renderer, `window.__j05.mark('personal-highlight', ${JSON.stringify(second)}).length > 0`, 'second-highlight-drawn');
    await openMarkMenu(renderer, 'personal-highlight', second, 'highlight-menu');
    await assertRenderer(renderer, `(() => { const has = (action) => window.__j05.item(action) !== null; return has('recolor-2') && has('recolor-3') && !has('recolor-1') && has('remove') && has('convert-editor-note') && has('convert-annotation') && has('convert-change-suggestion') && has('copy-marked-text') && window.__j05.item('task-on-selection')?.disabled === false; })()`, 'highlight-menu-entries');
    await chooseMenuItem(renderer, 'recolor-3', 'highlight-recolor');
    await waitFor(renderer, `window.__j05.mark('personal-highlight', ${JSON.stringify(second)})[0]?.dataset.markColor === '3'`, 'highlight-recolored');
    await openMarkMenu(renderer, 'personal-highlight', second, 'highlight-menu-again');
    await chooseMenuItem(renderer, 'convert-editor-note', 'highlight-to-note');
    await waitFor(renderer, `window.__j05.composer()?.dataset.markComposer === 'convert-editor-note'`, 'convert-note-composer');
    await assertRenderer(renderer, `window.__j05.write('body', ${JSON.stringify(CONVERTED_NOTE)}) && window.__j05.act('submit')`, 'convert-note-submit');
    await waitFor(renderer, `window.__j05.mark('editor-note', ${JSON.stringify(second)}).length > 0 && window.__j05.mark('personal-highlight', ${JSON.stringify(second)}).length === 0`, 'highlight-became-note');
    await waitFor(renderer, `window.__j05.card()?.dataset.markKind === 'editor-note' && window.__j05.card().querySelector('.editorial-mark-more [data-mark-provenance]').textContent.includes('由高亮转来')`, 'note-names-its-origin');
    await assertRenderer(renderer, `window.__j05.act('convert-annotation')`, 'note-to-annotation');
    await waitFor(renderer, `window.__j05.card()?.dataset.markKind === 'annotation' && window.__j05.card().querySelector('[data-mark-body]').textContent === ${JSON.stringify(CONVERTED_NOTE)} && window.__j05.mark('editor-note', ${JSON.stringify(second)}).length === 0`, 'note-became-annotation');
    await assertRenderer(renderer, `window.__j05.act('convert-change-suggestion')`, 'annotation-to-suggestion-open');
    await waitFor(renderer, `window.__j05.card()?.querySelector('[data-mark-form="convert-change-suggestion"] [data-mark-field="rationale"]')?.value === ${JSON.stringify(CONVERTED_NOTE)}`, 'annotation-to-suggestion-form');
    await assertRenderer(renderer, `window.__j05.write('proposedText', ${JSON.stringify(CONVERTED_SUGGESTION)}) && window.__j05.act('submit')`, 'annotation-to-suggestion-submit');
    await waitFor(renderer, `window.__j05.card()?.dataset.markKind === 'change-suggestion' && window.__j05.mark('annotation', ${JSON.stringify(second)}).length === 0`, 'annotation-became-suggestion');
    await assertRenderer(renderer, `(() => { const card = window.__j05.card(); return card.querySelector('[data-mark-region="rationale"]').textContent.includes(${JSON.stringify(CONVERTED_NOTE)}) && card.querySelector('.editorial-mark-more [data-mark-provenance]').textContent.includes('由批注转来') && window.__j05.markText('change-suggestion', ${JSON.stringify(second)}) === window.__j05Original.second.slice(${RANGES.second[0]}, ${RANGES.second[1]}) && window.__j05.text(${JSON.stringify(second)}) === window.__j05Original.second; })()`, 'conversion-keeps-the-pinned-text');
    // An undecided suggestion may go back to a comment that says what it proposed.
    await assertRenderer(renderer, `window.__j05.act('convert-annotation')`, 'suggestion-to-annotation');
    await waitFor(renderer, `window.__j05.card()?.dataset.markKind === 'annotation' && window.__j05.card().querySelector('[data-mark-body]').textContent.includes(${JSON.stringify(CONVERTED_SUGGESTION)})`, 'suggestion-became-annotation');
    await assertRenderer(renderer, `window.__j05.act('remove')`, 'annotation-remove');
    await waitFor(renderer, `window.__j05.card() === null && window.__j05.block(${JSON.stringify(second)}).querySelectorAll('.editorial-mark').length === 0 && window.__j05.block(${JSON.stringify(second)}).dataset.markLine === undefined`, 'second-paragraph-clean-again');

    at('marks-follow-edits');
    // Typing in front of four marks moves all four with their text.
    await assertRenderer(renderer, `window.__j05.place(${JSON.stringify(first)}, 0, 0) && ${DIRECT_EDIT} && document.execCommand('insertText', false, ${JSON.stringify(TYPED_BEFORE)})`, 'type-before-marks');
    await assertRenderer(renderer, `['personal-highlight', 'annotation', 'editor-note', 'change-suggestion'].every((kind, index) => window.__j05.markText(kind, ${JSON.stringify(first)}) === window.__j05Original.first.slice(...[${JSON.stringify(RANGES.highlight)}, ${JSON.stringify(RANGES.annotation)}, ${JSON.stringify(RANGES.note)}, ${JSON.stringify(RANGES.suggestion)}][index]))`, 'marks-follow-unflushed-typing');
    await settled(renderer, 'type-before-settled');
    await assertRenderer(renderer, `['personal-highlight', 'annotation', 'editor-note', 'change-suggestion'].every((kind, index) => window.__j05.markText(kind, ${JSON.stringify(first)}) === window.__j05Original.first.slice(...[${JSON.stringify(RANGES.highlight)}, ${JSON.stringify(RANGES.annotation)}, ${JSON.stringify(RANGES.note)}, ${JSON.stringify(RANGES.suggestion)}][index])) && Array.from(window.__j05.block(${JSON.stringify(first)}).querySelectorAll('.editorial-mark')).every((mark) => mark.dataset.markAnchor === 'exact')`, 'marks-follow-the-journal');
    // Typing inside the commented text: the comment stays where it was made and says 原文已变.
    await assertRenderer(renderer, `window.__j05.place(${JSON.stringify(first)}, ${RANGES.annotation[0] + TYPED_BEFORE.length + 3}, ${RANGES.annotation[0] + TYPED_BEFORE.length + 3}) && ${DIRECT_EDIT} && document.execCommand('insertText', false, ${JSON.stringify(TYPED_INSIDE)})`, 'type-inside-annotation');
    await assertRenderer(renderer, `window.__j05.mark('annotation', ${JSON.stringify(first)}).every((mark) => mark.dataset.markAnchor === 'drifted')`, 'drift-shows-before-the-journal-answers');
    await settled(renderer, 'type-inside-settled');
    await assertRenderer(renderer, `window.__j05.mark('annotation', ${JSON.stringify(first)}).every((mark) => mark.dataset.markAnchor === 'drifted') && window.__j05.mark('editor-note', ${JSON.stringify(first)}).every((mark) => mark.dataset.markAnchor === 'exact') && window.__j05.markText('editor-note', ${JSON.stringify(first)}) === window.__j05Original.first.slice(${RANGES.note[0]}, ${RANGES.note[1]})`, 'drift-is-durable-and-local');
    await openMarkCard(renderer, 'annotation', first, 'drifted-open');
    await assertRenderer(renderer, `(() => { const card = window.__j05.card(); return card.dataset.markAnchor === 'drifted' && card.querySelector('[data-mark-drifted]')?.textContent.includes('原文已变') && card.querySelector('[data-mark-drifted]').textContent.includes(window.__j05Original.first.slice(${RANGES.annotation[0]}, ${RANGES.annotation[1]})) && card.querySelector('[data-mark-state]').textContent.includes('原文已变') && card.querySelector('[data-mark-action="convert-change-suggestion"]')?.disabled === true; })()`, 'drift-is-disclosed-never-rematched');
    await press(renderer, 'Escape');
    // Undoing the change puts the commented text back, and the comment is exact on it again.
    await click(renderer, undoLabel, 'undo-inside');
    await waitFor(renderer, `window.__j05.mark('annotation', ${JSON.stringify(first)}).length > 0 && window.__j05.mark('annotation', ${JSON.stringify(first)}).every((mark) => mark.dataset.markAnchor === 'exact') && window.__j05.markText('annotation', ${JSON.stringify(first)}) === window.__j05Original.first.slice(${RANGES.annotation[0]}, ${RANGES.annotation[1]})`, 'undo-restores-the-anchor');

    at('clipboard-commands');
    // The page holds no clipboard permission; the window that owns the editor cuts and pastes.
    await assertRenderer(renderer, `navigator.clipboard.readText().then(() => false, () => true)`, 'page-has-no-clipboard-permission');
    await assertRenderer(renderer, `(() => { window.__j05Before = window.__j05.text(${JSON.stringify(second)}); return true; })()`, 'clipboard-before');
    await assertRenderer(renderer, DIRECT_EDIT, 'clipboard-direct-edit');
    await openSelectionMenu(renderer, second, 12, 16, 'cut-menu');
    await chooseMenuItem(renderer, 'cut', 'cut-choose');
    await waitFor(renderer, `window.__j05.text(${JSON.stringify(second)}) === window.__j05Before.slice(0, 12) + window.__j05Before.slice(16)`, 'cut-removed-the-selection');
    await assertRenderer(renderer, `window.__j05.place(${JSON.stringify(second)}, 12, 12)`, 'paste-caret');
    await new Promise((resolveWait) => setTimeout(resolveWait, 60));
    await assertRenderer(renderer, `window.__j05.rightClick(window.__j05.block(${JSON.stringify(second)}))`, 'paste-right-click');
    await waitFor(renderer, `window.__j05.menu()?.dataset.markMenu === 'selection'`, 'paste-menu');
    await chooseMenuItem(renderer, 'paste-plain-text', 'paste-choose');
    await waitFor(renderer, `window.__j05.text(${JSON.stringify(second)}) === window.__j05Before`, 'paste-put-it-back');
    await settled(renderer, 'clipboard-settled');

    at('j14-marks-zoom-200-reflow');
    await openMarkCard(renderer, 'change-suggestion', first, 'zoom-card');
    await renderer.send('Emulation.setDeviceMetricsOverride', { width: 640, height: 800, deviceScaleFactor: 2, mobile: false });
    await renderer.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
    await waitFor(renderer, `(() => { const card = window.__j05.card(); const pane = document.querySelector('.editor-window'); const block = window.__j05.block(${JSON.stringify(first)}).getBoundingClientRect(); const box = card.getBoundingClientRect(); return card.scrollWidth <= card.clientWidth + 2 && box.right <= pane.getBoundingClientRect().right + 2 && Math.abs(box.left - block.left) <= 2 && box.top >= block.bottom - 1 && document.documentElement.scrollWidth <= document.documentElement.clientWidth + 2; })()`, 'card-reflows-at-200', 10_000);
    // The narrow column still holds all three lanes: no marker hangs over its edge.
    await assertRenderer(renderer, `(() => { const edge = document.querySelector('.editor-edge').getBoundingClientRect(); const markers = Array.from(document.querySelectorAll('.rail-marker')); return markers.length > 0 && markers.every((marker) => { const box = marker.getBoundingClientRect(); return box.left >= edge.left && box.right <= edge.right + 0.5; }); })()`, 'rail-lanes-inside-the-narrow-column');
    await press(renderer, 'Escape');

    at('menu-stays-open-at-the-pane-edge');
    // On a narrow window a menu opened at the text column's right edge has nowhere to go but over the
    // pane's edge. It floats over the window, so it neither brings a scrollbar into the pane nor is
    // closed by the pane's own reflow — which is what closed it, the moment it opened, on hosted runners.
    // A pointer can only ask for a menu at a point that is on screen, so the paragraph is brought into
    // view first: on hosted runners the card of the step before had scrolled it above the window, and
    // the step asked for a menu up there. The step also starts from a pane at rest, so the menu is asked
    // for at the place the paragraph will stay (the pane moving on its own no longer closes the menu since
    // #745, but a menu drawn at a point the text then leaves would point at nothing), watches what happens
    // to the menu, and names what it found: a hosted runner says nothing but a stage name.
    await assertRenderer(renderer, `(() => { window.__j05.block(${JSON.stringify(first)}).scrollIntoView({ block: 'start' }); return true; })()`, 'edge-paragraph-into-view');
    await renderer.evaluate(`new Promise((resolve) => { const pane = document.querySelector('.editor-window'); let last = pane.scrollTop; let quiet = 0; const tick = () => { if (pane.scrollTop !== last) { last = pane.scrollTop; quiet = 0; } else quiet += 1; if (quiet >= 10) resolve(true); else requestAnimationFrame(tick); }; requestAnimationFrame(tick); })`);
    await assertRenderer(renderer, `window.__j05.place(${JSON.stringify(first)}, 0, 0)`, 'edge-caret');
    await new Promise((resolveWait) => setTimeout(resolveWait, 120));
    const clickPoint = await renderer.evaluate(`(() => { const rect = window.__j05.block(${JSON.stringify(first)}).getBoundingClientRect(); const y = rect.top + Math.min(24, rect.height / 2); return { y: Math.round(y), height: window.innerHeight, onScreen: y >= 0 && y <= window.innerHeight }; })()`);
    if (clickPoint?.onScreen !== true) {
      at('menu-stays-open-at-the-pane-edge-click-point-off-screen');
      requireJourney(false, 'edge-click-point-on-screen', clickPoint);
    }
    await assertRenderer(renderer, `(() => { const pane = document.querySelector('.editor-window'); const layer = document.querySelector('.editorial-mark-menu-layer'); const seen = { opened: false, paneScrolled: false, windowResized: false }; const observer = new MutationObserver(() => { if (layer.querySelector('[data-mark-menu]')) seen.opened = true; }); observer.observe(layer, { childList: true, subtree: true }); const onScroll = () => { if (seen.opened) seen.paneScrolled = true; }; const onResize = () => { if (seen.opened) seen.windowResized = true; }; pane.addEventListener('scroll', onScroll, { passive: true }); window.addEventListener('resize', onResize); window.__j05Edge = { seen, stop: () => { observer.disconnect(); pane.removeEventListener('scroll', onScroll); window.removeEventListener('resize', onResize); } }; window.__j05Pane = pane.scrollWidth; return window.__j05.rightClick(window.__j05.block(${JSON.stringify(first)}), true); })()`, 'edge-right-click');
    await new Promise((resolveWait) => setTimeout(resolveWait, 400));
    const edge = await renderer.evaluate(`(() => { const { seen, stop } = window.__j05Edge; stop(); const menu = window.__j05.menu(); const box = menu?.getBoundingClientRect(); const pane = document.querySelector('.editor-window'); return { ...seen, open: menu !== null, inside: menu !== null && box.left >= 0 && box.right <= window.innerWidth && box.top >= 0, box: menu === null ? null : { left: Math.round(box.left), right: Math.round(box.right), top: Math.round(box.top), width: window.innerWidth }, paneKept: pane.scrollWidth <= window.__j05Pane, pageKept: document.documentElement.scrollWidth <= document.documentElement.clientWidth + 2 }; })()`);
    if (edge?.open !== true || edge.inside !== true || edge.paneKept !== true || edge.pageKept !== true) {
      if (edge?.opened !== true) at('menu-stays-open-at-the-pane-edge-never-opened');
      else if (edge.open !== true && edge.paneScrolled === true) at('menu-stays-open-at-the-pane-edge-closed-by-pane-scroll');
      else if (edge.open !== true && edge.windowResized === true) at('menu-stays-open-at-the-pane-edge-closed-by-window-resize');
      else if (edge.open !== true) at('menu-stays-open-at-the-pane-edge-closed-otherwise');
      else if (edge.inside !== true && edge.box.top < 0) at('menu-stays-open-at-the-pane-edge-above-the-window');
      else if (edge.inside !== true && edge.box.left < 0) at('menu-stays-open-at-the-pane-edge-left-of-the-window');
      else if (edge.inside !== true) at('menu-stays-open-at-the-pane-edge-right-of-the-window');
      else if (edge.paneKept !== true) at('menu-stays-open-at-the-pane-edge-pane-grew');
      else at('menu-stays-open-at-the-pane-edge-page-scrolls-sideways');
      requireJourney(false, 'edge-menu-open-and-inside-the-window', edge);
    }
    await press(renderer, 'Escape');
    await waitFor(renderer, `window.__j05.menu() === null`, 'edge-menu-closed', 15_000);
    await renderer.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
    await renderer.send('Emulation.clearDeviceMetricsOverride');

    at('j14-marks-forced-colors');
    await openMarkCard(renderer, 'change-suggestion', first, 'forced-colors-card');
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] });
    // Without colour, the line under the text says which kind of mark it is.
    await assertRenderer(renderer, `(() => { if (!matchMedia('(forced-colors: active)').matches) return false; const style = (kind) => getComputedStyle(window.__j05.mark(kind, ${JSON.stringify(first)})[0]); const lines = ['change-suggestion', 'annotation', 'editor-note'].map((kind) => style(kind).borderBottomStyle); return new Set(lines).size === 3 && style('personal-highlight').outlineStyle === 'solid' && getComputedStyle(window.__j05.card()).boxShadow === 'none'; })()`, 'kinds-differ-without-colour');
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'none' }] });
    await press(renderer, 'Escape');

    at('marks-keyboard-menu-open');
    // The menu is reachable without a pointer: the context-menu key on a caret inside a mark. A hosted
    // runner says nothing but a stage name, so each step names the precondition it found missing.
    const windowState = await probe(renderer, `(() => { const editor = document.querySelector('[data-testid="manuscript-editor"]'); if (window.__j05.block(${JSON.stringify(first)}) === null) return 'window-moved'; if (editor.getAttribute('aria-readonly') !== 'false') return 'editor-read-only'; return 'ready'; })()`);
    if (windowState === 'window-moved') at('marks-keyboard-menu-open-window-moved');
    else if (windowState === 'editor-read-only') at('marks-keyboard-menu-open-editor-read-only');
    requireJourney(windowState === 'ready', 'keyboard-window-ready');
    // The editor reads the caret a tick after the page places it, and a slow runner makes that tick long enough
    // for the key to find the selection the step before left: it then opens the selection menu, which never turns
    // into the note's (Issue #534). As with a pointer, the key is pressed again until the menu is the note's.
    const keyboardDeadline = Date.now() + 30_000;
    let opened = 'no-menu';
    while (Date.now() < keyboardDeadline) {
      await assertRenderer(renderer, `window.__j05.place(${JSON.stringify(first)}, ${RANGES.note[0] + TYPED_BEFORE.length + 2}, ${RANGES.note[0] + TYPED_BEFORE.length + 2})`, 'keyboard-caret-in-note');
      await new Promise((resolveWait) => setTimeout(resolveWait, 80));
      await press(renderer, 'ContextMenu');
      opened = await settle(renderer, `(() => { const menu = window.__j05.menu(); if (menu === null) return 'no-menu'; if (menu.dataset.markMenu !== 'mark') return 'selection-menu'; if (!menu.getAttribute('aria-label').startsWith('备注')) return 'other-mark'; return document.activeElement === window.__j05.item('open-card') ? 'ready' : 'unfocused'; })()`, 3_000);
      if (opened === 'ready') break;
      if (await renderer.evaluate(`window.__j05.menu() !== null`)) await press(renderer, 'Escape');
      await waitFor(renderer, `window.__j05.menu() === null`, 'keyboard-wrong-menu-closed', 15_000);
      await new Promise((resolveWait) => setTimeout(resolveWait, 120));
    }
    if (opened === 'no-menu') at('marks-keyboard-menu-open-no-menu');
    else if (opened === 'selection-menu') at('marks-keyboard-menu-open-selection-menu');
    else if (opened === 'other-mark') at('marks-keyboard-menu-open-other-mark');
    else if (opened === 'unfocused') at('marks-keyboard-menu-open-unfocused');
    requireJourney(opened === 'ready', 'keyboard-opens-the-mark-menu');

    at('marks-keyboard-menu-activate');
    await pressEnter(renderer);
    const activated = await settle(renderer, `(() => { if (window.__j05.card()?.dataset.markKind === 'editor-note') return 'ready'; return window.__j05.menu() === null ? 'no-card' : 'menu-still-open'; })()`);
    if (activated === 'menu-still-open') at('marks-keyboard-menu-activate-menu-still-open');
    else if (activated === 'no-card') at('marks-keyboard-menu-activate-no-card');
    requireJourney(activated === 'ready', 'keyboard-opens-the-card');

    at('marks-keyboard-menu-return');
    await press(renderer, 'Escape');
    const returned = await settle(renderer, `(() => { if (window.__j05.card() !== null) return 'card-still-open'; return document.activeElement === document.querySelector('[data-testid="manuscript-editor"]') ? 'ready' : 'focus-elsewhere'; })()`);
    if (returned === 'card-still-open') at('marks-keyboard-menu-return-card-still-open');
    else if (returned === 'focus-elsewhere') at('marks-keyboard-menu-return-focus-elsewhere');
    requireJourney(returned === 'ready', 'keyboard-returns-to-the-text');

    // 素玉 (Issue #1769): chosen on 外观 with the keyboard and read on this manuscript and its marks; it stays chosen across the
    // restart below and is put back to 默认 once the marks have been read again.
    at('palette-jade');
    const defaultPalette = await chooseJadeOnMarkedManuscript({ renderer, waitFor, assertRenderer });

    at('marks-settled-before-restart');
    await settled(renderer, 'before-restart-settled');
    await close();

    at('marks-survive-restart');
    renderer = await launch({ loseFirstApplyAcknowledgement: true });
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]') && document.querySelector('.recent-work-item button')`, 'restart-prior-work');
    await jadeKeptAcrossRestart({ renderer, assertRenderer });
    await assertRenderer(renderer, `(() => { document.querySelector('.recent-work-item button').click(); return true; })()`, 'restart-open');
    await waitFor(renderer, `document.querySelector('[data-screen="editor"]') && document.querySelector('[data-testid="manuscript-editor"] .editorial-mark')`, 'restart-editor-with-marks');
    await assertRenderer(renderer, PAGE_HELPERS, 'restart-page-helpers');
    await assertRenderer(renderer, `(() => { const kinds = ['personal-highlight', 'annotation', 'editor-note', 'change-suggestion']; const block = window.__j05.block(${JSON.stringify(first)}); return kinds.every((kind) => window.__j05.mark(kind, ${JSON.stringify(first)}).length > 0 && window.__j05.mark(kind, ${JSON.stringify(first)}).every((mark) => mark.dataset.markAnchor === 'exact')) && window.__j05.mark('personal-highlight', ${JSON.stringify(first)})[0].dataset.markColor === '2' && window.__j05.mark('change-suggestion', ${JSON.stringify(first)})[0].dataset.markStatus === 'applied' && block.dataset.markLine === 'annotation' && window.__j05.block(${JSON.stringify(second)}).querySelectorAll('.editorial-mark').length === 0; })()`, 'restart-marks-where-they-were');
    await openMarkCard(renderer, 'change-suggestion', first, 'restart-suggestion');
    await assertRenderer(renderer, `(() => { const card = window.__j05.card(); return card.querySelector('[data-mark-state]').textContent === '已接受' && card.querySelector('[data-mark-application]') !== null && card.querySelector('[data-mark-receipt]') === null && card.querySelector('[data-mark-reason]')?.textContent.includes(${JSON.stringify(ACCEPTED_REASON)}) && card.querySelector('[data-mark-region="content"] ins').textContent === ${JSON.stringify(ACCEPTED_TEXT)} && document.querySelector('[data-mark-preview]') === null; })()`, 'restart-applied-with-its-receipt-and-reason');
    await press(renderer, 'Escape');
    await openMarkCard(renderer, 'annotation', first, 'restart-annotation');
    await assertRenderer(renderer, `window.__j05.card().querySelector('[data-mark-region="replies"]')?.textContent.includes(${JSON.stringify(ANNOTATION_REPLY)}) && window.__j05.card().querySelector('[data-mark-body]').textContent === ${JSON.stringify(ANNOTATION_BODY)}`, 'restart-replies-kept');
    await press(renderer, 'Escape');
    at('palette-default-restored');
    await restoreDefaultPalette({ renderer, waitFor, assertRenderer, defaults: defaultPalette });

    at('apply-lost-acknowledgement');
    // This launch withholds the first Apply's acknowledgement. The Apply is committed; the surface hears
    // nothing, asks the records by the same Effect identity, and shows 已应用 — with the text written once.
    await assertRenderer(renderer, `(async () => { window.__j05Second = window.__j05.text(${JSON.stringify(second)}); const work = (await window.ai7.listPriorWork()).find((entry) => entry.bookTitle === ${JSON.stringify(EXCERPT.title)}); const page = await window.ai7.getManuscriptWindowAt({ manuscriptId: work.manuscriptId, branchId: work.branchId, target: { kind: 'start' } }); window.__j05Journal = page.journalSequence; return typeof window.__j05Second === 'string'; })()`, 'lost-ack-before');
    await openSelectionMenu(renderer, second, RANGES.applied[0], RANGES.applied[1], 'lost-ack-menu');
    await chooseMenuItem(renderer, 'add-change-suggestion', 'lost-ack-suggestion-choose');
    await waitFor(renderer, `window.__j05.composer()?.dataset.markComposer === 'create-change-suggestion'`, 'lost-ack-composer');
    await assertRenderer(renderer, `window.__j05.write('proposedText', ${JSON.stringify(LOST_ACK_TEXT)}) && window.__j05.act('submit')`, 'lost-ack-suggestion-submit');
    await waitFor(renderer, `window.__j05.mark('change-suggestion', ${JSON.stringify(second)}).length > 0 && window.__j05.composer() === null`, 'lost-ack-suggestion-drawn');
    await assertRenderer(renderer, `(async () => { const work = (await window.ai7.listPriorWork()).find((entry) => entry.bookTitle === ${JSON.stringify(EXCERPT.title)}); const page = await window.ai7.getManuscriptWindowAt({ manuscriptId: work.manuscriptId, branchId: work.branchId, target: { kind: 'start' } }); window.__j05Journal = page.journalSequence; return true; })()`, 'lost-ack-journal-before');
    await openMarkCard(renderer, 'change-suggestion', second, 'lost-ack-card');
    await assertRenderer(renderer, `(() => { window.__j05ReceiptStates = []; new MutationObserver((records) => { for (const record of records) for (const node of record.addedNodes) if (node instanceof HTMLElement) { if (node.dataset.applyReceiptState) window.__j05ReceiptStates.push(node.dataset.applyReceiptState); for (const child of node.querySelectorAll('[data-apply-receipt-state]')) window.__j05ReceiptStates.push(child.dataset.applyReceiptState); } }).observe(document.body, { childList: true, subtree: true }); return window.__j05.act('accept-and-apply'); })()`, 'lost-ack-accept-and-apply');
    await waitFor(renderer, `window.__j05.notice().includes('写入结果已从记录确认') && window.__j05.card()?.querySelector('[data-mark-application]') && window.__j05.text(${JSON.stringify(second)}) === window.__j05Second.slice(0, ${RANGES.applied[0]}) + ${JSON.stringify(LOST_ACK_TEXT)} + window.__j05Second.slice(${RANGES.applied[1]})`, 'lost-ack-answered-from-the-records');
    await assertRenderer(renderer, `(async () => { const work = (await window.ai7.listPriorWork()).find((entry) => entry.bookTitle === ${JSON.stringify(EXCERPT.title)}); const page = await window.ai7.getManuscriptWindowAt({ manuscriptId: work.manuscriptId, branchId: work.branchId, target: { kind: 'start' } }); return page.journalSequence === window.__j05Journal + 1 && window.__j05.card().querySelector('[data-mark-action="accept-and-apply"]') === null && window.__j05.card().querySelector('[data-mark-state]').textContent === '已接受'; })()`, 'lost-ack-wrote-exactly-once');
    await press(renderer, 'Escape');
    await settled(renderer, 'lost-ack-settled');

    at('apply-receipt-four-states');
    // The existing lost-ack hook commits first: unresolved is service-tested, never faked by this hook.
    await waitFor(renderer, `window.__j05ReceiptStates.includes('confirming')`, 'receipt-confirming-before-recovery');
    await openMarkCard(renderer, 'change-suggestion', second, 'receipt-recovered-card');
    await waitFor(renderer, `window.__j05.card()?.querySelector('[data-apply-receipt-state="applied"]')`, 'receipt-applied-from-record');
    await assertRenderer(renderer, `(async () => { const work = (await window.ai7.listPriorWork()).find((entry) => entry.bookTitle === ${JSON.stringify(EXCERPT.title)}); const receipt = await window.ai7.inspectApplyReceipt({ manuscriptId: work.manuscriptId, branchId: work.branchId, clientEffectId: crypto.randomUUID(), recovery: 'settled' }); return receipt.state === 'not-applied' && receipt.safeRetry; })()`, 'receipt-proven-noncommit');
    await press(renderer, 'Escape');

    at('proposal-workspace-offer');
    // Seed ordinary synthetic proposals through the existing producer-facing command; every decision uses the UI.
    const proposalBlock = await renderer.evaluate(`(async () => {
      const work = (await window.ai7.listPriorWork()).find((entry) => entry.bookTitle === ${JSON.stringify(EXCERPT.title)});
      const binding = { manuscriptId: work.manuscriptId, branchId: work.branchId };
      const page = await window.ai7.getManuscriptWindowAt({ ...binding, target: { kind: 'start' } });
      const block = page.blocks.filter((entry) => entry.kind === 'paragraph' && Array.from(new Intl.Segmenter('zh-CN', { granularity: 'grapheme' }).segment(entry.text)).length >= 10)[2];
      const words = Array.from(new Intl.Segmenter('zh-CN', { granularity: 'grapheme' }).segment(block.text), (part) => part.segment);
      for (let index = 0; index < 21; index++) await window.ai7.createEditorialMark({ ...binding, windowStartBlockId: page.blocks[0].blockId, clientMarkId: crypto.randomUUID(), baseRevisionId: page.revisionId, expectedJournalSequence: page.journalSequence, blockId: block.blockId, baseBlockDigest: block.digest, fromGrapheme: 0, toGrapheme: 2, selectedText: words.slice(0, 2).join(''), kind: 'change-suggestion', highlightColor: null, body: '', proposedText: '〔工作区合成建议〕', rationale: null });
      return block.blockId;
    })()`);
    requireJourney(typeof proposalBlock === 'string' && /^blk_[0-9a-f]{24}$/.test(proposalBlock), 'proposal-synthetic-location');
    await settled(renderer, 'proposal-before-relaunch'); await close(); renderer = await launch();
    await waitFor(renderer, `document.querySelector('.recent-work-item button')`, 'proposal-restart-recent');
    await assertRenderer(renderer, `(() => { document.querySelector('.recent-work-item button').click(); return true; })()`, 'proposal-restart-open');
    await waitFor(renderer, `document.querySelector('[data-screen="editor"]') && document.querySelector('[data-testid="manuscript-editor"] .editorial-mark')`, 'proposal-restart-editor');
    await assertRenderer(renderer, PAGE_HELPERS, 'proposal-page-helpers');
    await openMarkCard(renderer, 'change-suggestion', proposalBlock, 'proposal-offer-card');
    // One decision system on the card (ADR 0096 §3, #1177): the card opens the proposal workspace and carries no draft.
    await waitFor(renderer, `window.__j05.card()?.querySelector('[data-mark-action="proposal-workspace"]') && window.__j05.card().querySelector('[data-mark-action^="draft-"]') === null`, 'proposal-explicit-offer');
    await assertRenderer(renderer, `document.querySelector('[data-screen="editor"]') && window.__j05.act('proposal-workspace')`, 'proposal-stays-contextual-until-chosen');
    await waitFor(renderer, `document.querySelector('[data-screen="proposal-workspace"] [data-proposal-active]')`, 'proposal-workspace-active');
    await assertRenderer(renderer, `(async () => { const work = (await window.ai7.listPriorWork()).find((entry) => entry.bookTitle === ${JSON.stringify(EXCERPT.title)}); const workspace = await window.ai7.inspectProposalWorkspace({ manuscriptId: work.manuscriptId, branchId: work.branchId, resultId: null }); window.__j05WorkspaceMarkId = workspace.items.find((item) => item.blockId === ${JSON.stringify(proposalBlock)}).markId; const row = document.getElementById('windowed-' + window.__j05WorkspaceMarkId); if (!row) return false; row.click(); return true; })()`, 'proposal-activate-synthetic-change');
    await waitFor(renderer, `document.querySelector('[data-proposal-active]')?.dataset.proposalActive === window.__j05WorkspaceMarkId`, 'proposal-synthetic-active');
    // The position rail stands beside the 修改导航 list, in its own column: its track, ticks and lanes are drawn inside that column and
    // never over a row, so a row's centre is the row's own. A real press there chooses the row, and a real key goes back.
    await waitFor(renderer, `document.querySelector('.proposal-navigator > .position-rail .rail-marker') !== null`, 'proposal-rail-drawn');
    const railBeside = await renderer.evaluate(`(() => {
      const nav = document.querySelector('.proposal-navigator'), list = nav.querySelector('[role="listbox"]'), rail = nav.querySelector(':scope > .position-rail');
      const box = (node) => { const r = node.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map((value) => Math.round(value * 10) / 10); };
      const l = box(list), r = box(rail), line = box(rail.querySelector('.rail-line'));
      const drawn = Array.from(rail.querySelectorAll('.rail-line, .rail-now, .rail-tick, .rail-gap, .rail-marker'), box).filter((b) => b[2] > b[0]);
      return { position: getComputedStyle(rail).position, list: l, rail: r, line, view: [innerWidth, innerHeight], outside: drawn.filter((b) => b[0] < r[0] - 0.5 || b[2] > r[2] + 0.5).length,
        beside: r[2] > r[0] && r[0] >= l[2] - 0.5 && r[2] <= innerWidth && Math.abs(r[1] - l[1]) < 1 && Math.abs(r[3] - l[3]) < 1 && Math.abs(line[1] - r[1]) < 1 && Math.abs(line[3] - r[3]) < 1 };
    })()`);
    if (!(railBeside?.position === 'relative' && railBeside.beside === true && railBeside.outside === 0)) console.error('J-05/proposal-rail-beside-the-list/diagnostic', JSON.stringify(railBeside));
    requireJourney(railBeside?.position === 'relative' && railBeside.beside === true && railBeside.outside === 0, 'proposal-rail-beside-the-list', railBeside);
    const navigatorRows = await renderer.evaluate(`(() => {
      const rows = Array.from(document.querySelectorAll('.proposal-navigator [data-windowed-index]')), active = rows.find((row) => row.getAttribute('aria-selected') === 'true');
      const index = Number(active?.dataset.windowedIndex), next = rows.find((row) => Number(row.dataset.windowedIndex) === index + 1), previous = rows.find((row) => Number(row.dataset.windowedIndex) === index - 1);
      return active ? { active: active.id, other: (next ?? previous)?.id ?? null, back: next ? 'ArrowUp' : 'ArrowDown' } : null;
    })()`);
    requireJourney(typeof navigatorRows?.other === 'string' && navigatorRows.active === 'windowed-' + await renderer.evaluate('window.__j05WorkspaceMarkId'), 'proposal-navigator-rows', navigatorRows);
    await pointerClick(renderer, waitFor, `[id="${navigatorRows.other}"]`, 'proposal-row-press', { scroll: false });
    await waitFor(renderer, `'windowed-' + document.querySelector('[data-proposal-active]')?.dataset.proposalActive === ${JSON.stringify(navigatorRows.other)} && document.getElementById(${JSON.stringify(navigatorRows.other)})?.getAttribute('aria-selected') === 'true'`, 'proposal-row-press-chooses-the-row');
    await press(renderer, navigatorRows.back);
    await waitFor(renderer, `document.querySelector('[data-proposal-active]')?.dataset.proposalActive === window.__j05WorkspaceMarkId && document.querySelector('.proposal-workspace').getAttribute('aria-busy') === 'false'`, 'proposal-row-key-returns');
    await click(renderer, '并排对比', 'proposal-side-by-side');
    await waitFor(renderer, `document.querySelector('[data-comparison-mode="side-by-side"]')`, 'proposal-comparison-mode');
    await assertRenderer(renderer, `(() => { const root = document.querySelector('[data-screen="proposal-workspace"]'); window.__j05ProposalBinding = null; return root.querySelectorAll('[data-windowed-index]').length <= 14 && root.textContent.includes('原文') && root.textContent.includes('当前稿件') && !root.textContent.includes('当前权威稿件') && root.textContent.includes('修改建议（未应用）'); })()`, 'proposal-bounded-labeled-comparison');

    at('proposal-decision-draft-batch');
    await assertRenderer(renderer, `(() => { const root = document.querySelector('[data-screen="proposal-workspace"]'); document.getElementById('windowed-' + window.__j05WorkspaceMarkId).querySelector('input').click(); root.querySelector('[data-proposal-action="batch-selection-deferred"]').click(); return true; })()`, 'proposal-preview-batch');
    // Issue #1410 item 8: the batch draft is saved at once, with 撤销上次草稿处理 beside it.
    await waitFor(renderer, `document.querySelector('[data-proposal-action="draft-undo"]') && document.querySelector('.proposal-navigator').textContent.includes('暂不决定') && document.querySelector('section.proposal-batch-outcome')?.textContent.includes('已保存 1 项草稿；稿件未发生变化。') && document.querySelector('.proposal-workspace').getAttribute('aria-busy') === 'false'`, 'proposal-draft-saved');
    await click(renderer, '撤销上次草稿处理', 'proposal-draft-undo');
    await waitFor(renderer, `!document.querySelector('[data-proposal-action="draft-undo"]') && document.querySelector('.proposal-workspace').getAttribute('aria-busy') === 'false'`, 'proposal-undo-saved');
    await assertRenderer(renderer, `(() => { document.querySelector('[data-proposal-action="draft-deferred"]').click(); return true; })()`, 'proposal-save-deferred');
    await waitFor(renderer, `document.querySelector('.proposal-navigator').textContent.includes('暂不决定') && document.querySelector('.proposal-workspace').getAttribute('aria-busy') === 'false'`, 'proposal-deferred-saved');

    at('proposal-decision-record');
    // One 应用已采纳修改 records the decisions and applies what was accepted; a deferred draft applies nothing.
    await assertRenderer(renderer, `(() => { const button = document.querySelector('[data-proposal-action="apply-accepted"]'); if (!(button instanceof HTMLButtonElement) || button.disabled || button.textContent !== '应用已采纳修改') return false; button.click(); return true; })()`, 'proposal-apply-accepted');
    await waitFor(renderer, `document.querySelector('[data-screen="proposal-workspace"]').textContent.includes('决定已记录；没有可应用的已采纳修改，稿件未发生变化。')`, 'proposal-recorded-nothing-applied');
    await click(renderer, '返回稿件', 'proposal-return');
    await waitFor(renderer, `document.querySelector('[data-screen="editor"]')`, 'proposal-back-to-manuscript');
    await settled(renderer, 'proposal-settled');

    // Issue #1175 (ADR 0096 §1): Enter at the caret splits a paragraph and Backspace at a paragraph's start merges it back, each
    // one journal entry shown at once; an Apply between them is an editor step of its own, which Ctrl+Z takes back first (#1654).
    at('structure-split');
    const structural = await renderer.evaluate(`(() => { const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' }); const clean = Array.from(document.querySelectorAll('[data-testid="manuscript-editor"] > p[data-block-id]')).filter((node) => ![${JSON.stringify(first)}, ${JSON.stringify(second)}].includes(node.dataset.blockId) && node.querySelectorAll('.editorial-mark').length === 0 && Array.from(segmenter.segment((node.textContent ?? '').slice(0, 24))).length === 24); return clean.length >= 2 ? [clean[0].dataset.blockId, clean[1].dataset.blockId] : null; })()`);
    requireJourney(Array.isArray(structural) && structural.every((id) => /^blk_[0-9a-f]{24}$/.test(id)), 'structure-paragraphs');
    const [splitBlock, appliedBlock] = structural;
    await assertRenderer(renderer, `(async () => { window.__j05Structure = { split: window.__j05.text(${JSON.stringify(splitBlock)}), applied: window.__j05.text(${JSON.stringify(appliedBlock)}) }; const work = (await window.ai7.listPriorWork()).find((entry) => entry.bookTitle === ${JSON.stringify(EXCERPT.title)}); window.__j05Journal = (await window.ai7.getManuscriptWindowAt({ manuscriptId: work.manuscriptId, branchId: work.branchId, target: { kind: 'start' } })).journalSequence; return typeof window.__j05Structure.split === 'string'; })()`, 'structure-original-kept');
    // Enter and Backspace split and merge paragraphs in 自由直接编辑 only (Issue #1411).
    await assertRenderer(renderer, DIRECT_EDIT, 'structure-direct-edit');
    await assertRenderer(renderer, `window.__j05.place(${JSON.stringify(splitBlock)}, ${STRUCTURE_SPLIT_AT}, ${STRUCTURE_SPLIT_AT})`, 'structure-caret');
    await new Promise((resolveWait) => setTimeout(resolveWait, 120));
    await pressEnter(renderer);
    await waitFor(renderer, `(() => { const next = window.__j05.block(${JSON.stringify(splitBlock)})?.nextElementSibling; window.__j05Split = next?.dataset.blockId; return next?.tagName === 'P' && window.__j05Split !== ${JSON.stringify(splitBlock)} && window.__j05.text(${JSON.stringify(splitBlock)}) === window.__j05Structure.split.slice(0, ${STRUCTURE_SPLIT_AT}) && window.__j05.text(window.__j05Split) === window.__j05Structure.split.slice(${STRUCTURE_SPLIT_AT}); })()`, 'split-shown-at-once', 10_000);
    await settled(renderer, 'split-settled');
    await assertRenderer(renderer, `(async () => { const work = (await window.ai7.listPriorWork()).find((entry) => entry.bookTitle === ${JSON.stringify(EXCERPT.title)}); const page = await window.ai7.getManuscriptWindowAt({ manuscriptId: work.manuscriptId, branchId: work.branchId, target: { kind: 'block', blockId: ${JSON.stringify(splitBlock)} } }); const at = page.blocks.findIndex((block) => block.blockId === ${JSON.stringify(splitBlock)}); const wrote = page.journalSequence === window.__j05Journal + 1 && page.blocks[at + 1]?.blockId === window.__j05Split && page.blocks[at + 1].kind === 'paragraph'; window.__j05Journal = page.journalSequence; return wrote; })()`, 'split-is-one-journal-entry');

    at('structure-undo-across-apply');
    await openSelectionMenu(renderer, appliedBlock, 2, 6, 'structure-apply-menu');
    await chooseMenuItem(renderer, 'add-change-suggestion', 'structure-apply-suggestion');
    await waitFor(renderer, `window.__j05.composer()?.dataset.markComposer === 'create-change-suggestion'`, 'structure-apply-composer');
    await assertRenderer(renderer, `window.__j05.write('proposedText', ${JSON.stringify(STRUCTURE_APPLIED_TEXT)}) && window.__j05.act('submit')`, 'structure-apply-submit');
    await waitFor(renderer, `window.__j05.mark('change-suggestion', ${JSON.stringify(appliedBlock)}).length > 0 && window.__j05.composer() === null`, 'structure-apply-drawn');
    await openMarkCard(renderer, 'change-suggestion', appliedBlock, 'structure-apply-card');
    await assertRenderer(renderer, `window.__j05.act('accept-and-apply')`, 'structure-accept-and-apply');
    await waitFor(renderer, `window.__j05.card()?.querySelector('[data-mark-application]') && window.__j05.text(${JSON.stringify(appliedBlock)}) === window.__j05Structure.applied.slice(0, 2) + ${JSON.stringify(STRUCTURE_APPLIED_TEXT)} + window.__j05Structure.applied.slice(6)`, 'structure-applied');
    await press(renderer, 'Escape');
    // Ctrl+Z takes back the newest editor step whatever its kind (Issue #1654; ADR 0105 §1): first the accepted 修改建议, with
    // no confirmation; the status names its paragraph and the view stands there. A second Ctrl+Z takes back the split; redo
    // (Ctrl+Shift+Z) replays them oldest first.
    at('structure-undo-takes-back-apply');
    const appliedParagraph = await renderer.evaluate(`(async () => { const work = (await window.ai7.listPriorWork()).find((entry) => entry.bookTitle === ${JSON.stringify(EXCERPT.title)}); const page = await window.ai7.getManuscriptWindowAt({ manuscriptId: work.manuscriptId, branchId: work.branchId, target: { kind: 'block', blockId: ${JSON.stringify(appliedBlock)} } }); return page.blocks.find((block) => block.blockId === ${JSON.stringify(appliedBlock)})?.position ?? null; })()`);
    requireJourney(Number.isSafeInteger(appliedParagraph), 'undo-apply-paragraph-known');
    await assertRenderer(renderer, `window.__j05.place(${JSON.stringify(appliedBlock)}, 0, 0)`, 'undo-apply-caret');
    await caretIntoView(renderer);
    await new Promise((resolveWait) => setTimeout(resolveWait, 120));
    await waitFor(renderer, paragraphInView(JSON.stringify(appliedBlock)), 'undo-apply-paragraph-in-view-before-ctrl-z', 10_000);
    await pressChord(renderer, 'z', 'KeyZ', 90, CTRL);
    const undoneLine = `已撤销：接受修改建议（第 ${Number(appliedParagraph).toLocaleString('zh-CN')} 段）`;
    await waitFor(renderer, `window.__j05.text(${JSON.stringify(appliedBlock)}) === window.__j05Structure.applied && window.__j05.block(window.__j05Split) !== null && (window.__j05.status() + window.__j05.notice()).includes(${JSON.stringify(undoneLine)}) && document.querySelector('[data-testid="manuscript-editor"]')?.parentElement?.dataset.authoritativeMutation === 'false'`, 'undo-apply-names-the-paragraph', 15_000);
    // The view is at the place, in the engine's own geometry: the paragraph's first line inside the window and the editor's
    // visible box, and the element under its middle is the paragraph.
    await waitFor(renderer, `(() => { const block = window.__j05.block(${JSON.stringify(appliedBlock)}); const box = document.querySelector('[data-testid="manuscript-editor"]')?.closest('.editor-window, .manuscript-editor-window') ?? document.querySelector('[data-testid="manuscript-editor"]')?.parentElement; const rect = block?.getClientRects()[0]; const view = box?.getBoundingClientRect(); if (!rect || !view) return false; const x = rect.left + Math.min(rect.width / 2, 40), y = rect.top + Math.min(rect.height / 2, 8); const top = Math.max(0, view.top), bottom = Math.min(innerHeight, view.bottom); return rect.top >= 0 && rect.top < innerHeight && rect.left >= 0 && rect.left < innerWidth && y >= top && y < bottom && block.contains(document.elementFromPoint(x, y)); })()`, 'undo-apply-view-at-the-place', 15_000);
    await settled(renderer, 'undo-apply-settled');
    await pressChord(renderer, 'z', 'KeyZ', 90, CTRL);
    await waitFor(renderer, `window.__j05.block(window.__j05Split) === null && window.__j05.text(${JSON.stringify(splitBlock)}) === window.__j05Structure.split && window.__j05.text(${JSON.stringify(appliedBlock)}) === window.__j05Structure.applied && document.querySelector('[data-testid="manuscript-editor"]')?.parentElement?.dataset.authoritativeMutation === 'false'`, 'undo-split-after-apply', 15_000);
    await settled(renderer, 'undo-split-settled');
    await pressChord(renderer, 'z', 'KeyZ', 90, CTRL | SHIFT);
    await waitFor(renderer, `window.__j05.block(window.__j05Split)?.previousElementSibling?.dataset.blockId === ${JSON.stringify(splitBlock)} && window.__j05.text(window.__j05Split) === window.__j05Structure.split.slice(${STRUCTURE_SPLIT_AT}) && document.querySelector('[data-testid="manuscript-editor"]')?.parentElement?.dataset.authoritativeMutation === 'false'`, 'redo-splits-again', 15_000);
    await settled(renderer, 'redo-split-settled');
    await pressChord(renderer, 'z', 'KeyZ', 90, CTRL | SHIFT);
    await waitFor(renderer, `window.__j05.text(${JSON.stringify(appliedBlock)}) === window.__j05Structure.applied.slice(0, 2) + ${JSON.stringify(STRUCTURE_APPLIED_TEXT)} + window.__j05Structure.applied.slice(6) && window.__j05.mark('change-suggestion', ${JSON.stringify(appliedBlock)})[0]?.dataset.markStatus === 'applied' && document.querySelector('[data-testid="manuscript-editor"]')?.parentElement?.dataset.authoritativeMutation === 'false'`, 'redo-reapplies-the-suggestion', 15_000);
    await settled(renderer, 'redo-apply-settled');

    at('structure-merge');
    // Enter and Backspace split and merge paragraphs in 自由直接编辑 only (Issue #1411).
    await assertRenderer(renderer, DIRECT_EDIT, 'merge-direct-edit');
    await assertRenderer(renderer, `window.__j05.place(window.__j05Split, 0, 0)`, 'merge-caret');
    await new Promise((resolveWait) => setTimeout(resolveWait, 120));
    await press(renderer, 'Backspace');
    await waitFor(renderer, `window.__j05.block(window.__j05Split) === null && window.__j05.text(${JSON.stringify(splitBlock)}) === window.__j05Structure.split`, 'merge-shown-at-once', 10_000);
    await settled(renderer, 'merge-settled');
    await click(renderer, undoLabel, 'undo-merge');
    await waitFor(renderer, `window.__j05.text(window.__j05Split) === window.__j05Structure.split.slice(${STRUCTURE_SPLIT_AT}) && window.__j05.text(${JSON.stringify(splitBlock)}) === window.__j05Structure.split.slice(0, ${STRUCTURE_SPLIT_AT})`, 'undo-merge-is-one-step', 15_000);
    await settled(renderer, 'structure-settled');

    // ADR 0105 §2 (Issue #1622): the applied suggestion moved whole by Enter keeps its 撤销本次修改 in the new paragraph, and
    // Backspace joins the two paragraphs back into one.
    at('structure-split-keeps-reversal');
    await assertRenderer(renderer, DIRECT_EDIT, 'split-reversal-direct-edit');
    await assertRenderer(renderer, `window.__j05.place(${JSON.stringify(appliedBlock)}, 1, 1)`, 'split-reversal-caret');
    await new Promise((resolveWait) => setTimeout(resolveWait, 120));
    await pressEnter(renderer);
    await waitFor(renderer, `(() => { const next = window.__j05.block(${JSON.stringify(appliedBlock)})?.nextElementSibling; window.__j05Moved = next?.dataset.blockId; return next?.tagName === 'P' && window.__j05.text(window.__j05Moved) === window.__j05Structure.applied.slice(1, 2) + ${JSON.stringify(STRUCTURE_APPLIED_TEXT)} + window.__j05Structure.applied.slice(6); })()`, 'split-reversal-split', 10_000);
    await settled(renderer, 'split-reversal-settled');
    const moved = await renderer.evaluate('window.__j05Moved');
    await waitFor(renderer, `(() => { const mark = window.__j05.mark('change-suggestion', ${JSON.stringify(moved)})[0]; return mark?.dataset.markStatus === 'applied' && mark.dataset.markAnchor === 'exact'; })()`, 'split-reversal-mark-moved-exact');
    // A real right press on the moved words opens their menu; real presses choose 打开修改建议 and 撤销本次修改.
    const movedMark = JSON.stringify(`[data-testid="manuscript-editor"] [data-block-id="${moved}"] .editorial-mark[data-mark-kind="change-suggestion"]`);
    await renderer.evaluate(`document.querySelector(${movedMark})?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })`);
    const markPoint = await settledPoint(renderer, waitFor, `(() => { const node = document.querySelector(${movedMark}); const rect = node?.getClientRects()[0]; if (!rect) return null; const x = rect.left + Math.min(rect.width / 2, 8), y = rect.top + rect.height / 2; return x >= 0 && y >= 0 && x <= innerWidth && y <= innerHeight && node.contains(document.elementFromPoint(x, y)) ? { x, y } : null; })()`, 'split-reversal-mark-under-pointer');
    await renderer.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...markPoint, button: 'none', buttons: 0 });
    await renderer.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...markPoint, button: 'right', buttons: 2, clickCount: 1 });
    await renderer.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...markPoint, button: 'right', buttons: 0, clickCount: 1 });
    await waitFor(renderer, `window.__j05.menu()?.dataset.markMenu === 'mark' && window.__j05.item('open-card')?.disabled === false`, 'split-reversal-menu');
    await pointerClick(renderer, waitFor, '.editorial-mark-menu-layer [data-mark-menu] [data-mark-action="open-card"]', 'split-reversal-open-card');
    await waitFor(renderer, `window.__j05.card()?.dataset.markKind === 'change-suggestion' && window.__j05.card().querySelector('[data-mark-action="reverse-revision"]')?.disabled === false`, 'split-reversal-card');
    await pointerClick(renderer, waitFor, '.editorial-mark-layer [data-mark-card] [data-mark-action="reverse-revision"]', 'split-reversal-reverse');
    await waitFor(renderer, `window.__j05.text(${JSON.stringify(moved)}) === window.__j05Structure.applied.slice(1) && window.__j05.mark('change-suggestion', ${JSON.stringify(moved)})[0]?.dataset.markStatus === 'open'`, 'split-reversal-wrote-the-original-back', 15_000);
    await press(renderer, 'Escape');
    await assertRenderer(renderer, `window.__j05.place(${JSON.stringify(moved)}, 0, 0)`, 'split-reversal-join-caret');
    await new Promise((resolveWait) => setTimeout(resolveWait, 120));
    await press(renderer, 'Backspace');
    await waitFor(renderer, `window.__j05.block(${JSON.stringify(moved)}) === null && window.__j05.text(${JSON.stringify(appliedBlock)}) === window.__j05Structure.applied`, 'split-reversal-joined-back', 10_000);
    await settled(renderer, 'split-reversal-join-settled');

    // Issue #1176 (W22-S5): words from inside one paragraph to inside the second after it reach 就这段发起任务… as one exact span.
    // The composer quotes the span; 准备任务 saves a draft — no Task, plan or Run — pinning every paragraph with its digest. Nothing
    // is written.
    at('selection-span-draft');
    const spanRunIds = await draftReviewRunIds(renderer, requireJourney, 'span-runs-before');
    const spanBlocks = await renderer.evaluate(`(() => { const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' }); const clean = (node) => node instanceof HTMLParagraphElement && /^blk_[0-9a-f]{24}$/.test(node.dataset.blockId ?? '') && node.querySelectorAll('.editorial-mark').length === 0 && (node.textContent ?? '').length >= 8 && Array.from(segmenter.segment(node.textContent ?? '')).length === (node.textContent ?? '').length; const start = Array.from(document.querySelectorAll('[data-testid="manuscript-editor"] > p[data-block-id]')).find((node) => clean(node) && clean(node.nextElementSibling) && clean(node.nextElementSibling?.nextElementSibling)); return start === undefined ? null : [start, start.nextElementSibling, start.nextElementSibling.nextElementSibling].map((node) => node.dataset.blockId); })()`);
    requireJourney(Array.isArray(spanBlocks) && spanBlocks.length === 3, 'span-paragraphs');
    const [spanA, spanB, spanC] = spanBlocks;
    await assertRenderer(renderer, `(() => { window.__j05Span = { a: window.__j05.text(${JSON.stringify(spanA)}), b: window.__j05.text(${JSON.stringify(spanB)}), c: window.__j05.text(${JSON.stringify(spanC)}) }; window.__j05Span.words = [window.__j05Span.a.slice(2), window.__j05Span.b, window.__j05Span.c.slice(0, 3)].join('\\n'); return window.__j05Span.words.split('\\n').length === 3; })()`, 'span-words-kept');
    await rightClickUntil(
      renderer,
      `(() => { const a = window.__j05.block(${JSON.stringify(spanA)}); const c = window.__j05.block(${JSON.stringify(spanC)}); const range = document.createRange(); range.setStart(a.firstChild, 2); range.setEnd(c.firstChild, 3); document.querySelector('[data-testid="manuscript-editor"]').focus(); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); return !selection.isCollapsed; })()`,
      `window.__j05.block(${JSON.stringify(spanA)})`,
      `window.__j05.menu()?.textContent.includes('· 3 段') && window.__j05.item('task-on-selection')?.disabled === false`,
      'span-menu',
    );
    await chooseMenuItem(renderer, 'task-on-selection', 'span-task-choose');
    const composerOf = `document.querySelector('#task-drawer:not([hidden]) .task-composer')`;
    await waitFor(renderer, `(() => { const composer = ${composerOf}; const quotes = Array.from(composer?.querySelectorAll('li.task-composer-range .task-composer-range-quote') ?? [], (node) => node.textContent); return composer?.dataset.taskComposer === 'new' && quotes.length === 1 && quotes[0] === window.__j05Span.words; })()`, 'span-composer-quotes-span', 30_000);
    await assertRenderer(renderer, `(() => { const composer = ${composerOf}; const goal = composer.querySelector('[data-task-composer-field="goal"]'); const outcome = composer.querySelector('[data-task-composer-field="outcome-review"]'); if (!(goal instanceof HTMLTextAreaElement) || !(outcome instanceof HTMLInputElement)) return false; goal.focus(); goal.value = '核对这三段的称谓是否前后一致'; goal.dispatchEvent(new Event('input', { bubbles: true })); outcome.click(); return outcome.checked; })()`, 'span-goal-and-outcome');
    await waitFor(renderer, `${composerOf}?.querySelector('[data-task-composer-action="prepare"]')?.disabled === false`, 'span-prepare-ready', 10_000);
    await assertRenderer(renderer, `(() => { ${composerOf}.querySelector('[data-task-composer-action="save-draft"]').click(); return true; })()`, 'span-prepare');
    await waitFor(renderer, `${composerOf}?.dataset.taskComposer === 'draft' && ${composerOf}.querySelector('[data-task-composer-resolution]') !== null`, 'span-draft-saved', 30_000);
    // The draft pins the span exactly — its first paragraph's range, then every paragraph with its digest — and is no Task yet.
    await assertRenderer(renderer, `(async () => { const read = await window.ai7.inspectTaskIntentDrafts({ draftId: null }); const draft = read.drafts.find((entry) => entry.promotion === null && entry.version.goal === '核对这三段的称谓是否前后一致'); const range = draft?.version.ranges[0]; window.__j05SpanDraft = draft; return draft?.version.ranges.length === 1 && range.blockId === ${JSON.stringify(spanA)} && range.fromGrapheme === 2 && range.text === window.__j05Span.words && JSON.stringify(range.span.map((pin) => [pin.blockId, pin.fromGrapheme, pin.toGrapheme])) === JSON.stringify([[${JSON.stringify(spanA)}, 2, window.__j05Span.a.length], [${JSON.stringify(spanB)}, 0, window.__j05Span.b.length], [${JSON.stringify(spanC)}, 0, 3]]) && range.span.every((pin) => /^[0-9a-f]{64}$/.test(pin.blockDigest)); })()`, 'span-draft-pins');
    await draftReviewRunsUnchanged(renderer, requireJourney, spanRunIds, 'span-draft-no-new-run');

    // Policy retirement makes the existing review choices available for this admitted SampleBook-derived span.
    // Saving remains a draft: selection pins are unchanged and no Task, plan or Run is created.
    try {
      for (const viewport of [{ width: 1280, height: 800 }, { width: 1008, height: 681 }]) {
        at(viewport.width === 1280 ? 'selection-span-review-choices-wide' : 'selection-span-review-choices-gate');
        await renderer.send('Emulation.setDeviceMetricsOverride', { ...viewport, deviceScaleFactor: 1, mobile: false });
        await waitFor(renderer, `document.querySelector('[data-task-composer-resolution]')?.dataset.taskComposerResolution==='choose'`, 'span-review-options-ready', 10_000);
        requireJourney(await renderer.evaluate(`(async () => { const composer = ${composerOf}; const range = window.__j05SpanDraft.version.ranges[0]; const read = (await window.ai7.inspectTaskIntentDrafts({ draftId: window.__j05SpanDraft.draftId })).drafts[0]; const choices = Array.from(composer.querySelectorAll('[data-task-composer-field^="choice-"]')); return read.resolution?.state === 'choose' && read.resolution.options.length > 0 && read.resolution.options.every(option => option.available && option.choice.kind === 'review') && choices.length === read.resolution.options.length && choices.some(choice => !choice.disabled) && read.promotion === null && composer.querySelector('li.task-composer-range blockquote footer')?.textContent === '第 ' + range.position + '–' + (range.position + 2) + ' 段 · ' + ([...range.text].length - 2) + ' 字' && document.documentElement.dataset.technicalLayerVisible==='false'; })()`), 'span-review-choices-with-frozen-range');
      }
    } finally { await renderer.send('Emulation.clearDeviceMetricsOverride'); }
    await assertRenderer(renderer, `(() => window.__j05.text(${JSON.stringify(spanA)}) === window.__j05Span.a && window.__j05.text(${JSON.stringify(spanB)}) === window.__j05Span.b && window.__j05.text(${JSON.stringify(spanC)}) === window.__j05Span.c)()`, 'span-nothing-prepared-or-written');
    await draftReviewRunsUnchanged(renderer, requireJourney, spanRunIds, 'span-choices-no-new-run');
    await assertRenderer(renderer, `(() => { const close = document.querySelector('#task-drawer [data-task-drawer-control="close"]'); if (!(close instanceof HTMLButtonElement)) return false; close.click(); return true; })()`, 'span-drawer-close');
    await waitFor(renderer, `document.querySelector('#task-drawer')?.hidden === true`, 'span-drawer-closed', 15_000);
    await settled(renderer, 'span-settled');

    // Context-sensitive guesses must stay out of a new local-only check (#2011).
    at('local-common-word-check');
    await assertRenderer(renderer, `(() => {
      const block = [...document.querySelectorAll('[data-testid="manuscript-editor"] > p[data-block-id]')].find(p => !p.querySelector('.editorial-mark') && p.textContent.length < 600);
      if (!block) return false;
      window.__j05AdvisoryBlock = block.dataset.blockId;
      return window.__j05.place(window.__j05AdvisoryBlock,0,0) && ${DIRECT_EDIT} && document.execCommand('insertText',false,'苹裹。');
    })()`, 'local-advisory-edit');
    await settled(renderer, 'local-advisory-edit-saved');
    await sidebarNavigate(renderer, SIDEBAR.section('review'), 'local-advisory-review');
    await waitFor(renderer, `document.querySelector('[data-review-action="new-local-check"]')?.disabled===false`, 'local-advisory-review-ready');
    await openLocalSheet(renderer);
    await waitFor(renderer, `document.querySelector('dialog.review-sheet[open] [data-review-action="start"]')?.disabled===false`, 'local-advisory-ready');
    await assertRenderer(renderer, `(() => {
      const tables = [...document.querySelectorAll('dialog.review-sheet input[data-local-table]')];
      return tables.length === ${legacy081 ? 4 : 3} && tables.every(input => input.checked) && ${legacy081} === tables.some(input => input.parentElement.textContent.includes('现代汉语常用词表'));
    })()`, 'local-enabled-library-tables-selected');
    await startLocal(renderer, { repeat: true });
    await waitFor(renderer, `document.querySelector('[data-local-check="materialized"]') && document.querySelector('.review-workspace-card')?.dataset.reviewState==='settled' && document.querySelector('dialog.review-sheet')?.open===false`, 'local-advisory-complete');
    await assertRenderer(renderer, `(async () => {
      const run = (await window.ai7.inspectReviewWorkspace({reviewRunId:null})).run;
      const note = run.findings.find(f => f.blockId === window.__j05AdvisoryBlock && f.quote === '苹裹');
      return ${legacy081} ? note?.output === 'annotation' && note.replacement === null && note.note.includes('辞书推荐（建议改）') && note.note.includes('可能是不常用的写法，请核对') : !note;
    })()`, legacy081 ? 'local-common-word-advisory' : 'local-common-word-no-guess');

    const verifyLocalTables = async () => {
      if (legacy081) {
        const tableId = await renderer.evaluate(`window.ai7.inspectReviewWorkspace({reviewRunId:null}).then(workspace =>
          workspace.standardTables.find(table => table.kind === 'common-words')?.tableId ?? null)`);
        requireJourney(tableId !== null, 'review-triage-common-table-offered');
        const choice = 'dialog.review-sheet input[data-local-table="' + tableId + '"]';
        await triageClick(renderer, choice);
        await waitFor(renderer, `document.querySelector(${JSON.stringify(choice)})?.checked === false`, 'review-triage-common-table-deselected');
        return;
      }
      await assertRenderer(renderer, `window.ai7.inspectReviewWorkspace({reviewRunId:null}).then(workspace =>
        workspace.standardTables.length === 3 && !workspace.standardTables.some(table => table.kind === 'common-words'))`, 'review-triage-no-context-guesses');
    };

    // #1119 / F-20a: a distinct local procedure on exact admitted sample1 and tester-authored edits.
    // No fixture/model binding is added to launch; the existing network-denied product path is unchanged.
    at('local-check-exact-sample1');
    const exactSample = resolve(ROOT, 'SampleBooks', ADMITTED_BASELINE_DOCX);
    const exactBytes = await readFile(exactSample);
    requireJourney(exactBytes.length > 0, 'local-admitted-input');
    await close(); renderer = await launch({ picker: exactSample });
    await importAndOpen(renderer, '本地文字检查旅程');
    // importAndOpen's J-14 dark pass names its own locations; a failure from here on is the local sequence's.
    at('local-check-exact-sample1');
    await inspectCommission(renderer);
    await assertRenderer(renderer, PAGE_HELPERS, 'local-page-helpers');
    await assertRenderer(renderer, `(() => { const block=document.querySelector('[data-testid="manuscript-editor"] > p[data-block-id] + p[data-block-id]'); if(!block)return false; window.__j05LocalBlock=block.dataset.blockId; return window.__j05.place(window.__j05LocalBlock,0,0) && ${DIRECT_EDIT} && document.execCommand('insertText',false,'本地检查…保留原文。'); })()`, 'local-tester-edit');
    await settled(renderer, 'local-edit-durable');
    await assertRenderer(renderer, `(() => { window.__j05LocalOriginal=window.__j05.text(window.__j05LocalBlock); return window.__j05LocalOriginal.startsWith('本地检查…保留原文。'); })()`, 'local-frozen-words-kept');
    await sidebarNavigate(renderer, SIDEBAR.section('review'), 'local-review-entry');
    await waitFor(renderer, `document.querySelector('[data-review-action="new-local-check"]')?.disabled===false`, 'local-explicit-entry-ready');
    await openLocalSheet(renderer);
    await waitFor(renderer, `document.querySelector('dialog.review-sheet')?.open===true && document.querySelector('[data-local-check-options]')?.hidden===false`, 'local-options-open');
    try {
      for (const viewport of [{ width: 1280, height: 800 }, { width: 1008, height: 681 }]) {
        at(viewport.width === 1280 ? 'dispatch-review-wide' : 'dispatch-review-gate');
        await renderer.send('Emulation.setDeviceMetricsOverride', { ...viewport, deviceScaleFactor: 1, mobile: false });
        if (viewport.width === 1008) {
          await openLocalSheet(renderer);
          await waitFor(renderer, `document.querySelector('dialog.review-sheet')?.open===true`, 'dispatch-local-sheet');
        }
        await verifyLocalTables();
        const before=await renderer.evaluate(`window.ai7.inspectReviewWorkspace({reviewRunId:null}).then(workspace=>workspace.runs.length)`);
        await assertRenderer(renderer, `(() => { const sheet=document.querySelector('dialog.review-sheet'), start=sheet.querySelector('[data-review-action="start"]'), estimate=sheet.querySelector('[data-review-action="prepare"]'), chooser=sheet.querySelector('.dispatch-chooser'); if(!start||start.disabled||!estimate||estimate.disabled||!chooser)return false; const bounds=start.getBoundingClientRect(); return bounds.left>=0 && bounds.right<=innerWidth && bounds.top>=0 && bounds.bottom<=innerHeight; })()`, 'dispatch-estimate-read-only');
        const options = { repeat: before > 0 };
        await previewLocal(renderer, options);
        requireJourney(await renderer.evaluate(`window.ai7.inspectReviewWorkspace({reviewRunId:null}).then(workspace=>workspace.runs.length)`)===before, 'dispatch-estimate-no-run');
        await startLocal(renderer, options);
        await waitFor(renderer, `document.querySelector('[data-local-check="materialized"]') && document.querySelector('.review-workspace-card')?.dataset.reviewState==='settled' && document.querySelector('dialog.review-sheet')?.open===false`, 'dispatch-local-complete');
        requireJourney(await renderer.evaluate(`(async () => { const workspace=await window.ai7.inspectReviewWorkspace({reviewRunId:null}), run=workspace.run; window.__j05LocalRun=run.reviewRunId;window.__j05LocalDigest=run.localCheck.planDigest;const plan=await window.ai7.inspectTaskPlan({kind:'review-run',ref:run.reviewRunId});const finding=run.findings.find(item=>item.markId!==null);if(!finding)return false;const card=await window.ai7.getEditorialMarkCard({manuscriptId:run.manuscript.manuscriptId,branchId:run.manuscript.branchId,markId:finding.markId});return card.source.modelLabel==='AI7 本地检查'&&run.localCheck.options.numerals==='off'&&run.preinstalledProcedures.some(pin=>pin.procedure.procedureId==='ai7-procedure/local-text-check'&&pin.procedure.version===3)&&plan.service.provider==='不调用模型'; })()`), 'dispatch-local-pinned-plan');
      }
    } finally { await renderer.send('Emulation.clearDeviceMetricsOverride'); }
    await waitFor(renderer, `document.querySelector('[data-local-check="materialized"]') && document.querySelector('.review-workspace-card')?.dataset.reviewState==='settled'`, 'local-finding-materialized');
    await assertRenderer(renderer, `(async () => { const run=(await window.ai7.inspectReviewWorkspace({reviewRunId:window.__j05LocalRun})).run; const finding=run.findings.find((item)=>item.blockId===window.__j05LocalBlock&&item.stateLine?.startsWith('P02/v1')); if(!finding)return false; window.__j05LocalFinding=finding.findingId; window.__j05LocalMark=finding.markId; return finding.output==='change-suggestion'&&finding.replacement==='……'&&finding.fromGrapheme===4&&finding.toGrapheme===5&&run.localCheck.counts.N01.disabled===97&&run.report.record.appendix.categories[0].adapterPin===null&&run.report.record.appendix.categories[0].planEnvelopeDigest===window.__j05LocalDigest; })()`, 'local-exact-rule-run-report-lineage');
    // #1770 C2: 反馈 continues what a model said; a local check's card is the card it was.
    await assertRenderer(renderer, LOCAL_CHECK_CARDS_CARRY_NO_FEEDBACK, 'local-cards-carry-no-feedback');
    // ADR 0106 §7: 批量采纳机械修正 first shows its strip — what it holds, and how many per strength — and writes nothing; 确认应用 there
    // writes the batch, and 撤销本批应用 stands beside the result. Both are pressed by the pointer, each read inside the window first,
    // and the group stays open under the press.
    at('review-mechanical-batch-confirm');
    const localBatch = 'section[data-review-category="local-text-check"] [data-review-action="batch-prepare"]';
    await assertRenderer(renderer, `(() => { const button=document.querySelector(${JSON.stringify(localBatch)}); return !!button && !button.disabled && button.textContent==='批量采纳机械修正' && button.closest('details.review-category-fold')?.open===true; })()`, 'local-mechanical-batch-offered');
    const batchStripReady = `document.querySelector('section.review-batch-strip[data-review-category="local-text-check"]')?.dataset.reviewBatchState==='ready' && document.querySelector('[data-review-action="batch-confirm"]')?.disabled===false`;
    const batchUnwritten = `(async () => { const run=(await window.ai7.inspectReviewWorkspace({reviewRunId:window.__j05LocalRun})).run; const card=await window.ai7.getEditorialMarkCard({manuscriptId:run.manuscript.manuscriptId,branchId:run.manuscript.branchId,markId:window.__j05LocalMark}); return card.suggestion?.application==null && !document.querySelector('.review-batch-applied'); })()`;
    // 取消 by the pointer and Escape by the key close the strip, write nothing, return to 批量采纳机械修正 and take the notice that asked
    // for the confirmation away with the press itself (0.7.9 acceptance R1): the notice is read as the press arrives, before the
    // strip's own handler, and again in the next task. A notice that had already run out when the press came proves nothing, so the
    // strip is opened again.
    for (const how of ['cancel', 'escape']) {
      for (let attempt = 0; ; attempt += 1) {
        await pressReviewControl(renderer, waitFor, localBatch, `local-mechanical-batch-prepare-${how}`, null, { wheel: true });
        await waitFor(renderer, batchStripReady, `local-mechanical-batch-strip-${how}`);
        await renderer.evaluate(`(() => { const seen = { before: null, after: null }; window.__j05BatchClose = seen;
          const notice = () => { const toast=document.querySelector('[data-toast]'); return !!toast && !toast.hidden && toast.checkVisibility() ? toast.textContent : null; };
          const mine = (event) => event.type==='keydown' ? event.key==='Escape' : event.target instanceof Element && event.target.closest('[data-review-action="batch-cancel"]')!==null;
          for (const type of ['click','keydown']) document.addEventListener(type, (event) => { if (!mine(event) || seen.before!==null) return; seen.before = { notice: notice() }; setTimeout(() => { seen.after = { notice: notice() }; }, 0); }, true);
          return true; })()`);
        if (how === 'cancel') await pressReviewControl(renderer, waitFor, 'section.review-batch-strip [data-review-action="batch-cancel"]', 'local-mechanical-batch-cancel', null, { wheel: true });
        else {
          await waitFor(renderer, `!!document.activeElement?.closest('section.review-batch-strip')`, 'local-mechanical-batch-focus-in-strip');
          await press(renderer, 'Escape');
        }
        await waitFor(renderer, `document.querySelector('section.review-batch-strip')===null && window.__j05BatchClose?.after!==null`, `local-mechanical-batch-closed-by-${how}`);
        const closed = await renderer.evaluate(`(async () => ({ ...window.__j05BatchClose, focus: document.activeElement?.matches(${JSON.stringify(localBatch)})===true, unwritten: await ${batchUnwritten},
          pending: (await window.ai7.inspectReviewWorkspace({reviewRunId:window.__j05LocalRun})).run.findings.filter(f=>f.categoryId==='local-text-check').every(f=>f.status==='pending') }))()`);
        if (closed?.before?.notice == null && attempt < 2) continue;
        requireJourney(/^将把 \d+ 条修改建议写入稿件；请核对后确认应用。$/u.test(closed?.before?.notice ?? '') && closed.after?.notice === null && closed.focus === true && closed.unwritten === true && closed.pending === true,
          `local-mechanical-batch-${how}-takes-the-notice-away`, closed);
        break;
      }
    }
    await pressReviewControl(renderer, waitFor, localBatch, 'local-mechanical-batch-prepare', null, { wheel: true });
    await waitFor(renderer, batchStripReady, 'local-mechanical-batch-strip');
    const batchStrip = await renderer.evaluate(`(async () => { const strip=document.querySelector('section.review-batch-strip[data-review-category="local-text-check"]'), box=strip.getBoundingClientRect();
      const run=(await window.ai7.inspectReviewWorkspace({reviewRunId:window.__j05LocalRun})).run, strengths=run.localCheck.strengths??[], count=Number(strip.dataset.reviewBatchCount);
      // Whole sentences (0.7.9 acceptance R1): the count, with how many per strength inside the same sentence, then all-or-none.
      const words='将把 '+count+' 条修改建议写入稿件'+(strengths.length===0?'':'，其中 '+strengths.map(row=>row.label+' '+row.count+' 条').join('、'))+'。确认后一次写入：全部写入，或一条也不写。', said=strip.querySelector('.review-batch-scope')?.textContent??'';
      return { open: strip.closest('details.review-category-fold')?.open===true, shown: strip.checkVisibility() && box.height>0 && box.width>0, count,
        strengths: strengths.length, said, line: said.startsWith(words) && !/[：；，、]{2}|[：；，、]。/u.test(said) && said.endsWith('。'),
        unwritten: await ${batchUnwritten} }; })()`);
    requireJourney(batchStrip?.open === true && batchStrip.shown === true && batchStrip.count > 0 && batchStrip.line === true && batchStrip.unwritten === true, 'local-mechanical-batch-confirms-first', batchStrip);
    await pressReviewControl(renderer, waitFor, '[data-review-action="batch-confirm"]', 'local-mechanical-batch-confirm', null, { wheel: true });
    await waitFor(renderer, `!document.querySelector('[data-review-action="batch-confirm"]') && document.querySelector('section.review-batch-applied[data-review-batch-state="applied"] [data-review-action="batch-undo"]') !== null`, 'local-batch-dom-ready');
    requireJourney(await renderer.evaluate(`(async () => { const {manuscript}=await window.ai7.inspectReviewWorkspace({reviewRunId:window.__j05LocalRun}); const card=await window.ai7.getEditorialMarkCard({manuscriptId:manuscript.manuscriptId,branchId:manuscript.branchId,markId:window.__j05LocalMark}); return card.suggestion?.application!=null; })()`), 'local-batch-committed');
    // 撤销本批应用 is the batch's editor step (Issue #1654): it stands again after leaving the review page and coming back.
    at('review-batch-undo-after-leaving');
    await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), 'batch-leave-review');
    await waitFor(renderer, `document.querySelector('[data-screen="editor"]') !== null && document.querySelector('section.review-batch-applied') === null`, 'batch-left-review');
    await sidebarNavigate(renderer, SIDEBAR.section('review'), 'batch-back-to-review');
    await waitFor(renderer, `document.querySelector('section.review-batch-applied[data-review-category="local-text-check"] [data-review-action="batch-undo"]')?.disabled === false`, 'batch-undo-stands-after-leaving', 30_000);
    try {
      for (const viewport of [{width:1280,height:800},{width:1008,height:681}]) {
        at(viewport.width===1280?'review-batch-undo-wide':'review-batch-undo-gate');
        await renderer.send('Emulation.setDeviceMetricsOverride',{...viewport,deviceScaleFactor:1,mobile:false});
        await triageClick(renderer,'[data-review-action="batch-undo"]');
        await waitFor(renderer, `!document.querySelector('.review-batch-applied') && document.querySelector('[data-review-action="batch-prepare"]')?.disabled===false`, 'review-batch-undone');
        await assertRenderer(renderer, `(async()=>{const run=(await window.ai7.inspectReviewWorkspace({reviewRunId:window.__j05LocalRun})).run;return run.findings.filter(f=>f.categoryId==='local-text-check').every(f=>f.status==='pending');})()`, 'review-batch-all-pending');
        await triageClick(renderer,'section[data-review-category="local-text-check"] [data-review-action="batch-prepare"]');
        await waitFor(renderer, `document.querySelector('[data-review-action="batch-confirm"]')?.disabled===false`, 'review-batch-reconfirm-ready');
        await triageClick(renderer,'[data-review-action="batch-confirm"]');
        await waitFor(renderer, `document.querySelector('.review-batch-applied [data-review-action="batch-undo"]')?.disabled===false`, 'review-batch-reapplied');
      }
    } finally { await renderer.send('Emulation.clearDeviceMetricsOverride'); }
    await waitFor(renderer, `(() => { const button=document.querySelector('article[data-finding-id="'+window.__j05LocalFinding+'"] [data-review-action="go-to-text"]'); if(!button||button.disabled)return false; button.click(); return true; })()`, 'local-return-to-mark');
    // The finding retains the same suggestion and Apply lineage; its reverse action restores the tester edit.
    await waitFor(renderer, `document.querySelector('[data-screen="editor"]') && window.__j05.mark('change-suggestion', window.__j05LocalBlock).length===1`, 'local-batch-suggestion-on-text');
    await openMarkCard(renderer, 'change-suggestion', await renderer.evaluate('window.__j05LocalBlock'), 'local-suggestion');
    await waitFor(renderer, `window.__j05.card()?.querySelector('[data-mark-application]') && window.__j05.text(window.__j05LocalBlock).startsWith('本地检查……保留原文。')`, 'local-batch-writes-mechanical-choice');
    await assertRenderer(renderer, `(() => { const card=window.__j05.card(); return document.documentElement.dataset.technicalLayerVisible==='false' && card.querySelector('[data-mark-source]').textContent.startsWith('AI7 本地检查 · 审阅') && card.querySelector('.editorial-mark-more [data-mark-receipt]') === null && !card.querySelector('.editorial-mark-more').open; })()`, 'local-card-frozen-author-and-collapsed-receipt');
    await assertRenderer(renderer, `window.__j05.act('reverse-revision')`, 'local-reverse-one-click');
    await waitFor(renderer, `window.__j05.text(window.__j05LocalBlock)===window.__j05LocalOriginal && window.__j05.card()?.querySelector('[data-mark-state]')?.textContent==='待处理'`, 'local-reversal-restores-text');
    await assertRenderer(renderer, `(async () => { const run=(await window.ai7.inspectReviewWorkspace({reviewRunId:window.__j05LocalRun})).run; const finding=run.findings.find((item)=>item.findingId===window.__j05LocalFinding); return run.localCheck.planDigest===window.__j05LocalDigest && run.localCheck.state==='materialized' && finding.categoryId==='local-text-check' && finding.stateLine.startsWith('P02/v1') && run.report!==null; })()`, 'local-lineage-survives-editor-actions');
    await settled(renderer, 'local-workflow-settled');

    // BUG-06 (#1754): a review card can reject a suggestion after its paragraph joins the one before it.
    at('review-reject-after-join');
    await press(renderer, 'Escape');
    const localBlock = await renderer.evaluate('window.__j05LocalBlock');
    const previousBlock = await renderer.evaluate('window.__j05.block(window.__j05LocalBlock)?.previousElementSibling?.dataset.blockId ?? null');
    requireJourney(previousBlock !== null, 'review-join-previous-paragraph');
    await assertRenderer(renderer, `window.__j05.place(window.__j05LocalBlock, 0, 0) && ${DIRECT_EDIT}`, 'review-join-caret');
    await caretIntoView(renderer);
    await waitFor(renderer, paragraphInView(JSON.stringify(localBlock)), 'review-join-paragraph-visible');
    await waitFor(renderer, `(() => {
      const value = document.querySelector('[data-testid="manuscript-editor"]')?.dataset.selectionSnapshot;
      if (!value) return false;
      const { anchor, head } = JSON.parse(value);
      return anchor.blockId === window.__j05LocalBlock && head.blockId === window.__j05LocalBlock && anchor.grapheme === 0 && head.grapheme === 0;
    })()`, 'review-join-caret-at-start');
    await press(renderer, 'Backspace');
    await waitFor(renderer, `window.__j05.block(window.__j05LocalBlock) === null && window.__j05.mark('change-suggestion', ${JSON.stringify(previousBlock)}).some(node => node.dataset.markId === window.__j05LocalMark && node.dataset.markStatus === 'open')`, 'review-join-moved-mark');
    await settled(renderer, 'review-join-saved');
    await pointerClick(renderer, waitFor, '[data-review-return]', 'review-join-return', { scroll: false });
    const localFinding = await renderer.evaluate('window.__j05LocalFinding');
    const joinedCard = `article.review-finding[data-finding-id="${localFinding}"]`;
    const reject = `${joinedCard} [data-review-action="reject"]`;
    await waitFor(renderer, `document.activeElement?.matches(${JSON.stringify(joinedCard)})`, 'review-joined-card-focused');
    // Tab brings the action into view through the engine's normal focus navigation.
    for (let step = 0; step < 8 && !await renderer.evaluate(`document.activeElement?.matches(${JSON.stringify(reject)})`); step += 1) {
      await press(renderer, 'Tab');
    }
    await waitFor(renderer, `(() => {
      const button = document.querySelector(${JSON.stringify(reject)});
      if (!button || button.disabled) return false;
      const rect = button.getBoundingClientRect();
      if (rect.left < 0 || rect.top < 0 || rect.right > innerWidth || rect.bottom > innerHeight) return false;
      for (let box = button.parentElement; box && box !== document.scrollingElement; box = box.parentElement) {
        if (!/(auto|scroll)/.test(getComputedStyle(box).overflowY)) continue;
        const clip = box.getBoundingClientRect();
        if (rect.top < clip.top || rect.bottom > clip.bottom || rect.left < clip.left || rect.right > clip.right) return false;
      }
      return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === button;
    })()`, 'review-joined-reject-reachable');
    await pointerClick(renderer, waitFor, reject, 'review-joined-reject', { scroll: false });
    await waitFor(renderer, `document.querySelector(${JSON.stringify(joinedCard)})?.dataset.status === 'handled' && window.__j05.notice().includes('已拒绝这条修改建议；原文保留。')`, 'review-joined-rejection-succeeds');
    await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), 'review-join-back-to-manuscript');
    await waitFor(renderer, `document.querySelector('[data-screen="editor"]') !== null`, 'review-join-manuscript-ready');

    // The large Run (#1592) leaves more than 400 open marks in one paragraph, more than one answer of the manuscript window
    // carries: the 批注栏 says how many it shows (#1604), and every 批注栏 stage after it runs on that Book.
    // #1525: a fresh local review supplies real findings for keyboard triage and the return route. A tester's edit of sample1:
    // each single 「…」 is one 修改建议 (P02): several hundred of them, so the Run's findings need a second page (#1592) and
    // deciding walks focus past the window.
    const ACTIVE_CARD = `document.activeElement?.closest('article.review-finding')`;
    try {
      for (const viewport of [{width:1280,height:800},{width:1008,height:681}]) {
        at(viewport.width===1280?'review-keyboard-wide':'review-keyboard-gate');
        // The Run's paragraph stands in the middle of the Book, so the windows the stages after this block read (the first, the last)
        // do not carry its 400 and more marks; the way home is below.
        await assertRenderer(renderer, `(() => { window.__j05HomeBlock=window.__j05HomeBlock??document.querySelector('[data-testid="manuscript-editor"] [data-block-id]').dataset.blockId; return true; })()`, 'review-triage-home-block');
        await railJump(renderer, waitFor, requireJourney, 0.5, 'review-triage-middle-jump');
        await waitFor(renderer, `document.querySelector('[data-testid="manuscript-editor"] [data-block-id]')?.dataset.blockId!==window.__j05HomeBlock`, 'review-triage-middle-loaded');
        // Each form reviews its own tester edit, and takes away what it leaves (below), so the Book is as it found it.
        // Each form edits its own short, unmarked paragraph: the edit and the Apply of its 「……」 together add about 1,100
        // characters, and a paragraph holds at most 2,048 (MAX_BLOCK_GRAPHEMES), so two forms in one paragraph cannot both apply.
        // Keep a short paragraph immediately after it for the real caret click. The previous form's expanded
        // tester edit can otherwise be that neighbour and exceed the height of the entire text pane.
        await assertRenderer(renderer, `(() => {
          const block = Array.from(document.querySelectorAll('[data-testid="manuscript-editor"] > p[data-block-id]')).find(node => {
            const next = node.nextElementSibling;
            return node.dataset.blockId !== window.__j05TriageBlock && !node.querySelector('.editorial-mark') && node.textContent.length < 600 &&
              next?.matches('p[data-block-id]') && !next.querySelector('.editorial-mark') && next.textContent.length < 180;
          });
          if (!block) return false;
          window.__j05TriageBlock = block.dataset.blockId;
          return window.__j05.place(window.__j05TriageBlock,0,0) && ${DIRECT_EDIT} &&
            document.execCommand('insertText',false,'逐条…检查…建议…保留…位置…往返…完成。'+'甲…'.repeat(400));
        })()`, 'review-triage-tester-edit');
        await settled(renderer, 'review-triage-edit-saved');
        await renderer.send('Emulation.setDeviceMetricsOverride',{...viewport,deviceScaleFactor:1,mobile:false});
        await sidebarNavigate(renderer, SIDEBAR.section('review'), 'open-review');
        await waitFor(renderer, `document.querySelector('[data-review-action="new-local-check"]')?.disabled===false`, 'review-triage-ready');
        // The Run on screen before this start: the findings waited on below must be this start's, never the previous form's.
        const before=await renderer.evaluate(`document.querySelector('.review-workspace-card')?.dataset.reviewRunId??null`);
        await openLocalSheet(renderer);
        await waitFor(renderer, `document.querySelector('dialog.review-sheet[open] [data-review-action="start"]')?.disabled===false`, 'review-triage-start-ready');
        await verifyLocalTables();
        await startLocal(renderer, { repeat: before !== null });
        try {
          await waitFor(renderer, `(() => { const card=document.querySelector('.review-workspace-card'); return card?.dataset.reviewRunId!==undefined && card.dataset.reviewRunId!==${JSON.stringify(before)} && card.dataset.reviewState==='settled' && document.querySelectorAll('article.review-finding[data-status="pending"]').length>=3; })()`, 'review-triage-findings');
        } catch (error) {
          // Where the new Run stands, for the debug record: the page's card and the service's own view of every Run.
          const state=await renderer.evaluate(`(async () => {
            const safe = async (read) => { try { return await read(); } catch (error) { return 'error: ' + String(error?.message ?? error); } };
            const card=document.querySelector('.review-workspace-card');
            const page={before:${JSON.stringify(before)}, run:card?.dataset.reviewRunId??null, state:card?.dataset.reviewState??null, local:document.querySelector('[data-local-check]')?.dataset.localCheck??null,
              pending:document.querySelectorAll('article.review-finding[data-status="pending"]').length, heading:card?.querySelector('h2, h3, .review-run h4')?.textContent??null,
              status:Array.from(document.querySelectorAll('[role="status"]')).map((node)=>node.textContent).filter(Boolean).slice(0,4)};
            const service=await safe(async () => { const workspace=await window.ai7.inspectReviewWorkspace({reviewRunId:page.run}); const run=workspace.run;
              return {runs:(workspace.runs??[]).slice(0,5).map((item)=>[item.reviewRunId,item.state]), newReview:workspace.newReview,
                run:run==null?null:{id:run.reviewRunId,state:run.state,local:run.localCheck?.state??null,localDetail:run.localCheck?.detail??null,categories:(run.categories??[]).map((item)=>[item.categoryId,item.state,item.detail]),total:run.findingsTotal}}; });
            const plan=await safe(async () => { const value=await window.ai7.inspectTaskPlan({kind:'review-run',ref:page.run}); return JSON.stringify(value).slice(0,1500); });
            return JSON.stringify({page, service, plan});
          })()`).catch((reason)=>'evaluate: '+String(reason?.message??reason));
          requireJourney(false,'review-triage-findings',state);
        }
        const runId=await renderer.evaluate(`document.querySelector('.review-workspace-card').dataset.reviewRunId`);
        if (viewport.width===1280) {
          // The page's notice sits in the header band, as on the manuscript: with 审阅 at its top it lies on none of the Run header's
          // controls (查看计划 among them), and its 撤销 is pressed by the pointer. Read at the window's own size, not an emulated
          // one. The pointer on the notice keeps it showing; the wheel, over it, brings the page to its top.
          at('review-notice-header-band');
          await renderer.send('Emulation.clearDeviceMetricsOverride');
          const noticeFinding=await renderer.evaluate(`document.querySelector('article.review-finding[data-status="pending"] [data-review-action="reject"]')?.closest('article').dataset.findingId ?? null`);
          requireJourney(typeof noticeFinding==='string','review-notice-finding');
          await pressReviewControl(renderer, waitFor, `article.review-finding[data-finding-id="${noticeFinding}"] [data-review-action="reject"]`, 'review-notice-reject', null, { wheel: true });
          const undoPoint=`(() => { const toast=document.querySelector('[data-toast]'), button=toast?.querySelector('button'); if(!toast||toast.hidden||button?.textContent!=='撤销')return null; const r=button.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()`;
          await waitFor(renderer, `${undoPoint}!==null`, 'review-notice-shown');
          const undoAt=await renderer.evaluate(undoPoint);
          requireJourney(undoAt!==null,'review-notice-still-shown');
          await renderer.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:undoAt.x,y:undoAt.y,button:'none',buttons:0});
          for (let turn=0; turn<20; turn+=1) {
            const offset=await renderer.evaluate('scrollY');
            if (offset===0) break;
            await renderer.send('Input.dispatchMouseEvent',{type:'mouseWheel',x:undoAt.x,y:undoAt.y,deltaX:0,deltaY:-offset});
            await renderer.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
          }
          const band=await renderer.evaluate(`(() => { const toast=document.querySelector('[data-toast]'), box=toast.getBoundingClientRect(), undo=toast.querySelector('button'), u=undo?.getBoundingClientRect();
            const controls=Array.from(document.querySelectorAll('.review-run-heading :is(button, summary)')).filter((node)=>node.checkVisibility()&&node.getBoundingClientRect().height>0);
            const clear=controls.filter((node)=>{const r=node.getBoundingClientRect();return r.top>=0&&r.left>=0&&r.right<=innerWidth&&r.bottom<=innerHeight&&node.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));});
            return { shown: !toast.hidden, scrollY, window: [innerWidth, innerHeight], toast: [box.left, box.top, box.right, box.bottom], inside: box.left>=0&&box.top>=0&&box.right<=innerWidth&&box.bottom<=innerHeight,
              controls: controls.length, clear: clear.length, plan: clear.some((node)=>node.dataset.reviewAction==='view-plan'),
              undo: !!undo && undo.contains(document.elementFromPoint(u.left+u.width/2,u.top+u.height/2)) }; })()`);
          requireJourney(band.shown===true && band.scrollY===0 && band.inside===true && band.controls>=5 && band.clear===band.controls && band.plan===true && band.undo===true, 'review-notice-clear-of-header', band);
          for (const type of ['mousePressed','mouseReleased']) await renderer.send('Input.dispatchMouseEvent',{type,x:undoAt.x,y:undoAt.y,button:'left',buttons:type==='mousePressed'?1:0,clickCount:1});
          await waitFor(renderer, `document.querySelector('article.review-finding[data-finding-id="${noticeFinding}"]')?.dataset.status==='pending' && (document.querySelector('[data-toast]')?.textContent ?? '').startsWith('已撤回拒绝')`, 'review-notice-undo-pressed');
          // The pointer leaves the notice, so it goes by itself before the stage goes on.
          await renderer.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:Math.round(band.window[0]/2),y:Math.round(band.window[1]/2),button:'none',buttons:0});
          await waitFor(renderer, `document.querySelector('[data-toast]')?.hidden===true`, 'review-notice-gone', 15_000);
          await renderer.send('Emulation.setDeviceMetricsOverride',{...viewport,deviceScaleFactor:1,mobile:false});
          await waitFor(renderer, `innerWidth===${viewport.width} && innerHeight===${viewport.height}`, 'review-notice-viewport-back');
        }
        await triageClick(renderer,'[data-review-filter="status"] [data-filter-value="pending"]');
        await waitFor(renderer, `document.querySelector('[data-review-filter="status"] [data-filter-value="pending"][aria-pressed="true"]')!==null`, 'review-triage-filter');
        // The large Run reads (#1592): its first page is on screen, no refused read is standing, and a second page is offered.
        await waitFor(renderer, `document.querySelector('.review-workspace-card')?.dataset.reviewRead===undefined && document.querySelector('.review-read-failed')===null && document.querySelector('[data-review-action="more-findings"]')?.disabled===false`, 'review-triage-second-page-offered');
        // 下一条待处理 is #1523's view.nextPending (Alt+↓ on Windows): the review page answers the same command.
        // A pending annotation may come first. R there opens a note and A must never apply it.
        // Step through the real filter order to the single-ellipsis suggestions on the tester's edited block.
        const focusTesterEdit = async () => {
          const walk = await renderer.evaluate(`(async () => {
            const { run } = await window.ai7.inspectReviewWorkspace({reviewRunId:${JSON.stringify(runId)}, findingsAfterOrdinal:null, categoryId:null, severity:null, status:'pending', chapterBlockId:null});
            const suggestions = new Set(run.findings.filter(f => f.blockId === window.__j05TriageBlock && f.output === 'change-suggestion' &&
              f.quote === '…' && f.replacement === '……').map(f => f.findingId));
            const pending = Array.from(document.querySelectorAll('article.review-finding[data-status="pending"]')).filter(card => card.getClientRects().length);
            const first = pending.findIndex(card => suggestions.has(card.dataset.findingId));
            return first < 0 ? [] : pending.slice(0, first + 1).map(card => card.dataset.findingId);
          })()`);
          requireJourney(walk.length > 0, 'review-keyboard-suggestions');
          for (const id of walk) {
            await press(renderer,'ArrowDown',1);
            await waitFor(renderer, `(${ACTIVE_CARD})?.dataset.findingId===${JSON.stringify(id)} && (${ACTIVE_CARD})?.dataset.status==='pending'`, 'review-keyboard-next-in-order');
          }
        };
        await focusTesterEdit();
        const decided=[];
        let outside=0;
        // R, A, R, then R until a decision has moved focus to a card that was not wholly in the window before it, at least once.
        for (let index=0; index<3 || outside===0; index+=1) {
          requireJourney(index<24,'review-keyboard-next-not-wholly-visible',{decided});
          const state=await renderer.evaluate(`(() => { const card=${ACTIVE_CARD}; const next=Array.from(document.querySelectorAll('article.review-finding[data-status="pending"]')).find((node)=>node!==card && (card.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)); return {id:card?.dataset.findingId??null, next:next?.dataset.findingId??null, hidden:next!==undefined && next.getBoundingClientRect().bottom>innerHeight+1}; })()`);
          requireJourney(state.id!==null && !decided.includes(state.id),'review-keyboard-focused-distinct',{state,decided});
          if (state.hidden) outside+=1;
          await press(renderer,index===1?'a':'r');
          decided.push(state.id);
          // Decided in place; focus moves to the next pending card — the one not wholly in view before — and it is now wholly inside
          // the window, so the next key decides what is seen.
          // (1 px for subpixel layout, here and in the before-test: a card scrolled to the nearest edge can end a fraction past it.)
          const landed=`(() => { const card=document.querySelector('article[data-finding-id='+JSON.stringify(${JSON.stringify(state.id)})+']'); const next=${ACTIVE_CARD}; if(card?.dataset.status!=='handled'||!next||next===card)return false; if(${JSON.stringify(state.next)}!==null && next.dataset.findingId!==${JSON.stringify(state.next)})return false; const r=next.getBoundingClientRect(); return r.top>=-1 && r.bottom<=innerHeight+1; })()`;
          try {
            await waitFor(renderer, landed, 'review-keyboard-decided-next-in-view');
          } catch {
            requireJourney(false, 'review-keyboard-decided-next-in-view', {state, index, now: await renderer.evaluate(`(() => { const card=document.querySelector('article[data-finding-id='+JSON.stringify(${JSON.stringify(state.id)})+']'); const next=${ACTIVE_CARD}; const r=next?.getBoundingClientRect(); return {decided:card?.dataset.status??null, decidedOutput:card?.dataset.output??null, active:document.activeElement?.tagName+'.'+(document.activeElement?.className??''), focused:next?.dataset.findingId??null, top:r?.top??null, bottom:r?.bottom??null, innerHeight}; })()`)});
          }
        }
        // What the service recorded for every decided finding, not the card's own words.
        await waitFor(renderer, `(async () => { const runId=document.querySelector('.review-workspace-card')?.dataset.reviewRunId; const ids=${JSON.stringify(decided)}; let after=null; const found=new Map(); for (let page=0; page<8 && found.size<ids.length; page+=1) { const run=(await window.ai7.inspectReviewWorkspace({reviewRunId:runId, findingsAfterOrdinal:after, categoryId:null, severity:null, status:null, chapterBlockId:null})).run; for (const item of run.findings) if (ids.includes(item.findingId)) found.set(item.findingId,item.status); if(!run.findingsTruncated)break; after=run.findings.at(-1).ordinal; } return ids.every((id)=>found.get(id)==='handled'); })()`, 'review-keyboard-service-statuses');
        // After the keyboard walk, whose start depends on where the page stands, so this click does not move it.
        if (viewport.width===1280) {
          // The Run's report is read in part too: its 发现详单 says how much is shown, and 显示更多 reads the next page through
          // the service's report paging (#1592), by a real click.
          const REPORT_PART=`[data-review-part-path="run.report.record.findings.entries"]`;
          const REPORT_STATE=`(() => { const part=document.querySelector(${JSON.stringify(REPORT_PART)}); const line=part?.querySelector('.review-part-paging')?.textContent??''; const shown=/已显示 ([0-9]+) [/] ([0-9]+) 条。/.exec(line); return {rows:part?.querySelectorAll('li').length??0, shown:shown===null?null:Number(shown[1]), total:shown===null?null:Number(shown[2]), failed:part?.querySelector('.review-page-failed')?.textContent??null}; })()`;
          const report=await renderer.evaluate(REPORT_STATE);
          requireJourney(report.rows>0 && report.shown===report.rows && report.total>report.rows && report.failed===null, 'review-report-page-offered', report);
          await triageClick(renderer,`${REPORT_PART} .review-part-paging button`);
          await waitFor(renderer, `(() => { const now=${REPORT_STATE}; return now.failed===null && now.rows>${report.rows} && (now.shown===null ? now.rows===${report.total} : now.shown===now.rows && now.total===${report.total}); })()`, 'review-report-page-read');
        }
        // The way back re-reads under the same filter: the decided cards leave the pending list, so compare with that read.
        await triageClick(renderer,'[data-review-filter="status"] [data-filter-value="pending"]');
        await waitFor(renderer, `document.querySelector('[data-review-filter="status"] [data-filter-value="pending"][aria-pressed="true"]')!==null && ${JSON.stringify(decided)}.every((id)=>document.querySelector('article[data-finding-id='+JSON.stringify(id)+']')===null) && document.querySelector('article.review-finding')!==null`, 'review-return-filter-reread');
        // 历史 ▾ open — by a real click unless this Book's 审阅 kept it open from the previous form — so the way back has a fold to keep.
        if (await renderer.evaluate(`document.querySelector('.review-history-fold')?.open===false`)) await triageClick(renderer,'.review-history-fold > summary');
        await waitFor(renderer, `document.querySelector('.review-history-fold')?.open===true`, 'review-return-history-open');
        // The second page of findings, by a real click, so the way back has two pages to keep.
        const onePage=await renderer.evaluate(`document.querySelectorAll('article.review-finding').length`);
        await triageClick(renderer,'[data-review-action="more-findings"]');
        await waitFor(renderer, `document.querySelectorAll('article.review-finding').length>${onePage} && document.querySelector('.review-read-failed')===null`, 'review-return-second-page-read');
        await focusTesterEdit();
        await waitFor(renderer, `document.activeElement?.matches('article.review-finding[data-status="pending"]')===true`, 'review-return-next-pending-focused');
        const kept=await renderer.evaluate(`document.activeElement.dataset.findingId`);
        const keptMark=await renderer.evaluate(`document.activeElement.dataset.markId??null`);
        requireJourney(keptMark!==null, 'review-return-finding-marked', {kept});
        const PLACE = `(() => { const groups={}; for (const group of document.querySelectorAll('section.review-group[data-review-category]')) groups[group.dataset.reviewCategory]=group.querySelector('details.review-category-fold')?.open===true; return {groups, history:document.querySelector('.review-history-fold')?.open===true, findings:document.querySelectorAll('article.review-finding').length, more:document.querySelector('[data-review-action="more-findings"]')?.textContent??null, scroll:document.scrollingElement.scrollTop, maxScroll:document.scrollingElement.scrollHeight-innerHeight, card:document.activeElement?.closest('article.review-finding')?.getBoundingClientRect().top??null, layout:(() => { const kept=document.querySelector('article.review-finding[data-finding-id="'+(document.activeElement?.closest('article.review-finding')?.dataset.findingId??'')+'"]'); const stop=document.querySelector('.review-workspace-card'); if(!kept||!stop)return null; const name=(node)=>node.tagName.toLowerCase()+(node.className?'.'+String(node.className).trim().split(/ +/).join('.'):'')+Object.keys(node.dataset).slice(0,2).map((key)=>'['+key+']').join(''); const rows=[]; for (let node=kept; node&&node!==stop; node=node.parentElement) for (let before=node.previousElementSibling; before; before=before.previousElementSibling) { const r=before.getBoundingClientRect(); rows.push([name(before), Math.round(r.top+scrollY), Math.round(r.height)]); } return {kept:Math.round(kept.getBoundingClientRect().top), card:Math.round(stop.getBoundingClientRect().top+scrollY), above:rows}; })()}; })()`;
        const placed=await renderer.evaluate(PLACE);
        requireJourney(placed.findings>0 && placed.history===true && placed.card!==null, 'review-return-place-set', placed);
        await press(renderer,'Enter');
        await waitFor(renderer, `document.querySelector('[data-review-return]')!==null`, 'review-return-chip-ready');
        await triageClick(renderer,'[data-review-return]');
        await waitFor(renderer, `document.activeElement?.dataset.findingId===${JSON.stringify(kept)} && document.querySelector('[data-review-filter="status"] [data-filter-value="pending"][aria-pressed="true"]')!==null`, 'review-return-same-filter-and-finding');
        const after=await renderer.evaluate(PLACE);
        requireJourney(JSON.stringify(after.groups)===JSON.stringify(placed.groups) && after.history===placed.history && after.findings===placed.findings && after.more===placed.more, 'review-return-same-groups-and-pages', {placed, after});
        // Back where the editor was: the card they left stands where it stood in the window, once the return has settled.
        const cardTop = `document.querySelector('article.review-finding[data-finding-id='+JSON.stringify(${JSON.stringify(kept)})+']')?.getBoundingClientRect().top`;
        try {
          await waitFor(renderer, `Math.abs((${cardTop} ?? Infinity) - ${placed.card}) <= 2`, 'review-return-same-place', 10_000);
        } catch {
          requireJourney(false, 'review-return-same-place', {placed, after, now: await renderer.evaluate(`({card:${cardTop}, scroll:document.scrollingElement.scrollTop})`)});
        }
        await press(renderer,'Enter');
        await waitFor(renderer, `document.querySelector('[data-screen="editor"]')!==null`, 'review-triage-back-on-text');
        // Enter asked for this finding's mark too, and its card is read after the text is on screen: when it lands it scrolls itself
        // into view and takes the focus. Landing late, it moved the text between two readings of the place in the stage below (#1967).
        await waitFor(renderer, `document.querySelector('[data-mark-card='+JSON.stringify(${JSON.stringify(keptMark)})+']')?.contains(document.activeElement)===true`, 'review-triage-mark-card-landed');
        // Beyond the first 400 marks (#1604): the sentence, 显示更多, and a filtered step that goes straight to the last mark.
        await commentsMarksPaging(renderer, requireJourney, waitFor, at, viewport.width===1280);
        // The Book as the stage found it: this Run's remaining 「…」 suggestions are accepted together with the product's own
        // 批量采纳机械修正, so no pending suggestion of this stage is left for the stages after it.
        await sidebarNavigate(renderer, SIDEBAR.section('review'), 'open-review');
        await waitFor(renderer, `document.querySelector('.review-workspace-card')?.dataset.reviewRunId===${JSON.stringify(runId)} && document.querySelector('section[data-review-category="local-text-check"] [data-review-action="batch-prepare"]')?.disabled===false`, 'review-triage-cleanup-ready');
        await triageClick(renderer,'section[data-review-category="local-text-check"] [data-review-action="batch-prepare"]');
        await waitFor(renderer, `document.querySelector('[data-review-action="batch-confirm"]')?.disabled===false`, 'review-triage-cleanup-confirm-ready');
        await triageClick(renderer,'[data-review-action="batch-confirm"]');
        try {
          await waitFor(renderer, `document.querySelector('.review-batch-applied [data-review-action="batch-undo"]')!==null`, 'review-triage-cleanup-applied');
        } catch {
          requireJourney(false, 'review-triage-cleanup-applied', await renderer.evaluate(`({strip:document.querySelector('.review-batch-strip')?.textContent??null, problem:document.querySelector('.review-problem')?.textContent??null, status:window.__j05.status(), block:window.__j05.text(window.__j05TriageBlock)?.length??null})`));
        }
        // What the Book's pending list counts: a pending finding with a mark on the manuscript. One with none (its words already
        // carry another mark) adds nothing to it and cannot be accepted.
        const leftover=`(async () => (await window.ai7.inspectReviewWorkspace({reviewRunId:${JSON.stringify(runId)}, findingsAfterOrdinal:null, categoryId:null, severity:null, status:'pending', chapterBlockId:null})).run.findings.filter((item)=>item.markId!==null).map((item)=>[item.ordinal,item.quote,item.output,item.markStatus,item.anchorState]))()`;
        // The whole-Book check also left 批注 (on 「著」) open on the manuscript: each is marked handled from its own card's ⋯ menu.
        const NOTE=`article.review-finding[data-status="pending"][data-output="annotation"]`;
        for (let note=0; note<16 && await renderer.evaluate(`document.querySelector('${NOTE} details.review-card-more')!==null`); note+=1) {
          const id=await renderer.evaluate(`document.querySelector('${NOTE}').dataset.findingId`);
          const card=`article.review-finding[data-finding-id="${id}"]`;
          await triageClick(renderer,`${card} details.review-card-more > summary`);
          await triageClick(renderer,`${card} [data-review-action="mark-handled"]`);
          await waitFor(renderer, `document.querySelector('${card}')?.dataset.status==='handled'`, 'review-triage-cleanup-note-handled');
        }
        try {
          await waitFor(renderer, `${leftover}.then((items)=>items.length===0)`, 'review-triage-cleanup-none-pending', 20_000);
        } catch {
          requireJourney(false, 'review-triage-cleanup-none-pending', await renderer.evaluate(leftover));
        }
        await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), 'open-manuscript');
        await waitFor(renderer, `document.querySelector('[data-screen="editor"]')!==null`, 'review-triage-cleanup-back-on-text');
        // Home again: the stages after this block read the Book's first page.
        await railJump(renderer, waitFor, requireJourney, 0, 'review-triage-home-jump');
        await waitFor(renderer, `document.querySelector('[data-testid="manuscript-editor"] [data-block-id]')?.dataset.blockId===window.__j05HomeBlock`, 'review-triage-home-loaded');
      }
    } finally { await renderer.send('Emulation.clearDeviceMetricsOverride'); }

    await commentsPaneForms(renderer, requireJourney, waitFor, at, 'apply');
    await commentsTriageForms(renderer, requireJourney, waitFor, at);

    at('editor-revision');
    // Inline revision editing (#1428): ordinary input creates cards after settle, with automatic application or pending redlines.
    await assertRenderer(renderer, `(() => { const toggle=document.querySelector('[data-editor-input-mode-toggle]'); if(toggle?.dataset.inputMode==='direct-edit') { toggle.click(); document.querySelector('[data-edit-method="auto"]').click(); } return true; })()`, 'revision-reading-mode');
    await waitFor(renderer, `${READING_REVISION} && document.querySelector('[data-editor-input-mode-toggle]').textContent==='修订 · 自动应用 ▾' && document.querySelector('[data-editor-input-mode-toggle]').dataset.autoApply==='true'`, 'revision-reading-mode-ready');
    await assertRenderer(renderer, `(() => { const segmenter=new Intl.Segmenter('zh-CN',{granularity:'grapheme'}); const block=Array.from(document.querySelectorAll('[data-testid="manuscript-editor"] > p[data-block-id]')).filter((node)=>!node.querySelector('.editorial-mark') && Array.from(segmenter.segment((node.textContent??'').slice(0,40))).length===40)[1]; if(!block)return false; window.__j05RevBlock=block.dataset.blockId; window.__j05RevOriginal=window.__j05.text(block.dataset.blockId); return typeof window.__j05RevOriginal==='string'; })()`, 'revision-block');
    // Typing over a selection writes in place; its settle creates an applied editor card without a composer.
    await selectInlineRevision(renderer, 'revision-select');
    await renderer.send('Input.insertText', { text: REVISED_TEXT });
    await waitFor(renderer, `window.__j05.composer()===null && window.__j05.block(window.__j05RevBlock)?.querySelector('.inline-track-ins')!==null`, 'revision-inline-draft');
    await waitFor(renderer, `(() => { const block=window.__j05.block(window.__j05RevBlock); const badge=block?.querySelector('.editorial-mark-applied-badge'); const mark=block?.querySelector('.editorial-mark-change-suggestion[data-mark-status="applied"][data-mark-source="editor"]'); return window.__j05.composer()===null && window.__j05.text(window.__j05RevBlock)===window.__j05RevOriginal.slice(0,4)+${JSON.stringify(REVISED_TEXT)}+window.__j05RevOriginal.slice(8) && badge?.getAttribute('aria-label')?.startsWith('✎ 已改') && badge.textContent==='' && mark!==null && block.dataset.markRevised==='true'; })()`, 'revision-applied-with-badge');
    await assertRenderer(renderer, `(() => { const badge=window.__j05.block(window.__j05RevBlock).querySelector('.editorial-mark-applied-badge'); window.__j05RevMark=badge.dataset.appliedMarkId; badge.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,button:0})); return typeof window.__j05RevMark==='string'; })()`, 'revision-badge-click');
    await waitFor(renderer, `(() => { const pane=document.querySelector('#manuscript-comments-pane'); const card=pane?.querySelector('[data-comment-card="'+window.__j05RevMark+'"]'); return pane?.hidden===false && card?.className.includes('editorial-mark-card-active') && card.querySelector('[data-mark-block="original"]')?.textContent.includes('修改前') && card.querySelector('[data-mark-block="proposed"]')?.textContent.includes(${JSON.stringify(REVISED_TEXT)}) && card.querySelector('[data-mark-block="rationale"]')?.textContent==='编辑修订' && card.querySelector('[data-mark-action="reverse-revision"]')?.disabled===false; })()`, 'revision-card-forward');
    await assertRenderer(renderer, `(() => { const control=document.querySelector('#manuscript-comments-pane [data-comment-card="'+window.__j05RevMark+'"] [data-mark-action="reverse-revision"]'); control.click(); return true; })()`, 'revision-undo');
    await waitFor(renderer, `window.__j05.text(window.__j05RevBlock)===window.__j05RevOriginal && window.__j05.block(window.__j05RevBlock)?.querySelector('.editorial-mark-applied-badge')===null`, 'revision-undo-restores', 30_000);
    await settled(renderer, 'revision-settled');

    await assertRenderer(renderer, `(() => { document.querySelector('[data-editor-input-mode-toggle]').click(); document.querySelector('[data-edit-method="confirm"]').click(); return true; })()`, 'revision-toggle-off');
    await waitFor(renderer, `document.querySelector('[data-editor-input-mode-toggle]')?.dataset.autoApply==='false'`, 'revision-toggle-off-ready');
    await selectInlineRevision(renderer, 'revision-pending-select');
    await renderer.send('Input.insertText', { text: REVISED_TEXT });
    await waitFor(renderer, `(() => { const block=window.__j05.block(window.__j05RevBlock); const mark=block?.querySelector('[data-mark-status="open"][data-mark-source="editor"]'); if(!mark)return false; window.__j05PendingMark=mark.dataset.markId; return document.querySelector('[data-editor-persistence]')?.dataset.editorPersistence==='confirmed' && block.querySelector('.inline-track-del')!==null && block.querySelector('.inline-track-ins')!==null && block.classList.contains('paragraph-revision-bar'); })()`, 'revision-pending-redline', 30_000);
    await waitFor(renderer, `document.querySelector('[data-comment-card="'+window.__j05PendingMark+'"] [data-mark-action="reverse-revision"]')?.textContent==='忽略/还原'`, 'revision-pending-card');
    await commentsSelectMark(renderer, requireJourney, waitFor, await renderer.evaluate('window.__j05PendingMark'));
    await assertRenderer(renderer, `(() => { document.querySelector('[data-comment-card="'+window.__j05PendingMark+'"] [data-mark-action="reverse-revision"]').click(); return true; })()`, 'revision-pending-ignore');
    await waitFor(renderer, `window.__j05.text(window.__j05RevBlock)===window.__j05RevOriginal && window.__j05.block(window.__j05RevBlock)?.querySelector('.inline-track-del')===null`, 'revision-ignore-restores', 30_000);
    await settled(renderer, 'revision-ignore-settled');
    await selectInlineRevision(renderer, 'revision-ime-select');
    await assertRenderer(renderer, `(() => { window.__j05ImeJournal=Number(document.querySelector('[data-editor-persistence]').dataset.journalSequence); return true; })()`, 'revision-ime-journal');
    await renderer.send('Input.imeSetComposition', { text: REVISED_TEXT, selectionStart: REVISED_TEXT.length, selectionEnd: REVISED_TEXT.length });
    await assertRenderer(renderer, `(async () => { await new Promise((resolve)=>setTimeout(resolve,900)); const editor=document.querySelector('[data-testid="manuscript-editor"]'); return editor.dataset.composing==='true' && Number(document.querySelector('[data-editor-persistence]').dataset.journalSequence)===window.__j05ImeJournal && !window.__j05.block(window.__j05RevBlock).querySelector('[data-mark-status="open"][data-mark-source="editor"]'); })()`, 'revision-ime-no-card-before-end');
    await renderer.send('Input.insertText', { text: REVISED_TEXT });
    await waitFor(renderer, `(() => { const mark=window.__j05.block(window.__j05RevBlock)?.querySelector('[data-mark-status="open"][data-mark-source="editor"]'); if(!mark)return false; window.__j05PendingMark=mark.dataset.markId; return document.querySelector('[data-comment-card="'+window.__j05PendingMark+'"] [data-mark-action="reverse-revision"]')?.textContent==='忽略/还原'; })()`, 'revision-ime-card-after-end', 30_000);
    await commentsSelectMark(renderer, requireJourney, waitFor, await renderer.evaluate('window.__j05PendingMark'));
    await assertRenderer(renderer, `(() => { document.querySelector('[data-comment-card="'+window.__j05PendingMark+'"] [data-mark-action="reverse-revision"]').click(); return true; })()`, 'revision-ime-ignore');
    await waitFor(renderer, `window.__j05.text(window.__j05RevBlock)===window.__j05RevOriginal`, 'revision-ime-restores', 30_000);
    await settled(renderer, 'revision-ime-settled');
    await selectInlineRevision(renderer, 'revision-paste-select');
    await assertRenderer(renderer, `(() => { const data=new DataTransfer(); data.setData('text/plain',${JSON.stringify(REVISED_TEXT)}); document.querySelector('[data-testid="manuscript-editor"]').dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true})); return true; })()`, 'revision-paste');
    await waitFor(renderer, `(() => { const mark=window.__j05.block(window.__j05RevBlock)?.querySelector('[data-mark-status="open"][data-mark-source="editor"]'); if(!mark)return false; window.__j05PendingMark=mark.dataset.markId; return document.querySelector('[data-comment-card="'+window.__j05PendingMark+'"] [data-mark-action="accept-and-apply"]')?.textContent==='应用修改'; })()`, 'revision-paste-card', 30_000);
    await assertRenderer(renderer, `(() => { document.querySelector('[data-testid="manuscript-editor"]').focus(); return true; })()`, 'revision-undo-focus');
    await press(renderer, 'z', 2);
    await waitFor(renderer, `window.__j05.text(window.__j05RevBlock)===window.__j05RevOriginal && !window.__j05.block(window.__j05RevBlock)?.querySelector('.inline-track-del')`, 'revision-history-undo', 30_000);
    await settled(renderer, 'revision-history-undo-settled');
    await assertRenderer(renderer, `(() => { const editor=document.querySelector('[data-testid="manuscript-editor"]'); editor.focus(); return document.activeElement===editor && editor.dataset.operationLocked==='false' && editor.getAttribute('aria-readonly')==='false'; })()`, 'revision-redo-focus');
    await press(renderer, 'z', 10);
    await waitFor(renderer, `document.querySelector('[data-comment-card="'+window.__j05PendingMark+'"] [data-mark-action="accept-and-apply"]')?.textContent==='应用修改' && window.__j05.block(window.__j05RevBlock)?.querySelector('.inline-track-del')!==null`, 'revision-history-redo', 30_000);
    await settled(renderer, 'revision-history-redo-settled');
    await commentsSelectMark(renderer, requireJourney, waitFor, await renderer.evaluate('window.__j05PendingMark'));
    await assertRenderer(renderer, `(() => { document.querySelector('[data-comment-card="'+window.__j05PendingMark+'"] [data-mark-action="accept-and-apply"]').click(); return true; })()`, 'revision-pending-apply');
    await waitFor(renderer, `window.__j05.block(window.__j05RevBlock)?.querySelector('.editorial-mark-applied-badge')!==null && window.__j05.block(window.__j05RevBlock)?.querySelector('.inline-track-del')===null`, 'revision-pending-applied');
    await settled(renderer, 'revision-pending-settled');

    at('ai-locks');
    // Earlier missing-connection checks removed the placeholder. Restore it before opening the chooser; locked text
    // is still refused before execution, so this stage sends no model request.
    fastCredentialSaved = true;
    fastCredentialReference = await renderer.evaluate(`window.ai7.saveModelServiceCredential({connectionName:'J05 selected Fast',secret:${JSON.stringify(fastSecret)}}).then(settings=>settings.routeChoice.routes.find(route=>route.route==='deepseek-open-platform')?.connection?.credentialReference)`);
    requireJourney(typeof fastCredentialReference==='string','scoped-placeholder-reference');
    // 🔒 锁定 (Issue #1412) in ordinary mode: the selection's paragraph is locked from the menu and drawn with its badge; the menu then
    // offers 解锁; 就选中部分让 AI 修改… on only locked words is refused before any model is asked; the badge unlocks it again.
    const lockBlock = await renderer.evaluate(`(() => { const segmenter=new Intl.Segmenter('zh-CN',{granularity:'grapheme'}); const block=Array.from(document.querySelectorAll('[data-testid="manuscript-editor"] > p[data-block-id]')).filter((node)=>!node.querySelector('.editorial-mark') && node.dataset.blockId!==window.__j05RevBlock && Array.from(segmenter.segment((node.textContent??'').slice(0,40))).length===40)[1]; if(!block)return null; window.__j05LockOriginal=window.__j05.text(block.dataset.blockId); return block.dataset.blockId; })()`);
    requireJourney(typeof lockBlock === 'string', 'lock-block');
    await openSelectionMenu(renderer, lockBlock, 2, 10, 'lock-menu');
    await chooseMenuItem(renderer, 'ai-lock-selection', 'lock-choose');
    await waitFor(renderer, `(() => { const block=window.__j05.block(${JSON.stringify(lockBlock)}); const badge=block?.querySelector('[data-ai-lock-block]'); return block?.dataset.aiLocked==='true' && badge?.getAttribute('aria-label')?.startsWith('已锁定：AI 生成或改写时此段保持原样') && badge.textContent==='' && window.__j05.text(${JSON.stringify(lockBlock)})===window.__j05LockOriginal && window.__j05.notice().startsWith('已锁定 1 段'); })()`, 'lock-drawn');
    await openSelectionMenu(renderer, lockBlock, 2, 10, 'lock-menu-again');
    await assertRenderer(renderer, `window.__j05.item('ai-unlock-selection')?.disabled===false && window.__j05.item('ai-lock-selection')===null && window.__j05.item('scoped-ai-edit')?.disabled===false`, 'lock-menu-offers-unlock');
    await chooseMenuItem(renderer, 'scoped-ai-edit', 'scoped-edit-choose');
    await waitFor(renderer, `document.querySelector('[data-scoped-ai-edit="composer"] [data-scoped-ai-edit-scope="selected"]')?.checked===true && document.activeElement===document.querySelector('[data-scoped-ai-edit="instruction"]') && document.querySelector('[data-scoped-ai-edit="polish"]')?.textContent==='润色文字'`, 'scoped-edit-composer');
    await waitFor(renderer, `!document.querySelector('[data-scoped-ai-edit="composer"] .dispatch-chooser summary')?.textContent.includes('加载中')`, 'scoped-choice-ready');
    try {
      for (const [width, height] of [[1280, 800], [1008, 681]]) {
        at(width===1280 ? 'scoped-dispatch-wide' : 'scoped-dispatch-gate');
        await renderer.send('Emulation.setDeviceMetricsOverride', {width,height,deviceScaleFactor:1,mobile:false});
        // #1542: the reading measure decides the sidebar's form after the resize has laid out, so the composer settles a frame or two
        // later (at 1008 the full sidebar first stands beside the docked 批注栏). Wait for that form and two still frames, then check.
        const resized = `(() => { const root=document.documentElement, form=document.querySelector('[data-scoped-ai-edit="composer"]'); return {rightColumn:root.dataset.rightColumn??null,sidebar:root.dataset.sidebar??null,fits:form?form.scrollWidth<=form.clientWidth:null}; })()`;
        if (localDebugEnabled()) recordDebugDetail('J-05', `scoped composer right after ${width}x${height}: ${JSON.stringify(await renderer.evaluate(resized))}`);
        await waitFor(renderer, `innerWidth===${width} && innerHeight===${height} && (!['icons','overlay'].includes(document.documentElement.dataset.rightColumn) || document.documentElement.dataset.sidebar==='icons') && new Promise(resolve=>{const box=()=>JSON.stringify(document.querySelector('[data-scoped-ai-edit="composer"]')?.getBoundingClientRect());const first=box();requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(first!==undefined&&box()===first)));})`, 'scoped-dispatch-settled');
        // The same conjunction as before, returned with its parts so a failure says which one held.
        const reachable = await renderer.evaluate(`(async () => {const form=document.querySelector('[data-scoped-ai-edit="composer"]');if(!form)return {pass:false,form:false,rightColumn:document.documentElement.dataset.rightColumn??null};form.scrollIntoView({block:'nearest'});await new Promise(resolve=>requestAnimationFrame(resolve));const summary=form.querySelector('.dispatch-chooser summary');summary.focus();const button=form.querySelector('[data-scoped-ai-edit="submit"]'),box=button.getBoundingClientRect();const focused=document.activeElement===summary,label=summary.textContent,inView=box.left>=0 && box.top>=0 && box.right<=innerWidth && box.bottom<=innerHeight,fits=form.scrollWidth<=form.clientWidth;return {pass:focused && label.startsWith('模型 ') && inView && fits,focused,active:document.activeElement?.className??null,label,inView,box:[box.left,box.top,box.right,box.bottom],viewport:[innerWidth,innerHeight],fits,scrollWidth:form.scrollWidth,clientWidth:form.clientWidth,rightColumn:document.documentElement.dataset.rightColumn??null,sidebar:document.documentElement.dataset.sidebar??null};})()`);
        requireJourney(reachable?.pass === true, 'scoped-launch-controls-reachable', reachable);
        await chooseDispatch(renderer, waitFor, '[data-scoped-ai-edit="composer"] .dispatch-chooser', 'scoped-dispatch-pointer');
      }
    } finally { await renderer.send('Emulation.clearDeviceMetricsOverride'); }
    await assertRenderer(renderer, `(() => { const field=document.querySelector('[data-scoped-ai-edit="instruction"]'); field.value='把这段改短一点。'; field.dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('[data-scoped-ai-edit="submit"]').click(); return true; })()`, 'scoped-edit-submit');
    await waitFor(renderer, `window.__j05.status().includes('所选的段落都已锁定，AI 不会修改它们；先解锁再试。') && window.__j05.text(${JSON.stringify(lockBlock)})===window.__j05LockOriginal`, 'scoped-edit-locked-refused', 30_000);
    await assertRenderer(renderer, `(() => { const cancel=document.querySelector('[data-scoped-ai-edit="cancel"]'); if(cancel instanceof HTMLButtonElement) cancel.click(); return document.querySelector('[data-scoped-ai-edit="composer"]')===null; })()`, 'scoped-edit-closed');
    await assertRenderer(renderer, `(() => { const badge=window.__j05.block(${JSON.stringify(lockBlock)})?.querySelector('[data-ai-lock-block]'); if(!badge)return false; badge.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,button:0})); return true; })()`, 'unlock-badge-click');
    await waitFor(renderer, `window.__j05.block(${JSON.stringify(lockBlock)})?.dataset.aiLocked===undefined && !window.__j05.block(${JSON.stringify(lockBlock)})?.querySelector('[data-ai-lock-block]') && window.__j05.notice().startsWith('已解锁 1 段')`, 'unlocked', 30_000);
    await settled(renderer, 'locks-settled');


    at('completion-browser-close');
    await close();
    journeyCompleted = true;
  } finally {
    try {
      // Only a Journey that finished names its cleanup; one that failed keeps the stage it failed at.
      if (journeyCompleted) at('completion-cleanup');
      await cancellation.cleanup();
    } finally {
      cancellation.dispose();
    }
  }
}

await main().catch((error) => reportJourneyFailure('J-05', location, error));
