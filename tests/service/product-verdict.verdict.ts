import { afterEach, beforeEach, expect, it } from 'vitest';
import { CounterexampleReview, exceptionTrail, frozenRuleRefusals, quotationFile } from '../support/counterexample-review.js';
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
  expect((await exceptionTrail(session, 'cross-dimension', 20)).refusals).toEqual([]);
});
