import { legacy081 } from './editorial-version.mjs';
import { IMPORT_LANDING } from './short-navigation.mjs';
import { chooseImportTarget } from './import-page.mjs';
import { withReturnArrival } from './return-arrival.mjs';
import { helpReturnsHere, readingPlaceSurvivesOverview } from './return-places.mjs';
import { rightColumnGeometry } from './comments-pane.mjs';
import { pointerClick } from './dispatch-chooser.mjs';
import { launchTaskFromBar, chooseLaunchOption, openLaunchOptions, setLaunchBudget } from './launch-task-bar.mjs';
import { assertReachable, pressReachable } from './task-card-reach.mjs';
import { spawn } from 'node:child_process';
import { setDeveloperMode } from './ordinary-pages.mjs';
import { tabTo, pressKey, pressReachable as pressWithoutFrames } from './import-entry-stages.mjs';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { arch, platform, release, tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ADMITTED_BASELINE_DOCX, composeRevisedAdmittedDocx } from './composed-docx.mjs';
import { DIRECT_EDIT, MANUSCRIPT_RAIL_POSITION, manuscriptRailJump, attachProductOutput, installJourneyCancellationCleanup, journeyCheckFailure, localDebugEnabled, recordDebugDetail, reportJourneyFailure, settleOnBrowserDisconnect, SIDEBAR, sidebarNavigate, SIDEBAR_LIBRARY_READY, runJ14DarkPass } from './controller.mjs';
import { assertSecretsAbsentFromDataRoot, recoverSyntheticCredentialCleanupState, removeSyntheticCredentialWithElectron } from './credential-cleanup.mjs';


// J-16 (Issue #423, plan slice S77a): the 任务 panel — the Book's Tasks beside the manuscript (editor-surfaces §1 任务面,
// V2-UX-TASK-001, TASK-044, TASK-045). J-16's subject is the Interactive Editorial Dialogue; its dialogue Tasks, with
// 回答 and 打开对话, come with it (S17, #52). This first slice proves the panel they will live in, and the way back a
// jump leaves. The Book is made from the one admitted input, exact `sample1`, through the product's own UI; its analyses
// run on the J-04 model adapter, and J-16's unit hold keeps a reading range in flight so a Run can be watched and steered
// from its card.
//
// The manuscript's right-edge 任务 opens the panel in the side slot, closing 导航: 发起全书任务 offers the first baseline
// — 准备任务, with why there is no 快速开始 — above 等你处理 · 进行中 · 最近完成, empty. 准备任务 opens the plan in the same
// slot, and `← 任务` comes back to it waiting in 等你处理 as 计划已准备 · 等你开始, which 待我处理 never lists. Started from
// its plan, the Run is 进行中 on its card with how far it has read; 暂停 on the card holds while the range in flight
// finishes and reads 已暂停 with 续行, and 续行 goes on in the same Run to its end: 已完成 in 最近完成, with 查看结果.
// 发起全书任务 then offers the two whole-Book updates; 重新分析全书 is prepared and started from its plan, and the card's
// 取消任务 opens that plan with its Cancellation Impact Summary focused, confirmed by keyboard: 已取消 joins 最近完成, first,
// with the partial revision it formed.
//
// 查看结果 on the completion opens its result in a floating window as wide as the text column, one row per reading range;
// 跳到 the sixth moves the manuscript there and leaves 回到<位置> in its header, which stays through 导航 and through
// leaving the manuscript and coming back, until it is used and returns to where the editor was reading. ②A's
// 回到稿件范围 leaves the same way back. For J-14, Enter on 任务 opens the panel at its title and Escape closes it back to
// 任务; Escape in the result window returns to the panel; at 200% the panel and the window reflow without sideways
// scroll; under forced colours the window keeps its edge, a card its left rule and a count its outline. A restart moves
// nothing the panel shows.
//
// Since S77b the selection menu's 就这段发起任务… opens a composer anchored to the paragraph, offering the Tasks that read a range:
// 审阅这段 in 情节逻辑与前后一致 is prepared on 当前选区, waits in 等你处理 as 审阅 · 第 1 次 · 所选段落, runs from its plan
// and marks that paragraph alone; from the lead's 批注 the same composer opens on the marked words and stays open, and
// 重新分析这段 prepares an analysis update over that one block and waits.
//
// Since Issue #90 (wave 13 slice 13a; UI ADR 0015) the Book-bound Agent 工作区: the 工作 group's own row on a Book whose
// editorial workspace profile is not enabled at Revision 2 opens the screen with the safety state and the one sentence of what
// opens it; on the Journey's Book it opens the workspace, which records nothing on entering and goes back with 返回. Words of
// one paragraph and a 修改要求 make one proposal round — one dialogue turn on the J-04 adapter — listed as proposals anchored
// inside the range, the item outside it dropped; 提交为修改建议 makes independent 修改建议, decided and applied on their
// manuscript cards. Completed rounds can be refined directly, and the drawer never displays the workspace's JSON.
// A second round, discarded, records nothing beyond its dialogue turn.
//
// The runner writes J-16's unit-hold file, and reads the service's projections through `window.ai7` only to cross-check
// what the panel shows — never as the oracle of what it says.

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SAMPLE1_PATH = resolve(ROOT, 'SampleBooks', 'sample1.docx');
const SAMPLE1_INPUT = await readFile(resolve(ROOT, 'SampleBooks', 'sample1.docx'));
const SAMPLE1_BYTES = SAMPLE1_INPUT.length;
const SAMPLE1_SHA256 = createHash('sha256').update(SAMPLE1_INPUT).digest('hex');
/**
 * The J-04 model adapter's fixture: `sample1-baseline-happy` — every unit, the reduction and the sample of exact `sample1`
 * answered — with the one dialogue question J-16 asks answered over it (Issue #52, S17a), the retrieval stimulus (#893) and
 * the Agent 工作区's two 修改要求 (Issue #90).
 */
const FIXTURE_IDENTITY = 'sample1-agent-workspace-cross-chapter';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DEBUG_SELECTORS = new Set(['DEBUG', 'DEBUG_FILE', 'PWDEBUG', 'PWDEBUGIMPL']);
const BROWSER_CLOSE_TIMEOUT_MS = 25_000;
const BROWSER_CLOSE_TIMEOUT = journeyCheckFailure('J-16', 'browser-close-timeout');

let location = 'entry';
let runnerLifecycleIncomplete = false;

function at(next) {
  location = next;
  if (localDebugEnabled()) recordDebugDetail('J-16', `at ${next}`);
}
function requireJourney(condition, name, detail) {
  if (condition) return;
  const error = journeyCheckFailure('J-16', name);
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
  requireJourney(args.length === 2 && args[0] === '--journey' && args[1] === 'J-16', 'cli');
  requireJourney(process.versions.node === '24.18.1', 'node-runtime');
  requireJourney(
    (platform() === 'win32' && arch() === 'x64' && Number(release().split('.')[2]) >= 26_100) ||
      (platform() === 'darwin' && arch() === 'arm64' && Number(release().split('.')[0]) >= 24),
    'host-runtime',
  );
  requireJourney(localDebugEnabled() || !Object.keys(process.env).some((name) => DEBUG_SELECTORS.has(name.toUpperCase())), 'debug-environment');
}

function productEnvironment(executable) {
  const selected = { AI7_E2E_JOURNEY: 'J-16' };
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

/** Runs `segment` over `texts` in the product's executable as Node (`ELECTRON_RUN_AS_NODE`), the way the service runs, and returns its answer. */
async function segmentInProductRuntime(executable, texts, segment) {
  const script = `const segment = ${segment.toString()}; let input = ''; process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; }); process.stdin.on('end', () => { process.stdout.write(JSON.stringify(segment(JSON.parse(input)))); });`;
  const child = spawn(executable, ['-e', script], { cwd: ROOT, env: { ...productEnvironment(executable), ELECTRON_RUN_AS_NODE: '1' }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  let output = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { output += chunk; });
  const exited = new Promise((resolveExit, rejectExit) => { child.once('error', rejectExit); child.once('close', (code) => resolveExit(code)); });
  child.stdin.end(JSON.stringify(texts), 'utf8');
  try {
    const code = await awaitFixedOperation(exited, 30_000, journeyCheckFailure('J-16', 'retrieval-segmenter-timeout'));
    requireJourney(code === 0, 'retrieval-segmenter-exit', code);
  } catch (error) {
    child.kill('SIGKILL');
    throw error;
  }
  return JSON.parse(output);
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
    server.once('error', () => rejectListen(journeyCheckFailure('J-16', 'loopback-listen')));
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const address = server.address();
  if (!(address !== null && typeof address === 'object' && address.address === '127.0.0.1' && Number.isSafeInteger(address.port) && address.port > 0)) {
    await new Promise((resolveClose) => server.close(() => resolveClose()));
    throw journeyCheckFailure('J-16', 'loopback-address');
  }
  server.unref();
  return {
    url: `http://127.0.0.1:${address.port}/j16-network-probe`,
    healthy: () => server.listening && !runtimeFault,
    observedRequests: () => observedRequests,
    close: async () => {
      if (closed) return;
      closed = true;
      await new Promise((resolveClose, rejectClose) => server.close((error) => error ? rejectClose(error) : resolveClose()));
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
    if (response.error) completion.reject(journeyCheckFailure('J-16', 'renderer-cdp-response'));
    else completion.resolve(response.result);
  });
  const send = async (method, params = {}) => {
    const id = nextId++;
    const response = new Promise((resolveResponse, rejectResponse) => {
      const timeout = setTimeout(() => { pending.delete(id); rejectResponse(journeyCheckFailure('J-16', 'renderer-cdp-timeout')); }, 60_000);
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
    send,
    evaluate: async (expression) => {
      const response = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      requireJourney(!response.exceptionDetails, `renderer-evaluate-${location}`);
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
  throw journeyCheckFailure('J-16', name);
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
  await assertRenderer(renderer, `(() => { const button = document.querySelector(${JSON.stringify(selector)}); if (!(button instanceof HTMLButtonElement) || button.disabled) return false; const more=button.closest('details.editorial-mark-more'); if(more&&!more.open)more.querySelector('summary').click(); button.click(); return true; })()`, name);
}
/**
 * Wait until the open manuscript's Position Rail has drawn a marker of `kind` (Issue #690). The rail reads its places from
 * the service once the editor has mounted, so a manuscript just opened shows its text before its markers: a hosted runner
 * clicked a marker of a replacement editor whose rail had not answered yet. A timeout names what was still missing — the
 * rail's track, its first drawing, any mark on it, or a marker of this kind.
 */
async function waitForRailMarker(renderer, kind, name, timeout = 60_000) {
  const marker = JSON.stringify(`.rail-marker[data-rail-kind="${kind}"]`);
  const read = `(() => { const track = document.querySelector('[data-screen="editor"] .rail-track'); if (!(track instanceof HTMLElement)) return 'track'; if (track.dataset.railJournal === undefined) return 'drawing'; if (track.querySelector(${marker}) instanceof HTMLButtonElement) return 'ready'; return Number(track.dataset.railMarks) > 0 ? 'kind' : 'marks'; })()`;
  const deadline = Date.now() + timeout;
  let missing = null;
  while (Date.now() < deadline) {
    missing = await renderer.evaluate(read).catch(() => null);
    if (missing === 'ready') return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  if (missing === 'track') requireJourney(false, `${name}-track-missing`);
  if (missing === 'drawing') requireJourney(false, `${name}-not-drawn`);
  if (missing === 'marks') requireJourney(false, `${name}-no-marks`);
  if (missing === 'kind') requireJourney(false, `${name}-kind-missing`);
  requireJourney(false, `${name}-unreadable`);
}
async function fill(renderer, selector, value, name) {
  await assertRenderer(renderer, `(() => { const input = document.querySelector(${JSON.stringify(selector)}); if (!(input instanceof HTMLInputElement)) return false; input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event('input', { bubbles: true })); return input.value === ${JSON.stringify(value)}; })()`, name);
}
const TAB = Object.freeze({ key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
async function pressTab(renderer) {
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', ...TAB });
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', ...TAB });
}
/** Space as a keyboard sends it, which chooses the focused radio. */
async function pressSpace(renderer) {
  const space = { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 };
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', ...space, text: ' ', unmodifiedText: ' ' });
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', ...space });
}
/** Enter as a keyboard sends it: only a key that carries its text activates the focused control. */
async function pressEnter(renderer) {
  const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', ...enter, text: '\r', unmodifiedText: '\r' });
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', ...enter });
}

// ---- the product's own ways to the records J-16 needs ----------------------------------------------------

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
  await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, `${name}-landing`);
  await clickSelector(renderer, `button[data-book-id=${JSON.stringify(bookId)}]`, `${name}-book`);
  await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(bookId)}]')`, `${name}-manuscript`);
  await sidebarNavigate(renderer, SIDEBAR.section('analysis'), `${name}-analysis-entry`);
  await waitFor(renderer, `document.querySelector('[data-screen="book-analysis"] .book-analysis[data-book-id=${JSON.stringify(bookId)}] .baseline-analysis-card')`, `${name}-analysis`);
}

/**
 * 开始基线稿件分析 prepares the Task and opens its plan in the drawer (the card's 查看计划并开始 opens it when it
 * does not); the bar's 开始任务 records the Run — and, with a route, hands it to the execution owner's governor.
 */
async function startFirstBaseline(renderer, readiness, name) {
  await prepareFirstBaseline(renderer, readiness, name);
  await launchTaskFromBar(renderer, waitFor, name);
}
/** Open the one-step start bar; no task exists before its start button. */
async function prepareFirstBaseline(renderer, readiness, name) {
  await waitFor(renderer, `document.querySelector('.baseline-analysis-card')?.dataset.analysisState==='available'`, `${name}-available`);
  await clickSelector(renderer, '.baseline-analysis-card [data-analysis-action="prepare"]', `${name}-open`);
  await waitFor(renderer, `document.querySelector('[data-task-launch-kind] [data-task-drawer-control="launch"]')?.disabled===false`, `${name}-bar-ready`);
}

// ---- J-16's own: the Book, the hold, and the 任务 panel as the editor reads it ------------------------------------

const BOOK = Object.freeze({ title: '任务面旅程' });

/** A Book made empty through 新建图书, as J-12 makes one: the product's own way to a Book with nothing enabled. */
async function createEmptyBook(renderer, title, name) {
  await click(renderer, '新建图书', `${name}-open`);
  await waitFor(renderer, `document.querySelector('[data-screen="book-create"]')`, `${name}-form`);
  await fill(renderer, '#empty-book-title', title, `${name}-title`);
  await click(renderer, '新建图书', `${name}-commit`);
  await waitFor(renderer, `document.querySelector('[data-screen="book-overview"] .book-overview[data-manuscript-state="empty"]')`, `${name}-created`, 120_000);
  const created = await renderer.evaluate(`document.querySelector('.book-overview')?.dataset.bookId ?? null`);
  requireJourney(UUID_PATTERN.test(created ?? ''), `${name}-book-identity`);
  return created;
}

// ---- Agent 工作区 (Issue #90, wave 13 slice 13a) ------------------------------------------------------------------------
const WORKSPACE_GATED_BOOK = Object.freeze({ title: '工作区未启用' });
/** The 工作 group's own row, which is no Book section. */
const AGENT_ROW = '#app-sidebar [data-nav-agent-workspace="row"]';

const WORKSPACE_SAFETY = '修改方式：可检索本书 · 修改由你逐条决定';
const WORKSPACE_PREREQUISITE = '在「工作概览」的编辑工作区方案中为本图书启用第 2 版后，才能打开 Agent 工作区。';
/** The 修改要求 `sample1-agent-workspace` answers, and the words of exact sample1 its first answer anchors on. */
const WORKSPACE_INSTRUCTION = '请让这段的表达更凝练，给出一组修改。';
const WORKSPACE_FIRST_ANCHOR = '其存在的意义被视为国宝中的国宝';
const WORKSPACE_FIRST_PROPOSED = '被视为国宝中的国宝';
const WORKSPACE_SECOND_ANCHOR = '用如此器物作为评价';
const WORKSPACE_SECOND_PROPOSED = '以如此重器作比';
const SAMPLE1_UNITS = 8;
/** Exact sample1's paragraphs, as `composed-docx.mjs` records them: the reimport that drops one paragraph is composed from the other 96. */
const SAMPLE1_BLOCKS = 97;
/** Two reading ranges settle; the third waits, in flight, until the Journey writes the next number. */
const FIRST_HOLD = 2;
const PANEL_NOTE = '这里只列这本书的任务；跨书的待办在「待我处理」。';
/** Authored words typed a moment before a way out of the panel's result window (Issue #423 review). */
const LEAVE_WORDS = '〔离开前刚写下的字〕';

async function pressEscape(renderer) {
  const escape = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 };
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', ...escape });
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', ...escape });
}

/**
 * The 任务 panel as the editor sees it: its title, scope and note; 发起全书任务's procedures and actions, with why one is
 * not offered; and each group's heading, count and cards — each card's state, kind, title, pill, reason and actions.
 */
const READ_PANEL = `(() => {
  const drawer = document.querySelector('#task-drawer');
  const panel = drawer?.querySelector('.task-panel');
  if (!(drawer instanceof HTMLElement) || drawer.hidden || drawer.dataset.taskDrawerView !== 'panel' || !(panel instanceof HTMLElement)) return null;
  const text = (node) => node?.textContent ?? null;
  return {
    state: panel.dataset.taskPanel ?? null,
    running: panel.dataset.taskPanelRunning ?? null,
    title: text(drawer.querySelector('#task-drawer-title')),
    scope: text(panel.querySelector('.task-panel-scope')),
    note: text(panel.querySelector('.task-panel-note')),
    compose: {
      heading: text(panel.querySelector('.task-panel-launch > summary')),
      entries: Array.from(panel.querySelectorAll('[data-task-compose-action]')).map((button) => [button.dataset.taskComposeAction, button.disabled]),
    },
    groups: Object.fromEntries(Array.from(panel.querySelectorAll('.task-overview-group')).map((group) => [group.dataset.taskGroup, {
      heading: group.querySelector('h3')?.firstChild?.textContent ?? null,
      count: text(group.querySelector('.task-overview-count')),
      empty: text(group.querySelector('.task-overview-empty')),
      cards: Array.from(group.querySelectorAll('.task-overview-card')).map((card) => ({
        state: card.dataset.taskState ?? null,
        blocked: card.dataset.taskBlocked ?? null,
        kind: card.dataset.taskKind ?? null,
        kindLabel: text(card.querySelector('.task-overview-card-kind')),
        time: text(card.querySelector('.task-overview-card-time')),
        title: text(card.querySelector('.task-overview-card-title strong')),
        pill: text(card.querySelector('.task-overview-state')),
        reason: text(card.querySelector('.task-overview-card-line')),
        itemId: card.dataset.taskItem,
        progress: card.querySelector('.task-overview-progress')?.value,
        maximum: card.querySelector('.task-overview-progress')?.max,
        usage: text(card.querySelector('.task-overview-usage')),
        actions: Array.from(card.querySelectorAll('[data-task-action]')).filter(button => !button.closest('details')).map((button) => [button.dataset.taskAction, button.textContent, button.disabled ? 'disabled' : 'enabled']),
      })),
    }])),
  };
})()`;

const cardsOf = (panel, group) => panel.groups[group]?.cards ?? [];
const statesOf = (panel, group) => cardsOf(panel, group).map((card) => card.state);

/** Wait until the panel's reading passes `check`, and fail with the last reading: a panel a read behind settles on its next. */
async function waitForPanel(renderer, check, name, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    last = await renderer.evaluate(READ_PANEL).catch(() => null);
    if (last !== null && check(last)) return last;
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  requireJourney(false, name, last);
}

/** The Book's manuscript, opened from the library. */
async function openManuscriptOf(renderer, bookId, name) {
  await sidebarNavigate(renderer, SIDEBAR.destination('library'), `${name}-library`);
  await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, `${name}-landing`);
  await clickSelector(renderer, `button[data-book-id=${JSON.stringify(bookId)}]`, `${name}-book`);
  await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(bookId)}] .ProseMirror [data-block-id]')`, `${name}-manuscript`, 120_000);
}

/** 任务 on the manuscript's right edge: the Book's panel in the side slot, read once it is ready. */
async function openPanel(renderer, name, { heldFrames = false } = {}) {
  if (heldFrames) await assertRenderer(renderer, `Array.isArray(globalThis.__ai7HeldCompletionFrames)`, `${name}-held-frame-contract`);
  const press = (selector, label) => heldFrames
    ? pressWithoutFrames({ renderer, waitFor, assertRenderer }, selector, label)
    : pressReachable(renderer, waitFor, requireJourney, selector, label);
  const view = await renderer.evaluate(`(() => { const drawer=document.querySelector('#task-drawer'); return drawer && !drawer.hidden ? drawer.dataset.taskDrawerView : null; })()`);
  if (view !== null && view !== 'panel') {
    await press('#task-drawer [data-task-drawer-control="close"]', `${name}-close-covering-drawer`);
    await waitFor(renderer, `document.querySelector('#task-drawer')?.hidden===true && document.getAnimations().every(a=>a.playState!=='running')`, `${name}-drawer-closed`);
  }
  if (view !== 'panel') await press('[data-edge-entry="tasks"]', `${name}-entry`);
  const panel = await waitForPanel(renderer, (panel) => panel.state === 'ready', `${name}-panel`);
  await waitFor(renderer, `document.getAnimations().every(a=>a.playState!=='running')`, `${name}-panel-settled`);
  await assertRenderer(renderer, `document.querySelectorAll('#task-drawer .task-panel-launch > summary').length===1 && !document.querySelector('#task-drawer [data-task-overview-start]')`, `${name}-one-launcher`);
  return panel;
}

/** Empty and populated Book panels have one launch entry in each mode, reachable by the keyboard too. */
async function panelLauncherModes(renderer, name) {
  const original = await renderer.evaluate(`document.documentElement.dataset.technicalLayerVisible==='true'`);
  for (const developer of [!original, original]) {
    const label = `${name}-${developer ? 'developer' : 'ordinary'}`;
    await setDeveloperMode(renderer, waitFor, developer, label, (page, selector, check) => pressReachable(page, waitFor, requireJourney, selector, check));
    await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), `${label}-manuscript`);
    await waitFor(renderer, `document.querySelector('.editor-shell .ProseMirror')`, `${name}-${developer ? 'developer' : 'ordinary'}-editor`);
    await openPanel(renderer, label);
    await waitFor(renderer, `document.getAnimations().every(a=>a.playState!=='running')`, `${label}-settled`);
    const summary = '#task-drawer .task-panel-launch > summary';
    await tabTo({renderer, waitFor, assertRenderer}, summary, label);
    await pressKey(renderer, 'Enter');
    await waitFor(renderer, `document.querySelector('#task-drawer .task-panel-launch')?.open===true`, `${label}-keyboard-open`);
    await pressReachable(renderer, waitFor, requireJourney, summary, `${label}-close-menu`);
  }
}

/** One card's action, named by the Task's state and the action's key. */
async function cardAction(renderer, state, action, name) {
  if (action === 'next') { await assertRenderer(renderer, `(() => { const card=document.querySelector('#task-drawer .task-overview-card[data-task-state='+${JSON.stringify(JSON.stringify(state))}+']'); if (!(card instanceof HTMLElement)) return false; card.click(); return true; })()`, name); return; }
  if (action === 'answer' && state === 'dialogue-answered') action = 'result';
  await clickSelector(renderer, `#task-drawer .task-panel .task-overview-card[data-task-state=${JSON.stringify(state)}] [data-task-action=${JSON.stringify(action)}]`, name);
}

const blockInView = (blockId) => `document.querySelector('[data-screen="editor"] .ProseMirror [data-block-id=${JSON.stringify(blockId)}]') !== null`;
const CHIP = `document.querySelector('#context-header .return-chip-host [data-return-chip]')`;
/**
 * A window that presents no frames, as J-01 holds them: every animation frame asked for is kept, unrun, until RELEASE_FRAMES
 * restores the page's own and asks each kept one of it, in order; a kept frame cancelled meanwhile is dropped.
 */
