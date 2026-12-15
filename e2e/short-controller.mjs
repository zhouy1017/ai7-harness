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
  const plan = plans[layer];
  write(planLine(layer, size));
  const viewport = (width, height) => {
    requireShort([width, height].every(n => Number.isInteger(n) && n > 0 && n <= 16384), 'viewport');
    measured = `${width}x${height}`;
    requireShort(measured === E2E_WINDOW_BASELINES[size].viewport, 'viewport');
    measuredWindows++;
  };
  const step = action => {
    requireShort(completed < plan.length && action === plan[completed], 'sequence');
    if (action === 'launch' || action === 'relaunch') requireShort(measuredWindows === (action === 'launch' ? 1 : 2), 'viewport');
    write(stepLine(layer, action));
    completed++;
  };
  let result = 'pass/complete';
  try {
    await perform({ layer, size, viewport, step });
    requireShort(!negative(layer), 'probe-missed');
    requireShort(completed === plan.length && measuredWindows === (plan.includes('relaunch') ? 2 : 1), 'incomplete');
  } catch (error) {
    const reason = error instanceof ShortFailure && reasons.has(error.message) ? error.message : 'unexpected';
    result = `fail/${reason}`;
  }
  if (completed < plan.length) write(`SHORT_SKIP/${layer}/not-completed/${plan.length - completed}`);
  write(`SHORT_TIME/${layer}/${Math.round(performance.now() - start)}`);
  write(`SHORT_DONE/${layer}/${size}/${measured}/${result}`);
  return result === 'pass/complete' ? 0 : 1;
}
