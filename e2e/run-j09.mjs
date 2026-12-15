import { IMPORT_LANDING } from './short-navigation.mjs';
import { chooseImportTarget } from './import-page.mjs';
import { pointerClick } from './dispatch-chooser.mjs';
import { launchTaskFromBar, chooseLaunchOption, openLaunchOptions, setLaunchBudget } from './launch-task-bar.mjs';
import { assertReachable, pressReachable, wheelIntoView } from './task-card-reach.mjs';
import { attentionNoticeClearsMenu, attentionNoticeHolds, closeTaskDrawer, pressQuietResult, READ_CARET } from './attention-notice.mjs';
import { planViewExpression, statusCardExpression, taskCardFactsExpression } from './task-status-card.mjs';
import { paletteReachesEveryWindow } from './palette-pass.mjs';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { arch, platform, release, tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DIRECT_EDIT, CAPTURE_JOURNAL_EDIT, journalEditPersisted, attachProductOutput, installJourneyCancellationCleanup, journeyCheckFailure, localDebugEnabled, recordDebugDetail, reportJourneyFailure, settleOnBrowserDisconnect, SIDEBAR, SIDEBAR_ICONS_ONLY, SIDEBAR_LIBRARY_READY, sidebarNavigate, runJ14DarkPass } from './controller.mjs';
import { assertSecretsAbsentFromDataRoot, recoverSyntheticCredentialCleanupState, removeSyntheticCredentialWithElectron } from './credential-cleanup.mjs';

// J-09 (Issue #424, plan slice S78): 待我处理 — a cross-Book attention view (editor-surfaces §8.1, V2-UX-ATTN-001
// to 009, IA-007). Two Books are made from the one admitted input, exact `sample1`, through the product's own
// UI: on the first, a launch with no executable route records a baseline analysis Run that is blocked before
// dispatch; on the second, a launch bound to the J-04 model adapter completes one. The header counts the blocked
// Run alone; ordinary one-step starts create no preapproval decision. The four groups retain their fixed order,
// with 等待你的决定 and 运行中与已暂停 empty, and the
// completion under 最近完成. Each item opens its own record in the window that asked; reading the view moves no
// stored byte; and the view is reached, read and left by keyboard, reflows at 200% and keeps its shapes and
// rules in forced colours.
//
// Concurrent Book work (Issue #49, plan slice S14; ADR 0021, V2-UX-CONC-001 to 009) follows in the same launch, with
// J-10's unit hold holding each Run's reading range in flight: a third Book is made from the same input; 甲's first
// baseline and 丙's execute at once, and 乙's range update, started while both places are taken, waits as 排队中 —
// recorded, nothing sent — in the Task Drawer, on ②A and in 待我处理, which lists the three by Book and counts none.
// A second Book window opens through 工作概览 → 打开另一本图书 (Issue #632): both windows show the same attention
// items, words and count, and follow 甲 pausing and 乙 starting without taking the main window's manuscript focus.
// 暂停 on 甲 hands its place to 乙, whose Run starts in the background while the editor's caret stays in 丙's
// manuscript; the editor then accepts and applies a 修改建议 on 丙 while its Run holds a range in flight — a Controlled
// Apply Effect committed beside the Run (Issue #632); 取消任务 on 丙 keeps what it read as 丙's own partial revision,
// pinned to the manuscript revision the Run was authorized on, with the applied words standing; and each Run's
// revision, attempt and record stay its own Book's.
//
// 后台处理登记 (Issue #95, plan slice S39; ADR 0048; V2-UX-ANALYSIS-016 to 021) follows: on 乙's ②A, `登记后台处理…` opens its
// disclosure first — scope, analysis, when it starts, what it binds and never does — with no starting point chosen; Escape
// closes it. Since Issue #864 the disclosure offers the Book alone or every Book of the house, the Book chosen, and holds `登记`
// until a tokens ceiling is typed too, saying what each Run is held to. Enrolled `只分析登记之后的改动` with a ceiling, the
// block names the scope and the ceiling, and it starts nothing over 乙's current analysis. The editor then edits 乙's
// manuscript and keeps the caret there: once the text has stood still, AI7 starts 同步到当前稿件 by itself — an exact Task
// whose Run Authorization's origin is the enrollment version, its plan holding the Run to the ceiling and its Run Report naming
// the Enrollment — while the screen, the Book and the focus stay the editor's. `暂停` reads 已暂停 and offers `续行`, which puts
// it back in force (Issue #864). `撤销登记…` says what revoking keeps; revoked, a further edit starts nothing, and the Run the Enrollment started, its
// authorization and its revision stay exactly as they were.
//
// The runner reads the service's projection through `window.ai7.inspectGlobalAttention()` only to cross-check
// what the page shows, and opens the product database read-only only to digest every relation before and
// after the view is read — never as the oracle of what the view says.

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SAMPLE1_PATH = resolve(ROOT, 'SampleBooks', 'sample1.docx');
const SAMPLE1_INPUT = await readFile(resolve(ROOT, 'SampleBooks', 'sample1.docx'));
const SAMPLE1_BYTES = SAMPLE1_INPUT.length;
const SAMPLE1_SHA256 = createHash('sha256').update(SAMPLE1_INPUT).digest('hex');
/** The J-04 model adapter's base fixture: every unit, the reduction and the sample of exact `sample1` answered. */
const FIXTURE_IDENTITY = 'sample1-baseline-happy';
const FIRST = Object.freeze({ title: '待我处理旅程甲' });
const SECOND = Object.freeze({ title: '待我处理旅程乙' });
const THIRD = Object.freeze({ title: '待我处理旅程丙' });
const SAMPLE1_UNITS = 8;
/** The 修改建议 the editor applies on 丙 while its Run holds a range in flight (Issue #632): six graphemes, replaced by synthetic words. */
const APPLY_RANGE = Object.freeze([20, 26]);
const APPLIED_TEXT = '〔并行应用〕';
const GROUP_LABELS = Object.freeze(['异常与结果待确认', '等待你的决定', '运行中与已暂停', '最近完成']);
// The screen's own words (`src/renderer/global-attention-labels.ts`), pinned there by its unit suite.
const REASON_BLOCKED = '模型服务当前不可用，任务尚未开始。';
// A start waiting on the instance's concurrency governor (Issue #49, S14; CONC-007), in 待我处理's words and the bar's
// (`src/renderer/task-drawer-labels.ts`), pinned there by their unit suites.
// Read in developer mode (the service's words, #1531 last look S8); ordinary mode reads 「排队中，轮到后自动开始。」.
const REASON_WAITING_CAPACITY = '正在等运行名额，轮到后自动开始。';
const QUEUED_NOTE = '排队中：正在运行的任务结束后，这项任务自动开始；在此之前什么都没有发送，也不产生用量';
// 后台处理登记's words (`src/service/background-analysis-enrollments.ts`, `src/renderer/background-analysis-labels.ts`), pinned
// there by `tests/unit/background-analysis.test.ts`.
const BACKGROUND_CURRENT_LINE = '现在：分析结果与当前稿件一致，没有要做的。';
const BACKGROUND_REVOKED_LINE = '现在：已撤销：不会再开始新的后台分析。';
/** Issue #864: the ceiling 登记 requires in this Journey, its words before and after, and 暂停's line. */
const BACKGROUND_CEILING_TOKENS = 300000;
const BACKGROUND_CEILING_REQUIRED = '登记时由你设定 · 必填；书系或全部图书按书平分';
const BACKGROUND_CEILING_FIRST = '请先填写用量上限。';
const BACKGROUND_PAUSED_LINE = '现在：已暂停：继续之前不会开始新的后台分析；已经开始的运行照常进行。';
const BACKGROUND_AUTHORIZED_DETAIL = '后台分析按登记记录了运行授权。';
/**
 * The quiet period this Journey's launch sets for 后台处理登记 (`--j09-background-quiet-ms`, development-ci and J-09 only; #713
 * review, P2-7): the dispatcher then looks four times as often, and every background stage waits on its progress, not a clock.
 */
const BACKGROUND_QUIET_MS = 30_000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DEBUG_SELECTORS = new Set(['DEBUG', 'DEBUG_FILE', 'PWDEBUG', 'PWDEBUGIMPL']);
const BROWSER_CLOSE_TIMEOUT_MS = 25_000;
const BROWSER_CLOSE_TIMEOUT = journeyCheckFailure('J-09', 'browser-close-timeout');

let location = 'entry';
let runnerLifecycleIncomplete = false;

function at(next) {
  location = next;
  if (localDebugEnabled()) recordDebugDetail('J-09', `at ${next}`);
}
function requireJourney(condition, name, detail) {
  if (condition) return;
  const error = journeyCheckFailure('J-09', name);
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
  requireJourney(args.length === 2 && args[0] === '--journey' && args[1] === 'J-09', 'cli');
  requireJourney(process.versions.node === '24.18.1', 'node-runtime');
  requireJourney(
    (platform() === 'win32' && arch() === 'x64' && Number(release().split('.')[2]) >= 26_100) ||
      (platform() === 'darwin' && arch() === 'arm64' && Number(release().split('.')[0]) >= 24),
    'host-runtime',
  );
  requireJourney(localDebugEnabled() || !Object.keys(process.env).some((name) => DEBUG_SELECTORS.has(name.toUpperCase())), 'debug-environment');
}

function productEnvironment(executable) {
  const selected = { AI7_E2E_JOURNEY: 'J-09' };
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

async function digestFile(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex');
}

async function awaitFixedOperation(operation, timeoutMs, timeoutError) {
  operation.catch(() => undefined);
  let timeout;
  try {
    return await Promise.race([
      operation,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(timeoutError), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Every row of every relation of the product database, as one digest per relation, read while the product
 * runs through a separate read-only connection: what a read must leave exactly as it found it. It is never
 * the oracle of what 待我处理 says — the page and the service's own projection are.
 */
function storeDigest(dataRoot) {
  const database = new DatabaseSync(resolve(dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
  try {
    database.exec('PRAGMA query_only = ON;');
    const tables = database.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
      .map((row) => row.name);
    return Object.fromEntries(tables.map((table) => {
      const rows = database.prepare(`SELECT * FROM "${table}"`).all()
        .map((row) => JSON.stringify(row, (_key, value) => value instanceof Uint8Array ? Buffer.from(value).toString('hex') : value))
        .sort();
      return [table, createHash('sha256').update(rows.join('\n')).digest('hex')];
    }));
  } finally {
    database.close();
  }
}

// ---- the controller's own sentinel and the renderer's pipe ------------------------------------------------

/** An OS-assigned loopback listener the controller owns for the whole Journey: it must never hear a request. */
async function createLoopbackSentinel() {
  let observedRequests = 0;
  let runtimeFault = false;
  let closed = false;
  const server = createServer((_request, response) => {
    observedRequests += 1;
    response.writeHead(204);
    response.end();
  });
  server.on('error', () => { runtimeFault = true; });
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', () => rejectListen(journeyCheckFailure('J-09', 'loopback-listen')));
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const address = server.address();
  if (!(address !== null && typeof address === 'object' && address.address === '127.0.0.1' && Number.isSafeInteger(address.port) && address.port > 0)) {
    await new Promise((resolveClose) => server.close(() => resolveClose()));
    throw journeyCheckFailure('J-09', 'loopback-address');
  }
  server.unref();
  return {
    url: `http://127.0.0.1:${address.port}/j09-network-probe`,
    healthy: () => server.listening && !runtimeFault,
    observedRequests: () => observedRequests,
    close: async () => {
      if (closed) return;
      closed = true;
      await new Promise((resolveClose, rejectClose) => server.close((error) => error ? rejectClose(error) : resolveClose()));
    },
  };
}

/** Attach the sole page, or the one new Book window beside an already attached page (Issue #632). */
async function attachRenderer(browser, existingTargetId = null) {
  const guard = (request) => settleOnBrowserDisconnect(browser, request);
  const root = await guard(browser.newBrowserCDPSession());
  const deadline = Date.now() + 60_000;
  let target;
  while (Date.now() < deadline) {
    const pages = (await guard(root.send('Target.getTargets'))).targetInfos.filter((item) => item.type === 'page');
    const candidates = pages.filter((page) => page.targetId !== existingTargetId);
    requireJourney(candidates.length <= 1 && (existingTargetId === null || pages.some((page) => page.targetId === existingTargetId)), 'renderer-target-count');
    if (candidates.length === 1) { target = candidates[0]; break; }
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
    if (response.error) completion.reject(journeyCheckFailure('J-09', 'renderer-cdp-response'));
    else completion.resolve(response.result);
  });
  const send = async (method, params = {}) => {
    const id = nextId++;
    const response = new Promise((resolveResponse, rejectResponse) => {
      const timeout = setTimeout(() => { pending.delete(id); rejectResponse(journeyCheckFailure('J-09', 'renderer-cdp-timeout')); }, 60_000);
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
  return {
    targetId: target.targetId,
    close: async () => {
      requireJourney((await guard(root.send('Target.closeTarget', { targetId: target.targetId }))).success === true, 'observer-close-accepted');
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        const pages = (await guard(root.send('Target.getTargets'))).targetInfos.filter((item) => item.type === 'page');
        if (pages.length === 1 && pages[0].targetId === existingTargetId) return;
        await new Promise((resolveWait) => setTimeout(resolveWait, 50));
      }
      throw journeyCheckFailure('J-09', 'observer-close-confirmed');
    },
    send,
    evaluate: async (expression) => {
      const response = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      requireJourney(!response.exceptionDetails, `renderer-evaluate-${location}`, localDebugEnabled() ? response.exceptionDetails : undefined);
      return response.result.value;
    },
  };
}

async function waitFor(renderer, expression, name, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await renderer.evaluate(`Promise.resolve(${expression}).then((value)=>Boolean(value))`).catch(() => false)) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  throw journeyCheckFailure('J-09', name);
}
async function assertRenderer(renderer, expression, name) {
  requireJourney(await renderer.evaluate(`Promise.resolve(${expression}).then((value)=>Boolean(value))`), name);
}
async function click(renderer, label, name) {
  if (label === '保存') { await renderer.evaluate(`document.querySelector('[data-testid="manuscript-editor"]').dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true }))`); return; }
  await assertRenderer(renderer, `(() => { const button = Array.from(document.querySelectorAll('button')).find((item) => (item.textContent === ${JSON.stringify(label)} || item.getAttribute('aria-label') === ${JSON.stringify(label)})); if (!(button instanceof HTMLButtonElement) || button.disabled) return false; button.click(); return true; })()`, name);
}
/** Press the one enabled button a selector names, refusing one that is missing or disabled. */
async function clickSelector(renderer, selector, name) {
  await assertRenderer(renderer, `(() => { const button = document.querySelector(${JSON.stringify(selector)}); if (!(button instanceof HTMLButtonElement) || button.disabled) return false; button.click(); return true; })()`, name);
}
async function fill(renderer, selector, value, name) {
  await assertRenderer(renderer, `(() => { const input = document.querySelector(${JSON.stringify(selector)}); if (!(input instanceof HTMLInputElement)) return false; input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event('input', { bubbles: true })); return input.value === ${JSON.stringify(value)}; })()`, name);
}
const TAB = Object.freeze({ key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
async function pressTab(renderer) {
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', ...TAB });
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', ...TAB });
}
/** Enter as a keyboard sends it: only a key that carries its text activates the focused control. */
async function pressEnter(renderer) {
  const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', ...enter, text: '\r', unmodifiedText: '\r' });
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', ...enter });
}
async function press(renderer, key, modifiers = 0) {
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', key, modifiers });
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', key, modifiers });
}

// ---- a hand on the manuscript (Issue #632): J-05's page helpers, as far as one 修改建议 and its 接受并应用 need ---------

/**
 * Read a block's durable text (a preview's words are not the manuscript's), put a selection into it by offset, right-click an
 * element the way a pointer does, and act on the floating Mark surface by its data attributes — J-05's `__j05`, here `__j09`.
 */
const MARK_HELPERS = `(() => {
  if (window.__j09) return true;
  const editor = () => document.querySelector('[data-testid="manuscript-editor"]');
  const block = (id) => editor()?.querySelector('[data-block-id="' + id + '"]') ?? null;
  const durable = (root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => node.parentElement?.closest('[data-mark-preview]') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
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
  window.__j09 = {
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
    rightClick: (element) => {
      if (!(element instanceof HTMLElement)) return false;
      const rect = element.getBoundingClientRect();
      const init = { bubbles: true, cancelable: true, button: 2, buttons: 2, clientX: rect.left + Math.min(10, rect.width / 2), clientY: rect.top + Math.min(24, rect.height / 2) };
      element.dispatchEvent(new MouseEvent('mousedown', init));
      element.dispatchEvent(new MouseEvent('mouseup', { ...init, buttons: 0 }));
      element.dispatchEvent(new MouseEvent('contextmenu', { ...init, buttons: 0 }));
      return true;
    },
    block,
    mark: (kind, id) => Array.from(block(id)?.querySelectorAll('.editorial-mark[data-mark-kind="' + kind + '"]') ?? []),
    markText: (kind, id) => window.__j09.mark(kind, id).map((node) => durable(node).map((part) => part.data).join('')).join(''),
    menu: () => document.querySelector('.editorial-mark-menu-layer [data-mark-menu]'),
    item: (action) => document.querySelector('.editorial-mark-menu-layer [data-mark-menu] [data-mark-action="' + action + '"]'),
    card: () => layer()?.querySelector('[data-mark-card]') ?? null,
    composer: () => layer()?.querySelector('[data-mark-composer]') ?? null,
    act: (action) => {
      const control = layer()?.querySelector('[data-mark-card] [data-mark-action="' + action + '"], [data-mark-composer] [data-mark-action="' + action + '"]');
      if (!(control instanceof HTMLButtonElement) || control.disabled) return false;
      const more=control.closest('details.editorial-mark-more');
      if(more&&!more.open)more.querySelector('summary').click();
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
    status: () => document.querySelector('[data-toast]')?.textContent ?? '',
  };
  return true;
})()`;

/**
 * Open a menu with the pointer. The editor reads a selection a tick after the page sets it, and a slow runner makes that tick
 * long, so the menu is asked for again until it shows what was prepared (J-05's way).
 */
async function rightClickUntil(renderer, prepare, target, ready, name) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    await assertRenderer(renderer, prepare, `${name}-prepare`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 80));
    await assertRenderer(renderer, `window.__j09.rightClick(${target})`, `${name}-right-click`);
    if (await renderer.evaluate(`Boolean(${ready})`)) return;
    await press(renderer, 'Escape');
    await new Promise((resolveWait) => setTimeout(resolveWait, 120));
  }
  throw journeyCheckFailure('J-09', name);
}
async function openSelectionMenu(renderer, blockId, from, to, name) {
  await rightClickUntil(
    renderer,
    `window.__j09.place(${JSON.stringify(blockId)}, ${from}, ${to})`,
    `window.__j09.block(${JSON.stringify(blockId)})`,
    `window.__j09.menu()?.dataset.markMenu === 'selection' && window.__j09.menu().textContent.includes('已选 ${to - from} 字')`,
    name,
  );
}
async function chooseMenuItem(renderer, action, name) {
  await assertRenderer(renderer, `(() => { const item = window.__j09.item(${JSON.stringify(action)}); if (!(item instanceof HTMLButtonElement) || item.disabled) return false; item.click(); return true; })()`, name);
}
/** A pointer puts the caret down before its click arrives and the editor reads it a tick later: a page click is asked again until it has. */
async function openMarkCard(renderer, kind, blockId, name) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    await assertRenderer(renderer, `window.__j09.mark(${JSON.stringify(kind)}, ${JSON.stringify(blockId)}).length > 0 && window.__j09.place(${JSON.stringify(blockId)}, 0, 0)`, `${name}-caret`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 80));
    await assertRenderer(renderer, `window.__j09.mark(${JSON.stringify(kind)}, ${JSON.stringify(blockId)})[0].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })) || true`, `${name}-click`);
    const settle = Date.now() + 1_500;
    while (Date.now() < settle) {
      if (await renderer.evaluate(`window.__j09.card()?.dataset.markKind === ${JSON.stringify(kind)}`)) return;
      await new Promise((resolveWait) => setTimeout(resolveWait, 50));
    }
  }
  throw journeyCheckFailure('J-09', `${name}-card`);
}

// ---- the product's own ways to the records J-09 needs ----------------------------------------------------

/** Exact `sample1` through the import flow; the second import names the new Book as a distinct intended work. */
async function importSample1(renderer, title, distinct, name) {
  await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, `${name}-landing`);
  await assertRenderer(renderer, SIDEBAR_LIBRARY_READY, 'sidebar-library-entry');
  await click(renderer, '导入稿件', `${name}-start`);
  await waitFor(renderer, `document.querySelector('[data-import-target-choices]')`, `${name}-target`);
  await chooseImportTarget(renderer, waitFor, 'new-book', `${name}-target-explicit`);
  await waitFor(renderer, `document.querySelector('[data-import-relationship-choices]')`, `${name}-relationship`);
  await assertRenderer(renderer, `(() => { const radio=document.querySelector('input[aria-label="作为首份稿件导入"]'); if(!(radio instanceof HTMLInputElement))return false; radio.click(); return radio.checked; })()`, `${name}-relationship-explicit`);
  await waitFor(renderer, `document.querySelector('[data-screen="title"]')`, `${name}-title-screen`);
  await assertRenderer(renderer, `document.querySelector('[data-source-sha256]')?.textContent===${JSON.stringify(SAMPLE1_SHA256)} && document.querySelector('[data-source-bytes]')?.textContent===${JSON.stringify(String(SAMPLE1_BYTES))}`, `${name}-exact-source`);
  await fill(renderer, '#book-title', title, `${name}-title`);
  await click(renderer, '查看导入详情', `${name}-review`);
  await waitFor(renderer, `document.querySelector('[data-screen="review"]')`, `${name}-review-ready`);
  // Synchronized delta with Issue #410 (ADR 0086): sample1's inline styles and its one section are retained with
  // the file, so its review asks for no Import Degradation Decision.
  await waitFor(renderer, `!document.querySelector('#accept-import-degradation')&&Array.from(document.querySelectorAll('button')).some((button)=>button.textContent==='新建图书并导入稿件'&&!button.disabled)`, `${name}-review-clean`);
  await click(renderer, '新建图书并导入稿件', `${name}-commit`);
  await waitFor(renderer, IMPORT_LANDING, `${name}-completed`, 180_000);
  await waitFor(renderer, `document.documentElement.dataset.ai7ImportCompletionAcknowledged==='true'`, `${name}-acknowledged`, 180_000);
  const bookId = await renderer.evaluate(`document.querySelector('.editor-shell')?.dataset.bookId ?? null`);
  requireJourney(UUID_PATTERN.test(bookId ?? ''), `${name}-book-identity`);
  return bookId;
}

/** Open a Book from the library into its manuscript, then its 分析 (②A) from the 资料与记录 group. */
async function openAnalysisOf(renderer, bookId, name) {
  await sidebarNavigate(renderer, SIDEBAR.destination('library'), `${name}-open-library`);
  await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, `${name}-landing`);
  await clickSelector(renderer, `button[data-book-id=${JSON.stringify(bookId)}]`, `${name}-book`);
  await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(bookId)}]')`, `${name}-manuscript`);
  await sidebarNavigate(renderer, SIDEBAR.section('analysis'), `${name}-analysis-entry`);
  await waitFor(renderer, `document.querySelector('[data-screen="book-analysis"] .book-analysis[data-book-id=${JSON.stringify(bookId)}] .baseline-analysis-card')`, `${name}-analysis`);
}

