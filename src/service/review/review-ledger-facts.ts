import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import type { CoverageManifestProjection, EditorialMarkBasisProjection, EditorialMarkKind, ReviewFindingSeverity, ReviewFindingStatus, ReviewScopeKind } from '../../shared/protocol.js';
import type { ProcedureDefinitionDocument, ProcedureDefinitionPin } from '../../shared/protocol/procedures.js';
import type { ReviewLedgerAnchor, ReviewLedgerContributor, ReviewLedgerJudgmentInput, ReviewLedgerMember, ReviewLedgerResume, ReviewLedgerSourceRef } from '../../shared/protocol/review-ledger.js';
import type { ReviewSynthesisSummary } from '../../shared/protocol/review-synthesis.js';
import { canonicalJson, isRecord, sha256Hex } from '../analysis/canonical.js';
import { manifestDigestIsExact, type ManifestBlockInput } from '../analysis/coverage-manifest.js';
import { compositeMembers } from '../procedures/composite.js';
import { exactLocalCandidateIds, type AnyLocalCheckResult } from './deterministic/checker.js';
import type { AnyLocalCheckPlan } from './deterministic/plan.js';
import type { ScanContribution, ScanIssue, ScanPiece } from './review-ledger-coverage.js';
import type { ReviewDeliverableReading } from '../production-documents.js';
import { deliverableCoverageLine, readDeliverableCoverage } from './deliverable-comparison.js';
import { READ_THROUGH_CATEGORY } from './read-through-contract.js';
import { findingSources, taskSources, type SourceCheck } from './review-ledger-sources.js';
import { judgeQuotation, type JudgedQuotation, type QuotationSource, type ReviewQuotations } from './review-quotation.js';
import type { ReviewFindingWritten } from '../../shared/protocol/review-runs.js';
import { decidedWording } from './decided-wording.js';
import { newestSuggestionVersion, reviewFindingStatus, type ReviewMarkStatus } from './review-run-state.js';
import { readLocalStageArtifacts } from './local-stage-reader.js';

/**
 * What the existing records say of a whole-manuscript review (Issue #1880; ADR 0113 §6): the Review Runs, their results, findings
 * and the revision they read. Read-only throughout. Every owner keeps writing its own records, and nothing is filled in here.
 */
export class ReviewLedgerError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'ReviewLedgerError';
  }
}

export function requireLedger(condition: unknown, code: string, message: string): asserts condition {
  if (!condition) throw new ReviewLedgerError(code, message);
}

type SqlRow = Record<string, SQLOutputValue>;

/** A stored canonical record, refused when it no longer matches its own digest. */
export function storedRecord(json: unknown, digest: unknown): Record<string, unknown> {
  requireLedger(typeof json === 'string' && sha256Hex(json) === digest, 'REVIEW_LEDGER_RECORD_INVALID', '审阅底账所依据的记录与其摘要不一致。');
  const record = JSON.parse(json) as unknown;
  requireLedger(isRecord(record), 'REVIEW_LEDGER_RECORD_INVALID', '审阅底账所依据的记录无效。');
  return record;
}

export interface RunCategory {
  readonly categoryId: string;
  readonly executor: string;
  readonly entry: { readonly label: string; readonly batchApply: boolean; readonly riskPointsOnly: boolean; readonly synthesisKey?: string;
    readonly deliverables?: ReviewDeliverableReading;
    readonly seriesKnowledge?: { readonly revisions: ReadonlyArray<{ readonly revisionId: string }> } };
  readonly task: null | { readonly taskIntentId: string };
}

export interface LedgerRun {
  readonly reviewRunId: string;
  readonly bookId: string;
  readonly ordinal: number;
  readonly manuscriptId: string;
  readonly branchId: string;
  readonly manuscriptRevisionId: string;
  readonly manuscriptRevisionLabel: string;
  readonly scopeKind: ReviewScopeKind;
  readonly authorized: boolean;
  readonly configurationDigest: string;
  readonly composite?: ProcedureDefinitionPin;
  readonly createdAt: string;
  readonly categories: ReadonlyArray<RunCategory>;
  readonly localPlan: AnyLocalCheckPlan | null;
  readonly procedures: ReadonlyMap<string, ProcedureDefinitionPin>;
  /** The version each member really executes, also inside a composite, whose own pin names the whole procedure. */
  readonly executors: ReadonlyMap<string, ProcedureDefinitionPin>;
}

