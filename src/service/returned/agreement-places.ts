import type { DatabaseSync } from 'node:sqlite';
import { graphemesOf } from '../../shared/mark-anchor.js';
import type { ContentRange } from '../../shared/protocol/editorial-content.js';
import { AUTHOR_CHANNEL_LABELS, type AgreedPlace } from '../../shared/protocol/returned-agreement.js';
import { workingBlocksReached } from '../manuscript/structural-edits.js';
import { schemaHas } from '../statement-cache.js';
import { requireStore } from '../store-records.js';
import { currentEntries, type SavedEntry } from './agreement-store.js';
import { sentOutlines } from './threads-store.js';

function standing(db: DatabaseSync, branchId: string, revisionId: string, { blockId, fromGrapheme, toGrapheme, quote }: ContentRange & { readonly quote: string }): Pick<AgreedPlace, 'ranges' | 'changed'> {
  const reached = workingBlocksReached(db, branchId, blockId);
  const sent = db.prepare('SELECT text FROM manuscript_block_versions WHERE revision_id = ? AND block_id = ?').get(revisionId, blockId)?.text;
  if (reached.some((block) => block.blockId === blockId && block.text === sent)) return { ranges: [{ blockId, fromGrapheme, toGrapheme }], changed: false };
  // A reimport may give the paragraph a new identity: equal words anywhere then count, since holding one too many is safe.
  const blocks = reached.length > 0 ? reached : db.prepare('SELECT block_id, text FROM working_blocks WHERE branch_id = ? AND instr(text, ?) > 0')
    .all(branchId, quote).map((row) => ({ blockId: String(row.block_id), text: String(row.text) }));
  const found = blocks.flatMap((block) => {
    const ranges: ContentRange[] = [];
    for (let at = block.text.indexOf(quote); quote.length > 0 && at >= 0; at = block.text.indexOf(quote, at + quote.length)) {
      const from = graphemesOf(block.text.slice(0, at)).length;
      ranges.push({ blockId: block.blockId, fromGrapheme: from, toGrapheme: from + graphemesOf(quote).length });
    }
    return ranges;
  });
  return found.length > 0 ? { ranges: found, changed: false }
    : { ranges: blocks.map((block) => ({ blockId: block.blockId, fromGrapheme: 0, toGrapheme: Number.MAX_SAFE_INTEGER })), changed: true };
}

/** When it was settled and by what: the editor's own record of a call or a letter, or the author's reply in the returned file. */
function basis({ source, recordedAt }: SavedEntry): string {
  if (source.kind === 'communication') return `${source.date} ${AUTHOR_CHANNEL_LABELS[source.channel]}谈定，依据：${source.reference}`;
  const at = new Date(recordedAt), day = [at.getFullYear(), at.getMonth() + 1, at.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
  return source.kind === 'reply' ? `${day} 按作者在退回稿里的回复谈定` : `${day} 谈定`;
}

/**
 * What the author and the editor settled in this branch's manuscript (Issue #1935; ADR 0115 §3), read from the delivered outlines
 * and their exchanges inside the caller's transaction. It says where; only the editor's reopening lifts it.
 */
export function agreedPlaces(db: DatabaseSync, bookId: string, branchId: string): AgreedPlace[] {
  if (!schemaHas(db, 'returned_agreement_revisions') || db.prepare('SELECT 1 FROM returned_agreement_revisions LIMIT 1').get() === undefined) return [];
  const branchRevision = db.prepare('SELECT 1 FROM manuscript_revisions WHERE revision_id = ? AND branch_id = ?');
  const sent = sentOutlines(db, bookId).filter(({ key, deliveredAt }) => deliveredAt !== null && branchRevision.get(key.revisionId, branchId) !== undefined);
  const scopes = new Map(sent.map(({ key }) => [JSON.stringify([key.revisionId, key.runId]), { bookId, revisionId: key.revisionId, runId: key.runId }]));
  return [...scopes.values()].flatMap((scope) => currentEntries(db, scope).flatMap(({ exportId, threadId, entry }): AgreedPlace[] => {
    const { state, revision, appliesTo, exceptions } = entry;
    if (state !== 'consensus' && state !== 'retained') return [];
    const thread = sent.find((file) => file.exportId === exportId)?.threads?.find((item) => item.threadId === threadId);
    requireStore(thread, 'AGREEMENT_DAMAGED', '协商历史不完整，请恢复本书数据后再打开。');
    return thread.members.map(({ anchor }) => ({ ref: { scope, exportId, threadId }, state, revision, appliesTo, exceptions, basis: basis(entry), quote: anchor.quote, ...standing(db, branchId, scope.revisionId, anchor) }));
  }));
}
