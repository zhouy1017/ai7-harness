import { globSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import ts from 'typescript';
import { ADMITTED_JOURNEYS } from '../e2e/controller.mjs';
import { documentationPath } from './ci/change-scope.mjs';
import { changeDigest } from './l1-diff.mjs';
import { loadServiceWeights, planServiceShards } from '../tests/support/duration-sequencer.ts';

const unit = name => 'tests/unit/' + name + '.test.ts';
const service = name => 'tests/service/' + name + '.test.ts';
const logic = ['review-category-reducers', 'review-report', 'report-export', 'report-export-v2'].map(unit);
const serviceControls = ['review-runs', 'deterministic-review', 'task-authorization', 'model-role-cascade', 'upgrade-rehearsal'].map(service);

// Single-owner helpers use the same tests and guest as their Journey. A new
// runner has to be admitted before it can use this narrow route.
const journeyScripts = new Map(ADMITTED_JOURNEYS.map(id => ['e2e/run-j' + id.slice(2) + '.mjs', id]));
export function journeyForRepair(path) {
  if (['e2e/upgrade-dialog.ps1', 'e2e/upgrade-focus.ps1', 'e2e/upgrade-dialog.mjs'].includes(path)) return 'J-12';
  if (path === 'e2e/j11-long-preferences.mjs') return 'J-11';
  if (path === 'e2e/j13-skill-install.mjs' || path === 'e2e/j13-skill-use.mjs') return 'J-13';
  return journeyScripts.get(path);
}

// A returned manuscript crosses persisted records, so an import graph alone
// cannot identify all consumers. Each named module also owns a unit/service pair.
const returnedChecks = new Map([
  ['identity', ['review-ledger', 'manuscript-structural-reimport']],
  ['premises', ['review-ledger-sources', 'read-through']],
  ['threads', ['delivery-drafts', 'delivery-review-ledger']],
  ['agreement', ['delivery-review-ledger', 'review-ledger']],
  ['outline', ['delivery-drafts', 'delivery-review-ledger']],
  ['continuation', ['review-ledger', 'reimport-chapters', 'read-through']],
  ['review', ['whole-review', 'delivery-review-ledger']],
  ['workspace', ['whole-review']],
]);
export function returnedModule(path) {
  if (/^src\/service\/delivery-(?:drafts|draft-edit|outline-export)\.ts$/u.test(path)) return 'delivery-drafts';
  if (path === 'src/main/returned-review-handlers.ts') return 'review';
  if (/^src\/renderer\/returned-workspace(?:-[a-z0-9]+)*\.(?:ts|css)$/u.test(path)) return 'workspace';
  const name = /^src\/service\/returned\/([a-z]+)(?:-[a-z0-9]+)*\.ts$/u.exec(path)?.[1] ??
    /^(?:src\/shared\/protocol|tests\/support)\/returned-([a-z]+)\.ts$/u.exec(path)?.[1];
  return returnedChecks.has(name) ? name : undefined;
}

// The workbench keeps view state in a renderer store. Only these concrete
// hosts share that boundary; a database store anywhere else still widens.
const workbench = /^src\/renderer\/(?:workbench\/(?:mount|contract|adapters|facts|store|view|native-view|words)|manuscript-workbench|manuscript-screen|delivery-drafts)\.ts$/u;
function workbenchTests(path, stage, inventory) {
  const tests = ['review-workbench', 'review-workbench-facts', 'manuscript-workbench-binding'].map(unit);
  if (path.endsWith('/delivery-drafts.ts')) tests.push(unit('delivery-drafts'));
  if (inventory.has(unit('returned-workspace')) || inventory.has(service('returned-workspace'))) {
    tests.push(unit('returned-workspace'));
    if (stage !== 'edit') tests.push(service('returned-workspace'));
  }
  if (stage === 'pr') {
    tests.push(service('review-workbench-commands'), service('manuscript-workbench-binding'));
    if (path.endsWith('/delivery-drafts.ts')) tests.push(service('delivery-drafts'), service('delivery-review-ledger'));
  }
  return tests;
}
function returnedTests(name, path, stage, inventory) {
  const drafts = name === 'delivery-drafts';
  const own = drafts ? name : 'returned-' + name;
  const tests = [unit(own)];
  if (stage === 'edit') return tests;
  tests.push(service(own));
  if (drafts || name === 'threads' || name === 'outline') tests.push(unit('outward-docx'));
  if (name === 'review') tests.push(unit('request-frames'));
  if (drafts) {
    for (const module of ['returned-threads', 'returned-outline']) {
      if (inventory.has(service(module)) || inventory.has(unit(module))) tests.push(unit(module), service(module));
    }
  }
  if (stage === 'pr') {
    if (drafts) tests.push(service('delivery-review-ledger'), service('whole-review'));
    else tests.push(...returnedChecks.get(name).map(service));
    if (/-(?:store|schema)(?:-|\.)/u.test(path)) tests.push(...['database-merge', 'store-inventory', 'upgrade-rehearsal'].map(service));
  }
  return tests;
}

const learningLedger = 'src/service/learning/ledger.ts';
// Both sizes call the store through a shared helper. The compatibility test loads
// its history through a build script, outside the TypeScript import graph.
const wordHistory = ['word-manifest-import', 'word-manifest-import-2001', 'import-retention', 'learning-eligibility',
  'learning-audit', 'house-review-preference-materials', 'memory-facade-compatibility'].map(service);

// A file-level import of EditorialStore or the shared protocol is too broad
// to identify callers of an added operation. Bind each exceptional edge to
// the *whole* reviewed delta, including both Git blobs, path and mode. The
// trusted checkout owns this list; no PR argument can authorise a match.
// Any other change in the diff is classified independently below.
const reviewedEdges = [
  // #1923 changed Word reads within one synchronous validation. Other ledger changes keep storage coverage.
  { name: 'word', digest: 'ec2022c25ad76c9abe31a3aff5ca8c613bb769b8c17f17c5060362ba4167f2f5', paths: [learningLedger] },
  { name: 'repeat', digest: 'acabf5dd493a47e0224f4e77ded3bf526c3ce2c6a65e05bd2c0c6d47fa8d3db6', paths: [
    'src/service/analysis/baseline-analysis-store.ts',
  ] },
  { name: 'continuation', digest: '8fbe7f7fc7541ab17fcac62da4eb93ed8b9fb6476a8e39b0584849e81f95a363', paths: [
    'src/shared/protocol/review-ledger.ts', 'src/service/analysis/baseline-analysis-store.ts',
    'src/service/analysis/reuse-plan.ts', 'src/service/review/review-ledger.ts',
    'src/service/review/review-ledger-coverage.ts', 'src/service/review/review-ledger-facts.ts',
  ] },
  { name: 'assembly', digest: 'd717f46e0d082debe5fffd6f1d0eb6be44591e74a6f0d55b60e6ca89a4d93b39', paths: [
    'src/shared/protocol.ts', 'src/shared/protocol/response-parts.ts', 'src/service/baseline-schema.ts',
    'src/service/data-version.ts', 'src/service/task-authorization.ts', 'src/service/database-merge.ts',
    'src/service/store-inventory.ts', 'src/service/store.ts', 'src/service/request-frames.ts',
    'src/service/whole-review.ts', 'src/service/index.ts', 'src/service/returned/review-links.ts',
    'src/main/application.ts', 'src/main/file-pickers.ts', 'src/main/preload.ts',
    'src/main/service-client.ts', 'src/renderer/navigation-generation.ts', 'e2e/credential-cleanup.mjs',
    'tools/human-test-preset.mjs', 'e2e/run-j01.mjs', 'e2e/run-j04.mjs', 'e2e/run-j07.mjs',
  ] },
  { name: 'reimport', digest: 'd22f7ebf025eacecd7fd724e9ca24608f7197993a449518d2dda5ca7002b7a1f', paths: [
    'src/service/import-review-records.ts',
  ] },
];

export function reviewedImpacts(changes) {
  const impacts = new Map();
  for (const { name, paths, digest } of reviewedEdges) {
    if (changeDigest(changes, paths) !== digest) continue;
    for (const path of paths) impacts.set(path, name);
  }
  return impacts;
}

// Include test helpers and direct uses, even through string-keyed dispatch.
// A test that imports only an unrelated constant from the same module does
// not use the changed operations. Source readers are still additive.
const symbols = {
  word: /\b(?:EditorialLearningLedger|inspectEditorialLearning|inspectLearningMaterials|wordCandidates|wordCurrentEligibility|validateWordImportSamples|wordSampleImports|captureWordSamples|retainWordImportSamples|wordImportControls|wordImportControlPins)\b/u,
  repeat: /\b(?:BaselineAnalysisStore|reusePlan(?:Digest)?|review-again|procedureBinding|comprehensiveReviewLaunch|launchComprehensive|frozenPlanDerives|definitionForDigest|startReceipt|prepareReviewAgain)\b/u,
  continuation: /\b(?:BaselineAnalysisStore|ReviewLedger(?:Decision|Interval)|carriedFrom|reusedFrom|reusePlan(?:Digest)?|review-again|unreadChanges|inspectRevision|coverageManifestFor|rangePlan|prepareReviewAgain|previewContinuation|launchContinuation|carryContinuation|(?:reused|recomputed|unreviewed)UnitOrdinals|lineage[^\r\n]*(?:reused|recomputed|unitOrdinal))\b/u,
  assembly: /\b(?:LATEST_SCHEMA_VERSION|BASELINE_SCHEMA_REVISION|SCHEMA_REVISION_CLASSES|IPC_CHANNELS|SERVICE_PROTOCOL_VERSION|decodeRequest|returnedReview|[a-z]*Returned\w*|[a-z]+Agreement\w*|[a-z]+ReplyOutline\w*|[a-z]+Continuation|listSentOutlines)\b/u,
  // Acknowledging an initial import does not read a returned version.
  reimport: /\b(?:loadStored(?:Reimport|Commit)Result|manuscript-reimport|manuscript_reimport_records|\w*ManuscriptReimport\w*)\b/u,
};
const impactChecks = {
  word: {
    units: ['learning-event-intake', 'learning-foundation', 'learning-provenance', 'learning-skill-drafts', 'learning-synthesis'],
    services: ['baseline-open', 'database-merge', 'database-replacement', 'upgrade-rehearsal', 'store-inventory', 'recovery', 'wal-checkpoint'],
    modules: [],
  },
  repeat: {
    units: ['baseline-analysis-reuse-plan', 'baseline-analysis-contract', 'request-frames'],
    services: ['comprehensive-start', 'review-runs', 'read-through', 'review-workbench-commands', 'task-authorization',
      'factual-verification', 'procedure-composite', 'plan-version-range', 'ordinary-production-review', 'review-role-binding'],
    modules: ['continuation'],
  },
  continuation: {
    units: ['review-ledger-coverage', 'baseline-analysis-reuse-plan', 'request-frames', 'review-category-reducers'],
    services: ['review-runs', 'review-ledger', 'review-ledger-sources', 'read-through', 'baseline-analysis', 'baseline-ordinals',
      'run-continuation', 'comprehensive-start', 'task-authorization', 'whole-review', 'factual-verification'],
    modules: ['continuation', 'identity', 'premises', 'agreement'],
  },
  assembly: {
    units: ['request-frames', 'task-authorization-readings', 'diagnostics', 'editor-protection', 'data-version', 'data-version-labels',
      'credential-cleanup', 'journey-check-markers', 'journey-locations', 'wave-verification', 'outward-docx',
      'service-client-timeouts', 'service-client-deadlines', 'book-ownership-gate', 'navigation-generation'],
    services: ['task-authorization', 'baseline-open', 'data-version', 'store-inventory', 'upgrade-rehearsal', 'database-exports',
      'database-merge', 'database-replacement', 'scheduled-backups', 'recovery', 'wal-checkpoint', 'whole-review', 'delivery-review-ledger'],
    modules: ['review', 'threads', 'agreement', 'outline', 'continuation', 'identity', 'premises'],
  },
  reimport: {
    units: ['import-review-reimport', 'reimport-tamper-control', 'reimport-groups'],
    services: ['reimport-chapters', 'manuscript-structural-reimport', 'import-retention', 'import-landing', 'recovery'],
    modules: ['identity'],
  },
};

function edgeChecks(impact, stage) {
  const { units, services, modules } = impactChecks[impact];
  const names = modules.map(name => 'returned-' + name);
  return [...units.map(unit), ...names.map(unit), ...(stage === 'edit' ? [] : names.map(service)),
    ...(stage === 'pr' ? services.map(service) : [])];
}

function requiresReview(path, returned, stage) {
  if (path === learningLedger) return stage !== 'edit';
  if (/^src\/service\/(?:upgrade-store|upgrade-backup|in-app-upgrade|recovery-objects)\.ts$/u.test(path)) return true;
  if (path.startsWith('src/service/returned/')) {
    return !returned || /(?:-(?:store|schema)(?:-|\.)|\/review-links\.ts$)/u.test(path);
  }
  return stage !== 'edit' && /^src\/service\/(?:import-review-records|analysis\/(?:baseline-analysis-store|reuse-plan)|review\/review-ledger(?:-coverage|-facts)?)\.ts$/u.test(path);
}

// Additional contracts not expressed by imports, including consumers of persisted/serialized values.
const contracts = new Map([
  ['tests/support/quotation-trail.ts', [unit('quotation-trail'), service('delivery-counterexamples')]],
  ['tests/support/quotation-chain.ts', [unit('quotation-trail'), service('delivery-counterexamples')]],
  ['tests/support/binding-exceptions.ts', [unit('binding-exceptions'), service('delivery-counterexamples')]],
  ['tests/support/counterexample-review.ts', [service('delivery-counterexamples')]],
  ['src/service/report-export.ts', [...logic, service('review-runs')]],
  ['src/service/review/review-report.ts', [...logic, service('review-runs')]],
  ['src/service/review/review-category-reducers.ts', [...logic, service('review-runs')]],
  ['src/service/learning/retrieval.ts', [unit('learning-retrieval'), unit('house-review-preference'), service('learning-eligibility')]],
  ['src/service/task-authorization.ts', [unit('task-authorization-readings'), service('task-authorization')]],
]);

function files(cwd, pattern) {
  return globSync(pattern, { cwd }).map(path => path.replaceAll('\\', '/')).sort();
}

// Tests also inspect source text instead of importing the product module. Collect literal paths
// anywhere in a reader or its caller (including URL constants, fileURLToPath and helper arguments). A directory
// or computed suffix implicates that reader for the whole known subtree, without executing its code.
function sourceReads(path, text) {
  const reads = new Set();
  function visit(node, parent) {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node)) {
      const value = node.text.replaceAll('\\', '/');
      if (!/^(?:\.{1,2}\/)*src(?:\/|$)/.test(value)) return;
      const source = value.startsWith('../') ? posix.join(posix.dirname(path), value) : posix.normalize(value);
      if (ts.isTemplateHead(node) || ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.PlusToken) {
        // The prefix can end in the middle of a filename.
        reads.add(source.slice(0, source.lastIndexOf('/') + 1) || 'src/');
      } else if (source.endsWith('.ts')) reads.add(source);
      else if (!posix.extname(source)) reads.add(source.endsWith('/') ? source : source + '/');
    }
    ts.forEachChild(node, child => visit(child, node));
  }
  visit(ts.createSourceFile(path, text, ts.ScriptTarget.Latest));
  return reads;
}

