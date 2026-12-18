// The immutable Result Set Revisions of a Book: each as the editor reads it, the history they make, the predecessor facts
// an update is planned against, and the walk that finds what changed unread. Reads only.
import type { AnalysisModeDefinition } from './kind-definition.js';
import type {
  AnalysisProjection,
  AnalysisTaskMode,
  AnalysisFreshnessAxis,
  AnalysisReusePlanCounts,
  AnalysisUnitLineage,
  BaselineAnalysisHistoryEntryProjection,
  BaselineAnalysisHistoryProjection,
  BaselineAnalysisProjection,
  BaselineAnalysisResultSetRevisionProjection,
  BaselineAnalysisRevisionUpdateProjection,
  BaselineAnalysisUnitProjection,
  CoverageManifestProjection,
  ReviewScopePlanCounts,
} from '../../shared/protocol.js';
import { AnalysisError, isRecord, parseCanonicalJson, requireAnalysis } from './canonical.js';
import { manifestDigestIsExact, unitContentKeys } from './coverage-manifest.js';
import {
  manifestWeight,
  UnreadWalkCache,
  unreadWalkWeight,
  walkUnreadChanges,
  type UnreadWalk,
  type UnreadWalkCut,
} from './unread-changes.js';
import type { ReusePlanPredecessor, ScopePlanPredecessor } from './reuse-plan.js';
import { NO_TASK_OUTCOME_REASON } from './run-report.js';
import type { ChainRevisionRead, SqlRow, UnconfirmedOutcomeRecord } from './baseline-analysis-types.js';
import {
  CHAIN_REVISION_CACHE_ENTRIES,
  CHAIN_REVISION_CACHE_WEIGHT,
  UNREAD_WALK_CACHE_ENTRIES,
  UNREAD_WALK_CACHE_WEIGHT,
  asNumber,
  asString,
  revisionLineage,
} from './run-state.js';
import { envelopeDigestOfRun, planVersionByEnvelopeDigest, planVersionFacts, inspectPlanRecords, type PlanRecordsHost } from './plan-records.js';

/**
 * The unread-changes walk of each latest revision, and each revision as the walk reads it (Issue #709; #711 review P2-2).
 * Revisions are immutable once written, so both are kept by revision id: a read — the 审阅 screen's poll among them —
 * walks the chain once per latest revision, and the plan, the gate and the coverage matrix share that one answer.
 */
export class RevisionChainReads {
  readonly walks = new UnreadWalkCache<UnreadWalk>(UNREAD_WALK_CACHE_ENTRIES, UNREAD_WALK_CACHE_WEIGHT, unreadWalkWeight);
  readonly revisions = new UnreadWalkCache<ChainRevisionRead>(CHAIN_REVISION_CACHE_ENTRIES, CHAIN_REVISION_CACHE_WEIGHT,
    (read) => read === 'unreadable' ? 1 : manifestWeight(read.revision.manifest) + read.revision.units.size);
  walksComputed = 0;
  revisionsRead = 0;
}

export interface RevisionHistoryHost extends PlanRecordsHost {
  readonly chainReads: RevisionChainReads;
  outcomeProjection(row: SqlRow): NonNullable<BaselineAnalysisProjection['taskOutcome']>;
  recordedMode(mode: AnalysisTaskMode): AnalysisModeDefinition;
  unconfirmedOutcomesOf(bookId: string, kind?: string, includeEarlierText?: boolean): { ranges: UnconfirmedOutcomeRecord[]; steps: UnconfirmedOutcomeRecord[] };
  wholeFirstCounts(unitCount: number): AnalysisReusePlanCounts | ReviewScopePlanCounts;
  workingHead(manuscriptId: string, bookId: string): { branchId: string; currentRevisionId: string; currentRevisionLabel: string; currentWorkingDigest: string; currentJournalSequence: number };
}