/**
 * 开始基线稿件分析 prepares the Task and opens its plan in the drawer (the card's 查看计划并开始 opens it when it
 * does not); the bar's 开始任务 records the Run — and, with a route, hands it to the execution owner's governor.
 * `from` is the card's state before: a Book whose first Run was blocked before dispatch offers the same start again.
 */
async function startFirstBaseline(renderer, readiness, name, from = 'available') {
  await waitFor(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.analysisState===${JSON.stringify(from)}`, `${name}-${from}`);
  await clickSelector(renderer, '.baseline-analysis-card [data-analysis-action="prepare"]', `${name}-open`);
  await launchTaskFromBar(renderer, waitFor, name);
}

/**
 * 重新分析所选范围 with one range, under 历史与更新: the range is chosen, the mode's own button opens the two
 * ways to begin, and 先看计划 prepares the Task (the quick start waits for a Default Execution Rule).
 */
async function prepareRange(renderer, unitOrdinal, name) {
  await pointerClick(renderer, waitFor, '.baseline-analysis-card [data-analysis-tab="history"]', `${name}-history-tab`);
  await pointerClick(renderer, waitFor, `.baseline-analysis-card #analysis-range-${unitOrdinal}`, `${name}-range`);
  await pointerClick(renderer, waitFor, '.baseline-analysis-card [data-analysis-action="reanalyze-range"]', `${name}-mode`);
  await pointerClick(renderer, waitFor, '.analysis-update-controls .task-launch-estimate > summary', `${name}-plan-first`);
}

/** 书库 from wherever the window is: the header's 待我处理, then its 返回图书列表. */
async function toLibrary(renderer, name) {
  await openAttention(renderer, `${name}-attention`);
  await sidebarNavigate(renderer, SIDEBAR.destination('library'), `${name}-library`);
  await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, `${name}-landing`);
}

/** Open a Book from the library into its manuscript. */
async function openManuscriptOf(renderer, bookId, name) {
  await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, `${name}-landing`);
  await clickSelector(renderer, `button[data-book-id=${JSON.stringify(bookId)}]`, `${name}-book`);
  await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(bookId)}]')`, `${name}-manuscript`);
}

/** The current Book's analysis once its Run has read `settled` ranges and holds the next one in flight. */
async function runHeldAt(renderer, bookId, settled, name) {
  const deadline = Date.now() + 120_000;
  let analysis;
  for (;;) {
    analysis = await renderer.evaluate(`window.ai7.inspectBaselineAnalysis()`);
    if (analysis?.bookId === bookId && analysis.run?.state === 'executing' && analysis.run.progress?.unitsSettled === settled &&
      analysis.run.progress.currentUnitOrdinal === settled + 1) return analysis;
    if (Date.now() > deadline) break;
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  requireJourney(false, name, { state: analysis?.state, run: analysis?.run?.state, progress: analysis?.run?.progress });
  return analysis;
}

/**
 * One confirmed edit in the open manuscript, as the editor makes it: text typed at the end of its first block, then
 * 保存当前编辑 until the journal says it is durable. The caret goes back into the text afterwards.
 */
async function editAndSave(renderer, suffix, name) {
  await waitFor(renderer, `document.querySelector('[data-screen="editor"] [data-testid="manuscript-editor"] [data-block-id]')`, `${name}-editor-ready`);
  const before = await renderer.evaluate(CAPTURE_JOURNAL_EDIT);
  requireJourney(before !== null, `${name}-scope`);
  await assertRenderer(renderer, `(() => { const block=document.querySelector('[data-testid="manuscript-editor"] [data-block-id]'); if(!(block instanceof HTMLElement))return false; block.focus(); const range=document.createRange(); range.selectNodeContents(block); range.collapse(false); const selection=getSelection(); selection.removeAllRanges(); selection.addRange(range); ${DIRECT_EDIT} && document.execCommand('insertText',false,${JSON.stringify(suffix)}); return block.textContent?.endsWith(${JSON.stringify(suffix)}); })()`, `${name}-inserted`);
  await waitFor(renderer, `!(document.querySelector('[data-editor-persistence]')?.dataset.editorPersistence === 'confirmed')`, `${name}-dirty`);
  await click(renderer, '保存', `${name}-save`);
  await waitFor(renderer, journalEditPersisted(before, suffix), `${name}-durable`, 120_000);
  await assertRenderer(renderer, `(() => { const text=document.querySelector('[data-screen="editor"] .ProseMirror'); if(!(text instanceof HTMLElement))return false; text.focus(); return document.activeElement===text; })()`, `${name}-caret-back`);
}

/** The 后台分析 block of the ②A on show, as the editor reads it. */
const READ_BACKGROUND = `(() => {
  const root = document.querySelector('[data-screen="book-analysis"] section.background-analysis');
  if (!(root instanceof HTMLElement)) return null;
  const text = (selector) => root.querySelector(selector)?.textContent ?? null;
  return {
    state: root.dataset.backgroundState ?? null,
    next: root.dataset.backgroundNext ?? null,
    started: root.dataset.backgroundStarted ?? null,
    pill: text('.background-analysis-state'),
    enrollment: text('.background-analysis-enrollment'),
    ceiling: text('.background-analysis-ceiling'),
    nextLine: text('.background-analysis-next'),
    startedLines: Array.from(root.querySelectorAll('.background-analysis-started > li')).map((item) => item.textContent),
    history: Array.from(root.querySelectorAll('.background-analysis-history li')).map((item) => item.textContent),
    actions: Array.from(root.querySelectorAll('.background-analysis-actions button')).map((button) => [button.dataset.backgroundAction, button.textContent, button.disabled ? 'disabled' : 'enabled']),
  };
})()`;

/** Every item of 待我处理 as the service answers it, with its group and how far a Run has read. */
const READ_ITEMS = `window.ai7.inspectGlobalAttention().then((projection) => ({
  count: projection.actionableCount,
  running: projection.running,
  items: projection.groups.flatMap((group) => group.items.map((item) => ({ group: group.key, itemId: item.itemId, bookId: item.book.bookId, state: item.state,
    taskIntentId: item.target.kind === 'analysis' ? item.target.taskIntentId : null,
    revisionId: item.technical.find(row => row.key === 'result-set-revision')?.value ?? null, ordinal: item.facts?.revisionOrdinal ?? null,
    progress: item.facts?.progress ?? null }))),
}))`;
async function waitForItems(renderer, predicate, name, timeout = 120_000) {
  const deadline = Date.now() + timeout;
  let answer;
  while (Date.now() < deadline) {
    answer = await renderer.evaluate(READ_ITEMS);
    if (answer !== null && predicate(answer)) return answer;
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  requireJourney(false, name, answer?.items?.map((item) => [item.group, item.state]));
  return answer;
}

/** The Task Drawer's bar as the editor reads it: its state, pill, status, note, and each action's words and use. */
const READ_BAR = `(() => {
  const drawer = document.querySelector('#task-drawer');
  if (!(drawer instanceof HTMLElement) || drawer.dataset.taskDrawer !== 'open') return null;
  const text = (node) => node?.textContent ?? null;
  return JSON.stringify({
    state: drawer.dataset.taskPlanState ?? null,
    pill: text(drawer.querySelector('.task-drawer-pill')),
    status: text(drawer.querySelector('.task-bar-status')),
    note: text(drawer.querySelector('.task-bar-note')),
    actions: Array.from(drawer.querySelectorAll('.task-bar-actions button[data-task-drawer-control]')).map((button) => [button.dataset.taskDrawerControl, button.getAttribute('aria-label') ?? button.textContent, button.disabled ? 'disabled' : 'enabled']),
  });
})()`;
async function waitForBar(renderer, expected, name, timeout = 60_000) {
  const want = JSON.stringify(expected);
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    last = await renderer.evaluate(READ_BAR).catch(() => null);
    if (last === want) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  requireJourney(false, name, last);
}

/** Where the editor is: the screen, its Book, whether the caret is in the manuscript's text, and the drawer. */
const FOCUS_STATE = `(() => {
  const text = document.querySelector('[data-screen="editor"] .ProseMirror');
  return {
    screen: document.querySelector('[data-screen]')?.dataset.screen ?? null,
    book: document.querySelector('.editor-shell')?.dataset.bookId ?? null,
    focused: text instanceof HTMLElement && document.activeElement === text,
    drawer: document.querySelector('#task-drawer')?.hidden ?? null,
  };
})()`;

/** Press the enabled button with exactly these words inside one region of the screen. */
async function clickIn(renderer, scope, label, name) {
  await assertRenderer(renderer, `(() => { const button=Array.from(document.querySelectorAll(${JSON.stringify(`${scope} button`)})).find((item)=>(item.textContent===${JSON.stringify(label)}||item.getAttribute('aria-label')===${JSON.stringify(label)})); if(!(button instanceof HTMLButtonElement)||button.disabled)return false; button.click(); return true; })()`, name);
}

/** 待我处理 from the shell's header: the screen opens in the library state and paints the service's answer. */
async function openAttention(renderer, name) {
  await sidebarNavigate(renderer, SIDEBAR.destination('attention'), `${name}-entry`);
  await waitAttentionPainted(renderer, name);
}
async function waitAttentionPainted(renderer, name) {
  await waitFor(renderer, `document.querySelector('[data-screen="global-attention"] .global-attention-host')?.dataset.attentionCount !== undefined`, `${name}-painted`);
}

/** The page as an editor reads it: each group's key, heading, count line, empty line, and each item's words. */
const READ_PAGE = `(() => {
  const host = document.querySelector('[data-screen="global-attention"] .global-attention-host');
  return {
    progress: host?.querySelector('[data-attention-in-progress] span')?.textContent ?? null,
    count: host?.dataset.attentionCount ?? null,
    running: host?.dataset.attentionRunning ?? null,
    groups: Array.from(host?.querySelectorAll(':scope > section.global-attention-group') ?? []).map((group) => ({
      key: group.dataset.attentionGroup,
      counted: group.dataset.attentionCounted,
      total: group.dataset.attentionTotal,
      heading: group.querySelector('.global-attention-group-label')?.textContent ?? null,
      countLine: group.querySelector('.global-attention-group-count')?.textContent ?? '',
      empty: group.querySelector('.global-attention-empty')?.textContent ?? null,
      items: Array.from(group.querySelectorAll('ol.global-attention-items > li.global-attention-item')).map((item) => ({
        itemId: item.dataset.attentionItem,
        state: item.dataset.attentionState,
        blocked: item.dataset.attentionBlocked,
        target: item.dataset.attentionTarget,
        bookId: item.dataset.bookId ?? null,
        book: item.querySelector('.global-attention-book')?.textContent ?? null,
        object: item.querySelector('.global-attention-object-name')?.textContent ?? null,
        openName: item.querySelector('button.global-attention-open')?.getAttribute('aria-label') ?? null,
        pill: item.querySelector('.global-attention-pill')?.textContent ?? null,
        shape: item.querySelector('.global-attention-pill')?.dataset.pillShape ?? null,
        reason: item.querySelector('.global-attention-reason')?.textContent ?? null,
        next: item.querySelector('.global-attention-next')?.textContent ?? null,
        time: item.querySelector('.global-attention-open')?.title ?? null,
        technical: (() => { const layer=item.querySelector('details.technical-details'); return layer === null ? null : layer.hidden ? false : layer.open; })(),
      })),
    })),
  };
})()`;

/** The service's own answer, reduced to what the page is checked against: the groups the page draws are the ones that hold an item (#1522). */
const READ_SERVICE = `window.ai7.inspectGlobalAttention().then((projection) => ({
  count: projection.actionableCount,
  running: projection.running,
  groups: projection.groups.filter((group) => group.total > 0).map((group) => ({ key: group.key, total: group.total, items: group.items.map((item) => ({ itemId: item.itemId, state: item.state, nextStep: item.nextStep, target: item.target, bookId: item.book.bookId, title: item.book.title })) })),
}))`;

/** Compare both rendered views with the same authoritative answer, allowing an in-flight refresh to finish. */
async function sameAttentionInBothWindows(main, observer, name) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const service = await main.evaluate(READ_SERVICE);
    const [mainPage, observerPage, observerService] = await Promise.all([
      main.evaluate(READ_PAGE), observer.evaluate(READ_PAGE), observer.evaluate(READ_SERVICE),
    ]);
    const count = service.groups.flatMap(group => group.items).filter(item =>
      ['analysis-running', 'analysis-waiting-capacity'].includes(item.state)).length;
    if (JSON.stringify(service) === JSON.stringify(observerService) &&
      mainPage.groups.length === 0 && mainPage.progress === `有 ${count} 项任务正在进行。` &&
      mainPage.count === String(service.count) && mainPage.running === String(service.running) &&
      JSON.stringify(mainPage) === JSON.stringify(observerPage)) return service;
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  throw journeyCheckFailure('J-09', name);
}

/** The service's answer once no Run is in flight — a completed Run's last step may still hold its place of the governor. */
async function readSettledAttention(renderer) {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const answer = await renderer.evaluate(READ_SERVICE);
    if (answer?.running === false || Date.now() > deadline) return answer;
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
  }
}

/** Open one item by its own control; the caller waits for the record it names. */
async function openItem(renderer, itemId, name) {
  const selector = `[data-screen="global-attention"] button.global-attention-open[data-attention-open=${JSON.stringify(itemId)}]`;
  await waitFor(renderer, `document.querySelector(${JSON.stringify(selector)})?.disabled===false`, `${name}-listed`, 30_000);
  await clickSelector(renderer, selector, `${name}-open`);
}

