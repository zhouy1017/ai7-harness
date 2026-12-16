import { E2E_WINDOW_BASELINES } from './controller.mjs';

// The short paths borrow actions from J-01/02/05/08, never their completion identities.
const manuscript = ['import', 'open', 'compose', 'saved'];
const edit = ['launch', 'interactive', 'native-picker', ...manuscript];
const review = ['local-only', 'preview', 'authorize', 'settled', 'visible', 'locate'];
const plans = {
  'pr-smoke': ['launch', 'interactive', ...manuscript, ...review, 'exit'],
  'short-review': ['launch', 'interactive', 'import', 'open', 'history', 'resume', 'commission',
    'compose', 'saved', ...review, 'return', 'exit'],
  'short-edit': [...edit, 'close', 'relaunch', 'reopen', 'persisted', 'exit'],
  'probe-occluded': ['launch', 'cover', 'interactive'],
  'probe-interrupted': [...edit, 'interrupt', 'reopen'],
  'probe-recovery': [...edit, 'interrupt', 'relaunch', 'reopen', 'persisted', 'exit'],
};

const reasons = new Set([
  'sequence', 'incomplete', 'viewport', 'sample', 'source', 'launch', 'disconnect', 'timeout', 'cleanup', 'cancelled',
  'outside', 'occluded', 'unreachable', 'focus', 'hover', 'pressed-miss', 'untrusted', 'input',
  'picker', 'import', 'open', 'compose', 'saved', 'local-only', 'preview', 'authorize', 'settled',
  'navigation', 'history', 'resume', 'commission',
  'visible', 'locate', 'return', 'exit', 'interrupt', 'not-recovered', 'probe-missed',
]);

// #1848 owns the closed diagnostic table. These identify where a refusal
// occurred, never additional actions or evidence that a probe succeeded.
const points = Object.freeze({
  ready: 1, singlePage: 2, attach: 3, productReady: 4, measure: 5, dimensions: 6,
  library: 7, landing: 8, selectedBook: 9,
  menuPress: 10, menuOpen: 11, directPress: 12, directMode: 13, paragraph: 14, caret: 15,
  home: 16, homeCaret: 17, journalBefore: 18, observeIME: 19, beginIME: 20, startedIME: 21,
  insert: 22, endedIME: 23, saveKey: 24, confirmed: 25, book: 26,
  pickerScript: 27, pickerEnvironment: 28, pickerAccess: 29,
  pickerDenied: 30, pickerFailed: 31, pickerKilled: 32,
  // Only these exits from short-picker.ps1 carry a script position.
  nativeLoad: 33, nativeFocus: 34, nativeProcess: 35, nativeField: 36, nativeDialog: 37,
  nativeType: 38, nativeRecheck: 39, nativeValue: 40, nativeEnter: 41,
  nativeInspect: 42, nativeFileName: 43,
  nativeEmpty: 59, nativePartial: 60, nativeCase: 61, nativeMismatch: 62,
  recoveryPage: 63, recoveryJournal: 64, recoveryCommit: 65, recoveryEditor: 66, recoverySearch: 67,
  closeBefore: 44, closeCommand: 45, processExit: 46,
  // Missing main-process evidence, then explicit failure markers. These are
  // literal CLOSE_STEPS names, never numbers read from the child.
  'service-shutdown-answer': 47, 'service-exited': 48, 'service-stop-complete': 49,
  'stop-complete': 50, 'will-quit': 51,
  'service-shutdown-failed': 52, 'service-faulted': 53, 'service-force': 54,
  'service-stop-timeout': 55, 'app-exit': 56, 'close-risk-blocked': 57, 'service-already-stopped': 58,
  unconfirmed: 68, closeRisk: 69, journalAfter: 70,
  pickerPrepare: 71, pickerSpawn: 72, pickerBuffer: 73, pickerLimit: 74,
  pickerBeforeEntry: 75, pickerOtherExit: 76, pickerAfterEntry: 77, pickerSignal: 78, pickerReceipt: 79,
  pickerSecurity: 80, pickerBinding: 81, pickerParse: 82, pickerNotFound: 83,
  relationship: 84, importPress: 85, receipt: 86, firstBlock: 87, editorOpen: 88,
  overview: 89, historyRecord: 90, resume: 91, lead: 92, commissionOpen: 93, commissionClose: 94,
});

const undetailed = new Set(['unexpected', 'sequence', 'incomplete', 'cleanup', 'cancelled', 'probe-missed', 'occluded', 'not-recovered']);

export function pickerPoint({ started, denied, overflow, killed, signal, empty, entered, code }) {
  if (!started) return denied ? 'pickerDenied' : 'pickerSpawn';
  if (overflow) return 'pickerBuffer';
  if (killed) return signal ? 'pickerLimit' : 'pickerKilled';
  if (signal) return 'pickerSignal';
  if (!Number.isInteger(code)) return 'pickerFailed';
  if (empty) return code === 1 ? 'pickerBeforeEntry' : 'pickerOtherExit';
  if (!entered) return 'pickerReceipt';
  return Object.keys(points).find(key => key.startsWith('native') && points[key] === code) ?? 'pickerAfterEntry';
}

export class ShortFailure extends Error {
  constructor(reason) { super(reasons.has(reason) ? reason : 'unexpected'); }
}

