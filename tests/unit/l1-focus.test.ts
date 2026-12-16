import { expect, it } from 'vitest';

const { focusedPlan, steps, productVerdict } = await import(new URL('../../tools/l1.mjs', import.meta.url).href);

it('targets the exact file even after commit, refusing empty, duplicate or crossed selections', () => {
  const unit = 'tests/unit/l1-focus.test.ts';
  const service = 'tests/service/l1-execution.test.ts';
  expect(steps(focusedPlan('unit', [unit]))).toEqual([{ id: 'unit', files: [unit] }]);
  expect(steps(focusedPlan('service', [service]))).toEqual([{ id: 'service-1', files: [service] }]);
  for (const invalid of [[], [unit, unit], [service], ['tests/unit/absent.test.ts']]) {
    expect(() => focusedPlan('unit', invalid)).toThrow();
  }
});

it('keeps the two repair scopes separate and requires all seven observations for the batch', () => {
  const execute = (passed: number[]) => ({ files }: { files: string[] }) => ({ complete: true, exit: 0,
    files: files.map((file, index) => ({ file, state: 'passed', total: index + 3, passed: passed[index], failed: 0,
      skipped: index + 3 - passed[index]! })) });
  for (const [domain, counts] of Object.entries({ quotation: [1, 1], preferences: [2, 3], all: [3, 4] })) {
    expect(productVerdict(domain, '.', undefined, execute(counts)).outcome).toBe('passed');
    expect(productVerdict(domain, '.', undefined, execute([1, 0])).outcome).toBe('product-verdict-failed');
  }
  expect(productVerdict('all', '.', undefined, execute([2, 3])).outcome).toBe('product-verdict-failed');
});
