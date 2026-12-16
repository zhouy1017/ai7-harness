import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { reviewConstraintReason } from '../../src/service/learning/review-constraints.js';
import { parseReviewCategoryUnitMessageHeader } from '../../src/service/review/review-category-contract.js';
import { refusalCode, refuseRequests, suggestions } from '../support/binding-exceptions.js';
import { applyInput, CounterexampleReview, type ReviewBook } from '../support/counterexample-review.js';
import { SAMPLE1_UNITS } from '../support/sample1-baseline.js';

let session: CounterexampleReview;
beforeEach(async () => {
  session = await CounterexampleReview.open();
  session.answer = suggestions(2);
});
afterEach(async () => { await session.close(); });

function deactivate(book: ReviewBook, text: string) {
  const entry = () => session.store.inspectGlobalAgent().items.find(item => item.bookId === book.bookId && item.text === text)!;
  const { itemId, revisionId, categoryId } = entry();
  session.store.recordLearningSupervision({ operation: 'deactivate', targets: [{ itemId, revisionId }],
    scope: { kind: 'book', bookId: book.bookId }, categoryId, effect: 'guide', text: '' });
  return () => session.store.reviewPreferenceLifecycle({ actionId: randomUUID(), itemId, expectedRevisionId: entry().row!.pin }, 'reactivate');
}

it('stops 21 overlapping exceptions before sending, then sends all 20 remaining rules and versions once per unit', async () => {
  const book = await session.importBook('合成满额');
  const rules = Array.from({ length: 21 }, (_, index) => ({ name: String(index), text: `合成例外【${index}】` }));
  for (const rule of rules) session.prefer(rule.text, book.bookId, 'style-and-format');
  session.prefer('合成别类', book.bookId, 'plot-consistency');
  session.prefer('合成普通参考');
  expect(refusalCode(() => session.prepare(book))).toBe('BOOK_EXCEPTION_OVERFLOW');
  expect(session.bodies.length).toBe(0);
  const stopped = rules.pop()!.text;
  deactivate(book, stopped);
  const run = await session.review(book);
  const refs = run.findings[0]!.referencedRuleVersions!;
  expect(refs).toHaveLength(20);
  expect(refuseRequests(session.bodies, rules, [stopped, '合成普通参考', '合成别类'])).toEqual([]);
  const units = session.bodies.flatMap(body => {
    const { messages } = JSON.parse(body) as { messages: Array<{ role: string; content: string }> };
    const instructions = messages.filter(message => message.role === 'system').map(message => message.content).join('\n');
    expect(refs.every(rule => instructions.includes(`[编辑规则·本书·style-and-format] ${rule.text}（v${rule.ordinal} 第${rule.lineIndex + 1}条）`))).toBe(true);
    const header = parseReviewCategoryUnitMessageHeader(messages.findLast(message => message.role === 'user')!.content);
    if (header?.categoryId !== 'typos-and-usage') return [];
    expect(header.total).toBe(SAMPLE1_UNITS);
    return [header.ordinal];
  });
  expect(units.sort((a, b) => a - b)).toEqual(Array.from({ length: SAMPLE1_UNITS }, (_, index) => index + 1));
});

it('keeps long exceptions in the library but refuses a preparation that cannot carry both in one frame', async () => {
  const book = await session.importBook('合成超长规则');
  const text = '合成例外' + '留'.repeat(90_000);
  session.prefer(text, book.bookId);
  session.prefer(text + '乙', book.bookId);
  session.prefer('合成短社规');
  expect(session.store.inspectHouseReviewPreference().current!.lines.some(line => line.text === text)).toBe(true);
  expect(refusalCode(() => session.prepare(book))).toBe('BOOK_EXCEPTION_OVERFLOW');
  expect(session.bodies.length).toBe(0);
});

it('stops an authorized task with no pin when the first exception arrives, then allows a fresh task', async () => {
  const book = await session.importBook('合成首次例外');
  const before = session.prepare(book);
  session.authorize(book, before);
  const text = '合成新确认规则';
  session.prefer(text, book.bookId, 'style-and-format');
  const stopped = await session.drive(book, before);
  expect(session.bodies.length).toBe(0);
  expect(stopped.findings).toHaveLength(0);
  expect(stopped.categories[0]!.detail).toMatch(/偏好|例外/u);
  const next = await session.review(book);
  expect(refuseRequests(session.bodies, [{ name: 'new', text }])).toEqual([]);
  expect(next.findings.length).toBeGreaterThan(0);
});

it('rejects a new revision even with identical words and lets a newly reviewed result stand', async () => {
  const book = await session.importBook('合成版本核对');
  const text = '合成固定写法';
  session.prefer(text, book.bookId);
  const first = (await session.review(book)).findings[0]!;
  const { itemId, revisionId, categoryId } = session.store.inspectGlobalAgent().items.find(item => item.text === text)!;
  session.store.recordLearningSupervision({ operation: 'correct', scope: { kind: 'book', bookId: book.bookId }, categoryId,
    targets: [{ itemId, revisionId }], effect: 'guide', text });
  expect(refusalCode(() => session.applyFinding(book, first))).toBe('REVIEW_CONSTRAINT_CHANGED');
  const current = (await session.review(book)).findings[0]!;
  expect(current.referencedRuleVersions![0]!.versionId).not.toBe(first.referencedRuleVersions![0]!.versionId);
  expect(refusalCode(() => session.applyFinding(book, current))).toBe('accepted');
});

