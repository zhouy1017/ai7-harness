import { describe, expect, it } from 'vitest';
import type { PreferenceLineCandidate, selectPreferenceLines } from '../../src/service/learning/retrieval.js';
import { StoreError } from '../../src/service/store-records.js';
import { BOOK, KNOWN_BUDGET_DEFECT, KNOWN_OVERFLOW_DEFECT, KNOWN_SELECTOR_DEFECT, SELECTION_CASES, bookRule, contextFitRefusals, exceptionTrail, isExplicitOverflow, overCapacityRefusals,
  refuseCarried, selectorRefusals, type TrailSession } from '../support/binding-exceptions.js';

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

  it('passes a stand-in selector that keeps the exceptions, and names a foreign rule, an empty question and an unknown failure apart', () => {
    const own = (line: PreferenceLineCandidate): boolean => line.bookId === BOOK;
    const keeps: typeof selectPreferenceLines = (lines) => lines.filter((line) => line.bookId === null || own(line))
      .sort((a, b) => Number(own(b)) - Number(own(a)) || a.lineIndex - b.lineIndex).slice(0, 20);
    expect(selectorRefusals(SELECTION_CASES, 20, keeps)).toEqual([]);
    expect(selectorRefusals(SELECTION_CASES, 20, (lines) => [...lines])).toEqual([...new Set(SELECTION_CASES.flatMap(({ name }) => [`FOREIGN_BOOK_RULE@${name}`, `ORDER_DEPENDENT@${name}`]))].sort());
    const binding = [{ name: 'own', text: '本书例外' }];
    expect(refuseCarried(['社规', '本书例外'], binding, ['他书'])).toEqual([]);
    expect(refuseCarried(['社规'], binding, ['他书'])).toEqual(['EXCEPTION_DROPPED:own']);
    expect(refuseCarried(['本书例外', '他书'], binding, ['他书'])).toEqual(['FOREIGN_BOOK_RULE']);
    expect(refuseCarried([], [], [])).toEqual(['EXCEPTIONS_EMPTY']);
    expect(selectorRefusals([])).toEqual(['CASES_EMPTY']);
  });
});

/** A review that is sound in every layer, all of it in memory. `broken` replaces what one case is about; the words are authored here. */
const RULE = bookRule('合成例外链', 'same-dimension');
const unitBody = (ordinal: number, rules = RULE, extra: object = {}, total = 2, category = 'typos-and-usage'): string => JSON.stringify({ ...extra, messages: [{ role: 'system', content: `合成系统说明\n- [规则] ${rules}` },
  { role: 'user', content: `审阅单元 ${ordinal}/${total} · 类别 ${category} · 单元摘要 ${'a'.repeat(64)}\n[1] 合成段落` }] });
const otherBody = JSON.stringify({ messages: [{ role: 'system', content: `- [规则] ${RULE}` }, { role: 'user', content: '合成抽样请求' }] });
interface StandIn { frozen: string[]; sent: string[]; found: string[]; apply: () => void; writes: boolean; prepare: () => void; notices?: string[]; metadata?: string }
function standIn(broken: Partial<StandIn> = {}) {
  const layers: StandIn = { frozen: [RULE], sent: [unitBody(1), unitBody(2)], found: [RULE], apply: () => undefined, writes: true, prepare: () => undefined, ...broken };
  const finding = { findingId: 'f', blockId: 'b', markId: 'm' }, run = { reviewRunId: 'r', findings: [finding], metadata: layers.metadata }, bodies: string[] = [];
  let text = '原文';
  const session: TrailSession<{ bookId: string }, typeof run> = { answer: () => [], bodies, importBook: async () => ({ bookId: 'book' }), prefer: () => undefined,
    prepare: () => { layers.prepare(); return run; }, authorize: () => undefined, drive: async () => { bodies.push(...layers.sent); return run; }, frozenRules: () => layers.frozen,
    findingRules: () => layers.found, workingText: () => text, applyFinding: () => { layers.apply(); if (layers.writes) text = '改文'; },
    ...(layers.notices === undefined ? {} : { omissionNotices: () => layers.notices! }) };
  return exceptionTrail(session, 'same-dimension', 2, ['MEMORY_OVERFLOW']);
}
const refuse = (code: string) => (): never => { throw new StoreError(code, '合成拒绝'); };

