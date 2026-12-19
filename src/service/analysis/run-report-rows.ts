import type { UnitResultRecord } from './baseline-analysis-types.js';
import type { RunReportUnitObservation, RunReportUnitRow } from './run-report.js';

/**
 * The Run Report's unit rows: the revision's own unit records, joined with what the owner observed
 * while it settled each one. A reused unit carries the predecessor's usage and no attempts of its
 * own; a unit an interrupted loop never reached carries its `not-attempted` gap and neither. The rows
 * are therefore exactly the revision's units, which is what lets the report's accounting be checked
 * against the revision's coverage and lineage counts.
 */
export function runReportUnitRows(
  records: ReadonlyArray<UnitResultRecord>,
  observations: ReadonlyMap<number, RunReportUnitObservation>,
): RunReportUnitRow[] {
  return records.map((record) => {
    const observed = observations.get(record.unitOrdinal) ?? null;
    return {
      unitOrdinal: record.unitOrdinal,
      state: record.closed.state,
      lineage: record.lineage.kind,
      attempts: observed?.attempts ?? 0,
      wallMs: observed?.wallMs ?? null,
      // What the unit cost this Run — both attempts of a retried unit, not just its last — and, for a
      // unit this Run never submitted, what the predecessor's own record already carried.
      usage: observed?.usage ?? (record.closed.state === 'closed' ? record.closed.usage : null),
      gapCode: record.closed.state === 'gap' ? record.closed.gap.code : null,
    };
  });
}