export function revisionRows(host: RevisionHistoryHost, bookId: string): SqlRow[] {
  return host.db.prepare(
    `SELECT r.* FROM analysis_result_set_revisions r
       JOIN analysis_result_sets s ON s.result_set_id = r.result_set_id
       WHERE s.book_id = ? AND s.kind = ? ORDER BY r.ordinal`,
  ).all(bookId, host.definition.kind) as SqlRow[];
}

export function revisionBody(host: RevisionHistoryHost, row: SqlRow): Record<string, unknown> {
  const body = parseCanonicalJson(asString(row.canonical_json)) as Record<string, unknown>;
  requireAnalysis(body.schema === host.definition.revisionSchema || body.schema === host.definition.successorRevisionSchema,
    'ANALYSIS_RECORD_INVALID', '结果集修订版记录无效。');
  return body;
}

/** The `update` facts of a revision body; an initial-mode body carries none and is synthesized. */
function revisionUpdate(host: RevisionHistoryHost, body: Record<string, unknown>, unitCount: number): BaselineAnalysisRevisionUpdateProjection {
  const initial = host.definition.initialMode;
  if (!isRecord(body.update)) {
    return {
      mode: initial as BaselineAnalysisRevisionUpdateProjection['mode'],
      modeLabel: host.definition.mode(initial).label,
      predecessor: null,
      reusePlanDigest: null,
      selectedRange: null,
      counts: host.wholeFirstCounts(unitCount),
    };
  }
  const update = body.update as Omit<BaselineAnalysisRevisionUpdateProjection, 'modeLabel'>;
  return { ...update, modeLabel: host.recordedMode(update.mode).label };
}

function unitLineage(host: RevisionHistoryHost, unit: Record<string, unknown>): AnalysisUnitLineage {
  return isRecord(unit.lineage) ? unit.lineage as AnalysisUnitLineage : { kind: 'recomputed' };
}

export function revisionProjection(host: RevisionHistoryHost, row: SqlRow, latestOrdinal: number): BaselineAnalysisResultSetRevisionProjection {
  const body = revisionBody(host, row);
  const revisionId = asString(row.revision_id);
  const ordinal = asNumber(row.ordinal);
  const units = (host.db.prepare('SELECT * FROM analysis_unit_results WHERE revision_id = ? ORDER BY unit_ordinal').all(revisionId) as SqlRow[])
    .map((unit) => {
      const record = parseCanonicalJson(asString(unit.canonical_json)) as Record<string, unknown>;
      return { ...record, lineage: unitLineage(host, record) } as BaselineAnalysisUnitProjection;
    });
  if (ordinal < latestOrdinal && units.some((unit) => unit.state === 'gap' && unit.gap.code === 'outcome-unknown')) {
    const set = host.db.prepare('SELECT book_id FROM analysis_result_sets WHERE result_set_id = ?').get(asString(row.result_set_id)) as SqlRow;
    const bookId = asString(set.book_id);
    const all = host.unconfirmedOutcomesOf(bookId, host.definition.kind, true).ranges;
    const current = new Set(host.unconfirmedOutcomesOf(bookId, host.definition.kind).ranges.map((range) => range.contentKey));
    const earlier = new Set(all.filter((range) => !current.has(range.contentKey)).map((range) => range.contentKey));
    try {
      const manifest = predecessorFacts(host, row).manifest;
      const keys = unitContentKeys(manifest);
      const keyOf = new Map(manifest.units.map((unit, index) => [unit.ordinal, keys[index]!] as const));
      for (const unit of units) {
        if (unit.state === 'gap' && unit.gap.code === 'outcome-unknown' && earlier.has(keyOf.get(unit.unitOrdinal)!)) unit.originalTextChanged = true;
      }
    } catch {
      // An unreadable historical manifest cannot identify a range by content.
    }
  }
  const manuscriptPin = body.manuscriptPin as BaselineAnalysisResultSetRevisionProjection['manuscriptPin'];
  const coverage = body.coverage as BaselineAnalysisResultSetRevisionProjection['coverage'];
  // The shared components are read the same way for every kind; the kind's own components — the
  // baseline's sections and synthesis, the factual kind's findings and excluded appendix — are read
  // back by its definition, so this projection never needs to know which kind it is serving.
  return {
    ...host.definition.revisionComponents(body),
    resultSetId: asString(row.result_set_id),
    revisionId,
    ordinal,
    createdAt: asString(row.created_at),
    digest: asString(row.sha256),
    contractVersion: asString(row.contract_version),
    manuscriptPin,
    coverageManifestDigest: asString(row.coverage_manifest_sha256),
    schemaDigest: asString(body.schemaDigest),
    reducerDigest: asString(body.reducerDigest),
    adapterPin: body.adapterPin as BaselineAnalysisResultSetRevisionProjection['adapterPin'],
    bindingPin: body.bindingPin as BaselineAnalysisResultSetRevisionProjection['bindingPin'],
    policyPin: body.policyPin as BaselineAnalysisResultSetRevisionProjection['policyPin'],
    provenance: body.provenance as BaselineAnalysisResultSetRevisionProjection['provenance'],
    usage: body.usage as BaselineAnalysisResultSetRevisionProjection['usage'],
    update: revisionUpdate(host, body, units.length),
    lineage: revisionLineage(units, isRecord(body.update) ? body.update.mode : undefined),
    coverage: { ...coverage, unitsReused: typeof coverage.unitsReused === 'number' ? coverage.unitsReused : 0 },
    reducerClosure: body.reducerClosure as BaselineAnalysisResultSetRevisionProjection['reducerClosure'],
    freshness: revisionFreshness(host, manuscriptPin, ordinal < latestOrdinal),
    assurance: body.assurance as BaselineAnalysisResultSetRevisionProjection['assurance'],
    gaps: body.gaps as BaselineAnalysisResultSetRevisionProjection['gaps'],
    units,
    // The kind's own components complete the shape; which they are is the definition's to know.
  } as unknown as BaselineAnalysisResultSetRevisionProjection;
}