/** One Run of this Book; another Book's Run is refused before anything of it is read. */
export function readLedgerRun(db: DatabaseSync, bookId: string, reviewRunId: string): LedgerRun {
  const row = db.prepare(`SELECT r.*, EXISTS(SELECT 1 FROM review_run_authorizations a WHERE a.review_run_id = r.review_run_id) authorized
    FROM review_runs r WHERE r.review_run_id = ? AND r.book_id = ?`).get(reviewRunId, bookId) as SqlRow | undefined;
  requireLedger(row !== undefined, 'REVIEW_LEDGER_RUN_NOT_FOUND', '这次审阅不属于这本书，或已不存在。');
  const record = storedRecord(row.canonical_json, row.sha256);
  const manuscript = record.manuscript as { manuscriptId: string; branchId: string; revisionLabel: string };
  const pins = (record.preinstalledProcedures ?? []) as ReadonlyArray<{ categoryId: string; procedure: ProcedureDefinitionPin }>;
  const procedures = new Map(pins.map((pin) => [pin.categoryId, pin.procedure] as const));
  const composite = record.composite as { document: ProcedureDefinitionDocument; procedure: ProcedureDefinitionPin } | undefined;
  const executors = new Map(procedures);
  if (composite !== undefined) for (const { member, executor } of compositeMembers(composite.document)) executors.set(member.categoryId, executor);
  return {
    reviewRunId, bookId, ordinal: Number(row.ordinal), manuscriptId: manuscript.manuscriptId, branchId: manuscript.branchId,
    manuscriptRevisionId: String(row.manuscript_revision_id), manuscriptRevisionLabel: manuscript.revisionLabel,
    scopeKind: String(row.scope_kind) as ReviewScopeKind, authorized: row.authorized === 1, configurationDigest: String(row.configuration_digest), createdAt: String(row.created_at),
    categories: record.categories as ReadonlyArray<RunCategory>, localPlan: (record.localPlan ?? null) as AnyLocalCheckPlan | null, procedures, executors,
    ...(composite === undefined ? {} : { composite: composite.procedure }),
  };
}

export interface LedgerRevision {
  readonly bookId: string;
  readonly manuscriptId: string;
  readonly branchId: string;
  readonly revisionId: string;
  readonly revisionLabel: string;
  readonly revisionDigest: string;
  readonly blocks: ReadonlyArray<ManifestBlockInput>;
}

/** The bound revision as it was saved. A missing one is refused: the manuscript of today never stands in for it. */
export function readLedgerRevision(db: DatabaseSync, run: LedgerRun): LedgerRevision {
  const row = db.prepare('SELECT revision_digest FROM manuscript_revisions WHERE revision_id = ? AND manuscript_id = ? AND branch_id = ?')
    .get(run.manuscriptRevisionId, run.manuscriptId, run.branchId);
  const blocks = db.prepare('SELECT block_id, position, kind, level, text, digest, grapheme_length FROM manuscript_block_versions WHERE revision_id = ? ORDER BY position')
    .all(run.manuscriptRevisionId).map((block): ManifestBlockInput => ({ blockId: String(block.block_id), position: Number(block.position),
      kind: String(block.kind) as ManifestBlockInput['kind'], level: block.level === null ? null : Number(block.level), text: String(block.text),
      digest: String(block.digest), graphemes: Number(block.grapheme_length) }));
  requireLedger(row !== undefined && blocks.length > 0, 'REVIEW_LEDGER_REVISION_MISSING', '这次审阅所用的稿次已无法读取，不能据它建立底账。');
  return { bookId: run.bookId, manuscriptId: run.manuscriptId, branchId: run.branchId, revisionId: run.manuscriptRevisionId,
    revisionLabel: run.manuscriptRevisionLabel, revisionDigest: String(row.revision_digest), blocks };
}

/** The manuscript as it stands now, by paragraph, or `null` when its branch is gone. */
export function readWorkingBlocks(db: DatabaseSync, branchId: string): ReadonlyArray<{ blockId: string; digest: string }> | null {
  if (db.prepare('SELECT 1 FROM branch_working_state WHERE branch_id = ?').get(branchId) === undefined) return null;
  return db.prepare('SELECT block_id, digest FROM working_blocks WHERE branch_id = ? ORDER BY order_key').all(branchId)
    .map((row) => ({ blockId: String(row.block_id), digest: String(row.digest) }));
}

type Place = { readonly blockId: string; readonly fromGrapheme: number; readonly toGrapheme: number };
const NOWHERE: JudgedQuotation = { words: '', quotation: { level: 'unlocated', reason: 'not-in-text' } };

export class RevisionText implements QuotationSource {
  readonly #blocks: ReadonlyMap<string, ManifestBlockInput>;

