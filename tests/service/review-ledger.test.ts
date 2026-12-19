import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sliceGraphemes } from '../../src/service/analysis/factual-review-contract.js';
import { parseAssuranceSamplingListedRefs } from '../../src/service/analysis/assurance-sampling-contract.js';
import { loadModelFixture, resolveFixtureEntry } from '../../src/service/provider/model-fixture.js';
import { parseReviewCategoryUnitMessageHeader } from '../../src/service/review/review-category-contract.js';
import { reviewCategoryKindDefinition } from '../../src/service/review/review-category-kind.js';
import { EditorialStore } from '../../src/service/store.js';
import { driveLaunchedReviewRun, ReviewRunDriver } from '../../src/service/review/review-run-driver.js';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { ReviewLedgerError, ReviewLedgers, type ReviewLedgerPorts } from '../../src/service/review/review-ledger.js';
import { reviewLedgerHighlights } from '../../src/shared/review-ledger-highlights.js';
import type { ReviewLedgerJudgmentInput, ReviewLedgerProjection, ReviewLedgerReading } from '../../src/shared/protocol/review-ledger.js';
import { LedgerSession, ledgerDatabase, type LedgerBook } from '../support/review-ledger.js';
import { createResearchRunFixture } from '../support/research-run-fixture.js';
import { capturedOrdinaryExecution } from '../support/captured-ordinary-transport.js';
import { TYPOS_AND_USAGE } from '../support/review-categories.js';
import { sample1SynthesisAnswer } from '../support/review-synthesis-answer.js';
import { importSample1Book, recordMissingCredentialConnection } from '../support/sample1-baseline.js';
import { sample1Seed } from '../support/sample1-seed.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';

// 统一审阅底账 (Issue #1880) over the real store: exact `sample1` (ADR 0043), the product's own Review Runs and the authored
// offline answers. Expected members, places and gaps are read independently from the store and the saved manuscript revision.

const TYPOS = 'typos-and-usage', STYLE = 'style-and-format', PLOT = 'plot-consistency', LOCAL = 'local-text-check', FACTUAL = 'factual-review';
const AUTHORED = 'sample1-review-cross-chapter-authored';
const seeded = sample1Seed({ title: '统一审阅底账' });
let roots: ServiceTestRoots;
let book: LedgerBook;
let closing: Array<() => void | Promise<void>>;

beforeEach(async () => {
  roots = await createSeededServiceTestRoots('ai7-review-ledger-');
  const seed = await seeded();
  seed.place(roots.dataRoot);
  book = seed.book;
  closing = [];
});
afterEach(async () => {
  for (const close of closing.reverse()) await close();
  await roots.dispose();
});

async function session(fixture = AUTHORED, failUnit?: Parameters<typeof LedgerSession.open>[2]): Promise<LedgerSession> {
  const opened = await LedgerSession.open(roots, fixture, failUnit);
  closing.push(() => opened.close());
  return opened;
}

function database(): DatabaseSync {
  const db = ledgerDatabase(roots);
  closing.push(() => { if (db.isOpen) db.close(); });
  return db;
}

function refusal(operation: () => unknown): string {
  try { operation(); return 'not refused'; } catch (error) { if (error instanceof ReviewLedgerError) return error.code; throw error; }
}

const check = (ledger: ReviewLedgerProjection, checkId: string) => ledger.checks.find((entry) => entry.checkId === checkId)!;
const savedBlocks = (db: DatabaseSync, revisionId: string) => db.prepare('SELECT block_id, position, text, digest FROM manuscript_block_versions WHERE revision_id = ? ORDER BY position').all(revisionId);
const target = (ledger: ReviewLedgerProjection) => ({ bookId: ledger.key.bookId, ledgerId: ledger.key.ledgerId, expectedRevision: ledger.latestRevision });
const decide = (ledgers: ReviewLedgers, ledger: ReviewLedgerProjection, memberId: string, choice: 'accept' | 'keep-here' | 'reject' | 'withdraw', note: string | null = null) =>
  ledgers.decide({ ...target(ledger), clientCommandId: randomUUID(), subject: { kind: 'member', id: memberId }, choice, note });

/** The findings each repeated problem of 统合总结 cites, read from the Run's own saved request and answer. */
function synthesisProblems(db: DatabaseSync, reviewRunId: string): string[][] {
  const row = db.prepare('SELECT input_json, summary_json FROM review_run_synthesis WHERE review_run_id = ?').get(reviewRunId)!;
  const evidence = new Map((JSON.parse(String(row.input_json)) as { evidence: Array<{ ref: string; findingId: string }> }).evidence.map((entry) => [entry.ref, entry.findingId]));
  return (JSON.parse(String(row.summary_json)) as { summary: { recurringProblems: Array<{ evidenceRefs: string[] }> } }).summary.recurringProblems.map((problem) => problem.evidenceRefs.map((ref) => evidence.get(ref)!));
}
const findingsOf = (ledger: ReviewLedgerProjection, memberIds: ReadonlyArray<string>) => memberIds.map((id) => ledger.members.find((member) => member.memberId === id)!.sources[0]!.findingId);