const HOLD_FRAMES = `(() => {
  if (globalThis.__ai7HeldCompletionFrames !== undefined) return false;
  globalThis.__ai7HeldCompletionFrames = [];
  globalThis.__ai7HeldCompletionOriginalAnimationFrame = globalThis.requestAnimationFrame.bind(globalThis);
  globalThis.__ai7HeldCompletionOriginalCancelAnimationFrame = globalThis.cancelAnimationFrame.bind(globalThis);
  let id = 0;
  globalThis.requestAnimationFrame = (callback) => { id -= 1; globalThis.__ai7HeldCompletionFrames.push({ id, callback }); return id; };
  globalThis.cancelAnimationFrame = (handle) => {
    const index = globalThis.__ai7HeldCompletionFrames.findIndex((frame) => frame.id === handle);
    if (index >= 0) globalThis.__ai7HeldCompletionFrames.splice(index, 1);
    else globalThis.__ai7HeldCompletionOriginalCancelAnimationFrame(handle);
  };
  return true;
})()`;
const RELEASE_FRAMES = `(() => {
  const held = globalThis.__ai7HeldCompletionFrames;
  if (!Array.isArray(held)) return false;
  globalThis.requestAnimationFrame = globalThis.__ai7HeldCompletionOriginalAnimationFrame;
  globalThis.cancelAnimationFrame = globalThis.__ai7HeldCompletionOriginalCancelAnimationFrame;
  delete globalThis.__ai7HeldCompletionFrames;
  delete globalThis.__ai7HeldCompletionOriginalAnimationFrame;
  delete globalThis.__ai7HeldCompletionOriginalCancelAnimationFrame;
  for (const frame of held) requestAnimationFrame(frame.callback);
  return true;
})()`;

// ---- 就这段提问… (Issue #52, plan slice S17a): a selection, its question, and the dialogue as the editor reads it ---------

/** The one question J-16 asks; `sample1-dialogue` answers it, and only it. */
const DIALOGUE_QUESTION = '这段的叙述视角是否一致？';
/** The fixture's three sentences, the second cut in two between its first two deltas, the third with no end mark. */
const ANSWER_FIRST = '这段一直用第三人称限知视角叙述。';
const ANSWER_SECOND = '人物的心理只写到主人公为止，没有越界。';
const ANSWER_TAIL = '唯一可以斟酌的是末句的语气，略显突兀，可以改得更平缓些';
const ANSWER_BROKEN = '人物的心理只写到';
/** What the selected words become in the 修改建议 made of the answer: the Journey's own words. */
const DIALOGUE_PROPOSAL = '〔依据回答改得更平缓的一句〕';

/**
 * A hand on the manuscript, as J-11 has one: put a selection into a block by offset, right-click the way a pointer does,
 * and act on the floating Mark surface by its data attributes.
 */
const MARK_HELPERS = `(() => {
  if (window.__j16) return true;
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
  window.__j16 = {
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
    menu: () => document.querySelector('.editorial-mark-menu-layer [data-mark-menu]'),
    item: (action) => document.querySelector('.editorial-mark-menu-layer [data-mark-menu] [data-mark-action="' + action + '"]'),
    card: () => layer()?.querySelector('[data-mark-card]') ?? null,
    composer: () => layer()?.querySelector('[data-mark-composer]') ?? null,
    act: (action) => {
      const control = layer()?.querySelector('[data-mark-composer] [data-mark-action="' + action + '"]');
      if (!(control instanceof HTMLButtonElement) || control.disabled) return false;
      control.click();
      return true;
    },
  };
  return true;
})()`;

/** A menu opened with the pointer: the editor reads a selection a tick after the page sets it, so it is asked again until it shows. */
async function openSelectionMenu(renderer, blockId, from, to, name) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    await assertRenderer(renderer, `window.__j16.place(${JSON.stringify(blockId)}, ${from}, ${to})`, `${name}-place`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 80));
    await assertRenderer(renderer, `window.__j16.rightClick(window.__j16.block(${JSON.stringify(blockId)}))`, `${name}-right-click`);
    if (await renderer.evaluate(`window.__j16.menu()?.dataset.markMenu === 'selection' && window.__j16.menu().textContent.includes('已选 ${to - from} 字')`)) return;
    await pressEscape(renderer);
    await new Promise((resolveWait) => setTimeout(resolveWait, 120));
  }
  throw journeyCheckFailure('J-16', name);
}

/**
 * The dialogue in the side slot as the editor reads it: the slot's view and title, the selected words and the question, each
 * attempt's heading, state, fragments and incomplete line, and the actions with whether each can be pressed.
 */
const READ_DIALOGUE = `(() => {
  const drawer = document.querySelector('#task-drawer');
  const dialogue = drawer?.querySelector('.dialogue');
  if (!(drawer instanceof HTMLElement) || drawer.hidden || drawer.dataset.taskDrawerView !== 'dialogue' || !(dialogue instanceof HTMLElement)) return null;
  const text = (node) => node?.textContent ?? null;
  return {
    state: dialogue.dataset.dialogue ?? null,
    dialogueId: dialogue.dataset.dialogueId ?? null,
    title: text(drawer.querySelector('#task-drawer-title')),
    selection: text(dialogue.querySelector('.dialogue-selection')),
    question: text(dialogue.querySelector('.dialogue-question')),
    attempts: Array.from(dialogue.querySelectorAll('.dialogue-attempt')).map((attempt) => ({
      kind: attempt.dataset.dialogueKind ?? null,
      state: attempt.dataset.dialogueState ?? null,
      heading: text(attempt.querySelector('.dialogue-attempt-heading')),
      label: text(attempt.querySelector('[data-dialogue-state-label]')),
      fragments: Array.from(attempt.querySelectorAll('[data-dialogue-fragment]')).map((fragment) => fragment.textContent),
      answer: text(attempt.querySelector('.dialogue-answer')),
      incomplete: text(attempt.querySelector('.dialogue-incomplete')),
      converted: text(attempt.querySelector('.dialogue-converted')),
    })),
    actions: Array.from(dialogue.querySelectorAll('.dialogue-actions [data-dialogue-action]')).filter(button => !button.hidden).map((button) => [button.dataset.dialogueAction, button.textContent, button.disabled ? 'disabled' : 'enabled']),
    note: text(dialogue.querySelector('.dialogue-authority')),
  };
})()`;

async function waitForDialogue(renderer, check, name, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    last = await renderer.evaluate(READ_DIALOGUE).catch(() => null);
    if (last !== null && check(last)) return last;
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  requireJourney(false, name, last);
}

// ---- The Context-bound Task Composer (Issue #423, wave 10 slice 7a; TASK-001 to 009, 046; #52 S17b) --------------------------

/** The composer in the side slot, offering 按现成工序准备… for the one paragraph it holds. */
const PROCEDURES_ROUTE = `document.querySelector('#task-drawer')?.dataset.taskDrawerView === 'composer' && document.querySelector('#task-drawer .task-composer [data-task-composer-action="procedures"]') instanceof HTMLButtonElement`;

/** The composer as the editor reads it: its state, title, what it carries, whether 准备任务 can be pressed, and 7c's slot. */
const READ_COMPOSER = `(() => {
  const drawer = document.querySelector('#task-drawer');
  const composer = drawer?.querySelector('.task-composer');
  if (!(drawer instanceof HTMLElement) || drawer.hidden || drawer.dataset.taskDrawerView !== 'composer' || !(composer instanceof HTMLElement)) return null;
  const text = (node) => node?.textContent ?? null;
  const disabled = (action) => { const button = composer.querySelector('[data-task-composer-action="' + action + '"]'); return button === null ? null : button.disabled; };
  return {
    state: composer.dataset.taskComposer ?? null,
    draftId: composer.dataset.taskComposerDraft ?? null,
    title: text(composer.querySelector('h3')),
    book: text(composer.querySelector('.task-composer-book')),
    revision: text(composer.querySelector('.task-composer-revision')),
    ranges: Array.from(composer.querySelectorAll('li.task-composer-range'), (item) => [text(item.querySelector('.task-composer-range-quote')), item.dataset.rangeState ?? null]),
    target: Array.from(composer.querySelectorAll('[data-task-composer-field^="target-"]')).find((input) => input.checked)?.value ?? null,
    goalLabel: text(composer.querySelector('.task-composer-goal span')),
    prepare: disabled('prepare'),
    promote: disabled('promote'),
    slot: composer.querySelector('[data-procedure-recommendation]') !== null,
    resolution: composer.querySelector('[data-task-composer-resolution]')?.dataset.taskComposerResolution ?? null,
    unsupported: text(composer.querySelector('.task-composer-unsupported')),
    answer: composer.querySelector('[data-task-composer-answer]')?.dataset.taskComposerAnswer ?? null,
    problem: (() => { const node = composer.querySelector('.task-composer-problem'); return node === null || node.hidden ? null : node.textContent; })(),
  };
})()`;

async function waitForComposer(renderer, check, name, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    last = await renderer.evaluate(READ_COMPOSER).catch(() => null);
    if (last !== null && check(last)) return last;
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  requireJourney(false, name, last);
}

/** Write the composer's goal as typing does: the value, then its input event. */
const writeGoal = (words) => `(() => { const goal = document.querySelector('#task-drawer .task-composer [data-task-composer-field="goal"]'); if (!(goal instanceof HTMLTextAreaElement)) return false; goal.focus(); goal.value = ${JSON.stringify(words)}; goal.dispatchEvent(new Event('input', { bubbles: true })); return goal.value === ${JSON.stringify(words)}; })()`;

async function composerAction(renderer, action, name) {
  await clickSelector(renderer, `#task-drawer .task-composer [data-task-composer-action=${JSON.stringify(action)}]`, name);
}

