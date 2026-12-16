import type { DatabaseSync } from 'node:sqlite';
import { BASELINE_ANALYSIS_KIND, type CoverageManifestProjection } from '../../shared/protocol.js';
import type { ReviewLedgerAnchorInput, ReviewLedgerJudgmentInput, ReviewLedgerReading, ReviewLedgerResume } from '../../shared/protocol/review-ledger.js';
import { canonicalRecord, isRecord, parseCanonicalJson, requireAnalysis } from '../analysis/canonical.js';
import { EditorialContentService } from '../editorial-content/service.js';
import { contentAnchor, READ_THROUGH_CATEGORY, type ReadingAnchor } from './read-through-contract.js';
import type { ReadThroughJudgment } from './read-through-judgments.js';
import { READ_THROUGH_RESULT_SCHEMA, type ReadThroughRecord } from './read-through-kind.js';
import { TERMINAL_CATEGORY_EVENTS, type ReviewRunCategoryEventState } from './review-run-state.js';

type Row = Record<string, unknown>;

function record(row: Row): Record<string, unknown> {
  const value = parseCanonicalJson(String(row.canonical_json));
  requireAnalysis(isRecord(value) && canonicalRecord(value).digest === row.sha256, 'ANALYSIS_RECORD_INVALID', '通读记录与摘要不一致。');
  return value;
}

/** Run states in which the execution owner holds the Run now; anything else has stopped or not begun. */
const IN_FLIGHT = new Set(['admitted', 'executing', 'pausing', 'cancelling']);

interface UnitReading { readonly ordinal: number; readonly closed: boolean; readonly code: string | null }

/**
 * What 按章通读 came to in one Review Run, for 统一审阅底账 (Issue #1880) to open and refresh from. It is a read: it starts, repairs and
 * infers nothing. `null` means the Run has no read-through of that manuscript revision, never that one found nothing.
 *
 * A block is `source-text` only when its window was sent as manuscript text and closed. Search hits and passages the check stage
 * fetched back are evidence for a judgement and never coverage; a paragraph known only from the baseline's chapter synopsis is
 * `summary-only`.
 */
