import { canonicalJson } from '../analysis/canonical.js';
import type { DatabaseSync } from 'node:sqlite';
import type {
  ReviewFindingAdoption, ReviewFindingDialogueTurn, ReviewFindingIdentity, ReviewFindingRevision,
} from '../../shared/protocol/finding-dialogue.js';
import { appendOnly } from '../append-only.js';
import { schemaHas } from '../statement-cache.js';

export const FINDING_DIALOGUE_SCHEMA_SQL = {
  review_finding_dialogue_turns: `CREATE TABLE review_finding_dialogue_turns (
    turn_id TEXT PRIMARY KEY,
    review_run_id TEXT NOT NULL,
    finding_id TEXT NOT NULL,
    ordinal INTEGER NOT NULL CHECK(ordinal >= 1),
    client_command_id TEXT NOT NULL,
    based_on_revision_id TEXT,
    outcome TEXT NOT NULL CHECK(outcome IN ('explanation', 'revision', 'outcome-unknown')),
    recorded_at TEXT NOT NULL,
    canonical_json TEXT NOT NULL,
    FOREIGN KEY(review_run_id, finding_id) REFERENCES review_findings(review_run_id, finding_id),
    FOREIGN KEY(review_run_id, finding_id, based_on_revision_id)
      REFERENCES review_finding_revisions(review_run_id, finding_id, revision_id),
    UNIQUE(review_run_id, finding_id, ordinal),
    UNIQUE(review_run_id, finding_id, client_command_id),
    UNIQUE(review_run_id, finding_id, turn_id, outcome)
  ) STRICT`,
  review_finding_revisions: `CREATE TABLE review_finding_revisions (
    revision_id TEXT PRIMARY KEY,
    review_run_id TEXT NOT NULL,
    finding_id TEXT NOT NULL,
    ordinal INTEGER NOT NULL CHECK(ordinal >= 1),
    turn_id TEXT NOT NULL UNIQUE,
    turn_outcome TEXT GENERATED ALWAYS AS ('revision') VIRTUAL,
    previous_revision_id TEXT,
    recorded_at TEXT NOT NULL,
    canonical_json TEXT NOT NULL,
    FOREIGN KEY(review_run_id, finding_id, turn_id, turn_outcome)
      REFERENCES review_finding_dialogue_turns(review_run_id, finding_id, turn_id, outcome),
    FOREIGN KEY(review_run_id, finding_id, previous_revision_id)
      REFERENCES review_finding_revisions(review_run_id, finding_id, revision_id),
    UNIQUE(review_run_id, finding_id, ordinal),
    UNIQUE(review_run_id, finding_id, revision_id)
  ) STRICT`,
  review_finding_adoptions: `CREATE TABLE review_finding_adoptions (
    review_run_id TEXT NOT NULL,
    finding_id TEXT NOT NULL,
    revision_id TEXT,
    effect_id TEXT NOT NULL REFERENCES manuscript_effect_receipts(effect_id),
    recorded_at TEXT NOT NULL,
    FOREIGN KEY(review_run_id, finding_id) REFERENCES review_findings(review_run_id, finding_id),
    FOREIGN KEY(review_run_id, finding_id, revision_id)
      REFERENCES review_finding_revisions(review_run_id, finding_id, revision_id),
    PRIMARY KEY(review_run_id, finding_id)
  ) STRICT`,
} as const;

export const FINDING_DIALOGUE_TRIGGER_SQL = appendOnly({
  review_finding_dialogue_turns: 'REVIEW_FINDING_DIALOGUE_IMMUTABLE',
  review_finding_revisions: 'REVIEW_FINDING_REVISION_IMMUTABLE',
  review_finding_adoptions: 'REVIEW_FINDING_ADOPTION_IMMUTABLE',
});

export function readReviewFindingTurn(db: DatabaseSync, finding: ReviewFindingIdentity, turnId: string): ReviewFindingDialogueTurn | null {
  const row = db.prepare(`SELECT canonical_json FROM review_finding_dialogue_turns
    WHERE review_run_id = ? AND finding_id = ? AND turn_id = ?`).get(finding.reviewRunId, finding.findingId, turnId);
  return row === undefined ? null : JSON.parse(String(row.canonical_json)) as ReviewFindingDialogueTurn;
}

export function readReviewFindingRevision(db: DatabaseSync, finding: ReviewFindingIdentity, revisionId: string): ReviewFindingRevision | null {
  const row = db.prepare(`SELECT canonical_json FROM review_finding_revisions
    WHERE review_run_id = ? AND finding_id = ? AND revision_id = ?`).get(finding.reviewRunId, finding.findingId, revisionId);
  return row === undefined ? null : JSON.parse(String(row.canonical_json)) as ReviewFindingRevision;
}