async function main() {
  parseJourney();
  let browser;
  let browserAcquisition;
  let renderer;
  let loopback;
  let loopbackAcquisition;
  let runRoot;
  let runRootAcquisition;
  let tempParent;
  let dataRoot;
  let launchForCleanup;
  let electronExecutableForCleanup;
  let credentialMutationReached = false;
  let credentialRemoved = false;
  let credentialReferenceForCleanup;
  let syntheticSecret;
  let holdPath;
  let cleanupFailure;
  let credentialCleanupFailure;
  let cleanupPromise;
  let finalCleanupRequested = false;
  let activeBrowserClose;
  let browserCloseRejected = false;
  let journeyCompleted = false;
  const closeBrowserBounded = async (ownedBrowser) => {
    if (ownedBrowser === undefined || !ownedBrowser.isConnected()) return;
    if (activeBrowserClose !== undefined) return activeBrowserClose;
    const closePromise = ownedBrowser.close();
    closePromise.catch(() => undefined);
    const boundedClose = awaitFixedOperation(closePromise, BROWSER_CLOSE_TIMEOUT_MS, BROWSER_CLOSE_TIMEOUT);
    activeBrowserClose = boundedClose;
    try {
      await boundedClose;
    } catch (error) {
      browserCloseRejected = true;
      runnerLifecycleIncomplete = true;
      throw error;
    } finally {
      if (activeBrowserClose === boundedClose) activeBrowserClose = undefined;
    }
    if (ownedBrowser.isConnected()) {
      browserCloseRejected = true;
      runnerLifecycleIncomplete = true;
      throw journeyCheckFailure('J-09', 'browser-close-unconfirmed');
    }
  };
  const closeOwnedBrowser = async () => {
    const ownedBrowser = browser;
    const ownedAcquisition = browserAcquisition;
    let acquiredBrowser = ownedBrowser;
    if (acquiredBrowser === undefined && ownedAcquisition !== undefined) {
      try {
        acquiredBrowser = await ownedAcquisition;
      } catch {
        if (browserAcquisition === ownedAcquisition) browserAcquisition = undefined;
        renderer = undefined;
        return;
      }
    }
    await closeBrowserBounded(acquiredBrowser);
    if (browser === acquiredBrowser) browser = undefined;
    if (browserAcquisition === ownedAcquisition) browserAcquisition = undefined;
    renderer = undefined;
  };
  const closeOwnedBrowserForCleanup = async () => {
    try {
      await closeOwnedBrowser();
      return true;
    } catch (error) {
      cleanupFailure ??= error;
      return false;
    }
  };
  const removeCredentialThroughProduct = async () => {
    if (!credentialMutationReached || credentialRemoved) return credentialRemoved;
    if (renderer === undefined) return false;
    const state = await renderer.evaluate(`window.ai7.getModelServiceSettings().then((settings)=>settings.roles.find((role)=>role.roleId==='main-editorial')?.connection??null)`);
    if (UUID_PATTERN.test(state?.credentialReference)) {
      requireJourney(credentialReferenceForCleanup === undefined || credentialReferenceForCleanup === state.credentialReference, 'credential-cleanup-reference');
      credentialReferenceForCleanup = state.credentialReference;
    }
    if (state === null || state.credentialOperationState === 'missing') {
      credentialRemoved = true;
      return true;
    }
    await renderer.evaluate(`window.ai7.removeModelServiceCredential()`);
    const after = await renderer.evaluate(`window.ai7.getModelServiceSettings().then((settings)=>settings.roles.find((role)=>role.roleId==='main-editorial')?.connection??null)`);
    if (UUID_PATTERN.test(after?.credentialReference)) {
      requireJourney(credentialReferenceForCleanup === undefined || credentialReferenceForCleanup === after.credentialReference, 'credential-cleanup-reference');
      credentialReferenceForCleanup = after.credentialReference;
    }
    credentialRemoved = after === null || after.credentialOperationState === 'missing';
    requireJourney(credentialRemoved, 'credential-cleanup-state');
    return true;
  };
  const cleanup = () => (cleanupPromise ??= (async () => {
    if (browserCloseRejected) throw cleanupFailure ?? journeyCheckFailure('J-09', 'browser-cleanup-failed');
    if (credentialMutationReached && !credentialRemoved) {
      try {
        await removeCredentialThroughProduct();
      } catch (error) {
        credentialCleanupFailure ??= error;
      }
      if (!credentialRemoved && launchForCleanup !== undefined) {
        const closedForRetry = await closeOwnedBrowserForCleanup();
        if (browserCloseRejected) throw cleanupFailure ?? journeyCheckFailure('J-09', 'browser-cleanup-failed');
        if (closedForRetry) {
          try {
            await launchForCleanup({ forCleanup: true });
            await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true'`, 'credential-cleanup-ready');
            await removeCredentialThroughProduct();
          } catch (error) {
            credentialCleanupFailure ??= error;
          }
        }
      }
      if (!credentialRemoved) {
        if (browserCloseRejected) throw cleanupFailure ?? journeyCheckFailure('J-09', 'browser-cleanup-failed');
        const closedForFallback = await closeOwnedBrowserForCleanup();
        if (browserCloseRejected) throw cleanupFailure ?? journeyCheckFailure('J-09', 'browser-cleanup-failed');
        if (closedForFallback && credentialReferenceForCleanup === undefined && dataRoot !== undefined && runRoot !== undefined) {
          try {
            const recovered = await recoverSyntheticCredentialCleanupState('J-09', dataRoot, runRoot);
            if (recovered.kind === 'not-started' || recovered.kind === 'removed') credentialRemoved = true;
            else credentialReferenceForCleanup = recovered.credentialReference;
          } catch (error) {
            credentialCleanupFailure ??= error;
          }
        }
        if (closedForFallback && !credentialRemoved && credentialReferenceForCleanup !== undefined) {
          try {
            requireJourney(electronExecutableForCleanup !== undefined, 'credential-direct-cleanup-executable');
            await removeSyntheticCredentialWithElectron('J-09', electronExecutableForCleanup, productEnvironment(electronExecutableForCleanup), credentialReferenceForCleanup);
            credentialRemoved = true;
          } catch (error) {
            credentialCleanupFailure ??= error;
          }
        }
      }
    }
    if (browserCloseRejected) throw cleanupFailure ?? journeyCheckFailure('J-09', 'browser-cleanup-failed');
    const browserClosed = await closeOwnedBrowserForCleanup();
    if (!browserClosed) throw cleanupFailure ?? journeyCheckFailure('J-09', 'browser-cleanup-failed');
    const ownedLoopback = loopback ?? (loopbackAcquisition === undefined ? undefined : await loopbackAcquisition.catch(() => undefined));
    try { await ownedLoopback?.close(); } catch (error) { cleanupFailure ??= error; }
    loopback = undefined;
    if (credentialMutationReached && !credentialRemoved) {
      throw credentialCleanupFailure ?? journeyCheckFailure('J-09', 'credential-cleanup-failed');
    }
    const ownedRoot = runRoot ?? (runRootAcquisition === undefined ? undefined : await runRootAcquisition.catch(() => undefined));
    if (ownedRoot !== undefined) {
      if (syntheticSecret !== undefined && dataRoot !== undefined) {
        try { await assertSecretsAbsentFromDataRoot('J-09', dataRoot, [syntheticSecret]); } catch (error) { cleanupFailure ??= error; }
      }
      try {
        requireJourney(tempParent !== undefined && dirname(ownedRoot) === tempParent && basename(ownedRoot).startsWith('ai7-j09-e2e-') && (await realpath(ownedRoot)) === ownedRoot, 'cleanup-target');
        await rm(ownedRoot, { recursive: true, force: true });
        runRoot = undefined;
      } catch (error) {
        cleanupFailure ??= error;
      }
    }
    if (cleanupFailure !== undefined) throw cleanupFailure;
  })());
  const interruptOwnedBrowser = async () => {
    if (finalCleanupRequested) return;
    await closeOwnedBrowser();
  };
  const cancellation = installJourneyCancellationCleanup(cleanup, interruptOwnedBrowser);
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
    const { electronExecutable } = await import('../tools/electron-runtime.mjs');
    const { createCanonicalExternalDataRoot, ensureCanonicalDataDirectory } = await import(pathToFileURL(resolve(ROOT, 'dist', 'shared', 'data-root.mjs')).href);
    const { chromium } = await import('playwright-core');
    tempParent = await realpath(tmpdir());
    const checkout = await realpath(ROOT);
    requireJourney(!inside(checkout, tempParent) && !inside(tempParent, checkout), 'temp-boundary');
    cancellation.throwIfRequested();
    runRootAcquisition = mkdtemp(join(tempParent, 'ai7-j09-e2e-'));
    runRoot = await runRootAcquisition;
    cancellation.throwIfRequested();
    requireJourney(dirname(runRoot) === tempParent && basename(runRoot).startsWith('ai7-j09-e2e-'), 'temp-root');
    // J-10's unit hold, which J-09 writes once three Books' Runs are to be held at once (Issue #49); absent, it holds nothing.
    holdPath = resolve(runRoot, 'j09-unit-hold.txt');
    dataRoot = await createCanonicalExternalDataRoot(resolve(runRoot, 'data'), checkout);
    const shellRoot = await ensureCanonicalDataDirectory(dataRoot, 'shell');
    const executable = electronExecutable();
    electronExecutableForCleanup = executable;
    // Each launch names the picker's file and, for the second, the J-04 model adapter this Journey may bind and J-10's unit hold.
    let launchControls = { picker: true, adapter: false };
    const launchArgs = ({ forCleanup }) => {
      const args = [
        '--disable-background-networking', '--disable-component-update', '--disable-default-apps', '--disable-domain-reliability',
        '--disable-sync', '--metrics-recording-only', '--no-first-run', '--remote-debugging-pipe', `--user-data-dir=${shellRoot}`,
        resolve(ROOT, 'dist', 'main', 'index.cjs'), '--data-root', dataRoot, '--launcher-pid', String(process.pid),
      ];
      if (!forCleanup && launchControls.picker) args.push('--j09-picker-path', SAMPLE1_PATH);
      if (!forCleanup && launchControls.adapter) {
        args.push('--j04-model-adapter', launchControls.fixture ?? FIXTURE_IDENTITY, '--j10-unit-hold-path', holdPath, '--j09-background-quiet-ms', String(BACKGROUND_QUIET_MS));
      }
      requireJourney(!args.some((argument) => /--inspect|--remote-debugging-port|^https?:|^wss?:/i.test(argument)), 'pipe-only-product-transport');
      return args;
    };
    launchForCleanup = async ({ forCleanup = false } = {}) => {
      if (!forCleanup) cancellation.throwIfRequested();
      const acquisition = chromium.launch({ executablePath: executable, headless: false, ignoreDefaultArgs: true, args: launchArgs({ forCleanup }), env: productEnvironment(executable), timeout: 60_000 });
      browserAcquisition = acquisition;
      const acquiredBrowser = await acquisition;
      attachProductOutput('J-09', acquiredBrowser, forCleanup ? 'cleanup' : 'launch');
      if (browserAcquisition === acquisition) {
        browser = acquiredBrowser;
        browserAcquisition = undefined;
      }
      if (!forCleanup) cancellation.throwIfRequested();
      renderer = await attachRenderer(acquiredBrowser);
      if (!forCleanup) cancellation.throwIfRequested();
      return renderer;
    };

    at('exact-sample1');
    const sample = await lstat(SAMPLE1_PATH);
    requireJourney(sample.isFile() && !sample.isSymbolicLink() && sample.size === SAMPLE1_BYTES && (await digestFile(SAMPLE1_PATH)) === SAMPLE1_SHA256, 'sample1-identity');

    // ---- the first launch: no executable route ---------------------------------------------------------
    at('renderer-api-boundary');
    await launchForCleanup();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"]')`, 'product-ready');
    // One read member of its own, named like nothing that executes, sends, grants or exports.
    await assertRenderer(renderer, `typeof globalThis.process === 'undefined' && typeof globalThis.require === 'undefined' && typeof window.ai7.inspectGlobalAttention === 'function' && !Object.keys(window.ai7).some((key)=>/provider|session|scheduler|payload|egress/i.test(key)) && !Object.keys(window.ai7).some((key)=>/attention/i.test(key) && key !== 'inspectGlobalAttention')`, 'renderer-api-boundary');
    await renderer.send('Page.setBypassCSP', { enabled: true });
    try {
      const fetchRejected = await renderer.evaluate(`(async()=>{try{await fetch(${JSON.stringify(loopback.url)});return false}catch{return true}})()`);
      requireJourney(fetchRejected === true && loopback.healthy() && loopback.observedRequests() === 0, 'renderer-network-denial');
    } finally {
      await renderer.send('Page.setBypassCSP', { enabled: false });
    }

    at('entry-in-the-sidebar');
    // 待我处理 sits in the shell's sidebar of every window, with no number while nothing needs the editor.
    await waitFor(renderer, `(() => { const entry=document.querySelector('#app-sidebar .sidebar-destinations #global-attention-entry[data-nav-destination="attention"]'); const badge=entry?.querySelector('.global-attention-badge'); return entry instanceof HTMLButtonElement && !entry.disabled && entry.querySelector('.global-attention-entry-label')?.textContent==='待我处理' && entry.dataset.attentionCount==='0' && badge instanceof HTMLElement && badge.hidden && entry.getAttribute('aria-label')==='待我处理'; })()`, 'entry-without-a-number');

    at('task-overview-empty');
    // With no task the 任务 page is one sentence: no box per empty group, no second title, no 「› 全局」 in the header (#1522); at both Gate window sizes.
    for (const [overviewWidth, overviewHeight] of [[1280, 800], [1008, 681]]) {
      await renderer.send('Emulation.setDeviceMetricsOverride', { width: overviewWidth, height: overviewHeight, deviceScaleFactor: 1, mobile: false });
      await sidebarNavigate(renderer, SIDEBAR.destination('tasks'), `overview-empty-entry-${overviewWidth}`);
      await waitFor(renderer, `innerWidth === ${overviewWidth} && innerHeight === ${overviewHeight} && document.querySelector('[data-screen="task-overview"] [data-task-overview-start]')?.disabled===false`, `overview-empty-ready-${overviewWidth}`);
      await assertRenderer(renderer, `(() => { const page = document.querySelector('[data-screen="task-overview"]'); const none = page.querySelector('.task-overview-none'); const rect = none?.getBoundingClientRect(); const position = document.querySelector('#context-position'); return document.querySelector('#context-title')?.textContent === '任务' && position.hidden === true && getComputedStyle(position).display === 'none' && page.querySelectorAll('.task-overview-group').length === 0 && none?.textContent === '现在没有任务，可以用上面的「发起任务」开始一项。' && rect.width > 0 && rect.right <= innerWidth && rect.bottom <= innerHeight && rect.top < innerHeight / 2 && !page.querySelector('h1:not(.visually-hidden)'); })()`, `overview-empty-sentence-${overviewWidth}`);
    }
    await renderer.send('Emulation.clearDeviceMetricsOverride');
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'overview-empty-library');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'overview-empty-library-ready');

    at('first-book-import');
    const bookA = await importSample1(renderer, FIRST.title, false, 'first-import');

    at('first-book-prerequisites');
    // The analysis's prerequisites through the product's own setup: the editorial workspace profile at
    // Revision 2 for this Book, and one Main Editorial Role connection whose synthetic credential is saved and
    // removed again, so the route's credential is `missing` and only its reference is recorded.
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'model-return-library');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'model-library');
    await sidebarNavigate(renderer, SIDEBAR.settings, 'model-open-settings');
    await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')`, 'model-open-settings-hub');
    await waitFor(renderer, `document.querySelector('[data-screen="model-service"] [data-model-role="main-editorial"]')`, 'model-ready');
    cancellation.throwIfRequested();
    syntheticSecret = randomBytes(48).toString('base64url');
    await renderer.evaluate(`document.querySelector('[data-model-channel="deepseek-open-platform"] input').click()`);
    await fill(renderer, '#main-editorial-connection-name', 'J-09 主编辑连接', 'model-name');
    await fill(renderer, '#main-editorial-credential', syntheticSecret, 'model-secret');
    cancellation.throwIfRequested();
    credentialMutationReached = true;
    await click(renderer, '保存并获取模型', 'model-save');
    at('model-credential-saved');
    await waitFor(renderer, `document.querySelector('[data-model-role="main-editorial"]')?.dataset.modelRoleStatus==='available' && document.querySelector('[data-credential-state="ready"]')`, 'model-saved');
    const readyConnection = await renderer.evaluate(`window.ai7.getModelServiceSettings().then((settings)=>settings.roles.find((role)=>role.roleId==='main-editorial')?.connection)`);
    requireJourney(UUID_PATTERN.test(readyConnection?.credentialReference) && readyConnection?.credentialOperationState === 'ready', 'model-ready-reference');
    credentialReferenceForCleanup = readyConnection.credentialReference;
    await click(renderer, '移除密钥', 'model-remove');
    at('model-credential-removed');
    await waitFor(renderer, `document.querySelector('[data-model-role="main-editorial"]')?.dataset.modelRoleStatus==='setup-required' && document.querySelector('[data-credential-state="missing"]')`, 'model-removed');
    credentialRemoved = true;
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'model-back');

    at('first-book-blocked-run');
    // Nothing can execute a Run in this launch: 开始任务 records it, and it is blocked before dispatch.
    await openAnalysisOf(renderer, bookA, 'first-analysis');
    await startFirstBaseline(renderer, 'no-route', 'first-baseline');
    await waitFor(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.analysisState==='authorized-blocked'`, 'first-run-blocked', 60_000);
    const blockedA = await renderer.evaluate(`window.ai7.inspectBaselineAnalysis()`);
    requireJourney(blockedA?.bookId === bookA && blockedA.run?.state === 'blocked-before-dispatch' && UUID_PATTERN.test(blockedA.taskIntent?.taskIntentId ?? ''), 'first-run-blocked-record', { state: blockedA?.state, run: blockedA?.run?.state });

    at('count-after-blocked');
    // The header's number follows the screens: going on to 工作概览, one item needs the editor, said in words
    // and in a badge with its own outline.
    await sidebarNavigate(renderer, SIDEBAR.section('overview'), 'count-overview');
    await waitFor(renderer, `document.querySelector('#global-attention-entry')?.dataset.attentionCount==='1' && document.querySelector('#global-attention-entry .global-attention-badge')?.textContent==='1' && !document.querySelector('#global-attention-entry .global-attention-badge').hidden && document.querySelector('#global-attention-entry')?.getAttribute('aria-label')==='待我处理，1 项需要你处理'`, 'count-one', 30_000);
    await closeOwnedBrowser();
    cancellation.throwIfRequested();

    // ---- the second launch: the J-04 model adapter executes Runs --------------------------------------------
    at('second-book-launch');
    launchControls = { picker: true, adapter: true };
    await launchForCleanup();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"]')`, 'second-ready');
    await waitFor(renderer, `document.querySelector('#global-attention-entry')?.dataset.attentionCount==='1'`, 'second-count-one', 30_000);

    at('second-book-import');
    const bookB = await importSample1(renderer, SECOND.title, true, 'second-import');
    requireJourney(bookB !== bookA, 'two-books');
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'second-return-library');

    at('second-book-completed-run');
    await openAnalysisOf(renderer, bookB, 'second-analysis');
    await startFirstBaseline(renderer, 'ready', 'second-baseline');
    await waitFor(renderer, `['settled','failed','interrupted'].includes(document.querySelector('.baseline-analysis-card')?.dataset.analysisState)`, 'second-run-settled', 180_000);
    const settledB = await renderer.evaluate(`window.ai7.inspectBaselineAnalysis()`);
    requireJourney(settledB?.bookId === bookB && settledB.state === 'settled' && ['completed', 'completed-with-gaps'].includes(settledB.run?.state) && settledB.taskOutcome !== null, 'second-run-completed', { state: settledB?.state, run: settledB?.run?.state });

    at('attention-groups');
    await openAttention(renderer, 'attention');
    // J-14 dark pass (#935): 深色 through 设置 › 外观, this screen checked, then 跟随系统 again; back through the sidebar.
    await runJ14DarkPass({ renderer, journey: 'J-09', at, representative: '#screen[data-screen="global-attention"] > .page-content', returnTo: SIDEBAR.destination('attention') });
    await waitAttentionPainted(renderer, 'attention-after-dark-pass');
    // The service's answer once nothing is in flight, and the page come to say exactly it: the screen paints
    // the reader's last answer at once and the fresh one as soon as it arrives.
    const service = await readSettledAttention(renderer);
    const serviceIds = JSON.stringify(service?.groups?.filter(group => group.key === 'exceptions').map((group) => group.items.map((item) => item.itemId)) ?? null);
    await waitFor(renderer, `(() => { const page=${READ_PAGE}; return page.count===${JSON.stringify(String(service?.count))} && JSON.stringify(page.groups.map((group)=>group.items.map((item)=>item.itemId)))===${JSON.stringify(serviceIds)}; })()`, 'attention-page-current', 30_000);
    const page = await renderer.evaluate(READ_PAGE);
    const pageGroups = page?.groups ?? [];
    const groupOf = (key) => pageGroups.find((group) => group.key === key);
    const exceptions = groupOf('exceptions')?.items ?? [];
    const decisions = groupOf('decisions')?.items ?? [];
    // Only the groups that hold an item are drawn, in their fixed order, each keeping its heading; the two with nothing in them are
    // absent and not read as empty; and every item's identities wait one deliberate step below its words, in a closed 查看技术详情.
    requireJourney(JSON.stringify(pageGroups.map((group) => group.key)) === JSON.stringify(['exceptions']) &&
      JSON.stringify(pageGroups.map((group) => group.heading)) === JSON.stringify([GROUP_LABELS[0]]) &&
      JSON.stringify(pageGroups.map((group) => group.counted)) === '["true"]' &&
      groupOf('decisions') === undefined && groupOf('active') === undefined && pageGroups.every((group) => group.empty === null) &&
      pageGroups.every((group) => group.items.every((entry) => entry.technical === false)),
    'groups-with-items-in-order', pageGroups.map((group) => ({ key: group.key, heading: group.heading, items: group.items.length, empty: group.empty })));
    // 异常与结果待确认: the first Book's Run, blocked before dispatch — its Book, object, exact state, reason and step.
    const blockedItem = exceptions[0];
    await assertRenderer(renderer, `Array.from(document.querySelectorAll('.global-attention-item')).every((item) => {
      const body = item.querySelector('.global-attention-body');
      const title = body?.querySelector('.global-attention-object');
      const reason = body?.querySelector('.global-attention-reason');
      return body?.children.length === 2 && title?.querySelector('.global-attention-pill') !== null &&
        [...(reason?.textContent ?? '')].length <= 60 && !item.textContent.includes('安全的下一步：') &&
        getComputedStyle(title).whiteSpace === 'nowrap' && getComputedStyle(reason).whiteSpace === 'nowrap' &&
        getComputedStyle(title.querySelector('.global-attention-book')).fontFamily.includes('Noto Serif SC');
    })`, 'attention-two-line-copy');
    requireJourney(exceptions.length === 1 && blockedItem?.itemId === `analysis:${blockedA.taskIntent.taskIntentId}` && blockedItem.state === 'analysis-blocked' &&
      blockedItem.blocked === 'true' && blockedItem.target === 'analysis' && blockedItem.bookId === bookA && blockedItem.book === `《${FIRST.title}》` &&
      blockedItem.object === '基线分析 · 首次基线分析' && blockedItem.openName === `查看运行 · 《${FIRST.title}》 · 基线分析 · 首次基线分析` &&
      blockedItem.pill === '没有开始' && blockedItem.shape === 'diamond' && blockedItem.reason === REASON_BLOCKED &&
      blockedItem.next === '查看运行' && (blockedItem.time ?? '').startsWith('记录于 ') && blockedItem.technical === false,
    'blocked-run-item', blockedItem);
    requireJourney(decisions.length === 0, 'no-preapproval-decision');
    const completionItem = { itemId: `analysis-outcome:${settledB.taskOutcome.outcomeId}`, revisionId: settledB.resultSetRevision.revisionId };
    requireJourney(service?.count === 1 && !service.running && service.groups[0].items[0].nextStep === 'view-run',
      'blocked-run-needs-attention', service);
    // Nothing here grants anything: no 待审批 or 批准, no control carries 授权, and no item claims a pause.
    await assertRenderer(renderer, `(() => { const screen=document.querySelector('[data-screen="global-attention"]'); const text=screen?.textContent??''; return !/待审批|批准/u.test(text) && !Array.from(screen.querySelectorAll('button')).some((button)=>/授权/u.test(button.textContent??'')) && !Array.from(screen.querySelectorAll('.global-attention-pill')).some((pill)=>/已暂停/u.test(pill.textContent??'')); })()`, 'no-authority-words');

    at('attention-count');
    // The number is the first two groups' and no other: this launch has one blocked Run.
    requireJourney(page.count === '1' && groupOf('exceptions').countLine === '1 项需要你处理' && groupOf('decisions') === undefined &&
      groupOf('recent') === undefined && Number(groupOf('exceptions').total) === Number(page.count), 'count-is-the-first-two-groups', page);
    await waitFor(renderer, `document.querySelector('#global-attention-entry')?.dataset.attentionCount==='1' && document.querySelector('#global-attention-entry .global-attention-badge')?.textContent==='1' && document.querySelector('#global-attention-entry')?.getAttribute('aria-label')==='待我处理，1 项需要你处理'`, 'entry-count-one', 30_000);

    at('attention-writes-nothing');
    // Read again and again — the window regaining focus, the entry pressed again, the service asked directly —
    // and not one stored byte moves.
    const before = storeDigest(dataRoot);
    await renderer.evaluate(`(() => { window.dispatchEvent(new Event('focus')); return true; })()`);
    await openAttention(renderer, 'attention-again');
    await renderer.evaluate(`Promise.all([window.ai7.inspectGlobalAttention(), window.ai7.inspectGlobalAttention(), window.ai7.inspectGlobalAttention()]).then(() => true)`);
    await waitAttentionPainted(renderer, 'attention-again-read');
    const after = storeDigest(dataRoot);
    requireJourney(JSON.stringify(after) === JSON.stringify(before), 'store-digest-unchanged',
      Object.keys(before).filter((table) => before[table] !== after[table]));
    const again = await renderer.evaluate(READ_SERVICE);
    requireJourney(JSON.stringify(again) === JSON.stringify(service), 'reading-again-answers-the-same');

    at('open-blocked-run');
    // Q1: the card opens its exact Book-owned task in place, without navigating or rebinding the workbench.
    const routeBeforeCard = await renderer.evaluate(`window.ai7.getBookWorkbenchRoute()`);
    await openItem(renderer, blockedItem.itemId, 'blocked');
    await waitFor(renderer, `document.querySelector('[data-screen="global-attention"]') && document.querySelector('#task-drawer')?.dataset.taskPlanRef===${JSON.stringify(blockedA.taskIntent.taskIntentId)} && document.querySelector('#task-drawer')?.dataset.taskPlanState==='blocked'`, 'blocked-record', 30_000);
    const routeA = await renderer.evaluate(`window.ai7.getBookWorkbenchRoute()`);
    requireJourney((routeA?.bookId ?? null) === (routeBeforeCard?.bookId ?? null), 'blocked-record-route', routeA);

    at('open-completion');
    async function openCompletedTask(item, name) {
      const { itemId, revisionId } = item;
      requireJourney(typeof revisionId === 'string', `${name}-revision-ref`);
      // The global attention route releases the current Book. A different Book opened from a bound workbench belongs in a separate window.
      await sidebarNavigate(renderer, SIDEBAR.destination('attention'), `${name}-attention`);
      await waitFor(renderer, `document.querySelector('[data-screen="global-attention"]') && window.ai7.getBookWorkbenchRoute().then(route => route === null)`, `${name}-global-route`);
      await sidebarNavigate(renderer, SIDEBAR.destination('tasks'), `${name}-page`);
      const selector = `[data-task-group="recent"] [data-task-item=${JSON.stringify(itemId)}] [data-task-action="result"]`;
      await pressReachable(renderer, waitFor, requireJourney, selector, `${name}-result`);
      const card = `[data-screen="book-analysis"] .book-analysis[data-book-id=${JSON.stringify(bookB)}] .baseline-analysis-card`;
      await waitFor(renderer, `(() => { const record = document.querySelector(${JSON.stringify(card)})?.dataset; return (record?.inspectedRevisionId ?? record?.resultRevisionId) === ${JSON.stringify(revisionId)}; })()`, `${name}-record`, 30_000);
    }
    await openCompletedTask(completionItem, 'completion');

    at('j14-attention-keyboard');
    // Right opens the group and moves focus to its first child. Enter opens
    // 待我处理, Tab reaches the first item, and Enter opens that item's record.
    await assertRenderer(renderer, `(() => {
      const group = document.querySelector('#app-sidebar button[data-nav-group="attention"]');
      if (group?.querySelector('.nav-label')?.textContent !== '待我处理') return false;
      group.focus();
      return document.activeElement === group;
    })()`, 'keyboard-group-focused');
    await press(renderer, 'ArrowRight');
    await assertRenderer(renderer, `(() => { const entry=document.querySelector('#global-attention-entry'); return entry instanceof HTMLButtonElement && !entry.disabled && document.activeElement===entry; })()`, 'keyboard-entry-focused');
    await pressEnter(renderer);
    await waitAttentionPainted(renderer, 'keyboard');
    await waitFor(renderer, `document.activeElement === document.querySelector('[data-screen="global-attention"] h2.global-attention-title')`, 'keyboard-heading-focused', 10_000);
    await pressTab(renderer);
    await waitFor(renderer, `document.activeElement?.dataset?.attentionOpen === ${JSON.stringify(blockedItem.itemId)} && document.activeElement.matches(':focus-visible')`, 'keyboard-first-item-reached', 10_000);
    await pressEnter(renderer);
    await waitFor(renderer, `document.querySelector('[data-screen="global-attention"]') && document.querySelector('#task-drawer')?.dataset.taskPlanRef===${JSON.stringify(blockedA.taskIntent.taskIntentId)} && document.querySelector('#task-drawer')?.dataset.taskPlanState==='blocked'`, 'keyboard-item-opened', 30_000);

    at('j14-attention-zoom-200-reflow');
    // At 200% the header, the two groups that hold an item and every item reflow into the width: nothing scrolls sideways.
    await openAttention(renderer, 'zoom');
    await renderer.send('Emulation.setDeviceMetricsOverride', { width: 640, height: 800, deviceScaleFactor: 2, mobile: false });
    await renderer.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
    await waitFor(renderer, `(() => { const root=document.documentElement; const parts=[document.querySelector('header.context-header'), ...document.querySelectorAll('[data-screen="global-attention"] section.global-attention-group, [data-screen="global-attention"] li.global-attention-item')]; return parts.length === 3 && parts.every((part)=>part instanceof HTMLElement && part.scrollWidth<=part.clientWidth+2) && root.scrollWidth<=root.clientWidth+2 && ${SIDEBAR_ICONS_ONLY} && document.querySelector('#global-attention-entry').getBoundingClientRect().width > 0; })()`, 'reflow-at-200', 10_000);
    await renderer.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
    await renderer.send('Emulation.clearDeviceMetricsOverride');

    at('j14-attention-forced-colors');
    // Without colour a state keeps its pill's shape, blocked work its heavier left rule, and the number its outline.
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] });
    await assertRenderer(renderer, `(() => {
      if (!matchMedia('(forced-colors: active)').matches) return false;
      const style = (node, pseudo) => getComputedStyle(node, pseudo);
      const blocked = document.querySelector('[data-screen="global-attention"] li.global-attention-item[data-attention-blocked="true"]');
      const pill = blocked?.querySelector('.global-attention-pill');
      const badge = document.querySelector('#global-attention-entry .global-attention-badge');
      const group = document.querySelector('[data-screen="global-attention"] section.global-attention-group');
      return blocked instanceof HTMLElement && parseFloat(style(blocked).borderLeftWidth) >= 3 &&
        style(blocked).borderLeftStyle === 'solid' && pill instanceof HTMLElement && pill.dataset.pillShape === 'diamond' && style(pill, '::before').content !== 'none' &&
        badge instanceof HTMLElement && !badge.hidden && style(badge).borderTopStyle === 'solid' && parseFloat(style(badge).borderTopWidth) >= 2 &&
        group instanceof HTMLElement && style(group).boxShadow === 'none';
    })()`, 'shapes-and-rules-without-colour');
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'none' }] });

    // ---- concurrent Book work (Issue #49, plan slice S14; ADR 0021, V2-UX-CONC-001 to 009) --------------------------
    at('concurrent-third-book');
    // A third Book from the one admitted input, so that three Books each start a Run: two execute at once, and the
    // third waits for a place. The picker's file serves one import per launch, so AI7 opens again first, under the
    // same controls.
    await closeOwnedBrowser();
    cancellation.throwIfRequested();
    await launchForCleanup();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"]')`, 'third-ready');
    const bookC = await importSample1(renderer, THIRD.title, true, 'third-import');
    requireJourney(bookC !== bookA && bookC !== bookB, 'three-books');
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'third-return-library');

    at('concurrent-first-run');
    // From here each Run holds its second reading range in flight once it has read one. 甲's first baseline starts
    // again under this launch — its Run of the first launch was blocked before dispatch — and executes.
    await writeFile(holdPath, '1', 'utf8');
    await openAnalysisOf(renderer, bookA, 'concurrent-a');
    await startFirstBaseline(renderer, 'ready', 'concurrent-a-baseline', 'authorized-blocked');
    const heldA = await runHeldAt(renderer, bookA, 1, 'concurrent-a-held');
    const taskA = heldA.taskIntent.taskIntentId;
    const runA = heldA.run.runRecordId;
    requireJourney(taskA !== blockedA.taskIntent.taskIntentId, 'concurrent-a-new-task');

    at('concurrent-second-run');
    // 丙's first baseline starts while 甲's executes: the instance has two places, and both Runs execute at once, each
    // having read one range of its own Book.
    await toLibrary(renderer, 'concurrent-c');
    await openAnalysisOf(renderer, bookC, 'concurrent-c');
    await startFirstBaseline(renderer, 'ready', 'concurrent-c-baseline');
    const heldC = await runHeldAt(renderer, bookC, 1, 'concurrent-c-held');
    const taskC = heldC.taskIntent.taskIntentId;
    const runC = heldC.run.runRecordId;
    const twoAtOnce = await renderer.evaluate(READ_ITEMS);
    const runningOf = (answer, bookId) => answer.items.find((item) => item.group === 'active' && item.bookId === bookId) ?? null;
    requireJourney(twoAtOnce?.running === true && [bookA, bookC].every((bookId) => runningOf(twoAtOnce, bookId)?.state === 'analysis-running' &&
      runningOf(twoAtOnce, bookId).progress?.unitsSettled === 1) && runA !== runC,
    'two-runs-at-once', twoAtOnce?.items?.map((item) => [item.group, item.state, item.progress?.unitsSettled ?? null]));

    // #1080/#1131: these admitted development-ci v29 legacy profiles keep one held unit per Run and
    // their legacy scalar activity; this Journey grants no production/fixture unit parallelism.
    const simultaneous = [heldA, heldC];
    requireJourney(simultaneous.every((analysis) => analysis.run?.progress?.currentUnitOrdinal === 2 &&
      typeof analysis.run.progress.currentUnitStartedAt === 'string' && analysis.run.progress.inFlightUnits === undefined) && heldA.run.runRecordId !== heldC.run.runRecordId,
    'two-editor-books-with-units-in-flight');

    at('concurrent-queued-run');
    // 乙's range update, reconfirmed and started while 甲 and 丙 hold both places: its start is recorded and waits for a
    // place — 排队中 in the bar, with why and its 取消, and on ②A — and nothing of it is sent.
    await toLibrary(renderer, 'concurrent-b');
    await openAnalysisOf(renderer, bookB, 'concurrent-b-workspace');
    await prepareRange(renderer, 8, 'concurrent-b-range');
    const pendingTaskB = await launchTaskFromBar(renderer, waitFor, 'concurrent-b-start');
    await waitForBar(renderer, {
      state: 'queued', pill: '排队中', status: '排队中', note: QUEUED_NOTE,
      actions: [['cancel-wait', '取消任务', 'enabled'], ['run-link', '查看运行', 'enabled']],
    }, 'concurrent-b-queued-bar', 30_000);
    await waitFor(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.analysisState==='queued' && document.querySelector('.baseline-analysis-card .analysis-state')?.textContent==='排队中'`, 'concurrent-b-queued-card', 30_000);
    const queuedB = await renderer.evaluate(`window.ai7.inspectBaselineAnalysis()`);
    requireJourney(queuedB?.bookId === bookB && queuedB.state === 'queued' && queuedB.stateLabel === '排队中' &&
      queuedB.taskIntent?.taskIntentId === pendingTaskB && queuedB.run?.state === 'authorized' &&
      JSON.stringify(queuedB.run.transitions.map((transition) => transition.state)) === '["authorized"]' && (queuedB.run.progress ?? null) === null &&
      (queuedB.run.attempt ?? null) === null,
    'concurrent-b-queued-record', { state: queuedB?.state, run: queuedB?.run?.state, transitions: queuedB?.run?.transitions?.map((transition) => transition.state) });
    const runB = queuedB.run.runRecordId;

    at('j14-queued-forced-colors');
    // Without colour 排队中 keeps its pill's hollow ring, as every wait before a Run begins.
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] });
    await assertRenderer(renderer, `(() => { if (!matchMedia('(forced-colors: active)').matches) return false; const pill=document.querySelector('#task-drawer .task-drawer-pill'); return pill instanceof HTMLElement && pill.textContent==='排队中' && pill.dataset.pillShape==='ring' && getComputedStyle(pill, '::before').content !== 'none'; })()`, 'queued-pill-without-colour');
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'none' }] });

    at('concurrent-attention');
    // 待我处理 lists the three under 运行中与已暂停, each by its own Book — 甲 and 丙 运行中, 乙 排队中 with why —
    // counts none of them, and has nothing waiting for the editor.
    await openAttention(renderer, 'concurrent-attention');
    const concurrentService = await renderer.evaluate(READ_SERVICE);
    await waitFor(renderer, `(() => { const page=${READ_PAGE}; return page.progress==='有 3 项任务正在进行。' && page.count==='0' && page.groups.length===0 &&
      document.querySelector('.task-navigation-badge')?.textContent==='3' && document.querySelector('#global-attention-entry .global-attention-badge')?.hidden===true; })()`, 'concurrent-page-current', 30_000);
    await pressReachable(renderer, waitFor, requireJourney, '[data-attention-view-tasks]', 'concurrent-view-tasks');
    const queuedItem = { itemId: `analysis:${pendingTaskB}` };
    for (const [ref, state] of [[taskA, 'analysis-running'], [pendingTaskB, 'analysis-waiting-capacity'], [taskC, 'analysis-running']]) {
      const card = `[data-screen="task-overview"] [data-task-item="analysis:${ref}"][data-task-state="${state}"]`;
      await waitFor(renderer, `document.querySelector(${JSON.stringify(card)})`, 'concurrent-task-card');
    }
    at('concurrent-second-window');
    const secondWindowStarted = performance.now();
    // Use the existing product chooser, as J-12 does, rather than a test hook that creates a window.
    await openAnalysisOf(renderer, bookB, 'second-window-b-workspace');
    await waitFor(renderer, `document.querySelector('[data-screen="book-analysis"] .book-analysis[data-book-id=${JSON.stringify(bookB)}]')`, 'second-window-b-analysis', 30_000);
    await sidebarNavigate(renderer, SIDEBAR.section('overview'), 'second-window-overview');
    await waitFor(renderer, `document.querySelector('.book-overview[data-book-id=${JSON.stringify(bookB)}]')`, 'second-window-overview-ready', 30_000);
    await click(renderer, '打开另一本图书', 'second-window-open-other');
    await waitFor(renderer, `document.querySelector('[data-screen="book-workbench-chooser"]')`, 'second-window-chooser', 30_000);
    await clickSelector(renderer, `button[data-book-id=${JSON.stringify(bookC)}]`, 'second-window-choose-c');
    const observer = await attachRenderer(browser, renderer.targetId);
    requireJourney(observer.targetId !== renderer.targetId, 'second-window-distinct-target');
    await waitFor(observer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('.editor-shell[data-book-id=${JSON.stringify(bookC)}]') && document.hasFocus()`, 'second-window-c-ready', 30_000);
    requireJourney((await observer.evaluate(`window.ai7.getBookWorkbenchRoute()`))?.bookId === bookC, 'second-window-c-route');
    // The editor returns to the main window through the same chooser: 乙 is already open there, so AI7 focuses that
    // window rather than opening a third (J-12's reuse) — the product's own focus, not a debugging command.
    await sidebarNavigate(observer, SIDEBAR.section('overview'), 'second-window-c-overview');
    await waitFor(observer, `document.querySelector('.book-overview[data-book-id=${JSON.stringify(bookC)}]')`, 'second-window-c-overview-ready', 30_000);
    await click(observer, '打开另一本图书', 'second-window-c-open-other');
    await waitFor(observer, `document.querySelector('[data-screen="book-workbench-chooser"]')`, 'second-window-c-chooser', 30_000);
    await clickSelector(observer, `button[data-book-id=${JSON.stringify(bookB)}]`, 'second-window-return-b');
    await waitFor(renderer, `document.hasFocus() && window.ai7.getBookWorkbenchRoute().then((route)=>route?.bookId===${JSON.stringify(bookB)})`, 'main-window-focused', 30_000);
    await waitFor(observer, `!document.hasFocus()`, 'observer-not-focused', 10_000);
    // The chooser has proved reuse and the focus transfer. Visit each window in turn
    // for its sidebar press, leaving the observer in the background for the polling check.
    await observer.send('Page.bringToFront');
    await waitFor(observer, `document.hasFocus() && document.visibilityState==='visible'`, 'second-window-observer-active');
    await openAttention(observer, 'second-window-observer-attention');
    await renderer.send('Page.bringToFront');
    await waitFor(renderer, `document.hasFocus() && document.visibilityState==='visible'`, 'second-window-main-active');
    await waitFor(observer, `!document.hasFocus()`, 'second-window-observer-background');
    await openAttention(renderer, 'second-window-main-attention');

    at('concurrent-attention-in-both-windows');
    const bothQueued = await sameAttentionInBothWindows(renderer, observer, 'both-windows-queued-attention');
    requireJourney(JSON.stringify(bothQueued) === JSON.stringify(concurrentService) && new Set([runA, runB, runC]).size === 3,
      'both-windows-separate-runs-same-queue');
    // Subsequent background changes must leave the main window focused.
    await assertRenderer(renderer, `document.hasFocus()`, 'main-window-still-focused');
    let multiWindowAddedMs = performance.now() - secondWindowStarted;

    // 素玉 (Issue #1769) chosen in one window is shown by the other at once, and so is 默认 again.
    at('palette-in-both-windows');
    await paletteReachesEveryWindow({ chooser: renderer, other: observer, waitFor, assertRenderer });

    at('concurrent-pause');
    // 暂停 on 甲, from its own plan: 正在暂停 while its range in flight finishes.
    await openAnalysisOf(renderer, bookA, 'concurrent-a-workspace');
    await waitFor(renderer, `document.querySelector('[data-screen="book-analysis"] .book-analysis[data-book-id=${JSON.stringify(bookA)}] .baseline-analysis-card')?.dataset.analysisState==='executing'`, 'concurrent-a-record', 30_000);
    await clickSelector(renderer, '.baseline-analysis-card [data-task-plan-open="baseline-analysis"]', 'concurrent-a-plan');
    await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskPlanRef===${JSON.stringify(taskA)} && document.querySelector('#task-drawer')?.dataset.taskPlanState==='running' && document.querySelector('#task-drawer [data-task-drawer-control="pause"]')?.disabled===false`, 'concurrent-a-pause-ready', 30_000);
    await clickSelector(renderer, '#task-drawer [data-task-drawer-control="pause"]', 'concurrent-a-pause');
    await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskPlanState==='pausing'`, 'concurrent-a-pausing', 30_000);

    at('concurrent-no-focus-theft');
    // The editor turns to 丙's manuscript, the caret in its text. Meanwhile 甲 finishes its range and pauses, and its
    // place goes to 乙, whose Run starts in the background: the screen, the Book and the focus stay the editor's.
    await toLibrary(renderer, 'focus');
    await openManuscriptOf(renderer, bookC, 'focus');
    await assertRenderer(renderer, `(() => { const text=document.querySelector('[data-screen="editor"] .ProseMirror'); if(!(text instanceof HTMLElement))return false; text.focus(); return document.activeElement===text; })()`, 'focus-in-text');
    const focusBefore = await renderer.evaluate(FOCUS_STATE);
    requireJourney(focusBefore?.screen === 'editor' && focusBefore.book === bookC && focusBefore.focused === true, 'focus-before', focusBefore);
    const routeBefore = await renderer.evaluate(`window.ai7.getBookWorkbenchRoute()`);
    await renderer.evaluate(`(() => { window.__j09MultiFocus = document.activeElement; window.__j09MultiDrawer = document.querySelector('#task-drawer'); window.__j09MultiDrawerPin = JSON.stringify([window.__j09MultiDrawer?.dataset.taskPlanKind, window.__j09MultiDrawer?.dataset.taskPlanRef]); return true; })()`);
    await writeFile(holdPath, '2', 'utf8');
    await waitForItems(renderer, (answer) => answer.items.some((item) => item.bookId === bookA && item.state === 'analysis-paused') &&
      !answer.items.some((item) => item.bookId === bookB && item.state === 'analysis-waiting-capacity'), 'concurrent-a-paused-b-admitted');
    const observerRefreshStarted = performance.now();
    // The observer's already-open view follows the real poll, without a focus event or another click.
    await waitFor(observer, `(() => { const page=${READ_PAGE}; return ['1','2'].some(count => page.progress==='有 '+count+' 项任务正在进行。' && document.querySelector('.task-navigation-badge')?.textContent===count) && page.groups.length===0; })()`, 'observer-follows-pause-and-admission', 30_000);
    const focusAfter = await renderer.evaluate(FOCUS_STATE);
    const routeAfter = await renderer.evaluate(`window.ai7.getBookWorkbenchRoute()`);
    requireJourney(JSON.stringify(focusAfter) === JSON.stringify(focusBefore) && JSON.stringify(routeAfter) === JSON.stringify(routeBefore) && routeAfter?.bookId === bookC, 'background-run-steals-nothing', { before: focusBefore, after: focusAfter, route: routeAfter?.bookId === bookC });
    await assertRenderer(renderer, `document.hasFocus() && document.activeElement===window.__j09MultiFocus && document.querySelector('#task-drawer')===window.__j09MultiDrawer && JSON.stringify([window.__j09MultiDrawer?.dataset.taskPlanKind, window.__j09MultiDrawer?.dataset.taskPlanRef])===window.__j09MultiDrawerPin`, 'observer-refresh-keeps-main-focus-and-drawer');

    at('concurrent-attention-updated-in-both-windows');
    // Only after proving focus stayed put does the editor deliberately return to the attention view.
    await openAttention(renderer, 'both-windows-updated-main');
    const bothUpdated = await sameAttentionInBothWindows(renderer, observer, 'both-windows-updated-attention');
    const updatedItems = bothUpdated.groups.flatMap((group) => group.items);
    requireJourney(updatedItems.some((item) => item.itemId === `analysis:${taskA}` && item.state === 'analysis-paused') &&
      updatedItems.some((item) => item.itemId === `analysis:${taskC}` && item.state === 'analysis-running') &&
      !updatedItems.some((item) => item.itemId === queuedItem.itemId && item.state === 'analysis-waiting-capacity') &&
      bothUpdated.count === 0 && bothUpdated.running === true, 'both-windows-same-changed-state');

    at('concurrent-observer-close');
    await observer.close();
    await toLibrary(renderer, 'observer-closed');
    await openManuscriptOf(renderer, bookC, 'observer-closed');
    multiWindowAddedMs += performance.now() - observerRefreshStarted;
    recordDebugDetail('J-09', `multi-window-added-ms=${Math.round(multiWindowAddedMs)}`);

    at('concurrent-apply-effect');
    // While 丙's Run holds its third range in flight, the editor accepts and applies a 修改建议 on 丙's manuscript — a Controlled
    // Apply Effect committed beside the Run (Issue #632; ADR 0021): the write lands at once, as one journal entry after the
    // suggestion's own; the Run goes on, its own; and the screen and the Book stay 丙's.
    await runHeldAt(renderer, bookC, 2, 'apply-c-held');
    await assertRenderer(renderer, MARK_HELPERS, 'apply-c-helpers');
    const workC = await renderer.evaluate(`window.ai7.listPriorWork().then((entries) => { const work = entries.find((entry) => entry.bookTitle === ${JSON.stringify(THIRD.title)}); return work ? { manuscriptId: work.manuscriptId, branchId: work.branchId } : null; })`);
    requireJourney(workC !== null && UUID_PATTERN.test(workC.manuscriptId) && UUID_PATTERN.test(workC.branchId), 'apply-c-work');
    const READ_WINDOW_C = `window.ai7.getManuscriptWindowAt({ manuscriptId: ${JSON.stringify(workC.manuscriptId)}, branchId: ${JSON.stringify(workC.branchId)}, target: { kind: 'start' } })`;
    // The manuscript as the Run was authorized on it: the revision 丙's partial revision must pin, whatever the editor writes now.
    const beforeMark = await renderer.evaluate(`${READ_WINDOW_C}.then((page) => ({ revisionId: page.revisionId, journalSequence: page.journalSequence }))`);
    requireJourney(UUID_PATTERN.test(beforeMark?.revisionId ?? '') && Number.isSafeInteger(beforeMark.journalSequence), 'apply-c-before', beforeMark);
    // A paragraph whose first 80 code units are 80 graphemes, so the range below is in graphemes.
    const markable = await renderer.evaluate(`(() => { const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' }); return Array.from(document.querySelectorAll('[data-testid="manuscript-editor"] > p[data-block-id]')).find((node) => { const head = (node.textContent ?? '').slice(0, 80); return head.length === 80 && Array.from(segmenter.segment(head)).length === 80; })?.dataset.blockId ?? null; })()`);
    requireJourney(typeof markable === 'string' && /^blk_[0-9a-f]{24}$/.test(markable), 'apply-c-paragraph');
    await openSelectionMenu(renderer, markable, APPLY_RANGE[0], APPLY_RANGE[1], 'apply-c-menu');
    await chooseMenuItem(renderer, 'add-change-suggestion', 'apply-c-choose');
    await waitFor(renderer, `window.__j09.composer()?.dataset.markComposer === 'create-change-suggestion'`, 'apply-c-composer');
    await assertRenderer(renderer, `window.__j09.write('proposedText', ${JSON.stringify(APPLIED_TEXT)}) && window.__j09.act('submit')`, 'apply-c-submit');
    await waitFor(renderer, `window.__j09.mark('change-suggestion', ${JSON.stringify(markable)}).length > 0 && window.__j09.composer() === null`, 'apply-c-drawn');
    // The suggestion is a journal entry of its own and writes no text; the Apply is one more, and writes the words (J-05's reading).
    const beforeAccept = await renderer.evaluate(`${READ_WINDOW_C}.then((page) => ({ journalSequence: page.journalSequence, applied: page.blocks.find((block) => block.blockId === ${JSON.stringify(markable)})?.text.includes(${JSON.stringify(APPLIED_TEXT)}) === true }))`);
    requireJourney(Number.isSafeInteger(beforeAccept?.journalSequence) && beforeAccept.applied === false, 'apply-c-suggestion-wrote-no-text', beforeAccept);
    await openMarkCard(renderer, 'change-suggestion', markable, 'apply-c-card');
    await assertRenderer(renderer, `window.__j09.act('accept-and-apply')`, 'apply-c-accept');
    await waitFor(renderer, `window.__j09.card()?.querySelector('[data-mark-state]')?.textContent === '已接受' && window.__j09.markText('change-suggestion', ${JSON.stringify(markable)}) === ${JSON.stringify(APPLIED_TEXT)} && window.__j09.status().includes('已接受这条修改建议')`, 'apply-c-applied', 30_000);
    const afterApply = await renderer.evaluate(`${READ_WINDOW_C}.then((page) => ({ revisionId: page.revisionId, journalSequence: page.journalSequence, applied: page.blocks.find((block) => block.blockId === ${JSON.stringify(markable)})?.text.includes(${JSON.stringify(APPLIED_TEXT)}) === true }))`);
    requireJourney(afterApply.journalSequence === beforeAccept.journalSequence + 1 && afterApply.applied === true,
      'apply-c-wrote-once', { beforeMark: beforeMark.journalSequence, beforeAccept: beforeAccept.journalSequence, after: afterApply.journalSequence, applied: afterApply.applied });
    // 丙's Run is still its own and still executing with its range in flight; the editor is still in 丙's manuscript.
    const heldThroughApply = await renderer.evaluate(`window.ai7.inspectBaselineAnalysis()`);
    const focusApplied = await renderer.evaluate(FOCUS_STATE);
    requireJourney(heldThroughApply?.bookId === bookC && heldThroughApply.run?.runRecordId === runC && heldThroughApply.run.state === 'executing' &&
      heldThroughApply.run.progress?.unitsSettled === 2 && focusApplied?.screen === 'editor' && focusApplied.book === bookC,
    'apply-c-run-unmoved', { run: heldThroughApply?.run?.state, settled: heldThroughApply?.run?.progress?.unitsSettled, focus: focusApplied });
    await press(renderer, 'Escape');

    at('concurrent-cancel');
    // 取消任务 on 丙, from its own plan: its range in flight finishes, it stops there, and what it read forms 丙's own
    // partial revision — while 乙 runs to its end beside it.
    await sidebarNavigate(renderer, SIDEBAR.section('analysis'), 'concurrent-c-analysis-entry');
    await waitFor(renderer, `document.querySelector('[data-screen="book-analysis"] .book-analysis[data-book-id=${JSON.stringify(bookC)}] .baseline-analysis-card')?.dataset.analysisState==='executing'`, 'concurrent-c-record', 30_000);
    await clickSelector(renderer, '.baseline-analysis-card [data-task-plan-open="baseline-analysis"]', 'concurrent-c-plan');
    await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskPlanRef===${JSON.stringify(taskC)} && document.querySelector('#task-drawer')?.dataset.taskPlanState==='running' && document.querySelector('#task-drawer [data-task-drawer-control="cancel-run"]')?.disabled===false`, 'concurrent-c-cancel-ready', 30_000);
    await clickSelector(renderer, '#task-drawer [data-task-drawer-control="cancel-run"]', 'concurrent-c-cancel');
    await waitFor(renderer, `document.activeElement !== null && document.activeElement === document.querySelector('#task-drawer-cancel-impact h4')`, 'concurrent-c-impact', 10_000);
    await clickSelector(renderer, '#task-drawer-cancel-impact [data-task-drawer-control="confirm-cancel-run"]', 'concurrent-c-confirm');
    await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskPlanState==='cancelling'`, 'concurrent-c-cancelling', 30_000);
    await writeFile(holdPath, String(SAMPLE1_UNITS), 'utf8');
    await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskPlanState==='cancelled-after-start'`, 'concurrent-c-cancelled', 120_000);

    at('concurrent-isolation');
    // Each Run kept to its own Book, from its own attempt: 丙's partial revision holds the three ranges it read; 乙's
    // range update, admitted by the governor, is its Book's second revision; 甲 is paused with the two ranges it read
    // kept, and holds no revision.
    const cancelledC = await renderer.evaluate(`window.ai7.inspectBaselineAnalysis()`);
    requireJourney(cancelledC?.bookId === bookC && cancelledC.state === 'cancelled' && cancelledC.run?.runRecordId === runC &&
      cancelledC.taskOutcome?.classification === 'cancelled' && cancelledC.resultSetRevision?.ordinal === 1 &&
      cancelledC.resultSetRevision.coverage?.unitsClosed === 3 && cancelledC.resultSetRevision.manuscriptPin?.bookId === bookC &&
      cancelledC.resultSetRevision.provenance?.runRecordId === runC && cancelledC.run.attempt?.spans?.length === 3,
    'concurrent-c-own-partial-revision', { state: cancelledC?.state, closed: cancelledC?.resultSetRevision?.coverage?.unitsClosed, spans: cancelledC?.run?.attempt?.spans?.length });
    // The Apply Effect committed beside the Run stands (Issue #632): 丙's partial revision pins the manuscript revision the Run
    // was authorized on, and the cancellation wrote nothing to the manuscript the editor changed — same journal entry, same words.
    const afterCancel = await renderer.evaluate(`${READ_WINDOW_C}.then((page) => ({ revisionId: page.revisionId, journalSequence: page.journalSequence, applied: page.blocks.find((block) => block.blockId === ${JSON.stringify(markable)})?.text.includes(${JSON.stringify(APPLIED_TEXT)}) === true }))`);
    requireJourney(cancelledC.resultSetRevision.manuscriptPin?.revisionId === beforeMark.revisionId && afterCancel.revisionId === afterApply.revisionId &&
      afterCancel.journalSequence === afterApply.journalSequence && afterCancel.applied === true,
    'concurrent-c-apply-effect-kept', { pinnedAsAuthorized: cancelledC.resultSetRevision.manuscriptPin?.revisionId === beforeMark.revisionId, journal: [afterApply.journalSequence, afterCancel.journalSequence], applied: afterCancel.applied });
    const isSecondB = item => item.group === 'recent' && item.bookId === bookB && item.taskIntentId === pendingTaskB && item.ordinal === 2;
    const settledAll = await waitForItems(renderer, (answer) => answer.items.some(isSecondB) &&
      !answer.items.some((item) => item.group === 'active' && item.bookId === bookB) &&
      answer.items.some((item) => item.group === 'active' && item.bookId === bookA && item.state === 'analysis-paused'), 'concurrent-b-completed');
    const completionB = settledAll.items.find(isSecondB);
    await openCompletedTask(completionB, 'isolation-b');
    const settledB2 = await renderer.evaluate(`window.ai7.inspectBaselineAnalysis()`);
    const transitionsB = settledB2?.run?.transitions ?? [];
    requireJourney(settledB2?.bookId === bookB && settledB2.state === 'settled' && settledB2.run?.runRecordId === runB && settledB2.taskIntent?.mode === 'reanalyze-range' &&
      JSON.stringify(transitionsB.slice(0, 3).map((transition) => transition.state)) === '["authorized","admitted","executing"]' &&
      transitionsB[1]?.detail === '已进入 AI7 调度器。' && settledB2.resultSetRevision?.ordinal === 2 &&
      settledB2.resultSetRevision.manuscriptPin?.bookId === bookB && settledB2.resultSetRevision.provenance?.runRecordId === runB &&
      settledB2.run.attempt?.attemptId !== cancelledC.run.attempt.attemptId,
    'concurrent-b-own-revision', { state: settledB2?.state, run: settledB2?.run?.state, transitions: transitionsB.map((transition) => transition.state), ordinal: settledB2?.resultSetRevision?.ordinal });
    await openAnalysisOf(renderer, bookA, 'isolation-a-workspace');
    await waitFor(renderer, `document.querySelector('[data-screen="book-analysis"] .book-analysis[data-book-id=${JSON.stringify(bookA)}] .baseline-analysis-card')?.dataset.analysisState==='paused'`, 'isolation-a-record', 30_000);
    const pausedA = await renderer.evaluate(`window.ai7.inspectBaselineAnalysis()`);
    requireJourney(pausedA?.bookId === bookA && pausedA.state === 'paused' && pausedA.run?.runRecordId === runA && (pausedA.resultSetRevision ?? null) === null &&
      pausedA.run.attempt?.spans?.length === 2 &&
      new Set([pausedA.run.attempt.attemptId, settledB2.run.attempt.attemptId, cancelledC.run.attempt.attemptId]).size === 3,
    'concurrent-a-paused-own', { state: pausedA?.state, spans: pausedA?.run?.attempt?.spans?.length, revision: pausedA?.resultSetRevision ?? null });

    // ---- 后台处理登记 (Issue #95, plan slice S39; ADR 0048; V2-UX-ANALYSIS-016 to 021) ----------------------------------------
    at('background-enrollment-disclosure');
    // 乙's ②A: no Enrollment yet — nothing the import, the profile or its Runs did made one — and `登记后台处理…` opens the
    // disclosure first, with no starting point chosen for the editor and `登记` held until one is.
    await toLibrary(renderer, 'background-b');
    await openAnalysisOf(renderer, bookB, 'background-b');
    await waitFor(renderer, `(${READ_BACKGROUND})?.state==='none'`, 'background-block-none', 30_000);
    const noneBlock = await renderer.evaluate(READ_BACKGROUND);
    requireJourney(noneBlock.pill === '未登记' && noneBlock.nextLine === null && noneBlock.startedLines.length === 0 &&
      JSON.stringify(noneBlock.actions) === JSON.stringify([['enroll-open', '登记后台处理…', 'enabled']]), 'background-block-none-read', noneBlock);
    const noneService = await renderer.evaluate(`window.ai7.inspectBackgroundAnalysisEnrollment()`);
    requireJourney(noneService?.bookId === bookB && noneService.state === 'none' && noneService.enrollment === null && noneService.startedRunCount === 0, 'background-none-record');
    await clickSelector(renderer, '[data-background-action="enroll-open"]', 'background-open');
    await waitFor(renderer, `document.activeElement===document.querySelector('.background-analysis-disclosure h4')`, 'background-disclosure-focused', 10_000);
    const disclosure = await renderer.evaluate(`(() => { const root=document.querySelector('.background-analysis-disclosure'); const terms=Array.from(root.querySelectorAll('dt')); return { rows: terms.map((term)=>term.textContent), scope: root.querySelector('dd')?.textContent ?? null, budget: terms.find((term)=>term.textContent==='预算上限')?.nextElementSibling?.textContent ?? null, notGranted: root.querySelectorAll('.background-analysis-not-granted li').length, radios: Array.from(root.querySelectorAll('input[data-starting-point]')).map((radio)=>[radio.dataset.startingPoint, radio.checked]), scopes: Array.from(root.querySelectorAll('input[data-scope-kind]')).map((radio)=>[radio.dataset.scopeKind, radio.checked]), scopesShown: root.querySelector('.background-analysis-scopes')?.hidden===false, ceiling: root.querySelector('input[data-background-ceiling]')?.value ?? null, confirm: root.querySelector('[data-background-action="enroll-confirm"]')?.disabled ?? null }; })()`);
    // Synchronized delta (Issue #864): the house's three Books make two scopes, the Book chosen; the first starting point and a
    // routine ceiling are filled in, so 登记 is ready at once (Issue #1410 item 24).
    requireJourney(JSON.stringify(disclosure.rows) === JSON.stringify(['范围', '分析', '何时开始', '模型服务', '工序', '预算上限', '发送内容类别', '会得到']) &&
      disclosure.scope === `《${SECOND.title}》这一本书` && disclosure.budget === BACKGROUND_CEILING_REQUIRED && disclosure.notGranted === 4 &&
      JSON.stringify(disclosure.radios) === JSON.stringify([['prospective', true], ['backfill', false]]) &&
      JSON.stringify(disclosure.scopes) === JSON.stringify([['book', true], ['all-books', false]]) && disclosure.scopesShown === true &&
      disclosure.ceiling === '100000' && disclosure.confirm === false,
    'background-disclosure-read', disclosure);

    at('j14-background-keyboard');
    // Escape closes the disclosure without deciding anything, and the focus returns to the control that opened it.
    await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await waitFor(renderer, `document.querySelector('.background-analysis-form')?.hidden===true && document.activeElement===document.querySelector('[data-background-action="enroll-open"]') && document.activeElement.getAttribute('aria-expanded')==='false'`, 'background-escape-closes', 10_000);
    requireJourney((await renderer.evaluate(`window.ai7.inspectBackgroundAnalysisEnrollment()`))?.state === 'none', 'background-escape-records-nothing');

    at('background-enrollment-recorded');
    // `只分析登记之后的改动`: the Enrollment is recorded, and over 乙's current analysis it has nothing to do.
    await clickSelector(renderer, '[data-background-action="enroll-open"]', 'background-reopen');
    await assertRenderer(renderer, `(() => { const radio=document.querySelector('.background-analysis-disclosure input[data-starting-point="prospective"]'); if(!(radio instanceof HTMLInputElement))return false; radio.click(); return radio.checked; })()`, 'background-choose-prospective');
    // A cleared ceiling holds `登记` with its reason (Issue #864); the editor's own ceiling replaces the routine one.
    await assertRenderer(renderer, `(() => { const input=document.querySelector('.background-analysis-disclosure input[data-background-ceiling]'); if(!(input instanceof HTMLInputElement))return false; input.focus(); input.value=''; input.dispatchEvent(new Event('input',{bubbles:true})); return document.activeElement===input; })()`, 'background-ceiling-focus');
    await assertRenderer(renderer, `document.querySelector('[data-background-action="enroll-confirm"]')?.disabled===true && document.querySelector('.background-analysis-choose')?.hidden===false && document.querySelector('.background-analysis-choose')?.textContent===${JSON.stringify(BACKGROUND_CEILING_FIRST)}`, 'background-ceiling-required');
    await renderer.send('Input.insertText', { text: String(BACKGROUND_CEILING_TOKENS) });
    await waitFor(renderer, `document.querySelector('[data-background-action="enroll-confirm"]')?.disabled===false && document.querySelector('.background-analysis-share')?.textContent===${JSON.stringify(`每次后台分析最多用 ${BACKGROUND_CEILING_TOKENS} tokens，达到就停下。`)}`, 'background-confirm-enabled', 10_000);
    await clickSelector(renderer, '[data-background-action="enroll-confirm"]', 'background-confirm');
    await waitFor(renderer, `(${READ_BACKGROUND})?.state==='active' && document.activeElement===document.querySelector('[data-background-action="revoke"]')`, 'background-active', 30_000);
    const enrolled = await renderer.evaluate(`window.ai7.inspectBackgroundAnalysisEnrollment()`);
    const activeBlock = await renderer.evaluate(READ_BACKGROUND);
    requireJourney(enrolled?.state === 'active' && enrolled.enrollment?.ordinal === 1 && enrolled.enrollment.startingPoint === 'prospective' &&
      UUID_PATTERN.test(enrolled.enrollment.enrollmentVersionId ?? '') && enrolled.next?.kind === 'none' &&
      enrolled.enrollment.ceilingTokens === BACKGROUND_CEILING_TOKENS && enrolled.enrollment.shareTokens === BACKGROUND_CEILING_TOKENS && enrolled.enrollment.scope?.kind === 'book' &&
      activeBlock.pill === '已登记' && (activeBlock.enrollment ?? '').startsWith('后台处理登记 · 第 1 版 · 只分析登记之后的改动 · 本机编辑登记于 ') &&
      activeBlock.ceiling === `范围：《${SECOND.title}》这一本书 · 预算上限 ${BACKGROUND_CEILING_TOKENS} tokens` &&
      activeBlock.nextLine === BACKGROUND_CURRENT_LINE && JSON.stringify(activeBlock.actions) === JSON.stringify([['pause', '暂停', 'enabled'], ['revoke', '撤销登记', 'enabled']]),
    'background-enrolled-record', { enrolled: enrolled?.state, next: enrolled?.next, block: activeBlock });
    const beforeBackground = await renderer.evaluate(`window.ai7.inspectBaselineAnalysis()`);
    requireJourney(beforeBackground?.bookId === bookB && beforeBackground.resultSetRevision?.ordinal === 2, 'background-before-record');

    at('j14-background-focus-kept');
    // The block reads again while the Enrollment is in force, and each new answer — here the dispatcher's next look, patched in
    // place — leaves the keyboard focus on `撤销登记…` and the open disclosures as the editor left them (#713 review, P2-6, P3-4).
    await assertRenderer(renderer, `(() => { const binds=document.querySelector('details.background-analysis-binds'); const history=document.querySelector('details.background-analysis-history'); if(!(binds instanceof HTMLDetailsElement)||!(history instanceof HTMLDetailsElement))return false; binds.open=true; history.open=true; const revoke=document.querySelector('[data-background-action="revoke"]'); if(!(revoke instanceof HTMLButtonElement))return false; revoke.focus(); return document.activeElement===revoke; })()`, 'background-focus-set');
    const lookedBefore = await renderer.evaluate(`document.querySelector('.background-analysis-look')?.dataset.lookedAt ?? null`);
    for (const round of [1, 2]) {
      await waitFor(renderer, `(() => { const at=document.querySelector('.background-analysis-look')?.dataset.lookedAt ?? null; return at !== null && at !== ${JSON.stringify(lookedBefore)} && (${round} === 1 || at !== window.__j09LookedAt); })()`, `background-looked-${round}`, 30_000);
      await renderer.evaluate(`(() => { window.__j09LookedAt = document.querySelector('.background-analysis-look')?.dataset.lookedAt ?? null; return true; })()`);
    }
    await assertRenderer(renderer, `document.activeElement===document.querySelector('[data-background-action="revoke"]') && document.activeElement.matches(':focus-visible, :focus') && document.querySelector('details.background-analysis-binds')?.open===true && document.querySelector('details.background-analysis-history')?.open===true`, 'background-focus-kept');

    at('background-change-dispatches');
    // The editor edits 乙's manuscript and keeps the caret in its text. Once the text has stood still, AI7 starts 同步到当前稿件 by
    // itself, in the background: the screen, the Book and the focus stay exactly where the editor left them.
    await toLibrary(renderer, 'background-edit');
    await openManuscriptOf(renderer, bookB, 'background-edit');
    await editAndSave(renderer, '〔后台处理登记旅程的改动〕', 'background-edit');
    const backgroundFocusBefore = await renderer.evaluate(FOCUS_STATE);
    requireJourney(backgroundFocusBefore?.screen === 'editor' && backgroundFocusBefore.book === bookB && backgroundFocusBefore.focused === true, 'background-focus-before', backgroundFocusBefore);
    const isThirdB = item => item.group === 'recent' && item.bookId === bookB && item.ordinal === 3 && item.revisionId !== null;
    const settledBackground = await waitForItems(renderer, answer => answer.items.some(isThirdB), 'background-run-completed', 120_000);
    const backgroundFocusAfter = await renderer.evaluate(FOCUS_STATE);
    requireJourney(JSON.stringify(backgroundFocusAfter) === JSON.stringify(backgroundFocusBefore) && (await renderer.evaluate(`window.ai7.getBookWorkbenchRoute()`))?.bookId === bookB,
      'background-run-steals-nothing', { before: backgroundFocusBefore, after: backgroundFocusAfter });
    const backgroundCompletion = settledBackground.items.find(isThirdB);

    at('background-run-record');
    // The Run is an exact Task of its own: 同步到当前稿件, its authorization's origin the enrollment version, recorded as such, and
    // its revision 乙's third. ②A names it among the Runs the Enrollment started.
    await openCompletedTask(backgroundCompletion, 'background-run');
    const backgroundRun = await renderer.evaluate(`window.ai7.inspectBaselineAnalysis()`);
    requireJourney(backgroundRun?.bookId === bookB && backgroundRun.taskIntent?.mode === 'sync-current' &&
      backgroundRun.taskIntent.taskIntentId !== beforeBackground.taskIntent.taskIntentId &&
      backgroundRun.authorization?.origin === 'background-analysis-enrollment' && backgroundRun.authorization.ruleVersionId === null &&
      backgroundRun.authorization.enrollmentVersionId === enrolled.enrollment.enrollmentVersionId &&
      backgroundRun.run?.transitions?.[0]?.state === 'authorized' && backgroundRun.run.transitions[0].detail === BACKGROUND_AUTHORIZED_DETAIL &&
      ['completed', 'completed-with-gaps'].includes(backgroundRun.run.state) && backgroundRun.resultSetRevision?.ordinal === 3 &&
      backgroundRun.resultSetRevision.freshness?.state === 'current' &&
      // Issue #864: the plan held the Run to the Enrollment's ceiling, and its Run Report names the Enrollment.
      backgroundRun.planVersion?.materialInputs?.runBudgetCeiling?.maxTotalTokens === BACKGROUND_CEILING_TOKENS &&
      backgroundRun.taskOutcome?.report?.background?.[0] === '由后台处理登记开始 · 按第 1 版登记',
    'background-run-exact', { mode: backgroundRun?.taskIntent?.mode, origin: backgroundRun?.authorization?.origin, run: backgroundRun?.run?.state, ordinal: backgroundRun?.resultSetRevision?.ordinal });
    await waitFor(renderer, `(${READ_BACKGROUND})?.started==='1'`, 'background-started-listed', 30_000);
    const startedBlock = await renderer.evaluate(READ_BACKGROUND);
    requireJourney(startedBlock.startedLines.length === 1 && (startedBlock.startedLines[0] ?? '').startsWith('同步到当前稿件 · 按第 1 版登记 · 授权于 ') &&
      startedBlock.nextLine === BACKGROUND_CURRENT_LINE, 'background-started-read', startedBlock);
    await assertRenderer(renderer, `document.querySelector('.analysis-run-report-background li')?.textContent==='由后台处理登记开始 · 按第 1 版登记'`, 'background-run-report-lines');

    at('background-enrollment-paused');
    // `暂停` (Issue #864) holds what the Enrollment would start: the block reads 已暂停, `续行` takes the focus, the Run it started stays.
    await clickSelector(renderer, '[data-background-action="pause"]', 'background-pause');
    await waitFor(renderer, `(${READ_BACKGROUND})?.state==='paused' && document.activeElement===document.querySelector('[data-background-action="resume"]')`, 'background-paused', 30_000);
    const pausedBlock = await renderer.evaluate(READ_BACKGROUND);
    requireJourney(pausedBlock.pill === '已暂停' && pausedBlock.nextLine === BACKGROUND_PAUSED_LINE && pausedBlock.history.length === 2 && pausedBlock.startedLines.length === 1 &&
      JSON.stringify(pausedBlock.actions) === JSON.stringify([['resume', '继续', 'enabled'], ['revoke', '撤销登记', 'enabled']]),
    'background-paused-read', pausedBlock);
    const pausedService = await renderer.evaluate(`window.ai7.inspectBackgroundAnalysisEnrollment()`);
    requireJourney(pausedService?.state === 'paused' && pausedService.enrollment?.ordinal === 1 && pausedService.hold?.canResume === true &&
      pausedService.next?.kind === 'stopped', 'background-paused-record');

    at('background-enrollment-resumed');
    // `续行` puts the same version back in force; over 乙's current analysis it again has nothing to do.
    await clickSelector(renderer, '[data-background-action="resume"]', 'background-resume');
    await waitFor(renderer, `(${READ_BACKGROUND})?.state==='active' && document.activeElement===document.querySelector('[data-background-action="pause"]')`, 'background-resumed', 30_000);
    const resumedBlock = await renderer.evaluate(READ_BACKGROUND);
    requireJourney(resumedBlock.pill === '已登记' && resumedBlock.nextLine === BACKGROUND_CURRENT_LINE && resumedBlock.history.length === 3 &&
      JSON.stringify(resumedBlock.actions) === JSON.stringify([['pause', '暂停', 'enabled'], ['revoke', '撤销登记', 'enabled']]),
    'background-resumed-read', resumedBlock);
    requireJourney((await renderer.evaluate(`window.ai7.inspectBackgroundAnalysisEnrollment()`))?.enrollment?.ordinal === 1, 'background-resumed-record');

    at('background-revoke');
    // `撤销登记…` says what revoking keeps, then records it: the block reads 已撤销 with both states in its history.
    // 撤销登记 is one click (Issue #1410 item 24); what revoking keeps is said in the status line with the result.
    await clickSelector(renderer, '[data-background-action="revoke"]', 'background-revoke');
    await waitFor(renderer, `(${READ_BACKGROUND})?.state==='revoked'`, 'background-revoked', 30_000);
    // The result is announced where every success is (the polite toast; #persistence-status shows only busy and error lines).
    const revokeAnnounced = await renderer.evaluate(`({ toast: document.querySelector('[data-toast]')?.textContent ?? null, tone: document.querySelector('[data-toast]')?.dataset.tone ?? null, hidden: document.querySelector('[data-toast]')?.hidden ?? null, status: document.querySelector('#persistence-status')?.textContent ?? null })`);
    requireJourney(revokeAnnounced?.toast === '已关闭空闲时自动更新分析：AI7 不再为这本书开始新的后台分析；已经开始的运行照常进行，可以在它的计划里暂停或取消；已有的结果、运行记录、已经发送的内容和这份登记的历史都保留，不会撤回或改写' &&
      revokeAnnounced.tone === 'success' && revokeAnnounced.hidden === false, 'background-revoke-consequences', revokeAnnounced);
    const revokedBlock = await renderer.evaluate(READ_BACKGROUND);
    requireJourney(revokedBlock.pill === '已撤销' && revokedBlock.nextLine === BACKGROUND_REVOKED_LINE && revokedBlock.history.length === 4 &&
      revokedBlock.startedLines.length === 1 && JSON.stringify(revokedBlock.actions) === JSON.stringify([['enroll-open', '登记后台处理…', 'enabled']]),
    'background-revoked-read', revokedBlock);
    const keptRecord = JSON.stringify({ task: backgroundRun.taskIntent, authorization: backgroundRun.authorization, run: backgroundRun.run.state, revision: backgroundRun.resultSetRevision.revisionId });

    at('background-revoked-no-dispatch');
    // A further edit, and the dispatcher looking at 乙 again after the text has stood still past the quiet period, finding the
    // Enrollment revoked: nothing starts, and what the Enrollment started stays as it was. The wait is on that look, not a clock.
    await toLibrary(renderer, 'background-revoked-edit');
    await openManuscriptOf(renderer, bookB, 'background-revoked-edit');
    await editAndSave(renderer, '〔撤销之后的改动〕', 'background-revoked-edit');
    const savedAt = await renderer.evaluate('Date.now()');
    await waitFor(renderer, `window.ai7.inspectBackgroundAnalysisEnrollment().then((enrollment) => enrollment.lastLook !== null && enrollment.lastLook.kind === 'stopped' && Date.parse(enrollment.lastLook.at) > ${Number(savedAt) + BACKGROUND_QUIET_MS})`, 'background-revoked-looked', 60_000);
    const afterRevoke = await renderer.evaluate(READ_ITEMS);
    requireJourney(!afterRevoke.items.some((item) => item.bookId === bookB && item.group === 'active') &&
      afterRevoke.items.filter((item) => item.group === 'recent' && item.bookId === bookB).length ===
        settledBackground.items.filter((item) => item.group === 'recent' && item.bookId === bookB).length,
    'background-nothing-started', afterRevoke.items.map((item) => [item.group, item.state]));
    await sidebarNavigate(renderer, SIDEBAR.section('analysis'), 'background-revoked-analysis-entry');
    await waitFor(renderer, `document.querySelector('[data-screen="book-analysis"] .book-analysis[data-book-id=${JSON.stringify(bookB)}] .baseline-analysis-card')`, 'background-revoked-card', 30_000);
    const unchanged = await renderer.evaluate(`window.ai7.inspectBaselineAnalysis()`);
    requireJourney(JSON.stringify({ task: unchanged?.taskIntent, authorization: unchanged?.authorization, run: unchanged?.run?.state, revision: unchanged?.resultSetRevision?.revisionId }) === keptRecord &&
      unchanged.resultSetRevision.freshness?.state === 'stale', 'background-history-intact', { task: unchanged?.taskIntent?.taskIntentId, freshness: unchanged?.resultSetRevision?.freshness?.state });

    // F-17a: one explicit idle choice authorizes now, holds no place, yields only at a unit boundary and resumes unchanged.
    at('idle-start-choice');
    await writeFile(holdPath, '0', 'utf8');
    await prepareRange(renderer, 1, 'idle-range');
    await waitFor(renderer, `document.querySelector('[data-task-launch-kind] [data-task-drawer-control="launch"]')?.disabled===false`, 'idle-plan-ready');
    // An edit on another Book is saved before this launch; this Book's current manuscript is pinned only at start.
    await toLibrary(renderer, 'idle-cross-book-edit');
    await openManuscriptOf(renderer, bookC, 'idle-cross-book-edit');
    await editAndSave(renderer, '〔空闲处理前的改动〕', 'idle-cross-book-edit');
    await toLibrary(renderer, 'idle-start-return');
    await openAnalysisOf(renderer, bookB, 'idle-start-return');
    await prepareRange(renderer, 1, 'idle-return-range');
    await waitFor(renderer, `document.querySelector('[data-task-launch-kind] select[data-task-start-when]')`, 'idle-choice-visible');
    await setLaunchBudget(renderer, waitFor, '[data-task-launch-kind]', '100000', 'idle-budget');
    await chooseLaunchOption(renderer, waitFor, '[data-task-launch-kind] [data-task-start-when]', 'idle', 'idle-choice-explicit');
    await launchTaskFromBar(renderer, waitFor, 'idle-authorize');
    await waitFor(renderer, `document.querySelector('#task-drawer .task-bar-status')?.textContent==='等待空闲'`, 'idle-waits');
    const idleWaiting = await renderer.evaluate('window.ai7.inspectBaselineAnalysis()');
    requireJourney(idleWaiting.authorization?.startWhen === 'idle' && idleWaiting.authorization.origin === 'standard-direct' &&
      idleWaiting.run?.state === 'authorized' && idleWaiting.run.attempt === null && idleWaiting.run.progress === null &&
      idleWaiting.planVersion.ordinal === 1 && idleWaiting.planRevisions.length === 0 && idleWaiting.planVersion.materialInputs.runBudgetCeiling.maxTotalTokens === 100000,
    'idle-exact-authorization-no-place');
    const idleRunId = idleWaiting.run.runRecordId;
    const idleTaskId = idleWaiting.taskIntent.taskIntentId;
    const idleAuthorizationId = idleWaiting.authorization.authorizationId;
    const idleAttention = await renderer.evaluate(READ_ITEMS);
    requireJourney(idleAttention.count === 0 && idleAttention.items.some((item)=>item.bookId===bookB && item.group==='active' && item.state==='analysis-waiting-idle'), 'idle-uncounted-by-book');
    await runHeldAt(renderer, bookB, 0, 'idle-admitted-after-quiet');

    at('idle-yield-to-foreground');
    // A resumes into the other place. C is explicitly prepared/authorized and queues; the editor then types in C.
    await toLibrary(renderer, 'idle-foreground-a');
    await openAnalysisOf(renderer, bookA, 'idle-foreground-a');
    await renderer.evaluate(`window.ai7.resumeBaselineAnalysisRun({taskIntentId:${JSON.stringify(taskA)}})`);
    await runHeldAt(renderer, bookA, 2, 'idle-foreground-a-held');
    await toLibrary(renderer, 'idle-foreground-c');
    await openAnalysisOf(renderer, bookC, 'idle-foreground-c');
    await clickSelector(renderer, '.baseline-analysis-card [data-analysis-tab="history"]', 'idle-foreground-history');
    await clickSelector(renderer, '.baseline-analysis-card [data-analysis-action="reanalyze-book"]', 'idle-foreground-open');
    const idleForegroundTask = await launchTaskFromBar(renderer, waitFor, 'idle-foreground-start');
    const idleForegroundQueued = await renderer.evaluate('window.ai7.inspectBaselineAnalysis()');
    requireJourney(idleForegroundQueued.run?.state === 'authorized', 'idle-foreground-queued');
    await toLibrary(renderer, 'idle-return-typing');
    await openManuscriptOf(renderer, bookC, 'idle-return-typing');
    await editAndSave(renderer, '〔回来处理即时任务〕', 'idle-return-typing');
    // The post-response hold keeps the sent unit in flight until released; yielding does not interrupt that request.
    await waitForItems(renderer, (answer) => answer.items.some((item)=>item.bookId===bookB && item.state==='analysis-pausing'), 'idle-request-finishes-before-yield');
    await writeFile(holdPath, '1', 'utf8');
    await waitForItems(renderer, (answer) => answer.items.some((item)=>item.bookId===bookB && item.state==='analysis-yielded') &&
      !answer.items.some((item)=>item.bookId===bookC && item.state==='analysis-waiting-capacity'), 'idle-yield-boundary');
    await toLibrary(renderer, 'idle-yielded-b');
    await openAnalysisOf(renderer, bookB, 'idle-yielded-b');
    const yieldedIdle = await renderer.evaluate('window.ai7.inspectBaselineAnalysis()');
    requireJourney(yieldedIdle.run?.runRecordId === idleRunId && yieldedIdle.state === 'paused' && yieldedIdle.stateLabel === '让位给你的任务' &&
      yieldedIdle.run.attempt?.spans?.length === 1 && yieldedIdle.authorization.authorizationId === idleAuthorizationId &&
      yieldedIdle.planVersion.materialInputs.runBudgetCeiling.maxTotalTokens === 100000,
    'idle-yield-keeps-unit-authorization-ceiling');
    at('idle-yield-card-words');
    // Issue #1680: on the 任务 page the yielded Run's card says what its record says — 让位给你的任务, never 「你 … 暂停」 — with
    // 继续 · 重新开始… · 取消任务, each inside the window.
    await sidebarNavigate(renderer, SIDEBAR.destination('tasks'), 'idle-yield-tasks');
    const yieldedCard = '[data-screen="task-overview"] .task-overview-card[data-task-state="analysis-yielded"]';
    await waitFor(renderer, `document.querySelector(${JSON.stringify(yieldedCard + ' [data-task-action="redo"]')})`, 'idle-yield-card', 30_000);
    const yieldedWords = await renderer.evaluate(`(() => { const card=document.querySelector(${JSON.stringify(yieldedCard)}); return { pill: card.querySelector('.task-overview-state')?.textContent ?? null, line: card.querySelector('.task-overview-card-line')?.textContent ?? null,
      actions: Array.from(card.querySelectorAll('[data-task-action]')).filter((button) => !button.closest('details')).map((button) => [button.dataset.taskAction, button.textContent]) }; })()`);
    requireJourney(yieldedWords.pill === '让位给你的任务' && yieldedWords.line?.startsWith('让位给你的任务') === true && !/你(在)? ?\d/u.test(yieldedWords.line) &&
      JSON.stringify(yieldedWords.actions) === JSON.stringify([['resume', '继续'], ['redo', '重新开始…'], ['cancel', '取消任务']]), 'idle-yield-card-words', yieldedWords);
    for (const action of ['resume', 'redo', 'cancel']) {
      await wheelIntoView(renderer, waitFor, `${yieldedCard} [data-task-action="${action}"]`, `idle-yield-${action}`);
      await assertReachable(renderer, waitFor, requireJourney, `${yieldedCard} [data-task-action="${action}"]`, `idle-yield-${action}`);
    }
    // Cancel the foreground work through its existing controls, then idle resumes B without another authorization.
    for (const [foregroundBook, foregroundTask] of [[bookA, taskA], [bookC, idleForegroundTask]]) {
      await toLibrary(renderer, 'idle-foreground-cancel');
      await openAnalysisOf(renderer, foregroundBook, 'idle-foreground-cancel');
      await renderer.evaluate(`window.ai7.cancelBaselineAnalysisRun({taskIntentId:${JSON.stringify(foregroundTask)}})`);
    }
    // #1528: the editor is on another page of Book B when its Run finishes: the completion's 查看结果 opens the result there,
    // in place, by way of no global page.
    at('idle-result-in-place');
    await toLibrary(renderer, 'idle-result-library');
    await openManuscriptOf(renderer, bookB, 'idle-result-manuscript');
    await renderer.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    try {
      await renderer.evaluate(`(() => { window.__j09Screens = []; const screen = document.querySelector('#screen'); new MutationObserver(() => { const now = screen.dataset.screen; if (now !== window.__j09Screens.at(-1)) window.__j09Screens.push(now); }).observe(screen, { attributes: true, attributeFilter: ['data-screen'] }); return true; })()`);
      await writeFile(holdPath, String(SAMPLE1_UNITS), 'utf8');
      try {
        await pressQuietResult(renderer, waitFor, 'idle-result-notice');
      } catch (error) {
        // Say whether the Run finished: a missing toast is then the notice's, not the Run's.
        if (!String(error?.message ?? error).includes('idle-result-notice-raised')) throw error;
        const finished = await renderer.evaluate(`window.ai7.inspectBaselineAnalysis().then((reading)=>reading.run?.runRecordId===${JSON.stringify(idleRunId)} && reading.state==='settled')`).catch(() => false);
        requireJourney(false, finished ? 'idle-result-run-finished-without-toast' : 'idle-result-run-not-finished');
      }
      await waitFor(renderer, `document.querySelector('[data-screen="book-analysis"] .book-analysis[data-book-id=${JSON.stringify(bookB)}] .baseline-analysis-card')`, 'idle-result-opened', 60_000);
      const visited = await renderer.evaluate('window.__j09Screens');
      requireJourney(Array.isArray(visited) && !visited.includes('task-overview') && !visited.includes('global-attention') && visited.at(-1) === 'book-analysis', 'idle-result-in-place', visited);
      const route = await renderer.evaluate('window.ai7.getBookWorkbenchRoute()');
      requireJourney((route?.bookId ?? null) === bookB, 'idle-result-same-book', route);
    } finally {
      await renderer.send('Emulation.setFocusEmulationEnabled', { enabled: false });
    }
    await writeFile(holdPath, String(SAMPLE1_UNITS), 'utf8');
    await toLibrary(renderer, 'idle-resume-b');
    await openAnalysisOf(renderer, bookB, 'idle-resume-b');
    await waitFor(renderer, `window.ai7.inspectBaselineAnalysis().then((reading)=>reading.run?.runRecordId===${JSON.stringify(idleRunId)} && reading.state==='settled')`, 'idle-resumed-on-quiet', 120000);
    const idleFinished = await renderer.evaluate('window.ai7.inspectBaselineAnalysis()');
    // The resumed span of the same attempt sends only the units the yield left: the unit kept before it is never sent again.
    const yieldedUnits = yieldedIdle.run.attempt.spans.map((span) => span.unitOrdinal);
    const finishedUnits = idleFinished.run?.attempt?.spans?.map((span) => span.unitOrdinal) ?? [];
    requireJourney(idleFinished.authorization.authorizationId === idleAuthorizationId && idleFinished.authorization.startWhen === 'idle' &&
      idleFinished.planVersion.materialInputs.runBudgetCeiling.maxTotalTokens === 100000 &&
      idleFinished.run.transitions.filter((transition)=>transition.state==='admitted').length === 2 &&
      idleFinished.run.attempt.attemptId === yieldedIdle.run.attempt.attemptId &&
      finishedUnits.length > yieldedUnits.length && JSON.stringify(finishedUnits.slice(0, yieldedUnits.length)) === JSON.stringify(yieldedUnits) &&
      new Set(finishedUnits).size === finishedUnits.length, 'idle-same-run-no-resend',
    { admitted: idleFinished.run?.transitions?.filter((transition)=>transition.state==='admitted').length, yielded: yieldedUnits, finished: finishedUnits });

    // #1328 rev 2: the same governor, exercised through the task overview and its continuous multi-Book sheet.
    at('task-overview-continuous-enqueue');
    const overviewBooks = [];
    for (const title of ['任务总览甲', '任务总览乙', '任务总览丙', '任务总览丁']) {
      // The existing picker control is consumed once per launch.
      await closeOwnedBrowser();
      await launchForCleanup();
      await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"]')`, 'overview-import-launch');
      overviewBooks.push(await importSample1(renderer, title, true, 'overview-import'));
    }
    await writeFile(holdPath, '1', 'utf8');
    await sidebarNavigate(renderer, SIDEBAR.settings, 'overview-poll-ordinary-settings');
    await waitFor(renderer,`document.querySelector('[data-screen="model-service"] .settings-navigation')`,'overview-poll-ordinary-settings-ready');
    await click(renderer,'帮助','overview-poll-ordinary-help');
    await assertRenderer(renderer,`(() => {const input=document.querySelector('.help-developer-mode input');if(!input?.checked||input.disabled)return false;input.click();return true;})()`,'overview-poll-ordinary-mode');
    await sidebarNavigate(renderer, SIDEBAR.destination('tasks'), 'overview-entry');
    await waitFor(renderer, `document.querySelector('[data-screen="task-overview"] [data-task-overview-start]')?.disabled===false`, 'overview-ready');
    await pointerClick(renderer, waitFor, '[data-task-overview-start]', 'overview-sheet');
    await waitFor(renderer, `(() => { const sheet=document.querySelector('.task-overview-sheet'); return sheet?.open && sheet.contains(document.activeElement) && document.activeElement!==sheet; })()`, 'overview-sheet-focus');
    await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await waitFor(renderer, `!document.querySelector('.task-overview-sheet')?.open && document.activeElement?.matches('[data-task-overview-start]')`, 'overview-sheet-focus-return');
    await pointerClick(renderer, waitFor, '[data-task-overview-start]', 'overview-sheet-reopen');
    // The sheet opens with no Book ticked on this page (#1522), and each tick is a real press that the button's count follows.
    await waitFor(renderer, `(() => { const sheet=document.querySelector('.task-overview-sheet'); return sheet?.open===true && sheet.querySelectorAll('input[type="checkbox"]:checked').length===0 && document.querySelector('[data-task-overview-enqueue]')?.textContent==='加入队列（0 本）'; })()`, 'overview-sheet-none-ticked');
    const selectOverviewBooks = async (ids) => {
      const toggle = await renderer.evaluate(`Array.from(document.querySelectorAll('.task-overview-sheet input[type="checkbox"][value]')).filter((input) => input.checked !== ${JSON.stringify(ids)}.includes(input.value)).map((input) => input.value)`);
      for (const id of toggle) await pointerClick(renderer, waitFor, `.task-overview-sheet input[value="${id}"]`, 'overview-sheet-book');
      await assertRenderer(renderer, `(() => { const ids=${JSON.stringify(ids)}; const sheet=document.querySelector('.task-overview-sheet'); return sheet.querySelectorAll('input[type="checkbox"]:checked').length===ids.length && ids.every(id=>sheet.querySelector('input[value="'+id+'"]')?.checked) && document.querySelector('[data-task-overview-enqueue]')?.textContent==='加入队列（'+ids.length+' 本）'; })()`, 'overview-sheet-books');
    };
    await selectOverviewBooks(overviewBooks.slice(0, 2));
    await clickSelector(renderer, '[data-task-overview-enqueue]', 'overview-add-two');
    await waitFor(renderer, `document.querySelector('.task-overview-sheet')?.open === true && document.querySelector('[data-task-overview-added]')?.textContent === '已加入 2 项'`, 'overview-sheet-stays-open', 60000);
    await selectOverviewBooks([overviewBooks[2]]);
    await clickSelector(renderer, '[data-task-overview-enqueue]', 'overview-add-third');
    const overviewReading = () => renderer.evaluate('window.ai7.inspectTaskOverview()');
    await waitFor(renderer, `(async () => { const p=await window.ai7.inspectTaskOverview(); const ids=${JSON.stringify(overviewBooks)}; return p.capacity===2 && p.groups.find(g=>g.key==='running').items.filter(i=>ids.includes(i.bookId)).length===2 && p.groups.find(g=>g.key==='queued').items.some(i=>i.bookId===${JSON.stringify(overviewBooks[2])} && i.queuePosition===1); })()`, 'overview-two-running-one-first', 60000);
    await clickSelector(renderer, '.task-overview-sheet .sheet-foot button:last-child', 'overview-sheet-close');
    let overview = await overviewReading();
    const overviewItem = (book) => overview.groups.flatMap(group=>group.items).find(item=>item.bookId===book && !['completed','cancelled','stopped'].includes(item.state));
    const overviewIds = overviewBooks.slice(0, 3).map(book=>overviewItem(book).itemId);
    const overviewAction = async (id, action) => {
      const selector = `.task-overview-card[data-task-item="${id}"] [data-task-action="${action}"]`;
      await waitFor(renderer, `document.querySelector(${JSON.stringify(selector)})?.disabled===false`, `overview-${action}-ready`);
      await clickSelector(renderer, selector, `overview-${action}`);
    };
    const overviewPauseRecorded = async (id) => waitFor(renderer, `(async () => (await window.ai7.inspectTaskOverview()).groups.flatMap(g=>g.items).some(i=>i.itemId===${JSON.stringify(id)} && ['analysis-pausing','analysis-paused'].includes(i.attention.state)))()`, 'overview-pause-recorded');
    await waitFor(renderer, `document.querySelector('.task-overview-card[data-task-item="${overviewIds[2]}"] .task-overview-card-line')?.textContent.startsWith('第 1 位')`, 'overview-first-position-visible');
    await waitFor(renderer, `(async () => (await window.ai7.inspectTaskOverview()).groups.find(g=>g.key==='running').items.filter(i=>${JSON.stringify(overviewBooks.slice(0,2))}.includes(i.bookId)).every(i=>i.progress?.done===1))()`, 'overview-two-held', 60000);
    // #1375: release two real reading units; both changed cards must keep More and summary focus in ordinary mode.
    const pollOverviewSelector=`.task-overview-card[data-task-item="${overviewIds[0]}"]`;
    for (const [width, height] of [[1280, 800], [1008, 681]]) {
      await renderer.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      const summarySelector = `${pollOverviewSelector} .task-overview-more > summary`;
      await pointerClick(renderer, waitFor, summarySelector, 'overview-ordinary-menu-open');
      await assertRenderer(renderer, `(() => {
        const panel = document.querySelector(${JSON.stringify(pollOverviewSelector)}).querySelector('.ui-menu-panel');
        const box = panel.getBoundingClientRect(), minimum = parseFloat(getComputedStyle(panel).minWidth);
        return innerWidth === ${width} && innerHeight === ${height} && minimum > 0 && box.width >= minimum && box.right <= innerWidth && box.left >= 0;
      })()`, 'overview-ordinary-menu-geometry');
      await pointerClick(renderer, waitFor, summarySelector, 'overview-ordinary-menu-close');
    }
    await renderer.send('Emulation.clearDeviceMetricsOverride');
    await assertRenderer(renderer,`(() => {const card=document.querySelector(${JSON.stringify(pollOverviewSelector)}),more=card.querySelector('.task-overview-more');more.open=true;more.querySelector('summary').focus();return document.documentElement.dataset.technicalLayerVisible==='false';})()`,'overview-more-poll-open');
    for(const done of [2,3]) {
      await renderer.evaluate(`globalThis.__j09PollCard=document.querySelector(${JSON.stringify(pollOverviewSelector)})`);
      await writeFile(holdPath,String(done),'utf8');
      await new Promise(resolve=>setTimeout(resolve,2200));
      await waitFor(renderer,`(() => {const card=document.querySelector(${JSON.stringify(pollOverviewSelector)}),more=card?.querySelector('.task-overview-more');return card!==globalThis.__j09PollCard&&card?.querySelector('progress')?.value===${done}&&more?.open&&document.activeElement===more.querySelector('summary');})()`,'overview-more-changed-poll-survival');
    }
    await overviewAction(overviewIds[0], 'pause');
    await overviewPauseRecorded(overviewIds[0]);
    await writeFile(holdPath, '4', 'utf8');
    await waitFor(renderer, `(async () => { const p=await window.ai7.inspectTaskOverview(); return p.groups.find(g=>g.key==='paused').items.some(i=>i.itemId===${JSON.stringify(overviewIds[0])} && i.attention.state==='analysis-paused') && p.groups.find(g=>g.key==='running').items.some(i=>i.itemId===${JSON.stringify(overviewIds[2])}); })()`, 'overview-pause-starts-third', 60000);
    // Put the same third task back in the queue before adding the fourth, then prove 置顶 wins the next release.
    await overviewAction(overviewIds[2], 'pause');
    await overviewPauseRecorded(overviewIds[2]);
    await writeFile(holdPath, '5', 'utf8');
    await waitFor(renderer, `(async () => (await window.ai7.inspectTaskOverview()).groups.find(g=>g.key==='paused').items.some(i=>i.itemId===${JSON.stringify(overviewIds[2])}))()`, 'overview-third-paused', 60000);
    await overviewAction(overviewIds[0], 'resume');
    await waitFor(renderer, `(async () => (await window.ai7.inspectTaskOverview()).groups.find(g=>g.key==='running').items.some(i=>i.itemId===${JSON.stringify(overviewIds[0])}))()`, 'overview-first-resumed');
    await overviewAction(overviewIds[2], 'resume');
    await waitFor(renderer, `(async () => (await window.ai7.inspectTaskOverview()).groups.find(g=>g.key==='queued').items.some(i=>i.itemId===${JSON.stringify(overviewIds[2])} && i.queuePosition===1))()`, 'overview-third-requeued');
    // #1522: with more than six Books the 图书 filter is a list. Chosen by the keyboard, it leaves focus on the list's control, and the
    // page must keep repainting while focus rests there: a task started now appears under the filter without the editor moving.
    const filterTrigger = '.task-overview-filters select[aria-label="图书"] + .ui-select-trigger';
    const filterIndex = await renderer.evaluate(`Array.from(document.querySelector('.task-overview-filters select[aria-label="图书"]').options).findIndex((option) => option.value === ${JSON.stringify(overviewBooks[3])})`);
    requireJourney(filterIndex > 0, 'overview-filter-lists-the-book', { filterIndex });
    // Chosen by key on confirmed state (Issue #1680): the list is open, and its active option follows each key before Enter.
    const filterActive = `(() => { const trigger=document.querySelector(${JSON.stringify(filterTrigger)}); if (trigger?.getAttribute('aria-expanded')!=='true') return null; const row=document.getElementById(trigger.getAttribute('aria-activedescendant') ?? ''); return row ? Number(row.dataset.index) : -1; })()`;
    await pressReachable(renderer, waitFor, requireJourney, filterTrigger, 'overview-filter-open');
    await waitFor(renderer, `${filterActive} === 0`, 'overview-filter-popup-open');
    for (let step = 0; step < filterIndex; step += 1) { await press(renderer, 'ArrowDown'); await waitFor(renderer, `${filterActive} === ${step + 1}`, 'overview-filter-active-follows-key'); }
    await press(renderer, 'Enter');
    try {
      await waitFor(renderer, `document.querySelector('.task-overview-filters select[aria-label="图书"]')?.value === ${JSON.stringify(overviewBooks[3])} && document.activeElement?.matches('.task-overview-filters .ui-select-trigger') && document.querySelectorAll('.task-overview-card').length === 0`, 'overview-filter-chosen-by-key');
    } catch (error) {
      const diagnostic = await renderer.evaluate(`(async () => {
        const selected = document.querySelector('.task-overview-filters select[aria-label="图书"]'), trigger = document.querySelector('.task-overview-filters select[aria-label="图书"] + .ui-select-trigger');
        const cards = [...document.querySelectorAll('.task-overview-card')], projection = await window.ai7.inspectTaskOverview();
        const items = projection.groups.flatMap(group => group.items), bounds = node => { if (!node) return null; const { x, y, width, height } = node.getBoundingClientRect(); return { x, y, width, height }; };
        return { selectedMatches: selected?.value === ${JSON.stringify(overviewBooks[3])}, focusIsTrigger: document.activeElement?.matches('.task-overview-filters .ui-select-trigger') === true,
          visibleCardCount: cards.length, popupOpen: trigger?.getAttribute('aria-expanded') === 'true', viewport: { width: innerWidth, height: innerHeight }, controlBounds: bounds(trigger),
          cards: cards.map(card => { const item = items.find(item => item.itemId === card.dataset.taskItem); return { kind: item?.plan?.kind ?? card.dataset.taskKind ?? null, state: item?.state ?? null, attentionState: card.dataset.taskState ?? item?.attention.state ?? null, bookMatches: item === undefined ? null : item.bookId === selected?.value, expectedBookMatches: item === undefined ? null : item.bookId === ${JSON.stringify(overviewBooks[3])} }; }) };
      })()`).catch(() => ({ unavailable: true }));
      console.error('J-09/overview-filter-chosen-by-key/diagnostic', JSON.stringify(diagnostic));
      throw error;
    }
    // #1668: the header counts the Book the filter shows, in the groups its cards stand in — none here, while other Books run and queue.
    const headerCountsCards = (scope) => `(() => { const cards = (group) => document.querySelectorAll('.task-overview-group[data-task-group="' + group + '"] .task-overview-card').length;
      return (document.querySelector('.task-overview-context')?.textContent ?? '').startsWith(${JSON.stringify(scope)} + ' · 同时运行 ' + cards('running') + ' 项 · 排队 ' + cards('queued') + ' 项 · '); })()`;
    await waitFor(renderer, `(async () => { const p = await window.ai7.inspectTaskOverview(); return p.runningCount > 0 && p.queuedCount > 0 && document.querySelector('.task-overview-context')?.textContent.startsWith('所选图书 · 同时运行 0 项 · 排队 0 项 · '); })()`, 'overview-header-counts-the-chosen-book');
    await renderer.evaluate(`window.ai7.startQuickTasks({ tasks: [{ bookId: ${JSON.stringify(overviewBooks[3])}, procedureId: 'baseline-analysis' }] })`);
    await waitFor(renderer, `document.querySelectorAll('.task-overview-card').length === 1 && document.activeElement?.matches('.task-overview-filters .ui-select-trigger')`, 'overview-repaints-with-focus-on-the-filter', 60000);
    await waitFor(renderer, `document.querySelectorAll('.task-overview-group[data-task-group="queued"] .task-overview-card').length === 1 && ${headerCountsCards('所选图书')}`, 'overview-header-counts-the-new-task', 60000);
    await press(renderer, 'ArrowDown');
    await waitFor(renderer, `${filterActive} === ${filterIndex}`, 'overview-filter-reopened-by-key');
    for (let step = filterIndex - 1; step >= 0; step -= 1) { await press(renderer, 'ArrowUp'); await waitFor(renderer, `${filterActive} === ${step}`, 'overview-filter-back-follows-key'); }
    await press(renderer, 'Enter');
    await waitFor(renderer, `document.querySelector('.task-overview-filters select[aria-label="图书"]')?.value === 'all' && document.querySelectorAll('.task-overview-card').length > 1`, 'overview-filter-back-to-all');
    try {
      await waitFor(renderer, `document.querySelectorAll('.task-overview-group[data-task-group="running"] .task-overview-card').length > 0 && document.querySelectorAll('.task-overview-group[data-task-group="queued"] .task-overview-card').length > 0 && ${headerCountsCards('全部图书')}`, 'overview-header-counts-every-book');
    } catch (error) {
      console.error('J-09/overview-header-counts-every-book/diagnostic', JSON.stringify(await renderer.evaluate(`({ header: document.querySelector('.task-overview-context')?.textContent ?? null, groups: Array.from(document.querySelectorAll('.task-overview-group'), (group) => [group.dataset.taskGroup, group.querySelectorAll('.task-overview-card').length]), pressed: Array.from(document.querySelectorAll('.task-overview-filters [aria-pressed="true"]'), (node) => node.textContent) })`).catch(() => null)));
      throw error;
    }
    // 0.7.9 acceptance R3: a pressed filter is marked. 「7 天」 is pressed by the pointer, read inside the window first; in every row of
    // filter buttons the pressed one's computed background is then neither the page's behind it nor an unpressed filter's. 「今天」 is
    // pressed back, so the page is left as it was.
    const timeFilter = (index) => `.task-overview-filters .task-overview-filter-row:last-child button.task-overview-filter:nth-of-type(${index})`;
    const timeFilterPressed = (index, label) => `(() => { const button = document.querySelector(${JSON.stringify(timeFilter(index))}); return button?.textContent === ${JSON.stringify(label)} && button.getAttribute('aria-pressed') === 'true'; })()`;
    const filterMarks = `(() => { const clear = (colour) => colour === 'transparent' || colour === 'rgba(0, 0, 0, 0)';
      const behind = (node) => { for (let at = node; at; at = at.parentElement) { const colour = getComputedStyle(at).backgroundColor; if (!clear(colour)) return colour; } return null; };
      return Array.from(document.querySelectorAll('.task-overview-filters .task-overview-filter-row'), (row) => { const buttons = Array.from(row.querySelectorAll('button.task-overview-filter')), pressed = buttons.filter((button) => button.getAttribute('aria-pressed') === 'true');
        return { buttons: buttons.length, pressed: pressed.map((button) => button.textContent), marked: pressed.map((button) => getComputedStyle(button).backgroundColor), page: behind(row),
          plain: [...new Set(buttons.filter((button) => !pressed.includes(button)).map((button) => getComputedStyle(button).backgroundColor))] }; }).filter((row) => row.buttons > 0)
        .map((row) => ({ ...row, shown: row.pressed.length === 1 && !clear(row.marked[0]) && row.page !== null && row.marked[0] !== row.page && row.plain.length > 0 && !row.plain.includes(row.marked[0]) })); })()`;
    await waitFor(renderer, timeFilterPressed(1, '今天'), 'overview-time-filter-rests-on-today');
    await pressReachable(renderer, waitFor, requireJourney, timeFilter(2), 'overview-filter-seven-days');
    await waitFor(renderer, timeFilterPressed(2, '7 天'), 'overview-filter-seven-days-pressed');
    const filterRows = await renderer.evaluate(filterMarks);
    console.log(`J-09/overview-pressed-filter-marks/${JSON.stringify(filterRows)}`);
    requireJourney(Array.isArray(filterRows) && filterRows.length >= 2 && filterRows.every((row) => row.shown === true) && filterRows.at(-1).pressed[0] === '7 天', 'overview-pressed-filter-is-marked', filterRows);
    await pressReachable(renderer, waitFor, requireJourney, timeFilter(1), 'overview-filter-today-again');
    await waitFor(renderer, timeFilterPressed(1, '今天'), 'overview-filter-back-to-today');
    await waitFor(renderer, `(async () => (await window.ai7.inspectTaskOverview()).groups.find(g=>g.key==='queued').items.some(i=>i.bookId===${JSON.stringify(overviewBooks[3])} && i.queuePosition===2))()`, 'overview-fourth-second', 60000);
    overview = await overviewReading(); const fourth = overviewItem(overviewBooks[3]);
    await overviewAction(fourth.itemId, 'top');
    await waitFor(renderer, `(async () => (await window.ai7.inspectTaskOverview()).groups.find(g=>g.key==='queued').items[0]?.itemId===${JSON.stringify(fourth.itemId)})()`, 'overview-fourth-top');
    await overviewAction(overviewIds[0], 'pause');
    await overviewPauseRecorded(overviewIds[0]);
    await writeFile(holdPath, '6', 'utf8');
    await waitFor(renderer, `(async () => { const p=await window.ai7.inspectTaskOverview(); return p.groups.find(g=>g.key==='running').items.some(i=>i.itemId===${JSON.stringify(fourth.itemId)}) && p.groups.find(g=>g.key==='queued').items.some(i=>i.itemId===${JSON.stringify(overviewIds[2])} && i.queuePosition===1); })()`, 'overview-fourth-before-third', 60000);
    await overviewAction(fourth.itemId, 'run');
    await waitFor(renderer, `document.querySelector('[data-screen="task-overview"]') && document.querySelector('#task-drawer')?.hidden===false && Math.abs(document.querySelector('#task-drawer').getBoundingClientRect().width-500)<2`, 'overview-drawer-stays-on-page');
    // 状态卡 (Issue #1527): the Run under way in ordinary mode is one card — its bar, stage and time, 暂停 and 取消任务 — at the wide window and at the Gate's.
    at('task-status-running');
    for (const [statusWidth, statusHeight] of [[1280, 800], [1008, 681]]) {
      await renderer.send('Emulation.setDeviceMetricsOverride', { width: statusWidth, height: statusHeight, deviceScaleFactor: 1, mobile: false });
      await waitFor(renderer, statusCardExpression({ ended: false }), `task-status-running-${statusWidth}`, 30_000);
      // The card's own controls, by pointer: 查看计划 opens the plan with the Run's activity, 运行 comes back, and 暂停 and 停止任务 are there to press.
      await pointerClick(renderer, waitFor, '#task-drawer [data-task-drawer-control="full-link"]', `task-status-running-plan-${statusWidth}`);
      await waitFor(renderer, planViewExpression({ running: true }), `task-status-running-plan-view-${statusWidth}`, 30_000);
      await pointerClick(renderer, waitFor, '#task-drawer [data-task-drawer-mode="compact"]', `task-status-running-back-to-run-${statusWidth}`);
      await waitFor(renderer, statusCardExpression({ ended: false }), `task-status-running-card-again-${statusWidth}`, 30_000);
    }
    await renderer.send('Emulation.clearDeviceMetricsOverride');
    await press(renderer, 'Escape');
    await writeFile(holdPath, String(SAMPLE1_UNITS), 'utf8');
    await waitFor(renderer, `(async () => (await window.ai7.inspectTaskOverview()).groups.filter(g=>g.key==='running'||g.key==='queued').every(g=>g.items.every(i=>!${JSON.stringify(overviewBooks)}.includes(i.bookId))))()`, 'overview-released-completions', 120000);
    // 状态卡 of a task that finished (Issue #1527): its result in one sentence, its 处理用时 from the Run Report, 查看结果 — opened from the
    // overview card's 更多 menu by pointer, at the wide window and at the Gate's.
    at('task-status-finished-overview');
    // A finished task is listed under the id of its recorded outcome, not under the id it had while it ran: find it by its Book.
    const findFinished = `(async () => (await window.ai7.inspectTaskOverview()).groups.find(g=>g.key==='recent').items.find(i=>i.bookId===${JSON.stringify(overviewBooks[3])} && i.state==='completed')?.itemId ?? null)()`;
    await waitFor(renderer, findFinished, 'task-status-finished-recorded', 60000);
    const finishedItemId = await renderer.evaluate(findFinished);
    // The product opens the result of a task that just finished while its editor is on this page (a completion notice), one window for each finished
    // task and a little after each; let those arrive and close them by pointer, so the stage starts from the page and not from a window the completions chose.
    for (let quiet = 0; quiet < 6;) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 500));
      if (await renderer.evaluate(`document.querySelector('.task-result-window') !== null`)) {
        quiet = 0;
        await pointerClick(renderer, waitFor, '.task-result-window [data-task-result-action="close"]', 'task-status-finished-auto-result-close');
        await waitFor(renderer, `document.querySelector('.task-result-window') === null`, 'task-status-finished-auto-result-closed');
      } else quiet += 1;
    }
    const finishedCard = `.task-overview-card[data-task-item="${finishedItemId}"]`;
    for (const [statusWidth, statusHeight] of [[1280, 800], [1008, 681]]) {
      await renderer.send('Emulation.setDeviceMetricsOverride', { width: statusWidth, height: statusHeight, deviceScaleFactor: 1, mobile: false });
      // The 任务 page's card says when it finished, how long it worked and its model as separate pieces of one line (stage-4/5 R3).
      await waitFor(renderer, `innerWidth === ${statusWidth} && document.querySelector(${JSON.stringify(`${finishedCard} .task-overview-usage`)}) !== null`, `task-status-finished-card-facts-shown-${statusWidth}`, 30_000);
      const finishedFacts = await renderer.evaluate(taskCardFactsExpression(`document.querySelector(${JSON.stringify(finishedCard)})`));
      console.log(`TASK_CARD_FACTS/${statusWidth}/${JSON.stringify(finishedFacts)}`);
      requireJourney(finishedFacts !== null && finishedFacts.apart && finishedFacts.sentence && finishedFacts.inCard, `task-status-finished-card-facts-${statusWidth}`, finishedFacts);
      await pointerClick(renderer, waitFor, `${finishedCard} .task-overview-more > summary`, `task-status-finished-menu-${statusWidth}`);
      await pointerClick(renderer, waitFor, `${finishedCard} [data-task-action="run"]`, `task-status-finished-open-${statusWidth}`);
      await waitFor(renderer, statusCardExpression({ ended: true, processed: true }), `task-status-finished-card-${statusWidth}`, 30_000);
      await pointerClick(renderer, waitFor, '#task-drawer [data-task-drawer-control="full-link"]', `task-status-finished-plan-${statusWidth}`);
      await waitFor(renderer, planViewExpression({ running: false }), `task-status-finished-plan-view-${statusWidth}`, 30_000);
      await pointerClick(renderer, waitFor, '#task-drawer [data-task-drawer-mode="compact"]', `task-status-finished-back-to-run-${statusWidth}`);
      await waitFor(renderer, statusCardExpression({ ended: true, processed: true }), `task-status-finished-card-again-${statusWidth}`, 30_000);
      await pointerClick(renderer, waitFor, '#task-drawer [data-task-drawer-control="close"]', `task-status-finished-close-${statusWidth}`);
      await waitFor(renderer, `document.querySelector('#task-drawer')?.hidden===true`, `task-status-finished-closed-${statusWidth}`);
    }
    await renderer.send('Emulation.clearDeviceMetricsOverride');

    await sidebarNavigate(renderer, SIDEBAR.settings, 'overview-poll-developer-settings');
    await waitFor(renderer,`document.querySelector('[data-screen="model-service"] .settings-navigation')`,'overview-poll-developer-settings-ready');
    await click(renderer,'帮助','overview-poll-developer-help');
    await assertRenderer(renderer,`(() => {const input=document.querySelector('.help-developer-mode input');if(input?.checked!==false||input.disabled)return false;input.click();return true;})()`,'overview-poll-developer-mode');

    // #865 synchronized delta: the same clarification family carries one model-originated question, only its unit waits.
    at('model-question-launch');
    await closeOwnedBrowser();
    launchControls = { picker: true, adapter: true, fixture: 'sample1-model-clarification' };
    await writeFile(holdPath, String(SAMPLE1_UNITS), 'utf8');
    await launchForCleanup();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"]')`, 'model-question-ready');
    const questionBook = await importSample1(renderer, '模型提问旅程', true, 'model-question-import');
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'model-question-library');
    await openAnalysisOf(renderer, questionBook, 'model-question-analysis');
    const beforeQuestion = await readSettledAttention(renderer);
    const recentBeforeQuestion = (beforeQuestion.groups.find((group) => group.key === 'recent')?.items ?? []).map((item) => item.itemId);
    // #1528: the Run is held at its first range while the editor goes to the manuscript and puts the caret in its text; the
    // question then comes, and its notice stands at both window sizes without moving the caret or the focus.
    at('model-question-notice');
    await writeFile(holdPath, '0', 'utf8');
    await startFirstBaseline(renderer, 'ready', 'model-question-baseline');
    await renderer.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    try {
      await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), 'model-question-manuscript-entry');
      await waitFor(renderer, `document.querySelector('[data-screen="editor"] [data-testid="manuscript-editor"] [data-block-id]')`, 'model-question-manuscript');
      // At 1008 px the drawer the start left open overlays the text: closed by pointer, as an editor going on to type would.
      await closeTaskDrawer(renderer, waitFor, 'model-question');
      // The editor returned to the window: a summary of what the earlier stages left may be showing. It is closed first, so that
      // the next notice is the question's, and so that the caret below is read after everything that could move it.
      if (await renderer.evaluate(`document.querySelector('[data-attention-toast]')?.hidden === false`)) {
        await pointerClick(renderer, waitFor, '[data-attention-toast-close]', 'model-question-summary-close');
        await waitFor(renderer, `document.querySelector('[data-attention-toast]')?.hidden === true`, 'model-question-summary-closed');
      }
      await pointerClick(renderer, waitFor, '[data-screen="editor"] [data-testid="manuscript-editor"] [data-block-id]', 'model-question-caret');
      const caret = await renderer.evaluate(READ_CARET);
      requireJourney(caret.focused === true && caret.block !== null, 'model-question-caret-placed', caret);
      await writeFile(holdPath, String(SAMPLE1_UNITS), 'utf8');
      await waitFor(renderer, `window.ai7.inspectBaselineAnalysis().then((analysis)=>analysis?.run?.state==='awaiting-clarification')`, 'model-question-asked', 120_000);
      const asked = await renderer.evaluate(`window.ai7.inspectGlobalAttention().then((projection) => projection.groups.flatMap((group) => group.items).find((entry) => entry.book.bookId === ${JSON.stringify(questionBook)} && entry.state === 'analysis-clarification')?.book.title ?? null)`);
      requireJourney(typeof asked === 'string', 'model-question-asked-item');
      await attentionNoticeHolds(renderer, waitFor, requireJourney, 'model-question-notice', `《${asked}》分析在等你回答`, caret);
      // Over an open menu at 1008 px the notice covers none of its controls (it stands below menus and sheets).
      await attentionNoticeClearsMenu(renderer, waitFor, requireJourney, 'model-question-notice-menu');
      // 去处理, pressed with the pointer, opens the question where it is answered — this Book's 分析 with the drawer on the Run — and the notice goes.
      await pointerClick(renderer, waitFor, '[data-attention-toast-action]', 'model-question-notice-go');
      await waitFor(renderer, `document.querySelector('[data-attention-toast]')?.hidden === true && document.querySelector('#screen')?.dataset.screen === 'book-analysis' && document.querySelector('#task-drawer')?.dataset.taskDrawer === 'open' && document.querySelector('.task-plan-clarification-question')`, 'model-question-notice-opened', 30_000);
      const route = await renderer.evaluate('window.ai7.getBookWorkbenchRoute()');
      requireJourney((route?.bookId ?? null) === questionBook, 'model-question-notice-same-book', route);
    } finally {
      await renderer.send('Emulation.setFocusEmulationEnabled', { enabled: false });
    }
    await sidebarNavigate(renderer, SIDEBAR.section('analysis'), 'model-question-analysis-return');
    await waitFor(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.analysisState==='awaiting-clarification'`, 'model-question-waits', 120_000);
    const questionRun = await renderer.evaluate('window.ai7.inspectBaselineAnalysis()');
    const questionTask = questionRun.taskIntent.taskIntentId;
    requireJourney(questionRun.run?.state === 'awaiting-clarification' && questionRun.run?.progress === null, 'model-question-no-slot');

    at('model-question-decision-item');
    await openAttention(renderer, 'model-question-attention');
    await waitFor(renderer, `document.querySelector('[data-screen="global-attention"]')?.textContent.includes('模型有一个需要你决定的问题')`, 'model-question-own-reason', 30_000);
    await waitFor(renderer, `document.querySelector('[data-attention-item=${JSON.stringify(`analysis:${questionTask}`)}]') || document.querySelector('[data-attention-open=${JSON.stringify(`analysis:${questionTask}`)}]')`, 'model-question-item-visible', 30_000);
    const questionAttention = await readSettledAttention(renderer);
    const questionItem = questionAttention.groups.find((group) => group.key === 'decisions').items.find((item) => item.bookId === questionBook);
    const questionPage = await renderer.evaluate(READ_PAGE);
    const shownQuestion = questionPage.groups.find((group) => group.key === 'decisions').items.find((item) => item.itemId === questionItem?.itemId);
    requireJourney(questionItem?.state === 'analysis-clarification' && questionItem.nextStep === 'answer-clarification' && shownQuestion?.blocked === 'true' &&
      JSON.stringify((questionAttention.groups.find((group) => group.key === 'recent')?.items ?? []).map((item) => item.itemId)) === JSON.stringify(recentBeforeQuestion), 'model-question-decision-and-completed-counts');
    await openItem(renderer, questionItem.itemId, 'model-question-open');
    await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskDrawer==='open' && document.querySelector('.task-plan-clarification-question')?.textContent==='本范围按哪个阅读重点处理？'`, 'model-question-drawer', 30_000);
    const questionPlan = await renderer.evaluate(`window.ai7.taskOverviewCall({operation:'inspectTaskPlan',bookId:${JSON.stringify(questionBook)},input:{kind:'baseline-analysis',ref:${JSON.stringify(questionTask)}}})`);
    const questionCard = questionPlan.clarifications.find((card) => card.origin === 'model' && card.state === 'open');
    requireJourney(questionCard?.options.filter((option) => option.id.startsWith('model-option-')).length === 2 && questionCard.freeTextAllowed === true, 'model-question-options');

    at('model-question-answer-turn');
    await assertRenderer(renderer, `(() => { const input = document.querySelector(${JSON.stringify(`[data-task-drawer-control="clarification-option:${questionCard.requestId}:model-option-0"]`)}); if (!(input instanceof HTMLInputElement) || input.disabled) return false; input.click(); return input.checked; })()`, 'model-question-choose');
    await clickSelector(renderer, `[data-task-drawer-control="clarification-submit:${questionCard.requestId}"]`, 'model-question-submit');
    const questionReading = `window.ai7.taskOverviewCall({operation:'inspectBaselineAnalysis',bookId:${JSON.stringify(questionBook)},input:{revisionId:null}})`;
    await waitFor(renderer, `${questionReading}.then((p)=>p.taskIntent?.taskIntentId===${JSON.stringify(questionTask)} && ['completed','completed-with-gaps'].includes(p.run?.state))`, 'model-question-completes', 120_000);
    const questionDone = await renderer.evaluate(questionReading);
    requireJourney(questionDone.resultSetRevision?.units.filter((unit) => unit.state === 'closed').length === SAMPLE1_UNITS && questionDone.run?.attempt?.spans.length === SAMPLE1_UNITS + 1, 'model-question-one-follow-up');
    await openAttention(renderer, 'model-question-answered-attention');
    const answeredAttention = await readSettledAttention(renderer);
    requireJourney(!(answeredAttention.groups.find((group) => group.key === 'decisions')?.items ?? []).some((item) => item.itemId === questionItem.itemId), 'model-question-item-removed');

    at('model-question-second-notice');
    // #1528: a second raise — another Book's question while the editor types in its manuscript — is closed with × by the real
    // pointer: the notice goes and the caret and the focus stay in the manuscript.
    await closeOwnedBrowser();
    await writeFile(holdPath, '0', 'utf8');
    await launchForCleanup();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"]')`, 'second-question-ready');
    const secondQuestionBook = await importSample1(renderer, '模型提问旅程乙', true, 'second-question-import');
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'second-question-library');
    await openAnalysisOf(renderer, secondQuestionBook, 'second-question-analysis');
    await startFirstBaseline(renderer, 'ready', 'second-question-baseline');
    await renderer.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    try {
      await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), 'second-question-manuscript-entry');
      await waitFor(renderer, `document.querySelector('[data-screen="editor"] [data-testid="manuscript-editor"] [data-block-id]')`, 'second-question-manuscript');
      // At 1008 px the drawer the start left open overlays the text: closed by pointer, as an editor going on to type would.
      await closeTaskDrawer(renderer, waitFor, 'second-question');
      if (await renderer.evaluate(`document.querySelector('[data-attention-toast]')?.hidden === false`)) {
        await pointerClick(renderer, waitFor, '[data-attention-toast-close]', 'second-question-summary-close');
        await waitFor(renderer, `document.querySelector('[data-attention-toast]')?.hidden === true`, 'second-question-summary-closed');
      }
      await pointerClick(renderer, waitFor, '[data-screen="editor"] [data-testid="manuscript-editor"] [data-block-id]', 'second-question-caret');
      const secondCaret = await renderer.evaluate(READ_CARET);
      requireJourney(secondCaret.focused === true && secondCaret.block !== null, 'second-question-caret-placed', secondCaret);
      await writeFile(holdPath, String(SAMPLE1_UNITS), 'utf8');
      await waitFor(renderer, `window.ai7.inspectBaselineAnalysis().then((analysis)=>analysis?.run?.state==='awaiting-clarification')`, 'second-question-asked', 120_000);
      const secondAsked = await renderer.evaluate(`window.ai7.inspectGlobalAttention().then((projection) => projection.groups.flatMap((group) => group.items).find((entry) => entry.book.bookId === ${JSON.stringify(secondQuestionBook)} && entry.state === 'analysis-clarification')?.book.title ?? null)`);
      requireJourney(typeof secondAsked === 'string', 'second-question-asked-item');
      await attentionNoticeHolds(renderer, waitFor, requireJourney, 'second-question-notice', `《${secondAsked}》分析在等你回答`, secondCaret);
      await pointerClick(renderer, waitFor, '[data-attention-toast-close]', 'second-question-notice-close');
      await waitFor(renderer, `document.querySelector('[data-attention-toast]')?.hidden === true`, 'second-question-notice-closed');
      requireJourney(JSON.stringify(await renderer.evaluate(READ_CARET)) === JSON.stringify(secondCaret), 'second-question-close-keeps-caret', secondCaret);
    } finally {
      await renderer.send('Emulation.setFocusEmulationEnabled', { enabled: false });
    }

    at('zero-loopback-requests');
    requireJourney(loopback.healthy() && loopback.observedRequests() === 0, 'zero-loopback-requests');

    at('completion-browser-close');
    await closeOwnedBrowser();
    journeyCompleted = true;
  } finally {
    // Only a Journey that finished names its cleanup; one that failed keeps the stage it failed at.
    if (journeyCompleted) at('completion-cleanup');
    finalCleanupRequested = true;
    try { await cancellation.cleanup(); } finally { cancellation.dispose(); }
  }
}

main().catch((error) => {
  reportJourneyFailure('J-09', location, error);
  if (runnerLifecycleIncomplete) process.stderr.write('', () => process.exit(1));
});
