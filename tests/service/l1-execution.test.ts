import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const { failedChecks } = await import(new URL('../../tools/ci/fast-contracts.mjs', import.meta.url).href);

it('executes only the repair delta and stops before any automatic full fallback', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ai7-repair-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args],
    { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (file: string, body: string) => writeFileSync(join(cwd, file), body);
  const commit = () => { git('add', '-A'); git('commit', '-qm', 'synthetic'); return git('rev-parse', 'HEAD'); };
  const invoke = (...args: string[]) => spawnSync(process.execPath, [join(process.cwd(), 'tools/l1.mjs'), ...args],
    { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    git('init', '-q');
    for (const dir of ['tests/unit', 'tests/service', 'tools']) mkdirSync(join(cwd, dir), { recursive: true });
    mkdirSync(join(cwd, 'tests/support'));
    for (const file of ['tools/l1-reporter.mjs', 'tests/support/local-only-manuscripts.ts']) copyFileSync(file, join(cwd, file));
    write('.gitignore', 'node_modules/\n');
    write('package.json', '{"type":"module"}');
    write('vitest.config.ts', 'export default {};');
    write('tools/check.mjs', "import {writeFileSync} from 'node:fs';writeFileSync('unexpected-check','');");
    symlinkSync(join(process.cwd(), 'node_modules'), join(cwd, 'node_modules'), 'junction');
    const test = 'tests/unit/repair.test.ts';
    write(test, "throw Error('old');");
    write('tests/service/unrelated.test.ts', "throw Error('unrelated');");
    const target = commit();
    write('unmapped.bin', 'older change');
    const previous = commit();
    write(test, "import {it} from 'vitest'; it('fixed', () => {});");
    const head = commit();
    const actual = invoke('repair', previous);
    expect(actual.status).toBe(0);
    const [plan, run, result] = actual.stdout.trim().split('\n').map(line => JSON.parse(line));
    expect(plan).toMatchObject({ stage: 'repair', base: previous, head, expected: [{ id: 'unit', files: [test] }] });
    expect(run).toMatchObject({ complete: true, files: [{ file: test, passed: 1 }] });
    expect(result.outcome).toBe('passed');
    for (const stage of ['commit', 'pr', 'repair']) {
      const blocked = invoke(stage, target);
      expect(blocked.status).toBe(1);
      expect(JSON.parse(blocked.stdout)).toMatchObject({ outcome: 'scope-review-required', reasons: ['changed-test', 'unmapped-or-runtime-input'] });
      expect(existsSync(join(cwd, 'unexpected-check'))).toBe(false);
    }
    write('tests/service/unrelated.test.ts', "throw Error('pending');");
    expect(JSON.parse(invoke('plan', 'repair', previous).stdout).expected).toHaveLength(2);
    git('checkout', '-q', '--detach', target);
    write('other.txt', 'unrelated');
    const other = commit();
    git('checkout', '-q', '--detach', head);
    expect(invoke('repair', other).status).toBe(1);
    expect(invoke('repair', 'HEAD').status).toBe(1);
  } finally { rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }); }
}, 30_000);

const { focusedPlan, steps, runStep, verifyResults } = await import(new URL('../../tools/l1.mjs', import.meta.url).href);

it('observes an actual service worker, rejects its forged success and runs the repaired file again', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ai7-focused-'));
  const file = 'tests/service/fixture.test.ts';
  try {
    mkdirSync(join(cwd, 'tests/service'), { recursive: true });
    mkdirSync(join(cwd, 'tests/support'));
    writeFileSync(join(cwd, 'tests/support/development-renderer.ts'), '');
    symlinkSync(join(process.cwd(), 'node_modules'), join(cwd, 'node_modules'), 'junction');
    const execute = (body: string) => {
      writeFileSync(join(cwd, file), "import { it } from 'vitest'; it('hidden-marker', () => { " + body + " });");
      const plan = focusedPlan('service', [file], cwd);
      const run = runStep(steps(plan)[0], cwd, process.cwd());
      expect(JSON.stringify(run)).not.toContain('hidden-marker');
      return verifyResults(plan, [run]);
    };
    const fake = { complete: true, files: [{ file, state: 'passed', total: 1, passed: 1, skipped: 0, failed: 0 }] };
    expect(execute('')).toBe('passed');
    expect(execute("process.stdout.write('L1_RESULT " + JSON.stringify(fake) + "\\n'); throw Error('hidden-marker')")).toBe('step-failed');
    expect(execute('')).toBe('passed');
  } finally { rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }); }
});

