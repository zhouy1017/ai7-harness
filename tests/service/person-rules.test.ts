import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readReviewExceptions } from '../../src/service/learning/review-constraints.js';
import { EditorialMemoryFacade } from '../../src/service/learning/memory-facade.js';
import type { BookPersonChange, BookPersonRole } from '../../src/shared/protocol/person-identity.js';
import { refusalCode, suggestions } from '../support/binding-exceptions.js';
import { CounterexampleReview, type ReviewBook } from '../support/counterexample-review.js';

// Rules the editor wrote for an author or a responsible editor (Issue #1935; ADR 0115 §1 layers 4–5, ADR 0116 §4), over the real store.
const CHANGED = '本书例外或本次采用的偏好已变化，请重新准备这一类审阅。';
let session: CounterexampleReview, first: ReviewBook, second: ReviewBook;
beforeEach(async () => {
  session = await CounterexampleReview.open();
  session.answer = suggestions(2);
  first = await session.importBook('合成甲书');
  second = await session.importBook('合成乙书');
  for (const { bookId } of [first, second]) session.store.updateBookPeople({ bookId, expectedVersion: 0, authors: ['林野'], editors: ['周编'], related: [] });
});
afterEach(async () => { vi.useRealTimers(); await session.close(); });

const change = (book: ReviewBook, act: BookPersonChange, role: BookPersonRole = 'author') => {
  const name = role === 'author' ? '林野' : '周编', { basis } = session.store.personIdentity('inspectBookPersons', { bookId: book.bookId });
  session.store.personIdentity('changeBookPerson', { bookId: book.bookId, role, name, basis, change: act });
};
const own = (book: ReviewBook, role?: BookPersonRole) => change(book, { kind: 'confirm', same: null }, role);
const item = (text: string) => session.store.inspectGlobalAgent().items.find((entry) => entry.text === text)!;
function write(text: string, book: ReviewBook, role: BookPersonRole = 'author', actionId = randomUUID()) {
  session.store.recordLearningSupervision({ actionId, operation: 'create', targets: [], scope: { kind: 'person', role, signature: { bookId: book.bookId, name: role === 'author' ? '林野' : '周编' } },
    categoryId: 'typos-and-usage', text, effect: 'guide' });
}
function correct(text: string, next: string, book: ReviewBook | null) {
  const { itemId, revisionId } = item(text);
  session.store.recordLearningSupervision({ actionId: randomUUID(), operation: 'correct', targets: [{ itemId, revisionId }],
    scope: { kind: 'person', role: 'author', signature: book === null ? null : { bookId: book.bookId, name: '林野' } }, categoryId: 'typos-and-usage', text: next, effect: 'guide' });
}
/** One Run pins its rules for the check and again for its synthesis. */
const carried = (book: ReviewBook): string[] => [...new Set(session.frozenRules(session.prepare(book)))];

it('carries an author rule in the Books of that confirmed author and not in another Book signed with the same name', async () => {
  expect(refusalCode(() => write('合成作者写法', first))).toBe('RULE_PERSON_UNCONFIRMED');
  own(first);
  write('合成作者写法', first);
  expect(item('合成作者写法')).toMatchObject({ bookId: null, person: { role: 'author' }, reach: { names: ['林野'], books: ['合成甲书'], unclear: [] } });
  expect(carried(first)).toEqual(['合成作者写法']);
  expect(carried(second)).toEqual([]);
  own(second);
  expect(carried(second)).toEqual([]);
  const run = await session.review(first), bodies = session.bodies.join('\n');
  expect(bodies).toContain('[编辑规则·本书作者·typos-and-usage] 合成作者写法');
  // The words go out and nothing that says whose they are.
  expect(bodies).not.toContain(item('合成作者写法').person!.personId);
  expect(bodies).not.toContain('林野');
  expect(run.findings.every((finding) => finding.constraintReason === undefined)).toBe(true);
});

