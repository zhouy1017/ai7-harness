import { randomUUID } from 'node:crypto';
import { cpSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ManuscriptApplyStore } from '../../src/service/manuscript-apply.js';
import { HISTORY_BATCH } from '../../src/service/manuscript/bounded-kernel.js';
import { EditorialStore } from '../../src/service/store.js';
import { graphemesOf } from '../../src/shared/mark-anchor.js';
import { writeSyntheticDocx } from '../support/synthetic-docx.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';

let roots: ServiceTestRoots;
let store: EditorialStore;
let manuscriptId: string;
let branchId: string;
const window = () => store.getManuscriptWindow(manuscriptId, branchId, null);
const undo = () => store.undoManuscript(manuscriptId, branchId, window().workingDigest);
const redo = () => store.redoManuscript(manuscriptId, branchId, window().workingDigest);
const card = (id: string) => store.getEditorialMarkCard(manuscriptId, branchId, id);

beforeEach(async () => {
  roots = await createSeededServiceTestRoots();
  store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
});

async function importBook(texts = ['甲旧乙旧丙', '丁旧戊']) {
  const path = join(roots.inputRoot, 'synthetic.docx');
  await writeSyntheticDocx(path, { paragraphs: texts.map(text => ({ text })) });
  const draft = await store.stageSelectedManuscript(randomUUID(), path);
  const review = store.prepareNewBookReview(draft.draftId, draft.draftVersion,
    { kind: 'new-book', choiceId: 'new-book', confirmedTitle: '合成测试' }, false);
  const commitId = randomUUID();
  ({ manuscriptId, branchId } = await store.commitNewBookImport({ draftId: draft.draftId, expectedDraftVersion: review.draftVersion,
    reviewDigest: review.reviewDigest!, commitId }));
  await store.acknowledgeImportCompletion(commitId);
}

afterEach(async () => {
  vi.restoreAllMocks();
  store.markCleanShutdown();
  store.close();
  await roots.dispose();
});

function preview(replacement = '新文') {
  const { searchId } = store.createSearch(manuscriptId, branchId, '旧');
  while (!store.advanceSearch(searchId).done) { /* search */ }
  const { previewId } = store.prepareReplacement(searchId, replacement, []);
  while (!store.advanceReplacementWork(previewId).done) { /* prepare */ }
  store.freezeReplacement(previewId, []);
  while (!store.advanceReplacementWork(previewId).done) { /* validate */ }
  return previewId;
}

const replace = () => store.commitReplacementRevisions({ previewId: preview(), windowStartBlockId: window().blocks[0]!.blockId });

function annotate(at: number, index = 0) {
  const initial = window();
  const block = initial.blocks[index]!;
  return store.createEditorialMark({ manuscriptId, branchId, clientMarkId: randomUUID(),
    blockId: block.blockId, windowStartBlockId: block.blockId, baseBlockDigest: block.digest, baseRevisionId: initial.revisionId,
    expectedJournalSequence: initial.journalSequence, fromGrapheme: at, toGrapheme: at + 1, selectedText: graphemesOf(block.text)[at]!,
    kind: 'annotation', body: '说明', proposedText: null, rationale: null, highlightColor: null }).markId;
}

it('binds one retried save to its original evidence and rejects changed input under that identity', async () => {
  await importBook();
  const before = window();
  const block = before.blocks[0]!;
  const input = { manuscriptId, branchId, clientEditId: randomUUID(), baseRevisionId: before.revisionId,
    windowStartBlockId: block.blockId, blockId: block.blockId, baseBlockDigest: block.digest, expectedJournalSequence: before.journalSequence,
    fromGrapheme: 2, toGrapheme: 3, insertText: '合成' };
  const saved = store.flushJournalEdit(input);
  expect(saved.window.blocks[0]!.text).toBe('甲旧合成旧丙');
  expect(store.flushJournalEdit(input).sequence).toBe(saved.sequence);
  expect(() => store.flushJournalEdit({ ...input, insertText: '改' })).toThrow(expect.objectContaining({ code: 'IDEMPOTENCY_CONFLICT' }));
  const signals = store.inspectEditorialLearning({ signalOffset: 0, itemOffset: 0 }).signals;
  expect(signals).toHaveLength(1);
  const source = () => store.inspectManualLearningSource(signals[0]!.signalId);
  expect(source().members).toMatchObject([{ beforeText: block.text, afterText: saved.window.blocks[0]!.text }]);
  undo();
  expect(source().history.lastAction.kind).toBe('undo');
  redo();
  expect(source().history.lastAction.kind).toBe('redo');
  expect(window().blocks[0]!.digest).toBe(saved.resultingBlockDigest);
});

