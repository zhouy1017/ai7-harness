import type { DatabaseSync } from 'node:sqlite';
import type {
  LearningEventIdentity, LearningEventObservation, LearningEventProcessingEntry, LearningEventVersion, LearningMaterialEvent, LearningOriginalReference,
} from '../../shared/protocol/learning.js';
import { canonicalJson, sha256Hex } from '../analysis/canonical.js';
import { appendOnly } from '../append-only.js';
import { LearningEligibilityLedger } from '../learning-eligibility.js';
import { transact } from '../manuscript/bounded-kernel.js';
import { EditorialLearningLedger } from './ledger.js';

export const LEARNING_EVENT_SCHEMA_SQL = {
  learning_material_events: `CREATE TABLE learning_material_events (
    event_key TEXT PRIMARY KEY CHECK(length(event_key) = 64),
    kind TEXT NOT NULL CHECK(kind IN ('review-finding', 'proposal-decision', 'manual-edit-journal', 'word-tracked-edit', 'supervision-directive')),
    book_id TEXT NOT NULL REFERENCES books(book_id),
    recorded_at TEXT NOT NULL,
    canonical_json TEXT NOT NULL
  ) STRICT`,
  learning_material_event_versions: `CREATE TABLE learning_material_event_versions (
    event_key TEXT NOT NULL REFERENCES learning_material_events(event_key),
    version INTEGER NOT NULL CHECK(version >= 1),
    previous_version INTEGER,
    recorded_at TEXT NOT NULL,
    canonical_json TEXT NOT NULL,
    CHECK(previous_version IS (CASE WHEN version = 1 THEN NULL ELSE version - 1 END)),
    FOREIGN KEY(event_key, previous_version) REFERENCES learning_material_event_versions(event_key, version),
    PRIMARY KEY(event_key, version)
  ) STRICT`,
  learning_material_event_processing: `CREATE TABLE learning_material_event_processing (
    event_key TEXT NOT NULL,
    version INTEGER NOT NULL,
    sequence INTEGER NOT NULL CHECK(sequence >= 1),
    state TEXT NOT NULL CHECK(state IN ('incomplete', 'queued', 'processing', 'processed', 'held', 'outcome-unknown', 'withdrawn')),
    synthesis_run_id TEXT REFERENCES analysis_run_records(run_record_id),
    recorded_at TEXT NOT NULL,
    FOREIGN KEY(event_key, version) REFERENCES learning_material_event_versions(event_key, version),
    PRIMARY KEY(event_key, version, sequence)
  ) STRICT`,
} as const;

export const LEARNING_EVENT_INDEX_SQL = {
  learning_material_events_book: 'CREATE INDEX learning_material_events_book ON learning_material_events(book_id)',
};

export const LEARNING_EVENT_TRIGGER_SQL = appendOnly({
  learning_material_events: 'LEARNING_EVENT_IMMUTABLE',
  learning_material_event_versions: 'LEARNING_EVENT_IMMUTABLE',
  learning_material_event_processing: 'LEARNING_EVENT_IMMUTABLE',
});

type EventInput = Omit<LearningMaterialEvent, 'schema' | 'eventKey'> & LearningEventObservation;
type IntakeResult =
  | { state: 'recorded'; event: LearningMaterialEvent; version: LearningEventVersion }
  | { state: 'already-recorded'; eventKey: string }
  | { state: 'ineligible'; reason: 'disabled' | 'book-excluded' | 'material-excluded' | 'kind-not-admitted' };

const TOKEN = /^[a-zA-Z0-9_.:@/-]{1,128}$/u;
const DIGEST = /^[a-f0-9]{64}$/u;
const ORIGINALS = new Set<LearningOriginalReference['kind']>([
  'finding', 'review-plan', 'manuscript-revision', 'finding-turn', 'finding-revision', 'proposal-decision', 'review-disposition',
  'decision-feedback', 'manual-command', 'word-sample', 'word-import', 'supervision-directive', 'apply-effect',
]);

function requireReference(valid: boolean): asserts valid {
  if (!valid) throw new Error('LEARNING_EVENT_REFERENCE_INVALID');
}