export function inspectedRevision(host: RevisionHistoryHost, rows: SqlRow[], revisionId: string, latestOrdinal: number): NonNullable<BaselineAnalysisProjection['inspectedRevision']> {
  const row = rows.find((candidate) => candidate.revision_id === revisionId);
  requireAnalysis(row !== undefined, 'ANALYSIS_REVISION_NOT_FOUND', '本图书没有该结果集修订版。');
  const revision = revisionProjection(host, row, latestOrdinal);
  return { revision, current: revision.ordinal === latestOrdinal, readOnly: true };
}

/**
 * Exact-revision freshness through local deterministic comparison against the current branch
 * head. A superseded (non-latest) revision keeps its original pin and is never current.
 */
function revisionFreshness(host: RevisionHistoryHost, pin: BaselineAnalysisResultSetRevisionProjection['manuscriptPin'], superseded: boolean): AnalysisFreshnessAxis {
  const head = host.workingHead(pin.manuscriptId, pin.bookId);
  const current = !superseded && head.currentRevisionId === pin.revisionId && head.currentWorkingDigest === pin.revisionDigest;
  return {
    axis: 'freshness',
    state: superseded ? 'superseded' : current ? 'current' : 'stale',
    label: superseded
      ? `精确修订版新鲜度：已被后续修订版取代 · 绑定 ${pin.revisionLabel}`
      : current
        ? `精确修订版新鲜度：当前 · 绑定 ${pin.revisionLabel}`
        : `精确修订版新鲜度：已过期 · 绑定 ${pin.revisionLabel}，稿件已有后续已确认编辑`,
    boundRevisionId: pin.revisionId,
    boundRevisionDigest: pin.revisionDigest,
    currentRevisionId: head.currentRevisionId,
    currentWorkingDigest: head.currentWorkingDigest,
    currentJournalSequence: head.currentJournalSequence,
    comparison: 'local-deterministic',
  };
}

