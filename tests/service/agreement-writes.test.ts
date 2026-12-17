import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { applyScopedChanges, type PreparedScopedEdit } from '../../src/service/fast-role/scoped-edit.js';
import { readReviewExceptions, reviewRulingCheck } from '../../src/service/learning/review-constraints.js';
import { ReturnedAgreements } from '../../src/service/returned/agreement.js';
import { graphemesOf } from '../../src/shared/mark-anchor.js';
import type { AgreementRef, LockedAgreement } from '../../src/shared/protocol/returned-agreement.js';
import { refusalCode } from '../support/binding-exceptions.js';
import { seedModelComparison } from '../support/model-comparison-fixture.js';
import { reviewedBook, reviewSeed } from '../support/returned-agreement.js';
import { createServiceTestRoots, type ServiceTestRoots } from '../support/temp-data-root.js';

// What the editor settled with the author holds against every way AI7 writes words into the manuscript (Issue #1935; ADR 0115 §3). The
// review behind these Books was made before any arbitration was recorded, so this is also how an earlier task reads it.
const SETTLED = 'AGREEMENT_SETTLED', ASK = '这处和作者已经谈定。要重新打开吗？';
const terms = { appliesTo: '这一处', exceptions: '' };
const source = { kind: 'communication', channel: 'phone', date: '2026-12-12', reference: '作者来电纪要第三条', words: '这里按原稿保留。' } as const;
let roots: ServiceTestRoots, seed: Awaited<ReturnType<typeof reviewSeed>>, world: Awaited<ReturnType<typeof reviewedBook>>;
let agreements: ReturnedAgreements, lock: LockedAgreement, ref: AgreementRef;
beforeAll(async () => {
  roots = await createServiceTestRoots('ai7-agreement-writes-');
  seed = await reviewSeed(roots);
});
afterAll(async () => { await roots?.dispose(); });
beforeEach(async () => {
  world = await reviewedBook(seed);
  agreements = new ReturnedAgreements(world.db, world.env(world.db));
  ref = (await world.send()).refs[0]!;
  agreements.recordAgreement({ ref, action: 'propose', expectedRevision: 0, clientCommandId: randomUUID(), ...terms });
  agreements.recordAgreement({ ref, action: 'retain', expectedRevision: 1, clientCommandId: randomUUID(), ...terms, source });
  lock = agreements.listLockedAgreements(ref.scope)[0]!;
});
afterEach(async () => { await world?.close(); });

const anchor = () => lock.members[0]!.anchor;
const block = (blockId: string) => {
  const view = world.store.getManuscriptWindowAt(seed.book.manuscriptId, seed.book.branchId, { kind: 'block', blockId });
  return { view, at: view.blocks.find((entry) => entry.blockId === blockId)! };
};
const words = (blockId = anchor().blockId): string => block(blockId).at.text;
const binding = (blockId: string) => ({ manuscriptId: seed.book.manuscriptId, branchId: seed.book.branchId, windowStartBlockId: blockId });
function suggest(blockId: string, fromGrapheme: number, toGrapheme: number): string {
  const { view, at } = block(blockId);
  return world.store.createEditorialMark({ ...binding(view.blocks[0]!.blockId), clientMarkId: randomUUID(), baseRevisionId: view.revisionId, expectedJournalSequence: view.journalSequence,
    blockId, baseBlockDigest: at.digest, fromGrapheme, toGrapheme, selectedText: graphemesOf(at.text).slice(fromGrapheme, toGrapheme).join(''),
    kind: 'change-suggestion', highlightColor: null, body: '', proposedText: '合成改写', rationale: '合成依据' }).markId;
}
const apply = (blockId: string, markId: string) => () => world.store.applyChangeSuggestion({ ...binding(blockId), markId, clientEffectId: randomUUID(),
  interaction: 'accept-and-apply', editedText: null, reason: null });
/** A paragraph no settled passage touches. */
const elsewhere = (): string => {
  const held = new Set(lock.members.map((member) => member.anchor.blockId));
  return block(anchor().blockId).view.blocks.find((entry) => entry.kind === 'paragraph' && !held.has(entry.blockId) && graphemesOf(entry.text).length > 8)!.blockId;
};
const reopen = () => agreements.recordAgreement({ ref, expectedRevision: 2, clientCommandId: randomUUID(), action: 'reopen', reason: '作者希望再谈一次。' });

