import type { DatabaseSync } from 'node:sqlite';
import type { BackgroundLearningOperations, LearningOriginalReference } from '../../shared/protocol/learning.js';
import { UUID_PATTERN, isRecord } from '../analysis/canonical.js';
import { HouseReviewPreferenceLedger } from '../house-review-preference.js';
import { requireStore } from '../store-records.js';

/** The versions of one frozen memory snapshot, as a plan or a dialogue binding recorded it. */
function versionsOf(record: unknown): string[] {
  const memory = (JSON.parse(String(record)) as { editorialMemory?: { lines: ReadonlyArray<{ versionId: string }> } }).editorialMemory;
  return memory?.lines.map((line) => line.versionId) ?? [];
}

/** A quick suggestion has no plan: its marks keep the versions the one request behind them carried. */
function versionsOfMarks(db: DatabaseSync, taskId: string): string[] | null {
  const mark = db.prepare('SELECT basis_json FROM editorial_marks WHERE source_task_id = ? ORDER BY created_at LIMIT 1').get(taskId);
  if (mark === undefined) return null;
  const basis: unknown = JSON.parse(String(mark.basis_json));
  return isRecord(basis) && Array.isArray(basis.memoryVersionIds) ? basis.memoryVersionIds.map(String) : [];
}

/** Every memory version the requests of one business task could carry: its plans, its dialogue rounds or its quick request. */
function versionsOfTask(db: DatabaseSync, taskId: string): string[] {
  const records = db.prepare(`SELECT canonical_json FROM analysis_plan_records WHERE task_intent_id = ?1 AND component = 'plan-envelope'
    UNION ALL SELECT b.canonical_json FROM dialogue_attempts a JOIN dialogue_execution_bindings b USING (attempt_id) WHERE a.dialogue_id = ?1`).all(taskId);
  return records.length === 0 ? versionsOfMarks(db, taskId) ?? [] : records.flatMap((row) => versionsOf(row.canonical_json));
}

/**
 * Whether a suggestion behind this editor decision came from a request that carried any version of the memory, so accepting
 * it cannot count for that memory (ADR 0109 §2). Suggestions sharing one decision share the answer.
 */
export function decisionCarriedMemory(db: DatabaseSync, decision: Pick<LearningOriginalReference, 'kind' | 'id'>, itemId: string): boolean {
  const versions = new Set(db.prepare('SELECT version_id FROM background_memory_versions WHERE item_id = ?').all(itemId).map((row) => String(row.version_id)));
  return db.prepare(`SELECT DISTINCT json_extract(e.canonical_json, '$.businessTaskId') AS task_id FROM learning_material_events e
    JOIN learning_material_event_versions v USING (event_key)
    WHERE json_extract(v.canonical_json, '$.finalDecision.decision.kind') = ? AND json_extract(v.canonical_json, '$.finalDecision.decision.id') = ?`)
    .all(decision.kind, decision.id).some((row) => versionsOfTask(db, String(row.task_id)).some((versionId) => versions.has(versionId)));
}

/** One analysis Run's carried versions, its review pin's house version included; none before its first request left. */
function versionsOfRun(db: DatabaseSync, runRecordId: string): string[] {
  const row = db.prepare(`SELECT r.task_intent_id, p.canonical_json FROM analysis_run_records r
    JOIN analysis_run_authorizations a USING (authorization_id)
    JOIN analysis_plan_records p ON p.sha256 = a.plan_envelope_sha256 AND p.component = 'plan-envelope'
    WHERE r.run_record_id = ?1 AND EXISTS (SELECT 1 FROM analysis_execution_attempts t JOIN analysis_harness_spans s USING (attempt_id)
      WHERE t.run_record_id = ?1 AND json_type(s.canonical_json, '$.payloadDigest') = 'text')`).get(runRecordId);
  if (row === undefined) return [];
  const pin = new HouseReviewPreferenceLedger(db).pinned(String(row.task_intent_id));
  return [...pin === null ? [] : [pin.versionId], ...versionsOf(row.canonical_json)];
}

/**
 * The exact memory versions one run carried (ADR 0109 §3): an analysis Run, a whole Review Run, a dialogue attempt or a quick
 * suggestion's task. An editor-authored line names the house version that published it.
 */
export function inspectMemoryUse(db: DatabaseSync, input: BackgroundLearningOperations['inspectLearningMemoryUse']['input']):
  BackgroundLearningOperations['inspectLearningMemoryUse']['output'] {
  requireStore(UUID_PATTERN.test(input.runId), 'LEARNING_INPUT_INVALID', '任务标识无效。');
  const runs = db.prepare(`SELECT run_record_id FROM analysis_run_records WHERE run_record_id = ?1 UNION
    SELECT r.run_record_id FROM review_runs v, json_each(v.canonical_json, '$.categories') c
      JOIN analysis_run_records r ON r.task_intent_id = json_extract(c.value, '$.task.taskIntentId') WHERE v.review_run_id = ?1`).all(input.runId);
  const attempt = db.prepare('SELECT b.canonical_json FROM dialogue_attempts a LEFT JOIN dialogue_execution_bindings b USING (attempt_id) WHERE a.attempt_id = ?').get(input.runId);
  const known = runs.length > 0 || db.prepare('SELECT 1 FROM review_runs WHERE review_run_id = ?').get(input.runId) !== undefined;
  const versions = known ? runs.flatMap((row) => versionsOfRun(db, String(row.run_record_id)))
    : attempt !== undefined ? attempt.canonical_json === null ? [] : versionsOf(attempt.canonical_json) : versionsOfMarks(db, input.runId);
  requireStore(versions !== null, 'LEARNING_INPUT_INVALID', '没有这次任务的记录。');
  return { versionIds: [...new Set(versions)] };
}
