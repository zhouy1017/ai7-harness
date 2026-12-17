// What a Run writes as it executes, in order: its attempt and Execution Binding, each admitted turn, a Plan Adaptation,
// the Result Set Revision with its unit results, and the one Task Outcome that settles it.
import type { AnalysisKindDefinition } from './kind-definition.js';
import type { TurnNativeWeb } from './native-web-record.js';
import { buildPlanAdaptationRecord } from './plan-boundary.js';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { UUID_PATTERN, canonicalJson, canonicalRecord, parseCanonicalJson, requireAnalysis } from './canonical.js';
import { ACTIVE_SET_VERSION, DEVELOPER_LIVE_PROVIDER_PROCESSING_VERSION, ORDINARY_PRODUCTION_PROVIDER_PROCESSING_VERSION } from '../launch-policy.js';
import { runReportDigest, type RunReportRecord } from './run-report.js';
import { LOCAL_DETERMINISTIC_MODEL, LOCAL_DETERMINISTIC_ROUTE } from '../provider/egress-gate.js';
import type {
  ExecutionBindingRecord,
  LaunchBinding,
  PlanAdaptationInput,
  PredecessorUnitResult,
  RevisionPersistInput,
  RunStop,
  SqlRow,
} from './baseline-analysis-types.js';
import { OUTCOME_LABELS, asNumber, asString, revisionLineage, transact } from './run-state.js';

export interface RunResultRecordsHost {
  readonly db: DatabaseSync;
  readonly definition: AnalysisKindDefinition;
  readonly launch: LaunchBinding;
  definitionForRun(runRecordId: string, promptContractDigest: string): AnalysisKindDefinition;
  executionBindingOf(runRecordId: string): { attemptId: string; binding: ExecutionBindingRecord; bindingDigest: string; spanCount: number } | null;
  unitResultOfRecord(record: Record<string, unknown>, unitOrdinal: number): unknown;
}

export function loadPredecessorUnitResults(host: RunResultRecordsHost, revisionId: string): Map<number, PredecessorUnitResult> {
  requireAnalysis(UUID_PATTERN.test(revisionId), 'ANALYSIS_REVISION_INVALID', '结果集修订版标识无效。');
  const rows = host.db.prepare("SELECT * FROM analysis_unit_results WHERE revision_id = ? AND state = 'closed' ORDER BY unit_ordinal").all(revisionId) as SqlRow[];
  const results = new Map<number, PredecessorUnitResult>();
  for (const row of rows) {
    const record = parseCanonicalJson(asString(row.canonical_json)) as Record<string, unknown>;
    const unitOrdinal = asNumber(row.unit_ordinal);
    requireAnalysis(record.state === 'closed' && record.unitOrdinal === unitOrdinal, 'ANALYSIS_RECORD_INVALID', '前一修订版的单元结果无效。');
    results.set(unitOrdinal, {
      unitOrdinal,
      requestDigest: asString(record.requestDigest),
      responseDigest: asString(record.responseDigest),
      usage: record.usage as PredecessorUnitResult['usage'],
      // Which keys a closed unit record carries is the kind's to know: its definition wrote them
      // (`unitRecord`) and its definition reads them back.
      result: host.unitResultOfRecord(record, unitOrdinal),
    });
  }
  return results;
}

export function persistAttemptAndBinding(host: RunResultRecordsHost, input: {
  runRecordId: string;
  binding: ExecutionBindingRecord;
  credentialReadiness: 'present' | 'missing';
}): { bindingDigest: string } {
  const startedAt = input.binding.boundAt;
  const attempt = canonicalRecord({
    attemptId: input.binding.attemptId,
    runRecordId: input.runRecordId,
    ordinal: 1,
    startedAt,
    dispatchAttribution: 'Dispatch',
    credentialReadinessCheck: {
      modelRole: 'Main Editorial Role',
      slot: input.binding.credentialSlot.slot,
      credentialReference: input.binding.credentialSlot.credentialReference,
      readiness: input.credentialReadiness,
      valueReleased: false,
      checkedAt: startedAt,
    },
  });
  const binding = canonicalRecord(input.binding);
  transact(host.db, () => {
    host.db.prepare(
      'INSERT INTO analysis_execution_attempts(attempt_id, run_record_id, ordinal, started_at, canonical_json, sha256) VALUES (?, ?, 1, ?, ?, ?)',
    ).run(input.binding.attemptId, input.runRecordId, startedAt, attempt.json, attempt.digest);
    host.db.prepare(
      'INSERT INTO analysis_execution_bindings(attempt_id, harness_session_id, bound_at, canonical_json, sha256) VALUES (?, ?, ?, ?, ?)',
    ).run(input.binding.attemptId, input.binding.harnessSessionId, startedAt, binding.json, binding.digest);
  });
  return { bindingDigest: binding.digest };
}

