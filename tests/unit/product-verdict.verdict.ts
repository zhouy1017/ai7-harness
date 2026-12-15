import { expect, it } from 'vitest';
import { SELECTION_CASES, contextFitRefusals, overCapacityRefusals, selectorRefusals } from '../support/binding-exceptions.js';
import { PINNED_TEXTS, QUOTATION_CASES, printQuotations } from '../support/quotation-chain.js';
import { refuseQuotations } from '../support/quotation-trail.js';

// The fast half of the product verdict; see `../service/product-verdict.vitest.config.ts`.

it('prints as 原文 only what the pinned revision holds', () => {
  expect(refuseQuotations(printQuotations(PINNED_TEXTS, QUOTATION_CASES), PINNED_TEXTS, QUOTATION_CASES)).toEqual([]);
});
it('keeps every binding 本书例外 beside 19, 20 and 21 本社规则', () => {
  expect([...selectorRefusals(), ...selectorRefusals(SELECTION_CASES, 1)]).toEqual([]);
});
it('refuses or says so when binding exceptions do not fit', () => {
  expect([...contextFitRefusals(20_000), ...overCapacityRefusals()]).toEqual([]);
});
