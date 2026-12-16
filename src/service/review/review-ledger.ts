import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import {
  REVIEW_LEDGER_CONDITIONAL_SCANS,
  REVIEW_LEDGER_COVERAGE_LABELS,
  REVIEW_LEDGER_DECISION_LABELS,
  REVIEW_LEDGER_READ_THROUGH,
  REVIEW_LEDGER_REQUIRED_SCANS,
  REVIEW_LEDGER_RESUME_LABELS,
  REVIEW_LEDGER_SCHEMA,
  REVIEW_LEDGER_TERMINAL_STATES,
  REVIEW_LEDGER_UNRECORDED_PREMISES,
  type DecideReviewLedgerInput,
  type ReviewLedgerAnchor,
  type ReviewLedgerAnchorInput,
  type ReviewLedgerChapter,
  type ReviewLedgerCheck,
  type ReviewLedgerDecision,
  type ReviewLedgerGap,
  type ReviewLedgerJudgment,
  type ReviewLedgerJudgmentInput,
  type ReviewLedgerKeptPlace,
  type ReviewLedgerKey,
  type ReviewLedgerMember,
  type ReviewLedgerProjection,
  type ReviewLedgerReading,
  type ReviewLedgerRecheck,
  type ReviewLedgerRevisionCause,
  type ReviewLedgerRevisionSummary,
  type ReviewLedgerSourceRef,
  type ReviewLedgerStanding,
  type ReviewLedgerSubject,
  type ReviewLedgerWriteResult,
  type ReviewLedgerWriteTarget,
} from '../../shared/protocol/review-ledger.js';
import { UUID_PATTERN, canonicalJson, canonicalRecord, sha256Hex } from '../analysis/canonical.js';
import { readClosedBaselineSynopses } from '../analysis/baseline-synopsis.js';
import { deriveCoverageManifest } from '../analysis/coverage-manifest.js';
import { sliceGraphemes } from '../analysis/factual-review-contract.js';
import { transact } from '../analysis/run-state.js';
import { manuscriptDrift, notApplicableCheck, reconcileReading, reconcileScan, type ScanContribution, type ScanIssue } from './review-ledger-coverage.js';
import {
  RevisionText, conditionalCheckAbsence, readHandling, readLedgerRevision, readLedgerRun, readRunFacts, readWorkingBlocks, requireLedger, storedRecord,
  type LedgerRevision, type LedgerRun,
} from './review-ledger-facts.js';
import { READ_THROUGH_CATEGORY } from './read-through-contract.js';
import { readThroughReading } from './read-through-reading.js';
import { ReviewLedgerSources, rememberingSources, taskSources, type SourceCheck } from './review-ledger-sources.js';
import { judgeQuotation, ReviewQuotations } from './review-quotation.js';

export { ReviewLedgerError } from './review-ledger-facts.js';

/**
 * 统一审阅底账 (Issue #1880; ADR 0113 §§3–5): one whole-manuscript review read as one ledger, and the editor's decisions on it.
 *
 * Everything a check found comes from the owner that recorded it; this module reconciles it against the bound revision and keeps
 * each reading as an appended revision. It runs nothing, sends nothing, writes no manuscript and grants no authority. A decision
 * is the editor's record alone: 接受 applies nothing, and 本处保留 is in force as soon as it is written ({@link keptPlaces}).
 *
 * `new ReviewLedgers(db)` is the whole construction. {@link follow} is the one call the service makes when a Review Run's drive ends,
 * in whatever state, and before a ledger is shown or a delivery begins; reading alone already asks every source and the manuscript
 * as they stand, so a withdrawn source is never shown as usable between two calls.
 */
export interface ReviewLedgerPorts {
  /** The read-through's own reading (#1884): {@link readThroughReading} unless a caller names another. */
  readonly readThrough?: (db: DatabaseSync, bookId: string, reviewRunId: string, manuscriptRevisionId: string) => ReviewLedgerReading | null;
  /** Whether a material may still be used: {@link ReviewLedgerSources}, which asks each owner, unless a caller names another. */
  readonly sources?: SourceCheck;
}

type SqlRow = Record<string, SQLOutputValue>;
type EntryKind = 'run' | 'check' | 'chapters' | 'member' | 'judgment' | 'decision' | 'recheck';
interface Entry { readonly kind: EntryKind; readonly subjectId: string; readonly value: unknown }
interface StoredCheck { readonly check: ReviewLedgerCheck; readonly issue: ScanIssue | null }
interface StoredRun { readonly reviewRunId: string; readonly runOrdinal: number; readonly scopeKind: LedgerRun['scopeKind']; readonly primary: boolean }
type StoredDecision = ReviewLedgerDecision & { readonly subject: ReviewLedgerSubject; readonly subjectDigest: string };

/** A ledger's content at one revision. */
interface LedgerState {
  readonly runs: ReadonlyArray<StoredRun>;
  readonly checks: ReadonlyArray<StoredCheck>;
  readonly chapters: ReadonlyArray<ReviewLedgerChapter>;
  readonly members: ReadonlyArray<ReviewLedgerMember>;
  readonly judgments: ReadonlyArray<ReviewLedgerJudgment>;
  readonly decisions: ReadonlyMap<string, StoredDecision>;
  readonly rechecks: ReadonlyMap<string, ReadonlyArray<ReviewLedgerRecheck>>;
}

const MAX_NOTE_CHARACTERS = 500;
const REVIEW_CHANGED = '对当前稿件重新审阅受影响的部分，再作决定。';
const keyOf = (subject: ReviewLedgerSubject): string => `${subject.kind}:${subject.id}`;
/** Entries come back in the order they were last written; the ledger reads in its own: checks by kind, items as the manuscript runs. */
const CHECK_ORDER: ReadonlyArray<string> = [...REVIEW_LEDGER_REQUIRED_SCANS, REVIEW_LEDGER_READ_THROUGH, ...REVIEW_LEDGER_CONDITIONAL_SCANS].map((check) => check.checkId);
const placeOf = (anchor: ReviewLedgerAnchor | undefined): number => (anchor?.position ?? 1e9) * 1e6 + (anchor?.fromGrapheme ?? 0);
const inOrder = <T>(items: ReadonlyArray<T>, rank: (item: T) => number, id: (item: T) => string): T[] =>
  [...items].sort((left, right) => rank(left) - rank(right) || (id(left) < id(right) ? -1 : 1));
