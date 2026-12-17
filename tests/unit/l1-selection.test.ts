import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const { readChanges, localChanges, parseChanges } = await import(new URL('../../tools/l1-diff.mjs', import.meta.url).href);
const selection = await import(new URL('../../tools/l1-selection.mjs', import.meta.url).href);
const { selectTests } = selection;
const { verifyResults } = await import(new URL('../../tools/l1.mjs', import.meta.url).href);
const { reportFile } = await import(new URL('../../tools/l1-reporter.mjs', import.meta.url).href);
const unit = (name: string) => 'tests/unit/' + name + '.test.ts';
const service = (name: string) => 'tests/service/' + name + '.test.ts';
const modified = (...paths: string[]) => paths.map(path => ({ status: 'M', paths: [path] }));

it('keeps a single Journey or native helper repair within its own contracts', async () => {
  const { selectAdjacentTests } = await import(new URL('../../tools/l1-selection.mjs', import.meta.url).href);
  const { ADMITTED_JOURNEYS } = await import(new URL('../../e2e/controller.mjs', import.meta.url).href);
  const allScripts = ADMITTED_JOURNEYS.map((id: string) => 'e2e/run-j' + id.slice(2) + '.mjs');
  const plan = selectTests('pr', modified(...allScripts));
  expect(plan.units).toContain(unit('journey-locations'));
  expect(plan.units).toContain(unit('journey-check-markers'));
  expect(plan.units).not.toContain(unit('package-preflight'));
  expect(plan.services).toEqual([]);
  const repair = modified('e2e/upgrade-dialog.ps1', 'e2e/run-j12.mjs', 'docs/agents/ci-test-boundaries.md');
  const local = selectTests('pr', repair);
  expect(local.units).toContain(unit('credential-cleanup'));
  expect(local.units).toContain(unit('check-docs'));
  expect(local.services).toEqual([]);
  expect(local.units).not.toContain(unit('j13-skill-library'));
  const hosted = selectAdjacentTests(repair, process.cwd(), [unit('binding-exceptions')]);
  expect(hosted.units).toEqual([...local.units, unit('binding-exceptions')].sort());
  expect(hosted.services).toEqual([]);
  expect(selectTests('pr', [...repair, ...modified('e2e/run-j99.mjs')]).excluded).toEqual(expect.objectContaining({ units: 0, services: 0 }));
});

it('selects the failure-state contract for the controller and the pointer helper', () => {
  for (const path of ['e2e/dispatch-chooser.mjs', 'e2e/controller.mjs']) {
    const plan = selectTests('edit', modified(path));
    expect(plan.unbounded).toBe(false);
    expect(plan.units).toContain(unit('journey-failure-state'));
  }
});

it('keeps existing Journey readers and runs new tests that only exist in the candidate', async () => {
  const { selectAdjacentTests } = await import(new URL('../../tools/l1-selection.mjs', import.meta.url).href);
  const fixed = [unit('binding-exceptions'), service('delivery-counterexamples')];
  const journey = modified('e2e/run-j07.mjs');
  const prior = selectAdjacentTests(journey, process.cwd(), fixed);
  expect(prior.units).toContain(unit('journey-pointer-click'));
  const u = unit('new-journey-consumer'), s = service('new-journey-consumer');
  const additions = [u, s].map(path => ({ status: 'A', paths: [path] }));
  for (const changes of [[...journey, ...additions], [...additions, ...journey]]) {
    const plan = selectAdjacentTests(changes, process.cwd(), fixed);
    expect(plan.unbounded).toBe(false);
    expect(plan.units).toEqual([...prior.units, u].sort());
    expect(plan.services).toEqual([...prior.services, s].sort());
    expect(plan.shards.flat().sort()).toEqual(plan.services);
  }
  expect(() => selectAdjacentTests([...journey, ...modified(u)], process.cwd(), fixed)).toThrow('missing-test');
});

it('bounds the readiness sampler without losing real process checks or the desktop consumers', async () => {
  const { selectAdjacentTests } = await import(new URL('../../tools/l1-selection.mjs', import.meta.url).href);
  const sampler = modified('e2e/readiness-trace.mjs');
  const edit = selectTests('edit', sampler);
  expect(edit).toMatchObject({ unbounded: false, services: [], units: [unit('readiness-trace')] });
  const repair = selectTests('pr', sampler);
  expect(repair.unbounded).toBe(false);
  expect(repair.units).toEqual(expect.arrayContaining(['readiness-trace', 'j02-hosted-diagnostics', 'short-scenes',
    'journey-renderer-diagnostics', 'journey-locations', 'wave-verification'].map(unit)));
  expect(repair.units).not.toContain(unit('package-preflight'));
  expect(repair.services).toEqual([service('wave-verification')]);
  const fixed = [unit('binding-exceptions'), service('delivery-counterexamples')];
  const union = selectAdjacentTests([...sampler, ...modified('e2e/run-j07.mjs')], process.cwd(), fixed);
  expect(union.unbounded).toBe(false);
  expect([...union.units, ...union.services]).toEqual(expect.arrayContaining([
    ...fixed, ...repair.units, ...repair.services, unit('journey-pointer-click'),
  ]));
  const unknown = [...sampler, ...modified('e2e/readiness-extra.mjs')];
  expect(selectAdjacentTests(unknown, process.cwd(), fixed).unbounded).toBe(true);
  expect(selectTests('pr', [{ status: 'D', paths: sampler[0]!.paths }]).unbounded).toBe(true);
});

