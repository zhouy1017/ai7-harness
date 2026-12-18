import { failureStateDetail, pointerFailureDetail } from './dispatch-chooser.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, createWriteStream, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readReadinessTrace } from './readiness-trace.mjs';
import { SIDEBAR, openDestination } from './short-navigation.mjs';
import { pressShort } from './short-input.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

// Manuscript control projections shared by the synchronized #1322 Journey delta.
export const MANUSCRIPT_JOURNAL_SEQUENCE = `Number(document.querySelector('[data-editor-persistence]')?.dataset.journalSequence)`;
/** Capture the open manuscript/document and exact block before a Journey edits it; never log the returned content. */
export function captureJournalEdit(blockIndex = 0) { return `(async () => {
  const shell = document.querySelector('[data-screen="editor"] .editor-shell');
  const editor = shell?.querySelector('[data-editor-persistence]');
  const block = editor?.querySelectorAll('[data-block-id]')[${blockIndex}];
  const bookId = shell?.dataset.bookId;
  const documentId = shell?.dataset.documentId ?? null;
  const journalSequence = Number(editor?.dataset.journalSequence);
  if (!bookId || !block?.dataset.blockId || editor.dataset.editorPersistence !== 'confirmed' || !Number.isSafeInteger(journalSequence)) return null;
  const overview = await window.ai7.getBookOverview({ bookId, historyCursor: null });
  let scope = overview.primaryAction;
  if (documentId !== null) {
    const documents = await window.ai7.inspectProductionDocuments();
    const document = documents.types.flatMap(type => type.documents).find(item => item.documentId === documentId);
    if (documents.bookId !== bookId || !document) return null;
    scope = { kind: 'open-manuscript', manuscriptId: document.documentId, branchId: document.branchId };
  }
  if (overview.book.bookId !== bookId || scope.kind !== 'open-manuscript') return null;
  const page = await window.ai7.getManuscriptWindowAt({ manuscriptId: scope.manuscriptId, branchId: scope.branchId, target: { kind: 'block', blockId: block.dataset.blockId } });
  const saved = page.blocks.find(item => item.blockId === block.dataset.blockId);
  if (page.bookId !== bookId || page.manuscriptId !== scope.manuscriptId || page.branchId !== scope.branchId || page.journalSequence !== journalSequence ||
      !saved || saved.text !== block.textContent || !shell.isConnected || (shell.dataset.documentId ?? null) !== documentId ||
      editor.dataset.editorPersistence !== 'confirmed' || Number(editor.dataset.journalSequence) !== journalSequence) return null;
  return { bookId, manuscriptId: scope.manuscriptId, branchId: scope.branchId, blockId: saved.blockId, journalSequence, text: saved.text,
    documentId, revisionId: page.revisionId, workingDigest: page.workingDigest };
})()`; }
export const CAPTURE_JOURNAL_EDIT = captureJournalEdit();

/** Expression evaluated and awaited inside the renderer, not a truthy Promise in the controller. */
export function journalEditPersisted(before, suffix) {
  return `(async () => {
    const before = ${JSON.stringify(before)};
    const expectedText = ${JSON.stringify(before.text + suffix)};
    const shell = document.querySelector('[data-screen="editor"] .editor-shell');
    const editor = shell?.querySelector('[data-editor-persistence]');
    const confirmed = () => shell?.isConnected && shell.dataset.bookId === before.bookId &&
      (shell.dataset.documentId ?? null) === before.documentId &&
      editor?.dataset.editorPersistence === 'confirmed' && Number.isSafeInteger(Number(editor.dataset.journalSequence)) &&
      Number(editor.dataset.journalSequence) > before.journalSequence && Array.from(editor.querySelectorAll('[data-block-id]')).some(block =>
        block.dataset.blockId === before.blockId && block.textContent === expectedText);
    if (!confirmed()) return false;
    const overview = await window.ai7.getBookOverview({ bookId: before.bookId, historyCursor: null });
    let scope = overview.primaryAction;
    if (before.documentId !== null) {
      const documents = await window.ai7.inspectProductionDocuments();
      const document = documents.types.flatMap(type => type.documents).find(item => item.documentId === before.documentId);
      if (documents.bookId !== before.bookId || !document) return false;
      scope = { kind: 'open-manuscript', manuscriptId: document.documentId, branchId: document.branchId };
    }
    if (overview.book.bookId !== before.bookId || scope.kind !== 'open-manuscript' ||
        scope.manuscriptId !== before.manuscriptId || scope.branchId !== before.branchId) return false;
    const page = await window.ai7.getManuscriptWindowAt({ manuscriptId: before.manuscriptId, branchId: before.branchId, target: { kind: 'block', blockId: before.blockId } });
    return confirmed() && page.bookId === before.bookId && page.manuscriptId === before.manuscriptId && page.branchId === before.branchId &&
      page.journalSequence === Number(editor.dataset.journalSequence) && page.journalSequence > before.journalSequence &&
      page.blocks.find(block => block.blockId === before.blockId)?.text === expectedText;
  })().catch(() => false)`;
}

/** A milestone must be the requested immutable revision of this exact working state, not a journal acknowledgement. */
export function milestonePersisted(before, revisionLabel) {
  return `(async () => {
    const before = ${JSON.stringify(before)};
    const shell = document.querySelector('[data-screen="editor"] .editor-shell');
    const editor = shell?.querySelector('[data-editor-persistence]');
    const confirmed = () => shell?.isConnected && shell.dataset.bookId === before.bookId &&
      !shell.dataset.documentId && editor?.dataset.editorPersistence === 'confirmed' &&
      editor.querySelector('[data-block-id]')?.dataset.blockId === before.blockId && editor.querySelector('[data-block-id]')?.textContent === before.text;
    if (!confirmed()) return false;
    const overview = await window.ai7.getBookOverview({ bookId: before.bookId, historyCursor: null });
    const anchor = overview.manuscriptAnchor;
    if (overview.book.bookId !== before.bookId || anchor?.manuscriptId !== before.manuscriptId || anchor.branchId !== before.branchId ||
        anchor.revisionId === before.revisionId || anchor.revisionLabel !== ${JSON.stringify(revisionLabel)}) return false;
    const page = await window.ai7.getManuscriptWindowAt({ manuscriptId: before.manuscriptId, branchId: before.branchId, target: { kind: 'block', blockId: before.blockId } });
    if (!confirmed() || page.bookId !== before.bookId || page.manuscriptId !== before.manuscriptId || page.branchId !== before.branchId ||
        page.revisionId !== anchor.revisionId || page.revisionLabel !== anchor.revisionLabel || page.workingDigest !== before.workingDigest ||
        page.journalSequence !== before.journalSequence || page.journalSequence !== anchor.journalSequence || page.journalSequence !== Number(editor.dataset.journalSequence) ||
        page.blocks.find(block => block.blockId === before.blockId)?.text !== before.text) return false;
    const revision = overview.records.find(record => record.kind === 'revision' && record.revisionId === anchor.revisionId);
    return confirmed() && revision?.manuscriptId === before.manuscriptId && revision.branchId === before.branchId &&
      revision.revisionLabel === anchor.revisionLabel && revision.revisionDigest === before.workingDigest;
  })().catch(() => false)`;
}

/** A fixture must not release its in-flight unit merely because the renderer dispatched a pause click. */
export async function releaseHeldBaselineAfterPause(renderer, scope, waitFor, release) {
  await waitFor(renderer, `window.ai7.inspectBaselineAnalysis().then(analysis => {
    const expected = ${JSON.stringify(scope)};
    return analysis?.bookId === expected.bookId && analysis.taskIntent?.taskIntentId === expected.taskIntentId &&
      analysis.run?.runRecordId === expected.runRecordId && analysis.run.state === 'pausing' &&
      analysis.run.progress?.unitsSettled === expected.unitsSettled && analysis.run.progress.currentUnitOrdinal === expected.currentUnitOrdinal;
  })`, 'unknown-pause-recorded', 30_000);
  await release();
}
// The loaded window's position, rather than a pointer's preview while its jump is still in flight.
/**
 * 自由直接编辑 (Issue #1411): a manuscript or document opens in 阅读与修订模式, where keys, paste and drop never reach the text.
 * A step that types into the text on purpose switches explicitly first; true once the editor takes direct input.
 */
export const DIRECT_EDIT = `(() => { const toggle = document.querySelector('[data-editor-input-mode-toggle]'); if (!(toggle instanceof HTMLElement)) return false; if (toggle.dataset.inputMode !== 'direct-edit') { toggle.click(); document.querySelector('[data-edit-method="direct"]')?.click(); } return toggle.dataset.inputMode === 'direct-edit' && document.querySelector('[data-testid="manuscript-editor"]')?.dataset.inputMode === 'direct-edit'; })()`;
/** 阅读与修订模式, the mode every manuscript and document opens in (Issue #1411). */
export const READING_REVISION = `(() => document.querySelector('[data-editor-input-mode-toggle]')?.dataset.inputMode === 'reading-revision' && document.querySelector('[data-testid="manuscript-editor"]')?.dataset.inputMode === 'reading-revision')()`;
export const MANUSCRIPT_RAIL_POSITION = `Number(document.querySelector('#manuscript-position')?.dataset.windowPosition)`;
export function manuscriptRailJump(proportionExpression) {
  return `(() => { const rail = document.querySelector('#manuscript-position[role="slider"]'); if (!(rail instanceof HTMLElement)) return false; rail.setAttribute('aria-valuenow', String(Math.round((${proportionExpression}) * 1_000_000))); rail.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`;
}
export function manuscriptBoundary(label) {
  return `(() => { const pane = document.querySelector('.editor-window'); const item = Array.from(document.querySelectorAll('.window-actions button')).find(button => button.textContent === ${JSON.stringify(label)}); if (!(pane instanceof HTMLElement) || !item || item.disabled) return false; if (pane.scrollHeight > pane.clientHeight) { pane.scrollTop = ${JSON.stringify(label)} === '向前浏览' ? 16 : pane.scrollHeight - pane.clientHeight - 16; pane.dispatchEvent(new Event('scroll')); } return !item.hidden; })()`;
}
const JOURNEY_RUNNER_ENTRY = resolve(ROOT, 'e2e', 'run.mjs');
const MAX_CAPTURE_BYTES = 64 * 1024;
const CANCELLATION_MESSAGE = 'ai7-e2e-cancel';
const CANCELLATION_SIGNALS = new Set(['SIGINT', 'SIGTERM']);
const CONTROLLER_DISCONNECT = 'controller-disconnect';
const SIGNAL_CLEANUP_GRACE_MS = 90_000;
// Local debug (ADR 0062): controller-only switch. Never forwarded to the product process, refused under CI.
const LOCAL_DEBUG_ENV = 'AI7_E2E_LOCAL_DEBUG';
const LOCAL_DEBUG_DIR_ENV = 'AI7_E2E_LOCAL_DEBUG_DIR';
const CI_SELECTORS = Object.freeze(['CI', 'GITHUB_ACTIONS', 'AI7_CI_WINDOWS_SERVER_2025']);
const DEBUG_CAPTURE_TIMEOUT_MS = 10_000;
// Grace that lets a real protocol rejection or a late response win after the browser disconnects.
const CDP_DISCONNECT_SETTLE_MS = 250;
const CDP_REQUEST_ABANDONED = 'child CDP request abandoned after the browser disconnected';
const browserDisconnectWatchers = new WeakMap();
const debugCaptures = new Set();
let debugArtifactRoot;
let productAttachSequence = 0;
let screenshotsWritten = 0;
const cancellationHandlers = new Set();
let pendingCancellationSignal = null;
let runnerForcedTermination;

function disconnectControllerChannel() {
  process.removeListener('message', receiveControllerMessage);
  process.removeListener('disconnect', receiveControllerDisconnect);
  process.removeListener('SIGINT', receiveDirectSigint);
  process.removeListener('SIGTERM', receiveDirectSigterm);
  if (runnerForcedTermination !== undefined) {
    clearTimeout(runnerForcedTermination);
    runnerForcedTermination = undefined;
  }
  if (typeof process.send === 'function' && process.connected) {
    try {
      process.disconnect();
    } catch {
      // Process exit remains the final fallback for an already-closing channel.
    }
  }
}

function requestRunnerCancellation(signal) {
  if (pendingCancellationSignal !== null) return;
  pendingCancellationSignal = signal;
  runnerForcedTermination = setTimeout(() => process.exit(1), SIGNAL_CLEANUP_GRACE_MS);
  runnerForcedTermination.unref();
  for (const handler of cancellationHandlers) handler(pendingCancellationSignal);
}

function receiveControllerMessage(message) {
  if (
    message === null ||
    typeof message !== 'object' ||
    Array.isArray(message) ||
    Object.keys(message).length !== 2 ||
    message.type !== CANCELLATION_MESSAGE ||
    !CANCELLATION_SIGNALS.has(message.signal)
  ) {
    return;
  }
  requestRunnerCancellation(message.signal);
}

function receiveControllerDisconnect() {
  requestRunnerCancellation(CONTROLLER_DISCONNECT);
}

function receiveDirectSigint() {
  requestRunnerCancellation('SIGINT');
}

function receiveDirectSigterm() {
  requestRunnerCancellation('SIGTERM');
}

const isJourneyRunner =
  typeof process.argv[1] === 'string' && resolve(process.argv[1]) === JOURNEY_RUNNER_ENTRY;

if (isJourneyRunner) {
  process.on('SIGINT', receiveDirectSigint);
  process.on('SIGTERM', receiveDirectSigterm);
  if (typeof process.send === 'function') {
    process.on('message', receiveControllerMessage);
    process.on('disconnect', receiveControllerDisconnect);
    if (!process.connected) requestRunnerCancellation(CONTROLLER_DISCONNECT);
  }
}

export const ADMITTED_JOURNEYS = Object.freeze(['J-01', 'J-02', 'J-08', 'J-12', 'J-15', 'J-03', 'J-04', 'J-05', 'J-06', 'J-07', 'J-09', 'J-10', 'J-11', 'J-16', 'J-13']);

// The bounded pull-request subset of ADMITTED_JOURNEYS under ADR 0075. Every member launches the
// same production-shaped subject, so a broken build, launch, IPC, data root, or service still fails
// the pull request; J-01 and J-02 are excluded on cost alone and run in the nightly full Gate. This
// is a subset of ADMITTED_JOURNEYS, never a separate admission list: a Journey enters here only
// after it is admitted there.
export const GATE_JOURNEYS = Object.freeze(['J-08', 'J-12', 'J-15', 'J-03', 'J-04']);

// The window sizes UI evidence is taken at (Owner decision, 2026-11-25): a 1080p screen with the window maximised and with
// an ordinary restored window; the hosted Gate's size stays as the compatibility form. Each key is an outer size for the
// guest runner's `-Window` (the E2E-only AI7_E2E_WINDOW); `viewport` is what a 1920×1080 desktop at 100 % then gives the
// page. The product really maximises a Journey window asked for at the whole display (src/main/e2e-window.ts), so the
// first is the size an editor gets by maximising. Another desktop gives other numbers, so a Journey reads innerWidth /
// innerHeight and never these.
export const E2E_WINDOW_BASELINES = Object.freeze({
  '1920x1080': Object.freeze({ name: 'maximised', viewport: '1920x1009' }),
  '1440x900': Object.freeze({ name: 'window', viewport: '1424x861' }),
  '1024x720': Object.freeze({ name: 'hosted', viewport: '1008x681' }),
});

/** The one line a single-Journey run prints for an accepted E2E window size; a baseline size is named. */
export function e2eWindowLine(journey, size) {
  if (!/^[1-9]\d*x[1-9]\d*$/u.test(size ?? '')) return null;
  const baseline = E2E_WINDOW_BASELINES[size];
  return `E2E_WINDOW/${journey}/${size}${baseline ? `/${baseline.name}` : ''}`;
}

export { SIDEBAR, SIDEBAR_LIBRARY_READY, sidebarBookCurrent } from './short-navigation.mjs';