export function requireShort(condition, reason) {
  if (!condition) throw new ShortFailure(reason);
}

const admitted = (layer, size) => typeof layer === 'string' && typeof size === 'string'
  && Object.hasOwn(plans, layer) && Object.hasOwn(E2E_WINDOW_BASELINES, size);
const negative = layer => layer === 'probe-occluded' || layer === 'probe-interrupted';
const planLine = (layer, size) => `SHORT_PLAN/${layer}/${size}/${plans[layer].join(',')}`;
const stepLine = (layer, action) => `SHORT_STEP/${layer}/${action}`;

// Consume the original process's lines in order. The trusted caller supplies
// layer and window, and binds the invocation to its own head and attempt.
export function acceptsShort(layer, size, result) {
  if (!admitted(layer, size) || negative(layer) || result?.status !== 0 || result.signal || result.error) return false;
  const { lines } = result;
  if (!Array.isArray(lines)) return false;
  const expected = [planLine(layer, size), ...plans[layer].map(action => stepLine(layer, action))];
  return lines.length === expected.length + 2 && expected.every((line, i) => line === lines[i]) && typeof lines.at(-2) === 'string'
    && new RegExp(`^SHORT_TIME/${layer}/[0-9]{1,10}$`).test(lines.at(-2))
    && lines.at(-1) === `SHORT_DONE/${layer}/${size}/${E2E_WINDOW_BASELINES[size].viewport}/pass/complete`;
}

// A failure is never completion evidence. Only the known reason and position
// can leave the child, even if the other trace lines are malformed.
export function shortFailure(layer, size, lines) {
  if (!admitted(layer, size)) return null;
  const results = lines.filter(line => typeof line === 'string' && line.startsWith('SHORT_DONE/'));
  const prefix = 'SHORT_DONE/' + layer + '/' + size + '/';
  if (results.length !== 1 || !results[0].startsWith(prefix)) return null;
  const failure = /^(?:unknown|[0-9]{1,5}x[0-9]{1,5})\/fail\/([a-z-]+?)(?:-d(\d\d))?$/u.exec(results[0].slice(prefix.length));
  if (!failure || (failure[1] !== 'unexpected' && !reasons.has(failure[1]))) return null;
  if (failure[2] && !Object.values(points).includes(Number(failure[2])) && Number(failure[2]) < 95) return null;
  return failure[1] + (failure[2] ? '-d' + failure[2] : '');
}

export async function runShort(layer, size, perform, write = console.log) {
  if (!admitted(layer, size)) {
    write('SHORT_DONE/invalid/unknown/unknown/fail/arguments');
    return 2;
  }
  const start = performance.now();
  let measured = 'unknown';
  let measuredWindows = 0;
  let completed = 0;
  let point;
  const plan = plans[layer];
  const at = (name, observation) => {
    point = typeof name === 'string' && Object.hasOwn(points, name) ? points[name] : undefined;
    // Only the composition wait may expose the renderer's fixed evidence code.
    // Native picker and save codes belong to their own plan positions.
    if (name === 'endedIME' && plan[completed] === 'compose' &&
        Number.isInteger(observation) && observation >= 95 && observation <= 99) point = observation;
  };
  write(planLine(layer, size));
  const viewport = (width, height) => {
    at('measure');
    requireShort([width, height].every(n => Number.isInteger(n) && n > 0 && n <= 16384), 'viewport');
    measured = `${width}x${height}`;
    at('dimensions');
    requireShort(measured === E2E_WINDOW_BASELINES[size].viewport, 'viewport');
    measuredWindows++;
    point = undefined;
  };
  const step = action => {
    requireShort(completed < plan.length && action === plan[completed], 'sequence');
    if (action === 'launch' || action === 'relaunch') requireShort(measuredWindows === (action === 'launch' ? 1 : 2), 'viewport');
    write(stepLine(layer, action));
    completed++;
    point = undefined;
  };
  let result = 'pass/complete';
  try {
    await perform({ layer, size, viewport, step, at });
    requireShort(!negative(layer), 'probe-missed');
    requireShort(completed === plan.length && measuredWindows === (plan.includes('relaunch') ? 2 : 1), 'incomplete');
  } catch (error) {
    const reason = error instanceof ShortFailure && reasons.has(error.message) ? error.message : 'unexpected';
    // Keep the dedicated negative probes' receipts unchanged. Pipe errors
    // carry only the fixed location, never the transport's error text.
    const detail = point && (!undetailed.has(reason) ||
      (point >= points.closeBefore && point <= points.processExit && reason === 'unexpected') ||
      ((point >= points.relationship && point <= points.commissionClose ||
        layer === 'probe-recovery' && point >= points.recoveryPage && point <= points.recoverySearch) &&
        (reason === 'occluded' || reason === 'unexpected')));
    result = `fail/${reason}` + (detail ? `-d${String(point).padStart(2, '0')}` : '');
  }
  if (completed < plan.length) write(`SHORT_SKIP/${layer}/not-completed/${plan.length - completed}`);
  write(`SHORT_TIME/${layer}/${Math.round(performance.now() - start)}`);
  write(`SHORT_DONE/${layer}/${size}/${measured}/${result}`);
  return result === 'pass/complete' ? 0 : 1;
}
