import type { CreateEditorialMemoryInput } from '../../../../src/shared/protocol.js';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it } from 'vitest';
import { EditorialLearningLedger } from '../../../../src/service/learning/ledger.js';
import { parseCurationResult } from '../../../../src/service/learning/curation.js';
import { HouseReviewPreferenceLedger } from '../../../../src/service/house-review-preference.js';
import { SupervisionDirectives } from '../../../../src/service/learning/supervision-directives.js';
import { memoryDomainFixture } from '../../../support/domain/memory-source-projection.js';
const open: Array<Awaited<ReturnType<typeof memoryDomainFixture>>> = [];
async function sourceDecisions() { const fixture = await memoryDomainFixture(); open.push(fixture); return fixture; }
afterEach(() => { for (const fixture of open.splice(0)) fixture.db.close(); });

it('keeps one memory of any length whole from its record to its use', async () => {
  const { db, subject, book, signals, make, create, accept, govern, current } = await sourceDecisions();
  const memory = accept(make(create([signals[0]!.signalId], '合成短规则。')));
  const long = `首${'合'.repeat(2_000)}末`;
  govern([memory], 'correct', long);
  expect(current(memory.itemId).title).toBe(long);
  expect(subject.inspectHouseReviewPreference().current!.lines.find((line) => line.owner?.itemId === memory.itemId)!.text).toBe(long);
  expect(new HouseReviewPreferenceLedger(db).use('ordinary-production', book.bookId, 'typos-and-usage')!.lines).toContain(long);
  const created = accept(make(create([signals[0]!.signalId], `新${long}`)));
  expect(current(created.itemId).title).toBe(`新${long}`);
});

it('keeps the older creation form to the same rule: any length, through use, correction and reload, stopped with its source', async () => {
  const { db, subject, book, signals, explicit, create, seedActiveMemories } = await sourceDecisions();
  const long = `旧${'合'.repeat(1_300)}末`;
  const input = { clientMemoryId: randomUUID(), signalId: explicit.signalId, title: long, editorialDimension: 'typos-and-usage', confidence: 0.6 };
  const item = () => subject.inspectEditorialLearning().items.find((entry) => entry.current.title === long)!;
  subject.createEditorialMemory(input); subject.createEditorialMemory(input);
  expect(subject.inspectEditorialLearning().items.filter((entry) => entry.current.title === long)).toHaveLength(1);
  expect(item()).toMatchObject({ usable: true, row: { group: 'enabled' } });
  expect(() => subject.createEditorialMemory({ ...input, clientMemoryId: randomUUID(), editorialDimension: '维'.repeat(81) })).toThrow();
  expect(() => new EditorialLearningLedger(db).validate()).not.toThrow();
  expect(subject.inspectGlobalAgent().sourceCandidates!.map((entry) => entry.text)).toContain(long);
  const material = subject.inspectLearningMaterial(book.bookId, explicit.source.materialKey);
  subject.decideLearningMaterial({ bookId: book.bookId, materialKey: material.materialKey, materialDigest: material.digest, expectedDecisions: material.decisions, choice: 'excluded', note: null });
  expect(item().usable).toBe(false);
  expect(subject.inspectGlobalAgent().sourceCandidates!.map((entry) => entry.text)).not.toContain(long);
  const stale = { itemId: item().current.itemId, expectedVersionId: randomUUID() };
  expect(() => subject.deactivateEditorialMemory(stale)).toThrow();
  subject.deactivateEditorialMemory({ ...stale, expectedVersionId: item().current.versionId });
  expect(item().row.group).toBe('disabled');
  expect(seedActiveMemories([create([signals[0]!.signalId], long)])[0]!.title).toBe(long);
});

it('reads and changes a library whose one memory and history are larger than a page', async () => {
  const { subject, signals, make, create, accept, govern, current } = await sourceDecisions();
  const rule = (index: number) => `${index}${'合'.repeat(95_000)}`;
  const memory = accept(make(create([signals[0]!.signalId], rule(1))));
  govern([memory], 'correct', rule(2));
  const other = accept(make(create([signals[0]!.signalId], '合成短规则。')));
  const first = subject.inspectEditorialLearning();
  expect(first.items.map((entry) => entry.current.itemId)).toEqual([other.itemId]);
  const second = subject.inspectEditorialLearning({ signalOffset: 0, itemOffset: first.nextItemOffset! });
  expect(second.items.map((entry) => entry.history.map((version) => version.title))).toEqual([[rule(1), rule(1), rule(2)]]);
  expect(second.nextItemOffset).toBeNull();
  const actionId = randomUUID(); const corrected = current(memory.itemId);
  for (let sent = 0; sent < 2; sent++) subject.deactivateEditorialMemory({ itemId: memory.itemId, expectedVersionId: corrected.versionId, actionId });
  expect(current(memory.itemId)).toMatchObject({ ordinal: corrected.ordinal + 1, state: 'inactive', title: rule(2) });
  const texts = () => subject.inspectHouseReviewPreference().current!.lines.map((line) => line.text);
  expect(texts()).toContain(other.title); expect(texts()).not.toContain(rule(2));
});

