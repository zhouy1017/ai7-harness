// 结果待确认: which sent requests of a Book have a result nobody can know, which later reading settled one, and which units
// a new Task would therefore send again. Reads only.
import type { AnalysisProjection, BaselineAnalysisProjection, CoverageManifestProjection } from '../../shared/protocol.js';
import { isRecord, parseCanonicalJson, requireAnalysis } from './canonical.js';
import { saysCarried, saysOutcomeUnknown } from './outcome-unknown.js';
import { manifestDigestIsExact, unitContentKeys } from './coverage-manifest.js';
import type { ReusePlanPredecessor } from './reuse-plan.js';
import type { ResendPlan, SqlRow, UnconfirmedOutcomeRecord, UnconfirmedStage } from './baseline-analysis-types.js';
import { asString, unconfirmedOutcomeKey } from './run-state.js';
import { predecessorFacts, type RevisionHistoryHost } from './revision-history.js';
import { envelopeDigestOfRun, planVersionByEnvelopeDigest, inspectPlanRecords, type PlanRecordsHost } from './plan-records.js';

export interface UnconfirmedOutcomesHost extends RevisionHistoryHost, PlanRecordsHost {
  resendUnitsByContent(bookId: string, kind: string, manifest: CoverageManifestProjection, plan: ResendPlan | null): number[];
  resendUnitsByContentOf(projection: AnalysisProjection, kind?: string): number[];
}

export function latestUnconfirmedRangesOf(host: UnconfirmedOutcomesHost, bookId: string): number[] {
  return host.unconfirmedOutcomesOf(bookId).ranges.flatMap((range) => range.unitOrdinal === null ? [] : [range.unitOrdinal]);
}

export function unknownGapsByContentKey(host: UnconfirmedOutcomesHost, revisionId: string): Map<string, string> {
  const row = host.db.prepare('SELECT * FROM analysis_result_set_revisions WHERE revision_id = ?').get(revisionId) as SqlRow | undefined;
  if (row === undefined) return new Map();
  const record = parseCanonicalJson(asString(row.canonical_json));
  if (!isRecord(record) || !Array.isArray(record.gaps)) return new Map();
  const reasons = new Map<number, string>(record.gaps.flatMap((gap: unknown) =>
    isRecord(gap) && gap.code === 'outcome-unknown' && typeof gap.unitOrdinal === 'number' && typeof gap.reason === 'string'
      ? [[gap.unitOrdinal, gap.reason] as const] : []));
  if (reasons.size === 0) return new Map();
  const manifest = predecessorFacts(host, row).manifest;
  const keys = unitContentKeys(manifest);
  return new Map(manifest.units.flatMap((unit, index) => reasons.has(unit.ordinal) ? [[keys[index]!, reasons.get(unit.ordinal)!] as const] : []));
}

export function resendUnitsOf(host: UnconfirmedOutcomesHost, projection: BaselineAnalysisProjection): number[] {
  return host.resendUnitsByContentOf(projection);
}