  constructor(readonly revision: LedgerRevision) { this.#blocks = new Map(revision.blocks.map((block) => [block.blockId, block])); }

  block(blockId: string): ManifestBlockInput | null { return this.#blocks.get(blockId) ?? null; }
  blocks(): Iterable<ManifestBlockInput> { return this.revision.blocks; }

  anchorOf(place: Place, judged: JudgedQuotation): ReviewLedgerAnchor {
    const { level } = judged.quotation, position = this.block(place.blockId)?.position ?? null;
    const placed = level !== 'unlocated' && position !== null, exact = placed && (level === 'verbatim' || level === 'candidates');
    return { state: level, blockId: placed ? place.blockId : null, position: placed ? position : null, fromGrapheme: exact ? place.fromGrapheme : null,
      toGrapheme: exact ? place.toGrapheme : null, text: exact ? judged.words : null, quotation: judged.quotation };
  }

  /** Words judged in the revision a finding was made in belong here only where this revision holds the same paragraph place. */
  carried(place: Place, judged: JudgedQuotation): ReviewLedgerAnchor {
    const { level, context } = judged.quotation;
    if (level === 'unlocated') return this.anchorOf(place, judged);
    const same = level === 'context' ? this.block(place.blockId)?.text === context
      : judgeQuotation({ ...place, quote: judged.words, note: '', record: { level: 'verbatim' } }, this).words === judged.words;
    return this.anchorOf(place, same ? judged : { words: '', quotation: { level: 'unlocated', reason: this.block(place.blockId) === null ? 'block-missing' : 'not-in-text' } });
  }
}

export interface RunFacts {
  /** Per check, what the Run covered. */
  readonly scans: ReadonlyArray<{ readonly checkId: string; readonly label: string; readonly contribution: ScanContribution }>;
  /** The Run's 按章通读, when it has one. Its cards are members as every hit is; what it read is its own reading's to say. */
  readonly readThrough: ReviewLedgerContributor | null;
  readonly members: ReadonlyArray<ReviewLedgerMember>;
  readonly judgments: ReadonlyArray<ReviewLedgerJudgmentInput>;
}

const memberId = (parts: readonly string[]): string => `mem_${sha256Hex(canonicalJson(parts)).slice(0, 24)}`;

function wholePiece(revision: LedgerRevision, state: ScanPiece['state'], code: string, reason: string, resume: ReviewLedgerResume): ScanPiece[] {
  return [{ startPosition: 1, endPosition: revision.blocks.length, state, code, reason, resume, unitOrdinal: null, reused: false }];
}

interface Covered {
  readonly pieces: ReadonlyArray<ScanPiece>;
  readonly issue: ScanIssue | null;
  readonly note: string | null;
  readonly result: null | { readonly revisionId: string; readonly contractVersion: string; readonly body: Record<string, unknown> };
  readonly runRecordId: string | null;
  readonly local: AnyLocalCheckResult | null;
}

function localCoverage(db: DatabaseSync, run: LedgerRun, revision: LedgerRevision): Covered {
  const none = { issue: null, note: null, result: null, runRecordId: null, local: null };
  const last = readLocalStageArtifacts(db, run.reviewRunId).at(-1)?.record;
  if (last === undefined) return { ...none, pieces: wholePiece(revision, 'planned', 'not-started', '这一项尚未开始。', 'continue-run') };
  if (last.state === 'started' || last.state === 'completed') return { ...none, pieces: wholePiece(revision, 'running', 'running', last.detail, 'wait') };
  if (last.state !== 'materialized' || last.result === null) {
    return { ...none, pieces: wholePiece(revision, 'unfinished', last.state, last.detail, last.state === 'interrupted' ? 'continue-run' : 'supplement-run') };
  }
  const plan = run.localPlan!;
  const texts = new Map(plan.blocks.map((block) => [block.blockId, block.text] as const));
  type Kind = Omit<ScanPiece, 'startPosition' | 'endPosition'>;
  const closed: Kind = { state: 'closed', code: null, reason: null, resume: null, unitOrdinal: null, reused: false };
  // The plan froze the words it read: a paragraph it holds differently was not checked in this revision.
  const moved: Kind = { ...closed, state: 'unfinished', code: 'other-text', reason: '检查时这一段的文字与本稿次不同。', resume: 'supplement-run' };
  const pieces: ScanPiece[] = [];
  for (const block of revision.blocks) {
    const text = texts.get(block.blockId);
    if (text === undefined) continue;
    const kind = text === block.text ? closed : moved, previous = pieces.at(-1);
    if (previous !== undefined && previous.endPosition === block.position - 1 && previous.state === kind.state) pieces[pieces.length - 1] = { ...previous, endPosition: block.position };
    else pieces.push({ ...kind, startPosition: block.position, endPosition: block.position });
  }
  const counts = Object.values(last.result.counts);
  const failed = counts.reduce((total, count) => total + count.error, 0), unset = counts.filter((count) => count.disabled > 0).length;
  const left = plan.options.excludedRanges.length;
  const note = `${unset > 0 ? `按这次的选项，${unset} 条本地规则没有启用。` : ''}${left > 0 ? `有 ${left} 处文字按编辑的选择没有检查。` : ''}`;
  return { ...none, pieces, local: last.result, note: note === '' ? null : note,
    issue: failed === 0 ? null : { state: 'needs-verification', code: 'local-rule-error', reason: `有 ${failed} 处本地检查未能精确定位，需要人工核对。`, resume: null } };
}

/** 事实核查 is done only with its external check: an assertion nobody looked up is an unfinished check, never a clean one. */
function factualIssue(db: DatabaseSync, bookId: string, runRecordId: string, findings: number, sources: SourceCheck): ScanIssue | null {
  const ledger = db.prepare("SELECT json_array_length(canonical_json, '$.claims') total FROM factual_claim_ledgers WHERE run_record_id = ?").get(runRecordId);
  if (ledger !== undefined) {
    const states = db.prepare(`SELECT (SELECT json_extract(e.canonical_json, '$.state') FROM factual_claim_events e WHERE e.session_id = s.session_id AND e.kind = 'verification-result'
      ORDER BY e.sequence DESC LIMIT 1) state FROM factual_claim_sessions s WHERE s.run_record_id = ? AND s.stage = 'web-verification'`).all(runRecordId).map((row) => row.state);
    const unknown = states.filter((state) => state === 'unknown').length, open = Number(ledger.total) - states.filter((state) => state === 'closed').length;
    if (unknown > 0) return { state: 'unfinished', code: 'outcome-unknown', reason: `有 ${unknown} 条断言的核查结果未知。`, resume: 'reconcile-first' };
    if (open > 0) return { state: 'unfinished', code: 'external-check-open', reason: `还有 ${open} 条断言没有完成外部核查。`, resume: 'supplement-run' };
  }
  const results = db.prepare('SELECT review_finding_id, factual_verification outcome FROM factual_verification_results WHERE run_record_id = ?').all(runRecordId);
  const outcomes = results.map((row) => row.outcome);
  // 待核查 is an assertion nobody looked up, at any level, and 无法核实 one whose research did not finish. Only what was looked up stays 待核.
  const absent = Math.max(0, findings - outcomes.length) + outcomes.filter((outcome) => outcome === '待核查' || outcome === '无法核实').length;
  if (absent > 0) return { state: 'unfinished', code: 'external-check-absent', reason: `有 ${absent} 条断言没有完成外部核查。`, resume: 'supplement-run' };
  // A conclusion whose source may no longer be used is open again, whatever it said.
  const open = results.filter((row) => row.outcome !== '证据支持' && row.outcome !== '疑似错误' ||
    findingSources(db, String(row.review_finding_id)).some((source) => sources.refusal(bookId, source) !== null)).length;
  return open === 0 ? null : { state: 'needs-verification', code: 'evidence-insufficient', reason: `有 ${open} 条断言已查，证据仍不足以下结论。`, resume: null };
}

/** What an ended Run still owes beyond its paragraphs: its cross-chapter step, its external check, or a normal end. */
function resultIssue(db: DatabaseSync, bookId: string, sources: SourceCheck, category: RunCategory, body: Record<string, unknown>, runRecordId: string | null, finalState: string): ScanIssue | null {
  const synthesis = body.crossChapterSynthesis as { state: string; code?: string } | undefined;
  if (synthesis?.state === 'gap') {
    const unknown = synthesis.code === 'outcome-unknown';
    return { state: 'unfinished', code: synthesis.code ?? 'cross-chapter-gap', reason: unknown ? '跨章汇总的结果未知。' : '跨章汇总没有完成。', resume: unknown ? 'reconcile-first' : 'supplement-run' };
  }
  // The leads of an older review have no Run of their own: they are read from the baseline's result.
  if (runRecordId !== null && finalState !== 'completed' && finalState !== 'completed-with-gaps') {
    return { state: 'unfinished', code: finalState || 'not-ended', reason: '这一项没有正常结束，部分检查未完成。', resume: 'supplement-run' };
  }
  if (category.entry.deliverables !== undefined) {
    const coverage = readDeliverableCoverage(db, category.entry.deliverables, runRecordId, true);
    if (coverage.beyondRetry) return { state: 'unfinished', code: 'deliverables-not-compared', reason: deliverableCoverageLine(coverage), resume: 'supplement-run' };
  }
  return category.categoryId === 'factual-review' ? factualIssue(db, bookId, runRecordId!, Array.isArray(body.findings) ? body.findings.length : 0, sources) : null;
}

const RUNNING_STATES = new Set(['authorized', 'admitted', 'executing', 'awaiting-connectivity', 'pausing', 'cancelling']);

function taskCoverage(db: DatabaseSync, run: LedgerRun, revision: LedgerRevision, category: RunCategory, sources: SourceCheck): Covered {
  const events = (db.prepare('SELECT * FROM review_run_category_events WHERE review_run_id = ? AND category_id = ? ORDER BY sequence')
    .all(run.reviewRunId, category.categoryId) as SqlRow[]).map((row) => ({ state: String(row.state), detail: String(row.detail),
    runRecordId: row.run_record_id as string | null, resultSetRevisionId: row.result_set_revision_id as string | null, record: storedRecord(row.canonical_json, row.sha256) }));
  const stateOf = (runRecordId: string | null): string => runRecordId === null ? ''
    : String(db.prepare('SELECT state FROM analysis_run_states WHERE run_record_id = ? ORDER BY sequence DESC LIMIT 1').get(runRecordId)?.state ?? '');
  const last = events.at(-1);
  const none = { issue: null, note: null, result: null, runRecordId: last?.runRecordId ?? null, local: null };
  if (last === undefined) return { ...none, pieces: wholePiece(revision, 'planned', 'not-started', '这一项尚未开始。', 'continue-run') };
  const written = events.findLast((event) => event.resultSetRevisionId !== null && (event.state === 'materialized' || event.record.partialFactualRetentionVersion === 1));
  if (written === undefined) {
    if (last.state === 'dispatched' && RUNNING_STATES.has(stateOf(last.runRecordId))) return { ...none, pieces: wholePiece(revision, 'running', 'running', '这一项正在进行。', 'wait') };
    const ended = last.state === 'failed' || last.state === 'interrupted' || last.state === 'refused';
    return { ...none, pieces: wholePiece(revision, 'unfinished', last.state, ended ? last.detail : '这一项已中断，结果还没有写入。', ended ? 'supplement-run' : 'continue-run') };
  }
  const row = db.prepare('SELECT * FROM analysis_result_set_revisions WHERE revision_id = ?').get(written.resultSetRevisionId) as SqlRow | undefined;
  requireLedger(row !== undefined, 'REVIEW_LEDGER_RECORD_INVALID', '审阅结果的修订版缺失。');
  const body = storedRecord(row.canonical_json, row.sha256);
  if (row.manuscript_revision_id !== revision.revisionId) {
    return { ...none, pieces: wholePiece(revision, 'unfinished', 'other-revision', '这一项的结果来自另一稿次，不能计入本稿。', 'supplement-run') };
  }
  const plan = db.prepare("SELECT canonical_json, sha256 FROM analysis_plan_records WHERE task_intent_id = ? AND component = 'coverage-manifest' AND plan_version = ?")
    .get(String(row.task_intent_id), (body.provenance as { planVersion?: number }).planVersion ?? 1);
  requireLedger(plan !== undefined, 'REVIEW_LEDGER_RECORD_INVALID', '审阅结果所依据的覆盖清单缺失。');
  const manifest = storedRecord(plan.canonical_json, plan.sha256) as unknown as CoverageManifestProjection;
  requireLedger(manifest.digest === row.coverage_manifest_sha256 && manifestDigestIsExact(manifest), 'REVIEW_LEDGER_RECORD_INVALID', '审阅结果与它的覆盖清单不一致。');
  const results = new Map(db.prepare('SELECT * FROM analysis_unit_results WHERE revision_id = ?').all(String(row.revision_id))
    .map((unit) => [Number(unit.unit_ordinal), { state: String(unit.state), record: storedRecord(unit.canonical_json, unit.sha256) }] as const));
  // A unit answers for its paragraphs only under the exact words this revision holds; anything else is left uncovered.
  const pieces = manifest.units.flatMap((unit): ScanPiece[] => {
    const stored = results.get(unit.ordinal);
    const exact = unit.blockIds.every((blockId, index) => {
      const block = revision.blocks[unit.startPosition - 1 + index];
      return block?.blockId === blockId && block.digest === unit.blockDigests[index];
    });
    if (stored === undefined || !exact) return [];
    // The result row names the new ordinal. Its nested lineage (also on old records) names the source ordinal.
    const origin = stored.record.lineage as { kind: string; revisionId: string; unitOrdinal: number } | undefined;
    const reusedFrom = origin?.kind === 'reused' ? { revisionId: origin.revisionId, unitOrdinal: origin.unitOrdinal } : undefined;
    const place = { startPosition: unit.startPosition, endPosition: unit.endPosition, unitOrdinal: unit.ordinal, reused: reusedFrom !== undefined,
      ...(reusedFrom === undefined ? {} : { reusedFrom }) };
    if (stored.state === 'closed') return [{ ...place, state: 'closed', code: null, reason: null, resume: null }];
    const gap = stored.record.gap as { code: string; reason: string };
    return [{ ...place, state: 'unfinished', code: gap.code, reason: gap.reason, resume: gap.code === 'outcome-unknown' ? 'reconcile-first' : 'supplement-run' }];
  });
  return { pieces, issue: resultIssue(db, run.bookId, sources, category, body, written.runRecordId, stateOf(written.runRecordId)), note: null, runRecordId: written.runRecordId, local: null,
    result: { revisionId: String(row.revision_id), contractVersion: String(row.contract_version), body } };
}

type ResultFinding = { readonly findingId: string; readonly sourceRange: Place; readonly quote: string; readonly severity?: string; readonly note?: string; readonly question?: string;
  readonly replacement?: string | null; readonly quotation?: Parameters<typeof judgeQuotation>[0]['record'];
  readonly crossChapter?: { readonly evidence: ReadonlyArray<{ readonly sourceRange?: { readonly blockId: string } }> } };

/** Every hit of one check in one Run: the recorded findings, the ones a reused result took from an earlier Run, and the excluded ones. */
function membersOf(db: DatabaseSync, run: LedgerRun, text: RevisionText, quotations: ReviewQuotations, category: RunCategory, covered: Covered): ReviewLedgerMember[] {
  const members: ReviewLedgerMember[] = [];
  // A hit carried from an earlier Run was made with what that Run's Task was given, not this one's.
  const given = new Map<string, (clauseRef: string | null) => ReadonlyArray<ReviewLedgerSourceRef>>([[run.reviewRunId, taskSources(db, run, category)]]);
  const reliesOf = (reviewRunId: string, findingId: string, clauseRef: string | null): ReviewLedgerSourceRef[] => {
    let of = given.get(reviewRunId);
    if (of === undefined) {
      const source = readLedgerRun(db, run.bookId, reviewRunId);
      of = taskSources(db, source, source.categories.find((entry) => entry.categoryId === category.categoryId)!);
      given.set(reviewRunId, of);
    }
    return [...of(clauseRef), ...category.categoryId === 'factual-review' ? findingSources(db, findingId) : []];
  };
  const base = { checkId: category.categoryId, checkLabel: category.entry.label, riskPoint: category.entry.riskPointsOnly, premises: null };
  const findings = (Array.isArray(covered.result?.body.findings) ? covered.result.body.findings : []) as ReadonlyArray<ResultFinding>;
  const related = new Map(findings.map((finding) => [finding.findingId, (finding.crossChapter?.evidence ?? []).flatMap((entry) => entry.sourceRange?.blockId ?? [])] as const));
  const add = (row: SqlRow): void => {
    const basis = (storedRecord(row.canonical_json, row.sha256).basis ?? []) as ReadonlyArray<EditorialMarkBasisProjection>;
    const replacement = row.replacement as string | null, kindRef = String(row.kind_ref);
    const place = { blockId: String(row.block_id), fromGrapheme: Number(row.from_grapheme), toGrapheme: Number(row.to_grapheme) };
    const anchor = text.carried(place, quotations.judge(row));
    members.push({ ...base, kind: 'finding', memberId: memberId([category.categoryId, kindRef]), severity: String(row.severity) as ReviewFindingSeverity,
      sources: [{ reviewRunId: String(row.review_run_id), findingId: String(row.finding_id), ordinal: Number(row.ordinal), markId: row.mark_id as string | null }],
      output: String(row.output) as ReviewLedgerMember['output'], mechanical: category.entry.batchApply && replacement !== null && anchor.state === 'verbatim',
      note: String(row.note), replacement, clauseRef: row.clause_ref as string | null, stateLine: row.state_line as string | null, basis, anchor,
      relies: reliesOf(String(row.review_run_id), String(row.finding_id), row.clause_ref as string | null),
      relatedBlockIds: [...new Set([...basis.flatMap((entry) => entry.blockId ?? []), ...related.get(kindRef) ?? []])].filter((blockId) => blockId !== place.blockId) });
  };
  const exclude = (key: string, anchor: ReviewLedgerAnchor, entry: { note: string; reason: string; severity?: string | undefined; replacement?: string | null | undefined }): void => {
    members.push({ ...base, kind: 'excluded', memberId: memberId([run.reviewRunId, category.categoryId, key]), sources: [], mechanical: false, clauseRef: null, basis: [], relatedBlockIds: [], relies: [...given.get(run.reviewRunId)!(null)],
      severity: entry.severity === 'must' || entry.severity === 'should' || entry.severity === 'note' ? entry.severity : null, output: 'annotation', note: entry.note,
      replacement: entry.replacement ?? null, stateLine: entry.reason, anchor });
  };
  const nowhere = text.anchorOf({ blockId: '', fromGrapheme: 0, toGrapheme: 0 }, NOWHERE);
  const own = db.prepare('SELECT * FROM review_findings WHERE review_run_id = ? AND category_id = ? ORDER BY ordinal').all(run.reviewRunId, category.categoryId) as SqlRow[];
  own.forEach(add);
  const listed = db.prepare('SELECT canonical_json, sha256 FROM review_excluded_findings WHERE review_run_id = ? AND category_id = ? ORDER BY ordinal')
    .all(run.reviewRunId, category.categoryId).map((row) => storedRecord(row.canonical_json, row.sha256));
  listed.forEach((entry, index) => exclude(`excluded/${index + 1}`, nowhere, { note: String(entry.text), reason: String(entry.reasonLabel) }));
  // A reused result keeps its hits in the Run that first read them. The result itself says which ones there are, so none goes missing.
  const held = new Set(own.map((row) => String(row.kind_ref)));
  const earlier = db.prepare(`SELECT f.* FROM review_findings f JOIN review_runs r ON r.review_run_id = f.review_run_id
    WHERE r.book_id = ? AND f.category_id = ? AND f.kind_ref = ? AND r.ordinal < ? ORDER BY r.ordinal DESC LIMIT 1`);
  for (const finding of findings) {
    if (held.has(finding.findingId)) continue;
    const row = earlier.get(run.bookId, category.categoryId, finding.findingId, run.ordinal) as SqlRow | undefined;
    if (row !== undefined) { add(row); continue; }
    const note = finding.note ?? finding.question ?? '';
    exclude(`unwritten/${finding.findingId}`, text.anchorOf(finding.sourceRange, judgeQuotation({ ...finding.sourceRange, quote: finding.quote, note, record: finding.quotation ?? null }, text)),
      { note, reason: '检查报告了这一处，原审阅没有把它写到稿件上。', severity: finding.severity, replacement: finding.replacement });
  }
  if (covered.local !== null) {
    const { candidates, excluded } = covered.local, exact = exactLocalCandidateIds(run.localPlan!, candidates);
    const observations = new Map(candidates.filter((candidate) => !exact.has(candidate.id)).map((candidate) => [candidate.id, candidate.observation] as const));
    for (const id of new Set([...observations.keys(), ...excluded.map((entry) => entry.candidateId)])) {
      exclude(`local/${id}`, nowhere, { note: observations.get(id) ?? '本地检查的一处候选。', reason: '未能精确定位，没有写到稿件上。' });
    }
  }
  return members;
}

/** 统合总结's recurring problems, as candidates nobody has tested against the text: they prove no reading (ADR 0113 §2). */
function synthesisJudgments(db: DatabaseSync, run: LedgerRun, members: ReadonlyArray<ReviewLedgerMember>): ReviewLedgerJudgmentInput[] {
  const row = db.prepare('SELECT input_json, input_digest, summary_json, summary_digest FROM review_run_synthesis WHERE review_run_id = ?').get(run.reviewRunId);
  if (row === undefined || row.summary_json === null || row.input_json === null) return [];
  const summary = storedRecord(row.summary_json, row.summary_digest).summary as ReviewSynthesisSummary | null | undefined;
  if (summary == null) return [];
  const evidence = new Map((storedRecord(row.input_json, row.input_digest).evidence as ReadonlyArray<{ ref: string; findingId: string }>).map((entry) => [entry.ref, entry.findingId] as const));
  return summary.recurringProblems.map((problem) => {
    const findings = [...new Set(problem.evidenceRefs.flatMap((ref) => evidence.get(ref) ?? []))];
    const cited = members.filter((member) => member.anchor.state === 'verbatim' && member.sources.some((source) => source.reviewRunId === run.reviewRunId && findings.includes(source.findingId)));
    return { judgmentKey: `${run.reviewRunId}:${sha256Hex(canonicalJson([problem.title, problem.explanation, problem.evidenceRefs])).slice(0, 24)}`, standing: 'candidate',
      standingReason: '由逐条发现归纳，没有回到原文验证。', severity: 'should', claim: [problem.title, problem.explanation].filter(Boolean).join('：'),
      primaryAnchors: cited.map(({ anchor }) => ({ blockId: anchor.blockId!, fromGrapheme: anchor.fromGrapheme!, toGrapheme: anchor.toGrapheme!, expectedText: anchor.text! })),
      findings: findings.map((findingId) => ({ reviewRunId: run.reviewRunId, findingId })), premises: null, counterexample: null, risk: null, outwardWording: null };
  });
}

export function readRunFacts(db: DatabaseSync, run: LedgerRun, text: RevisionText, quotations: ReviewQuotations, sources: SourceCheck): RunFacts {
  const scans: Array<RunFacts['scans'][number]> = [];
  const members: ReviewLedgerMember[] = [];
  let readThrough: ReviewLedgerContributor | null = null;
  for (const category of run.categories) {
    // 统合总结 reads findings and finds none of its own.
    if (category.entry.synthesisKey !== undefined) continue;
    const local = category.executor === 'local-text-check';
    const covered = local ? localCoverage(db, run, text.revision) : taskCoverage(db, run, text.revision, category, sources);
    const procedure = run.procedures.get(category.categoryId) ?? null;
    const contributor: ReviewLedgerContributor = { reviewRunId: run.reviewRunId, runOrdinal: run.ordinal, scopeKind: run.scopeKind, categoryId: category.categoryId,
      runRecordId: covered.runRecordId, resultSetRevisionId: covered.result?.revisionId ?? null, contractVersion: covered.result?.contractVersion ?? null,
      configurationDigest: run.configurationDigest, procedure: procedure === null ? null : { procedureId: procedure.procedureId, version: procedure.version, digest: procedure.digest } };
    if (category.categoryId === READ_THROUGH_CATEGORY) readThrough = contributor;
    else scans.push({ checkId: category.categoryId, label: category.entry.label, contribution: { contributor, whole: run.scopeKind === 'whole',
      hasResult: covered.result !== null || covered.local !== null, pieces: covered.pieces, issue: covered.issue, note: covered.note,
      versionKey: canonicalJson([local ? run.localPlan!.rules : run.configurationDigest, run.executors.get(category.categoryId)?.digest ?? null]) } });
    members.push(...membersOf(db, run, text, quotations, category, covered));
  }
  return { scans, readThrough, members, judgments: synthesisJudgments(db, run, members) };
}

/** What the existing card records for each finding now (MARK-010), read from its own owners and kept by them. */
export function readHandling(db: DatabaseSync, reviewRunIds: ReadonlyArray<string>): ReadonlyMap<string, { status: ReviewFindingStatus; detail: string; written?: ReviewFindingWritten }> {
  interface Version { readonly markId: string | null; readonly kind: EditorialMarkKind | null; readonly markStatus: ReviewMarkStatus | null; readonly decision: string | null; readonly convertedTo: EditorialMarkKind | null }
  const columns = (mark: string): string => `${mark}.kind mark_kind, ${mark}.status mark_status,
    (SELECT d.disposition FROM proposal_change_items i JOIN proposal_item_decisions d ON d.item_id = i.item_id WHERE i.mark_id = ${mark}.mark_id ORDER BY d.ordinal DESC LIMIT 1) decision,
    (SELECT c.kind FROM editorial_marks c WHERE c.converted_from_mark_id = ${mark}.mark_id ORDER BY c.created_at LIMIT 1) converted_to`;
  const version = (row: SqlRow): Version => ({ markId: row.mark_id as string | null, kind: row.mark_kind as EditorialMarkKind | null, markStatus: row.mark_status as ReviewMarkStatus | null,
    decision: row.decision as string | null, convertedTo: row.converted_to as EditorialMarkKind | null });
  const next = db.prepare(`SELECT m.mark_id, ${columns('m')} FROM editorial_marks m WHERE m.converted_from_mark_id = ? AND m.kind = 'change-suggestion' ORDER BY m.created_at LIMIT 1`);
  const rows = db.prepare(`SELECT f.review_run_id, f.finding_id, f.mark_id, f.replacement, ${columns('em')}, EXISTS(SELECT 1 FROM review_finding_dispositions x
      JOIN review_findings y ON y.review_run_id = x.review_run_id AND y.finding_id = x.finding_id
      WHERE (y.review_run_id = f.review_run_id AND y.finding_id = f.finding_id) OR (f.mark_id IS NOT NULL AND y.mark_id = f.mark_id)) ignored
    FROM review_findings f LEFT JOIN editorial_marks em ON em.mark_id = f.mark_id WHERE f.review_run_id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(reviewRunIds)) as SqlRow[];
  return new Map(rows.map((row) => {
    const mark = newestSuggestionVersion(version(row), (from) => {
      const following = from.markId === null ? undefined : next.get(from.markId) as SqlRow | undefined;
      return following === undefined ? null : version(following);
    });
    const { status, statusDetail } = reviewFindingStatus({ ignored: row.ignored === 1, markId: mark.markId, markStatus: mark.markStatus, convertedTo: mark.convertedTo,
      decision: mark.decision === 'accepted' || mark.decision === 'accepted-with-edit' || mark.decision === 'rejected' ? mark.decision : null });
    const written = mark.markId === null || mark.decision !== 'accepted' && mark.decision !== 'accepted-with-edit' ? null : decidedWording(db, mark.markId, row.replacement as string | null);
    return [`${String(row.review_run_id)}/${String(row.finding_id)}`, { status, detail: statusDetail, ...(written === null ? {} : { written }) }] as const;
  }));
}

/** Why a conditional check has nothing to compare in this Book; `null` when it does. */
export function conditionalCheckAbsence(db: DatabaseSync, bookId: string, checkId: string): string | null {
  if (checkId === 'series-consistency') {
    return db.prepare(`SELECT 1 FROM series_membership_changes c WHERE c.book_id = ? AND c.kind = 'add' AND c.ordinal = (
      SELECT max(d.ordinal) FROM series_membership_changes d WHERE d.series_id = c.series_id AND d.book_id = c.book_id)`).get(bookId) === undefined ? '这本书不在任何书系中。' : null;
  }
  return db.prepare(`SELECT 1 FROM production_documents d LEFT JOIN production_document_metadata m ON m.document_id = d.document_id
    WHERE d.book_id = ? AND coalesce(m.deleted, 0) = 0`).get(bookId) === undefined ? '这本书还没有编辑交付物。' : null;
}