export function history(host: RevisionHistoryHost, bookId: string, rows: SqlRow[], latest: BaselineAnalysisResultSetRevisionProjection | null): BaselineAnalysisHistoryProjection | null {
  if (rows.length === 0 || latest === null) return null;
  const resultSet = host.db.prepare('SELECT * FROM analysis_result_sets WHERE book_id = ? AND kind = ?').get(bookId, host.definition.kind) as SqlRow | undefined;
  requireAnalysis(resultSet !== undefined, 'ANALYSIS_RECORD_INVALID', '结果集记录缺失。');
  const entries = rows.map((row): BaselineAnalysisHistoryEntryProjection => {
    const body = revisionBody(host, row);
    const ordinal = asNumber(row.ordinal);
    const revisionId = asString(row.revision_id);
    const unitDigests = body.unitDigests as ReadonlyArray<{ unitOrdinal: number; state: 'closed' | 'gap' }>;
    const update = revisionUpdate(host, body, unitDigests.length);
    const pin = body.manuscriptPin as BaselineAnalysisResultSetRevisionProjection['manuscriptPin'];
    const provenance = body.provenance as BaselineAnalysisResultSetRevisionProjection['provenance'];
    // The whole outcome rather than its classification alone: the entry carries its Run's report, so the
    // history opens every Run's report through the one reading that checks a report against its digest.
    const outcomeRow = host.db.prepare('SELECT * FROM analysis_task_outcomes WHERE run_record_id = ?').get(provenance.runRecordId) as SqlRow | undefined;
    const outcome = outcomeRow === undefined ? null : host.outcomeProjection(outcomeRow);
    const coverage = body.coverage as BaselineAnalysisResultSetRevisionProjection['coverage'];
    const freshness = ordinal === latest.ordinal ? latest.freshness : revisionFreshness(host, pin, true);
    return {
      revisionId,
      ordinal,
      digest: asString(row.sha256),
      createdAt: asString(row.created_at),
      mode: update.mode as BaselineAnalysisHistoryEntryProjection['mode'],
      modeLabel: update.modeLabel,
      manuscriptPin: { revisionLabel: pin.revisionLabel, revisionId: pin.revisionId, revisionDigest: pin.revisionDigest },
      coverageManifestDigest: asString(row.coverage_manifest_sha256),
      contractVersion: host.definition.contractVersion as BaselineAnalysisHistoryEntryProjection['contractVersion'],
      counts: update.counts,
      predecessor: update.predecessor,
      reusePlanDigest: update.reusePlanDigest,
      producingRun: {
        taskIntentId: provenance.taskIntentId,
        runRecordId: provenance.runRecordId,
        attemptId: provenance.attemptId,
        classification: outcome === null ? null : outcome.classification,
      },
      report: outcome === null ? null : outcome.report,
      reportAbsentReason: outcome === null ? NO_TASK_OUTCOME_REASON : outcome.reportAbsentReason,
      usage: body.usage as BaselineAnalysisResultSetRevisionProjection['usage'],
      unitsTotal: coverage.unitsTotal,
      unitsClosed: coverage.unitsClosed,
      gapCount: (body.gaps as unknown[]).length,
      conflictCount: host.definition.conflictCountOf(body),
      current: ordinal === latest.ordinal,
      freshness: freshness.state,
      freshnessLabel: freshness.label,
    };
  });
  return {
    resultSetId: asString(resultSet.result_set_id),
    kind: host.definition.kind,
    createdAt: asString(resultSet.created_at),
    latestOrdinal: latest.ordinal,
    entries,
  } as BaselineAnalysisHistoryProjection;
}

export function inspectRevision(host: RevisionHistoryHost, bookId: string, revisionId: string): NonNullable<AnalysisProjection['resultSetRevision']> {
  const rows = revisionRows(host, bookId);
  return inspectedRevision(host, rows, revisionId, rows.length === 0 ? 0 : asNumber(rows.at(-1)!.ordinal)).revision;
}