it('keeps the last member after a full command evidence batch in a manual replacement', async () => {
  const texts = Array.from({ length: HISTORY_BATCH + 1 }, (_, i) => '旧' + i);
  await importBook(texts);
  const result = store.commitReplacement(preview());
  expect(result.committedCount).toBe(texts.length);
  const signal = store.inspectEditorialLearning({ signalOffset: 0, itemOffset: 0 }).signals[0]!;
  const source = store.inspectManualLearningSource(signal.signalId);
  expect(source.memberCount).toBe(texts.length);
  expect(source.members.map(m => m.beforeText)).toEqual(texts);
  expect(source.members.map(m => m.afterText)).toEqual(texts.map(text => text.replace('旧', '新文')));
});

it('keeps moved and stationary annotations and both generations of cards across restart and one-step undo/redo', async () => {
  await importBook();
  const block = window().blocks[0]!;
  const ids = [annotate(0), annotate(2), annotate(4)];
  const check = (replaced: boolean) => {
    const view = window();
    expect(view.blocks.map(b => b.text)).toEqual(replaced ? ['甲新文乙新文丙', '丁新文戊'] : ['甲旧乙旧丙', '丁旧戊']);
    ids.forEach((id, i) => {
      const from = i * (replaced ? 3 : 2);
      const anchor = { blockId: block.blockId, fromGrapheme: from, toGrapheme: from + 1, anchorState: 'exact' };
      expect(view.marks.find(m => m.markId === id)).toMatchObject(anchor);
      expect(card(id)).toMatchObject({ ...anchor, pinnedText: block.text[2 * i], source: { kind: 'editor' } });
    });
  };
  const earlier = replace();
  undo();
  const latest = replace();
  expect(new Set([...earlier.markIds, ...latest.markIds]).size).toBe(6);
  store.markCleanShutdown();
  store.close();
  store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  expect(window()).toMatchObject({ workingDigest: latest.workingDigest, journalSequence: latest.journalSequence });
  check(true);
  expect(undo()).toMatchObject({ blocked: false, canRedo: true, canUndo: false });
  check(false);
  for (const id of [...earlier.markIds, ...latest.markIds]) expect(card(id)).toMatchObject({ status: 'open', anchorState: 'exact', pinnedText: '旧' });
  expect(redo()).toMatchObject({ blocked: false, canRedo: false });
  check(true);
  for (const id of latest.markIds) expect(card(id)).toMatchObject({ status: 'applied', anchorState: 'exact', pinnedText: '新文' });
  for (const id of earlier.markIds) expect(card(id).status).toBe('open');
});

it('changes anchor state without moving the range and keeps the saved revision intact when undoing', async () => {
  await importBook();
  const markId = annotate(1);
  const { bookId, blocks, revisionId } = window();
  const batch = store.commitReplacementRevisions({ previewId: preview('新'), windowStartBlockId: blocks[0]!.blockId });
  const saved = await store.saveMilestone(manuscriptId, branchId, '合成版本', 'stage-archive', null, '');
  expect(saved.revisionId).not.toBe(revisionId);
  expect(card(markId)).toMatchObject({ fromGrapheme: 1, toGrapheme: 2, anchorState: 'drifted' });
  const result = undo();
  expect(result).toMatchObject({ blocked: false, revisionId: saved.revisionId });
  expect(window()).toMatchObject({ journalSequence: result.journalSequence, workingDigest: result.workingDigest });
  expect(window().blocks[0]!.text).toBe(blocks[0]!.text);
  expect(card(markId)).toMatchObject({ blockId: blocks[0]!.blockId, fromGrapheme: 1, toGrapheme: 2, anchorState: 'exact' });
  const version = store.viewBookVersion({ bookId, manuscriptId, branchId, revisionId: saved.revisionId, cursor: null });
  expect(version.blocks[0]!.text).toBe('甲新乙新丙');
  expect(redo().blocked).toBe(false);
  expect(card(markId).anchorState).toBe('drifted');
  for (const id of batch.markIds) expect(card(id).status).toBe('applied');
});