export function readThroughReading(db: DatabaseSync, bookId: string, reviewRunId: string, manuscriptRevisionId: string): ReviewLedgerReading | null {
  const run = db.prepare('SELECT canonical_json, sha256 FROM review_runs WHERE review_run_id = ? AND book_id = ?').get(reviewRunId, bookId) as Row | undefined;
  if (run === undefined) return null;
  const snapshot = record(run) as { categories: readonly { categoryId: string; task: { taskIntentId: string } | null }[] };
  const taskIntentId = snapshot.categories.find((category) => category.categoryId === READ_THROUGH_CATEGORY)?.task?.taskIntentId;
  if (taskIntentId === undefined) return null;
  const manifest = coverage(db, taskIntentId);
  if (manifest === null || manifest.manuscript.revisionId !== manuscriptRevisionId || manifest.manuscript.bookId !== bookId) return null;

  const runRecord = db.prepare('SELECT run_record_id FROM analysis_run_records WHERE task_intent_id = ?').get(taskIntentId) as Row | undefined;
  const runRecordId = runRecord === undefined ? null : String(runRecord.run_record_id);
  const runState = runRecordId === null ? null : String((db.prepare('SELECT state FROM analysis_run_states WHERE run_record_id = ? ORDER BY sequence DESC LIMIT 1').get(runRecordId) as Row | undefined)?.state ?? 'authorized');
  const lastEvent = db.prepare('SELECT state, detail FROM review_run_category_events WHERE review_run_id = ? AND category_id = ? ORDER BY sequence DESC LIMIT 1')
    .get(reviewRunId, READ_THROUGH_CATEGORY) as { state: ReviewRunCategoryEventState; detail: string } | undefined;
  const revision = runRecordId === null ? undefined : db.prepare('SELECT revision_id, canonical_json, sha256 FROM analysis_result_set_revisions WHERE run_record_id = ? ORDER BY ordinal DESC LIMIT 1').get(runRecordId) as Row | undefined;
  const units = runRecordId === null ? [] : revision === undefined ? checkpointed(db, runRecordId) : settled(db, String(revision.revision_id));
  const body = revision === undefined ? null : record(revision).readingJudgments;
  const result = isRecord(body) && body.schema === READ_THROUGH_RESULT_SCHEMA ? body as unknown as ReadThroughRecord : null;

  const closed = new Set(units.filter((unit) => unit.closed).map((unit) => unit.ordinal));
  const blocks = new Map<string, ReviewLedgerReading['blocks'][number]>();
  for (const [blockId, digest] of summarized(db, bookId, manuscriptRevisionId)) blocks.set(blockId, { blockId, digest, basis: 'summary-only' });
  for (const unit of manifest.units) if (closed.has(unit.ordinal)) unit.blockIds.forEach((blockId, index) => blocks.set(blockId, { blockId, digest: unit.blockDigests[index]!, basis: 'source-text' }));

  const cards = db.prepare(`SELECT f.review_run_id, f.finding_id FROM review_findings f JOIN review_runs r ON r.review_run_id = f.review_run_id
    WHERE r.book_id = ? AND f.category_id = ? AND f.kind_ref = ? ORDER BY (f.review_run_id = ?) DESC, r.ordinal DESC LIMIT 1`);
  const held = contentStanding(db, bookId, manifest.manuscript.branchId, result);
  const judgments = held.judgments.map((judgment): ReviewLedgerJudgmentInput => {
    const card = judgment.findingId === null ? undefined : cards.get(bookId, READ_THROUGH_CATEGORY, judgment.findingId, reviewRunId) as Row | undefined;
    return judgmentInput(judgment, card === undefined ? [] : [{ reviewRunId: String(card.review_run_id), findingId: String(card.finding_id) }]);
  });
  const unread = manifest.units.length - closed.size, checked = result?.check.state === 'closed', check = result?.check ?? null;
  const open = held.judgments.filter((judgment) => !judgment.settled);
  const stop = check?.readBack?.stop?.detail ?? null;
  const omitted = check?.omitted.candidates ?? 0;
  const obligations: ReviewLedgerReading['obligations'] = [
    { obligationId: 'cross-check', label: '跨章反向核对', settled: checked && omitted === 0,
      reason: checked ? omitted === 0 ? null : `另有 ${omitted} 条判断超出一次核对的范围，没有核对。` : check?.reason ?? '还没有开始跨章反向核对。' },
    ...held.obligations,
    ...open.map((judgment) => ({ obligationId: `judgment/${judgment.judgmentKey}`, label: judgment.claim, settled: false, reason: [judgment.standingReason, stop].filter((part) => part !== null).join('') || null })),
  ];
  const running = runState !== null && IN_FLIGHT.has(runState);
  const unknown = units.some((unit) => unit.code === 'outcome-unknown') || check?.code === 'outcome-unknown';
  const complete = revision !== undefined && unread === 0 && obligations.every((obligation) => obligation.settled);
  // 继续审阅 of the same Run does what is left while the category has no terminal event; after that only a new Run can.
  const resume: ReviewLedgerResume = running ? 'wait' : unknown ? 'reconcile-first' : lastEvent === undefined || !TERMINAL_CATEGORY_EVENTS.has(lastEvent.state) ? 'continue-run' : 'supplement-run';
  const read = `已通读 ${closed.size}/${manifest.units.length} 个原文窗口`;
  const detail = complete ? `${read}，判断都已核对。` : runRecordId === null ? lastEvent?.detail ?? '按章通读尚未开始。'
    : running ? `${read}，正在进行。` : `${read}${unread > 0 ? `，还有 ${unread} 个窗口没有读到` : ''}${open.length > 0 ? `，${open.length} 条判断待核` : ''}。${stop ?? (checked ? '' : check?.reason ?? lastEvent?.detail ?? '')}`;
  return { reviewRunId, manuscriptRevisionId, state: complete ? 'completed' : running ? 'running' : 'stopped', detail, resume, blocks: [...blocks.values()], obligations, judgments };
}

/**
 * The frozen built-in content against this store now (Issue #1882). Content withdrawn or changed since sends what rested on it back
 * to 待核; a passage a timing judgement rested on that has changed asks for a recheck and cancels nothing; a factual judgement
 * settles only on pages this computer kept for this Book. Everything that was not checked stays an obligation of its own.
 */
function contentStanding(db: DatabaseSync, bookId: string, branchId: string, result: ReadThroughRecord | null): { judgments: readonly ReadThroughJudgment[]; obligations: ReviewLedgerReading['obligations'] } {
  if (result === null || result.content === null) return { judgments: result?.judgments ?? [], obligations: [] };
  const service = new EditorialContentService(db), { pin, gaps } = result.content;
  const changes = new Map(service.checkPin(pin, bookId).changes.map((change) => [change.groupId, change.message] as const));
  const back = (judgment: ReadThroughJudgment, reason: string): ReadThroughJudgment => ({ ...judgment, standing: 'candidate', standingReason: reason, settled: false, findingId: null });
  const obligations: Array<ReviewLedgerReading['obligations'][number]> = gaps.map((gap, index) =>
    ({ obligationId: `content/${gap.groupId ?? 'set'}/${gap.ruleId ?? index}`, label: '内置方法与核对', settled: false, reason: gap.message }));
  const judgments = result.judgments.map((judgment): ReadThroughJudgment => {
    if (judgment.reveal !== null && judgment.settled) {
      const moved = changes.get('K03');
      if (moved !== undefined) return back(judgment, moved);
      const recheck = service.recheckPremises(branchId, judgment.reveal);
      if (recheck.state === 'review') obligations.push({ obligationId: `premise/${judgment.judgmentKey}`, label: judgment.claim, settled: false,
        reason: `所依据的${recheck.changed.some((change) => change.role === 'premise') ? '远处前提' : '原文'}已经改动，需要复核；原判断保留。` });
    }
    if (judgment.about !== 'fact' || judgment.fact === null || judgment.fact.context === 'fiction' || judgment.standing === 'withdrawn' || judgment.primary === null) return judgment;
    const moved = changes.get('K04');
    if (moved !== undefined) return back(judgment, moved);
    if (gaps.some((gap) => gap.groupId === 'K04')) return judgment;
    const assessed = service.assessClaim(pin, bookId, branchId, { anchor: contentAnchor(judgment.primary), context: judgment.fact.context,
      propositions: judgment.fact.propositions.map((proposition, index) => ({ propositionId: String(index + 1), ...proposition, evidence: [] })) });
    return back(judgment, [assessed.wording.state === 'verbatim' ? null : assessed.wording.reason, ...new Set(assessed.propositions.map((proposition) => proposition.reason))].filter((part) => part !== null).join(''));
  });
  return { judgments, obligations };
}

