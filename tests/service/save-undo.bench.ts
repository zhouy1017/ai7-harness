import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { EditorialStore } from '../../src/service/store.js';
import { buildSyntheticDocx } from '../support/synthetic-docx.js';
import { createServiceTestRoots } from '../support/temp-data-root.js';

const mode = process.argv[2]!;
assert.ok(['save', 'long', 'repeated', 'unrelated', 'move', 'version', 'away'].includes(mode), 'Choose one measurement group');
const hits = 64;
const rounds = mode === 'repeated' || mode === 'unrelated' ? 15 : 3;
const target = '甲乙丙';
const other = '丁戊己';
const replacement = '庚辛壬癸';
const offset = 48;
const length = mode === 'long' ? 192 : 96;
const paragraphs = Array.from({ length: 184320 / length }, (_, i) => ({
  text: '前'.repeat(offset) + (i < hits ? target : i >= 256 && i < 256 + hits ? other : '空空空') + '后'.repeat(length - offset - 3),
}));

const trace = channel('save-undo');
function timed<T>(samples: number[], name: string, action: () => T): T {
  trace.publish(name);
  const start = performance.now();
  const result = action();
  samples.push(Number((performance.now() - start).toFixed(2)));
  trace.publish(null);
  return result;
}

async function measure() {
  const roots = await createServiceTestRoots();
  let store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  try {
    const path = join(roots.inputRoot, 'synthetic.docx');
    await writeFile(path, buildSyntheticDocx({ paragraphs, coreTitle: '合成测试' }));
    const staged = await store.stageSelectedManuscript(randomUUID(), path);
    const review = store.prepareNewBookReview(staged.draftId, staged.draftVersion,
      { kind: 'new-book', choiceId: 'new-book', confirmedTitle: staged.titleSuggestion.value }, false);
    const commitId = randomUUID();
    const { manuscriptId, branchId } = await store.commitNewBookImport({
      draftId: staged.draftId, expectedDraftVersion: review.draftVersion, reviewDigest: review.reviewDigest!, commitId,
    });
    await store.acknowledgeImportCompletion(commitId);
    const window = () => store.getManuscriptWindow(manuscriptId, branchId, null);
    const first = window();
    const windowStartBlockId = first.blocks[0]!.blockId;
    assert.equal(first.position.totalCharacters, 184320);
    if (mode === 'save' || mode === 'long') {
      // Make the first milestone a new revision too, so the first cold read cannot use the imported revision.
      store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId, branchId, baseRevisionId: first.revisionId,
        blockId: windowStartBlockId, windowStartBlockId, baseBlockDigest: first.blocks[0]!.digest, expectedJournalSequence: first.journalSequence,
        fromGrapheme: offset + 5, toGrapheme: offset + 6, insertText: '初' });
      const saves: number[] = [];
      const reads: number[] = [];
      let revision = first.revisionId;
      for (let j = 0; j < 3; j++) {
        const milestone = await store.saveMilestone(manuscriptId, branchId, '合成' + j, 'stage-archive', null, '');
        assert.notEqual(milestone.revisionId, revision);
        revision = milestone.revisionId;
        store.markCleanShutdown();
        store.close();
        store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
        let now = timed(reads, 'cold', window);
        assert.equal(now.revisionId, milestone.revisionId);
        for (let i = 0; i < 12; i++) {
          const block = now.blocks[0]!;
          const insertText = i % 2 ? '甲' : '改';
          const input = { clientEditId: randomUUID(), manuscriptId, branchId, baseRevisionId: now.revisionId,
            blockId: block.blockId, windowStartBlockId, baseBlockDigest: block.digest, expectedJournalSequence: now.journalSequence,
            fromGrapheme: offset, toGrapheme: offset + 1, insertText };
          const ack = timed(saves, i ? 'save' : 'first', () => store.flushJournalEdit(input));
          assert.equal(ack.sequence, now.journalSequence + 1);
          now = ack.window;
          assert.equal(now.blocks[0]!.text[offset], insertText);
        }
      }
      console.info(JSON.stringify({ mode, length, reads, saves, peakMiB: process.resourceUsage().maxRSS / 1024 }));
      return;
    }
    function search(query: string) {
      const { searchId } = store.createSearch(manuscriptId, branchId, query);
      let progress = store.advanceSearch(searchId);
      while (!progress.done) progress = store.advanceSearch(searchId);
      assert.equal(progress.summary.totalMatches, hits);
      assert.equal(progress.totalBlocks, paragraphs.length);
      return searchId;
    }
    const commits: number[] = [];
    const undos: number[] = [];
    if (mode === 'move' || mode === 'version' || mode === 'away') {
      const from = mode === 'move' ? 64 : 20;
      let cursor: string | null = null;
      let count = 0;
      do {
        const page = store.getManuscriptWindow(manuscriptId, branchId, cursor);
        for (const block of page.blocks) {
          if (!block.text.includes(mode === 'away' ? other : target) || block.position <= count) continue;
          for (let n = 0; n < 12; n++) {
            store.createEditorialMark({ clientMarkId: randomUUID(), manuscriptId, branchId, baseRevisionId: page.revisionId,
              blockId: block.blockId, windowStartBlockId: page.blocks[0]!.blockId, baseBlockDigest: block.digest, expectedJournalSequence: page.journalSequence,
              fromGrapheme: from + n, toGrapheme: from + n + 1, selectedText: block.text[from + n]!, kind: 'annotation', highlightColor: null,
              body: '批注', proposedText: null, rationale: null });
          }
          count = block.position;
        }
        cursor = page.nextCursor;
      } while (cursor && count < (mode === 'away' ? 256 : 0) + hits);
      assert.equal(count, (mode === 'away' ? 256 : 0) + hits);
    }
    for (let i = 0; i < rounds; i++) {
      const query = mode === 'unrelated' && i < 12 ? other : target;
      const phase = i >= rounds - 3 ? 'late' : i < 3 ? 'early' : '';
      const { previewId } = store.prepareReplacement(search(query), replacement, []);
      while (!store.advanceReplacementWork(previewId).done) { /* prepare */ }
      store.freezeReplacement(previewId, []);
      while (!store.advanceReplacementWork(previewId).done) { /* validate */ }
      const applied = timed(commits, phase && 'apply-' + phase, () => store.commitReplacementRevisions({ previewId, windowStartBlockId }));
      assert.equal(applied.replaced, hits);
      assert.equal(new Set(applied.markIds).size, hits);
      const undone = timed(undos, phase && 'undo-' + phase, () => store.undoManuscript(manuscriptId, branchId, applied.workingDigest));
      assert.ok(!undone.blocked && undone.canRedo);
      assert.equal(window().workingDigest, undone.workingDigest);
    }
    search(target);
    console.info(JSON.stringify({ mode, hits, commits, undos, peakMiB: process.resourceUsage().maxRSS / 1024 }));
  } finally {
    store.markCleanShutdown();
    store.close();
    await roots.dispose();
  }
}

await measure();