/** The predecessor facts a reuse plan is derived against, read from the immutable revision rows and the plan version its Run bound. */
export function predecessorFacts(host: RevisionHistoryHost, row: SqlRow): ReusePlanPredecessor {
  const revisionId = asString(row.revision_id);
  const taskIntentId = asString(row.task_intent_id);
  const envelopeDigest = envelopeDigestOfRun(host, asString(row.run_record_id));
  const version = (envelopeDigest === undefined ? undefined : planVersionByEnvelopeDigest(host, envelopeDigest)) ?? planVersionFacts(host, taskIntentId).at(-1);
  requireAnalysis(version !== undefined, 'ANALYSIS_RECORD_INVALID', '前一修订版的计划版本缺失。');
  const manifest = inspectPlanRecords(host, taskIntentId, 'any', version.ordinal)['coverage-manifest'] as CoverageManifestProjection;
  requireAnalysis(manifestDigestIsExact(manifest) && manifest.digest === asString(row.coverage_manifest_sha256),
    'ANALYSIS_RECORD_INVALID', '前一修订版的覆盖清单记录无效。');
  const unitStates = (host.db.prepare('SELECT unit_ordinal, state FROM analysis_unit_results WHERE revision_id = ? ORDER BY unit_ordinal').all(revisionId) as SqlRow[])
    .map((unit) => ({ unitOrdinal: asNumber(unit.unit_ordinal), state: asString(unit.state) as 'closed' | 'gap' }));
  return {
    revisionId,
    ordinal: asNumber(row.ordinal),
    digest: asString(row.sha256),
    contractVersion: asString(row.contract_version),
    coverageManifestDigest: asString(row.coverage_manifest_sha256),
    manifest,
    unitStates,
  };
}

/**
 * The predecessor facts this kind's plan derivation reads. A kind that leaves out-of-scope units
 * unreviewed needs two more than the baseline does: the schema digest the predecessor pinned — the
 * frozen category contract its units were read under — and which of its gaps were units it was never
 * asked to read, which a later Run must tell apart from units it lost.
 */
export function planPredecessor(host: RevisionHistoryHost, row: SqlRow): ReusePlanPredecessor | ScopePlanPredecessor {
  const facts = predecessorFacts(host, row);
  if (host.definition.outOfScope !== 'leave-unreviewed') return facts;
  const unreviewedUnitOrdinals = unreviewedOrdinals(host, facts.revisionId);
  return {
    ...facts,
    schemaDigest: asString(revisionBody(host, row).schemaDigest),
    ...(typeof revisionBody(host, row).categoryConfigurationIdentity === 'string' ? { categoryConfigurationIdentity: asString(revisionBody(host, row).categoryConfigurationIdentity) } : {}),
    unreviewedUnitOrdinals,
    changedUnreadUnitOrdinals: [...unreadWalk(host, row).changed.keys()].sort((left, right) => left - right),
  };
}

export function unreadChanges(host: RevisionHistoryHost, bookId: string): { readonly units: number; readonly blockIds: ReadonlySet<string>; readonly cut: UnreadWalkCut } {
  const none = { units: 0, blockIds: new Set<string>(), cut: null };
  if (host.definition.outOfScope !== 'leave-unreviewed') return none;
  const row = revisionRows(host, bookId).at(-1);
  if (row === undefined) return none;
  const walk = unreadWalk(host, row);
  return { units: walk.changed.size, blockIds: walk.blockIds, cut: walk.cut };
}