it('rolls back both cards and text when applying a later occurrence fails and keeps the preview retryable', async () => {
  await importBook();
  const before = window();
  const input = { previewId: preview(), windowStartBlockId: before.blocks[0]!.blockId };
  const apply = ManuscriptApplyStore.prototype.apply;
  const fault = vi.spyOn(ManuscriptApplyStore.prototype, 'apply')
    .mockImplementationOnce(apply)
    .mockImplementationOnce(() => { throw new Error('second occurrence failed'); });
  expect(() => store.commitReplacementRevisions(input)).toThrow('second occurrence failed');
  fault.mockRestore();
  expect(window()).toEqual(before);
  expect(store.inspectEditorHistory(manuscriptId, branchId).undo).toBeNull();
  expect(store.commitReplacementRevisions(input).replaced).toBe(3);
});

it('rolls back every reversal on a mid-step failure and leaves the step retryable', async () => {
  await importBook();
  const batch = replace();
  const before = window();
  const reverse = ManuscriptApplyStore.prototype.reverseForStep;
  const fault = vi.spyOn(ManuscriptApplyStore.prototype, 'reverseForStep')
    .mockImplementationOnce(reverse)
    .mockImplementationOnce(() => { throw new Error('second reversal failed'); });
  expect(undo).toThrow('second reversal failed');
  fault.mockRestore();
  expect(window()).toEqual(before);
  for (const id of batch.markIds) expect(card(id).status).toBe('applied');
  expect(undo()).toMatchObject({ blocked: false, canRedo: true });
  expect(window().blocks.map(b => b.text)).toEqual(['甲旧乙旧丙', '丁旧戊']);
});

it('keeps one fallback point per undone step and one structure check per connection, however many places the step holds', async () => {
  await importBook(['甲旧乙旧丙', ...Array.from({ length: 20 }, (_, i) => i + '旧')]);
  // Each extra point keeps its own copy of every page it touches, and each extra check reads the whole schema again.
  const count = (action: () => unknown) => {
    const exec = vi.spyOn(DatabaseSync.prototype, 'exec');
    const all = vi.spyOn(StatementSync.prototype, 'all');
    action();
    const points = exec.mock.calls.filter(([sql]) => sql.startsWith('SAVEPOINT')).length;
    const checks = all.mock.contexts.filter(statement => (statement as StatementSync).sourceSQL.includes('review_ledger*')).length;
    vi.restoreAllMocks();
    return { points, checks };
  };
  let replaced = 0;
  expect(count(() => { replaced = replace().replaced; }).checks).toBe(1);
  expect(replaced).toBe(22);
  expect(count(undo).points).toBe(1);
  expect(count(redo)).toEqual({ points: 1, checks: 0 });
});