export async function sidebarNavigate(renderer, selector, name) {
  try {
    if (selector === '#sidebar-toggle' || selector.startsWith('#app-sidebar [data-nav-pin=')) {
      await pressShort(renderer, selector);
    } else {
      await openDestination(renderer, selector);
    }
  } catch (error) {
    attachJourneyCheck(error, name);
    throw error;
  }
}

/**
 * #1519: an expression that is true while the status bar is showing, fixed, whole inside the window with its words wrapped in it,
 * and over nothing the editor needs: the sidebar and its pinned 设置 row, the Task Drawer when it is open, and every element of
 * `selectors` (a manuscript's bottom controls, a sticky action bar). Every rectangle is read from the viewport at the moment.
 */
export function statusBarClear(selectors = []) {
  return `(() => {
    const bar = document.querySelector('#persistence-status');
    if (!(bar instanceof HTMLElement) || bar.hidden || getComputedStyle(bar).position !== 'fixed') return false;
    const box = bar.getBoundingClientRect();
    if (!(box.width > 0 && box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth + 0.5 && bar.scrollWidth <= bar.clientWidth + 1)) return false;
    const over = (node) => { const r = node.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !(r.right <= box.left + 0.5 || r.left >= box.right - 0.5 || r.bottom <= box.top + 0.5 || r.top >= box.bottom - 0.5); };
    return ['#app-sidebar', '#app-sidebar .sidebar-foot', '#task-drawer', '.technical-layer-control', ...${JSON.stringify(selectors)}].every((selector) => Array.from(document.querySelectorAll(selector)).every((node) => !over(node)));
  })()`;
}

/** What `statusBarClear` saw, for a failure's detail: the bar's box and every listed element it lies over (#1519). */
export function statusBarOverlaps(selectors = []) {
  return `(() => {
    const bar = document.querySelector('#persistence-status');
    if (!(bar instanceof HTMLElement)) return { bar: null };
    const box = bar.getBoundingClientRect(); const round = (r) => [r.left, r.top, r.width, r.height].map((value) => Math.round(value));
    const over = [];
    for (const selector of ['#app-sidebar', '#app-sidebar .sidebar-foot', '#task-drawer', '.technical-layer-control', ...${JSON.stringify(selectors)}]) {
      for (const node of document.querySelectorAll(selector)) {
        const r = node.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && !(r.right <= box.left + 0.5 || r.left >= box.right - 0.5 || r.bottom <= box.top + 0.5 || r.top >= box.bottom - 0.5)) over.push({ selector, tag: node.tagName, cls: node.className, rect: round(r) });
      }
    }
    return { bar: round(box), hidden: bar.hidden, position: getComputedStyle(bar).position, view: [innerWidth, innerHeight], scroll: [bar.scrollWidth, bar.clientWidth],
      vars: ['--bottom-controls', '--status-area-right', '--status-bar-height'].map((name) => document.documentElement.style.getPropertyValue(name)), over };
  })()`;
}

/** At the 200% reflow width (640 CSS px) the sidebar shows icons only, every row keeping its name, and fits its column. */
export const SIDEBAR_ICONS_ONLY = `(() => { const bar=document.querySelector('#app-sidebar'); if(!(bar instanceof HTMLElement)||document.documentElement.dataset.sidebar!=='icons')return false; const box=bar.getBoundingClientRect(); const rows=Array.from(bar.querySelectorAll('.sidebar-link')); return Math.abs(box.width-56)<1 && bar.scrollWidth<=bar.clientWidth+2 && rows.length>=6 && rows.every((row)=>row.title.trim().length>0 && row.getBoundingClientRect().width<=box.width && (row.querySelector('[data-icon]') || row.querySelector('.nav-book-initial')?.textContent)); })()`;

const J01_COMMON_COMPLETION_PHASES = Object.freeze([
  'imported-transition',
  'content-contract',
  'durable-paint-ack',
]);
const J01_REIMPORT_INITIAL_PHASES = Object.freeze([
  ...J01_COMMON_COMPLETION_PHASES,
  'post-completion-identities',
  'source-graph',
]);
const J01_COMPLETION_PHASES_BY_SCENARIO = Object.freeze({
  'source-populated-cross-book': Object.freeze([
    ...J01_COMMON_COMPLETION_PHASES,
    'post-completion-identities',
    'source-graph',
  ]),
  reimport: Object.freeze([...J01_REIMPORT_INITIAL_PHASES, 'reimport-initial-edit']),
  'reimport-degraded': J01_REIMPORT_INITIAL_PHASES,
  'reimport-paged': Object.freeze([
    ...J01_REIMPORT_INITIAL_PHASES,
    'reimport-initial-edit',
    'editor-scan',
  ]),
  'reimport-repeated': Object.freeze([
    ...J01_REIMPORT_INITIAL_PHASES,
    'reimport-initial-edit',
  ]),
  'reimport-ambiguous': Object.freeze([...J01_REIMPORT_INITIAL_PHASES, 'editor-scan']),
  'reimport-before-commit': J01_REIMPORT_INITIAL_PHASES,
  'reimport-after-commit': J01_REIMPORT_INITIAL_PHASES,
  'reimport-uncertain': J01_REIMPORT_INITIAL_PHASES,
  'reimport-path-loss': J01_REIMPORT_INITIAL_PHASES,
  'reimport-reselection': J01_REIMPORT_INITIAL_PHASES,
  'continuity-path-loss': J01_COMMON_COMPLETION_PHASES,
  'continuity-sample1': J01_COMMON_COMPLETION_PHASES,
  'continuity-identity-review-resumed': J01_COMMON_COMPLETION_PHASES,
  'continuity-synthetic-b': J01_COMMON_COMPLETION_PHASES,
  'legacy-review-rereview': J01_COMMON_COMPLETION_PHASES,
  // ADR 0086 (Issue #410): the decision path on a composed field and footnote, and a composed text box
  // kept as a text box and merged into the body.
  'retention-degraded': J01_COMMON_COMPLETION_PHASES,
  'retention-text-box-retain': J01_COMMON_COMPLETION_PHASES,
  'retention-text-box-merge': J01_COMMON_COMPLETION_PHASES,
  // Issue #1205: candidate headings and the long-paragraph choice of a heading-less Public SampleBook variant.
  'candidate-structure': J01_COMMON_COMPLETION_PHASES,
  // Issue #411: a DOCX's comments and tracked changes enter as 批注 and 修改建议 whose source is its author.
  'imported-marks': J01_COMMON_COMPLETION_PHASES,
  'before-paint': Object.freeze([
    'imported-transition',
    'content-contract',
    'held-before-paint',
  ]),
  'before-commit-resumed': J01_COMMON_COMPLETION_PHASES,
});
const formatJ01CompletionLocation = (scenario, phase) => `completion-${scenario}-${phase}`;
const J01_COMPLETION_LOCATIONS = Object.freeze(
  Object.entries(J01_COMPLETION_PHASES_BY_SCENARIO).flatMap(([scenario, phases]) =>
    phases.map((phase) => formatJ01CompletionLocation(scenario, phase)),
  ),
);

export function createJ01CompletionLocation(scenario) {
  if (!Object.hasOwn(J01_COMPLETION_PHASES_BY_SCENARIO, scenario)) {
    throw new TypeError('J-01 completion diagnostic scenario is not admitted.');
  }
  const admittedPhases = J01_COMPLETION_PHASES_BY_SCENARIO[scenario];
  return (phase) => {
    if (!admittedPhases.includes(phase)) {
      throw new TypeError('J-01 completion diagnostic phase is not admitted.');
    }
    return formatJ01CompletionLocation(scenario, phase);
  };
}

const JOURNEY_MODULES = Object.freeze({
  'J-01': new URL('./run-j01.mjs', import.meta.url),
  'J-02': new URL('./run-j02.mjs', import.meta.url),
  'J-08': new URL('./run-j08.mjs', import.meta.url),
  'J-12': new URL('./run-j12.mjs', import.meta.url),
  'J-15': new URL('./run-j15.mjs', import.meta.url),
  'J-03': new URL('./run-j03.mjs', import.meta.url),
  'J-04': new URL('./run-j04.mjs', import.meta.url),
  'J-05': new URL('./run-j05.mjs', import.meta.url),
  'J-06': new URL('./run-j06.mjs', import.meta.url),
  'J-07': new URL('./run-j07.mjs', import.meta.url),
  'J-09': new URL('./run-j09.mjs', import.meta.url),
  'J-10': new URL('./run-j10.mjs', import.meta.url),
  'J-11': new URL('./run-j11.mjs', import.meta.url),
  'J-16': new URL('./run-j16.mjs', import.meta.url),
  'J-13': new URL('./run-j13.mjs', import.meta.url),
});

const J01_LAUNCH_SCENARIOS = Object.freeze([
  'window-close',
  'empty-book-first-import',
  'empty-book-review-recovery',
  'populated-book-open-before-source',
  'source-bound-new',
  'retention-degraded',
  'retention-text-box-retain',
  'retention-text-box-merge',
  'candidate-structure',
  'imported-marks',
  'source-only-pdf',
  'text-manuscript',
  'doc-manuscript',
  'source-same-book-reuse',
  'source-empty-cross-book',
  'source-reviewed-restart',
  'source-populated-cross-book-import',
  'source-populated-cross-book-review',
  'source-after-commit-import',
  'source-after-commit-recovered',
  'source-uncertain-import',
  'source-uncertain-recovered',
  'reimport-initial',
  'reimport-verified-changed',
  'reimport-reviewed-restart',
  'reimport-verified-no-change',
  'reimport-unconfirmed-changed',
  'reimport-unconfirmed-no-change',
  'reimport-no-change-lineage',
  'reimport-no-change-lineage-restart',
  'new-version-overview-entry',
  'new-version-menu-entry-pointer',
  'new-version-menu-entry-keyboard',
  'new-version-drop-question',
  'reimport-degraded-initial',
  'reimport-degraded-review',
  'reimport-degraded-restart-required',
  'reimport-degraded-restart-accepted',
  'reimport-paged-initial',
  'reimport-paged-review',
  'reimport-paged-replay',
  'reimport-repeated-initial',
  'reimport-repeated-review',
  'reimport-ambiguous-initial',
  'reimport-ambiguous-review',
  'reimport-tamper-proof',
  'reimport-before-commit-initial',
  'reimport-before-commit-interruption',
  'reimport-before-commit-recovery',
  'reimport-after-commit-initial',
  'reimport-after-commit-interruption',
  'reimport-after-commit-recovery',
  'reimport-uncertain-initial',
  'reimport-uncertain-interruption',
  'reimport-uncertain-recovery',
  'reimport-path-loss-initial',
  'reimport-path-loss-review',
  'reimport-path-loss-recovery',
  'reimport-reselection-initial',
  'reimport-reselection-interruption',
  'reimport-reselection-required',
  'reimport-reselection-preserved',
  'restart-before-review',
  'path-loss-recovery',
  'continuity-exact-sample',
  'continuity-synthetic-a',
  'continuity-identity-review-recovery',
  'continuity-synthetic-b',
  'abandon-stage',
  'abandon-recovery',
  'legacy-review-initial',
  'legacy-review-recovery',
  'before-paint-initial',
  'before-paint-recovery',
  'abandon-failure-stage',
  'abandon-failure-interruption',
  'abandon-failure-retry',
  'abandon-interruption-stage',
  'abandon-interruption-interruption',
  'abandon-interruption-retry',
  'before-commit-initial',
  'before-commit-recovery',
  'after-commit-initial',
  'after-commit-recovery',
  'uncertain-initial',
  'uncertain-recovery',
  'word-suggestions-new',
  'word-accepted-empty-book',
  'word-all-inserted-accepted',
  'word-detail-beyond-first-page',
  'word-suggestions-notes', 'word-accepted-notes',
  'word-exact-review-recovery',
  'word-committed-recovery',
]);

const J01_LAUNCH_LOCATIONS = Object.freeze(
  J01_LAUNCH_SCENARIOS.flatMap((scenario) => [
    `launch-${scenario}-browser-acquisition`,
    `launch-${scenario}-renderer-target`,
  ]),
);

// Failure-only classification of J07's package-export assertions. Only these closed runner
// names can reach hosted output; exception detail, paths and renderer values remain excluded.
const J07_PACKAGE_EXPORT_ASSERTIONS = Object.freeze([
  'package-export-open', 'package-export-reviewed', 'package-export-lists-the-files',
  'package-export-service-review', 'package-export-fidelity-and-switches',
  'package-export-annotations-off', 'package-export-reviewed-without-annotations',
  'package-export-annotations-on', 'package-export-reviewed-with-annotations',
  'package-export-select-member', 'package-export-choose', 'package-export-prepared',
  'package-export-bound-to-the-folder', 'package-export-prepared-writes-nothing',
  'package-export-approve', 'package-export-written', 'package-export-history',
  'package-export-selected-subset-only', 'package-export-subset-close',
  'package-export-remaining-open', 'package-export-remaining-reviewed',
  'package-export-remaining-choose', 'package-export-remaining-prepared',
  'package-export-one-prepared-member', 'package-export-remaining-approve',
  'package-export-remaining-written', 'package-export-two-subset-receipts',
  'package-export-folder-files', 'package-export-docx-publication', 'package-export-docx-news-release',
  'package-export-manifest-words', 'package-export-not-in-export-records',
  'package-export-close', 'package-export-closed', 'package-export-without-forbidden-words',
  'package-archive-open', 'package-archive-reviewed', 'package-archive-route', 'package-archive-choose',
  'package-archive-prepared', 'package-archive-prepared-writes-nothing', 'package-archive-approve',
  'package-archive-written', 'package-archive-members', 'package-archive-member-bytes', 'package-archive-checksums',
  'package-archive-history', 'package-archive-receipt', 'package-archive-close',
]);
const J07_PACKAGE_EXPORT_FAILURES = new Map([
  ...J07_PACKAGE_EXPORT_ASSERTIONS.map((name) => ['J-07/' + name, name]),
  ['J-07/renderer-evaluate', 'package-export-renderer-evaluate'],
]);
const J07_PACKAGE_EXPORT_IO = Object.freeze({
  ENOENT: 'package-export-io-absent', EEXIST: 'package-export-io-exists',
  EACCES: 'package-export-io-access', EPERM: 'package-export-io-permission',
  EBUSY: 'package-export-io-busy',
});
const J07_PACKAGE_EXPORT_FAILURE_LOCATIONS = Object.freeze([
  ...J07_PACKAGE_EXPORT_FAILURES.values(), ...Object.values(J07_PACKAGE_EXPORT_IO),
]);

export function j07PackageExportFailureLocation(location, error) {
  if (location !== 'package-export' || !(error instanceof Error)) return location;
  return J07_PACKAGE_EXPORT_FAILURES.get(error.message) ??
    (typeof error.code === 'string' && Object.hasOwn(J07_PACKAGE_EXPORT_IO, error.code) ? J07_PACKAGE_EXPORT_IO[error.code] : location);
}

const J14_DARK_PASS_LOCATIONS = Object.freeze(['j14-dark-pass', 'j14-dark-pass-theme-applied', 'j14-dark-pass-forced-colors-wins', 'j14-dark-pass-restored', 'j14-dark-pass-settled']);

