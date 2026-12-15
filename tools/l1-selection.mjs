import { globSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import ts from 'typescript';
import { loadServiceWeights, planServiceShards } from '../tests/support/duration-sequencer.ts';

const unit = name => 'tests/unit/' + name + '.test.ts';
const service = name => 'tests/service/' + name + '.test.ts';
const logic = ['review-category-reducers', 'review-report', 'report-export', 'report-export-v2'].map(unit);
const serviceControls = ['review-runs', 'deterministic-review', 'task-authorization', 'model-role-cascade', 'upgrade-rehearsal'].map(service);

// Additional contracts not expressed by imports, including consumers of persisted/serialized values.
const contracts = new Map([
  ['src/service/report-export.ts', [...logic, service('review-runs')]],
  ['src/service/review/review-report.ts', [...logic, service('review-runs')]],
  ['src/service/review/review-category-reducers.ts', [...logic, service('review-runs')]],
  ['src/service/learning/retrieval.ts', [unit('learning-retrieval'), unit('house-review-preference'), service('learning-eligibility')]],
  ['src/service/task-authorization.ts', [unit('task-authorization-readings'), service('task-authorization')]],
]);

function files(cwd, pattern) {
  return globSync(pattern, { cwd }).map(path => path.replaceAll('\\', '/')).sort();
}

// Follow the repository's relative NodeNext imports, including re-exports, types and test helpers.
// A missing relationship is not evidence of absence. Widen if there is no usable test in a required layer.
function importers(cwd) {
  const consumers = new Map();
  for (const path of files(cwd, '{src,tests}/**/*.ts')) {
    const { importedFiles } = ts.preProcessFile(readFileSync(join(cwd, path), 'utf8'), true, true);
    for (const { fileName } of importedFiles) {
      if (!fileName.startsWith('.')) continue;
      const source = posix.join(posix.dirname(path), fileName).replace(/\.js$/, '.ts');
      if (!consumers.has(source)) consumers.set(source, new Set());
      consumers.get(source).add(path);
    }
  }
  return consumers;
}

function affectedTests(path, consumers, focused) {
  const reached = new Set([path]);
  const tests = [];
  for (const source of reached) {
    for (const consumer of consumers.get(source) ?? []) {
      if (reached.has(consumer)) continue;
      reached.add(consumer);
      if (consumer.endsWith('.test.ts')) tests.push(consumer);
    }
    if (focused && tests.some(test => test.startsWith('tests/unit/'))) break;
  }
  return tests;
}

// stage = edit (one group), commit (union + types), pr (also affected service shards).
// Takes the complete readChanges().changes, never just a list of surviving paths.
export function selectTests(stage, changes, cwd = process.cwd()) {
  if (!['edit', 'commit', 'pr'].includes(stage)) throw new Error('invalid-stage');
  if (!changes.length) throw new Error('empty-diff');
  const units = files(cwd, 'tests/unit/**/*.test.ts');
  const services = files(cwd, 'tests/service/**/*.test.ts');
  const inventory = new Set([...units, ...services]);
  const selected = new Set();
  const reasons = new Set();
  let consumers;
  function add(reason, tests) {
    reasons.add(reason);
    for (const test of tests) {
      if (!inventory.has(test)) throw new Error('missing-test');
      selected.add(test);
    }
  }
  function widen(reason) {
    add(reason, units);
    if (stage === 'pr') add(reason, services);
  }
  for (const { status, paths } of changes) {
    if (!['A', 'M', 'D', 'T', 'R'].includes(status) || paths.length !== (status === 'R' ? 2 : 1) ||
      !paths.every(path => typeof path === 'string' && path.length)) throw new Error('incomplete-diff');
    if (!['A', 'M'].includes(status)) widen('rename-delete-or-type-change');
    for (const path of paths) {
      if (/^tests\/(unit|service)\/.*\.test\.ts$/.test(path)) add('changed-test', [path]);
      else if (/^docs\/agents\/(?:git-conventions|issue-tracker|document-lifecycle)\.md$/.test(path)) {
        add('documentation-contract', [unit('check-docs')]);
      } else if (path === 'THIRD_PARTY_NOTICES.md') widen('bundled-notices');
      else if (/^tools\/l1(?:-diff|-selection|-reporter)?\.mjs$/.test(path) ||
        ['tests/support/duration-sequencer.ts', 'tests/support/service-file-weights.json'].includes(path)) {
        add('selector-and-sequencer', [unit('l1-selection'), unit('service-shard-plan')]);
        if (stage === 'pr') add('weighted-service-controls', serviceControls);
      } else if (/^src\/shared\/|(?:^|\/)(?:store|storage|database|data-version|migrations?|.*schema|types)(?:[./-]|$)/.test(path)) {
        widen('shared-or-storage');
      } else if (status !== 'D' && status !== 'R' && /^src\/.*\.ts$/.test(path)) {
        consumers ??= importers(cwd);
        const affected = affectedTests(path, consumers, stage === 'edit');
        if (stage !== 'edit') affected.push(...(contracts.get(path) ?? []));
        const relatedUnits = affected.filter(test => test.startsWith('tests/unit/'));
        const relatedServices = affected.filter(test => test.startsWith('tests/service/'));
        if (!relatedUnits.length) add('unmapped-unit', units);
        else add(stage === 'edit' ? 'nearest-unit' : 'consumers-and-contracts', relatedUnits);
        if (stage === 'pr') {
          if (!relatedServices.length) add('unmapped-service', services);
          else add('service-consumers', relatedServices);
        }
      } else widen('unmapped-or-runtime-input');
    }
  }
  const chosen = [...selected].sort();
  const chosenServices = chosen.filter(path => path.startsWith('tests/service/'));
  const chosenUnits = chosen.filter(path => path.startsWith('tests/unit/'));
  if (!chosen.length || !units.length || (stage === 'pr' && !services.length)) throw new Error('empty-selection');
  const shards = chosenServices.length
    ? planServiceShards(chosenServices, loadServiceWeights(), Math.min(3, chosenServices.length)) : [];
  return {
    stage, units: chosenUnits, services: chosenServices, shards, reasons: [...reasons],
    excluded: { units: units.length - chosenUnits.length, services: services.length - chosenServices.length,
      reason: stage === 'pr' ? 'outside-affected-contracts' : 'outside-stage-or-deferred-to-pr' },
  };
}