function identityOf(identity: LearningEventIdentity): LearningEventIdentity | null {
  switch (identity.kind) {
    case 'review-finding':
      requireReference(TOKEN.test(identity.reviewRunId) && TOKEN.test(identity.findingId));
      return { kind: identity.kind, reviewRunId: identity.reviewRunId, findingId: identity.findingId };
    case 'proposal-decision':
      requireReference(TOKEN.test(identity.proposalItemId));
      return { kind: identity.kind, proposalItemId: identity.proposalItemId };
    case 'manual-edit-journal':
      requireReference(TOKEN.test(identity.commandGroupId));
      return { kind: identity.kind, commandGroupId: identity.commandGroupId };
    case 'word-tracked-edit':
      requireReference(DIGEST.test(identity.sourceDigest));
      return { kind: identity.kind, sourceDigest: identity.sourceDigest };
    case 'supervision-directive':
      requireReference(TOKEN.test(identity.directiveId));
      return { kind: identity.kind, directiveId: identity.directiveId };
    default:
      return null;
  }
}

function originalOf(ref: LearningOriginalReference): LearningOriginalReference {
  requireReference(ORIGINALS.has(ref.kind) && TOKEN.test(ref.id) && DIGEST.test(ref.sha256));
  return { kind: ref.kind, id: ref.id, sha256: ref.sha256 };
}

function observationOf(input: LearningEventObservation): LearningEventObservation {
  const { finalDecision, explicitIntent } = input;
  const materials = input.materials.map(({ materialKey, materialDigest }) => {
    requireReference(materialKey.length > 0 && materialKey.length <= 160 && DIGEST.test(materialDigest));
    return { materialKey, materialDigest };
  });
  const originals = input.originals.map(originalOf);
  requireReference(originals.length > 0);
  requireReference(finalDecision === null || ['accepted', 'accepted-with-edit', 'rejected', 'ignored'].includes(finalDecision.kind));
  return {
    materials, originals,
    finalDecision: finalDecision === null ? null : { kind: finalDecision.kind, decision: originalOf(finalDecision.decision),
      reason: finalDecision.reason === null ? null : originalOf(finalDecision.reason) },
    explicitIntent: intentOf(explicitIntent),
  };
}

function intentOf(intent: LearningEventObservation['explicitIntent']): LearningEventObservation['explicitIntent'] {
  switch (intent?.kind) {
    case 'button': {
      const target = intent.target;
      if (target.kind === 'turn') {
        requireReference(TOKEN.test(target.turnId));
        return { kind: intent.kind, target: { kind: target.kind, turnId: target.turnId } };
      }
      requireReference(target.kind === 'revision' && TOKEN.test(target.revisionId));
      return { kind: intent.kind, target: { kind: target.kind, revisionId: target.revisionId } };
    }
    case 'editor-words':
      requireReference(Number.isSafeInteger(intent.fromGrapheme) && Number.isSafeInteger(intent.toGrapheme) &&
        intent.fromGrapheme >= 0 && intent.toGrapheme > intent.fromGrapheme &&
        ['editor-question', 'editor-reason', 'directive-text'].includes(intent.field));
      return { kind: intent.kind, source: originalOf(intent.source), field: intent.field,
        fromGrapheme: intent.fromGrapheme, toGrapheme: intent.toGrapheme };
    case 'supervision':
      requireReference(TOKEN.test(intent.directiveId));
      return { kind: intent.kind, directiveId: intent.directiveId };
    default:
      requireReference(intent === null);
      return null;
  }
}

export function readLearningMaterialEvent(db: DatabaseSync, eventKey: string, version?: number):
  { event: LearningMaterialEvent; version: LearningEventVersion } | null {
  const row = db.prepare(`SELECT e.canonical_json event, v.canonical_json version FROM learning_material_events e
    JOIN learning_material_event_versions v USING (event_key)
    WHERE e.event_key = ? AND (? IS NULL OR v.version = ?) ORDER BY v.version DESC LIMIT 1`).get(eventKey, version ?? null, version ?? null);
  return row === undefined ? null : {
    event: JSON.parse(String(row.event)) as LearningMaterialEvent,
    version: JSON.parse(String(row.version)) as LearningEventVersion,
  };
}