it('refuses one suggestion on the settled words until the editor reopens the exchange, and no suggestion beside them', () => {
  const { blockId, fromGrapheme, toGrapheme } = anchor(), before = words(), markId = suggest(blockId, fromGrapheme, toGrapheme);
  expect(refusalCode(apply(blockId, markId))).toBe(SETTLED);
  expect(apply(blockId, markId)).toThrow(ASK);
  expect(words()).toBe(before);
  const free = elsewhere();
  expect(refusalCode(apply(free, suggest(free, 0, 2)))).toBe('accepted');
  reopen();
  expect(refusalCode(apply(blockId, markId))).toBe('accepted');
  expect(words()).not.toBe(before);
});

it('marks what a trial reading proposes over settled words, until the editor reopens the exchange', () => {
  const { blockId } = anchor(), { bookId, runId } = ref.scope;
  const finding = { reviewRunId: runId, findingId: world.store.inspectReviewWorkspace(bookId, runId).run!.findings.find((entry) => entry.blockId === blockId && entry.categoryId === 'read-through')!.findingId };
  seedModelComparison({ dataRoot: world.roots.dataRoot, finding, authoredPassage: anchor().quote, replacement: '合成改写', note: '合成理由' });
  const read = () => world.store.modelComparison.inspect(finding).comparison!;
  expect(read()).toMatchObject({ second: { items: [{ replacement: '合成改写', touchesKept: ASK }] }, usable: [] });
  reopen();
  expect(read().second.items[0]!.touchesKept).toBeNull();
});

it('writes nothing of a batch that holds one settled place', () => {
  const { blockId, fromGrapheme, toGrapheme } = anchor(), free = elsewhere(), before = [words(), words(free)];
  const markIds = [suggest(free, 0, 2), suggest(blockId, fromGrapheme, toGrapheme)];
  expect(refusalCode(() => world.store.applyChangeSuggestionBatch({ ...binding(free), markIds, clientEffectId: randomUUID() }))).toBe(SETTLED);
  expect([words(), words(free)]).toEqual(before);
});

it('tells a mechanical batch to leave the settled place alone and to ask', () => {
  const { blockId, fromGrapheme, toGrapheme } = anchor();
  const read = () => readReviewExceptions(world.db, { bookId: ref.scope.bookId, branchId: seed.book.branchId, manuscriptRevisionId: ref.scope.revisionId, blockId, fromGrapheme, toGrapheme, replacement: '，', categoryId: 'punctuation' });
  const held = read();
  expect(held).toMatchObject({ reason: ASK, note: { outcome: 'ask-reopen', agreement: { exportId: ref.exportId, threadId: ref.threadId } } });
  reopen();
  expect(read().reason).toBeNull();
  // A batch previewed while the place was settled cannot be confirmed under that preview.
  expect(read().digest).not.toBe(held.digest);
});

it('replaces no occurrence while one of them is settled, and the rest of the same search once that one is left out', () => {
  const query = anchor().quote, before = words(), { store } = world, { manuscriptId, branchId } = seed.book;
  // The same words typed at another place, so that one occurrence is free.
  const free = elsewhere(); world.edit(free, `合成${query}`);
  const { searchId } = store.createSearch(manuscriptId, branchId, query);
  while (!store.advanceSearch(searchId).done) { /* bounded search */ }
  const replace = (excluded: readonly string[]) => {
    const { previewId } = store.prepareReplacement(searchId, '合成替换', excluded);
    while (!store.advanceReplacementWork(previewId).done) { /* prepare */ }
    store.freezeReplacement(previewId, excluded);
    while (!store.advanceReplacementWork(previewId).done) { /* validate */ }
    return { previewId, commit: () => store.commitReplacementRevisions({ previewId, windowStartBlockId: blockId }) };
  };
  const { blockId } = anchor(), refused = replace([]);
  expect(refusalCode(refused.commit)).toBe(SETTLED);
  expect([words(), words(free)]).toEqual([before, `合成${query}`]);
  // The same search still stands: the editor leaves the settled place out and replaces the rest.
  store.dismissReplacementPreview(refused.previewId);
  const settled = store.getSearchResults(searchId, null).results.filter((match) => match.blockId === blockId).map(({ matchId }) => matchId);
  expect(refusalCode(replace(settled).commit)).toBe('accepted');
  expect([words(), words(free)]).toEqual([before, '合成合成替换']);
});

