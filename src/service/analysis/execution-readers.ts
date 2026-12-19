import type { DatabaseSync } from 'node:sqlite';
import type { BaselineAnalysisPlanAdaptationProjection, BaselineAnalysisProjection, BaselineAnalysisTaskMode, SafeRetryRepetition } from '../../shared/protocol.js';
import { analysisRunSummary, completedWithGapsLabel } from '../../shared/analysis-run-summary.js';
import { launchedRunModelLabels } from '../editorial-mark-source.js';
import type { AnalysisOutcomeAttentionReading } from '../global-attention.js';
import type { SqlRow } from './baseline-analysis-types.js';
import { parseCanonicalJson, isRecord, requireAnalysis } from './canonical.js';
import { planAdaptationLabel, type PlanAdaptationRecord } from './plan-boundary.js';
import { PRE_RUN_REPORT_REASON, runReportDigest, runReportReading, type RunReportRecord } from './run-report.js';
import { asNumber, asString, BUDGET_REACHED_OUTCOME_LABEL, OUTCOME_LABELS, runStopOf } from './run-state.js';

/**
 * The durable `safe-retry` Plan Adaptations of one Run, in record order. Both the Run's timeline
 * and its Run Report read them from here, so neither restates what the other saw. Each follows the
 * span that names it to the retry's own turn, and reads whether that turn repeated the first
 * attempt's unit message byte for byte (Issue #286).
 */
export function readRunAdaptations(db: DatabaseSync, runRecordId: string): BaselineAnalysisPlanAdaptationProjection[] {
  return (db.prepare(
    `SELECT adaptation.* FROM analysis_plan_adaptations adaptation
     JOIN analysis_execution_attempts attempt ON attempt.attempt_id = adaptation.attempt_id
     WHERE attempt.run_record_id = ? ORDER BY adaptation.ordinal`,
  ).all(runRecordId) as SqlRow[]).map((row): BaselineAnalysisPlanAdaptationProjection => {
    // An adaptation recorded before Issue #286 names no unit-message digest, and reads as one that kept none.
    const record = parseCanonicalJson(asString(row.canonical_json)) as Omit<PlanAdaptationRecord, 'firstUnitMessageDigest'> & { firstUnitMessageDigest?: string | null };
    const first = record.firstUnitMessageDigest ?? null;
    requireAnalysis(record.adaptationId === row.adaptation_id && (record.adaptationClass === 'safe-retry' || record.adaptationClass === 'contract-retry'), 'ANALYSIS_RECORD_INVALID', '计划内调整记录无效。');
    const retry = retryTurnOf(db, asString(row.attempt_id), asNumber(row.unit_ordinal), record.adaptationId, record.firstUnitMessageDigest === undefined);
    const repetition: SafeRetryRepetition = first === null || retry === null || retry.unitMessageDigest === null ? 'unrecorded'
      : retry.unitMessageDigest === first ? 'byte-identical' : 'differs';
    return { ...record, firstUnitMessageDigest: first, retry, repetition, label: planAdaptationLabel(record.unitOrdinal, record.classifiedReason, repetition, record.adaptationClass) };
  });
}

/**
 * A safe retry's own turn (Issue #286): the span of its attempt and unit that names the adaptation it carried out, found by
 * the store rather than by reading every span of the unit (Issue #286 review). An adaptation recorded before Issue #286 has
 * spans that name no adaptation; its retry's turn is then the one second attempt of its unit in its attempt recorded before
 * the digests were kept, when there is exactly one, and only when it is the one adaptation of that unit in that attempt
 * recorded before them (Issue #286 review). An explicit Resume could have added more of either, and then none is taken. Such
 * a turn keeps its payload digest and no unit-message digest.
 */
function retryTurnOf(db: DatabaseSync, attemptId: string, unitOrdinal: number, adaptationId: string, recordedBefore286: boolean): BaselineAnalysisPlanAdaptationProjection['retry'] {
  const turn = (row: SqlRow): NonNullable<BaselineAnalysisPlanAdaptationProjection['retry']> => {
    const span = parseCanonicalJson(asString(row.canonical_json)) as Record<string, unknown>;
    return {
      spanOrdinal: asNumber(row.ordinal),
      unitMessageDigest: typeof span.unitMessageDigest === 'string' ? span.unitMessageDigest : null,
      payloadDigest: typeof span.payloadDigest === 'string' ? span.payloadDigest : null,
    };
  };
  const named = db.prepare(
    `SELECT ordinal, canonical_json FROM analysis_harness_spans
     WHERE attempt_id = ? AND unit_ordinal = ? AND json_extract(canonical_json, '$.adaptationId') = ?
     ORDER BY ordinal LIMIT 1`,
  ).get(attemptId, unitOrdinal, adaptationId) as SqlRow | undefined;
  if (named !== undefined) return turn(named);
  if (!recordedBefore286) return null;
  // Both sides are one: a second adaptation of the unit recorded before the digests could claim the same turn.
  const adaptations = db.prepare(
    `SELECT count(*) AS total FROM (SELECT 1 FROM analysis_plan_adaptations
     WHERE attempt_id = ? AND unit_ordinal = ? AND json_type(canonical_json, '$.firstUnitMessageDigest') IS NULL LIMIT 2)`,
  ).get(attemptId, unitOrdinal) as SqlRow;
  if (asNumber(adaptations.total) !== 1) return null;
  const earlier = db.prepare(
    `SELECT ordinal, canonical_json FROM analysis_harness_spans
     WHERE attempt_id = ? AND unit_ordinal = ? AND json_type(canonical_json, '$.unitMessageDigest') IS NULL
       AND json_type(canonical_json, '$.adaptationId') IS NULL AND json_extract(canonical_json, '$.attemptIndex') = 2
     ORDER BY ordinal LIMIT 2`,
  ).all(attemptId, unitOrdinal) as SqlRow[];
  return earlier.length === 1 ? turn(earlier[0]!) : null;
}