it('accepts a model proposal whose rule is longer than 160 characters', () => {
  const title = '合'.repeat(1_300);
  const proposal = { title, editorialDimension: 'typos-and-usage', confidence: 0.5, exampleIds: ['e1'] };
  const parsed = (change: object = {}) => parseCurationResult(JSON.stringify({ proposals: [{ ...proposal, ...change }] }),
    [{ exampleId: 'e1', sourceRef: 's1', sourceKind: 'manual-edit-journal' }] as unknown as Parameters<typeof parseCurationResult>[1]);
  expect(parsed()).toEqual([proposal]);
  expect(parsed({ title: `${title}\n` })).toBeNull();
  expect(parsed({ exampleIds: ['e2'] })).toBeNull();
});

it('refuses a line-breaking memory title before the candidate is written', async () => {
  const { subject, signals, create, inspect } = await sourceDecisions();
  const count = inspect().items.length;
  expect(() => subject.createEditorialMemory(create([signals[0]!.signalId], '合成第一行\n合成第二行'))).toThrow();
  expect(inspect().items).toHaveLength(count);
});

it('keeps Book-restricted memory in its source Book and refuses promotion, cross-category creation and incompatible merge', async () => {
  const { db, subject, book, signals, make, create, accept, govern, current, inspect } = await sourceDecisions();
  const signal = signals[2]!;
  const material = subject.inspectLearningMaterial(book.bookId, signal.source.materialKey);
  subject.decideLearningMaterial({ bookId: book.bookId, materialKey: material.materialKey, materialDigest: material.digest, expectedDecisions: 0, choice: 'book', note: null });
  expect(() => make(create([signal.signalId], '不能提升为本社记忆。'))).toThrow();
  const local = accept(make({ schema: 'ai7.global-editorial-memory/2', actionId: randomUUID(), signalIds: [signal.signalId],
    applicability: { kind: 'book', bookId: book.bookId }, title: '仅在来源图书中参考。', editorialDimension: 'typos-and-usage', confidence: 0.5 }));
  expect(() => govern([local], 'correct', '不能改为本社适用。')).toThrow();
  expect(current(local.itemId).applicability).toEqual({ kind: 'book', bookId: book.bookId });
  const house = accept(make(create([signals[0]!.signalId], '独立本社记忆。')));
  expect(() => govern([local, house], 'merge', '不能合并并提升范围。')).toThrow();
  const count = inspect().items.length;
  const input = create([signals[0]!.signalId], '不能猜测另一个编辑类别。');
  expect(() => subject.createEditorialMemory({ ...input, editorialDimension: 'style-and-format' })).toThrow();
  expect(inspect().items).toHaveLength(count);
  const ledger = new HouseReviewPreferenceLedger(db);
  expect(ledger.use('ordinary-production', book.bookId, 'typos-and-usage')!.lines).toContain(local.title);
  expect(ledger.use('ordinary-production', randomUUID(), 'typos-and-usage')!.lines).not.toContain(local.title);
});

