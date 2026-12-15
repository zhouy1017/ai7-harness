import { describe, expect, it } from 'vitest';
import { KNOWN_BUDGET_DEFECT, KNOWN_OVERFLOW_DEFECT, KNOWN_SELECTOR_DEFECT, SELECTION_CASES, contextFitRefusals, isExplicitOverflow, overCapacityRefusals, refuseCarried, selectorRefusals } from '../support/binding-exceptions.js';

// Fast half of the 本书例外 contract (Issue #1847). `product-verdict.verdict.ts` asks the product the same and fails while the
// defects named here stand; this file proves the check tells them from a correct selection and from a broken question.

describe('本书例外 beside 19, 20 and 21 same-dimension 本社规则', () => {
  it('passes every selection that keeps the exception, whatever order the rules arrive in', () => {
    expect(selectorRefusals(SELECTION_CASES.filter(({ exceptions }) => !exceptions.includes('cross-dimension')))).toEqual([]);
    expect(selectorRefusals(SELECTION_CASES.filter(({ name }) => name === '19-house'))).toEqual([]);
    // With room for every candidate nothing is lost: the cases themselves are answerable.
    expect(selectorRefusals(SELECTION_CASES, 23)).toEqual([]);
    expect(overCapacityRefusals(20)).toEqual([]);
    expect(contextFitRefusals(10)).toEqual([]);
  });

  it('catches this baseline dropping a cross-dimension exception and an overflow without a word', () => {
    expect(selectorRefusals()).toEqual(KNOWN_SELECTOR_DEFECT);
    expect(selectorRefusals(SELECTION_CASES, 1)).toEqual(KNOWN_BUDGET_DEFECT);
    expect([...contextFitRefusals(20_000), ...overCapacityRefusals()]).toEqual(KNOWN_OVERFLOW_DEFECT);
  });

  it('accepts a spoken omission, and names a foreign rule, an empty question and an unknown failure apart', () => {
    const binding = [{ name: 'own', text: '本书例外' }];
    expect(refuseCarried(['社规', '本书例外'], binding, ['他书'])).toEqual([]);
    expect(refuseCarried(['社规'], binding, ['他书'])).toEqual(['EXCEPTION_DROPPED:own']);
    expect(refuseCarried(['社规'], binding, ['他书'], '本次未能带入：本书例外')).toEqual([]);
    expect(refuseCarried(['本书例外', '他书'], binding, ['他书'])).toEqual(['FOREIGN_BOOK_RULE']);
    expect(refuseCarried([], [], [])).toEqual(['EXCEPTIONS_EMPTY']);
    expect(selectorRefusals([])).toEqual(['CASES_EMPTY']);
    expect([new Error('x'), { code: 'SQLITE_BUSY' }, undefined].some(isExplicitOverflow)).toBe(false);
  });
});
