import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import { writeFile } from 'node:fs/promises';
import { cpus } from 'node:os';
import { join } from 'node:path';
import { EditorialStore } from '../../src/service/store.js';
import { buildSyntheticDocx } from '../support/synthetic-docx.js';
import { createServiceTestRoots } from '../support/temp-data-root.js';

const mode = process.argv[2]!;
assert.ok(['save', 'long', 'repeated', 'unrelated', 'move', 'version', 'away', 'huge', 'dense', 'across'].includes(mode), 'Choose one measurement group');
const hits = 64;
const rounds = mode === 'save' || mode === 'long' ? 0 : ['move', 'version', 'away'].includes(mode) ? 3 : 15;
const target = '甲乙丙';
const other = '丁戊己';
const replacement = '庚辛壬癸';
// huge: 46000 short paragraphs. The others hold 184320 characters.
const length = mode === 'long' ? 192 : mode === 'huge' ? 40 : 96;
const count = mode === 'huge' ? 46000 : 184320 / length;
const offset = mode === 'huge' ? 16 : 48;
const paragraphs = Array.from({ length: count }, (_, i) => ({
  text: '前'.repeat(offset) + (i < hits ? target : i >= 256 && i < 256 + hits ? other : '空空空') + '后'.repeat(length - offset - 3),
}));
const span = (from: number, size: number) => Array.from({ length: size }, (_, i) => from + i);
// Live annotations: which zero-based paragraphs hold them, and the character each one stands on. dense puts 48 in each edited
// paragraph, half of them behind the edit. across spreads the same 3072 over 768 paragraphs the edits never touch.
const annotations: { first: number; blocks: number; at: number[] } | undefined = {
  move: { first: 0, blocks: hits, at: span(64, 12) },
  version: { first: 0, blocks: hits, at: span(20, 12) },
  away: { first: 256, blocks: hits, at: span(20, 12) },
  dense: { first: 0, blocks: hits, at: [...span(20, 24), ...span(64, 24)] },
  across: { first: 512, blocks: 768, at: span(20, 4) },
}[mode];

const trace = channel('save-undo');
function timed<T>(samples: number[], name: string, action: () => T): T {
  trace.publish(name);
  const start = performance.now();
  const result = action();
  samples.push(Number((performance.now() - start).toFixed(2)));
  trace.publish(null);
  return result;
}

function busy() {
  const times = cpus().map(cpu => cpu.times);
  const idle = times.reduce((sum, t) => sum + t.idle, 0);
  return { idle, total: times.reduce((sum, t) => sum + t.user + t.nice + t.sys + t.irq + t.idle, 0) };
}

async function measure() {
  const began = busy();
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
    assert.equal(first.position.totalCharacters, count * length);

    if (annotations) {
      let cursor: string | null = null;
      let reached = annotations.first;
      const last = annotations.first + annotations.blocks;
      do {
        const page = store.getManuscriptWindow(manuscriptId, branchId, cursor);
        for (const block of page.blocks) {
          if (block.position !== reached + 1 || reached === last) continue;
          for (const at of annotations.at) {
            store.createEditorialMark({ clientMarkId: randomUUID(), manuscriptId, branchId, baseRevisionId: page.revisionId,
              blockId: block.blockId, windowStartBlockId: page.blocks[0]!.blockId, baseBlockDigest: block.digest, expectedJournalSequence: page.journalSequence,
              fromGrapheme: at, toGrapheme: at + 1, selectedText: block.text[at]!, kind: 'annotation', highlightColor: null,
              body: '批注', proposedText: null, rationale: null });
          }
          reached = block.position;
        }
        cursor = page.nextCursor;
      } while (cursor && reached < last);
      assert.equal(reached, last);
    }

    function search(query: string) {
      const { searchId } = store.createSearch(manuscriptId, branchId, query);
      let progress = store.advanceSearch(searchId);
      while (!progress.done) progress = store.advanceSearch(searchId);
      assert.equal(progress.summary.totalMatches, hits);
      assert.equal(progress.totalBlocks, count);
      return searchId;
    }
    const commits: number[] = [];
    const undos: number[] = [];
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
    if (rounds) search(target);

    // Typing, then the first window after a restart. Change the text before the first milestone too, so that each cold read
    // meets a revision nothing has read before.
    let now = window();
    const type = (samples: number[], name: string, at: number, insertText: string) => {
      const block = now.blocks[0]!;
      const input = { clientEditId: randomUUID(), manuscriptId, branchId, baseRevisionId: now.revisionId,
        blockId: block.blockId, windowStartBlockId, baseBlockDigest: block.digest, expectedJournalSequence: now.journalSequence,
        fromGrapheme: at, toGrapheme: at + 1, insertText };
      const ack = timed(samples, name, () => store.flushJournalEdit(input));
      assert.equal(ack.sequence, now.journalSequence + 1);
      now = ack.window;
      assert.equal(now.blocks[0]!.text[at], insertText);
    };
    type([], '', offset + 5, '初');
    const saves: number[] = [];
    const reads: number[] = [];
    for (let j = 0; j < 3; j++) {
      const milestone = await store.saveMilestone(manuscriptId, branchId, '合成' + j, 'stage-archive', null, '');
      assert.notEqual(milestone.revisionId, now.revisionId);
      store.markCleanShutdown();
      store.close();
      store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
      now = timed(reads, 'cold', window);
      assert.equal(now.revisionId, milestone.revisionId);
      for (let i = 0; i < 12; i++) type(saves, i ? 'save' : 'first', offset + 6, i % 2 ? '甲' : '改');
    }
    const ended = busy();
    console.info(JSON.stringify({ mode, paragraphs: count, characters: count * length, annotations: annotations ? annotations.blocks * annotations.at.length : 0,
      hits, commits, undos, saves, reads, peakMiB: Math.round(process.resourceUsage().maxRSS / 1024),
      hostBusyPercent: Math.round(100 * (1 - (ended.idle - began.idle) / (ended.total - began.total))) }));
  } finally {
    store.markCleanShutdown();
    store.close();
    await roots.dispose();
  }
}

// A new process runs its first few seconds about a third faster whatever the store holds. With --warm the group runs on a store of
// its own first, so that the last line compares the rounds of one store alone.
if (process.argv.includes('--warm')) await measure();
await measure();