/**
 * One Task Outcome as a reader receives it, its Run Report included.
 *
 * A Task Outcome recorded before Issue #276 carries no report. It is immutable history and is read
 * as exactly what it is: `report` is `null`, the absence is disclosed in the reader's own language,
 * and nothing here rewrites the row to invent one. A report that is present is projected with the
 * digest of its own stored canonical JSON, checked against the digest the Run recorded beside it —
 * so a reader never receives a report whose bytes and whose digest disagree.
 */
export function readOutcomeProjection(db: DatabaseSync, row: SqlRow): NonNullable<BaselineAnalysisProjection['taskOutcome']> {
  const record = parseCanonicalJson(asString(row.canonical_json)) as Record<string, unknown>;
  const classification = asString(row.classification) as keyof typeof OUTCOME_LABELS;
  const report = isRecord(record.report) ? record.report as unknown as RunReportRecord : null;
  const digest = report === null ? null : runReportDigest(report);
  if (report !== null) {
    requireAnalysis(digest === record.reportDigest, 'ANALYSIS_RECORD_INVALID', '运行报告与其记录的摘要不一致。');
  }
  // A stop is named only on an interrupted outcome recorded since S16a (Issue #51); every earlier one reads as it was.
  const stop = classification === 'interrupted' ? runStopOf(record.stop) : null;
  const reading = report === null || digest === null ? null : { ...runReportReading(report), reportDigest: digest, ...launchedRunModelLabels(db, report.runRecordId, true) };
  const completion = reading === null ? null : analysisRunSummary(reading);
  return {
    outcomeId: asString(row.outcome_id),
    classification,
    label: classification === 'completed-with-gaps' && completion !== null
      ? completedWithGapsLabel(completion.gaps, completion.total)
      : stop === null ? OUTCOME_LABELS[classification] : BUDGET_REACHED_OUTCOME_LABEL,
    recordedAt: asString(row.recorded_at),
    resultSetRevisionId: row.result_set_revision_id === null ? null : asString(row.result_set_revision_id),
    safeNextAction: asString(record.safeNextAction),
    stop,
    report: reading,
    reportAbsentReason: report === null ? PRE_RUN_REPORT_REASON : null,
  };
}

/** Completed work for the attention lists, independent of active tasks, model configuration and progress. */
export function readOutcomeAttention(db: DatabaseSync, kind: string, since: string, limit: number,
  scope: { bookId: string; cancelled: boolean } | null): AnalysisOutcomeAttentionReading[] {
  return (db.prepare(
    `SELECT o.outcome_id, o.task_intent_id, o.run_record_id, o.classification, o.recorded_at, o.result_set_revision_id,
            o.canonical_json, t.book_id, t.mode, b.title book_title, r.ordinal revision_ordinal
     FROM analysis_task_outcomes o
     JOIN analysis_task_intents t ON t.task_intent_id = o.task_intent_id
     JOIN books b ON b.book_id = t.book_id
     LEFT JOIN analysis_result_set_revisions r ON r.revision_id = o.result_set_revision_id
     WHERE t.kind = ? AND o.classification IN ('completed', 'completed-with-gaps'${scope?.cancelled === true ? ", 'cancelled'" : ''}) AND o.recorded_at >= ?
       AND (? IS NULL OR t.book_id = ?)
     ORDER BY o.recorded_at DESC, o.outcome_id LIMIT ?`,
  ).all(kind, since, scope?.bookId ?? null, scope?.bookId ?? null, limit) as SqlRow[]).map((row): AnalysisOutcomeAttentionReading => {
    const report = readOutcomeProjection(db, row).report;
    return {
      bookId: asString(row.book_id),
      bookTitle: asString(row.book_title),
      taskIntentId: asString(row.task_intent_id),
      mode: asString(row.mode) as BaselineAnalysisTaskMode,
      ...launchedRunModelLabels(db, asString(row.run_record_id)),
      outcomeId: asString(row.outcome_id),
      runRecordId: asString(row.run_record_id),
      classification: asString(row.classification) as 'completed' | 'completed-with-gaps' | 'cancelled',
      recordedAt: asString(row.recorded_at),
      revisionId: row.result_set_revision_id === null ? null : asString(row.result_set_revision_id),
      revisionOrdinal: row.revision_ordinal === null ? null : asNumber(row.revision_ordinal),
      ...(report === null ? {} : { completion: analysisRunSummary(report) }),
    };
  });
}