it('separates the release ledger, full runner diagnostics and short scenarios', () => {
  const records = selectTests('pr', modified('PROGRESS.md', 'docs/development/versioning.md',
    'docs/development/development-plan.md', 'docs/development/e2e-journeys.md'));
  expect(records).toMatchObject({ unbounded: false, services: [] });
  expect(records.units).toContain(unit('check-version'));
  expect(records.units).not.toContain(unit('journey-locations'));
  const full = selectTests('pr', modified('e2e/run-all.mjs', 'tools/ci/desktop.mjs'));
  expect(full.unbounded).toBe(false);
  expect(full.units).toContain(unit('journey-check-markers'));
  const short = selectTests('pr', modified('e2e/short-input.mjs'));
  expect(short.unbounded).toBe(false);
  expect(short.units).toContain(unit('short-scenes'));
  expect(short.units).not.toContain(unit('check-version'));
  expect(selectTests('pr', modified('docs/development/unknown.md')).unbounded).toBe(true);
});

it('selects the provider configuration suites for the generator and the support page it writes', () => {
  const generated = selectTests('pr', modified('tools/generate-provider-configuration.mjs', 'docs/development/provider-support.md'));
  expect(generated).toMatchObject({ unbounded: false, services: [] });
  expect(generated.units).toEqual(expect.arrayContaining([unit('provider-configuration'), unit('model-profile')]));
});

it('narrows an edit of the unversioned policy explanations and widens everything else under docs/policies', () => {
  const explanations = selectTests('pr', modified('docs/policies/README.md', 'docs/policies/learning-eligibility-policy.md'));
  expect(explanations).toMatchObject({ unbounded: false, services: [] });
  expect(explanations.units).toEqual(expect.arrayContaining([unit('check-docs'), unit('ordinary-production-launch'), unit('runtime-policy-retirement')]));
  expect(explanations.units.length).toBeLessThan(12);
  const wide = (changes: Array<{ status: string; paths: string[] }>) => selectTests('pr', changes).unbounded;
  // Versioned documents, schemas and machine-read records are product inputs.
  for (const path of ['docs/policies/provider-processing-policy.v40.md', 'docs/policies/provider-processing-policy.v40.json',
    'docs/policies/provider-processing-policy.v40.schema.json', 'docs/policies/active-policy-set.v1.json', 'docs/policies/unknown.txt']) {
    expect(wide(modified(path)), path).toBe(true);
  }
  // A new, deleted or renamed document, and a mixed edit, are not the narrow case.
  expect(wide([{ status: 'A', paths: ['docs/policies/new-note.md'] }])).toBe(true);
  expect(wide([{ status: 'D', paths: ['docs/policies/README.md'] }])).toBe(true);
  expect(wide([{ status: 'R', paths: ['docs/policies/README.md', 'docs/policies/INDEX.md'] }])).toBe(true);
  expect(wide(modified('docs/policies/README.md', 'docs/policies/provider-processing-policy.v40.json'))).toBe(true);
  expect(wide(modified('docs/policies/README.md', 'docs/development/unknown.md'))).toBe(true);
});

