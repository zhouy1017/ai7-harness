import { E2E_WINDOW_BASELINES } from '../../e2e/controller.mjs';
import { selectShort } from '../../e2e/select-short.mjs';
import { acceptsShort } from '../../e2e/short-controller.mjs';
import { changeDigest, readChanges } from '../l1-diff.mjs';
import { journeyForRepair, returnedModule, reviewedImpacts } from '../l1-selection.mjs';
import { documentationPath } from './change-scope.mjs';

// These four integration records affect L1 and the hosted Gate, but have
// no desktop behavior of their own. Leave hosted prose classification intact.
const recordOnly = path => documentationPath(path) ||
  /^(?:PROGRESS\.md|docs\/development\/(?:development-plan|versioning|e2e-journeys)\.md)$/u.test(path);

// Pure planning and verification. The host runner owns the guest, build, authenticated
// invocation and live process results. No file of candidate-supplied results is accepted.
export function guestPlan({ cwd = process.cwd(), base, head }) {
  const snapshot = readChanges({ cwd, base, head });
  const { fingerprint } = snapshot;
  const { l2, candidate } = selectShort({ cwd, base, head, fingerprint });
  // One full-Journey script is not a change to the editor layout. Route it to
  // its own host layer. Never infer a zero-guest plan for a mixed or unknown path.
  const edges = reviewedImpacts(snapshot.changes);
  // Only the reviewed 30 -> 120 minute outer Windows job limit. A different
  // workflow edit needs its own impact assessment.
  const workflow = '.github/workflows/e2e.yml';
  const limitOnly = changeDigest(snapshot.changes, [workflow]) === '7a1c10592669f70c55c9f1c4a4beae91bdcbe346402b6df5aedde0a059a9b259';
  // The reviewed IPC addition only expands three exact lists of exposed
  // methods. Any other script change still requires its own Journey.
  const journeys = [...new Set(snapshot.paths.filter(path => edges.get(path) !== 'assembly').map(journeyForRepair).filter(Boolean))];
  const tooling = snapshot.changes.every(({ status, paths }) =>
    ['A', 'M'].includes(status) && paths.length === 1 && (recordOnly(paths[0]) || journeyForRepair(paths[0]) ||
      (limitOnly && paths[0] === workflow) ||
      /^tests\/(?:support|unit|service)\/.*\.ts$/u.test(paths[0]) ||
      /^tools\/(?:l1(?:-diff|-selection|-reporter)?\.mjs|ci\/(?:README\.md|(?:pr-gate|pr-evidence|queue|guest|change-scope|release-authority|desktop|fast-contracts|final|candidate-plan)\.mjs))$/u.test(paths[0])));
  if (journeys.length) {
    if (!tooling || l2.mode === 'batch') return { base, head, fingerprint, mode: 'blocked', candidate };
    return { base, head, fingerprint, mode: 'journeys', boundaries: ['journey-repair'],
      batches: [{ window: '1440x900', layers: journeys.map(id => 'e2e:' + id) }], diagnostics: [], candidate };
  }
  if (snapshot.paths.some(path => /^src\/renderer\/returned-workspace(?:-[a-z0-9]+)*\.(?:ts|css)$/u.test(path))) {
    const layers = [...new Set(['short-review', ...l2.batches.flatMap(batch => batch.layers)])];
    return { base, head, fingerprint, ...l2, mode: 'batch', candidate,
      flows: [...new Set(['review', ...l2.flows])],
      batches: ['1440x900', '1920x1080', '1024x720'].map(window => ({ window, layers })) };
  }
  if (l2.mode === 'blocked' && edges.size && snapshot.changes.every(({ status, paths: [path] }) =>
    ['A', 'M'].includes(status) && (edges.has(path) || returnedModule(path) === 'continuation' ||
      /^tests\/(?:support|unit|service)\/.*\.ts$/u.test(path)))) {
    return { base, head, fingerprint, ...l2, mode: 'batch', candidate,
      flows: ['review'], batches: [{ window: '1440x900', layers: ['short-review'] }] };
  }
  const internal = snapshot.changes.every(({ status, paths }) =>
    ['A', 'M'].includes(status) && paths.length === 1 && (recordOnly(paths[0]) ||
      /^tests\/(?:support|unit|service)\/.*\.ts$/u.test(paths[0]) ||
      ['identity', 'premises', 'threads', 'agreement', 'outline', 'continuation', 'delivery-drafts'].includes(returnedModule(paths[0])) ||
      /^src\/service\/(?:learning\/[^/]+|review\/(?:review-category-reducers|review-report|review-runs|review-run-driver)|report-export|docx-run-mapping|store-schema|manuscript\/bounded-schema-sql)\.ts$/u.test(paths[0])));
  if ((internal || tooling) && l2.mode === 'blocked') return { base, head, fingerprint, mode: 'zero',
    boundaries: ['internal-logic-and-tests'], batches: [], diagnostics: [], candidate };
  return { base, head, fingerprint, ...l2, candidate };
}

// A diagnostic is useful only if it reached the intended obstacle. It cannot
// substitute for a positive short path or the separately observed recovery.
const probes = new Map([
  ['probe-occluded', { steps: ['launch', 'cover'], pending: 'interactive', reason: 'occluded' }],
  ['probe-interrupted', { steps: ['launch', 'interactive', 'native-picker', 'import', 'open', 'compose', 'saved', 'interrupt'],
    pending: 'reopen', reason: 'not-recovered' }],
]);

function observedRefusal(layer, size, row) {
  const { steps, pending, reason } = probes.get(layer);
  const { lines } = row;
  const expected = ['SHORT_PLAN/' + layer + '/' + size + '/' + [...steps, pending].join(','),
    ...steps.map(step => 'SHORT_STEP/' + layer + '/' + step), 'SHORT_SKIP/' + layer + '/not-completed/1'];
  return row.status === 1 && !row.error && !row.signal && Array.isArray(lines) &&
    lines.length === expected.length + 2 && expected.every((line, index) => line === lines[index]) &&
    new RegExp('^SHORT_TIME/' + layer + '/[0-9]{1,10}$').test(lines.at(-2)) &&
    lines.at(-1) === 'SHORT_DONE/' + layer + '/' + size + '/' + E2E_WINDOW_BASELINES[size].viewport + '/fail/' + reason;
}

export function verifyGuest(plan, observed) {
  if (plan.mode === 'blocked' || !Array.isArray(observed)) return false;
  if (plan.mode === 'zero') return plan.boundaries.length > 0 && observed.length === 0;
  if (plan.mode !== 'batch' || !plan.batches.length) return false;
  const expected = plan.batches.flatMap(batch => batch.layers.map(layer => [layer, batch.window]));
  for (const layer of plan.diagnostics) expected.push([layer, '1440x900']);
  return observed.length === expected.length && expected.every(([layer, window], index) => {
    const row = observed[index];
    return row?.head === plan.head && row.fingerprint === plan.fingerprint &&
      (probes.has(layer) ? observedRefusal(layer, window, row) : acceptsShort(layer, window, row));
  });
}

if (import.meta.main) {
  try {
    const [base, head, ...extra] = process.argv.slice(2);
    if (extra.length || ![base, head].every(sha => /^[a-f0-9]{40}$/u.test(sha))) throw new Error();
    const plan = guestPlan({ base, head });
    console.log(JSON.stringify(plan));
    process.exitCode = plan.mode === 'blocked' ? 1 : 0;
  } catch { console.error('GUEST/incomplete-input'); process.exitCode = 1; }
}