/** One whole review of three checks, opened as a ledger. */
async function reviewed(categories: ReadonlyArray<string> = [TYPOS, STYLE, PLOT], ports?: ReviewLedgerPorts) {
  const opened = await session();
  const reviewRunId = await opened.review(book.bookId, categories);
  const db = database(), ledgers = new ReviewLedgers(db, ports);
  const { ledgerId } = ledgers.open(book.bookId, reviewRunId);
  return { opened, reviewRunId, db, ledgers, ledgerId, read: (revision?: number) => ledgers.read(book.bookId, ledgerId, revision) };
}

describe('what a whole review covered and found', () => {
  it('keeps every hit of every Run with its own place, also one the editor muted, and names the checks nobody ran', async () => {
    const { opened, reviewRunId, db, ledgers, ledgerId, read } = await reviewed(), first = read();
    expect([first.latestRevision, check(first, LOCAL).state]).toEqual([1, 'unfinished']);
    const localRunId = await opened.reviewLocally(book.bookId);
    // The drive's own end let the later Run on the same revision fill the gap, before anything here asked for it.
    expect(ledgers.history(book.bookId, ledgerId).map((entry) => [entry.revision, entry.cause])).toEqual([[1, 'opened'], [2, 'run-attached']]);
    expect(read().contributors.map((run) => [run.reviewRunId, run.primary])).toEqual([[reviewRunId, true], [localRunId, false]]);
    expect(ledgers.follow(book.bookId, localRunId)).toEqual({ ledgerId, revision: 2, outcome: 'unchanged' });
    expect(refusal(() => ledgers.attachRun({ ...target(first), reviewRunId: localRunId }))).toBe('REVIEW_LEDGER_CHANGED');
    expect(check(read(1), LOCAL).state).toBe('unfinished');
    const findings = [reviewRunId, localRunId].flatMap((run) => opened.store.inspectReviewWorkspace(book.bookId, run).run!.findings.map((finding) => ({ run, finding })));
    const muted = findings.find(({ finding }) => finding.severity === 'must' && finding.output === 'annotation') ?? findings.find(({ finding }) => finding.output === 'annotation')!;
    opened.store.recordReviewFindingDisposition(book.bookId, muted.run, muted.finding.findingId, '编辑决定忽略');
    const ledger = read();
    const total = (db.prepare('SELECT count(*) n FROM review_findings WHERE review_run_id IN (?, ?)').get(reviewRunId, localRunId)!).n;
    expect(ledger.members.filter((member) => member.kind === 'finding')).toHaveLength(Number(total));
    const kept = ledger.members.find((member) => member.sources.some((source) => source.findingId === muted.finding.findingId))!;
    expect([kept.handling, kept.decision]).toEqual([{ status: 'ignored', detail: '已忽略并说明原因' }, null]);
    const saved = new Map(savedBlocks(db, ledger.key.manuscriptRevisionId).map((block) => [String(block.block_id), block]));
    const exact = ledger.members.filter((member) => member.anchor.state === 'verbatim');
    // The deterministic scan no longer emits guesses that require context (#2011).
    // Check the exact retained set, including which run supplied each hit.
    expect(exact).toHaveLength(21);
    expect(ledger.members.flatMap(member => member.sources.map(s => s.findingId)).sort()).toEqual(
      findings.map(({ finding }) => finding.findingId).sort());
    for (const { anchor } of exact) {
      const block = saved.get(anchor.blockId!)!;
      expect(anchor.position).toBe(block.position);
      expect(anchor.text).toBe(sliceGraphemes(String(block.text), anchor.fromGrapheme!, anchor.toGrapheme!));
    }
    expect([LOCAL, TYPOS, STYLE, PLOT].map((id) => [check(ledger, id).state, check(ledger, id).coverage.coveredBlocks])).toEqual(Array(4).fill(['done-with-findings', saved.size]));
    expect(ledger.gaps.map((gap) => [gap.checkId, gap.startPosition, gap.endPosition, gap.resume])).toEqual([[FACTUAL, 1, saved.size, 'supplement-run'], ['read-through', 1, saved.size, 'supplement-run']]);
    expect([ledger.complete, ledger.delivery.deliverable, ledger.delivery.blockers.length]).toEqual([false, false, 2]);
    expect(check(ledger, 'series-consistency')).toMatchObject({ state: 'not-applicable', reason: '这本书不在任何书系中。', required: false });
  });

  it('lets no unsettled place into a delivery or a mechanical batch', async () => {
    const { opened, db, reviewRunId, read } = await reviewed([TYPOS]);
    const ledger = read(), unsettled = ledger.members.filter((member) => member.anchor.state !== 'verbatim');
    expect(unsettled.map((member) => member.anchor.state).sort()).toEqual(['candidates', 'context']);
    expect(unsettled.every((member) => !member.mechanical && !member.delivery.eligible && member.premises === null)).toBe(true);
    const context = unsettled.find((member) => member.anchor.state === 'context')!, candidates = unsettled.find((member) => member.anchor.state === 'candidates')!;
    expect([context.anchor.text, context.delivery.reason]).toEqual([null, '只能定位到这一段，没有可核的原文。']);
    expect(context.anchor.quotation.context).toBeTruthy();
    expect(candidates.anchor.quotation.placeCount).toBeGreaterThan(1);
    expect(ledger.members.some((member) => member.mechanical && member.replacement !== null)).toBe(true);
    const highlights = reviewLedgerHighlights(ledger);
    // Every finding the Run recorded and every problem its 统合总结 raised, each once, and the candidate not yet fit to send on.
    const recorded = opened.store.inspectReviewWorkspace(book.bookId, reviewRunId).run!.findings, [candidate] = ledger.judgments;
    expect(ledger.members.flatMap((member) => member.sources.map((source) => source.findingId)).sort()).toEqual(recorded.map((finding) => finding.findingId).sort());
    expect(ledger.judgments.map((judgment) => findingsOf(ledger, judgment.memberIds))).toEqual(synthesisProblems(db, reviewRunId));
    expect(candidate).toMatchObject({ producer: 'run-synthesis', standing: 'candidate', premises: null, decision: null, delivery: { eligible: false } });
    // The candidate is read first, then the hits marked must; what is left out is counted with it.
    expect(highlights.items).toEqual([{ kind: 'judgment', id: candidate!.judgmentId }, ...ledger.members.filter((member) => member.severity === 'must').map((member) => ({ kind: 'member', id: member.memberId }))]);
    expect(highlights.items.length + highlights.remaining).toBe(recorded.length + synthesisProblems(db, reviewRunId).length);
  });

  it('names the exact gap of a lost chapter part, and lets a later partial review fill it without ever standing for the whole', async () => {
    let lost = 0;
    const first = await LedgerSession.open(roots, AUTHORED, ({ text }) => {
      const unit = text.includes('editorial-review.unit-result') ? /"unitOrdinal":(\d+)/u.exec(text)?.[1] : undefined;
      if (unit === '3') lost += 1;
      return unit === '3';
    });
    const wholeRun = await first.review(book.bookId, [TYPOS]);
    const units = first.store.inspectReviewWorkspace(book.bookId, null).scopeOptions.chapters.chapters;
    await first.close();
    expect(lost).toBeGreaterThan(0);
    const second = await session(), part = units[2]!;
    const partRun = await second.review(book.bookId, [TYPOS], { kind: 'chapters', fromChapterBlockId: part.blockId, toChapterBlockId: part.blockId });
    const db = database(), ledgers = new ReviewLedgers(db);
    expect(refusal(() => ledgers.open(book.bookId, partRun))).toBe('REVIEW_LEDGER_PARTIAL_RUN');
    // The partial result reuses the other parts, whose hits stand in the first Run: the result itself says how many there are.
    const listed = Number(db.prepare(`SELECT json_array_length(v.canonical_json, '$.findings') n FROM analysis_result_set_revisions v JOIN review_run_category_events e ON e.result_set_revision_id = v.revision_id
      WHERE e.review_run_id = ? AND e.state = 'materialized'`).get(partRun)!.n), own = Number(db.prepare('SELECT count(*) n FROM review_findings WHERE review_run_id = ?').get(partRun)!.n);
    expect(listed).toBeGreaterThan(own);
    expect(ledgers.project(book.bookId, partRun).members.filter((member) => member.kind === 'finding')).toHaveLength(listed);
    expect(check(ledgers.project(book.bookId, partRun), TYPOS)).toMatchObject({ state: 'unfinished', reason: expect.stringContaining('只有局部审阅的结果') });
    const { ledgerId } = ledgers.open(book.bookId, wholeRun), before = ledgers.read(book.bookId, ledgerId);
    expect(check(before, TYPOS).state).toBe('unfinished');
    expect(before.gaps.filter((gap) => gap.checkId === TYPOS).map((gap) => [gap.startPosition, gap.endPosition, gap.resume])).toEqual([[part.position, part.endPosition, 'supplement-run']]);
    ledgers.attachRun({ ...target(before), reviewRunId: partRun });
    const after = ledgers.read(book.bookId, ledgerId);
    expect(check(after, TYPOS).state).toBe('done-with-findings');
    expect(check(after, TYPOS).intervals.find((interval) => interval.startPosition === part.position)!.source!.reviewRunId).toBe(partRun);
    expect(after.members.length).toBeGreaterThanOrEqual(before.members.length);
    expect(ledgers.read(book.bookId, ledgerId, 1).gaps).toEqual(before.gaps);
  });

  it('never calls 事实核查 done while nobody looked the assertions up', async () => {
    const opened = await session('sample1-factual-authored'), reviewRunId = await opened.review(book.bookId, [FACTUAL]), ledgers = new ReviewLedgers(database());
    const { ledgerId } = ledgers.open(book.bookId, reviewRunId), ledger = ledgers.read(book.bookId, ledgerId), factual = check(ledger, FACTUAL);
    expect(opened.store.inspectReviewWorkspace(book.bookId, reviewRunId).run!.categories[0]!.state).toBe('settled');
    expect([factual.state, factual.coverage.coveredBlocks, factual.findingCount > 0]).toEqual(['unfinished', factual.coverage.blocks, true]);
    expect(ledger.gaps.filter((gap) => gap.checkId === FACTUAL).map((gap) => [gap.reason, gap.resume])).toEqual([[`有 ${factual.findingCount} 条断言没有完成外部核查。`, 'supplement-run']]);
  });

  it('reads a Run that stopped before its turn as unfinished work of the same Run, and its result once it goes on', async () => {
    const opened = await session(), run = opened.prepare(book.bookId, [TYPOS]), db = database(), ledgers = new ReviewLedgers(db);
    expect(refusal(() => ledgers.open(book.bookId, run.reviewRunId))).toBe('REVIEW_LEDGER_RUN_NOT_STARTED');
    opened.authorize(book.bookId, run);
    const { ledgerId } = ledgers.open(book.bookId, run.reviewRunId), before = ledgers.read(book.bookId, ledgerId);
    expect([check(before, TYPOS).state, before.gaps.find((gap) => gap.checkId === TYPOS)!.resume]).toEqual(['planned', 'continue-run']);
    await opened.driver.drive(run.reviewRunId);
    // The service wrote what the drive came to as the drive ended. A connection opened only now reads it, so it is committed.
    db.close();
    const reopened = new ReviewLedgers(database()), after = reopened.read(book.bookId, ledgerId);
    expect(reopened.history(book.bookId, ledgerId).map((entry) => [entry.revision, entry.cause, entry.changed.members])).toEqual([[1, 'opened', 0], [2, 'facts-refreshed', after.members.length]]);
    expect([check(after, TYPOS).state, after.members.length]).toEqual(['done-with-findings', opened.store.inspectReviewWorkspace(book.bookId, run.reviewRunId).run!.findings.length]);
    expect([reopened.refresh(target(after)), reopened.follow(book.bookId, run.reviewRunId)]).toEqual(Array(2).fill({ ledgerId, revision: 2, outcome: 'unchanged' }));
    expect(refusal(() => reopened.refresh(target(before)))).toBe('REVIEW_LEDGER_CHANGED');
    expect(reopened.read(book.bookId, ledgerId, 1).checks).toEqual(before.checks);
  });
});

