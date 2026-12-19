import type { DatabaseSync } from 'node:sqlite';
import { canonicalJson, isRecord, parseCanonicalJson, sha256Hex } from './analysis/canonical.js';
import { clarificationPromptContractDigest } from './provider/clarification-contract.js';
import { procedureBasePromptDigest } from './procedures/execution.js';

export const HISTORY_ONLY = '这份成品使用了以前的模板，仅供查阅。请按当前模板重新准备并核对计划。';

/** A row digest alone does not authorize a historical reader. Bind the exact archived input to the
 * approved envelope, terminal outcome and immutable result of the same task, kind and book. */
export function settledTaskResult(db: DatabaseSync, task: string, kind: string, book: string, digest: string): Record<string, unknown> | null {
  const row = db.prepare(`SELECT p.canonical_json plan, p.sha256 plan_hash, p.plan_version,
      e.canonical_json execution, e.sha256 execution_hash, r.run_record_id, v.revision_id,
      v.canonical_json revision, v.sha256 revision_hash, o.canonical_json outcome, o.sha256 outcome_hash, o.classification
    FROM analysis_task_intents t JOIN analysis_run_authorizations a ON a.task_intent_id = t.task_intent_id
    JOIN analysis_plan_records p ON p.task_intent_id = t.task_intent_id AND p.component = 'plan-envelope' AND p.sha256 = a.plan_envelope_sha256
    JOIN analysis_plan_records e ON e.task_intent_id = p.task_intent_id AND e.plan_version = p.plan_version AND e.component = 'execution-plan'
    JOIN analysis_run_records r ON r.task_intent_id = t.task_intent_id AND r.authorization_id = a.authorization_id
    JOIN analysis_task_outcomes o ON o.run_record_id = r.run_record_id AND o.task_intent_id = t.task_intent_id
    JOIN analysis_result_set_revisions v ON v.revision_id = o.result_set_revision_id AND v.run_record_id = r.run_record_id AND v.task_intent_id = t.task_intent_id
    JOIN analysis_result_sets s ON s.result_set_id = v.result_set_id AND s.kind = t.kind AND s.book_id = t.book_id
    WHERE t.task_intent_id = ? AND t.kind = ? AND t.book_id = ? AND o.classification IN ('completed', 'completed-with-gaps')
      AND o.classification = (SELECT state FROM analysis_run_states WHERE run_record_id = r.run_record_id ORDER BY sequence DESC LIMIT 1)`)
    .get(task, kind, book);
  if (row === undefined) return null;
  const read = (name: string) => {
    const json = row[name];
    if (typeof json !== 'string' || sha256Hex(json) !== row[name + '_hash']) return null;
    const value = parseCanonicalJson(json);
    return isRecord(value) && canonicalJson(value) === json ? value : null;
  };
  const plan = read('plan'), execution = read('execution'), revision = read('revision'), outcome = read('outcome');
  if (!plan || !execution || !revision || !outcome || plan.taskIntentId !== task || plan.planVersion !== row.plan_version ||
      plan.executionPlanDigest !== row.execution_hash || (execution.materialReferenceBasePromptContractDigest ?? procedureBasePromptDigest(plan)) !== digest ||
      outcome.taskIntentId !== task || outcome.runRecordId !== row.run_record_id || outcome.classification !== row.classification ||
      outcome.resultSetRevisionId !== row.revision_id || revision.revisionId !== row.revision_id ||
      !isRecord(revision.provenance) || revision.provenance.runRecordId !== row.run_record_id ||
      revision.provenance.taskIntentId !== task || revision.provenance.planVersion !== row.plan_version ||
      !isRecord(revision.bindingPin) || revision.bindingPin.promptContractDigest !== plan.promptContractDigest ||
      !isRecord(revision.manuscriptPin) || revision.manuscriptPin.bookId !== book) return null;
  return revision;
}

export function matchesTaskDigest(digest: string, build: () => string): boolean {
  try {
    const actual = build();
    return actual === digest || clarificationPromptContractDigest(actual) === digest;
  } catch {
    return false;
  }
}