export function submittedUnitCount(host: RunResultRecordsHost, attemptId: string): number {
  const row = host.db.prepare('SELECT count(DISTINCT unit_ordinal) submitted FROM analysis_harness_spans WHERE attempt_id = ? AND unit_ordinal IS NOT NULL')
    .get(attemptId) as SqlRow;
  return asNumber(row.submitted);
}

export function recordSpan(
  host: RunResultRecordsHost,
  attemptId: string,
  ordinal: number,
  span: { sessionId: string; startSeq: number; endSeq: number },
  unitOrdinal: number | null,
  turn: { attemptIndex: number; payloadDigest: string | null; unitMessageDigest: string; adaptationId: string | null; nativeWeb?: TurnNativeWeb | undefined } & import('./unit-skills.js').UnitSkillRecord,
): void {
  const recordedAt = new Date().toISOString();
  const record = canonicalRecord({
    spanId: randomUUID(), attemptId, ordinal, harnessSessionId: span.sessionId, startSeq: span.startSeq, endSeq: span.endSeq, unitOrdinal, recordedAt,
    attemptIndex: turn.attemptIndex, payloadDigest: turn.payloadDigest, unitMessageDigest: turn.unitMessageDigest,
    ...(turn.skillBytes === undefined ? {} : { skillBytes: turn.skillBytes }), ...(turn.skillRequests ? { skillRequests: turn.skillRequests } : {}), ...(turn.skillUsage ? { skillUsage: turn.skillUsage } : {}), ...(turn.nativeWeb === undefined ? {} : { nativeWeb: turn.nativeWeb }),
    ...(turn.adaptationId === null ? {} : { adaptationId: turn.adaptationId }),
  });
  const spanId = (parseCanonicalJson(record.json) as { spanId: string }).spanId;
  host.db.prepare(
    `INSERT INTO analysis_harness_spans(span_id, attempt_id, ordinal, harness_session_id, start_seq, end_seq, unit_ordinal, recorded_at, canonical_json, sha256)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(spanId, attemptId, ordinal, span.sessionId, span.startSeq, span.endSeq, unitOrdinal, recordedAt, record.json, record.digest);
}

export function recordAdaptation(host: RunResultRecordsHost, input: PlanAdaptationInput): { adaptationId: string; digest: string; recordedAt: string } {
  const adaptationId = randomUUID();
  const recordedAt = new Date().toISOString();
  const built = buildPlanAdaptationRecord({ adaptationId, ...input, attemptIndex: input.attemptIndex ?? 2, recordedAt });
  host.db.prepare(
    `INSERT INTO analysis_plan_adaptations(adaptation_id, attempt_id, ordinal, unit_ordinal, adaptation_class, recorded_at, canonical_json, sha256)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(adaptationId, input.attemptId, input.ordinal, input.unitOrdinal, input.adaptationClass ?? 'safe-retry', recordedAt, built.json, built.digest);
  return { adaptationId, digest: built.digest, recordedAt };
}

export function persistRevision(host: RunResultRecordsHost, input: RevisionPersistInput): { resultSetId: string; revisionId: string; ordinal: number; digest: string } {
  const { facts } = input;
  const live = host.launch.live;
  // Under ordinary-production the revision names the binding the Run's plan froze (Issue #811), not the one configured now.
  const produced = facts.productionBinding;
  const createdAt = new Date().toISOString();
  return transact(host.db, () => {
    const kind = host.definition.kind;
    let resultSetRow = host.db.prepare('SELECT result_set_id FROM analysis_result_sets WHERE book_id = ? AND kind = ?').get(facts.bookId, kind) as SqlRow | undefined;
    if (resultSetRow === undefined) {
      const resultSetId = randomUUID();
      const record = canonicalRecord({ resultSetId, bookId: facts.bookId, kind, createdAt });
      host.db.prepare('INSERT INTO analysis_result_sets(result_set_id, book_id, kind, created_at, canonical_json, sha256) VALUES (?, ?, ?, ?, ?, ?)')
        .run(resultSetId, facts.bookId, kind, createdAt, record.json, record.digest);
      resultSetRow = { result_set_id: resultSetId };
    }
    const resultSetId = asString(resultSetRow.result_set_id);
    const ordinalRow = host.db.prepare('SELECT count(*) total, max(ordinal) latest FROM analysis_result_set_revisions WHERE result_set_id = ?').get(resultSetId) as SqlRow;
    const ordinal = asNumber(ordinalRow.total) + 1;
    if (facts.update !== null) {
      // A plan with a predecessor appends directly after it; a range-bound first Task's plan has none
      // and must still be the revision that starts the Result Set.
      const predecessor = facts.update.predecessor;
      requireAnalysis(predecessor === null
        ? ordinal === 1
        : asNumber(ordinalRow.latest) === predecessor.ordinal && ordinal === predecessor.ordinal + 1,
      'ANALYSIS_PREDECESSOR_DRIFT', '前一修订版已不再是结果集的最新修订版；后继修订版未写入。');
    }
    const revisionId = randomUUID();
    const successor = facts.update !== null;
    const unitRecords = input.units.map((unit) => {
      const lineage = successor ? { lineage: unit.lineage } : {};
      const body = unit.closed.state === 'closed'
        ? {
            unitOrdinal: unit.unitOrdinal,
            state: 'closed',
            requestDigest: unit.requestDigest,
            responseDigest: unit.closed.responseDigest,
            usage: unit.closed.usage,
            ...lineage,
            ...(unit.closed.result as Record<string, unknown>),
          }
        : { unitOrdinal: unit.unitOrdinal, state: 'gap', requestDigest: unit.requestDigest, ...lineage, gap: unit.closed.gap };
      return { unitOrdinal: unit.unitOrdinal, state: unit.closed.state, record: canonicalRecord(body) };
    });
    const base = {
      schema: successor ? host.definition.successorRevisionSchema : host.definition.revisionSchema,
      kind,
      contractVersion: host.definition.contractVersion,
      resultSetId,
      revisionId,
      ordinal,
      createdAt,
      manuscriptPin: {
        bookId: facts.bookId,
        manuscriptId: facts.checkpoint.manuscriptId,
        revisionId: facts.checkpoint.revisionId,
        revisionLabel: facts.checkpoint.revisionLabel,
        revisionDigest: facts.checkpoint.revisionDigest,
      },
      coverageManifestDigest: facts.manifestDigest,
      // The contract the Run executed (Issue #901): a factual level's own; every other kind's, and an earlier plan's, as before.
      schemaDigest: host.definitionForRun(facts.runRecordId, facts.promptContractDigest).schemaDigest,
      ...(host.definition.contractIdentity?.categoryConfiguration === undefined ? {} : { categoryConfigurationIdentity: canonicalJson(host.definition.contractIdentity.categoryConfiguration) }),
      reducerDigest: host.definition.reducerDigest,
      // The revision pins the route that produced it: the fixture on the deterministic route, the
      // live route's own identity when the Run actually transmitted.
      adapterPin: produced !== null
        ? { route: produced.route, model: produced.model, fixtureIdentity: null, fixtureSha256: null }
        : live === null
        ? { route: LOCAL_DETERMINISTIC_ROUTE, model: LOCAL_DETERMINISTIC_MODEL, fixtureIdentity: facts.route!.fixtureIdentity, fixtureSha256: facts.route!.fixtureSha256 }
        : { route: live.route, model: live.model, fixtureIdentity: null, fixtureSha256: null },
      bindingPin: {
        attemptId: input.attemptId,
        bindingDigest: input.bindingDigest,
        harnessSessionId: input.harnessSessionId,
        behaviorCompositionDigest: facts.behaviorCompositionDigest,
        promptContractDigest: facts.promptContractDigest,
      },
      policyPin: host.executionBindingOf(facts.runRecordId)?.binding.policyPin ?? (produced !== null
        ? { operationalScope: 'ordinary-production', providerProcessingVersion: ORDINARY_PRODUCTION_PROVIDER_PROCESSING_VERSION, activePolicySetVersion: ACTIVE_SET_VERSION, liveTransmissions: 'bounded-by-run' }
        : live === null
        ? { operationalScope: 'development-ci', providerProcessingVersion: facts.selectedPolicyIdentity?.providerProcessingVersion === 'v29' ? 'v29' : 'v1',
          activePolicySetVersion: facts.selectedPolicyIdentity?.activePolicySetVersion ?? ACTIVE_SET_VERSION, liveTransmissions: 0 }
        : { operationalScope: 'developer-live', providerProcessingVersion: DEVELOPER_LIVE_PROVIDER_PROCESSING_VERSION, activePolicySetVersion: ACTIVE_SET_VERSION, liveTransmissions: 'bounded-by-run' }),
      provenance: {
        taskIntentId: facts.taskIntentId,
        runRecordId: facts.runRecordId,
        attemptId: input.attemptId,
        planVersion: facts.planVersionOrdinal,
        adaptations: { count: input.adaptedUnitOrdinals.length, unitOrdinals: [...input.adaptedUnitOrdinals] },
      },
      usage: input.usage,
      coverage: input.reduction.coverage,
      reducerClosure: input.reduction.reducerClosure,
      assurance: input.reduction.assurance,
      gaps: input.reduction.gaps,
      // The kind's own components: the baseline's conflicts, cross-unit findings, sections, and
      // synthesis; the factual kind's findings, excluded appendix, assertion counts, and research
      // disclosure. Canonical JSON sorts keys, so the record's bytes do not depend on this order.
      ...input.reduction.components,
      unitDigests: unitRecords.map((unit) => ({ unitOrdinal: unit.unitOrdinal, state: unit.state, sha256: unit.record.digest })),
    };
    const body = canonicalRecord(facts.update === null ? base : {
      ...base,
      update: {
        mode: facts.update.mode,
        predecessor: facts.update.predecessor === null
          ? null
          : { revisionId: facts.update.predecessor.revisionId, ordinal: facts.update.predecessor.ordinal, digest: facts.update.predecessor.digest },
        reusePlanDigest: facts.update.reusePlanDigest,
        selectedRange: facts.update.selectedRange,
        counts: facts.update.reusePlan.counts,
      },
      lineage: revisionLineage(input.units, facts.update.mode),
    });
    host.db.prepare(
      `INSERT INTO analysis_result_set_revisions(
           revision_id, result_set_id, ordinal, task_intent_id, run_record_id, attempt_id, manuscript_revision_id,
           manuscript_revision_digest, coverage_manifest_sha256, contract_version, created_at, canonical_json, sha256
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(revisionId, resultSetId, ordinal, facts.taskIntentId, facts.runRecordId, input.attemptId, facts.checkpoint.revisionId,
      facts.checkpoint.revisionDigest, facts.manifestDigest, host.definition.contractVersion, createdAt, body.json, body.digest);
    const insertUnit = host.db.prepare('INSERT INTO analysis_unit_results(revision_id, unit_ordinal, state, canonical_json, sha256) VALUES (?, ?, ?, ?, ?)');
    for (const unit of unitRecords) insertUnit.run(revisionId, unit.unitOrdinal, unit.state, unit.record.json, unit.record.digest);
    return { resultSetId, revisionId, ordinal, digest: body.digest };
  });
}

export function recordOutcome(host: RunResultRecordsHost, input: {
  taskIntentId: string;
  runRecordId: string;
  classification: keyof typeof OUTCOME_LABELS;
  resultSetRevisionId: string | null;
  summary: string;
  safeNextAction: string;
  /**
   * The Run Report of the Run this outcome settles (ADR 0066 §Run Report). It is written here,
   * once, inside the outcome's canonical JSON and beside the digest of its own canonical form;
   * the outcomes relation is insert-only under the immutability triggers, so nothing rewrites it.
   */
  report: RunReportRecord;
  /** Why an interrupted Run stopped, when the Run Budget Ceiling stopped it (Issue #51, S16a); named only then. */
  stop?: RunStop;
}): void {
  const outcomeId = randomUUID();
  const recordedAt = new Date().toISOString();
  const record = canonicalRecord({
    outcomeId,
    taskIntentId: input.taskIntentId,
    runRecordId: input.runRecordId,
    classification: input.classification,
    resultSetRevisionId: input.resultSetRevisionId,
    summary: input.summary,
    safeNextAction: input.safeNextAction,
    report: input.report,
    reportDigest: runReportDigest(input.report),
    recordedAt,
    ...(input.stop === undefined ? {} : { stop: { ...input.stop } }),
  });
  host.db.prepare(
    `INSERT INTO analysis_task_outcomes(outcome_id, task_intent_id, run_record_id, classification, result_set_revision_id, recorded_at, canonical_json, sha256)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(outcomeId, input.taskIntentId, input.runRecordId, input.classification, input.resultSetRevisionId, recordedAt, record.json, record.digest);
}
