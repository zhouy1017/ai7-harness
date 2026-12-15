import { readChanges } from '../tools/l1-diff.mjs';
import { ADMITTED_JOURNEYS } from './controller.mjs';

// Only modifications to these internal implementations have a reviewed
// no-desktop boundary. Each still affects Book isolation, evidence, export
// or storage and therefore requires full coverage on the integration tree.
const internal = new Map([
  ['src/service/learning/retrieval.ts', 'preference-selection'],
  ['src/service/review/review-category-reducers.ts', 'review-reduction'],
  ['src/service/review/review-report.ts', 'review-report'],
  ['src/service/docx-run-mapping.ts', 'docx-run-mapping'],
  ['src/service/manuscript/bounded-schema-sql.ts', 'internal-schema'],
  ['src/service/store-schema.ts', 'internal-schema'],
]);

// A row describes exercised actions, not a claim to have completed a Journey.
const routes = new Map();
function route(paths, flows, { layout = false, risk } = {}) {
  for (const path of paths) routes.set(path, { flows, layout, risk });
}
route(['src/renderer/review-return.ts'], ['review'], { risk: 'cross-book-return' });
route(['src/renderer/review-sheet-choices.ts'], ['review'], { risk: 'review-egress' });
route(['src/renderer/review-labels.ts'], ['review'], { layout: true, risk: 'review-egress' });
route(['src/renderer/review-workspace.ts'], ['review'], { layout: true, risk: 'review-authority' });
route(['src/renderer/finding-feedback.css'], ['review'], { layout: true });
route(['src/main/review-handlers.ts', 'src/shared/protocol/review-runs.ts', 'src/shared/protocol/review.ts'],
  ['review'], { risk: 'review-ipc' });
route(['src/renderer/editor-modes-labels.ts'], ['edit'], { layout: true });
route(['src/renderer/editor.ts', 'src/renderer/editor-input-mode.ts', 'src/shared/protocol/manuscript-window.ts'],
  ['edit'], { risk: 'manuscript-write' });
route(['src/renderer/manuscript-source.css', 'src/renderer/manuscript-search-labels.ts'],
  ['edit'], { layout: true, risk: 'manuscript-write' });
route(['src/renderer/manuscript-screen.ts'], ['review', 'edit'], { layout: true, risk: 'manuscript-write' });
route(['src/renderer/shell.ts', 'src/renderer/shell-labels.ts',
  'src/renderer/navigation-generation.ts', 'src/renderer/book-overview-screen.ts', 'src/renderer/library-screen.ts'],
  ['review', 'edit'], { layout: true, risk: 'book-navigation' });
route(['src/main/file-pickers.ts', 'src/main/import-editing-handlers.ts', 'src/shared/protocol/import-intake.ts',
  'src/renderer/import-entry.ts', 'src/renderer/import-review.ts'], ['edit'], { risk: 'native-import' });
route(['src/main/service-client.ts', 'src/main/application-quit.ts', 'src/service/recovery-objects.ts'],
  ['recovery'], { risk: 'process-recovery' });
route(['src/renderer/styles.css', 'src/renderer/fonts.css', 'src/renderer/index.html', 'src/main/e2e-window.ts'],
  ['review', 'edit'], { layout: true, risk: 'shared-layout' });
route(['src/renderer/index.ts'], ['review', 'edit', 'recovery'], { layout: true, risk: 'shared-runtime' });
route(['src/main/application.ts', 'src/main/preload.ts', 'src/shared/protocol.ts'],
  ['review', 'edit', 'recovery'], { risk: 'shared-runtime' });
route(['e2e/controller.mjs', 'e2e/dispatch-chooser.mjs', 'e2e/short-navigation.mjs',
  'e2e/short-controller.mjs', 'e2e/short-input.mjs', 'e2e/short-scenes.mjs', 'e2e/short-process.mjs',
  'e2e/run-short.mjs', 'e2e/run-short-ci.mjs', 'e2e/short-source.mjs', 'e2e/select-short.mjs',
  'tests/unit/j13-skill-library.test.ts', 'tests/unit/j15-word-lineage-readiness.test.ts', 'tests/unit/journey-reading-place.test.ts',
  'tests/unit/short-scenes.test.ts', 'tests/unit/short-selection.test.ts', 'tests/unit/short-source.test.ts'],
  ['review', 'edit', 'recovery'], { risk: 'scene-control' });