it('publishes a whole library past the former 64 lines and 6,000 characters, and no line leaves for another', async () => {
  const { subject, book, signals, make, create, accept, govern, current, seedPreferences } = await sourceDecisions();
  const memory = accept(make(create([signals[0]!.signalId], '合成保留记忆。')));
  const texts = Array.from({ length: 70 }, (_, index) => `合成偏好${index}${'留'.repeat(100)}`);
  seedPreferences(texts);
  const other = subject.inspectLearningMaterial(book.bookId, signals[3]!.source.materialKey);
  subject.decideLearningMaterial({ bookId: book.bookId, materialKey: other.materialKey, materialDigest: other.digest, expectedDecisions: 0, choice: 'book', note: null });
  const whole = subject.inspectHouseReviewPreference().current!;
  expect(whole.legacyBasis!.lines).toHaveLength(2);
  expect(whole.lines.map((line) => line.text)).toEqual(expect.arrayContaining(texts));
  expect(whole.lines.reduce((sum, line) => sum + line.text.length, 0)).toBeGreaterThan(6_000);
  expect(whole.lines.some((line) => line.owner?.kind === 'editorial-memory' && line.owner.itemId === memory.itemId)).toBe(true);
  expect(whole.lines.some((line) => line.bookId === book.bookId)).toBe(true);
  govern([current(memory.itemId)], 'supervise', '只记录方向，不加文字。', 'guide');
  const legacy = subject.inspectGlobalAgent().items.find((entry) => entry.kind === 'preference' && entry.categoryId === 'style-and-format')!;
  subject.recordLearningSupervision({ operation: 'supervise', targets: [{ itemId: legacy.itemId, revisionId: legacy.revisionId }], scope: { kind: 'house' },
    categoryId: 'style-and-format', text: '旧版条目也只记录方向。', effect: 'guide' });
  expect(subject.inspectHouseReviewPreference().current!.lines.map((line) => line.text)).toEqual(whole.lines.map((line) => line.text));
  subject.recordLearningSupervision({ operation: 'create', targets: [], scope: { kind: 'house' }, categoryId: 'style-and-format', text: '仍可加入的合成偏好', effect: 'guide' });
  expect(subject.inspectHouseReviewPreference().current!.lines).toHaveLength(whole.lines.length + 1);
});

it('ranks a /2 version\'s legacy lines by their /1 dating, not by array position', async () => {
  const { db, subject, book, signals, make, create, accept, govern, current } = await sourceDecisions();
  const memory = accept(make(create([signals[0]!.signalId], '冻结后仍保持 /2。')));
  govern([current(memory.itemId)], 'supervise', '冻结这条合成记忆。', 'freeze');
  const newer = Array.from({ length: 20 }, (_, index) => `合成新偏好${index + 1}`);
  for (const text of newer) subject.recordLearningSupervision({ operation: 'create', targets: [], scope: { kind: 'house' },
    categoryId: 'typos-and-usage', text, effect: 'guide' });
  const published = subject.inspectHouseReviewPreference().current!;
  expect(published.schema).toBe('ai7.house-review-preference/2');
  expect(published.lines.find((line) => line.owner?.kind === 'legacy-preference' && line.owner.itemId.startsWith('preference:'))!.categoryId).toBe('typos-and-usage');
  // The derived line dates from its older admitting decision, as in /1; the twenty newer editor lines are the request's twenty.
  const used = new HouseReviewPreferenceLedger(db).use('ordinary-production', book.bookId, 'typos-and-usage')!;
  expect([...used.lines].sort()).toEqual([...newer].sort());
});

it('admits another Book\'s memories beside an excluded Book\'s, and restoring it brings every line back without a second accept', async () => {
  const { subject, book, signals, make, create, accept, current, govern, sourceBook, seedActiveMemories } = await sourceDecisions();
  const fromA = seedActiveMemories(Array.from({ length: 60 }, (_, index) => create([signals[0]!.signalId], `合成甲${index}`)));
  subject.changeEditorialLearning({ kind: 'book', bookId: book.bookId, excluded: true, expectedEntries: 0 });
  const other = await sourceBook('合成第二来源');
  const fromB = (title: string): CreateEditorialMemoryInput => ({ schema: 'ai7.global-editorial-memory/2', actionId: randomUUID(),
    signalIds: [other.signals[0]!.signalId], applicability: { kind: 'house' }, title, editorialDimension: 'typos-and-usage', confidence: 0.6 });
  const b = Array.from({ length: 9 }, (_, index) => accept(make(fromB(`合成乙${index}`))));
  const memoryLines = () => subject.inspectHouseReviewPreference().current!.lines.filter((line) => line.owner?.kind === 'editorial-memory');
  // Sixty-nine are active and only the admitted Book's nine are published; the excluded Book's hold nothing back.
  expect(memoryLines().map((line) => line.text).sort()).toEqual(b.map((memory) => memory.title).sort());
  govern([b[0]!, b[1]!], 'merge', '合成乙合并');
  govern([b[2]!], 'supervise', '冻结一条合成记忆。', 'freeze');
  const stop = current(b[3]!.itemId);
  subject.deactivateEditorialMemory({ itemId: stop.itemId, expectedVersionId: stop.versionId, actionId: randomUUID() });
  expect(memoryLines()).toHaveLength(6);
  subject.changeEditorialLearning({ kind: 'book', bookId: book.bookId, excluded: false, expectedEntries: 1 });
  expect(memoryLines()).toHaveLength(66);
  for (const memory of fromA) expect(current(memory.itemId).versionId).toBe(memory.versionId);
  expect(fromA.every((memory) => memoryLines().some((line) => line.owner?.itemId === memory.itemId))).toBe(true);
});