export const JOURNEY_LOCATIONS = Object.freeze({
  'J-01': Object.freeze([
    'import-page-primary-visible', 'fidelity-one-sentence', 'single-answer-sentences',
    ...J14_DARK_PASS_LOCATIONS,
    'entry',
    'cli',
    'controller-network-denial',
    'controller-imports',
    'renderer-ready',
    'landing-action-ready',
    'landing-target-transition',
    'reimport-pre-review',
    // Issue #412 (S63): a reimport's rows resolved, its commit, where it lands, and the Book's records after it — so a
    // hosted failure names the step rather than the launch before it.
    'reimport-resolve',
    'reimport-commit',
    'reimport-landed',
    'reimport-history',
    // Issue #1521: a populated Book's records through 工作概览 by real input, once the 历史与恢复 row is gone.
    'book-records-reachable',
    // Issue #1682: 导入新版本… from 工作概览 and from the manuscript's save menu, and the question a dropped file asks there.
    'new-version-overview-entry',
    'new-version-menu-entry',
    'drop-question-overview',
    'drop-question-editor',
    // The source-only intake of a PDF: identified from its bytes, refused as editable, retained.
    'synthetic-pdf-identity',
    'source-only-pdf-landing',
    'source-only-pdf-stage',
    'source-only-pdf-target',
    'source-only-pdf-format',
    'source-only-pdf-target-select',
    'source-only-pdf-relationship',
    'source-only-pdf-relationship-only-source',
    'source-only-pdf-reason',
    'source-only-pdf-relationship-select',
    'source-only-pdf-title',
    'source-only-pdf-no-fidelity',
    'source-only-pdf-review-action',
    'source-only-pdf-review',
    'source-only-pdf-review-boundary',
    'source-only-pdf-commit',
    'source-only-pdf-imported',
    'source-only-pdf-completion-acknowledged',
    'source-only-pdf-completion-wording',
    'source-only-pdf-completion-identities',
    'source-only-pdf-view-source',
    'source-only-pdf-record-format',
    // The converted intake of a `.txt`: identified, converted to a DOCX working representation,
    // read as an editable Manuscript with the original retained as the digest of record.
    'synthetic-txt-identity',
    'text-manuscript-landing',
    'text-manuscript-stage',
    'text-manuscript-target',
    'text-manuscript-format',
    'text-manuscript-target-select',
    'text-manuscript-relationship',
    'text-manuscript-relationship-both',
    'text-manuscript-relationship-select',
    'text-manuscript-title',
    'text-manuscript-conversion-note',
    'text-manuscript-fidelity-clean',
    'text-manuscript-review-action',
    'text-manuscript-review',
    'text-manuscript-review-conversion-note',
    'text-manuscript-commit',
    'text-manuscript-imported',
    'text-manuscript-completion-acknowledged',
    'text-manuscript-completion-wording',
    'text-manuscript-view-source',
    'text-manuscript-record-conversion',
    // The converted intake of a legacy `.doc`: identified from its content, read through the
    // legacy-Word converter, and committed under the degradation decision the conversion caused.
    // Local-only material (ADR 0079 §5), so these locations are reachable only where the developer
    // has the document; absent, the Journey discloses the skip instead of reaching any of them.
    'local-doc-identity',
    'doc-manuscript-landing',
    'doc-manuscript-stage',
    'doc-manuscript-target',
    'doc-manuscript-format',
    'doc-manuscript-target-select',
    'doc-manuscript-relationship',
    'doc-manuscript-relationship-both',
    'doc-manuscript-relationship-select',
    'doc-manuscript-title',
    'doc-manuscript-conversion-note',
    'doc-manuscript-fidelity-degraded',
    'doc-manuscript-blocks',
    'doc-manuscript-review-action',
    'doc-manuscript-review',
    'doc-manuscript-review-conversion-note',
    'doc-manuscript-degradation-accept',
    'doc-manuscript-degradation-accepted',
    'doc-manuscript-commit',
    'doc-manuscript-imported',
    'doc-manuscript-completion-acknowledged',
    'doc-manuscript-completion-wording',
    'doc-manuscript-view-source',
    'doc-manuscript-record-conversion',
    'review',
    'review-contract',
    'review-acceptance',
    'commit',
    'completion-visibility-transition',
    'continuity-review',
    'legacy-review',
    'retention-review',
    'structure-review',
    'imported-marks-review',
    'imported-marks-record',
    'imported-marks-editor',
    'imported-marks-apply',
    'before-paint-review',
    'before-commit-review',
    'after-commit-review',
    'uncertain-review',
    'editor',
    ...J01_LAUNCH_LOCATIONS,
    'window-close',
    ...J01_COMPLETION_LOCATIONS,
    // #1771 W6: the surface Google's Search Suggestions are drawn on, in an Electron of its own.
    'search-suggestions-surface',
    'word-suggestions-new',
    'word-accepted-empty-book',
    'word-all-inserted-accepted',
    'word-detail-beyond-first-page',
    'word-suggestions-notes', 'word-accepted-notes',
  ]),
  'J-02': Object.freeze([
    'comments-responsive-pane',
    ...J14_DARK_PASS_LOCATIONS,
    'entry',
    'renderer-ready',
    'renderer-ready-flag',
    'renderer-ready-landing',
    'import-stage',
    // Where staging stood when its bound passed (#621).
    'import-stage-reading',
    'import-stage-parsing',
    'import-stage-recording',
    'import-stage-screen',
    'import-stage-unreadable',
    'import-review',
    'import-commit',
    'import-editor-open',
    'panels-geometry',
    'protection-header-baseline',
    'protection-panel-geometry',
    'bounded-workspace',
    'cooperative-position-input',
    'cooperative-position-resolve',
    'cooperative-position-percent',
    'cooperative-position-first-block',
    'cooperative-position-window-bound',
    'cooperative-position-late',
    'cooperative-position-stabilize',
    'cooperative-search-start',
    'cooperative-search-reentry',
    'cooperative-edit-during-search',
    'cooperative-journal-ack',
    'cooperative-cursor-continuity',
    'cooperative-search-close',
    'authoritative-mutation-drain',
    'bounded-exclusions',
    'search-replace',
    'milestone-form',
    'milestone-save-dispatch',
    'milestone-r2-resolution',
    'milestone-r2-ipc-diagnostic-unavailable-recovery-object-absent',
    'milestone-r2-ipc-diagnostic-unavailable-partial-object-present',
    'milestone-r2-ipc-diagnostic-unavailable-promoted-object-present',
    'milestone-r2-no-flush-invoke-recovery-object-absent',
    'milestone-r2-no-flush-invoke-partial-object-present',
    'milestone-r2-no-flush-invoke-promoted-object-present',
    'milestone-r2-flush-pending-recovery-object-absent',
    'milestone-r2-flush-pending-partial-object-present',
    'milestone-r2-flush-pending-promoted-object-present',
    'milestone-r2-flush-error-recovery-object-absent',
    'milestone-r2-flush-error-partial-object-present',
    'milestone-r2-flush-error-promoted-object-present',
    'milestone-r2-flush-result-no-save-invoke-recovery-object-absent',
    'milestone-r2-flush-result-no-save-invoke-partial-object-present',
    'milestone-r2-flush-result-no-save-invoke-promoted-object-present',
    'milestone-r2-save-pending-recovery-object-absent',
    'milestone-r2-save-pending-partial-object-present',
    'milestone-r2-save-pending-promoted-object-present',
    'milestone-r2-save-error-recovery-object-absent',
    'milestone-r2-save-error-partial-object-present',
    'milestone-r2-save-error-promoted-object-present',
    'milestone-r2-save-result-renderer-not-r2-recovery-object-absent',
    'milestone-r2-save-result-renderer-not-r2-partial-object-present',
    'milestone-r2-save-result-renderer-not-r2-promoted-object-present',
    'milestone-save-ipc-order',
    'milestone-search-state-stale',
    'milestone-authoritative-ready',
    'milestone-undo-drain',
    'milestone-close-risk-stable',
    'restart-browser-close',
    'launch-initial-browser-acquisition',
    'launch-initial-post-acquisition-cancellation',
    'launch-initial-renderer-cdp-session',
    'launch-initial-renderer-target-query',
    'launch-initial-renderer-target-classification',
    'launch-initial-renderer-target-cardinality',
    'launch-initial-renderer-target-wait',
    'launch-initial-renderer-target-timeout',
    'launch-initial-renderer-target-attach',
    'launch-initial-renderer-runtime-enable',
    'launch-restart-browser-acquisition',
    'launch-restart-post-acquisition-cancellation',
    'launch-restart-renderer-cdp-session',
    'launch-restart-renderer-target-query',
    'launch-restart-renderer-target-query-single-instance-lock',
    'launch-restart-renderer-target-query-startup-runtime',
    'launch-restart-renderer-target-query-startup-arguments',
    'launch-restart-renderer-target-query-startup-data-root',
    'launch-restart-renderer-target-query-startup-shell-root',
    'launch-restart-renderer-target-query-startup-electron-ready',
    'launch-restart-renderer-target-query-startup-service-ready',
    'launch-restart-renderer-target-query-startup-renderer-first-paint',
    'launch-restart-renderer-target-query-startup-readiness-signal',
    'launch-restart-renderer-target-query-browser-disconnected-multiple-startup-markers',
    'launch-restart-renderer-target-query-browser-disconnected-no-startup-marker',
    'launch-restart-renderer-target-query-session-closed-connected',
    'launch-restart-renderer-target-query-rejected-connected',
    'launch-restart-renderer-target-classification',
    'launch-restart-renderer-target-cardinality',
    'launch-restart-renderer-target-wait',
    'launch-restart-renderer-target-timeout',
    'launch-restart-renderer-target-attach',
    'launch-restart-renderer-runtime-enable',
    'restart-reopen',
    // Issue #1127: the restart launch leaves the Manuscript screen through the workbench and reopens it once.
    'screen-lifecycle-place',
    'screen-lifecycle-leave',
    'screen-lifecycle-reopen',
    'screen-lifecycle-one-edit',
    'j14-composition-focus',
    'j14-ime-command-guard',
    'j14-ime-command-guard-window-unfocused',
    'j14-ime-command-guard-editor-unfocused',
    'j14-ime-command-guard-composition-absent',
    'j14-ime-command-guard-command-ran',
    'j14-ime-command-guard-status-missing',
    'j14-keyboard-search-focus',
    // Issue #579: which precondition of ⌘F was missing, or what the command did instead.
    'j14-keyboard-search-focus-composition-open',
    'j14-keyboard-search-focus-window-unfocused',
    'j14-keyboard-search-focus-editor-unfocused',
    'j14-keyboard-search-focus-guard-announced',
    // Issue #591: the ⌘F keydown never reached the page, or reached it without the platform's modifier.
    'j14-keyboard-search-focus-key-not-received',
    'j14-keyboard-search-focus-modifier-missing',
    'j14-keyboard-search-focus-no-focus-move',
    'j14-visible-focus',
    'j14-keyboard-focus-keeps-window',
    'j14-keyboard-focus-keeps-window-precondition',
    'j14-keyboard-focus-keeps-window-paged',
    // Issue #604: what the focus found when nothing was revealed.
    'j14-keyboard-focus-keeps-window-no-reveal-window-unfocused',
    'j14-keyboard-focus-keeps-window-no-reveal-caret-elsewhere',
    'j14-keyboard-focus-keeps-window-no-reveal-caret-outside',
    'j14-keyboard-focus-keeps-window-no-reveal-caret-none',
    'j14-keyboard-focus-keeps-window-no-reveal-moved-back',
    'j14-keyboard-focus-keeps-window-no-reveal',
    'j14-top-edge-pages-back-once',
    'j14-top-edge-pages-back-once-bounced',
    'j14-keyboard-window-crossing',
    'j14-keyboard-window-crossing-went-backward',
    'j14-fine-scroll-window-crossing',
    'j14-zoom-200-reflow',
    'j14-forced-colors',
    // Issue #951 (wave 12 slice 12a): 专注模式, the reading typography and Editing Protection Mode, after every stage above.
    'view-emulation-reset',
    'typography-defaults',
    'focus-mode-enter',
    'focus-mode-esc',
    'protection-arm',
    'protection-initial-bound',
    'protection-enter',
    'protection-blocked-action',
    'protection-blocked-close',
    'protection-auto-retry',
    'protection-retry-recovery',
    'protection-reversed-input',
    'protection-reversed-recovery',
    'protection-capacity-fill',
    'protection-ime-reserve',
    'protection-read-only',
    'protection-read-only-recovery',
    'structure-split',
    'structure-undo-redo',
    'structure-merge',
    'structure-rapid-queue',
    'structure-queue-retry',
    'structure-heading-enter',
    'completion-browser-close',
    'completion-fixture-survived',
    'completion-cleanup',
  ]),
  'J-08': Object.freeze([
    'reply-draft-kept',
    'comments-inline-reply-column',
    'comments-inline-reply-overlay',
    'comments-connector-reply-overlay',
    ...J14_DARK_PASS_LOCATIONS,
    'entry',
    'controller-loopback-sentinel',
    'controller-imports',
    'baseline-import-and-snapshot',
    'clean-reopen',
    'acknowledged-interruption-with-lower-priority-import',
    'recovery-priority-comparison-view-defer',
    'snapshot-newest-mismatch-fallback',
    'snapshot-mismatch-and-orphan-cleanup',
    'snapshot-incomplete',
    'snapshot-newest-missing-fallback',
    'snapshot-missing',
    'descendant-restore',
    'persistent-marker-and-later-milestone',
    'snapshot-none-interruption',
    'snapshot-none-comparison',
  ]),
  'J-12': Object.freeze([
    'review-preference-lifecycle',
    ...J14_DARK_PASS_LOCATIONS,
    'entry',
    'controller-loopback',
    'controller-imports',
    'upgrade-release-library',
    'upgrade-failure',
    'upgrade-decline',
    'upgrade-launch', 'upgrade-consent', 'upgrade-progress', 'upgrade-notice', 'upgrade-home',
    'upgrade-fallback-launch', 'upgrade-fallback-consent', 'upgrade-fallback-progress',
    'upgrade-fallback-notice', 'upgrade-fallback-home',
    'upgrade-card',
    'upgrade-retained-rollback',
    'upgrade-backup-rollback',
    'upgrade-package',
    'first-run-card',
    'first-run-card-wide',
    'first-run-card-gate',
    'first-run-data-location-settings',
    'first-run-model-step',
    'first-run-import-step',
    'first-run-help',
    'first-review-help-book',
    'first-book-review-wide',
    'first-book-review-gate',
    'first-run-skip-persists',
    'sample-book-import',
    'guided-strip',
    'offline-empty-and-import',
    'settings-lands-on-model-service',
    'distinct-and-duplicate-book-routing',
    'serialized-newest-route-wins',
    'background-state-no-focus-and-later-revision',
    'close-risk-route-preservation',
    'close-risk-same-window-request',
    'close-risk-cross-window-focus',
    'close-risk-cross-window-request',
    'close-risk-capability-preservation',
    'background-journal-non-focus-steal',
    'exact-immutable-history',
    'sender-owned-import-draft',
    'sender-owned-editor-capabilities',
    'sender-owned-editor-capabilities-import-b',
    'sender-owned-editor-capabilities-seed-b',
    'sender-owned-editor-capabilities-foreign-manuscript',
    'sender-owned-editor-capabilities-start-search',
    'sender-owned-editor-capabilities-foreign-job',
    'sender-owned-editor-capabilities-complete-search',
    'sender-owned-editor-capabilities-foreign-search',
    'sender-owned-editor-capabilities-preview',
    'sender-owned-editor-capabilities-foreign-preview',
    'sender-owned-editor-capabilities-final',
    'effect-before-route-arrival-order',
    'existing-book-source-commit-preflight',
    'restart-and-data-location',
    'screen-return-origins',
    'diagnostics-bundle-export',
    'model-service-first-save',
    'model-one-model-setup',
    'model-effort-defaults-wide',
    'model-effort-defaults-gate',
    'dispatch-model-wide',
    'dispatch-model-gate',
    'model-service-openai-text-contract',
    'model-service-openai-restart-removal',
    'model-service-search-backends',
    'model-service-restart-and-replace',
    // Issue #434 (S86a): 导出数据库 with a credential protected.
    'database-export',
    // Issue #434 (S86c, S86d): 导入数据库 — 替换本机全部数据, 只导入其中的图书 and 回退到替换前的数据, each completed at AI7's next start.
    'database-import-replace',
    'database-import-merge',
    'database-import-roll-back',
    'model-service-remove-and-restart',
    'evaluation-calibration-settings',
  ]),
  'J-15': Object.freeze([
    ...J14_DARK_PASS_LOCATIONS,
    'entry',
    'controller-loopback',
    'controller-imports',
    'initial-empty-book',
    'install-disabled',
    'install-effect',
    'enable-current-book',
    'enable-effect',
    'restart-persistence',
    'restart-open-book-a',
    'restart-book-a-route-error',
    'restart-enabled-book-a',
    'restart-book-a-disabled',
    'restart-book-a-unavailable',
    'second-book-disabled',
    'accessibility-reflow-forced-colors',
    'knowledge-guidelines',
    'standard-table-workbook-preview',
    'standard-table-unavailable',
    'knowledge-guideline-import',
    'knowledge-library-use',
    'j14-knowledge-keyboard',
    'j14-knowledge-reflow-forced-colors',
    'knowledge-guideline-restart',
    'knowledge-house-words',
    'knowledge-procedures',
    'knowledge-library-add',
    'knowledge-library-attention',
    'knowledge-library-decide',
    // 资料索引 (Issue #428, S80a).
    'knowledge-library-index',
    // 相似段落检索 at once, nothing to build (Issue #892; R5-F2c).
    'knowledge-library-index-search',
    'j14-library-reflow-forced-colors',
    'knowledge-library-bounded-readers',
    'knowledge-library-index-translation',
    // 资料索引 of HTML, EPUB, ODT and RTF (Issue #428), and a PDF's text layer with page anchors (Issue #892).
    'knowledge-library-index-formats',
    'knowledge-earlier-exemplar-import',
    // 外部 Skill 的更新 (Issue #89, S33): check from a file, an inert candidate, explicit adoption, the Artifact Update Rule, rollback.
    'skill-update-seed',
    'skill-update-check-from-file',
    'skill-update-candidate-inert',
    'skill-update-adopt',
    'skill-update-new-revision-not-enabled',
    'skill-update-rule-create',
    'skill-update-rule-clean-auto-adopt',
    'skill-update-rollback-current-selection',
    'zero-activity',
    'word-persisted-source-lineage',
  ]),
  'J-03': Object.freeze([
    ...J14_DARK_PASS_LOCATIONS,
    'entry',
    'controller-loopback',
    'controller-imports',
    'exact-sample1',
    'renderer-ready',
    'renderer-api-boundary',
    'renderer-task-api',
    'renderer-zero-execution-api',
    'sample1-import',
    'sample1-import-target',
    'sample1-import-relationship',
    'sample1-import-title',
    'sample1-import-review',
    'sample1-import-completed',
    'task-prerequisites-unavailable',
    'artifact-revision2',
    'artifact-install',
    'artifact-enable',
    'artifact-enabled',
    'model-setup-remove',
    'model-settings-ready',
    'model-credential-saved',
    'model-credential-removed',
    // Issue #936 (S11c): 设置 › 服务 › 用量 and 设置 › 本机 › 键盘与无障碍 › 快捷键 from the landing's settings row.
    'usage-settings',
    'usage-price-saved',
    'keyboard-settings',
    'help-f1',
    'keyboard-remap-refused',
    'keyboard-remap-saved',
    'keyboard-ime-guard',
    'keyboard-remap-dispatch',
    'keyboard-restore-default',
    'editorial-book-switcher',
    'sidebar-settings-pinned',
    'sidebar-long-book-list',
    'sidebar-current-book-pin',
    'editorial-disclosure-motion',
    'acknowledged-edit',
    'j14-ime-focus',
    'j14-reflow-forced-colors',
    'plan-prepared',
    // Issue #418 (S72): the Task Drawer beside the card — its two modes, the keyboard, the column at
    // 1120 px and the overlay below, 200% and forced colours, and the one side slot it shares with 导航.
    'drawer-plan-compact',
    // Issue #420 (S74a): the authorization bar in the drawer's footer, record-only for this Task (ADR 0055).
    'drawer-bar-record-only',
    'drawer-plan-full',
    'drawer-keyboard',
    'drawer-push-overlay',
    'drawer-reflow-forced-colors',
    'drawer-one-slot-with-navigation',
    'cross-book-route-guard',
    // Issue #420 (S74a): 保存草稿 records nothing; the recording is the bar's 开始任务; then the way to the record.
    'drawer-save-draft',
    'authorization-recorded',
    'drawer-authorization-refresh',
    'drawer-run-link',
    'foreground-boundary-check',
    'post-authorization-edit',
    'restart-immutable',
    'drawer-restart-mode',
    'zero-activity',
  ]),
  'J-04': Object.freeze([
    ...J14_DARK_PASS_LOCATIONS,
    'entry',
    'controller-loopback',
    'controller-imports',
    'exact-sample1',
    'renderer-ready',
    'renderer-api-boundary',
    'renderer-analysis-api',
    'renderer-zero-execution-api',
    'sample1-import',
    'sample1-import-target',
    'sample1-import-relationship',
    'sample1-import-title',
    'sample1-import-review',
    'sample1-import-completed',
    'analysis-prerequisites-unavailable',
    'procedure-library-starts',
    'artifact-revision2',
    'artifact-install',
    'artifact-enable',
    'artifact-enabled',
    'model-setup-remove',
    'model-settings-ready',
    'model-credential-saved',
    'model-credential-removed',
    'book-reopen',
    'j14-reflow-forced-colors',
    'coverage-manifest',
    // Issue #418 (S72): the plan the preparation froze, in the Task Drawer beside ②A.
    'analysis-plan-drawer',
    // Issue #420 (S74a): the drawer's authorization bar before the start and, the Run settled, after it.
    'authorize-dispatch',
    'result-set-revision',
    'analysis-bar-started',
    'cross-unit-reduction',
    'assurance-sampling',
    'run-report',
    'return-to-range',
    'historical-policy-fixture',
    'historical-policy-startup',
    'historical-policy-result-wide',
    'historical-policy-result-gate',
    'restart-immutable',
    'acknowledged-edit-stale',
    'update-controls-disclosed',
    'sync-current-prepare',
    'sync-current-dispatch',
    'sync-current-revision',
    'reanalyze-range-select',
    'reanalyze-range-prepare',
    'reanalyze-range-dispatch',
    'reanalyze-range-revision',
    'reanalyze-book-prepare',
    'reanalyze-book-dispatch',
    'reanalyze-book-revision',
    'revision-history',
    'history-open-read-only',
    'restart-history',
    'recorded-retained-pause',
    'safe-retry-relaunch',
    'safe-retry-prepare',
    'safe-retry-dispatch',
    'safe-retry-adaptation',
    'plan-revision-prepare',
    'plan-revision-drift',
    // Issue #418 (S72 D8): the drift in the drawer's words; then #288's range, the one version 2 froze.
    'plan-revision-drawer-diff',
    'second-book-plan-revision',
    'open-plan-revision',
    'launch-options-wide',
    'launch-options-gate',
    // Issue #420 (S74a A4): a changed plan's bar offers 重新确认计划 and 查看计划修订, and no start.
    'plan-revision-bar',
    'plan-revision-stale-authorize',
    'plan-revision-revert',
    'plan-revision-reconfirm',
    'plan-revision-drawer-range',
    'plan-edit-open',
    'plan-edit-remove',
    'plan-edit-discard',
    'j14-plan-edit-keyboard',
    'plan-edit-update',
    'plan-revision-dispatch',
    'plan-revision-edit-unchanged',
    // Connectivity Wait (Issue #502): 离线, 联网后开始任务, 取消, and Reconnect Preflight admitting the Run.
    'connectivity-offline-bar',
    'connectivity-start-when-online',
    'connectivity-cancel',
    'connectivity-wait-again',
    'connectivity-online-dispatch',
    // 快速开始 (Issue #421): 设为快速开始默认…, a quick start that stops at its plan offline, one that starts, and 停用.
    'quick-start-set-rule',
    'quick-start-fallback',
    'quick-start-started',
    'quick-start-rules-page',
    'review-relaunch',
    'review-destination',
    'dispatch-model-choice',
    'evaluation-relaunch-references',
    'task-status-finished',
    'review-sheet',
    'review-sheet-form',
    'review-prepare',
    'review-bar-ready',
    'review-offline-bar',
    'review-start-when-online',
    'review-online-dispatch',
    'review-authorize',
    'review-synthesis-wide',
    'review-synthesis-gate',
    // Issue #952: 发现 lists the settled Run's findings, opens one, and drops the one 审阅 disposed.
    'book-findings-center',
    'review-marks-on-manuscript',
    'review-batch-apply',
    'review-guessed-position-tag-wide',
    'review-guessed-position-tag-gate',
    'review-repeated-occurrence-result',
    'review-ignore-with-reason',
    'book-findings-disposition',
    'review-report',
    'review-report-export',
    'review-report-export-wide',
    'review-report-export-gate',
    'review-coverage-moves',
    // Issue #425 (S70): 资料与记录 › 来源与证据 reads this Book's provider-free answer — nothing retained, nothing to save.
    'research-evidence-source-view',
    'review-return-to-analysis',
    'zero-activity',
    // Issue #1022: the authorized overlap/Unicode mark, Apply and reversal variation.
    'review-overlap-relaunch',
    'review-overlap-synthetic-edits',
    // Issue #1506: 生成统合总结 on the overlap Book's 暂缺 summary, at both window sizes.
    'review-synthesis-only',
    'review-synthesis-only-wide',
    'review-synthesis-only-gate',
    // Issue #1430: 导出审阅报告（DOCX） in one click on the overlap Book, its published DOCX read back.
    'review-report-docx-one-step',
    // #1770 C2: 审阅卡片的反馈 on the overlap Book — a second Run's pending finding, a really refused send, the seeded record read
    // a page at a time, 记为长期偏好, restart, both themes, the stale refusals and the one Apply.
    'finding-feedback-review',
    'finding-feedback-refused-send',
    'model-comparison-refused',
    'finding-feedback-seed',
    'finding-feedback-history',
    'model-comparison-result',
    'finding-feedback-remember',
    'finding-feedback-restart',
    'finding-feedback-themes',
    'finding-feedback-stale',
    'finding-feedback-apply',
    'finding-feedback-undone',
    // Issue #901: 事实核查 at its levels on a fresh sample1 Book — the selector, the Evidence Workspace, a review decision, a
    // Correction Proposal that keeps 证据核查未完成.
    'factual-level-plan',
    'factual-evidence-workspace',
    // Issue #1174: the factual finding's review card and mark card list the result's sources.
    'factual-card-evidence',
    // Issue #1683: the collapsed and expanded fact card in ordinary mode, and a web source opened and copied by pointer.
    'factual-card-ordinary',
    'factual-card-source-open',
    // #1771 W5: a Run without the model's own web tools claims nothing of them and starts or opens nothing.
    'factual-native-web-none',
    // #1771 W6: Google 搜索建议 as the shipped strip shows them, over a synthetic picture (e2e/native-web-suggestions-ui.mjs).
    'native-web-suggestions-ui',
    'factual-review-decision',
    'factual-correction-proposal',
    // Issue #922 (slice 7f): a 自定义分析维度 written in 知识库 › 工序与规则, run from ②A's 自定义 tab, its answers read there.
    'custom-dimension-define',
    'custom-dimension-run',
    'custom-dimension-tab',
    'retained-finding-sources',
  ]),
  // J-05, first slice (Issue #407): Editorial Marks. Each stage is one thing an editor does with a
  // mark, so a hosted failure names the behaviour that broke and not the Journey alone.
  'J-05': Object.freeze([
    'selection-menu-swatches', 'comments-header-add', 'mark-draft-kept',
    'comments-inline-apply-column',
    'comments-inline-apply-overlay',
    'comments-connector-apply-overlay',
    // Issue #1523: 下一条待处理 across pages, keyboard triage and the Book's count, docked and as the overlay.
    'comments-triage-column',
    'comments-triage-overlay',
    'editor-revision',
    'ai-locks',
    'scoped-dispatch-wide',
    'scoped-dispatch-gate',
    'selected-fast-text-scope-refusal',
    ...J14_DARK_PASS_LOCATIONS,
    'entry',
    'controller-loopback-sentinel',
    'controller-imports',
    'import-and-open',
    'selection-menu-empty',
    'selection-menu-cross-paragraph',
    'selection-menu-groups',
    'selection-menu-keys',
    'mark-highlight',
    'mark-annotation',
    'mark-editor-note',
    'mark-change-suggestion',
    'rail-lanes',
    'suggestion-decisions',
    'apply-accept-and-apply',
    'apply-reverse',
    'apply-drift-refused',
    'mark-conversions',
    'marks-follow-edits',
    'clipboard-commands',
    'j14-marks-zoom-200-reflow',
    'menu-stays-open-at-the-pane-edge',
    'menu-stays-open-at-the-pane-edge-never-opened',
    'menu-stays-open-at-the-pane-edge-closed-by-pane-scroll',
    'menu-stays-open-at-the-pane-edge-closed-by-window-resize',
    'menu-stays-open-at-the-pane-edge-closed-otherwise',
    'menu-stays-open-at-the-pane-edge-click-point-off-screen',
    'menu-stays-open-at-the-pane-edge-above-the-window',
    'menu-stays-open-at-the-pane-edge-left-of-the-window',
    'menu-stays-open-at-the-pane-edge-right-of-the-window',
    'menu-stays-open-at-the-pane-edge-pane-grew',
    'menu-stays-open-at-the-pane-edge-page-scrolls-sideways',
    'j14-marks-forced-colors',
    // The keyboard path names the precondition a step found missing, because a hosted runner says
    // nothing but the stage: the pattern `cooperative-position-*` set for J-02.
    'marks-keyboard-menu-open',
    'marks-keyboard-menu-open-window-moved',
    'marks-keyboard-menu-open-editor-read-only',
    'marks-keyboard-menu-open-no-menu',
    'marks-keyboard-menu-open-selection-menu',
    'marks-keyboard-menu-open-other-mark',
    'marks-keyboard-menu-open-unfocused',
    'marks-keyboard-menu-activate',
    'marks-keyboard-menu-activate-menu-still-open',
    'marks-keyboard-menu-activate-no-card',
    'marks-keyboard-menu-return',
    'marks-keyboard-menu-return-card-still-open',
    'marks-keyboard-menu-return-focus-elsewhere',
    'palette-jade',
    'marks-settled-before-restart',
    'marks-survive-restart',
    'palette-default-restored',
    'apply-lost-acknowledgement',
    'apply-receipt-four-states',
    'proposal-workspace-offer',
    'proposal-decision-draft-batch',
    'proposal-decision-record',
    'structure-split',
    'structure-undo-across-apply',
    'structure-undo-takes-back-apply',
    'apply-undone-by-ctrl-z',
    'structure-merge',
    'structure-split-keeps-reversal',
    'selection-span-draft',
    'selection-span-review-choices-wide',
    'selection-span-review-choices-gate',
    'local-common-word-check',
    'local-check-exact-sample1',
    'review-notice-header-band',
    'review-reject-after-join',
    'review-keyboard-wide',
    'review-keyboard-gate',
    'marks-paging-wide',
    'marks-paging-gate',
    'review-mechanical-batch-confirm',
    'review-batch-undo-after-leaving',
    'review-batch-undo-wide',
    'review-batch-undo-gate',
    'dispatch-review-wide',
    'dispatch-review-gate',
    'dispatch-chooser-wide',
    'dispatch-chooser-gate',
    'completion-browser-close',
    'completion-cleanup',
  ]),
  // J-06 (Issue #57, plan slice S22; ADR 0085): 稿件冲突 of a single 修改建议 — its three texts, the §2 line, the
  // Resolution Draft across a restart, the three ways out and a reversal's Correction Proposal. Each stage is
  // one thing an editor does or finds, so a hosted failure names the behaviour that broke.
  'J-06': Object.freeze([
    ...J14_DARK_PASS_LOCATIONS,
    'entry',
    'controller-loopback-sentinel',
    'controller-imports',
    'import-and-open',
    'conflict-open',
    'conflict-three-texts',
    'safe-merge-line',
    'draft-quick-actions',
    'draft-undo-redo',
    'draft-edited-unit',
    'draft-restart',
    'new-version',
    'new-version-applied',
    // Issue #745: the selection menu stands through the pane moving on its own, before or after it is drawn, and closes
    // on the reader's wheel over the pane.
    'menu-pane-scroll',
    'keep-current',
    'defer',
    // Issue #424 (S78): 待我处理 lists the conflict put aside, and its 解决冲突… opens 稿件冲突 of that suggestion.
    'attention-conflict-row',
    'reversal',
    'reversal-correction-applied',
    'j14-conflict-keyboard',
    'j14-conflict-zoom-200-reflow',
    'j14-conflict-forced-colors',
    'restart-keeps-every-record',
    'zero-activity',
    'completion-browser-close',
    'completion-cleanup',
  ]),
  // J-07 (Issue #414, plan slice S65): ⑥ 发稿 — Milestone Versions and 设为发稿版本. Each stage is one thing an
  // editor does or finds on 交付物, so a hosted failure names the behaviour that broke.
  'J-07': Object.freeze([
    ...J14_DARK_PASS_LOCATIONS,
    'entry',
    'scoped-ai-edit',
    'scoped-ai-edit-derivative',
    'controller-loopback-sentinel',
    'controller-imports',
    'import-and-open',
    'deliverables-save-in-place', 'deliverables-before-milestone',
    'milestone-needs-a-purpose',
    'milestone-first-saved',
    'milestone-changed-since',
    'milestone-second-saved',
    'milestones-listed',
    'designate-form',
    'designate-confirmed',
    'designate-repeat-unchanged',
    'change-notice-after-edit',
    'designate-older-milestone',
    'export-note-added',
    'export-open-current',
    'export-fidelity-table',
    'export-save-dialog',
    'export-approved',
    'export-receipt-recorded',
    'export-file-parsed',
    'restart-keeps-everything',
    'actuals-prompt-and-words',
    'export-cancel-creates-nothing',
    'j14-designate-keyboard',
    'j14-deliverables-zoom-200-reflow',
    'j14-deliverables-forced-colors',
    'j14-export-keyboard',
    'j14-export-zoom-200-reflow',
    'j14-export-forced-colors',
    'export-pdf',
    'export-markdown',
    // Issue #415 (S66a): 交付 · 生产文档 — a document made from the Book's source material, edited and versioned on the
    // manuscript's own surface, and 本书不做.
    'documents-source-import',
    'documents-cards',
    'document-create',
    'document-edit-and-version',
    // Issue #415 (S66c): the document's Deliverable Workflow — 开始, 完成, 跳过 and 重新打开 with their reasons.
    'document-workflow',
    'document-workflow-start',
    'document-workflow-start-focus',
    'document-task-target',
    'document-workflow-complete',
    'document-workflow-skip-open',
    'document-workflow-skip-focus',
    'document-workflow-skip-unreasoned',
    'document-workflow-skip-reason',
    'document-workflow-skip-confirm',
    'document-workflow-reopen-open',
    'document-workflow-reopen-words',
    'document-workflow-reopen-confirm',
    'document-workflow-summary',
    'document-card-after-version',
    'document-not-for-this-book',
    // Issue #415 (S66b): 交付 — a Delivery Record of one saved version, its export, 交付后有修改 and 再交付….
    'document-deliver',
    'document-delivery-export',
    'document-changed-since-delivery',
    'document-redeliver',
    // Issue #416 (S67a): 图书交付包 — its conditions and routes, what it holds, v1, an unchanged repeat and v2.
    // Issue #429: a 定稿 评估记录 made through 评估's operations, so the package has one to name.
    'package-evaluation',
    'package-conditions',
    'package-not-for-this-book',
    'package-prepare',
    'package-v2',
    // Issue #416 (S67b): v2 exported into a chosen folder, file by file with receipts, and its history.
    'package-export',
    ...J07_PACKAGE_EXPORT_FAILURE_LOCATIONS,
    // Issue #426 (S68a): 维护事项 — a 勘误 recorded, written and concluded, and 撤回 of the current designation.
    'maintenance-cases',
    // Issue #426 (S68b): 维护事项待处理 — a waiting 替代 in 待我处理, opened back at its case, and cleared by an 归档.
    'maintenance-attention',
    'documents-restart',
    'knowledge-exemplars',
    'publication-actuals',
    // Issue #432 (S84a): 新建衍生稿件 · 写作任务 — a second Book's prerequisites, the sheet, the plan, the Run, the draft opened as the
    // Book's 宣传文章 in its 起草 phase, and its card.
    'writing-book',
    'writing-prerequisites',
    'model-credential-saved',
    'model-credential-removed',
    'writing-sheet',
    'writing-plan',
    'writing-run',
    // Issue #432 (S84b): the writing rule set from the settled plan, and a 快速开始 of the 宣传文章 that starts under it.
    'writing-rule',
    'writing-quick-start',
    'writing-draft',
    'writing-card',
    // Issue #428: a 评论文章 that lists a 资料库 item under 允许参考, read through the Material Index at the build its plan pins.
    'writing-library-material',
    'writing-preview-material',
    'writing-library-plan',
    'writing-library-draft',
    'multi-documents-ordinary',
    'multi-documents-ordinary-mode',
    'multi-documents-ordinary-blank',
    'multi-documents-ordinary-rename',
    'multi-documents-ordinary-import',
    'multi-documents-ordinary-identities',
    'multi-documents-ordinary-package',
    // Issue #1551: 衍生稿件's management page — the editor's one four-mode create form, a title renamed in place, and
    // 删除类别 asked in an app strip that names the category and its documents.
    'derivatives-management',
    'derivatives-management-blank',
    'derivatives-management-rename',
    'derivatives-management-import',
    'derivatives-management-source',
    'derivatives-management-writing',
    'derivatives-management-menus',
    'derivatives-management-category',
    // Issue #1682: a file dropped on 衍生稿件管理 and on a 衍生稿件 in the editor asks what it is; a file that is not DOCX is answered.
    'derivatives-drop',
    'derivatives-drop-editor',
    'derivatives-drop-text',
    'zero-loopback-requests',
    'completion-browser-close',
    'completion-cleanup',
  ]),
  // J-09 (Issue #424, plan slice S78): 待我处理 — the cross-Book attention view, its four groups and its count,
  // made from two Books of exact `sample1`; then concurrent Book work (Issue #49, plan slice S14) over a third — two
  // Runs at once, a third start 排队中, 暂停 handing its place over without taking focus, 取消任务, and each Run's
  // records kept to its own Book; two Book windows show the same attention state without taking manuscript focus (#632).
  // Each stage is one thing an editor does or finds, so a hosted failure names the
  // behaviour that broke.
  'J-09': Object.freeze([
    ...J14_DARK_PASS_LOCATIONS,
    'task-overview-continuous-enqueue',
    'task-status-running',
    'task-status-finished-overview',
    'entry',
    'controller-loopback-sentinel',
    'controller-imports',
    'exact-sample1',
    'renderer-api-boundary',
    'entry-in-the-sidebar',
    'task-overview-empty',
    'first-book-import',
    'first-book-prerequisites',
    'model-credential-saved',
    'model-credential-removed',
    'first-book-blocked-run',
    'count-after-blocked',
    'second-book-launch',
    'second-book-import',
    'second-book-completed-run',
    'attention-groups',
    'attention-count',
    'attention-writes-nothing',
    'open-blocked-run',
    'open-completion',
    'j14-attention-keyboard',
    'j14-attention-zoom-200-reflow',
    'j14-attention-forced-colors',
    'concurrent-third-book',
    'concurrent-first-run',
    'concurrent-second-run',
    'concurrent-queued-run',
    'j14-queued-forced-colors',
    'concurrent-attention',
    'concurrent-second-window',
    'concurrent-attention-in-both-windows',
    'palette-in-both-windows',
    'concurrent-pause',
    'concurrent-no-focus-theft',
    'concurrent-attention-updated-in-both-windows',
    'concurrent-observer-close',
    // A 修改建议 accepted and applied on 丙 while its Run holds a range in flight (Issue #632).
    'concurrent-apply-effect',
    'concurrent-cancel',
    'concurrent-isolation',
    // 后台分析登记 (Issue #95, plan slice S39): the disclosure, Escape, the Enrollment, the Run it starts in the background, its
    // record, revoking, and nothing started after.
    'background-enrollment-disclosure',
    'j14-background-keyboard',
    'background-enrollment-recorded',
    'j14-background-focus-kept',
    'background-change-dispatches',
    'background-run-record',
    // Issue #864: 暂停 holds what the Enrollment would start, and 续行 puts it back in force.
    'background-enrollment-paused',
    'background-enrollment-resumed',
    'background-revoke',
    'background-revoked-no-dispatch',
    'idle-start-choice',
    'idle-yield-to-foreground',
    'idle-yield-card-words',
    'idle-result-in-place',
    'model-question-launch',
    'model-question-notice',
    'model-question-decision-item',
    'model-question-answer-turn',
    'model-question-second-notice',
    'zero-loopback-requests',
    'completion-browser-close',
    'completion-cleanup',
  ]),
  // J-10 (Issue #422, plan slices S76a and S76b): a Run under way — its activity card and its controls; 暂停 with
  // 正在暂停 while the range in flight finishes, 已暂停, and 续行 in the same Run; 取消任务 with its inline Cancellation
  // Impact Summary, 正在取消, and 已取消 with what it read kept; and a Run AI7 closed under, 任务已中断 · 可续行 on the
  // next launch, and 续行 to its end.
  'J-10': Object.freeze([
    ...J14_DARK_PASS_LOCATIONS,
    'entry',
    'controller-loopback-sentinel',
    'controller-imports',
    'exact-sample1',
    'renderer-api-boundary',
    'notification-settings',
    'book-import',
    'book-prerequisites',
    'model-credential-saved',
    'model-credential-removed',
    'run-under-way',
    'activity-card',
    'run-controls',
    'pause-requested',
    'pause-holds',
    'paused',
    'resumed',
    'cancel-impact-summary',
    'cancel-keep-running',
    'j14-cancel-keyboard',
    'cancel-confirmed',
    'cancelling-holds',
    'j14-cancelling-forced-colors',
    'cancel-settled',
    'partial-revision-kept',
    'nothing-sent-after',
    'redo-from-cancelled',
    'redo-launch-bar',
    'redo-run-completed',
    'relaunch-for-second-book',
    'second-book-import',
    'second-run-held',
    'closed-under-run',
    'relaunched-resumable',
    'resumable-task-card',
    'resumed-after-restart',
    'third-book-import',
    'third-run-paused',
    'redo-summary',
    'redo-keep-plan',
    'j14-redo-keyboard',
    'redo-confirmed',
    'relaunch-for-clarification',
    'fourth-book-import',
    'ask-first-edit',
    'clarification-raised',
    'clarification-deferred',
    'clarification-waiting',
    'clarification-survives-restart',
    'clarification-places-held',
    'j14-clarification-keyboard',
    'clarification-answered',
    'answered-clarification-survives-restart',
    'answered-clarification-resumed',
    'relaunch-for-budget',
    'fifth-book-import',
    'budget-set',
    'budget-reached',
    'budget-partial-results',
    'budget-redo',
    'j14-budget-keyboard',
    'budget-redo-completed',
    'quiet-completion-notice',
    'relaunch-for-account-limit',
    'sixth-book-import',
    'account-limit-stop',
    'account-limit-resolve',
    'account-limit-resumed',
    'relaunch-for-outcome-unknown',
    'seventh-book-import',
    'outcome-unknown-paused-checkpoint',
    'cancel-impact-paging',
    'outcome-unknown-completes-per-unit',
    'relaunch-for-reduction-unknown',
    'eighth-book-import',
    'outcome-unconfirmed-completed',
    'outcome-unconfirmed-kept',
    'review-controls-prepare',
    'review-controls-progress-floor',
    'review-controls-pause-resume',
    'review-controls-cancel-impact',
    'review-controls-redo-plan',
    'review-interrupted-relaunch',
    'zero-loopback-requests',
    'completion-browser-close',
    'completion-cleanup',
  ]),
  // J-11 (Issue #431, plan slice S83): a Book's 作者, 责编 and 相关人 on its 工作概览, on 书库's cards, found by 书名, 作者
  // and 责编, and kept across a restart — two empty Books, no manuscript read. Then ②C 评估 on a third Book from exact
  // sample1 (Issue #429, S81a), ②A 分析反馈 on its first baseline, run on the J-04 model adapter (Issue #94, S38), and the
  // reason a Proposal Decision is asked for once, on 修改建议 of the Journey's own words (Issue #61, S26a), and 质量与学习 ›
  // 学习准入 on the material those records make (Issue #61, S26b).
  'J-11': Object.freeze([
    'readers-report-preview-basis',
    ...J14_DARK_PASS_LOCATIONS,
    'entry',
    'evaluation-ai-lock',
    'controller-loopback-sentinel',
    'controller-imports',
    'renderer-api-boundary',
    'first-book-created',
    'people-empty',
    'j14-people-keyboard',
    'people-form',
    'j14-people-zoom-200-reflow',
    'j14-people-forced-colors',
    'people-saved',
    'people-unchanged',
    'second-book-created',
    'library-cards',
    'library-search',
    'restart-keeps-people',
    'person-identity',
    'evaluation-book-imported',
    'navigation-late-answer',
    'evaluation-open',
    'evaluation-start',
    'evaluation-score',
    'evaluation-pending-submit',
    'evaluation-submitted-values',
    'evaluation-finalize',
    // Issue #429 review: 评估 is reached from the manuscript's 工作 group, between 审阅 and 交付物.
    'evaluation-from-manuscript',
    'evaluation-reevaluate',
    'j14-evaluation-reflow-forced-colors',
    'evaluation-overview-and-profile',
    'feedback-prerequisites',
    'model-credential-saved',
    'model-credential-removed',
    'feedback-analysis-settled',
    'feedback-card-offered',
    'feedback-judge-item',
    'feedback-own-reason',
    'feedback-change',
    'feedback-unchanged',
    'j14-feedback-keyboard',
    'j14-feedback-reflow-forced-colors',
    'feedback-silence-is-not-approval',
    'feedback-restart',
    // Issue #429 (S81b1): AI7 初评 from ②C through the Task Drawer, a version begun from its draft, an adjustment with its reason,
    // 定稿, and 设置 › 评估校准与预测 counting the Book once.
    'initial-evaluation-start',
    'initial-evaluation-draft',
    // Issue #429 (S81b2): the market section of the version begun from the 初评 — AI7's words, no comparable, 预测 · 低确定性.
    'evaluation-market',
    'initial-evaluation-adjust',
    'initial-evaluation-finalize',
    'initial-evaluation-calibration',
    // Issue #429 (S81c): 审稿意见 drafted from 第 14 版定稿 through the Task Drawer, opened as a draft on the manuscript surface,
    // saved as 版本 2, and written as DOCX.
    'readers-report-offered',
    'readers-report-drafted',
    'readers-report-draft-open',
    'readers-report-version',
    'readers-report-docx',
    // Issue #429 (S81b2): 按我的评分重写评语 on 第 15 版 — offered once a saved score departs from AI7's, refused with the form unsaved,
    // run through the Task Drawer, shown beside the version's words, and 采用 with every score as it was.
    'evaluation-rewrite-offered',
    'evaluation-rewrite-run',
    'evaluation-rewrite-proposal',
    'evaluation-rewrite-accept',
    'decision-feedback-suggestions',
    'decision-feedback-dismiss',
    'decision-feedback-own-accord',
    'decision-feedback-after-apply',
    'j14-decision-feedback-keyboard',
    'decision-feedback-restart',
    'learning-attention',
    'learning-review-card',
    'learning-decide',
    'learning-defer',
    'j14-learning-keyboard',
    'j14-learning-reflow-forced-colors',
    'learning-restart',
    'feedback-history',
    'feedback-history-grouping',
    'feedback-history-time-dimension',
    'feedback-history-attribution',
    'feedback-history-open',
    'feedback-history-pages',
    'feedback-history-filtered-pages',
    'feedback-source-windows',
    'learning-source-records',
    'learning-material-pages',
    'feedback-pending-submit',
    // Issue #62 (S27a): 质量与学习 › 学习回溯 — the Book-grouped audit list, one material's lineage with its whole decision
    // chain and nothing downstream yet, 停止今后使用 through its preview, 学习准入 reflecting it, a batch with a drifted member
    // named and left out, re-inclusion, a stale preview refused, and all of it kept across a restart.
    'learning-audit-list',
    'learning-audit-lineage',
    'learning-audit-stop-preview',
    'learning-audit-stop-recorded',
    'learning-audit-eligibility-reflects',
    'learning-audit-batch',
    'learning-audit-reinclude',
    'learning-audit-stale-refused',
    'learning-audit-restart',
    'j14-learning-audit-keyboard',
    'j14-learning-audit-reflow-forced-colors',
    'learning-audit-ordinary',
    'evaluation-damaged-route',
    'evaluation-calibration-books',
    'evaluation-calibrated-start',
    'evaluation-calibration-disclosed',
    'evaluation-profile-editing',
    'editorial-memory-page',
    'learning-ask-frequency',
    'editorial-memory-governance',
    // Issue #1526: a selected admitted reference reaches the initial evaluation's plan preview, which creates no Task.
    'launch-reference-preview',
    'person-rule',
    'zero-loopback-requests',
    'completion-browser-close',
    'completion-cleanup',
    'word-local-source-inspection',
  ]),
  // J-16 (Issue #423, plan slice S77a): the 任务 panel — the Book's Tasks beside the manuscript, controlled from their cards,
  // a finished Task's result in a window beside the text, and the 回到<位置> chip a jump leaves.
  'J-16': Object.freeze([
    ...J14_DARK_PASS_LOCATIONS,
    'entry',
    'controller-loopback-sentinel',
    'controller-imports',
    'exact-sample1',
    'retrieval-segmenter-packaged-runtime',
    'renderer-api-boundary',
    'book-import',
    'book-prerequisites',
    'model-credential-saved',
    'model-credential-removed',
    'panel-open',
    'panel-launch-menu',
    'panel-prepare',
    'panel-start',
    'panel-stop-wording',
    'panel-pause',
    'panel-resume',
    'panel-compose-update',
    'panel-cancel',
    'result-window',
    'result-jump',
    'chip-persists',
    'chip-return',
    'chip-return-state-unavailable',
    'chip-return-retained-busy',
    'chip-return-retained-ready',
    'chip-return-target-missing',
    'chip-return-arrival-unobserved',
    'chip-return-late-completion',
    'analysis-jump-chip',
    'overview-return-reading-place',
    'j14-panel-keyboard',
    'j14-panel-zoom-200-reflow',
    'j14-panel-forced-colors',
    // Issue #52 (S17a): 就这段提问… — a question about a selection answered by complete fragment in the foreground, in the
    // background only 等待回答, stopped, answered again, read back from the Harness Session Ledger after a restart, and made
    // a 修改建议 without the manuscript moving.
    'dialogue-ask',
    'j14-dialogue-ime',
    'dialogue-streaming-held',
    'dialogue-background',
    'dialogue-return',
    'dialogue-stop', 'dialogue-stopped-convert-hidden', 'dialogue-numbered-citation',
    'dialogue-continue-after-mid-stream-stop',
    'dialogue-regenerate',
    'dialogue-panel-answer',
    'j14-dialogue-keyboard',
    'j14-dialogue-zoom-200-reflow',
    'j14-dialogue-forced-colors',
    'restart-keeps-tasks',
    'dialogue-history-recovered',
    'dialogue-convert',
    'dialogue-retrieval-anchors',
    // 就这段发起任务… (Issue #423, S77b).
    'selection-task-menu',
    'selection-task-composer',
    'selection-task-review-prepare',
    'selection-task-review-card',
    // 跳到所选文字 on a selection Task's card (Issue #423, S77 deferred item d).
    'selection-task-jump',
    'selection-task-review-run',
    'selection-task-from-mark',
    'selection-task-reanalyze',
    // The Context-bound Task Composer and Task Intent Drafts (Issue #423, wave 10 slice 7a; #52 S17b): a selection's draft with
    // 再选一段加入 and the IME guard, a whole-Book draft promoted into a prepared Task, and a dialogue answer made a draft.
    'composer-selection-draft',
    'draft-promote-prepared-task',
    'dialogue-promote-draft',
    // 跳到所选文字 on a paragraph the manuscript no longer holds (Issue #423 review, P2-1): the Book reimported without it.
    'selection-task-gone',
    // Agent 工作区 (Issue #90, wave 13 slice 13a): the row gated before Revision 2, entry that records nothing, one proposal
    // round made 修改建议 in the same step (Issue #1431 item 34), and the marks decided through the existing owners.
    'workspace-row-gated',
    'workspace-entry',
    'workspace-propose',
    'workspace-promote',
    'workspace-mark-decision',
    'zero-loopback-requests',
    'completion-browser-close',
    'completion-cleanup',
  ]),
  // J-13 (Issue #63, plan slice S28a): 书系 — 新建书系, 成员与共享范围, 加入书系 and 移出书系 through the four-part impact
  // preview, a stale preview refused, 书库's search by 书系, each Book's own records, and a restart; since Issue #64 (S29a)
  // a 书系一致性 Review Run on the J-04 model adapter.
  'J-13': Object.freeze([
    ...J14_DARK_PASS_LOCATIONS,
    'entry',
    'controller-loopback',
    'controller-imports',
    'empty-books',
    'series-empty',
    'series-create',
    'series-open',
    'membership-add',
    'membership-added',
    'membership-changed-elsewhere',
    'library-by-series',
    'book-series-records',
    'membership-remove',
    'series-restart',
    'series-bounded-pages',
    'series-bounded-seed',
    'series-bounded-navigation',
    'j14-series-keyboard',
    'j14-series-reflow-forced-colors',
    // Issue #63 (S28b): 书系知识 — a candidate from a member Book's manuscript and one of the editor's own words, a conflict
    // kept, 编辑候选项 onto the item, two revisions, and a restart.
    'knowledge-member-book',
    'knowledge-from-manuscript',
    'knowledge-member-series-pages',
    'knowledge-editor-authored',
    'knowledge-review-conflict',
    'knowledge-review-edit',
    'j14-knowledge-keyboard',
    'knowledge-restart',
    // Issue #64 (S29a): 书系一致性 — the member Book's Review Run over its Series Knowledge on the J-04 adapter, findings as
    // 批注 on the manuscript, and the member column's state; its prerequisites as J-11 makes them.
    'consistency-prerequisites',
    'model-credential-saved',
    'model-credential-removed',
    'consistency-offered',
    'review-plan-rapid-reopen',
    'consistency-review-run',
    'series-scope-review-run',
    'consistency-marks-on-manuscript',
    'consistency-member-reviewed',
    // Issue #64 (S29b): 书系检索排除 — a held 书系一致性 Run, the four-part impact preview, the exclusion in force, the guard
    // stopping the Run with its two ways on, the plan leaving the item out, the marker on the earlier result, 停止此排除
    // restoring later reads only, and 取消任务.
    'exclusion-held-run',
    'exclusion-recorded',
    'exclusion-held-run-stopped',
    'series-exclusion-payload-refused',
    'exclusion-plan-leaves-out',
    'exclusion-marker',
    'j14-exclusions-keyboard',
    'j14-exclusions-reflow-forced-colors',
    'exclusion-ended',
    'j14-scope-stop-keyboard-reflow-forced-colors',
    'exclusion-cancel',
    'knowledge-bounded-pages',
    // Issue #65 (S30): 可复用工序 — captured from a finished Review Run, validated and enabled, run pinned in a second Book,
    // stopped with its pin kept, and a 开发建议 written to a file; a restart; by keyboard, at 200% and under forced colours.
    'capture-source-review',
    'capture-source-set',
    'capture-save',
    'capture-developer-proposal',
    'capture-validate-enable',
    'capture-run-second-book',
    // Issue #66 (S31): a second version made 最新可用, an older eligible version chosen and pinned instead, 停用… previewed
    // before it is confirmed with a linked Run opened, and 全部停用… leaving nothing to run.
    'procedure-second-version',
    'procedure-exact-version',
    'capture-stop',
    'procedure-stop-all',
    // Issue #66 (S31b): a 书系一致性 procedure whose Series step the editor chooses apart, and how it fits a Book in no Series.
    'procedure-series-fixture-relaunch',
    'procedure-series-capture',
    'procedure-series-chosen-apart',
    'procedure-recommendation',
    'procedure-series-step-optin',
    // Issue #423 (S77 deferred items a and d): the house's procedure on a selection from the menu, and the card's 跳到所选文字.
    'procedure-selection-run',
    'procedure-series-mismatch',
    'capture-proposal-file',
    'capture-restart',
    'j14-capture-keyboard-reflow-forced-colors',
    'skill-import-validate-enable',
    'exemplar-catalogue-ordinary',
    'zero-activity',
  ]),
});

