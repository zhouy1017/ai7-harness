import type { TestContext } from 'vitest';

declare module 'vitest' {
  interface TaskMeta {
    /** The step a case had reached, counted from 1, and the whole second it began: numbers only, so a hosted report may carry them. */
    step?: { index: number; since: number };
  }
}

/**
 * Names where a long case stopped (#1977): call the result as each step begins, and a failure then says which step it was in and
 * when each began. A wait that never ends is reported at the case's own limit; a report later than that limit means the process
 * itself could not run its timers.
 */
export function caseSteps({ task, onTestFailed }: Pick<TestContext, 'task' | 'onTestFailed'>): (name: string) => void {
  const started = performance.now();
  const begun: string[] = [];
  onTestFailed(() => {
    const seconds = Math.round((performance.now() - started) / 1000);
    const error = task.result?.errors?.[0];
    if (error && begun.length) error.message += `\nStopped in step ${begun.length} of: ${begun.join(', ')}; reported at ${seconds} s.`;
  });
  return (name) => {
    const since = Math.round((performance.now() - started) / 1000);
    begun.push(`${name} at ${since} s`);
    task.meta.step = { index: begun.length, since };
  };
}