export function unconfirmedOutcomesOf(host: UnconfirmedOutcomesHost, bookId: string, kind: string = host.definition.kind, includeEarlierText = false): { ranges: UnconfirmedOutcomeRecord[]; steps: UnconfirmedOutcomeRecord[] } {
  // Revision gaps and revisionless outcomes both contribute ranges to the same content-key walk.
  const held = host.db.prepare(
    `SELECT 1 FROM analysis_result_set_revisions r JOIN analysis_result_sets s ON s.result_set_id = r.result_set_id
       WHERE s.book_id = ? AND s.kind = ? AND instr(r.canonical_json, '"outcome-unknown"') > 0 LIMIT 1`,
  ).get(bookId, kind) !== undefined;
  const outcomeOf = host.db.prepare('SELECT classification, recorded_at FROM analysis_task_outcomes WHERE run_record_id = ?');
  const checkpointOf = host.db.prepare('SELECT revision_id FROM analysis_task_input_checkpoints WHERE task_intent_id = ?');
  const outstanding = new Map<string, UnconfirmedOutcomeRecord>();
  let latestKeys: Set<string> | null = null;
  let latestKeysAt = '';
  // A failed or discarded run has no revision, but its sent requests still need confirmation.
  const revisionless = host.db.prepare(
    `SELECT o.* FROM analysis_task_outcomes o JOIN analysis_task_intents t ON t.task_intent_id = o.task_intent_id
       WHERE t.book_id = ? AND t.kind = ? AND o.classification IN ('failed', 'cancelled') AND o.result_set_revision_id IS NULL
       ORDER BY o.recorded_at, o.rowid`,
  ).all(bookId, kind) as SqlRow[];
  for (const row of revisionless) {
    const report = host.outcomeProjection(row).report;
    const unknown = report?.unitRows.filter((unit) => unit.gapCode === 'outcome-unknown') ?? [];
    if (unknown.length === 0) continue;
    const runRecordId = asString(row.run_record_id);
    // This history walk is kind-generic and must not require today's execution route
    // or interpret another kind's mode through this ledger's definition.
    const envelopeDigest = envelopeDigestOfRun(host, runRecordId);
    const version = envelopeDigest === undefined ? undefined : planVersionByEnvelopeDigest(host, envelopeDigest);
    requireAnalysis(version !== undefined, 'ANALYSIS_RECORD_INVALID', '运行的计划版本缺失。');
    const manifest = inspectPlanRecords(host, asString(row.task_intent_id), 'any', version.ordinal)['coverage-manifest'] as CoverageManifestProjection;
    requireAnalysis(manifestDigestIsExact(manifest), 'ANALYSIS_RECORD_INVALID', '运行的覆盖清单记录无效。');
    const keys = unitContentKeys(manifest);
    const recordedAt = asString(row.recorded_at);
    latestKeys = new Set(keys);
    latestKeysAt = recordedAt;
    const heldAt = checkpointOf.get(asString(row.task_intent_id)) as SqlRow;
    for (const unit of unknown) {
      const contentKey = keys[unit.unitOrdinal - 1]!;
      outstanding.set(contentKey, {
        key: unconfirmedOutcomeKey(kind, runRecordId, { contentKey }), kind, runRecordId,
        taskIntentId: asString(row.task_intent_id), classification: asString(row.classification), recordedAt,
        unitOrdinal: unit.unitOrdinal, heldAtRevisionId: asString(heldAt.revision_id), contentKey, stage: null,
      });
    }
  }
  const rows = !held && outstanding.size === 0 ? [] : host.db.prepare(
    `SELECT r.* FROM analysis_result_set_revisions r
       JOIN analysis_result_sets s ON s.result_set_id = r.result_set_id
       WHERE s.book_id = ? AND s.kind = ? ORDER BY r.ordinal`,
  ).all(bookId, kind) as SqlRow[];
  for (const row of rows) {
    const record = parseCanonicalJson(asString(row.canonical_json));
    const unknown = isRecord(record) && Array.isArray(record.gaps)
      ? record.gaps.flatMap((gap: unknown) => isRecord(gap) && gap.code === 'outcome-unknown' && typeof gap.unitOrdinal === 'number'
        ? [{ unitOrdinal: gap.unitOrdinal, carried: typeof gap.reason === 'string' && saysCarried(gap.reason) }] : [])
      : [];
    let facts: ReusePlanPredecessor;
    try {
      facts = predecessorFacts(host, row);
    } catch {
      // A revision whose plan no longer reads back names no range by content; the walk goes on past it.
      continue;
    }
    const keys = unitContentKeys(facts.manifest);
    if (asString(row.created_at) >= latestKeysAt) {
      latestKeys = new Set(keys);
      latestKeysAt = asString(row.created_at);
    }
    const keyOf = new Map(facts.manifest.units.map((unit, index) => [unit.ordinal, keys[index]!] as const));
    for (const unit of facts.unitStates) {
      const key = keyOf.get(unit.unitOrdinal);
      if (key === undefined || (outstanding.get(key)?.recordedAt ?? '') > asString(row.created_at)) continue;
      if (unit.state === 'closed') outstanding.delete(key);
      else if (isRecord(record) && Array.isArray(record.gaps) && record.gaps.some((gap: unknown) =>
        isRecord(gap) && gap.unitOrdinal === unit.unitOrdinal && gap.code === 'contract-invalid')) {
        const earlier = outstanding.get(key);
        if (earlier !== undefined) outstanding.set(key, { ...earlier, rereadFailed: true });
      }
    }
    const runRecordId = asString(row.run_record_id);
    const outcome = outcomeOf.get(runRecordId) as SqlRow | undefined;
    const heldAt = unknown.length === 0 ? undefined : checkpointOf.get(asString(row.task_intent_id)) as SqlRow | undefined;
    const heldAtRevisionId = heldAt === undefined ? null : asString(heldAt.revision_id);
    for (const gap of unknown) {
      const contentKey = keyOf.get(gap.unitOrdinal);
      if (contentKey === undefined) continue;
      const earlier = outstanding.get(contentKey);
      if (earlier !== undefined && earlier.recordedAt > asString(row.created_at)) continue;
      // Carried forward: the same request, still unconfirmed, now at this revision's ordinal.
      if (gap.carried && earlier !== undefined) {
        outstanding.set(contentKey, { ...earlier, unitOrdinal: gap.unitOrdinal, heldAtRevisionId });
        continue;
      }
      outstanding.set(contentKey, {
        key: unconfirmedOutcomeKey(kind, runRecordId, { contentKey }),
        kind,
        runRecordId,
        taskIntentId: asString(row.task_intent_id),
        classification: outcome === undefined ? null : asString(outcome.classification),
        recordedAt: outcome === undefined ? asString(row.created_at) : asString(outcome.recorded_at),
        unitOrdinal: gap.unitOrdinal,
        heldAtRevisionId,
        contentKey,
        stage: null,
      });
    }
  }
  const latest = host.db.prepare(
    `SELECT o.* FROM analysis_task_outcomes o JOIN analysis_task_intents t ON t.task_intent_id = o.task_intent_id
       WHERE t.book_id = ? AND t.kind = ? AND o.classification IN ('completed', 'completed-with-gaps')
       ORDER BY o.recorded_at DESC, o.rowid DESC LIMIT 1`,
  ).get(bookId, kind) as SqlRow | undefined;
  const steps: UnconfirmedOutcomeRecord[] = [];
  if (latest !== undefined) {
    const record = parseCanonicalJson(asString(latest.canonical_json));
    const report = isRecord(record) && isRecord(record.report) ? record.report : null;
    const failures = report !== null && Array.isArray(report.failures) ? report.failures.filter(isRecord) : [];
    const said = (stage: string): boolean => failures.some((failure) => failure.stage === stage && typeof failure.reason === 'string' && saysOutcomeUnknown(failure.reason));
    const reflection = report !== null && isRecord(report.ifRedone) && report.ifRedone.state === 'gap' &&
      typeof report.ifRedone.reason === 'string' && saysOutcomeUnknown(report.ifRedone.reason);
    const runRecordId = asString(latest.run_record_id);
    const stages: UnconfirmedStage[] = [
      ...(said('cross-unit-reduction') ? ['cross-unit-reduction' as const] : []),
      ...(said('assurance-sampling') ? ['assurance-sampling' as const] : []),
      ...(reflection ? ['run-report-reflection' as const] : []),
    ];
    for (const stage of stages) {
      steps.push({
        key: unconfirmedOutcomeKey(kind, runRecordId, { stage }),
        kind,
        runRecordId,
        taskIntentId: asString(latest.task_intent_id),
        classification: asString(latest.classification),
        recordedAt: asString(latest.recorded_at),
        unitOrdinal: null,
        heldAtRevisionId: null,
        contentKey: null,
        stage,
      });
    }
  }
  const ranges = [...outstanding.values()].filter((range) => includeEarlierText || latestKeys === null || latestKeys.has(range.contentKey!)).sort((left, right) => (left.unitOrdinal ?? 0) - (right.unitOrdinal ?? 0));
  return { ranges, steps };
}