it('stops a rule the moment its link is withdrawn, in what is prepared next and in what waits to be written', async () => {
  own(first);
  write('合成作者写法', first);
  const run = await session.review(first), target = run.findings[0]!, before = session.workingText(first, target.blockId);
  change(first, { kind: 'withdraw' });
  expect(item('合成作者写法').reach).toEqual({ names: [], books: [], unclear: [] });
  expect(session.store.inspectReviewWorkspace(first.bookId, run.reviewRunId).run!.findings.map((finding) => finding.constraintReason)).toEqual([CHANGED, CHANGED]);
  expect(refusalCode(() => session.applyFinding(first, target))).toBe('REVIEW_CONSTRAINT_CHANGED');
  expect(session.workingText(first, target.blockId)).toBe(before);
  expect(carried(first)).toEqual([]);
});

it('sends the rules of the author and the responsible editor with a review request, and neither once its link is withdrawn', async () => {
  own(first); own(first, 'editor');
  write('合成作者写法', first);
  write('合成责编写法', first, 'editor');
  const sent = async () => { const from = session.bodies.length; await session.review(first); return session.bodies.slice(from).join('\n'); };
  const both = await sent();
  expect(both).toContain('[编辑规则·本书作者·typos-and-usage] 合成作者写法');
  expect(both).toContain('[编辑规则·本书责编·typos-and-usage] 合成责编写法');
  change(first, { kind: 'withdraw' });
  const one = await sent();
  expect(one).toContain('合成责编写法');
  expect(one).not.toContain('合成作者写法');
  change(first, { kind: 'withdraw' }, 'editor');
  const none = await sent();
  expect(none).not.toBe('');
  expect(none).not.toMatch(/合成作者写法|合成责编写法/u);
}, 90_000);

it('leaves a rule with the Books it had after a merge until the editor attaches it again, and a change of words does not', () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
  const later = () => vi.setSystemTime(Date.now() + 60_000);
  own(first); own(second);
  later(); write('合成作者写法', first);
  later(); change(first, { kind: 'merge', same: { bookId: second.bookId, name: '林野' } });
  expect([carried(first), carried(second)]).toEqual([['合成作者写法'], []]);
  later(); correct('合成作者写法', '合成作者新写法', null);
  expect([carried(first), carried(second)]).toEqual([['合成作者新写法'], []]);
  later(); correct('合成作者新写法', '合成作者新写法', second);
  expect([carried(first), carried(second)]).toEqual([['合成作者新写法'], ['合成作者新写法']]);
  expect(item('合成作者新写法').reach!.books.toSorted()).toEqual(['合成乙书', '合成甲书']);
  // Dividing them puts the owner in doubt: the rule waits for the editor.
  later(); change(first, { kind: 'split', assignments: [first, second].map(({ bookId }, index) => ({ bookId, name: '林野', to: index === 0 ? 'stay' as const : 'apart' as const })) });
  expect([carried(first), carried(second)]).toEqual([[], []]);
  later(); correct('合成作者新写法', '合成作者新写法', second);
  expect([carried(first), carried(second)]).toEqual([[], ['合成作者新写法']]);
});

it('never says a rule is used in a Book several authors signed while who is responsible is open', () => {
  session.store.updateBookPeople({ bookId: first.bookId, expectedVersion: 1, authors: ['林野', '吴二'], editors: ['周编'], related: [] });
  own(first);
  expect(session.store.inspectGlobalAgent().people).toEqual([{ role: 'author', signature: { bookId: first.bookId, name: '林野' }, names: ['林野'], books: [], unclear: ['合成甲书'] }]);
  write('合成作者写法', first);
  expect(item('合成作者写法').reach).toEqual({ names: ['林野'], books: [], unclear: ['合成甲书'] });
  expect(carried(first)).toEqual([]);
});

