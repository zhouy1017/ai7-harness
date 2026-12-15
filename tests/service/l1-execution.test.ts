import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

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
