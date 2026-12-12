import type { DatabaseSync } from 'node:sqlite';
import type { NativeWebAbilityState, NativeWebCharges, NativeWebRunReference, NativeWebStepRecord, RunReportNativeWebProjection, TurnNativeWeb } from '../../shared/protocol/native-web.js';
import { nativeAbilityState, type NativeWebReading } from '../provider/native-web.js';
import type { NativeWebAbility, WebAccessChoice } from '../provider/web-access.js';
import { isRecord, parseCanonicalJson } from './canonical.js';
import { NativeWebAttempts, REQUEST_FAILED } from './native-web-attempts.js';

export type { TurnNativeWeb } from '../../shared/protocol/native-web.js';

/** Add what separate requests ran. A count nobody stated stays unknown: it is never read as zero. */
export function addCharges(charges: ReadonlyArray<NativeWebCharges>): NativeWebCharges {
  const add = (field: 'searches' | 'reads'): number | null => {
    const stated = charges.flatMap((entry) => entry[field] === null ? [] : [entry[field]]);
    return stated.length === 0 ? null : stated.reduce((sum, count) => sum + count, 0);
  };
  return { searches: add('searches'), reads: add('reads'), basis: charges.length > 0 && charges.every((entry) => entry.basis === 'provider-reported') ? 'provider-reported'
    : charges.every((entry) => entry.basis === 'not-reported') ? 'not-reported' : 'counted-calls' };
}

function stateOf(reading: NativeWebReading, ability: NativeWebAbility): NativeWebAbilityState {
  const state = nativeAbilityState(reading, ability);
  if (state === 'not-used') return 'not-called';
  const calls = reading.calls.filter((call) => call.ability === ability && (ability === 'read' || call.action === 'search'));
  return state === 'worked' && calls.every((call) => call.outcome.state === 'empty') ? 'no-results' : state;
}

type StepTurnFacts = Pick<NativeWebStepRecord, 'charges' | 'continuations'>;

/** One answered step in the words a record keeps: no query, no page text, no provider token. */
export function nativeWebStepRecord(step: NativeWebStepRecord['step'], reading: NativeWebReading, turn: StepTurnFacts): NativeWebStepRecord {
  return { step, states: Object.fromEntries(reading.offered.map((ability) => [ability, stateOf(reading, ability)])),
    failures: reading.calls.flatMap((call) => call.outcome.state === 'failed' ? [{ ability: call.ability, code: call.outcome.code, address: call.address }] : []),
    sources: reading.sources, citations: reading.citations, searchSuggestions: reading.searchSuggestions, ...turn };
}

/** A step whose request brought no readable answer. What its tools did is unknown, so it never reads as 未调用. */
export function unansweredStepRecord(step: NativeWebStepRecord['step'], offered: ReadonlyArray<NativeWebAbility>, turn: StepTurnFacts): NativeWebStepRecord {
  return { step, states: Object.fromEntries(offered.map((ability) => [ability, 'failed' as const])),
    failures: offered.map((ability) => ({ ability, code: REQUEST_FAILED, address: null })), sources: [], citations: [], searchSuggestions: null, ...turn };
}

/** One ability over a whole Run, from how it stands in each unit or claim. Work of one part never hides another part's failure. */
export function overallState(states: ReadonlyArray<NativeWebAbilityState>): NativeWebAbilityState {
  const has = (state: NativeWebAbilityState): boolean => states.includes(state);
  if (states.length === 0) return 'unavailable';
  const answered = has('worked') || has('no-results');
  if (has('partly-failed') || ((has('failed') || has('unfinished')) && answered)) return 'partly-failed';
  return has('failed') ? 'failed' : has('unfinished') ? 'unfinished' : has('worked') ? 'worked' : has('no-results') ? 'no-results' : 'not-called';
}

