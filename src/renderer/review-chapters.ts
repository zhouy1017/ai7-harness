import type { ChapterAdjustment, ChapterReview } from '../shared/protocol/manuscript-structure.js';
import type { JournalEditInput, ManuscriptWindowProjection } from '../shared/protocol.js';

type ReadyReview = Extract<ChapterReview, { kind: 'ready' }>;
export const STALE_CHAPTERS = '稿件已变化，不能套用这份章节建议。请在正文中核对标题并手动调整。';

/** Use the ordinary style journal. No splitting, moving, renumbering or quotation search. */
export function chapterStyleInput(review: ReadyReview, change: ChapterAdjustment, level: number,
  page: ManuscriptWindowProjection): JournalEditInput | null {
  if (review.manuscriptId !== page.manuscriptId || review.branchId !== page.branchId || review.revisionId !== page.revisionId ||
      review.journalSequence !== page.journalSequence || review.workingDigest !== page.workingDigest || !page.blocks.length ||
      !review.changes.includes(change) || !Number.isSafeInteger(level) || level < 1 || level > 6 || level === change.fromLevel) return null;
  return { clientEditId: crypto.randomUUID(), manuscriptId: review.manuscriptId, branchId: review.branchId,
    baseRevisionId: review.revisionId, expectedJournalSequence: review.journalSequence,
    windowStartBlockId: page.blocks[0]!.blockId, blockId: change.blockId, baseBlockDigest: change.digest,
    fromGrapheme: 0, toGrapheme: 0, insertText: '', structure: { kind: 'style', blockKind: 'heading', level } };
}

export function mountChapterReview(host: HTMLElement, locate: (blockId: string) => void,
  confirm: (review: ReadyReview, change: ChapterAdjustment, level: number) => Promise<void>) {
  const panel = document.createElement('details');
  panel.className = 'chapter-review';
  panel.style.maxHeight = '38vh';
  panel.style.overflowY = 'auto';
  panel.style.flexShrink = '0';
  panel.hidden = true;
  host.append(panel);
  let current: ChapterReview | undefined;
  let completedDigest: string | undefined;
  function show(review: ChapterReview | undefined) {
    current = review;
    panel.replaceChildren();
    panel.hidden = !review;
    if (!review) return;
    const title = document.createElement('summary');
    title.textContent = review.kind === 'ready' ? `章节建议（${review.changes.length}）` : '章节建议暂不可用';
    const note = document.createElement('p');
    note.className = 'field-note';
    panel.append(title, note);
    if (review.kind !== 'ready') {
      note.textContent = review.kind === 'stale' ? STALE_CHAPTERS : '无法逐段核对审阅时的原文。已保留原结构，请在正文中手动调整。';
      return;
    }
    note.textContent = `仅使用第 ${review.ordinal} 轮审阅已读的文字。逐项确认后只改标题层级，可撤销。${review.truncated ? '仅列前 200 项。' : ''}`;
    for (const change of review.changes) {
      const row = document.createElement('div');
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'btn quiet';
      open.textContent = `第 ${change.position} 段　${change.excerpt}`;
      open.style.whiteSpace = 'normal';
      open.addEventListener('click', () => locate(change.blockId));
      const before = document.createElement('span');
      before.textContent = change.fromLevel === null ? '正文 → ' : `${change.fromLevel} 级标题 → `;
      const select = document.createElement('select');
      select.setAttribute('aria-label', `第 ${change.position} 段的新层级`);
      for (let i = 1; i <= 6; i++) {
        const option = document.createElement('option');
        option.value = String(i);
        option.textContent = `${i} 级标题`;
        select.append(option);
      }
      select.value = String(change.toLevel);
      const accept = document.createElement('button');
      accept.type = 'button';
      accept.className = 'btn quiet';
      accept.textContent = '确认调整';
      accept.setAttribute('aria-label', `确认调整第 ${change.position} 段`);
      select.addEventListener('change', () => { accept.disabled = Number(select.value) === change.fromLevel; });
      accept.addEventListener('click', async () => {
        if (current !== review || accept.disabled) return;
        accept.disabled = select.disabled = true;
        try { await confirm(review, change, Number(select.value)); }
        finally { accept.disabled = select.disabled = false; }
      });
      const actions = document.createElement('div');
      actions.className = 'button-row';
      actions.append(before, select, accept);
      row.append(open, actions);
      panel.append(row);
    }
  }
  return {
    load(review: ChapterReview | undefined, digest: string) {
      // A confirmed style changes the journal but not a single word. Keep other rows only on its exact acknowledgement.
      if (review?.kind === 'stale' && (completedDigest === digest || current?.kind === 'ready' && current.workingDigest === digest)) return;
      completedDigest = undefined;
      show(review);
    },
    applied(review: ReadyReview, change: ChapterAdjustment, result: { journalSequence: number; workingDigest: string }) {
      if (result.journalSequence !== review.journalSequence + 1) { show({ kind: 'stale' }); return; }
      const changes = review.changes.filter(item => item.blockId !== change.blockId);
      if (!changes.length) completedDigest = result.workingDigest;
      show(changes.length ? { ...review, changes, journalSequence: result.journalSequence, workingDigest: result.workingDigest } : undefined);
    },
  };
}