it('rechecks an actual suggestion, its evidence and the current Book before writing, including after restart', async () => {
  const book = await session.importBook('合成适用版本'), other = await session.importBook('合成他书');
  const text = '合成长规则' + '留'.repeat(1_500);
  session.prefer(text, book.bookId, 'style-and-format');
  for (let i = 0; i < 21; i++) session.prefer(`合成参考【${i}】`);
  const run = await session.review(book);
  expect(refuseRequests(session.bodies, [{ name: 'long', text }])).toEqual([]);
  const finding = run.findings[0]!;
  const reason = (target: typeof finding) => reviewConstraintReason(session.store.backgroundLearning.host.authority, run.reviewRunId, finding.categoryId, target);
  expect(reason(finding)).toBeNull();
  expect(reason({ ...finding, referencedRuleVersions: [] })).toContain('无法核对');
  const original = session.workingText(book, finding.blockId);
  const restore = deactivate(book, text);
  await session.restart();
  expect(reason(finding)).toContain('已变化');
  expect(refusalCode(() => session.applyFinding(book, finding))).toBe('REVIEW_CONSTRAINT_CHANGED');
  expect(session.workingText(book, finding.blockId) === original).toBe(true);
  restore();
  session.prefer(text, other.bookId, 'style-and-format');
  expect(reason(finding)).toBeNull();
  session.applyFinding(book, finding);
  expect(session.workingText(book, finding.blockId) !== original).toBe(true);
});

it('reserves an editor-authored and accepted Book memory separately from the feedback behind it', async () => {
  const book = await session.importBook('合成编辑记忆');
  const first = (await session.review(book)).findings[0]!;
  const { manuscriptId, branchId, windowStartBlockId, markId } = applyInput(book, first);
  session.store.recordChangeSuggestionDecision({ manuscriptId, branchId, windowStartBlockId, markId,
    clientDecisionId: randomUUID(), disposition: 'accepted-with-edit', editedText: '合成本处改法', reason: '合成编辑判断' });
  const inspect = () => session.store.inspectEditorialLearning({ signalOffset: 0, itemOffset: 0 });
  const title = '合成编辑手写规则';
  session.store.createEditorialMemory({ schema: 'ai7.global-editorial-memory/2', actionId: randomUUID(),
    signalIds: [inspect().signals[0]!.signalId], applicability: { kind: 'book', bookId: book.bookId },
    title, editorialDimension: 'typos-and-usage', confidence: 0.1 });
  const proposed = inspect().items[0]!.current;
  session.store.acceptEditorialMemory({ itemId: proposed.itemId, expectedVersionId: proposed.versionId, actionId: randomUUID() });
  for (let i = 0; i < 20; i++) session.prefer(`合成普通规则【${i}】`);
  const sent = session.bodies.length;
  const run = await session.review(book);
  expect(session.frozenRules(run)[0]).toBe(title);
  expect(refuseRequests(session.bodies.slice(sent), [{ name: 'editor', text: title }])).toEqual([]);
});

it('holds both single and batch writes against a new local decision with learning off, until it is withdrawn', async () => {
  const book = await session.importBook('合成本处冲突');
  session.store.changeEditorialLearning({ kind: 'switch', enabled: false, expectedEntries: 0 });
  const run = await session.review(book);
  const first = run.findings[0]!, second = run.findings[1]!;
  const view = session.store.getManuscriptWindow(book.manuscriptId, book.branchId, null);
  const block = view.blocks.find(entry => entry.blockId === second.blockId)!;
  const binding = { manuscriptId: book.manuscriptId, branchId: book.branchId, windowStartBlockId: view.blocks[0]!.blockId };
  const markId = session.store.createEditorialMark({ ...binding, clientMarkId: randomUUID(), baseRevisionId: view.revisionId,
    expectedJournalSequence: view.journalSequence, blockId: block.blockId, baseBlockDigest: block.digest,
    fromGrapheme: second.fromGrapheme, toGrapheme: second.toGrapheme, selectedText: second.quote, kind: 'change-suggestion',
    highlightColor: null, body: '', proposedText: '合成另一个改法', rationale: '合成依据' }).markId;
  const decide = (disposition: 'accepted-with-edit' | 'withdrawn') => session.store.recordChangeSuggestionDecision({ ...binding, markId,
    clientDecisionId: randomUUID(), disposition, editedText: disposition === 'withdrawn' ? null : '本处合成定稿', reason: null });
  decide('accepted-with-edit');
  const before = () => [first, second].map(item => session.workingText(book, item.blockId));
  const original = before();
  const batch = () => session.store.applyChangeSuggestionBatch({ ...binding, markIds: [first.markId!, second.markId!], clientEffectId: randomUUID() });
  expect(refusalCode(() => session.store.applyChangeSuggestion({ ...applyInput(book, second), interaction: 'accept-edited-and-apply',
    editedText: '合成冲突改法' }))).toBe('REVIEW_CONSTRAINT_CHANGED');
  expect(refusalCode(batch)).toBe('REVIEW_CONSTRAINT_CHANGED');
  expect(before().every((value, index) => value === original[index])).toBe(true);
  decide('withdrawn');
  expect(refusalCode(batch)).toBe('accepted');
  expect(before().every((value, index) => value !== original[index])).toBe(true);
});