it('leaves an AI edit of the settled words as a suggestion and says why', () => {
  const { blockId, fromGrapheme, toGrapheme, quote } = anchor(), before = words(), { at } = block(blockId);
  const { manuscriptId, branchId } = seed.book;
  const prepared = { manuscriptId, branchId, windowStartBlockId: blockId, requestId: randomUUID(), totalBlocks: 1, message: { instruction: '改得简洁些。' },
    locksDigest: world.store.scopedEditWorkingBlocks(manuscriptId, branchId, { kind: 'blocks', blockIds: [blockId] }).locksDigest,
    targets: [{ id: 'T1', blockId, blockDigest: at.digest, fromGrapheme, toGrapheme, original: quote }] } as unknown as PreparedScopedEdit;
  const result = applyScopedChanges(world.store, prepared, [{ id: 'T1', text: '合成改写' }], { route: 'fixture', model: 'fixture' } as never, 0, 0);
  expect(result).toMatchObject({ state: 'failed', markIds: [], heldMarkIds: [expect.any(String)] });
  expect(result.label).toBe('没有写入：有 1 处和作者已经谈定。AI 的改法留在批注栏，等你决定。');
  expect(words()).toBe(before);
  expect(world.store.getEditorialMarkCard(manuscriptId, branchId, result.heldMarkIds![0]!).status).toBe('open');
});

it('writes the rest of an AI edit where one of its places is settled', () => {
  const { blockId, fromGrapheme, toGrapheme, quote } = anchor(), free = elsewhere(), before = words(), { manuscriptId, branchId } = seed.book;
  const target = (id: string, at: string, from: number, to: number, original: string) => ({ id, blockId: at, blockDigest: block(at).at.digest, fromGrapheme: from, toGrapheme: to, original });
  const prepared = { manuscriptId, branchId, windowStartBlockId: blockId, requestId: randomUUID(), totalBlocks: 3, message: { instruction: '改得简洁些。' },
    locksDigest: world.store.scopedEditWorkingBlocks(manuscriptId, branchId, { kind: 'blocks', blockIds: [blockId, free] }).locksDigest,
    targets: [target('T1', blockId, fromGrapheme, toGrapheme, quote), target('T2', free, 0, 2, graphemesOf(words(free)).slice(0, 2).join(''))] } as unknown as PreparedScopedEdit;
  const result = applyScopedChanges(world.store, prepared, [{ id: 'T1', text: '合成改写' }, { id: 'T2', text: '合成' }], { route: 'fixture', model: 'fixture' } as never, 0, 0);
  expect(result).toMatchObject({ state: 'failed', changedBlockIds: [free], markIds: [expect.any(String)], heldMarkIds: [expect.any(String)], keptBlockCount: 2 });
  expect(result.label).toBe('已应用 1 处修改。另有 1 处和作者已经谈定，没有写入，改法留在批注栏，等你决定。');
  expect([words(), words(free).startsWith('合成')]).toEqual([before, true]);
});

it('lets the editor type over settled words, keeps them settled where they still stand and follows them', () => {
  const { blockId, fromGrapheme, toGrapheme } = anchor(), before = words();
  world.edit(blockId, `合成前插${before}`);
  expect(words()).toBe(`合成前插${before}`);
  expect(refusalCode(apply(blockId, suggest(blockId, 0, 4)))).toBe('accepted');
  expect(refusalCode(apply(blockId, suggest(blockId, fromGrapheme + 4, toGrapheme + 4)))).toBe(SETTLED);
  // Once the settled words themselves are gone, the paragraph stays closed to AI7 until somebody looks.
  world.edit(blockId, '编辑自己重写了这一整段，原话已经不在这里。');
  expect(refusalCode(apply(blockId, suggest(blockId, 0, 4)))).toBe(SETTLED);
});

it('holds a finding of the review already made, with the way to reopen beside it, and lets it go once reopened', () => {
  const { blockId, fromGrapheme, toGrapheme } = anchor();
  const ruling = () => reviewRulingCheck(world.db, ref.scope.runId, 'typos-and-usage')({ blockId, fromGrapheme, toGrapheme, replacement: '合成改写' });
  expect(ruling()).toMatchObject({ reason: ASK, note: { agreement: ref, entries: [{ standing: 'governing', source: '本处决定 · 尊重作者保留',
    text: expect.stringContaining('2026-12-12 电话谈定，依据：作者来电纪要第三条') }] } });
  reopen();
  expect(ruling()?.reason).not.toBe(ASK);
});