// ---- Local-only manuscript material and disclosed skips (ADR 0079 §5) -------------------------

// Slice S88 (#438) narrowed the repository admission to exact `sample1.docx`. A scenario whose
// subject only one of the five withdrawn files can be — legacy binary `.doc` intake, for which no
// generator exists — reads the file where the developer keeps it and is skipped everywhere else,
// which includes every hosted occurrence: `docs/agents/ci-test-boundaries.md` admits no untracked
// source, personal path, or ambient payload as a Gate input, so the absence is the normal case
// there. A skipped scenario is never silently absent: the runner names it from the bounded
// vocabulary below, and each Gate occurrence prints it beside the Journey's result. The plain-JS
// twin of `tests/support/local-only-manuscripts.ts`, with the same environment variable.
const LOCAL_SAMPLEBOOKS_ENV = 'AI7_LOCAL_SAMPLEBOOKS';

/**
 * Where a developer keeps the local-only files: `AI7_LOCAL_SAMPLEBOOKS` when it names an absolute
 * directory, and otherwise the checkout's own `SampleBooks/`, which now ignores these exact names.
 */
function localManuscriptRoot() {
  const declared = process.env[LOCAL_SAMPLEBOOKS_ENV];
  return declared !== undefined && declared.length > 0 && isAbsolute(declared)
    ? declared
    : resolve(ROOT, 'SampleBooks');
}

