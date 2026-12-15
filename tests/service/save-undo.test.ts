import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ManuscriptApplyStore } from '../../src/service/manuscript-apply.js';
import { HISTORY_BATCH } from '../../src/service/manuscript/bounded-kernel.js';
import { EditorialStore } from '../../src/service/store.js';
import { writeSyntheticDocx } from '../support/synthetic-docx.js';
import { createServiceTestRoots, type ServiceTestRoots } from '../support/temp-data-root.js';

let roots: ServiceTestRoots;
let store: EditorialStore;
let manuscriptId: string;
let branchId: string;
const window = () => store.getManuscriptWindow(manuscriptId, branchId, null);
const undo = () => store.undoManuscript(manuscriptId, branchId, window().workingDigest);
const redo = () => store.redoManuscript(manuscriptId, branchId, window().workingDigest);
const card = (id: string) => store.getEditorialMarkCard(manuscriptId, branchId, id);

beforeEach(async () => {
  roots = await createServiceTestRoots();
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

function annotate(at: number) {
  const initial = window();
  const block = initial.blocks[0]!;
  return store.createEditorialMark({ manuscriptId, branchId, clientMarkId: randomUUID(),
    blockId: block.blockId, windowStartBlockId: block.blockId, baseBlockDigest: block.digest, baseRevisionId: initial.revisionId,
    expectedJournalSequence: initial.journalSequence, fromGrapheme: at, toGrapheme: at + 1, selectedText: block.text[at]!,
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