describe('the editor decides', () => {
  it('records each choice as a new revision, keeps the ones before it and survives reopening', async () => {
    const { db, ledgers, ledgerId, read } = await reviewed([TYPOS, STYLE]);
    const first = read(), [one, two] = first.members.filter((member) => member.delivery.eligible);
    expect(first.members.every((member) => member.decision === null)).toBe(true);
    const marks = db.prepare('SELECT count(*) n FROM proposal_item_decisions').get()!.n, digest = db.prepare('SELECT working_digest FROM branch_working_state').get();
    decide(ledgers, read(), one!.memberId, 'accept');
    decide(ledgers, read(), one!.memberId, 'keep-here', '方言，保留');
    decide(ledgers, read(), two!.memberId, 'reject');
    // 接受 applies nothing: no Proposal Decision and no word of the manuscript moved.
    expect([db.prepare('SELECT count(*) n FROM proposal_item_decisions').get()!.n, db.prepare('SELECT working_digest FROM branch_working_state').get()]).toEqual([marks, digest]);
    db.close();
    const reopened = new ReviewLedgers(database()), now = reopened.read(book.bookId, ledgerId);
    const item = (ledger: ReviewLedgerProjection, id: string) => ledger.members.find((member) => member.memberId === id)!;
    expect(item(now, one!.memberId).decision).toMatchObject({ choice: 'keep-here', note: '方言，保留', previous: 'accept', revision: 3 });
    expect(item(now, one!.memberId).delivery).toEqual({ eligible: false, reason: '编辑已决定本处保留。' });
    expect(item(reopened.read(book.bookId, ledgerId, 2), one!.memberId).decision!.choice).toBe('accept');
    expect(reopened.keptPlaces(book.bookId)).toMatchObject([{ ledgerId, note: '方言，保留', checkId: one!.checkId, anchor: { blockId: one!.anchor.blockId, text: one!.anchor.text } }]);
    decide(reopened, now, one!.memberId, 'withdraw');
    expect([reopened.keptPlaces(book.bookId), item(reopened.read(book.bookId, ledgerId), one!.memberId).delivery.eligible]).toEqual([[], true]);
    expect(reopened.history(book.bookId, ledgerId).map((entry) => [entry.revision, entry.cause, entry.changed.decisions])).toEqual([[1, 'opened', 0], [2, 'decided', 1], [3, 'decided', 1], [4, 'decided', 1], [5, 'decided', 1]]);
    expect(now.members).toHaveLength(first.members.length);
  });

  it('refuses an older revision, another Book and a reused command, and answers a repeated click once', async () => {
    const { opened, ledgers, ledgerId, read, reviewRunId } = await reviewed([TYPOS]);
    const ledger = read(), subject = { kind: 'member' as const, id: ledger.members.find((member) => member.delivery.eligible)!.memberId };
    const click = { ...target(ledger), clientCommandId: randomUUID(), subject, choice: 'accept' as const, note: null };
    expect(ledgers.decide(click)).toMatchObject({ revision: 2, outcome: 'recorded' });
    expect(ledgers.decide(click)).toMatchObject({ revision: 2, outcome: 'repeated' });
    expect(refusal(() => ledgers.decide({ ...click, choice: 'reject' }))).toBe('REVIEW_LEDGER_COMMAND_CHANGED');
    expect(refusal(() => ledgers.decide({ ...click, clientCommandId: randomUUID(), choice: 'reject' }))).toBe('REVIEW_LEDGER_CHANGED');
    const other = await importSample1Book(opened.store, roots.codeRoot, '另一本样书');
    expect([refusal(() => ledgers.read(other.bookId, ledgerId)), refusal(() => ledgers.decide({ ...click, bookId: other.bookId, clientCommandId: randomUUID(), expectedRevision: 2 })),
      refusal(() => ledgers.open(other.bookId, reviewRunId)), ledgers.find(other.bookId, ledger.key.manuscriptRevisionId), ledgers.keptPlaces(other.bookId)])
      .toEqual(['REVIEW_LEDGER_NOT_FOUND', 'REVIEW_LEDGER_NOT_FOUND', 'REVIEW_LEDGER_RUN_NOT_FOUND', null, []]);
    const unplaced = ledger.members.find((member) => member.anchor.state === 'context')!;
    expect(refusal(() => decide(ledgers, read(), 'mem_000000000000000000000000', 'accept'))).toBe('REVIEW_LEDGER_SUBJECT_NOT_FOUND');
    expect(refusal(() => decide(ledgers, read(), unplaced.memberId, 'withdraw'))).toBe('REVIEW_LEDGER_NOTHING_TO_WITHDRAW');
    expect(read().revision).toBe(2);
  });

  it('keeps nothing of a write that failed half way, and the same write succeeds afterwards', async () => {
    const opened = await session(), reviewRunId = await opened.review(book.bookId, [TYPOS]), db = database(), ledgers = new ReviewLedgers(db);
    const rows = () => ['review_ledgers', 'review_ledger_revisions', 'review_ledger_entries'].map((table) => db.prepare(`SELECT count(*) n FROM ${table}`).get()!.n);
    const interrupt = (kind: string) => db.exec(`CREATE TEMP TRIGGER stop_here BEFORE INSERT ON main.review_ledger_entries WHEN NEW.kind = '${kind}' BEGIN SELECT RAISE(ABORT, 'stopped'); END`);
    interrupt('member');
    expect(() => ledgers.open(book.bookId, reviewRunId)).toThrow('stopped');
    expect(rows()).toEqual([0, 0, 0]);
    db.exec('DROP TRIGGER stop_here');
    const { ledgerId } = ledgers.open(book.bookId, reviewRunId), ledger = ledgers.read(book.bookId, ledgerId), before = rows();
    expect(ledgers.open(book.bookId, reviewRunId)).toEqual({ ledgerId, revision: 1, outcome: 'unchanged' });
    interrupt('decision');
    const click = { ...target(ledger), clientCommandId: randomUUID(), subject: { kind: 'member' as const, id: ledger.members[0]!.memberId }, choice: 'accept' as const, note: null };
    expect(() => ledgers.decide(click)).toThrow('stopped');
    expect([rows(), ledgers.read(book.bookId, ledgerId).latestRevision]).toEqual([before, 1]);
    db.exec('DROP TRIGGER stop_here');
    expect(ledgers.decide(click)).toMatchObject({ revision: 2, outcome: 'recorded' });
    expect(() => db.exec("UPDATE review_ledger_entries SET subject_id = 'x'")).toThrow('REVIEW_LEDGER_RECORD_IMMUTABLE');
  });
});