/** The one legacy binary `.doc`, by the exact name and byte count `SampleBooks/README.md` records. */
export const LOCAL_ONLY_DOC = Object.freeze({
  name: '3天兽（定稿395870字)##＊.doc',
  bytes: 1_173_504,
});

/** The absolute path the developer's copy would occupy. Reading it is a local-only act. */
export function localManuscriptPath(manuscript) {
  return join(localManuscriptRoot(), manuscript.name);
}

/**
 * True only when a regular file of exactly the recorded size sits at that path. Size alone decides
 * whether the scenario runs; the scenario itself still proves identity by digest before launching.
 */
export function localManuscriptAvailable(manuscript) {
  try {
    const metadata = statSync(localManuscriptPath(manuscript));
    return metadata.isFile() && metadata.size === manuscript.bytes;
  } catch {
    return false;
  }
}

/** Bounded per-Journey disclosure vocabulary: no path, name, or manuscript-derived string. */
export const JOURNEY_DISCLOSURES = Object.freeze({
  'J-01': Object.freeze(['doc-manuscript-local-only-absent']),
});
const DISCLOSURE_PREFIX = 'DISCLOSED_SKIP';

export function isAdmittedDisclosure(journey, disclosure) {
  return JOURNEY_DISCLOSURES[journey]?.includes(disclosure) === true;
}

