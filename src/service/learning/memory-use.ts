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

/** The editor can select an earlier draft. Follow each edited unit back to its last regeneration on that
 * basis, stopping at a discarded resolution. A later regeneration replaces even an identical answer. */
function conflictVersions(db: DatabaseSync, decisionId: string): string[] {
  const rows = db.prepare(`SELECT d.units_json, json_extract(d.canonical_json, '$.regeneration') AS regeneration
    FROM proposal_item_decisions p JOIN proposal_change_items i USING (item_id)
    JOIN proposal_conflict_outcomes o ON o.new_mark_id = i.mark_id
    JOIN proposal_conflict_drafts chosen ON chosen.draft_id = o.draft_id
    JOIN proposal_conflict_drafts d ON d.mark_id = chosen.mark_id AND d.basis_digest = chosen.basis_digest AND d.ordinal <= chosen.ordinal
    WHERE p.decision_id = ? ORDER BY d.ordinal DESC`).iterate(decisionId);
  const settled = new Set<number>();
  const versions: string[] = [];
  for (const row of rows) {
    const units = JSON.parse(String(row.units_json)) as { resolution: string | null }[];
    units.forEach((unit, index) => { if (unit.resolution !== 'edited') settled.add(index); });
    if (row.regeneration !== null) {
      const source = JSON.parse(String(row.regeneration)) as { unitIndex: number; memoryVersionIds?: string[] };
      if (!settled.has(source.unitIndex)) versions.push(...source.memoryVersionIds ?? []);
      settled.add(source.unitIndex);
    }
    if (settled.size === units.length) break;
  }
  return versions;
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
  if (decision.kind === 'proposal-decision' && conflictVersions(db, decision.id).some((id) => versions.has(id))) return true;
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

/** The latest review that sent a request, of one Book or of any, with the rules it carried in any of their versions. */
export function latestReviewUse(db: DatabaseSync, bookId: string | null): { title: string; startedAt: string; itemIds: ReadonlySet<string> } | null {
  const row = db.prepare(`SELECT v.review_run_id, v.created_at, b.title FROM review_runs v JOIN books b USING (book_id)
    WHERE (?1 IS NULL OR v.book_id = ?1) AND EXISTS (SELECT 1 FROM json_each(v.canonical_json, '$.categories') c
      JOIN analysis_run_records r ON r.task_intent_id = json_extract(c.value, '$.task.taskIntentId')
      JOIN analysis_execution_attempts t ON t.run_record_id = r.run_record_id JOIN analysis_harness_spans s USING (attempt_id)
      WHERE json_type(s.canonical_json, '$.payloadDigest') = 'text') ORDER BY v.rowid DESC LIMIT 1`).get(bookId);
  if (row === undefined) return null;
  const { versionIds } = inspectMemoryUse(db, { runId: String(row.review_run_id) });
  const items = db.prepare('SELECT DISTINCT item_id FROM background_memory_versions WHERE version_id IN (SELECT value FROM json_each(?))').all(JSON.stringify(versionIds));
  return { title: String(row.title), startedAt: String(row.created_at), itemIds: new Set(items.map((item) => String(item.item_id))) };
}

/**
 * The exact memory versions one run carried (ADR 0109 §3): an analysis Run, a whole Review Run, a dialogue attempt or a quick
 * suggestion's task, including a saved regeneration request. An editor-authored line names the house version that published it.
 */
export function inspectMemoryUse(db: DatabaseSync, input: BackgroundLearningOperations['inspectLearningMemoryUse']['input']):
  BackgroundLearningOperations['inspectLearningMemoryUse']['output'] {
  requireStore(UUID_PATTERN.test(input.runId), 'LEARNING_INPUT_INVALID', '任务标识无效。');
  const runs = db.prepare(`SELECT run_record_id FROM analysis_run_records WHERE run_record_id = ?1 UNION
    SELECT r.run_record_id FROM review_runs v, json_each(v.canonical_json, '$.categories') c
      JOIN analysis_run_records r ON r.task_intent_id = json_extract(c.value, '$.task.taskIntentId') WHERE v.review_run_id = ?1`).all(input.runId);
  const attempt = db.prepare('SELECT b.canonical_json FROM dialogue_attempts a LEFT JOIN dialogue_execution_bindings b USING (attempt_id) WHERE a.attempt_id = ?').get(input.runId);
  const known = runs.length > 0 || db.prepare('SELECT 1 FROM review_runs WHERE review_run_id = ?').get(input.runId) !== undefined;
  let versions = known ? runs.flatMap((row) => versionsOfRun(db, String(row.run_record_id)))
    : attempt !== undefined ? attempt.canonical_json === null ? [] : versionsOf(attempt.canonical_json) : versionsOfMarks(db, input.runId);
  if (versions === null) {
    const row = db.prepare(`SELECT json_extract(canonical_json, '$.regeneration.memoryVersionIds') AS ids
      FROM proposal_conflict_drafts WHERE json_extract(canonical_json, '$.regeneration.requestId') = ?`).get(input.runId);
    if (row !== undefined) versions = JSON.parse(String(row.ids)) as string[];
  }
  requireStore(versions !== null, 'LEARNING_INPUT_INVALID', '没有这次任务的记录。');
  return { versionIds: [...new Set(versions)] };
}