describe('an added source file that only changed files can use', () => {
  const { selectAdjacentTests } = selection;
  const fixedTests = [unit('binding-exceptions')];
  const added = (...paths: string[]) => paths.map(path => ({ status: 'A', paths: [path] }));
  const texts = (entries: Record<string, string>) => (path: string) => entries[path] ?? null;
  /** A small repository whose unchanged files are what the control checkout holds. */
  function repository(extra: Record<string, string> = {}) {
    const root = mkdtempSync(join(tmpdir(), 'ai7-selection-'));
    const files: Record<string, string> = {
      'tests/unit/binding-exceptions.test.ts': "import '../../src/renderer/host.js';",
      'tests/unit/host.test.ts': "import '../../src/renderer/host.js';",
      'tests/service/host.test.ts': "import '../../src/renderer/host.js';",
      'src/renderer/host.ts': 'export {};', 'src/renderer/orphan.ts': 'export {};', ...extra,
    };
    for (const [path, body] of Object.entries(files)) {
      mkdirSync(join(root, path, '..'), { recursive: true });
      writeFileSync(join(root, path), body);
    }
    return root;
  }
  const withRepository = (extra: Record<string, string>, run: (root: string) => void) => {
    const root = repository(extra);
    try { run(root); } finally { rmSync(root, { recursive: true, force: true }); }
  };
  const useHost = texts({ 'src/renderer/host.ts': "import { press } from './press.js'; export const host = press;" });

  it('is not a reason to select every test when a changed file uses it, and still adds the tests of that file', () => {
    withRepository({}, root => {
      const plan = selectAdjacentTests([...modified('src/renderer/host.ts'), ...added('src/renderer/press.ts')], root, fixedTests, useHost);
      expect(plan.unbounded).toBe(false);
      expect(plan.reasons).toContain('added-source-referenced');
      expect(plan.units).toContain(unit('host'));
      expect(plan.services).toContain(service('host'));
    });
  });

  it('follows a chain of added files that ends in a changed file, and a path named by a string', () => {
    withRepository({}, root => {
      const chain = texts({ 'src/renderer/host.ts': "export * from './press.js';", 'src/renderer/press.ts': "import './hold.js';" });
      expect(selectAdjacentTests([...modified('src/renderer/host.ts'), ...added('src/renderer/press.ts', 'src/renderer/hold.ts')], root, fixedTests, chain).unbounded).toBe(false);
      const worker = texts({ 'src/renderer/host.ts': "new Worker(new URL('./press.js', import.meta.url));" });
      expect(selectAdjacentTests([...modified('src/renderer/host.ts'), ...added('src/renderer/press.ts')], root, fixedTests, worker).unbounded).toBe(false);
    });
  });

  it('counts a test added with it as the user', () => {
    withRepository({}, root => {
      const plan = selectAdjacentTests(added('src/renderer/press.ts', 'tests/unit/press.test.ts'), root, fixedTests,
        texts({ 'tests/unit/press.test.ts': "import '../../src/renderer/press.js';" }));
      expect(plan.unbounded).toBe(false);
      expect(plan.units).toContain(unit('press'));
    });
  });

  it('still selects everything when nothing in the difference uses it, alone or only among added files', () => {
    withRepository({}, root => {
      expect(selectAdjacentTests(added('src/renderer/press.ts'), root, fixedTests, texts({})).unbounded).toBe(true);
      expect(selectAdjacentTests([...modified('src/renderer/host.ts'), ...added('src/renderer/press.ts')], root, fixedTests, texts({ 'src/renderer/host.ts': 'export {};' })).unbounded).toBe(true);
      const loop = texts({ 'src/renderer/press.ts': "import './hold.js';", 'src/renderer/hold.ts': "import './press.js';" });
      expect(selectAdjacentTests(added('src/renderer/press.ts', 'src/renderer/hold.ts'), root, fixedTests, loop).unbounded).toBe(true);
      // Without the candidate's text no use can be shown.
      expect(selectAdjacentTests([...modified('src/renderer/host.ts'), ...added('src/renderer/press.ts')], root, fixedTests).unbounded).toBe(true);
    });
  });

  it('still selects everything when the file that uses it is itself outside any test', () => {
    withRepository({}, root => {
      const plan = selectAdjacentTests([...modified('src/renderer/orphan.ts'), ...added('src/renderer/press.ts')], root, fixedTests,
        texts({ 'src/renderer/orphan.ts': "import './press.js';" }));
      expect(plan.unbounded).toBe(true);
      expect(plan.reasons).toContain('unmapped-source');
    });
  });

  it('still selects everything for the paths the storage and protocol rules guard, and for what is not TypeScript source', () => {
    withRepository({}, root => {
      for (const path of ['src/shared/press.ts', 'src/service/press-store.ts', 'src/service/press-schema.ts', 'src/service/migrations/press.ts', 'src/renderer/press.css', 'src/renderer/press.html']) {
        const use = texts({ 'src/renderer/host.ts': `import './${path.split('/').pop()}';` });
        expect(selectAdjacentTests([...modified('src/renderer/host.ts'), ...added(path)], root, fixedTests, use).unbounded, path).toBe(true);
      }
    });
  });

  it('still selects everything when an unchanged module loads code by a name it computes', () => {
    withRepository({ 'src/renderer/plugins.ts': 'export const load = (name: string) => import(`./panels/${name}.js`);' }, root => {
      const use = texts({ 'src/renderer/host.ts': "import './panels/press.js';" });
      expect(selectAdjacentTests([...modified('src/renderer/host.ts'), ...added('src/renderer/panels/press.ts')], root, fixedTests, use).unbounded).toBe(true);
      // Another directory is out of its reach, and so is a constant package name.
      expect(selectAdjacentTests([...modified('src/renderer/host.ts'), ...added('src/renderer/press.ts')], root, fixedTests, useHost).unbounded).toBe(false);
    });
    withRepository({ 'src/service/anywhere.ts': 'export const load = (name: string) => import(name);' }, root => {
      expect(selectAdjacentTests([...modified('src/renderer/host.ts'), ...added('src/renderer/press.ts')], root, fixedTests, useHost).unbounded).toBe(true);
    });
    withRepository({ 'src/service/pdf.ts': "const MODULE = 'pdfjs-dist/build/pdf.mjs'; export const load = () => import(MODULE);" }, root => {
      expect(selectAdjacentTests([...modified('src/renderer/host.ts'), ...added('src/renderer/press.ts')], root, fixedTests, useHost).unbounded).toBe(false);
    });
  });

  it('adds the tests that scan the source directory, as for any source file', () => {
    withRepository({ 'tests/unit/scan.test.ts': "import { readdirSync } from 'node:fs'; readdirSync('src/renderer/');" }, root => {
      const plan = selectAdjacentTests([...modified('src/renderer/host.ts'), ...added('src/renderer/press.ts')], root, fixedTests, useHost);
      expect(plan.unbounded).toBe(false);
      expect(plan.units).toContain(unit('scan'));
    });
  });

  it('holds only while imports are relative paths: no alias or package import map exists', async () => {
    const { readFileSync } = await import('node:fs');
    const tsconfig = JSON.parse(readFileSync('tsconfig.json', 'utf8')) as { compilerOptions: Record<string, unknown> };
    expect(tsconfig.compilerOptions).not.toHaveProperty('paths');
    expect(tsconfig.compilerOptions).not.toHaveProperty('baseUrl');
    expect(JSON.parse(readFileSync('package.json', 'utf8'))).not.toHaveProperty('imports');
  });

  it('keeps a real renderer change small: the install-card press fix adds one file used by two changed ones', () => {
    // The path is assembled so that this file does not itself read as a test that names the added source.
    const press = ['src/renderer', 'press-hold.ts'].join('/');
    const changes = [...modified('src/renderer/global-agent.ts', 'src/renderer/skill-install.ts'), ...added(press)];
    const read = texts({ 'src/renderer/global-agent.ts': "import { holdPress } from './press-hold.js';", 'src/renderer/skill-install.ts': "import { holdPress } from './press-hold.js';" });
    const plan = selectAdjacentTests(changes, process.cwd(), [unit('quotation-trail')], read);
    expect(plan.unbounded).toBe(false);
    expect(plan.units.length).toBeLessThan(40);
    expect(selectAdjacentTests(changes, process.cwd(), [unit('quotation-trail')]).unbounded).toBe(true);
  });
});