/** The walk of one latest revision, computed once (see {@link walkUnreadChanges}). */
function unreadWalk(host: RevisionHistoryHost, row: SqlRow): UnreadWalk {
  const revisionId = asString(row.revision_id);
  const kept = host.chainReads.walks.get(revisionId);
  if (kept !== undefined) return kept;
  const latest = chainRevision(host, row);
  requireAnalysis(latest !== 'unreadable', 'ANALYSIS_RECORD_INVALID', '结果集修订版记录无效。');
  // The revision each one this walk read followed, noted as it is read. `chainRevision` hands back the read it has just
  // kept, and the cache never lets go of the entry it just wrote, so the walk could not miss a predecessor it has read
  // (Issue #727); the map only spares a second cache lookup per step.
  const followed = new Map<string, string | null>([[latest.revision.revisionId, latest.predecessorRevisionId]]);
  const walk = walkUnreadChanges(latest.revision, (revision) => {
    const predecessorRevisionId = followed.get(revision.revisionId);
    if (predecessorRevisionId === undefined) return 'unreadable';
    if (predecessorRevisionId === null) return null;
    let prior: SqlRow;
    try {
      prior = revisionRowById(host, predecessorRevisionId);
    } catch (error) {
      if (error instanceof AnalysisError) return 'unreadable';
      throw error;
    }
    const read = chainRevision(host, prior);
    if (read === 'unreadable') return 'unreadable';
    followed.set(read.revision.revisionId, read.predecessorRevisionId);
    return read.revision;
  });
  host.chainReads.walksComputed += 1;
  host.chainReads.walks.set(revisionId, walk);
  return walk;
}

/** One revision as the walk reads it, and the revision it followed; `'unreadable'` when its records cannot be read. */
function chainRevision(host: RevisionHistoryHost, row: SqlRow): ChainRevisionRead {
  const revisionId = asString(row.revision_id);
  const kept = host.chainReads.revisions.get(revisionId);
  if (kept !== undefined) return kept;
  host.chainReads.revisionsRead += 1;
  let read: ChainRevisionRead;
  try {
    const facts = predecessorFacts(host, row);
    const outOfScope = new Set(unreviewedOrdinals(host, revisionId));
    const intent = host.db.prepare('SELECT predecessor_revision_id FROM analysis_task_intents WHERE task_intent_id = ?')
      .get(asString(row.task_intent_id)) as SqlRow | undefined;
    requireAnalysis(intent !== undefined, 'ANALYSIS_RECORD_INVALID', '结果集修订版的任务意图缺失。');
    read = {
      revision: {
        revisionId,
        ordinal: facts.ordinal,
        contract: `${facts.contractVersion}\n${asString(revisionBody(host, row).schemaDigest)}`,
        manifest: facts.manifest,
        units: new Map(facts.unitStates.map((unit) => [unit.unitOrdinal,
          unit.state === 'closed' ? 'closed' : outOfScope.has(unit.unitOrdinal) ? 'out-of-scope' : 'failed'] as const)),
      },
      predecessorRevisionId: intent.predecessor_revision_id === null ? null : asString(intent.predecessor_revision_id),
    };
  } catch (error) {
    if (!(error instanceof AnalysisError)) throw error;
    read = 'unreadable';
  }
  host.chainReads.revisions.set(revisionId, read);
  return read;
}

/** A revision's `out-of-scope` gaps: the units its Run was never asked to read. */
function unreviewedOrdinals(host: RevisionHistoryHost, revisionId: string): number[] {
  const gapRows = host.db.prepare("SELECT unit_ordinal, canonical_json FROM analysis_unit_results WHERE revision_id = ? AND state = 'gap' ORDER BY unit_ordinal")
    .all(revisionId) as SqlRow[];
  return gapRows.filter((unit) => {
    const record = parseCanonicalJson(asString(unit.canonical_json));
    return isRecord(record) && isRecord(record.gap) && record.gap.code === 'out-of-scope';
  }).map((unit) => asNumber(unit.unit_ordinal));
}

export function revisionRowById(host: RevisionHistoryHost, revisionId: string): SqlRow {
  const row = host.db.prepare('SELECT * FROM analysis_result_set_revisions WHERE revision_id = ?').get(revisionId) as SqlRow | undefined;
  requireAnalysis(row !== undefined, 'ANALYSIS_RECORD_INVALID', '前一结果集修订版缺失。');
  return row;
}