describe('the manuscript moves on', () => {
  it('sends back the changed place and its neighbours only, keeps the decision, and reads the old revision as it was', async () => {
    const { opened, ledgers, ledgerId, read } = await reviewed([TYPOS, STYLE]);
    const first = read(), hit = first.members.find((member) => member.delivery.eligible && member.anchor.position! > 2)!, position = hit.anchor.position!;
    decide(ledgers, first, hit.memberId, 'accept');
    opened.append(book, position, '（改）');
    const ledger = read();
    expect(ledger.freshness).toMatchObject({ state: 'manuscript-changed', changedBlocks: 1 });
    for (const member of ledger.members) {
      const near = Math.abs((member.anchor.position ?? 0) - position);
      expect(member.recheck.map((entry) => entry.cause)).toEqual(near === 0 ? ['manuscript-changed'] : near === 1 ? ['neighbour-changed'] : []);
    }
    const changed = ledger.members.find((member) => member.memberId === hit.memberId)!;
    expect([changed.decision!.choice, changed.anchor.text, changed.delivery.eligible]).toEqual(['accept', hit.anchor.text, false]);
    expect(ledger.gaps.find((gap) => gap.checkId === FACTUAL)!.resume).toBe('new-review');
    expect(ledgers.refresh(target(ledger))).toMatchObject({ revision: 3, outcome: 'recorded' });
    expect(ledgers.history(book.bookId, ledgerId).at(-1)).toMatchObject({ cause: 'rechecked', changed: { members: 0, decisions: 0 } });
    expect(read(2).members.every((member) => member.recheck.length === 0)).toBe(true);
    const next = await opened.review(book.bookId, [TYPOS]);
    expect(refusal(() => ledgers.attachRun({ ...target(read()), reviewRunId: next }))).toBe('REVIEW_LEDGER_RUN_OTHER_REVISION');
    expect(ledgers.open(book.bookId, next).ledgerId).not.toBe(ledgerId);
  });
});

