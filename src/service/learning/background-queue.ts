import type { DatabaseSync } from 'node:sqlite';
import type { TrustedOperationalScope } from '../../shared/protocol.js';
import type { LearningBatch, LearningEventKind, LearningEventVersionReference, LearningPassStatus, LearningQueueProjection, LearningSignalStanding } from '../../shared/protocol/learning.js';
import { isAuthorReturn } from './author-returns.js';
import { BACKGROUND_LEARNING } from './configuration.js';
import { appendLearningEventState, readLearningMaterialEvent, reevaluateLearningEvents } from './material-events.js';

/**
 * The durable idle queue over the learning events (ADR 0109 §2). One pass takes one Book's events, so no request mixes two Books'
 * words. The pass owner creates its Run, claims the batch beside it, and settles the batch with what became of the request; all
 * three happen in that owner's transactions.
 */

/** The latest version of every event with where it stands, and since when it has waited without being processed. */
const STANDING = `WITH latest AS (SELECT event_key, max(version) version FROM learning_material_event_versions GROUP BY event_key),
  standing AS (SELECT l.event_key, l.version, p.state FROM latest l JOIN learning_material_event_processing p
    ON p.event_key = l.event_key AND p.version = l.version AND p.sequence =
      (SELECT max(sequence) FROM learning_material_event_processing WHERE event_key = l.event_key AND version = l.version))`;

interface Queued extends LearningEventVersionReference {
  readonly kind: LearningEventKind;
  readonly bookId: string;
  readonly explicit: boolean;
  readonly queuedAt: string;
}

/** Oldest first. A revised reason never moves an event back: it waits since it was first queued after its last pass. */
function queuedEvents(db: DatabaseSync, scope: TrustedOperationalScope): Queued[] {
  return db.prepare(`${STANDING} SELECT s.event_key, s.version, e.kind, e.book_id, json_extract(v.canonical_json, '$.explicitIntent.kind') intent,
      (SELECT min(p.recorded_at) FROM learning_material_event_processing p WHERE p.event_key = s.event_key AND p.state = 'queued' AND NOT EXISTS (
        SELECT 1 FROM learning_material_event_processing done WHERE done.event_key = p.event_key AND done.state = 'processed' AND
          (done.version > p.version OR done.version = p.version AND done.sequence > p.sequence))) queued_at
    FROM standing s JOIN learning_material_events e USING (event_key) JOIN learning_material_event_versions v USING (event_key, version)
    WHERE s.state = 'queued' AND json_extract(e.canonical_json, '$.operationalScope') = ? ORDER BY queued_at, e.rowid`).all(scope).map((row) => ({
    eventKey: String(row.event_key), version: Number(row.version), kind: String(row.kind) as LearningEventKind, bookId: String(row.book_id),
    explicit: row.intent !== null, queuedAt: String(row.queued_at),
  }));
}

