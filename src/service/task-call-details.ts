import type { DatabaseSync } from 'node:sqlite';
import { sha256Hex } from './analysis/canonical.js';
import { runReportDigest, type RunReportRecord } from './analysis/run-report.js';
import type { TaskCallDetail, TaskTokenPair } from '../shared/protocol/task-plan.js';

function add(pair: TaskTokenPair, delta: TaskTokenPair): void {
  pair.inputTokens += delta.inputTokens;
  pair.outputTokens += delta.outputTokens;
}

const count = (n: number): boolean => Number.isSafeInteger(n) && n >= 0;

/** A gap with no usage receipt is unknown. A successful retry cannot identify the
 * cost of its predecessor from the combined row. Neither case licenses a split. */
export function summarizeCalls(report: RunReportRecord, model: string | null, route: string | null,
  elapsedMs: number | null, repeatedInputs: number | null): TaskCallDetail | null {
  const stages = Object.values(report.usagePerStage);
  if (!stages.length || stages.some(s => !count(s.requests) || !count(s.inputTokens) || !count(s.outputTokens))) return null;
  const calls = stages.reduce((n, s) => n + s.requests, 0);
  const totals = { inputTokens: 0, outputTokens: 0 };
  for (const stage of stages) add(totals, stage);
  const known = !stages.some(s => s.requests && !s.inputTokens && !s.outputTokens) &&
    !report.unitRows.some(row => row.attempts > 0 && row.usage === null);
  const valid = { inputTokens: 0, outputTokens: 0 };
  const failed = { ...valid };
  let attributable = known;
  for (const row of report.unitRows) {
    if (row.attempts === 0) continue;
    if (!row.usage || row.attempts > 1 || row.gapCode === 'outcome-unknown') { attributable = false; break; }
    add(row.state === 'closed' ? valid : failed, row.usage);
  }
  // Additional synthesis, sampling or tool work can only be allocated if the
  // entire report succeeded without gaps or retries.
  if (known && report.classification === 'completed' && !report.units.retried && !report.failures.length &&
      !failed.inputTokens && !failed.outputTokens) Object.assign(valid, totals);
  const exact = totals.inputTokens === valid.inputTokens + failed.inputTokens && totals.outputTokens === valid.outputTokens + failed.outputTokens;
  return { model, route, elapsedMs, calls, retries: report.units.retried, repeatedInputs,
    inputTokens: known ? totals.inputTokens : null, outputTokens: known ? totals.outputTokens : null,
    cacheReadTokens: report.usagePerStage.units.reportedCacheReadTokens ?? null, split: attributable && exact ? { valid, failed } : null };
}

/** Detail only for a finished plan, never a polling or list query. Keep hashes and text local. */
export function taskCallDetails(db: DatabaseSync, ids: readonly string[]): Array<TaskCallDetail | null> {
  if (!ids.length) return [];
  const rows = db.prepare(`SELECT r.run_record_id id, r.task_intent_id task, o.canonical_json outcome, o.sha256 digest,
    a.started_at started, b.canonical_json binding, b.sha256 bindingDigest,
    a.attempt_id attempt FROM analysis_run_records r
    LEFT JOIN analysis_task_outcomes o USING(run_record_id)
    LEFT JOIN analysis_execution_attempts a USING(run_record_id)
    LEFT JOIN analysis_execution_bindings b USING(attempt_id)
    WHERE r.task_intent_id IN (${ids.map(() => '?').join(',')}) ORDER BY r.rowid`).all(...ids);
  const seen = new Set<string>();
  const spans = db.prepare('SELECT canonical_json, sha256 FROM analysis_harness_spans WHERE attempt_id=? ORDER BY ordinal');
  return rows.map(row => {
    try {
      if (typeof row.outcome !== 'string' || sha256Hex(row.outcome) !== row.digest) return null;
      const { report, reportDigest } = JSON.parse(row.outcome) as { report: RunReportRecord; reportDigest: string };
      if (!report || report.runRecordId !== row.id || report.taskIntentId !== row.task || runReportDigest(report) !== reportDigest) return null;
      const binding = typeof row.binding === 'string' && sha256Hex(row.binding) === row.bindingDigest ? JSON.parse(row.binding) : null;
      const bound = binding && binding.runRecordId === row.id && binding.attemptId === row.attempt;
      const elapsed = Date.parse(report.recordedAt) - Date.parse(String(row.started));
      let matched = 0, repeats = 0;
      const payloads: string[] = [];
      for (const span of typeof row.attempt === 'string' ? spans.all(row.attempt) : []) {
        if (typeof span.canonical_json !== 'string' || sha256Hex(span.canonical_json) !== span.sha256) continue;
        const digest = JSON.parse(span.canonical_json).payloadDigest;
        if (typeof digest === 'string' && digest) { matched++; payloads.push(digest); }
      }
      for (const digest of payloads) { if (seen.has(digest)) repeats++; seen.add(digest); }
      return summarizeCalls(report, bound && typeof binding.model === 'string' ? binding.model : null,
        bound && typeof binding.route === 'string' ? binding.route : null, count(elapsed) ? elapsed : null,
        matched > 0 && matched === report.usagePerStage.units.requests ? repeats : null);
    } catch { return null; } // Unreadable metering must not obscure a historical report.
  });
}