it('returns a legacy correction whose source was excluded beside sixty-five memories, and freezing it takes out that line alone', async () => {
  const { subject, book, signals, explicit, create, seedActiveMemories } = await sourceDecisions();
  const legacyItem = () => subject.inspectGlobalAgent().items.find((entry) => entry.kind === 'preference' && entry.categoryId === 'typos-and-usage')!;
  const item = legacyItem();
  subject.recordLearningSupervision({ operation: 'correct', targets: [{ itemId: item.itemId, revisionId: item.revisionId }], scope: { kind: 'house' },
    categoryId: 'typos-and-usage', text: '合成更正的旧版偏好', effect: 'guide' });
  const texts = () => subject.inspectHouseReviewPreference().current!.lines.map((line) => line.text);
  const decide = (choice: 'excluded' | 'house') => { const material = subject.inspectLearningMaterial(book.bookId, explicit.source.materialKey);
    subject.decideLearningMaterial({ bookId: book.bookId, materialKey: material.materialKey, materialDigest: material.digest, expectedDecisions: material.decisions, choice, note: null }); };
  decide('excluded');
  const other = signals.find((entry) => entry.signalId !== explicit.signalId)!;
  const memories = seedActiveMemories(Array.from({ length: 65 }, (_, index) => create([other.signalId], `合成记忆${index}`))).map((memory) => memory.title);
  expect(texts()).not.toContain('合成更正的旧版偏好');
  decide('house');
  expect(texts().sort()).toEqual([...memories, '合成更正的旧版偏好'].sort());
  const corrected = legacyItem();
  subject.recordLearningSupervision({ operation: 'supervise', targets: [{ itemId: corrected.itemId, revisionId: corrected.revisionId }], scope: { kind: 'house' },
    categoryId: 'typos-and-usage', text: '冻结更正。', effect: 'freeze' });
  expect(texts().sort()).toEqual([...memories].sort());
});

it('keeps a legacy merge over an excluded derived parent as one line, and its deactivation removes it', async () => {
  const { subject, book, signals, explicit, make, create, accept } = await sourceDecisions();
  const legacy = () => subject.inspectGlobalAgent().items.filter((entry) => entry.kind === 'preference' && entry.categoryId === 'typos-and-usage' && entry.state === 'active');
  subject.recordLearningSupervision({ operation: 'create', targets: [], scope: { kind: 'house' }, categoryId: 'typos-and-usage', text: '合'.repeat(40), effect: 'guide' });
  const parents = legacy();
  expect(parents).toHaveLength(2);
  subject.recordLearningSupervision({ operation: 'merge', targets: parents.map(({ itemId, revisionId }) => ({ itemId, revisionId })), scope: { kind: 'house' },
    categoryId: 'typos-and-usage', text: '并'.repeat(100), effect: 'guide' });
  const decide = (choice: 'excluded' | 'house') => { const material = subject.inspectLearningMaterial(book.bookId, explicit.source.materialKey);
    subject.decideLearningMaterial({ bookId: book.bookId, materialKey: material.materialKey, materialDigest: material.digest, expectedDecisions: material.decisions, choice, note: null }); };
  const texts = () => subject.inspectHouseReviewPreference().current!.lines.filter((line) => line.categoryId === 'typos-and-usage').map((line) => line.text).sort();
  decide('excluded');
  expect(legacy()).toEqual([]);
  const other = signals.find((entry) => entry.signalId !== explicit.signalId)!;
  accept(make(create([other.signalId], '乙'.repeat(100))));
  decide('house');
  expect(texts()).toEqual(['并'.repeat(100), '乙'.repeat(100)].sort());
  const merged = legacy()[0]!;
  subject.recordLearningSupervision({ operation: 'deactivate', targets: [{ itemId: merged.itemId, revisionId: merged.revisionId }], scope: { kind: 'house' },
    categoryId: 'typos-and-usage', text: '', effect: 'guide' });
  expect(texts()).toEqual(['乙'.repeat(100)]);
});