const toldBy = (db: DatabaseSync, runs: string, ...ids: string[]): NativeWebRunReference => {
  const row = db.prepare(`SELECT o.run_record_id FROM analysis_task_outcomes o WHERE o.run_record_id = (${runs}) AND json_type(o.canonical_json, '$.report.nativeWeb') = 'object'`).get(...ids);
  return row === undefined ? {} : { nativeWebRunRecordId: String(row.run_record_id) };
};
/** The Task's latest Run, when its sealed report tells of the model's own web tools. The account itself is read on its own. */
export const nativeWebRunOfTask = (db: DatabaseSync, taskIntentId: string): NativeWebRunReference =>
  toldBy(db, 'SELECT run_record_id FROM analysis_run_records WHERE task_intent_id = ? ORDER BY rowid DESC LIMIT 1', taskIntentId);
/** The same for one result: the Run that produced exactly this revision. */
export const nativeWebRunOfRevision = (db: DatabaseSync, revisionId: string): NativeWebRunReference =>
  toldBy(db, 'SELECT run_record_id FROM analysis_result_set_revisions WHERE revision_id = ?', revisionId);
/** The same for the Book's document one writing result became, however many Tasks came after it. */
export const nativeWebRunOfDraft = (db: DatabaseSync, bookId: string, documentId: string): NativeWebRunReference =>
  toldBy(db, 'SELECT r.run_record_id FROM writing_drafts d JOIN analysis_result_set_revisions r ON r.revision_id = d.analysis_revision_id WHERE d.document_id = ? AND d.book_id = ?', documentId, bookId);

/** The Run Report's account of the model's own web tools, read back from the turns the Run recorded, a resumed Run's earlier ones included. */
export function readNativeWebReport(db: DatabaseSync, input: { readonly runRecordId: string; readonly choice: WebAccessChoice; readonly route: string; readonly model: string }): RunReportNativeWebProjection {
  const rows = db.prepare(`SELECT s.unit_ordinal, s.canonical_json, a.ordinal attempt_ordinal FROM analysis_harness_spans s JOIN analysis_execution_attempts a USING (attempt_id)
    WHERE a.run_record_id = ? AND json_type(s.canonical_json, '$.nativeWeb') IS NOT NULL ORDER BY a.ordinal, s.ordinal`).all(input.runRecordId);
  // One account per unit or claim. Work a resumed Run began again is judged by its last execution alone.
  const parts = new Map<string, { readonly execution: unknown; readonly unitOrdinal: number | null; readonly claimId: string | null; readonly attempts: NativeWebAttempts }>();
  const steps = rows.flatMap((row) => {
    const span = parseCanonicalJson(String(row.canonical_json));
    if (!isRecord(span) || !isRecord(span.nativeWeb)) return [];
    const turn = span.nativeWeb as unknown as TurnNativeWeb;
    const unitOrdinal = row.unit_ordinal === null ? null : Number(row.unit_ordinal), claimId = turn.claimId ?? null;
    const key = `${unitOrdinal}:${claimId}`;
    if (parts.get(key)?.execution !== row.attempt_ordinal) parts.set(key, { execution: row.attempt_ordinal, unitOrdinal, claimId, attempts: new NativeWebAttempts() });
    for (const step of turn.steps) parts.get(key)!.attempts.note(step, step.retries);
    return turn.steps.map((step) => ({ ...step, unitOrdinal, claimId, attemptIndex: Number(span.attemptIndex) }));
  });
  const ability = (name: NativeWebAbility): RunReportNativeWebProjection['search'] => ({ source: input.choice[name].source,
    state: input.choice[name].source === 'model-native' ? overallState([...parts.values()].flatMap(({ attempts }) => attempts.state(name) ?? [])) : null });
  return { route: input.route, model: input.model, search: ability('search'), read: ability('read'),
    charges: steps.length === 0 ? { searches: null, reads: null, basis: 'not-reported' } : addCharges(steps.map((step) => step.charges)),
    continuations: steps.reduce((sum, step) => sum + step.continuations, 0),
    unverified: [...parts.values()].flatMap(({ unitOrdinal, claimId, attempts }) => attempts.unverified.map((part) => ({ ...part, unitOrdinal, claimId }))), steps };
}