/** A reading of the whole revision as the read-through hands it over, with what a case leaves out or adds. */
function readingOf(db: DatabaseSync, reviewRunId: string, revisionId: string, change: Partial<ReviewLedgerReading> = {}): ReviewLedgerReading {
  return { reviewRunId, manuscriptRevisionId: revisionId, state: 'completed', detail: '通读已结束。', resume: 'supplement-run', obligations: [], judgments: [],
    blocks: savedBlocks(db, revisionId).map((block) => ({ blockId: String(block.block_id), digest: String(block.digest), basis: 'source-text' as const })), ...change };
}

describe('reading the whole book and judging it', () => {
  it('is deliverable only with every required check and every paragraph read as text, and discloses what stays 待核', async () => {
    const scans = await LedgerSession.open(roots, AUTHORED);
    const primary = await scans.review(book.bookId, [TYPOS, STYLE, PLOT]), local = await scans.reviewLocally(book.bookId);
    await scans.close();
    const governor = new ModelRequestGovernor(), research = await createResearchRunFixture(roots, governor), driver = new ReviewRunDriver(research.store.reviewRunDriveSteps, research.owner);
    let work = research.store.createReviewRunPreparationWork(book.bookId, [FACTUAL], { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null }, research.policy);
    while (!work.done) work = research.store.advanceReviewRunPreparationWork(work.workId!);
    const factual = work.projection!.run!;
    research.store.authorizeReviewRun(book.bookId, factual.reviewRunId, [{ categoryId: FACTUAL, planEnvelopeDigest: factual.categories[0]!.planEnvelopeDigest! }]);
    await driver.drive(factual.reviewRunId); await driver.dispose(); await research.owner.dispose(); research.store.close(); governor.close(); await governor.whenIdle();
    const db = database();
    let change: (reading: ReviewLedgerReading) => Partial<ReviewLedgerReading> = () => ({});
    const ledgers = new ReviewLedgers(db, { readThrough: (_db, _bookId, run, revision) => run === primary ? { ...readingOf(db, run, revision), ...change(readingOf(db, run, revision)) } : null });
    const { ledgerId } = ledgers.open(book.bookId, primary), read = () => ledgers.read(book.bookId, ledgerId);
    for (const reviewRunId of [local, factual.reviewRunId]) ledgers.attachRun({ ...target(read()), reviewRunId });
    const ledger = read();
    expect(ledger.checks.filter((entry) => entry.required).map((entry) => entry.state)).toEqual(['done-with-findings', 'done-with-findings', 'done-with-findings', 'done-with-findings', 'needs-verification', 'done-no-findings']);
    expect([ledger.complete, ledger.delivery.deliverable, ledger.delivery.blockers, ledger.gaps]).toEqual([true, true, [], []]);
    expect(ledger.delivery.disclosures.some((line) => line.startsWith('事实核查：待核'))).toBe(true);
    const cases: Array<[string, typeof change, string]> = [
      ['one paragraph missing', (reading) => ({ blocks: reading.blocks.slice(1) }), 'partly-read'],
      ['another text', (reading) => ({ blocks: reading.blocks.map((block) => ({ ...block, digest: 'f'.repeat(64) })) }), 'unread'],
      ['a synopsis', (reading) => ({ blocks: reading.blocks.map((block) => ({ ...block, basis: 'summary-only' as const })) }), 'summary-only'],
      ['an open obligation', () => ({ obligations: [{ obligationId: 'counter', label: '核对最强反例', settled: false, reason: null }] }), 'read'],
    ];
    for (const [name, next, state] of cases) {
      change = next;
      ledgers.refresh(target(read()));
      const now = read();
      expect([name, now.delivery.deliverable, check(now, 'read-through').state, now.chapters[0]!.state]).toEqual([name, false, 'unfinished', state]);
    }
    expect(refusal(() => new ReviewLedgers(db, { readThrough: (_db, _b, run) => readingOf(db, run, 'other') }).refresh(target(read())))).toBe('REVIEW_LEDGER_READING_MISMATCH');
  });

  it('keeps claim, premises, counterexample, risk and outward wording apart, and asks again when a premise or a source falls away', async () => {
    const opened = await session(), reviewRunId = await opened.review(book.bookId, [TYPOS]), db = database();
    const revisionId = String(db.prepare('SELECT manuscript_revision_id id FROM review_runs WHERE review_run_id = ?').get(reviewRunId)!.id), blocks = savedBlocks(db, revisionId);
    const place = (position: number) => ({ blockId: String(blocks[position - 1]!.block_id), fromGrapheme: 0, toGrapheme: 2 });
    const finding = opened.store.inspectReviewWorkspace(book.bookId, reviewRunId).run!.findings[0]!;
    const judgment: ReviewLedgerJudgmentInput = { judgmentKey: 'a', standing: 'standing', standingReason: null, severity: 'must', claim: '主张', primaryAnchors: [place(10)], findings: [{ reviewRunId, findingId: finding.findingId }],
      premises: [{ statement: '前提', anchor: place(40), source: null }, { statement: '外部前提', anchor: null, source: { kind: 'library-material', id: 'm1' } }], counterexample: { statement: '反例', anchor: place(60) }, risk: '风险', outwardWording: '对外措辞' };
    const unproved: ReviewLedgerJudgmentInput = { ...judgment, judgmentKey: 'b', primaryAnchors: [{ ...place(12), expectedText: '稿件里没有的文字' }], findings: [], premises: null, counterexample: null, risk: null, outwardWording: null };
    // Its place is sound; one premise names neither a place the manuscript bears out nor a source anyone can ask.
    const unbacked: ReviewLedgerJudgmentInput = { ...judgment, judgmentKey: 'c', findings: [], premises: [{ statement: '据说如此', anchor: null, source: null }], counterexample: null };
    let judgments = [judgment, unproved, unbacked], withdrawn = false;
    const ledgers = new ReviewLedgers(db, { readThrough: (_db, _bookId, run, revision) => readingOf(db, run, revision, { judgments }), sources: { refusal: () => withdrawn ? { detail: '资料已停止使用。', recovery: '恢复后可继续使用。' } : null } });
    const { ledgerId } = ledgers.open(book.bookId, reviewRunId), read = () => ledgers.read(book.bookId, ledgerId);
    const [proved, open] = ['a', 'b'].map((key) => read().judgments.find((entry) => entry.judgmentKey === key)!);
    // The three handed over stand beside the one the Run's own 统合总结 raised, in manuscript order, each under its own identity.
    const first = read(), candidate = first.judgments.find((entry) => entry.producer === 'run-synthesis')!, ids = first.judgments.map((entry) => entry.judgmentId);
    const standings = () => read().judgments.map((entry) => [entry.judgmentKey, entry.producer, entry.standing, entry.decision?.choice ?? null]);
    expect(standings()).toEqual([['a', 'read-through', 'standing', null], ['c', 'read-through', 'standing', null], [candidate.judgmentKey, 'run-synthesis', 'candidate', null], ['b', 'read-through', 'standing', null]]);
    expect([findingsOf(first, candidate.memberIds), candidate.delivery.eligible]).toEqual([synthesisProblems(db, reviewRunId)[0], false]);
    expect(proved).toMatchObject({ claim: '主张', risk: '风险', outwardWording: '对外措辞', counterexample: { statement: '反例', anchor: { state: 'verbatim' } }, delivery: { eligible: true }, decision: null });
    expect(proved!.memberIds).toEqual([read().members.find((member) => member.sources[0]?.findingId === finding.findingId)!.memberId]);
    expect(proved!.primaryAnchors[0]!.text).toBe(sliceGraphemes(String(blocks[9]!.text), 0, 2));
    expect([open!.premises, open!.memberIds, open!.primaryAnchors[0]!.state, open!.primaryAnchors[0]!.text, open!.delivery.eligible]).toEqual([null, [], 'context', null, false]);
    ledgers.decide({ ...target(read()), clientCommandId: randomUUID(), subject: { kind: 'judgment', id: proved!.judgmentId }, choice: 'accept', note: null });
    const causes = (key: string) => read().judgments.find((entry) => entry.judgmentKey === key)!.recheck.map((entry) => entry.cause);
    expect([causes('a'), causes('c'), read().judgments.find((entry) => entry.judgmentKey === 'c')!.delivery]).toEqual([[], ['premise-unverified'], { eligible: false, reason: expect.stringContaining('补上这条前提的原文位置') as string }]);
    withdrawn = true;
    expect(causes('a')).toEqual(['source-withdrawn']);
    withdrawn = false;
    opened.append(book, 40, '（改）');
    expect([causes('a'), causes('b')]).toEqual([['premise-changed'], ['scope-unknown']]);
    judgments = [{ ...judgment, standing: 'downgraded', standingReason: '后章有反证' }];
    ledgers.refresh(target(read()));
    expect(causes('a')).toEqual(['premise-changed', 'judgment-revised']);
    // A producer that no longer hands a judgement over withdraws its own alone, and the decision stays on the one it was made on.
    const kept = [['c', 'read-through', 'withdrawn', null], [candidate.judgmentKey, 'run-synthesis', 'candidate', null], ['b', 'read-through', 'withdrawn', null]];
    expect([standings(), read().judgments.map((entry) => entry.judgmentId)]).toEqual([[['a', 'read-through', 'downgraded', 'accept'], ...kept], ids]);
    ledgers.decide({ ...target(read()), clientCommandId: randomUUID(), subject: { kind: 'judgment', id: proved!.judgmentId }, choice: 'withdraw', note: null });
    expect(standings()).toEqual([['a', 'read-through', 'downgraded', 'withdraw'], ...kept]);
    expect([read().judgments.find((entry) => entry.judgmentId === candidate.judgmentId)!.delivery.eligible, read().members.length]).toEqual([false, first.members.length]);
  });

  it('takes the repeated problems of 统合总结 as candidates with their findings, which only the editor can send on', async () => {
    const fixture = await loadModelFixture(join(roots.codeRoot, 'tests/fixtures/model'), 'sample1-review-cross-chapter-controls'), governor = new ModelRequestGovernor();
    const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot), definition = reviewCategoryKindDefinition(TYPOS_AND_USAGE), usage = { inputTokens: 10, outputTokens: 5 };
    const capture = capturedOrdinaryExecution(store, roots.codeRoot, roots.dataRoot, governor, (request, message) => {
      const header = parseReviewCategoryUnitMessageHeader(message);
      if (request.stage === 'units' && header !== null) return resolveFixtureEntry(fixture.entries, header.ordinal, definition.requestDigest(header.ordinal, header.unitDigest), request.attemptIndex)?.response;
      return sample1SynthesisAnswer(message) ?? { kind: 'unit-result', usage, text: JSON.stringify(request.stage === 'assurance-sampling'
        ? { schema: 'ai7.analysis.assurance-sampling-result/1', dispositions: parseAssuranceSamplingListedRefs(message).map((ref) => ({ ref, disposition: '成立', reason: '合成核对。' })) }
        : { schema: 'ai7.analysis.run-report-reflection-result/1', items: [] }) };
    });
    recordMissingCredentialConnection(store, '底账统合');
    const driver = new ReviewRunDriver(store.reviewRunDriveSteps, capture.owner);
    const launched = store.launchReviewRun({ bookId: book.bookId, clientCommandId: randomUUID(), categoryIds: [TYPOS], scope: { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null } }, capture.policy);
    await driveLaunchedReviewRun(driver, launched); await driver.dispose(); await capture.owner.dispose(); store.close(); governor.close(); await governor.whenIdle();
    const ledgers = new ReviewLedgers(database()), { ledgerId } = ledgers.open(book.bookId, launched.projection.run!.reviewRunId), ledger = ledgers.read(book.bookId, ledgerId), [candidate] = ledger.judgments;
    expect([ledger.judgments.length, candidate!.producer, candidate!.standing, candidate!.premises, candidate!.memberIds.length, candidate!.delivery.eligible]).toEqual([1, 'run-synthesis', 'candidate', null, 3, false]);
    expect(check(ledger, 'read-through').state).toBe('unfinished');
    ledgers.decide({ ...target(ledger), clientCommandId: randomUUID(), subject: { kind: 'judgment', id: candidate!.judgmentId }, choice: 'accept', note: null });
    expect(ledgers.read(book.bookId, ledgerId).judgments[0]!.delivery).toEqual({ eligible: true, reason: null });
  });
});
