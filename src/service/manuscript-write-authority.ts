import type { DatabaseSync } from 'node:sqlite';
import { aiLockedBlocks } from './ai-edit-locks.js';
import { canonicalJson, sha256Hex } from './analysis/canonical.js';

/** The one passage a batch asks to write, in the review it came from. Every identity is the ledger's, none a window's. */
export interface ManuscriptWriteScope {
  readonly bookId: string;
  readonly manuscriptId: string;
  readonly branchId: string;
  readonly revisionId: string;
  readonly reviewRunId: string;
}

/**
 * Whether this process may write one paragraph of the Book's own manuscript now, as a version that can be compared later. It reads
 * only what every ordinary write already answers to: the running service lifetime that owns the store, the primary manuscript's
 * live working state, pending recovery, and 🔒 锁定. `grant` is the window's manuscript capability for this view, which main checks
 * on each call. The answer changes when any of them does, so a batch previewed under another state cannot be confirmed.
 *
 * It never looks at a ledger decision, at a review's authorization or at what a check concluded: none of those permits a write.
 * `null` means no permission, for any reason.
 */
export function manuscriptWriteAuthority(db: DatabaseSync, lifetimeId: string, grant: string, scope: ManuscriptWriteScope, blockId: string): string | null {
  const live = db.prepare(`SELECT w.base_revision_id, w.journal_sequence, w.working_digest FROM manuscripts m
    JOIN branch_working_state w ON w.manuscript_id = m.manuscript_id AND w.branch_id = ?
    JOIN working_blocks b ON b.branch_id = w.branch_id AND b.block_id = ?
    WHERE m.manuscript_id = ? AND m.book_id = ? AND m.role = 'primary'
      AND EXISTS (SELECT 1 FROM service_lifetimes l WHERE l.lifetime_id = ? AND l.outcome = 'running')
      AND EXISTS (SELECT 1 FROM review_runs r WHERE r.review_run_id = ? AND r.book_id = m.book_id AND r.branch_id = w.branch_id AND r.manuscript_revision_id = ?)
      AND NOT EXISTS (SELECT 1 FROM recovery_attention a WHERE a.branch_id = w.branch_id AND a.status IN ('pending', 'deferred'))`)
    .get(scope.branchId, blockId, scope.manuscriptId, scope.bookId, lifetimeId, scope.reviewRunId, scope.revisionId);
  // The text reviewed is the text written on: a later revision is another task's to edit.
  if (live === undefined || live.base_revision_id !== scope.revisionId) return null;
  const locks = aiLockedBlocks(db, scope.branchId, [blockId]);
  if (locks.locked.has(blockId)) return null;
  return `manuscript-write/1:${sha256Hex(canonicalJson({ lifetimeId, grant, ...scope, blockId, journalSequence: live.journal_sequence, workingDigest: live.working_digest, locks: locks.digest }))}`;
}
