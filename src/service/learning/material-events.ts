import type { DatabaseSync } from 'node:sqlite';
import type {
  LearningEventIdentity, LearningEventObservation, LearningEventProcessingEntry, LearningEventVersion, LearningEventVersionReference,
  LearningMaterialEvent, LearningOriginalReference,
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
  const stated = input.originals.map(originalOf);
  requireReference(stated.length > 0);
  requireReference(finalDecision === null || ['accepted', 'accepted-with-edit', 'rejected', 'ignored'].includes(finalDecision.kind));
  const decision = finalDecision === null ? null : { kind: finalDecision.kind, decision: originalOf(finalDecision.decision),
    reason: finalDecision.reason === null ? null : originalOf(finalDecision.reason) };
  // The decision is an original too, whether or not the writer named it twice, so every writer says the same thing about it.
  const decided = decision === null ? [] : [decision.decision, ...(decision.reason === null || sameReference(decision.reason, decision.decision) ? [] : [decision.reason])];
  return {
    materials, finalDecision: decision,
    originals: [...stated, ...decided.filter((ref) => !stated.some((entry) => sameReference(entry, ref)))],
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

/** What the current switch, Book exclusion and Learning Eligibility decisions say about these exact materials. */
export function admissionOf(db: DatabaseSync, bookId: string, materials: LearningEventObservation['materials'],
  controls = new EditorialLearningLedger(db).wordImportControlPins(bookId)):
  { admission: LearningEventVersion['admission'] } | { reason: 'disabled' | 'book-excluded' | 'material-excluded' | 'material-deferred' } {
  if (!controls.global.enabled) return { reason: 'disabled' };
  if (controls.book.excluded) return { reason: 'book-excluded' };
  const eligibility = new LearningEligibilityLedger(db);
  const decisions = materials.map(({ materialKey }) => eligibility.history(bookId, materialKey).at(-1));
  if (decisions.some((decision) => decision?.choice === 'excluded')) return { reason: 'material-excluded' };
  // A decision binds the exact material it was made on, so a changed material waits to be decided again.
  if (decisions.some((decision, index) => decision !== undefined &&
      (decision.choice === 'deferred' || decision.materialDigest !== materials[index]!.materialDigest))) return { reason: 'material-deferred' };
  // 学习准入 lists the decision on a finding, never the finding itself.
  const decidable = decisions.filter((_, index) => !materials[index]!.materialKey.startsWith('review-finding:'));
  return { admission: { controls, decisionIds: decisions.flatMap((decision) => decision === undefined ? [] : [decision.decisionId]),
    scope: decidable.length > 0 && decidable.every((decision) => decision?.choice === 'house') ? 'house' : 'book' } };
}

/** Append-only: each state is a new entry on one exact version. */
export function appendLearningEventState(db: DatabaseSync, ref: LearningEventVersionReference,
  state: LearningEventProcessingEntry['state'], synthesisRunId: string | null, recordedAt: string): void {
  db.prepare(`INSERT INTO learning_material_event_processing SELECT ?, ?, coalesce(max(sequence), 0) + 1, ?, ?, ?
    FROM learning_material_event_processing WHERE event_key = ? AND version = ?`)
    .run(ref.eventKey, ref.version, state, synthesisRunId, recordedAt, ref.eventKey, ref.version);
}

type ObservationBody = LearningEventObservation & Pick<LearningEventVersion, 'admission' | 'recordedAt'>;
function appendVersion(db: DatabaseSync, eventKey: string, previous: number, body: ObservationBody,
  state: LearningEventProcessingEntry['state'], synthesisRunId: string | null = null): LearningEventVersion {
  const version: LearningEventVersion = { ...body, eventKey, version: previous + 1 };
  db.prepare('INSERT INTO learning_material_event_versions VALUES (?, ?, ?, ?, ?)')
    .run(eventKey, version.version, previous === 0 ? null : previous, version.recordedAt, canonicalJson(version));
  appendLearningEventState(db, version, state, synthesisRunId, version.recordedAt);
  return version;
}

/** A finding's dialogue is stated whole each time, so the turns it no longer names are gone: an answer replaces its own sending marker. */
const isDialogue = ({ kind }: LearningOriginalReference): boolean => kind === 'finding-turn' || kind === 'finding-revision';
/** The record of one decision. A later decision on the same source replaces it and leaves the dialogue in place. */
const isDecisionMaterial = ({ materialKey }: { readonly materialKey: string }): boolean => /^(?:proposal-decision|review-disposition):/u.test(materialKey);
const sameReference = (a: LearningOriginalReference, b: LearningOriginalReference): boolean => a.kind === b.kind && a.id === b.id;

/** The earlier observation without its final decision, the decision's own reason and any instruction quoted from that reason. */
function withoutDecision(observation: LearningEventObservation): LearningEventObservation {
  const { finalDecision, explicitIntent } = observation;
  if (finalDecision === null) return observation;
  const gone = [finalDecision.decision, ...(finalDecision.reason === null ? [] : [finalDecision.reason])];
  return { originals: observation.originals.filter((ref) => !gone.some((entry) => sameReference(entry, ref))),
    materials: observation.materials.filter((material) => !isDecisionMaterial(material)), finalDecision: null,
    explicitIntent: explicitIntent?.kind === 'editor-words' && gone.some((entry) => sameReference(entry, explicitIntent.source)) ? null : explicitIntent };
}

/**
 * One source stays one event. A null decision or instruction adds nothing; a new decision replaces the earlier one, and a button
 * keeps its exact target until the editor presses it on another.
 */
function mergeObservation(before: LearningEventObservation, next: LearningEventObservation): LearningEventObservation {
  const kept = next.finalDecision !== null && next.materials.some(isDecisionMaterial) ? withoutDecision(before) : before;
  const restated = next.originals.some(isDialogue);
  return {
    originals: [...kept.originals.filter((ref) => !(restated && isDialogue(ref)) && !next.originals.some((entry) => sameReference(entry, ref))), ...next.originals],
    materials: [...kept.materials.filter((material) => !next.materials.some((entry) => entry.materialKey === material.materialKey)), ...next.materials],
    finalDecision: next.finalDecision ?? kept.finalDecision,
    explicitIntent: next.explicitIntent === null || kept.explicitIntent?.kind === 'button' && next.explicitIntent.kind !== 'button'
      ? kept.explicitIntent : next.explicitIntent,
  };
}

/** Everything an observation says, in no particular order of its references. */
function observationKey({ originals, materials, finalDecision, explicitIntent }: LearningEventObservation): string {
  return canonicalJson({ originals: originals.map((ref) => canonicalJson(ref)).sort(), materials: materials.map((ref) => canonicalJson(ref)).sort(),
    finalDecision, explicitIntent });
}

/** A card's feedback is a complete sample only after the final decision; a button queues its instruction once before that. */
function intakeState(identity: LearningEventIdentity, next: LearningEventObservation,
  before: { version: LearningEventObservation; state: LearningEventProcessingEntry['state'] } | null): 'incomplete' | 'queued' {
  if (identity.kind !== 'review-finding' || next.finalDecision !== null) return 'queued';
  if (next.explicitIntent?.kind !== 'button') return 'incomplete';
  return before === null || before.state === 'queued' || canonicalJson(before.version.explicitIntent) !== canonicalJson(next.explicitIntent)
    ? 'queued' : 'incomplete';
}

/** An earlier version whose transmission result is unknown holds its successors: sending one would send that material again. */
function hasUnknownOutcome(db: DatabaseSync, eventKey: string): boolean {
  return db.prepare(`SELECT 1 FROM learning_material_event_processing p WHERE event_key = ? AND state = 'outcome-unknown'
    AND NOT EXISTS (SELECT 1 FROM learning_material_event_processing later
      WHERE later.event_key = p.event_key AND later.version = p.version AND later.sequence > p.sequence)`).get(eventKey) !== undefined;
}

/**
 * The originating business writer supplies proven immutable references in its transaction. This is local admission.
 * A new envelope and current source proof are required before an event can leave the device. A later observation of the same
 * identity becomes the event's next version, and an observation that says nothing new is `already-recorded`.
 */
export function recordLearningMaterialEvent(db: DatabaseSync, input: EventInput): IntakeResult {
  if (!db.isTransaction) throw new Error('LEARNING_EVENT_TRANSACTION_REQUIRED');
  const identity = identityOf(input.identity);
  if (identity === null) return { state: 'ineligible', reason: 'kind-not-admitted' };
  const observation = observationOf(input);
  requireReference(identity.kind === 'supervision-directive' || observation.materials.length > 0);
  if (identity.kind === 'word-tracked-edit' || identity.kind === 'manual-edit-journal') {
    requireReference(observation.finalDecision === null && observation.explicitIntent === null);
  }
  requireReference(TOKEN.test(input.businessTaskId) && TOKEN.test(input.editorialDimension) &&
    ['ordinary-production', 'developer-live', 'development-ci'].includes(input.operationalScope) && Number.isFinite(Date.parse(input.recordedAt)));
  const eventKey = sha256Hex(canonicalJson(identity));
  const existing = readLearningMaterialEvent(db, eventKey);
  // One source file counts once, in the Book that first recorded it.
  if (existing !== null && existing.event.bookId !== input.bookId) return { state: 'already-recorded', eventKey };

  const merged = existing === null ? observation : mergeObservation(existing.version, observation);
  const standing = admissionOf(db, input.bookId, merged.materials);
  if ('reason' in standing) {
    // Nothing new is kept, and the decision it replaces no longer speaks for the source.
    if (observation.finalDecision !== null && canonicalJson(observation.finalDecision) !== canonicalJson(existing?.version.finalDecision ?? null)) {
      withdrawLearningDecision(db, identity, observation.finalDecision.decision, input.recordedAt);
    }
    return { state: 'ineligible', reason: standing.reason === 'material-deferred' ? 'material-excluded' : standing.reason };
  }
  const { admission } = standing;
  if (existing === null) {
    const event: LearningMaterialEvent = { schema: 'ai7.learning-material-event/1', eventKey, identity, bookId: input.bookId,
      businessTaskId: input.businessTaskId, editorialDimension: input.editorialDimension, operationalScope: input.operationalScope,
      recordedAt: input.recordedAt };
    return transact(db, () => {
      db.prepare('INSERT INTO learning_material_events VALUES (?, ?, ?, ?, ?)').run(eventKey, identity.kind, input.bookId, event.recordedAt, canonicalJson(event));
      return { state: 'recorded', event, version: appendVersion(db, eventKey, 0, { ...merged, admission, recordedAt: input.recordedAt },
        intakeState(identity, merged, null)) };
    });
  }
  const before = { version: existing.version, state: readLearningEventProcessing(db, eventKey, existing.version.version)!.state };
  // The Word source digest is the sample: importing the same file again adds its import record and no evidence.
  const said = identity.kind === 'word-tracked-edit' ? { ...merged, originals: existing.version.originals } : merged;
  if (observationKey(said) === observationKey(existing.version)) return { state: 'already-recorded', eventKey };
  const version = appendVersion(db, eventKey, existing.version.version, { ...merged, admission, recordedAt: input.recordedAt },
    hasUnknownOutcome(db, eventKey) ? 'held' : intakeState(identity, merged, before));
  return { state: 'recorded', event: existing.event, version };
}

/**
 * The editor took back this source's final decision. Withdrawal is not collection, so it applies while learning is off. A card
 * that still has its dialogue or its button waits for the next decision; any other source has nothing left to say.
 */
export function withdrawLearningDecision(db: DatabaseSync, identity: LearningEventIdentity, reversal: LearningOriginalReference,
  recordedAt: string): LearningEventVersion | null {
  if (!db.isTransaction) throw new Error('LEARNING_EVENT_TRANSACTION_REQUIRED');
  const named = identityOf(identity);
  const existing = named === null ? null : readLearningMaterialEvent(db, sha256Hex(canonicalJson(named)));
  if (existing === null || existing.version.finalDecision === null) return null;
  const { event, version } = existing;
  const rest = withoutDecision(version);
  const state = event.identity.kind === 'review-finding' && (rest.originals.some(isDialogue) || rest.explicitIntent !== null)
    ? intakeState(event.identity, rest, { version, state: readLearningEventProcessing(db, event.eventKey, version.version)!.state }) : 'withdrawn';
  return appendVersion(db, event.eventKey, version.version, { ...rest, originals: [...rest.originals, originalOf(reversal)],
    admission: version.admission, recordedAt }, state);
}

/** Suspends an event its exclusions reach, and readmits one they no longer do with the admission it has now. */
function reevaluateEvent(db: DatabaseSync, { event, version }: { event: LearningMaterialEvent; version: LearningEventVersion }, at: string,
  controls?: ReturnType<EditorialLearningLedger['wordImportControlPins']>): void {
  const latest = readLearningEventProcessing(db, event.eventKey, version.version)!;
  // The pass in flight rechecks its own sources, and settling it comes back here.
  if (latest.state === 'processing' || latest.state === 'outcome-unknown' ||
    (latest.state === 'held' && latest.synthesisRunId !== null) || hasUnknownOutcome(db, event.eventKey)) return;
  const suspended = latest.state === 'withdrawn' || latest.state === 'held';
  const standing = admissionOf(db, event.bookId, version.materials, controls);
  if ('reason' in standing) {
    // The switch alone pauses everything at once and leaves each event as it stands.
    if (standing.reason === 'disabled') return;
    const state = standing.reason === 'material-deferred' ? 'held' : 'withdrawn';
    if (latest.state !== state) appendLearningEventState(db, version, state, null, at);
    return;
  }
  const { admission } = standing;
  if (!suspended && admission.scope === version.admission.scope) return;
  // What it was before the suspension, or before this version was held from the start.
  const standingBefore = db.prepare(`SELECT state, synthesis_run_id FROM learning_material_event_processing
    WHERE event_key = ? AND version = ? AND state NOT IN ('held', 'withdrawn', 'processing') ORDER BY sequence DESC LIMIT 1`).get(event.eventKey, version.version);
  if (standingBefore === undefined) return;
  appendVersion(db, event.eventKey, version.version, { originals: version.originals, materials: version.materials,
    finalDecision: version.finalDecision, explicitIntent: version.explicitIntent, admission, recordedAt: at },
  String(standingBefore.state) as LearningEventProcessingEntry['state'], standingBefore.synthesis_run_id as string | null);
}

/** After the editor changes a Book's exclusion or decides about some of its materials, in that change's transaction. */
export function reevaluateLearningEvents(db: DatabaseSync, bookId: string, materialKeys: readonly string[] | null, at = new Date().toISOString()): void {
  if (!db.isTransaction) throw new Error('LEARNING_EVENT_TRANSACTION_REQUIRED');
  const controls = new EditorialLearningLedger(db).wordImportControlPins(bookId);
  for (const row of db.prepare('SELECT event_key FROM learning_material_events WHERE book_id = ?').all(bookId)) {
    const found = readLearningMaterialEvent(db, String(row.event_key))!;
    if (materialKeys === null || found.version.materials.some(({ materialKey }) => materialKeys.includes(materialKey))) reevaluateEvent(db, found, at, controls);
  }
}