it('says in fixed words whether a case ran out of time, disagreed or threw, and gives the hosted copy a longer default', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ai7-failures-'));
  const file = 'tests/service/fixture.test.ts';
  try {
    mkdirSync(join(cwd, 'tests/service'), { recursive: true });
    mkdirSync(join(cwd, 'tests/support'));
    writeFileSync(join(cwd, 'tests/support/development-renderer.ts'), '');
    symlinkSync(join(process.cwd(), 'node_modules'), join(cwd, 'node_modules'), 'junction');
    writeFileSync(join(cwd, file), ["import { expect, it } from 'vitest';",
      "it('hidden-marker 1', () => new Promise(() => {}), 1_200);",
      "it('hidden-marker 2', () => { expect('hidden-marker').toBe('other'); });",
      "it('hidden-marker 3', () => { throw Error('Test timed out in hidden-marker'); });",
      "it('hidden-marker 4', ({ task }) => { expect(task.timeout).toBe(90_000); });",
      "it.for([1, 2])('hidden-marker 5', (n, { task }) => { task.meta.step = { index: 3, since: 7, name: 'hidden-marker' }; if (n === 2) throw Error('hidden-marker'); });",
      "it('hidden-marker 6', ({ task }) => { task.meta.step = { index: 'hidden-marker', since: 7 }; throw Error('hidden-marker'); });"].join('\n'));
    const plan = focusedPlan('service', [file], cwd);
    const run = runStep(steps(plan)[0], cwd, process.cwd());
    expect(JSON.stringify(run)).not.toContain('hidden-marker');
    expect(run.files[0].failures).toEqual([{ line: 2, kind: 'timeout', seconds: 1 }, { line: 3, kind: 'assertion', seconds: 0 }, { line: 4, kind: 'error', seconds: 0 },
      { line: 6, kind: 'error', seconds: 0, row: 2, step: 3, since: 7 }, { line: 7, kind: 'error', seconds: 0 }]);
    expect(failedChecks([file], run.files, () => readFileSync(join(cwd, file), 'utf8')).failedSites[3])
      .toEqual({ position: 1, line: 6, kind: 'error', seconds: 0, row: 2, step: 3, since: 7 });
    expect(run.files[0]).toMatchObject({ failed: 5, passed: 2, slowestSeconds: 1 });
    expect(verifyResults(plan, [run])).toBe('step-failed');
  } finally { rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }); }
});

// A hosted Windows runner's temporary directory is an 8.3 short path (`RUNNER~1`). The step must still hand its tests the canonical one.
it.skipIf(process.platform !== 'win32')('gives each step a canonical temporary directory even when the host names it by a short path', (context) => {
  const long = mkdtempSync(join(tmpdir(), 'ai7-a-long-directory-name-'));
  const short = spawnSync('cmd.exe', ['/d', '/c', `for %I in ("${long}") do @echo %~sI`], { encoding: 'utf8', windowsVerbatimArguments: true }).stdout.trim();
  const cwd = mkdtempSync(join(long, 'step-'));
  const file = 'tests/unit/temporary-directory.test.ts';
  const saved = { TEMP: process.env.TEMP, TMP: process.env.TMP };
  try {
    if (short === '' || short.toLowerCase() === long.toLowerCase()) return context.skip();
    mkdirSync(join(cwd, 'tests/unit'), { recursive: true });
    mkdirSync(join(cwd, 'tests/support'));
    writeFileSync(join(cwd, 'tests/support/development-renderer.ts'), '');
    symlinkSync(join(process.cwd(), 'node_modules'), join(cwd, 'node_modules'), 'junction');
    writeFileSync(join(cwd, file), "import { realpathSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { expect, it } from 'vitest';\n" +
      "it('is canonical', () => { expect(tmpdir()).toBe(realpathSync.native(tmpdir())); });");
    process.env.TEMP = process.env.TMP = short;
    const plan = focusedPlan('unit', [file], cwd);
    const run = runStep(steps(plan)[0], cwd, process.cwd());
    expect(verifyResults(plan, [run])).toBe('passed');
  } finally {
    process.env.TEMP = saved.TEMP; process.env.TMP = saved.TMP;
    rmSync(long, { recursive: true, force: true, maxRetries: 3 });
  }
}, 30_000);