// Follow the repository's relative NodeNext imports, including re-exports, types and test helpers.
function importers(cwd, includeReads, adjacent, impacts = new Set()) {
  const consumers = new Map();
  const readers = new Map();
  const uses = new Map([...impacts].map(name => [name, new Set()]));
  // For hosted fast contracts, follow direct test imports through test helpers, without
  // traversing the entire product via shared composition roots such as EditorialStore.
  for (const path of files(cwd, adjacent ? 'tests/**/*.ts' : '{src,tests}/**/*.{ts,tsx}')) {
    const text = readFileSync(join(cwd, path), 'utf8');
    for (const [name, related] of uses) if (symbols[name].test(text)) related.add(path);
    // A shared reader can take its path from another file. Count explicit source arguments
    // conservatively even when the filesystem call itself is behind an import.
    if (includeReads && path.startsWith('tests/') && /\bread(?:File|dir)(?:Sync)?\b|\bsrc[\\/][^\s'"]*\.ts\b/.test(text)) {
      for (const source of sourceReads(path, text)) {
        if (!readers.has(source)) readers.set(source, new Set());
        readers.get(source).add(path);
      }
    }
    const { importedFiles } = ts.preProcessFile(text, true, true);
    for (const { fileName } of importedFiles) {
      if (!fileName.startsWith('.')) continue;
      const source = posix.join(posix.dirname(path), fileName).replace(/\.js(x?)$/, '.ts$1');
      if (!consumers.has(source)) consumers.set(source, new Set());
      consumers.get(source).add(path);
    }
  }
  return { consumers, readers, uses };
}

function affectedTests(paths, consumers, focused) {
  const reached = new Set(paths);
  for (const source of reached) {
    const direct = consumers.get(source) ?? [];
    for (const consumer of direct) reached.add(consumer);
    if (focused && [...direct].some(file => file.startsWith('tests/unit/') && file.endsWith('.test.ts'))) break;
  }
  return [...reached].filter(file => file.startsWith('tests/') && file.endsWith('.test.ts'));
}

// A file added by this difference did not exist in the tree every unchanged file was written against, so no unchanged
// file can import it, re-export it or name its path. Its only consumers are files this difference changes or adds, and
// each of those is selected by its own rule. Candidate blobs are read as data and parsed, never executed. Two things
// can still reach a file without naming it, and both keep the wide plan: an unchanged module that loads code by a
// computed specifier, and a file the difference adds that nothing grounded in a changed file mentions.
const sourceFile = /^src\/.*\.tsx?$/u;
const codeFile = /\.(?:[cm]?[jt]sx?)$/u;
const testFile = /^tests\/(?:unit|service)\/.*\.test\.ts$/u;

/** Every repository path a string in this source can name, relative strings resolved against the file and .js read as .ts. */
function namedPaths(path, text) {
  const named = new Set();
  const add = value => {
    if (!/^\.{1,2}\//u.test(value)) return;
    const target = posix.join(posix.dirname(path), value);
    named.add(target);
    named.add(target.replace(/\.js(x?)$/u, '.ts$1'));
  };
  const visit = node => {
    if (ts.isStringLiteralLike(node)) add(node.text.replaceAll('\\', '/'));
    else if (ts.isTemplateHead(node)) add(node.text.replaceAll('\\', '/') + '*');
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true));
  return named;
}

/**
 * Directories an unchanged module may load code from by a specifier it computes; '' stands for any place. A computed
 * `import()` argument that is a constant string names a package or one file; `require` counts only where
 * `createRequire` makes it a loader, since the repository also uses that name for its own assertion helper.
 */
function computedLoaders(cwd, changed) {
  const loaders = [];
  for (const path of files(cwd, 'src/**/*.{ts,tsx}')) {
    if (changed.has(path)) continue;
    const text = readFileSync(join(cwd, path), 'utf8');
    const requires = text.includes('createRequire');
    if (!/\bimport\s*\(/u.test(text) && !requires) continue;
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    const constants = new Map();
    for (const statement of source.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      for (const { name, initializer } of statement.declarationList.declarations) {
        if (ts.isIdentifier(name) && initializer && ts.isStringLiteralLike(initializer)) constants.set(name.text, initializer.text);
      }
    }
    const place = head => /^\.{1,2}\//u.test(head) ? posix.join(posix.dirname(path), head.slice(0, head.lastIndexOf('/') + 1)).replace(/\/?$/u, '/') : null;
    const visit = node => {
      const call = ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        requires && ts.isIdentifier(node.expression) && node.expression.text === 'require');
      const argument = call ? node.arguments[0] : undefined;
      if (argument && !ts.isStringLiteralLike(argument)) {
        const known = ts.isIdentifier(argument) ? constants.get(argument.text) : undefined;
        if (known !== undefined) { if (/^\.{1,2}\//u.test(known)) loaders.push(posix.join(posix.dirname(path), known)); }
        else {
          const head = ts.isTemplateExpression(argument) ? argument.head.text
            : ts.isBinaryExpression(argument) && ts.isStringLiteralLike(argument.left) ? argument.left.text : '';
          loaders.push(head === '' ? '' : place(head) ?? '');
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return loaders;
}

/**
 * The files this difference adds under src that a changed or added file reaches, directly or through other added
 * files. `read` returns the text of a path in the candidate, or null; without it nothing is reached.
 */
function referencedAdditions(changes, cwd, read) {
  const added = new Set(changes.filter(({ status, paths }) => status === 'A' && sourceFile.test(paths[0])).map(({ paths }) => paths[0]));
  if (!added.size || !read) return new Set();
  const changed = new Set(changes.flatMap(({ paths }) => paths));
  const loaders = computedLoaders(cwd, changed);
  const reachable = new Set([...added].filter(path => !loaders.some(directory => directory === '' || path.startsWith(directory))));
  const grounded = changes.filter(({ status, paths }) => status === 'M' && codeFile.test(paths[0]) || status === 'A' && testFile.test(paths[0])).map(({ paths }) => paths[0]);
  const queue = [...grounded], seen = new Set(grounded), referenced = new Set();
  while (queue.length) {
    const path = queue.pop();
    const text = read(path);
    if (typeof text !== 'string') continue;
    for (const named of namedPaths(path, text)) {
      const wildcard = named.endsWith('*');
      for (const target of reachable) {
        if (referenced.has(target) || !(wildcard ? target.startsWith(named.slice(0, -1)) : target === named)) continue;
        referenced.add(target);
        if (!seen.has(target)) { seen.add(target); queue.push(target); }
      }
    }
  }
  return referenced;
}

// stage = edit (one group), commit (union + types), pr (also affected service shards).
// Takes the complete readChanges().changes, never just a list of surviving paths.
export function selectTests(stage, changes, cwd = process.cwd(), read = path => { try { return readFileSync(join(cwd, path), 'utf8'); } catch { return null; } }) {
  if (!['edit', 'commit', 'pr'].includes(stage)) throw new Error('invalid-stage');
  return select(stage, changes, cwd, undefined, read);
}

// Use the reviewed test graph. New tests may add work, never replace an existing consumer.
export function selectAdjacentTests(changes, cwd, fixed, read = null) {
  return select('pr', changes, cwd, fixed, read);
}

function select(stage, changes, cwd, fixed, read = null) {
  if (!changes.length) throw new Error('empty-diff');
  const localUnits = files(cwd, 'tests/unit/**/*.test.ts');
  const units = [...localUnits];
  const services = files(cwd, 'tests/service/**/*.test.ts');
  const inventory = new Set([...units, ...services]);
  const edges = reviewedImpacts(changes);
  const impacts = new Set(edges.values());
  const inspected = new Set();
  const selected = new Set();
  const reasons = new Set();
  let unbounded = false;
  let localGraph, adjacentGraph, referenced;
  let journeyReaders;
  function add(reason, tests) {
    reasons.add(reason);
    for (const test of tests) {
      if (!inventory.has(test)) throw new Error('missing-test');
      selected.add(test);
    }
  }
  function widen(reason) {
    unbounded = true;
    add(reason, units);
    if (stage === 'pr') add(reason, services);
  }
  function addSourceReaders(path, graph) {
    for (const [source, readers] of graph.readers) {
      if (source.endsWith('/') ? !path.startsWith(source) : path !== source) continue;
      const tests = affectedTests(readers, graph.consumers, false)
        .filter(test => stage === 'pr' || test.startsWith('tests/unit/'));
      if (tests.length) add('source-readers', tests);
    }
  }
  if (fixed) add('fixed-counterexamples', fixed);
  // The trusted graph predates the candidate. Index additions before selecting
  // any consumers, even if the new source sorts ahead of its tests.
  if (fixed) for (const { status, paths } of changes) {
    const [path] = paths;
    if (status !== 'A' || paths.length !== 1 || !/^tests\/(unit|service)\/.*\.test\.ts$/.test(path) || inventory.has(path)) continue;
    inventory.add(path);
    (path.startsWith('tests/unit/') ? units : services).push(path);
  }
  for (const { status, paths } of changes) {
    if (!['A', 'M', 'D', 'T', 'R'].includes(status) || paths.length !== (status === 'R' ? 2 : 1) ||
      !paths.every(path => typeof path === 'string' && path.length)) throw new Error('incomplete-diff');
    if (!['A', 'M'].includes(status)) widen('rename-delete-or-type-change');
    for (const path of paths) {
      const returned = (status === 'M' || status === 'A') && returnedModule(path);
      const editor = status === 'M' && workbench.test(path);
      const edge = edges.get(path);
      const bounded = returned || editor || edge;
      // words-report walks these targets through a tool outside the test import graph.
      if (inventory.has(unit('ordinary-words')) && (path === 'src/shared/report-wording.ts' ||
        /^src\/renderer\/.*\.(?:m?[jt]s|html)$/u.test(path))) add('ordinary-words', [unit('ordinary-words')]);
      if (path === 'src/service/import-review-records.ts') add('reimport-proof', [service('reimport-chapters')]);
      // Require the named evidence even on a wide plan. Inventory alone cannot detect a missing file.
      if (stage === 'pr' && (path === learningLedger || path === 'tests/support/word-manifest.ts')) add('word-history', wordHistory);
      if (path === 'src/renderer/navigation-generation.ts' || /^src\/main\/(?:application|preload|[\w-]+-handlers)\.ts$/u.test(path)) {
        add('book-ownership', [unit('book-ownership-gate')]);
      }
      if (path === 'src/main/file-pickers.ts' && (inventory.has(unit('returned-review')) || inventory.has(service('returned-review')))) {
        add('returned-picker', [unit('returned-review')]);
      }
      if (/^tests\/(unit|service)\/.*\.test\.ts$/.test(path)) {
        add('changed-test', [path]);
      } else if (path.startsWith('tests/support/') && contracts.has(path)) {
        add('observation-consumers', contracts.get(path));
      } else if (['tools/release.mjs', 'tools/package-preflight.mjs', 'tests/support/gate-occurrence.ts'].includes(path)) {
        add('release-evidence', [unit('wave-verification'), unit('release-workflow'), unit('package-preflight')]);
        if (stage !== 'edit') add('gate-consumers', [unit('orca-release'), unit('nightly-queue'), unit('pr-gate-control'), unit('candidate-plan')]);
      } else if (path === 'tools/ci/fast-contracts.mjs') {
        add('fast-contracts', [unit('fast-contracts')]);
      } else if (/^(?:tools\/ci\/(?:README\.md|(?:change-scope|pr-gate|queue|release-authority|candidate-plan|check-prose|desktop|final|guest|pr-evidence|reviewed)\.mjs)|\.github\/workflows\/e2e(?:-candidate|-nightly(?:-queue)?|-wake)?\.yml)$/.test(path)) {
        add('verification', [unit('wave-verification'), unit('pr-gate-control')]);
        if (path === '.github/workflows/e2e.yml') add('pr-workflow', [unit('nightly-queue')]);
        if (stage !== 'edit') add('verified-consumers', [unit('candidate-plan'), unit('change-scope'), service('wave-verification')]);
      } else if (/^src\/renderer\/(?:finding-feedback|manuscript-source|styles|fonts)\.css$/.test(path)) {
        add('desktop-layout', [unit('short-scenes'), unit('short-selection')]);
      } else if (path === 'e2e/dispatch-chooser.mjs' || path === 'e2e/controller.mjs') {
        add('desktop-controls', [unit('journey-pointer-click'), unit('journey-check-markers'), unit('journey-failure-state'),
          unit('journey-locations'), unit('journey-renderer-diagnostics'), unit('wave-verification'), unit('short-scenes')]);
      } else if (status === 'M' && path === 'e2e/readiness-trace.mjs') {
        // Shared by the J-01/J-02 diagnostics, the controller and the short close path.
        add('readiness-sampler', [unit('readiness-trace')]);
        if (stage !== 'edit') add('readiness-consumers', ['j02-hosted-diagnostics', 'short-scenes',
          'journey-renderer-diagnostics', 'journey-check-markers', 'journey-locations', 'wave-verification'].map(unit));
        if (stage === 'pr') add('readiness-host', [service('wave-verification')]);
      } else if (journeyForRepair(path)) {
        if (journeyForRepair(path) === 'J-13') add('skill-install', [unit('skill-github-journey')]);
        if (journeyForRepair(path) === 'J-12') add('upgrade-focus', [unit('upgrade-focus')]);
        const script = 'run-j' + journeyForRepair(path).slice(2) + '.mjs';
        // Candidate additions already run as changed tests. Only the checkout's own sources can be read here.
        journeyReaders ??= localUnits.map(file => [file, readFileSync(join(cwd, file), 'utf8')])
          .filter(([, text]) => text.includes('run-j'));
        add('journey-contracts', [unit('journey-check-markers'), unit('journey-locations'), unit('wave-verification'),
          ...journeyReaders.filter(([, text]) => text.includes(script)).map(([file]) => file)]);
      } else if (/^e2e\/(?:run-all|run-gate|diagnose|debug|repeat|run)\.mjs$/.test(path)) {
        add('journey-runner', [unit('journey-check-markers'), unit('journey-locations'), unit('journey-renderer-diagnostics'),
          unit('wave-verification'), unit('nightly-queue')]);
      } else if (/^e2e\/(?:(?:short-(?:controller|input|navigation|process|scenes|source)|run-short(?:-ci)?|select-short)\.mjs|short-picker\.ps1)$/.test(path)) {
        add('short-path', [unit('short-scenes'), unit('short-selection'), unit('short-source'), unit('wave-verification')]);
      } else if (/^(?:PROGRESS\.md|docs\/development\/(?:development-plan|versioning|e2e-journeys)\.md)$/.test(path)) {
        // These records remain product inputs in the hosted classifier.
        add('integration-records', [unit('check-docs'), unit('check-version'), unit('change-scope'), unit('nightly-queue')]);
      } else if (status === 'M' && /^docs\/policies\/[A-Za-z][A-Za-z0-9-]*\.md$/.test(path)) {
        // An existing unversioned explanation. Versioned `.vN.md`, `.json` and `.schema.json` stay product inputs, as does
        // anything added, deleted or renamed here; only the document check and the units that read this directory apply.
        add('policy-explanation', ['check-docs', 'ordinary-production-launch', 'runtime-policy-retirement', 'local-tools',
          'platform-tools', 'primary-agent-harness-platform-tools', 'retrieval'].map(unit));
      } else if (path === 'tools/generate-provider-configuration.mjs' || path === 'docs/development/provider-support.md') {
        // The generator and the page it writes are checked by the provider configuration suite and the profile table it generates.
        add('provider-configuration', [unit('provider-configuration'), unit('model-profile')]);
      } else if (documentationPath(path)) {
        add('documentation-contract', [unit('check-docs')]);
      } else if (path === 'THIRD_PARTY_NOTICES.md') widen('bundled-notices');
      else if (/^tools\/l1(?:-diff|-selection|-reporter)?\.mjs$/.test(path) ||
        ['tests/support/duration-sequencer.ts', 'tests/support/service-file-weights.json'].includes(path)) {
        add('selector-and-sequencer', [unit('l1-selection'), unit('service-shard-plan'), unit('l1-focus')]);
        if (stage !== 'edit') add('runner', [service('l1-execution')]);
        if (stage === 'pr' && path.startsWith('tests/support/')) add('weighted-service-controls', serviceControls);
      } else if (edge && (path === 'e2e/credential-cleanup.mjs' || path === 'tools/human-test-preset.mjs')) {
        add('schema-consumers', [unit('credential-cleanup'), unit('data-version-labels')]);
      } else if (!edge && requiresReview(path, returned, stage)) {
        widen('shared-or-storage');
        if (returned) add('returned-' + returned, returnedTests(returned, path, stage, inventory));
      } else if (!bounded && (stage !== 'edit' && /^src\/shared\/|(?:^|\/)(?:store|storage|database|data-version|migrations?|.*schema|types)(?:[./-]|$)/.test(path))) {
        widen('shared-or-storage');
      } else if (status === 'A' && !returned && !bounded && (referenced ??= referencedAdditions(changes, cwd, read)).has(path)) {
        // Only changed files can use it, and they are selected themselves. A directory scan by a test still applies.
        reasons.add('added-source-referenced');
        addSourceReaders(path, fixed ? adjacentGraph ??= importers(cwd, stage !== 'edit', true, impacts) : localGraph ??= importers(cwd, stage !== 'edit', false));
      } else if (returned || (status !== 'D' && status !== 'R' && /^src\/.*\.tsx?$/.test(path))) {
        if (bounded) {
          if (edge) add('reviewed-' + edge, edgeChecks(edge, stage));
          if (editor) add('review-workbench', workbenchTests(path, stage, inventory));
          if (returned) add('returned-' + returned, returnedTests(returned, path, stage, inventory));
          if (stage === 'edit') continue;
        }
        // Follow direct imports, support code and source readers for each named
        // contract. Store and renderer composition roots serve many unrelated features.
        const graph = fixed || bounded
          ? adjacentGraph ??= importers(cwd, stage !== 'edit', true, impacts)
          : localGraph ??= importers(cwd, stage !== 'edit', false);
        const aliases = path.endsWith('.tsx') ? [path, path.slice(0, -1)] : [path];
        const hub = edge && ['src/shared/protocol.ts', 'src/service/store.ts', 'src/service/analysis/baseline-analysis-store.ts',
          'src/service/task-authorization.ts', 'src/service/request-frames.ts'].includes(path);
        const affected = affectedTests(hub ? [] : aliases, graph.consumers, stage === 'edit');
        if (edge && !inspected.has(edge)) {
          inspected.add(edge);
          affected.push(...affectedTests(graph.uses.get(edge), graph.consumers, false));
        }
        if (stage !== 'edit') affected.push(...(contracts.get(path) ?? []));
        const relatedUnits = affected.filter(test => test.startsWith('tests/unit/'));
        const relatedServices = affected.filter(test => test.startsWith('tests/service/'));
        if (bounded) {
          add('adjacent-contracts', stage === 'pr' ? affected : relatedUnits);
        } else if (stage === 'edit' && !relatedUnits.length && relatedServices.length) {
          add('nearest-service', relatedServices.slice(0, 1));
        } else if (fixed) {
          if (!affected.length && !affectedTests(graph.readers.get(path) ?? [], graph.consumers, false).length) widen('unmapped-source');
          else add('adjacent-contracts', affected);
        } else if (!relatedUnits.length) {
          unbounded = true;
          add('unmapped-unit', units);
        } else add(stage === 'edit' ? 'nearest-unit' : 'consumers-and-contracts', relatedUnits);
        if (!bounded && !fixed && stage === 'pr') {
          if (!relatedServices.length) {
            unbounded = true;
            add('unmapped-service', services);
          } else add('service-consumers', relatedServices);
        }
        // Source readers are additive: a broad directory scan must never suppress an unmapped fallback.
        addSourceReaders(path, graph);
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
    stage: fixed ? 'contracts' : stage, units: chosenUnits, services: chosenServices, shards, reasons: [...reasons],
    unbounded,
    excluded: { units: units.length - chosenUnits.length, services: services.length - chosenServices.length,
      reason: stage === 'pr' ? 'outside-affected-contracts' : 'outside-stage-or-deferred-to-pr' },
  };
}
