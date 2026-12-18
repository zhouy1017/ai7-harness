import { execFileSync } from 'node:child_process';
import { existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
type Scope = { scope: string; reason: string; mergeBase: string | null; paths: string[]; fingerprint: string | null };
const scope = await import(new URL('../../tools/ci/change-scope.mjs', import.meta.url).href) as {
  DOCUMENTATION_DIRECTORIES: string[]; DOCUMENTATION_FILES: string[];
  documentationPath: (path: string) => boolean;
  readChangeScope: (input: { cwd: string; base: string; head: string }) => Scope;
};
const { PR_CONTROL_PATHS } = await import(new URL('../../tools/ci/pr-gate.mjs', import.meta.url).href) as { PR_CONTROL_PATHS: string[] };
const { ownerReservation } = await import(new URL('../../tools/nightly-queue.mjs', import.meta.url).href) as { ownerReservation: (files: { path: string }[]) => object | null };

describe('what a complete difference needs, over real Git objects', () => {
  let cwd: string;
  let base: string;
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), text);
  };
  /** The scope of one commit on top of the base. */
  const after = (change: () => void) => {
    git('checkout', '--quiet', '--detach', base);
    change();
    git('add', '--all');
    git('commit', '--quiet', '--allow-empty', '-m', 'change');
    return scope.readChangeScope({ cwd, base, head: git('rev-parse', 'HEAD') });
  };
  const PROSE = 'docs/adr/0001-a.md';
  const long = Array.from({ length: 40 }, (_, line) => `line ${line}\n`).join('');

  beforeAll(() => {
    cwd = mkdtempSync(join(tmpdir(), 'ai7-change-scope-'));
    git('init', '--quiet');
    for (const [key, value] of [['user.name', 'Synthetic'], ['user.email', 'synthetic@example.test'], ['core.autocrlf', 'false'], ['commit.gpgsign', 'false']]) git('config', key!, value!);
    for (const path of [PROSE, 'src/main/a.ts', 'resources/builtin/SKILL.md', 'tests/fixtures/skills/plain-v2-text/SKILL.md', 'THIRD_PARTY_NOTICES.md']) write(path, long);
    git('add', '--all');
    git('commit', '--quiet', '-m', 'base');
    base = git('rev-parse', 'HEAD');
  });
  afterAll(() => rmSync(cwd, { recursive: true, force: true }));

  it('leaves the product steps out only for added or edited reviewed prose', () => {
    const edited = after(() => { write(PROSE, `${long}more\n`); write('docs/agents/新 说明.md', 'x\n'); });
    expect(edited).toMatchObject({ scope: 'documentation', reason: 'reviewed-prose-only', mergeBase: base, paths: [PROSE, 'docs/agents/新 说明.md'] });
    expect(edited.fingerprint).toMatch(/^[a-f0-9]{64}$/u);
  });

  it('exempts progress and planning prose but refuses an executable dressed as prose', () => {
    expect(after(() => { write('PROGRESS.md', 'observed'); write('docs/development/development-plan.md', 'order'); }).scope).toBe('documentation');
    expect(after(() => git('update-index', '--chmod=+x', PROSE)).scope).toBe('product');
  });

  it.each<[string, () => void, string]>([
    ['a built-in skill', () => write('resources/builtin/SKILL.md', 'x\n'), 'product-or-unreviewed-path'],
    ['a fixture skill', () => write('tests/fixtures/skills/plain-v2-text/SKILL.md', 'x\n'), 'product-or-unreviewed-path'],
    ['a skill under a prose directory', () => write('docs/agents/extra/SKILL.md', 'x\n'), 'product-or-unreviewed-path'],
    ['the notices the build copies', () => write('THIRD_PARTY_NOTICES.md', 'x\n'), 'product-or-unreviewed-path'],
    ['prose mixed with source', () => { write(PROSE, 'x\n'); write('src/main/a.ts', 'x\n'); }, 'product-or-unreviewed-path'],
    ['a policy document', () => write('docs/policies/a.md', 'x\n'), 'product-or-unreviewed-path'],
    ['a version record', () => write('docs/development/versioning.md', 'x\n'), 'product-or-unreviewed-path'],
    ['an unknown place', () => write('elsewhere/a.md', 'x\n'), 'product-or-unreviewed-path'],
    ['source renamed to prose', () => git('mv', 'src/main/a.ts', 'docs/adr/0002-b.md'), 'renamed-deleted-or-retyped'],
    ['prose renamed to source', () => git('mv', PROSE, 'src/main/b.ts'), 'renamed-deleted-or-retyped'],
    ['prose deleted', () => git('rm', '--quiet', PROSE), 'renamed-deleted-or-retyped'],
    ['nothing at all', () => undefined, 'empty-diff'],
    // More than the hosting API lists for one pull request, with the one product path last.
    ['a product path behind thousands of prose files', () => { for (let index = 0; index < 3_100; index += 1) write(`docs/adr/many/${index}.md`, 'x\n'); write('zz/last.ts', 'x\n'); }, 'product-or-unreviewed-path'],
  ])('runs everything for %s', (_name, change, reason) => {
    expect(after(change)).toMatchObject({ scope: 'product', reason });
  }, 60_000);

  it('widens instead of exempting when the difference cannot be read', () => {
    const head = git('rev-parse', 'HEAD');
    expect(scope.readChangeScope({ cwd, base: 'f'.repeat(40), head })).toMatchObject({ scope: 'product', reason: 'git-input', mergeBase: null, paths: [] });
    expect(scope.readChangeScope({ cwd: join(cwd, 'docs'), base, head })).toMatchObject({ scope: 'product', reason: 'not-repository-root' });
    git('checkout', '--quiet', '--orphan', 'unrelated');
    git('commit', '--quiet', '--allow-empty', '-m', 'unrelated');
    expect(scope.readChangeScope({ cwd, base, head: git('rev-parse', 'HEAD') })).toMatchObject({ scope: 'product', mergeBase: null });
  });
});

