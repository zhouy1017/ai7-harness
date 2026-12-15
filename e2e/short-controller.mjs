import { E2E_WINDOW_BASELINES } from './controller.mjs';

// #1848 trials only. J-01 intake, J-02 editing, J-05 local review and J-08 restart
// supply actions, never completion identities. Neither standing list consumes these.
const manuscript = ['import', 'open', 'compose', 'saved'];
const edit = ['launch', 'interactive', 'native-picker', ...manuscript];
const review = ['launch', 'interactive', ...manuscript, 'local-only', 'preview', 'authorize', 'settled', 'visible', 'locate'];
const plans = {
  'pr-smoke': [...review, 'exit'],
  'short-review': [...review, 'return', 'exit'],
  'short-edit': [...edit, 'close', 'relaunch', 'reopen', 'persisted', 'exit'],
  'probe-occluded': ['launch', 'cover', 'interactive'],
  'probe-interrupted': [...edit, 'interrupt', 'reopen'],
  'probe-recovery': [...edit, 'interrupt', 'relaunch', 'reopen', 'persisted', 'exit'],
};

const reasons = new Set([
  'sequence', 'incomplete', 'viewport', 'sample', 'launch', 'disconnect', 'timeout', 'cleanup', 'cancelled',
  'outside', 'occluded', 'unreachable', 'focus', 'hover', 'pressed-miss', 'untrusted', 'input',
  'picker', 'import', 'open', 'compose', 'saved', 'local-only', 'preview', 'authorize', 'settled',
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
  pickerDenied: 30, pickerFailed: 31, pickerKilled: 32,
  // Only these exits from short-picker.ps1 carry a script position.
  nativeLoad: 33, nativeFocus: 34, nativeProcess: 35, nativeField: 36, nativeDialog: 37,
  nativeType: 38, nativeRecheck: 39, nativeValue: 40, nativeEnter: 41,
  nativeInspect: 42, nativeFileName: 43,
  imeObserver: 44, imeMissing: 45, imeReplaced: 46,
  // Each row distinguishes data-composing true, false and absent/unknown.
  noEndOpen: 47, noEndClosed: 48, noEndUnknown: 49,
  noEndWindowOpen: 50, noEndWindowClosed: 51, noEndWindowUnknown: 52,
  noEndEditorOpen: 53, noEndEditorClosed: 54, noEndEditorUnknown: 55,
  untrustedEndOpen: 56, untrustedEndClosed: 57, untrustedEndUnknown: 58,
  endWindowOpen: 59, endWindowClosed: 60, endWindowUnknown: 61,
  endEditorOpen: 62, endEditorClosed: 63, endEditorUnknown: 64,
  focusedEndOpen: 65, focusedEndClosed: 66, focusedEndUnknown: 67,
  unconfirmed: 68, closeRisk: 69, journalAfter: 70,
  pickerPrepare: 71, pickerSpawn: 72, pickerBuffer: 73, pickerLimit: 74,
  pickerBeforeEntry: 75, pickerOtherExit: 76, pickerAfterEntry: 77, pickerSignal: 78, pickerReceipt: 79,
  pickerSecurity: 80, pickerBinding: 81, pickerParse: 82, pickerNotFound: 83,
  // Same candidate checks, split by the first compositionend's trust.
  imeFocus: 84, imeTarget: 85, imeUpdate: 86, preeditPair: 87, preeditKind: 88, commitPair: 89, commitKind: 90, candidate: 91,
  untrustedFocus: 92, untrustedTarget: 93, untrustedUpdate: 94, untrustedPreeditPair: 95,
  untrustedPreeditKind: 96, untrustedCommitPair: 97, untrustedCommitKind: 98, untrustedCandidate: 99,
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

export function imePoint(code) {
  if (Number.isInteger(code) && ((code >= 44 && code <= 67) || (code >= 84 && code <= 99))) {
    return Object.keys(points).find(name => points[name] === code);
  }
  return 'endedIME';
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
  const at = name => { point = typeof name === 'string' && Object.hasOwn(points, name) ? points[name] : undefined; };
  const plan = plans[layer];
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
    const detail = point && !undetailed.has(reason);
    result = `fail/${reason}` + (detail ? `-d${String(point).padStart(2, '0')}` : '');
  }
  if (completed < plan.length) write(`SHORT_SKIP/${layer}/not-completed/${plan.length - completed}`);
  write(`SHORT_TIME/${layer}/${Math.round(performance.now() - start)}`);
  write(`SHORT_DONE/${layer}/${size}/${measured}/${result}`);
  return result === 'pass/complete' ? 0 : 1;
}