/** What a decision was made on: the item without the Runs that happen to have reported it. */
const digestOf = (item: ReviewLedgerMember | ReviewLedgerJudgment): string => sha256Hex(canonicalJson('sources' in item ? { ...item, sources: [] } : item));

export class ReviewLedgers {
  readonly #db: DatabaseSync;
  readonly #readThrough: NonNullable<ReviewLedgerPorts['readThrough']>;
  readonly #sources: SourceCheck;
  readonly #quotations: ReviewQuotations;

  constructor(db: DatabaseSync, ports: ReviewLedgerPorts = {}) {
    this.#db = db;
    this.#readThrough = ports.readThrough ?? readThroughReading;
    this.#sources = ports.sources ?? new ReviewLedgerSources(db);
    this.#quotations = new ReviewQuotations(db);
  }

  // ---- reading ------------------------------------------------------------------------------------

  /** One Review Run read as a ledger without keeping anything: revision 0, for records no ledger was opened on. Needs no new relation. */
  project(bookId: string, reviewRunId: string): ReviewLedgerProjection {
    const run = readLedgerRun(this.#db, bookId, reviewRunId);
    const revision = readLedgerRevision(this.#db, run);
    return this.#projection(this.#keyOf('', run), 0, 0, this.#read(run, [], revision, null), revision, run.createdAt);
  }

  /** The ledger now, or exactly as one of its earlier revisions left it. */
  read(bookId: string, ledgerId: string, revision?: number): ReviewLedgerProjection {
    const { key, latest, run } = this.#require(bookId, ledgerId);
    const at = revision ?? latest;
    requireLedger(Number.isSafeInteger(at) && at >= 1 && at <= latest, 'REVIEW_LEDGER_REVISION_NOT_FOUND', '审阅底账没有这个修订。');
    return this.#projection(key, at, latest, this.#state(ledgerId, at), readLedgerRevision(this.#db, run), run.createdAt);
  }

  /** The newest ledger of a manuscript revision, or the one a Run opened. `null` when there is none. */
  find(bookId: string, manuscriptRevisionId: string, primaryReviewRunId?: string): { readonly ledgerId: string; readonly revision: number } | null {
    const row = this.#db.prepare(`SELECT l.ledger_id, (SELECT max(r.revision) FROM review_ledger_revisions r WHERE r.ledger_id = l.ledger_id) revision
      FROM review_ledgers l JOIN review_runs run ON run.review_run_id = l.primary_review_run_id
      WHERE l.book_id = ? AND l.manuscript_revision_id = ? AND (? IS NULL OR l.primary_review_run_id = ?) ORDER BY run.ordinal DESC LIMIT 1`)
      .get(bookId, manuscriptRevisionId, primaryReviewRunId ?? null, primaryReviewRunId ?? null);
    return row === undefined ? null : { ledgerId: String(row.ledger_id), revision: Number(row.revision) };
  }

  /** Every revision, oldest first, with what changed in it and why. */
  history(bookId: string, ledgerId: string): ReviewLedgerRevisionSummary[] {
    this.#require(bookId, ledgerId);
    const counts = new Map<string, number>(this.#db.prepare('SELECT revision, kind, count(*) n FROM review_ledger_entries WHERE ledger_id = ? GROUP BY revision, kind')
      .all(ledgerId).map((row) => [`${String(row.revision)}/${String(row.kind)}`, Number(row.n)]));
    return this.#db.prepare('SELECT revision, cause, recorded_at, canonical_json, sha256 FROM review_ledger_revisions WHERE ledger_id = ? ORDER BY revision').all(ledgerId).map((row) => {
      const count = (kind: EntryKind): number => counts.get(`${String(row.revision)}/${kind}`) ?? 0;
      return { revision: Number(row.revision), cause: String(row.cause) as ReviewLedgerRevisionCause, detail: String(storedRecord(row.canonical_json, row.sha256).detail),
        recordedAt: String(row.recorded_at), changed: { checks: count('check'), members: count('member'), judgments: count('judgment'), decisions: count('decision'), rechecks: count('recheck') } };
    });
  }

  /** Every place of this Book the editor chose to keep and has not since decided otherwise. */
  keptPlaces(bookId: string): ReviewLedgerKeptPlace[] {
    return this.#db.prepare(`SELECT l.ledger_id, l.manuscript_revision_id, max(r.revision) revision FROM review_ledgers l
      JOIN review_ledger_revisions r ON r.ledger_id = l.ledger_id WHERE l.book_id = ? GROUP BY l.ledger_id ORDER BY l.created_at, l.ledger_id`).all(bookId).flatMap((row) => {
      const ledgerId = String(row.ledger_id), state = this.#state(ledgerId, Number(row.revision));
      return [...state.decisions.values()].filter((decision) => decision.choice === 'keep-here').flatMap((decision) => {
        const member = state.members.find((item) => decision.subject.kind === 'member' && item.memberId === decision.subject.id);
        const anchors = member === undefined ? state.judgments.find((item) => item.judgmentId === decision.subject.id)?.primaryAnchors ?? [] : [member.anchor];
        return anchors.filter((anchor) => anchor.blockId !== null).map((anchor) => ({ ledgerId, manuscriptRevisionId: String(row.manuscript_revision_id), revision: decision.revision,
          subject: decision.subject, checkId: member?.checkId ?? null, anchor, note: decision.note }));
      });
    });
  }

  // ---- writing ------------------------------------------------------------------------------------

  /** Open the ledger of one started whole-manuscript review. Opening it again answers the ledger that stands. */
  open(bookId: string, reviewRunId: string): ReviewLedgerWriteResult {
    return transact(this.#db, () => {
      const run = readLedgerRun(this.#db, bookId, reviewRunId);
      const standing = this.find(bookId, run.manuscriptRevisionId, reviewRunId);
      if (standing !== null) return { ...standing, outcome: 'unchanged' };
      requireLedger(run.scopeKind === 'whole', 'REVIEW_LEDGER_PARTIAL_RUN', '局部审阅不能作为整稿底账；请先对整稿进行全面审阅。');
      requireLedger(run.authorized, 'REVIEW_LEDGER_RUN_NOT_STARTED', '这次审阅还没有开始，不能建立底账。');
      const revision = readLedgerRevision(this.#db, run);
      const ledgerId = randomUUID(), createdAt = new Date().toISOString(), key = this.#keyOf(ledgerId, run);
      const record = canonicalRecord({ schema: REVIEW_LEDGER_SCHEMA, ...key, createdAt });
      this.#db.prepare('INSERT INTO review_ledgers(ledger_id, book_id, manuscript_revision_id, primary_review_run_id, created_at, canonical_json, sha256) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(ledgerId, bookId, run.manuscriptRevisionId, reviewRunId, createdAt, record.json, record.digest);
      const state = this.#read(run, [], revision, null);
      return this.#append(ledgerId, 0, 'opened', `按第 ${run.ordinal} 次审阅建立底账。`, this.#changes(null, state));
    });
  }

  /**
   * Bring the Book's ledgers up to a Review Run, for the service to call without knowing what stands: open a ledger for a started
   * full review, let a later Run on the same revision fill a gap the newest ledger still has, or refresh the one it belongs to.
   * `null` for every other Run: a single check or a partial review is a tool of its own and never a full review.
   */
  follow(bookId: string, reviewRunId: string): ReviewLedgerWriteResult | null {
    return transact(this.#db, () => {
      const run = readLedgerRun(this.#db, bookId, reviewRunId);
      const target = (standing: { ledgerId: string; revision: number }): ReviewLedgerWriteTarget => ({ bookId, ledgerId: standing.ledgerId, expectedRevision: standing.revision });
      const held = this.#db.prepare("SELECT e.ledger_id FROM review_ledger_entries e JOIN review_ledgers l ON l.ledger_id = e.ledger_id WHERE l.book_id = ? AND e.kind = 'run' AND e.subject_id = ? ORDER BY e.rowid LIMIT 1").get(bookId, reviewRunId);
      if (held !== undefined) return this.refresh(target({ ledgerId: String(held.ledger_id), revision: this.#require(bookId, String(held.ledger_id)).latest }));
      if (!run.authorized) return null;
      const newest = this.find(bookId, run.manuscriptRevisionId), checks = new Set(run.categories.map((category) => category.categoryId));
      if (run.scopeKind === 'whole' && REVIEW_LEDGER_REQUIRED_SCANS.every((check) => checks.has(check.checkId))) return this.open(bookId, reviewRunId);
      if (newest !== null && readLedgerRun(this.#db, bookId, this.#require(bookId, newest.ledgerId).key.primaryReviewRunId).ordinal < run.ordinal) {
        const state = this.#state(newest.ledgerId, newest.revision);
        const owed = state.checks.some(({ check }) => check.required && !REVIEW_LEDGER_TERMINAL_STATES.includes(check.state) && checks.has(check.checkId));
        if (owed) return this.attachRun({ ...target(newest), reviewRunId });
      }
      return null;
    });
  }

  /** Read every contributing owner again and append what changed, with the items a changed manuscript asks to look at again. */
  refresh(target: ReviewLedgerWriteTarget): ReviewLedgerWriteResult {
    return transact(this.#db, () => {
      const { run, latest } = this.#target(target);
      const before = this.#state(target.ledgerId, latest), revision = readLedgerRevision(this.#db, run);
      const after = this.#read(run, before.runs.filter((entry) => !entry.primary).map((entry) => entry.reviewRunId), revision, before);
      const facts = this.#changes(before, after), rechecks = this.#recheckChanges(after, revision, run.createdAt);
      if (facts.length + rechecks.length === 0) return { ledgerId: target.ledgerId, revision: latest, outcome: 'unchanged' };
      return this.#append(target.ledgerId, latest, facts.length > 0 ? 'facts-refreshed' : 'rechecked',
        facts.length > 0 ? '按最新的审阅记录更新。' : '稿件或依据有变化，标出需要复核的项目。', [...facts, ...rechecks]);
    });
  }

  /** Let a later Run on the same revision fill the gaps of this one. */
  attachRun(target: ReviewLedgerWriteTarget & { readonly reviewRunId: string }): ReviewLedgerWriteResult {
    return transact(this.#db, () => {
      const { run, latest } = this.#target(target);
      const before = this.#state(target.ledgerId, latest);
      if (before.runs.some((entry) => entry.reviewRunId === target.reviewRunId)) return { ledgerId: target.ledgerId, revision: latest, outcome: 'unchanged' };
      const added = readLedgerRun(this.#db, target.bookId, target.reviewRunId);
      requireLedger(added.manuscriptRevisionId === run.manuscriptRevisionId, 'REVIEW_LEDGER_RUN_OTHER_REVISION', '这次审阅用的是另一稿次，不能补入本底账。');
      requireLedger(added.authorized && added.ordinal > run.ordinal, 'REVIEW_LEDGER_RUN_NOT_SUPPLEMENT', '只有全面审阅之后对同一稿次开始的审阅可以补入。');
      const others = [...before.runs.filter((entry) => !entry.primary).map((entry) => entry.reviewRunId), target.reviewRunId];
      const after = this.#read(run, others, readLedgerRevision(this.#db, run), before);
      return this.#append(target.ledgerId, latest, 'run-attached', `补入第 ${added.ordinal} 次审阅。`, this.#changes(before, after));
    });
  }

  /** 接受 / 本处保留 / 拒绝, or taking the last one back. It records the choice and does nothing else. */
  decide(input: DecideReviewLedgerInput, carriedFrom?: ReviewLedgerDecision['carriedFrom']): ReviewLedgerWriteResult {
    requireLedger(UUID_PATTERN.test(input.clientCommandId) && Object.hasOwn(REVIEW_LEDGER_DECISION_LABELS, input.choice) && (input.subject.kind === 'member' || input.subject.kind === 'judgment') &&
      (input.note === null || (input.note.trim().length > 0 && input.note.isWellFormed() && input.note.length <= MAX_NOTE_CHARACTERS)),
    'REVIEW_LEDGER_DECISION_INVALID', `决定无效；说明须为 1–${MAX_NOTE_CHARACTERS} 个字，或留空。`);
    return transact(this.#db, () => {
      const origin = carriedFrom === undefined ? {} : { carriedFrom };
      const request = sha256Hex(canonicalJson({ subject: input.subject, choice: input.choice, note: input.note, ...origin }));
      const { latest } = this.#require(input.bookId, input.ledgerId);
      const repeated = this.#db.prepare('SELECT revision, canonical_json, sha256 FROM review_ledger_revisions WHERE ledger_id = ? AND client_command_id = ?').get(input.ledgerId, input.clientCommandId);
      if (repeated !== undefined) {
        requireLedger(storedRecord(repeated.canonical_json, repeated.sha256).request === request, 'REVIEW_LEDGER_COMMAND_CHANGED', '同一次操作的内容前后不一致，没有记录。');
        return { ledgerId: input.ledgerId, revision: Number(repeated.revision), outcome: 'repeated' };
      }
      this.#target(input);
      const state = this.#state(input.ledgerId, latest);
      const item = input.subject.kind === 'member' ? state.members.find((member) => member.memberId === input.subject.id)
        : state.judgments.find((judgment) => judgment.judgmentId === input.subject.id);
      requireLedger(item !== undefined, 'REVIEW_LEDGER_SUBJECT_NOT_FOUND', '本底账中没有这一项。');
      const previous = state.decisions.get(keyOf(input.subject)) ?? null;
      requireLedger(input.choice !== 'withdraw' || (previous !== null && previous.choice !== 'withdraw'), 'REVIEW_LEDGER_NOTHING_TO_WITHDRAW', '这一项没有可以撤回的决定。');
      requireLedger(input.choice !== 'keep-here' || ('anchor' in item ? [item.anchor] : item.primaryAnchors).some((anchor) => anchor.blockId !== null),
        'REVIEW_LEDGER_PLACE_UNKNOWN', '这一项没有可定位的原文，无法按「本处」保留。');
      const decision: StoredDecision = { subject: input.subject, subjectDigest: digestOf(item), choice: input.choice, note: input.note, revision: latest + 1,
        recordedAt: new Date().toISOString(), previous: previous?.choice ?? null, ...origin };
      if (previous !== null && previous.choice === input.choice && previous.note === input.note && previous.subjectDigest === decision.subjectDigest) {
        return { ledgerId: input.ledgerId, revision: latest, outcome: 'unchanged' };
      }
      return this.#append(input.ledgerId, latest, 'decided', `${REVIEW_LEDGER_DECISION_LABELS[input.choice]}一项${input.subject.kind === 'member' ? '发现' : '判断'}。`,
        [{ kind: 'decision', subjectId: keyOf(input.subject), value: decision }], { id: input.clientCommandId, request });
    });
  }

  // ---- records ------------------------------------------------------------------------------------

  #keyOf(ledgerId: string, run: LedgerRun): ReviewLedgerKey {
    return { ledgerId, bookId: run.bookId, manuscriptId: run.manuscriptId, branchId: run.branchId, manuscriptRevisionId: run.manuscriptRevisionId,
      manuscriptRevisionLabel: run.manuscriptRevisionLabel, primaryReviewRunId: run.reviewRunId };
  }

  #require(bookId: string, ledgerId: string): { key: ReviewLedgerKey; latest: number; run: LedgerRun } {
    const row = this.#db.prepare('SELECT * FROM review_ledgers WHERE ledger_id = ? AND book_id = ?').get(ledgerId, bookId) as SqlRow | undefined;
    requireLedger(row !== undefined, 'REVIEW_LEDGER_NOT_FOUND', '这份审阅底账不属于这本书，或已不存在。');
    storedRecord(row.canonical_json, row.sha256);
    const run = readLedgerRun(this.#db, bookId, String(row.primary_review_run_id));
    const latest = this.#db.prepare('SELECT count(*) total, max(revision) latest FROM review_ledger_revisions WHERE ledger_id = ?').get(ledgerId)!;
    requireLedger(latest.latest !== null && latest.total === latest.latest && run.manuscriptRevisionId === row.manuscript_revision_id, 'REVIEW_LEDGER_RECORD_INVALID', '审阅底账的修订记录不完整。');
    return { key: this.#keyOf(ledgerId, run), latest: Number(latest.latest), run };
  }

  #target(target: ReviewLedgerWriteTarget): { latest: number; run: LedgerRun } {
    const { latest, run } = this.#require(target.bookId, target.ledgerId);
    requireLedger(target.expectedRevision === latest, 'REVIEW_LEDGER_CHANGED', `审阅底账已更新到第 ${latest} 次修订，请看过最新内容再操作。`);
    return { latest, run };
  }

  #state(ledgerId: string, revision: number): LedgerState {
    const entries = this.#db.prepare(`SELECT e.kind, e.subject_id, e.canonical_json, e.sha256 FROM review_ledger_entries e WHERE e.ledger_id = ? AND e.revision = (
      SELECT max(n.revision) FROM review_ledger_entries n WHERE n.ledger_id = e.ledger_id AND n.kind = e.kind AND n.subject_id = e.subject_id AND n.revision <= ?) ORDER BY e.rowid`)
      .all(ledgerId, revision).map((row) => ({ kind: String(row.kind) as EntryKind, subjectId: String(row.subject_id), value: storedRecord(row.canonical_json, row.sha256) as unknown }));
    const of = <T>(kind: EntryKind): T[] => entries.filter((entry) => entry.kind === kind).map((entry) => entry.value as T);
    return { runs: of('run'), checks: of('check'), members: of('member'), judgments: of('judgment'), chapters: of<{ chapters: ReviewLedgerChapter[] }>('chapters')[0]?.chapters ?? [],
      decisions: new Map(of<StoredDecision>('decision').map((decision) => [keyOf(decision.subject), decision])),
      rechecks: new Map(entries.filter((entry) => entry.kind === 'recheck').map((entry) => [entry.subjectId, (entry.value as { causes: ReviewLedgerRecheck[] }).causes])) };
  }

  #append(ledgerId: string, latest: number, cause: ReviewLedgerRevisionCause, detail: string, entries: ReadonlyArray<Entry>, command?: { id: string; request: string }): ReviewLedgerWriteResult {
    const revision = latest + 1, recordedAt = new Date().toISOString();
    const prior = latest === 0 ? null : String(this.#db.prepare('SELECT sha256 FROM review_ledger_revisions WHERE ledger_id = ? AND revision = ?').get(ledgerId, latest)!.sha256);
    const rows = entries.map((entry) => ({ ...entry, record: canonicalRecord(entry.value) }));
    const record = canonicalRecord({ schema: 'ai7.review-ledger-revision/1', ledgerId, revision, cause, detail, recordedAt, prior, request: command?.request ?? null,
      entries: rows.map((row) => ({ kind: row.kind, subjectId: row.subjectId, sha256: row.record.digest })) });
    this.#db.prepare('INSERT INTO review_ledger_revisions(ledger_id, revision, cause, client_command_id, recorded_at, canonical_json, sha256) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(ledgerId, revision, cause, command?.id ?? null, recordedAt, record.json, record.digest);
    const insert = this.#db.prepare('INSERT INTO review_ledger_entries(ledger_id, revision, kind, subject_id, canonical_json, sha256) VALUES (?, ?, ?, ?, ?, ?)');
    for (const row of rows) insert.run(ledgerId, revision, row.kind, row.subjectId, row.record.json, row.record.digest);
    return { ledgerId, revision, outcome: 'recorded' };
  }

  // ---- what the owners say now --------------------------------------------------------------------

  /** The ledger as its owners' records make it now. What an earlier revision held and they no longer name stays a member. */
  #read(primary: LedgerRun, others: ReadonlyArray<string>, revision: LedgerRevision, before: LedgerState | null): LedgerState {
    const db = this.#db, text = new RevisionText(revision), sources = rememberingSources(this.#sources);
    const runs = [primary, ...others.map((reviewRunId) => readLedgerRun(db, primary.bookId, reviewRunId))];
    const facts = runs.map((run) => readRunFacts(db, run, text, this.#quotations, sources));
    const members = new Map((before?.members ?? []).map((member) => [member.memberId, member] as const));
    for (const member of facts.flatMap((fact) => fact.members)) {
      const held = members.get(member.memberId);
      const sources = [...held?.sources ?? [], ...member.sources];
      members.set(member.memberId, { ...member, sources: sources.filter((source, index) => sources.findIndex((other) => other.reviewRunId === source.reviewRunId && other.findingId === source.findingId) === index) });
    }
    const reading = this.#reading(runs, revision);
    const judgments = this.#judgments([...members.values()], text, before, [
      ...(reading === null ? [] : reading.judgments.map((judgment) => ({ producer: 'read-through' as const, judgment, relies: this.#readingSources(runs, reading) }))),
      ...facts.flatMap((fact) => fact.judgments.map((judgment) => ({ producer: 'run-synthesis' as const, judgment, relies: [] }))),
    ]);
    const positions = (checkId: string): { placed: Set<number>; count: number } => {
      const own = [...members.values()].filter((member) => member.checkId === checkId);
      return { placed: new Set(own.flatMap((member) => member.anchor.position ?? [])), count: own.length };
    };
    const contributions = new Map<string, { label: string; list: ScanContribution[] }>();
    for (const scan of facts.flatMap((fact) => fact.scans)) {
      const held = contributions.get(scan.checkId) ?? { label: scan.label, list: [] };
      held.list.push(scan.contribution);
      contributions.set(scan.checkId, held);
    }
    const scan = (checkId: string, label: string, required: boolean): StoredCheck => {
      const { placed, count } = positions(checkId);
      return reconcileScan({ checkId, label, required }, revision.blocks, contributions.get(checkId)?.list ?? [], placed, count);
    };
    const named = new Set<string>([...REVIEW_LEDGER_REQUIRED_SCANS, ...REVIEW_LEDGER_CONDITIONAL_SCANS].map((check) => check.checkId));
    const spoken = judgments.filter((judgment) => judgment.producer === 'read-through' && judgment.standing !== 'withdrawn');
    const { chapters, check: read, issue } = reconcileReading(revision, revision.blocks, reading, this.#summarized(revision),
      new Set(spoken.flatMap((judgment) => judgment.primaryAnchors.flatMap((anchor) => anchor.position ?? []))), spoken.length);
    return {
      runs: runs.map((run, index) => ({ reviewRunId: run.reviewRunId, runOrdinal: run.ordinal, scopeKind: run.scopeKind, primary: index === 0 })),
      checks: [
        ...REVIEW_LEDGER_REQUIRED_SCANS.map((check) => scan(check.checkId, check.label, true)),
        { check: { ...read, contributors: facts.flatMap((fact) => fact.readThrough ?? []) }, issue },
        ...[...contributions].filter(([checkId]) => !named.has(checkId)).map(([checkId, { label }]) => scan(checkId, label, false)),
        ...REVIEW_LEDGER_CONDITIONAL_SCANS.map((check): StoredCheck => {
          const absence = contributions.has(check.checkId) ? null : conditionalCheckAbsence(db, primary.bookId, check.checkId);
          return absence === null ? scan(check.checkId, check.label, false) : { check: notApplicableCheck(check, revision.blocks, absence), issue: null };
        }),
      ],
      chapters, members: [...members.values()], judgments, decisions: before?.decisions ?? new Map(), rechecks: before?.rechecks ?? new Map(),
    };
  }

  #reading(runs: ReadonlyArray<LedgerRun>, revision: LedgerRevision): ReviewLedgerReading | null {
    for (const run of [...runs].reverse()) {
      const reading = this.#readThrough(this.#db, revision.bookId, run.reviewRunId, revision.revisionId);
      if (reading === null) continue;
      requireLedger(reading.reviewRunId === run.reviewRunId && reading.manuscriptRevisionId === revision.revisionId, 'REVIEW_LEDGER_READING_MISMATCH', '通读记录不属于这次审阅的稿次，没有计入。');
      return reading;
    }
    return null;
  }

  /** What the read-through's Task was given. It does not record which judgement used it, so each of them rests on all of it. */
  #readingSources(runs: ReadonlyArray<LedgerRun>, reading: ReviewLedgerReading): ReadonlyArray<ReviewLedgerSourceRef> {
    const run = runs.find((entry) => entry.reviewRunId === reading.reviewRunId)!;
    const category = run.categories.find((entry) => entry.categoryId === READ_THROUGH_CATEGORY);
    return category === undefined ? [] : taskSources(this.#db, run, category)(null);
  }

  /** The paragraphs the baseline analysis knows by their synopsis: shown as 只读到摘要, never as read. */
  #summarized(revision: LedgerRevision): Set<string> {
    const synopses = readClosedBaselineSynopses(this.#db, revision.bookId, revision.revisionId);
    if (synopses === null) return new Set();
    const closed = new Set(synopses.synopses.map((unit) => unit.unitOrdinal));
    return new Set(deriveCoverageManifest(revision).units.filter((unit) => closed.has(unit.ordinal)).flatMap((unit) => unit.blockIds));
  }

  #judgments(members: ReadonlyArray<ReviewLedgerMember>, text: RevisionText, before: LedgerState | null,
    handed: ReadonlyArray<{ producer: ReviewLedgerJudgment['producer']; judgment: ReviewLedgerJudgmentInput; relies: ReadonlyArray<ReviewLedgerSourceRef> }>): ReviewLedgerJudgment[] {
    const byFinding = new Map(members.flatMap((member) => member.sources.map((source) => [`${source.reviewRunId}/${source.findingId}`, member.memberId] as const)));
    const anchorOf = (input: ReviewLedgerAnchorInput): ReviewLedgerAnchor => {
      const words = sliceGraphemes(text.block(input.blockId)?.text ?? '', input.fromGrapheme, input.toGrapheme);
      return text.anchorOf(input, judgeQuotation({ blockId: input.blockId, fromGrapheme: input.fromGrapheme, toGrapheme: input.toGrapheme, quote: input.expectedText ?? words, note: '', record: null }, text));
    };
    const judgments = new Map((before?.judgments ?? []).map((judgment) => [judgment.judgmentId, judgment] as const));
    const named = new Set<string>();
    for (const { producer, judgment, relies } of handed) {
      const judgmentId = `jdg_${sha256Hex(canonicalJson([producer, judgment.judgmentKey])).slice(0, 24)}`;
      const memberIds = judgment.findings.map((finding) => byFinding.get(`${finding.reviewRunId}/${finding.findingId}`));
      requireLedger(judgment.claim.trim().length > 0 && !named.has(judgmentId) && memberIds.every((memberId) => memberId !== undefined),
        'REVIEW_LEDGER_JUDGMENT_INVALID', '一项判断没有主张、重复，或引用了本底账没有的发现。');
      named.add(judgmentId);
      const { findings: _findings, primaryAnchors, premises, counterexample, ...words } = judgment;
      judgments.set(judgmentId, { ...words, judgmentId, producer, relies, memberIds: memberIds as string[], primaryAnchors: primaryAnchors.map(anchorOf),
        premises: premises === null ? null : premises.map((premise) => ({ ...premise, anchor: premise.anchor === null ? null : anchorOf(premise.anchor) })),
        counterexample: counterexample === null ? null : { ...counterexample, anchor: counterexample.anchor === null ? null : anchorOf(counterexample.anchor) } });
    }
    // A judgement its producer no longer hands over is not deleted: it stays, withdrawn, with its decision.
    for (const [judgmentId, judgment] of judgments) {
      if (!named.has(judgmentId) && judgment.standing !== 'withdrawn') judgments.set(judgmentId, { ...judgment, standing: 'withdrawn', standingReason: '最新的审阅记录不再提出这一项。' });
    }
    return [...judgments.values()];
  }

  /** The entries a new reading adds over the one that stands: only what differs. */
  #changes(before: LedgerState | null, after: LedgerState): Entry[] {
    const entriesOf = (state: LedgerState): Entry[] => [
      ...state.runs.map((run): Entry => ({ kind: 'run', subjectId: run.reviewRunId, value: run })),
      ...state.checks.map((stored): Entry => ({ kind: 'check', subjectId: stored.check.checkId, value: stored })),
      { kind: 'chapters', subjectId: 'chapters', value: { chapters: state.chapters } },
      ...state.members.map((member): Entry => ({ kind: 'member', subjectId: member.memberId, value: member })),
      ...state.judgments.map((judgment): Entry => ({ kind: 'judgment', subjectId: judgment.judgmentId, value: judgment })),
    ];
    const held = new Map(before === null ? [] : entriesOf(before).map((entry) => [`${entry.kind}/${entry.subjectId}`, canonicalJson(entry.value)] as const));
    return entriesOf(after).filter((entry) => held.get(`${entry.kind}/${entry.subjectId}`) !== canonicalJson(entry.value));
  }

  #recheckChanges(state: LedgerState, revision: LedgerRevision, since: string): Entry[] {
    const rechecks = this.#rechecks(state, revision, since).bySubject;
    return [...new Set([...rechecks.keys(), ...state.rechecks.keys()])].flatMap((subjectId): Entry[] => {
      const causes = rechecks.get(subjectId) ?? [];
      return canonicalJson(causes) === canonicalJson(state.rechecks.get(subjectId) ?? []) ? [] : [{ kind: 'recheck', subjectId, value: { causes } }];
    });
  }

  // ---- what still stands --------------------------------------------------------------------------

  /**
   * Which items a later change reaches (ADR 0113 §5): their own place, the paragraph beside it, a recorded premise, or a material
   * they rest on. Where that cannot be told the item itself is sent back, and nothing is ever taken as unaffected by default.
   */
  #rechecks(state: LedgerState, revision: LedgerRevision, since: string): { bySubject: ReadonlyMap<string, ReadonlyArray<ReviewLedgerRecheck>>; changes: number | null } {
    const working = readWorkingBlocks(this.#db, revision.branchId), sources = rememberingSources(this.#sources);
    const drift = working === null ? null : manuscriptDrift(revision.blocks, working);
    const bySubject = new Map<string, ReviewLedgerRecheck[]>();
    const touched = (blocks: ReadonlyArray<string | null>, set: ReadonlySet<string>): boolean => blocks.some((blockId) => blockId !== null && set.has(blockId));
    const consider = (subject: ReviewLedgerSubject, item: ReviewLedgerMember | ReviewLedgerJudgment, places: ReadonlyArray<string | null>, relies: ReadonlyArray<string | null>, used: ReadonlyArray<ReviewLedgerSourceRef>): void => {
      const causes: ReviewLedgerRecheck[] = [];
      const add = (cause: ReviewLedgerRecheck['cause'], detail: string, recovery = REVIEW_CHANGED): void => { causes.push({ cause, detail, recovery }); };
      const unrecorded = 'producer' in item && item.premises === null;
      if (drift === null) add('scope-unknown', '无法读取当前稿件，不能确定是否受影响。', '恢复稿件后再查看这份底账。');
      else if (drift.changes > 0) {
        if (touched(places, drift.changed)) add('manuscript-changed', '这一处的原文已改动或删除。');
        else if (touched(places, drift.beside)) add('neighbour-changed', '相邻的段落有改动。');
        if (touched(relies, drift.changed)) add('premise-changed', '所依据的另一处原文已改动或删除。');
        if (places.length === 0 || places.includes(null)) add('scope-unknown', '没有可定位的原文，稿件改动后无法确定是否受影响。');
        else if (unrecorded || relies.includes(null)) add('scope-unknown', `${unrecorded ? REVIEW_LEDGER_UNRECORDED_PREMISES : '有依据没有原文位置'}，稿件改动后无法确定是否受影响。`);
      }
      // One line a withdrawn material, however many premises and findings lead to it.
      const refused = new Map(used.flatMap((source) => { const refusal = sources.refusal(revision.bookId, source, since); return refusal === null ? [] : [[refusal.detail, refusal.recovery] as const]; }));
      for (const [detail, recovery] of refused) add('source-withdrawn', detail, recovery);
      if ('producer' in item && item.standing !== 'withdrawn') {
        for (const premise of item.premises ?? []) {
          if (premise.source === null && premise.anchor?.state !== 'verbatim') add('premise-unverified', `前提「${premise.statement}」没有可逐字核对的原文，也没有记录来源。`, '补上这条前提的原文位置或可核对的来源，再重新审阅这项判断。');
        }
      }
      const decision = state.decisions.get(keyOf(subject));
      if (decision !== undefined && decision.choice !== 'withdraw' && decision.subjectDigest !== digestOf(item)) add('judgment-revised', '决定之后，这一项的内容有了新版本。', '看过新版本后重新决定。');
      if (causes.length > 0) bySubject.set(keyOf(subject), causes);
    };
    for (const member of state.members) consider({ kind: 'member', id: member.memberId }, member, [member.anchor.blockId], member.relatedBlockIds, member.relies);
    const members = new Map(state.members.map((member) => [member.memberId, member] as const));
    for (const judgment of state.judgments) {
      const cited = judgment.memberIds.flatMap((memberId) => members.get(memberId) ?? []), premises = judgment.premises ?? [];
      consider({ kind: 'judgment', id: judgment.judgmentId }, judgment, judgment.primaryAnchors.map((anchor) => anchor.blockId), [
        ...premises.flatMap((premise) => premise.anchor?.blockId ?? []), ...judgment.counterexample === null ? [] : [judgment.counterexample.anchor?.blockId ?? null],
        ...cited.flatMap((member) => [member.anchor.blockId, ...member.relatedBlockIds].filter((blockId) => blockId !== null)),
      ], [...judgment.relies, ...premises.flatMap((premise) => premise.source ?? []), ...cited.flatMap((member) => member.relies)]);
    }
    return { bySubject, changes: drift?.changes ?? null };
  }

  #projection(key: ReviewLedgerKey, revision: number, latest: number, state: LedgerState, manuscript: LedgerRevision, since: string): ReviewLedgerProjection {
    const live = this.#rechecks(state, manuscript, since), changed = live.changes !== 0;
    const rechecks = revision === latest ? live.bySubject : state.rechecks;
    const handling = readHandling(this.#db, [...new Set(state.members.flatMap((member) => member.sources.map((source) => source.reviewRunId)))]);
    const standing = (subject: ReviewLedgerSubject, refusal: string | null): ReviewLedgerStanding => {
      const stored = state.decisions.get(keyOf(subject)), recheck = rechecks.get(keyOf(subject)) ?? [];
      const decision: ReviewLedgerDecision | null = stored === undefined ? null
        : { choice: stored.choice, note: stored.note, revision: stored.revision, recordedAt: stored.recordedAt, previous: stored.previous,
          ...(stored.carriedFrom === undefined ? {} : { carriedFrom: stored.carriedFrom }) };
      const reason = refusal ?? (recheck.length > 0 ? `需要复核：${recheck[0]!.detail}${recheck[0]!.recovery}`
        : decision?.choice === 'keep-here' || decision?.choice === 'reject' ? `编辑已决定${REVIEW_LEDGER_DECISION_LABELS[decision.choice]}。` : null);
      return { decision, recheck, delivery: { eligible: reason === null, reason } };
    };
    const members = inOrder(state.members, (member) => placeOf(member.anchor), (member) => member.memberId).map((member) => ({ ...member, ...standing({ kind: 'member', id: member.memberId }, anchorRefusal([member.anchor])),
      handling: member.sources.length === 0 ? null : handling.get(`${member.sources.at(-1)!.reviewRunId}/${member.sources.at(-1)!.findingId}`) ?? null }));
    const judgments = inOrder(state.judgments, (judgment) => placeOf(judgment.primaryAnchors[0]), (judgment) => judgment.judgmentId).map((judgment) => {
      const subject = { kind: 'judgment', id: judgment.judgmentId } as const;
      return { ...judgment, ...standing(subject, judgment.standing === 'withdrawn' ? '这项判断已撤回。' : anchorRefusal(judgment.primaryAnchors)
        ?? (judgment.standing === 'candidate' && state.decisions.get(keyOf(subject))?.choice !== 'accept' ? '这是未经原文验证的候选判断，编辑接受后才能进入交付。' : null)) };
    });
    const stored = inOrder(state.checks, ({ check }) => CHECK_ORDER.indexOf(check.checkId), ({ check }) => check.checkId);
    const checks = stored.map(({ check }) => check), required = checks.filter((check) => check.required);
    const open = required.filter((check) => !REVIEW_LEDGER_TERMINAL_STATES.includes(check.state));
    const line = (check: ReviewLedgerCheck): string => `${check.label}：${REVIEW_LEDGER_COVERAGE_LABELS[check.state]}${check.reason === null ? '' : `。${check.reason}`}`;
    const unproved = [...members, ...judgments].filter((item) => anchorRefusal('anchor' in item ? [item.anchor] : item.primaryAnchors) !== null).length;
    const freshness = live.changes === null ? { state: 'manuscript-unreadable' as const, changedBlocks: 0, label: '当前稿件无法读取，不能确认底账是否仍与它一致。' }
      : changed ? { state: 'manuscript-changed' as const, changedBlocks: live.changes, label: `底账记录的是稿次 ${key.manuscriptRevisionLabel}，稿件之后有改动；改动处需要重新检查。` }
        : { state: 'current' as const, changedBlocks: 0, label: `底账与当前稿件一致（稿次 ${key.manuscriptRevisionLabel}）。` };
    return {
      schema: REVIEW_LEDGER_SCHEMA, key, revision, latestRevision: latest, contributors: inOrder(state.runs, (run) => run.runOrdinal, (run) => run.reviewRunId), checks, chapters: state.chapters, members, judgments,
      gaps: stored.filter(({ check }) => check.required && !REVIEW_LEDGER_TERMINAL_STATES.includes(check.state)).flatMap((entry) => gapsOf(entry, state.chapters, changed)),
      complete: open.length === 0, freshness,
      delivery: { deliverable: open.length === 0 && revision > 0, blockers: [...open.map(line), ...(revision === 0 ? ['这次审阅还没有建立底账。'] : [])], disclosures: [
        ...required.filter((check) => !open.includes(check) && (check.state === 'needs-verification' || check.reason !== null)).map(line),
        ...checks.filter((check) => !check.required && check.state !== 'not-applicable' && !REVIEW_LEDGER_TERMINAL_STATES.includes(check.state)).map((check) => `${line(check)}（不属于必要检查）`),
        ...(unproved > 0 ? [`有 ${unproved} 项没有可逐字核对的主依据，不能进入交付。`] : []),
        ...(changed ? [freshness.label] : []), ...(rechecks.size > 0 ? [`有 ${rechecks.size} 项需要复核，不能进入交付；各项写明了原因和恢复办法。`] : []),
      ] },
    };
  }
}

/** Only words read back from the bound revision at one settled place may carry a delivery. */
function anchorRefusal(anchors: ReadonlyArray<ReviewLedgerAnchor>): string | null {
  if (anchors.some((anchor) => anchor.state === 'verbatim')) return null;
  return anchors.some((anchor) => anchor.state === 'candidates') ? '原文有多处相同的文字，先选定是哪一处。'
    : anchors.some((anchor) => anchor.state === 'context') ? '只能定位到这一段，没有可核的原文。' : '没有可核的原文依据。';
}

function gapsOf({ check, issue }: StoredCheck, chapters: ReadonlyArray<ReviewLedgerChapter>, changed: boolean): ReviewLedgerGap[] {
  const gap = (startPosition: number, endPosition: number, state: ReviewLedgerGap['state'], reason: string, named: ReviewLedgerGap['resume']): ReviewLedgerGap => {
    // A new Run reads the manuscript as it stands, so it can no longer fill a gap of this revision.
    const resume = named === 'supplement-run' && changed ? 'new-review' : named;
    return { checkId: check.checkId, checkLabel: check.label, startPosition, endPosition, state, reason, resume, resumeLabel: REVIEW_LEDGER_RESUME_LABELS[resume],
      chapterTitles: chapters.filter((chapter) => chapter.startPosition <= endPosition && chapter.endPosition >= startPosition).flatMap((chapter) => chapter.title ?? []) };
  };
  const open = check.intervals.filter((interval) => !interval.state.startsWith('done'))
    .map((interval) => gap(interval.startPosition, interval.endPosition, interval.state, interval.reason ?? '没有完成。', interval.resume ?? 'supplement-run'));
  return issue === null || REVIEW_LEDGER_TERMINAL_STATES.includes(issue.state) ? open
    : [...open, gap(1, check.intervals.at(-1)!.endPosition, issue.state, issue.reason, issue.resume ?? 'supplement-run')];
}