/** Name a skipped scenario on the runner's own stdout, where every orchestration can read it. */
export function discloseJourneySkip(journey, disclosure) {
  if (!isAdmittedDisclosure(journey, disclosure)) {
    throw new TypeError('Journey disclosure is not admitted.');
  }
  console.log(`${DISCLOSURE_PREFIX}/${journey}/${disclosure}`);
}

/** The admitted disclosures a finished journey process named, in the order it named them. */
export function collectJourneyDisclosures(result, journey) {
  const prefix = `${DISCLOSURE_PREFIX}/${journey}/`;
  return result.stdout
    .split(/\r?\n/u)
    .map((line) => (line.startsWith(prefix) ? line.slice(prefix.length) : null))
    .filter((disclosure) => disclosure !== null && isAdmittedDisclosure(journey, disclosure));
}

const J02_VIEWPORT_PREFIX = 'LOCAL_COMPLETION/J-02/disclosed/viewport-form/';

/** Content-free geometry, so a passing J-02 also names the responsive form it exercised. */
export function discloseJ02Viewport({ width, height, overlay }) {
  if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0 || typeof overlay !== 'boolean') {
    throw new TypeError('Invalid Journey viewport.');
  }
  console.log(`${J02_VIEWPORT_PREFIX}${overlay ? 'overlay' : 'separate'}-${width}x${height}`);
}

export function collectJ02ViewportDisclosures(result) {
  return result.stdout.split(/\r?\n/u).filter((line) =>
    line.startsWith(J02_VIEWPORT_PREFIX) && /^(?:separate|overlay)-[1-9][0-9]*x[1-9][0-9]*$/u.test(line.slice(J02_VIEWPORT_PREFIX.length)));
}

export function normalizePnpmArgs(args) {
  const normalized = [...args];
  if (normalized[0] === '--') normalized.shift();
  return normalized;
}

export function isAdmittedJourney(value) {
  return ADMITTED_JOURNEYS.includes(value);
}

export function journeyModuleUrl(journey) {
  return JOURNEY_MODULES[journey];
}

export function isAdmittedLocation(journey, location) {
  return location === 'controller' || JOURNEY_LOCATIONS[journey]?.includes(location) === true;
}

// Issue #652: a stage holds many checks, so a failure also names the one that failed. The label is a code identifier a
// runner passes to its own check helper, never text read from the page or the manuscript, and it is printed only when it
// is exactly this shape.
const JOURNEY_CHECK = Symbol('ai7.journeyCheck');
const CONTENT_FREE_CHECK = /^[a-z0-9][a-z0-9-]{0,95}$/u;
const CHECK_SEGMENT = '/check/';

/** Whether a check label is a content-free code identifier: lower-case ASCII letters, digits and hyphens, at most 96. */
export function isContentFreeCheckLabel(label) {
  return typeof label === 'string' && CONTENT_FREE_CHECK.test(label);
}

/**
 * Issue #746: a Journey's wall time as `e2e:all` prints it on its `pass` and `fail` lines — whole seconds, `412s`. Digits
 * and one letter only, so the segment is content-free by the same rule as a check label.
 */
export function journeyElapsedSegment(milliseconds) {
  const seconds = Number.isFinite(milliseconds) && milliseconds > 0 ? Math.round(milliseconds / 1_000) : 0;
  return `${seconds}s`;
}

/**
 * The one way a runner builds the error a failed check throws: its message is `<journey>/<check>` exactly as before (with
 * `:<failed,…>` when a multi-check wait names the members still false), and the check's label rides on the error for
 * `reportJourneyFailure` to name.
 */
/**
 * Waits until no process names `root` on its command line (#1982). Closing the product returns once its main process has gone, while
 * the helper processes it started can still hold files in their profile under `root`; on a busy computer removing the run folder
 * then failed with EBUSY. Windows only: elsewhere the files can be removed while they are open.
 */