export function readReviewFindingAdoption(db: DatabaseSync, finding: ReviewFindingIdentity): ReviewFindingAdoption | null {
  const row = db.prepare(`SELECT revision_id, effect_id, recorded_at FROM review_finding_adoptions
    WHERE review_run_id = ? AND finding_id = ?`).get(finding.reviewRunId, finding.findingId);
  return row === undefined ? null : { ...finding, revisionId: row.revision_id as string | null,
    effectId: String(row.effect_id), recordedAt: String(row.recorded_at) };
}

/**
 * Of these marks, the ones whose ordinary Apply `commitFindingAdoption` would refuse: some finding on the mark, or on a mark it was
 * converted from, adopted a correction. One bounded read for any number of marks, so every surface can say it before the press.
 * The few corrections ever made drive it; only an adopted one reaches the finding and its mark.
 */
export function marksHeldByRevision(db: DatabaseSync, markIds: readonly string[]): ReadonlySet<string> {
  if (markIds.length === 0 || !schemaHas(db, 'review_finding_adoptions')) return new Set();
  return new Set(db.prepare(`WITH RECURSIVE lineage(root, mark_id) AS (
      SELECT value, value FROM json_each(?) UNION SELECT l.root, m.converted_from_mark_id
      FROM lineage l JOIN editorial_marks m ON m.mark_id = l.mark_id WHERE m.converted_from_mark_id IS NOT NULL)
    SELECT DISTINCT root FROM lineage WHERE mark_id IN (SELECT f.mark_id FROM review_finding_revisions r
      CROSS JOIN review_finding_adoptions a USING(review_run_id, finding_id) CROSS JOIN review_findings f USING(review_run_id, finding_id)
      WHERE a.revision_id = r.revision_id AND f.mark_id IS NOT NULL)`).all(JSON.stringify(markIds)).map(row => String(row.root)));
}

/** Call beside the governed Apply receipt in the same transaction, for the original or a correction. */
export function recordReviewFindingAdoption(db: DatabaseSync, adoption: ReviewFindingAdoption): ReviewFindingAdoption {
  if (!db.isTransaction) throw new Error('REVIEW_FINDING_ADOPTION_TRANSACTION_REQUIRED');
  const existing = readReviewFindingAdoption(db, adoption);
  if (existing !== null) {
    if (existing.effectId !== adoption.effectId || existing.revisionId !== adoption.revisionId) {
      throw new Error('REVIEW_FINDING_ALREADY_ADOPTED');
    }
    return existing;
  }
  db.prepare('INSERT INTO review_finding_adoptions VALUES (?, ?, ?, ?, ?)')
    .run(adoption.reviewRunId, adoption.findingId, adoption.revisionId, adoption.effectId, adoption.recordedAt);
  return adoption;
}

// A send marker survives process death. Both records are immutable. Only the last record
// for a command is a logical turn, so a completed answer supersedes its own marker.
export function findingHistory(db: DatabaseSync, finding: ReviewFindingIdentity) {
  const commands = new Map<string, ReviewFindingDialogueTurn>();
  const rows = db.prepare(`SELECT canonical_json FROM review_finding_dialogue_turns
    WHERE review_run_id=? AND finding_id=? ORDER BY ordinal`).all(finding.reviewRunId, finding.findingId);
  for (const row of rows) {
    const turn = JSON.parse(String(row.canonical_json)) as ReviewFindingDialogueTurn;
    commands.set(turn.clientCommandId, turn);
  }
  const revisions = db.prepare(`SELECT canonical_json FROM review_finding_revisions
    WHERE review_run_id=? AND finding_id=? ORDER BY ordinal`).all(finding.reviewRunId, finding.findingId)
    .map(row => JSON.parse(String(row.canonical_json)) as ReviewFindingRevision);
  return { turns: [...commands.values()], revisions, nextRecord: rows.length + 1 };
}

export function appendFindingTurn(db: DatabaseSync, turn: ReviewFindingDialogueTurn, record: number,
  revision: ReviewFindingRevision | null, marker = false) {
  db.prepare('INSERT INTO review_finding_dialogue_turns VALUES (?,?,?,?,?,?,?,?,?)').run(
    turn.turnId, turn.reviewRunId, turn.findingId, record, marker ? 'sending:' + turn.clientCommandId : turn.clientCommandId,
    turn.basedOnRevisionId, turn.outcome, turn.recordedAt, canonicalJson(turn));
  if (revision) db.prepare(`INSERT INTO review_finding_revisions
    (revision_id,review_run_id,finding_id,ordinal,turn_id,previous_revision_id,recorded_at,canonical_json)
    VALUES (?,?,?,?,?,?,?,?)`).run(revision.revisionId, revision.reviewRunId, revision.findingId, revision.ordinal,
      revision.turnId, revision.previousRevisionId, revision.recordedAt, canonicalJson(revision));
}
