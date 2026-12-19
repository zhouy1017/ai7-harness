import { legacy081 } from './editorial-version.mjs';
import { IMPORT_LANDING, SAME_START, importHistory } from './short-navigation.mjs';
import { chooseImportTarget, assertImportPrimary, assertFidelityFold, reachImportControl, pressImportControl } from './import-page.mjs';
import { copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { arch, platform, release, tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { pointerClick } from './dispatch-chooser.mjs';
import { checkSearchSuggestionsSurface } from './search-suggestions-surface.mjs';
import { answer, cancelImportPage, dropFile, holdEarlierNotice, newVersionFromSaveMenu, noImportDraft, pressReachable, questionOffers, questionOutlastsNotice, reachable, tabTo } from './import-entry-stages.mjs';
import {
  admittedParagraphs,
  admittedSpanText,
  composeAdmittedDocx,
  composeRevisedAdmittedDocx,
  fixedArchiveTime,
  ADMITTED_BASELINE_DOCX,
  IMPORTED_MARKS_AUTHOR,
  IMPORTED_MARKS_COUNT,
  IMPORTED_MARKS_RECIPE,
  IMPORTED_MARKS_REJECTED_BLOCKS,
} from './composed-docx.mjs';
import { attachFailureState, targetStateScript } from './dispatch-chooser.mjs';
import { DIRECT_EDIT, captureJournalEdit, CAPTURE_JOURNAL_EDIT, journalEditPersisted, MANUSCRIPT_JOURNAL_SEQUENCE, MANUSCRIPT_RAIL_POSITION, manuscriptBoundary, attachProductOutput, awaitWithinDeadline, createJ01CompletionLocation, discloseJourneySkip, installJourneyCancellationCleanup, journeyCheckFailure, LOCAL_ONLY_DOC, localDebugEnabled, localManuscriptAvailable, localManuscriptPath, recordDebugDetail, reportJourneyFailure, settleOnBrowserDisconnect, SIDEBAR, SIDEBAR_LIBRARY_READY, sidebarBookCurrent, sidebarNavigate, runJ14DarkPass } from './controller.mjs';
import { classifyBrowserLaunchMiss, classifyRendererTargetMiss, createLaunchTrace, formatReadinessTrace, observeLaunchStart, probeStalledProduct, readBrowserLog, sampleProductProcesses, waitingForService } from './readiness-trace.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PRODUCT_RENDERER_URL = pathToFileURL(resolve(ROOT, 'dist', 'renderer', 'index.html')).href;
const SAMPLE1_PATH = resolve(ROOT, 'SampleBooks', 'sample1.docx');
const SAMPLE1_INPUT = await readFile(resolve(ROOT, 'SampleBooks', 'sample1.docx'));
const SAMPLE1_BYTES = SAMPLE1_INPUT.length;
const SAMPLE1_SHA256 = createHash('sha256').update(SAMPLE1_INPUT).digest('hex');
// The legacy binary Word document the converted `.doc` intake can only be shown on. ADR 0079 §5
// narrowed the repository to exact `sample1` and no generator for the format exists, so this is
// local-only test material (`e2e/controller.mjs`): present, the scenario runs; absent — which is
// every hosted occurrence — the Journey discloses the skip and continues. It is read in place.
const LOCAL_DOC_PATH = localManuscriptPath(LOCAL_ONLY_DOC);
const LOCAL_DOC_AVAILABLE = localManuscriptAvailable(LOCAL_ONLY_DOC);
const LOCAL_DOC_BYTES = LOCAL_ONLY_DOC.bytes;
const LOCAL_DOC_SHA256 = '931d8035946f7689aaaa25c14c5822f46eedc59d23925081ded7b06618d9e4d2';
/** What this converter makes of it: a derived object's digest and its body paragraph count. */
const LOCAL_DOC_BLOCKS = 5_815;
const DEBUG_SELECTORS = new Set(['DEBUG', 'DEBUG_FILE', 'PWDEBUG', 'PWDEBUGIMPL']);
// Every wait for the product or its renderer to reach a state, including the launch it starts from.
// J-02, J-03 and J-12 allow sixty seconds for the same waits; J-01 allowed thirty, and hosted macOS —
// several times slower than a background test guest — lost `renderer-ready` on it (Issue #510).
// `waitForTransientControl` keeps its own short wait: it proves a control appears at once, not that
// the product starts.
const PRODUCT_READY_TIMEOUT_MS = 60_000;
// Five seconds past the launch's own timeout, so Playwright states why a launch failed before this
// outer race gives up on it — the relationship this pair has always had.
const BROWSER_LAUNCH_TIMEOUT_MS = PRODUCT_READY_TIMEOUT_MS + 5_000;
// How long before the launch's own timeout — when Playwright stops the product — a launch still not acquired has its
// processes sampled, so a miss can say what the product was doing (Issue #675). Listing a hosted Windows runner's
// processes takes a few seconds.
const LAUNCH_SAMPLE_LEAD_MS = 6_000;
const BROWSER_CLOSE_TIMEOUT_MS = 25_000;
// The product's own deadline for its service to become ready, src/main/service-client.ts STARTUP_READY_TIMEOUT_MS, and the
// margin for main to say it failed and exit after it. A launch whose renderer target misses J-01's budget while main still
// waits at `service-ready` is watched to that deadline, only to say whether the service was slow or stalled (Issue #675).
const PRODUCT_SERVICE_READY_TIMEOUT_MS = 2 * 60_000;
const PRODUCT_SERVICE_READY_MARGIN_MS = 15_000;
const BROWSER_LAUNCH_TIMEOUT = journeyCheckFailure('J-01', 'browser-launch-timeout');
const BROWSER_CLOSE_TIMEOUT = journeyCheckFailure('J-01', 'browser-close-timeout');
const BROWSER_DISCONNECTED = journeyCheckFailure('J-01', 'browser-disconnected');
const RENDERER_CDP_FAILURE = journeyCheckFailure('J-01', 'renderer-cdp-response');
const RENDERER_CDP_TIMEOUT = journeyCheckFailure('J-01', 'renderer-cdp-timeout');
const RENDERER_SESSION_CLOSED = journeyCheckFailure('J-01', 'renderer-session-closed');
let diagnosticLocation = 'entry';
// Issue #1673: how the renderer session reads its own state, set by the carrier the run uses last. Read only once a run has
// failed at `renderer-session-closed`, so a passing run never asks the browser anything more.
let sessionProbe = null;
// The launch in flight (Issue #518): its scenario, when it began and whether its renderer target attached. What the
// product reported while J-01 waited is read from Playwright's `browser` log, whose file this run keeps in its run root.
let launchInFlight = null;
let browserLogPath = null;
// The readiness line a failure prints, built when the failure happens, before the run closes the product and its root.
let readinessLine = null;
let electronExecutable;
let browserLifecycleIncomplete = false;

/** The launch in flight as Playwright's `browser` log shows it now, or `null` before the first launch. */
function launchTraceNow() {
  if (launchInFlight === null) return null;
  const trace = createLaunchTrace(launchInFlight.scenario, launchInFlight.startedAt);
  trace.target = launchInFlight.target;
  trace.start = launchInFlight.start;
  trace.stall = launchInFlight.stall;
  if (browserLogPath !== null && existsSync(browserLogPath)) readBrowserLog(trace, readFileSync(browserLogPath, 'utf8'));
  if (launchInFlight.close !== undefined) Object.assign(trace.close, launchInFlight.close);
  return trace;
}

/**
 * A launch that became ready shows it in its trace (Issue #518): launched, `readiness-signal`, AI7_READY and its target.
 * Main prints AI7_READY before it tells the renderer, so once the renderer says the product is ready only the log's own
 * write is outstanding. A trace that cannot see the product fails here, on a launch that worked, rather than saying
 * nothing reached main on the failure it is for.
 */
async function requireTracedReadiness() {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const trace = launchTraceNow();
    if (trace !== null && trace.launched !== null && trace.last === 'readiness-signal' && trace.ready !== null && trace.target) return;
    requireJourney(Date.now() < deadline, 'readiness-trace');
    await new Promise((settle) => setTimeout(settle, 50));
  }
}

/** Issue #1673: the page windows the browser still lists and how many of them are not minimised, as counts. */
async function readWindowState(sendRoot) {
  const { targetInfos } = await sendRoot('Target.getTargets', {}, Date.now() + 3_000);
  const pages = targetInfos.filter((target) => target.type === 'page');
  let visibleWindows = 0;
  let unreadWindows = 0;
  for (const page of pages) {
    try {
      const { bounds } = await sendRoot('Browser.getWindowForTarget', { targetId: page.targetId }, Date.now() + 3_000);
      if (bounds?.windowState !== 'minimized') visibleWindows += 1;
    } catch {
      unreadWindows += 1;
    }
  }
  return { windowsRead: true, windows: pages.length, visibleWindows, unreadWindows };
}

/** Issue #1673: what the renderer session looks like after it closed, or `unavailable` when it cannot be read in time. */
async function sessionStateNow() {
  const unavailable = { kind: 'session', unavailable: true };
  if (sessionProbe === null) return unavailable;
  let timer;
  try {
    return await Promise.race([
      sessionProbe(),
      new Promise((settle) => { timer = setTimeout(() => settle(unavailable), 10_000); }),
    ]);
  } catch {
    return unavailable;
  } finally {
    clearTimeout(timer);
  }
}

/** Issue #1673: the import page's target chooser, read after its wait failed, or `unavailable` when the page cannot be read. */
async function targetStateNow(renderer, choiceId) {
  let timer;
  try {
    const read = renderer.evaluate(targetStateScript(choiceId));
    read.catch(() => undefined);
    const state = await Promise.race([
      read,
      new Promise((settle) => { timer = setTimeout(() => settle(null), 5_000); }),
    ]);
    return state === null ? { kind: 'target', unavailable: true } : { kind: 'target', ...state };
  } catch {
    return { kind: 'target', unavailable: true };
  } finally {
    clearTimeout(timer);
  }
}

/** The J-14 dark pass runs once per J-01 run, on the first manuscript it opens. */
let j14DarkPassDone = false;

function at(location) {
  diagnosticLocation = location;
  if (localDebugEnabled()) recordDebugDetail('J-01', `at ${location}`);
}

async function duringCompletionPhase(scenario, phase, operation) {
  const previousLocation = diagnosticLocation;
  at(createJ01CompletionLocation(scenario)(phase));
  const result = await operation();
  at(previousLocation);
  return result;
}

/**
 * ADR 0086: a review's nine rows as [class, count, status class] (the tenth class closes them as the
 * 预计往返 card). A file that carries none of them reads 完整保留 on every row.
 */
const CLEAN_FIDELITY_ROWS = Object.freeze([
  ['inline-styles', 0, 'status-preserved'], ['comments-revisions', 0, 'status-preserved'],
  ['notes', 0, 'status-preserved'], ['tables', 0, 'status-preserved'], ['images-captions', 0, 'status-preserved'],
  ['sections', 0, 'status-preserved'], ['headers-footers', 0, 'status-preserved'],
  ['text-boxes', 0, 'status-preserved'], ['fields', 0, 'status-preserved'],
]);

/** The review's rows exactly as `expected` names them, followed by the 预计往返 card. */
function fidelityRowsExpression(expected) {
  return `(() => { const rows = Array.from(document.querySelectorAll('.fidelity-row[data-fidelity-category]')); const expected = ${JSON.stringify(expected)}; return rows.length === expected.length && rows.every((row, index) => row.dataset.fidelityCategory === expected[index][0] && row.querySelector('.count')?.textContent.includes('· ' + expected[index][1] + ' 项') && row.querySelector('.status-pill')?.classList.contains(expected[index][2])) && Boolean(document.querySelector('.roundtrip-card[data-fidelity-category="round-trip-export"]')); })()`;
}

function requireJourney(condition, location, detail) {
  if (condition) return;
  const error = journeyCheckFailure('J-01', location);
  if (detail !== undefined) error.detail = detail;
  throw error;
}

async function awaitCdpOperation(operation, deadline) {
  return awaitWithinDeadline(operation, deadline, {
    timeoutError: RENDERER_CDP_TIMEOUT,
    onDeadlineExpired: () => requireJourney(false, 'renderer-cdp-timeout'),
  });
}

function pathIsInside(parent, child) {
  const relation = relative(parent, child);
  return relation === '' || (!relation.startsWith(`..${sep}`) && relation !== '..' && !isAbsolute(relation));
}

async function digestFile(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

/** The paged reimport's paragraphs rewritten in place, each its own row resolved by 改写与新增. */
const PAGED_REWRITTEN_LABELS = ['100', '110', '120', '130', '140', '160', '170', '180', '190', '210', '220', '230', '240', '250'];
/** The paged reimport's rows by ordinal: the merged pair's and the split paragraph's. */
const PAGED_MERGE_ROW = 8;
const PAGED_SPLIT_ROW = 13;
/** Rows per page of the reimport review's 章节对应 (the service's bounded page). */
const REIMPORT_GROUP_PAGE_SIZE = 10;

async function createSyntheticDocx(path, variant) {
  let paragraphs;
  if (variant === 'paged-base' || variant === 'paged-reimport') {
    paragraphs = Array.from({ length: 260 }, (_, index) =>
      `有界内容块 ${String(index + 1).padStart(3, '0')} ${'边界'.repeat(1_000)}`);
    if (variant === 'paged-reimport') {
      const moved = paragraphs.splice(34, 1)[0];
      paragraphs.splice(1, 0, moved);
      const edited = paragraphs.findIndex((text) => text.startsWith('有界内容块 002'));
      paragraphs[edited] = paragraphs[edited].replace('有界内容块 002', '有界内容块 002（已编辑）');
      paragraphs.splice(paragraphs.findIndex((text) => text.startsWith('有界内容块 030')), 1);
      paragraphs.splice(2, 0, `明确新增内容块 ${'新增'.repeat(1_000)}`);
      // Spread changes, one chapter-level row each (Issue #412): fourteen paragraphs rewritten in place, two merged
      // into one and one split in two — eighteen rows with the ones above, more than one page of ten.
      const labelled = (label) => paragraphs.findIndex((text) => text.startsWith(`有界内容块 ${label} `));
      for (const label of PAGED_REWRITTEN_LABELS) paragraphs[labelled(label)] = paragraphs[labelled(label)].replace(' 边界', ' 二校边界');
      // The merged paragraph keeps half of each, so it stays within one block's bound.
      paragraphs.splice(labelled('150'), 2, `有界内容块 150 ${'边界'.repeat(500)}有界内容块 151 ${'边界'.repeat(500)}`);
      paragraphs.splice(labelled('200'), 1, `有界内容块 200 ${'边界'.repeat(500)}`, `拆分后半 ${'边界'.repeat(500)}`);
    }
  } else if (variant === 'repeated-base' || variant === 'repeated-reimport') {
    paragraphs = Array.from({ length: 260 }, () => '重复内容最坏情况。');
    if (variant === 'repeated-reimport') paragraphs.push('重复内容后的明确新增块。');
  } else if (variant === 'ambiguous-base' || variant === 'ambiguous-reimport') {
    paragraphs = ['重复结构身份内容。', '重复结构身份内容。'];
  } else {
    paragraphs = [
      '公共合成导入身份测试',
      variant === 'c'
        ? '重新导入后的明确变化内容。'
        : '相同内容和结构。',
    ];
  }
  const paragraphXml = paragraphs.map((text) =>
    `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`,
  ).join('');
  const documentXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    paragraphXml +
    '<w:sectPr/>' +
    '</w:body></w:document>';
  const contentTypes =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '</Types>';
  const entries = {
    '[Content_Types].xml': strToU8(contentTypes),
    'word/document.xml': strToU8(documentXml),
    ...(variant === 'b' || variant === 'ambiguous-reimport'
      ? { 'docProps/app.xml': strToU8(`<Properties><Application>AI7 J-01 ${variant}</Application></Properties>`) }
      : {}),
  };
  await writeFile(path, zipSync(entries, { level: 6, mtime: fixedArchiveTime() }));
}

/**
 * A minimal well-formed PDF: a catalog, an empty page tree, a cross-reference table and a trailer.
 * It carries no text object and therefore no manuscript content of any kind — the Journey needs a
 * real fixed-layout file only so intake has something to identify, refuse as editable, and retain.
 */
async function createSyntheticPdf(path) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [] /Count 0 >>'];
  let body = '%PDF-1.7\n';
  const offsets = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(body.length);
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const startXref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${startXref}\n%%EOF\n`;
  await writeFile(path, strToU8(body));
}

function parseJourney() {
  const args = process.argv.slice(2);
  if (args[0] === '--') args.shift();
  requireJourney(args.length === 2 && args[0] === '--journey' && args[1] === 'J-01', 'cli');
  requireJourney(process.versions.node === '24.18.1', 'node-runtime');
  requireJourney(
    (platform() === 'win32' && arch() === 'x64' && Number(release().split('.')[2]) >= 26_100) ||
      (platform() === 'darwin' && arch() === 'arm64' && Number(release().split('.')[0]) >= 24),
    'host-runtime',
  );
  requireJourney(
    localDebugEnabled() || !Object.keys(process.env).some((name) => DEBUG_SELECTORS.has(name.toUpperCase())),
    'debug-environment',
  );
}

function productEnvironment(executable) {
  const selected = { AI7_E2E_JOURNEY: 'J-01' };
  if (process.env.AI7_E2E_WINDOW !== undefined) selected.AI7_E2E_WINDOW = process.env.AI7_E2E_WINDOW;
  const names =
    process.platform === 'win32'
      ? ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'PATHEXT', 'ComSpec', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE']
      : ['HOME', 'TMPDIR', 'LANG', 'LC_ALL'];
  for (const name of names) {
    const value = process.env[name];
    if (value !== undefined) selected[name] = value;
  }
  if (process.platform === 'win32') {
    const systemRoot = process.env.SystemRoot ?? process.env.WINDIR;
    requireJourney(systemRoot !== undefined && isAbsolute(systemRoot), 'product-environment');
    selected.PATH = [dirname(executable), resolve(systemRoot, 'System32'), resolve(systemRoot)].join(delimiter);
  } else {
    selected.PATH = [dirname(executable), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(delimiter);
  }
  return selected;
}

/** A renderer-target miss's outcome as a check label's word: one of the outcomes `classifyRendererTargetMiss` names. */
function targetMissWord(outcome) {
  switch (outcome) {
    case 'service-start-stalled': return 'service-start-stalled';
    case 'service-start-slow': return 'service-start-slow';
    case 'service-start-exited': return 'service-start-exited';
    case 'service-start-unbounded': return 'service-start-unbounded';
    case 'startup-failed': return 'startup-failed';
    case 'product-exited': return 'product-exited';
    case 'window': return 'window';
    case 'after-readiness': return 'after-readiness';
    default: return 'timeout';
  }
}

/** The service's startup step as a check label's word: one of the fixed steps the trace admits, or `none`. */
function serviceStepWord(step) {
  switch (step) {
    case 'spawned': return 'spawned';
    case 'process': return 'process';
    case 'store': return 'store';
    case 'owners': return 'owners';
    case 'serving': return 'serving';
    case 'stopped': return 'stopped';
    default: return 'none';
  }
}

/** Every startup step main says, as a check label's words (src/main/index.ts and application.ts). */
const LAUNCH_STEP_WORDS = Object.freeze([
  'network-denial',
  'application-import',
  'runtime',
  'arguments',
  'data-root',
  'shell-root',
  'single-instance',
  'single-instance-lock',
  'electron-ready',
  'service-ready',
  'renderer-first-paint',
  'readiness-signal',
]);

/** How far a launch never acquired came, as a check label's word: before main's first step, or at the last step it said. */
function launchStepWord(miss) {
  for (const step of LAUNCH_STEP_WORDS) if (miss.outcome === 'at-step' && miss.step === step) return `at-${step}`;
  return 'before-main';
}

/** What the sample before the launch's timeout found of its main process's CPU, as a check label's word. */
function launchCpuWord(cpu) {
  switch (cpu) {
    case 'idle': return 'idle';
    case 'some': return 'some';
    case 'busy': return 'busy';
    default: return 'unknown';
  }
}

/**
 * The launch's browser was never acquired: the check label names why (Issue #675) — `browser-launch-not-spawned`,
 * `-startup-failed` or `-product-exited`, or else how far main came (`-before-main` or `-at-<step>`) and what the sample
 * found: `-unsampled`, `-gone`, or `-cpu-<idle|some|busy|unknown>-helpers-<n>-prior-<n>`.
 */
function browserLaunchMissLabel(miss) {
  switch (miss.outcome) {
    case 'not-spawned': return 'browser-launch-not-spawned';
    case 'startup-failed': return 'browser-launch-startup-failed';
    case 'product-exited': return 'browser-launch-product-exited';
    default: break;
  }
  const where = launchStepWord(miss);
  if (miss.sampled === 'gone') return `browser-launch-${where}-gone`;
  if (miss.sampled !== 'alive') return `browser-launch-${where}-unsampled`;
  return `browser-launch-${where}-cpu-${launchCpuWord(miss.cpu)}-helpers-${Number(miss.helpers)}-prior-${Number(miss.prior)}`;
}

/**
 * The launch's renderer target did not appear within J-01's budget: fail, naming why from the launch's trace (Issue #675).
 * Main makes the window only once its service is ready, so a launch still at `service-ready` cannot have a target yet; it
 * is watched until the product's own service deadline has passed, never to let it pass, only to say whether the service
 * then became ready (`-slow`), the product gave up on it (`-stalled`), it exited (`-exited`) or neither (`-unbounded`),
 * each `-at-<step>` the service's own startup had reached when the budget passed. Otherwise the check says the product
 * failed or exited, that main was making the window, or that it had said it was ready.
 */
async function rendererTargetMissing(browser) {
  const atBudget = launchTraceNow();
  let trace = atBudget;
  if (waitingForService(atBudget)) {
    const bound = launchInFlight.startedAt + atBudget.lastAt + PRODUCT_SERVICE_READY_TIMEOUT_MS + PRODUCT_SERVICE_READY_MARGIN_MS;
    while (waitingForService(trace) && Date.now() < bound) {
      await new Promise((settle) => setTimeout(settle, 250));
      trace = launchTraceNow();
    }
  }
  // The label is fixed now: the service step when J-01's budget passed, and what the watch then saw.
  const miss = classifyRendererTargetMiss(atBudget, trace);
  // A product that gave up on its startup goes on to stop its service and exit: wait, bounded, for that exit to reach the
  // browser and the trace, so the launch's cleanup finds the product gone rather than going (#694 review).
  if (trace !== null && (trace.failed !== null || trace.exited !== null)) {
    if (browser.isConnected()) {
      await Promise.race([
        new Promise((settle) => browser.once('disconnected', settle)),
        new Promise((settle) => setTimeout(settle, BROWSER_CLOSE_TIMEOUT_MS)),
      ]);
    }
    const exitBound = Date.now() + 5_000;
    while (!browser.isConnected() && launchTraceNow()?.exited === null && Date.now() < exitBound) {
      await new Promise((settle) => setTimeout(settle, 100));
    }
  }
  if (miss.step === null) requireJourney(false, `renderer-target-${targetMissWord(miss.outcome)}`);
  requireJourney(false, `renderer-target-${targetMissWord(miss.outcome)}-at-${serviceStepWord(miss.step)}`);
}

/**
 * Attach to the product's page and wait until its renderer is ready. `onTarget` runs once the page target is found and
 * attached, before that wait (Issue #518): a stall at `renderer-ready` then says the target existed.
 */
async function attachRendererTarget(browser, onTarget = () => undefined) {
  const deadline = Date.now() + PRODUCT_READY_TIMEOUT_MS;
  const withBrowserConnection = (operation) =>
    settleOnBrowserDisconnect(browser, operation, {
      disconnectError: BROWSER_DISCONNECTED,
      coerceRejectionAfterDisconnect: true,
    });
  const rootSession = await awaitCdpOperation(
    withBrowserConnection(browser.newBrowserCDPSession()),
    deadline,
  );
  const sendRoot = (method, params = {}, operationDeadline = Date.now() + PRODUCT_READY_TIMEOUT_MS) =>
    awaitCdpOperation(withBrowserConnection(rootSession.send(method, params)), operationDeadline);
  let pageTarget;
  while (Date.now() < deadline) {
    const { targetInfos } = await sendRoot('Target.getTargets', {}, deadline);
    const pages = targetInfos.filter((target) => target.type === 'page');
    requireJourney(pages.length <= 1, 'renderer-target-count');
    const candidate = pages[0];
    if (candidate?.url === PRODUCT_RENDERER_URL) {
      pageTarget = pages[0];
      break;
    }
    requireJourney(
      candidate === undefined || candidate.url === '' || candidate.url === 'about:blank',
      'renderer-target-url',
    );
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  if (!pageTarget) await rendererTargetMissing(browser);
  const { sessionId } = await sendRoot(
    'Target.attachToTarget',
    {
      targetId: pageTarget.targetId,
      flatten: false,
    },
    deadline,
  );
  onTarget();
  let nextId = 1;
  const pending = new Map();
  let detached = false;
  let closedWithPending = 0;
  sessionProbe = async () => ({
    kind: 'session',
    browserConnected: browser.isConnected(),
    sessionsOpen: detached ? 0 : 1,
    sessionsClosed: detached ? 1 : 0,
    pendingAtClose: closedWithPending,
    pendingNow: pending.size,
    ...(await readWindowState(sendRoot).catch(() => ({ windowsRead: false, windows: 0, visibleWindows: 0, unreadWindows: 0 }))),
  });
  rootSession.on('Target.receivedMessageFromTarget', ({ sessionId: incomingSessionId, message }) => {
    if (incomingSessionId !== sessionId) return;
    let response;
    try {
      response = JSON.parse(message);
    } catch {
      return;
    }
    if (typeof response.id !== 'number') return;
    const completion = pending.get(response.id);
    if (!completion) return;
    pending.delete(response.id);
    if (response.error) completion.reject(RENDERER_CDP_FAILURE);
    else completion.resolve(response.result);
  });
  rootSession.on('Target.detachedFromTarget', ({ sessionId: detachedSessionId }) => {
    if (detachedSessionId !== sessionId) return;
    detached = true;
    closedWithPending = pending.size;
    for (const completion of pending.values()) completion.reject(RENDERER_SESSION_CLOSED);
    pending.clear();
  });
  const send = async (method, params = {}, operationDeadline = Date.now() + PRODUCT_READY_TIMEOUT_MS) => {
    const id = nextId++;
    const remaining = operationDeadline - Date.now();
    requireJourney(remaining > 0, 'renderer-carrier-timeout');
    const response = new Promise((resolveResponse, rejectResponse) => {
      const timeout = setTimeout(() => {
        pending.delete(id);
        rejectResponse(RENDERER_CDP_TIMEOUT);
      }, remaining);
      timeout.unref();
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timeout);
          resolveResponse(value);
        },
        reject: (error) => {
          clearTimeout(timeout);
          rejectResponse(error);
        },
      });
    });
    const dispatch = sendRoot('Target.sendMessageToTarget', {
      sessionId,
      message: JSON.stringify({ id, method, params }),
    }, operationDeadline);
    const [, result] = await Promise.all([dispatch, withBrowserConnection(response)]);
    return result;
  };
  const evaluate = async (expression, operationDeadline) => {
    const response = await send(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
      operationDeadline,
    );
    requireJourney(!response.exceptionDetails, 'renderer-evaluate', response.exceptionDetails);
    return response.result.value;
  };
  await send('Runtime.enable', {}, deadline);
  let latestCarrierError;
  while (Date.now() < deadline) {
    try {
      if (await evaluate(
        `location.href === ${JSON.stringify(PRODUCT_RENDERER_URL)} && typeof window.ai7 === 'object' && document.querySelector('#screen') !== null`,
        deadline,
      )) {
        at('renderer-ready');
        // The shared J-14 dark pass (#935) emulates forced colours through the same session.
        return { evaluate, send: (method, params) => send(method, params) };
      }
      latestCarrierError = undefined;
    } catch (error) {
      if (
        error === BROWSER_DISCONNECTED ||
        error === RENDERER_CDP_TIMEOUT ||
        error === RENDERER_SESSION_CLOSED
      ) {
        throw error;
      }
      latestCarrierError = error;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  if (latestCarrierError !== undefined) {
    throw journeyCheckFailure('J-01', 'renderer-carrier-timeout', { cause: latestCarrierError });
  }
  throw journeyCheckFailure('J-01', 'renderer-carrier-timeout');
}

async function createRendererManager(browser) {
  const rootDeadline = Date.now() + PRODUCT_READY_TIMEOUT_MS;
  const withBrowserConnection = (operation) =>
    settleOnBrowserDisconnect(browser, operation, {
      disconnectError: BROWSER_DISCONNECTED,
      coerceRejectionAfterDisconnect: true,
    });
  const root = await awaitCdpOperation(
    withBrowserConnection(browser.newBrowserCDPSession()),
    rootDeadline,
  );
  const renderers = new Map();
  const pending = new Map();
  const detachedSessions = new Set();
  let closedWithPending = 0;
  let nextId = 1;
  const sendRoot = (method, params = {}, deadline = Date.now() + PRODUCT_READY_TIMEOUT_MS) =>
    awaitCdpOperation(withBrowserConnection(root.send(method, params)), deadline);
  sessionProbe = async () => ({
    kind: 'session',
    browserConnected: browser.isConnected(),
    sessionsOpen: Math.max(0, renderers.size - detachedSessions.size),
    sessionsClosed: detachedSessions.size,
    pendingAtClose: closedWithPending,
    pendingNow: pending.size,
    ...(await readWindowState(sendRoot).catch(() => ({ windowsRead: false, windows: 0, visibleWindows: 0, unreadWindows: 0 }))),
  });
  root.on('Target.receivedMessageFromTarget', ({ sessionId, message }) => {
    let response;
    try {
      response = JSON.parse(message);
    } catch {
      return;
    }
    if (typeof response.id !== 'number') return;
    const key = `${sessionId}:${response.id}`;
    const completion = pending.get(key);
    if (!completion) return;
    pending.delete(key);
    if (response.error) completion.reject(RENDERER_CDP_FAILURE);
    else completion.resolve(response.result);
  });
  root.on('Target.detachedFromTarget', ({ sessionId }) => {
    detachedSessions.add(sessionId);
    for (const [key, completion] of pending) {
      if (!key.startsWith(`${sessionId}:`)) continue;
      pending.delete(key);
      closedWithPending += 1;
      completion.reject(RENDERER_SESSION_CLOSED);
    }
  });
  const attach = async (target) => {
    if (renderers.has(target.targetId)) return renderers.get(target.targetId);
    const attached = (async () => {
      const carrierDeadline = Date.now() + PRODUCT_READY_TIMEOUT_MS;
      const { sessionId } = await sendRoot('Target.attachToTarget', { targetId: target.targetId, flatten: false });
      const send = async (method, params = {}, deadline = Date.now() + PRODUCT_READY_TIMEOUT_MS) => {
        if (detachedSessions.has(sessionId)) throw RENDERER_SESSION_CLOSED;
        const id = nextId++;
        const key = `${sessionId}:${id}`;
        const remaining = deadline - Date.now();
        requireJourney(remaining > 0, 'renderer-carrier-timeout');
        const response = new Promise((resolveResponse, rejectResponse) => {
          const timeout = setTimeout(() => {
            pending.delete(key);
            rejectResponse(RENDERER_CDP_TIMEOUT);
          }, remaining);
          timeout.unref();
          pending.set(key, {
            resolve: (value) => {
              clearTimeout(timeout);
              resolveResponse(value);
            },
            reject: (error) => {
              clearTimeout(timeout);
              rejectResponse(error);
            },
          });
        });
        const dispatch = sendRoot('Target.sendMessageToTarget', {
          sessionId,
          message: JSON.stringify({ id, method, params }),
        }, deadline);
        const [, result] = await Promise.all([dispatch, withBrowserConnection(response)]);
        return result;
      };
      const renderer = {
        targetId: target.targetId,
        // The shared J-14 dark pass (#935) emulates forced colours through the same session.
        send: (method, params) => send(method, params),
        evaluate: async (expression) => {
          const response = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
          requireJourney(!response.exceptionDetails, 'renderer-evaluate', response.exceptionDetails);
          return response.result.value;
        },
      };
      await send('Runtime.enable', {}, carrierDeadline);
      let latestCarrierError;
      while (Date.now() < carrierDeadline) {
        try {
          const response = await send('Runtime.evaluate', {
            expression: `location.href === ${JSON.stringify(PRODUCT_RENDERER_URL)} && typeof window.ai7 === 'object' && document.querySelector('#screen') !== null`,
            awaitPromise: true,
            returnByValue: true,
          }, carrierDeadline);
          requireJourney(!response.exceptionDetails, 'renderer-evaluate', response.exceptionDetails);
          if (response.result.value === true) return renderer;
          latestCarrierError = undefined;
        } catch (error) {
          if (
            error === BROWSER_DISCONNECTED ||
            error === RENDERER_CDP_TIMEOUT ||
            error === RENDERER_SESSION_CLOSED
          ) {
            throw error;
          }
          latestCarrierError = error;
        }
        await new Promise((resolveWait) => setTimeout(resolveWait, 50));
      }
      if (latestCarrierError !== undefined) {
        throw journeyCheckFailure('J-01', 'renderer-carrier-timeout', { cause: latestCarrierError });
      }
      throw journeyCheckFailure('J-01', 'renderer-carrier-timeout');
    })();
    renderers.set(target.targetId, attached);
    try {
      return await attached;
    } catch (error) {
      renderers.delete(target.targetId);
      throw error;
    }
  };
  return {
    list: async () => {
      const pages = (await sendRoot('Target.getTargets')).targetInfos.filter((target) => target.type === 'page');
      requireJourney(
        pages.every((target) =>
          target.url === PRODUCT_RENDERER_URL || target.url === '' || target.url === 'about:blank'),
        'renderer-target-url',
      );
      return Promise.all(pages.filter((target) => target.url === PRODUCT_RENDERER_URL).map(attach));
    },
    close: (targetId) => sendRoot('Target.closeTarget', { targetId }),
  };
}

async function waitForRendererCount(manager, count, location) {
  const deadline = Date.now() + PRODUCT_READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const renderers = await manager.list();
    if (renderers.length === count) return renderers;
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  throw journeyCheckFailure('J-01', location);
}

async function waitFor(renderer, expression, location) {
  const deadline = Date.now() + PRODUCT_READY_TIMEOUT_MS;
  let latestEvaluationError;
  while (Date.now() < deadline) {
    try {
      const matched = await renderer.evaluate(`Promise.resolve(${expression}).then((value)=>Boolean(value))`);
      latestEvaluationError = undefined;
      if (matched) return;
    } catch (error) {
      if (
        error === BROWSER_DISCONNECTED ||
        error === RENDERER_CDP_FAILURE ||
        error === RENDERER_CDP_TIMEOUT ||
        error === RENDERER_SESSION_CLOSED
      ) {
        if (error === BROWSER_DISCONNECTED) browserLifecycleIncomplete = true;
        throw error;
      }
      latestEvaluationError = error;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  if (latestEvaluationError !== undefined) {
    throw journeyCheckFailure('J-01', location, { cause: latestEvaluationError });
  }
  throw journeyCheckFailure('J-01', location);
}

async function waitForTransientControl(renderer, expression, location) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (await renderer.evaluate(`Boolean(${expression})`)) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 2));
  }
  throw journeyCheckFailure('J-01', location);
}

async function assertRenderer(renderer, expression, location) {
  requireJourney(await renderer.evaluate(`Promise.resolve(${expression}).then((value)=>Boolean(value))`), location);
}

async function clickExactButton(renderer, label, location) {
  if (label === '向前浏览' || label === '向后浏览') await assertRenderer(renderer, manuscriptBoundary(label), location);
  if (label === '预览替换') await renderer.evaluate(`Array.from(document.querySelectorAll('.navigation-modes button')).find(button => button.textContent === '替换')?.click()`);
  if (label === '保存') { await renderer.evaluate(`document.querySelector('[data-testid="manuscript-editor"]').dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true }))`); return; }
  await assertRenderer(
    renderer,
    `(() => { const button = Array.from(document.querySelectorAll('button')).find((item) => (item.textContent === ${JSON.stringify(label)} || item.getAttribute('aria-label') === ${JSON.stringify(label)})); if (!button) return false; button.click(); return true; })()`,
    location,
  );
}

async function prepareSourceImportReview(renderer, expectation) {
  const {
    sourceSha256,
    sourceBytes,
    targetBookId = null,
    targetManuscriptState = 'empty',
    expectedReuseSourceVersionId = null,
    scenario = 'source',
  } = expectation;
  await waitFor(
    renderer,
    `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]')`,
    'source-landing',
  );
  await assertRenderer(
    renderer,
    `typeof window.ai7.prepareSourceImportReview === 'function' && typeof window.ai7.commitSourceImport === 'function'`,
    'source-renderer-api',
  );
  await clickExactButton(renderer, '导入稿件', 'source-stage');
  await waitFor(renderer, `document.querySelector('[data-import-target-choices]')`, `${scenario}-target`);
  await assertRenderer(
    renderer,
    `document.querySelectorAll('select[name="import-target"]').length === 1 && (Boolean(document.querySelector('input[name="import-relationship"]:checked')) || Boolean(document.querySelector('[data-import-relationship="source-only"]:not(input)')))`,
    'source-target-unselected',
  );
  await chooseImportTarget(renderer, waitFor, targetBookId === null ? 'new-book' : `existing-book:${targetBookId}`, 'source-target-select');
  await waitFor(renderer, `document.querySelector('[data-import-relationship-choices]')`, 'source-relationship');
  await assertRenderer(
    renderer,
    `(() => { const source = document.querySelector('[data-import-relationship="source-only"]'); const manuscript = document.querySelector('[data-import-relationship="first-manuscript"]'); const reimport = document.querySelector('[data-import-relationship="reimport"]'); return source && ${targetBookId !== null && targetManuscriptState === 'populated' ? '!manuscript && reimport && !reimport.checked && source.checked' : 'manuscript && !reimport'}; })()`,
    'source-relationship-unselected',
  );
  await assertRenderer(
    renderer,
    `(() => { const source = document.querySelector('[data-import-relationship="source-only"]'); if (!source) return false; source.click(); return true; })()`,
    'source-relationship-select',
  );
  if (targetBookId === null) {
    await waitFor(renderer, `document.querySelector('[data-screen="title"] #book-title')`, 'source-new-book-title');
    await assertRenderer(
      renderer,
      `!document.querySelector('[data-fidelity-category]') && document.querySelector('#book-title')?.value.length > 0`,
      'source-new-book-no-fidelity',
    );
    await clickExactButton(renderer, '查看导入详情', 'source-new-book-review');
  } else if (expectedReuseSourceVersionId !== null) {
    await waitFor(renderer, `document.querySelector('[data-source-version-reuse-choices]')`, 'source-reuse-required');
    await assertRenderer(
      renderer,
      // Issue #1410 item 32B: the same-Book match is chosen to begin with.
      `(() => { const reuse = document.querySelector('[data-reuse-source-version-id=${JSON.stringify(expectedReuseSourceVersionId)}]'); return reuse && (reuse instanceof HTMLInputElement ? reuse.checked : reuse.textContent.includes('沿用')); })()`,
      'source-reuse-preselected',
    );
    await assertRenderer(
      renderer,
      `(() => { const reuse = document.querySelector('[data-reuse-source-version-id=${JSON.stringify(expectedReuseSourceVersionId)}]'); if (!reuse) return false; reuse.click(); return true; })()`,
      'source-reuse-select',
    );
    await waitFor(renderer, `document.querySelector('[data-prepare-source-import-review=${JSON.stringify(targetBookId)}]')`, 'source-reuse-review-action');
    await clickExactButton(renderer, '查看导入详情', 'source-reuse-review');
  } else {
    await waitFor(renderer, `document.querySelector('[data-prepare-source-import-review=${JSON.stringify(targetBookId)}]')`, 'source-existing-review-action');
    await assertRenderer(
      renderer,
      `!document.querySelector('[data-source-version-reuse-choices]')`,
      'source-cross-book-no-reuse',
    );
    await clickExactButton(renderer, '查看导入详情', 'source-existing-review');
  }
  await waitFor(renderer, `document.querySelector('[data-screen="review"] [data-import-review-kind="source-only"]')`, 'source-review');
  await assertRenderer(
    renderer,
    `(() => { const review = document.querySelector('[data-import-review-kind="source-only"]'); const target = review?.querySelector('[data-source-review-target]'); return target?.dataset.bookId && target.dataset.stableIdentity === 'book:' + target.dataset.bookId && review.querySelector('[data-source-sha256]')?.textContent === ${JSON.stringify(sourceSha256)} && review.querySelector('[data-source-bytes]')?.textContent === ${JSON.stringify(String(sourceBytes))}; })()`,
    'source-review-target-boundary',
  );
  await assertRenderer(
    renderer,
    `(() => { const review = document.querySelector('[data-import-review-kind="source-only"]'); const contentDigest = review?.querySelector('[data-content-digest]')?.textContent ?? ''; const structureDigest = review?.querySelector('[data-structure-digest]')?.textContent ?? ''; const acquiredAt = review?.querySelector('[data-acquired-at]')?.dataset.acquiredAt ?? ''; return /^[0-9a-f]{64}$/.test(contentDigest) && /^[0-9a-f]{64}$/.test(structureDigest) && acquiredAt.length >= 20 && acquiredAt.includes('T') && acquiredAt.endsWith('Z'); })()`,
    'source-review-digests-acquisition',
  );
  await assertRenderer(
    renderer,
    `(() => { const review=document.querySelector('[data-import-review-kind="source-only"]'); return review?.textContent.includes('来源材料记录') && !review.textContent.includes('明确不会发生') && !review.querySelector('.dimension-list') && Array.from(review.querySelectorAll('.commit-bar button')).some(button=>!button.disabled); })()`,
    'source-review-effects',
  );
  await assertRenderer(
    renderer,
    `(() => { const review = document.querySelector('[data-import-review-kind="source-only"]'); return !review?.querySelector('[data-fidelity-category]') && !review?.textContent.includes('固定工作流程方案') && !review?.textContent.includes('原生 Profile'); })()`,
    'source-review-no-manuscript-objects',
  );
  if (targetBookId !== null) {
    await assertRenderer(
      renderer,
      `document.querySelector('[data-source-review-target]')?.dataset.bookId === ${JSON.stringify(targetBookId)}`,
      'source-review-exact-existing-target',
    );
  }
  return renderer.evaluate(`(() => { const target = document.querySelector('[data-source-review-target]'); return { bookId: target?.dataset.bookId, stableIdentity: target?.dataset.stableIdentity, disposition: document.querySelector('[data-source-version-disposition]')?.dataset.sourceVersionDisposition }; })()`);
}

async function commitPreparedSourceImport(renderer, expectation = {}) {
  const { expectInterruption = false, holdCompletionPaint = false } = expectation;
  if (holdCompletionPaint) {
    await assertRenderer(
      renderer,
      `(() => { let frameId = 0; globalThis.__ai7HeldCompletionFrames = []; globalThis.requestAnimationFrame = (callback) => { globalThis.__ai7HeldCompletionFrames.push(callback); frameId += 1; return frameId; }; return true; })()`,
      'source-completion-paint-held',
    );
  }
  await assertRenderer(
    renderer,
    `(() => { const commit = document.querySelector('[data-commit-source-import]'); if (!commit) return false; commit.click(); return true; })()`,
    'source-commit',
  );
  if (expectInterruption) {
    await waitFor(renderer, `document.documentElement.dataset.ai7ServiceState === 'interrupted'`, 'source-commit-interrupted');
    await assertRenderer(renderer, `!document.querySelector('[data-screen="imported"]')`, 'source-no-optimistic-completion');
    return null;
  }
  await waitFor(renderer, `document.querySelector('[data-screen="imported"]')`, 'source-imported');
  if (holdCompletionPaint) {
    await waitFor(renderer, `globalThis.__ai7HeldCompletionFrames?.length === 1`, 'source-completion-awaits-paint');
    return null;
  }
  await waitFor(
    renderer,
    `document.documentElement.dataset.ai7ImportCompletionAcknowledged === 'true'`,
    'source-completion-acknowledged',
  );
  await assertRenderer(
    renderer,
    `(() => { const screen = document.querySelector('[data-screen="imported"]'); const source = screen?.querySelector('[data-view-source-version-id]'); const record = screen?.querySelector('[data-view-source-import-record-id]'); const actions = source?.closest('.button-row'); const labels = Array.from(actions?.querySelectorAll(':scope > button') ?? [], (button) => button.textContent); return Boolean(screen?.querySelector('[data-import-commit-id]')) && source && !source.disabled && record && !record.disabled && actions === record.closest('.button-row') && labels[0] === '查看来源材料' && labels[1] === '查看来源导入记录'; })()`,
    'source-completion-actions',
  );
  const identities = await renderer.evaluate(`(() => {
    const overview = document.querySelector('[data-screen="imported"] .book-overview');
    const source = document.querySelector('[data-view-source-version-id]');
    const record = document.querySelector('[data-view-source-import-record-id]');
    return { bookId: overview?.dataset.bookId, commitId: overview?.dataset.importCommitId, sourceVersionId: source?.dataset.viewSourceVersionId, sourceImportRecordId: record?.dataset.viewSourceImportRecordId };
  })()`);
  requireJourney(
    /^[0-9a-f-]{36}$/i.test(identities?.bookId ?? '') &&
      /^[0-9a-f-]{36}$/i.test(identities?.commitId ?? '') &&
      /^[0-9a-f-]{36}$/i.test(identities?.sourceVersionId ?? '') &&
      /^[0-9a-f-]{36}$/i.test(identities?.sourceImportRecordId ?? ''),
    'source-completion-identities',
  );
  await assertRenderer(
    renderer,
    `(() => { const button = document.querySelector('[data-view-source-version-id]'); if (!button) return false; button.click(); return true; })()`,
    'source-view-source',
  );
  await assertRenderer(
    renderer,
    `document.querySelector('.record-detail[data-record-kind="source"]')?.textContent.includes(${JSON.stringify(identities.sourceVersionId)})`,
    'source-version-inspection',
  );
  await assertRenderer(
    renderer,
    `(() => { const button = document.querySelector('[data-view-source-import-record-id]'); if (!button) return false; button.click(); return true; })()`,
    'source-view-import-record',
  );
  const record = await renderer.evaluate(`(() => { const detail = document.querySelector('.record-detail[data-record-kind="source-import-record"]'); const values = {}; for (const label of detail?.querySelectorAll('dt') ?? []) values[label.textContent] = label.nextElementSibling?.textContent; return values; })()`);
  requireJourney(
    record?.['来源导入记录 ID'] === identities.sourceImportRecordId &&
      record?.['原子提交 ID'] === identities.commitId &&
      record?.['所属图书 ID'] === identities.bookId &&
      record?.['来源版本 ID'] === identities.sourceVersionId &&
      /^[0-9a-f-]{36}$/i.test(record?.['来源记录 ID'] ?? '') &&
      record?.['保留字节数'] === String(SAMPLE1_BYTES) &&
      record?.['保留文件 SHA-256'] === SAMPLE1_SHA256 &&
      /^[0-9a-f]{64}$/.test(record?.['保留内容摘要'] ?? '') &&
      /^[0-9a-f]{64}$/.test(record?.['保留结构摘要'] ?? '') &&
      /^[0-9a-f]{64}$/.test(record?.['记录摘要'] ?? ''),
    'source-import-record-inspection',
  );
  return { ...identities, provenanceId: record['来源记录 ID'] };
}

async function prepareManuscriptReimportReview(renderer, expectation) {
  const {
    targetBookId,
    lineageStatus,
    lineageSourceVersionId = null,
    expectedReuseSourceVersionId = null,
    changed,
    degraded = false,
    dirtyCheckpoint = false,
    cancelPreparationOnce = false,
    start = 'landing',
    scenario,
  } = expectation;
  requireJourney(start === 'landing' || start === 'target', `${scenario}-start`);
  at('reimport-pre-review');
  if (start === 'landing') {
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, `${scenario}-landing`);
    await clickExactButton(renderer, '导入稿件', `${scenario}-stage`);
    await waitFor(renderer, `document.querySelector('[data-import-target-choices]')`, `${scenario}-target`);
  } else {
    await waitFor(renderer, `document.querySelector('[data-import-target-choices]')`, `${scenario}-target`);
  }
  await chooseImportTarget(renderer, waitFor, `existing-book:${targetBookId}`, `${scenario}-target-select`);
  await waitFor(renderer, `document.querySelector('[data-import-relationship-choices]')`, `${scenario}-relationship`);
  await assertRenderer(
    renderer,
    `(() => { const source = document.querySelector('[data-import-relationship="source-only"]'); const reimport = document.querySelector('[data-import-relationship="reimport"]'); return source && source.checked && reimport && !reimport.checked && !document.querySelector('[data-import-relationship="first-manuscript"]'); })()`,
    `${scenario}-relationship-unselected`,
  );
  await assertRenderer(
    renderer,
    `(() => { const reimport = document.querySelector('[data-import-relationship="reimport"]'); if (!reimport) return false; reimport.click(); return true; })()`,
    `${scenario}-relationship-select`,
  );
  await waitFor(renderer, `document.querySelector('[data-reimport-lineage-choices]') && document.querySelector('[data-reimport-source-version-choices]')`, `${scenario}-choices`);
  await assertRenderer(
    renderer,
    // Issue #1410 item 32B: a lineage and a source result are chosen to begin with, so the prepare action shows at once.
    `(document.querySelector('input[name="reimport-lineage"]:checked') !== null || document.querySelector('[data-reimport-lineage-choices][data-reimport-lineage="unconfirmed"]') !== null) && document.querySelector('[data-reimport-source-version-choices]') !== null && document.querySelector('[data-prepare-manuscript-reimport]') !== null`,
    `${scenario}-choices-preselected`,
  );
  const lineageSelector = lineageStatus === 'verified'
    ? `[data-reimport-lineage="verified-source-version"][data-source-version-id=${JSON.stringify(lineageSourceVersionId)}]`
    : '[data-reimport-lineage="unconfirmed"]';
  await assertRenderer(
    renderer,
    `(() => { const lineage = document.querySelector(${JSON.stringify(lineageSelector)}); if (!lineage) return false; if (lineage instanceof HTMLInputElement) lineage.click(); return true; })()`,
    `${scenario}-lineage-select`,
  );
  const sourceSelector = expectedReuseSourceVersionId === null
    ? '[data-create-source-version="true"]'
    : `[data-reuse-source-version-id=${JSON.stringify(expectedReuseSourceVersionId)}]`;
  await waitFor(renderer, `document.querySelector(${JSON.stringify(sourceSelector)})`, `${scenario}-source-choice`);
  await assertRenderer(
    renderer,
    `(() => { const source = document.querySelector(${JSON.stringify(sourceSelector)}); if (!source) return false; return source.textContent.includes('这个文件'); })()`,
    `${scenario}-source-select`,
  );
  at('single-answer-sentences');
  await assertRenderer(renderer, `document.querySelector('[data-reimport-source-version-choices]')?.textContent.includes('这个文件') && !document.querySelector('[data-reimport-source-version-choices] input')`, 'reimport-source-sentence');
  at('import-page-primary-visible');
  await assertImportPrimary(renderer, waitFor, 'reimport-primary');
  at('reimport-pre-review');
  const stagedSourceIdentity = await renderer.evaluate(`(() => ({
    sha256: document.querySelector('[data-source-sha256]')?.textContent,
    bytes: document.querySelector('[data-source-bytes]')?.textContent,
  }))()`);
  await waitFor(renderer, `document.querySelector('[data-prepare-manuscript-reimport=${JSON.stringify(targetBookId)}]')`, `${scenario}-prepare-action`);
  await clickExactButton(renderer, '准备稿件重新导入比较', `${scenario}-prepare`);
  if (cancelPreparationOnce) {
    await waitForTransientControl(
      renderer,
      `(() => { const cancel = document.querySelector('[data-cancel-reimport-preparation]:not([hidden])'); const completed = Number(cancel?.dataset.jobProgressCompleted); const total = Number(cancel?.dataset.jobProgressTotal); return Boolean(cancel) && completed > 0 && completed < total; })()`,
      `${scenario}-prepare-progress`,
    );
    const progress = await renderer.evaluate(`(() => { const cancel = document.querySelector('[data-cancel-reimport-preparation]:not([hidden])'); return { completed: Number(cancel?.dataset.jobProgressCompleted), total: Number(cancel?.dataset.jobProgressTotal) }; })()`);
    requireJourney(progress?.completed > 0 && progress.completed < progress.total, `${scenario}-prepare-progress-running`);
    await waitForTransientControl(
      renderer,
      `(() => { const cancel = document.querySelector('[data-cancel-reimport-preparation]:not([hidden])'); const completed = Number(cancel?.dataset.jobProgressCompleted); const total = Number(cancel?.dataset.jobProgressTotal); return completed >= ${progress.completed} && completed < total; })()`,
      `${scenario}-prepare-progress-monotonic`,
    );
    await assertRenderer(
      renderer,
      `(() => { const cancel = document.querySelector('[data-cancel-reimport-preparation]:not([hidden]):not(:disabled)'); if (!cancel) return false; cancel.click(); return true; })()`,
      `${scenario}-prepare-cancel`,
    );
    await waitFor(
      renderer,
      `document.querySelector('#persistence-status')?.textContent.includes('准备已取消') && !document.querySelector('[data-import-review-kind="reimport"]') && !document.querySelector('[data-prepare-manuscript-reimport]')?.disabled`,
      `${scenario}-prepare-cancelled`,
    );
    await assertRenderer(
      renderer,
      `(() => { const lineage=document.querySelector(${JSON.stringify(lineageSelector)}); const source=document.querySelector(${JSON.stringify(sourceSelector)}); return (lineage instanceof HTMLInputElement ? lineage.checked : lineage?.dataset.reimportLineage==='unconfirmed') && source && !source.querySelector('input') && (${JSON.stringify(expectedReuseSourceVersionId)} === null ? source.dataset.createSourceVersion==='true' : source.dataset.reuseSourceVersionId===${JSON.stringify(expectedReuseSourceVersionId)}); })()`,
      `${scenario}-prepare-cancel-preserves-selection`,
    );
    await clickExactButton(renderer, '准备稿件重新导入比较', `${scenario}-prepare-retry`);
  }
  await waitFor(renderer, `document.querySelector('[data-screen="review"] [data-import-review-kind="reimport"]') || document.querySelector('#persistence-status')?.dataset.tone === 'error'`, `${scenario}-review`);
  const preparationFailure = await renderer.evaluate(`document.querySelector('#persistence-status')?.dataset.tone === 'error' ? document.querySelector('#persistence-status')?.textContent : null`);
  requireJourney(preparationFailure === null, `${scenario}-review-valid`);
  await waitFor(renderer, `document.querySelector('[data-reimport-mappings="ready"]')`, `${scenario}-mappings`);
  await assertRenderer(
    renderer,
    `(() => { const review = document.querySelector('[data-import-review-kind="reimport"]'); const text = review?.textContent ?? ''; const changedMappings = review?.querySelectorAll('article.reimport-group[data-reimport-group-verb=""]').length ?? 0; const values = Object.fromEntries(Array.from(review?.querySelectorAll('dt') ?? [], (label) => [label.textContent, label.nextElementSibling?.textContent])); const exactSource = review?.querySelector('[data-reimport-source-sha256]'); const lineageExact = ${lineageStatus === 'verified' ? `values['来源关系版本 ID'] === ${JSON.stringify(lineageSourceVersionId)} && /^[0-9a-f-]{36}$/i.test(values['来源关系修订版 ID'] ?? '')` : `values['来源关系版本 ID'] === undefined && values['来源关系修订版 ID'] === undefined`}; return review?.dataset.reimportLineageStatus === ${JSON.stringify(lineageStatus)} && review.dataset.reimportComparisonKind === ${JSON.stringify(lineageStatus === 'verified' ? 'three-way' : 'two-way')} && /^[0-9a-f-]{36}$/i.test(values['当前固定点修订版 ID'] ?? '') && /^[0-9a-f]{64}$/.test(values['当前固定点修订版摘要'] ?? '') && lineageExact && exactSource?.dataset.reimportSourceSha256 === ${JSON.stringify(stagedSourceIdentity.sha256)} && exactSource.dataset.reimportSourceBytes === ${JSON.stringify(stagedSourceIdentity.bytes)} && text.includes(${JSON.stringify(lineageStatus === 'verified' ? '来源关系已确认' : '来源关系未确认')}) && text.includes(${JSON.stringify(dirtyCheckpoint ? '已将当前编辑保存为修订版' : '当前稿件已保存')}) && !text.includes('明确不会发生') && !text.includes('不授予或执行模型提供方传输') && !text.includes('不导出、不发送、不交付、不发布') && ${changed ? 'changedMappings > 0 && review.dataset.reimportCommitReady === "false"' : `changedMappings === 0 && review.dataset.reimportCommitReady === "${degraded ? 'false' : 'true'}" && text.includes("未发现稿件变化")`} && ${degraded ? "Boolean(review.querySelector('[data-accept-reimport-degradation]')) && text.includes('提交本次重新导入即接受上面列出的全部降级')" : "!review.querySelector('[data-accept-reimport-degradation]')"}; })()`,
    `${scenario}-review-contract`,
  );
  at('fidelity-one-sentence');
  await assertFidelityFold(renderer, waitFor, 'comparison-fidelity');
  at('review');
}

async function manuscriptReimportReviewProof(renderer, scenario) {
  await waitFor(renderer, `document.querySelector('[data-reimport-mappings="ready"]')`, `${scenario}-proof-mappings`);
  const proof = await renderer.evaluate(`(() => {
    const review = document.querySelector('[data-import-review-kind="reimport"]');
    const values = Object.fromEntries(Array.from(review?.querySelectorAll('dt') ?? [], (label) => [label.textContent, label.nextElementSibling?.textContent]));
    return {
      draftId: review?.dataset.reimportDraftId,
      draftVersion: review?.dataset.reimportDraftVersion,
      reviewDigest: review?.dataset.reimportReviewDigest,
      commitAttemptId: review?.dataset.reimportCommitAttemptId,
      lineageStatus: review?.dataset.reimportLineageStatus,
      comparisonKind: review?.dataset.reimportComparisonKind,
      commitReady: review?.dataset.reimportCommitReady,
      comparisonDigest: review?.querySelector('[data-comparison-digest]')?.dataset.comparisonDigest,
      checkpointRevisionId: values['当前固定点修订版 ID'],
      checkpointRevisionDigest: values['当前固定点修订版摘要'],
      lineageSourceVersionId: values['来源关系版本 ID'],
      lineageRevisionId: values['来源关系修订版 ID'],
      sourceSha256: review?.querySelector('[data-reimport-source-sha256]')?.dataset.reimportSourceSha256,
      sourceBytes: review?.querySelector('[data-reimport-source-sha256]')?.dataset.reimportSourceBytes,
      groups: Array.from(review?.querySelectorAll('article.reimport-group') ?? [], (row) => [row.dataset.reimportGroupId, row.dataset.reimportGroupVerb]),
    };
  })()`);
  requireJourney(
    /^[0-9a-f-]{36}$/i.test(proof?.draftId ?? '') && /^\d+$/.test(proof?.draftVersion ?? '') &&
      /^[0-9a-f]{64}$/.test(proof?.reviewDigest ?? '') &&
      (proof?.commitAttemptId === '' || /^[0-9a-f-]{36}$/i.test(proof?.commitAttemptId ?? '')) &&
      /^(verified|unconfirmed)$/.test(proof?.lineageStatus ?? '') &&
      /^(three-way|two-way)$/.test(proof?.comparisonKind ?? '') &&
      /^[0-9a-f]{64}$/.test(proof?.comparisonDigest ?? '') &&
      /^[0-9a-f-]{36}$/i.test(proof?.checkpointRevisionId ?? '') &&
      /^[0-9a-f]{64}$/.test(proof?.checkpointRevisionDigest ?? '') &&
      /^[0-9a-f]{64}$/.test(proof?.sourceSha256 ?? '') &&
      /^\d+$/.test(proof?.sourceBytes ?? '') &&
      Array.isArray(proof?.groups) && proof.groups.length <= REIMPORT_GROUP_PAGE_SIZE &&
      proof.groups.every(([groupId, verb]) => /^[0-9a-f-]{36}$/i.test(groupId ?? '') && /^(|rewrite|split|merge|delete)$/.test(verb ?? '-')),
    `${scenario}-proof-valid`,
  );
  return proof;
}

async function assertBoundedHistoryGraph(renderer, expectedRevisionCount, expectedRecordCount, scenario) {
  const page = async () => renderer.evaluate(`(() => ({
    items: Array.from(document.querySelectorAll('.book-overview button[data-record-kind="revision"], .book-overview button[data-record-kind="source-import-record"], .book-overview button[data-record-kind="manuscript-reimport-record"]'), (button) => ({
      id: button.dataset.recordId,
      kind: button.dataset.recordKind,
    })),
    older: Boolean(document.querySelector('.book-overview [data-book-history-previous]')),
    newer: Boolean(document.querySelector('.book-overview [data-book-history-next]')),
  }))()`);
  const latest = await page();
  requireJourney(Array.isArray(latest?.items) && latest.items.length > 0 && latest.items.length <= 8,
    `${scenario}-history-latest-bounded`);
  const seen = new Map();
  let current = latest;
  while (true) {
    for (const item of current.items) {
      requireJourney(typeof item.id === 'string' && !seen.has(item.id), `${scenario}-history-no-duplicate`);
      seen.set(item.id, item.kind);
    }
    if (!current.older) break;
    const priorIds = current.items.map((item) => item.id);
    await assertRenderer(renderer, `(() => { const older = document.querySelector('.book-overview [data-book-history-previous]:not(:disabled)'); if (!older) return false; older.click(); return true; })()`, `${scenario}-history-older`);
    await waitFor(renderer, `JSON.stringify(Array.from(document.querySelectorAll('.book-overview button[data-record-kind="revision"], .book-overview button[data-record-kind="source-import-record"], .book-overview button[data-record-kind="manuscript-reimport-record"]'), (button) => button.dataset.recordId)) !== ${JSON.stringify(JSON.stringify(priorIds))}`, `${scenario}-history-older-ready`);
    current = await page();
    requireJourney(current.items.length > 0 && current.items.length <= 8, `${scenario}-history-page-bounded`);
  }
  requireJourney(
    Array.from(seen.values()).filter((kind) => kind === 'revision').length === expectedRevisionCount &&
      Array.from(seen.values()).filter((kind) => kind === 'manuscript-reimport-record').length === expectedRecordCount,
    `${scenario}-history-exact-graph-counts`,
  );
  while (current.newer) {
    const priorIds = current.items.map((item) => item.id);
    await assertRenderer(renderer, `(() => { const newer = document.querySelector('.book-overview [data-book-history-next]:not(:disabled)'); if (!newer) return false; newer.click(); return true; })()`, `${scenario}-history-newer`);
    await waitFor(renderer, `JSON.stringify(Array.from(document.querySelectorAll('.book-overview button[data-record-kind="revision"], .book-overview button[data-record-kind="source-import-record"], .book-overview button[data-record-kind="manuscript-reimport-record"]'), (button) => button.dataset.recordId)) !== ${JSON.stringify(JSON.stringify(priorIds))}`, `${scenario}-history-newer-ready`);
    current = await page();
  }
  requireJourney(JSON.stringify(current.items.map((item) => item.id)) === JSON.stringify(latest.items.map((item) => item.id)),
    `${scenario}-history-roundtrip-exact-latest`);
}

async function assertCommittedManuscriptReimport(renderer, expectation) {
  const {
    changed,
    lineageStatus,
    degraded = false,
    expectedRevisionCount,
    expectedRecordCount,
    expectedGroupVerbs = null,
    scenario,
  } = expectation;
  // A reimport returns to the manuscript with its result (V2-UX-IMP-056; Issue #412), not to the Book Work Overview.
  at('reimport-landed');
  await waitFor(renderer, `document.querySelector('[data-screen="editor"] section.reimport-landing[data-import-commit-id]')`, `${scenario}-landed`);
  await waitFor(renderer, `document.documentElement.dataset.ai7ImportCompletionAcknowledged === 'true'`, `${scenario}-acknowledged`);
  await assertRenderer(
    renderer,
    `(() => { const landing = document.querySelector('[data-screen="editor"] section.reimport-landing'); return landing?.dataset.reimportResultKind === ${JSON.stringify(changed ? 'changed' : 'no-change')} && landing.querySelector('h3')?.textContent === ${JSON.stringify(changed ? '稿件已重新导入' : '未发现稿件变化')} && Boolean(document.querySelector('[data-screen="editor"] [data-testid="manuscript-editor"] [data-block-id]')) && Boolean(landing.querySelector('[data-view-reimport-record-id]')) && Boolean(landing.querySelector('[data-dismiss-reimport-landing]')) && Number(landing.dataset.reimportUnfollowedMarks) === landing.querySelectorAll('[data-reimport-unfollowed-mark-id]').length; })()`,
    `${scenario}-result-counts`,
  );
  const identities = await renderer.evaluate(`(() => { const landing = document.querySelector('[data-screen="editor"] section.reimport-landing'); return { bookId: document.querySelector('.editor-shell')?.dataset.bookId, commitId: landing?.dataset.importCommitId, reimportRecordId: landing?.querySelector('[data-view-reimport-record-id]')?.dataset.viewReimportRecordId }; })()`);
  requireJourney(
    /^[0-9a-f-]{36}$/i.test(identities?.bookId ?? '') && /^[0-9a-f-]{36}$/i.test(identities?.commitId ?? '') &&
      /^[0-9a-f-]{36}$/i.test(identities?.reimportRecordId ?? ''),
    `${scenario}-identities`,
  );
  const route = await renderer.evaluate(`window.ai7.getBookWorkbenchRoute()`);
  requireJourney(
    route?.kind === 'book' && route.bookId === identities.bookId,
    `${scenario}-exact-book-route-owned`,
  );
  await assertRenderer(
    renderer,
    `(() => { const direct = document.querySelector('section.reimport-landing [data-view-reimport-record-id]'); if (!direct || direct.disabled) return false; direct.click(); const detail = document.querySelector('.record-detail[data-record-kind="manuscript-reimport-record"]'); const values = Object.fromEntries(Array.from(detail?.querySelectorAll('dt') ?? [], (label) => [label.textContent, label.nextElementSibling?.textContent])); const revisionIdentityValid = ${changed ? "/^[0-9a-f-]{36}$/i.test(values['结果修订版 ID'] ?? '')" : "values['结果修订版 ID'] === '—'"}; const fidelityItems = detail?.querySelectorAll('details.degradation-disclosure:first-of-type li').length ?? 0; const degradationValid = ${degraded ? "/^[0-9a-f-]{36}$/i.test(values['导入降级决定 ID'] ?? '') && values['保真结果']?.includes('含已接受的降级')" : "values['导入降级决定 ID'] === '—' && values['保真结果']?.includes('完整保留')"}; const verbs = Array.from(detail?.querySelectorAll('.reimport-record-groups li') ?? [], (row) => row.dataset.reimportGroupVerb); const verbsValid = ${expectedGroupVerbs === null ? "verbs.every((verb) => ['rewrite', 'split', 'merge', 'delete'].includes(verb))" : `JSON.stringify(verbs) === ${JSON.stringify(JSON.stringify(expectedGroupVerbs))}`}; return values['稿件重新导入记录 ID'] === ${JSON.stringify(identities.reimportRecordId)} && values['原子提交 ID'] === ${JSON.stringify(identities.commitId)} && values['来源关系'] === ${JSON.stringify(lineageStatus === 'verified' ? '来源关系已确认' : '来源关系未确认')} && values['比较方式'] === ${JSON.stringify(lineageStatus === 'verified' ? '三方比较' : '两方比较')} && values['结果'] === ${JSON.stringify(changed ? '稿件已重新导入' : '未发现稿件变化')} && revisionIdentityValid && fidelityItems === 10 && degradationValid && verbsValid && /^[0-9a-f]{64}$/.test(values['比较摘要'] ?? '') && /^[0-9a-f]{64}$/.test(values['解决摘要'] ?? '') && /^[0-9a-f]{64}$/.test(values['记录摘要'] ?? ''); })()`,
    `${scenario}-direct-record-inspection`,
  );
  const recordIdentity = await renderer.evaluate(`(() => { const values = Object.fromEntries(Array.from(document.querySelectorAll('.record-detail[data-record-kind="manuscript-reimport-record"] dt'), (label) => [label.textContent, label.nextElementSibling?.textContent])); return { sourceVersionId: values['来源版本 ID'], resultingRevisionId: values['结果修订版 ID'] }; })()`);
  requireJourney(/^[0-9a-f-]{36}$/i.test(recordIdentity?.sourceVersionId ?? ''), `${scenario}-source-version`);
  // The Book's records are one step away, through the manuscript's 资料与记录 group.
  at('reimport-history');
  await sidebarNavigate(renderer, SIDEBAR.section('overview'), `${scenario}-to-overview`);
  await waitFor(renderer, `document.querySelector('[data-screen="book-overview"] .book-overview[data-book-id=${JSON.stringify(identities.bookId)}]')`, `${scenario}-overview`);
  await assertBoundedHistoryGraph(renderer, expectedRevisionCount, expectedRecordCount, scenario);
  return { ...identities, ...recordIdentity };
}

async function resolveAndCommitManuscriptReimport(renderer, expectation) {
  const { changed, scenario, expectInterruption = false, cancelCommitOnce = false, verbs = {} } = expectation;
  at('reimport-resolve');
  while (true) {
    await waitFor(
      renderer,
      `document.querySelector('[data-reimport-mappings="failed"]') || (document.querySelector('[data-reimport-mappings="ready"]') && (document.querySelector('[data-accept-reimport-degradation]:not(:disabled)') || document.querySelector('[data-reimport-verb-choice]:not(:disabled)') || document.querySelector('[data-reimport-next-page]:not(:disabled)') || document.querySelector('[data-import-review-kind="reimport"]')?.dataset.reimportCommitReady === 'true'))`,
      `${scenario}-mapping-page`,
    );
    const mappingFailure = await renderer.evaluate(`document.querySelector('[data-reimport-mappings="failed"]')?.textContent ?? null`);
    requireJourney(mappingFailure === null, `${scenario}-mapping-page-valid`);
    const row = await renderer.evaluate(`(() => { const row = document.querySelector('article.reimport-group[data-reimport-group-verb=""]'); return row ? { groupId: row.dataset.reimportGroupId, ordinal: Number(row.dataset.reimportGroupOrdinal), verbs: Array.from(row.querySelectorAll('[data-reimport-verb-choice]'), (choice) => choice.dataset.reimportVerbChoice) } : null; })()`);
    if (row === null) {
      const nextPage = await renderer.evaluate(`document.querySelector('[data-reimport-next-page]')?.dataset.reimportNextPage ?? null`);
      if (nextPage === null) break;
      const firstGroup = await renderer.evaluate(`document.querySelector('article.reimport-group')?.dataset.reimportGroupId ?? null`);
      await assertRenderer(renderer, `(() => { const next = document.querySelector('[data-reimport-next-page]:not(:disabled)'); if (!next) return false; next.click(); return true; })()`, `${scenario}-next-mapping-page`);
      await waitFor(renderer, `document.querySelector('[data-reimport-mappings="ready"]') && document.querySelector('article.reimport-group')?.dataset.reimportGroupId !== ${JSON.stringify(firstGroup)}`, `${scenario}-next-mapping-page-ready`);
      continue;
    }
    // No verb is preselected (V2-UX-IMP-041): the scenario's, else 改写与新增 where the row has new paragraphs, else 删除.
    const verb = verbs[row.ordinal] ?? (row.verbs.includes('rewrite') ? 'rewrite' : 'delete');
    // The row's ordinal is read from the page, so only its number reaches the label; the verb goes to the debug detail.
    requireJourney(row.verbs.includes(verb), `${scenario}-row-${Number(row.ordinal)}-admits-verb`, { verb });
    const resolvingVersion = await renderer.evaluate(`document.querySelector('[data-import-review-kind="reimport"]')?.dataset.reimportDraftVersion`);
    await assertRenderer(
      renderer,
      `(() => { const choose = document.querySelector('[data-reimport-verb-choice=${JSON.stringify(verb)}][data-reimport-group-id=${JSON.stringify(row.groupId)}]:not(:disabled)'); if (!choose) return false; choose.click(); return true; })()`,
      `${scenario}-resolve-row-${Number(row.ordinal)}`,
    );
    await waitFor(
      renderer,
      `document.querySelector('[data-import-review-kind="reimport"]')?.dataset.reimportDraftVersion !== ${JSON.stringify(resolvingVersion)} || document.querySelector('#persistence-status')?.dataset.tone === 'error'`,
      `${scenario}-resolution-persisted`,
    );
    const resolutionFailure = await renderer.evaluate(`document.querySelector('#persistence-status')?.dataset.tone === 'error' ? document.querySelector('#persistence-status')?.textContent : null`);
    requireJourney(resolutionFailure === null, `${scenario}-resolution-valid`);
  }
  await assertRenderer(
    renderer,
    `Boolean(document.querySelector('[data-commit-manuscript-reimport]:not(:disabled)'))`,
    `${scenario}-commit-ready`,
  );
  at('reimport-commit');
  const commitProof = await manuscriptReimportReviewProof(renderer, `${scenario}-commit-input`);
  const beforeCommitCancellationProof = cancelCommitOnce
    ? await manuscriptReimportReviewProof(renderer, `${scenario}-commit-cancel-before`)
    : null;
  const acceptsDegradation = await renderer.evaluate(`Boolean(document.querySelector('[data-accept-reimport-degradation]'))`);
  await assertRenderer(renderer, `(() => { const submit = document.querySelector('[data-commit-manuscript-reimport]:not(:disabled)'); if (!submit) return false; submit.click(); return true; })()`, `${scenario}-commit`);
  if (cancelCommitOnce) {
    await waitForTransientControl(
      renderer,
      `(() => { const cancel = document.querySelector('[data-cancel-reimport-commit]:not([hidden])'); const completed = Number(cancel?.dataset.jobProgressCompleted); const total = Number(cancel?.dataset.jobProgressTotal); return Boolean(cancel) && completed > 0 && completed < total; })()`,
      `${scenario}-commit-progress-running`,
    );
    const progress = await renderer.evaluate(`(() => { const cancel = document.querySelector('[data-cancel-reimport-commit]:not([hidden])'); return { completed: Number(cancel?.dataset.jobProgressCompleted), total: Number(cancel?.dataset.jobProgressTotal) }; })()`);
    requireJourney(progress?.completed > 0 && progress.completed < progress.total,
      `${scenario}-commit-progress-valid`);
    await assertRenderer(
      renderer,
      `(() => { const cancel = document.querySelector('[data-cancel-reimport-commit]:not(:disabled)'); if (!cancel) return false; cancel.click(); return true; })()`,
      `${scenario}-commit-cancel`,
    );
    await waitFor(
      renderer,
      `document.querySelector('#persistence-status')?.textContent.includes('提交已取消') && !document.querySelector('[data-cancel-reimport-commit]:not([hidden])') && document.querySelector('[data-import-review-kind="reimport"]')?.dataset.reimportCommitReady === 'true'`,
      `${scenario}-commit-cancelled`,
    );
    const afterCommitCancellationProof = await manuscriptReimportReviewProof(renderer, `${scenario}-commit-cancel-after`);
    requireJourney(JSON.stringify(afterCommitCancellationProof) === JSON.stringify(beforeCommitCancellationProof),
      `${scenario}-commit-cancel-preserves-review`);
    await clickExactButton(renderer, changed ? '提交稿件重新导入' : '记录未发现稿件变化', `${scenario}-commit-retry`);
  }
  if (expectInterruption) {
    await waitFor(renderer, `document.documentElement.dataset.ai7ServiceState === 'interrupted'`, `${scenario}-interrupted`);
    await assertRenderer(renderer, `!document.querySelector('[data-screen="imported"]') && !document.querySelector('section.reimport-landing')`, `${scenario}-no-optimistic-success`);
    return null;
  }
  const committed = await assertCommittedManuscriptReimport(renderer, expectation);
  return {
    ...committed,
    replayInput: {
      draftId: commitProof.draftId,
      expectedDraftVersion: Number(commitProof.draftVersion),
      reviewDigest: commitProof.reviewDigest,
      commitAttemptId: committed.commitId,
      ...(acceptsDegradation ? { acceptDegradation: true } : {}),
    },
  };
}

async function createDurableJournalEdit(renderer) {
  await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), 'reimport-dirty-open-editor');
  await waitFor(renderer, `document.querySelector('[data-screen="editor"]')`, 'reimport-dirty-editor');
  const before = await renderer.evaluate(CAPTURE_JOURNAL_EDIT);
  requireJourney(before !== null, 'reimport-dirty-scope');
  await assertRenderer(
    renderer,
    `(() => { const editor = document.querySelector('[data-testid="manuscript-editor"]'); const block = editor?.querySelector('[data-block-id]'); if (!(block instanceof HTMLElement)) return false; block.focus(); const range = document.createRange(); range.selectNodeContents(block); range.collapse(false); const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range); ${DIRECT_EDIT} && document.execCommand('insertText', false, '，重新导入前本地编辑'); return block.textContent?.endsWith('，重新导入前本地编辑'); })()`,
    'reimport-dirty-edit',
  );
  await waitFor(renderer, `document.querySelector('[data-editor-persistence]')?.dataset.editorPersistence === 'pending'`, 'reimport-dirty-save-ready');
  await clickExactButton(renderer, '保存', 'reimport-dirty-save');
  await waitFor(renderer, journalEditPersisted(before, '，重新导入前本地编辑'), 'reimport-dirty-durable');
  await assertRenderer(renderer, `${MANUSCRIPT_JOURNAL_SEQUENCE} === 1`, 'reimport-dirty-sequence');
}

async function importInitialManuscriptForReimport(renderer, sourceSha256, sourceBytes, scenario) {
  await runJourney(
    renderer,
    { sourceSha256, sourceBytes, degraded: false },
    { diagnosticScenario: scenario },
  );
  const bookId = await duringCompletionPhase(
    scenario,
    'post-completion-identities',
    async () => {
      const identity = await renderer.evaluate(`document.querySelector('[data-screen="book-overview"] .book-overview')?.dataset.bookId`);
      requireJourney(/^[0-9a-f-]{36}$/i.test(identity ?? ''), `${scenario}-initial-identities`);
      return identity;
    },
  );
  const lineageSourceVersionId = await duringCompletionPhase(
    scenario,
    'source-graph',
    async () => {
      const sourceVersionId = await renderer.evaluate(`document.querySelector('[data-screen="book-overview"] [data-record-kind="source"]')?.dataset.recordId`);
      requireJourney(
        /^[0-9a-f-]{36}$/i.test(sourceVersionId ?? ''),
        `${scenario}-initial-source-graph`,
      );
      return sourceVersionId;
    },
  );
  return { bookId, lineageSourceVersionId };
}

// Sidebar 稿件 restores the last reading position (RET-002). Whole-document identity scans explicitly go to the start
// through the manuscript's paging controls; opening a Book must not be changed back into an implicit rewind.
async function rewindEditorPages(renderer, scenario) {
  for (;;) {
    const atStart = await renderer.evaluate(`Array.from(document.querySelectorAll('button')).find((button) => button.textContent === '向前浏览')?.disabled !== false`);
    if (atStart) return;
    const firstBlockId = await renderer.evaluate(`document.querySelector('[data-testid="manuscript-editor"] [data-block-id]')?.dataset.blockId`);
    await clickExactButton(renderer, '向前浏览', `${scenario}-previous-editor-page`);
    await waitFor(renderer, `document.querySelector('[data-testid="manuscript-editor"] [data-block-id]')?.dataset.blockId !== ${JSON.stringify(firstBlockId)}`, `${scenario}-previous-editor-page-ready`);
    await renderer.evaluate(`new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
  }
}

async function prepareEditorScan(renderer, scenario, openEditor) {
  if (openEditor) {
    await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), `${scenario}-open-editor`);
    await waitFor(renderer, `document.querySelector('[data-screen="editor"] [data-testid="manuscript-editor"]')`, `${scenario}-editor`);
  } else {
    await waitFor(renderer, `document.querySelector('[data-screen="editor"] [data-testid="manuscript-editor"]')`, `${scenario}-editor-already-open`);
  }
  await rewindEditorPages(renderer, scenario);
}

async function collectEditorBlockIdentities(renderer, scenario, openEditor = true) {
  await prepareEditorScan(renderer, scenario, openEditor);
  const identities = {};
  for (;;) {
    const page = await renderer.evaluate(`Array.from(document.querySelectorAll('[data-testid="manuscript-editor"] [data-block-id]'), (block) => { const copy = block.cloneNode(true); for (const marker of copy.querySelectorAll('[data-note-reference]')) marker.remove(); return { id: block.dataset.blockId, text: copy.textContent }; })`);
    requireJourney(Array.isArray(page) && page.length > 0 && page.length <= 32, `${scenario}-bounded-editor-page`);
    for (const block of page) {
      const label = /^(?:有界内容块 \d{3}(?:（已编辑）)?|明确新增内容块|拆分后半)/.exec(block.text)?.[0] ?? block.text;
      identities[label] = block.id;
    }
    const nextDisabled = await renderer.evaluate(`Array.from(document.querySelectorAll('button')).find((button) => button.textContent === '向后浏览')?.disabled !== false`);
    if (nextDisabled) break;
    const firstBlockId = page[0].id;
    await clickExactButton(renderer, '向后浏览', `${scenario}-next-editor-page`);
    await waitFor(renderer, `document.querySelector('[data-testid="manuscript-editor"] [data-block-id]')?.dataset.blockId !== ${JSON.stringify(firstBlockId)}`, `${scenario}-next-editor-page-ready`);
    await renderer.evaluate(`new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
  }
  return identities;
}

async function collectEditorBlockIdentitySequence(renderer, scenario, openEditor = true) {
  await prepareEditorScan(renderer, scenario, openEditor);
  const identities = [];
  for (;;) {
    const page = await renderer.evaluate(`Array.from(document.querySelectorAll('[data-testid="manuscript-editor"] [data-block-id]'), (block) => { const copy = block.cloneNode(true); for (const marker of copy.querySelectorAll('[data-note-reference]')) marker.remove(); return { id: block.dataset.blockId, text: copy.textContent }; })`);
    requireJourney(Array.isArray(page) && page.length > 0 && page.length <= 32, `${scenario}-bounded-editor-page`);
    const overlapStart = identities.findIndex(block => block.id === page[0].id);
    const overlapLength = overlapStart < 0 ? 0 : identities.length - overlapStart;
    requireJourney(identities.length === 0 || overlapStart >= 0, `${scenario}-editor-window-source-continuity`);
    requireJourney(overlapLength <= page.length && page.slice(0, overlapLength).every((block, index) =>
      block.id === identities[overlapStart + index].id && block.text === identities[overlapStart + index].text),
      `${scenario}-editor-window-overlap-consistent`);
    const additions = page.slice(overlapLength);
    requireJourney(additions.length > 0 && new Set([...identities, ...additions].map(block => block.id)).size === identities.length + additions.length,
      `${scenario}-editor-window-progress`);
    identities.push(...additions);
    const nextDisabled = await renderer.evaluate(`Array.from(document.querySelectorAll('button')).find((button) => button.textContent === '向后浏览')?.disabled !== false`);
    if (nextDisabled) break;
    const firstBlockId = page[0].id;
    await clickExactButton(renderer, '向后浏览', `${scenario}-next-editor-page`);
    await waitFor(renderer, `document.querySelector('[data-testid="manuscript-editor"] [data-block-id]')?.dataset.blockId !== ${JSON.stringify(firstBlockId)}`, `${scenario}-next-editor-page-ready`);
    await renderer.evaluate(`new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
  }
  return identities;
}

async function resolveAmbiguousIdentitiesAsNoChange(renderer, currentIdentities, scenario) {
  requireJourney(
    currentIdentities.length === 2 &&
      currentIdentities.every(({ id, text }) => /^blk_[0-9a-f]{24}$/.test(id) && text === '重复结构身份内容。') &&
      currentIdentities[0].id !== currentIdentities[1].id,
    `${scenario}-initial-distinct-identities`,
  );
  // Two identical paragraphs match nothing uniquely, so they stand as one row — current 1–2 → new 1–2 — and 改写与新增
  // carries both identities in order, leaving the manuscript as it was.
  await waitFor(renderer, `document.querySelector('[data-reimport-mappings="ready"]')`, `${scenario}-row-ready`);
  await assertRenderer(
    renderer,
    `(() => { const rows = document.querySelectorAll('article.reimport-group'); const row = rows[0]; const verbs = Array.from(row?.querySelectorAll('[data-reimport-verb-choice]') ?? [], (choice) => choice.dataset.reimportVerbChoice); return rows.length === 1 && row.dataset.reimportGroupShape === '2:2' && row.dataset.reimportGroupVerb === '' && JSON.stringify(verbs) === '["rewrite","delete"]'; })()`,
    `${scenario}-one-row-two-verbs`,
  );
  const draftVersion = await renderer.evaluate(`document.querySelector('[data-import-review-kind="reimport"]')?.dataset.reimportDraftVersion`);
  await assertRenderer(
    renderer,
    `(() => { const rewrite = document.querySelector('article.reimport-group [data-reimport-verb-choice="rewrite"]:not(:disabled)'); if (!rewrite) return false; rewrite.click(); return true; })()`,
    `${scenario}-rewrite`,
  );
  await waitFor(
    renderer,
    `document.querySelector('[data-import-review-kind="reimport"]')?.dataset.reimportDraftVersion !== ${JSON.stringify(draftVersion)} || document.querySelector('#persistence-status')?.dataset.tone === 'error'`,
    `${scenario}-rewrite-persisted`,
  );
  const failure = await renderer.evaluate(`document.querySelector('#persistence-status')?.dataset.tone === 'error' ? document.querySelector('#persistence-status')?.textContent : null`);
  // The status words go only to the local debug detail; the label stays a code identifier (Issue #652).
  requireJourney(failure === null, `${scenario}-rewrite-valid`, { persistence_status: failure });
  await waitFor(renderer, `document.querySelector('[data-reimport-mappings="ready"]')`, `${scenario}-row-reloaded`);
  await assertRenderer(
    renderer,
    `(() => { const review = document.querySelector('[data-import-review-kind="reimport"]'); return review?.dataset.reimportCommitReady === 'true' && review.textContent.includes('未发现稿件变化') && review.querySelector('article.reimport-group')?.dataset.reimportGroupVerb === 'rewrite' && review.querySelector('[data-reimport-verb-choice="rewrite"][aria-pressed="true"]') && Array.from(review.querySelectorAll('button')).some((button) => button.textContent === '记录未发现稿件变化'); })()`,
    `${scenario}-resolved-final-state-no-change`,
  );
}

async function assertBoundedReimportPageReplacement(renderer, scenario) {
  const first = await renderer.evaluate(`(() => { const host = document.querySelector('[data-reimport-mappings="ready"]'); return { count: Number(host?.dataset.reimportPageItemCount), ids: Array.from(host?.querySelectorAll('article.reimport-group') ?? [], (row) => row.dataset.reimportGroupId), next: host?.querySelector('[data-reimport-next-page]')?.dataset.reimportNextPage ?? null }; })()`);
  requireJourney(first?.count === REIMPORT_GROUP_PAGE_SIZE && first.ids?.length === REIMPORT_GROUP_PAGE_SIZE && first.next !== null, `${scenario}-first-page-bounded`);
  await assertRenderer(renderer, `(() => { const next = document.querySelector('[data-reimport-next-page]:not(:disabled)'); if (!next) return false; next.click(); return true; })()`, `${scenario}-page-next`);
  await waitFor(renderer, `document.querySelector('[data-reimport-mappings="ready"]') && !${JSON.stringify(first.ids)}.includes(document.querySelector('article.reimport-group')?.dataset.reimportGroupId)`, `${scenario}-page-next-ready`);
  await assertRenderer(
    renderer,
    `(() => { const host = document.querySelector('[data-reimport-mappings="ready"]'); const rows = Array.from(host?.querySelectorAll('article.reimport-group') ?? []); return rows.length === 8 && rows.every((row) => !${JSON.stringify(first.ids)}.includes(row.dataset.reimportGroupId)) && rows[0].dataset.reimportGroupOrdinal === '11' && Boolean(host?.querySelector('[data-reimport-previous-page]')) && !host.querySelector('[data-reimport-next-page]'); })()`,
    `${scenario}-page-replaced-not-accumulated`,
  );
  await assertRenderer(renderer, `(() => { const previous = document.querySelector('[data-reimport-previous-page]:not(:disabled)'); if (!previous) return false; previous.click(); return true; })()`, `${scenario}-page-previous`);
  await waitFor(renderer, `document.querySelector('[data-reimport-mappings="ready"] article.reimport-group')?.dataset.reimportGroupId === ${JSON.stringify(first.ids[0])}`, `${scenario}-page-previous-ready`);
}

async function resolvePagedIdentityConsequences(renderer, scenario) {
  // The rows gather what the new file did between paragraphs that match exactly (Issue #412): the first stands for
  // current 1–2 → new 1, 3–4, and the moved paragraph (new 2) keeps its identity by itself, in no row.
  await assertRenderer(
    renderer,
    `(() => { const rows = Array.from(document.querySelectorAll('article.reimport-group')); const positions = (row, side) => Array.from(row?.querySelectorAll('[data-reimport-side="' + side + '"] [data-reimport-excerpt-position]') ?? [], (line) => Number(line.dataset.reimportExcerptPosition)); const verbs = (row) => Array.from(row?.querySelectorAll('[data-reimport-verb-choice]') ?? [], (choice) => choice.dataset.reimportVerbChoice); const [first, dropped] = rows; const merged = rows[${PAGED_MERGE_ROW - 1}]; return first?.dataset.reimportGroupShape === '2:3' && JSON.stringify(positions(first, '当前')) === '[1,2]' && JSON.stringify(positions(first, '新文件')) === '[1,3,4]' && JSON.stringify(verbs(first)) === '["rewrite","delete"]' && dropped?.dataset.reimportGroupShape === '1:0' && JSON.stringify(verbs(dropped)) === '["delete"]' && merged?.dataset.reimportGroupShape === '2:1' && JSON.stringify(verbs(merged)) === '["rewrite","delete","merge"]' && rows.every((row) => !positions(row, '新文件').includes(2) && row.dataset.reimportGroupVerb === ''); })()`,
    `${scenario}-rows-not-positional`,
  );
  const firstGroupId = await renderer.evaluate(`document.querySelector('article.reimport-group')?.dataset.reimportGroupId`);
  const rewriteFirst = `document.querySelector('[data-reimport-verb-choice="rewrite"][data-reimport-group-id=${JSON.stringify(firstGroupId)}]:not(:disabled)')`;
  const editedVersion = await renderer.evaluate(`document.querySelector('[data-import-review-kind="reimport"]')?.dataset.reimportDraftVersion`);
  const beforeCancellationProof = await manuscriptReimportReviewProof(renderer, `${scenario}-resolution-cancel-before`);
  await assertRenderer(renderer, `(() => { const rewrite = ${rewriteFirst}; if (!rewrite) return false; rewrite.click(); return true; })()`, `${scenario}-rewrite-first-row`);
  await waitForTransientControl(
    renderer,
    `(() => { const cancel = document.querySelector('[data-cancel-reimport-resolution]'); const completed = Number(cancel?.dataset.jobProgressCompleted); const total = Number(cancel?.dataset.jobProgressTotal); return Boolean(cancel) && completed > 0 && completed < total; })()`,
    `${scenario}-resolution-progress`,
  );
  const resolutionProgress = await renderer.evaluate(`(() => { const cancel = document.querySelector('[data-cancel-reimport-resolution]'); return { completed: Number(cancel?.dataset.jobProgressCompleted), total: Number(cancel?.dataset.jobProgressTotal) }; })()`);
  requireJourney(resolutionProgress?.completed > 0 && resolutionProgress.completed < resolutionProgress.total,
    `${scenario}-resolution-progress-running`);
  await waitForTransientControl(
    renderer,
    `(() => { const cancel = document.querySelector('[data-cancel-reimport-resolution]'); const completed = Number(cancel?.dataset.jobProgressCompleted); const total = Number(cancel?.dataset.jobProgressTotal); return completed >= ${resolutionProgress.completed} && completed < total; })()`,
    `${scenario}-resolution-progress-monotonic`,
  );
  await assertRenderer(
    renderer,
    `(() => { const cancel = document.querySelector('[data-cancel-reimport-resolution]:not(:disabled)'); if (!cancel) return false; cancel.click(); return true; })()`,
    `${scenario}-resolution-cancel`,
  );
  await waitFor(
    renderer,
    `document.querySelector('#persistence-status')?.textContent.includes('这一处的选择已取消') && !document.querySelector('[data-cancel-reimport-resolution]') && document.querySelector('[data-import-review-kind="reimport"]')?.dataset.reimportDraftVersion === ${JSON.stringify(editedVersion)}`,
    `${scenario}-resolution-cancelled`,
  );
  const afterCancellationProof = await manuscriptReimportReviewProof(renderer, `${scenario}-resolution-cancel-after`);
  requireJourney(JSON.stringify(afterCancellationProof) === JSON.stringify(beforeCancellationProof),
    `${scenario}-resolution-cancel-preserves-review`);
  await assertRenderer(renderer, `(() => { const rewrite = ${rewriteFirst}; if (!rewrite) return false; rewrite.click(); return true; })()`, `${scenario}-rewrite-first-row-retry`);
  await waitFor(renderer, `document.querySelector('[data-import-review-kind="reimport"]')?.dataset.reimportDraftVersion !== ${JSON.stringify(editedVersion)} || document.querySelector('#persistence-status')?.dataset.tone === 'error'`, `${scenario}-rewrite-first-row-persisted`);
  const rewriteFailure = await renderer.evaluate(`document.querySelector('#persistence-status')?.dataset.tone === 'error' ? document.querySelector('#persistence-status')?.textContent : null`);
  requireJourney(rewriteFailure === null, `${scenario}-rewrite-first-row-valid`, { persistence_status: rewriteFailure });
  await waitFor(renderer, `document.querySelector('[data-reimport-mappings="ready"]')`, `${scenario}-rewrite-first-row-page`);
  // I-4b keeps resolved choices editable until commit; the selected verb remains explicit on the same row.
  await assertRenderer(
    renderer,
    `(() => { const first = document.querySelector('article.reimport-group'); const choices = Array.from(first?.querySelectorAll('[data-reimport-verb-choice]') ?? [], choice => [choice.dataset.reimportVerbChoice, choice.getAttribute('aria-pressed'), choice.disabled]); return first?.dataset.reimportGroupId === ${JSON.stringify(firstGroupId)} && first.dataset.reimportGroupVerb === 'rewrite' && JSON.stringify(choices) === JSON.stringify([['rewrite', 'true', false], ['delete', 'false', false]]) && first.textContent.includes('已选择：改写与新增'); })()`,
    `${scenario}-first-row-resolved`,
  );
}

/** A closed-guest historical /3 draft fixture, after the real source-only UI has invoked the preserved old reader. */
function plantHistoricalTrackedDraft(dataRoot) {
  const db = new DatabaseSync(resolve(dataRoot, 'store', 'ai7.sqlite'));
  try {
    db.exec('PRAGMA foreign_keys = ON; BEGIN IMMEDIATE');
    const rows = db.prepare(`SELECT d.draft_id FROM import_drafts d JOIN staged_import_snapshots s ON s.draft_id = d.draft_id
      WHERE d.state = 'reviewed' AND d.reviewed_relationship = 'source-only' AND s.parser_identity = 'ai7-docx-fflate-saxes/3'`).all();
    requireJourney(rows.length === 1, 'historical-tracked-draft-exact-parent');
    const draftId = rows[0].draft_id;
    requireJourney(db.prepare('DELETE FROM staged_word_revision_intakes WHERE draft_id = ?').run(draftId).changes === 1,
      'historical-tracked-draft-successor-absent');
    db.prepare(`UPDATE import_drafts SET state = 'staged', reviewed_title = NULL, reviewed_target_choice_id = NULL,
      reviewed_target_kind = NULL, reviewed_existing_book_id = NULL, reviewed_relationship = NULL,
      reviewed_book_state_digest = NULL, reviewed_reuse_source_version_id = NULL, review_digest = NULL, reviewed_at = NULL WHERE draft_id = ?`).run(draftId);
    db.exec('COMMIT');
  } catch (error) { if (db.isTransaction) db.exec('ROLLBACK'); throw error; }
  finally { db.close(); }
}

async function runJourney(
  renderer,
  expectation,
  options = {},
) {
  const {
    sourceSha256,
    sourceBytes,
    identityClass = null,
    identityLabel = null,
    identityFindingCount = 0,
    degraded,
    exerciseEditor = false,
    fidelityRows = CLEAN_FIDELITY_ROWS,
    degradationItems = [],
    textBoxDisposition = null,
    importedMarks = 0,
    structure = null,
  } = expectation;
  const {
    start = 'landing',
    expectInterruption = false,
    editAfterCommit = exerciseEditor,
    stopAfterAcceptedReview = false,
    holdCompletionPaint = false,
    diagnosticReviewLocation = 'review',
    diagnosticScenario,
  } = options;
  const duringCompletion = (phase, operation) =>
    duringCompletionPhase(diagnosticScenario, phase, operation);
  const usePrimaryReviewDiagnostics = diagnosticReviewLocation === 'review';
  const atPrimaryReviewStage = (location) => {
    if (usePrimaryReviewDiagnostics) at(location);
  };
  const hasIdentityFinding = identityClass !== null;
  const quickImport = start !== 'accepted-review' && !hasIdentityFinding && !degraded && structure === null && textBoxDisposition === null && !expectInterruption && !stopAfterAcceptedReview && !holdCompletionPaint;
  const expectedNonEffects = degraded
    ? [
        '不创建书系或书系成员关系',
        '不创建编辑学习准入决定',
        '不授予或执行模型提供方传输',
        '不创建发稿版本',
        '不创建公开发布许可或公开发布事实',
        '不导出、不发送、不交付、不发布',
        '不修改所选原文件',
      ]
    : [
        '不创建书系或书系成员关系',
        '不创建编辑学习准入决定',
        '不授予或执行模型提供方传输',
        '不创建发稿版本',
        '不创建公开发布许可或公开发布事实',
        '不导出、不发送、不交付、不发布',
        '不修改所选原文件',
        '符合当前范围的导入不创建导入降级决定',
      ];
  const initialScreen = start === 'accepted-review' ? 'review' : start === 'target' ? 'title' : start;
  await waitFor(
    renderer,
    `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen=${JSON.stringify(initialScreen)}]')`,
    'renderer-ready',
  );
  // Synchronized delta (#842, protocol 129): the two fast-role actions and their route/request reads add exactly four keys.
  // Synchronized delta (#864, protocol 136): 后台分析登记's `暂停` / `续行` adds exactly one key, holdBackgroundAnalysisEnrollment.
  // Synchronized delta (#901, protocol 144): 事实核查's Fact-check Lens, Evidence Workspace, review decision and Correction Proposal
  // add exactly five keys: inspectFactualVerification, inspectEvidenceWorkspace, recordVerificationReviewDecision,
  // prepareCorrectionProposal and saveCorrectionProposal.
  // Synchronized delta (#922, protocol 150): 自定义分析维度 adds exactly five keys: inspectCustomAnalysisDimensions,
  // saveCustomAnalysisDimension, enableCustomAnalysisDimension, stopCustomAnalysisDimension and prepareCustomAnalysis.
  // Synchronized delta (#938, main-process owners, protocol unchanged): 诊断 adds exactly three keys: listCrashRecords,
  // exportDiagnosticsBundle and revealDiagnosticsLocation.
  // Synchronized delta (#1935): the passages settled with the author add exactly one key, listAgreedPlaces.
  // Synchronized delta (#1641, protocol unchanged): 在浏览器中打开 adds exactly one key, openSourceInBrowser.
  // Synchronized delta (#1771 W6, protocol 207 unchanged): Google's Search Suggestions add exactly one key, renderSearchSuggestions.
  await assertRenderer(
    renderer,
    // #1433 adds optional summary and aggregate usage fields to existing review replies; this method allowlist remains exact.
    `typeof globalThis.process === 'undefined' && typeof globalThis.require === 'undefined' && Object.keys(window.ai7).sort().join(',') === 'abandonImportDraft,acceptEditorialMemory,acceptReimportDegradation,acknowledgeAgreement,acknowledgeImportCompletion,addLibraryMaterial,admitReadersReportExemplar,adoptImportedSkillUpdate,adoptReviewFindingRevision,answerBaselineAnalysisClarification,appendMaintenanceCaseRevision,applyChangeSuggestion,applyChangeSuggestionBatch,approveBookDeliveryPackageArchiveExport,approveBookDeliveryPackageExport,approveDatabaseExport,approveManuscriptExport,askAboutSelection,askGlobalAgent,attachReviewLedgerRun,authorizeBackgroundLearning,authorizeBaselineAnalysis,authorizeEvaluationRewrite,authorizeInitialEvaluation,authorizeReadersReport,authorizeReviewRun,authorizeTaskAuthorization,authorizeWritingTask,batchProposalDecisionDraft,cancelBaselineAnalysisRun,cancelBookDeliveryPackageArchiveExport,cancelBookDeliveryPackageExport,cancelDatabaseExport,cancelDatabaseReplacement,cancelReviewRun,cancelServiceJob,cancelWaitingBaselineAnalysis,cancelWaitingTask,carryContinuation,changeBackgroundLearningMemory,changeBookPerson,changeDeliveryDraft,changeEditorialLearning,changeSeriesMembership,checkImportedSkillUpdate,chooseAuthorOutlineExport,chooseBookDeliveryPackageArchiveDestination,chooseBookDeliveryPackageExportFolder,chooseDatabaseExportDestination,chooseDatabaseImportFile,chooseEditorialContent,chooseManuscriptExportDestination,chooseReplyOutlineExport,chooseReturnedOutline,clearFlashModel,commitBookCreation,commitManuscriptReimport,commitNewBookImport,commitReplacement,commitReplacementRevisions,commitSourceImport,commitStandardTableImport,compareReturned,confirmLightEdit,confirmReturnedLink,confirmReturnedOutline,confirmReturnedReply,continueDialogueAnswer,continueGlobalAgentAnswer,continueImportDraft,continueReviewRun,controlAllTasks,controlTaskRun,convertDialogueToChangeSuggestion,createEditorialMark,createEditorialMemory,createImportedSkillUpdateRule,createProductionDocument,createReadersReportDraft,createSeries,createWritingDraft,deactivateDefaultExecutionRule,deactivateEditorialMemory,decideEvaluationRewrite,decideImportedExemplar,decideLearningMaterial,decideLibraryMaterial,decideProductionDocumentType,decideReviewLedger,deferRecovery,deleteProductionDocumentType,deleteReviewPreference,deleteStandardTable,designatePublicationVersion,discardAgentWorkspaceProposals,dismissImportedSkillUpdate,dismissReplacementPreview,editBaselineAnalysisPlan,editSeriesKnowledgeCandidate,editTaskPlan,enableCapturedProcedure,enableCustomAnalysisDimension,enableEditorialWorkspaceProfile,enableImportedSkill,enrollBackgroundAnalysis,exportDiagnosticsBundle,exportUsageCsv,findPendingMark,findPersonSignatures,flushJournalEdit,followUpReviewFinding,freezeReplacement,generateReviewReport,generateReviewSynthesis,getAnalysisRevisionOverview,getAnalysisRevisionUnits,getAnalysisRunReportRows,getBaselineAnalysisPage,getBaselineAnalysisRangePlan,getBookOverview,getBookWorkbenchRoute,getCoverageManifestUnits,getEditorialMarkCard,getHistoricalRevision,getImportStartup,getManuscriptApplyOutcome,getManuscriptRail,getManuscriptWindow,getManuscriptWindowAt,getModelServiceSettings,getOutline,getPreferences,getProductDataLocation,getRecoveryComparison,getReimportLineageSourceVersionPage,getReimportMappingPage,getSearchResults,getStartup,getTaskPlanPage,holdBackgroundAnalysisEnrollment,importBundledSampleBook,importEarlierExemplar,importReviewGuidelineVersion,importSkillPackage,inspectAgentWorkspace,inspectAiEditLocks,inspectAnalysisFeedback,inspectApplyReceipt,inspectBackgroundAnalysisEnrollment,inspectBackgroundLearningMemory,inspectBackgroundLearningMemoryHistory,inspectBaselineAnalysis,inspectBookBrief,inspectBookDeliveryPackage,inspectBookFindings,inspectBookPersons,inspectBookSeries,inspectBookTasks,inspectCapturedProcedure,inspectCapturedProcedureApplicability,inspectCapturedProcedureRun,inspectCapturedProcedures,inspectContinuation,inspectCustomAnalysisDimensions,inspectDataVersion,inspectDatabaseExports,inspectDatabaseReplacements,inspectDefaultExecutionRules,inspectDeliverables,inspectDelivery,inspectDeveloperProposal,inspectDialogue,inspectEditQualitySignals,inspectEditorHistory,inspectEditorialContent,inspectEditorialLearning,inspectEditorialWorkspaceProfile,inspectEvaluation,inspectEvaluationCalibration,inspectEvaluationProfiles,inspectEvidenceWorkspace,inspectExemplars,inspectFactualVerification,inspectFastInteractionRequest,inspectFastInteractionRoutes,inspectFeedbackHistory,inspectForegroundExecutionBoundary,inspectGlobalAgent,inspectGlobalAgentDialogue,inspectGlobalAttention,inspectHouseReviewPreference,inspectHouseWordList,inspectImportedSkillUpdate,inspectImportedSkills,inspectKnowledgeProcedures,inspectLearningAudit,inspectLearningLineage,inspectLearningMaterial,inspectLearningMaterials,inspectLearningQueue,inspectLibraryMaterial,inspectLibraryMaterialSegments,inspectLibraryMaterials,inspectMaintenanceCase,inspectModelComparison,inspectNativeWebSwitch,inspectParagraphAnalysis,inspectPersonProfile,inspectProcedureCapture,inspectProductionDocuments,inspectProposalConflict,inspectProposalWorkspace,inspectResearchEvidence,inspectReturnedReview,inspectReviewFindingDialogue,inspectReviewFindingOfMark,inspectReviewGuidelines,inspectReviewLedger,inspectReviewWorkspace,inspectScheduledBackups,inspectScopedAiEdit,inspectSeries,inspectSeriesCandidates,inspectSeriesExclusionHistory,inspectSeriesExclusionTargets,inspectSeriesHistory,inspectSeriesKnowledgeCandidates,inspectSeriesKnowledgeConflicts,inspectSeriesKnowledgeItems,inspectSeriesKnowledgeReview,inspectSeriesKnowledgeRevisions,inspectSeriesList,inspectSeriesMembers,inspectStandardTable,inspectStandardTables,inspectTaskAuthorization,inspectTaskIntentDrafts,inspectTaskOverview,inspectTaskPlan,inspectUsage,inspectWordTrackedEditSample,inspectWritingTask,installEditorialWorkspaceProfile,installImportedSkill,launchBaselineAnalysis,launchContinuation,launchCustomAnalysis,launchEvaluationRewrite,launchInitialEvaluation,launchReadersReport,launchReviewRun,launchWritingTask,leaveBookWorkbench,listAgreedPlaces,listBookVersions,listBooks,listCrashRecords,listLockedAgreements,listMaintenanceCases,listPriorWork,listReturnedReplies,listSentOutlines,notify,offerComprehensiveReview,onAppearanceChanged,onNotificationNavigate,openBookWorkbench,openReturnedOutline,openSourceInBrowser,pauseBaselineAnalysisRun,platform,polishSelection,pollServiceJob,prepareBaselineAnalysis,prepareBookCreation,prepareBookDeliveryPackage,prepareCorrectionProposal,prepareCustomAnalysis,prepareDatabaseMerge,prepareDatabaseReplacement,prepareEvaluationRewrite,prepareGlobalAgentTurn,prepareInitialEvaluation,prepareLightEdit,prepareManuscriptReimport,prepareNewBookReview,prepareReadersReport,prepareReplacement,prepareReverseApply,prepareReviewRun,prepareSourceImportReview,prepareTaskAuthorization,prepareWritingTask,previewAuthorOutline,previewCapturedProcedureStop,previewCapturedProcedureValidation,previewContinuation,previewImportedExemplar,previewLearningRemediation,previewLibraryMaterial,previewLightEdit,previewModelComparison,previewReplyOutline,previewReturnedLink,previewReviewGuidelineVersion,previewSeriesExclusion,previewSeriesMembershipChange,previewStandardTableImport,previewTaskLaunch,probeSearchBackend,procedureLibrary,promoteAgentWorkspaceProposals,promoteAnswerToTaskIntentDraft,promoteSeriesKnowledge,promoteTaskIntentDraft,proposeAgentWorkspaceChangeSet,proposeSeriesKnowledge,queryMaterialVectors,quickStartBaselineAnalysis,quickStartReviewRun,quickStartWritingTask,quitApplication,readAgreement,readDeliveryDraft,readLibraryDecisionReason,readManuscriptImageChunk,readReturnedPremises,rebuildHouseReviewPreference,recommendProcedures,recordAgreement,recordAnalysisFeedback,recordAuthorDelivery,recordChangeSuggestionDecision,recordLearningReasonAsk,recordLearningRemediation,recordLearningSupervision,recordMaintenanceCase,recordManuscriptEntryPosition,recordProductionDocumentDelivery,recordProposalDecision,recordProposalDecisionFeedback,recordProposalDecisionReason,recordPublicationActuals,recordReviewFindingDisposition,recordSeriesExclusion,recordVerificationReviewDecision,redoManuscript,redoTaskPlan,reenableReviewPreference,refreshModelServiceModels,regenerateDialogueAnswer,regenerateGlobalAgentAnswer,regenerateProposalConflictUnit,rememberReviewFindingFeedback,removeModelServiceCredential,removeSearchBackendCredential,renameProductionDocument,renderSearchSuggestions,reorderProductionDocumentTypes,reorderQueuedRun,requestMaterialTranslation,reselectImportDraft,resolveProposalConflict,resolveReimportMapping,resolveUnconfirmedOutcomes,restoreBookVersion,restorePreinstalledStandardTables,restoreRecovery,resumeBaselineAnalysisRun,returnImportToEditing,revealDiagnosticsLocation,revealManuscriptExport,revealProductDataLocation,reverseAppliedChangeSuggestion,reviewBookDeliveryPackageExport,reviewManuscriptExport,revokeBackgroundAnalysisEnrollment,revokeImportedSkillUpdateRule,rollBackDatabaseReplacement,rollbackImportedSkill,runEditorClipboardCommand,runReconnectPreflight,saveCapturedProcedure,saveCorrectionProposal,saveCustomAnalysisDimension,saveDeveloperProposal,saveDeveloperProposalFile,saveEvaluation,saveEvaluationProfile,saveEvidenceAsMaterial,saveHouseWordList,saveMaintenanceErrata,saveMilestone,saveModelServiceCredential,saveModelServiceProxy,savePreference,saveProductionDocumentType,saveProductionDocumentVersion,saveProposalConflictDraft,saveProposalDecisionDraft,saveSearchBackendCredential,saveStandardTable,saveTaskIntentDraft,searchReferableMaterials,selectAndStageManuscript,selectBothRoleModels,selectFastRoleModel,selectFlashModel,selectMainRoleModel,selectProModel,selectSearchBackend,selectUnderlyingModel,setAiEditLocks,setDefaultExecutionRule,setEvaluationPreferences,setScheduledBackup,setStandardTableEnabled,skillLibrary,stageDroppedManuscript,startBaselineAnalysisWhenOnline,startEvaluation,startModelComparison,startQuickTasks,startReplacementCommit,startScopedAiEdit,startSearch,startTaskWhenIdle,startTaskWhenOnline,stopCapturedProcedure,stopCustomAnalysisDimension,stopDialogueAnswer,stopGlobalAgentAnswer,stopModelComparison,switchFailedNativeWeb,syncReviewLedger,taskOverviewCall,testModelServiceConnection,transitionProductionDocumentPhase,undoManuscript,updateBookBrief,updateBookPeople,updateEditorialMark,updateProductionDocumentMeta,validateImportedSkill,viewBookVersion,viewRecoveryCandidate,withdrawReturnedLink'`,
    'renderer-isolation',
  );
  await assertRenderer(
    renderer,
    `(async () => { try { await fetch('http://127.0.0.1:9/ai7-j01-denial-probe'); return false; } catch { return true; } })()`,
    'renderer-network-denial',
  );
  if (start === 'landing') {
    at('landing-action-ready');
    // #1771 W6: no Book is open here, so neither the picture of Search Suggestions nor one of their links is answered; and
    // neither call takes markup or an address.
    const place = { bookId: randomUUID(), runRecordId: randomUUID(), reportDigest: 'ab'.repeat(32), step: 0 };
    const codes = [];
    for (const [method, input] of [['renderSearchSuggestions', { ...place, width: 600, scale: 1 }], ['renderSearchSuggestions', { ...place, width: 600, scale: 1, html: '<b>合成</b>' }],
      ['openSourceInBrowser', { ...place, link: 0 }], ['openSourceInBrowser', { ...place, link: 0, address: 'https://example.org/' }]]) {
      codes.push(await renderer.evaluate(`window.ai7.${method}(${JSON.stringify(input)}).then(() => 'answered', (error) => error?.code ?? null)`));
    }
    requireJourney(codes.join() === 'AI7_EDITOR_ROUTE_INVALID,DESKTOP_REQUEST_FAILED,AI7_EDITOR_ROUTE_INVALID,DESKTOP_REQUEST_FAILED', 'search-suggestions-no-book', { codes });
    await waitFor(
      renderer,
      `(() => { const screen = document.querySelector('[data-screen="landing"]'); const actions = Array.from(screen?.querySelectorAll('button') ?? []).filter((button) => button.textContent === '导入稿件'); return actions.length >= 1 && !actions[0].disabled; })()`,
      'landing-action-ready',
    );
    await assertRenderer(
      renderer,
      `(() => { const screen = document.querySelector('[data-screen="landing"]'); const actions = Array.from(screen?.querySelectorAll('button') ?? []).filter((button) => button.textContent === '导入稿件'); if (actions.length < 1 || actions[0].disabled) return false; actions[0].click(); return true; })()`,
      'landing-action-ready',
    );
    at('landing-target-transition');
    await waitFor(
      renderer,
      `document.querySelector('[data-import-target-choices]')`,
      'landing-target-transition',
    );
    at('review');
  }
  if (start !== 'accepted-review') await assertRenderer(renderer, `document.querySelectorAll('.import-steps [data-import-step]').length===4 && document.querySelector('.import-file-card') && !/来源字节数|本机文件选择器|工作流程实例/.test(document.querySelector('#screen').textContent)`, 'import-pills-and-file-summary');
  if (quickImport) {
    at('fidelity-one-sentence');
    await assertFidelityFold(renderer, waitFor, 'quick-import-fidelity');
    at('review');
  }
  if (quickImport) await assertRenderer(renderer, `(() => { const steps=document.querySelector('.import-steps'); const button=steps?.querySelector('[data-import-step="3"] button'); if(!button||button.disabled)return false; button.click(); return steps.querySelector('[data-import-step="3"]').getAttribute('aria-current')==='step' && document.activeElement?.matches('.fidelity-list, .import-structure'); })()`, 'import-fidelity-step-navigation');
  if (quickImport) await assertRenderer(renderer, `(() => {const steps=document.querySelector('.import-steps');steps.querySelector('[data-import-step="2"] button').click();return steps.querySelector('[data-import-step="2"]').getAttribute('aria-current')==='step' && document.activeElement?.matches('[data-import-target-choices]');})()`, 'import-return-target-step-navigation');
  if (quickImport) {
    await assertRenderer(renderer, `document.querySelector('select[name="import-target"]') && document.querySelector('input[aria-label="作为首份稿件导入"]')?.checked && document.querySelector('#book-title')?.value.length > 0 && !document.querySelector('[data-screen="review"]')`, 'quick-import-defaults-one-page');
  } else if (start !== 'accepted-review') {
    if (hasIdentityFinding) {
      await assertRenderer(
        renderer,
        `(() => { const findings = Array.from(document.querySelectorAll('[data-import-identity-class]')); const disclosure = document.querySelector('.identity-finding-disclosure'); const radio = document.querySelector('#import-book option[data-import-target-choice="new-book"]'); return findings.length === ${identityFindingCount} && findings.every((item) => item.dataset.importIdentityClass === ${JSON.stringify(identityClass)} && item.textContent.includes(${JSON.stringify(identityLabel)})) && disclosure?.textContent.includes('匹配图书') && disclosure.textContent.includes('来源材料版本') && disclosure.textContent.includes('稿件导入记录') && disclosure.textContent.includes('不会选择目标或关系') && disclosure.textContent.includes('不授予去重、覆盖或重新导入权限') && radio?.textContent === '新建图书（作为不同作品）'; })()`,
        'identity-finding-disclosed-and-distinct-work-unselected',
      );
    }
  const targetLabel = hasIdentityFinding ? '新建图书（作为不同作品）' : '新建图书';
  await assertRenderer(
    renderer,
    `document.querySelector('#import-book option[data-import-target-choice="new-book"]')?.textContent === ${JSON.stringify(targetLabel)} && Boolean(document.querySelector('select[name="import-target"]'))`,
    'no-preselection',
  );
  await chooseImportTarget(renderer, waitFor, 'new-book', 'target-select');
  await waitFor(renderer, `document.querySelector('[data-import-relationship-choices]')`, 'target-relationship');
  await assertRenderer(
    renderer,
    `(() => { const relationship = document.querySelector('input[aria-label="作为首份稿件导入"]'); const source = document.querySelector('input[aria-label="存为来源材料"]'); if (!relationship || !source) return false; relationship.click(); return true; })()`,
    'relationship-select',
  );
  await waitFor(renderer, `document.querySelector('[data-screen="title"]')`, 'target-title');
  await assertRenderer(
    renderer,
    `document.querySelector('#book-title')?.value.length > 0 && document.querySelector('[data-source-sha256]')?.textContent === ${JSON.stringify(sourceSha256)} && document.querySelector('[data-source-bytes]')?.textContent === ${JSON.stringify(String(sourceBytes))} && document.querySelectorAll('[data-fidelity-category]').length === 10`,
    'title-contract',
  );
  if (hasIdentityFinding) {
    await assertRenderer(
      renderer,
      `(() => { const title = document.querySelector('#book-title'); if (!title) return false; title.value = title.value + '（不同作品）'; title.dispatchEvent(new Event('input', { bubbles: true })); return title.value.endsWith('（不同作品）'); })()`,
      'distinct-work-title-edited',
    );
  }
  if (textBoxDisposition !== null) {
    // ADR 0086 §2: the text-box row offers 保留为文本框 preselected and 并入正文; the choice goes with the review.
    at('fidelity-one-sentence');
    await assertRenderer(renderer, `document.querySelector('[data-text-box-choice]')?.closest('details')===null`, 'text-box-outside-fold');
    await reachImportControl(renderer, waitFor, '[data-text-box-choice]', 'text-box-choice-reachable');
    await assertRenderer(renderer, `(() => { const retain=document.querySelector('#text-box-disposition-retain'); const merge=document.querySelector('#text-box-disposition-merge'); const summary=document.querySelector('.fidelity-summary')?.textContent ?? ''; return retain instanceof HTMLInputElement && merge instanceof HTMLInputElement && retain.checked && !merge.checked && !retain.disabled && !merge.disabled && summary.includes('文本框 · 1 项随文件保留'); })()`, 'text-box-choice-default-enabled');
    if (textBoxDisposition === 'merge') await pressImportControl(renderer, waitFor, '#text-box-disposition-merge', 'text-box-merge');
    await assertRenderer(renderer, `(() => { const retain=document.querySelector('#text-box-disposition-retain'); const merge=document.querySelector('#text-box-disposition-merge'); const summary=document.querySelector('.fidelity-summary')?.textContent ?? ''; return ${JSON.stringify(textBoxDisposition)} === 'merge' ? merge.checked && !retain.checked && summary.includes('文本框 · 1 项并入正文') && !summary.includes('文本框 · 1 项随文件保留') : retain.checked && !merge.checked && summary.includes('文本框 · 1 项随文件保留'); })()`, 'text-box-choice-offered');
    at('review');
  }
  if (structure !== null) {
    // Issue #1205 (ADR 0096 §2): a heading-less file lists its candidate headings unchecked and the paragraph cut at the block
    // bound waits for its one choice; 查看导入详情 refuses until it is made. The first candidate is confirmed, 按句子分段 chosen.
    await assertRenderer(
      renderer,
      `(() => { const offered = document.querySelector('[data-import-structure="offered"]'); const boxes = Array.from(offered?.querySelectorAll('[data-structure-candidate]') ?? []); const radios = Array.from(offered?.querySelectorAll('[data-long-paragraph-choice]') ?? []); return boxes.length === ${structure.candidates} && boxes.every((box) => !box.checked && !box.disabled) && radios.length === 2 && radios.filter((radio) => radio.checked).length === 1 && offered.querySelectorAll('.structure-lineage').length === 1; })()`,
      'structure-offered-unchecked',
    );
    await assertRenderer(
      renderer,
      `(() => { const offered = document.querySelector('[data-import-structure="offered"]'); offered.querySelector('[data-structure-candidate]').click(); offered.querySelector('[data-long-paragraph-choice="sentences"]').click(); return offered.querySelector('[data-structure-candidate]').checked && offered.querySelector('[data-long-paragraph-choice="sentences"]').checked; })()`,
      'structure-chosen',
    );
  }
  if (start !== 'accepted-review') {
    at('import-page-primary-visible');
    await assertImportPrimary(renderer, waitFor, 'import-primary');
    if (!quickImport) {
      at('fidelity-one-sentence');
      await assertFidelityFold(renderer, waitFor, 'import-fidelity');
    }
    at('review');
  }
  await clickExactButton(renderer, '查看导入详情', 'review-click');
  await waitFor(renderer, `document.querySelector('[data-screen="review"]')`, 'review-screen');
  at(diagnosticReviewLocation);
  atPrimaryReviewStage('review-contract');
  if (hasIdentityFinding) {
    await assertRenderer(
      renderer,
      `(() => { const findings = Array.from(document.querySelectorAll('[data-import-identity-class]')); const summary = document.querySelector('.review-identity-finding-summary'); return findings.length === ${identityFindingCount} && findings.every((item) => item.dataset.importIdentityClass === ${JSON.stringify(identityClass)} && item.textContent.includes(${JSON.stringify(identityLabel)})) && summary?.textContent.includes('本次选择：新建图书（作为不同作品）') && (document.documentElement.dataset.technicalLayerVisible === 'true') === summary.textContent.includes('身份提示不授予目标、关系、去重、覆盖或重新导入权限') && document.querySelector('[data-screen="review"] h3')?.textContent.endsWith('（不同作品）'); })()`,
      'review-binds-identity-finding-and-distinct-work',
    );
  }
  await assertRenderer(
    renderer,
    `document.querySelector('[data-screen="review"] [data-source-sha256]')?.textContent === ${JSON.stringify(sourceSha256)} && document.querySelector('[data-screen="review"] [data-source-bytes]')?.textContent === ${JSON.stringify(String(sourceBytes))} && Array.from(document.querySelectorAll('[data-screen="review"] dd')).some((item) => item.textContent === ${JSON.stringify(degraded ? '按上述降级方式新建图书并导入稿件' : '新建图书并导入稿件')})`,
    'review-source-and-action',
  );
  if (legacy081) {
    await assertRenderer(renderer, `document.querySelector('[data-screen="review"] [data-fidelity-category]') === null && document.querySelector('[data-screen="review"] [data-import-structure]') === null && !document.querySelector('#accept-import-degradation') && document.querySelector('.commit-bar button')?.disabled === false`, 'review-ready-without-repeated-tables-or-consent');
  } else {
    await assertRenderer(renderer, `document.querySelector('[data-screen="review"] [data-fidelity-category]') === null && !document.querySelector('#accept-import-degradation')`, 'review-without-repeated-tables-or-consent');
    await assertRenderer(renderer, `document.querySelector('[data-screen="review"] [data-import-structure="offered"]') === null`, 'review-no-second-offer');
    // The enhanced level picker has a hidden filter inside its closed popover, even when disabled.
    await assertRenderer(renderer, `Array.from(document.querySelectorAll('[data-screen="review"] [data-import-structure] :is(input,select,button):enabled'))
      .every(control => control.matches('.ui-select-popover[hidden] > input.ui-select-filter[type="search"][hidden]'))`, 'review-structure-locked');
    await assertRenderer(renderer, `document.querySelector('.commit-bar button')?.disabled === false`, 'review-commit-ready');
    if (structure !== null) {
      await assertRenderer(renderer, `(() => { const sections = document.querySelectorAll('[data-screen="review"] [data-import-structure="stated"]');
        const boxes = Array.from(sections[0]?.querySelectorAll('[data-structure-candidate]') ?? []);
        return sections.length === 1 && boxes.length === ${structure.candidates} && boxes.every((box, i) => box.disabled && box.checked === (i === 0)) &&
          sections[0].querySelector('[data-long-paragraph-choice="sentences"]:disabled:checked') !== null; })()`, 'review-readonly-structure-exact');
    }
  }
  await assertRenderer(
    renderer,
    `!/(?:J-01|tracer|clean|Review Before Import)/.test(document.body.textContent)`,
    'product-language',
  );
  }
  if (start === 'accepted-review') {
    at(diagnosticReviewLocation);
    await assertRenderer(
      renderer,
      `document.querySelector('[data-screen="review"] [data-source-sha256]')?.textContent === ${JSON.stringify(sourceSha256)} && document.querySelector('[data-screen="review"] [data-source-bytes]')?.textContent === ${JSON.stringify(String(sourceBytes))} && Array.from(document.querySelectorAll('button')).some((button) => button.textContent === ${JSON.stringify(degraded ? '按上述降级方式新建图书并导入稿件' : '新建图书并导入稿件')} && !button.disabled)`,
      'restored-review-source-and-action',
    );
    if (hasIdentityFinding) {
      await assertRenderer(
        renderer,
        `(() => { const findings = Array.from(document.querySelectorAll('[data-import-identity-class]')); const summary = document.querySelector('.review-identity-finding-summary'); return findings.length === ${identityFindingCount} && findings.every((item) => item.dataset.importIdentityClass === ${JSON.stringify(identityClass)} && item.textContent.includes(${JSON.stringify(identityLabel)})) && summary?.textContent.includes('本次选择：新建图书（作为不同作品）') && (document.documentElement.dataset.technicalLayerVisible === 'true') === summary.textContent.includes('身份提示不授予目标、关系、去重、覆盖或重新导入权限'); })()`,
        'restored-review-retains-identity-findings',
      );
    }
  }
  if (stopAfterAcceptedReview) return;
  if (holdCompletionPaint) {
    await assertRenderer(
      renderer,
      `(() => {
        // The editor and the receipt both request a frame. All callbacks pending at the
        // start of one paint share its timestamp. Work requested by them is for a later paint.
        let frameId = 0;
        globalThis.__ai7HeldCompletionFrames = [];
        globalThis.__ai7AdvancePaint = () => {
          const frames = globalThis.__ai7HeldCompletionFrames;
          const batch = [...frames], now = performance.now();
          for (const frame of batch) {
            const at = frames.indexOf(frame);
            if (at >= 0) frames.splice(at, 1)[0].callback(now);
          }
          return batch.length > 0;
        };
        globalThis.__ai7HeldCompletionOriginalAnimationFrame = globalThis.requestAnimationFrame.bind(globalThis);
        globalThis.__ai7HeldCompletionOriginalCancelAnimationFrame = globalThis.cancelAnimationFrame.bind(globalThis);
        globalThis.requestAnimationFrame = (callback) => {
          frameId += 1;
          globalThis.__ai7HeldCompletionFrames.push({ id: frameId, callback });
          return frameId;
        };
        globalThis.cancelAnimationFrame = (cancelledId) => {
          const frames = globalThis.__ai7HeldCompletionFrames;
          const index = frames.findIndex((frame) => frame.id === cancelledId);
          if (index >= 0) frames.splice(index, 1);
          else globalThis.__ai7HeldCompletionOriginalCancelAnimationFrame(cancelledId);
        };
        return true;
      })()`,
      'completion-paint-held',
    );
  }
  atPrimaryReviewStage('commit');
  await clickExactButton(
    renderer,
    quickImport ? '导入' : degraded ? '按上述降级方式新建图书并导入稿件' : '新建图书并导入稿件',
    'commit-click',
  );
  if (expectInterruption) {
    await waitFor(
      renderer,
      `document.documentElement.dataset.ai7ServiceState === 'interrupted'`,
      'commit-interruption-visible',
    );
    await assertRenderer(renderer, `!document.querySelector('[data-screen="editor"]')`, 'no-optimistic-import-success');
    return;
  }
  await duringCompletion(
    'imported-transition',
    () => waitFor(renderer, IMPORT_LANDING, 'imported'),
  );
  await duringCompletion(
    'content-contract',
    () => assertRenderer(
      renderer,
      `Boolean(document.querySelector('[data-screen="editor"] [data-import-commit-id]')) && ${SAME_START}`,
      'import-completion',
    ),
  );
  await assertRenderer(renderer, `${SAME_START} && !document.querySelector('.book-overview, .import-steps')`, 'editor-first-paragraph');
  if (holdCompletionPaint) {
    await duringCompletion(
      'held-before-paint',
      async () => {
        await waitFor(renderer, `globalThis.__ai7HeldCompletionFrames?.length > 0`, 'completion-awaits-first-paint');
        await assertRenderer(
          renderer,
          `document.documentElement.dataset.ai7ImportCompletionPainted === undefined && document.documentElement.dataset.ai7ImportCompletionAcknowledged === undefined && Boolean(document.querySelector('[data-screen="editor"] [data-import-commit-id]'))`,
          'completion-unacknowledged-before-paint',
        );
      },
    );
    return;
  }
  await duringCompletion(
    'durable-paint-ack',
    () => waitFor(
      renderer,
      `document.visibilityState === 'visible' && document.documentElement.dataset.ai7ProductReady === 'true' && document.documentElement.dataset.ai7ImportCompletionPainted === 'true' && document.documentElement.dataset.ai7ImportCompletionAcknowledged === 'true' && Boolean(document.querySelector('[data-screen="editor"] [data-import-commit-id]'))`,
      'completion-observed-durable',
    ),
  );
  await importHistory(renderer);
  await assertRenderer(renderer, `document.querySelector('.manuscript-anchor .primary')?.textContent==='继续编辑稿件' && !document.querySelector('.book-overview .success-note') && !document.querySelector('.import-steps')`, 'overview-anchor-first');
  if (!editAfterCommit) return;
  at('fidelity-one-sentence');
  await assertRenderer(renderer, `document.querySelector('.book-overview-history')?.open === true`, 'record-history-open');
  await pressImportControl(renderer, waitFor, '.record-navigation button[data-record-kind="import-record"]', 'record-open');
  await assertRenderer(renderer, `!document.querySelector('#screen').textContent.includes('后续提供') && document.querySelector('.record-detail').textContent.includes('导出 DOCX 时从原文件恢复')`, 'record-current-export');
  await pressImportControl(renderer, waitFor, '.record-detail details.degradation-disclosure > summary', 'record-fidelity-expand');
  await assertRenderer(renderer, `!document.querySelector('.record-detail').textContent.includes('后续提供') && document.querySelector('.record-detail details.degradation-disclosure').open`, 'record-current-export-expanded');
  await pressImportControl(renderer, waitFor, '.record-detail details.degradation-disclosure > summary', 'record-fidelity-collapse');
  at('review');
  await assertRenderer(
    renderer,
    `(() => { const record = document.querySelector('.record-detail[data-record-kind="import-record"]'); const buttons = Array.from(document.querySelectorAll('.record-navigation button'), (button) => button.textContent); const exact = ['图书','主稿件','修订版 r1','来源版本与来源记录','工作流实例与精确 Profile 绑定','稿件导入记录']; const items = Array.from(record?.querySelectorAll('[data-degradation-category]') ?? []); const values = Object.fromEntries(Array.from(record?.querySelectorAll('dt') ?? [], (label) => [label.textContent, label.nextElementSibling?.textContent])); return record?.textContent.includes('稿件导入记录 ID') && record.textContent.includes('导入保真审阅 ID') && values['导入降级决定 ID'] === '—' && values['保真结果'] === '完整保留 · 原文件随来源版本保留' && record.textContent.includes('查看导入保真审阅 · 9 类与预计往返') && record.textContent.includes('完整保留（随文件保留）') && !record.textContent.includes('查看受影响类别、示例与导出后果') && items.length === 0 && buttons.length === exact.length && buttons.every((label, index) => label === exact[index]); })()`,
    'exact-record-navigation',
  );
  await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), 'editor-open');
  await waitFor(renderer, SAME_START, 'editor-same-place');
  await waitFor(renderer, `document.querySelector('[data-screen="editor"]')`, 'editor-screen');
  // J-14 dark pass (#935): 深色 through 设置 › 外观, this screen checked, then 跟随系统 again; back through the sidebar.
  if (!j14DarkPassDone) {
    j14DarkPassDone = true;
    await runJ14DarkPass({ renderer, journey: 'J-01', at, representative: '#screen[data-screen="editor"] .editor-window', returnTo: SIDEBAR.section('manuscript') });
    await waitFor(renderer, `document.querySelector('[data-screen="editor"]')`, 'editor-screen-after-dark-pass');
  }
  at('editor');
  // The window is waited for, not read once: the editor reopened after the J-14 dark pass loads its blocks after it mounts.
  await waitFor(
    renderer,
    `(() => { const forward = Array.from(document.querySelectorAll('button')).find((button) => button.textContent === '向后浏览'); return document.querySelectorAll('[data-testid="manuscript-editor"] > [data-block-id]').length === 32 && ${MANUSCRIPT_RAIL_POSITION} === 0 && !document.querySelector('.editor-meta')?.textContent.includes('%') && forward && !forward.disabled; })()`,
    'bounded-window',
  );
  const beforeShortcutEdit = await renderer.evaluate(captureJournalEdit(3));
  requireJourney(beforeShortcutEdit !== null, 'shortcut-edit-scope');
  const editAndShortcut = await renderer.evaluate(
    `(async () => {
      const status = document.querySelector('#persistence-status');
      const editor = document.querySelector('[data-testid="manuscript-editor"]');
      const block = editor?.children[3];
      const save = document.querySelector('[data-editor-persistence]');
      if (!(status instanceof HTMLElement) || !(editor instanceof HTMLElement) || !(block instanceof HTMLElement) || !(save instanceof HTMLElement)) return false;
      const blockId = block.dataset.blockId;
      const before = block.textContent;
      if (!blockId || before === null) return false;
      // Autosave says nothing on screen (#1519), so the acknowledgement is read from the editor's own state: pending while a write
      // is owed, confirmed with a later journal sequence once it is durable.
      const startSequence = Number(save.dataset.journalSequence);
      const isBusy = () => save.dataset.editorPersistence === 'pending';
      const isDurable = () => save.dataset.editorPersistence === 'confirmed' && Number(save.dataset.journalSequence) > startSequence;
      let busy = isBusy();
      globalThis.__ai7JournalProbe = new Promise((resolve) => {
        let settled = false;
        let timeout;
        const finish = (durable) => {
          if (settled) return;
          settled = true;
          observer.disconnect();
          clearTimeout(timeout);
          resolve({ busy, durable });
        };
        const observer = new MutationObserver(() => {
          busy ||= isBusy();
          if (isDurable()) finish(true);
        });
        observer.observe(save, { attributes: true, attributeFilter: ['data-editor-persistence', 'data-journal-sequence'] });
        timeout = setTimeout(() => finish(false), 30000);
      });
      const dirtyReady = new Promise((resolve) => {
        let settled = false;
        let timeout;
        const finish = (dirty) => {
          if (settled) return;
          settled = true;
          observer.disconnect();
          clearTimeout(timeout);
          resolve(dirty);
        };
        const observer = new MutationObserver(() => {
          if (!(save.dataset.editorPersistence === 'confirmed')) finish(true);
        });
        observer.observe(save, { attributes: true, attributeFilter: ['data-editor-persistence'] });
        timeout = setTimeout(() => finish(false), 250);
        if (!(save.dataset.editorPersistence === 'confirmed')) finish(true);
      });
      const suffix = '，新增编辑';
      block.focus();
      const range = document.createRange();
      range.selectNodeContents(block);
      range.collapse(false);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      ${DIRECT_EDIT} && document.execCommand('insertText', false, suffix);
      const dirty = await dirtyReady;
      const liveBlock = Array.from(editor.children).find((item) => item.getAttribute('data-block-id') === blockId);
      if (!dirty || !(liveBlock instanceof HTMLElement) || liveBlock.textContent !== before + suffix) return false;
      const event = new KeyboardEvent('keydown', { key: 's', ctrlKey: ${process.platform === 'darwin' ? 'false' : 'true'}, metaKey: ${process.platform === 'darwin' ? 'true' : 'false'}, bubbles: true, cancelable: true });
      editor.dispatchEvent(event);
      busy ||= isBusy();
      return event.defaultPrevented && busy;
    })()`,
  );
  requireJourney(editAndShortcut === true, 'bounded-edit-and-save-shortcut');
  const persisted = await renderer.evaluate('globalThis.__ai7JournalProbe');
  requireJourney(persisted?.busy === true && persisted?.durable === true, 'durable-journal-ack');
  await waitFor(renderer, journalEditPersisted(beforeShortcutEdit, '，新增编辑'), 'shortcut-edit-durable');
  await assertRenderer(
    renderer,
    `document.querySelector('.editor-meta')?.textContent.includes('修订版 1') && ${MANUSCRIPT_JOURNAL_SEQUENCE} === 1 && !document.querySelector('.editor-meta')?.textContent.includes('稿件修订版 r1')`,
    'r1-journal-sequence',
  );
}

async function runNativeWordImport(renderer, scenario, restart, recoverCommitted) {
  const { mode, learnFromEdits, existingBook, allInserted, expectedTexts, sampleCount, notes = false } = scenario;
  await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]')`, 'word-landing');
  if (existingBook) {
    await clickExactButton(renderer, '新建图书', 'word-empty-book-open');
    await waitFor(renderer, `document.querySelector('#empty-book-title')`, 'word-empty-book-form');
    await assertRenderer(renderer, `(() => { const title = document.querySelector('#empty-book-title'); title.value = 'Word 首稿图书'; title.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`, 'word-empty-book-title');
    // Issue #1410 item 20: 新建图书 on the form prepares and commits in one click.
    await clickExactButton(renderer, '新建图书', 'word-empty-book-commit');
    await waitFor(renderer, `document.querySelector('.book-overview[data-manuscript-state="empty"]')`, 'word-empty-book-created');
    await clickExactButton(renderer, '导入首份稿件', 'word-empty-book-stage');
  } else {
    await clickExactButton(renderer, '导入稿件', 'word-new-book-stage');
    await waitFor(renderer, `document.querySelector('[data-import-target-choices]')`, 'word-new-book-target');
    await chooseImportTarget(renderer, waitFor, 'new-book', 'word-new-book-select');
  }
  await waitFor(renderer, `document.querySelector('[data-import-relationship="first-manuscript"]')`, 'word-relationship');
  await assertRenderer(renderer, `(() => { const relationship = document.querySelector('[data-import-relationship="first-manuscript"]'); if (!relationship) return false; relationship.click(); return true; })()`, 'word-first-manuscript');
  at('import-page-primary-visible');
  await assertImportPrimary(renderer, waitFor, 'word-import-primary');
  at('review');
  const prepareLabel = existingBook ? '查看导入详情' : '查看导入详情';
  await waitFor(renderer, `document.querySelector('[data-word-import-controls="ready"]')`, 'word-controls-before-prepare');
  await assertRenderer(renderer, `(() => {
    const controls = document.querySelector('[data-word-import-controls="ready"]');
    const suggestions = controls.querySelector('[data-word-import-mode="suggestions"]');
    const accepted = controls.querySelector('[data-word-import-mode="accepted-baseline"]');
    const note = controls.querySelector('[data-word-accepted-baseline-note]');
    const learning = controls.querySelector('[data-word-learn-from-edits]');
    const prepare = Array.from(document.querySelectorAll('button')).find(button => button.textContent === ${JSON.stringify(prepareLabel)});
    return suggestions.checked && !accepted.checked && !accepted.disabled && note instanceof HTMLElement && note.hidden && learning.checked &&
      prepare.disabled === ${Boolean(allInserted)} && !document.querySelector('[data-word-reviewed-mode]');
  })()`, 'word-preview-never-selects-accepted-baseline');
  // The two modes by their ADR 0094 names, the tagged preview, and why an unusable reading cannot be prepared.
  const previewLabel = `当前预览：${allInserted ? '接受修订后的阅读' : '撤销修订后的阅读'}；尚未建立稿件基线。`;
  const readingReason = allInserted ? '撤销修订后没有可编辑的非空稿件，不能按「转为 AI7 修改建议」准备；仍可明确选择并确认「直接并入正文 · 定稿基线」。'
    : '最终保真、导入方式及本机保留范围随导入记录保存，可按需查看导入详情。';
  await assertRenderer(renderer, `(() => {
    const controls = document.querySelector('[data-word-import-controls="ready"]');
    const option = (mode) => controls.querySelector('[data-word-import-mode="' + mode + '"]').closest('label').textContent;
    return option('suggestions') === '转为 AI7 修改建议 · 推荐以修改前的正文导入，可精确对应的文字修改转为待处理的修改建议，结构修改作为关联原文件的批注保留。' && option('accepted-baseline') === '直接并入正文 · 定稿基线以接受全部修订后的正文导入，原始修订留在原文件中。' &&
      controls.querySelector('legend')?.textContent.includes(${JSON.stringify(previewLabel)}) &&
      controls.querySelector('[data-word-reading-availability]').textContent === ${JSON.stringify(readingReason)};
  })()`, 'word-preview-label-and-reading-reason');
  if (mode === 'accepted-baseline') {
    // Issue #1410 item 32A: choosing 直接并入正文 · 定稿基线 is the confirmation; its note shows and prepare is available.
    await assertRenderer(renderer, `(() => { document.querySelector('[data-word-import-mode="accepted-baseline"]').click(); const note = document.querySelector('[data-word-accepted-baseline-note]'); const prepare = Array.from(document.querySelectorAll('button')).find(button => button.textContent === ${JSON.stringify(prepareLabel)}); return !document.querySelector('[data-word-accepted-baseline-confirmation]') && note instanceof HTMLElement && !note.hidden && prepare instanceof HTMLButtonElement && !prepare.disabled; })()`, 'word-accepted-baseline-chosen');
  }
  if (!learnFromEdits) await assertRenderer(renderer, `(() => { const learning = document.querySelector('[data-word-learn-from-edits]'); learning.click(); return !learning.checked; })()`, 'word-learning-opt-out');
  await clickExactButton(renderer, prepareLabel, 'word-actual-prepare');
  const reviewedChoice = `document.querySelector('[data-word-reviewed-mode="${mode}"][data-word-reviewed-learning="${learnFromEdits}"]')`;
  await waitFor(renderer, `document.querySelector('[data-screen="review"]') && ${reviewedChoice}`, 'word-review-exact-choice');
  if (notes) {
    await assertRenderer(renderer, `!document.querySelector('#accept-import-degradation') && document.querySelector('.commit-bar button')?.disabled === false`, 'word-note-import-ready');
    await waitFor(renderer, `${reviewedChoice} && document.querySelector('.commit-bar button')?.disabled === false`, 'word-note-import-retains-exact-choice');
  }
  if (restart !== undefined) {
    renderer = await restart();
    await waitFor(renderer, `document.querySelector('[data-screen="import-recovery"] [data-word-recovered-mode="${mode}"][data-word-recovered-learning="${learnFromEdits}"]')`, 'word-recovery-exact-choice');
    await clickExactButton(renderer, '继续导入', 'word-continue-reviewed');
    await waitFor(renderer, `document.querySelector('[data-screen="review"]') && ${reviewedChoice}`, 'word-continued-exact-choice');
  }
  await assertRenderer(renderer, `(() => { const commit = document.querySelector('.commit-bar button'); if (!commit || commit.disabled) return false; commit.click(); return true; })()`, 'word-actual-commit');
  if (scenario.interruptAfterCommit) {
    await waitFor(renderer, `document.documentElement.dataset.ai7ServiceState === 'interrupted' && !document.querySelector('[data-screen="editor"]')`, 'word-no-optimistic-commit-success');
    requireJourney(typeof recoverCommitted === 'function', 'word-owned-commit-recovery');
    renderer = await recoverCommitted();
  }
  await waitFor(renderer, `${IMPORT_LANDING} && document.documentElement.dataset.ai7ImportCompletionAcknowledged === 'true'`, 'word-committed');
  // IMPORT_LANDING already checked the manuscript and its first block. A
  // second open could replace the editor while its first page is advancing.
  const selectedReading = await collectEditorBlockIdentitySequence(renderer, 'word-selected-reading', false);
  requireJourney(JSON.stringify(selectedReading.map(block => block.text)) === JSON.stringify(expectedTexts),
    'word-selected-baseline-exact', { expectedTexts, selectedReading });
  if (notes) await assertRenderer(renderer, `(() => { const reference = document.querySelector('[aria-label="跳转到脚注 1"]'); const note = document.querySelector('.manuscript-note [data-block-id]'); return reference && note && reference.dataset.noteReference === note.dataset.blockId && document.querySelector('.manuscript-note-label')?.textContent.includes('脚注 1'); })()`, 'word-selected-note-source-link');
  const capture = await renderer.evaluate(`(async () => { const ids = []; let offset = 0; let pages = 0; let source = null; do { const page = await window.ai7.inspectEditorialLearning({ signalOffset: offset, itemOffset: 0 }); if (page.signals.length > 30 || page.signals.some(signal => signal.kind !== 'word-tracked-edit' || signal.currentEligibility !== 'house' || signal.memoryCandidate !== null)) return null; source ??= page.signals[0]?.source ?? null; ids.push(...page.signals.map(signal => signal.source.sampleId)); offset = page.nextSignalOffset; pages += 1; } while (offset !== null); return { count: ids.length, unique: new Set(ids).size, pages, source }; })()`);
  requireJourney(capture?.count === (learnFromEdits ? sampleCount : 0) && capture.unique === capture.count &&
    capture.pages >= (learnFromEdits && sampleCount > 30 ? 2 : 1), 'word-entire-signal-manifest');
  if (scenario.detailPages) {
    requireJourney(capture.source !== null, 'word-detail-real-source');
    await sidebarNavigate(renderer, SIDEBAR.destination('quality'), 'word-detail-quality');
    await waitFor(renderer, `document.querySelector('[data-material-key="${capture.source.materialKey}"] [data-learning-action="open"]')`, 'word-detail-material');
    await assertRenderer(renderer, `(() => { document.querySelector('[data-material-key="${capture.source.materialKey}"] [data-learning-action="open"]').click(); return true; })()`, 'word-detail-material-open');
    await assertRenderer(renderer, `(() => { document.querySelector('[data-learning-action="word-detail"]').click(); return true; })()`, 'word-detail-reader-open');
    await waitFor(renderer, `document.querySelector('[data-word-detail-page] > article') && document.querySelector('[data-learning-action="word-detail-next"]')?.disabled === false`, 'word-detail-first-bounded-page');
    const before = await renderer.evaluate(`JSON.stringify(Array.from(document.querySelector('[data-word-detail-page]').children,item=>[item.dataset.wordDetailSection,item.dataset.wordDetailOrdinal]))`);
    await assertRenderer(renderer, `(() => { document.querySelector('[data-learning-action="word-detail-next"]').click();return true;})()`, 'word-detail-continue');
    await waitFor(renderer, `JSON.stringify(Array.from(document.querySelector('[data-word-detail-page]').children,item=>[item.dataset.wordDetailSection,item.dataset.wordDetailOrdinal])) !== ${JSON.stringify(before)}`, 'word-detail-second-replaces-first');
    await assertRenderer(renderer, `document.querySelector('[data-word-detail-page]').children.length <= 40`, 'word-detail-dom-remains-bounded');
  }
  return renderer;
}

async function runEmptyBookFirstImport(renderer, expectation, restartReviewedImport) {
  const title = 'sample1 空图书首稿路径';
  const internalNumber = 'J01-EMPTY-BOOK-001';
  await waitFor(
    renderer,
    `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]')`,
    'empty-book-landing',
  );
  await requireTracedReadiness();
  // The shell (Issue #934): the library is 书库 in the sidebar, the five destinations in their order.
  await assertRenderer(renderer, SIDEBAR_LIBRARY_READY, 'empty-book-sidebar-library');
  // 收起侧栏 at the context header's left end leaves icons, each row keeping its name; 展开侧栏 brings the names back.
  await sidebarNavigate(renderer, '#sidebar-toggle', 'empty-book-sidebar-collapse');
  await waitFor(renderer, `document.documentElement.dataset.sidebar === 'icons' && document.documentElement.dataset.sidebarCollapsed === 'true' && document.querySelector('#sidebar-toggle')?.getAttribute('aria-expanded') === 'false' && document.querySelector('#sidebar-toggle')?.getAttribute('aria-label') === '展开侧栏' && document.querySelector('#app-sidebar [data-nav-destination="library"]')?.title === '书库'`, 'empty-book-sidebar-collapsed');
  await sidebarNavigate(renderer, '#sidebar-toggle', 'empty-book-sidebar-expand');
  await waitFor(renderer, `document.documentElement.dataset.sidebar === 'full' && document.documentElement.dataset.sidebarCollapsed === 'false' && document.querySelector('#sidebar-toggle')?.getAttribute('aria-expanded') === 'true'`, 'empty-book-sidebar-expanded');
  // Help is read-only navigation inside this existing launch stage; it adds no preload member or stage.
  await sidebarNavigate(renderer, SIDEBAR.settings, 'help-settings');
  await waitFor(renderer, `document.querySelector('.settings-navigation [data-settings-nav="help"]') && !document.querySelector('[data-shell-slot="help"], .sidebar-help-slot, [data-nav-help]')`, 'help-settings-entry');
  await clickExactButton(renderer, '帮助', 'help-open');
  await waitFor(renderer, `document.querySelector('[data-screen="help"] [data-help-ready="true"]') && document.activeElement?.id === 'help-tab-usage'`, 'help-usage-focus');
  await waitFor(renderer, `Boolean(document.querySelector('.help-about-line')?.textContent.match(/^软件版本 .+ · 数据版本 [0-9]+ · 服务协议 [0-9]+$/)) && document.querySelector('#context-title')?.textContent === '设置' && document.querySelector('#context-position')?.textContent === '本机 · 帮助' && document.querySelector('[data-nav-settings="hub"]')?.getAttribute('aria-current') === 'page'`, 'help-live-versions');
  await assertRenderer(renderer, `(() => {
    const tab = document.querySelector('#help-tab-usage');
    tab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    return document.activeElement?.id === 'help-tab-privacy' && document.querySelector('#help-panel-privacy')?.hidden === false;
  })()`, 'help-privacy-keyboard');
  await assertRenderer(renderer, `(() => {
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
    const filter = document.querySelector('#help-license-filter');
    if (document.activeElement?.id !== 'help-tab-licenses' || !(filter instanceof HTMLInputElement)) return false;
    filter.value = 'prosemirror-view';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    const shown = [...document.querySelectorAll('.help-license')].filter((item) => !item.hidden);
    return shown.length === 1 && shown[0].dataset.licenseName === filter.value;
  })()`, 'help-licenses-filter');
  await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'help-return-library');
  await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'help-library-return');
  await clickExactButton(renderer, '新建图书', 'empty-book-create-open');
  await waitFor(renderer, `document.querySelector('[data-screen="book-create"]')`, 'empty-book-form');
  await clickExactButton(renderer, '新建图书', 'empty-book-missing-title');
  await assertRenderer(
    renderer,
    `(() => { const title = document.querySelector('#empty-book-title'); const error = document.querySelector('#empty-book-title-error'); const number = document.querySelector('#empty-book-number'); return title?.getAttribute('aria-invalid') === 'true' && title.getAttribute('aria-describedby') === error?.id && error?.textContent.includes('请输入书名') && document.activeElement === title && title.value === '' && number?.value === ''; })()`,
    'empty-book-title-field-error',
  );
  await assertRenderer(
    renderer,
    `(() => { const title = document.querySelector('#empty-book-title'); const number = document.querySelector('#empty-book-number'); if (!title || !number) return false; title.value = ${JSON.stringify(title)}; title.dispatchEvent(new Event('input')); number.value = 'BAD' + String.fromCharCode(1); number.dispatchEvent(new Event('input')); return true; })()`,
    'empty-book-invalid-number-values',
  );
  await clickExactButton(renderer, '新建图书', 'empty-book-invalid-number');
  await assertRenderer(
    renderer,
    `(() => { const title = document.querySelector('#empty-book-title'); const number = document.querySelector('#empty-book-number'); const error = document.querySelector('#empty-book-number-error'); return number?.getAttribute('aria-invalid') === 'true' && number.getAttribute('aria-describedby') === error?.id && error?.textContent.includes('内部编号') && document.activeElement === number && title?.value === ${JSON.stringify(title)} && number.value.length === 4; })()`,
    'empty-book-number-field-error',
  );
  await assertRenderer(
    renderer,
    `(() => { const number = document.querySelector('#empty-book-number'); if (!number) return false; number.value = ${JSON.stringify(internalNumber)}; number.dispatchEvent(new Event('input')); return !number.hasAttribute('aria-invalid'); })()`,
    'empty-book-form-values',
  );
  // Issue #1410 item 20: no review page between the form and the new Book's 工作概览.
  await clickExactButton(renderer, '新建图书', 'empty-book-commit');
  await waitFor(renderer, `document.querySelector('[data-screen="book-overview"] .book-overview[data-manuscript-state="empty"]')`, 'empty-book-overview');
  await assertRenderer(
    renderer,
    `(() => { const screen = document.querySelector('[data-screen="book-overview"]'); const buttons = Array.from(screen?.querySelectorAll('.record-navigation button') ?? [], (button) => button.textContent); return screen?.textContent.includes('尚无稿件') && !screen.querySelector('.success-note') && buttons.length === 1 && buttons[0] === '图书' && Array.from(screen.querySelectorAll('button')).some((button) => button.textContent === '导入首份稿件'); })()`,
    'empty-book-only-authority',
  );
  const bookId = await renderer.evaluate(`document.querySelector('[data-screen="book-overview"] .book-overview')?.dataset.bookId`);
  requireJourney(typeof bookId === 'string' && /^[0-9a-f-]{36}$/i.test(bookId), 'empty-book-id');
  // A Book with no Manuscript is entered at 工作概览, which the sidebar marks under the Book's 资料与记录 (ADR 0076).
  await waitFor(renderer, sidebarBookCurrent(bookId, 'overview'), 'empty-book-sidebar-overview');
  await clickExactButton(renderer, '图书', 'empty-book-record-open');
  const beforeIdentity = await renderer.evaluate(`(() => {
    const values = Array.from(document.querySelectorAll('.record-detail dd'), (item) => item.textContent);
    return { stableIdentity: values[1], dimensionSetId: values[5], dimensionSetDigest: values[6] };
  })()`);
  requireJourney(
    beforeIdentity?.stableIdentity === `book:${bookId}` &&
      typeof beforeIdentity.dimensionSetId === 'string' &&
      typeof beforeIdentity.dimensionSetDigest === 'string',
    'empty-book-exact-identity',
  );

  await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'empty-book-return-library');
  await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'empty-book-library');
  // Back in 书库 the window holds no Book: its groups go, and it is 最近打开 with where it was last seen. Pinning it and
  // unpinning it again move the row and change nothing else (IA-009).
  const recentRow = `document.querySelector('#app-sidebar [data-nav-books="recent"] [data-nav-book=${JSON.stringify(bookId)}]')`;
  await waitFor(renderer, `document.querySelector('#app-sidebar .sidebar-book')?.hidden === true && ${recentRow}?.querySelector('.nav-label')?.textContent === ${JSON.stringify(title)} && !${recentRow}?.querySelector('.nav-state') && ${recentRow}?.getAttribute('aria-label')?.includes('上次在「工作概览」') && getComputedStyle(${recentRow}.querySelector('.nav-label')).whiteSpace==='nowrap'`, 'empty-book-sidebar-recent');
  await assertRenderer(renderer, `(() => { const pin=document.querySelector('#app-sidebar [data-nav-pin=${JSON.stringify(bookId)}]'); if(!(pin instanceof HTMLButtonElement))return false; pin.focus(); return document.activeElement===pin; })()`, 'empty-book-sidebar-pin-focus');
  await sidebarNavigate(renderer, `#app-sidebar [data-nav-pin=${JSON.stringify(bookId)}]`, 'empty-book-sidebar-pin');
  await waitFor(renderer, `document.querySelector('#app-sidebar [data-nav-books="pinned"] [data-nav-pin=${JSON.stringify(bookId)}]')?.getAttribute('aria-pressed') === 'true' && !${recentRow} && document.activeElement === document.querySelector('#app-sidebar [data-nav-pin=${JSON.stringify(bookId)}]')`, 'empty-book-sidebar-pinned');
  await sidebarNavigate(renderer, `#app-sidebar [data-nav-pin=${JSON.stringify(bookId)}]`, 'empty-book-sidebar-unpin');
  await waitFor(renderer, `${recentRow}?.parentElement?.querySelector('[data-nav-pin]')?.getAttribute('aria-pressed') === 'false' && !document.querySelector('#app-sidebar [data-nav-books="pinned"]') && document.activeElement === document.querySelector('#app-sidebar [data-nav-pin=${JSON.stringify(bookId)}]')`, 'empty-book-sidebar-unpinned');
  await assertRenderer(
    renderer,
    `(() => { const row = document.querySelector('[data-screen="landing"] [data-book-id=${JSON.stringify(bookId)}]')?.closest('.book-summary-item'); const technical = document.documentElement.dataset.technicalLayerVisible === 'true'; return row?.textContent.includes(${JSON.stringify(title)}) && row.textContent.includes('尚无稿件') && row.textContent.includes(${JSON.stringify(internalNumber)}) && row.textContent.includes(${JSON.stringify(bookId)}) === technical && row.textContent.includes(${JSON.stringify(`book:${bookId}`)}) === technical && Array.from(document.querySelectorAll('button')).filter(button => button.textContent === '加载更多图书').every(button => button.hidden && !button.checkVisibility() && button.getClientRects().length === 0); })()`,
    'compact-book-summary-exact-identity',
  );
  await clickExactButton(renderer, '新建图书', 'duplicate-number-create-open');
  await waitFor(renderer, `document.querySelector('[data-screen="book-create"]')`, 'duplicate-number-form');
  await assertRenderer(
    renderer,
    `(() => { const title = document.querySelector('#empty-book-title'); const number = document.querySelector('#empty-book-number'); if (!title || !number) return false; title.value = '另一本书'; title.dispatchEvent(new Event('input')); number.value = ${JSON.stringify(internalNumber)}; number.dispatchEvent(new Event('input')); return true; })()`,
    'duplicate-number-values',
  );
  await clickExactButton(renderer, '新建图书', 'duplicate-number-review');
  await waitFor(
    renderer,
    `(() => { const title = document.querySelector('#empty-book-title'); const number = document.querySelector('#empty-book-number'); const error = document.querySelector('#empty-book-number-error'); return number?.getAttribute('aria-invalid') === 'true' && number.getAttribute('aria-describedby') === error?.id && error?.textContent.includes('内部编号') && document.activeElement === number && title?.value === '另一本书' && number.value === ${JSON.stringify(internalNumber)}; })()`,
    'duplicate-number-adjacent-field-error',
  );
  await clickExactButton(renderer, '取消', 'duplicate-number-cancel');
  await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'duplicate-number-return-library');
  await assertRenderer(
    renderer,
    `(() => { const open = document.querySelector('[data-screen="landing"] [data-book-id=${JSON.stringify(bookId)}]'); if (!(open instanceof HTMLButtonElement)) return false; open.click(); return true; })()`,
    'compact-book-summary-open-exact',
  );
  await waitFor(renderer, `document.querySelector('[data-screen="book-overview"] .book-overview[data-book-id=${JSON.stringify(bookId)}]')`, 'empty-book-reopened-from-summary');
  await waitFor(renderer, sidebarBookCurrent(bookId, 'overview'), 'empty-book-reopened-sidebar-overview');
  // The Book's records are 工作概览's 导入记录 (#1521): the sidebar has no 历史与恢复 row, and the Book with no manuscript yet shows the
  // records section open under its own name (精确记录 in the developer layer); 工作概览 again through the sidebar.
  await assertRenderer(renderer, `(() => { const names = Array.from(document.querySelectorAll('#app-sidebar .sidebar-book .nav-label'), (node) => node.textContent); const records = document.querySelector('[data-screen="book-overview"] .book-overview-history'); const name = document.documentElement.dataset.technicalLayerVisible === 'true' ? '精确记录' : '导入记录'; return !document.querySelector('#app-sidebar [data-nav-book-section="history"]') && !names.includes('历史与恢复') && records instanceof HTMLDetailsElement && records.open && records.querySelector(':scope > summary')?.textContent === name && records.querySelector('.record-navigation') instanceof HTMLElement; })()`, 'empty-book-sidebar-no-history-row');
  await sidebarNavigate(renderer, SIDEBAR.section('overview'), 'empty-book-sidebar-overview-again');
  await waitFor(renderer, `${sidebarBookCurrent(bookId, 'overview')} && document.querySelector('[data-screen="book-overview"] .book-overview[data-book-id=${JSON.stringify(bookId)}]')`, 'empty-book-sidebar-overview-again-ready');

  const dropPoint = await renderer.evaluate(`(() => { const b=document.querySelector('.book-overview').getBoundingClientRect(); return {x:Math.min(innerWidth-20,b.left+b.width/2),y:Math.min(innerHeight-20,b.top+50)}; })()`);
  for (const type of ['dragEnter','dragOver','drop']) await renderer.send('Input.dispatchDragEvent', {type,...dropPoint,data:{items:[],files:[SAMPLE1_PATH],dragOperationsMask:1}});
  try {
    await waitFor(renderer, `document.querySelector('[data-import-relationship-choices]')`, 'existing-book-target-selected');
  } catch (error) {
    // Issue #1673: on this failure only, say what the import page offered. The wait itself is as it was.
    attachFailureState(error, await targetStateNow(renderer, `existing-book:${bookId}`));
    throw error;
  }
  await assertRenderer(
    renderer,
    `(() => { const target = document.querySelector('#import-book'); const label = target?.selectedOptions[0]?.textContent ?? ''; return target?.value === ${JSON.stringify(`existing-book:${bookId}`)} && label.includes(${JSON.stringify(title)}) && label.includes(${JSON.stringify(internalNumber)}) && !label.includes(${JSON.stringify(bookId)}) && document.querySelector('[data-import-relationship="first-manuscript"]')?.checked && Array.from(document.querySelectorAll('.import-page-actions button')).some(button=>button.textContent==='导入') && (()=>{const detail=document.querySelector('.import-book-choice .technical-details');return document.documentElement.dataset.technicalLayerVisible!=='true'||detail instanceof HTMLDetailsElement && (!detail.open || detail.hidden) && Array.from(detail.querySelectorAll('dt')).map(node=>node.textContent).join()==='图书 ID' && detail.querySelector('dd')?.textContent===${JSON.stringify(bookId)};})(); })()`,
    'existing-target-and-relationship-independent',
  );
  await assertRenderer(
    renderer,
    `(() => { const relationship = document.querySelector('input[aria-label="作为首份稿件导入"]'); if (!relationship) return false; relationship.click(); return true; })()`,
    'first-manuscript-relationship-select',
  );
  await waitFor(
    renderer,
    `Array.from(document.querySelectorAll('button')).some((button) => button.textContent === '查看导入详情')`,
    'existing-book-review-action',
  );
  await assertRenderer(
    renderer,
    `(() => { const review = Array.from(document.querySelectorAll('button')).find((button) => button.textContent === '查看导入详情'); const status = document.querySelector('#persistence-status')?.textContent ?? ''; return review instanceof HTMLButtonElement && status.includes(${JSON.stringify(title)}) && status.includes(${JSON.stringify(internalNumber)}) && !status.includes(${JSON.stringify(bookId)}); })()`,
    'existing-book-relationship-review-focus',
  );
  await clickExactButton(renderer, '查看导入详情', 'existing-book-review-click');
  await waitFor(renderer, `document.querySelector('[data-screen="review"]')`, 'existing-book-review');
  await assertRenderer(
    renderer,
    `(() => { const screen=document.querySelector('[data-screen="review"]'); const reviewed=screen?.querySelector('[data-reviewed-book-id]'); return screen?.textContent.includes(${JSON.stringify(title)}) && screen.textContent.includes('作为首份稿件导入') && reviewed?.textContent===${JSON.stringify(bookId)} && reviewed.dataset.reviewedBookId===${JSON.stringify(bookId)} && screen.textContent.includes(${JSON.stringify(internalNumber)}) && !screen.querySelector('.dimension-list'); })()`,
    'existing-book-review-preserves-book',
  );
  await assertRenderer(
    renderer,
    `document.querySelector('[data-screen="review"] [data-source-sha256]')?.textContent === ${JSON.stringify(expectation.sourceSha256)} && document.querySelector('[data-screen="review"] [data-source-bytes]')?.textContent === ${JSON.stringify(String(expectation.sourceBytes))}`,
    'existing-book-sample1-identity',
  );
  // ADR 0086: sample1 retains its inline styles and its section with the file, so no decision is asked for.
  await waitFor(
    renderer,
    `!document.querySelector('#accept-import-degradation') && Array.from(document.querySelectorAll('button')).some((button) => button.textContent === '导入为首份稿件' && !button.disabled)`,
    'existing-book-clean-review',
  );
  if (restartReviewedImport) renderer = await restartReviewedImport({ bookId, title });
  await clickExactButton(renderer, '导入为首份稿件', 'existing-book-commit');
  await waitFor(renderer, IMPORT_LANDING, 'existing-book-imported');
  await waitFor(
    renderer,
    `document.documentElement.dataset.ai7ImportCompletionAcknowledged === 'true'`,
    'existing-book-completion-acknowledged',
  );
  await assertRenderer(renderer, `!!document.querySelector('[data-screen="editor"] [data-import-commit-id]')`, 'existing-book-commit');
  await importHistory(renderer);
  await assertRenderer(
    renderer,
    `(() => { const screen = document.querySelector('[data-screen="book-overview"]'); const overview = screen?.querySelector('.book-overview'); const buttons = Array.from(screen?.querySelectorAll('.record-navigation [data-record-kind]') ?? [], (button) => button.textContent); const exact = ['图书','主稿件','修订版 r1','来源版本与来源记录','工作流实例与精确 Profile 绑定','稿件导入记录']; return overview?.dataset.bookId === ${JSON.stringify(bookId)} && screen.textContent.includes('已有主稿件') && buttons.length === exact.length && buttons.every((label, index) => label === exact[index]); })()`,
    'existing-book-result-overview',
  );
  const importedRoute = await renderer.evaluate(`window.ai7.getBookWorkbenchRoute()`);
  requireJourney(
    importedRoute?.kind === 'book' && importedRoute.bookId === bookId,
    'existing-book-imported-exact-route-owned',
  );
  await clickExactButton(renderer, '图书', 'existing-book-result-book-record');
  const afterIdentity = await renderer.evaluate(`(() => {
    const values = Array.from(document.querySelectorAll('.record-detail dd'), (item) => item.textContent);
    return { stableIdentity: values[1], dimensionSetId: values[5], dimensionSetDigest: values[6] };
  })()`);
  requireJourney(JSON.stringify(afterIdentity) === JSON.stringify(beforeIdentity), 'existing-book-identity-and-dimensions-preserved');
  for (const [label, kind, exactField] of [
    ['主稿件', 'manuscript', '稿件 ID'],
    ['修订版 r1', 'revision', '修订版 ID'],
    ['来源版本与来源记录', 'source', '来源记录 ID'],
    ['稿件导入记录', 'import-record', '稿件导入记录 ID'],
  ]) {
    await clickExactButton(renderer, label, `existing-book-${kind}-record`);
    await assertRenderer(
      renderer,
      `(() => { const record = document.querySelector('.record-detail[data-record-kind=${JSON.stringify(kind)}]'); return record?.textContent.includes(${JSON.stringify(exactField)}) && record.querySelectorAll('.technical-identity').length > 0; })()`,
      `existing-book-${kind}-exact-presentation`,
    );
  }
  await clickExactButton(renderer, '工作流实例与精确 Profile 绑定', 'existing-book-workflow-record');
  await assertRenderer(
    renderer,
    `(() => { const record = document.querySelector('.record-detail[data-record-kind="workflow"]'); return record?.textContent.includes('ai7.manuscript.editorial.zh-CN@2.0.0') && record.textContent.includes('d9c36f1a80f8461001e028bca9b8fc44723e44d1558dfc6f8863af4e47a5b03f') && record.textContent.includes('manuscript-editorial@1.0.0') && record.textContent.includes('fc337a46d41a88a6f4d7bad7fc7b6846fe4b973e84776722ec126906a7b1d3ff'); })()`,
    'existing-book-exact-profile-pins',
  );
  await clickExactButton(renderer, '稿件导入记录', 'existing-book-import-record-retention');
  await assertRenderer(
    renderer,
    `(() => { const record = document.querySelector('.record-detail[data-record-kind="import-record"]'); const items = Array.from(record?.querySelectorAll('[data-degradation-category]') ?? []); return record?.textContent.includes('完整保留 · 原文件随来源版本保留') && record.textContent.includes('完整保留（随文件保留）') && !record.textContent.includes('查看受影响类别、示例与导出后果') && items.length === 0; })()`,
    'existing-book-import-retention-disclosure',
  );
  return bookId;
}

async function main() {
  at('cli');
  parseJourney();
  at('controller-network-denial');
  const networkDenialEntry = resolve(ROOT, 'dist', 'shared', 'network-denial.mjs');
  requireJourney(existsSync(networkDenialEntry), 'controller-network-denial-carrier');
  const { installNodeNetworkDenial } = await import(pathToFileURL(networkDenialEntry).href);
  installNodeNetworkDenial();
  at('controller-imports');
  ({ electronExecutable } = await import('../tools/electron-runtime.mjs'));
  const dataRootEntry = resolve(ROOT, 'dist', 'shared', 'data-root.mjs');
  requireJourney(existsSync(dataRootEntry), 'controller-data-root-carrier');
  const { createCanonicalExternalDataRoot, ensureCanonicalDataDirectory } = await import(
    pathToFileURL(dataRootEntry).href
  );
  // Playwright loads once the run root exists: its `browser` log goes to a file there (Issue #518).
  let chromium;
  let PlaywrightTimeoutError;
  const isBrowserLaunchTimeout = (error) =>
    error === BROWSER_LAUNCH_TIMEOUT || (PlaywrightTimeoutError !== undefined && error instanceof PlaywrightTimeoutError);
  const tempParent = await realpath(tmpdir());
  const checkoutRoot = await realpath(ROOT);
  requireJourney(
    !pathIsInside(checkoutRoot, tempParent) && !pathIsInside(tempParent, checkoutRoot),
    'temp-parent-boundary',
  );
  let runRoot;
  let runRootAcquisition;
  let browser;
  let browserAcquisition;
  let activeBrowserClose;
  const closeBrowserBounded = async (ownedBrowser) => {
    if (activeBrowserClose !== undefined) return activeBrowserClose;
    if (ownedBrowser === undefined) return;
    if (!ownedBrowser.isConnected()) {
      browserLifecycleIncomplete = true;
      throw BROWSER_DISCONNECTED;
    }
    const closingLaunch = launchInFlight;
    if (closingLaunch !== null) {
      closingLaunch.close ??= {};
      closingLaunch.close.request ??= Date.now() - closingLaunch.startedAt;
    }
    const disconnected = () => {
      if (closingLaunch !== null) closingLaunch.close.disconnect ??= Date.now() - closingLaunch.startedAt;
    };
    ownedBrowser.once('disconnected', disconnected);
    const closePromise = ownedBrowser.close();
    closePromise.catch(() => undefined);
    let timeout;
    const boundedClose = Promise.race([
      closePromise,
      new Promise((_, reject) => {
        timeout = setTimeout(() => {
          reject(BROWSER_CLOSE_TIMEOUT);
        }, BROWSER_CLOSE_TIMEOUT_MS);
      }),
    ]);
    activeBrowserClose = boundedClose;
    try {
      await boundedClose;
    } catch (error) {
      browserLifecycleIncomplete = true;
      throw error;
    } finally {
      clearTimeout(timeout);
      ownedBrowser.off('disconnected', disconnected);
      if (activeBrowserClose === boundedClose) activeBrowserClose = undefined;
    }
  };
  const closeOwnedBrowser = async () => {
    const ownedBrowser = browser;
    const ownedAcquisition = browserAcquisition;
    browser = undefined;
    browserAcquisition = undefined;
    const acquiredBrowser =
      ownedBrowser ??
      (ownedAcquisition === undefined
        ? undefined
        : await ownedAcquisition.catch(() => undefined));
    await closeBrowserBounded(acquiredBrowser);
  };
  const cancellation = installJourneyCancellationCleanup(async () => {
    try {
      await closeOwnedBrowser();
    } finally {
      const ownedRoot =
        runRoot ??
        (runRootAcquisition === undefined
          ? undefined
          : await runRootAcquisition.catch(() => undefined));
      if (ownedRoot !== undefined) {
        requireJourney(
          dirname(ownedRoot) === tempParent &&
            basename(ownedRoot).startsWith('ai7-j01-e2e-') &&
            (await realpath(ownedRoot)) === ownedRoot,
          'cleanup-target',
        );
        await rm(ownedRoot, { recursive: true, force: true });
        runRoot = undefined;
      }
    }
  }, closeOwnedBrowser);
  try {
    cancellation.throwIfRequested();
    runRootAcquisition = mkdtemp(join(tempParent, 'ai7-j01-e2e-'));
    runRoot = await runRootAcquisition;
    cancellation.throwIfRequested();
    requireJourney(dirname(runRoot) === tempParent && basename(runRoot).startsWith('ai7-j01-e2e-'), 'temp-root');
    requireJourney((await realpath(runRoot)) === runRoot, 'temp-root');
    // Issue #518: Playwright writes a launch's lines only to its `browser` debug log, set up when it loads. Before it
    // loads, that log goes to a file in this run root, removed with it — or stays e2e:debug's own — each line with its
    // time, so a failure can say what the launch in flight reported. Only the product's fixed markers are read back.
    if (!localDebugEnabled()) {
      process.env.DEBUG = 'pw:browser';
      process.env.DEBUG_FILE = resolve(runRoot, 'playwright-browser.log');
    }
    process.env.DEBUG_COLORS = 'no';
    delete process.env.DEBUG_HIDE_DATE;
    browserLogPath = process.env.DEBUG_FILE ?? null;
    ({ chromium, errors: { TimeoutError: PlaywrightTimeoutError } } = await import('playwright-core'));
    const docx = SAMPLE1_PATH;
    const sampleInfo = await lstat(docx);
    requireJourney(
      sampleInfo.isFile() &&
        !sampleInfo.isSymbolicLink() &&
        sampleInfo.size === SAMPLE1_BYTES &&
        (await realpath(docx)) === docx &&
        (await digestFile(docx)) === SAMPLE1_SHA256,
      'sample1-identity',
    );
    const syntheticRoot = resolve(runRoot, 'synthetic-inputs');
    await mkdir(syntheticRoot);
    const syntheticAPath = resolve(syntheticRoot, 'sample1.docx');
    const syntheticBPath = resolve(syntheticRoot, 'same-content-other-container.docx');
    const syntheticCPath = resolve(syntheticRoot, 'reimport-changed.docx');
    const syntheticPagedBasePath = resolve(syntheticRoot, 'reimport-paged-base.docx');
    const syntheticPagedChangedPath = resolve(syntheticRoot, 'reimport-paged-changed.docx');
    const syntheticRepeatedBasePath = resolve(syntheticRoot, 'reimport-repeated-base.docx');
    const syntheticRepeatedChangedPath = resolve(syntheticRoot, 'reimport-repeated-changed.docx');
    const syntheticAmbiguousBasePath = resolve(syntheticRoot, 'reimport-ambiguous-base.docx');
    const syntheticAmbiguousReimportPath = resolve(syntheticRoot, 'reimport-ambiguous-same-content.docx');
    const syntheticPdfPath = resolve(syntheticRoot, 'source-only.pdf');
    await createSyntheticPdf(syntheticPdfPath);
    const syntheticPdfInfo = await lstat(syntheticPdfPath);
    const syntheticPdfSha256 = await digestFile(syntheticPdfPath);
    requireJourney(
      syntheticPdfInfo.isFile() && !syntheticPdfInfo.isSymbolicLink() &&
        (await realpath(syntheticPdfPath)) === syntheticPdfPath && syntheticPdfInfo.size > 0,
      'synthetic-pdf-identity',
    );
    // The `.txt` intake scenario reads real admitted manuscript text (ADR 0043 as narrowed by ADR
    // 0079 §5) instead of authored sentences: twelve paragraphs of the one admitted source,
    // extracted at run time and never committed. `admittedBlocks` already excludes any paragraph
    // that normalizes to nothing, so the trim-and-drop below is a defensive check over an admitted
    // source, not an expected occurrence.
    const textManuscriptParagraphs = (
      await admittedParagraphs({ source: ADMITTED_BASELINE_DOCX, startBlock: 1, blocks: 12 })
    ).map((paragraph) => paragraph.trim()).filter((paragraph) => paragraph.length > 0);
    const syntheticTxtPath = resolve(syntheticRoot, 'text-manuscript.txt');
    await writeFile(syntheticTxtPath, strToU8(`${textManuscriptParagraphs.join('\n\n')}\n`));
    const syntheticTxtInfo = await lstat(syntheticTxtPath);
    const syntheticTxtSha256 = await digestFile(syntheticTxtPath);
    requireJourney(
      syntheticTxtInfo.isFile() && !syntheticTxtInfo.isSymbolicLink() &&
        (await realpath(syntheticTxtPath)) === syntheticTxtPath && syntheticTxtInfo.size > 0,
      'synthetic-txt-identity',
    );
    // Only when the local-only material is present: identity is proven before the file is ever
    // handed to the product, exactly as it was while the file was admitted.
    if (LOCAL_DOC_AVAILABLE) {
      const localDocInfo = await lstat(LOCAL_DOC_PATH);
      requireJourney(
        localDocInfo.isFile() &&
          !localDocInfo.isSymbolicLink() &&
          localDocInfo.size === LOCAL_DOC_BYTES &&
          (await realpath(LOCAL_DOC_PATH)) === LOCAL_DOC_PATH &&
          (await digestFile(LOCAL_DOC_PATH)) === LOCAL_DOC_SHA256,
        'local-doc-identity',
      );
    }
    await createSyntheticDocx(syntheticAPath, 'a');
    await createSyntheticDocx(syntheticBPath, 'b');
    await createSyntheticDocx(syntheticCPath, 'c');
    await createSyntheticDocx(syntheticPagedBasePath, 'paged-base');
    await createSyntheticDocx(syntheticPagedChangedPath, 'paged-reimport');
    await createSyntheticDocx(syntheticRepeatedBasePath, 'repeated-base');
    await createSyntheticDocx(syntheticRepeatedChangedPath, 'repeated-reimport');
    await createSyntheticDocx(syntheticAmbiguousBasePath, 'ambiguous-base');
    await createSyntheticDocx(syntheticAmbiguousReimportPath, 'ambiguous-reimport');
    const syntheticAInfo = await lstat(syntheticAPath);
    const syntheticBInfo = await lstat(syntheticBPath);
    const syntheticCInfo = await lstat(syntheticCPath);
    const syntheticPagedBaseInfo = await lstat(syntheticPagedBasePath);
    const syntheticPagedChangedInfo = await lstat(syntheticPagedChangedPath);
    const syntheticRepeatedBaseInfo = await lstat(syntheticRepeatedBasePath);
    const syntheticRepeatedChangedInfo = await lstat(syntheticRepeatedChangedPath);
    const syntheticAmbiguousBaseInfo = await lstat(syntheticAmbiguousBasePath);
    const syntheticAmbiguousReimportInfo = await lstat(syntheticAmbiguousReimportPath);
    const syntheticASha256 = await digestFile(syntheticAPath);
    const syntheticBSha256 = await digestFile(syntheticBPath);
    const syntheticCSha256 = await digestFile(syntheticCPath);
    const syntheticPagedBaseSha256 = await digestFile(syntheticPagedBasePath);
    const syntheticPagedChangedSha256 = await digestFile(syntheticPagedChangedPath);
    const syntheticRepeatedBaseSha256 = await digestFile(syntheticRepeatedBasePath);
    const syntheticRepeatedChangedSha256 = await digestFile(syntheticRepeatedChangedPath);
    const syntheticAmbiguousBaseSha256 = await digestFile(syntheticAmbiguousBasePath);
    const syntheticAmbiguousReimportSha256 = await digestFile(syntheticAmbiguousReimportPath);
    requireJourney(
      syntheticAInfo.isFile() &&
        syntheticBInfo.isFile() &&
        !syntheticAInfo.isSymbolicLink() &&
        !syntheticBInfo.isSymbolicLink() &&
        (await realpath(syntheticAPath)) === syntheticAPath &&
        (await realpath(syntheticBPath)) === syntheticBPath &&
        syntheticCInfo.isFile() && !syntheticCInfo.isSymbolicLink() &&
        syntheticPagedBaseInfo.isFile() && syntheticPagedChangedInfo.isFile() &&
        !syntheticPagedBaseInfo.isSymbolicLink() &&
        !syntheticPagedChangedInfo.isSymbolicLink() &&
        syntheticRepeatedBaseInfo.isFile() && syntheticRepeatedChangedInfo.isFile() &&
        !syntheticRepeatedBaseInfo.isSymbolicLink() &&
        !syntheticRepeatedChangedInfo.isSymbolicLink() &&
        syntheticAmbiguousBaseInfo.isFile() && syntheticAmbiguousReimportInfo.isFile() &&
        !syntheticAmbiguousBaseInfo.isSymbolicLink() &&
        !syntheticAmbiguousReimportInfo.isSymbolicLink() &&
        (await realpath(syntheticCPath)) === syntheticCPath &&
        (await realpath(syntheticPagedBasePath)) === syntheticPagedBasePath &&
        (await realpath(syntheticPagedChangedPath)) === syntheticPagedChangedPath &&
        (await realpath(syntheticRepeatedBasePath)) === syntheticRepeatedBasePath &&
        (await realpath(syntheticRepeatedChangedPath)) === syntheticRepeatedChangedPath &&
        (await realpath(syntheticAmbiguousBasePath)) === syntheticAmbiguousBasePath &&
        (await realpath(syntheticAmbiguousReimportPath)) === syntheticAmbiguousReimportPath &&
        syntheticASha256 !== SAMPLE1_SHA256 &&
        syntheticBSha256 !== SAMPLE1_SHA256 &&
        syntheticCSha256 !== SAMPLE1_SHA256 && syntheticASha256 !== syntheticBSha256 &&
        syntheticASha256 !== syntheticCSha256 && syntheticBSha256 !== syntheticCSha256 &&
        syntheticPagedBaseSha256 !== syntheticPagedChangedSha256 &&
        syntheticRepeatedBaseSha256 !== syntheticRepeatedChangedSha256 &&
        syntheticAmbiguousBaseSha256 !== syntheticAmbiguousReimportSha256,
      'synthetic-input-identities',
    );
    // ADR 0086's classes need content sample1 does not carry: a field and a footnote for the one path
    // that still asks for the Import Degradation Decision, and a text box for 保留为文本框 and 并入正文.
    // Each is composed at run time from the one admitted source (ADR 0043 as narrowed by ADR 0079 §5),
    // every word of it sample1's own, and spoken of here by digest and count alone.
    const composedDegradedPath = resolve(syntheticRoot, 'retention-degraded.docx');
    const composedTextBoxPath = resolve(syntheticRoot, 'retention-text-box.docx');
    await composeAdmittedDocx(composedDegradedPath, {
      source: ADMITTED_BASELINE_DOCX, startBlock: 1, blocks: 8, title: '降级导入组稿',
      retention: { field: { block: 1 }, footnote: { block: 3, noteSourceBlock: 9 } },
    });
    await composeAdmittedDocx(composedTextBoxPath, {
      source: ADMITTED_BASELINE_DOCX, startBlock: 1, blocks: 6, title: '文本框组稿',
      retention: { textBox: { anchorBlock: 2, sourceStartBlock: 7, blocks: 2 } },
    });
    const composedDegradedInfo = await lstat(composedDegradedPath);
    const composedTextBoxInfo = await lstat(composedTextBoxPath);
    const composedDegradedSha256 = await digestFile(composedDegradedPath);
    const composedTextBoxSha256 = await digestFile(composedTextBoxPath);
    requireJourney(
      composedDegradedInfo.isFile() && composedTextBoxInfo.isFile() &&
        !composedDegradedInfo.isSymbolicLink() && !composedTextBoxInfo.isSymbolicLink() &&
        composedDegradedSha256 !== SAMPLE1_SHA256 && composedTextBoxSha256 !== SAMPLE1_SHA256 &&
        composedDegradedSha256 !== composedTextBoxSha256,
      'composed-retention-identities',
    );
    // Issue #411 (D8): comments, a reply, a done comment, a deletion, an insertion, a replacement, a whole
    // paragraph inserted, a move and a formatting change, every word sample1's own and every author neutral.
    // What the manuscript must read — the source's blocks, and one of them once the insertion is applied — is
    // derived here from the same source and compared in the renderer, never printed.
    const composedRevisedPath = resolve(syntheticRoot, 'imported-marks.docx');
    await composeRevisedAdmittedDocx(composedRevisedPath, { source: ADMITTED_BASELINE_DOCX, title: '批注与修订组稿', ...IMPORTED_MARKS_RECIPE });
    const composedRevisedInfo = await lstat(composedRevisedPath);
    const composedRevisedSha256 = await digestFile(composedRevisedPath);
    requireJourney(
      composedRevisedInfo.isFile() && !composedRevisedInfo.isSymbolicLink() && composedRevisedSha256 !== SAMPLE1_SHA256 &&
        composedRevisedSha256 !== composedDegradedSha256 && composedRevisedSha256 !== composedTextBoxSha256,
      'composed-imported-marks-identity',
    );
    const importedMarksRejected = await Promise.all(IMPORTED_MARKS_REJECTED_BLOCKS.map((block) => admittedSpanText(ADMITTED_BASELINE_DOCX, { block })));
    // The recipe's second paragraph inserts its second run's words at grapheme 20 of the source's block.
    const insertionRun = IMPORTED_MARKS_RECIPE.paragraphs[1].runs[1];
    requireJourney(insertionRun.revision?.kind === 'ins' && IMPORTED_MARKS_RECIPE.paragraphs[1].runs[0].text.to === 20, 'composed-imported-marks-recipe');
    const insertedWords = await admittedSpanText(ADMITTED_BASELINE_DOCX, insertionRun.text);
    const insertionHost = Array.from(new Intl.Segmenter('zh-CN', { granularity: 'grapheme' }).segment(importedMarksRejected[1]), ({ segment }) => segment);
    const importedMarksAfterInsertion = importedMarksRejected.map((text, index) => index === 1
      ? [...insertionHost.slice(0, 20), insertedWords, ...insertionHost.slice(20)].join('')
      : text);
    const executable = electronExecutable();
    const entry = resolve(ROOT, 'dist', 'main', 'index.cjs');
    const launchProduct = async ({ dataRoot, pickerPath, importControl, launchScenario }) => {
      requireJourney(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(launchScenario), 'launch-scenario');
      const shellRoot = await ensureCanonicalDataDirectory(dataRoot, 'shell');
      const productArgs = [
        '--disable-background-networking',
        '--disable-component-update',
        '--disable-default-apps',
        '--disable-domain-reliability',
        '--disable-sync',
        '--metrics-recording-only',
        '--no-first-run',
        '--remote-debugging-pipe',
        `--user-data-dir=${shellRoot}`,
        entry,
        '--data-root',
        dataRoot,
        '--launcher-pid',
        String(process.pid),
      ];
      if (pickerPath) productArgs.push('--j01-picker-path', pickerPath);
      if (importControl) productArgs.push('--j01-import-control', importControl);
      requireJourney(
        isAbsolute(dataRoot) &&
          (!pickerPath ||
            (isAbsolute(pickerPath) &&
              (pickerPath === docx ||
                (LOCAL_DOC_AVAILABLE && pickerPath === LOCAL_DOC_PATH) ||
                pathIsInside(runRoot, pickerPath)))) &&
          !productArgs.some((argument) => /--inspect|--remote-debugging-port|^https?:|^wss?:/i.test(argument)),
        'pipe-only-product-transport',
      );
      cancellation.throwIfRequested();
      at(`launch-${launchScenario}-browser-acquisition`);
      // What the launch begins from (Issue #675): whether its user-data-dir still holds an earlier instance's lock and, on
      // macOS, how many of the same Electron's processes are still running. Only a failure's readiness line carries it.
      const start = await observeLaunchStart(shellRoot, executable).catch(() => null);
      cancellation.throwIfRequested();
      const inFlight = { scenario: launchScenario, startedAt: Date.now(), target: false, start, stall: null };
      launchInFlight = inFlight;
      const launchPromise = chromium.launch({
        executablePath: executable,
        headless: false,
        ignoreDefaultArgs: true,
        args: productArgs,
        env: productEnvironment(executable),
        timeout: PRODUCT_READY_TIMEOUT_MS,
      });
      launchPromise.catch(() => undefined);
      let launchTimeout;
      const acquisition = Promise.race([
        launchPromise,
        new Promise((_, reject) => {
          launchTimeout = setTimeout(() => {
            reject(BROWSER_LAUNCH_TIMEOUT);
          }, BROWSER_LAUNCH_TIMEOUT_MS);
        }),
      ]);
      browserAcquisition = acquisition;
      // A launch not acquired just before its own timeout has its processes sampled while they are still there (Issue
      // #675): a miss then says whether main ever ran its script, how far it came, and what its processes were doing. On
      // macOS its main process is probed beside the sample — threads, state, memory, startup files open, its last word in
      // the unified log — and the readiness line carries what the probe found.
      let launchSample;
      let launchProbe;
      const sampleTimer = setTimeout(() => {
        const pid = Number(launchTraceNow()?.pid ?? Number.NaN);
        launchSample = Number.isSafeInteger(pid) ? sampleProductProcesses(pid, executable).catch(() => null) : Promise.resolve(null);
        const lookbackSeconds = (Date.now() - inFlight.startedAt) / 1_000 + 5;
        launchProbe = Number.isSafeInteger(pid) ? probeStalledProduct(pid, executable, shellRoot, lookbackSeconds).catch(() => null) : Promise.resolve(null);
      }, PRODUCT_READY_TIMEOUT_MS - LAUNCH_SAMPLE_LEAD_MS);
      try {
        browser = await acquisition;
        attachProductOutput('J-01', browser, launchScenario);
      } catch (error) {
        if (isBrowserLaunchTimeout(error)) browserLifecycleIncomplete = true;
        const sample = launchSample === undefined ? null : await launchSample;
        inFlight.stall = launchProbe === undefined ? null : await launchProbe;
        throw journeyCheckFailure('J-01', browserLaunchMissLabel(classifyBrowserLaunchMiss(launchTraceNow(), sample)), { cause: error });
      } finally {
        clearTimeout(sampleTimer);
        clearTimeout(launchTimeout);
        if (browserAcquisition === acquisition) browserAcquisition = undefined;
      }
      cancellation.throwIfRequested();
      at(`launch-${launchScenario}-renderer-target`);
      // The trace says the target existed as soon as it is attached, before the renderer is ready (Issue #518).
      try {
        return await attachRendererTarget(browser, () => {
          inFlight.target = true;
        });
      } catch (error) {
        // A launch whose product gave up on its startup and exited while J-01 watched it (Issue #675) leaves nothing to
        // close, and the cleanup's refusal of a closed browser must not replace the check that named why. Only a product
        // the trace saw exit is dropped: a broken pipe with the product still there keeps the cleanup's own refusal.
        if (error !== BROWSER_DISCONNECTED && browser?.isConnected() === false && (launchTraceNow()?.exited ?? null) !== null) {
          browser = undefined;
        }
        throw error;
      }
    };
    const closeProduct = async () => {
      at('window-close');
      const ownedBrowser = browser;
      browser = undefined;
      browserAcquisition = undefined;
      if (ownedBrowser?.isConnected() !== true) browserLifecycleIncomplete = true;
      requireJourney(ownedBrowser?.isConnected() === true, 'browser-close-connection');
      try {
        await closeBrowserBounded(ownedBrowser);
      } catch (error) {
        if (ownedBrowser.isConnected() && browser === undefined) browser = ownedBrowser;
        throw error;
      }
    };
    // ADR 0086: sample1's 266 inline styles and its one section are retained with the file and nothing
    // else is found, so its import asks for no Import Degradation Decision.
    const sample1Expectation = {
      sourceSha256: SAMPLE1_SHA256,
      sourceBytes: SAMPLE1_BYTES,
      degraded: false,
      fidelityRows: CLEAN_FIDELITY_ROWS.map(([key]) =>
        key === 'inline-styles' ? [key, 266, 'status-retained'] : key === 'sections' ? [key, 1, 'status-retained'] : [key, 0, 'status-preserved']),
    };
    // A field cannot be retained: 降级导入, decided explicitly. The footnote becomes a note block (Issue #1204) and stays
    // with the file as 完整保留（随文件保留）.
    const composedDegradedExpectation = {
      sourceSha256: composedDegradedSha256,
      sourceBytes: composedDegradedInfo.size,
      degraded: true,
      fidelityRows: CLEAN_FIDELITY_ROWS.map(([key]) =>
        key === 'fields' ? [key, 1, 'status-degraded'] : key === 'notes' ? [key, 1, 'status-retained'] : [key, 0, 'status-preserved']),
      degradationItems: [['fields', '1']],
    };
    const composedTextBoxExpectation = {
      sourceSha256: composedTextBoxSha256,
      sourceBytes: composedTextBoxInfo.size,
      degraded: false,
      fidelityRows: CLEAN_FIDELITY_ROWS.map(([key]) => key === 'text-boxes' ? [key, 1, 'status-retained'] : [key, 0, 'status-preserved']),
    };
    // Issue #411 (D4): 批注与修订 is 完整保留, counted as the marks it becomes, and asks for no decision; the
    // formatting change's bold run is the one inline style kept with the file.
    const importedMarksExpectation = {
      sourceSha256: composedRevisedSha256,
      sourceBytes: composedRevisedInfo.size,
      degraded: false,
      fidelityRows: CLEAN_FIDELITY_ROWS.map(([key]) => key === 'inline-styles'
        ? [key, 1, 'status-retained']
        : key === 'comments-revisions' ? [key, IMPORTED_MARKS_COUNT, 'status-preserved'] : [key, 0, 'status-preserved']),
      importedMarks: IMPORTED_MARKS_COUNT,
    };
    const exactSample1Expectation = {
      ...sample1Expectation,
      identityClass: 'immutable-original',
      identityLabel: '精确原始文件身份',
      identityFindingCount: 1,
    };
    const syntheticAExpectation = {
      sourceSha256: syntheticASha256,
      sourceBytes: syntheticAInfo.size,
      identityClass: 'filename-collision',
      identityLabel: '名称相同，内容不同',
      identityFindingCount: 2,
      degraded: false,
    };
    const syntheticBExpectation = {
      sourceSha256: syntheticBSha256,
      sourceBytes: syntheticBInfo.size,
      identityClass: 'parsed-content-structure',
      identityLabel: '发现相同内容',
      identityFindingCount: 1,
      degraded: false,
    };
    const syntheticCExpectation = {
      sourceSha256: syntheticCSha256,
      sourceBytes: syntheticCInfo.size,
      degraded: false,
    };

    let renderer;
    const runIssue178WindowCloseRegression = async () => {
      // Issue #178 / nearest supported Journey J-01: closing one Book workspace must leave another
      // workspace usable and let the closed Book reopen with unique routing, without a JavaScript Error.
      at('window-close');
      const windowCloseRoot = await createCanonicalExternalDataRoot(resolve(runRoot, 'window-close-data'), checkoutRoot);
      renderer = await launchProduct({ dataRoot: windowCloseRoot, launchScenario: 'window-close' });
      at('window-close');
      await waitFor(
        renderer,
        `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]')`,
        'issue-178-product-ready',
      );
      const windowCloseBooks = await renderer.evaluate(`(async()=>{
        const createBook = async (title, internalNumber) => {
          const review = await window.ai7.prepareBookCreation({title, internalNumber});
          const committed = await window.ai7.commitBookCreation({...review.proposed, reviewDigest:review.reviewDigest});
          await window.ai7.leaveBookWorkbench();
          return committed.overview.book.bookId;
        };
        return {
          survivingBookId: await createBook('窗口关闭存活图书', 'WINDOW-CLOSE-SURVIVOR'),
          closedBookId: await createBook('窗口关闭目标图书', 'WINDOW-CLOSE-TARGET'),
        };
      })()`);
      requireJourney(
        /^[0-9a-f-]{36}$/i.test(windowCloseBooks?.survivingBookId ?? '') &&
          /^[0-9a-f-]{36}$/i.test(windowCloseBooks?.closedBookId ?? '') &&
          windowCloseBooks.survivingBookId !== windowCloseBooks.closedBookId,
        'issue-178-two-book-identities',
      );
      const openedSurvivingBook = await renderer.evaluate(
        `window.ai7.openBookWorkbench({kind:'book',bookId:${JSON.stringify(windowCloseBooks.survivingBookId)}})`,
      );
      requireJourney(
        openedSurvivingBook?.target === 'requesting-window' &&
          openedSurvivingBook.route?.kind === 'book' &&
          openedSurvivingBook.route.bookId === windowCloseBooks.survivingBookId,
        'issue-178-open-surviving-book-workspace',
      );
      const openedSecondBook = await renderer.evaluate(
        `window.ai7.openBookWorkbench({kind:'book',bookId:${JSON.stringify(windowCloseBooks.closedBookId)}})`,
      );
      requireJourney(
        openedSecondBook?.target === 'new-window' &&
          openedSecondBook.route?.kind === 'book' &&
          openedSecondBook.route.bookId === windowCloseBooks.closedBookId,
        'issue-178-open-secondary-book-workspace',
      );
      const windowManager = await createRendererManager(browser);
      const twoBookWindows = await waitForRendererCount(windowManager, 2, 'issue-178-two-book-windows');
      const initialRoutes = await Promise.all(
        twoBookWindows.map((item) => item.evaluate(`window.ai7.getBookWorkbenchRoute()`)),
      );
      requireJourney(
        initialRoutes.filter((route) => route?.kind === 'book' && route.bookId === windowCloseBooks.survivingBookId).length === 1 &&
          initialRoutes.filter((route) => route?.kind === 'book' && route.bookId === windowCloseBooks.closedBookId).length === 1,
        'issue-178-initial-unique-routes',
      );
      const initialSurvivingRenderer = twoBookWindows[
        initialRoutes.findIndex((route) => route?.kind === 'book' && route.bookId === windowCloseBooks.survivingBookId)
      ];
      const secondaryRenderer = twoBookWindows[
        initialRoutes.findIndex((route) => route?.kind === 'book' && route.bookId === windowCloseBooks.closedBookId)
      ];
      requireJourney(
        initialSurvivingRenderer !== undefined &&
          secondaryRenderer !== undefined &&
          initialSurvivingRenderer.targetId !== secondaryRenderer.targetId,
        'issue-178-initial-unique-targets',
      );
      requireJourney((await windowManager.close(secondaryRenderer.targetId)).success === true, 'issue-178-close-secondary-target');
      const [survivingRenderer] = await waitForRendererCount(windowManager, 1, 'issue-178-one-book-window');
      requireJourney(
        survivingRenderer.targetId === initialSurvivingRenderer.targetId,
        'issue-178-surviving-target',
      );
      const survivingRoundTrip = await survivingRenderer.evaluate(
        `(async()=>({books:await window.ai7.listBooks({after:null}),route:await window.ai7.getBookWorkbenchRoute()}))()`,
      );
      requireJourney(
        Array.isArray(survivingRoundTrip?.books?.items) &&
          survivingRoundTrip.books.items.some((book) => book.bookId === windowCloseBooks.survivingBookId) &&
          survivingRoundTrip.books.items.some((book) => book.bookId === windowCloseBooks.closedBookId) &&
          survivingRoundTrip.route?.kind === 'book' &&
          survivingRoundTrip.route.bookId === windowCloseBooks.survivingBookId,
        'issue-178-surviving-workspace-ipc',
      );
      const reopenedSecondBook = await survivingRenderer.evaluate(
        `window.ai7.openBookWorkbench({kind:'book',bookId:${JSON.stringify(windowCloseBooks.closedBookId)}})`,
      );
      requireJourney(
        reopenedSecondBook?.target === 'new-window' &&
          reopenedSecondBook.route?.kind === 'book' &&
          reopenedSecondBook.route.bookId === windowCloseBooks.closedBookId,
        'issue-178-reopen-closed-book',
      );
      const reopenedBookWindows = await waitForRendererCount(windowManager, 2, 'issue-178-reopened-two-book-windows');
      const reopenedRoutes = await Promise.all(
        reopenedBookWindows.map((item) => item.evaluate(`window.ai7.getBookWorkbenchRoute()`)),
      );
      const retainedSurvivingRenderer = reopenedBookWindows[
        reopenedRoutes.findIndex((route) => route?.kind === 'book' && route.bookId === windowCloseBooks.survivingBookId)
      ];
      const reopenedRenderer = reopenedBookWindows[
        reopenedRoutes.findIndex((route) => route?.kind === 'book' && route.bookId === windowCloseBooks.closedBookId)
      ];
      requireJourney(
        retainedSurvivingRenderer !== undefined &&
          reopenedRenderer !== undefined &&
          retainedSurvivingRenderer.targetId !== reopenedRenderer.targetId,
        'issue-178-unique-reopened-targets',
      );
      const [retainedSurvivingRoute, reopenedRoute] = await Promise.all([
        retainedSurvivingRenderer.evaluate(`window.ai7.getBookWorkbenchRoute()`),
        reopenedRenderer.evaluate(`window.ai7.getBookWorkbenchRoute()`),
      ]);
      requireJourney(
        retainedSurvivingRoute?.kind === 'book' &&
          retainedSurvivingRoute.bookId === windowCloseBooks.survivingBookId &&
          reopenedRoute?.kind === 'book' &&
          reopenedRoute.bookId === windowCloseBooks.closedBookId,
        'issue-178-unique-reopened-route',
      );
      requireJourney(
        (await windowManager.close(reopenedRenderer.targetId)).success === true,
        'issue-178-close-reopened-secondary-target',
      );
      const [finalSurvivingRenderer] = await waitForRendererCount(
        windowManager,
        1,
        'issue-178-final-one-book-window',
      );
      requireJourney(
        finalSurvivingRenderer.targetId === retainedSurvivingRenderer.targetId,
        'issue-178-final-surviving-target',
      );
      const finalSurvivingRoute = await finalSurvivingRenderer.evaluate(`window.ai7.getBookWorkbenchRoute()`);
      requireJourney(
        finalSurvivingRoute?.kind === 'book' &&
          finalSurvivingRoute.bookId === windowCloseBooks.survivingBookId,
        'issue-178-final-surviving-route',
      );
      await closeProduct();
    };

    for (const wordCase of [
      { name: 'suggestions-new', mode: 'suggestions', learnFromEdits: true, existingBook: false, allInserted: false, count: 45 },
      { name: 'accepted-empty-book', mode: 'accepted-baseline', learnFromEdits: false, existingBook: true, allInserted: false, count: 1 },
      { name: 'all-inserted-accepted', mode: 'accepted-baseline', learnFromEdits: true, existingBook: false, allInserted: true, count: 1, interruptAfterCommit: true },
      { name: 'detail-beyond-first-page', mode: 'suggestions', learnFromEdits: true, existingBook: false, allInserted: false, count: 1, insertRuns: 45, detailPages: true },
      { name: 'suggestions-notes', mode: 'suggestions', learnFromEdits: true, existingBook: false, allInserted: false, count: 1, notes: true },
      { name: 'accepted-notes', mode: 'accepted-baseline', learnFromEdits: true, existingBook: false, allInserted: false, count: 1, notes: true },
    ]) {
      at(`word-${wordCase.name}`);
      const wordLaunchScenario = wordCase.name === 'suggestions-new' ? 'word-suggestions-new'
        : wordCase.name === 'accepted-empty-book' ? 'word-accepted-empty-book'
          : wordCase.name === 'all-inserted-accepted' ? 'word-all-inserted-accepted'
            : wordCase.name === 'detail-beyond-first-page' ? 'word-detail-beyond-first-page' : wordCase.name === 'suggestions-notes' ? 'word-suggestions-notes' : 'word-accepted-notes';
      const inputPath = resolve(syntheticRoot, `word-${wordCase.name}.docx`);
      const baseSpan = wordCase.notes ? { block: 8 } : { block: 8, from: 0, to: 10 }; const insertionSpan = { block: 9, from: 0, to: 5 };
      if (!wordCase.notes) await composeRevisedAdmittedDocx(inputPath, { source: ADMITTED_BASELINE_DOCX, title: 'Word 双阅读导入',
        paragraphs: Array.from({ length: wordCase.count }, (_, index) => ({ runs: [
          ...(wordCase.allInserted ? [] : [{ text: baseSpan }]),
          ...Array.from({ length: wordCase.insertRuns ?? 1 }, (_, runIndex) => ({ text: insertionSpan, revision: { kind: 'ins', author: `作者${index}-${runIndex}`, date: '2026-10-25T00:00:00Z' } })),
        ] })) });
      const baseline = wordCase.allInserted ? '' : await admittedSpanText(ADMITTED_BASELINE_DOCX, baseSpan);
      const insertion = await admittedSpanText(ADMITTED_BASELINE_DOCX, insertionSpan);
      if (wordCase.notes) {
        await composeAdmittedDocx(inputPath, { source: ADMITTED_BASELINE_DOCX, startBlock: 8, blocks: 1, title: 'Word 双阅读导入',
          retention: { footnote: { block: 1, noteSourceBlock: 10 } } });
        const archive = unzipSync(readFileSync(inputPath));
        const escaped = insertion.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;');
        archive['word/document.xml'] = strToU8(strFromU8(archive['word/document.xml']).replace('</w:p>',
          `<w:ins w:id="1000" w:author="作者" w:date="2026-10-25T00:00:00Z"><w:r><w:t>${escaped}</w:t></w:r></w:ins></w:p>`));
        await writeFile(inputPath, zipSync(archive, { mtime: fixedArchiveTime() }));
      }
      const expectedTexts = Array(wordCase.count).fill(baseline + (wordCase.mode === 'accepted-baseline' ? insertion.repeat(wordCase.insertRuns ?? 1) : ''));
      if (wordCase.notes) expectedTexts.push(await admittedSpanText(ADMITTED_BASELINE_DOCX, { block: 10 }));
      const wordRoot = await createCanonicalExternalDataRoot(resolve(runRoot, `word-${wordCase.name}-data`), checkoutRoot);
      renderer = await launchProduct({ dataRoot: wordRoot, pickerPath: inputPath, launchScenario: wordLaunchScenario,
        ...(wordCase.interruptAfterCommit ? { importControl: 'after-commit-before-response' } : {}) });
      renderer = await runNativeWordImport(renderer, { ...wordCase, expectedTexts, sampleCount: wordCase.count }, wordCase.existingBook ? async () => {
        await closeProduct(); return launchProduct({ dataRoot: wordRoot, launchScenario: 'word-exact-review-recovery' });
      } : undefined, wordCase.interruptAfterCommit ? async () => {
        await closeProduct(); return launchProduct({ dataRoot: wordRoot, launchScenario: 'word-committed-recovery' });
      } : undefined);
      await closeProduct();
    }

    const emptyBookRoot = await createCanonicalExternalDataRoot(resolve(runRoot, 'empty-book-first-import-data'), checkoutRoot);
    renderer = await launchProduct({ dataRoot: emptyBookRoot, pickerPath: docx, launchScenario: 'empty-book-first-import' });
    const populatedBookId = await runEmptyBookFirstImport(renderer, sample1Expectation, async ({ bookId, title }) => {
      await closeProduct();
      const relaunched = await launchProduct({ dataRoot: emptyBookRoot, launchScenario: 'empty-book-review-recovery' });
      await waitFor(relaunched, `document.querySelector('[data-screen="import-recovery"]')`, 'existing-book-review-recovery');
      await assertRenderer(
        relaunched,
        `(() => { const screen = document.querySelector('[data-screen="import-recovery"]'); return screen?.textContent.includes('导入前复核') && screen.textContent.includes(${JSON.stringify(title)}) && screen.textContent.includes(${JSON.stringify(bookId)}) && screen.textContent.includes('作为首份稿件导入') && Array.from(screen.querySelectorAll('button')).some((button) => button.textContent === '继续导入'); })()`,
        'existing-book-recovery-target-relationship',
      );
      await clickExactButton(relaunched, '继续导入', 'existing-book-recovery-continue');
      await waitFor(relaunched, `document.querySelector('[data-screen="review"]')`, 'existing-book-revalidated-review');
      await assertRenderer(
        relaunched,
        `(() => { const screen = document.querySelector('[data-screen="review"]'); const reviewed = screen?.querySelector('[data-reviewed-book-id]'); return screen?.textContent.includes(${JSON.stringify(title)}) && screen.textContent.includes('作为首份稿件导入') && reviewed?.dataset.reviewedBookId === ${JSON.stringify(bookId)} && Array.from(screen.querySelectorAll('button')).some((button) => button.textContent === '导入为首份稿件'); })()`,
        'existing-book-revalidation-preserves-review',
      );
      return relaunched;
    });
    await closeProduct();
    renderer = await launchProduct({ dataRoot: emptyBookRoot, pickerPath: docx, launchScenario: 'populated-book-open-before-source' });
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'populated-book-source-landing');
    await assertRenderer(
      renderer,
      `(() => { const button = document.querySelector('[data-screen="landing"] [data-book-id=${JSON.stringify(populatedBookId)}]'); if (!button) return false; button.click(); return true; })()`,
      'populated-book-open-before-source',
    );
    // Synchronized delta with Issue #405: the Book route enters the manuscript now (V2-UX-RET-002),
    // and 工作概览 is reached back through the manuscript's 资料与记录 group (V2-UX-IA-012).
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(populatedBookId)}]')`, 'populated-book-manuscript-before-source');
    // #1374 / J-01: an imported Book's deterministic-check choices survive temporary checking modes. No task starts.
    await sidebarNavigate(renderer, SIDEBAR.section('review'), 'import-selection-review');
    await waitFor(renderer, `document.querySelector('[data-review-action="new-review"]')`, 'import-selection-review-ready');
    await assertRenderer(renderer, `(() => { document.querySelector('[data-review-action="new-review"]').click(); return true; })()`, 'import-selection-sheet-open');
    await waitFor(renderer, `document.querySelector('dialog.review-sheet')?.open===true`, 'import-selection-sheet-ready');
    // Issue #1410 item 16: choosing a 数字依据 is the confirmation; its note shows only while numerals are on.
    await assertRenderer(renderer, `(() => { const sheet=document.querySelector('dialog.review-sheet'); const local=()=>sheet.querySelector('input[value="local-text-check"]'); const note=()=>sheet.querySelector('p[data-local-check-numerals-note]'); local().click(); const numerals=sheet.querySelector('[data-local-check-numerals]'); if(sheet.querySelector('[data-local-check-confirmation]'))return false; numerals.value='editor-convention'; numerals.dispatchEvent(new Event('change',{bubbles:true})); if(!(note() instanceof HTMLElement)||note().hidden)return false; numerals.value='off'; numerals.dispatchEvent(new Event('change',{bubbles:true})); if(note() instanceof HTMLElement&&!note().hidden)return false; numerals.value='editor-convention'; numerals.dispatchEvent(new Event('change',{bubbles:true})); local().click(); local().click(); const kept=sheet.querySelector('[data-local-check-numerals]').value==='editor-convention'&&note() instanceof HTMLElement&&!note().hidden; sheet.querySelector('[data-review-action="close-sheet"]').click(); return kept; })()`, 'import-local-selection-round-trip');
    await sidebarNavigate(renderer, SIDEBAR.section('overview'), 'populated-book-to-overview-before-source');
    await waitFor(renderer, `document.querySelector('[data-screen="book-overview"]')`, 'populated-book-overview-before-source');
    const populatedBefore = await renderer.evaluate(`Array.from(document.querySelectorAll('.record-navigation button[data-record-kind]'), (button) => ({ kind: button.dataset.recordKind, id: button.dataset.recordId }))`);
    const populatedSourceVersionId = populatedBefore.find((record) => record.kind === 'source')?.id;
    requireJourney(
      populatedBefore.length === 6 && /^[0-9a-f-]{36}$/i.test(populatedSourceVersionId ?? ''),
      'populated-book-before-source-records',
    );
    // #1521: with the 历史与恢复 row gone, a populated Book's records are reached through 工作概览 by real input: the fold is closed on
    // arrival, its summary opens it, a record opens in place, and leaving the overview and coming back finds the same way again.
    const recordsStageReturn = diagnosticLocation;
    at('book-records-reachable');
    const recordsFold = '[data-screen="book-overview"] .book-overview-history';
    const recordProvenance = `(() => { const labels = Array.from(document.querySelectorAll('${recordsFold} .record-detail dt')); return labels.find((item) => item.textContent === '来源记录 ID')?.nextElementSibling?.textContent ?? false; })()`;
    let shownProvenance;
    for (const visit of ['first', 'again']) {
      if (visit === 'again') {
        await sidebarNavigate(renderer, SIDEBAR.section('review'), 'book-records-leave');
        await waitFor(renderer, `document.querySelector('[data-screen="book-review"]')`, 'book-records-left');
        await sidebarNavigate(renderer, SIDEBAR.section('overview'), 'book-records-return');
        await waitFor(renderer, `document.querySelector('[data-screen="book-overview"] .book-overview[data-book-id=${JSON.stringify(populatedBookId)}]')`, 'book-records-returned');
      }
      await waitFor(renderer, `document.querySelector('${recordsFold}')?.open === false`, `book-records-folded-${visit}`);
      await pointerClick(renderer, waitFor, `${recordsFold} > summary`, `book-records-summary-${visit}`);
      await waitFor(renderer, `document.querySelector('${recordsFold}')?.open === true`, `book-records-opened-${visit}`);
      await pointerClick(renderer, waitFor, `${recordsFold} [data-record-kind="source"]`, `book-records-record-${visit}`);
      await waitFor(renderer, recordProvenance, `book-records-detail-${visit}`);
      const provenance = await renderer.evaluate(recordProvenance);
      requireJourney(visit === 'first' ? typeof provenance === 'string' && provenance.length > 0 : provenance === shownProvenance, `book-records-same-${visit}`);
      shownProvenance = provenance;
    }
    at(recordsStageReturn);
    await assertRenderer(
      renderer,
      `(() => { const source = document.querySelector('[data-record-kind="source"]'); if (!source) return false; source.click(); return true; })()`,
      'populated-source-record-before',
    );
    const populatedProvenanceBefore = await renderer.evaluate(`(() => { const labels = Array.from(document.querySelectorAll('.record-detail dt')); return labels.find((item) => item.textContent === '来源记录 ID')?.nextElementSibling?.textContent; })()`);
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'populated-book-return-before-source');
    const populatedReview = await prepareSourceImportReview(renderer, {
      ...sample1Expectation,
      targetBookId: populatedBookId,
      targetManuscriptState: 'populated',
      expectedReuseSourceVersionId: populatedSourceVersionId,
      scenario: 'source-populated-reuse',
    });
    requireJourney(populatedReview.disposition === 'reused-same-book', 'populated-source-reuse-review');
    const populatedSourceResult = await commitPreparedSourceImport(renderer);
    requireJourney(
      populatedSourceResult.bookId === populatedBookId &&
        populatedSourceResult.sourceVersionId === populatedSourceVersionId &&
        populatedSourceResult.provenanceId !== populatedProvenanceBefore,
      'populated-source-reuse-result',
    );
    const populatedAfter = await renderer.evaluate(`Array.from(document.querySelectorAll('.record-navigation button[data-record-kind]'), (button) => ({ kind: button.dataset.recordKind, id: button.dataset.recordId }))`);
    await assertRenderer(
      renderer,
      `document.querySelector('[data-screen="imported"] .book-overview')?.dataset.manuscriptState === 'populated' && !document.body.textContent.includes('创建主稿件、r1、稿件导入记录与工作流程实例。')`,
      'populated-source-completion-state',
    );
    requireJourney(
      populatedAfter.length === 7 &&
        populatedBefore.every((before) => populatedAfter.some((after) => after.kind === before.kind && after.id === before.id)) &&
        populatedAfter.filter((record) => record.kind === 'manuscript').length === 1 &&
        populatedAfter.filter((record) => record.kind === 'revision').length === 1 &&
        populatedAfter.filter((record) => record.kind === 'workflow').length === 1 &&
        populatedAfter.filter((record) => record.kind === 'source-import-record').length === 1,
      'populated-source-preserves-manuscript-graph',
    );
    await closeProduct();

    const sourceRoot = await createCanonicalExternalDataRoot(resolve(runRoot, 'source-import-data'), checkoutRoot);
    renderer = await launchProduct({ dataRoot: sourceRoot, pickerPath: docx, launchScenario: 'source-bound-new' });
    const sourceBoundReview = await prepareSourceImportReview(renderer, { ...sample1Expectation, scenario: 'source-bound-new' });
    requireJourney(
      sourceBoundReview.disposition === 'created' && sourceBoundReview.stableIdentity === `book:${sourceBoundReview.bookId}`,
      'source-bound-new-book-review-identity',
    );
    const sourceBoundResult = await commitPreparedSourceImport(renderer);
    requireJourney(sourceBoundResult.bookId === sourceBoundReview.bookId, 'source-bound-new-book-result');
    const sourceBoundRecords = await renderer.evaluate(`Array.from(document.querySelectorAll('.record-navigation button[data-record-kind]'), (button) => button.dataset.recordKind)`);
    requireJourney(
      JSON.stringify(sourceBoundRecords) === JSON.stringify(['book', 'source', 'source-import-record']) &&
        (await renderer.evaluate(`document.querySelector('[data-screen="imported"] .book-overview')?.dataset.manuscriptState`)) === 'empty',
      'source-bound-zero-manuscript-book',
    );
    await closeProduct();

    // ADR 0086: the one path that still asks for the Import Degradation Decision, and a text box kept
    // as a text box and merged into the body right after the paragraph that anchors it.
    const retentionDegradedRoot = await createCanonicalExternalDataRoot(resolve(runRoot, 'retention-degraded-data'), checkoutRoot);
    renderer = await launchProduct({ dataRoot: retentionDegradedRoot, pickerPath: composedDegradedPath, launchScenario: 'retention-degraded' });
    await runJourney(renderer, composedDegradedExpectation, {
      diagnosticReviewLocation: 'retention-review',
      diagnosticScenario: 'retention-degraded',
    });
    await clickExactButton(renderer, '稿件导入记录', 'retention-degraded-record-open');
    await assertRenderer(
      renderer,
      `(() => { const record = document.querySelector('.record-detail[data-record-kind="import-record"]'); const items = Array.from(record?.querySelectorAll('[data-degradation-category]') ?? []); return record?.textContent.includes('含已接受的降级 · 原文件随来源版本保留') && record.textContent.includes('查看受影响类别、示例与导出后果') && items.length === 1 && items[0].dataset.degradationCategory === 'fields' && items[0].dataset.degradationCount === '1'; })()`,
      'retention-degraded-record',
    );
    await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), 'note-reference-editor');
    await waitFor(renderer, `Boolean(document.querySelector('sup[data-note-reference]'))`, 'note-reference-visible');
    await assertRenderer(renderer, `(() => { const link = document.querySelector('sup[data-note-reference]'); window.__noteJump = { note: link.dataset.noteReference, body: link.closest('[data-block-id]').dataset.blockId }; link.click(); return true; })()`, 'note-reference-forward');
    await waitFor(renderer, `getSelection()?.anchorNode?.parentElement?.closest('[data-block-id]')?.dataset.blockId === window.__noteJump.note`, 'note-reference-arrived');
    await assertRenderer(renderer, `(() => { const back = document.querySelector('.manuscript-note-label[data-note-reference="' + window.__noteJump.body + '"]'); if (!back) return false; back.click(); return true; })()`, 'note-reference-back');
    await waitFor(renderer, `getSelection()?.anchorNode?.parentElement?.closest('[data-block-id]')?.dataset.blockId === window.__noteJump.body`, 'note-reference-returned');
    await closeProduct();
    for (const [disposition, blocks] of [['retain', 6], ['merge', 8]]) {
      const retentionTextBoxRoot = await createCanonicalExternalDataRoot(resolve(runRoot, `retention-text-box-${disposition}-data`), checkoutRoot);
      renderer = await launchProduct({
        dataRoot: retentionTextBoxRoot,
        pickerPath: composedTextBoxPath,
        launchScenario: disposition === 'merge' ? 'retention-text-box-merge' : 'retention-text-box-retain',
      });
      await runJourney(renderer, { ...composedTextBoxExpectation, textBoxDisposition: disposition }, {
        diagnosticReviewLocation: 'retention-review',
        diagnosticScenario: disposition === 'merge' ? 'retention-text-box-merge' : 'retention-text-box-retain',
      });
      await clickExactButton(renderer, '稿件导入记录', `retention-text-box-${disposition}-record`);
      await assertRenderer(
        renderer,
        `document.querySelector('.record-detail[data-record-kind="import-record"]')?.textContent.includes(${JSON.stringify(disposition === 'merge' ? '并入正文：' : '保留为文本框：')})`,
        `retention-text-box-${disposition}-record-choice`,
      );
      // Merged, the box's two paragraphs are blocks of r1 beside the six of the body; kept, they are not.
      await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), `retention-text-box-${disposition}-editor-open`);
      await waitFor(
        renderer,
        `document.querySelectorAll('[data-testid="manuscript-editor"] > [data-block-id]').length === ${blocks}`,
        `retention-text-box-${disposition}-blocks`,
      );
      await closeProduct();
    }

    // Issue #1205: a manuscript without heading styles — 儒林外史's first thirty blocks written unstyled, its third to fourteenth
    // paragraphs joined into one over the block bound — offers its two 第X回 lines as candidates and the long paragraph's choice.
    // Confirmed, the first candidate is the one heading of r1; spoken of by digest and count alone.
    const structurePath = resolve(syntheticRoot, 'candidate-structure.docx');
    const structureTexts = await admittedParagraphs({ source: 'wujingzi-rulin-waishi.docx', startBlock: 1, blocks: 30 });
    structureTexts.splice(2, 12, structureTexts.slice(2, 14).join(''));
    await writeFile(structurePath, zipSync({
      '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
      'word/document.xml': strToU8(`<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${structureTexts.map((text) => `<w:p><w:r><w:t>${text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`),
    }, { level: 6, mtime: fixedArchiveTime() }), { flag: 'wx' });
    const structureRoot = await createCanonicalExternalDataRoot(resolve(runRoot, 'candidate-structure-data'), checkoutRoot);
    renderer = await launchProduct({ dataRoot: structureRoot, pickerPath: structurePath, launchScenario: 'candidate-structure' });
    await runJourney(renderer, { sourceSha256: await digestFile(structurePath), sourceBytes: (await lstat(structurePath)).size, degraded: false,
      structure: { candidates: 2 } }, { diagnosticReviewLocation: 'structure-review', diagnosticScenario: 'candidate-structure' });
    const structureIdentity = await renderer.evaluate(`({ bookId: document.querySelector('[data-screen="book-overview"] .book-overview')?.dataset.bookId, sourceVersionId: document.querySelector('[data-screen="book-overview"] [data-record-kind="source"]')?.dataset.recordId })`);
    await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), 'candidate-structure-editor-open');
    await waitFor(
      renderer,
      `(() => { const blocks = Array.from(document.querySelectorAll('[data-testid="manuscript-editor"] > [data-block-id]')); return blocks.length > 19 && blocks.filter((block) => block.tagName === 'H2').length === 1 && blocks[1].tagName === 'H2'; })()`,
      'candidate-structure-heading',
    );
    await closeProduct();

    renderer = await launchProduct({ dataRoot: structureRoot, pickerPath: structurePath, launchScenario: 'split-paragraph-reimport' });
    await prepareManuscriptReimportReview(renderer, { targetBookId: structureIdentity.bookId, lineageStatus: 'verified',
      lineageSourceVersionId: structureIdentity.sourceVersionId, expectedReuseSourceVersionId: structureIdentity.sourceVersionId,
      changed: true, scenario: 'split-paragraph-reimport' });
    await resolveAndCommitManuscriptReimport(renderer, { changed: true, lineageStatus: 'verified', expectedRevisionCount: 2, expectedRecordCount: 1, scenario: 'split-paragraph-reimport' });
    await closeProduct();

    // Issue #411: a DOCX's comments and tracked changes enter as 批注 and 修改建议 whose source is the file's
    // author (V2-UX-MARK-009). The manuscript reads as the file reads with every revision rejected, nothing
    // is applied by importing, and 接受并应用 on the imported insertion writes its words.
    const blockTextsExpression = (expected) =>
      `(() => { const blocks = Array.from(document.querySelectorAll('[data-testid="manuscript-editor"] > [data-block-id]')); const expected = ${JSON.stringify(expected)}; return blocks.length === expected.length && blocks.every((block, index) => block.textContent === expected[index]); })()`;
    const importedMarksRoot = await createCanonicalExternalDataRoot(resolve(runRoot, 'imported-marks-data'), checkoutRoot);
    renderer = await launchProduct({ dataRoot: importedMarksRoot, pickerPath: composedRevisedPath, launchScenario: 'imported-marks' });
    // Preserve this pre-Word reader/Apply regression with its real historical draft, rather than widening the new profile.
    await prepareSourceImportReview(renderer, { sourceSha256: composedRevisedSha256, sourceBytes: composedRevisedInfo.size, scenario: 'historical-imported-marks' });
    await closeProduct();
    plantHistoricalTrackedDraft(importedMarksRoot);
    renderer = await launchProduct({ dataRoot: importedMarksRoot, launchScenario: 'historical-imported-marks-recovery' });
    await waitFor(renderer, `document.querySelector('[data-screen="import-recovery"]')`, 'historical-imported-marks-recovery');
    await clickExactButton(renderer, '继续导入', 'historical-imported-marks-continue');
    await waitFor(renderer, `document.querySelector('[data-import-target-choices]')`, 'historical-imported-marks-target');
    await runJourney(renderer, importedMarksExpectation, {
      start: 'target',
      diagnosticReviewLocation: 'imported-marks-review',
      diagnosticScenario: 'imported-marks',
    });
    at('imported-marks-record');
    await clickExactButton(renderer, '稿件导入记录', 'imported-marks-record-open');
    await assertRenderer(
      renderer,
      `(() => { const record = document.querySelector('.record-detail[data-record-kind="import-record"]'); return record?.textContent.includes('转为稿件上的批注 / 修改建议（来源：文件作者）') && record.textContent.includes('完整保留 · 原文件随来源版本保留') && !record.textContent.includes('含已接受的降级'); })()`,
      'imported-marks-record-row',
    );
    at('imported-marks-editor');
    await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), 'imported-marks-editor-open');
    await waitFor(
      renderer,
      `document.querySelectorAll('[data-testid="manuscript-editor"] > [data-block-id]').length === ${IMPORTED_MARKS_REJECTED_BLOCKS.length}`,
      'imported-marks-blocks',
    );
    await assertRenderer(renderer, blockTextsExpression(importedMarksRejected), 'imported-marks-rejected-reading');
    // Seven marks, all the file's author's: three 修改建议 and four 批注, the insertion drawn as a point named by
    // the words it would write and the done comment drawn resolved.
    await waitFor(
      renderer,
      `(() => { const editor = document.querySelector('[data-testid="manuscript-editor"]'); const nodes = Array.from(editor?.querySelectorAll('[data-mark-id]') ?? []); const idsOf = (kind) => new Set(nodes.filter((node) => node.dataset.markKind === kind).map((node) => node.dataset.markId)); const point = editor?.querySelector('[data-mark-point="insertion"]'); return new Set(nodes.map((node) => node.dataset.markId)).size === ${IMPORTED_MARKS_COUNT} && nodes.every((node) => node.dataset.markSource === 'imported-author') && idsOf('change-suggestion').size === 3 && idsOf('annotation').size === 4 && point?.getAttribute('aria-label')?.startsWith('待插入「') === true && point.dataset.markStatus === 'open' && nodes.some((node) => node.dataset.markKind === 'annotation' && node.dataset.markStatus === 'resolved'); })()`,
      'imported-marks-drawn',
    );
    at('imported-marks-apply');
    await assertRenderer(
      renderer,
      `(() => { const point = document.querySelector('[data-testid="manuscript-editor"] [data-mark-point="insertion"]'); if (!point) return false; point.click(); return true; })()`,
      'imported-marks-insertion-open',
    );
    await waitFor(
      renderer,
      `(() => { const card = document.querySelector('[data-mark-card]'); const proposed=card?.querySelector('[data-mark-block="proposed"] ins')?.textContent; return card?.querySelector('[data-mark-change="insert"]') && proposed?.length>0 && proposed===document.querySelector('.editorial-mark-preview-text')?.textContent && card.querySelector('[data-mark-block="original"] del')?.textContent==='插入位置' && card.querySelector('.editorial-mark-more')?.open===false && card.querySelector('.editorial-mark-source')?.textContent.startsWith(${JSON.stringify(`${IMPORTED_MARKS_AUTHOR}（导入文件的作者）`)}) === true && card.querySelector('[data-mark-state]')?.textContent === '待处理' && card.querySelector('[data-mark-action="convert-annotation"]')?.disabled === true && document.querySelector('[data-mark-preview]') !== null; })()`,
      'imported-marks-insertion-card',
    );
    // Opening the card previewed the insertion; the manuscript itself is still the rejected reading.
    await assertRenderer(
      renderer,
      `(() => { const accept = document.querySelector('[data-mark-card] [data-mark-action="accept-and-apply"]'); if (!(accept instanceof HTMLButtonElement) || accept.disabled) return false; accept.click(); return true; })()`,
      'imported-marks-accept-and-apply',
    );
    await waitFor(renderer, `document.querySelector('[data-mark-card] [data-mark-state]')?.textContent === '已接受' && document.querySelector('[data-mark-preview]') === null`, 'imported-marks-applied');
    await assertRenderer(renderer, blockTextsExpression(importedMarksAfterInsertion), 'imported-marks-insertion-written');
    await closeProduct();

    // A PDF has no honest editable round trip, so intake identifies it from its bytes, refuses it as
    // an editable Manuscript with the reason stated, and offers only source-only retention
    // (ADR 0072 §1–2, V2-UX-IMP-006). Nothing is parsed, so no content or structure digest exists.
    const sourceOnlyPdfRoot = await createCanonicalExternalDataRoot(resolve(runRoot, 'source-only-pdf-data'), checkoutRoot);
    renderer = await launchProduct({ dataRoot: sourceOnlyPdfRoot, pickerPath: syntheticPdfPath, launchScenario: 'source-only-pdf' });
    await waitFor(
      renderer,
      `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]')`,
      'source-only-pdf-landing',
    );
    await clickExactButton(renderer, '导入稿件', 'source-only-pdf-stage');
    await waitFor(renderer, `document.querySelector('[data-import-target-choices]')`, 'source-only-pdf-target');
    await assertRenderer(
      renderer,
      `document.querySelector('[data-source-format]')?.dataset.sourceFormat === 'PDF'`,
      'source-only-pdf-format',
    );
  await chooseImportTarget(renderer, waitFor, 'new-book', 'source-only-pdf-target-select');
    await waitFor(renderer, `document.querySelector('[data-import-relationship-choices]')`, 'source-only-pdf-relationship');
    await assertRenderer(
      renderer,
      `(() => { const source = document.querySelector('[data-import-relationship="source-only"]'); return source && (source.checked || source.textContent.includes('这个文件只能存为来源材料')) && !document.querySelector('[data-import-relationship="first-manuscript"]') && !document.querySelector('[data-import-relationship="reimport"]'); })()`,
      'source-only-pdf-relationship-only-source',
    );
    await assertRenderer(
      renderer,
      `Array.from(document.querySelectorAll('.attention-note'), (note) => note.textContent).includes('PDF 为固定版式，没有可靠的可编辑往返；可作为来源材料保留。')`,
      'source-only-pdf-reason',
    );
    await assertRenderer(
      renderer,
      `(() => { const source = document.querySelector('[data-import-relationship="source-only"]'); if (!source) return false; source.click(); return true; })()`,
      'source-only-pdf-relationship-select',
    );
    await waitFor(renderer, `document.querySelector('[data-screen="title"] #book-title')`, 'source-only-pdf-title');
    await assertRenderer(
      renderer,
      `!document.querySelector('[data-fidelity-category]') && document.querySelector('#book-title')?.value.length > 0`,
      'source-only-pdf-no-fidelity',
    );
    await clickExactButton(renderer, '查看导入详情', 'source-only-pdf-review-action');
    await waitFor(renderer, `document.querySelector('[data-screen="review"] [data-import-review-kind="source-only"]')`, 'source-only-pdf-review');
    await assertRenderer(
      renderer,
      `(() => { const review = document.querySelector('[data-import-review-kind="source-only"]'); return review?.querySelector('[data-source-sha256]')?.textContent === ${JSON.stringify(syntheticPdfSha256)} && review.querySelector('[data-source-bytes]')?.textContent === ${JSON.stringify(String(syntheticPdfInfo.size))} && !review.querySelector('[data-content-digest]') && !review.querySelector('[data-structure-digest]'); })()`,
      'source-only-pdf-review-boundary',
    );
    // The commit is asserted here rather than through `commitPreparedSourceImport`, which pins
    // `sample1`'s bytes and its two parse digests; every existing stage of that helper is unchanged.
    await assertRenderer(
      renderer,
      `(() => { const commit = document.querySelector('[data-commit-source-import]'); if (!commit) return false; commit.click(); return true; })()`,
      'source-only-pdf-commit',
    );
    await waitFor(renderer, `document.querySelector('[data-screen="imported"]')`, 'source-only-pdf-imported');
    await waitFor(
      renderer,
      `document.documentElement.dataset.ai7ImportCompletionAcknowledged === 'true'`,
      'source-only-pdf-completion-acknowledged',
    );
    await assertRenderer(
      renderer,
      `Boolean(document.querySelector('[data-screen="imported"] [data-import-commit-id]'))`,
      'source-only-pdf-completion-wording',
    );
    const sourceOnlyPdfIdentities = await renderer.evaluate(`(() => {
      const overview = document.querySelector('[data-screen="imported"] .book-overview');
      const source = document.querySelector('[data-view-source-version-id]');
      return { bookId: overview?.dataset.bookId, sourceVersionId: source?.dataset.viewSourceVersionId, manuscriptState: overview?.dataset.manuscriptState };
    })()`);
    requireJourney(
      /^[0-9a-f-]{36}$/i.test(sourceOnlyPdfIdentities?.bookId ?? '') &&
        /^[0-9a-f-]{36}$/i.test(sourceOnlyPdfIdentities?.sourceVersionId ?? '') &&
        sourceOnlyPdfIdentities?.manuscriptState === 'empty',
      'source-only-pdf-completion-identities',
    );
    await assertRenderer(
      renderer,
      `(() => { const button = document.querySelector('[data-view-source-version-id]'); if (!button) return false; button.click(); return true; })()`,
      'source-only-pdf-view-source',
    );
    const sourceOnlyPdfRecord = await renderer.evaluate(`(() => { const detail = document.querySelector('.record-detail[data-record-kind="source"]'); const values = {}; for (const label of detail?.querySelectorAll('dt') ?? []) values[label.textContent] = label.nextElementSibling?.textContent; return values; })()`);
    requireJourney(
      sourceOnlyPdfRecord?.['格式'] === 'PDF' &&
        sourceOnlyPdfRecord?.['原文件 SHA-256'] === syntheticPdfSha256 &&
        sourceOnlyPdfRecord?.['内容摘要'] === undefined &&
        sourceOnlyPdfRecord?.['结构摘要'] === undefined &&
        sourceOnlyPdfRecord?.['解析器'] === undefined,
      'source-only-pdf-record-format',
    );
    await closeProduct();

    // A `.txt` has no editable round trip of its own either, but it does have an honest one through
    // a DOCX working representation the product writes itself (ADR 0072 §1, §5). The original is
    // retained as the digest of record; the Manuscript is read from the converted object beside it.
    const textManuscriptRoot = await createCanonicalExternalDataRoot(resolve(runRoot, 'text-manuscript-data'), checkoutRoot);
    renderer = await launchProduct({ dataRoot: textManuscriptRoot, pickerPath: syntheticTxtPath, launchScenario: 'text-manuscript' });
    await waitFor(
      renderer,
      `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]')`,
      'text-manuscript-landing',
    );
    await clickExactButton(renderer, '导入稿件', 'text-manuscript-stage');
    await waitFor(renderer, `document.querySelector('[data-import-target-choices]')`, 'text-manuscript-target');
    await assertRenderer(
      renderer,
      `document.querySelector('[data-source-format]')?.dataset.sourceFormat === 'TXT' && document.querySelector('[data-source-sha256]')?.textContent === ${JSON.stringify(syntheticTxtSha256)}`,
      'text-manuscript-format',
    );
  await chooseImportTarget(renderer, waitFor, 'new-book', 'text-manuscript-target-select');
    await waitFor(renderer, `document.querySelector('[data-import-relationship-choices]')`, 'text-manuscript-relationship');
    // A converted file is an editable Manuscript, so both relationships are on offer, exactly as
    // they are for a DOCX; source-only stays a real answer for a `.txt` too.
    await assertRenderer(
      renderer,
      `(() => { const manuscript = document.querySelector('[data-import-relationship="first-manuscript"]'); const source = document.querySelector('[data-import-relationship="source-only"]'); return manuscript && source && document.querySelectorAll('input[name="import-relationship"]:checked').length === 1; })()`,
      'text-manuscript-relationship-both',
    );
    await assertRenderer(
      renderer,
      `(() => { const manuscript = document.querySelector('[data-import-relationship="first-manuscript"]'); if (!manuscript) return false; manuscript.click(); return true; })()`,
      'text-manuscript-relationship-select',
    );
    await waitFor(renderer, `document.querySelector('[data-screen="title"] #book-title')`, 'text-manuscript-title');
    await assertRenderer(
      renderer,
      `document.querySelector('[data-import-conversion-note]')?.dataset.importConversionNote === 'TXT' && document.querySelector('[data-import-conversion-note]')?.textContent === '本稿件由 ai7-text-to-docx/1 从 TXT 转换为 DOCX 工作表示后读取；下列损失由转换造成，原始文件原样保留。'`,
      'text-manuscript-conversion-note',
    );
    // Conversion of plain text loses nothing: every class is 完整保留 but the round-trip one, which
    // is what it always is, and the written paragraphs are the detected blocks, counted rather than
    // pinned to a literal.
    await assertRenderer(
      renderer,
      `${fidelityRowsExpression(CLEAN_FIDELITY_ROWS)} && document.querySelector('.import-file-card')?.textContent.includes(${JSON.stringify(`${textManuscriptParagraphs.length} 个段落`)})`,
      'text-manuscript-fidelity-clean',
    );
    await clickExactButton(renderer, '查看导入详情', 'text-manuscript-review-action');
    await waitFor(renderer, `document.querySelector('[data-screen="review"]')`, 'text-manuscript-review');
    await assertRenderer(
      renderer,
      `document.querySelector('[data-screen="review"] [data-source-sha256]')?.textContent===${JSON.stringify(syntheticTxtSha256)} && !document.querySelector('#accept-import-degradation') && !document.querySelector('[data-screen="review"] [data-fidelity-category]')`,
      'text-manuscript-review-conversion-note',
    );
    await clickExactButton(renderer, '新建图书并导入稿件', 'text-manuscript-commit');
    await waitFor(renderer, IMPORT_LANDING, 'text-manuscript-imported');
    await waitFor(
      renderer,
      `document.documentElement.dataset.ai7ImportCompletionAcknowledged === 'true'`,
      'text-manuscript-completion-acknowledged',
    );
    await assertRenderer(
      renderer,
      `Boolean(document.querySelector('[data-screen="editor"] [data-import-commit-id]')) && ${SAME_START}`,
      'text-manuscript-completion-wording',
    );
    await importHistory(renderer);
    await clickExactButton(renderer, '来源版本与来源记录', 'text-manuscript-view-source');
    const textManuscriptRecord = await renderer.evaluate(`(() => { const detail = document.querySelector('.record-detail[data-record-kind="source"]'); const values = {}; for (const label of detail?.querySelectorAll('dt') ?? []) values[label.textContent] = label.nextElementSibling?.textContent; return values; })()`);
    // The record names the original as the digest of record and the working representation beside
    // it, never instead of it; the two digests are different objects (ADR 0072 §2).
    requireJourney(
      textManuscriptRecord?.['格式'] === 'TXT' &&
        textManuscriptRecord?.['原文件 SHA-256'] === syntheticTxtSha256 &&
        textManuscriptRecord?.['解析器'] === 'ai7-docx-fflate-saxes/3' &&
        textManuscriptRecord?.['转换器'] === 'ai7-text-to-docx/1' &&
        /^[0-9a-f]{64}$/.test(textManuscriptRecord?.['工作表示 SHA-256'] ?? '') &&
        textManuscriptRecord?.['工作表示 SHA-256'] !== syntheticTxtSha256,
      'text-manuscript-record-conversion',
    );
    await closeProduct();

    // A legacy binary `.doc` takes the same route through a converter the product itself runs
    // (ADR 0072 §5), and arrives with loss the review names as the conversion's: what that reader
    // could not carry across is dropped content, not characters kept as the author typed them. Only
    // a real legacy document can carry that route, and ADR 0079 §5 left the one such document
    // local-only, so the scenario runs where the developer has it and is disclosed as skipped
    // wherever it is absent. Every other J-01 scenario is unaffected either way.
    if (LOCAL_DOC_AVAILABLE) {
      const docManuscriptRoot = await createCanonicalExternalDataRoot(resolve(runRoot, 'doc-manuscript-data'), checkoutRoot);
      const docManuscriptStarted = Date.now();
      renderer = await launchProduct({
        dataRoot: docManuscriptRoot,
        pickerPath: LOCAL_DOC_PATH,
        launchScenario: 'doc-manuscript',
      });
      await waitFor(
        renderer,
        `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]')`,
        'doc-manuscript-landing',
      );
      await clickExactButton(renderer, '导入稿件', 'doc-manuscript-stage');
      await waitFor(renderer, `document.querySelector('[data-import-target-choices]')`, 'doc-manuscript-target');
      await assertRenderer(
        renderer,
        `document.querySelector('[data-source-format]')?.dataset.sourceFormat === 'DOC' && document.querySelector('[data-source-sha256]')?.textContent === ${JSON.stringify(LOCAL_DOC_SHA256)} && document.querySelector('[data-source-bytes]')?.textContent === ${JSON.stringify(String(LOCAL_DOC_BYTES))}`,
        'doc-manuscript-format',
      );
  await chooseImportTarget(renderer, waitFor, 'new-book', 'doc-manuscript-target-select');
      await waitFor(renderer, `document.querySelector('[data-import-relationship-choices]')`, 'doc-manuscript-relationship');
      // A converted `.doc` is an editable Manuscript, so both relationships are on offer, exactly as
      // they are for a DOCX; source-only stays a real answer for it too.
      await assertRenderer(
        renderer,
        `(() => { const manuscript = document.querySelector('[data-import-relationship="first-manuscript"]'); const source = document.querySelector('[data-import-relationship="source-only"]'); return manuscript && source && document.querySelectorAll('input[name="import-relationship"]:checked').length === 1; })()`,
        'doc-manuscript-relationship-both',
      );
      await assertRenderer(
        renderer,
        `(() => { const manuscript = document.querySelector('[data-import-relationship="first-manuscript"]'); if (!manuscript) return false; manuscript.click(); return true; })()`,
        'doc-manuscript-relationship-select',
      );
      await waitFor(renderer, `document.querySelector('[data-screen="title"] #book-title')`, 'doc-manuscript-title');
      await assertRenderer(
        renderer,
        `document.querySelector('[data-import-conversion-note]')?.dataset.importConversionNote === 'DOC' && document.querySelector('[data-import-conversion-note]')?.textContent === '本稿件由 ai7-doc-to-docx/1 从 DOC 转换为 DOCX 工作表示后读取；下列损失由转换造成，原始文件原样保留。'`,
        'doc-manuscript-conversion-note',
      );
      // The reader exposed one footer and no other part, so exactly one class carries loss, and its
      // detail says the conversion could not keep it rather than that it kept the characters.
      await assertRenderer(
        renderer,
        `(() => { const rows = Array.from(document.querySelectorAll('.fidelity-row[data-fidelity-category]')); if (rows.length !== 9 || !document.querySelector('.roundtrip-card[data-fidelity-category="round-trip-export"]')) return false; const degraded = rows.filter((row) => !row.querySelector('.count')?.textContent.includes('· 0 项')); if (degraded.length !== 1 || degraded[0].dataset.fidelityCategory !== 'headers-footers') return false; return degraded[0].querySelector('.count')?.textContent.includes('· 1 项') && degraded[0].querySelector('.status-pill')?.classList.contains('status-degraded') && degraded[0].textContent.includes('由 ai7-doc-to-docx/1 从 DOC 转换时未能保留：') && !degraded[0].textContent.includes('转换保留为原文字符'); })()`,
        'doc-manuscript-fidelity-degraded',
      );
      await assertRenderer(
        renderer,
        `document.querySelector('.import-file-card')?.textContent.includes('${LOCAL_DOC_BLOCKS} 个段落')`,
        'doc-manuscript-blocks',
      );
      await clickExactButton(renderer, '查看导入详情', 'doc-manuscript-review-action');
      await waitFor(renderer, `document.querySelector('[data-screen="review"]')`, 'doc-manuscript-review');
      await assertRenderer(
        renderer,
        `document.querySelector('[data-screen="review"] [data-source-sha256]')?.textContent===${JSON.stringify(LOCAL_DOC_SHA256)} && document.querySelector('[data-screen="review"] [data-import-conversion-note]')===null`,
        'doc-manuscript-review-conversion-note',
      );
      await clickExactButton(renderer, '按上述降级方式新建图书并导入稿件', 'doc-manuscript-commit');
      await waitFor(renderer, IMPORT_LANDING, 'doc-manuscript-imported');
      await waitFor(
        renderer,
        `document.documentElement.dataset.ai7ImportCompletionAcknowledged === 'true'`,
        'doc-manuscript-completion-acknowledged',
      );
      await assertRenderer(
        renderer,
        `Boolean(document.querySelector('[data-screen="editor"] [data-import-commit-id]')) && ${SAME_START}`,
        'doc-manuscript-completion-wording',
      );
      await importHistory(renderer);
      await clickExactButton(renderer, '来源版本与来源记录', 'doc-manuscript-view-source');
      const docManuscriptRecord = await renderer.evaluate(`(() => { const detail = document.querySelector('.record-detail[data-record-kind="source"]'); const values = {}; for (const label of detail?.querySelectorAll('dt') ?? []) values[label.textContent] = label.nextElementSibling?.textContent; return values; })()`);
      // The record names the original as the digest of record and the working representation beside
      // it, never instead of it; the two digests are different objects (ADR 0072 §2).
      requireJourney(
        docManuscriptRecord?.['格式'] === 'DOC' &&
          docManuscriptRecord?.['原文件 SHA-256'] === LOCAL_DOC_SHA256 &&
          docManuscriptRecord?.['解析器'] === 'ai7-docx-fflate-saxes/3' &&
          docManuscriptRecord?.['转换器'] === 'ai7-doc-to-docx/1' &&
          /^[0-9a-f]{64}$/.test(docManuscriptRecord?.['工作表示 SHA-256'] ?? '') &&
          docManuscriptRecord?.['工作表示 SHA-256'] !== LOCAL_DOC_SHA256,
        'doc-manuscript-record-conversion',
      );
      await closeProduct();
      if (localDebugEnabled()) {
        recordDebugDetail('J-01', `doc-manuscript scenario took ${Date.now() - docManuscriptStarted} ms`);
      }
    } else {
      discloseJourneySkip('J-01', 'doc-manuscript-local-only-absent');
    }

    renderer = await launchProduct({ dataRoot: sourceRoot, pickerPath: docx, launchScenario: 'source-same-book-reuse' });
    const sameBookReview = await prepareSourceImportReview(renderer, {
      ...sample1Expectation,
      targetBookId: sourceBoundResult.bookId,
      expectedReuseSourceVersionId: sourceBoundResult.sourceVersionId,
      scenario: 'source-same-book-reuse',
    });
    requireJourney(sameBookReview.disposition === 'reused-same-book', 'source-same-book-reuse-review');
    const sameBookResult = await commitPreparedSourceImport(renderer);
    requireJourney(
      sameBookResult.bookId === sourceBoundResult.bookId &&
        sameBookResult.sourceVersionId === sourceBoundResult.sourceVersionId &&
        sameBookResult.sourceImportRecordId !== sourceBoundResult.sourceImportRecordId &&
        sameBookResult.provenanceId !== sourceBoundResult.provenanceId,
      'source-same-book-reuse-result',
    );
    const sameBookKinds = await renderer.evaluate(`Array.from(document.querySelectorAll('.record-navigation button[data-record-kind]'), (button) => button.dataset.recordKind)`);
    requireJourney(
      sameBookKinds.filter((kind) => kind === 'source').length === 1 &&
        sameBookKinds.filter((kind) => kind === 'source-import-record').length === 2,
      'source-same-book-record-counts',
    );
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'source-return-for-empty-book');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'source-returned-for-empty-book');
    await clickExactButton(renderer, '新建图书', 'source-create-empty-book');
    await waitFor(renderer, `document.querySelector('[data-screen="book-create"]')`, 'source-empty-book-form');
    await assertRenderer(
      renderer,
      `(() => { const title = document.querySelector('#empty-book-title'); const number = document.querySelector('#empty-book-number'); if (!title || !number) return false; title.value = '来源材料现有空图书'; title.dispatchEvent(new Event('input')); number.value = 'SRC-EMPTY-39'; number.dispatchEvent(new Event('input')); return true; })()`,
      'source-empty-book-fields',
    );
    await clickExactButton(renderer, '新建图书', 'source-empty-book-commit');
    await waitFor(renderer, `document.querySelector('[data-screen="book-overview"]')`, 'source-empty-book-overview');
    const sourceEmptyBookId = await renderer.evaluate(`document.querySelector('[data-screen="book-overview"] .book-overview')?.dataset.bookId`);
    requireJourney(/^[0-9a-f-]{36}$/i.test(sourceEmptyBookId ?? ''), 'source-empty-book-id');
    await closeProduct();
    renderer = await launchProduct({ dataRoot: sourceRoot, pickerPath: docx, launchScenario: 'source-empty-cross-book' });
    const crossBookEmptyReview = await prepareSourceImportReview(renderer, {
      ...sample1Expectation,
      targetBookId: sourceEmptyBookId,
      scenario: 'source-empty-cross-book',
    });
    requireJourney(crossBookEmptyReview.disposition === 'created', 'source-empty-cross-book-review');
    await closeProduct();
    renderer = await launchProduct({ dataRoot: sourceRoot, launchScenario: 'source-reviewed-restart' });
    await waitFor(renderer, `document.querySelector('[data-screen="import-recovery"]')`, 'source-reviewed-restart');
    await assertRenderer(
      renderer,
      `(() => { const recovery = document.querySelector('[data-screen="import-recovery"]'); return recovery?.textContent.includes('导入前复核') && recovery.textContent.includes('作为来源材料导入') && recovery.textContent.includes(${JSON.stringify(sourceEmptyBookId)}) && Array.from(recovery.querySelectorAll('button')).some((button) => button.textContent === '继续导入'); })()`,
      'source-reviewed-restart-summary',
    );
    await clickExactButton(renderer, '继续导入', 'source-reviewed-restart-continue');
    await waitFor(renderer, `document.querySelector('[data-screen="review"] [data-import-review-kind="source-only"]')`, 'source-reviewed-restart-review');
    const crossBookEmptyResult = await commitPreparedSourceImport(renderer);
    requireJourney(
      crossBookEmptyResult.bookId === sourceEmptyBookId &&
        crossBookEmptyResult.sourceVersionId !== sourceBoundResult.sourceVersionId,
      'source-empty-cross-book-result',
    );
    const crossBookEmptyKinds = await renderer.evaluate(`Array.from(document.querySelectorAll('.record-navigation button[data-record-kind]'), (button) => button.dataset.recordKind)`);
    requireJourney(
      JSON.stringify(crossBookEmptyKinds) === JSON.stringify(['book', 'source', 'source-import-record']),
      'source-empty-cross-book-zero-manuscript',
    );
    await closeProduct();

    renderer = await launchProduct({ dataRoot: sourceRoot, pickerPath: syntheticBPath, launchScenario: 'source-populated-cross-book-import' });
    await runJourney(
      renderer,
      { sourceSha256: syntheticBSha256, sourceBytes: syntheticBInfo.size, degraded: false },
      { diagnosticScenario: 'source-populated-cross-book' },
    );
    const crossBookPopulatedId = await duringCompletionPhase(
      'source-populated-cross-book',
      'post-completion-identities',
      async () => {
        const identity = await renderer.evaluate(`document.querySelector('[data-screen="book-overview"] .book-overview')?.dataset.bookId`);
        requireJourney(/^[0-9a-f-]{36}$/i.test(identity ?? ''), 'source-populated-cross-book-before');
        return identity;
      },
    );
    const crossBookPopulatedBefore = await duringCompletionPhase(
      'source-populated-cross-book',
      'source-graph',
      async () => {
        const graph = await renderer.evaluate(`Array.from(document.querySelectorAll('.record-navigation button[data-record-kind]'), (button) => ({ kind: button.dataset.recordKind, id: button.dataset.recordId }))`);
        requireJourney(graph.length === 6, 'source-populated-cross-book-before');
        return graph;
      },
    );
    await closeProduct();
    renderer = await launchProduct({ dataRoot: sourceRoot, pickerPath: docx, launchScenario: 'source-populated-cross-book-review' });
    const crossBookPopulatedReview = await prepareSourceImportReview(renderer, {
      ...sample1Expectation,
      targetBookId: crossBookPopulatedId,
      targetManuscriptState: 'populated',
      scenario: 'source-populated-cross-book',
    });
    requireJourney(crossBookPopulatedReview.disposition === 'created', 'source-populated-cross-book-review');
    const crossBookPopulatedResult = await commitPreparedSourceImport(renderer);
    requireJourney(
      crossBookPopulatedResult.bookId === crossBookPopulatedId &&
        crossBookPopulatedResult.sourceVersionId !== sourceBoundResult.sourceVersionId,
      'source-populated-cross-book-result',
    );
    const crossBookPopulatedAfter = await renderer.evaluate(`Array.from(document.querySelectorAll('.record-navigation button[data-record-kind]'), (button) => ({ kind: button.dataset.recordKind, id: button.dataset.recordId }))`);
    requireJourney(
      crossBookPopulatedAfter.length === 8 &&
        crossBookPopulatedBefore.every((before) => crossBookPopulatedAfter.some((after) => after.kind === before.kind && after.id === before.id)) &&
        crossBookPopulatedAfter.filter((record) => record.kind === 'manuscript').length === 1 &&
        crossBookPopulatedAfter.filter((record) => record.kind === 'revision').length === 1 &&
        crossBookPopulatedAfter.filter((record) => record.kind === 'workflow').length === 1 &&
        crossBookPopulatedAfter.filter((record) => record.kind === 'source').length === 2 &&
        crossBookPopulatedAfter.filter((record) => record.kind === 'source-import-record').length === 1,
      'source-populated-cross-book-preserves-manuscript-graph',
    );
    await closeProduct();

    const sourceAfterCommitRoot = await createCanonicalExternalDataRoot(resolve(runRoot, 'source-after-commit-data'), checkoutRoot);
    renderer = await launchProduct({
      dataRoot: sourceAfterCommitRoot,
      pickerPath: docx,
      importControl: 'legacy-result-json-without-receipt',
      launchScenario: 'source-after-commit-import',
    });
    await prepareSourceImportReview(renderer, { ...sample1Expectation, scenario: 'source-after-commit' });
    await commitPreparedSourceImport(renderer, { expectInterruption: true });
    await closeProduct();
    renderer = await launchProduct({ dataRoot: sourceAfterCommitRoot, launchScenario: 'source-after-commit-recovered' });
    await waitFor(renderer, `document.querySelector('[data-screen="imported"]')`, 'source-after-commit-recovered');
    await waitFor(
      renderer,
      `document.documentElement.dataset.ai7ImportCompletionAcknowledged === 'true'`,
      'source-after-commit-recovered-acknowledged',
    );
    await assertRenderer(
      renderer,
      `(() => { const screen = document.querySelector('[data-screen="imported"]'); const kinds = Array.from(screen?.querySelectorAll('.record-navigation button[data-record-kind]') ?? [], (button) => button.dataset.recordKind); return Boolean(screen?.querySelector('[data-import-commit-id]')) && screen.querySelector('[data-view-source-version-id]') && screen.querySelector('[data-view-source-import-record-id]') && JSON.stringify(kinds) === JSON.stringify(['book','source','source-import-record']); })()`,
      'source-after-commit-exact-completion',
    );
    const sourceRecoveredBookId = await renderer.evaluate(`document.querySelector('[data-screen="imported"] .book-overview')?.dataset.bookId`);
    const sourceRecoveredRoute = await renderer.evaluate(`window.ai7.getBookWorkbenchRoute()`);
    requireJourney(
      /^[0-9a-f-]{36}$/i.test(sourceRecoveredBookId ?? '') &&
        sourceRecoveredRoute?.kind === 'book' &&
        sourceRecoveredRoute.bookId === sourceRecoveredBookId,
      'source-after-commit-recovered-exact-route-owned',
    );
    await closeProduct();

    const sourceUncertainRoot = await createCanonicalExternalDataRoot(resolve(runRoot, 'source-uncertain-data'), checkoutRoot);
    renderer = await launchProduct({
      dataRoot: sourceUncertainRoot,
      pickerPath: docx,
      importControl: 'uncertain-reconciliation',
      launchScenario: 'source-uncertain-import',
    });
    await prepareSourceImportReview(renderer, { ...sample1Expectation, scenario: 'source-uncertain' });
    await commitPreparedSourceImport(renderer, { expectInterruption: true });
    await closeProduct();
    renderer = await launchProduct({ dataRoot: sourceUncertainRoot, importControl: 'uncertain-reconciliation', launchScenario: 'source-uncertain-recovered' });
    await waitFor(renderer, `document.querySelector('[data-screen="import-uncertain"]')`, 'source-uncertain-recovered');
    await assertRenderer(
      renderer,
      `(() => { const screen = document.querySelector('[data-screen="import-uncertain"]'); const labels = Array.from(screen?.querySelectorAll('button') ?? [], (button) => button.textContent); return screen?.textContent.includes('导入提交结果待确认') && screen.textContent.includes('COMMIT_PROOF_INCONCLUSIVE') && !labels.some((label) => ['继续导入','放弃','查看导入详情','新建图书并导入来源材料','导入来源材料到所选图书','取消导入'].includes(label)); })()`,
      'source-uncertain-no-retry-cancel-commit',
    );
    await closeProduct();

    const reimportRoot = await createCanonicalExternalDataRoot(resolve(runRoot, 'manuscript-reimport-data'), checkoutRoot);
    renderer = await launchProduct({ dataRoot: reimportRoot, pickerPath: syntheticAPath, launchScenario: 'reimport-initial' });
    const {
      bookId: reimportBookId,
      lineageSourceVersionId: initialLineageSourceVersionId,
    } = await importInitialManuscriptForReimport(
      renderer,
      syntheticASha256,
      syntheticAInfo.size,
      'reimport',
    );
    await duringCompletionPhase(
      'reimport',
      'reimport-initial-edit',
      () => createDurableJournalEdit(renderer),
    );
    const savedWorkingDigest = await renderer.evaluate(`${CAPTURE_JOURNAL_EDIT}.then(saved => saved?.workingDigest)`);
    requireJourney(/^[a-f0-9]{64}$/.test(savedWorkingDigest ?? ''), 'reimport-dirty-saved-digest');
    await closeProduct();

    renderer = await launchProduct({ dataRoot: reimportRoot, pickerPath: syntheticCPath, launchScenario: 'reimport-verified-changed' });
    await prepareManuscriptReimportReview(renderer, {
      targetBookId: reimportBookId,
      lineageStatus: 'verified',
      lineageSourceVersionId: initialLineageSourceVersionId,
      expectedReuseSourceVersionId: null,
      changed: true,
      dirtyCheckpoint: true,
      scenario: 'reimport-verified-changed',
    });
    await assertRenderer(renderer, `Array.from(document.querySelectorAll('[data-import-review-kind="reimport"] dt')).find(label => label.textContent === '当前固定点修订版摘要')?.nextElementSibling?.textContent === ${JSON.stringify(savedWorkingDigest)}`, 'reimport-compares-durably-saved-edit');
    await closeProduct();
    renderer = await launchProduct({ dataRoot: reimportRoot, launchScenario: 'reimport-reviewed-restart' });
    await waitFor(renderer, `document.querySelector('[data-screen="import-recovery"]')`, 'reimport-reviewed-restart');
    await assertRenderer(
      renderer,
      `(() => { const recovery = document.querySelector('[data-screen="import-recovery"]'); return recovery?.textContent.includes('重新导入主稿件') && recovery.textContent.includes(${JSON.stringify(reimportBookId)}) && Array.from(recovery.querySelectorAll('button')).some((button) => button.textContent === '继续导入'); })()`,
      'reimport-reviewed-restart-summary',
    );
    await clickExactButton(renderer, '继续导入', 'reimport-reviewed-restart-continue');
    await waitFor(renderer, `document.querySelector('[data-screen="review"] [data-import-review-kind="reimport"]')`, 'reimport-reviewed-restart-review');
    const verifiedChanged = await resolveAndCommitManuscriptReimport(renderer, {
      changed: true,
      lineageStatus: 'verified',
      expectedRevisionCount: 3,
      expectedRecordCount: 1,
      expectedGroupVerbs: ['rewrite'],
      scenario: 'reimport-verified-changed',
    });
    await closeProduct();

    renderer = await launchProduct({ dataRoot: reimportRoot, pickerPath: syntheticCPath, launchScenario: 'reimport-verified-no-change' });
    await prepareManuscriptReimportReview(renderer, {
      targetBookId: reimportBookId,
      lineageStatus: 'verified',
      lineageSourceVersionId: verifiedChanged.sourceVersionId,
      expectedReuseSourceVersionId: verifiedChanged.sourceVersionId,
      changed: false,
      scenario: 'reimport-verified-no-change',
    });
    await resolveAndCommitManuscriptReimport(renderer, {
      changed: false,
      lineageStatus: 'verified',
      expectedRevisionCount: 3,
      expectedRecordCount: 2,
      scenario: 'reimport-verified-no-change',
    });
    await closeProduct();

    renderer = await launchProduct({ dataRoot: reimportRoot, pickerPath: syntheticAPath, launchScenario: 'reimport-unconfirmed-changed' });
    await prepareManuscriptReimportReview(renderer, {
      targetBookId: reimportBookId,
      lineageStatus: 'unconfirmed',
      expectedReuseSourceVersionId: initialLineageSourceVersionId,
      changed: true,
      scenario: 'reimport-unconfirmed-changed',
    });
    await resolveAndCommitManuscriptReimport(renderer, {
      changed: true,
      lineageStatus: 'unconfirmed',
      expectedRevisionCount: 4,
      expectedRecordCount: 3,
      scenario: 'reimport-unconfirmed-changed',
    });
    await closeProduct();

    renderer = await launchProduct({ dataRoot: reimportRoot, pickerPath: syntheticBPath, launchScenario: 'reimport-unconfirmed-no-change' });
    await prepareManuscriptReimportReview(renderer, {
      targetBookId: reimportBookId,
      lineageStatus: 'unconfirmed',
      expectedReuseSourceVersionId: null,
      changed: false,
      scenario: 'reimport-unconfirmed-no-change',
    });
    const unconfirmedNoChange = await resolveAndCommitManuscriptReimport(renderer, {
      changed: false,
      lineageStatus: 'unconfirmed',
      expectedRevisionCount: 4,
      expectedRecordCount: 4,
      scenario: 'reimport-unconfirmed-no-change',
    });
    await closeProduct();

    renderer = await launchProduct({ dataRoot: reimportRoot, pickerPath: syntheticBPath, launchScenario: 'reimport-no-change-lineage' });
    await prepareManuscriptReimportReview(renderer, {
      targetBookId: reimportBookId,
      lineageStatus: 'verified',
      lineageSourceVersionId: unconfirmedNoChange.sourceVersionId,
      expectedReuseSourceVersionId: unconfirmedNoChange.sourceVersionId,
      changed: false,
      scenario: 'reimport-no-change-lineage',
    });
    await resolveAndCommitManuscriptReimport(renderer, {
      changed: false,
      lineageStatus: 'verified',
      expectedRevisionCount: 4,
      expectedRecordCount: 5,
      scenario: 'reimport-no-change-lineage',
    });
    await closeProduct();
    renderer = await launchProduct({ dataRoot: reimportRoot, launchScenario: 'reimport-no-change-lineage-restart' });
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'reimport-no-change-lineage-restart');
    await assertRenderer(
      renderer,
      `(() => { const book = document.querySelector('[data-screen="landing"] [data-book-id=${JSON.stringify(reimportBookId)}]'); if (!book) return false; book.click(); return true; })()`,
      'reimport-no-change-lineage-restart-open',
    );
    // Synchronized delta with Issue #405: the Book route enters the manuscript now (V2-UX-RET-002),
    // and 工作概览 is reached back through the manuscript's 资料与记录 group (V2-UX-IA-012).
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(reimportBookId)}]')`, 'reimport-no-change-lineage-restart-manuscript');
    await sidebarNavigate(renderer, SIDEBAR.section('overview'), 'reimport-no-change-lineage-restart-to-overview');
    await waitFor(renderer, `document.querySelector('[data-screen="book-overview"]')`, 'reimport-no-change-lineage-restart-overview');
    await assertRenderer(
      renderer,
      `(() => { const overview = document.querySelector('[data-screen="book-overview"]'); const history = overview?.querySelectorAll('[data-record-kind="revision"], [data-record-kind="source-import-record"], [data-record-kind="manuscript-reimport-record"]') ?? []; return history.length === 8 && Boolean(overview.querySelector('[data-book-history-previous]')) && !overview.querySelector('[data-book-history-next]'); })()`,
      'reimport-no-change-lineage-restart-records',
    );
    const latestHistoryIds = await renderer.evaluate(`Array.from(document.querySelectorAll('[data-screen="book-overview"] [data-record-kind="revision"], [data-screen="book-overview"] [data-record-kind="source-import-record"], [data-screen="book-overview"] [data-record-kind="manuscript-reimport-record"]'), (button) => button.dataset.recordId)`);
    await assertRenderer(renderer, `(() => { const older = document.querySelector('[data-book-history-previous]'); if (!older) return false; older.click(); return true; })()`, 'reimport-history-older');
    await waitFor(renderer, `document.querySelector('[data-screen="book-overview"] [data-book-history-next]')`, 'reimport-history-older-page');
    await assertRenderer(
      renderer,
      `(() => { const history = Array.from(document.querySelectorAll('[data-screen="book-overview"] [data-record-kind="revision"], [data-screen="book-overview"] [data-record-kind="source-import-record"], [data-screen="book-overview"] [data-record-kind="manuscript-reimport-record"]')); const prior = new Set(${JSON.stringify(latestHistoryIds)}); return history.length > 0 && history.length <= 8 && history.every((button) => !prior.has(button.dataset.recordId)); })()`,
      'reimport-history-page-replaces',
    );
    await assertRenderer(renderer, `(() => { const newer = document.querySelector('[data-book-history-next]'); if (!newer) return false; newer.click(); return true; })()`, 'reimport-history-newer');
    await waitFor(renderer, `document.querySelector('[data-screen="book-overview"] [data-book-history-previous]') && !document.querySelector('[data-screen="book-overview"] [data-book-history-next]')`, 'reimport-history-roundtrip');
    await assertRenderer(
      renderer,
      `JSON.stringify(Array.from(document.querySelectorAll('[data-screen="book-overview"] [data-record-kind="revision"], [data-screen="book-overview"] [data-record-kind="source-import-record"], [data-screen="book-overview"] [data-record-kind="manuscript-reimport-record"]'), (button) => button.dataset.recordId)) === ${JSON.stringify(JSON.stringify(latestHistoryIds))}`,
      'reimport-history-roundtrip-exact-ids',
    );
    await closeProduct();

    // Issue #1682 (11.1, N.10): 导入新版本… and the question a dropped file asks, on the populated Book the re-import scenarios
    // above made. The file is the composed `reimport-changed.docx`. A launch's scripted picker answers once, so each entry that
    // opens it has a launch of its own; every stage ends with 取消导入, and the startup read then shows no draft. The stages read
    // only the import page's two prepare buttons, never its target choice.
    const entryButtonIo = () => ({ renderer, waitFor, assertRenderer });
    const openEntryBook = async (name, section) => {
      const book = `[data-screen="landing"] button[data-book-id=${JSON.stringify(reimportBookId)}]`;
      await waitFor(renderer, `document.querySelector(${JSON.stringify(book)})`, `${name}-landing`);
      if (!await renderer.evaluate(reachable(book))) await tabTo(entryButtonIo(), book, `${name}-library-book`);
      await pressReachable(entryButtonIo(), book, `${name}-open`);
      await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(reimportBookId)}]')`, `${name}-manuscript`);
      if (section !== 'overview') return;
      await sidebarNavigate(renderer, SIDEBAR.section('overview'), `${name}-to-overview`);
      await waitFor(renderer, `document.querySelector('[data-screen="book-overview"] .book-overview[data-book-id=${JSON.stringify(reimportBookId)}]')`, `${name}-overview`);
    };
    at('new-version-overview-entry');
    renderer = await launchProduct({ dataRoot: reimportRoot, pickerPath: syntheticCPath, launchScenario: 'new-version-overview-entry' });
    await openEntryBook('new-version-overview-entry', 'overview');
    await pressReachable(entryButtonIo(), '[data-screen="book-overview"] [data-import-new-version="overview"]', 'new-version-overview-entry-press');
    await waitFor(renderer, `document.querySelector('[data-prepare-manuscript-reimport]')`, 'new-version-technical-page');
    if (await renderer.evaluate(`document.documentElement.dataset.technicalLayerVisible==='true'`)) {
      const disclosure = 'body > [data-technical-collection] > summary';
      await waitFor(renderer, `document.querySelector('[data-technical-collection]')?.open===false`, 'new-version-technical-initially-closed');
      for (const [open, label] of [[true, 'expanded'], [false, 'collapsed']]) {
        await tabTo(entryButtonIo(), disclosure, `new-version-technical-${label}-focus`);
        await pressReachable(entryButtonIo(), disclosure, `new-version-technical-${label}-press`);
        await waitFor(renderer, `document.querySelector('[data-technical-collection]')?.open===${open}`, `new-version-technical-${label}-state`);
        await tabTo(entryButtonIo(), '#screen button', `new-version-technical-${label}-cancel`, '取消导入');
        await assertRenderer(renderer, reachable('#screen button', '取消导入'), `new-version-technical-${label}-cancel-hit`);
      }
    } else {
      await assertRenderer(renderer, `!document.querySelector('[data-technical-collection], [data-technical-layer="true"]')`, 'new-version-ordinary-no-technical-disclosure');
    }
    await cancelImportPage(entryButtonIo(), 'update', reimportBookId, 'new-version-overview-entry');
    await closeProduct();

    at('new-version-menu-entry');
    for (const how of ['pointer', 'keyboard']) {
      const name = `new-version-menu-entry-${how}`;
      renderer = await launchProduct({ dataRoot: reimportRoot, pickerPath: syntheticCPath, launchScenario: name });
      await openEntryBook(name, 'manuscript');
      await newVersionFromSaveMenu(entryButtonIo(), how, reimportBookId, name);
      await closeProduct();
    }

    renderer = await launchProduct({ dataRoot: reimportRoot, launchScenario: 'new-version-drop-question' });
    const longDropPath = resolve(runRoot, 'public-sample-import-question-with-a-long-filename-that-wraps-across-the-question-heading.docx');
    await copyFile(syntheticCPath, longDropPath);
    const dropQuestionStage = async (stage, section, root) => {
      const io = entryButtonIo();
      // The question, nothing staged before an answer, 取消, then 更新稿件 and 存为来源材料 each on a drop of its own.
      await openEntryBook(stage, section);
      await holdEarlierNotice(io, stage);
      await dropFile(io, longDropPath, root, stage);
      await questionOffers(io, ['update', 'source', 'cancel'], stage);
      await questionOutlastsNotice(io, stage);
      await noImportDraft(io, `${stage}-unanswered`);
      await answer(io, 'cancel', `${stage}-cancel`);
      await waitFor(renderer, `document.querySelector('[data-import-question]') === null`, `${stage}-cancel-closed`);
      await noImportDraft(io, `${stage}-cancelled`);
      for (const kind of ['update', 'source']) {
        // The page the answer opened is cancelled to 书库, so the Book is opened again for the next drop.
        if (kind === 'source') await openEntryBook(`${stage}-${kind}`, section);
        await dropFile(io, syntheticCPath, root, `${stage}-${kind}`);
        await questionOffers(io, ['update', 'source', 'cancel'], `${stage}-${kind}`);
        await answer(io, kind, `${stage}-${kind}`);
        await cancelImportPage(io, kind, reimportBookId, `${stage}-${kind}`);
      }
    };
    at('drop-question-overview');
    await dropQuestionStage('drop-question-overview', 'overview', '[data-screen="book-overview"] .book-overview');
    at('drop-question-editor');
    await dropQuestionStage('drop-question-editor', 'manuscript', '.editor-shell');
    await closeProduct();

    const reimportDegradedRoot = await createCanonicalExternalDataRoot(
      resolve(runRoot, 'reimport-degraded-data'),
      checkoutRoot,
    );
    renderer = await launchProduct({ dataRoot: reimportDegradedRoot, pickerPath: syntheticAPath, launchScenario: 'reimport-degraded-initial' });
    const reimportDegradedInitial = await importInitialManuscriptForReimport(
      renderer,
      syntheticASha256,
      syntheticAInfo.size,
      'reimport-degraded',
    );
    await closeProduct();
    // ADR 0086: sample1 is clean now, so the degraded reimport stages the composed field-and-footnote input.
    renderer = await launchProduct({ dataRoot: reimportDegradedRoot, pickerPath: composedDegradedPath, launchScenario: 'reimport-degraded-review' });
    await prepareManuscriptReimportReview(renderer, {
      targetBookId: reimportDegradedInitial.bookId,
      lineageStatus: 'unconfirmed',
      expectedReuseSourceVersionId: null,
      changed: true,
      degraded: true,
      scenario: 'reimport-degraded',
    });
    await closeProduct();
    renderer = await launchProduct({ dataRoot: reimportDegradedRoot, launchScenario: 'reimport-degraded-restart-required' });
    await waitFor(renderer, `document.querySelector('[data-screen="import-recovery"]')`, 'reimport-degraded-restart-required');
    await clickExactButton(renderer, '继续导入', 'reimport-degraded-restart-required-continue');
    await waitFor(renderer, `document.querySelector('[data-accept-reimport-degradation]')`, 'reimport-degraded-required-restored');
    await assertRenderer(renderer, `(() => { const review = document.querySelector('[data-import-review-kind="reimport"]'); const values = Object.fromEntries(Array.from(review?.querySelectorAll('dt') ?? [], (label) => [label.textContent, label.nextElementSibling?.textContent])); return /^[0-9a-f-]{36}$/i.test(values['当前固定点修订版 ID'] ?? '') && /^[0-9a-f]{64}$/.test(values['当前固定点修订版摘要'] ?? '') && review?.querySelector('[data-reimport-source-sha256]')?.dataset.reimportSourceSha256 === ${JSON.stringify(composedDegradedSha256)} && review.querySelector('[data-reimport-source-sha256]').dataset.reimportSourceBytes === ${JSON.stringify(String(composedDegradedInfo.size))}; })()`, 'reimport-degraded-restart-exact-authorities');
    // Acceptance now belongs to the final submission, after every comparison row is chosen.
    await assertRenderer(renderer, `document.querySelector('[data-accept-reimport-degradation]')?.disabled === true`, 'reimport-degraded-awaits-choices');
    await resolveAndCommitManuscriptReimport(renderer, {
      changed: true,
      lineageStatus: 'unconfirmed',
      expectedRevisionCount: 2,
      expectedRecordCount: 1,
      degraded: true,
      scenario: 'reimport-degraded',
    });
    await closeProduct();

    const reimportPagedRoot = await createCanonicalExternalDataRoot(
      resolve(runRoot, 'reimport-paged-data'),
      checkoutRoot,
    );
    renderer = await launchProduct({ dataRoot: reimportPagedRoot, pickerPath: syntheticPagedBasePath, launchScenario: 'reimport-paged-initial' });
    const reimportPagedInitial = await importInitialManuscriptForReimport(
      renderer,
      syntheticPagedBaseSha256,
      syntheticPagedBaseInfo.size,
      'reimport-paged',
    );
    await duringCompletionPhase(
      'reimport-paged',
      'reimport-initial-edit',
      () => createDurableJournalEdit(renderer),
    );
    const initialPagedIdentities = await duringCompletionPhase(
      'reimport-paged',
      'editor-scan',
      async () => {
        const identities = await collectEditorBlockIdentities(renderer, 'reimport-paged-initial', false);
        requireJourney(Object.keys(identities).length === 260, 'reimport-paged-initial-identities');
        return identities;
      },
    );
    await closeProduct();
    renderer = await launchProduct({ dataRoot: reimportPagedRoot, pickerPath: syntheticPagedChangedPath, launchScenario: 'reimport-paged-review' });
    await prepareManuscriptReimportReview(renderer, {
      targetBookId: reimportPagedInitial.bookId,
      lineageStatus: 'unconfirmed',
      expectedReuseSourceVersionId: null,
      changed: true,
      dirtyCheckpoint: true,
      cancelPreparationOnce: true,
      scenario: 'reimport-paged',
    });
    await assertBoundedReimportPageReplacement(renderer, 'reimport-paged');
    await resolvePagedIdentityConsequences(renderer, 'reimport-paged');
    const reimportPagedCommit = await resolveAndCommitManuscriptReimport(renderer, {
      changed: true,
      lineageStatus: 'unconfirmed',
      expectedRevisionCount: 3,
      expectedRecordCount: 1,
      cancelCommitOnce: true,
      verbs: { [PAGED_MERGE_ROW]: 'merge', [PAGED_SPLIT_ROW]: 'split' },
      expectedGroupVerbs: Array.from({ length: 18 }, (_, index) =>
        index === 1 ? 'delete' : index + 1 === PAGED_MERGE_ROW ? 'merge' : index + 1 === PAGED_SPLIT_ROW ? 'split' : 'rewrite'),
      scenario: 'reimport-paged',
    });
    const resultingPagedIdentities = await collectEditorBlockIdentities(renderer, 'reimport-paged-result');
    const initialPagedIdentitySet = new Set(Object.values(initialPagedIdentities));
    const resultingPagedIdentitySet = new Set(Object.values(resultingPagedIdentities));
    const keptIdentity = (label) => resultingPagedIdentities[`有界内容块 ${label}`] === initialPagedIdentities[`有界内容块 ${label}`];
    const retiredIdentity = (label) => resultingPagedIdentities[`有界内容块 ${label}`] === undefined &&
      !resultingPagedIdentitySet.has(initialPagedIdentities[`有界内容块 ${label}`]);
    requireJourney(
      Object.keys(resultingPagedIdentities).length === 260 &&
        // The moved paragraph stood in no row and kept its identity.
        keptIdentity('035') &&
        // 改写与新增 carried the first row's identities in order — 001 to 001, 002's to the added paragraph — and
        // the paragraph after them is new.
        keptIdentity('001') &&
        resultingPagedIdentities['明确新增内容块'] === initialPagedIdentities['有界内容块 002'] &&
        !initialPagedIdentitySet.has(resultingPagedIdentities['有界内容块 002（已编辑）']) &&
        // 删除 retired the dropped paragraph; each paragraph rewritten in place kept its identity.
        retiredIdentity('030') &&
        PAGED_REWRITTEN_LABELS.every(keptIdentity) &&
        // 并入 carried the first merged paragraph's identity; 拆分 carried the paragraph's to its first part.
        keptIdentity('150') && retiredIdentity('151') &&
        keptIdentity('200') && !initialPagedIdentitySet.has(resultingPagedIdentities['拆分后半']),
      'reimport-paged-identity-consequences',
    );
    await closeProduct();
    renderer = await launchProduct({ dataRoot: reimportPagedRoot, launchScenario: 'reimport-paged-replay' });
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'reimport-paged-replay-restart');
    const invalidReplayInput = {
      ...reimportPagedCommit.replayInput,
      reviewDigest: `${reimportPagedCommit.replayInput.reviewDigest.startsWith('0') ? '1' : '0'}${reimportPagedCommit.replayInput.reviewDigest.slice(1)}`,
    };
    const invalidReplay = await renderer.evaluate(`window.ai7.commitManuscriptReimport(${JSON.stringify(invalidReplayInput)}).then(()=>({accepted:true}),error=>({accepted:false,code:error?.code}))`);
    requireJourney(
      invalidReplay?.accepted === false && invalidReplay.code === 'COMMIT_REPLAY_INVALID' &&
        (await renderer.evaluate(`window.ai7.getBookWorkbenchRoute()`)) === null,
      'reimport-paged-invalid-replay-left-route-and-cache-unchanged',
    );
    let replayJob = await renderer.evaluate(`window.ai7.commitManuscriptReimport(${JSON.stringify(reimportPagedCommit.replayInput)})`);
    requireJourney(replayJob?.kind === 'reimport-commit' && replayJob.state === 'queued' &&
      replayJob.progress.completed === 0 && replayJob.progress.total > 0,
    'reimport-paged-cache-miss-replay-queued');
    let replayProgress = replayJob.progress.completed;
    while (replayJob.state === 'queued' || replayJob.state === 'running') {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 25));
      replayJob = await renderer.evaluate(`window.ai7.pollServiceJob({ jobId: ${JSON.stringify(replayJob.jobId)} })`);
      requireJourney(replayJob.progress.completed >= replayProgress &&
        replayJob.progress.completed <= replayJob.progress.total,
      'reimport-paged-cache-miss-replay-monotonic');
      replayProgress = replayJob.progress.completed;
    }
    requireJourney(replayJob.state === 'completed' && replayJob.progress.completed === replayJob.progress.total &&
      replayJob.result?.reimportRecordId === reimportPagedCommit.reimportRecordId,
    'reimport-paged-cache-miss-replay-exact-receipt');
    for (let replay = 0; replay < 35; replay += 1) {
      const immediate = await renderer.evaluate(`window.ai7.commitManuscriptReimport(${JSON.stringify(reimportPagedCommit.replayInput)})`);
      requireJourney(immediate?.kind === 'reimport-commit' && immediate.state === 'completed' &&
        immediate.progress.completed === 1 && immediate.progress.total === 1 &&
        immediate.result?.reimportRecordId === reimportPagedCommit.reimportRecordId,
      `reimport-paged-cache-hit-replay-${replay}`);
    }
    await closeProduct();

    const reimportRepeatedRoot = await createCanonicalExternalDataRoot(
      resolve(runRoot, 'reimport-repeated-data'),
      checkoutRoot,
    );
    renderer = await launchProduct({ dataRoot: reimportRepeatedRoot, pickerPath: syntheticRepeatedBasePath, launchScenario: 'reimport-repeated-initial' });
    const reimportRepeatedInitial = await importInitialManuscriptForReimport(
      renderer,
      syntheticRepeatedBaseSha256,
      syntheticRepeatedBaseInfo.size,
      'reimport-repeated',
    );
    await duringCompletionPhase(
      'reimport-repeated',
      'reimport-initial-edit',
      () => createDurableJournalEdit(renderer),
    );
    await closeProduct();
    renderer = await launchProduct({ dataRoot: reimportRepeatedRoot, pickerPath: syntheticRepeatedChangedPath, launchScenario: 'reimport-repeated-review' });
    await prepareManuscriptReimportReview(renderer, {
      targetBookId: reimportRepeatedInitial.bookId,
      lineageStatus: 'unconfirmed',
      expectedReuseSourceVersionId: null,
      changed: true,
      dirtyCheckpoint: true,
      cancelPreparationOnce: true,
      scenario: 'reimport-repeated',
    });
    await assertRenderer(
      renderer,
      `(() => { const review = document.querySelector('[data-import-review-kind="reimport"]'); const page = review?.querySelector('[data-reimport-mappings="ready"]'); const rows = page?.querySelectorAll('article.reimport-group') ?? []; const row = rows[0]; const verbs = Array.from(row?.querySelectorAll('[data-reimport-verb-choice]') ?? [], (choice) => choice.dataset.reimportVerbChoice); const excerpts = (side) => row?.querySelectorAll('[data-reimport-side="' + side + '"] [data-reimport-excerpt-position]').length ?? 0; return review?.textContent.includes('1 处变化 · 1 处待你确定 · 0 段完全一致') && Number(page?.dataset.reimportPageItemCount) === 1 && rows.length === 1 && row.dataset.reimportGroupShape === '260:261' && JSON.stringify(verbs) === '["rewrite","delete"]' && excerpts('当前') === 3 && excerpts('新文件') === 3 && row.textContent.includes('另有 257 段') && row.textContent.includes('另有 258 段'); })()`,
      'reimport-repeated-cooperative-one-bounded-row',
    );
    await closeProduct();

    const reimportAmbiguousRoot = await createCanonicalExternalDataRoot(
      resolve(runRoot, 'reimport-ambiguous-data'),
      checkoutRoot,
    );
    renderer = await launchProduct({ dataRoot: reimportAmbiguousRoot, pickerPath: syntheticAmbiguousBasePath, launchScenario: 'reimport-ambiguous-initial' });
    const reimportAmbiguousInitial = await importInitialManuscriptForReimport(
      renderer,
      syntheticAmbiguousBaseSha256,
      syntheticAmbiguousBaseInfo.size,
      'reimport-ambiguous',
    );
    const initialAmbiguousIdentities = await duringCompletionPhase(
      'reimport-ambiguous',
      'editor-scan',
      () => collectEditorBlockIdentitySequence(renderer, 'reimport-ambiguous-initial'),
    );
    await closeProduct();
    renderer = await launchProduct({ dataRoot: reimportAmbiguousRoot, pickerPath: syntheticAmbiguousReimportPath, launchScenario: 'reimport-ambiguous-review' });
    await prepareManuscriptReimportReview(renderer, {
      targetBookId: reimportAmbiguousInitial.bookId,
      lineageStatus: 'unconfirmed',
      expectedReuseSourceVersionId: null,
      changed: true,
      scenario: 'reimport-ambiguous',
    });
    await resolveAmbiguousIdentitiesAsNoChange(renderer, initialAmbiguousIdentities, 'reimport-ambiguous');
    await resolveAndCommitManuscriptReimport(renderer, {
      changed: false,
      lineageStatus: 'unconfirmed',
      expectedRevisionCount: 1,
      expectedRecordCount: 1,
      expectedGroupVerbs: ['rewrite'],
      scenario: 'reimport-ambiguous',
    });
    const resultingAmbiguousIdentities = await collectEditorBlockIdentitySequence(renderer, 'reimport-ambiguous-result');
    requireJourney(
      JSON.stringify(resultingAmbiguousIdentities) === JSON.stringify(initialAmbiguousIdentities),
      'reimport-ambiguous-no-empty-revision-and-identities-preserved',
    );
    await closeProduct();

    let reimportTamperRejected = false;
    let reimportTamperProductCarrierAttached = false;
    try {
      renderer = await launchProduct({
        dataRoot: reimportPagedRoot,
        importControl: 'tamper-reimport-proof-before-validation',
        launchScenario: 'reimport-tamper-proof',
      });
      reimportTamperProductCarrierAttached = true;
      await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady === 'true'`, 'reimport-tamper-must-not-start');
    } catch (error) {
      if (
        isBrowserLaunchTimeout(error) ||
        reimportTamperProductCarrierAttached ||
        error !== BROWSER_DISCONNECTED
      ) {
        throw error;
      }
      browser = undefined;
      reimportTamperRejected = true;
    }
    await closeOwnedBrowser();
    requireJourney(reimportTamperRejected, 'reimport-tamper-startup-fail-closed');

    const reimportBeforeCommitRoot = await createCanonicalExternalDataRoot(
      resolve(runRoot, 'reimport-before-commit-data'),
      checkoutRoot,
    );
    renderer = await launchProduct({ dataRoot: reimportBeforeCommitRoot, pickerPath: syntheticAPath, launchScenario: 'reimport-before-commit-initial' });
    const reimportBeforeCommitInitial = await importInitialManuscriptForReimport(
      renderer,
      syntheticASha256,
      syntheticAInfo.size,
      'reimport-before-commit',
    );
    await closeProduct();
    renderer = await launchProduct({
      dataRoot: reimportBeforeCommitRoot,
      pickerPath: syntheticCPath,
      importControl: 'before-commit',
      launchScenario: 'reimport-before-commit-interruption',
    });
    await prepareManuscriptReimportReview(renderer, {
      targetBookId: reimportBeforeCommitInitial.bookId,
      lineageStatus: 'unconfirmed',
      expectedReuseSourceVersionId: null,
      changed: true,
      scenario: 'reimport-before-commit',
    });
    await resolveAndCommitManuscriptReimport(renderer, {
      changed: true,
      lineageStatus: 'unconfirmed',
      expectedRevisionCount: 2,
      expectedRecordCount: 1,
      scenario: 'reimport-before-commit',
      expectInterruption: true,
    });
    await closeProduct();
    renderer = await launchProduct({ dataRoot: reimportBeforeCommitRoot, launchScenario: 'reimport-before-commit-recovery' });
    await waitFor(renderer, `document.querySelector('[data-screen="import-recovery"]')`, 'reimport-before-commit-recovery');
    await assertRenderer(
      renderer,
      `(() => { const recovery = document.querySelector('[data-screen="import-recovery"]'); const labels = Array.from(recovery?.querySelectorAll('button') ?? [], (button) => button.textContent); return recovery?.textContent.includes('重新导入主稿件') && recovery.textContent.includes('已持久化提交尝试，尚未证明提交') && labels.includes('继续导入'); })()`,
      'reimport-before-commit-proven-uncommitted',
    );
    await clickExactButton(renderer, '继续导入', 'reimport-before-commit-continue');
    await waitFor(renderer, `document.querySelector('[data-screen="review"] [data-import-review-kind="reimport"]')`, 'reimport-before-commit-review');
    await resolveAndCommitManuscriptReimport(renderer, {
      changed: true,
      lineageStatus: 'unconfirmed',
      expectedRevisionCount: 2,
      expectedRecordCount: 1,
      scenario: 'reimport-before-commit-retry',
    });
    await closeProduct();

    const reimportAfterCommitRoot = await createCanonicalExternalDataRoot(
      resolve(runRoot, 'reimport-after-commit-data'),
      checkoutRoot,
    );
    renderer = await launchProduct({ dataRoot: reimportAfterCommitRoot, pickerPath: syntheticAPath, launchScenario: 'reimport-after-commit-initial' });
    const reimportAfterCommitInitial = await importInitialManuscriptForReimport(
      renderer,
      syntheticASha256,
      syntheticAInfo.size,
      'reimport-after-commit',
    );
    await closeProduct();
    renderer = await launchProduct({
      dataRoot: reimportAfterCommitRoot,
      pickerPath: syntheticCPath,
      importControl: 'legacy-result-json-without-receipt',
      launchScenario: 'reimport-after-commit-interruption',
    });
    await prepareManuscriptReimportReview(renderer, {
      targetBookId: reimportAfterCommitInitial.bookId,
      lineageStatus: 'unconfirmed',
      expectedReuseSourceVersionId: null,
      changed: true,
      scenario: 'reimport-after-commit',
    });
    await resolveAndCommitManuscriptReimport(renderer, {
      changed: true,
      lineageStatus: 'unconfirmed',
      expectedRevisionCount: 2,
      expectedRecordCount: 1,
      scenario: 'reimport-after-commit',
      expectInterruption: true,
    });
    await closeProduct();
    renderer = await launchProduct({ dataRoot: reimportAfterCommitRoot, launchScenario: 'reimport-after-commit-recovery' });
    await assertCommittedManuscriptReimport(renderer, {
      changed: true,
      lineageStatus: 'unconfirmed',
      expectedRevisionCount: 2,
      expectedRecordCount: 1,
      scenario: 'reimport-after-commit-recovered',
    });
    await closeProduct();

    const reimportUncertainRoot = await createCanonicalExternalDataRoot(
      resolve(runRoot, 'reimport-uncertain-data'),
      checkoutRoot,
    );
    renderer = await launchProduct({ dataRoot: reimportUncertainRoot, pickerPath: syntheticAPath, launchScenario: 'reimport-uncertain-initial' });
    const reimportUncertainInitial = await importInitialManuscriptForReimport(
      renderer,
      syntheticASha256,
      syntheticAInfo.size,
      'reimport-uncertain',
    );
    await closeProduct();
    renderer = await launchProduct({
      dataRoot: reimportUncertainRoot,
      pickerPath: syntheticCPath,
      importControl: 'uncertain-reconciliation',
      launchScenario: 'reimport-uncertain-interruption',
    });
    await prepareManuscriptReimportReview(renderer, {
      targetBookId: reimportUncertainInitial.bookId,
      lineageStatus: 'unconfirmed',
      expectedReuseSourceVersionId: null,
      changed: true,
      scenario: 'reimport-uncertain',
    });
    await resolveAndCommitManuscriptReimport(renderer, {
      changed: true,
      lineageStatus: 'unconfirmed',
      expectedRevisionCount: 2,
      expectedRecordCount: 1,
      scenario: 'reimport-uncertain',
      expectInterruption: true,
    });
    await closeProduct();
    renderer = await launchProduct({ dataRoot: reimportUncertainRoot, importControl: 'uncertain-reconciliation', launchScenario: 'reimport-uncertain-recovery' });
    await waitFor(renderer, `document.querySelector('[data-screen="import-uncertain"]')`, 'reimport-uncertain-recovered');
    await assertRenderer(
      renderer,
      `(() => { const screen = document.querySelector('[data-screen="import-uncertain"]'); const labels = Array.from(screen?.querySelectorAll('button') ?? [], (button) => button.textContent); return screen?.textContent.includes('导入提交结果待确认') && screen.textContent.includes('COMMIT_PROOF_INCONCLUSIVE') && !screen.querySelector('[data-record-kind="manuscript-reimport-record"]') && !labels.some((label) => ['继续导入','放弃','提交稿件重新导入','记录未发现稿件变化','取消导入'].includes(label)); })()`,
      'reimport-uncertain-no-retry-cancel-commit',
    );
    await closeProduct();

    const reimportPathLossRoot = await createCanonicalExternalDataRoot(
      resolve(runRoot, 'reimport-source-path-loss-data'),
      checkoutRoot,
    );
    renderer = await launchProduct({ dataRoot: reimportPathLossRoot, pickerPath: syntheticAPath, launchScenario: 'reimport-path-loss-initial' });
    const reimportPathLossInitial = await importInitialManuscriptForReimport(
      renderer,
      syntheticASha256,
      syntheticAInfo.size,
      'reimport-path-loss',
    );
    await closeProduct();
    const reimportPathLossInputRoot = resolve(runRoot, 'reimport-path-loss-input');
    await mkdir(reimportPathLossInputRoot);
    const reimportPathLossInput = resolve(reimportPathLossInputRoot, 'one-time-reimport.docx');
    await copyFile(syntheticCPath, reimportPathLossInput);
    requireJourney(
      (await realpath(reimportPathLossInput)) === reimportPathLossInput &&
        (await digestFile(reimportPathLossInput)) === syntheticCSha256,
      'reimport-path-loss-input-identity',
    );
    renderer = await launchProduct({ dataRoot: reimportPathLossRoot, pickerPath: reimportPathLossInput, launchScenario: 'reimport-path-loss-review' });
    await prepareManuscriptReimportReview(renderer, {
      targetBookId: reimportPathLossInitial.bookId,
      lineageStatus: 'verified',
      lineageSourceVersionId: reimportPathLossInitial.lineageSourceVersionId,
      expectedReuseSourceVersionId: null,
      changed: true,
      scenario: 'reimport-path-loss',
    });
    const reimportPathLossProof = await manuscriptReimportReviewProof(renderer, 'reimport-path-loss');
    await closeProduct();
    await rm(reimportPathLossInput, { force: true });
    requireJourney(!existsSync(reimportPathLossInput), 'reimport-path-loss-input-removed');
    renderer = await launchProduct({ dataRoot: reimportPathLossRoot, launchScenario: 'reimport-path-loss-recovery' });
    await waitFor(renderer, `document.querySelector('[data-screen="import-recovery"]')`, 'reimport-path-loss-recovery');
    await assertRenderer(
      renderer,
      `(() => { const screen = document.querySelector('[data-screen="import-recovery"]'); const labels = Array.from(screen?.querySelectorAll('button') ?? [], (button) => button.textContent); return screen?.textContent.includes('完整暂存快照') && screen.textContent.includes('原始所选文件已无法访问') && screen.textContent.includes('重新导入主稿件') && labels.includes('继续导入') && labels.includes('放弃') && !labels.includes('重新选择原文件'); })()`,
      'reimport-path-loss-complete-snapshot',
    );
    await clickExactButton(renderer, '继续导入', 'reimport-path-loss-continue');
    await waitFor(renderer, `document.querySelector('[data-screen="review"] [data-import-review-kind="reimport"]')`, 'reimport-path-loss-review-restored');
    const restoredReimportPathLossProof = await manuscriptReimportReviewProof(renderer, 'reimport-path-loss-restored');
    requireJourney(
      JSON.stringify(restoredReimportPathLossProof) === JSON.stringify(reimportPathLossProof),
      'reimport-path-loss-exact-review-restored',
    );
    await assertRenderer(
      renderer,
      `document.querySelector('.recovery-notice')?.textContent.includes('不会从原路径读取或替换暂存内容')`,
      'reimport-path-loss-staged-snapshot-authority',
    );
    await resolveAndCommitManuscriptReimport(renderer, {
      changed: true,
      lineageStatus: 'verified',
      expectedRevisionCount: 2,
      expectedRecordCount: 1,
      scenario: 'reimport-path-loss',
    });
    await closeProduct();

    const reimportReselectionRoot = await createCanonicalExternalDataRoot(
      resolve(runRoot, 'reimport-staged-object-loss-data'),
      checkoutRoot,
    );
    renderer = await launchProduct({ dataRoot: reimportReselectionRoot, pickerPath: syntheticAPath, launchScenario: 'reimport-reselection-initial' });
    const reimportReselectionInitial = await importInitialManuscriptForReimport(
      renderer,
      syntheticASha256,
      syntheticAInfo.size,
      'reimport-reselection',
    );
    await closeProduct();
    renderer = await launchProduct({
      dataRoot: reimportReselectionRoot,
      pickerPath: syntheticCPath,
      importControl: 'before-commit',
      launchScenario: 'reimport-reselection-interruption',
    });
    await prepareManuscriptReimportReview(renderer, {
      targetBookId: reimportReselectionInitial.bookId,
      lineageStatus: 'unconfirmed',
      expectedReuseSourceVersionId: null,
      changed: true,
      scenario: 'reimport-reselection',
    });
    await resolveAndCommitManuscriptReimport(renderer, {
      changed: true,
      lineageStatus: 'unconfirmed',
      expectedRevisionCount: 2,
      expectedRecordCount: 1,
      scenario: 'reimport-reselection',
      expectInterruption: true,
    });
    await closeProduct();
    const lostReimportObject = resolve(
      reimportReselectionRoot,
      'objects',
      'sha256',
      syntheticCSha256.slice(0, 2),
      `${syntheticCSha256}.docx`,
    );
    requireJourney((await lstat(lostReimportObject)).isFile(), 'reimport-reselection-object-before-loss');
    await rm(lostReimportObject, { force: true });
    requireJourney(!existsSync(lostReimportObject), 'reimport-reselection-object-removed');
    renderer = await launchProduct({ dataRoot: reimportReselectionRoot, pickerPath: syntheticBPath, launchScenario: 'reimport-reselection-required' });
    await waitFor(renderer, `document.querySelector('[data-screen="import-recovery"]')`, 'reimport-reselection-required');
    await assertRenderer(
      renderer,
      `(() => { const screen = document.querySelector('[data-screen="import-recovery"]'); const labels = Array.from(screen?.querySelectorAll('button') ?? [], (button) => button.textContent); return screen?.textContent.includes('暂存不完整或损坏') && screen.textContent.includes('已持久化提交尝试，尚未证明提交') && labels.includes('重新选择原文件') && labels.includes('放弃') && !labels.includes('继续导入'); })()`,
      'reimport-reselection-only-safe-actions',
    );
    await clickExactButton(renderer, '重新选择原文件', 'reimport-reselection-mismatch');
    await waitFor(renderer, `document.querySelector('[data-screen="error"]')`, 'reimport-reselection-mismatch-rejected');
    await assertRenderer(
      renderer,
      `document.querySelector('.error-panel')?.textContent.includes('重选文件与原暂存来源身份不一致') && !document.querySelector('[data-screen="editor"]')`,
      'reimport-reselection-mismatch-no-authority-change',
    );
    await closeProduct();
    renderer = await launchProduct({ dataRoot: reimportReselectionRoot, pickerPath: syntheticCPath, launchScenario: 'reimport-reselection-preserved' });
    await waitFor(renderer, `document.querySelector('[data-screen="import-recovery"]')`, 'reimport-reselection-preserved');
    await assertRenderer(
      renderer,
      `(() => { const screen = document.querySelector('[data-screen="import-recovery"]'); const labels = Array.from(screen?.querySelectorAll('button') ?? [], (button) => button.textContent); return screen?.textContent.includes('已持久化提交尝试，尚未证明提交') && labels.includes('重新选择原文件') && !labels.includes('继续导入'); })()`,
      'reimport-reselection-mismatch-recovery-preserved',
    );
    await clickExactButton(renderer, '重新选择原文件', 'reimport-reselection-exact');
    await waitFor(renderer, `document.querySelector('[data-import-target-choices]')`, 'reimport-reselection-target-reset');
    await assertRenderer(
      renderer,
      `(() => { const screen = document.querySelector('[data-import-target-choices]')?.closest('#screen'); const notice = screen?.querySelector('.recovery-notice')?.textContent ?? ''; return Boolean(screen) && !screen.querySelector('input[name="reimport-lineage"]:checked') && !screen.querySelector('input[name="reimport-source-version"]:checked') && !screen.querySelector('[data-commit-manuscript-reimport]') && !screen.querySelector('[data-import-review-kind="reimport"]') && notice.includes('请重新确认全部决定'); })()`,
      'reimport-reselection-old-authority-invalidated',
    );
    await prepareManuscriptReimportReview(renderer, {
      targetBookId: reimportReselectionInitial.bookId,
      lineageStatus: 'unconfirmed',
      expectedReuseSourceVersionId: null,
      changed: true,
      start: 'target',
      scenario: 'reimport-reselection-new-review',
    });
    await resolveAndCommitManuscriptReimport(renderer, {
      changed: true,
      lineageStatus: 'unconfirmed',
      expectedRevisionCount: 2,
      expectedRecordCount: 1,
      scenario: 'reimport-reselection-new-review',
    });
    await closeProduct();

    const continuityRoot = await createCanonicalExternalDataRoot(resolve(runRoot, 'continuity-data'), checkoutRoot);
    const selectedRoot = resolve(runRoot, 'selected-input');
    await mkdir(selectedRoot);
    const selectedCopy = resolve(selectedRoot, 'sample1.docx');
    await copyFile(docx, selectedCopy);
    requireJourney((await realpath(selectedCopy)) === selectedCopy, 'selected-copy-identity');

    renderer = await launchProduct({ dataRoot: continuityRoot, pickerPath: selectedCopy, launchScenario: 'restart-before-review' });
    await waitFor(
      renderer,
      `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]')`,
      'restart-before-review-landing',
    );
    await clickExactButton(renderer, '导入稿件', 'restart-before-review-stage');
    await waitFor(renderer, `document.querySelector('[data-import-target-choices]')`, 'restart-before-review-target');
    await closeProduct();
    await rm(selectedCopy, { force: true });

    renderer = await launchProduct({ dataRoot: continuityRoot, launchScenario: 'path-loss-recovery' });
    await waitFor(
      renderer,
      `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="import-recovery"]')`,
      'path-loss-recovery',
    );
    await assertRenderer(
      renderer,
      `(() => { const screen = document.querySelector('[data-screen="import-recovery"]'); const labels = Array.from(screen?.querySelectorAll('button') ?? [], (button) => button.textContent); return screen?.textContent.includes('完整暂存快照') && screen.textContent.includes('原始所选文件已无法访问') && labels.includes('继续导入') && labels.includes('放弃') && !screen.querySelector('input:checked'); })()`,
      'path-loss-recovery-unselected',
    );
    await clickExactButton(renderer, '继续导入', 'path-loss-continue');
    await waitFor(renderer, `document.querySelector('[data-import-target-choices]')`, 'path-loss-target');
    await assertRenderer(
      renderer,
      `document.querySelector('.recovery-notice')?.textContent.includes('不会从原路径读取或替换暂存内容')`,
      'path-loss-snapshot-disclosure',
    );
    await runJourney(
      renderer,
      { ...sample1Expectation, exerciseEditor: true },
      {
        start: 'target',
        diagnosticReviewLocation: 'continuity-review',
        diagnosticScenario: 'continuity-path-loss',
      },
    );
    await closeProduct();

    renderer = await launchProduct({ dataRoot: continuityRoot, pickerPath: docx, launchScenario: 'continuity-exact-sample' });
    await runJourney(renderer, exactSample1Expectation, {
      diagnosticReviewLocation: 'continuity-review',
      diagnosticScenario: 'continuity-sample1',
    });
    await closeProduct();

    renderer = await launchProduct({ dataRoot: continuityRoot, pickerPath: syntheticAPath, launchScenario: 'continuity-synthetic-a' });
    await runJourney(renderer, syntheticAExpectation, {
      stopAfterAcceptedReview: true,
      diagnosticReviewLocation: 'continuity-review',
    });
    await closeProduct();
    renderer = await launchProduct({ dataRoot: continuityRoot, launchScenario: 'continuity-identity-review-recovery' });
    await waitFor(
      renderer,
      `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="import-recovery"]')`,
      'identity-review-recovery',
    );
    await assertRenderer(
      renderer,
      `(() => { const screen = document.querySelector('[data-screen="import-recovery"]'); return screen?.textContent.includes('导入前复核') && screen.textContent.includes('新建图书（作为不同作品）') && Array.from(screen.querySelectorAll('button')).some((button) => button.textContent === '继续导入'); })()`,
      'identity-review-recovery-boundary',
    );
    await clickExactButton(renderer, '继续导入', 'identity-review-continue');
    await waitFor(renderer, `document.querySelector('[data-screen="review"]')`, 'identity-review-restored');
    await assertRenderer(
      renderer,
      `document.querySelector('.recovery-notice')?.textContent.includes('已重新校验完整暂存快照')`,
      'identity-review-revalidated',
    );
    await runJourney(renderer, syntheticAExpectation, {
      start: 'accepted-review',
      diagnosticReviewLocation: 'continuity-review',
      diagnosticScenario: 'continuity-identity-review-resumed',
    });
    await closeProduct();

    renderer = await launchProduct({ dataRoot: continuityRoot, pickerPath: syntheticBPath, launchScenario: 'continuity-synthetic-b' });
    await runJourney(renderer, syntheticBExpectation, {
      diagnosticReviewLocation: 'continuity-review',
      diagnosticScenario: 'continuity-synthetic-b',
    });
    await closeProduct();

    renderer = await launchProduct({ dataRoot: continuityRoot, pickerPath: docx, launchScenario: 'abandon-stage' });
    await waitFor(
      renderer,
      `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]')`,
      'abandon-stage-landing',
    );
    await clickExactButton(renderer, '导入稿件', 'abandon-stage-click');
    await waitFor(renderer, `document.querySelector('[data-import-target-choices]')`, 'abandon-stage-target');
    await closeProduct();
    renderer = await launchProduct({ dataRoot: continuityRoot, launchScenario: 'abandon-recovery' });
    await waitFor(renderer, `document.querySelector('[data-screen="import-recovery"]')`, 'abandon-recovery');
    await clickExactButton(renderer, '放弃', 'abandon-explicit');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'abandon-landing');
    const sharedObject = resolve(
      continuityRoot,
      'objects',
      'sha256',
      SAMPLE1_SHA256.slice(0, 2),
      `${SAMPLE1_SHA256}.docx`,
    );
    const sharedObjectInfo = await lstat(sharedObject);
    requireJourney(sharedObjectInfo.isFile() && sharedObjectInfo.size === SAMPLE1_BYTES, 'abandon-shared-object-reference');
    await closeProduct();

    const legacyReviewRoot = await createCanonicalExternalDataRoot(resolve(runRoot, 'legacy-reviewed-data'), checkoutRoot);
    renderer = await launchProduct({
      dataRoot: legacyReviewRoot,
      pickerPath: docx,
      importControl: 'legacy-reviewed-v2',
      launchScenario: 'legacy-review-initial',
    });
    await runJourney(renderer, sample1Expectation, {
      stopAfterAcceptedReview: true,
      diagnosticReviewLocation: 'legacy-review',
    });
    await closeProduct();
    renderer = await launchProduct({ dataRoot: legacyReviewRoot, launchScenario: 'legacy-review-recovery' });
    await waitFor(
      renderer,
      `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="import-recovery"]')`,
      'legacy-review-recovery',
    );
    await assertRenderer(
      renderer,
      `(() => { const screen = document.querySelector('[data-screen="import-recovery"]'); return screen?.textContent.includes('上次完成位置') && screen.textContent.includes('导入前复核') && !screen.textContent.includes('已复核目标') && Array.from(screen.querySelectorAll('button')).some((button) => button.textContent === '继续导入'); })()`,
      'legacy-review-recovered-without-authority',
    );
    await clickExactButton(renderer, '继续导入', 'legacy-review-continue');
    await waitFor(renderer, `document.querySelector('[data-import-target-choices]')`, 'legacy-review-invalidated');
    await assertRenderer(
      renderer,
      `document.querySelector('.recovery-notice')?.textContent.includes('旧复核已失效') && !Array.from(document.querySelectorAll('button')).some((button) => button.textContent === '按上述降级方式新建图书并导入稿件')`,
      'legacy-review-requires-v4-rereview',
    );
    await runJourney(renderer, sample1Expectation, {
      start: 'target',
      diagnosticReviewLocation: 'legacy-review',
      diagnosticScenario: 'legacy-review-rereview',
    });
    await closeProduct();

    const beforePaintRoot = await createCanonicalExternalDataRoot(resolve(runRoot, 'before-paint-data'), checkoutRoot);
    renderer = await launchProduct({ dataRoot: beforePaintRoot, pickerPath: docx, launchScenario: 'before-paint-initial' });
    await runJourney(renderer, sample1Expectation, {
      holdCompletionPaint: true,
      diagnosticReviewLocation: 'before-paint-review',
      diagnosticScenario: 'before-paint',
    });
    // Issue #47 / nearest supported Journey J-01: import completion acknowledgement must settle
    // before the ancillary Task authorization inspection/card settles.
    at('completion-visibility-transition');
    await waitFor(
      renderer,
      `document.querySelector('[data-screen="editor"] .editor-shell') && !document.querySelector('[data-native-artifact-state]')`,
      'completion-pre-ack-book-shown-without-profile-card',
    );
    await assertRenderer(
      renderer,
      `(async () => { await new Promise((resolveWait) => setTimeout(resolveWait, 0)); return Boolean(document.querySelector('[data-screen="editor"] [data-import-commit-id]')) && !document.querySelector('[data-task-authorization-state]') && document.documentElement.dataset.ai7ImportCompletionPainted === undefined && document.documentElement.dataset.ai7ImportCompletionAcknowledged === undefined; })()`,
      'completion-defers-task-authorization-inspection',
    );
    // Issue #178 / nearest supported Journey J-01: a visible imported result must reject a
    // frame pair crossed by a hidden interval and must not acknowledge an obsolete screen/commit.
    await assertRenderer(
      renderer,
      `globalThis.__ai7AdvancePaint()`,
      'completion-visibility-first-frame',
    );
    await waitFor(
      renderer,
      `globalThis.__ai7HeldCompletionFrames?.length > 0 && document.documentElement.dataset.ai7ImportCompletionPainted === undefined`,
      'completion-visibility-second-frame-held',
    );
    await assertRenderer(
      renderer,
      `(async () => {
        const descriptor = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');
        if (descriptor?.configurable !== true || typeof descriptor.get !== 'function') return false;
        const frames = globalThis.__ai7HeldCompletionFrames;
        const pending = [...frames];
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
        document.dispatchEvent(new Event('visibilitychange'));
        await new Promise((resolveWait) => setTimeout(resolveWait, 0));
        const cancelled = pending.filter(frame => !frames.includes(frame));
        const pendingFrameCancelled = cancelled.length === 1;
        globalThis.__ai7CancelledCompletionFrameId = cancelled[0]?.id;
        await new Promise((resolveWait) => setTimeout(resolveWait, 50));
        // Unrelated editor callbacks stay pending. Isolate the fresh pair caused by visibility.
        const held = new Set(frames);
        globalThis.__ai7FreshFrames = () => frames.filter(frame => !held.has(frame));
        delete document.visibilityState;
        document.dispatchEvent(new Event('visibilitychange'));
        return pendingFrameCancelled && document.visibilityState === 'visible' &&
          document.documentElement.dataset.ai7ImportCompletionPainted === undefined &&
          document.documentElement.dataset.ai7ImportCompletionAcknowledged === undefined;
      })()`,
      'completion-visibility-cancels-stalled-frame',
    );
    await waitFor(
      renderer,
      `globalThis.__ai7FreshFrames().length === 1 && globalThis.__ai7FreshFrames()[0].id !== globalThis.__ai7CancelledCompletionFrameId && document.documentElement.dataset.ai7ImportCompletionPainted === undefined && document.documentElement.dataset.ai7ImportCompletionAcknowledged === undefined`,
      'completion-visibility-restarts-two-frame-proof',
    );
    await assertRenderer(
      renderer,
      `(() => {
        const [frame] = globalThis.__ai7FreshFrames();
        if (typeof frame?.callback !== 'function') return false;
        const frames = globalThis.__ai7HeldCompletionFrames;
        frames.splice(frames.indexOf(frame), 1);
        frame.callback(performance.now());
        return true;
      })()`,
      'completion-presentation-retry-first-frame',
    );
    await waitFor(
      renderer,
      `globalThis.__ai7FreshFrames().length === 1 && document.documentElement.dataset.ai7ImportCompletionPainted === undefined`,
      'completion-presentation-retry-second-frame-held',
    );
    await assertRenderer(
      renderer,
      `(async () => {
        const frames = globalThis.__ai7FreshFrames();
        const screen = document.querySelector('#screen');
        const commit = screen?.querySelector('[data-import-commit-id]');
        const commitId = commit?.dataset.importCommitId;
        if (!screen || !commitId || frames?.length !== 1) return false;
        screen.dataset.screen = 'review';
        screen.dataset.screen = 'editor';
        commit.dataset.importCommitId = 'obsolete-completion-presentation';
        commit.dataset.importCommitId = commitId;
        await new Promise((resolveWait) => setTimeout(resolveWait, 0));
        const valid = screen.dataset.screen === 'editor' && commit.dataset.importCommitId === commitId &&
          globalThis.__ai7FreshFrames().length === 0 && document.documentElement.dataset.ai7ImportCompletionPainted === undefined &&
          document.documentElement.dataset.ai7ImportCompletionAcknowledged === undefined;
        if (globalThis.__ai7HeldCompletionOriginalAnimationFrame) {
          globalThis.requestAnimationFrame = globalThis.__ai7HeldCompletionOriginalAnimationFrame;
        }
        if (globalThis.__ai7HeldCompletionOriginalCancelAnimationFrame) {
          globalThis.cancelAnimationFrame = globalThis.__ai7HeldCompletionOriginalCancelAnimationFrame;
        }
        delete globalThis.__ai7HeldCompletionOriginalAnimationFrame;
        delete globalThis.__ai7HeldCompletionOriginalCancelAnimationFrame;
        delete globalThis.__ai7AdvancePaint;
        delete globalThis.__ai7FreshFrames;
        delete globalThis.__ai7CancelledCompletionFrameId;
        delete globalThis.__ai7HeldCompletionFrames;
        return valid;
      })()`,
      'completion-obsolete-presentation-not-acknowledged',
    );
    await closeProduct();
    renderer = await launchProduct({ dataRoot: beforePaintRoot, launchScenario: 'before-paint-recovery' });
    await waitFor(
      renderer,
      `document.documentElement.dataset.ai7ProductReady === 'true' && ${IMPORT_LANDING}`,
      'before-paint-completion-recovered',
    );
    await assertRenderer(
      renderer,
      `Boolean(document.querySelector('[data-screen="editor"] [data-import-commit-id]'))`,
      'before-paint-exact-completion',
    );
    await waitFor(
      renderer,
      `document.visibilityState === 'visible' && document.documentElement.dataset.ai7ImportCompletionPainted === 'true' && document.documentElement.dataset.ai7ImportCompletionAcknowledged === 'true' && ${SAME_START}`,
      'before-paint-recovery-editor',
    );
    await importHistory(renderer);
    await waitFor(
      renderer,
      `document.visibilityState === 'visible' && document.documentElement.dataset.ai7ImportCompletionPainted === 'true' && document.documentElement.dataset.ai7ImportCompletionAcknowledged === 'true' && Boolean(document.querySelector('[data-task-authorization-state]'))`,
      'before-paint-recovery-acknowledged',
    );
    await closeProduct();

    const abandonFailureRoot = await createCanonicalExternalDataRoot(resolve(runRoot, 'abandon-failure-data'), checkoutRoot);
    renderer = await launchProduct({ dataRoot: abandonFailureRoot, pickerPath: docx, launchScenario: 'abandon-failure-stage' });
    await waitFor(
      renderer,
      `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]')`,
      'abandon-failure-stage-landing',
    );
    await clickExactButton(renderer, '导入稿件', 'abandon-failure-stage-click');
    await waitFor(renderer, `document.querySelector('[data-import-target-choices]')`, 'abandon-failure-stage-target');
    await closeProduct();
    const abandonFailureObject = resolve(
      abandonFailureRoot,
      'objects',
      'sha256',
      SAMPLE1_SHA256.slice(0, 2),
      `${SAMPLE1_SHA256}.docx`,
    );
    renderer = await launchProduct({
      dataRoot: abandonFailureRoot,
      importControl: 'abandon-object-delete-failure',
      launchScenario: 'abandon-failure-interruption',
    });
    await waitFor(renderer, `document.querySelector('[data-screen="import-recovery"]')`, 'abandon-failure-recovery');
    await clickExactButton(renderer, '放弃', 'abandon-failure-explicit');
    await waitFor(renderer, `document.querySelector('[data-screen="error"]')`, 'abandon-failure-error');
    await assertRenderer(
      renderer,
      `document.querySelector('.error-panel')?.textContent.includes('持久放弃清理意图与导入草稿仍保留') && !document.querySelector('[data-screen="landing"]')`,
      'abandon-failure-no-false-success',
    );
    requireJourney(existsSync(abandonFailureObject), 'abandon-failure-object-preserved');
    await clickExactButton(renderer, '重新开始', 'abandon-failure-retry-startup');
    await waitFor(renderer, `document.querySelector('[data-screen="import-cleanup"]')`, 'abandon-failure-authority-recovered');
    await assertRenderer(
      renderer,
      `(() => { const screen = document.querySelector('[data-screen="import-cleanup"]'); const buttons = Array.from(screen?.querySelectorAll('button') ?? [], (button) => button.textContent); return screen?.textContent.includes('放弃意图已经持久化') && screen.textContent.includes('ABANDON_CLEANUP_PENDING') && buttons.includes('重试放弃清理') && !buttons.some((label) => ['继续导入','重新选择原文件','放弃'].includes(label)); })()`,
      'abandon-failure-intent-preserved',
    );
    await clickExactButton(renderer, '重试放弃清理', 'abandon-failure-repeat');
    await waitFor(renderer, `document.querySelector('[data-screen="error"]')`, 'abandon-failure-repeat-error');
    await assertRenderer(
      renderer,
      `document.querySelector('.error-panel')?.textContent.includes('持久放弃清理意图与导入草稿仍保留') && !document.querySelector('[data-screen="landing"]')`,
      'abandon-failure-repeat-no-false-success',
    );
    await closeProduct();
    renderer = await launchProduct({ dataRoot: abandonFailureRoot, launchScenario: 'abandon-failure-retry' });
    await waitFor(
      renderer,
      `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]')`,
      'abandon-retry-finalized',
    );
    requireJourney(!existsSync(abandonFailureObject), 'abandon-retry-unshared-object-removed');
    await closeProduct();

    const abandonInterruptionRoot = await createCanonicalExternalDataRoot(resolve(runRoot, 'abandon-interruption-data'), checkoutRoot);
    renderer = await launchProduct({ dataRoot: abandonInterruptionRoot, pickerPath: docx, launchScenario: 'abandon-interruption-stage' });
    await waitFor(
      renderer,
      `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]')`,
      'abandon-interruption-stage-landing',
    );
    await clickExactButton(renderer, '导入稿件', 'abandon-interruption-stage-click');
    await waitFor(renderer, `document.querySelector('[data-import-target-choices]')`, 'abandon-interruption-stage-target');
    await closeProduct();
    const interruptedAbandonObject = resolve(
      abandonInterruptionRoot,
      'objects',
      'sha256',
      SAMPLE1_SHA256.slice(0, 2),
      `${SAMPLE1_SHA256}.docx`,
    );
    renderer = await launchProduct({
      dataRoot: abandonInterruptionRoot,
      importControl: 'after-abandon-object-delete-before-finalize',
      launchScenario: 'abandon-interruption-interruption',
    });
    await waitFor(renderer, `document.querySelector('[data-screen="import-recovery"]')`, 'abandon-interruption-recovery');
    await clickExactButton(renderer, '放弃', 'abandon-interruption-explicit');
    await waitFor(
      renderer,
      `document.documentElement.dataset.ai7ServiceState === 'interrupted'`,
      'abandon-interruption-visible',
    );
    await assertRenderer(renderer, `!document.querySelector('[data-screen="landing"]')`, 'abandon-interruption-no-success');
    requireJourney(!existsSync(interruptedAbandonObject), 'abandon-interruption-object-removed');
    await closeProduct();
    renderer = await launchProduct({ dataRoot: abandonInterruptionRoot, pickerPath: docx, launchScenario: 'abandon-interruption-retry' });
    await waitFor(
      renderer,
      `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]')`,
      'abandon-interruption-finalized-on-restart',
    );
    requireJourney(!existsSync(interruptedAbandonObject), 'abandon-interruption-authority-finalized');
    await clickExactButton(renderer, '导入稿件', 'abandon-interruption-restage');
    await waitFor(renderer, `document.querySelector('[data-import-target-choices]')`, 'abandon-interruption-reference-unblocked');
    requireJourney(existsSync(interruptedAbandonObject), 'abandon-interruption-object-reactivated');
    await clickExactButton(renderer, '取消导入', 'abandon-interruption-restage-cancel');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'abandon-interruption-restage-cleaned');
    requireJourney(!existsSync(interruptedAbandonObject), 'abandon-interruption-restage-object-cleaned');
    await closeProduct();

    const beforeCommitRoot = await createCanonicalExternalDataRoot(resolve(runRoot, 'before-commit-data'), checkoutRoot);
    renderer = await launchProduct({
      dataRoot: beforeCommitRoot,
      pickerPath: docx,
      importControl: 'before-commit',
      launchScenario: 'before-commit-initial',
    });
    await runJourney(renderer, sample1Expectation, {
      expectInterruption: true,
      diagnosticReviewLocation: 'before-commit-review',
    });
    await closeProduct();
    renderer = await launchProduct({ dataRoot: beforeCommitRoot, launchScenario: 'before-commit-recovery' });
    await waitFor(renderer, `document.querySelector('[data-screen="import-recovery"]')`, 'before-commit-recovery');
    await assertRenderer(
      renderer,
      `document.querySelector('[data-screen="import-recovery"]')?.textContent.includes('已持久化提交尝试，尚未证明提交') && Array.from(document.querySelectorAll('button')).some((button) => button.textContent === '继续导入')`,
      'before-commit-proven-uncommitted',
    );
    await clickExactButton(renderer, '继续导入', 'before-commit-continue');
    await waitFor(renderer, `document.querySelector('[data-screen="review"]')`, 'before-commit-review');
    await assertRenderer(
      renderer,
      `document.querySelector('.recovery-notice')?.textContent.includes('已重新校验完整暂存快照')`,
      'before-commit-review-revalidated',
    );
    await runJourney(renderer, sample1Expectation, {
      start: 'accepted-review',
      diagnosticReviewLocation: 'before-commit-review',
      diagnosticScenario: 'before-commit-resumed',
    });
    await closeProduct();

    const afterCommitRoot = await createCanonicalExternalDataRoot(resolve(runRoot, 'after-commit-data'), checkoutRoot);
    renderer = await launchProduct({
      dataRoot: afterCommitRoot,
      pickerPath: docx,
      importControl: 'after-commit-before-response',
      launchScenario: 'after-commit-initial',
    });
    await runJourney(renderer, sample1Expectation, {
      expectInterruption: true,
      diagnosticReviewLocation: 'after-commit-review',
    });
    await closeProduct();
    renderer = await launchProduct({ dataRoot: afterCommitRoot, launchScenario: 'after-commit-recovery' });
    await waitFor(
      renderer,
      `document.documentElement.dataset.ai7ProductReady === 'true' && ${IMPORT_LANDING}`,
      'after-commit-completion-recovered',
    );
    await assertRenderer(
      renderer,
      `Boolean(document.querySelector('[data-screen="editor"] [data-import-commit-id]')) && !document.body.textContent.includes('导入提交结果待确认')`,
      'after-commit-exact-completion',
    );
    await waitFor(
      renderer,
      `document.visibilityState === 'visible' && document.documentElement.dataset.ai7ProductReady === 'true' && document.documentElement.dataset.ai7ImportCompletionPainted === 'true' && document.documentElement.dataset.ai7ImportCompletionAcknowledged === 'true' && Boolean(document.querySelector('[data-screen="editor"] [data-import-commit-id]'))`,
      'after-commit-completion-acknowledged',
    );
    await closeProduct();

    const uncertainRoot = await createCanonicalExternalDataRoot(resolve(runRoot, 'uncertain-data'), checkoutRoot);
    renderer = await launchProduct({
      dataRoot: uncertainRoot,
      pickerPath: docx,
      importControl: 'uncertain-reconciliation',
      launchScenario: 'uncertain-initial',
    });
    await runJourney(renderer, sample1Expectation, {
      expectInterruption: true,
      diagnosticReviewLocation: 'uncertain-review',
    });
    await closeProduct();
    renderer = await launchProduct({
      dataRoot: uncertainRoot,
      importControl: 'uncertain-reconciliation',
      launchScenario: 'uncertain-recovery',
    });
    await waitFor(
      renderer,
      `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="import-uncertain"]')`,
      'uncertain-reconciliation',
    );
    await assertRenderer(
      renderer,
      `(() => { const screen = document.querySelector('[data-screen="import-uncertain"]'); const buttons = Array.from(screen?.querySelectorAll('button') ?? [], (button) => button.textContent); return screen?.textContent.includes('导入提交结果待确认') && screen.textContent.includes('COMMIT_PROOF_INCONCLUSIVE') && screen.textContent.includes('阻止重试、放弃和暂存清理') && !buttons.some((label) => ['继续导入','放弃','新建图书并导入稿件','按上述降级方式新建图书并导入稿件'].includes(label)); })()`,
      'uncertain-fail-closed',
    );
    await closeProduct();

    // #1771 W6: the surface Search Suggestions are drawn on, in an Electron of its own, once the product has closed.
    at('search-suggestions-surface');
    await checkSearchSuggestionsSurface({ executable, environment: productEnvironment(executable), runRoot, throwIfRequested: cancellation.throwIfRequested });

    // Keep the observed-bug regression terminal so its deliberate multi-window lifecycle cannot
    // influence unrelated J-01 import/recovery scenarios on either supported desktop platform.
    await runIssue178WindowCloseRegression();
  } catch (error) {
    // Issue #518: what the launch in flight reported, read now, while its log and product are still there.
    const trace = launchTraceNow();
    if (trace !== null) readinessLine = formatReadinessTrace('J-01', trace);
    // Issue #1673: a closed renderer session names what the browser and the session looked like, read before cleanup.
    if (error === RENDERER_SESSION_CLOSED) attachFailureState(error, await sessionStateNow());
    throw error;
  } finally {
    try {
      await cancellation.cleanup();
    } finally {
      cancellation.dispose();
    }
  }
}

await main().catch((error) => {
  reportJourneyFailure('J-01', diagnosticLocation, error);
  if (readinessLine !== null) console.error(readinessLine);
  if (browserLifecycleIncomplete) process.stderr.write('', () => process.exit(1));
});