route(['e2e/short-picker.ps1'], ['edit'], { risk: 'native-import' });

// Trusted caller supplies immutable commits, never a candidate-authored path
// list. Use #1840's entire committed input and bind consumption to its identity.
export function selectShort({ base, head, fingerprint, cwd = process.cwd() }) {
  if (![base, head].every(value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value))) {
    throw new Error('exact-commits-required');
  }
  const snapshot = readChanges({ cwd, base, head });
  if (snapshot.base !== base || snapshot.head !== head ||
      (fingerprint !== undefined && fingerprint !== snapshot.fingerprint)) throw new Error('identity-mismatch');
  const flows = new Set(), boundaries = new Set(), risks = new Set();
  let layout = false;
  for (const { status, paths } of snapshot.changes) {
    if (status !== 'M' && status !== 'A') risks.add('rename-delete-or-type-change');
    for (const path of paths) {
      const boundary = internal.get(path);
      if (boundary && status === 'M') {
        boundaries.add(boundary);
        risks.add(boundary);
        continue;
      }
      const row = routes.get(path) ?? (
        /^src\/renderer\/(?:[\w-]+\/)*(?:[\w-]*workbench[\w-]*|[\w-]*navigation[\w-]*|sidebar[\w-]*)\.(?:tsx?|css)$/.test(path)
          ? { flows: ['review'], layout: true, risk: 'book-navigation' } : null);
      if (!row) {
        risks.add('unmapped');
        continue;
      }
      for (const flow of row.flows) flows.add(flow);
      layout ||= row.layout;
      if (row.risk) risks.add(row.risk);
    }
  }
  // The two principal paths share intake. Recovery has an independent
  // interruption/relaunch control; it never replaces either main path.
  const layers = [];
  if (flows.has('review')) layers.push('short-review');
  if (flows.has('edit') || flows.has('recovery')) layers.push('short-edit');
  if (flows.size > 2) risks.add('additional-flow-recovery');
  const uncertain = risks.has('unmapped') || risks.has('rename-delete-or-type-change');
  const windows = layout ? ['1440x900', '1920x1080', '1024x720'] : ['1440x900'];
  const mode = layers.length ? 'batch' : uncertain || !boundaries.size ? 'blocked' : 'zero';
  const batches = layers.length ? windows.map(window => ({ window, layers: [...layers] })) : [];
  const diagnostics = flows.has('recovery') ? ['probe-interrupted', 'probe-recovery'] : [];
  if (risks.has('scene-control')) diagnostics.unshift('probe-occluded');
  return {
    base, head, mergeBase: snapshot.mergeBase, fingerprint: snapshot.fingerprint,
    l2: { mode, boundaries: [...boundaries], flows: [...flows], batches, diagnostics },
    // This selector has no documentation exemption or acceptance authority.
    pr: 'pr-smoke',
    candidate: risks.size
      ? { mode: 'full', reasons: [...risks], journeys: [...ADMITTED_JOURNEYS] }
      : { mode: 'short', layers: layers.length ? layers : ['short-review'] },
  };
}

if (import.meta.main) {
  const [base, head, ...extra] = process.argv.slice(2);
  try {
    const plan = selectShort({ base, head: extra.length ? null : head });
    console.log(JSON.stringify(plan));
    process.exitCode = plan.l2.mode === 'blocked' ? 1 : 0;
  } catch (error) {
    const usage = error.message === 'exact-commits-required';
    console.log(JSON.stringify({ outcome: 'blocked', reason: usage ? 'exact-commits-required' : 'incomplete-input' }));
    process.exitCode = usage ? 2 : 1;
  }
}