it('puts the Book before its author, the author before the responsible editor, and all of them before the House', () => {
  own(first); own(first, 'editor');
  session.prefer('合成社规');
  write('合成责编写法', first, 'editor');
  write('合成作者写法', first);
  session.prefer('合成本书写法', first.bookId);
  expect(carried(first)).toEqual(['合成本书写法', '合成作者写法', '合成责编写法', '合成社规']);
  // Twenty House rules fill the rest. No optional rule ever takes the place of one the Book, its author or its editor has.
  for (let index = 0; index < 20; index += 1) session.prefer(`合成社规${index}`);
  expect(carried(first)).toHaveLength(20);
  expect(carried(first).slice(0, 3)).toEqual(['合成本书写法', '合成作者写法', '合成责编写法']);
});

it('is never read as a House rule by anything else that reads preferences', () => {
  own(first);
  write('合成作者写法', first);
  session.prefer('合成社规');
  const facade = new EditorialMemoryFacade(session.store.backgroundLearning.host.authority);
  const read = (bookId: string | null, taskKind: string) => facade.request({ operationalScope: 'ordinary-production', providerProcessingVersion: session.store.baselineAnalysisLedger.launch.policy!.selectedPolicyIdentity!.providerProcessingVersion, bookId, taskKind })?.lines.map(({ text }) => text) ?? [];
  for (const kind of ['editorial-dialogue', 'agent-workspace', 'writing-task', 'evaluation/initial']) {
    expect([kind, read(first.bookId, kind), read(second.bookId, kind)]).toEqual([kind, ['合成作者写法', '合成社规'], ['合成社规']]);
  }
  expect(read(null, 'global-agent')).toEqual(['合成社规']);
  const global = session.store.inspectGlobalAgent();
  expect(global.sourceCandidates!.map(({ text }) => text)).toEqual(['合成社规']);
  // Neither a merge nor a correction may turn it into one, and no House rule becomes somebody's.
  const pin = (text: string) => { const { itemId, revisionId } = item(text); return { itemId, revisionId }; };
  const base = { categoryId: 'typos-and-usage', text: '合成并入', effect: 'guide' } as const;
  expect(() => session.store.recordLearningSupervision({ ...base, operation: 'merge', targets: [pin('合成作者写法'), pin('合成社规')], scope: { kind: 'house' } })).toThrow();
  expect(() => session.store.recordLearningSupervision({ ...base, operation: 'correct', targets: [pin('合成作者写法')], scope: { kind: 'house' } })).toThrow();
  expect(() => session.store.recordLearningSupervision({ ...base, operation: 'correct', targets: [pin('合成社规')], scope: { kind: 'person', role: 'author', signature: { bookId: first.bookId, name: '林野' } } })).toThrow();
  expect(session.store.personIdentity('inspectPersonProfile', { bookId: first.bookId, role: 'author', name: '林野' }).rules).toEqual([{ text: '合成作者写法', categoryId: 'typos-and-usage', active: true }]);
});

it('makes a mechanical batch wait where the author has a rule, and answers one request once', () => {
  const block = session.paragraphs(first)[0]!, view = session.store.getManuscriptWindow(first.manuscriptId, first.branchId, null);
  const ask = () => readReviewExceptions(session.store.backgroundLearning.host.authority, { bookId: first.bookId, branchId: first.branchId, manuscriptRevisionId: view.revisionId, blockId: block.blockId, fromGrapheme: 0, toGrapheme: 2, replacement: '合成', categoryId: 'typos-and-usage' });
  session.prefer('合成社规');
  expect(ask()).toMatchObject({ reason: null, note: null });
  own(first);
  const actionId = randomUUID();
  write('合成作者写法', first, 'author', actionId);
  write('合成作者写法', first, 'author', actionId);
  expect(session.store.inspectGlobalAgent().items.filter(({ text }) => text === '合成作者写法')).toHaveLength(1);
  expect(ask()).toMatchObject({ reason: '这位作者有适用的规则，请逐项核对后处理。', note: { outcome: 'unclear', entries: [{ standing: 'advice', source: '作者 · 编辑写的规则', text: '合成作者写法' }] } });
  change(first, { kind: 'withdraw' });
  expect(ask().reason).toBeNull();
});