function judgmentInput(judgment: ReadThroughJudgment, findings: ReviewLedgerJudgmentInput['findings']): ReviewLedgerJudgmentInput {
  const anchor = (place: ReadingAnchor): ReviewLedgerAnchorInput => ({ blockId: place.blockId, fromGrapheme: place.fromGrapheme, toGrapheme: place.toGrapheme, expectedText: place.text });
  return { judgmentKey: judgment.judgmentKey, standing: judgment.standing, standingReason: judgment.standingReason, severity: judgment.severity, claim: judgment.claim,
    primaryAnchors: judgment.primary === null ? [] : [anchor(judgment.primary)], findings,
    premises: judgment.premises === null ? null : judgment.premises.map((premise) => ({ statement: premise.statement, anchor: premise.anchor === null ? null : anchor(premise.anchor), source: null })),
    counterexample: judgment.counterexample === null ? null : { statement: judgment.counterexample.statement, anchor: anchor(judgment.counterexample.anchor) },
    risk: judgment.risk, outwardWording: judgment.outwardWording };
}

function coverage(db: DatabaseSync, taskIntentId: string): CoverageManifestProjection | null {
  const row = db.prepare("SELECT canonical_json, sha256 FROM analysis_plan_records WHERE task_intent_id = ? AND component = 'coverage-manifest' ORDER BY plan_version DESC LIMIT 1").get(taskIntentId) as Row | undefined;
  return row === undefined ? null : record(row) as unknown as CoverageManifestProjection;
}

function settled(db: DatabaseSync, revisionId: string): UnitReading[] {
  return (db.prepare('SELECT unit_ordinal, state, canonical_json, sha256 FROM analysis_unit_results WHERE revision_id = ? ORDER BY unit_ordinal').all(revisionId) as Row[]).map((row) =>
    ({ ordinal: Number(row.unit_ordinal), closed: row.state === 'closed', code: row.state === 'closed' ? null : String((record(row).gap as { code: string }).code) }));
}

/** A Run that stopped before its revision keeps each window it read; those are read, and nothing else is. */
function checkpointed(db: DatabaseSync, runRecordId: string): UnitReading[] {
  return (db.prepare('SELECT unit_ordinal, canonical_json, sha256 FROM analysis_unit_checkpoints WHERE run_record_id = ? ORDER BY unit_ordinal').all(runRecordId) as Row[]).map((row) => {
    const { closed } = (record(row).unit as { closed: { state: string; gap?: { code: string } } });
    return { ordinal: Number(row.unit_ordinal), closed: closed.state === 'closed', code: closed.gap?.code ?? null };
  });
}

/** Paragraphs whose chapter the baseline analysis of this same revision summarized. */
function summarized(db: DatabaseSync, bookId: string, manuscriptRevisionId: string): ReadonlyArray<readonly [string, string]> {
  const row = db.prepare(`SELECT r.revision_id, r.task_intent_id FROM analysis_result_set_revisions r JOIN analysis_result_sets s ON s.result_set_id = r.result_set_id
    WHERE s.book_id = ? AND s.kind = ? AND r.manuscript_revision_id = ? ORDER BY r.ordinal DESC LIMIT 1`).get(bookId, BASELINE_ANALYSIS_KIND, manuscriptRevisionId) as Row | undefined;
  const manifest = row === undefined ? null : coverage(db, String(row.task_intent_id));
  if (row === undefined || manifest === null) return [];
  const told = new Set((db.prepare("SELECT unit_ordinal, canonical_json, sha256 FROM analysis_unit_results WHERE revision_id = ? AND state = 'closed'").all(String(row.revision_id)) as Row[])
    .filter((unit) => { const { synopsis } = record(unit); return typeof synopsis === 'string' && synopsis.trim().length > 0; }).map((unit) => Number(unit.unit_ordinal)));
  return manifest.units.filter((unit) => told.has(unit.ordinal)).flatMap((unit) => unit.blockIds.map((blockId, index) => [blockId, unit.blockDigests[index]!] as const));
}
