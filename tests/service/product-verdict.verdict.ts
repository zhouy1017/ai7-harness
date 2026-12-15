import { afterEach, beforeEach, expect, it } from 'vitest';
import { exceptionTrail } from '../support/binding-exceptions.js';
import { SAMPLE1_UNITS } from '../support/sample1-baseline.js';
import { CounterexampleReview, frozenRuleRefusals, quotationFile } from '../support/counterexample-review.js';
import { QUOTATION_CASES } from '../support/quotation-chain.js';
import { refuseQuotations } from '../support/quotation-trail.js';

// The long half of the product verdict, over the real store and written files; see `product-verdict.vitest.config.ts`.

let session: CounterexampleReview;
beforeEach(async () => { session = await CounterexampleReview.open(); });
afterEach(async () => { await session.close(); });

it('exports as 原文 only what the pinned revision holds', async () => {
  const { docx, pinned } = await quotationFile(session, QUOTATION_CASES);
  expect(refuseQuotations(docx, pinned, QUOTATION_CASES)).toEqual([]);
});
it.each([true, false])('freezes every binding 本书例外 into the task (exceptions first: %s)', async (first) => {
  expect((await frozenRuleRefusals(session, first)).refusals).toEqual([]);
});
it('carries a cross-dimension 本书例外 beside 20 本社规则 to the request and Apply', async () => {
  const { refusals, units } = await exceptionTrail(session, 'cross-dimension', 20);
  expect(units).toBe(SAMPLE1_UNITS);
  expect(refusals).toEqual([]);
});
