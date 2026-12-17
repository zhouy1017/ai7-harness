import type { DatabaseSync } from 'node:sqlite';
import type { LearningMaterialEvent } from '../../shared/protocol/learning.js';

/**
 * What an author sent back speaks for the author (ADR 0115 §5). Only the editor's standing confirmation that an import answers a
 * delivery says which file that is; no name in the file or on a mark does. It is read afresh at every use, so a confirmation
 * takes effect at once and taking it back restores the ordinary treatment of ADR 0109.
 */
const CONFIRMED = `FROM returned_review_confirmations c JOIN manuscript_reimport_records r USING (reimport_record_id)
  WHERE NOT EXISTS (SELECT 1 FROM returned_review_withdrawals w WHERE w.confirmation_id = c.confirmation_id)`;

/** Whether this exact Word file is a confirmed return, in whichever Book it was learned from. */
export function isReturnedFile(db: DatabaseSync, sourceDigest: string): boolean {
  return db.prepare(`SELECT 1 ${CONFIRMED} AND EXISTS (SELECT 1 FROM source_versions v
    WHERE v.source_version_id = r.source_version_id AND v.source_digest = ?) LIMIT 1`).get(sourceDigest) !== undefined;
}

/**
 * Whether a suggestion began as a tracked change or a comment a confirmed return brought in. An import writes its marks inside
 * its own commit, so a mark belongs to the latest import of its branch at the moment it was made.
 */
function isReturnedSuggestion(db: DatabaseSync, itemId: string): boolean {
  return db.prepare(`WITH RECURSIVE line(mark_id, depth) AS (SELECT mark_id, 0 FROM proposal_change_items WHERE item_id = ? UNION ALL
      SELECT m.converted_from_mark_id, line.depth + 1 FROM line JOIN editorial_marks m USING (mark_id) WHERE m.converted_from_mark_id IS NOT NULL),
    made AS (SELECT m.branch_id, m.created_at FROM line JOIN editorial_marks m USING (mark_id) WHERE m.source_kind = 'imported-author' ORDER BY line.depth DESC LIMIT 1)
    SELECT 1 ${CONFIRMED} AND r.reimport_record_id = (SELECT i.reimport_record_id FROM manuscript_reimport_records i JOIN made
      ON i.branch_id = made.branch_id AND i.imported_at <= made.created_at ORDER BY i.imported_at DESC, i.rowid DESC LIMIT 1) LIMIT 1`).get(itemId) !== undefined;
}

export function isAuthorReturn(db: DatabaseSync, { identity }: LearningMaterialEvent): boolean {
  return identity.kind === 'word-tracked-edit' ? isReturnedFile(db, identity.sourceDigest)
    : identity.kind === 'proposal-decision' && isReturnedSuggestion(db, identity.proposalItemId);
}
