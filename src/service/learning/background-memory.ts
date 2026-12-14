import type { DatabaseSync } from 'node:sqlite';
import type { BackgroundLearningMemoryVersion, LearningMemoryEvidence } from '../../shared/protocol/learning.js';
import { canonicalJson } from '../analysis/canonical.js';
import { appendOnly } from '../append-only.js';
import { transact } from '../manuscript/bounded-kernel.js';

export const BACKGROUND_MEMORY_SCHEMA_SQL = {
  learning_synthesis_events: `CREATE TABLE learning_synthesis_events (
    synthesis_run_id TEXT NOT NULL REFERENCES analysis_run_records(run_record_id),
    event_key TEXT NOT NULL,
    event_version INTEGER NOT NULL,
    FOREIGN KEY(event_key, event_version) REFERENCES learning_material_event_versions(event_key, version),
    PRIMARY KEY(synthesis_run_id, event_key)
  ) STRICT`,
  background_memory_versions: `CREATE TABLE background_memory_versions (
    version_id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL,
    ordinal INTEGER NOT NULL CHECK(ordinal >= 1),
    previous_version_id TEXT,
    previous_ordinal INTEGER GENERATED ALWAYS AS (ordinal - 1) VIRTUAL,
    book_id TEXT REFERENCES books(book_id),
    operational_scope TEXT NOT NULL CHECK(operational_scope IN ('ordinary-production', 'developer-live', 'development-ci')),
    origin TEXT NOT NULL CHECK(origin IN ('automatic', 'editor')),
    state TEXT NOT NULL CHECK(state IN ('active', 'held', 'conflict', 'inactive', 'frozen', 'retired')),
    synthesis_run_id TEXT REFERENCES analysis_run_records(run_record_id),
    recorded_at TEXT NOT NULL,
    canonical_json TEXT NOT NULL,
    CHECK((ordinal = 1) = (previous_version_id IS NULL)),
    CHECK(origin <> 'automatic' OR synthesis_run_id IS NOT NULL),
    FOREIGN KEY(item_id, previous_ordinal, previous_version_id) REFERENCES background_memory_versions(item_id, ordinal, version_id),
    UNIQUE(item_id, ordinal),
    UNIQUE(item_id, ordinal, version_id)
  ) STRICT`,
  background_memory_evidence: `CREATE TABLE background_memory_evidence (
    version_id TEXT NOT NULL REFERENCES background_memory_versions(version_id),
    event_key TEXT NOT NULL,
    event_version INTEGER NOT NULL,
    weight TEXT NOT NULL CHECK(weight IN ('supporting', 'opposing')),
    FOREIGN KEY(event_key, event_version) REFERENCES learning_material_event_versions(event_key, version),
    PRIMARY KEY(version_id, event_key)
  ) STRICT`,
} as const;

export const BACKGROUND_MEMORY_TRIGGER_SQL = appendOnly({
  learning_synthesis_events: 'LEARNING_SYNTHESIS_IMMUTABLE',
  background_memory_versions: 'BACKGROUND_MEMORY_IMMUTABLE',
  background_memory_evidence: 'BACKGROUND_MEMORY_IMMUTABLE',
});

/** The /3 reader is independent of the historical /1 and /2 readers. Evidence is read from its own relation. */
export function readBackgroundMemoryVersion(db: DatabaseSync, versionId: string): BackgroundLearningMemoryVersion | null {
  const row = db.prepare('SELECT canonical_json FROM background_memory_versions WHERE version_id = ?').get(versionId);
  if (row === undefined) return null;
  const body = JSON.parse(String(row.canonical_json)) as Omit<BackgroundLearningMemoryVersion, 'evidence'>;
  const evidence: LearningMemoryEvidence[] = db.prepare(`SELECT event_key, event_version, weight FROM background_memory_evidence
    WHERE version_id = ? ORDER BY event_key`).all(versionId).map((entry) => ({
    eventKey: String(entry.event_key), version: Number(entry.event_version), weight: entry.weight as LearningMemoryEvidence['weight'],
  }));
  return { ...body, evidence };
}

/** Persist a version with its evidence after the learning owner has checked activation and current source eligibility. */
export function recordBackgroundMemoryVersion(db: DatabaseSync, version: BackgroundLearningMemoryVersion): void {
  if (!db.isTransaction) throw new Error('BACKGROUND_MEMORY_TRANSACTION_REQUIRED');
  const { evidence, ...body } = version;
  if (body.state === 'active') {
    const validBasis = body.origin === 'editor' ? body.basis.kind === 'editor-action'
      : body.basis.kind === 'explicit-instruction' || body.basis.kind === 'behaviour';
    if (!validBasis) throw new Error('BACKGROUND_MEMORY_ACTIVATION_BASIS_INVALID');
  }
  transact(db, () => {
    db.prepare(`INSERT INTO background_memory_versions
      (version_id, item_id, ordinal, previous_version_id, book_id, operational_scope, origin, state, synthesis_run_id, recorded_at, canonical_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      body.versionId, body.itemId, body.ordinal, body.previousVersionId, body.scope.kind === 'book' ? body.scope.bookId : null,
      body.operationalScope, body.origin, body.state, body.synthesisRunId, body.recordedAt, canonicalJson(body),
    );
    const insertEvidence = db.prepare('INSERT INTO background_memory_evidence VALUES (?, ?, ?, ?)');
    for (const source of evidence) insertEvidence.run(body.versionId, source.eventKey, source.version, source.weight);
  });
}