it('keeps line breaks in Git paths and refuses truncated or unmerged records', () => {
  const header = ':100644 100644 ' + 'a'.repeat(40) + ' ' + 'b'.repeat(40) + ' ';
  expect(parseChanges(header + 'R100\0旧\n名\0新\t名\0')).toEqual([{ status: 'R', paths: ['旧\n名', '新\t名'] }]);
  for (const suffix of ['R100\0旧\0', 'M\0新', 'U\0conflict\0']) {
    expect(() => parseChanges(header + suffix)).toThrow('incomplete-diff');
  }
});

it('recognises a reviewed change only from complete, committed Git object pairs', async () => {
  const { changeDigest } = await import(new URL('../../tools/l1-diff.mjs', import.meta.url).href);
  const cwd = mkdtempSync(join(tmpdir(), 'ai7-reviewed-change-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args],
    { cwd, windowsHide: true, stdio: 'ignore' });
  const put = (name: string, value: string) => writeFileSync(join(cwd, name), value);
  const read = () => readChanges({ cwd, base: 'target', pending: true }).changes;
  const files = ['schema.ts', 'bridge.ts'];
  try {
    git('init', '-q');
    put('schema.ts', 'first table'); git('add', '.'); git('commit', '-qm', 'base'); git('branch', 'target');
    put('schema.ts', 'first table plus second'); put('bridge.ts', 'new operation');
    git('add', '.');
    expect(changeDigest(read(), files)).toBeNull();
    git('commit', '-qm', 'additive');
    const changes = read(), digest = changeDigest(changes, files);
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(changeDigest(changes.slice().reverse(), files)).toBe(digest);
    expect(changeDigest(structuredClone(changes), files)).toBeNull();
    expect(changeDigest(changes.slice(1), files)).toBeNull();
    expect(changeDigest(changes.concat(changes), files)).toBeNull();
    put('other.ts', 'another contract');
    expect(changeDigest(read(), files)).toBe(digest);
    put('schema.ts', 'changed first table');
    expect(changeDigest(read(), files)).toBeNull();
    git('add', '.'); git('commit', '-qm', 'old table changed');
    expect(changeDigest(read(), files)).not.toBe(digest);
    git('rm', '-q', 'bridge.ts'); git('commit', '-qm', 'no bridge');
    expect(changeDigest(read(), files)).toBeNull();
  } finally { rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }); }
});

it('recomputes committed, indexed, unstaged and new changes, including both sides of a rename', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ai7-l1-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args],
    { cwd, windowsHide: true, stdio: 'ignore' });
  const put = (name: string, value: string) => writeFileSync(join(cwd, name), value);
  const snapshot = () => localChanges('target', cwd);
  try {
    git('init', '-q');
    put('旧 名.ts', 'old'); put('gone.ts', 'gone'); put('edit.ts', 'base');
    git('add', '.'); git('commit', '-qm', 'base'); git('branch', 'target');
    expect(snapshot).toThrow('empty-diff');
    renameSync(join(cwd, '旧 名.ts'), join(cwd, '新 名.ts'));
    git('add', '-A'); git('commit', '-qm', 'rename');
    const first = snapshot();
    expect(first.changes).toEqual([{ status: 'R', paths: ['旧 名.ts', '新 名.ts'] }]);
    git('rm', '-q', 'gone.ts'); put('edit.ts', 'unstaged'); put('new.ts', 'new');
    const second = snapshot();
    expect(second.paths.sort()).toEqual(['edit.ts', 'gone.ts', 'new.ts', '新 名.ts', '旧 名.ts'].sort());
    expect(readChanges({ cwd, base: 'target' })).toEqual(first);
    put('new.ts', 'NEW');
    expect(snapshot().fingerprint).not.toBe(second.fingerprint);
    put('new.ts', 'new'); put('edit.ts', 'UNSTAGED');
    expect(snapshot().fingerprint).not.toBe(second.fingerprint);
    put('edit.ts', 'staged'); git('add', 'edit.ts'); put('edit.ts', 'unstaged');
    const staged = snapshot();
    put('edit.ts', 'STAGED'); git('add', 'edit.ts'); put('edit.ts', 'unstaged');
    expect(snapshot().fingerprint).not.toBe(staged.fingerprint);
    git('branch', '-f', 'target', 'HEAD');
    expect(snapshot().base).not.toBe(first.base);
    expect(snapshot().paths.sort()).toEqual(['edit.ts', 'gone.ts', 'new.ts']);
    expect(() => readChanges({ cwd, base: 'missing' })).toThrow('git-input');
  } finally { rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }); }
});

it('changes the actual commit selection after a second edit, and widens if the mapping disappears', () => {
  const first = modified(unit('review-report'));
  expect(selectTests('commit', first).units).toEqual([unit('review-report')]);
  expect(selectTests('commit', [...first, ...modified(unit('report-export'))]).units)
    .toEqual([unit('report-export'), unit('review-report')]);
  const unmapped = selectTests('pr', modified('tools/no-longer-mapped.mjs'));
  expect(unmapped.excluded).toMatchObject({ units: 0, services: 0 });
  expect(unmapped.reasons).toContain('unmapped-or-runtime-input');
});