type Group = { trigger: 'explicit' | 'word-import' | 'ordinary'; members: Queued[] };
function groupsOf(events: readonly Queued[]): Group[] {
  const groups = new Map<string, Group>();
  for (const event of events) {
    const trigger = event.explicit ? 'explicit' : event.kind === 'word-tracked-edit' ? 'word-import' : 'ordinary';
    const key = trigger === 'word-import' ? event.eventKey : `${trigger}:${event.bookId}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { trigger, members: [event] });
    else group.members.push(event);
  }
  // The editor's explicit instructions first, then whichever has waited longest.
  return [...groups.values()].sort((a, b) => Number(b.trigger === 'explicit') - Number(a.trigger === 'explicit'));
}

function runInFlight(db: DatabaseSync): string | null {
  const row = db.prepare(`SELECT synthesis_run_id FROM learning_material_event_processing p WHERE state = 'processing' AND NOT EXISTS (
    SELECT 1 FROM learning_material_event_processing later WHERE later.event_key = p.event_key AND later.version = p.version
      AND later.sequence > p.sequence) LIMIT 1`).get();
  return row === undefined ? null : String(row.synthesis_run_id);
}

/**
 * The next batch that is due, or `null` while a pass is in flight or nothing has waited long enough. `standing` reads what became
 * of a manual edit since: one the editor overwrote is withdrawn here, and one they undid is passed over while it stays so, as is what
 * came with an author's confirmed return.
 */
export function dueLearningBatch(db: DatabaseSync, input: {
  readonly scope: TrustedOperationalScope; readonly now: number;
  readonly standing: (bookId: string, materialKey: string) => LearningSignalStanding | null;
}): LearningBatch | null {
  if (!db.isTransaction) throw new Error('LEARNING_EVENT_TRANSACTION_REQUIRED');
  if (runInFlight(db) !== null) return null;
  const { triggerEvents, maxBatchEvents, maxWaitMs } = BACKGROUND_LEARNING.queue;
  const usable = (event: Queued): boolean => {
    const found = readLearningMaterialEvent(db, event.eventKey, event.version)!;
    if (event.kind !== 'manual-edit-journal') return !isAuthorReturn(db, found.event);
    const standing = input.standing(event.bookId, found.version.materials[0]!.materialKey);
    if (standing === null || standing === 'superseded') appendLearningEventState(db, event, 'withdrawn', null, new Date(input.now).toISOString());
    return standing === 'book' || standing === 'house';
  };
  for (const { trigger, members } of groupsOf(queuedEvents(db, input.scope))) {
    const events: Queued[] = [];
    for (const event of members) {
      if (events.length === maxBatchEvents) break;
      if (usable(event)) events.push(event);
    }
    const first = events[0];
    if (first === undefined) continue;
    const due = trigger !== 'ordinary' ? trigger : events.length >= triggerEvents ? 'threshold'
      : input.now - Date.parse(first.queuedAt) >= maxWaitMs ? 'deadline' : null;
    if (due !== null) return { bookId: first.bookId, trigger: due, events: events.map(({ eventKey, version }) => ({ eventKey, version })) };
  }
  return null;
}

/** Takes the batch for the Run created beside it. Refuses one that moved since it was selected, or a second pass. */
export function claimLearningBatch(db: DatabaseSync, batch: LearningBatch, synthesisRunId: string, at = new Date().toISOString()): void {
  if (!db.isTransaction) throw new Error('LEARNING_EVENT_TRANSACTION_REQUIRED');
  const queued = db.prepare(`${STANDING} SELECT 1 FROM standing WHERE event_key = ? AND version = ? AND state = 'queued'`);
  if (runInFlight(db) !== null || batch.events.length === 0 || batch.events.some(({ eventKey, version }) => queued.get(eventKey, version) === undefined)) {
    throw new Error('LEARNING_BATCH_STALE');
  }
  for (const event of batch.events) {
    appendLearningEventState(db, event, 'processing', synthesisRunId, at);
    db.prepare('INSERT INTO learning_synthesis_events VALUES (?, ?, ?)').run(synthesisRunId, event.eventKey, event.version);
  }
}

/** The exact versions one pass took. They are what it considered, never by themselves the evidence of a rule. */
export function learningBatchEvents(db: DatabaseSync, synthesisRunId: string): LearningEventVersionReference[] {
  return db.prepare('SELECT event_key, event_version FROM learning_synthesis_events WHERE synthesis_run_id = ? ORDER BY event_key').all(synthesisRunId)
    .map((row) => ({ eventKey: String(row.event_key), version: Number(row.event_version) }));
}

/**
 * What became of one claimed pass: `processed` with or without a rule, `requeue` only when nothing was sent, `held` when the
 * service refused its result, `outcome-unknown` when the request may have arrived. An unknown pass is never taken again by itself.
 */
export function settleLearningBatch(db: DatabaseSync, synthesisRunId: string, outcome: 'processed' | 'requeue' | 'held' | 'outcome-unknown',
  at = new Date().toISOString()): void {
  if (!db.isTransaction) throw new Error('LEARNING_EVENT_TRANSACTION_REQUIRED');
  for (const taken of learningBatchEvents(db, synthesisRunId)) {
    const current = db.prepare(`SELECT state, synthesis_run_id FROM learning_material_event_processing WHERE event_key = ? AND version = ?
      ORDER BY sequence DESC LIMIT 1`).get(taken.eventKey, taken.version)!;
    if (current.state !== 'processing' || current.synthesis_run_id !== synthesisRunId) continue;
    appendLearningEventState(db, taken, outcome === 'requeue' ? 'queued' : outcome, outcome === 'requeue' ? null : synthesisRunId, at);
    const { event, version } = readLearningMaterialEvent(db, taken.eventKey)!;
    if (version.version !== taken.version) {
      const later = db.prepare(`SELECT state FROM learning_material_event_processing WHERE event_key = ? AND version = ?
        ORDER BY sequence DESC LIMIT 1`).get(taken.eventKey, version.version)!.state;
      // What arrived meanwhile repeats the material of an uncertain send; a button whose pass never left still waits for one.
      if (outcome === 'outcome-unknown' && later === 'queued') appendLearningEventState(db, version, 'held', null, at);
      if (outcome === 'requeue' && later === 'incomplete' && version.explicitIntent?.kind === 'button') appendLearningEventState(db, version, 'queued', null, at);
    }
    // An exclusion made while the pass was in flight reaches its events now.
    reevaluateLearningEvents(db, event.bookId, version.materials.map(({ materialKey }) => materialKey), at);
  }
}

/** After an interruption: a pass that had begun executing may have been sent and stays unknown; any other returns to the queue. */
export function recoverLearningBatches(db: DatabaseSync, at = new Date().toISOString()): void {
  for (let runId = runInFlight(db); runId !== null; runId = runInFlight(db)) {
    const possibleSend = db.prepare("SELECT 1 FROM analysis_run_states WHERE run_record_id = ? AND state = 'executing'").get(runId) !== undefined;
    settleLearningBatch(db, runId, possibleSend ? 'outcome-unknown' : 'requeue', at);
  }
}

/**
 * The ten latest passes, and up to ten older ones whose outcome is still unknown, from what each left on its own events: a pass
 * that left nothing but its claim is either still running or returned its events unsent.
 */
function passStatuses(db: DatabaseSync): LearningPassStatus[] {
  return db.prepare(`WITH shown AS (SELECT * FROM (SELECT rowid position, * FROM analysis_run_records
        WHERE run_record_id IN (SELECT synthesis_run_id FROM learning_synthesis_events) ORDER BY rowid DESC LIMIT 10)
      UNION SELECT * FROM (SELECT rowid position, * FROM analysis_run_records
        WHERE run_record_id IN (SELECT synthesis_run_id FROM learning_material_event_processing WHERE state = 'outcome-unknown') ORDER BY rowid DESC LIMIT 10))
    SELECT shown.run_record_id, shown.recorded_at, (SELECT count(*) FROM learning_synthesis_events e WHERE e.synthesis_run_id = shown.run_record_id) events,
      (SELECT p.state FROM learning_synthesis_events e JOIN learning_material_event_processing p ON p.event_key = e.event_key AND p.version = e.event_version
        WHERE e.synthesis_run_id = shown.run_record_id AND p.synthesis_run_id = e.synthesis_run_id AND p.state <> 'processing'
        ORDER BY p.state = 'outcome-unknown' DESC, p.state = 'processed' DESC LIMIT 1) left_state,
      (SELECT json_extract(a.canonical_json, '$.reservedTokens') FROM analysis_run_authorizations a WHERE a.authorization_id = shown.authorization_id) reserved,
      (SELECT json_extract(o.canonical_json, '$.usage') FROM analysis_task_outcomes o WHERE o.run_record_id = shown.run_record_id) usage
    FROM shown ORDER BY position DESC`).all().map((row) => {
    const runId = String(row.run_record_id);
    const outcome = row.left_state === 'outcome-unknown' ? 'unknown' : row.left_state === 'processed' ? 'completed' : row.left_state === 'held' ? 'refused'
      : runInFlight(db) === runId ? 'running' : 'not-sent';
    return { runId, outcome, events: Number(row.events), startedAt: String(row.recorded_at), reservedTokens: Number(row.reserved), usedTokens: usedTokens(row.usage),
      automaticRetry: outcome === 'not-sent' };
  });
}

const usedTokens = (usage: unknown): number | null => typeof usage !== 'string' ? null
  : Object.values(JSON.parse(usage) as Record<string, number>).reduce((sum, count) => sum + count, 0);

/** Counts and times for 学习设置, from the ledger alone: no source is opened to show them. */
export function inspectLearningEventQueue(db: DatabaseSync, scope: TrustedOperationalScope):
  Pick<LearningQueueProjection, 'queued' | 'incomplete' | 'held' | 'outcomeUnknown' | 'nextEligibleAt' | 'currentRunId' | 'recentPasses' | 'passStatus'> {
  const counts = new Map(db.prepare(`${STANDING} SELECT s.state, count(*) total FROM standing s JOIN learning_material_events e USING (event_key)
    WHERE json_extract(e.canonical_json, '$.operationalScope') = ? GROUP BY s.state`).all(scope).map((row) => [String(row.state), Number(row.total)]));
  const { triggerEvents, maxWaitMs } = BACKGROUND_LEARNING.queue;
  const due = groupsOf(queuedEvents(db, scope)).map(({ trigger, members }) => trigger !== 'ordinary' ? members[0]!.queuedAt
    : members[triggerEvents - 1]?.queuedAt ?? new Date(Date.parse(members[0]!.queuedAt) + maxWaitMs).toISOString()).sort();
  return { queued: counts.get('queued') ?? 0, incomplete: counts.get('incomplete') ?? 0, held: counts.get('held') ?? 0,
    outcomeUnknown: counts.get('outcome-unknown') ?? 0, nextEligibleAt: due[0] ?? null, currentRunId: runInFlight(db),
    passStatus: passStatuses(db),
    recentPasses: db.prepare(`SELECT r.run_record_id, (SELECT state FROM analysis_run_states WHERE run_record_id = r.run_record_id ORDER BY sequence DESC LIMIT 1) state,
        (SELECT json_extract(canonical_json, '$.usage') FROM analysis_task_outcomes WHERE run_record_id = r.run_record_id) usage
      FROM analysis_run_records r WHERE r.run_record_id IN (SELECT synthesis_run_id FROM learning_synthesis_events) ORDER BY r.rowid DESC LIMIT 10`).all()
      .map((row) => ({ runId: String(row.run_record_id), state: String(row.state), tokensUsed: usedTokens(row.usage) })) };
}
