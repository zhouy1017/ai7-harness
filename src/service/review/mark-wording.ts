import type { DatabaseSync } from 'node:sqlite';
import { STANDARD_STRENGTH_LABELS } from '../../shared/protocol/standard-tables.js';

/**
 * A repeat review of unchanged text names the mark the first one made, whose own record is never rewritten. Where its words on a table's
 * strength have changed since (ADR 0106), the mark reads as the review that named it last put them.
 */
export function markWording(db: DatabaseSync, markId: string): (words: string) => string {
  let notes: string[] | null = null;
  return (words) => {
    if (!words.includes(STANDARD_STRENGTH_LABELS.national)) return words;
    notes ??= db.prepare("SELECT json_extract(canonical_json, '$.note') AS note FROM review_findings WHERE mark_id = ? ORDER BY rowid").all(markId).map((row) => String(row.note));
    return notes.includes(words) ? notes.at(-1)! : words;
  };
}