export function resendUnitsByContentOf(host: UnconfirmedOutcomesHost, projection: AnalysisProjection, kind: string = host.definition.kind): number[] {
  const intent = projection.taskIntent;
  const manifest = projection.coverageManifest;
  // Until its Run begins — authorized, waiting to start once online (Issue #760), or blocked before dispatch — the Task has read
  // nothing, so nothing of its own counts and its plan keeps saying what starting it will send.
  const begun = projection.run !== null && !['authorized', 'awaiting-connectivity', 'blocked-before-dispatch'].includes(projection.run.state);
  if (intent === null || manifest === null || begun) return [];
  const update = projection.update as { reusePlan?: ResendPlan | null } | null;
  return host.resendUnitsByContent(projection.bookId, kind, manifest, update?.reusePlan ?? null);
}

export function resendUnitsByContent(host: UnconfirmedOutcomesHost, bookId: string, kind: string, manifest: CoverageManifestProjection, plan: ResendPlan | null): number[] {
  return matchingUnits(host.unconfirmedOutcomesOf(bookId, kind, true).ranges, manifest, plan);
}

/** A new authorization may not repeat an unresolved transmission. Explicitly kept gaps still appear in disclosures. */
export function repeatsPendingOutcome(projection: AnalysisProjection, pending: { ranges: UnconfirmedOutcomeRecord[]; steps: UnconfirmedOutcomeRecord[] },
  resolved: ReadonlySet<string>): boolean {
  if (pending.steps.some(step => !resolved.has(step.key))) return true;
  const ranges = pending.ranges.filter(range => !resolved.has(range.key));
  const update = projection.update as { reusePlan?: ResendPlan | null } | null;
  return ranges.length > 0 && (!projection.coverageManifest || matchingUnits(ranges, projection.coverageManifest, update?.reusePlan ?? null).length > 0);
}

function matchingUnits(ranges: UnconfirmedOutcomeRecord[], manifest: CoverageManifestProjection, plan: ResendPlan | null): number[] {
  const unconfirmed = new Set(ranges.map(range => range.contentKey));
  if (unconfirmed.size === 0) return [];
  const keys = unitContentKeys(manifest);
  const sent = plan !== null
    ? plan.units.filter((unit) => unit.disposition === 'recomputed').map((unit) => ({ ordinal: unit.unitOrdinal, key: unit.contentKey }))
    : manifest.units.map((unit, index) => ({ ordinal: unit.ordinal, key: keys[index]! }));
  return sent.filter((unit) => unconfirmed.has(unit.key)).map((unit) => unit.ordinal).sort((left, right) => left - right);
}