export async function awaitRunRootReleased(journey, root, timeout = 60_000) {
  if (process.platform !== 'win32') return;
  if (/['\r\n]/u.test(root)) throw journeyCheckFailure(journey, 'run-root-name');
  const deadline = Date.now() + timeout;
  for (;;) {
    const counted = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `@(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.Contains('${root}') }).Count`],
    { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
    if (counted.status === 0 && counted.stdout.trim() === '0') return;
    if (Date.now() >= deadline) throw journeyCheckFailure(journey, 'run-root-still-held');
  }
}

export function journeyCheckFailure(journey, check, options = {}) {
  const label = String(check);
  const failed = Array.isArray(options.failed) ? `:${options.failed.join(',')}` : '';
  const message = `${journey}/${label}${failed}`;
  const error = Object.hasOwn(options, 'cause') ? new Error(message, { cause: options.cause }) : new Error(message);
  Object.defineProperty(error, JOURNEY_CHECK, { value: label, enumerable: false });
  // The stack starts at the runner's own check, not here, so a debug failure.txt reads as it did before.
  Error.captureStackTrace?.(error, journeyCheckFailure);
  return error;
}

/** Name an otherwise unlabelled failure without replacing its error, stack or existing check. */
export function attachJourneyCheck(error, label) {
  if (Object.isExtensible(error) && !(JOURNEY_CHECK in error) && isContentFreeCheckLabel(label)) {
    Object.defineProperty(error, JOURNEY_CHECK, { value: label, enumerable: false });
  }
}

/** The content-free check label a failure carries, or `null` when it carries none or one of any other shape. */
export function journeyCheckLabel(error) {
  if (error === null || (typeof error !== 'object' && typeof error !== 'function')) return null;
  const label = error[JOURNEY_CHECK];
  return isContentFreeCheckLabel(label) ? label : null;
}

/** The extra stderr line a failure prints beside its location line, or `null` when it names no content-free check. */
export function formatJourneyCheckLine(journey, location, error) {
  const label = journeyCheckLabel(error);
  return label === null ? null : `${journey}/${location}${CHECK_SEGMENT}${label}`;
}

// For a dynamic assertion, the label alone cannot identify the call site.
// Keep only line numbers in this Journey and its reviewed helpers: a check in a shared step names that step's own line (#1982).
export function journeySources(journey) {
  return {
    runner: journeyModuleUrl(journey),
    pointer: new URL('./dispatch-chooser.mjs', import.meta.url),
    navigation: new URL('./short-navigation.mjs', import.meta.url),
    comments: new URL('./comments-pane.mjs', import.meta.url),
    paging: new URL('./marks-paging.mjs', import.meta.url),
    drafts: new URL('./mark-drafts.mjs', import.meta.url),
    launch: new URL('./launch-task-bar.mjs', import.meta.url),
    review: new URL('./launch-review-sheet.mjs', import.meta.url),
    ...(journey === 'J-13' ? { install: new URL('./j13-skill-install.mjs', import.meta.url) } : {}),
  };
}

export function journeySites(journey, error) {
  if (!isAdmittedJourney(journey) || typeof error?.stack !== 'string') return null;
  const sources = Object.entries(journeySources(journey));
  const sites = [];
  for (const frame of error.stack.split('\n').slice(1, 12)) {
    const match = /^\s*at (?:.*[ (])?(file:\/\/[^()\r\n]+):(\d{1,5}):\d+\)?$/u.exec(frame);
    const owner = match && sources.find(([, url]) => url.href === match[1]);
    if (owner) sites.push(owner[0] + '-' + match[2]);
    if (sites.length === 3) break;
  }
  return sites.length ? sites.join(',') : null;
}

export function reportJourneyFailure(journey, location, error) {
  const admitted = isAdmittedLocation(journey, location) ? location : 'controller';
  disconnectControllerChannel();
  console.error(`${journey}/${admitted}`);
  const checkLine = formatJourneyCheckLine(journey, admitted, error);
  if (checkLine !== null) console.error(checkLine);
  // Issue #1673: the state a check found, as counts and fixed words, rebuilt before it is printed.
  const state = failureStateDetail(error?.stateFailure);
  if (state !== null) console.error(`${journey}/${admitted}/state/${JSON.stringify(state)}`);
  const sites = journeySites(journey, error);
  if (sites) console.error(`${journey}/${admitted}/site/${sites}`);
  const pointer = pointerFailureDetail(error?.pointerFailure);
  if (pointer !== null) console.error(`${journey}/${admitted}/pointer/${JSON.stringify(pointer)}`);
  process.exitCode = 1;
  if (!localDebugEnabled()) return undefined;
  return writeDebugFailure(journey, location, error);
}

export function installJourneyCancellationCleanup(cleanup, interrupt = () => undefined) {
  if (typeof cleanup !== 'function') throw new TypeError('Journey cleanup must be callable.');
  if (typeof interrupt !== 'function') throw new TypeError('Journey interrupt must be callable.');
  let cleanupPromise;
  let interruptionPromise;
  let interruptedSignal = null;
  let disposed = false;
  const runCleanup = () => {
    cleanupPromise ??= Promise.resolve().then(async () => {
      await interruptionPromise;
      if (localDebugEnabled()) await captureArmedBrowsers('final');
      await cleanup();
    });
    return cleanupPromise;
  };
  const beginCancellation = (signal) => {
    if (disposed || interruptedSignal !== null) return;
    interruptedSignal = signal;
    interruptionPromise ??= Promise.resolve().then(interrupt).catch(() => undefined);
  };
  cancellationHandlers.add(beginCancellation);
  if (pendingCancellationSignal !== null) {
    queueMicrotask(() => beginCancellation(pendingCancellationSignal));
  }
  return {
    cleanup: runCleanup,
    throwIfRequested: () => {
      if (interruptedSignal !== null || pendingCancellationSignal !== null) {
        throw new Error('Journey cancellation requested.');
      }
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      cancellationHandlers.delete(beginCancellation);
      disconnectControllerChannel();
    },
  };
}

function boundedCollector(stream) {
  const chunks = [];
  let bytes = 0;
  let overflow = false;
  stream.on('data', (chunk) => {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    const available = MAX_CAPTURE_BYTES - bytes;
    if (available > 0) {
      const admitted = buffer.subarray(0, available);
      chunks.push(admitted);
      bytes += admitted.length;
    }
    if (buffer.length > available) overflow = true;
  });
  return {
    output: () => Buffer.concat(chunks).toString('utf8'),
    overflow: () => overflow,
  };
}

export async function runJourneyProcess(journey, options = {}) {
  const args = [resolve(ROOT, 'e2e', 'run.mjs'), '--journey', journey];
  const artifactRoot = options.debug === true ? createDebugArtifactRoot(journey) : null;
  const env = artifactRoot === null
    ? process.env
    : {
        ...process.env,
        [LOCAL_DEBUG_ENV]: '1',
        [LOCAL_DEBUG_DIR_ENV]: artifactRoot,
        DEBUG: 'pw:browser',
        DEBUG_FILE: resolve(artifactRoot, 'playwright-browser.log'),
      };
  const child = spawn(process.execPath, args, {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
  });

  const stdout = boundedCollector(child.stdout);
  const stderr = boundedCollector(child.stderr);
  if (artifactRoot !== null) {
    teeStream(child.stdout, resolve(artifactRoot, 'runner-stdout.log'));
    teeStream(child.stderr, resolve(artifactRoot, 'runner-stderr.log'));
  }

  return new Promise((resolveExit) => {
    let settled = false;
    let controllerSignal = null;
    let forcedTermination;
    const forwardSignal = (signal) => {
      if (controllerSignal !== null) return;
      if (child.exitCode !== null || child.signalCode !== null) return;
      controllerSignal = signal;
      if (child.connected) {
        try {
          child.send({ type: CANCELLATION_MESSAGE, signal }, () => undefined);
        } catch {
          // The bounded hard-stop below remains the final fallback.
        }
      }
      forcedTermination ??= setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }, SIGNAL_CLEANUP_GRACE_MS);
      forcedTermination.unref();
    };
    const onSigint = () => forwardSignal('SIGINT');
    const onSigterm = () => forwardSignal('SIGTERM');
    process.on('SIGINT', onSigint);
    process.on('SIGTERM', onSigterm);

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (forcedTermination !== undefined) clearTimeout(forcedTermination);
      process.removeListener('SIGINT', onSigint);
      process.removeListener('SIGTERM', onSigterm);
      resolveExit({
        ...result,
        controllerSignal,
        artifactRoot,
        stdout: stdout.output(),
        stderr: stderr.output(),
        outputOverflow: stdout.overflow() || stderr.overflow(),
      });
    };
    child.once('error', () => finish({ code: 1, signal: null, spawnError: true }));
    child.once('close', (code, signal) =>
      finish({ code: code ?? 1, signal, spawnError: false }),
    );
  });
}

// ---- Local debug (ADR 0062) -------------------------------------------------------------------

/** True when a hosted CI marker is present; the local debug switch is refused there. */
export function localDebugRefused() {
  return CI_SELECTORS.some((name) => process.env[name] !== undefined);
}

/** True only on a developer host that set the controller switch. Never true under CI. */
export function localDebugEnabled() {
  return process.env[LOCAL_DEBUG_ENV] === '1' && !localDebugRefused();
}

/** Slow-renderer reproduction only: debug/repeat opt in; ordinary Journeys and CI ignore it. */
export async function applyRendererDiagnostics(journey, send) {
  const value = process.env.AI7_E2E_CPU_THROTTLE;
  if (!localDebugEnabled() || value === undefined) return;
  const rate = Number(value);
  if (!Number.isFinite(rate) || rate < 1 || rate > 20) {
    throw new Error('AI7_E2E_CPU_THROTTLE must be a number from 1 to 20');
  }
  await send('Emulation.setCPUThrottlingRate', { rate });
  recordDebugDetail(journey, `renderer CPU throttling rate ${rate}`);
}

/** The ignored per-run artifact directory under test-results/; created lazily, shared with a launching controller. */
export function localDebugArtifactRoot(journey) {
  if (debugArtifactRoot === undefined) {
    const inherited = process.env[LOCAL_DEBUG_DIR_ENV];
    debugArtifactRoot = inherited !== undefined && inherited !== ''
      ? inherited
      : resolve(ROOT, 'test-results', 'e2e', journey, new Date().toISOString().replace(/[:.]/g, '-'));
    mkdirSync(debugArtifactRoot, { recursive: true });
  }
  return debugArtifactRoot;
}

let createdArtifactRoots = 0;

/** A fresh artifact directory for one launched run; the child inherits it through the environment. */
export function createDebugArtifactRoot(journey) {
  createdArtifactRoots += 1;
  const stamp = `${new Date().toISOString().replace(/[:.]/g, '-')}-${createdArtifactRoots}`;
  const path = resolve(ROOT, 'test-results', 'e2e', journey, stamp);
  mkdirSync(path, { recursive: true });
  return path;
}

export function debugArtifactLabel(path) {
  return relative(ROOT, path).split(sep).join('/');
}

/** Append one developer-facing detail line; a no-op without the switch. */
export function recordDebugDetail(journey, text) {
  if (!localDebugEnabled()) return;
  appendFileSync(resolve(localDebugArtifactRoot(journey), 'details.log'), `${new Date().toISOString()} ${text}\n`);
}

/** Arm a screenshot capture for every page of a launched browser; product process output arrives through Playwright's browser log. */
export function attachProductOutput(journey, browser, label = 'launch') {
  if (!localDebugEnabled() || browser === undefined || browser === null) return;
  const artifactRoot = localDebugArtifactRoot(journey);
  const sequence = ++productAttachSequence;
  const capture = (phase) => captureBrowserScreenshots(browser, artifactRoot, `${sequence}-${label}-${phase}`);
  debugCaptures.add(capture);
  if (typeof browser.once === 'function') browser.once('disconnected', () => debugCaptures.delete(capture));
}

async function captureArmedBrowsers(phase) {
  let written = 0;
  for (const capture of [...debugCaptures]) {
    try {
      written += await capture(phase);
    } catch (captureError) {
      if (debugArtifactRoot !== undefined) {
        appendFileSync(
          resolve(debugArtifactRoot, 'details.log'),
          `${new Date().toISOString()} screenshot capture (${phase}) failed: ${captureError instanceof Error ? captureError.message : String(captureError)}\n`,
        );
      }
    }
  }
  screenshotsWritten += written;
  return written;
}

function teeStream(source, path) {
  const file = createWriteStream(path, { flags: 'a' });
  source.on('data', (chunk) => file.write(chunk));
  source.once('close', () => file.end());
  source.once('error', () => file.end());
}

function isBrowserConnected(browser) {
  return typeof browser.isConnected !== 'function' || browser.isConnected();
}

/** Keep exactly one `disconnected` listener per browser however many requests are in flight. */
function watchBrowserDisconnect(browser, onDisconnected) {
  if (!isBrowserConnected(browser)) {
    onDisconnected();
    return () => undefined;
  }
  let watcher = browserDisconnectWatchers.get(browser);
  if (watcher === undefined) {
    watcher = { waiters: new Set() };
    browser.on('disconnected', () => {
      for (const waiter of [...watcher.waiters]) waiter();
    });
    browserDisconnectWatchers.set(browser, watcher);
  }
  watcher.waiters.add(onDisconnected);
  return () => watcher.waiters.delete(onDisconnected);
}

/**
 * `browser.newBrowserCDPSession()` yields a child CDP session. Playwright's connection close
 * disposes only the root session, so a request that is still in flight when the product process
 * exits is never rejected and the caller waits forever. Bound every child-session request on the
 * browser's own `disconnected` event, after a short grace period that lets a real protocol
 * rejection or a late response win whenever Playwright still produces one, so each runner reaches
 * its existing classification instead of hanging.
 *
 * `disconnectError` is the runner's own rejection for an abandoned request. J-01 and J-12 classify
 * on that error's identity, so they also set `coerceRejectionAfterDisconnect`, which reports a
 * rejection arriving once the browser is already gone as that same error.
 */
export function settleOnBrowserDisconnect(browser, request, options = {}) {
  const {
    disconnectError,
    coerceRejectionAfterDisconnect = false,
    graceMs = CDP_DISCONNECT_SETTLE_MS,
  } = options;
  const abandoned = () => disconnectError ?? new Error(CDP_REQUEST_ABANDONED);
  return new Promise((resolve, reject) => {
    let settled = false;
    let graceTimer;
    let release = () => undefined;
    const finish = (settle, value) => {
      if (settled) return;
      settled = true;
      release();
      if (graceTimer !== undefined) clearTimeout(graceTimer);
      settle(value);
    };
    const onDisconnected = () => {
      if (settled || graceTimer !== undefined) return;
      graceTimer = setTimeout(() => finish(reject, abandoned()), graceMs);
    };
    release = watchBrowserDisconnect(browser, onDisconnected);
    request.then(
      (value) => finish(resolve, value),
      (error) => finish(
        reject,
        coerceRejectionAfterDisconnect && !isBrowserConnected(browser) ? abandoned() : error,
      ),
    );
  });
}

/**
 * Race a CDP operation against the deadline its calling step already owns, so one deadline policy
 * serves every runner that bounds a child-session request.
 *
 * The runner keeps both identities this reports. `timeoutError` is the runner's own rejection for an
 * operation that outlives the deadline, whose identity the runner compares. `onDeadlineExpired` is
 * how the runner fails a deadline that is already spent before the operation starts, so that path
 * keeps reporting the runner's own location; a caller that supplies none is rejected with
 * `timeoutError`. The operation is bound before either decision so an abandoned request never
 * surfaces as an unhandled rejection, and the timer is unref'd and cleared on both settle paths so
 * it never holds the runner open.
 */
export async function awaitWithinDeadline(operation, deadline, options = {}) {
  const { timeoutError, onDeadlineExpired } = options;
  operation.catch(() => undefined);
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    if (onDeadlineExpired !== undefined) return onDeadlineExpired();
    throw timeoutError;
  }
  let timeout;
  try {
    return await Promise.race([
      operation,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(timeoutError), remaining);
        timeout.unref();
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

function withTimeout(promise, milliseconds) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('debug-capture-timeout')), milliseconds);
      timer.unref();
    }),
  ]).finally(() => clearTimeout(timer));
}