it('selects both returned-manuscript counterexamples when the tests and product arrive together', async () => {
  const { selectAdjacentTests } = await import(new URL('../../tools/l1-selection.mjs', import.meta.url).href);
  const cwd = mkdtempSync(join(tmpdir(), 'ai7-returned-l1-'));
  const put = (path: string, value = '') => writeFileSync(join(cwd, path), value);
  const added = (...paths: string[]) => paths.map(path => ({ status: 'A', paths: [path] }));
  try {
    for (const dir of ['tests/unit', 'tests/service', 'tests/support']) mkdirSync(join(cwd, dir), { recursive: true });
    for (const name of ['review-ledger', 'review-ledger-sources', 'read-through', 'delivery-drafts', 'delivery-review-ledger',
      'reimport-chapters', 'manuscript-structural-reimport', 'whole-review', 'store-inventory', 'upgrade-rehearsal',
      'database-merge', 'unrelated']) put(service(name));
    for (const name of ['fixed', 'outward-docx', 'request-frames', 'book-ownership-gate', 'ordinary-words', 'unrelated']) put(unit(name));
    const fixed = [unit('fixed')];
    const selectHosted = (paths: string[]) => selectAdjacentTests(added(...paths), cwd, fixed);
    for (const name of ['identity', 'premises', 'threads', 'agreement', 'outline', 'continuation', 'review', 'workspace']) {
      const stem = 'returned-' + name, u = unit(stem), s = service(stem);
      const product = ['src/service/returned/' + name + '.ts', 'src/service/returned/' + name + '-facts.ts',
        'src/shared/protocol/' + stem + '.ts', 'tests/support/' + stem + '.ts'];
      for (const path of product) {
        const plan = selectHosted([path, u, s]);
        expect(plan.unbounded).toBe(false);
        expect(plan.units).toEqual(expect.arrayContaining([u, ...fixed]));
        expect(plan.services).toContain(s);
        expect(plan.services).not.toContain(service('unrelated'));
        expect(plan.units).not.toContain(unit('unrelated'));
        expect(plan.shards.flat()).toContain(s);
      }
      const first = selectHosted([s, u, ...product]);
      const last = selectHosted([...product, u, s]);
      expect({ ...first, reasons: first.reasons.slice().sort() }).toEqual({ ...last, reasons: last.reasons.slice().sort() });
      expect(() => selectHosted([...product, u])).toThrow('missing-test');
      expect(() => selectHosted([...product, s])).toThrow('missing-test');
      expect(() => selectAdjacentTests([...added(...product, s), ...modified(u)], cwd, fixed)).toThrow('missing-test');
    }
    const src = 'src/service/returned/threads.ts';
    const drafts = 'src/service/delivery-drafts.ts';
    put(unit('delivery-drafts'));
    // Do not walk from a narrow export change through the shared Store into unrelated suites.
    mkdirSync(join(cwd, 'src/service'), { recursive: true });
    put('src/service/store.ts', "import './delivery-drafts.js';");
    put(service('unrelated'), "import '../../src/service/store.js';");
    expect(selectTests('pr', modified(drafts), cwd).services).toEqual(
      ['delivery-drafts', 'delivery-review-ledger', 'whole-review'].map(service));
    put(unit('returned-threads')); put(service('returned-threads'));
    expect(selectTests('pr', modified(drafts), cwd).services).toContain(service('returned-threads'));
    expect(selectHosted(['src/main/returned-review-handlers.ts', unit('returned-review'), service('returned-review')]).services)
      .toContain(service('returned-review'));
    expect(selectHosted(['src/renderer/returned-workspace.ts', unit('returned-workspace'), service('returned-workspace')]).units)
      .toContain(unit('returned-workspace'));
    const panel = 'src/renderer/returned-workspace-checks.ts';
    expect(selectHosted([panel, unit('returned-workspace'), service('returned-workspace')]).units).toContain(unit('ordinary-words'));
    expect(selectHosted([src, unit('returned-threads'), service('returned-threads')]).units).not.toContain(unit('ordinary-words'));
    put('tests/support/consumer.ts', "import '../../src/service/returned/threads.js';");
    put(service('consumer'), "import '../support/consumer.js';");
    put(unit('reader'), "readFileSync('src/service/returned/threads.ts');");
    expect(selectTests('edit', modified(src), cwd).units).toEqual([unit('returned-threads')]);
    for (const plan of [selectTests('pr', modified(src), cwd), selectAdjacentTests(modified(src), cwd, fixed)]) {
      expect(plan.units).toEqual(expect.arrayContaining([unit('reader'), unit('returned-threads'), unit('outward-docx')]));
      expect(plan.services).toEqual(expect.arrayContaining([service('consumer'), service('returned-threads'), service('delivery-drafts')]));
      expect(plan.services).not.toContain(service('unrelated'));
    }
    const unverified = selectHosted(['src/service/returned/threads-schema.ts', unit('returned-threads'), service('returned-threads')]);
    expect(unverified.unbounded).toBe(true);
    expect(unverified.services).toEqual(expect.arrayContaining(
      ['store-inventory', 'database-merge', 'upgrade-rehearsal'].map(service)));
    for (const other of ['src/service/returned/unknown.ts', 'src/shared/protocol/returned-identity-extra.ts',
      'src/service/returned/threads/unknown.ts', 'src/shared/protocol.ts']) {
      expect(selectHosted([src, other]).unbounded).toBe(true);
    }
    expect(selectAdjacentTests([{ status: 'R', paths: [src, 'src/service/returned/threads-old.ts'] }], cwd, fixed).unbounded).toBe(true);
    for (const path of ['src/service/returned/agreement-store.ts', 'src/service/returned/threads-schema.ts',
      'src/service/returned/review-links.ts', 'src/service/data-version.ts', 'src/service/database-merge.ts',
      'src/service/upgrade-store.ts', 'src/service/recovery-objects.ts', 'src/shared/protocol/review-ledger.ts']) {
      const uncertain = selectAdjacentTests([...modified(path), ...added(src, unit('returned-threads'), service('returned-threads'),
        unit('returned-agreement'), service('returned-agreement'), unit('returned-review'), service('returned-review'))], cwd, fixed);
      expect(uncertain.unbounded, path).toBe(true);
      expect(uncertain.excluded.services).toBe(0);
    }
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

it('checks book ownership on handler edits and the returned file picker when installed', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ai7-book-impact-'));
  try {
    for (const dir of ['tests/unit', 'tests/service']) mkdirSync(join(cwd, dir), { recursive: true });
    for (const name of ['book-ownership-gate', 'returned-review', 'unrelated']) writeFileSync(join(cwd, unit(name)), '');
    writeFileSync(join(cwd, unit('direct')), "import '../../src/main/file-pickers.js'; import '../../src/main/whole-review-handlers.js'; import '../../src/renderer/navigation-generation.js';");
    for (const path of ['src/main/whole-review-handlers.ts', 'src/renderer/navigation-generation.ts']) {
      expect(selectTests('edit', modified(path), cwd).units).toEqual(['book-ownership-gate', 'direct'].map(unit));
    }
    expect(selectTests('edit', modified('src/main/file-pickers.ts'), cwd).units).toEqual(['direct', 'returned-review'].map(unit));
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

it('requires both Word manifest sizes and admission history even when the ledger already has consumers', async () => {
  const { selectAdjacentTests } = await import(new URL('../../tools/l1-selection.mjs', import.meta.url).href);
  const cwd = mkdtempSync(join(tmpdir(), 'ai7-word-impact-'));
  const ledger = 'src/service/learning/ledger.ts', helper = 'tests/support/word-manifest.ts';
  const sizes = ['word-manifest-import', 'word-manifest-import-2001'].map(service);
  const evidence = [...sizes, ...['import-retention', 'learning-eligibility', 'learning-audit',
    'house-review-preference-materials', 'memory-facade-compatibility'].map(service)];
  const put = (path: string, code = '') => writeFileSync(join(cwd, path), code);
  try {
    for (const dir of ['tests/unit', 'tests/service', 'tests/support']) mkdirSync(join(cwd, dir), { recursive: true });
    put(unit('direct'), "import '../../src/service/learning/ledger.js';");
    put(service('direct'), "import '../../src/service/learning/ledger.js';");
    put(unit('fixed'));
    put(service('database-replacement'));
    put(helper, 'store.inspectEditorialLearning(input); store.inspectLearningMaterials(input);');
    for (const path of evidence) put(path, sizes.includes(path) ? "import '../support/word-manifest.js';" : '');
    const edit = selectTests('edit', modified(ledger), cwd);
    expect(edit.units).toEqual([unit('direct')]);
    expect(edit.services).toEqual([]);
    const hosted = (path: string) => selectAdjacentTests(modified(path), cwd, [unit('fixed')]);
    // Neither a bare path nor an unreviewed helper proves which persistence rules changed.
    for (const plan of [selectTests('pr', modified(ledger), cwd), hosted(ledger), hosted(helper)]) {
      expect(plan.unbounded).toBe(true);
      expect(plan.excluded).toMatchObject({ units: 0, services: 0 });
      expect(plan.shards.flat().sort()).toEqual([...evidence, service('direct'), service('database-replacement')].sort());
    }
    for (const path of evidence) {
      const missing = join(cwd, path + '.absent');
      renameSync(join(cwd, path), missing);
      expect(() => hosted(ledger)).toThrow('missing-test');
      expect(() => hosted(helper)).toThrow('missing-test');
      renameSync(missing, join(cwd, path));
    }
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

it('includes reimport proof consumers on edit and keeps an unidentified record change broad', async () => {
  const { selectAdjacentTests } = await import(new URL('../../tools/l1-selection.mjs', import.meta.url).href);
  const change = modified('src/service/import-review-records.ts');
  const cwd = mkdtempSync(join(tmpdir(), 'ai7-import-impact-'));
  try {
    for (const dir of ['tests/unit', 'tests/service']) mkdirSync(join(cwd, dir), { recursive: true });
    writeFileSync(join(cwd, unit('format')), "import '../../src/service/import-review-records.js';");
    for (const name of ['reimport-chapters', 'database-replacement']) writeFileSync(join(cwd, service(name)), '');
    const edit = selectTests('edit', change, cwd);
    expect(edit.units).toContain(unit('format'));
    expect(edit.services).toEqual([service('reimport-chapters')]);
    const pr = selectAdjacentTests(change, cwd, [unit('format')]);
    expect(pr.unbounded).toBe(true);
    expect(pr.excluded.services).toBe(0);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

it('keeps workbench state with the editor even though the file is named store', async () => {
  const { selectAdjacentTests } = await import(new URL('../../tools/l1-selection.mjs', import.meta.url).href);
  const change = modified('src/renderer/workbench/store.ts');
  const cwd = mkdtempSync(join(tmpdir(), 'ai7-workbench-impact-'));
  try {
    for (const dir of ['tests/unit', 'tests/service']) mkdirSync(join(cwd, dir), { recursive: true });
    for (const name of ['review-workbench', 'review-workbench-facts', 'manuscript-workbench-binding', 'fixed']) writeFileSync(join(cwd, unit(name)), '');
    for (const name of ['review-workbench-commands', 'manuscript-workbench-binding', 'database-replacement']) writeFileSync(join(cwd, service(name)), '');
    writeFileSync(join(cwd, service('direct')), "import '../../src/renderer/workbench/store.js';");
    for (const plan of [selectTests('pr', change, cwd), selectAdjacentTests(change, cwd, [unit('fixed')])]) {
      expect(plan.unbounded).toBe(false);
      expect(plan.units).toContain(unit('review-workbench-facts'));
      expect(plan.services).toEqual(['direct', 'manuscript-workbench-binding', 'review-workbench-commands'].map(service));
    }
    // An incidental source inspection cannot authorise an unknown shared change.
    writeFileSync(join(cwd, unit('reader')), "readdirSync('src/service/');");
    writeFileSync(join(cwd, unit('returned-premises')), '');
    for (const name of ['returned-premises', 'review-ledger-sources', 'read-through', 'database-merge', 'store-inventory', 'upgrade-rehearsal']) {
      writeFileSync(join(cwd, service(name)), '');
    }
    for (const path of ['src/renderer/other/store.ts', 'src/service/store.ts', 'src/service/baseline-schema.ts',
      'src/service/analysis/baseline-analysis-store.ts', 'src/service/review/review-ledger.ts',
      'src/service/returned/unassigned.ts', 'src/service/returned/premises-schema-extra.ts',
      'src/service/upgrade-backup.ts', 'src/service/in-app-upgrade.ts']) {
      expect(selectAdjacentTests([...change, ...modified(path)], cwd, [unit('fixed')]).unbounded).toBe(true);
    }
    writeFileSync(join(cwd, unit('returned-workspace')), '');
    expect(() => selectTests('pr', change, cwd)).toThrow('missing-test');
    writeFileSync(join(cwd, service('returned-workspace')), '');
    expect(selectTests('pr', change, cwd).services).toContain(service('returned-workspace'));
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

it('targets the nearest logic on edit, then adds adjacent contracts and direct service consumers', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ai7-l1-graph-'));
  const put = (path: string, value = '') => writeFileSync(join(cwd, path), value);
  try {
    for (const dir of ['src/service', 'tests/unit', 'tests/service']) mkdirSync(join(cwd, dir), { recursive: true });
    for (const name of ['review-report', 'review-category-reducers', 'report-export-v2', 'unrelated']) put(unit(name));
    put('src/service/report-export.ts');
    put('src/service/consumer.ts', "export * from './report-export.js';");
    put(unit('report-export'), "import '../../src/service/report-export.js';");
    put(service('direct'), "import '../../src/service/consumer.js';");
    put(service('review-runs')); put(service('unrelated'));
    const changes = modified('src/service/report-export.ts');
    expect(selectTests('edit', changes, cwd).units).toEqual([unit('report-export')]);
    const commit = selectTests('commit', changes, cwd);
    expect(commit.units).toEqual(['report-export', 'report-export-v2', 'review-category-reducers', 'review-report'].map(unit).sort());
    expect(commit.services).toEqual([]);
    expect(selectTests('pr', changes, cwd).services).toEqual(['direct', 'review-runs'].map(service));
    put(unit('report-export'));
    expect(selectTests('edit', changes, cwd)).toMatchObject({ units: [], services: [service('direct')] });
    put(service('direct'));
    expect(selectTests('edit', changes, cwd).units).toContain(unit('unrelated'));
    rmSync(join(cwd, unit('review-report')));
    expect(() => selectTests('commit', changes, cwd)).toThrow('missing-test');
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

it('adds source readers and their helper consumers alongside an existing import in each layer', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ai7-l1-read-'));
  const put = (path: string, value: string) => writeFileSync(join(cwd, path), value);
  try {
    for (const dir of ['tests/unit', 'tests/service', 'tests/support']) mkdirSync(join(cwd, dir), { recursive: true });
    const direct = "import '../../src/renderer/view.js';";
    put(unit('import'), direct); put(service('import'), direct);
    put(unit('read'), "readFileSync('src/renderer/view.ts', 'utf8');");
    put('tests/support/view.ts', "const url = new URL('../../src/renderer/view.ts', import.meta.url); readFile(url);");
    put(service('helper'), "import '../support/view.js';");
    put('tests/support/load.ts', "export const load = (file: string) => readFile(file);");
    put(unit('argument'), "import { load } from '../support/load.js'; load('src/renderer/view.ts');");
    put(unit('directory'), "readFile(new URL('../../src/renderer/' + name, import.meta.url));");
    put(unit('dynamic'), "readFile(`src/renderer/v${name}.ts`);");
    put(unit('other'), "readFile('src/service/other.ts');");
    const changes = modified('src/renderer/view.ts');
    for (const stage of ['commit', 'pr']) {
      const plan = selectTests(stage, changes, cwd);
      expect(plan.units).toEqual(['argument', 'directory', 'dynamic', 'import', 'read'].map(unit));
      expect(plan.services).toEqual(stage === 'pr' ? ['helper', 'import'].map(service) : []);
    }
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

it('requires both editor source regressions and rejects a result missing either file', () => {
  const plan = selectTests('commit', modified('src/renderer/editor.ts'));
  const files = plan.units.map((file: string) => ({ file, total: 1, passed: 1, skipped: 0, failed: 0, state: 'passed' }));
  const check = { id: 'check', complete: true, exit: 0, files: [] };
  const run = { id: 'unit', complete: true, exit: 0, files };
  for (const name of ['editor-arrival-focus', 'editor-ack-composition']) {
    expect(plan.units).toContain(unit(name));
    const partial = files.filter((result: { file: string }) => result.file !== unit(name));
    expect(verifyResults(plan, [check, { ...run, files: partial }])).toBe('file-mismatch');
  }
  expect(verifyResults(plan, [check, run])).toBe('passed');
});

it('expands every ambiguous change even in a mixed diff, keeping only known explanations narrow', () => {
  const docs = modified('docs/agents/git-conventions.md');
  expect(selectTests('pr', docs)).toMatchObject({ units: [unit('check-docs')], services: [] });
  expect(selectTests('pr', modified('THIRD_PARTY_NOTICES.md'))).toMatchObject({
    reasons: ['bundled-notices'], excluded: { units: 0, services: 0 },
  });
  for (const path of ['THIRD_PARTY_NOTICES.md', 'tests/fixtures/skills/plain-v2-text/SKILL.md',
    'resources/builtin/SKILL.md', 'src/shared/protocol.ts', 'src/service/store.ts', '没有映射.ts']) {
    const plan = selectTests('pr', [...docs, ...modified(path)]);
    expect(plan.units).toContain(unit('generate-licenses'));
    expect(plan.services).toContain(service('upgrade-rehearsal'));
    expect(plan.services).toContain(service('review-runs'));
  }
  expect(() => selectTests('edit', [])).toThrow('empty-diff');
  expect(() => selectTests('pr', modified(unit('missing')))).toThrow('missing-test');
});

it('rejects a missing, duplicate, skipped or failed file even when the test process exits cleanly', () => {
  const file = unit('review-report');
  const plan = selectTests('edit', modified(file));
  const ok = { file, state: 'passed', total: 1, passed: 1, skipped: 0, failed: 0 };
  const run = { id: 'unit', complete: true, exit: 0, files: [ok] };
  expect(verifyResults({ ...plan, units: [] }, [])).toBe('empty-selection');
  expect(verifyResults(plan, [{ ...run, files: [] }])).toBe('file-mismatch');
  expect(verifyResults(plan, [{ ...run, files: [ok, ok] }])).toBe('file-mismatch');
  expect(verifyResults(plan, [{ ...run, files: [{ ...ok, total: 2, skipped: 1 }] }])).toBe('required-skip');
  expect(verifyResults(plan, [{ ...run, files: [{ ...ok, failed: 1 }] }])).toBe('incomplete-file');
  expect(verifyResults(plan, [{ ...run, exit: 1 }])).toBe('step-failed');
  expect(verifyResults(plan, [{ ...run, complete: false }])).toBe('step-failed');
  expect(verifyResults(plan, [run])).toBe('passed');
});

it('refuses a substitute at the permitted line, keeping its name and skip note private', () => {
  const file = unit('source-browser');
  const plan = selectTests('edit', modified(file));
  const substitute = { fullName: 'private-marker', options: { mode: 'run' }, result: () => ({ note: 'private-note' }) };
  for (const line of [undefined, 254, 263]) {
    const skipped = { ...substitute, location: { line } };
    const passed = [{ fullName: 'first' }, { fullName: 'second' }];
    const allTests = (state?: string) => state === 'passed' ? passed : state === 'failed' ? []
      : state === 'skipped' ? [skipped] : [...passed, skipped];
    const row = reportFile({ moduleId: join(process.cwd(), file), children: { allTests }, state: () => 'passed' });
    expect(JSON.stringify(row).includes('private-')).toBe(false);
    expect(row).toMatchObject({ total: 3, passed: 2, skipped: 1, skipSites: [] });
    expect(verifyResults(plan, [{ id: 'unit', exit: 0, complete: true, files: [row] }])).toBe('required-skip');
  }
});

it('does not transfer an optional skip to another case, file or duplicate result', () => {
  const file = unit('source-browser');
  const result = { file, total: 3, passed: 2, failed: 0, skipped: 1, state: 'passed' };
  const verify = (changes: object) => {
    const row = { ...result, ...changes };
    const plan = selectTests('edit', modified(row.file));
    return verifyResults(plan, [{ id: 'unit', exit: 0, complete: true, files: [row] }]);
  };
  expect(verify({})).toBe('required-skip');
  expect(verify({ skipSites: [254] })).toBe('required-skip');
  expect(verify({ skipSites: [263], file: unit('composed-fixture') })).toBe('required-skip');
  expect(verify({ skipSites: [263, 263], passed: 1, skipped: 2 })).toBe('required-skip');
  expect(verify({ skipSites: [263], passed: 3, skipped: 0 })).toBe('required-skip');
  expect(verify({ skipSites: [263], total: 4 })).toBe('incomplete-file');
  expect(verify({ skipSites: [263] })).toBe('passed');
  expect(verify({ skipped: 0, passed: 3 })).toBe('passed');
});

it('requires the whole five-file selection even when both trailing shards pass (#1840)', () => {
  const five = ['review-runs', 'deterministic-review', 'task-authorization', 'model-role-cascade', 'upgrade-rehearsal'].map(service);
  const plan = selectTests('pr', modified(...five));
  const result = (file: string, passed: number) => ({ file, total: passed, passed, skipped: 0, failed: 0, state: 'passed' });
  const step = (id: string, files: ReturnType<typeof result>[]) => ({ id, files, exit: 0, complete: true });
  // The recorded durations decide which shard a file is in, so the groups come from the plan itself.
  const passed = new Map(five.map((file, index) => [file, [126, 21, 9, 19, 2][index]!]));
  expect(plan.shards).toHaveLength(3);
  expect(plan.shards.flat().sort()).toEqual([...five].sort());
  const runs = [step('check', []), ...plan.shards.map((files: string[], index: number) => step('service-' + (index + 1), files.map((file) => result(file, passed.get(file)!))))];
  expect(verifyResults(plan, runs.filter(run => run.id !== 'service-1'))).toBe('missing-step');
  expect(verifyResults(plan, runs.slice(1))).toBe('missing-step');
  expect(verifyResults(plan, [...runs, runs[1]])).toBe('duplicate-or-extra-step');
  expect(verifyResults(plan, runs)).toBe('passed');
  runs[1]!.files.push(runs[2]!.files.pop()!);
  expect(verifyResults(plan, runs)).toBe('file-mismatch');
});