it.each([1, 2, 3])('matches every earlier text and annotation through a random run of edits, undo, redo and restarts (%i)', async (seed) => {
  let state = seed * 7919;
  const random = (limit: number) => { state = (state * 48271) % 2147483647; return state % limit; };
  let fresh = 0x4e00;
  const letters = (length: number) => Array.from({ length }, () => String.fromCodePoint(fresh++)).join('');
  await importBook(Array.from({ length: 5 }, () => letters(4) + '旧' + letters(4) + '旧' + letters(4)));
  const ids: string[] = [];
  const read = () => ({ texts: window().blocks.map(block => block.text), marks: new Map(ids.map(id => [id, card(id)])) });
  // The states a step leads between. A mark placed later belongs to the state it was placed in.
  const states = [read()];
  const lost = new Set<string>();
  let at = 0;
  const matches = (expected: ReturnType<typeof read>) => {
    const now = read();
    expect(now.texts).toEqual(expected.texts);
    for (const [id, was] of expected.marks) {
      const is = now.marks.get(id)!;
      expect(is).toMatchObject({ kind: was.kind, source: was.source, blockId: was.blockId });
      // A mark whose words were taken away may stay marked as changed once neighbouring steps moved them. It never points elsewhere.
      if (was.anchorState === 'exact' && (is.anchorState === 'exact' || !lost.has(id))) {
        expect(is).toMatchObject({ anchorState: 'exact', fromGrapheme: was.fromGrapheme, toGrapheme: was.toGrapheme });
      }
    }
    for (const [id, mark] of now.marks) if (mark.anchorState !== 'exact') lost.add(id);
    else {
      const block = window().blocks.find(item => item.blockId === mark.blockId)!;
      expect(graphemesOf(block.text).slice(mark.fromGrapheme, mark.toGrapheme).join('')).toBe(mark.pinnedText);
    }
  };
  const stepped = () => { states.length = ++at; states.push(read()); matches(states[at]!); };
  for (let i = 0; i < 70; i++) {
    const choice = random(10);
    const view = window();
    const index = random(view.blocks.length);
    const block = view.blocks[index]!;
    if (choice < 2) {
      ids.push(annotate(random(block.text.length), index));
      states[at] = read();
    } else if (choice < 5) {
      const from = random(block.text.length);
      store.flushJournalEdit({ manuscriptId, branchId, clientEditId: randomUUID(), baseRevisionId: view.revisionId,
        windowStartBlockId: view.blocks[0]!.blockId, blockId: block.blockId, baseBlockDigest: block.digest, expectedJournalSequence: view.journalSequence,
        fromGrapheme: from, toGrapheme: Math.min(from + random(3), block.text.length), insertText: letters(1 + random(2)) });
      stepped();
    } else if (choice === 5 && view.blocks.some(item => item.text.includes('旧'))) {
      const { markIds } = store.commitReplacementRevisions({ previewId: preview(letters(1 + random(2)) + (random(2) ? '旧' : '')), windowStartBlockId: view.blocks[0]!.blockId });
      ids.push(...markIds);
      stepped();
    } else if (choice < 8) {
      if (at === 0) continue;
      expect(undo().blocked).toBe(false);
      matches(states[--at]!);
    } else if (choice === 8) {
      if (at === states.length - 1) continue;
      expect(redo().blocked).toBe(false);
      matches(states[++at]!);
    } else {
      store.markCleanShutdown();
      store.close();
      store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
      matches(states[at]!);
    }
  }
  while (at > 0) { undo(); matches(states[--at]!); }
  while (at < states.length - 1) { redo(); matches(states[++at]!); }
});

it.each(['replacement', 'undo'] as const)('reopens on the whole state before a %s that was cut off half way', async (action) => {
  await importBook();
  const ids = [annotate(0), annotate(2), annotate(4)];
  if (action === 'undo') replace();
  const before = window();
  const cards = ids.map(card);
  const cut = join(roots.inputRoot, 'cut');
  const method = action === 'undo' ? 'reverseForStep' : 'apply';
  const original = ManuscriptApplyStore.prototype[method] as (...args: unknown[]) => unknown;
  let calls = 0;
  vi.spyOn(ManuscriptApplyStore.prototype, method).mockImplementation(function (this: ManuscriptApplyStore, ...args: unknown[]) {
    // What a process that stops here leaves on disk: the files as they are, two of the three places written.
    if (++calls === 3) cpSync(roots.dataRoot, cut, { recursive: true, filter: path => !path.endsWith('-shm') });
    return original.apply(this, args) as never;
  });
  if (action === 'undo') undo(); else replace();
  vi.restoreAllMocks();
  expect(calls).toBe(3);
  expect(window().workingDigest).not.toBe(before.workingDigest);
  store.markCleanShutdown();
  store.close();
  store = await EditorialStore.open(cut, roots.codeRoot);
  expect(window()).toMatchObject({ blocks: before.blocks, journalSequence: before.journalSequence, workingDigest: before.workingDigest });
  expect(ids.map(card)).toEqual(cards);
  expect(store.inspectEditorHistory(manuscriptId, branchId).undo?.kind ?? null).toBe(action === 'undo' ? 'replace-all' : null);
});