async function dialogueAction(renderer, action, name) {
  const menu = action === 'continue' ? '.dialogue-more' : action === 'convert' || action === 'convert-edit' ? '.dialogue-convert-menu' : null;
  if (menu && !await renderer.evaluate(`document.querySelector('#task-drawer ${menu}')?.open === true`)) await pointerClick(renderer, waitFor, `#task-drawer ${menu} > summary`, name);

  await pointerClick(renderer, waitFor, `#task-drawer .dialogue [data-dialogue-action=${JSON.stringify(action)}]`, name);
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
      throw journeyCheckFailure('J-16', 'browser-close-unconfirmed');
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
    if (browserCloseRejected) throw cleanupFailure ?? journeyCheckFailure('J-16', 'browser-cleanup-failed');
    if (credentialMutationReached && !credentialRemoved) {
      try {
        await removeCredentialThroughProduct();
      } catch (error) {
        credentialCleanupFailure ??= error;
      }
      if (!credentialRemoved && launchForCleanup !== undefined) {
        const closedForRetry = await closeOwnedBrowserForCleanup();
        if (browserCloseRejected) throw cleanupFailure ?? journeyCheckFailure('J-16', 'browser-cleanup-failed');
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
        if (browserCloseRejected) throw cleanupFailure ?? journeyCheckFailure('J-16', 'browser-cleanup-failed');
        const closedForFallback = await closeOwnedBrowserForCleanup();
        if (browserCloseRejected) throw cleanupFailure ?? journeyCheckFailure('J-16', 'browser-cleanup-failed');
        if (closedForFallback && credentialReferenceForCleanup === undefined && dataRoot !== undefined && runRoot !== undefined) {
          try {
            const recovered = await recoverSyntheticCredentialCleanupState('J-16', dataRoot, runRoot);
            if (recovered.kind === 'not-started' || recovered.kind === 'removed') credentialRemoved = true;
            else credentialReferenceForCleanup = recovered.credentialReference;
          } catch (error) {
            credentialCleanupFailure ??= error;
          }
        }
        if (closedForFallback && !credentialRemoved && credentialReferenceForCleanup !== undefined) {
          try {
            requireJourney(electronExecutableForCleanup !== undefined, 'credential-direct-cleanup-executable');
            await removeSyntheticCredentialWithElectron('J-16', electronExecutableForCleanup, productEnvironment(electronExecutableForCleanup), credentialReferenceForCleanup);
            credentialRemoved = true;
          } catch (error) {
            credentialCleanupFailure ??= error;
          }
        }
      }
    }
    if (browserCloseRejected) throw cleanupFailure ?? journeyCheckFailure('J-16', 'browser-cleanup-failed');
    const browserClosed = await closeOwnedBrowserForCleanup();
    if (!browserClosed) throw cleanupFailure ?? journeyCheckFailure('J-16', 'browser-cleanup-failed');
    const ownedLoopback = loopback ?? (loopbackAcquisition === undefined ? undefined : await loopbackAcquisition.catch(() => undefined));
    try { await ownedLoopback?.close(); } catch (error) { cleanupFailure ??= error; }
    loopback = undefined;
    if (credentialMutationReached && !credentialRemoved) {
      throw credentialCleanupFailure ?? journeyCheckFailure('J-16', 'credential-cleanup-failed');
    }
    const ownedRoot = runRoot ?? (runRootAcquisition === undefined ? undefined : await runRootAcquisition.catch(() => undefined));
    if (ownedRoot !== undefined) {
      if (syntheticSecret !== undefined && dataRoot !== undefined) {
        try { await assertSecretsAbsentFromDataRoot('J-16', dataRoot, [syntheticSecret]); } catch (error) { cleanupFailure ??= error; }
      }
      try {
        requireJourney(tempParent !== undefined && dirname(ownedRoot) === tempParent && basename(ownedRoot).startsWith('ai7-j16-e2e-') && (await realpath(ownedRoot)) === ownedRoot, 'cleanup-target');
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
    runRootAcquisition = mkdtemp(join(tempParent, 'ai7-j16-e2e-'));
    runRoot = await runRootAcquisition;
    cancellation.throwIfRequested();
    requireJourney(dirname(runRoot) === tempParent && basename(runRoot).startsWith('ai7-j16-e2e-'), 'temp-root');
    dataRoot = await createCanonicalExternalDataRoot(resolve(runRoot, 'data'), checkout);
    const shellRoot = await ensureCanonicalDataDirectory(dataRoot, 'shell');
    const executable = electronExecutable();
    electronExecutableForCleanup = executable;
    // Every Journey launch names the picker's file, the J-04 model adapter and J-16's unit hold; a cleanup launch none.
    const holdPath = resolve(runRoot, 'j16-unit-hold.txt');
    // J-16's answer hold (Issue #52, S17a): how many text deltas a dialogue answer may stream before it waits.
    const answerHoldPath = resolve(runRoot, 'j16-answer-hold.txt');
    const writeAnswerHold = (count) => writeFile(answerHoldPath, String(count), 'utf8');
    // The J-04 adapter's fixture: the happy one until the fourth Book's launch (Issue #422, S76d).
    let adapterFixture = FIXTURE_IDENTITY;
    // The picker's file: exact sample1, until the last launch reimports the Book from a composed DOCX without one paragraph.
    let pickerPath = SAMPLE1_PATH;
    const launchArgs = ({ forCleanup }) => {
      const args = [
        '--disable-background-networking', '--disable-component-update', '--disable-default-apps', '--disable-domain-reliability',
        '--disable-sync', '--metrics-recording-only', '--no-first-run', '--remote-debugging-pipe', `--user-data-dir=${shellRoot}`,
        resolve(ROOT, 'dist', 'main', 'index.cjs'), '--data-root', dataRoot, '--launcher-pid', String(process.pid),
      ];
      if (!forCleanup) args.push('--j16-picker-path', pickerPath, '--j04-model-adapter', adapterFixture, '--j10-unit-hold-path', holdPath, '--j16-answer-hold-path', answerHoldPath);
      requireJourney(!args.some((argument) => /--inspect|--remote-debugging-port|^https?:|^wss?:/i.test(argument)), 'pipe-only-product-transport');
      return args;
    };
    launchForCleanup = async ({ forCleanup = false } = {}) => {
      if (!forCleanup) cancellation.throwIfRequested();
      const acquisition = chromium.launch({ executablePath: executable, headless: false, ignoreDefaultArgs: true, args: launchArgs({ forCleanup }), env: productEnvironment(executable), timeout: 60_000 });
      browserAcquisition = acquisition;
      const acquiredBrowser = await acquisition;
      attachProductOutput('J-16', acquiredBrowser, forCleanup ? 'cleanup' : 'launch');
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

    // #1623: local retrieval's Han word boundaries, in the product's executable run as the service runs (ADR 0107 §4 point 1).
    at('retrieval-segmenter-packaged-runtime');
    {
      const { CORPUS_BOUNDARY_SHA256, PACKAGED_RUNTIME_BOUNDARIES, boundaryDigest, hanWordBoundaries, segmenterCorpusTexts, segmenterPinTexts } = await import('./segmenter-pin.mjs');
      const packaged = await segmentInProductRuntime(executable, segmenterPinTexts(ROOT), hanWordBoundaries);
      requireJourney(JSON.stringify(packaged) === JSON.stringify(PACKAGED_RUNTIME_BOUNDARIES), 'retrieval-segmenter-packaged-runtime', packaged);
      // Every paragraph of every admitted SampleBook: the packaged runtime must give the test runtime's digest.
      const corpus = boundaryDigest(await segmentInProductRuntime(executable, segmenterCorpusTexts(ROOT), hanWordBoundaries));
      requireJourney(corpus === CORPUS_BOUNDARY_SHA256, 'retrieval-segmenter-packaged-corpus', corpus);
    }

    // ---- the first launch, bound to the J-04 model adapter and J-16's unit hold -----------------------------
    at('renderer-api-boundary');
    // Two reading ranges may settle; the third waits, in flight, until the Journey writes the next number.
    await writeFile(holdPath, String(FIRST_HOLD), 'utf8');
    await launchForCleanup();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"]')`, 'product-ready');
    // Restacked wave 13: onboarding owns the empty library, while Agent 工作区 remains gated on an exact current Book.
    await waitFor(renderer, `document.querySelector('[data-screen="landing"] [data-onboarding-card="first-run"]') !== null`, 'workspace-onboarding-coexists');
    await assertRenderer(renderer, `(() => { const row = document.querySelector(${JSON.stringify(AGENT_ROW)}); return (!row || row.closest('[hidden]')) && document.querySelector('[data-screen="agent-workspace"]') === null; })()`, 'workspace-empty-library-gated');
    // The 任务 panel is one read; a dialogue (Issue #52, S17a) is asked about a selection and read, stopped, answered again or
    // converted by its own operations — no chat, conversation or stream is exposed to the renderer.
    await assertRenderer(renderer, `typeof globalThis.process === 'undefined' && typeof globalThis.require === 'undefined' && typeof window.ai7.inspectBookTasks === 'function' && typeof window.ai7.askAboutSelection === 'function' && Object.keys(window.ai7).filter((key)=>/dialog/i.test(key)).sort().join(',') === 'continueDialogueAnswer,convertDialogueToChangeSuggestion,inspectDialogue,inspectGlobalAgentDialogue,inspectReviewFindingDialogue,regenerateDialogueAnswer,stopDialogueAnswer' && !Object.keys(window.ai7).some((key)=>/chat|conversation|stream/i.test(key))`, 'renderer-api-boundary');
    // The v29 legacy workspace profile has no Book-less allow rule: this Journey proves the disclosed refusal and explicit local governance.
    await sidebarNavigate(renderer, SIDEBAR.destination('global-agent'), 'global-agent-entry');
    await waitFor(renderer, `document.querySelector('[data-global-agent-policy]')?.textContent.includes('暂时无法提问')`, 'global-agent-policy-disclosed');
    await assertRenderer(renderer, `(async () => { const before = await window.ai7.inspectGlobalAgent(); try { await window.ai7.askGlobalAgent({ question: '合成学习方向问题', sources: [] }); return false; } catch (error) { const after = await window.ai7.inspectGlobalAgent(); return error.code === 'GLOBAL_AGENT_POLICY_BLOCKED' && before.history.length === 0 && after.history.length === 0 && after.directives.length === 0; } })()`, 'global-agent-denied-no-attempt');
    await assertRenderer(renderer, `(() => { const text = document.querySelector('[data-global-agent-text]'); if (!(text instanceof HTMLTextAreaElement)) return false; text.value = '保留作者有意使用的短句。'; text.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`, 'global-agent-memory-written');
    await clickSelector(renderer, '[data-global-agent-save]', 'global-agent-memory-create');
    await waitFor(renderer, `document.querySelector('[data-global-agent-governance]') && [...document.querySelectorAll('[data-global-agent-item]')].length === 1`, 'global-agent-memory-listed');
    await assertRenderer(renderer, `(() => {
      const root=document.querySelector('[data-global-agent="destination"]');
      const checkbox=root?.querySelector('[data-global-agent-item]');
      const card=checkbox?.closest('.global-agent-source-card');
      const details=document.querySelector('details.global-agent-technical');
      const visible=Array.from(card?.children??[]).filter(node=>node!==details).map(node=>node.textContent).join('');
      return root instanceof HTMLElement && getComputedStyle(root).display==='grid' &&
        root.querySelectorAll('input[data-global-agent-item]').length===1 &&
        root.querySelectorAll('input[data-source-item]').length===1 &&
        checkbox?.parentElement?.firstElementChild===checkbox &&
        details instanceof HTMLDetailsElement && (!details.open || details.hidden) && ['查看技术详情','记录信息'].includes(details.querySelector('summary')?.textContent) &&
        !visible.includes('@base') && !/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{64}/i.test(visible);
    })()`, 'global-agent-unified-readable-memory');

    // #1377 / J-16: an existing preference stays reachable in ordinary quality without its engineering forms; #1408 adds only the
    // ordinary rule editor (one to add a rule, 编辑偏好 on an active one).
    for (const developer of ['false', 'true']) {
      await sidebarNavigate(renderer, SIDEBAR.settings, `quality-mode-${developer}-settings`);
      await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')`, `quality-mode-${developer}-settings-ready`);
      await click(renderer, '帮助', `quality-mode-${developer}-help`);
      await waitFor(renderer, `document.querySelector('.help-developer-mode input')?.disabled===false`, `quality-mode-${developer}-switch-ready`);
      await assertRenderer(renderer, `(() => { const input=document.querySelector('.help-developer-mode input'); if(!input||input.disabled)return false; if(input.checked!==${developer})input.click(); return true; })()`, `quality-mode-${developer}-switch`);
      await waitFor(renderer, `document.documentElement.dataset.technicalLayerVisible==='${developer}'`, `quality-mode-${developer}-applied`);
      if (developer === 'true') continue;
      await sidebarNavigate(renderer, SIDEBAR.destination('quality'), 'ordinary-existing-preference-quality');
      await waitFor(renderer, `document.querySelector('[data-review-preference]')?.textContent.includes('保留作者有意使用的短句。')`, 'ordinary-existing-preference-visible');
      await assertRenderer(renderer, `(() => { const root=document.querySelector('[data-editorial-memory]'); const row=root.querySelector('[data-review-preference]'); const buttons=Array.from(row.querySelectorAll('button'), button=>button.textContent); return row.textContent.includes('已启用') && buttons.includes('停用') && buttons.includes('编辑偏好') && Array.from(root.querySelectorAll('form')).every(form=>form.matches('form.preference-editor[data-preference-editor]')) && root.querySelectorAll('form[data-preference-editor="new"]').length===1 && !/tokens|日志|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{64}/iu.test(root.textContent); })()`, 'ordinary-existing-preference-actions');
      // #1553: the fold lists a real choice — the preference/memory accepted above — counts it on the closed summary and
      // ticks it; ordinary mode no longer offers the stopped or proposed items as dead checkboxes.
      await sidebarNavigate(renderer, SIDEBAR.destination('global-agent'), 'ordinary-agent-memory-entry');
      await waitFor(renderer, `document.querySelector('[data-global-agent-fold="references"] input[data-source-item]')`, 'ordinary-agent-memory-listed');
      const foldSummary = `[data-global-agent-fold="references"] > summary`;
      const foldRow = `[data-global-agent-fold="references"] .global-agent-source-card label.global-agent-choice`;
      const summaryText = (preferences) => `参考哪些书和偏好 · 已选 0 本书、${preferences} 条偏好`;
      await assertRenderer(renderer, `(() => {
        const fold=document.querySelector('[data-global-agent-fold="references"]');
        const row=fold?.querySelector('input[data-source-item]')?.closest('.global-agent-source-card');
        return fold instanceof HTMLDetailsElement && !fold.open && row instanceof HTMLElement && row.textContent.includes('已启用') && !/监督|治理/u.test(row.textContent) &&
          fold.querySelector(':scope > summary')?.textContent===${JSON.stringify(summaryText(0))};
      })()`, 'ordinary-agent-memory-choice-listed');
      // A real pointer opens the fold, ticks the row's label (so the count follows a real choice), unticks it and closes the
      // fold, at both window forms; the row's whole rectangle lies inside the viewport the page reports.
      for (const [width, height] of [[1280, 800], [1008, 681]]) {
        await renderer.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await waitFor(renderer, `innerWidth===${width} && innerHeight===${height}`, `ordinary-agent-memory-viewport-${width}`);
        await pointerClick(renderer, waitFor, foldSummary, `ordinary-agent-memory-open-${width}`);
        await waitFor(renderer, `document.querySelector('[data-global-agent-fold="references"]')?.open===true`, `ordinary-agent-memory-opened-${width}`);
        // #1616 (stage-4/5 rework R6): the procedures the open fold shows are named in the editor's words — 评估报告, 重新生成 — with no
        // version number, and none of them carries its stage chain in ordinary mode.
        await assertRenderer(renderer, `(() => {
          const rows=Array.from(document.querySelectorAll('[data-global-agent-fold="references"] .global-agent-procedure'));
          const names=rows.map(row=>row.querySelector(':scope > summary')).filter(node=>node instanceof HTMLElement && node.getClientRects().length>0).map(node=>node.innerText.trim());
          return names.includes('工序 · 评估报告') && names.includes('工序 · 按我的评分重新生成评语') && !names.some(name=>/AI7 初评|重写评语|第 \\d+ 版/u.test(name)) &&
            !rows.some(row=>row.textContent.includes('阶段：'));
        })()`, `ordinary-agent-procedure-words-${width}`);
        await pointerClick(renderer, waitFor, foldRow, `ordinary-agent-memory-tick-${width}`);
        await waitFor(renderer, `(() => {
          const fold=document.querySelector('[data-global-agent-fold="references"]');
          const input=fold?.querySelector('input[data-source-item]');
          const box=input?.closest('label')?.getBoundingClientRect();
          return input instanceof HTMLInputElement && input.checked && box.width>0 && box.height>0 && box.left>=0 && box.top>=0 && box.right<=innerWidth && box.bottom<=innerHeight &&
            fold.querySelector(':scope > summary').textContent===${JSON.stringify(summaryText(1))};
        })()`, `ordinary-agent-memory-choice-counts-${width}`);
        await pointerClick(renderer, waitFor, foldRow, `ordinary-agent-memory-untick-${width}`);
        await waitFor(renderer, `document.querySelector('[data-global-agent-fold="references"] input[data-source-item]')?.checked===false && document.querySelector('[data-global-agent-fold="references"] > summary').textContent===${JSON.stringify(summaryText(0))}`, `ordinary-agent-memory-choice-uncounts-${width}`);
        await pointerClick(renderer, waitFor, foldSummary, `ordinary-agent-memory-close-${width}`);
        await waitFor(renderer, `document.querySelector('[data-global-agent-fold="references"]')?.open===false`, `ordinary-agent-memory-fold-closed-${width}`);
      }
      await renderer.send('Emulation.clearDeviceMetricsOverride');
    }
    await sidebarNavigate(renderer, SIDEBAR.destination('global-agent'), 'ordinary-preference-return-global');
    await waitFor(renderer, `document.querySelector('[data-global-agent-item]') && document.querySelector('[data-global-agent-save]')`, 'ordinary-preference-developer-preserved');

    await assertRenderer(renderer, `(() => { const item = document.querySelector('[data-global-agent-item]'); const operation = document.querySelector('[data-global-agent-operation]'); const effect = document.querySelector('[data-global-agent-effect]'); const text = document.querySelector('[data-global-agent-text]'); if (!(item instanceof HTMLInputElement) || !(operation instanceof HTMLSelectElement) || !(effect instanceof HTMLSelectElement) || !(text instanceof HTMLTextAreaElement)) return false; item.click(); operation.value = 'supervise'; operation.dispatchEvent(new Event('change', { bubbles: true })); effect.value = 'freeze'; text.value = '先冻结这条概括，等更多判断后再归纳。'; return true; })()`, 'global-agent-supervision-written');
    await clickSelector(renderer, '[data-global-agent-save]', 'global-agent-supervision-record');
    await waitFor(renderer, `(async () => { const state = await window.ai7.inspectGlobalAgent(); return state.directives.length === 2 && state.items.length === 1 && state.items[0].state === 'frozen' && state.history.length === 0; })()`, 'global-agent-governance-local');
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'global-agent-return-library');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'global-agent-returned');
    await renderer.send('Page.setBypassCSP', { enabled: true });
    try {
      const fetchRejected = await renderer.evaluate(`(async()=>{try{await fetch(${JSON.stringify(loopback.url)});return false}catch{return true}})()`);
      requireJourney(fetchRejected === true && loopback.healthy() && loopback.observedRequests() === 0, 'renderer-network-denial');
    } finally {
      await renderer.send('Page.setBypassCSP', { enabled: false });
    }

    at('book-import');
    const bookId = await importSample1(renderer, BOOK.title, false, 'import');

    at('book-prerequisites');
    // The analysis's prerequisites through the product's own setup: the editorial workspace profile at Revision 2
    // for this Book, and one Main Editorial Role connection whose synthetic credential is saved and removed again,
    // so only its reference is recorded — J-04's route sends nothing and needs no credential.
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'model-return-library');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'model-library');
    await sidebarNavigate(renderer, SIDEBAR.settings, 'model-open-settings');
    await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')`, 'model-open-settings-hub');
    await waitFor(renderer, `document.querySelector('[data-screen="model-service"] [data-model-role="main-editorial"]')`, 'model-ready');
    cancellation.throwIfRequested();
    syntheticSecret = randomBytes(48).toString('base64url');
    await renderer.evaluate(`document.querySelector('[data-model-channel="deepseek-open-platform"] input').click()`);
    await fill(renderer, '#main-editorial-connection-name', 'J-16 主编辑连接', 'model-name');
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

    const writeHold = (settled) => writeFile(holdPath, String(settled), 'utf8');

    at('panel-open');
    // The manuscript's right edge: 任务 opens the Book's panel in the side slot — 发起全书任务 offering the first baseline,
    // and the three groups, each empty.
    await openManuscriptOf(renderer, bookId, 'panel-manuscript');
    // J-14 dark pass (#935): 深色 through 设置 › 外观, this screen checked, then 跟随系统 again; back through the sidebar.
    await runJ14DarkPass({ renderer, journey: 'J-16', at, representative: '#screen[data-screen="editor"] .editor-window', returnTo: SIDEBAR.section('manuscript') });
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(bookId)}] .ProseMirror [data-block-id]')`, 'panel-manuscript-after-dark-pass', 120_000);
    // Opt out of the automatic result window in 设置 › 通知 (#1528: the switch moved there from 发起任务), so the explicit
    // result-window steps below own their focus; the manuscript is then reopened through the sidebar.
    await sidebarNavigate(renderer, SIDEBAR.settings, 'panel-result-popup-settings');
    await waitFor(renderer, `document.querySelector('#screen .settings-navigation [data-settings-nav="notifications"]')`, 'panel-result-popup-hub');
    await clickSelector(renderer, '.settings-navigation [data-settings-nav="notifications"]', 'panel-result-popup-open');
    await waitFor(renderer, `document.querySelector('[data-screen="notifications"] [data-task-overview-auto-result]')`, 'panel-result-popup-preference');
    await assertRenderer(renderer, `(() => { const input=document.querySelector('[data-screen="notifications"] [data-task-overview-auto-result]'); if (!(input instanceof HTMLInputElement) || !input.checked) return false; input.click(); return !input.checked && localStorage.getItem('ai7.task-overview.auto-result') === 'off'; })()`, 'panel-result-popup-off');
    await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), 'panel-result-popup-return');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(bookId)}] .ProseMirror [data-block-id]')`, 'panel-manuscript-after-popup-off', 120_000);
    const opened = await openPanel(renderer, 'panel-open');
    requireJourney(opened.title === '任务' && opened.scope === '这本书 · 0 项' && opened.compose.heading === '发起任务 ▾' &&
      opened.compose.entries.some(([id, disabled]) => id === 'first-baseline' && !disabled) &&
      JSON.stringify(['pending', 'active', 'recent'].map((key) => [opened.groups[key]?.heading, opened.groups[key]?.count, opened.groups[key]?.empty, opened.groups[key]?.cards.length])) ===
        JSON.stringify([['待处理', '0', '这里暂时没有任务。', 0], ['进行中', '0', '这里暂时没有任务。', 0], ['最近完成', '0', '这里暂时没有任务。', 0]]),
    'panel-empty', opened);
    await assertRenderer(renderer, `document.querySelector('#manuscript-navigation-panel')?.hidden === true && document.body.dataset.taskDrawer === 'open'`, 'panel-one-slot');

    at('panel-launch-menu');
    await panelLauncherModes(renderer, 'panel-empty-launcher');
    const menu = '#task-drawer .task-panel-launch';
    await waitFor(renderer, `document.getAnimations().every(animation => animation.playState !== 'running')`, 'panel-transition-settled');
    await pressReachable(renderer, waitFor, requireJourney, menu + ' > summary', 'panel-menu-open');
    requireJourney(['compose', 'first-baseline', 'initial-evaluation', 'review', 'writing'].every(id =>
      opened.compose.entries.some(([entry]) => entry === id)), 'panel-launch-options', opened.compose.entries);
    for (const [id] of opened.compose.entries) {
      await assertReachable(renderer, waitFor, requireJourney, menu + ' [data-task-compose-action=' + JSON.stringify(id) + ']', 'panel-menu-' + id);
    }
    at('panel-prepare');
    await pressReachable(renderer, waitFor, requireJourney, menu + ' [data-task-compose-action="first-baseline"]', 'panel-direct-start');
    await launchTaskFromBar(renderer, waitFor, 'panel-first-start');
    await openPanel(renderer, 'panel-launched');
    at('panel-start');
    await waitForPanel(renderer, (panel) => statesOf(panel, 'active').includes('analysis-running'), 'panel-direct-running', 120_000);
    await assertRenderer(renderer, `document.querySelector('#task-drawer')?.dataset.taskDrawerView === 'panel'`, 'panel-no-plan-wall');
    at('panel-stop-wording');
    // A held unit fixes the reading count. The task now reports completed requests separately
    // and reserves one further step for the result, including on the offline transport.
    const remaining = SAMPLE1_UNITS - FIRST_HOLD;
    const running = await waitForPanel(renderer, (panel) => statesOf(panel, 'active').join() === 'analysis-running' &&
      (legacy081 ? cardsOf(panel, 'active')[0].reason.startsWith(`已完成 ${FIRST_HOLD} / ${SAMPLE1_UNITS} 个阅读范围`) :
        cardsOf(panel, 'active')[0].reason.includes(`分段调用预计还需 ${remaining} 次`)), 'panel-running', 180_000);
    if (!legacy081) {
      const [activeCard] = cardsOf(running, 'active');
      const heldWork = await renderer.evaluate(`window.ai7.inspectGlobalAttention().then(page => page.groups.flatMap(group => group.items)
        .find(item => item.itemId === ${JSON.stringify(activeCard.itemId)})?.facts.progress)`);
      requireJourney(heldWork?.stage === 'units' && heldWork.unitsSettled === FIRST_HOLD && heldWork.unitsTotal === SAMPLE1_UNITS &&
        Number.isInteger(heldWork.completedRequests) && heldWork.completedRequests >= 0 &&
        activeCard.reason.includes(`已完成 ${heldWork.completedRequests} 次调用`) &&
        activeCard.progress === Math.max(FIRST_HOLD, heldWork.completedRequests) &&
        activeCard.maximum === activeCard.progress + remaining + 1, 'panel-running-progress', running);
    }
    requireJourney(running.running === 'true' && cardsOf(running, 'active')[0].pill === '运行中' && statesOf(running, 'pending').length === 0 &&
      cardsOf(running, 'active')[0].kindLabel === cardsOf(running, 'active')[0].kind &&
      cardsOf(running, 'active')[0].time.startsWith('记录于 ') && cardsOf(running, 'active')[0].reason.length <= 60 &&
      JSON.stringify(cardsOf(running, 'active')[0].actions) === JSON.stringify([['pause', '暂停', 'enabled'], ['cancel', '取消任务', 'enabled']]),
    'panel-running-card', running);
    await panelLauncherModes(renderer, 'panel-populated-launcher');

    at('panel-pause');
    // 暂停 on the card, as the drawer's bar would: 正在暂停 while the range in flight finishes, then 已暂停 with 续行.
    await cardAction(renderer, 'analysis-running', 'pause', 'panel-pause');
    await waitForPanel(renderer, (panel) => statesOf(panel, 'active').join() === 'analysis-pausing', 'panel-pausing');
    await writeHold(FIRST_HOLD + 1);
    // Relaunch eligibility is read for the exact run after its card is mounted.
    await waitForPanel(renderer, panel => {
      const [card] = cardsOf(panel, 'active');
      return statesOf(panel, 'active').join() === 'analysis-paused' && card.pill === '已暂停' &&
        JSON.stringify(card.actions) === JSON.stringify([['resume', '继续', 'enabled'], ['redo', '重新开始…', 'enabled'], ['cancel', '取消任务', 'enabled']]) &&
        card.reason.startsWith('你在 ') && card.reason.endsWith(' 暂停；继续时接着处理。');
    }, 'panel-paused-card', 120_000);

    at('panel-resume');
    // 续行 on the card: the same Run goes on, and runs to its end — 已完成 in 最近完成, with 查看结果.
    await cardAction(renderer, 'analysis-paused', 'resume', 'panel-resume');
    await waitForPanel(renderer, (panel) => statesOf(panel, 'active').join() === 'analysis-running', 'panel-resumed', 60_000);
    // A held Run advances twice on the ordinary task page while its pause button keeps focus.
    const pollTaskId=await renderer.evaluate(`window.ai7.inspectBaselineAnalysis().then(page=>page.taskIntent.taskIntentId)`);
    await clickSelector(renderer,'#task-drawer [data-task-drawer-control="close"]','poll-attention-close-pane');
    await sidebarNavigate(renderer, SIDEBAR.settings, 'poll-attention-ordinary-settings');
    await waitFor(renderer,`document.querySelector('[data-screen="model-service"] .settings-navigation')`,'poll-attention-ordinary-settings-ready');
    await click(renderer,'帮助','poll-attention-ordinary-help');
    await assertRenderer(renderer,`(() => {const input=document.querySelector('.help-developer-mode input');if(!input?.checked||input.disabled)return false;input.click();return true;})()`,'poll-attention-ordinary-mode');
    await sidebarNavigate(renderer, SIDEBAR.destination('tasks'), 'poll-tasks-open');
    const pollAttentionId=await renderer.evaluate(`window.ai7.inspectGlobalAttention().then(page=>page.groups.flatMap(group=>group.items).find(item=>item.target.kind==='analysis'&&item.target.taskIntentId===${JSON.stringify(pollTaskId)}).itemId)`);
    const pollAttentionSelector=`[data-task-item="${pollAttentionId}"]`;
    await waitFor(renderer,`document.querySelector(${JSON.stringify(pollAttentionSelector)})?.dataset.taskState==='analysis-running' && document.documentElement.dataset.technicalLayerVisible==='false'`,'poll-tasks-running');
    const pauseFocused = `document.activeElement === document.querySelector(${JSON.stringify(pollAttentionSelector + ' [data-task-action="pause"]')})`;
    for (let tabs = 0; tabs < 100 && !await renderer.evaluate(pauseFocused); tabs++) await pressTab(renderer);
    await assertRenderer(renderer, pauseFocused, 'poll-task-action-focused');
    for(const done of [FIRST_HOLD+2,FIRST_HOLD+3]) {
      await renderer.evaluate(`globalThis.__j16PollAttention=document.querySelector(${JSON.stringify(pollAttentionSelector)});globalThis.__j16PollAttentionText=globalThis.__j16PollAttention.textContent`);
      await writeHold(done);
      await new Promise(resolve=>setTimeout(resolve,2200));
      await waitFor(renderer,`(() => {const current=document.querySelector(${JSON.stringify(pollAttentionSelector)});return current!==globalThis.__j16PollAttention&&current?.textContent!==globalThis.__j16PollAttentionText&&current?.dataset.taskState==='analysis-running'&&document.activeElement===current.querySelector('[data-task-action="pause"]');})()`,'attention-changed-unit-paint');
      requireJourney(await renderer.evaluate(`window.ai7.inspectGlobalAttention().then(page=>page.groups.flatMap(group=>group.items).find(item=>item.itemId===${JSON.stringify(pollAttentionId)})?.facts.progress?.unitsSettled===${done})`),'attention-changed-unit-record');
    }
    await sidebarNavigate(renderer, SIDEBAR.settings, 'poll-attention-developer-settings');
    await waitFor(renderer,`document.querySelector('[data-screen="model-service"] .settings-navigation')`,'poll-attention-developer-settings-ready');
    await click(renderer,'帮助','poll-attention-developer-help');
    await assertRenderer(renderer,`(() => {const input=document.querySelector('.help-developer-mode input');if(input?.checked!==false||input.disabled)return false;input.click();return true;})()`,'poll-attention-developer-mode');
    await openManuscriptOf(renderer,bookId,'poll-attention-return-book');
    await openPanel(renderer,'poll-attention-return-pane');
    await writeHold(SAMPLE1_UNITS);
    const done = await waitForPanel(renderer, (panel) => statesOf(panel, 'recent').join() === 'analysis-completed' && statesOf(panel, 'active').length === 0 && cardsOf(panel, 'recent')[0]?.actions.some(([key]) => key === 'redo'), 'panel-completed', 180_000);
    const doneCard = cardsOf(done, 'recent')[0];
    requireJourney(doneCard.pill === '已完成' && /^(已形成第 .+ 份基线分析。|分析结果已生成。)$/u.test(doneCard.reason) && doneCard.usage.startsWith('用时 ') && JSON.stringify(doneCard.actions) === JSON.stringify([['result', '查看结果', 'enabled'], ['redo', '重新开始…', 'enabled']]),
    'panel-completed-card', done);

    at('panel-compose-update');
    // 发起全书任务 now offers the whole-Book updates — 同步到当前稿件 only once the manuscript moved — and 重新分析全书, prepared
    // and started from its plan.
    const composing = await waitForPanel(renderer, panel => panel.compose.entries.some(([id]) => id === 'reanalyze-book'), 'panel-compose-modes');
    requireJourney(composing.compose.entries.some(([id, disabled]) => id === 'sync-current' && disabled) &&
      composing.compose.entries.some(([id, disabled]) => id === 'reanalyze-book' && !disabled), 'panel-compose-update-modes', composing.compose);
    await writeHold(1);
    await pressReachable(renderer, waitFor, requireJourney, menu + ' > summary', 'panel-compose-open');
    await pressReachable(renderer, waitFor, requireJourney, menu + ' [data-task-compose-action="reanalyze-book"]', 'panel-compose-prepare');
    await launchTaskFromBar(renderer, waitFor, 'panel-update-start');
    await openPanel(renderer, 'panel-update-launched');
    await waitForPanel(renderer, (panel) => statesOf(panel, 'active').join() === 'analysis-running' && cardsOf(panel, 'active')[0].title === '基线分析 · 重新分析全书', 'panel-update-card', 180_000);

    at('panel-cancel');
    // 取消任务 on the card (Issue #1680) opens the plan with its Cancellation Impact Summary focused — the one confirmation the card,
    // the panel, the drawer and the Delete key share — where it is confirmed by the keyboard alone; `← 任务` comes back to the panel.
    // What the Run read is kept: 已取消 stands first in 最近完成 with the partial revision it formed.
    await pressReachable(renderer, waitFor, requireJourney, '#task-drawer .task-panel .task-overview-card[data-task-state="analysis-running"] [data-task-action="cancel"]', 'panel-cancel');
    await waitFor(renderer, `document.activeElement !== null && document.activeElement === document.querySelector('#task-drawer-cancel-impact h4') && document.querySelector('#task-drawer-cancel-impact [data-task-drawer-control="keep-running"]')?.textContent === '不取消'`, 'panel-cancel-summary');
    if (!legacy081) {
      await assertRenderer(renderer, `(() => { const summary = document.querySelector('#task-drawer-cancel-impact');
        return summary.querySelector('[data-task-drawer-control="confirm-cancel-run"]')?.textContent === '取消并保留部分结果' &&
          summary.querySelector('[data-task-drawer-control="discard-cancel-run"]')?.textContent === '取消并丢弃部分结果'; })()`, 'panel-cancel-choices');
    }
    await pressTab(renderer);
    await waitFor(renderer, `document.activeElement?.dataset?.taskDrawerControl === 'confirm-cancel-run' && document.activeElement.matches(':focus-visible')`, 'panel-cancel-confirm-reached');
    await assertReachable(renderer, waitFor, requireJourney, '#task-drawer [data-task-drawer-control="confirm-cancel-run"]', 'panel-cancel-confirm');
    await pressEnter(renderer);
    await waitFor(renderer, `['cancelling', 'cancelled-after-start'].includes(document.querySelector('#task-drawer')?.dataset.taskPlanState)`, 'panel-cancel-recorded', 30_000);
    await writeHold(SAMPLE1_UNITS);
    await pressReachable(renderer, waitFor, requireJourney, '#task-drawer [data-task-drawer-control="tasks"]', 'panel-cancel-back');
    const cancelled = await waitForPanel(renderer, (panel) => statesOf(panel, 'recent').join() === 'analysis-cancelled,analysis-completed' && statesOf(panel, 'active').length === 0 && cardsOf(panel, 'recent')[0]?.actions.some(([key]) => key === 'redo'), 'panel-cancelled-card', 60_000);
    const cancelledCard = cardsOf(cancelled, 'recent')[0];
    requireJourney(cancelledCard.pill === '已取消' && cancelledCard.reason.startsWith('已取消 · 保留已有结果') &&
      JSON.stringify(cancelledCard.actions) === JSON.stringify([['result', '查看结果', 'enabled'], ['redo', '重新开始…', 'enabled']]) && cancelled.scope === '这本书 · 2 项',
    'panel-cancelled-card-words', cancelled);

    at('result-window');
    // 查看结果 on the completion: its result in a floating window as wide as the text column, at the top of its pane, the
    // reading position left where it is — one row per reading range, each with 跳到, and the window's title focused.
    await cardAction(renderer, 'analysis-completed', 'result', 'result-open');
    await waitFor(renderer, `(() => { const win = document.querySelector('.task-result-window'); const text = document.querySelector('[data-screen="editor"] .ProseMirror'); if (!(win instanceof HTMLElement) || !(text instanceof HTMLElement) || win.dataset.taskResult !== 'ready' || win.dataset.taskResultAligned !== 'column') return false; const a = win.getBoundingClientRect(); const b = text.getBoundingClientRect(); return Math.abs(a.left - b.left) <= 2 && Math.abs(a.width - b.width) <= 2 && document.querySelector('#task-drawer')?.hidden === true; })()`, 'result-window-aligned', 60_000);
    const result = await renderer.evaluate(`(() => { const win = document.querySelector('.task-result-window'); const cells = Array.from(win.querySelectorAll('.task-result-meta dd'), (dd) => dd.textContent); return {
      kind: win.querySelector('.task-result-kind')?.textContent ?? null,
      title: win.querySelector('.task-result-title')?.textContent ?? null,
      pill: win.querySelector('.review-pill')?.textContent ?? null,
      rows: Array.from(win.querySelectorAll('.task-result-meta dt'), (dt) => dt.textContent),
      read: /^全书 8 个阅读范围 · 稿件修订版 /u.test(cells[1] ?? ''),
      notDone: cells[2] ?? null,
      units: Array.from(win.querySelectorAll('li[data-task-result-unit]'), (row) => [row.dataset.taskResultUnit, row.querySelector('[data-task-result-jump]')?.dataset.taskResultJump ?? null]),
      open: win.querySelector('[data-task-result-action="open"]')?.textContent ?? null,
      focused: document.activeElement === win.querySelector('.task-result-title'),
    }; })()`);
    requireJourney(result?.kind === '任务结果' && result.title === '基线分析 · 首次基线分析' && result.pill === '已完成' && JSON.stringify(result.rows) === JSON.stringify(['任务', '读取了', '没有做']) &&
      result.read === true && result.notDone === '没有修改稿件：分析只读稿件。' && result.units.length === SAMPLE1_UNITS &&
      result.units.every(([unit, blockId], index) => unit === String(index + 1) && typeof blockId === 'string' && blockId.length > 0) && result.open === '在分析中打开' && result.focused,
    'result-window-content', { kind: result?.kind, title: result?.title, pill: result?.pill, rows: result?.rows, units: result?.units?.length });

    at('result-jump');
    // 跳到 the sixth range: the window closes, the manuscript stands there, and 回到<位置> is in its header.
    const target = result.units[5][1];
    await clickSelector(renderer, `.task-result-window [data-task-result-jump=${JSON.stringify(target)}]`, 'result-jump');
    await waitFor(renderer, `document.querySelector('.task-result-window') === null && ${blockInView(target)} && ${CHIP} !== null`, 'result-jumped', 60_000);
    const chip = await renderer.evaluate(`(() => { const chip = ${CHIP}; return chip === null ? null : { blockId: chip.dataset.returnChip ?? null, words: chip.textContent.startsWith('回到') && chip.textContent.length > 2, title: chip.title }; })()`);
    requireJourney(typeof chip?.blockId === 'string' && chip.blockId !== target && chip.words === true && chip.title === '回到跳转前的位置', 'result-jump-chip', { found: chip !== null, same: chip?.blockId === target });
    const railTarget = await renderer.evaluate(`(async () => {
      const overview = await window.ai7.getBookOverview({ bookId: ${JSON.stringify(bookId)}, historyCursor: null });
      const anchor = overview.manuscriptAnchor;
      const current = await window.ai7.getManuscriptWindowAt({ manuscriptId: anchor.manuscriptId, branchId: anchor.branchId,
        target: { kind: 'block', blockId: ${JSON.stringify(target)} } });
      const block = current.blocks.find((item) => item.blockId === ${JSON.stringify(target)}) ?? current.blocks.find((item) => item.kind === 'paragraph');
      const first = [...new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(block.text)][0].segment;
      await window.ai7.createEditorialMark({ manuscriptId: current.manuscriptId, branchId: current.branchId, windowStartBlockId: current.blocks[0].blockId,
        clientMarkId: crypto.randomUUID(), baseRevisionId: current.revisionId, expectedJournalSequence: current.journalSequence,
        blockId: block.blockId, baseBlockDigest: block.digest, fromGrapheme: 0, toGrapheme: 1, selectedText: first,
        kind: 'annotation', highlightColor: null, body: '位置返回测试', proposedText: null, rationale: null });
      return block.blockId;
    })()`);

    at('chip-persists');
    await rightColumnGeometry(renderer, requireJourney, waitFor);
    // Until it is used the chip stays: across 导航, and across leaving the manuscript and coming back.
    await clickSelector(renderer, '[data-edge-entry="navigation"]', 'chip-navigation-open');
    await waitFor(renderer, `document.querySelector('#manuscript-navigation-panel')?.hidden === false && ${CHIP} !== null`, 'chip-navigation');
    await clickSelector(renderer, '[data-edge-entry="navigation"]', 'chip-navigation-close');
    await sidebarNavigate(renderer, SIDEBAR.section('overview'), 'chip-leave');
    await waitFor(renderer, `document.querySelector('[data-screen="book-overview"]')`, 'chip-overview', 60_000);
    await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), 'chip-reopen');
    await waitFor(renderer, `${CHIP} !== null && ${CHIP}.dataset.returnChip === ${JSON.stringify(chip.blockId)}`, 'chip-still-there', 60_000);
    // The exact-key navigation hint survives a renderer restart without reconstructing every Book's positions.
    await closeOwnedBrowser();
    await launchForCleanup();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]')`, 'chip-restart-ready');
    await openManuscriptOf(renderer, bookId, 'chip-restart');
    await waitFor(renderer, `${CHIP}?.dataset.returnChip === ${JSON.stringify(chip.blockId)}`, 'chip-restart-retained');

    at('chip-return');
    // 回到<位置>: the manuscript is back where the editor was reading before the jump, and the chip is gone.
    await renderer.evaluate(`(() => {
      const original = window.requestAnimationFrame;
      const held = [];
      globalThis.__j16ReleaseFrames = () => {
        window.requestAnimationFrame = original;
        for (const callback of held) original.call(window, callback);
        delete globalThis.__j16ReleaseFrames;
      };
      window.requestAnimationFrame = (callback) => { held.push(callback); return 1; };
      ${manuscriptRailJump('0.5')};
    })()`);
    // The real navigation sets its guard synchronously, before awaiting the window read.
    await withReturnArrival(renderer, CHIP, async () => {
      await clickSelector(renderer, '#context-header .return-chip-host [data-return-chip]', 'chip-use');
      await renderer.evaluate(`globalThis.__j16ReleaseFrames()`);
      try {
        await waitFor(renderer, `${CHIP} === null && ${blockInView(chip.blockId)} && globalThis.__j16ReturnArrival.arrived()`, 'chip-returned', 60_000);
      } catch (error) {
        // Failure-only closed state: never emit manuscript text, identifiers or arbitrary status words.
        const state = await renderer.evaluate(`(() => { const chip = ${CHIP}; return {
          present: chip !== null, disabled: chip?.disabled === true, target: ${blockInView(chip.blockId)},
          arrived: globalThis.__j16ReturnArrival.arrived(),
        }; })()`).catch(() => null);
        if (state === null) at('chip-return-state-unavailable');
        else if (state.present && state.disabled) at('chip-return-retained-busy');
        else if (state.present) at('chip-return-retained-ready');
        else if (!state.target) at('chip-return-target-missing');
        else if (!state.arrived) at('chip-return-arrival-unobserved');
        else at('chip-return-late-completion');
        throw error;
      }
    });
    await waitForRailMarker(renderer, 'annotation', 'mark-rail-ready');
    // A storage failure must refuse the jump, rather than lose the editor's way back.
    await renderer.evaluate(`(() => {
      globalThis.__j16Transaction = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function(names, mode, options) {
        if (this.name === 'ai7-reading-return' && mode === 'readwrite') throw new DOMException('', 'QuotaExceededError');
        return globalThis.__j16Transaction.call(this, names, mode, options);
      };
    })()`);
    await clickSelector(renderer, '.rail-marker[data-rail-kind="annotation"]', 'mark-rail-storage-failure');
    await waitFor(renderer, `(document.querySelector('#persistence-status')?.textContent ?? '').startsWith('无法保存或读取返回位置')`, 'mark-rail-storage-refused');
    await assertRenderer(renderer, `${CHIP} === null && ${blockInView(chip.blockId)}`, 'mark-rail-storage-keeps-position');
    await clickSelector(renderer, '#persistence-status .status-dismiss', 'mark-rail-storage-error-dismiss');
    // × only dismisses: the bar is also the manuscript page's save menu trigger, and the click must not open that menu (#1519).
    await assertRenderer(renderer, `document.querySelector('#persistence-status')?.hidden===true && document.querySelector('#manuscript-save-menu') instanceof HTMLDetailsElement && document.querySelector('#manuscript-save-menu').open===false`, 'mark-rail-storage-error-dismiss-only');
    await renderer.evaluate(`(() => { IDBDatabase.prototype.transaction = globalThis.__j16Transaction; delete globalThis.__j16Transaction; })()`);
    // Hold the real committed storage completion, replace the editor, then release the old click.
    await renderer.evaluate(`(() => {
      const original = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function(names, mode, options) {
        const transaction = original.call(this, names, mode, options);
        if (this.name === 'ai7-reading-return' && mode === 'readwrite') {
          IDBDatabase.prototype.transaction = original;
          Object.defineProperty(transaction, 'oncomplete', { set(callback) {
            transaction.addEventListener('complete', (event) => { globalThis.__j16ReleaseReturn = () => callback.call(transaction, event); });
          } });
        }
        return transaction;
      };
    })()`);
    await clickSelector(renderer, '.rail-marker[data-rail-kind="annotation"]', 'mark-rail-delayed-storage');
    await waitFor(renderer, `typeof globalThis.__j16ReleaseReturn === 'function'`, 'mark-rail-storage-held');
    await sidebarNavigate(renderer, SIDEBAR.section('overview'), 'mark-rail-held-leave');
    await waitFor(renderer, `document.querySelector('[data-screen="book-overview"]')`, 'mark-rail-held-overview');
    await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), 'mark-rail-held-reopen');
    await waitFor(renderer, `${blockInView(chip.blockId)} && ${CHIP} !== null`, 'mark-rail-replacement-editor');
    await renderer.evaluate(`(() => { globalThis.__j16ReleaseReturn(); delete globalThis.__j16ReleaseReturn; return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))); })()`);
    await assertRenderer(renderer, `${blockInView(chip.blockId)}`, 'mark-rail-old-click-cannot-move-replacement');
    // The replacement editor's rail is drawn from its own read of the service, after its text: wait for its marker.
    await waitForRailMarker(renderer, 'annotation', 'mark-rail-replacement-ready');
    await clickSelector(renderer, '.rail-marker[data-rail-kind="annotation"]', 'mark-rail-jump');
    await waitFor(renderer, `${blockInView(railTarget)} && ${CHIP}?.dataset.returnChip === ${JSON.stringify(chip.blockId)}`, 'mark-rail-return-chip', 60_000);
    await clickSelector(renderer, '#context-header .return-chip-host [data-return-chip]', 'mark-rail-return');
    await waitFor(renderer, `${CHIP} === null && ${blockInView(chip.blockId)}`, 'mark-rail-returned', 60_000);
    // A way out of 查看结果's window leaves the manuscript as its own ways out do (Issue #423 review): words typed a moment
    // before 在分析中打开 are written first, and the manuscript opened again from ②A holds them where they were typed.
    await openPanel(renderer, 'leave');
    await cardAction(renderer, 'analysis-completed', 'result', 'leave-result-open');
    await waitFor(renderer, `document.querySelector('.task-result-window')?.dataset.taskResult === 'ready'`, 'leave-result-window', 30_000);
    await assertRenderer(renderer, `(() => {
      const block = document.querySelector(${JSON.stringify(`[data-screen="editor"] .ProseMirror [data-block-id="${chip.blockId}"]`)});
      if (!(block instanceof HTMLElement)) return false;
      block.focus(); const range = document.createRange(); range.selectNodeContents(block); range.collapse(false);
      const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
      ${DIRECT_EDIT} && document.execCommand('insertText', false, ${JSON.stringify(LEAVE_WORDS)});
      return block.textContent?.endsWith(${JSON.stringify(LEAVE_WORDS)}) === true;
    })()`, 'leave-typed');
    // At once, well inside the half second before the words would write themselves.
    await assertRenderer(renderer, `(() => { const open = document.querySelector('.task-result-window [data-task-result-action="open"]'); if (!(open instanceof HTMLButtonElement)) return false; open.click(); return true; })()`, 'leave-open-analysis');
    await waitFor(renderer, `document.querySelector('[data-screen="book-analysis"] .baseline-analysis-card')?.dataset.inspectedRevisionOrdinal === '1'`, 'leave-analysis-exact-historical-result', 60_000);
    await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), 'leave-reopen');
    await waitFor(renderer, `(document.querySelector(${JSON.stringify(`[data-screen="editor"] .ProseMirror [data-block-id="${chip.blockId}"]`)})?.textContent ?? '').endsWith(${JSON.stringify(LEAVE_WORDS)})`, 'leave-words-kept', 60_000);

    at('analysis-jump-chip');
    // A jump from another screen leaves the same way back: ②A's 回到稿件范围 on the seventh range opens the manuscript there,
    // and 回到<位置> goes back to where the editor last read it.
    await sidebarNavigate(renderer, SIDEBAR.section('analysis'), 'analysis-open');
    await waitFor(renderer, `document.querySelector('[data-screen="book-analysis"] .baseline-analysis-card')`, 'analysis-screen', 60_000);
    await clickSelector(renderer, '[data-screen="book-analysis"] [data-analysis-tab="chapters"]', 'analysis-chapters');
    const rangeBlock = await renderer.evaluate(`document.querySelector('[data-screen="book-analysis"] li.analysis-unit[data-analysis-unit="7"] [data-analysis-action="return-to-range"]')?.dataset.analysisBlockId ?? null`);
    requireJourney(typeof rangeBlock === 'string' && rangeBlock.length > 0, 'analysis-range-block');
    await clickSelector(renderer, '[data-screen="book-analysis"] li.analysis-unit[data-analysis-unit="7"] [data-analysis-action="return-to-range"]', 'analysis-return-to-range');
    await waitFor(renderer, `${blockInView(rangeBlock)} && ${CHIP} !== null && ${CHIP}.dataset.returnChip === ${JSON.stringify(chip.blockId)}`, 'analysis-jumped', 60_000);
    await clickSelector(renderer, '#context-header .return-chip-host [data-return-chip]', 'analysis-chip-use');
    await waitFor(renderer, `${CHIP} === null && ${blockInView(chip.blockId)}`, 'analysis-chip-used', 60_000);

    at('overview-return-reading-place');
    // Issue #1703: read on by the wheel, 工作概览 and back — the paragraph being read is on screen again, twice over.
    await readingPlaceSurvivesOverview(renderer, waitFor, requireJourney, 'reading-place');

    at('j14-panel-keyboard');
    // Without a pointer: Enter on 任务 opens the panel at its title, Tab moves into it with visible focus, and Escape closes
    // it with the focus back on 任务. In 查看结果's window, Escape brings back the panel it came from.
    await assertRenderer(renderer, `(() => { const entry = document.querySelector('[data-edge-entry="tasks"]'); if (!(entry instanceof HTMLButtonElement)) return false; entry.focus(); return document.activeElement === entry; })()`, 'keyboard-entry-focused');
    await pressEnter(renderer);
    await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskDrawerView === 'panel' && document.querySelector('#task-drawer .task-panel')?.dataset.taskPanel === 'ready' && document.activeElement === document.querySelector('#task-drawer-title')`, 'keyboard-panel-open', 10_000);
    await pressTab(renderer);
    await waitFor(renderer, `document.querySelector('#task-drawer')?.contains(document.activeElement) && document.activeElement !== document.querySelector('#task-drawer-title') && document.activeElement.matches(':focus-visible')`, 'keyboard-panel-tab', 10_000);
    await pressEscape(renderer);
    await waitFor(renderer, `document.querySelector('#task-drawer')?.hidden === true && document.activeElement === document.querySelector('[data-edge-entry="tasks"]')`, 'keyboard-panel-closed', 10_000);
    await openPanel(renderer, 'keyboard-result');
    await cardAction(renderer, 'analysis-completed', 'result', 'keyboard-result-open');
    await waitFor(renderer, `document.querySelector('.task-result-window')?.dataset.taskResult === 'ready' && document.activeElement === document.querySelector('.task-result-window .task-result-title')`, 'keyboard-result-window', 30_000);
    await pressEscape(renderer);
    await waitFor(renderer, `document.querySelector('.task-result-window') === null && document.querySelector('#task-drawer')?.dataset.taskDrawerView === 'panel' && document.activeElement === document.querySelector('#task-drawer-title')`, 'keyboard-result-closed', 30_000);

    at('j14-panel-zoom-200-reflow');
    // At 200% the panel's groups and cards, and 查看结果's window, reflow into the width: nothing scrolls sideways.
    await renderer.send('Emulation.setDeviceMetricsOverride', { width: 640, height: 800, deviceScaleFactor: 2, mobile: false });
    await renderer.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
    await waitFor(renderer, `(() => { const root = document.documentElement; const parts = [...document.querySelectorAll('#task-drawer .task-panel, #task-drawer .task-overview-group, #task-drawer .task-overview-card')]; return parts.length >= 6 && parts.every((part) => part.scrollWidth <= part.clientWidth + 2) && root.scrollWidth <= root.clientWidth + 2; })()`, 'panel-reflow-at-200', 10_000);
    await cardAction(renderer, 'analysis-completed', 'result', 'reflow-result-open');
    await waitFor(renderer, `(() => { const win = document.querySelector('.task-result-window'); if (!(win instanceof HTMLElement) || win.dataset.taskResult !== 'ready') return false; const rect = win.getBoundingClientRect(); const parts = [win, ...win.querySelectorAll('.task-result-body, .task-result-table, .task-result-meta')]; return rect.left >= 0 && rect.right <= document.documentElement.clientWidth + 2 && parts.every((part) => part.scrollWidth <= part.clientWidth + 2) && document.documentElement.scrollWidth <= document.documentElement.clientWidth + 2; })()`, 'result-reflow-at-200', 10_000);
    await renderer.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
    await renderer.send('Emulation.clearDeviceMetricsOverride');

    at('j14-panel-forced-colors');
    // Without colour 查看结果's window keeps its edge, a card its left rule and a group's count its outline.
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] });
    await assertRenderer(renderer, `(() => { if (!matchMedia('(forced-colors: active)').matches) return false; const win = document.querySelector('.task-result-window'); return win instanceof HTMLElement && getComputedStyle(win).borderTopStyle === 'solid' && getComputedStyle(win).boxShadow === 'none'; })()`, 'result-window-without-colour');
    await clickSelector(renderer, '.task-result-window [data-task-result-action="close"]', 'forced-colors-close-result');
    await waitFor(renderer, `document.querySelector('.task-result-window') === null && document.querySelector('#task-drawer .task-panel')?.dataset.taskPanel === 'ready'`, 'forced-colors-panel', 30_000);
    await assertRenderer(renderer, `(() => { const card = document.querySelector('#task-drawer .task-overview-card'); const count = document.querySelector('#task-drawer .task-overview-count'); return card instanceof HTMLElement && getComputedStyle(card).borderLeftStyle === 'solid' && parseFloat(getComputedStyle(card).borderLeftWidth) >= 2 && count instanceof HTMLElement && getComputedStyle(count).borderTopStyle === 'solid'; })()`, 'panel-without-colour');
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'none' }] });

    // ---- 就这段提问… (Issue #52, plan slice S17a; UI ADR 0014; DIALOG-001 to 016, TASK-044, TASK-046) ---------------------
    at('dialogue-ask');
    // The selection menu's 就这段提问… opens a small composer that says plainly what is sent; asking needs no plan and no
    // 开始任务 (the Owner, 2026-10-07). The answer hold lets two deltas through: a whole sentence and half of the next.
    await clickSelector(renderer, '#task-drawer [data-task-drawer-control="close"]', 'dialogue-drawer-close');
    await waitFor(renderer, `document.querySelector('#task-drawer')?.hidden === true`, 'dialogue-drawer-closed');
    await assertRenderer(renderer, MARK_HELPERS, 'dialogue-page-helpers');
    const askBlock = await renderer.evaluate(`(() => { const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' }); return Array.from(document.querySelectorAll('[data-testid="manuscript-editor"] > p[data-block-id]')).find((node) => { const head = (node.textContent ?? '').slice(0, 30); return head.length === 30 && Array.from(segmenter.segment(head)).length === 30 && node.querySelector('.editorial-mark') === null; })?.dataset.blockId ?? null; })()`);
    requireJourney(/^blk_[0-9a-f]{24}$/.test(askBlock ?? ''), 'dialogue-block');
    const selectedWords = await renderer.evaluate(`(window.__j16.block(${JSON.stringify(askBlock)})?.textContent ?? '').slice(2, 22)`);
    requireJourney(typeof selectedWords === 'string' && selectedWords.length === 20, 'dialogue-selected-words');
    await writeAnswerHold(2);
    await openSelectionMenu(renderer, askBlock, 2, 22, 'dialogue-menu');
    await assertRenderer(renderer, `(() => { const item = window.__j16.item('ask-on-selection'); return item instanceof HTMLButtonElement && !item.disabled && item.textContent.startsWith('问 AI 助手') && item.textContent.includes('带着选中文字提问或讨论，不直接改稿。'); })()`, 'dialogue-menu-item');
    await assertRenderer(renderer, `(() => { const item = window.__j16.item('ask-on-selection'); item.click(); return true; })()`, 'dialogue-menu-choose');
    await waitFor(renderer, `window.__j16.composer()?.dataset.markComposer === 'ask-about-selection'`, 'dialogue-composer');
    await assertRenderer(renderer, `(() => { const composer = window.__j16.composer(); return composer.getAttribute('aria-label') === '就这段提问' && composer.querySelector('.editorial-mark-quote')?.textContent === ${JSON.stringify(selectedWords)} && composer.querySelector('[data-mark-form-note]')?.textContent === '只发送所选文字和你的问题，不改稿件。' && composer.querySelector('[data-mark-action="submit"]')?.textContent === '提问'; })()`, 'dialogue-composer-words');

    at('j14-dialogue-ime');
    // An input method's composition owns Escape and Enter while it is open: an Escape that ends a composition in the
    // question closes nothing, an Enter asks nothing, and the words stay as they were.
    await assertRenderer(renderer, `(() => { const input = window.__j16.composer()?.querySelector('[data-mark-field="question"]'); if (!(input instanceof HTMLTextAreaElement)) return false; input.focus(); input.value = ${JSON.stringify(DIALOGUE_QUESTION)}; input.dispatchEvent(new Event('input', { bubbles: true })); return document.activeElement === input; })()`, 'dialogue-question-written');
    await assertRenderer(renderer, `(async () => { const composer = window.__j16.composer(); const input = composer?.querySelector('[data-mark-field="question"]'); if (!(input instanceof HTMLTextAreaElement)) return false; input.dispatchEvent(new CompositionEvent('compositionstart', { data: '视角', bubbles: true })); for (const key of ['Escape', 'Enter']) input.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, isComposing: true, bubbles: true, cancelable: true })); input.dispatchEvent(new CompositionEvent('compositionend', { data: '视角', bubbles: true })); await new Promise((resolve) => setTimeout(resolve, 100)); return window.__j16.composer() === composer && composer.isConnected && input.value === ${JSON.stringify(DIALOGUE_QUESTION)} && document.querySelector('#task-drawer')?.hidden === true; })()`, 'dialogue-ime-composition-kept');
    await assertRenderer(renderer, `window.__j16.act('submit')`, 'dialogue-ask-submit');

    at('dialogue-streaming-held');
    // The dialogue comes to the foreground in the side slot. Held after two deltas, the first sentence shows and the second,
    // cut in two, does not: nothing appears by token or with a broken tail (DIALOG-006).
    const held = await waitForDialogue(renderer, (dialogue) => dialogue.state === 'ready' && dialogue.attempts.length === 1 && dialogue.attempts[0].fragments.length === 1, 'dialogue-held');
    requireJourney(held.title === '对话' && held.selection === selectedWords && held.question === DIALOGUE_QUESTION &&
      held.attempts[0].kind === 'ask' && held.attempts[0].state === 'answering' && held.attempts[0].heading === '第 1 次 · 回答' &&
      held.attempts[0].label === '正在回答 · 内容尚未完成' && JSON.stringify(held.attempts[0].fragments) === JSON.stringify([ANSWER_FIRST]) &&
      !held.attempts[0].answer.includes(ANSWER_BROKEN) && JSON.stringify(held.actions) === JSON.stringify([['stop', '停止回答', 'enabled']]) &&
      held.note === '回答是生成的内容，只供参考：它不改稿件，也不是事实结论或修改建议。', 'dialogue-held-words', held);
    const dialogueId = held.dialogueId;
    requireJourney(UUID_PATTERN.test(dialogueId ?? ''), 'dialogue-identity');
    const recorded = await renderer.evaluate(`window.ai7.inspectDialogue({ dialogueId: ${JSON.stringify(dialogueId)}, afterFragment: 0 })`);
    requireJourney(recorded?.bookId === bookId && recorded.range.blockId === askBlock && recorded.range.fromGrapheme === 2 && recorded.range.toGrapheme === 22 &&
      recorded.attempts.length === 1 && recorded.attempts[0].state === 'answering' && recorded.attempts[0].fragmentTotal === 1, 'dialogue-recorded', recorded);
    const workingDigest = () => renderer.evaluate(`window.ai7.getManuscriptWindow({ manuscriptId: ${JSON.stringify(recorded.manuscriptId)}, branchId: ${JSON.stringify(recorded.branchId)}, cursor: null }).then((window) => window.workingDigest)`);
    const digestBefore = await workingDigest();
    requireJourney(/^[0-9a-f]{64}$/.test(digestBefore ?? ''), 'dialogue-working-digest');
    // Held, it stays held: a moment later the same one fragment.
    await new Promise((resolveWait) => setTimeout(resolveWait, 800));
    const stillHeld = await renderer.evaluate(READ_DIALOGUE);
    requireJourney(JSON.stringify(stillHeld?.attempts[0]?.fragments) === JSON.stringify([ANSWER_FIRST]), 'dialogue-still-held', stillHeld);

    at('dialogue-background');
    // `← 任务` puts the dialogue in the background: its card in 进行中 says only 等待回答 and offers 打开对话 (DIALOG-010). Two
    // more deltas arrive meanwhile — the second sentence completes — and the panel shows nothing of them, nor moves focus.
    await clickSelector(renderer, '#task-drawer [data-task-drawer-control="tasks"]', 'dialogue-leave');
    const background = await waitForPanel(renderer, (panel) => cardsOf(panel, 'active').some((card) => card.state === 'dialogue-answering'), 'dialogue-background-card');
    const backgroundCard = cardsOf(background, 'active').find((card) => card.state === 'dialogue-answering');
    requireJourney(backgroundCard.kind === '对话' && backgroundCard.title === `对话 · ${DIALOGUE_QUESTION}` && backgroundCard.pill === '等待回答' &&
      backgroundCard.reason === '回答在后台继续；打开对话可以看到已经收到的完整内容。' &&
      JSON.stringify(backgroundCard.actions) === JSON.stringify([['pause', '暂停', 'enabled'], ['cancel', '取消任务', 'enabled']]), 'dialogue-background-words', backgroundCard);
    await assertRenderer(renderer, `(() => { const title = document.querySelector('#task-drawer-title'); title.focus(); return document.activeElement === title; })()`, 'dialogue-background-focus');
    await writeAnswerHold(4);
    await waitFor(renderer, `window.ai7.inspectDialogue({ dialogueId: ${JSON.stringify(dialogueId)}, afterFragment: 0 }).then((dialogue) => dialogue.attempts[0].fragmentTotal === 2 && dialogue.attempts[0].state === 'answering')`, 'dialogue-background-arrived', 30_000);
    await new Promise((resolveWait) => setTimeout(resolveWait, 600));
    await assertRenderer(renderer, `document.activeElement === document.querySelector('#task-drawer-title') && document.querySelector('#task-drawer')?.dataset.taskDrawerView === 'panel' && document.querySelector('#task-drawer .dialogue') === null && document.querySelectorAll('[data-dialogue-fragment]').length === 0`, 'dialogue-background-quiet');

    at('dialogue-return');
    // 打开对话 brings it back: every complete fragment received meanwhile, and the answer still in flight (DIALOG-011).
    await cardAction(renderer, 'dialogue-answering', 'next', 'dialogue-open');
    const returned = await waitForDialogue(renderer, (dialogue) => dialogue.state === 'ready' && dialogue.attempts[0]?.fragments.length === 2, 'dialogue-returned');
    requireJourney(returned.dialogueId === dialogueId && returned.attempts[0].state === 'answering' &&
      JSON.stringify(returned.attempts[0].fragments) === JSON.stringify([ANSWER_FIRST, ANSWER_SECOND]) && !returned.attempts[0].answer.includes('唯一可以斟酌'), 'dialogue-returned-words', returned);

    at('dialogue-stop');
    // 停止回答 keeps the complete fragments only, labelled incomplete; it cannot be made a 修改建议 (DIALOG-012, 013).
    await dialogueAction(renderer, 'stop', 'dialogue-stop');
    const stopped = await waitForDialogue(renderer, (dialogue) => dialogue.attempts[0]?.state === 'stopped', 'dialogue-stopped');
    requireJourney(stopped.attempts[0].label === '回答已停止 · 内容不完整' && stopped.attempts[0].incomplete === '你停止了回答；只保留了完整的句子。' &&
      JSON.stringify(stopped.attempts[0].fragments) === JSON.stringify([ANSWER_FIRST, ANSWER_SECOND]) &&
      JSON.stringify(stopped.actions) === JSON.stringify([['regenerate', '重新回答', 'enabled'], ['continue', '继续回答', 'enabled']]), 'dialogue-stopped-words', stopped);
    at('dialogue-stopped-convert-hidden');
    await assertRenderer(renderer, `document.querySelector('#task-drawer .dialogue [data-dialogue-action="convert"]') === null`, 'dialogue-stopped-convert-hidden');

    at('dialogue-continue-after-mid-stream-stop');
    // Issue #833 synchronized J-16 delta: the held answer is stopped with complete fragments and an
    // unfinished tail. Continue is a new attempt carrying only those fragments; provider-free here,
    // with real SSE stop/continue established separately by the named host capture on #833.
    await writeAnswerHold(99);
    await dialogueAction(renderer, 'continue', 'dialogue-continue');
    const continued = await waitForDialogue(renderer, (dialogue) => dialogue.attempts.length === 2 && dialogue.attempts[1].state === 'completed', 'dialogue-continued', 60_000);
    requireJourney(continued.attempts[0].state === 'stopped' && continued.attempts[1].kind === 'continue' &&
      continued.attempts[1].heading === '第 2 次 · 继续回答' && continued.attempts[1].label === '回答完成' &&
      JSON.stringify(continued.attempts[1].fragments.slice(0, 2)) === JSON.stringify(stopped.attempts[0].fragments) &&
      continued.attempts[1].fragments.length > 2 && continued.attempts[1].incomplete === null,
      'dialogue-continued-from-kept-fragments', continued);

    at('dialogue-regenerate');
    // 重新回答 is a new attempt linked to the one before, asking the same question about the same words again (DIALOG-014).
    await writeAnswerHold(99);
    await dialogueAction(renderer, 'regenerate', 'dialogue-regenerate');
    const regenerated = await waitForDialogue(renderer, (dialogue) => dialogue.attempts.length === 3 && dialogue.attempts[2].state === 'completed', 'dialogue-regenerated', 60_000);
    requireJourney(regenerated.attempts[0].state === 'stopped' && JSON.stringify(regenerated.attempts[0].fragments) === JSON.stringify([ANSWER_FIRST, ANSWER_SECOND]) &&
      regenerated.attempts[2].kind === 'regenerate' && regenerated.attempts[2].heading === '第 3 次 · 重新回答' && regenerated.attempts[2].label === '回答完成' &&
      JSON.stringify(regenerated.attempts[2].fragments) === JSON.stringify([ANSWER_FIRST, ANSWER_SECOND, ANSWER_TAIL]) && regenerated.attempts[2].incomplete === null &&
      JSON.stringify(regenerated.actions) === JSON.stringify([['convert', '直接', 'enabled'], ['convert-edit', '编辑后', 'enabled'], ['regenerate', '重新回答', 'enabled']]), 'dialogue-regenerated-words', regenerated);
    const attempts = await renderer.evaluate(`window.ai7.inspectDialogue({ dialogueId: ${JSON.stringify(dialogueId)}, afterFragment: 0 }).then((dialogue) => dialogue.attempts.map((attempt) => [attempt.ordinal, attempt.kind, attempt.state, attempt.source]))`);
    requireJourney(JSON.stringify(attempts) === JSON.stringify([[1, 'ask', 'stopped', 'ledger'], [2, 'continue', 'completed', 'ledger'], [3, 'regenerate', 'completed', 'ledger']]), 'dialogue-attempts-linked', attempts);

    for (const [width, height] of [[1280, 800], [1008, 681]]) {
      await renderer.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await assertRenderer(renderer, `(() => { const attempts = [...document.querySelectorAll('#task-drawer .dialogue-attempt')]; const latest = attempts.at(-1); const form = document.querySelector('#task-drawer .dialogue-follow-up'); return attempts.slice(0,-1).every(attempt => !attempt.open) && latest.open && form.getBoundingClientRect().top >= latest.getBoundingClientRect().bottom && getComputedStyle(form).position === 'static'; })()`, 'dialogue-follow-up-after-latest');
    }
    await renderer.send('Emulation.clearDeviceMetricsOverride');

    at('dialogue-panel-answer');
    // In 最近完成 the card says 已回答 and offers 回答 and 打开对话 (TASK-044); 回答 shows the latest answer in the window.
    await clickSelector(renderer, '#task-drawer [data-task-drawer-control="tasks"]', 'dialogue-to-panel');
    const answeredPanel = await waitForPanel(renderer, (panel) => cardsOf(panel, 'recent')[0]?.state === 'dialogue-answered', 'dialogue-answered-card');
    requireJourney(JSON.stringify(cardsOf(answeredPanel, 'recent')[0].actions) === JSON.stringify([['result', '查看结果', 'enabled'], ['again', '重新回答', 'enabled']]) &&
      cardsOf(answeredPanel, 'recent')[0].pill === '已回答', 'dialogue-answered-card-words', answeredPanel);
    await cardAction(renderer, 'dialogue-answered', 'answer', 'dialogue-answer-open');
    await waitFor(renderer, `(() => { const win = document.querySelector('.task-result-window'); return win?.dataset.taskResult === 'ready' && win.dataset.taskResultKind === 'dialogue' && win.querySelector('.task-result-dialogue-answer')?.textContent === ${JSON.stringify(ANSWER_FIRST + ANSWER_SECOND + ANSWER_TAIL)} && win.querySelector('[data-dialogue-state]')?.textContent === '回答完成'; })()`, 'dialogue-answer-window', 30_000);
    await clickSelector(renderer, '.task-result-window [data-task-result-action="close"]', 'dialogue-answer-close');
    await waitForPanel(renderer, (panel) => panel.state === 'ready', 'dialogue-answer-closed');

    at('j14-dialogue-keyboard');
    // Without a pointer: Enter on the card's 打开对话 opens the dialogue at its title, Tab reaches its actions with visible
    // focus, and Escape closes the slot.
    await assertRenderer(renderer, `(() => { const open = document.querySelector('#task-drawer .task-overview-card[data-task-state="dialogue-answered"]'); if (!(open instanceof HTMLElement)) return false; open.focus(); return document.activeElement === open; })()`, 'dialogue-keyboard-focus');
    await pressEnter(renderer);
    await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskDrawerView === 'dialogue' && document.activeElement === document.querySelector('#task-drawer-title') && document.querySelector('#task-drawer .dialogue')?.dataset.dialogue === 'ready'`, 'dialogue-keyboard-open', 10_000);
    let reached = false;
    for (let presses = 0; presses < 24 && !reached; presses += 1) {
      await pressTab(renderer);
      if (await renderer.evaluate(`document.activeElement?.matches('#task-drawer .dialogue-convert-menu > summary') === true`)) await pressEnter(renderer);
      reached = await renderer.evaluate(`document.activeElement?.matches('#task-drawer .dialogue-actions [data-dialogue-action]:focus-visible') === true`);
    }
    requireJourney(reached, 'dialogue-keyboard-actions');
    await pressEscape(renderer);
    await pressEscape(renderer);
    await waitFor(renderer, `document.querySelector('#task-drawer')?.hidden === true`, 'dialogue-keyboard-closed', 10_000);

    at('j14-dialogue-zoom-200-reflow');
    // At 200% the dialogue — its words, each attempt and its actions — reflows into the slot without sideways scroll.
    await openPanel(renderer, 'dialogue-reflow');
    await cardAction(renderer, 'dialogue-answered', 'next', 'dialogue-reflow-open');
    await waitForDialogue(renderer, (dialogue) => dialogue.state === 'ready' && dialogue.attempts.length === 3, 'dialogue-reflow-ready');
    await renderer.send('Emulation.setDeviceMetricsOverride', { width: 640, height: 800, deviceScaleFactor: 2, mobile: false });
    await renderer.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
    await waitFor(renderer, `(() => { const root = document.documentElement; const parts = [...document.querySelectorAll('#task-drawer .dialogue, #task-drawer .dialogue-attempt, #task-drawer .dialogue-actions, #task-drawer .dialogue-context')]; return parts.length >= 5 && parts.every((part) => part.scrollWidth <= part.clientWidth + 2) && root.scrollWidth <= root.clientWidth + 2; })()`, 'dialogue-reflow-at-200', 10_000);
    await renderer.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
    await renderer.send('Emulation.clearDeviceMetricsOverride');

    at('j14-dialogue-forced-colors');
    // Without colour each answer keeps its left rule — heavier once incomplete — and its state in words.
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] });
    await assertRenderer(renderer, `(() => { if (!matchMedia('(forced-colors: active)').matches) return false; const [first, second] = document.querySelectorAll('#task-drawer .dialogue-attempt'); if (!(first instanceof HTMLElement) || !(second instanceof HTMLElement)) return false; const width = (node) => parseFloat(getComputedStyle(node).borderLeftWidth); return getComputedStyle(first).borderLeftStyle === 'solid' && width(first) > width(second) && width(second) >= 2 && first.querySelector('[data-dialogue-state-label]')?.textContent === '回答已停止 · 内容不完整'; })()`, 'dialogue-without-colour');
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'none' }] });
    const dialogueBefore = await renderer.evaluate(`window.ai7.inspectDialogue({ dialogueId: ${JSON.stringify(dialogueId)}, afterFragment: 0 }).then((dialogue) => JSON.stringify(dialogue))`);
    await clickSelector(renderer, '#task-drawer [data-task-drawer-control="close"]', 'dialogue-before-restart-close');

    at('restart-keeps-tasks');
    // A restart moves nothing the panel shows: the same Tasks in the same groups, and 查看结果 still opens the result.
    const tasksBefore = await renderer.evaluate(`window.ai7.inspectBookTasks().then((tasks) => JSON.stringify(tasks))`);
    await closeOwnedBrowser();
    cancellation.throwIfRequested();
    await launchForCleanup();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]')`, 'restart-ready');
    await openManuscriptOf(renderer, bookId, 'restart');
    await openPanel(renderer, 'restart');
    const tasksAfter = await renderer.evaluate(`window.ai7.inspectBookTasks().then((tasks) => JSON.stringify(tasks))`);
    requireJourney(typeof tasksBefore === 'string' && tasksAfter === tasksBefore, 'restart-tasks-unmoved');
    await waitForPanel(renderer, (panel) => statesOf(panel, 'recent').join() === 'dialogue-answered,analysis-cancelled,analysis-completed', 'restart-panel');
    await cardAction(renderer, 'analysis-completed', 'result', 'restart-result-open');
    await waitFor(renderer, `document.querySelector('.task-result-window')?.dataset.taskResult === 'ready' && document.querySelectorAll('.task-result-window li[data-task-result-unit]').length === ${SAMPLE1_UNITS}`, 'restart-result', 30_000);
    await clickSelector(renderer, '.task-result-window [data-task-result-action="close"]', 'restart-result-close');

    at('dialogue-history-recovered');
    // After the restart the dialogue is joined again from its records to the Harness Session Ledger, the DSH Session log
    // under the Agent Data Root: both attempts, every fragment and each state exactly as before. AI7's own store holds no
    // copy of the question or of any answer; the ledger's files hold them.
    const dialogueAfter = await renderer.evaluate(`window.ai7.inspectDialogue({ dialogueId: ${JSON.stringify(dialogueId)}, afterFragment: 0 }).then((dialogue) => JSON.stringify(dialogue))`);
    requireJourney(typeof dialogueBefore === 'string' && dialogueAfter === dialogueBefore, 'dialogue-history-unmoved');
    await cardAction(renderer, 'dialogue-answered', 'next', 'dialogue-recovered-open');
    const recoveredDialogue = await waitForDialogue(renderer, (dialogue) => dialogue.state === 'ready' && dialogue.attempts.length === 3, 'dialogue-recovered');
    const shape = (dialogue) => JSON.stringify([dialogue.question, dialogue.selection, dialogue.attempts.map((attempt) => [attempt.kind, attempt.state, attempt.label, attempt.fragments, attempt.incomplete])]);
    requireJourney(shape(recoveredDialogue) === shape(regenerated), 'dialogue-recovered-words', recoveredDialogue);
    const storeBytes = [];
    for (const name of ['ai7.sqlite', 'ai7.sqlite-wal']) {
      const path = resolve(dataRoot, 'store', name);
      if (existsSync(path)) storeBytes.push(await readFile(path));
    }
    requireJourney(storeBytes.length >= 1 && [DIALOGUE_QUESTION, ANSWER_FIRST, ANSWER_SECOND, ANSWER_TAIL].every((words) => storeBytes.every((bytes) => !bytes.includes(Buffer.from(words, 'utf8')))), 'dialogue-no-transcript-copy');
    const ledgerFiles = (await readdir(resolve(dataRoot, 'harness-sessions'))).filter((name) => name.endsWith('.jsonl'));
    requireJourney(ledgerFiles.length === 3, 'dialogue-ledger-sessions', ledgerFiles);
    const ledgerText = (await Promise.all(ledgerFiles.map((name) => readFile(resolve(dataRoot, 'harness-sessions', name), 'utf8')))).join('\n');
    requireJourney(ledgerText.includes(DIALOGUE_QUESTION) && ledgerText.includes(ANSWER_TAIL.slice(-12)), 'dialogue-ledger-holds-history');

    // W23-S5: continue directly in the drawer, retaining each question and the earlier answers.
    for (let follow = 0; follow < 2; follow += 1) {
      await assertRenderer(renderer, `(() => { const input = document.querySelector('#task-drawer [data-dialogue-follow-up]'); if (!(input instanceof HTMLTextAreaElement) || input.disabled) return false; input.value = ${JSON.stringify(DIALOGUE_QUESTION)}; return true; })()`, 'dialogue-follow-up-input');
      await clickSelector(renderer, '#task-drawer [data-dialogue-action="follow-up"]', 'dialogue-follow-up-send');
      await waitForDialogue(renderer, (dialogue) => dialogue.attempts.length === 4 + follow && dialogue.attempts.at(-1).state === 'completed', 'dialogue-follow-up-completed', 60_000);
    }
    const followUpHistory = await renderer.evaluate(`window.ai7.inspectDialogue({ dialogueId: ${JSON.stringify(dialogueId)}, afterFragment: 0 })`);
    requireJourney(followUpHistory.attempts.slice(-2).every((attempt) => attempt.question === DIALOGUE_QUESTION), 'dialogue-follow-up-history');

    at('dialogue-convert');
    // 转为修改建议 on the completed answer (DIALOG-016): a 修改建议 on the selected words, from AI7 and the dialogue Task, which
    // the editor still decides; the manuscript is exactly as it was.
    // 编辑后转为修改建议… keeps the editable form (Issue #1410 item 10); 转为修改建议 alone converts the answer's words at once.
    await dialogueAction(renderer, 'convert-edit', 'dialogue-convert-open');
    await waitFor(renderer, `(() => { const form = document.querySelector('#task-drawer .dialogue-convert'); const proposed = form?.querySelector('textarea[name="proposedText"]'); const rationale = form?.querySelector('textarea[name="rationale"]'); return proposed instanceof HTMLTextAreaElement && document.activeElement === proposed && proposed.value.trim().length > 0 && rationale?.value === '' && form.querySelector('.editorial-mark-quote')?.textContent === ${JSON.stringify(selectedWords)}; })()`, 'dialogue-convert-form', 10_000);
    // An Escape that ends an input method's composition in the form closes neither the form nor the side slot (J-14).
    await assertRenderer(renderer, `(async () => { const form = document.querySelector('#task-drawer .dialogue-convert'); const proposed = form?.querySelector('textarea[name="proposedText"]'); if (!(proposed instanceof HTMLTextAreaElement)) return false; proposed.dispatchEvent(new CompositionEvent('compositionstart', { data: '平缓', bubbles: true })); proposed.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', isComposing: true, bubbles: true, cancelable: true })); proposed.dispatchEvent(new CompositionEvent('compositionend', { data: '平缓', bubbles: true })); await new Promise((resolve) => setTimeout(resolve, 100)); return form.isConnected && document.querySelector('#task-drawer')?.hidden === false && document.querySelector('#task-drawer')?.dataset.taskDrawerView === 'dialogue'; })()`, 'dialogue-convert-ime-escape');
    await assertRenderer(renderer, `(() => { const proposed = document.querySelector('#task-drawer .dialogue-convert textarea[name="proposedText"]'); proposed.value = ${JSON.stringify(DIALOGUE_PROPOSAL)}; proposed.dispatchEvent(new Event('input', { bubbles: true })); return proposed.value === ${JSON.stringify(DIALOGUE_PROPOSAL)}; })()`, 'dialogue-convert-write');
    await clickSelector(renderer, '#task-drawer .dialogue-convert [data-dialogue-action="convert-submit"]', 'dialogue-convert-submit');
    await waitFor(renderer, `(() => { const card = document.querySelector('.editorial-mark-layer [data-mark-card]'); return card instanceof HTMLElement && card.dataset.markKind === 'change-suggestion' && (card.querySelector('.editorial-mark-source')?.textContent ?? '').startsWith('AI7 本地检查 · ') && (card.querySelector('.editorial-mark-source')?.textContent ?? '').includes('任务「对话回答」'); })()`, 'dialogue-converted-card', 60_000);
    const converted = await renderer.evaluate(`window.ai7.inspectDialogue({ dialogueId: ${JSON.stringify(dialogueId)}, afterFragment: 0 })`);
    const convertedAttempt = converted?.attempts?.at(-1);
    const markId = convertedAttempt?.convertedMarkIds?.[0] ?? null;
    requireJourney(UUID_PATTERN.test(markId ?? '') && convertedAttempt.attemptId === followUpHistory.attempts.at(-1).attemptId &&
      convertedAttempt.convertedMarkIds.length === 1 && converted.attempts.slice(0, -1).every((attempt) => attempt.convertedMarkIds.length === 0), 'dialogue-conversion-recorded', converted);
    const markCard = await renderer.evaluate(`window.ai7.getEditorialMarkCard({ manuscriptId: ${JSON.stringify(recorded.manuscriptId)}, branchId: ${JSON.stringify(recorded.branchId)}, markId: ${JSON.stringify(markId)} })`);
    requireJourney(markCard?.kind === 'change-suggestion' && markCard.source?.kind === 'ai7' && markCard.source.origin === 'task' && markCard.source.label === '对话回答' &&
      markCard.source.taskId === dialogueId && markCard.suggestion?.currentText === selectedWords && markCard.suggestion.proposedText === DIALOGUE_PROPOSAL &&
      markCard.suggestion.decision === null && markCard.suggestion.application === null, 'dialogue-mark', markCard);
    requireJourney((await workingDigest()) === digestBefore, 'dialogue-manuscript-unchanged');
    await waitForDialogue(renderer, (dialogue) => dialogue.attempts.at(-1)?.converted === '已从这次回答新建 1 条修改建议。', 'dialogue-converted-line');

    at('dialogue-retrieval-anchors');
    // #893: the authored fixture explicitly asks the real registered local tools for a candidate and Exact Fetch.
    // Only anchors cross this assertion boundary; no manuscript words enter a fixture or diagnostic.
    await assertRenderer(renderer, MARK_HELPERS, 'dialogue-retrieval-helpers');
    await clickSelector(renderer, '#task-drawer [data-task-drawer-control="close"]', 'dialogue-retrieval-close');
    await openSelectionMenu(renderer, askBlock, 2, 22, 'dialogue-retrieval-menu');
    await assertRenderer(renderer, `(() => { window.__j16.item('ask-on-selection')?.click(); return true; })()`, 'dialogue-retrieval-choose');
    await waitFor(renderer, `window.__j16.composer()?.dataset.markComposer === 'ask-about-selection'`, 'dialogue-retrieval-composer');
    await assertRenderer(renderer, `(() => { const input = window.__j16.composer()?.querySelector('[data-mark-field="question"]'); if (!(input instanceof HTMLTextAreaElement)) return false; input.value = '找到书中哪里有相近的文字？'; input.dispatchEvent(new Event('input', { bubbles: true })); return window.__j16.act('submit'); })()`, 'dialogue-retrieval-submit');
    await waitFor(renderer, `document.querySelector('#task-drawer .dialogue [data-dialogue-retrieval-anchor]') instanceof HTMLButtonElement`, 'dialogue-retrieval-anchor-visible', 60_000);
    const retrievalDialogue = await renderer.evaluate(`(() => { const dialogueId = document.querySelector('#task-drawer .dialogue')?.dataset.dialogueId; return window.ai7.inspectDialogue({ dialogueId, afterFragment: 0 }); })()`);
    requireJourney(retrievalDialogue?.attempts[0]?.state === 'completed' && retrievalDialogue.anchors?.length === 1 &&
      retrievalDialogue.anchors[0].sourceKind === 'manuscript' && retrievalDialogue.anchors[0].anchor.blockId === askBlock &&
      retrievalDialogue.anchors[0].anchor.end > retrievalDialogue.anchors[0].anchor.start && retrievalDialogue.retrievalWarning === null,
      'dialogue-retrieval-exact-anchor');
    at('dialogue-numbered-citation');
    await waitFor(renderer, `document.querySelector('#task-drawer .dialogue-citation')?.textContent === '〔1〕'`, 'dialogue-numbered-citation-visible');
    await pointerClick(renderer, waitFor, '#task-drawer .dialogue-citation', 'dialogue-numbered-citation-jump');
    // The jump lands the caret at the start of the cited paragraph and gives the editor focus; the pressed citation held focus until then.
    await waitFor(renderer, `(() => { const block = document.querySelector('[data-testid="manuscript-editor"] [data-block-id="${askBlock}"]'); const selection = getSelection(); return block !== null && document.activeElement?.closest('[data-testid="manuscript-editor"]') !== null && selection?.anchorNode != null && block.contains(selection.anchorNode) && selection.isCollapsed; })()`, 'dialogue-retrieval-jumped');

    // ---- 就这段发起任务… (Issue #423, plan slice S77b; TASK-001 to 004, TASK-044, TASK-046) -------------------------------
    at('selection-task-menu');
    // The paragraph is one the latest analysis anchors a lead on; the current model-backed review reads its unit and freezes
    // the baseline source for one cross-chapter synthesis. ②A's 回到稿件范围 brings it into the window.
    await assertRenderer(renderer, `(() => { document.querySelector('#task-drawer [data-task-drawer-control="close"]')?.click(); return true; })()`, 'selection-task-drawer-close');
    await waitFor(renderer, `document.querySelector('#task-drawer')?.hidden === true`, 'selection-task-drawer-closed');
    const leadAnchors = await renderer.evaluate(`window.ai7.inspectBaselineAnalysis().then(async (analysis) => { const revision = analysis.resultSetRevision; if (revision === null) return []; const first = (ranges) => ranges?.[0]?.blockId ?? null; const anchors = [...revision.conflicts.map((conflict) => first(conflict.sourceRanges)), ...revision.crossUnitFindings.map((finding) => first(finding.sides.flatMap((side) => side.sourceRanges))), ...[...revision.sections.flatMap((section) => section.unresolved), ...revision.synthesis.unresolved].map((item) => first(item.sourceRanges))].filter((blockId) => blockId !== null); const units = []; if (analysis.taskIntent !== null) { let afterOrdinal = 0; do { const page = await window.ai7.getCoverageManifestUnits({ taskIntentId: analysis.taskIntent.taskIntentId, afterOrdinal }); if (page.manifestDigest !== analysis.coverageManifest?.digest) throw new Error('coverage-manifest-page-digest'); units.push(...page.units); afterOrdinal = page.next; } while (afterOrdinal !== null); } return [...new Set(anchors)].map((blockId) => ({ blockId, unit: units.find((unit) => unit.blockIds.includes(blockId))?.ordinal ?? null })).filter((anchor) => anchor.unit !== null); })`);
    requireJourney(Array.isArray(leadAnchors) && leadAnchors.length > 0, 'selection-task-lead-anchors', leadAnchors);
    let taskBlock = null;
    for (const anchor of leadAnchors.slice(0, 6)) {
      await sidebarNavigate(renderer, SIDEBAR.section('analysis'), 'selection-task-analysis-open');
      await waitFor(renderer, `document.querySelector('[data-screen="book-analysis"] .baseline-analysis-card')`, 'selection-task-analysis-screen', 60_000);
      await waitFor(renderer, `document.querySelector('[data-screen="book-analysis"] button[data-analysis-tab="chapters"]') instanceof HTMLButtonElement`, 'selection-task-analysis-chapters-ready', 60_000);
      await clickSelector(renderer, '[data-screen="book-analysis"] button[data-analysis-tab="chapters"]', 'selection-task-analysis-chapters');
      await waitFor(renderer, `document.querySelector('[data-screen="book-analysis"] li.analysis-unit[data-analysis-unit="${anchor.unit}"] [data-analysis-action="return-to-range"]') instanceof HTMLButtonElement`, 'selection-task-analysis-return-ready', 60_000);
      await clickSelector(renderer, `[data-screen="book-analysis"] li.analysis-unit[data-analysis-unit="${anchor.unit}"] [data-analysis-action="return-to-range"]`, 'selection-task-analysis-return');
      await waitFor(renderer, `document.querySelector('[data-screen="editor"] .ProseMirror [data-block-id]') !== null`, 'selection-task-editor', 60_000);
      await assertRenderer(renderer, MARK_HELPERS, 'selection-task-helpers');
      // Any block of the manuscript will do — a heading as well as a paragraph — once it holds a few single-unit characters.
      const fits = await renderer.evaluate(`(() => { const node = window.__j16.block(${JSON.stringify(anchor.blockId)}); if (!(node instanceof HTMLElement)) return false; const head = (node.textContent ?? '').slice(0, 10); return head.length >= 4 && Array.from(new Intl.Segmenter('zh-CN', { granularity: 'grapheme' }).segment(head)).length === head.length; })()`);
      if (fits) {
        taskBlock = anchor.blockId;
        break;
      }
    }
    requireJourney(/^blk_[0-9a-f]{24}$/.test(taskBlock ?? ''), 'selection-task-block', leadAnchors);
    const taskWords = await renderer.evaluate(`(window.__j16.block(${JSON.stringify(taskBlock)})?.textContent ?? '').slice(0, 10)`);
    requireJourney(typeof taskWords === 'string' && taskWords.length >= 4, 'selection-task-words');
    const wordsTo = taskWords.length;
    const paragraphText = () => renderer.evaluate(`window.__j16.block(${JSON.stringify(taskBlock)})?.textContent ?? null`);
    const paragraphBefore = await paragraphText();
    const windowLoads = () => renderer.evaluate(`document.querySelector('[data-screen="editor"] [data-window-loads]')?.dataset.windowLoads ?? ''`);
    // I-1b: three explained AI entries; 就这段发起任务 keeps the existing selection task composer and its saved-procedure route.
    await openSelectionMenu(renderer, taskBlock, 0, wordsTo, 'selection-task-open-menu');
    await assertRenderer(renderer, `(() => { const item = window.__j16.item('task-on-selection'); const polish = window.__j16.item('preset-polish'); return item instanceof HTMLButtonElement && !item.disabled && item.textContent.startsWith('就这段发起任务') && polish === null && window.__j16.item('scoped-ai-edit')?.disabled === false && window.__j16.item('preset-names') === null && window.__j16.item('preset-continuity') === null && window.__j16.menu().querySelectorAll('[aria-label="AI7 任务"] .menu-caption small').length === 3; })()`, 'selection-task-menu-items');
    await waitFor(renderer, `window.__j16.menu().querySelectorAll('[data-mark-action^="procedure:"]').length === 0 && window.__j16.item('task-on-selection') instanceof HTMLButtonElement`, 'selection-task-menu-procedures-none', 15_000);
    // Stage 4/5 rework R5: the three AI entries are in view as the menu opens. The menu keeps its own height (the window less
    // 16 px, not the shared 320 px cap), nothing was scrolled, and each entry lies inside the window and the menu's visible box,
    // topmost at its centre.
    const aiEntry = (action) => `.editorial-mark-menu-layer [data-mark-menu] [data-mark-action="${action}"]`;
    await assertRenderer(renderer, `(() => { const menu = window.__j16.menu(); return menu.scrollTop === 0 && Math.abs(Number.parseFloat(getComputedStyle(menu).maxHeight) - (innerHeight - 16)) < 1; })()`, 'selection-task-menu-own-height');
    for (const action of ['scoped-ai-edit', 'task-on-selection', 'ask-on-selection']) await assertReachable(renderer, waitFor, requireJourney, aiEntry(action), `selection-task-menu-${action}`);
    // R4: pressed with the pointer, the entry opens the draft that carries the entry's own words as its title, with 审阅 chosen.
    const entryWords = await renderer.evaluate(`window.__j16.item('task-on-selection')?.querySelector('.menu-caption > span')?.textContent ?? null`);
    await pressReachable(renderer, waitFor, requireJourney, aiEntry('task-on-selection'), 'selection-task-choose');
    // Synchronized delta (Issue #423, slice 7a): 就这段发起任务… hands the words to the Context-bound Task Composer in the side slot;
    // its 按现成工序准备… closes it and opens the composer below the paragraph that prepares one of the house's 工序 at once.
    await waitFor(renderer, PROCEDURES_ROUTE, 'selection-task-composer-slot', 30_000);
    const entryDraft = await renderer.evaluate(`(() => { const composer = document.querySelector('#task-drawer .task-composer'); return { title: composer?.querySelector('.task-composer-title')?.textContent ?? null, review: composer?.querySelector('[data-task-composer-field="outcome-review"]')?.checked ?? null }; })()`);
    requireJourney(entryWords === '就这段发起任务' && entryDraft.title === entryWords && entryDraft.review === true, 'selection-task-entry-names-draft', { entryWords, ...entryDraft });
    await clickSelector(renderer, '#task-drawer .task-composer [data-task-composer-action="procedures"]', 'selection-task-procedures');

    at('selection-task-composer');
    // The composer is anchored to the paragraph and holds only it: the selected words, the Book, the revision and journal position
    // it stands at, how much is selected and where (TASK-002), the Tasks that read a range now, and what is handed over.
    await waitFor(renderer, `window.__j16.composer()?.dataset.markComposer === 'task-on-selection'`, 'selection-task-composer-open', 30_000);
    const composer = await renderer.evaluate(`(() => { const composer = window.__j16.composer(); const select = composer?.querySelector('select[data-mark-field="procedure"]'); return composer === null || !(select instanceof HTMLSelectElement) ? null : { label: composer.getAttribute('aria-label'), quote: composer.querySelector('.editorial-mark-quote')?.textContent ?? null, field: select.closest('label')?.firstElementChild?.textContent ?? null, hint: select.closest('label')?.querySelector('small')?.textContent ?? null, options: Array.from(select.options).map((option) => [option.value, option.textContent]), chosen: select.value, note: composer.querySelector('[data-mark-form-note]')?.textContent ?? null, submit: composer.querySelector('[data-mark-action="submit"]')?.textContent ?? null }; })()`);
    const context = /^《(.+)》 · 修订版 (r\d+) · 修订日志序号 (\d+) · 已选 (\d+) 字 · 第 (\d+) 段$/u.exec(composer?.hint ?? '');
    const position = context?.[5] ?? null;
    const offered = new Map(composer?.options ?? []);
    requireJourney(composer?.label === '就这段发起任务' && composer.quote === taskWords && composer.field === '工序' && context !== null && context[1] === BOOK.title && Number(context[4]) === wordsTo &&
      // Issue #1410 item 17: the first offered Task is chosen, and the button says 开始任务.
      composer.chosen !== '' && composer.chosen === composer.options[1]?.[0] && offered.get('') === '请选择' && offered.get('reanalyze-range') === '重新分析这段' &&
      offered.get('review:plot-consistency') === '审阅这段 · 「情节逻辑与前后一致」' &&
      // #1401: a first 事实核查 may read just this selection, so it is offered beside the other range reviews.
      offered.get('review:factual-review') === '审阅这段 · 「事实核查」' && composer.submit === '开始任务' &&
      composer.note === '任务只针对所选段落，按包含它的部分读取并在计划中列明；审阅只在该段标出发现，可直接开始或查看计划。',
    'selection-task-composer-words', composer);

    at('selection-task-review-prepare');
    // 审阅这段 · 「情节逻辑与前后一致」: 准备任务 prepares a 审阅 of 当前选区 — that one paragraph, kept by its identity — and its plan
    // opens in the side slot beside the manuscript, which is unchanged; the composer closes.
    await assertRenderer(renderer, `(() => { const select = window.__j16.composer()?.querySelector('select[data-mark-field="procedure"]'); if (!(select instanceof HTMLSelectElement)) return false; select.value = 'review:plot-consistency'; select.dispatchEvent(new Event('change', { bubbles: true })); return select.value === 'review:plot-consistency'; })()`, 'selection-task-review-choose');
    await assertRenderer(renderer, `window.__j16.act('submit')`, 'selection-task-review-submit');
    await waitFor(renderer, `window.__j16.composer() === null && window.ai7.inspectReviewWorkspace({reviewRunId:null}).then((page)=>page.run?.state==='settled')`, 'selection-task-review-direct', 120_000);
    const selectionRun = await renderer.evaluate(`window.ai7.inspectReviewWorkspace({ reviewRunId: null }).then((workspace) => workspace.run === null ? null : { reviewRunId: workspace.run.reviewRunId, state: workspace.run.state, scope: workspace.run.scope, categories: workspace.run.categories.map((category) => category.categoryId), modelPlans: workspace.run.categories.every((category) => category.taskIntentId !== null && /^[a-f0-9]{64}$/.test(category.planEnvelopeDigest ?? '')) })`);
    requireJourney(UUID_PATTERN.test(selectionRun?.reviewRunId ?? '') && selectionRun.state === 'settled' && selectionRun.modelPlans === true && JSON.stringify(selectionRun.categories) === JSON.stringify(['plot-consistency']) &&
      selectionRun.scope?.kind === 'selection' && selectionRun.scope.label === `当前选区 · 段落 ${position}–${position}` &&
      selectionRun.scope.selectedRange?.startPosition === Number(position) && selectionRun.scope.selectedRange.endPosition === Number(position) &&
      selectionRun.scope.selection?.fromBlockId === taskBlock && selectionRun.scope.selection.toBlockId === taskBlock,
    'selection-task-review-recorded', selectionRun);
    requireJourney((await paragraphText()) === paragraphBefore, 'selection-task-manuscript-unchanged');
    // Direct start follows the settled marks in place, before any task-card jump could reload them.
    await waitFor(renderer, `document.querySelector(${JSON.stringify(`[data-screen="editor"] [data-block-id="${taskBlock}"] .editorial-mark[data-mark-source="ai7"]`)}) !== null`, 'selection-task-direct-marks-visible', 60_000);

    at('selection-task-review-card');
    await openPanel(renderer, 'selection-task-review-panel');
    const selectionPanel = await waitForPanel(renderer, (panel) => statesOf(panel, 'recent').includes('review-completed'), 'selection-task-review-finished');
    const selectionCard = cardsOf(selectionPanel, 'recent').find((card) => card.state === 'review-completed');
    requireJourney(selectionCard.title === '审阅 · 第 1 次 · 所选段落', 'selection-task-review-card-words', selectionCard);

    at('selection-task-jump');
    // 跳到所选文字 (S77 deferred item d): with the caret put on the window's first paragraph, the card's jump moves it to the paragraph
    // the Task was started on — the panel stays beside the text.
    const awayBlock = await renderer.evaluate(`Array.from(document.querySelectorAll('[data-testid="manuscript-editor"] > [data-block-id]')).find((node) => (node.textContent ?? '').length > 0 && node.dataset.blockId !== ${JSON.stringify(taskBlock)})?.dataset.blockId ?? null`);
    requireJourney(/^blk_[0-9a-f]{24}$/.test(awayBlock ?? ''), 'selection-task-jump-away-block');
    await assertRenderer(renderer, `window.__j16.place(${JSON.stringify(awayBlock)}, 0, 0)`, 'selection-task-jump-caret-away');
    await cardAction(renderer, 'review-completed', 'jump', 'selection-task-jump-click');
    await waitFor(renderer, `(() => { const anchor = getSelection()?.anchorNode ?? null; const block = document.querySelector(${JSON.stringify(`[data-testid="manuscript-editor"] [data-block-id="${taskBlock}"]`)}); return block !== null && anchor !== null && block.contains(anchor) && document.querySelector('#task-drawer')?.dataset.taskDrawerView === 'panel'; })()`, 'selection-task-jumped', 30_000);

    at('selection-task-review-run');
    const reviewedPanel = await waitForPanel(renderer, (panel) => cardsOf(panel, 'recent')[0]?.state === 'review-completed', 'selection-task-review-completed', 60_000);
    const reviewedCard = cardsOf(reviewedPanel, 'recent')[0];
    requireJourney(reviewedCard.title === '审阅 · 第 1 次 · 所选段落' && JSON.stringify(reviewedCard.actions) === JSON.stringify([['result', '查看结果', 'enabled'], ['redo', '重新开始…', 'enabled'], ['jump', '跳到所选文字', 'enabled']]), 'selection-task-review-completed-words', reviewedCard);
    const reviewedFindings = await renderer.evaluate(`window.ai7.inspectReviewWorkspace({ reviewRunId: ${JSON.stringify(selectionRun.reviewRunId)} }).then((workspace) => workspace.run.findings.map((finding) => [finding.blockId, finding.markId !== null]))`);
    requireJourney(Array.isArray(reviewedFindings) && reviewedFindings.length > 0 && reviewedFindings.every(([blockId, marked]) => blockId === taskBlock && marked), 'selection-task-review-in-paragraph', reviewedFindings);
    await clickSelector(renderer, '#task-drawer [data-task-drawer-control="close"]', 'selection-task-review-close');
    // The manuscript on screen reads its window again in place once the 审阅 settles (review P2-6): the lead's mark is on the
    // paragraph the editor started from, without leaving it, and the editor names that load.
    await waitFor(renderer, `document.querySelector('#task-drawer')?.hidden === true && document.querySelector(${JSON.stringify(`[data-screen="editor"] [data-block-id="${taskBlock}"] .editorial-mark[data-mark-source="ai7"]`)}) !== null`, 'selection-task-lead-marked', 60_000);
    await assertRenderer(renderer, MARK_HELPERS, 'selection-task-mark-helpers');

    at('selection-task-from-mark');
    // From the lead's own 批注: its menu's 就这段发起任务… selects the marked words and opens the same composer, quoting them. While
    // the composer is open nothing pages or reloads it away: it is still there a moment later, and every window load the editor
    // took meanwhile is named in its `data-window-loads`.
    const markWords = await renderer.evaluate(`document.querySelector(${JSON.stringify(`[data-screen="editor"] [data-block-id="${taskBlock}"] .editorial-mark[data-mark-source="ai7"]`)})?.textContent ?? null`);
    requireJourney(typeof markWords === 'string' && markWords.length > 0, 'selection-task-mark-words');
    let markMenu = false;
    for (let attempt = 0; attempt < 20 && !markMenu; attempt += 1) {
      await assertRenderer(renderer, `window.__j16.place(${JSON.stringify(taskBlock)}, 0, 0)`, 'selection-task-mark-caret');
      await new Promise((resolveWait) => setTimeout(resolveWait, 80));
      await assertRenderer(renderer, `window.__j16.rightClick(document.querySelector(${JSON.stringify(`[data-screen="editor"] [data-block-id="${taskBlock}"] .editorial-mark[data-mark-source="ai7"]`)}))`, 'selection-task-mark-right-click');
      markMenu = await renderer.evaluate(`(() => { const menu = window.__j16.menu(); return menu !== null && menu.dataset.markMenu !== 'selection' && window.__j16.item('task-on-selection') instanceof HTMLButtonElement && !window.__j16.item('task-on-selection').disabled; })()`);
      if (!markMenu) {
        await pressEscape(renderer);
        await new Promise((resolveWait) => setTimeout(resolveWait, 120));
      }
    }
    requireJourney(markMenu, 'selection-task-mark-menu');
    await assertRenderer(renderer, `(() => { window.__j16.item('task-on-selection').click(); return true; })()`, 'selection-task-mark-choose');
    // Synchronized delta (Issue #423, slice 7a): the marked words go to the Context-bound Task Composer first.
    await waitFor(renderer, PROCEDURES_ROUTE, 'selection-task-mark-composer-slot', 30_000);
    await clickSelector(renderer, '#task-drawer .task-composer [data-task-composer-action="procedures"]', 'selection-task-mark-procedures');
    await waitFor(renderer, `window.__j16.composer()?.dataset.markComposer === 'task-on-selection' && window.__j16.composer().querySelector('.editorial-mark-quote')?.textContent === ${JSON.stringify(markWords)}`, 'selection-task-mark-composer', 30_000);
    // With 重新分析这段 chosen, a real window load — 全稿位置 asked for the window the editor is on — keeps the composer below its
    // paragraph, with its choice and its words (review P2-5); the load is named in `data-window-loads`.
    await assertRenderer(renderer, `(() => { const select = window.__j16.composer()?.querySelector('select[data-mark-field="procedure"]'); if (!(select instanceof HTMLSelectElement)) return false; select.value = 'reanalyze-range'; select.dispatchEvent(new Event('change', { bubbles: true })); return select.value === 'reanalyze-range'; })()`, 'selection-task-mark-choose-procedure');
    const loadsBefore = await windowLoads();
    await assertRenderer(renderer, manuscriptRailJump(`${MANUSCRIPT_RAIL_POSITION} / 1_000_000`), 'selection-task-rail-load');
    await waitFor(renderer, `(document.querySelector('[data-screen="editor"] [data-window-loads]')?.dataset.windowLoads ?? '') !== ${JSON.stringify(loadsBefore)}`, 'selection-task-load-happened', 30_000);
    const loadsAfter = await windowLoads();
    const kept = await renderer.evaluate(`(() => { const composer = window.__j16.composer(); const block = window.__j16.block(${JSON.stringify(taskBlock)}); if (composer === null || block === null) return null; return { kind: composer.dataset.markComposer, choice: composer.querySelector('select[data-mark-field="procedure"]')?.value ?? null, quote: composer.querySelector('.editorial-mark-quote')?.textContent ?? null, below: composer.getBoundingClientRect().top >= block.getBoundingClientRect().bottom - 1 }; })()`);
    requireJourney(loadsAfter.split(',').at(-1) === 'navigation-proportion' && loadsAfter.split(',').length === Math.min(12, loadsBefore.split(',').filter((entry) => entry.length > 0).length + 1) &&
      kept?.kind === 'task-on-selection' && kept.choice === 'reanalyze-range' && kept.quote === markWords && kept.below === true,
    'selection-task-composer-survives-load', { loadsBefore, loadsAfter, kept });
    // With the composer open, the pane scrolled to an edge that has a window beyond it pages nothing: no window is loaded while a
    // composer is open or asked for (review P3-4: the edge chosen is one 向后浏览 or 向前浏览 says can page).
    const edge = await renderer.evaluate(`(() => { const enabled = (label) => Array.from(document.querySelectorAll('[data-screen="editor"] .window-actions button')).some((button) => button.textContent === label && !button.disabled); return enabled('向后浏览') ? 'end' : enabled('向前浏览') ? 'start' : null; })()`);
    requireJourney(edge === 'end' || edge === 'start', 'selection-task-pane-edge-pageable', edge);
    await assertRenderer(renderer, `(() => { const pane = document.querySelector('[data-screen="editor"] .editor-window'); if (!(pane instanceof HTMLElement)) return false; pane.scrollTop = ${JSON.stringify(edge)} === 'end' ? pane.scrollHeight : 0; pane.dispatchEvent(new Event('scroll')); return true; })()`, 'selection-task-pane-edge');
    await new Promise((resolveWait) => setTimeout(resolveWait, 1_500));
    requireJourney((await windowLoads()) === loadsAfter && await renderer.evaluate(`window.__j16.composer()?.dataset.markComposer === 'task-on-selection'`) === true,
      'selection-task-no-paging-under-composer', { loadsAfter, now: await windowLoads() });

    at('selection-task-reanalyze');
    // 重新分析这段 starts the exact paragraph update and closes the composer; the recorded outcome retains any fixture gaps.
    await assertRenderer(renderer, `(() => { const select = window.__j16.composer()?.querySelector('select[data-mark-field="procedure"]'); if (!(select instanceof HTMLSelectElement)) return false; select.value = 'reanalyze-range'; select.dispatchEvent(new Event('change', { bubbles: true })); return window.__j16.act('submit'); })()`, 'selection-task-reanalyze-submit');
    await waitFor(renderer, `window.__j16.composer() === null && document.querySelector('[data-task-launch-kind] [data-task-drawer-control="launch"]')?.disabled===false`, 'selection-task-reanalyze-bar');
    await launchTaskFromBar(renderer, waitFor, 'selection-task-reanalyze-start');
    await waitFor(renderer, `window.ai7.inspectBaselineAnalysis().then((analysis)=>analysis.state==='settled')`, 'selection-task-reanalyze-direct', 120_000);
    const rangeTask = await renderer.evaluate(`window.ai7.inspectBaselineAnalysis().then((analysis) => ({ mode: analysis.taskIntent?.mode ?? null, run: analysis.run, outcome: analysis.taskOutcome, resultRevisionId: analysis.resultSetRevision?.revisionId, update: analysis.update === null ? null : { mode: analysis.update.mode, selectedRange: analysis.update.selectedRange } }))`);
    requireJourney(rangeTask?.mode === 'reanalyze-range' && ['completed', 'completed-with-gaps'].includes(rangeTask.run?.state) &&
      rangeTask.outcome?.classification === rangeTask.run.state && rangeTask.outcome.resultSetRevisionId === rangeTask.resultRevisionId && UUID_PATTERN.test(rangeTask.resultRevisionId ?? '') &&
      rangeTask.update?.mode === 'reanalyze-range' && rangeTask.update.selectedRange?.startPosition === Number(position) &&
      rangeTask.update.selectedRange.endPosition === Number(position), 'selection-task-reanalyze-recorded', rangeTask);
    await openPanel(renderer, 'selection-task-reanalyze-panel');
    const rangePanel = await waitForPanel(renderer, (panel) => cardsOf(panel, 'recent').some((card)=>card.title==='基线分析 · 重新分析所选范围'), 'selection-task-reanalyze-finished');
    requireJourney((await paragraphText()) === paragraphBefore, 'selection-task-reanalyze-manuscript-unchanged');
    await clickSelector(renderer, '#task-drawer [data-task-drawer-control="close"]', 'selection-task-panel-close');

    // ---- The Context-bound Task Composer and Task Intent Drafts (Issue #423, wave 10 slice 7a; #52 S17b) -----------------------
    at('composer-selection-draft');
    // 就这段发起任务… opens the composer in the side slot holding exactly the selected words, the Book and the revision; an input
    // method's Enter prepares nothing (TASK-009); 再选一段加入 pins a second paragraph (TASK-046); 准备任务 saves a draft — no Task,
    // plan or Run (TASK-004) — that waits in 等你处理 and in 待我处理 as its own card.
    await waitFor(renderer, `document.querySelector('#task-drawer')?.hidden === true`, 'composer-drawer-closed');
    await assertRenderer(renderer, MARK_HELPERS, 'composer-helpers');
    const composerBlocks = await renderer.evaluate(`Array.from(document.querySelectorAll('[data-testid="manuscript-editor"] > [data-block-id]')).filter((node) => { const head = (node.textContent ?? '').slice(0, 8); return node.dataset.blockId !== ${JSON.stringify(taskBlock)} && node.querySelector('.editorial-mark') === null && head.length === 8 && Array.from(new Intl.Segmenter('zh-CN', { granularity: 'grapheme' }).segment(head)).length === head.length; }).slice(0, 2).map((node) => node.dataset.blockId)`);
    requireJourney(Array.isArray(composerBlocks) && composerBlocks.length === 2 && composerBlocks.every((id) => /^blk_[0-9a-f]{24}$/.test(id)), 'composer-blocks', composerBlocks);
    const composerWords = await Promise.all(composerBlocks.map((id) => renderer.evaluate(`(window.__j16.block(${JSON.stringify(id)})?.textContent ?? '').slice(0, 6)`)));
    const draftsBefore = await renderer.evaluate(`window.ai7.inspectTaskIntentDrafts({ draftId: null }).then((read) => read.drafts.length)`);
    requireJourney(draftsBefore === 0, 'composer-no-drafts-before', draftsBefore);
    await openSelectionMenu(renderer, composerBlocks[0], 0, 6, 'composer-menu');
    await assertRenderer(renderer, `(() => { window.__j16.item('task-on-selection').click(); return true; })()`, 'composer-choose');
    const seeded = await waitForComposer(renderer, (composer) => composer.state === 'new', 'composer-open', 30_000);
    requireJourney(seeded.title === '就这段发起任务' && seeded.book === `《${BOOK.title}》 · 稿件` && /^修订版 r[0-9]+ · 修订日志序号 [0-9]+/u.test(seeded.revision ?? '') &&
      JSON.stringify(seeded.ranges.map(([words]) => words)) === JSON.stringify([composerWords[0]]) && ['exact', 'pending-save'].includes(seeded.ranges[0][1]) &&
      seeded.target === 'ranges' && seeded.goalLabel === '描述希望 AI7 完成的编辑工作' && seeded.prepare === true && seeded.slot === true,
    'composer-seeded', seeded);
    const COMPOSER_GOAL = '统一这两段里的人名写法';
    // An input method's Enter — Ctrl+Enter while a composition is under way — saves nothing (TASK-009).
    await assertRenderer(renderer, `(() => { const goal = document.querySelector('#task-drawer .task-composer [data-task-composer-field="goal"]'); if (!(goal instanceof HTMLTextAreaElement)) return false; goal.focus(); goal.dispatchEvent(new CompositionEvent('compositionstart', { data: '人名', bubbles: true })); goal.value = ${JSON.stringify(COMPOSER_GOAL)}; goal.dispatchEvent(new Event('input', { bubbles: true })); goal.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true, bubbles: true, cancelable: true })); return true; })()`, 'composer-ime-enter');
    await new Promise((resolveWait) => setTimeout(resolveWait, 600));
    requireJourney(await renderer.evaluate(`window.ai7.inspectTaskIntentDrafts({ draftId: null }).then((read) => read.drafts.length)`) === 0 &&
      (await renderer.evaluate(READ_COMPOSER))?.state === 'new', 'composer-ime-prepares-nothing');
    await assertRenderer(renderer, `(() => { const goal = document.querySelector('#task-drawer .task-composer [data-task-composer-field="goal"]'); goal?.dispatchEvent(new CompositionEvent('compositionend', { data: '人名', bubbles: true })); return goal instanceof HTMLTextAreaElement; })()`, 'composer-ime-end');
    // 再选一段加入: the words selected now in the manuscript, pinned beside the first.
    let joined = null;
    for (let attempt = 0; attempt < 10 && joined === null; attempt += 1) {
      await assertRenderer(renderer, `window.__j16.place(${JSON.stringify(composerBlocks[1])}, 0, 6)`, 'composer-second-place');
      await new Promise((resolveWait) => setTimeout(resolveWait, 150));
      await composerAction(renderer, 'add-range', 'composer-add-range');
      const read = await waitForComposer(renderer, (composer) => composer.ranges.length === 2 || composer.problem !== null, 'composer-add-range-read', 10_000);
      if (read.ranges.length === 2) joined = read;
    }
    requireJourney(joined !== null && JSON.stringify(joined.ranges.map(([words]) => words)) === JSON.stringify(composerWords) && joined.target === 'ranges' && joined.prepare === false,
      'composer-joined', joined);
    await composerAction(renderer, 'save-draft', 'composer-prepare');
    const saved = await waitForComposer(renderer, (composer) => composer.state === 'draft', 'composer-draft-saved', 30_000);
    const selectionDraft = await renderer.evaluate(`window.ai7.inspectTaskIntentDrafts({ draftId: null }).then((read) => read.drafts.map((draft) => ({ draftId: draft.draftId, origin: draft.origin, ordinal: draft.version.ordinal, goal: draft.version.goal, target: draft.version.target, ranges: draft.version.ranges.map((range) => range.text), promotion: draft.promotion })))`);
    requireJourney(saved.title === '任务草稿 · 第 1 版' && Array.isArray(selectionDraft) && selectionDraft.length === 1 && selectionDraft[0].draftId === saved.draftId &&
      selectionDraft[0].origin === 'composer-selection' && selectionDraft[0].ordinal === 1 && selectionDraft[0].goal === COMPOSER_GOAL && selectionDraft[0].target === 'ranges' &&
      JSON.stringify(selectionDraft[0].ranges) === JSON.stringify(composerWords) && selectionDraft[0].promotion === null, 'composer-draft-recorded', { saved, selectionDraft });
    // No Task was prepared for it: the Book's analysis is still the 重新分析所选范围 the editor left prepared.
    requireJourney(await renderer.evaluate(`window.ai7.inspectBaselineAnalysis().then((analysis) => analysis.taskIntent?.mode ?? null)`) === 'reanalyze-range', 'composer-no-task');
    await clickSelector(renderer, '#task-drawer [data-task-drawer-control="tasks"]', 'composer-back');
    const draftPanel = await waitForPanel(renderer, (panel) => statesOf(panel, 'pending').includes('draft-unfinished'), 'composer-draft-waiting');
    const draftCard = cardsOf(draftPanel, 'pending').find((card) => card.state === 'draft-unfinished');
    requireJourney(draftCard.kind === '工序' && draftCard.title === `任务草稿 · 「${COMPOSER_GOAL}」` && draftCard.pill === '任务草稿 · 尚未准备计划' &&
      JSON.stringify(draftCard.actions) === JSON.stringify([['answer', '继续编辑草稿', 'enabled']]), 'composer-draft-card', draftCard);
    const draftAttention = await renderer.evaluate(`window.ai7.inspectGlobalAttention().then((attention) => attention.groups.flatMap((group) => group.items).filter((item) => item.state === 'draft-unfinished').map((item) => [item.book.bookId, item.target.kind, item.target.draftId]))`);
    requireJourney(JSON.stringify(draftAttention) === JSON.stringify([[bookId, 'task-intent-draft', saved.draftId]]), 'composer-draft-attention', draftAttention);

    at('draft-promote-prepared-task');
    // 描述要做的事 opens the whole-Book composer. 发起任务 opens the authorized Run.
    await pressReachable(renderer, waitFor, requireJourney, menu + ' > summary', 'promote-menu');
    await pressReachable(renderer, waitFor, requireJourney, menu + ' [data-task-compose-action="compose"]', 'promote-compose');
    const whole = await waitForComposer(renderer, (composer) => composer.state === 'new', 'promote-composer-open', 30_000);
    requireJourney(whole.title === '发起任务' && whole.ranges.length === 0 && whole.target === 'book', 'promote-composer-whole-book', whole);
    const PROMOTE_GOAL = '为这本书重新做一次基线分析，重点看人物与设定';
    await pressReachable(renderer, waitFor, requireJourney, '#task-drawer [data-task-composer-field="goal"]', 'promote-goal');
    await renderer.send('Input.insertText', { text: PROMOTE_GOAL });
    await pressReachable(renderer, waitFor, requireJourney, '#task-drawer [data-task-composer-field="outcome-analysis"]', 'promote-outcome');
    await writeHold(1);
    await pressReachable(renderer, waitFor, requireJourney, '#task-drawer [data-task-composer-action="prepare"]', 'promote-prepare');
    await waitFor(renderer, `document.querySelector('#task-drawer[data-task-detail-view="run"][data-task-plan-state="running"]')`, 'promote-run-view', 180_000);
    const planRef = await renderer.evaluate(`document.querySelector('#task-drawer').dataset.taskPlanRef`);
    const promotedTask = await renderer.evaluate(`window.ai7.inspectBaselineAnalysis().then(page => ({ ref: page.taskIntent?.taskIntentId, matches: page.taskIntent?.goal === ${JSON.stringify(PROMOTE_GOAL)}, authorized: page.authorization !== null }))`);
    requireJourney(promotedTask.ref === planRef && promotedTask.matches && promotedTask.authorized, 'promote-direct-authorized');
    await writeHold(SAMPLE1_UNITS);
    await clickSelector(renderer, '#task-drawer [data-task-drawer-control="tasks"]', 'promote-back');
    await waitForPanel(renderer, (panel)=>cardsOf(panel, 'pending').some((card)=>card.state==='draft-unfinished'), 'promote-panel-draft-retained');

    at('dialogue-promote-draft');
    // 转为任务意图草稿 (Issue #52, S17b; DIALOG-016): a completed dialogue answer becomes a draft carrying its words and provenance — the
    // dialogue, the attempt and the selection's digest — opened in the composer; the dialogue, its records and the manuscript stay.
    const promoteDigestBefore = await workingDigest();
    await cardAction(renderer, 'dialogue-answered', 'next', 'dialogue-promote-open');
    const promoting = await waitForDialogue(renderer, (dialogue) => dialogue.state === 'ready' && dialogue.attempts.at(-1)?.state === 'completed', 'dialogue-promote-ready');
    const promotingId = promoting.dialogueId;
    const promotingRead = await renderer.evaluate(`window.ai7.inspectDialogue({ dialogueId: ${JSON.stringify(promotingId)}, afterFragment: 0 }).then((dialogue) => ({ attemptId: dialogue.attempts.at(-1).attemptId, selection: dialogue.selection, attempts: dialogue.attempts.length }))`);
    await pointerClick(renderer, waitFor, '#task-drawer .dialogue-more > summary', 'dialogue-promote-more');
    await pointerClick(renderer, waitFor, '#task-drawer .dialogue [data-dialogue-promote]', 'dialogue-promote-click');
    const answerDraft = await waitForComposer(renderer, (composer) => composer.state === 'draft' && composer.answer !== null, 'dialogue-promote-composer', 30_000);
    const answerRecord = await renderer.evaluate(`window.ai7.inspectTaskIntentDrafts({ draftId: ${JSON.stringify(answerDraft.draftId)} }).then((read) => { const draft = read.drafts[0]; return { origin: draft.origin, answer: draft.version.answer, ranges: draft.version.ranges.map((range) => range.text), promotion: draft.promotion }; })`);
    requireJourney(answerDraft.answer === promotingRead.attemptId && answerRecord.origin === 'dialogue-answer' && answerRecord.answer?.dialogueId === promotingId &&
      answerRecord.answer.attemptId === promotingRead.attemptId && /^[0-9a-f]{64}$/.test(answerRecord.answer.selectionSha256 ?? '') && answerRecord.answer.text.length > 0 &&
      JSON.stringify(answerRecord.ranges) === JSON.stringify([promotingRead.selection]) && answerRecord.promotion === null, 'dialogue-promote-recorded', { answerDraft, answerRecord });
    requireJourney((await workingDigest()) === promoteDigestBefore &&
      await renderer.evaluate(`window.ai7.inspectDialogue({ dialogueId: ${JSON.stringify(promotingId)}, afterFragment: 0 }).then((dialogue) => dialogue.attempts.length)`) === promotingRead.attempts,
    'dialogue-promote-nothing-moved');
    await clickSelector(renderer, '#task-drawer [data-task-drawer-control="close"]', 'dialogue-promote-close');

    at('selection-task-gone');
    // 跳到所选文字 on a paragraph the manuscript no longer holds (Issue #423 review, P2-1). The bounded editor keeps every
    // paragraph, so the one product path that drops one is a reimport: the Book is reimported from a DOCX composed of exact
    // sample1's paragraphs without the Task's, through the import flow as J-01 drives a reimport. The selection Task's card
    // then says the paragraph is gone, in its own words; nothing moves — no window is loaded and no 回到 chip appears.
    const removedPosition = Number(position);
    requireJourney(Number.isInteger(removedPosition) && removedPosition >= 1 && removedPosition <= SAMPLE1_BLOCKS, 'selection-task-gone-position', position);
    // A standing 回到 chip — the unused return an earlier jump left — is used now, while every paragraph it could name still stands
    // (a reimport re-identifies rewritten paragraphs), so the checks after the reimport tell a return place kept by the refused
    // jump from none (review P3-A).
    if (await renderer.evaluate(`${CHIP} !== null`)) {
      const returnBlock = await renderer.evaluate(`${CHIP}.dataset.returnChip`);
      await clickSelector(renderer, '#context-header .return-chip-host [data-return-chip]', 'selection-task-gone-chip-use');
      // #1479: completion notices share one toast; a background notice can replace 已回到 between polls.
      // Reimport needs the old return consumed at its target, independently of that transient message.
      await waitFor(renderer, `${CHIP} === null && ${blockInView(returnBlock)}`, 'selection-task-gone-chip-used', 60_000);
    }
    const composedInputs = resolve(runRoot, 'composed-inputs');
    await mkdir(composedInputs, { recursive: true });
    const withoutParagraph = resolve(composedInputs, 'sample1-without-paragraph.docx');
    await composeRevisedAdmittedDocx(withoutParagraph, {
      source: ADMITTED_BASELINE_DOCX, title: BOOK.title,
      paragraphs: Array.from({ length: SAMPLE1_BLOCKS }, (_, index) => index + 1).filter((block) => block !== removedPosition).map((block) => ({ runs: [{ text: { block } }] })),
    });
    await closeOwnedBrowser();
    cancellation.throwIfRequested();
    pickerPath = withoutParagraph;
    await launchForCleanup();
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]')`, 'selection-task-gone-ready');
    await click(renderer, '导入稿件', 'selection-task-gone-import');
    await waitFor(renderer, `document.querySelector('[data-import-target-choices]')`, 'selection-task-gone-target');
    await chooseImportTarget(renderer, waitFor, `existing-book:${bookId}`, 'selection-task-gone-target-book');
    await waitFor(renderer, `document.querySelector('[data-import-relationship-choices]')`, 'selection-task-gone-relationship');
    await assertRenderer(renderer, `(() => { const reimport = document.querySelector('[data-import-relationship="reimport"]'); if (!reimport) return false; reimport.click(); return true; })()`, 'selection-task-gone-reimport');
    await waitFor(renderer, `document.querySelector('[data-reimport-lineage="unconfirmed"]')`, 'selection-task-gone-lineage-choices');
    await assertRenderer(renderer, `(() => { const lineage = document.querySelector('[data-reimport-lineage="unconfirmed"]'); if (!lineage) return false; lineage.click(); return true; })()`, 'selection-task-gone-lineage');
    await waitFor(renderer, `document.querySelector('[data-create-source-version="true"]')`, 'selection-task-gone-source-choice');
    await assertRenderer(renderer, `(() => { const source = document.querySelector('[data-create-source-version="true"]'); return source?.textContent.includes('这个文件') && !source.querySelector('input[type=radio]'); })()`, 'selection-task-gone-source');
    await waitFor(renderer, `document.querySelector('[data-prepare-manuscript-reimport=${JSON.stringify(bookId)}]')`, 'selection-task-gone-prepare-ready');
    await click(renderer, '准备稿件重新导入比较', 'selection-task-gone-prepare');
    await waitFor(renderer, `document.querySelector('[data-screen="review"] [data-import-review-kind="reimport"]') || document.querySelector('#persistence-status')?.dataset.tone === 'error'`, 'selection-task-gone-review', 180_000);
    requireJourney(await renderer.evaluate(`document.querySelector('#persistence-status')?.dataset.tone !== 'error'`), 'selection-task-gone-review-valid', await renderer.evaluate(`document.querySelector('#persistence-status')?.textContent ?? null`));
    // Every change group the comparison found is decided as J-01 decides them — 改写与新增 where the row has new paragraphs, else
    // 删除 — and a degradation accepted when the composed file asks for one, until the commit is ready. The removed paragraph's
    // group is a 删除.
    const reviewVersion = () => renderer.evaluate(`document.querySelector('[data-import-review-kind="reimport"]')?.dataset.reimportDraftVersion ?? null`);
    for (let round = 0; round < 80; round += 1) {
      await waitFor(renderer, `document.querySelector('[data-reimport-mappings="failed"]') || (document.querySelector('[data-reimport-mappings="ready"]') && (document.querySelector('[data-accept-reimport-degradation]:not(:disabled)') || document.querySelector('[data-reimport-verb-choice]:not(:disabled)') || document.querySelector('[data-reimport-next-page]:not(:disabled)') || document.querySelector('[data-import-review-kind="reimport"]')?.dataset.reimportCommitReady === 'true'))`, 'selection-task-gone-mapping-page', 120_000);
      requireJourney(await renderer.evaluate(`document.querySelector('[data-reimport-mappings="failed"]') === null`), 'selection-task-gone-mappings-valid');
      const row = await renderer.evaluate(`(() => { const row = document.querySelector('article.reimport-group[data-reimport-group-verb=""]'); return row ? { groupId: row.dataset.reimportGroupId, verbs: Array.from(row.querySelectorAll('[data-reimport-verb-choice]'), (choice) => choice.dataset.reimportVerbChoice) } : null; })()`);
      if (row === null) {
        if (await renderer.evaluate(`Boolean(document.querySelector('[data-commit-manuscript-reimport]:not(:disabled)'))`)) break;
        const firstGroup = await renderer.evaluate(`document.querySelector('article.reimport-group')?.dataset.reimportGroupId ?? null`);
        await assertRenderer(renderer, `(() => { const next = document.querySelector('[data-reimport-next-page]:not(:disabled)'); if (!next) return false; next.click(); return true; })()`, 'selection-task-gone-next-page');
        await waitFor(renderer, `document.querySelector('[data-reimport-mappings="ready"]') && document.querySelector('article.reimport-group')?.dataset.reimportGroupId !== ${JSON.stringify(firstGroup)}`, 'selection-task-gone-next-page-ready', 60_000);
        continue;
      }
      const verb = row.verbs.includes('rewrite') ? 'rewrite' : 'delete';
      requireJourney(row.verbs.includes(verb), 'selection-task-gone-row-verb', row);
      const before = await reviewVersion();
      await assertRenderer(renderer, `(() => { const choose = document.querySelector('[data-reimport-verb-choice=${JSON.stringify(verb)}][data-reimport-group-id=${JSON.stringify(row.groupId)}]:not(:disabled)'); if (!choose) return false; choose.click(); return true; })()`, 'selection-task-gone-resolve');
      await waitFor(renderer, `document.querySelector('[data-import-review-kind="reimport"]')?.dataset.reimportDraftVersion !== ${JSON.stringify(before)} || document.querySelector('#persistence-status')?.dataset.tone === 'error'`, 'selection-task-gone-resolution-persisted', 60_000);
      requireJourney(await renderer.evaluate(`document.querySelector('#persistence-status')?.dataset.tone !== 'error'`), 'selection-task-gone-resolution-valid');
    }
    await waitFor(renderer, `Boolean(document.querySelector('[data-commit-manuscript-reimport]:not(:disabled)'))`, 'selection-task-gone-commit-ready', 60_000);
    // Force the reimport acknowledgement to finish after the refused jump by holding its presentation frames, as J-01 does.
    // This reproduces a stale status overwrite consistent with Issue #807's failure marker; the hosted macOS ordering was
    // not observed. Releasing the frames below proves the refusal survives that late acknowledgement on any platform.
    await assertRenderer(renderer, HOLD_FRAMES, 'selection-task-gone-frames-held');
    await assertRenderer(renderer, `(() => { const commit = document.querySelector('[data-commit-manuscript-reimport=${JSON.stringify(bookId)}]'); if (!(commit instanceof HTMLButtonElement) || commit.disabled) return false; commit.click(); return true; })()`, 'selection-task-gone-commit');
    // A reimport lands in the manuscript (Issue #412).
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(bookId)}] .ProseMirror [data-block-id]') !== null`, 'selection-task-gone-landed', 180_000);
    requireJourney(await renderer.evaluate(`document.querySelector('#persistence-status')?.dataset.tone !== 'error'`), 'selection-task-gone-committed', await renderer.evaluate(`document.querySelector('#persistence-status')?.textContent ?? null`));
    // The Task's paragraph is gone from the working manuscript: the service has no window at it.
    const goneAnchor = await renderer.evaluate(`window.ai7.getBookOverview({ bookId: ${JSON.stringify(bookId)}, historyCursor: null }).then((overview) => overview.manuscriptAnchor)`);
    const goneCode = await renderer.evaluate(`window.ai7.getManuscriptWindowAt({ manuscriptId: ${JSON.stringify(goneAnchor?.manuscriptId ?? '')}, branchId: ${JSON.stringify(goneAnchor?.branchId ?? '')}, target: { kind: 'block', blockId: ${JSON.stringify(taskBlock)} } }).then(() => 'present', (error) => error?.code ?? 'unknown')`);
    requireJourney(goneCode === 'WINDOW_NOT_FOUND', 'selection-task-gone-paragraph-gone', goneCode);
    await assertRenderer(renderer, MARK_HELPERS, 'selection-task-gone-helpers');
    // No chip stands and the return store holds no entry for this manuscript — read from the page by the exact key
    // `preserveReturnPlace` writes — before the click, so what the click leaves is the refused jump's alone (review P3-A).
    const READ_RETURN_ENTRY = `new Promise((settle) => { let open; try { open = indexedDB.open('ai7-reading-return', 1); } catch { settle('error'); return; } open.onerror = () => settle('error'); open.onupgradeneeded = () => open.result.createObjectStore('returns'); open.onsuccess = () => { const db = open.result; let entry; let tx; try { tx = db.transaction('returns', 'readonly'); } catch { db.close(); settle('error'); return; } const get = tx.objectStore('returns').get(${JSON.stringify(`${goneAnchor?.manuscriptId ?? ''}\n${goneAnchor?.branchId ?? ''}`)}); get.onsuccess = () => { entry = get.result; }; tx.oncomplete = () => { db.close(); settle(entry === undefined ? null : (entry?.blockId ?? 'malformed')); }; tx.onerror = () => { db.close(); settle('error'); }; }; })`;
    requireJourney(await renderer.evaluate(`${CHIP} === null`), 'selection-task-gone-no-chip-before');
    const returnBefore = await renderer.evaluate(READ_RETURN_ENTRY);
    requireJourney(returnBefore === null, 'selection-task-gone-no-return-before', returnBefore);
    const goneLoadsBefore = await windowLoads();
    const gonePanel = await openPanel(renderer, 'selection-task-gone', { heldFrames: true });
    const goneCard = cardsOf(gonePanel, 'recent').find((card) => card.state === 'review-completed');
    requireJourney(goneCard !== undefined && goneCard.title === '审阅 · 第 1 次 · 所选段落' && goneCard.actions.some(([key, label, state]) => key === 'jump' && label === '跳到所选文字' && state === 'enabled'), 'selection-task-gone-card', gonePanel);
    await cardAction(renderer, 'review-completed', 'jump', 'selection-task-gone-jump');
    await waitFor(renderer, `(document.querySelector('#persistence-status')?.textContent ?? '') === '所选文字所在的段落已不在当前稿件中，无法跳到。' && document.querySelector('#persistence-status')?.dataset.tone === 'error'`, 'selection-task-gone-said', 30_000);
    const goneAfter = await renderer.evaluate(`(() => ({ chip: ${CHIP}?.dataset.returnChip ?? null, loads: document.querySelector('[data-screen="editor"] [data-window-loads]')?.dataset.windowLoads ?? '', panel: document.querySelector('#task-drawer')?.dataset.taskDrawerView ?? null }))()`);
    const returnAfter = await renderer.evaluate(READ_RETURN_ENTRY);
    requireJourney(goneAfter.chip === null && returnAfter === null && goneAfter.loads === goneLoadsBefore && goneAfter.panel === 'panel', 'selection-task-gone-nothing-moved', { loadsBefore: goneLoadsBefore, returnAfter, after: goneAfter });
    // The held frames are presented now: the reimport's completion is acknowledged after the refusal, and the refusal is still what
    // the status line says.
    await assertRenderer(renderer, `globalThis.__ai7HeldCompletionFrames?.length > 0 && document.documentElement.dataset.ai7ImportCompletionAcknowledged === undefined`, 'selection-task-gone-unacknowledged-at-jump');
    await assertRenderer(renderer, RELEASE_FRAMES, 'selection-task-gone-frames-released');
    await waitFor(renderer, `document.documentElement.dataset.ai7ImportCompletionAcknowledged === 'true'`, 'selection-task-gone-acknowledged', 60_000);
    await assertRenderer(renderer, `(document.querySelector('#persistence-status')?.textContent ?? '') === '所选文字所在的段落已不在当前稿件中，无法跳到。' && document.querySelector('#persistence-status')?.dataset.tone === 'error'`, 'selection-task-gone-said-stands');
    const acknowledgedAfter = await renderer.evaluate(`(() => ({ chip: ${CHIP}?.dataset.returnChip ?? null, loads: document.querySelector('[data-screen="editor"] [data-window-loads]')?.dataset.windowLoads ?? '', panel: document.querySelector('#task-drawer')?.dataset.taskDrawerView ?? null }))()`);
    requireJourney(acknowledgedAfter.chip === null && await renderer.evaluate(READ_RETURN_ENTRY) === null && acknowledgedAfter.loads === goneLoadsBefore && acknowledgedAfter.panel === 'panel', 'selection-task-gone-acknowledged-nothing-moved');
    await clickSelector(renderer, '#task-drawer [data-task-drawer-control="close"]', 'selection-task-gone-panel-close');

    // ---- Agent 工作区 (Issue #90, wave 13 slice 13a; UI ADR 0015; AGENT-001 to 004, APREP-001) ----------------------------
    at('workspace-row-gated');
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'workspace-fresh-library');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'workspace-fresh-landing');
    const gatedBookId = await createEmptyBook(renderer, WORKSPACE_GATED_BOOK.title, 'workspace-fresh');
    await sidebarNavigate(renderer, SIDEBAR.agent, 'workspace-fresh-row');
    await waitFor(renderer, `document.querySelector('[data-screen="agent-workspace"] .agent-workspace[data-agent-workspace-state="available"]')?.dataset.bookId === ${JSON.stringify(gatedBookId)}`, 'workspace-fresh-screen');
    const gatedRead = await renderer.evaluate(`window.ai7.inspectAgentWorkspace()`);
    requireJourney(gatedRead?.bookId === gatedBookId && gatedRead.available === true && gatedRead.proposal === null, 'workspace-fresh-read');
    await clickSelector(renderer, '[data-screen="agent-workspace"] [data-agent-workspace-action="back"]', 'workspace-fresh-back');

    at('workspace-entry');
    // The Journey's Book, enabled at Revision 2 since book-prerequisites: from its manuscript the row opens the workspace for
    // exactly this Book, with its name, the safety state and 返回 — and entering is no Task, Run or route change. 返回 goes back
    // to the manuscript; 工作概览's own entry opens it again.
    await assertRenderer(renderer, `typeof window.ai7.proposeAgentWorkspaceChangeSet === 'function' && Object.keys(window.ai7).filter((key) => /agentworkspace/i.test(key)).sort().join(',') === 'discardAgentWorkspaceProposals,inspectAgentWorkspace,promoteAgentWorkspaceProposals,proposeAgentWorkspaceChangeSet' && !Object.keys(window.ai7).some((key) => /agentworkspace/i.test(key) && /apply|effect|export|send|session|chat|conversation|stream/i.test(key))`, 'workspace-api-boundary');
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'workspace-entry-library');
    await openManuscriptOf(renderer, bookId, 'workspace-entry');
    const workspaceTasksBefore = await renderer.evaluate(`window.ai7.inspectBookTasks().then((tasks) => JSON.stringify(tasks))`);
    const workspaceRouteBefore = await renderer.evaluate(`window.ai7.getBookWorkbenchRoute().then((route) => JSON.stringify(route))`);
    await sidebarNavigate(renderer, SIDEBAR.agent, 'workspace-entry-row');
    await waitFor(renderer, `document.querySelector('[data-screen="agent-workspace"] .agent-workspace[data-agent-workspace-state="available"]')?.dataset.bookId === ${JSON.stringify(bookId)}`, 'workspace-entry-screen');
    await assertRenderer(renderer, `(() => { const root = document.querySelector('[data-screen="agent-workspace"] .agent-workspace'); const back = root.querySelector('[data-agent-workspace-action="back"]'); return root.querySelector('h2')?.textContent === 'Agent 工作区 · 多轮协作改稿' && root.querySelector('header .section-label') === null && root.querySelector('[data-agent-workspace-safety]')?.textContent === ${JSON.stringify(WORKSPACE_SAFETY)} && back instanceof HTMLButtonElement && back.textContent === '返回' && back.dataset.shortcutCommand === 'nav.back' && document.querySelector('#context-title')?.textContent === ${JSON.stringify(BOOK.title)} && document.querySelector(${JSON.stringify(AGENT_ROW)})?.getAttribute('aria-current') === 'page'; })()`, 'workspace-entry-words');
    requireJourney(await renderer.evaluate(`window.ai7.inspectBookTasks().then((tasks) => JSON.stringify(tasks))`) === workspaceTasksBefore &&
      await renderer.evaluate(`window.ai7.getBookWorkbenchRoute().then((route) => JSON.stringify(route))`) === workspaceRouteBefore, 'workspace-entry-records-nothing');
    // Re-selecting the active row must not replace the original manuscript return with the overview fallback (#90 review).
    await sidebarNavigate(renderer, SIDEBAR.agent, 'workspace-entry-row-again');
    await clickSelector(renderer, '[data-screen="agent-workspace"] [data-agent-workspace-action="back"]', 'workspace-entry-back');
    await waitFor(renderer, `document.querySelector('[data-screen="editor"] .editor-shell[data-book-id=${JSON.stringify(bookId)}] .ProseMirror [data-block-id]') !== null`, 'workspace-entry-returned', 60_000);
    await sidebarNavigate(renderer, SIDEBAR.section('overview'), 'workspace-entry-overview');
    await waitFor(renderer, `document.querySelector('.book-overview[data-book-id=${JSON.stringify(bookId)}] [data-agent-workspace-entry="available"] [data-agent-workspace-action="open"]') instanceof HTMLButtonElement`, 'workspace-entry-overview-action');
    await clickSelector(renderer, `.book-overview[data-book-id=${JSON.stringify(bookId)}] [data-agent-workspace-action="open"]`, 'workspace-entry-overview-open');
    await waitFor(renderer, `document.querySelector('[data-screen="agent-workspace"] .agent-workspace[data-agent-workspace-state="available"]')?.dataset.bookId === ${JSON.stringify(bookId)}`, 'workspace-entry-again');
    requireJourney(await renderer.evaluate(`window.ai7.inspectBookTasks().then((tasks) => JSON.stringify(tasks))`) === workspaceTasksBefore, 'workspace-entry-again-records-nothing');
    // 帮助 from the workspace goes back to the workspace, the Book page it was pressed on, and not to 工作概览 (0.7.9 review, BUG-18).
    await helpReturnsHere(renderer, waitFor, `document.querySelector('[data-screen="agent-workspace"] .agent-workspace[data-agent-workspace-state="available"]')?.dataset.bookId === ${JSON.stringify(bookId)}`, 'workspace-help-return');

    at('workspace-propose');
    // A click in one paragraph chooses it whole; with a 修改要求, 提出变更集 sends one dialogue turn, answered by the J-04 adapter.
    // The range picker shows the manuscript a page at a time: the paragraph is found by the words the fixture anchors on, then by
    // its block once its words have changed.
    const pageToParagraph = async (find, name) => {
      await waitFor(renderer, `document.querySelector('.agent-workspace-blocks [data-agent-workspace-block]') !== null`, `${name}-blocks`, 60_000);
      const already = await renderer.evaluate(`Array.from(document.querySelectorAll('.agent-workspace-blocks [data-agent-workspace-block]')).find((node) => ${find})?.dataset.agentWorkspaceBlock ?? null`);
      if (already !== null) return already;
      for (let back = 0; back < 12; back += 1) {
        const previous = await renderer.evaluate(`document.querySelector('[data-agent-workspace-action="previous-page"]')?.disabled === false`);
        if (!previous) break;
        const first = await renderer.evaluate(`document.querySelector('[data-agent-workspace-block]')?.dataset.agentWorkspaceBlock`);
        await clickSelector(renderer, '[data-agent-workspace-action="previous-page"]', `${name}-previous`);
        await waitFor(renderer, `document.querySelector('[data-agent-workspace-block]')?.dataset.agentWorkspaceBlock !== ${JSON.stringify(first)}`, `${name}-previous-shown`);
      }
      for (let pageTurn = 0; pageTurn < 12; pageTurn += 1) {
        const found = await renderer.evaluate(`Array.from(document.querySelectorAll('.agent-workspace-blocks [data-agent-workspace-block]')).find((node) => ${find})?.dataset.agentWorkspaceBlock ?? null`);
        if (found !== null) return found;
        const firstShown = await renderer.evaluate(`document.querySelector('.agent-workspace-blocks [data-agent-workspace-block]')?.dataset.agentWorkspaceBlock ?? null`);
        await clickSelector(renderer, '[data-screen="agent-workspace"] [data-agent-workspace-action="next-page"]', `${name}-next-page`);
        await waitFor(renderer, `(document.querySelector('.agent-workspace-blocks [data-agent-workspace-block]')?.dataset.agentWorkspaceBlock ?? null) !== ${JSON.stringify(firstShown)}`, `${name}-next-page-shown`);
      }
      return null;
    };
    const longBlock = await pageToParagraph(`(node.textContent ?? '').length > 500`, 'workspace-long');
    requireJourney(longBlock !== null, 'workspace-long-present');
    await assertRenderer(renderer, `(() => { const node = document.querySelector('[data-agent-workspace-block=${JSON.stringify(longBlock)}]'); const range = document.createRange(); range.setStart(node.firstChild, 1); range.collapse(true); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); node.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); return document.querySelector('.agent-workspace-quote')?.textContent === node.textContent; })()`, 'workspace-long-click');
    await clickSelector(renderer, '[data-agent-workspace-action="back"]', 'workspace-position-back');
    await waitFor(renderer, `document.querySelector('[data-screen="book-overview"] .book-overview[data-book-id=${JSON.stringify(bookId)}]') !== null`, 'workspace-position-returned');
    await sidebarNavigate(renderer, SIDEBAR.agent, 'workspace-position-return');
    await waitFor(renderer, `document.querySelector('[data-agent-workspace-block=${JSON.stringify(longBlock)}]') !== null && document.querySelector('.agent-workspace-quote')?.textContent.length > 500`, 'workspace-position-retained');
    await assertRenderer(renderer, `(() => { const blocks = Array.from(document.querySelectorAll('.agent-workspace-blocks p[data-agent-workspace-block]')); const start = blocks.find((node) => node.nextElementSibling?.matches('p[data-agent-workspace-block]')); if (!start) return false; const end = start.nextElementSibling; const range = document.createRange(); range.setStart(start.firstChild, 1); range.setEnd(end.firstChild, 2); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); end.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); return document.querySelector('.agent-workspace-quote')?.textContent.includes(String.fromCharCode(10)); })()`, 'workspace-cross-paragraph-pick');
    const workspaceBlock = await pageToParagraph(`(node.textContent ?? '').includes(${JSON.stringify(WORKSPACE_FIRST_ANCHOR)})`, 'workspace-propose');
    requireJourney(/^blk_[0-9a-f]{24}$/.test(workspaceBlock ?? ''), 'workspace-paragraph');
    const workspaceBinding = await renderer.evaluate(`window.ai7.getBookOverview({ bookId: ${JSON.stringify(bookId)}, historyCursor: null }).then((overview) => ({ manuscriptId: overview.manuscriptAnchor.manuscriptId, branchId: overview.manuscriptAnchor.branchId }))`);
    const workspaceState = () => renderer.evaluate(`window.ai7.getManuscriptWindowAt({ manuscriptId: ${JSON.stringify(workspaceBinding.manuscriptId)}, branchId: ${JSON.stringify(workspaceBinding.branchId)}, target: { kind: 'block', blockId: ${JSON.stringify(workspaceBlock)} } }).then((window) => ({ digest: window.workingDigest, text: window.blocks.find((block) => block.blockId === ${JSON.stringify(workspaceBlock)})?.text ?? null, marks: window.marks.map((mark) => mark.markId).sort() }))`);
    const proposeBefore = await workspaceState();
    requireJourney(/^[0-9a-f]{64}$/.test(proposeBefore.digest ?? '') && proposeBefore.text?.includes(WORKSPACE_SECOND_ANCHOR), 'workspace-state-before', proposeBefore);
    await assertRenderer(renderer, `(() => { const node = document.querySelector('.agent-workspace-blocks [data-agent-workspace-block=${JSON.stringify(workspaceBlock)}]'); if (!(node instanceof HTMLElement) || !(node.firstChild instanceof Text)) return false; const range = document.createRange(); range.setStart(node.firstChild, 3); range.collapse(true); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); node.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 })); return true; })()`, 'workspace-pick');
    const pickedWhole = `${workspaceBlock}:0-${[...new Intl.Segmenter('zh-CN', { granularity: 'grapheme' }).segment(proposeBefore.text)].length}`;
    await waitFor(renderer, `document.querySelector('[data-agent-workspace-selection]')?.dataset.agentWorkspaceSelection === ${JSON.stringify(pickedWhole)} && document.querySelector('[data-agent-workspace-selection] .agent-workspace-quote')?.textContent === ${JSON.stringify(proposeBefore.text)}`, 'workspace-picked');
    await assertRenderer(renderer, `(() => { const input = document.querySelector('[data-agent-workspace-field="instruction"]'); if (!(input instanceof HTMLTextAreaElement)) return false; input.value = ${JSON.stringify(WORKSPACE_INSTRUCTION)}; input.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`, 'workspace-instruction');
    await clickSelector(renderer, '[data-screen="agent-workspace"] [data-agent-workspace-action="propose"]', 'workspace-propose-click');

    at('workspace-promote');
    // One action (Issue #1431 item 34): the round's answer becomes 修改建议 marks as soon as it is ready — through the produced-mark
    // path, AI7's, from the round's dialogue Task — and the manuscript opens at them; the item whose words are not in the range is
    // dropped, and the manuscript's words stay as they were until a decision on the existing Mark Cards.
    await waitFor(renderer, `document.querySelector('[data-screen="editor"]') !== null && document.querySelector('.editorial-mark-layer [data-mark-card]') !== null`, 'workspace-promoted', 60_000);
    const promotedState = await workspaceState();
    const newMarks = promotedState.marks.filter((markId) => !proposeBefore.marks.includes(markId));
    requireJourney(promotedState.digest === proposeBefore.digest && promotedState.text === proposeBefore.text && newMarks.length === 2, 'workspace-promote-text-unchanged', promotedState);
    const promotedCards = await renderer.evaluate(`Promise.all(${JSON.stringify(newMarks)}.map((markId) => window.ai7.getEditorialMarkCard({ manuscriptId: ${JSON.stringify(workspaceBinding.manuscriptId)}, branchId: ${JSON.stringify(workspaceBinding.branchId)}, markId })))`);
    const groupId = promotedCards?.[0]?.suggestion?.atomicGroupId ?? null;
    const workspaceDialogueId = promotedCards?.[0]?.source?.taskId ?? null;
    requireJourney(groupId === null && UUID_PATTERN.test(workspaceDialogueId ?? '') && promotedCards.every((card) => card.kind === 'change-suggestion' && card.source?.kind === 'ai7' && card.source.origin === 'task' &&
      card.source.label === 'Agent 工作区' && card.source.taskId === workspaceDialogueId && card.suggestion?.atomicGroupId === groupId &&
      card.suggestion.decision === null && card.suggestion.application === null) &&
      JSON.stringify(promotedCards.map((card) => [card.suggestion.currentText, card.suggestion.proposedText]).sort()) === JSON.stringify([[WORKSPACE_FIRST_ANCHOR, WORKSPACE_FIRST_PROPOSED], [WORKSPACE_SECOND_ANCHOR, WORKSPACE_SECOND_PROPOSED]].sort()), 'workspace-promoted-marks', promotedCards);
    const isolated = await renderer.evaluate(`window.ai7.inspectDialogue({ dialogueId: ${JSON.stringify(workspaceDialogueId)}, afterFragment: 0 })`);
    requireJourney(isolated?.origin === 'agent-workspace' && isolated.attempts.every((attempt) => attempt.fragments.length === 0), 'workspace-json-isolated');
    requireJourney(await renderer.evaluate(`window.ai7.inspectAgentWorkspace().then((workspace) => workspace.proposal === null)`), 'workspace-promoted-cleared');

    at('workspace-mark-decision');
    // Independent paragraph edits are decided directly on their manuscript cards.
    const firstMark = promotedCards.find((card) => card.suggestion.currentText === WORKSPACE_FIRST_ANCHOR).markId;
    const secondMark = promotedCards.find((card) => card.suggestion.currentText === WORKSPACE_SECOND_ANCHOR).markId;
    // The promote already opened the manuscript at a new card; the first proposal's card is the one decided first.
    await assertRenderer(renderer, `(() => { if (document.querySelector('.editorial-mark-layer [data-mark-card]')?.dataset.markCard === ${JSON.stringify(firstMark)}) return true; const mark = document.querySelector('[data-screen="editor"] [data-mark-id=${JSON.stringify(firstMark)}]'); if (!(mark instanceof HTMLElement)) return false; mark.click(); return true; })()`, 'workspace-first-card-open');
    await waitFor(renderer, `document.querySelector('.editorial-mark-layer [data-mark-card]')?.dataset.markCard === ${JSON.stringify(firstMark)} && document.querySelector('.editorial-mark-layer [data-mark-action="accept-and-apply"]')?.disabled === false`, 'workspace-mark-card', 60_000);
    await clickSelector(renderer, '.editorial-mark-layer [data-mark-card] [data-mark-action="accept-and-apply"]', 'workspace-mark-accept');
    await waitFor(renderer, `document.querySelector('.editorial-mark-layer [data-mark-card] [data-mark-application]') !== null`, 'workspace-mark-applied', 60_000);
    await assertRenderer(renderer, `(() => { const mark = document.querySelector('[data-screen="editor"] [data-mark-id=${JSON.stringify(secondMark)}]'); if (!(mark instanceof HTMLElement)) return false; mark.click(); return true; })()`, 'workspace-second-card-open');
    await waitFor(renderer, `document.querySelector('.editorial-mark-layer [data-mark-card]')?.dataset.markCard === ${JSON.stringify(secondMark)} && document.querySelector('.editorial-mark-layer [data-mark-action="reject"]')?.disabled === false`, 'workspace-second-card', 60_000);
    await clickSelector(renderer, '.editorial-mark-layer [data-mark-card] [data-mark-action="reject"]', 'workspace-second-reject');
    await waitFor(renderer, `document.querySelector('.editorial-mark-layer [data-mark-decision]')?.textContent === '已拒绝 · 原文保留'`, 'workspace-second-rejected', 60_000);
    const applied = await workspaceState();
    const appliedCards = await renderer.evaluate(`Promise.all(${JSON.stringify([firstMark, secondMark])}.map((markId) => window.ai7.getEditorialMarkCard({ manuscriptId: ${JSON.stringify(workspaceBinding.manuscriptId)}, branchId: ${JSON.stringify(workspaceBinding.branchId)}, markId })))`);
    requireJourney(applied.digest !== proposeBefore.digest && applied.text.includes(WORKSPACE_FIRST_PROPOSED) && applied.text.includes(WORKSPACE_SECOND_ANCHOR) &&
      appliedCards[0].suggestion.application !== null && appliedCards[0].suggestion.decision.disposition === 'accepted' &&
      appliedCards[1].suggestion.application === null && appliedCards[1].suggestion.decision.disposition === 'rejected', 'workspace-independent-decisions', { applied, appliedCards });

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

await main().catch((error) => {
  reportJourneyFailure('J-16', location, error);
  if (runnerLifecycleIncomplete) process.stderr.write('', () => process.exit(1));
});
