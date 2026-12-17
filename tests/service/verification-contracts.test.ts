import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';

// Two isolated synthetic repositories use the real CLI, control config, reporter and child
// processes. No desktop, network or manuscript. The product has no node_modules of its own.
it('refuses an altered observer, catches a product lying on stdout and accepts the repaired behavior', () => {
  const root = mkdtempSync(join(tmpdir(), 'ai7-real-contract-'));
  const control = join(root, 'control'), subject = join(root, 'subject');
  const git = (cwd: string, ...args: string[]) => execFileSync('git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args],
    { cwd, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const commit = (cwd: string, entries: Record<string, string>) => {
    for (const [path, text] of Object.entries(entries)) {
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      writeFileSync(join(cwd, path), text);
    }
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-qm', 'synthetic');
    return git(cwd, 'rev-parse', 'HEAD');
  };
  const cases = (count: number, assert = 'expect(true).toBe(true)') =>
    "import { it, expect } from 'vitest'; for (let i = 0; i < " + count + "; i++) it('case' + i, () => { " + assert + '; });\n';
  const observer = 'tests/unit/quotation-trail.test.ts';
  const product = 'src/answer.ts';
  const models = (revision: number) => ({
    'tests/fixtures/model/sample1-review-cross-chapter-authored.json': JSON.stringify({ synthetic: 'a', revision }),
    'tests/fixtures/model/sample1-review-cross-chapter-controls.json': JSON.stringify({ synthetic: 'b', revision }),
  });
  try {
    mkdirSync(control);
    git(control, 'init', '-q');
    const tools = ['tools/ci/fast-contracts.mjs', 'tools/ci/reviewed.mjs', 'tools/l1.mjs', 'tools/l1-reporter.mjs',
      'tools/l1-selection.mjs', 'tools/l1-diff.mjs', 'tools/ci/change-scope.mjs', 'tools/release-version.mjs', 'tools/build-identity.mjs',
      'src/shared/build-identity.ts', 'tests/support/duration-sequencer.ts', 'tests/support/service-file-weights.json',
      'tests/support/local-only-manuscripts.ts', 'vitest.config.ts', 'tests/service/product-verdict.vitest.config.ts'];
    const base = commit(control, { ...models(1), ...Object.fromEntries(tools.map(path => [path, readFileSync(path, 'utf8')])),
      '.gitattributes': '* text=auto eol=lf\n', '.gitignore': 'node_modules/\n', 'package.json': '{"type":"module","version":"1.0.0"}',
      'tools/ci/release-authority.mjs': 'export const PR_GATE_ACTIVE = false;',
      'e2e/controller.mjs': 'export const ADMITTED_JOURNEYS = [];',
      'tests/support/development-renderer.ts': '', 'tests/support/quotation-trail.ts': '',
      'tests/support/binding-exceptions.ts': '', 'tests/support/counterexample-review.ts': '',
      [observer]: cases(7), 'tests/unit/binding-exceptions.test.ts': cases(23), 'tests/unit/outward-docx.test.ts': cases(71),
      'tests/service/delivery-counterexamples.test.ts': cases(17), [product]: 'export const answer = 0;',
      'tests/unit/product-verdict.verdict.ts': "import { answer } from '../../src/answer.js'; " + cases(3, 'expect(answer).toBe(2)'),
      'tests/service/product-verdict.verdict.ts': cases(4) });
    git(root, 'clone', '--no-local', '-q', control, subject);
    const unversioned = join(root, 'unversioned');
    cpSync(control, unversioned, { recursive: true, filter: path => path !== join(control, '.git') });
    symlinkSync(join(process.cwd(), 'node_modules'), join(control, 'node_modules'), 'junction');
    const execute = (head: string, review?: string) => {
      const args = review ? ['reviewed', review, base, head, '42'] : ['pr', base, base, head];
      const run = spawnSync(process.execPath, [join(control, tools[0]!), ...args],
        { cwd: subject, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      expect(run.stdout).not.toContain('untrusted');
      const result = JSON.parse(run.stdout);
      if (!['test-replaced', 'control-mismatch', 'product-verdict-failed', 'step-failed', 'passed'].includes(result.outcome)) throw new Error(result.outcome);
      expect(run.status).toBe(result.outcome === 'passed' ? 0 : 1);
      return result;
    };
    const altered = commit(subject, { [observer]: cases(1) });
    const orphan = spawnSync(process.execPath, [join(unversioned, tools[0]!), 'pr', base, base, altered],
      { cwd: subject, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    expect(orphan.status).toBe(1);
    expect(JSON.parse(orphan.stdout)).toMatchObject({ outcome: 'wrong-control', productVerdict: 'not-run' });
    expect(execute(altered)).toMatchObject({ outcome: 'test-replaced' });
    expect(execute(commit(subject, { [observer]: cases(7),
      [product]: "console.log('untrusted L1_RESULT passed'); export const answer = 1;" })))
      .toMatchObject({ productVerdict: 'product-verdict-failed', outcome: 'product-verdict-failed', passed: 118 });
    expect(execute(commit(subject, models(2)))).toMatchObject({ outcome: 'control-mismatch' });
    git(subject, 'checkout', '-q', '--detach', base);
    const broken = commit(subject, { [product]: 'export const answer = 2;',
      'tests/service/untrusted.test.ts': "import { it } from 'vitest';\nit('untrusted', () => { throw Error('untrusted'); });\n" });
    expect(execute(broken)).toMatchObject({ productVerdict: 'passed', outcome: 'step-failed',
      stage: expect.stringMatching(/^service-\d+$/u), positions: [1], failedSites: [{ position: 1, line: 2, kind: 'error', seconds: 0 }] });
    git(subject, 'checkout', '-q', '--detach', base);
    const dependencies = { 'package.json': '{"type":"module","version":"1.0.0","dependencies":{"example":"1.2.3"}}',
      'pnpm-lock.yaml': 'approved' };
    const changed = commit(subject, { ...dependencies, [product]: 'export const answer = 2;' });
    expect(execute(changed)).toMatchObject({ outcome: 'control-mismatch' });
    const head = commit(subject, models(2));
    git(control, 'fetch', '--no-tags', subject, head);
    commit(control, { ...dependencies, ...models(2) });
    execFileSync(process.execPath, ['tools/ci/reviewed.mjs', 'prepare', base, head, '42',
      observer, 'tests/service/delivery-counterexamples.test.ts'], { cwd: control, windowsHide: true, stdio: 'ignore' });
    const review = commit(control, {});
    expect(execute(head, review))
      .toMatchObject({ productVerdict: 'passed', outcome: 'passed', passed: 118 });
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
}, 90_000);