async function captureBrowserScreenshots(browser, artifactRoot, label) {
  if (typeof browser.isConnected === 'function' && !browser.isConnected()) return 0;
  const session = await withTimeout(browser.newBrowserCDPSession(), DEBUG_CAPTURE_TIMEOUT_MS);
  let written = 0;
  try {
    const { targetInfos } = await withTimeout(session.send('Target.getTargets'), DEBUG_CAPTURE_TIMEOUT_MS);
    for (const target of targetInfos.filter((info) => info.type === 'page')) {
      const { sessionId } = await withTimeout(
        session.send('Target.attachToTarget', { targetId: target.targetId, flatten: false }),
        DEBUG_CAPTURE_TIMEOUT_MS,
      );
      try {
        const data = await withTimeout(
          new Promise((resolveShot, rejectShot) => {
            const id = 1;
            const onMessage = ({ sessionId: incoming, message }) => {
              if (incoming !== sessionId) return;
              let parsed;
              try {
                parsed = JSON.parse(message);
              } catch {
                return;
              }
              if (parsed.id !== id) return;
              session.off('Target.receivedMessageFromTarget', onMessage);
              if (parsed.error) rejectShot(new Error(parsed.error.message ?? 'debug-capture-error'));
              else resolveShot(parsed.result?.data);
            };
            session.on('Target.receivedMessageFromTarget', onMessage);
            session
              .send('Target.sendMessageToTarget', {
                sessionId,
                message: JSON.stringify({ id, method: 'Page.captureScreenshot', params: { format: 'png' } }),
              })
              .catch(rejectShot);
          }),
          DEBUG_CAPTURE_TIMEOUT_MS,
        );
        if (typeof data === 'string' && data.length > 0) {
          written += 1;
          writeFileSync(resolve(artifactRoot, `screenshot-${label}-${written}.png`), Buffer.from(data, 'base64'));
        }
      } finally {
        await session.send('Target.detachFromTarget', { sessionId }).catch(() => undefined);
      }
    }
  } finally {
    await session.detach().catch(() => undefined);
  }
  return written;
}

function describeError(error, depth = 0) {
  if (depth > 8 || error === undefined || error === null) return [];
  const lines = [];
  const prefix = depth === 0 ? 'error' : `cause[${depth}]`;
  if (error instanceof Error) {
    lines.push(`${prefix}: ${error.stack ?? `${error.name}: ${error.message}`}`);
    if ('code' in error && error.code !== undefined) lines.push(`${prefix}.code: ${String(error.code)}`);
    if ('detail' in error && error.detail !== undefined) {
      let detail;
      try {
        detail = typeof error.detail === 'string' ? error.detail : JSON.stringify(error.detail, null, 2);
      } catch {
        detail = String(error.detail);
      }
      lines.push(`${prefix}.detail: ${detail}`);
    }
    const pointer = pointerFailureDetail(error.pointerFailure);
    if (pointer !== null) lines.push(`${prefix}.pointer: ${JSON.stringify(pointer)}`);
    lines.push(...describeError(error.cause, depth + 1));
  } else {
    let rendered;
    try {
      rendered = typeof error === 'string' ? error : JSON.stringify(error);
    } catch {
      rendered = String(error);
    }
    lines.push(`${prefix}: ${rendered}`);
  }
  return lines;
}

async function writeDebugFailure(journey, location, error) {
  const artifactRoot = localDebugArtifactRoot(journey);
  const lines = [
    `journey: ${journey}`,
    `location: ${location}`,
    `recorded_at: ${new Date().toISOString()}`,
    `node: ${process.versions.node}`,
    `platform: ${process.platform} ${process.arch}`,
    ...describeError(error),
  ];
  writeFileSync(resolve(artifactRoot, 'failure.txt'), `${lines.join('\n')}\n`);
  await captureArmedBrowsers('failure');
  console.error(`LOCAL_DEBUG/${journey}/artifacts/${debugArtifactLabel(artifactRoot)}/screenshots/${screenshotsWritten}`);
}

/**
 * The readiness trace a failed Journey printed (Issue #518), without its prefix: which startup step the product reached
 * and when, validated as content-free, or `null`. A passing run's output is never read for it.
 */
export function collectReadinessTrace(result, journey) {
  return readReadinessTrace(result.stderr, journey);
}

/**
 * The check a failed Journey named (Issue #652), or `null`. It is read only for a failure `classifyJourneyResult` found
 * in the child's own location line, and only from exactly one `<journey>/<location>/check/<label>` line at that same
 * location whose label is content-free; anything else names no check.
 */
export function collectJourneyCheck(result, journey, failure) {
  if (failure?.errorClass !== 'journey-failure') return null;
  const prefix = `${journey}/${failure.location}${CHECK_SEGMENT}`;
  const labels = result.stderr
    .split(/\r?\n/u)
    .filter((line) => line.startsWith(prefix))
    .map((line) => line.slice(prefix.length));
  return labels.length === 1 && isContentFreeCheckLabel(labels[0]) ? labels[0] : null;
}

/** Only the shared helper's bounded metadata shape may cross the child-output boundary. */
export function collectJourneyPointerFailure(result, journey, failure) {
  if (failure?.errorClass !== 'journey-failure') return null;
  const prefix = `${journey}/${failure.location}/pointer/`;
  const lines = result.stderr.split(/\r?\n/u).filter(line => line.startsWith(prefix));
  if (lines.length !== 1 || lines[0].length - prefix.length > 4096) return null;
  try { const detail = pointerFailureDetail(JSON.parse(lines[0].slice(prefix.length))); return detail === null ? null : JSON.stringify(detail); }
  catch { return null; }
}

/** Issue #1673: the one state line a failed child printed at its failed location, rebuilt as the closed shape, or `null`. */
export function collectJourneyStateFailure(result, journey, failure) {
  if (failure?.errorClass !== 'journey-failure') return null;
  const prefix = `${journey}/${failure.location}/state/`;
  const lines = result.stderr.split(/\r?\n/u).filter(line => line.startsWith(prefix));
  if (lines.length !== 1 || lines[0].length - prefix.length > 1024) return null;
  try { const detail = failureStateDetail(JSON.parse(lines[0].slice(prefix.length))); return detail === null ? null : JSON.stringify(detail); }
  catch { return null; }
}

export function collectReadingSizeFailure(result, journey, check) {
  if (journey !== 'J-08' && journey !== 'J-05') return null;
  const leg = /^comments-reading-size-(set|restore)-(?:saved|editor-size)$/u.exec(check)?.[1];
  if (!leg) return null;
  const prefix = `COMMENTS_READING_SIZE_FAILURE/${leg}/`;
  const lines = result.stderr.split(/\r?\n/u).filter(line => line.startsWith(prefix));
  if (lines.length !== 1 || lines[0].length > 256) return null;
  try {
    const {target, control, root, focus, width, height, editor} = JSON.parse(lines[0].slice(prefix.length));
    const pixel = value => Number.isFinite(value) && value >= 0 && value <= 16384;
    if (![target,width,height].every(pixel) || ![control,root,editor].every(value => value === null || pixel(value)) ||
        !['slider','body','other'].includes(focus)) return null;
    return JSON.stringify({target,control,root,focus,width,height,editor});
  } catch { return null; }
}

/** Classify a finished journey process the same way the payload-safe diagnostic does. */
export function classifyJourneyResult(result, journey) {
  if (result.spawnError) return { location: 'controller', errorClass: 'controller-spawn' };
  if (result.controllerSignal !== null) return { location: 'controller', errorClass: 'controller-signal' };
  if (result.signal !== null) return { location: 'controller', errorClass: 'controller-child-signal' };
  if (result.outputOverflow) return { location: 'controller', errorClass: 'controller-output-ambiguous' };
  const locations = result.stderr
    .split(/\r?\n/u)
    .map((line) => {
      const prefix = `${journey}/`;
      if (!line.startsWith(prefix)) return null;
      const location = line.slice(prefix.length);
      return isAdmittedLocation(journey, location) ? location : null;
    })
    .filter((location) => location !== null);
  if (locations.length === 1) return { location: locations[0], errorClass: 'journey-failure' };
  if (result.stdout.length === 0 && result.stderr.length === 0) return { location: 'controller', errorClass: 'controller-exit' };
  return { location: 'controller', errorClass: 'controller-output-ambiguous' };
}

/** J-14 / #935: choose the theme through 设置 › 本机 › 外观 in the sidebar, check one representative screen, then restore
 * 跟随系统. `returnTo` is the sidebar row that leads back to that screen; a Journey whose screen no row reaches passes
 * `returnToScreen`. Neither touches a record: only the local appearance preference changes, and it ends at 跟随系统.
 */
export async function runJ14DarkPass({ renderer, journey, at, representative = '[data-screen="landing"] .page-content', returnTo = SIDEBAR.destination('library'), returnToScreen }) {
  // Which screen was showing, as a check label's word: its own `data-screen` when that is a code word, else `other`; `none`
  // before the renderer has painted its first screen or when it cannot be read.
  const SCREEN_WORD = `(() => { const state = document.querySelector('#screen')?.dataset.screen; return typeof state !== 'string' ? 'none' : /^[a-z][a-z0-9-]{0,39}$/u.test(state) ? state : 'other'; })()`;
  // Every check polls to a deadline: a screen the sidebar opens may paint more than once, a read between two paints sees
  // no node, and a hosted runner is several times slower than a guest. Past the deadline the label names the check that
  // waited and, after `-on-`, the screen it found instead (Issue #935's hosted J-08 failure carried the check alone).
  const wait = async (expression, label, timeout = 15_000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      try {
        if (await renderer.evaluate(`Promise.resolve(${expression}).then(Boolean)`)) return;
      } catch {
        // A read during a repaint answers on the next poll.
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 50));
    }
    const seen = await renderer.evaluate(SCREEN_WORD).catch(() => 'none');
    throw journeyCheckFailure(journey, `${label}-on-${seen}`);
  };
  const node = `document.querySelector(${JSON.stringify(representative)})`;
  const open = async () => {
    await sidebarNavigate(renderer, SIDEBAR.settings, 'j14-dark-pass-open-settings');
    // 设置 opens through `leaveThen`, so its first page paints after the click: wait for the 外观 entry in the navigation before following it.
    await wait(`(() => { const button = document.querySelector('#screen .settings-navigation [data-settings-nav="appearance"]'); return button instanceof HTMLButtonElement && !button.disabled; })()`, 'j14-dark-pass-settings');
    await wait(`(() => { const button = document.querySelector('#screen .settings-navigation [data-settings-nav="appearance"]'); if (!(button instanceof HTMLButtonElement) || button.disabled) return false; button.click(); return true; })()`, 'j14-dark-pass-open-appearance');
    // 外观 is ready when its three choices are there with the saved preference checked, so a choice reads a settled page.
    await wait(`window.ai7.getPreferences().then((preferences) => { const inputs = Array.from(document.querySelectorAll('#screen[data-screen="appearance"] input[data-appearance-theme]')); return inputs.length === 3 && inputs.filter((input) => input.checked).map((input) => input.value).join() === (preferences.values['appearance.theme'] ?? 'system'); })`, 'j14-dark-pass-appearance');
  };
  const back = returnToScreen ?? (async () => {
    await sidebarNavigate(renderer, returnTo, 'j14-dark-pass-return');
  });
  const choose = async (theme) => {
    await open();
    await wait(`(() => { const input = document.querySelector('#screen[data-screen="appearance"] input[data-appearance-theme="${theme}"]'); if (!input || input.disabled) return false; if (!input.checked) input.click(); return input.checked; })()`, `j14-dark-pass-choose-${theme}`);
    await wait(`window.ai7.getPreferences().then((preferences) => preferences.values['appearance.theme'] === '${theme}')`, `j14-dark-pass-saved-${theme}`);
    await back();
    await wait(node, 'j14-dark-pass-representative');
  };
  const forcedColors = async (value) => {
    if (typeof renderer.send !== 'function') throw journeyCheckFailure(journey, 'j14-dark-pass-renderer-send');
    try {
      await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value }] });
    } catch (error) {
      throw journeyCheckFailure(journey, `j14-dark-pass-emulate-${value}`, { cause: error });
    }
  };
  at('j14-dark-pass');
  // The pass starts from its representative screen, painted: the renderer's first screen arrives after product-ready (its
  // startup reads are asynchronous), and a 设置 opened before it is replaced by it — J-08's hosted failure (Issue #935).
  // A Journey's own screen waits use 60 s, so this one does too.
  await wait(node, 'j14-dark-pass-ready', 60_000);
  await choose('dark');
  at('j14-dark-pass-theme-applied');
  await wait(`(() => {
    const root = getComputedStyle(document.documentElement), screen = ${node};
    if (!screen || document.documentElement.dataset.theme !== 'dark' || document.documentElement.style.colorScheme !== 'dark') return false;
    const style = getComputedStyle(screen);
    const rgb = (value) => (value.match(/[\\d.]+/g) ?? []).slice(0, 3).map(Number);
    const luminance = (values) => values.map((n) => { const s = n / 255; return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4; }).reduce((sum, n, i) => sum + n * [.2126, .7152, .0722][i], 0);
    let backdrop = screen;
    while (backdrop.parentElement && getComputedStyle(backdrop).backgroundColor === 'rgba(0, 0, 0, 0)') backdrop = backdrop.parentElement;
    const color = rgb(style.color), background = rgb(getComputedStyle(backdrop).backgroundColor);
    const l1 = luminance(color), l2 = luminance(background);
    const hex = (values) => '#' + values.map((v) => v.toString(16).padStart(2, '0')).join('');
    return hex(color) === root.getPropertyValue('--text').trim() &&
      [root.getPropertyValue('--shell').trim(), root.getPropertyValue('--surface').trim(), root.getPropertyValue('--manuscript').trim()].includes(hex(background)) &&
      (Math.max(l1, l2) + .05) / (Math.min(l1, l2) + .05) >= 4.5;
  })()`, 'j14-dark-pass-theme-applied');
  at('j14-dark-pass-forced-colors-wins');
  for (const theme of ['dark', 'light']) {
    if (theme === 'light') await choose('light');
    await forcedColors('active');
    try {
      await wait(`(() => {
        const screen = ${node};
        if (!screen || !matchMedia('(forced-colors: active)').matches || document.documentElement.dataset.theme !== ${JSON.stringify(theme)}) return false;
        const root = getComputedStyle(document.documentElement), style = getComputedStyle(screen);
        return style.backgroundColor === root.backgroundColor && style.color === root.color && style.color !== style.backgroundColor;
      })()`, `j14-dark-pass-forced-colors-${theme}`);
    } finally {
      await forcedColors('none');
    }
  }
  at('j14-dark-pass-restored');
  await choose('system');
  await wait(`document.documentElement.dataset.theme === (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')`, 'j14-dark-pass-restored-theme');
  // The restore re-renders the screen once more, and a hosted runner answers the Journey's next read before that paint
  // settles (Issue #935: J-02's scrollbar-at-rest read found the editor pane still scrolling). The pass hands the Journey
  // back only when the representative screen is the same node on two reads a settle window apart and nothing on it is
  // mid-scroll. It asserts nothing about navigation or other panels: a Journey that needs one opens it itself.
  at('j14-dark-pass-settled');
  const SETTLE_WINDOW = 1_000; // longer than the editor pane's 900 ms scrolling rest
  const settleDeadline = Date.now() + 60_000;
  let stableSince = null;
  while (stableSince === null || Date.now() - stableSince < SETTLE_WINDOW) {
    if (Date.now() >= settleDeadline) {
      const seen = await renderer.evaluate(SCREEN_WORD).catch(() => 'none');
      throw journeyCheckFailure(journey, `j14-dark-pass-restored-settled-on-${seen}`);
    }
    let state = 'unread';
    try {
      state = await renderer.evaluate(`(() => { const screen = ${node}; if (!screen) return 'absent'; if (document.querySelector('[data-scrolling]')) return 'scrolling'; if (screen.__j14Seen === true) return 'stable'; screen.__j14Seen = true; return 'new'; })()`);
    } catch {
      // A read during a repaint answers on the next poll.
    }
    if (state !== 'stable') stableSince = null;
    else stableSince ??= Date.now();
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
}