describe('the reviewed prose stays prose', () => {
  it('is named by no source, tool, test, configuration or workflow outside the document checks', () => {
    const readers = globSync(['src/**/*.{ts,tsx}', 'tools/**/*.{mjs,ts,ps1}', 'e2e/**/*.mjs', 'tests/**/*.ts', 'config/**/*.json', '.github/**/*.yml', 'package.json'], { cwd: ROOT })
      .map((path) => path.replaceAll('\\', '/'))
      // The classification itself, the link checker, the queue's reservation of proposed ADRs, and the tests
      // that pass such paths to them as data.
      .filter((path) => !['tools/ci/change-scope.mjs', 'tools/check-docs.mjs', 'tools/check-version.mjs', 'tools/ci/queue.mjs', 'tests/unit/change-scope.test.ts',
        'tests/unit/candidate-plan.test.ts', 'tests/service/wave-verification.test.ts', 'tests/unit/check-docs.test.ts', 'tests/unit/l1-selection.test.ts', 'tests/unit/nightly-queue.test.ts'].includes(path));
    expect(readers.length).toBeGreaterThan(100);
    const named = [...scope.DOCUMENTATION_DIRECTORIES, ...scope.DOCUMENTATION_FILES.filter((path) => path !== 'README.md')];
    const found = readers.flatMap((path) => {
      // A comment may cite a decision; only code can read one.
      const code = readFileSync(join(ROOT, path), 'utf8').replace(/\/\*[^]*?\*\/|<#[^]*?#>/gu, '').split('\n').filter((line) => !/^\s*(?:\/\/|#|\*)/u.test(line)).join('\n');
      return named.filter((name) => new RegExp(`['"\`/]${name.replaceAll('.', '\\.')}`, 'u').test(code)).map((name) => `${path}: ${name}`);
    });
    expect(found).toEqual([]);
  });

  it('counts every module the trusted control loads as part of that control', () => {
    // Every program a hosted job starts from the control checkout.
    const loaded = new Set(['tools/nightly-queue.mjs', 'tools/release.mjs', 'tools/check-docs.mjs', 'tools/bootstrap.mjs', 'tools/ci/final.mjs', 'tools/ci/desktop.mjs', 'tools/ci/check-prose.mjs', 'tools/ci/fast-contracts.mjs',
      'e2e/run-short-ci.mjs']);
    for (const path of loaded) {
      for (const [, from, later] of readFileSync(join(ROOT, path), 'utf8').matchAll(/^(?:import|export)\b[^;]*?from '(\.[^']+)'|import\('(\.[^']+)'\)/gmu)) {
        const target = posix.join(posix.dirname(path), (from ?? later)!);
        if (target.startsWith('dist/')) continue; // Built output, not a source of the control.
        loaded.add(existsSync(join(ROOT, target)) ? target : target.replace(/\.js$/u, '.ts'));
      }
    }
    // Each is also left to a person, so a candidate cannot merge what judges the next one.
    expect([...loaded].filter((path) => ownerReservation([{ path }]) === null)).toEqual([]);
    expect([...loaded]).toEqual(expect.arrayContaining(['src/shared/build-identity.ts', 'src/shared/data-root.ts', 'src/shared/network-denial.ts', 'e2e/short-scenes.mjs']));
    expect([...loaded]).toEqual(expect.arrayContaining(['tools/ci/attempt-time.mjs', 'tools/ci/change-scope.mjs', 'tools/l1-diff.mjs']));
    expect([...loaded].filter((path) => !PR_CONTROL_PATHS.some((control) => path === control || (control.endsWith('/') && path.startsWith(control))))).toEqual([]);
  });
});