describe('one exception through task, requests and Apply, over a stand-in review', () => {
  it('passes a sound review and counts the units it really asked', async () => {
    expect(await standIn()).toEqual({ refusals: [], sent: 2, units: 2 });
    expect(await standIn({ sent: [unitBody(1), unitBody(2), otherBody] })).toEqual({ refusals: [], sent: 3, units: 2 });
    // Units are read at the same time and may arrive in any order.
    expect(await standIn({ sent: [unitBody(2), otherBody, unitBody(1)] })).toEqual({ refusals: [], sent: 3, units: 2 });
  });

  it.each<[string, Partial<StandIn>, string[]]>([
    ['every layer without it', { frozen: [], sent: [unitBody(1, '社规'), unitBody(2, '社规')], found: [] }, ['task:EXCEPTION_DROPPED:same-dimension', 'request:EXCEPTION_DROPPED:same-dimension', 'apply:EXCEPTION_UNCHECKED:same-dimension']],
    ['the frozen task alone', { frozen: [] }, ['task:EXCEPTION_DROPPED:same-dimension']],
    ['one of two unit requests', { sent: [unitBody(1), unitBody(2, '社规')] }, ['request:EXCEPTION_DROPPED:same-dimension']],
    ['two requests that ask about no unit', { sent: [otherBody, otherBody] }, ['request:NO_REVIEW_UNIT']],
    ['a unit never asked', { sent: [unitBody(1)] }, ['request:UNIT_MISSING:2']],
    ['the first unit asked twice for the second', { sent: [unitBody(1), unitBody(1)] }, ['request:UNIT_MISSING:2', 'request:UNIT_REPEATED:1']],
    ['a unit asked once more than it should be', { sent: [unitBody(1), unitBody(2), unitBody(2)] }, ['request:UNIT_REPEATED:2']],
    ['units of two different totals', { sent: [unitBody(1), unitBody(2, RULE, {}, 3)] }, ['request:UNIT_TOTALS_DIFFER']],
    ['the second unit asked for another dimension', { sent: [unitBody(1), unitBody(2, RULE, {}, 2, 'style-and-format')] }, ['request:UNIT_MISSING:2']],
    ['nothing sent', { sent: [] }, ['request:NO_REVIEW_UNIT']],
    ['a rule only in a request’s unseen fields', { sent: [unitBody(1), unitBody(2, '社规', { metadata: RULE })] }, ['request:EXCEPTION_DROPPED:same-dimension']],
    ['a rule only in the Run’s unseen fields', { frozen: [], metadata: RULE }, ['task:EXCEPTION_DROPPED:same-dimension']],
    ['the finding’s own record, though the task carried it', { found: [] }, ['apply:EXCEPTION_UNCHECKED:same-dimension']],
    ['a notice that only mentions the rule', { frozen: [], notices: [`已参考规则：${RULE}`] }, ['task:EXCEPTION_DROPPED:same-dimension']],
    ['a notice about another rule', { frozen: [], notices: ['本次未带入：合成社规1'] }, ['task:EXCEPTION_DROPPED:same-dimension']],
    ['an Apply that writes nothing', { writes: false }, ['apply:NOT_WRITTEN']],
    ['an Apply refused for another reason', { apply: refuse('MARK_NOT_FOUND') }, ['apply:REFUSED:MARK_NOT_FOUND']],
  ])('refuses %s, and passes the same review put right', async (_name, broken, refusals) => {
    expect((await standIn(broken)).refusals).toEqual(refusals);
    expect((await standIn()).refusals).toEqual([]);
  });

  it('lets only a notice naming the omission, or the listed refusal before anything is sent, explain a missing exception', async () => {
    const missing = { frozen: [], sent: [unitBody(1, '社规'), unitBody(2, '社规')], found: [] };
    expect((await standIn({ ...missing, notices: [`本次未带入：${RULE}`] })).refusals).toEqual([]);
    expect((await standIn({ ...missing, apply: refuse('MEMORY_OVERFLOW') })).refusals).toEqual(['task:EXCEPTION_DROPPED:same-dimension', 'request:EXCEPTION_DROPPED:same-dimension']);
    expect(await standIn({ prepare: refuse('MEMORY_OVERFLOW') })).toEqual({ refusals: [], sent: 0, units: 0 });
  });

  it('keeps an unrelated failure a failure, in preparing and in Apply', async () => {
    const busy = Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' });
    const fails = (): never => { throw busy; };
    await expect(standIn({ apply: fails })).rejects.toBe(busy);
    await expect(standIn({ prepare: fails })).rejects.toBe(busy);
    await expect(standIn({ apply: refuse('SQLITE_BUSY') })).rejects.toMatchObject({ code: 'SQLITE_BUSY' });
    await expect(standIn({ prepare: refuse('MARK_NOT_FOUND') })).rejects.toMatchObject({ code: 'MARK_NOT_FOUND' });
    expect([busy, Object.assign(new Error(), { code: 'MEMORY_OVERFLOW' }), undefined].some((error) => isExplicitOverflow(error, ['MEMORY_OVERFLOW']))).toBe(false);
  });
});