export function readLearningEventProcessing(db: DatabaseSync, eventKey: string, version: number): LearningEventProcessingEntry | null {
  const row = db.prepare(`SELECT sequence, state, synthesis_run_id, recorded_at FROM learning_material_event_processing
    WHERE event_key = ? AND version = ? ORDER BY sequence DESC LIMIT 1`).get(eventKey, version);
  return row === undefined ? null : { eventKey, version, sequence: Number(row.sequence),
    state: String(row.state) as LearningEventProcessingEntry['state'],
    synthesisRunId: row.synthesis_run_id as string | null, recordedAt: String(row.recorded_at) };
}

/**
 * The originating business writer supplies proven immutable references in its transaction. This is local admission.
 * A new envelope and current source proof are required before an event can leave the device.
 */
export function recordLearningMaterialEvent(db: DatabaseSync, input: EventInput): IntakeResult {
  if (!db.isTransaction) throw new Error('LEARNING_EVENT_TRANSACTION_REQUIRED');
  const identity = identityOf(input.identity);
  if (identity === null) return { state: 'ineligible', reason: 'kind-not-admitted' };
  const controls = new EditorialLearningLedger(db).wordImportControlPins(input.bookId);
  if (!controls.global.enabled) return { state: 'ineligible', reason: 'disabled' };
  if (controls.book.excluded) return { state: 'ineligible', reason: 'book-excluded' };

  const observation = observationOf(input);
  requireReference(identity.kind === 'supervision-directive' || observation.materials.length > 0);
  const eligibility = new LearningEligibilityLedger(db);
  const decisions = observation.materials.map(({ materialKey }) => eligibility.history(input.bookId, materialKey).at(-1));
  if (decisions.some((decision, index) => decision !== undefined &&
      (decision.choice === 'excluded' || decision.choice === 'deferred' || decision.materialDigest !== observation.materials[index]!.materialDigest))) {
    return { state: 'ineligible', reason: 'material-excluded' };
  }
  if (identity.kind === 'word-tracked-edit' || identity.kind === 'manual-edit-journal') {
    requireReference(observation.finalDecision === null && observation.explicitIntent === null);
  }
  requireReference(TOKEN.test(input.businessTaskId) && TOKEN.test(input.editorialDimension) &&
    ['ordinary-production', 'developer-live', 'development-ci'].includes(input.operationalScope) && Number.isFinite(Date.parse(input.recordedAt)));
  const eventKey = sha256Hex(canonicalJson(identity));
  if (db.prepare('SELECT 1 FROM learning_material_events WHERE event_key = ?').get(eventKey) !== undefined) {
    return { state: 'already-recorded', eventKey };
  }

  const event: LearningMaterialEvent = { schema: 'ai7.learning-material-event/1', eventKey, identity, bookId: input.bookId,
    businessTaskId: input.businessTaskId, editorialDimension: input.editorialDimension, operationalScope: input.operationalScope,
    recordedAt: input.recordedAt };
  const version: LearningEventVersion = { ...observation, eventKey, version: 1, recordedAt: input.recordedAt,
    admission: { controls, decisionIds: decisions.flatMap((decision) => decision === undefined ? [] : [decision.decisionId]),
      scope: decisions.length > 0 && decisions.every((decision) => decision?.choice === 'house') ? 'house' : 'book' } };
  // A card's feedback becomes a complete sample after the final decision. A button may queue its explicit instruction earlier.
  const state = identity.kind === 'review-finding' && version.finalDecision === null && version.explicitIntent?.kind !== 'button'
    ? 'incomplete' : 'queued';
  transact(db, () => {
    db.prepare('INSERT INTO learning_material_events VALUES (?, ?, ?, ?, ?)').run(eventKey, identity.kind, input.bookId, event.recordedAt, canonicalJson(event));
    db.prepare('INSERT INTO learning_material_event_versions VALUES (?, 1, NULL, ?, ?)').run(eventKey, version.recordedAt, canonicalJson(version));
    db.prepare('INSERT INTO learning_material_event_processing VALUES (?, 1, 1, ?, NULL, ?)').run(eventKey, state, version.recordedAt);
  });
  return { state: 'recorded', event, version };
}
