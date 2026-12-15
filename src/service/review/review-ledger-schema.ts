import type { DatabaseSync } from 'node:sqlite';
import { appendOnly } from '../append-only.js';

/**
 * The relations of 统一审阅底账 (Issue #1880; ADR 0113 §4), append-only like every other ledger:
 * - `review_ledgers`: one whole-manuscript review, bound to one manuscript revision and one primary Review Run;
 * - `review_ledger_revisions`: what each revision changed, why, and the digest of the one before it;
 * - `review_ledger_entries`: the checks, members, judgements, decisions and rechecks each revision added. An item reads its
 *   newest entry at or before the revision asked for, so no revision ever rewrites or loses an earlier one.
 *
 * The baseline installs them as schema revision 122: add `{ revision: 122, definitions: [REVIEW_LEDGER_SCHEMA_SQL,
 * REVIEW_LEDGER_TRIGGER_SQL] }` to `baseline-schema.ts`, and all three tables as `owned` to `database-merge.ts`.
 */
export const REVIEW_LEDGER_SCHEMA_SQL = {
  review_ledgers: `CREATE TABLE review_ledgers (
  ledger_id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(book_id),
  manuscript_revision_id TEXT NOT NULL REFERENCES manuscript_revisions(revision_id),
  primary_review_run_id TEXT NOT NULL UNIQUE REFERENCES review_runs(review_run_id),
  created_at TEXT NOT NULL,
  canonical_json TEXT NOT NULL,
  sha256 TEXT NOT NULL CHECK(length(sha256) = 64)
) STRICT`,
  review_ledger_revisions: `CREATE TABLE review_ledger_revisions (
  ledger_id TEXT NOT NULL REFERENCES review_ledgers(ledger_id),
  revision INTEGER NOT NULL CHECK(revision >= 1),
  cause TEXT NOT NULL CHECK(cause IN ('opened', 'facts-refreshed', 'run-attached', 'decided', 'rechecked')),
  client_command_id TEXT,
  recorded_at TEXT NOT NULL,
  canonical_json TEXT NOT NULL,
  sha256 TEXT NOT NULL CHECK(length(sha256) = 64),
  PRIMARY KEY(ledger_id, revision),
  UNIQUE(ledger_id, client_command_id),
  CHECK((cause = 'decided') = (client_command_id IS NOT NULL))
) STRICT`,
  review_ledger_entries: `CREATE TABLE review_ledger_entries (
  ledger_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('run', 'check', 'chapters', 'member', 'judgment', 'decision', 'recheck')),
  subject_id TEXT NOT NULL CHECK(length(subject_id) BETWEEN 1 AND 128),
  canonical_json TEXT NOT NULL,
  sha256 TEXT NOT NULL CHECK(length(sha256) = 64),
  PRIMARY KEY(ledger_id, kind, subject_id, revision),
  FOREIGN KEY(ledger_id, revision) REFERENCES review_ledger_revisions(ledger_id, revision)
) STRICT`,
} as const;

export const REVIEW_LEDGER_TRIGGER_SQL: Readonly<Record<string, string>> = appendOnly({
  review_ledgers: 'REVIEW_LEDGER_RECORD_IMMUTABLE',
  review_ledger_revisions: 'REVIEW_LEDGER_RECORD_IMMUTABLE',
  review_ledger_entries: 'REVIEW_LEDGER_RECORD_IMMUTABLE',
});

/** The revision-122 step by itself, for a database the baseline does not open yet. The caller owns the transaction. */
export function installReviewLedgerSchema(db: DatabaseSync): void {
  for (const sql of [...Object.values(REVIEW_LEDGER_SCHEMA_SQL), ...Object.values(REVIEW_LEDGER_TRIGGER_SQL)]) db.exec(sql);
}
