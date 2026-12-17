import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { canonicalRecord } from '../../src/service/analysis/canonical.js';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { parseAssuranceSamplingListedRefs } from '../../src/service/analysis/assurance-sampling-contract.js';
import { readLearningMaterialEvent } from '../../src/service/learning/material-events.js';
import { resolveFixtureEntry, loadModelFixture } from '../../src/service/provider/model-fixture.js';
import { reviewCategoryKindDefinition } from '../../src/service/review/review-category-kind.js';
import { parseReviewCategoryUnitMessageHeader } from '../../src/service/review/review-category-contract.js';
import type { FindingSend } from '../../src/service/review/finding-operations.js';
import { ReviewRunDriver } from '../../src/service/review/review-run-driver.js';
import { EditorialStore, StoreError } from '../../src/service/store.js';
import type { ReviewFindingProjection, ReviewRunProjection } from '../../src/shared/protocol.js';
import { standingBatchSuggestions } from '../../src/shared/review-basis.js';
import { capturedOrdinaryExecution } from '../support/captured-ordinary-transport.js';
import { TYPOS_AND_USAGE } from '../support/review-categories.js';
import { sample1SynthesisAnswer } from '../support/review-synthesis-answer.js';
import { recordMissingCredentialConnection } from '../support/sample1-baseline.js';
import { sample1Seed } from '../support/sample1-seed.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';

// #1770 C1c: after an applied 修正 is undone its card is pending again, but the one adopted version stands. Every surface that
// offers the ordinary Apply says so before the write guard has to. The manuscript is admitted `sample1` (ADR 0043); every answer
// is an authored fixture or a fixed synthetic reply, and no request leaves the process. Assertions compare text, never print it.

const FIXTURES = resolve(fileURLToPath(new URL('../fixtures/model/', import.meta.url)));
const TYPOS = TYPOS_AND_USAGE.categoryId;
const REVISED = '合成修正';
const seeded = sample1Seed({ title: 'L2 sample1 修正撤销' });
type Finding = ReviewFindingProjection & { markId: string; replacement: string };
type Card = { reviewRunId: string; findingId: string };

let roots: ServiceTestRoots;
let governor: ModelRequestGovernor;
let store: EditorialStore;
let book: { bookId: string; manuscriptId: string; branchId: string };
let session: { capture: ReturnType<typeof capturedOrdinaryExecution>; driver: ReviewRunDriver } | null;

beforeEach(async () => {
  governor = new ModelRequestGovernor();
  roots = await createSeededServiceTestRoots('ai7-service-revision-undo-');
  const seed = await seeded();
  seed.place(roots.dataRoot);
  book = seed.book;
  store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  const fixture = await loadModelFixture(FIXTURES, 'sample1-review-contract-v2-controls');
  const base = reviewCategoryKindDefinition(TYPOS_AND_USAGE);
  const capture = capturedOrdinaryExecution(store, roots.codeRoot, roots.dataRoot, governor, (request, message) => {
    const synthesis = sample1SynthesisAnswer(message);
    if (synthesis !== undefined) return synthesis;
    const header = parseReviewCategoryUnitMessageHeader(message);
    if (request.stage === 'units' && header?.categoryId === TYPOS) return resolveFixtureEntry(fixture.entries, header.ordinal,
      base.requestDigest(header.ordinal, header.unitDigest), request.attemptIndex)?.response;
    const content = request.stage === 'assurance-sampling' ? { schema: 'ai7.analysis.assurance-sampling-result/1',
      dispositions: parseAssuranceSamplingListedRefs(message).map((ref) => ({ ref, disposition: '成立', reason: '合成回归抽样。' })) }
      : request.stage === 'run-report-reflection' ? { schema: 'ai7.analysis.run-report-reflection-result/1', items: [] } : null;
    return content === null ? undefined : { kind: 'unit-result', text: JSON.stringify(content), usage: { inputTokens: 10, outputTokens: 5 } };
  });
  session = { capture, driver: new ReviewRunDriver(store.reviewRunDriveSteps, capture.owner) };
  recordMissingCredentialConnection(store, 'L2 主编辑连接');
});

async function closeStore(): Promise<void> {
  const open = session;
  session = null;
  if (open !== null) {
    const stopped = open.driver.dispose();
    await open.capture.owner.dispose();
    await stopped;
  }
  try { open?.capture.assertMatched(); store.markCleanShutdown(); } finally { store.close(); }
}

afterEach(async () => {
  try { await closeStore(); } finally { governor.close(); await governor.whenIdle(); await roots.dispose(); }
});

/** 错别字与规范用语 over the whole Book, driven to its end. */
async function review(): Promise<ReviewRunProjection> {
  const run = store.launchReviewRun({ bookId: book.bookId, clientCommandId: randomUUID(), categoryIds: [TYPOS],
    scope: { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null } }, session!.capture.policy).projection.run!;
  await session!.driver.drive(run.reviewRunId);
  return store.inspectReviewWorkspace(book.bookId, run.reviewRunId).run!;
}

const suggestionsOf = (reviewRunId: string): Finding[] => store.inspectReviewWorkspace(book.bookId, reviewRunId).run!.findings
  .filter((finding): finding is Finding => finding.categoryId === TYPOS && finding.status === 'pending' && finding.output === 'change-suggestion' && finding.markId !== null);
/** What the category batch offers: the fixture also holds one suggestion whose place is not unique, which it has always left out. */
const eligibleOf = (reviewRunId: string): Finding[] => standingBatchSuggestions(suggestionsOf(reviewRunId), false);
const findingOf = (card: Card): ReviewFindingProjection => store.inspectReviewWorkspace(book.bookId, card.reviewRunId).run!.findings.find((finding) => finding.findingId === card.findingId)!;
const binding = () => ({ manuscriptId: book.manuscriptId, branchId: book.branchId,
  windowStartBlockId: store.getManuscriptWindow(book.manuscriptId, book.branchId, null).blocks[0]!.blockId });
const textOf = (blockId: string): string => store.baselineAnalysisLedger.readWorkingBlocks(book.branchId).find((block) => block.blockId === blockId)!.text;
const manuscript = (): string => JSON.stringify(store.baselineAnalysisLedger.readWorkingBlocks(book.branchId).map((block) => block.text));
const digest = (): string => store.getManuscriptWindow(book.manuscriptId, book.branchId, null).workingDigest;
const undo = () => store.undoManuscript(book.manuscriptId, book.branchId, digest());
const redo = () => store.redoManuscript(book.manuscriptId, book.branchId, digest());
const refusal = (operation: () => unknown): string => {
  try { operation(); return 'no-error'; } catch (error) { if (error instanceof StoreError) return error.code; throw error; }
};
const apply = (markId: string, editedText: string | null = null) => store.applyChangeSuggestion({ ...binding(), markId, clientEffectId: randomUUID(),
  interaction: editedText === null ? 'accept-and-apply' : 'accept-edited-and-apply', editedText, reason: null });
const applyBatch = (markIds: readonly string[]) => store.applyChangeSuggestionBatch({ ...binding(), markIds, clientEffectId: randomUUID() });
const reverse = (markId: string) => store.reverseAppliedChangeSuggestion({ ...binding(), markId, clientEffectId: randomUUID() });
const anchorOf = (markId: string, blockId: string) => store.getManuscriptWindowAt(book.manuscriptId, book.branchId, { kind: 'block', blockId }).marks.find((mark) => mark.markId === markId);
const bookRows = () => store.inspectBookFindings(book.bookId, { whole: true });
/** The flag as each retrieval path answers it for one mark: the finding, the mark's card and its place in the window. */
const flags = (card: Card, markId: string, blockId: string) => [findingOf(card), store.getEditorialMarkCard(book.manuscriptId, book.branchId, markId), anchorOf(markId, blockId)!]
  .map((projection) => projection.originalApplyBlockedByRevision);

/** One synthetic answer with a 修正; `around` runs before the send is marked and before the answer returns. */
const answering = (around: { before?: () => unknown; after?: () => unknown } = {}): FindingSend => async (connection, _message, beforeSend) => {
  await around.before?.();
  beforeSend();
  await around.after?.();
  return { kind: 'answered', binding: { kindId: 'review-finding-dialogue', promptContractDigest: 'a'.repeat(64), route: connection.route, model: connection.model,
    operationalScope: 'ordinary-production', policyRuleId: 'ordinary-production-review-finding-dialogue', fixtureSha256: null },
    text: JSON.stringify({ answer: '合成说明', revision: { observation: '合成判断', replacement: REVISED } }) };
};
const question = (card: Card) => ({ ...card, question: '请修正', basedOnRevisionId: null, clientCommandId: randomUUID() });
const revise = async (card: Card): Promise<string> => (await store.findingDialogue.follow(question(card), answering())).revisions[0]!.revisionId;

/** A 修正 asked for, applied and undone on the manuscript: the finding is pending again under its one adoption. */
async function undoneRevision(reviewRunId: string, finding: Finding): Promise<Card> {
  const card = { reviewRunId, findingId: finding.findingId };
  store.findingDialogue.adopt({ ...card, revisionId: await revise(card), clientCommandId: randomUUID() });
  expect(textOf(finding.blockId).includes(REVISED)).toBe(true);
  reverse(finding.markId);
  expect(findingOf(card).status).toBe('pending');
  return card;
}

it('keeps an undone 修正 out of the category batch and applies its eligible peers once (#1770)', async () => {
  const run = await review();
  const [blocked, ...peers] = eligibleOf(run.reviewRunId) as [Finding, ...Finding[]];
  expect(peers.length).toBeGreaterThan(0);
  const before = textOf(blocked.blockId);
  const card = await undoneRevision(run.reviewRunId, blocked);
  expect(textOf(blocked.blockId) === before).toBe(true);
  const standing = eligibleOf(run.reviewRunId);
  expect(standing.map((finding) => finding.findingId)).toEqual(peers.map((finding) => finding.findingId));
  expect(suggestionsOf(run.reviewRunId).filter((finding) => finding.originalApplyBlockedByRevision).map((finding) => finding.findingId)).toEqual([card.findingId]);
  // A batch prepared before the 修正 was adopted still names the mark: it is refused whole, and nothing of it is written.
  const untouched = manuscript();
  expect(refusal(() => applyBatch([...standing.map((finding) => finding.markId), blocked.markId]))).toBe('REVIEW_FINDING_ALREADY_ADOPTED');
  expect(manuscript() === untouched).toBe(true);
  const { application } = applyBatch(standing.map((finding) => finding.markId));
  expect(application.changeCount).toBe(standing.length);
  for (const peer of standing) expect(findingOf({ ...card, findingId: peer.findingId }).status).toBe('handled');
  expect(findingOf(card)).toMatchObject({ status: 'pending', originalApplyBlockedByRevision: true });
  // Nothing eligible is left: the list is empty rather than a batch the service would refuse.
  expect(eligibleOf(run.reviewRunId)).toEqual([]);
});

it('marks only an undone 修正, on the finding, the mark card and the window alike, across undo, redo and restart (#1770)', async () => {
  const run = await review();
  const [revised, original] = eligibleOf(run.reviewRunId) as [Finding, Finding];
  const revisedCard = await undoneRevision(run.reviewRunId, revised);
  const originalCard = { reviewRunId: run.reviewRunId, findingId: original.findingId };
  apply(original.markId);
  reverse(original.markId);
  const check = (): void => {
    expect(flags(revisedCard, revised.markId, revised.blockId)).toEqual([true, true, true]);
    expect(flags(originalCard, original.markId, original.blockId)).toEqual([undefined, undefined, undefined]);
    expect(refusal(() => apply(revised.markId))).toBe('REVIEW_FINDING_ALREADY_ADOPTED');
    expect(refusal(() => apply(revised.markId, '合成改定'))).toBe('REVIEW_FINDING_ALREADY_ADOPTED');
    expect(refusal(() => store.findingDialogue.adopt({ ...revisedCard, revisionId: null, clientCommandId: randomUUID() }))).toBe('REVIEW_FINDING_ALREADY_ADOPTED');
  };
  check();
  const adoption = store.findingDialogue.inspect(revisedCard).adoption;
  await closeStore();
  store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  check();
  expect(store.findingDialogue.inspect(revisedCard).adoption).toEqual(adoption);
  // The undone original applies again, and the mark's own history still holds both its decisions.
  apply(original.markId);
  expect(findingOf(originalCard).status).toBe('handled');
});

it('redoes and undoes the same adopted 修正 through the manuscript history alone (#1770)', async () => {
  const run = await review();
  const finding = suggestionsOf(run.reviewRunId)[0]!;
  const card = { reviewRunId: run.reviewRunId, findingId: finding.findingId };
  const before = textOf(finding.blockId);
  store.findingDialogue.adopt({ ...card, revisionId: await revise(card), clientCommandId: randomUUID() });
  const applied = textOf(finding.blockId);
  const { adoption, revisions, turns } = store.findingDialogue.inspect(card);
  for (let round = 0; round < 2; round += 1) {
    // While the 修正 stands there is nothing to apply, so nothing is marked as unavailable.
    expect(flags(card, finding.markId, finding.blockId)).toEqual([undefined, undefined, undefined]);
    expect(undo().blocked).toBe(false);
    expect(textOf(finding.blockId) === before).toBe(true);
    expect(flags(card, finding.markId, finding.blockId)).toEqual([true, true, true]);
    expect(redo().blocked).toBe(false);
    expect(textOf(finding.blockId) === applied).toBe(true);
    expect(store.findingDialogue.inspect(card)).toMatchObject({ adoption, revisions, turns });
  }
});

it('leaves an undone 修正 on the Book page without an Apply or a place in its batch (#1770)', async () => {
  const run = await review();
  const [blocked, ...peers] = eligibleOf(run.reviewRunId) as [Finding, ...Finding[]];
  const { total, batch } = bookRows();
  expect(batch.count).toBe(peers.length + 1);
  const card = await undoneRevision(run.reviewRunId, blocked);
  const page = bookRows();
  const row = page.items.find((item) => item.id === card.findingId)!;
  expect(row.originalApplyBlockedByRevision).toBe(true);
  expect(row.suggestion).toBeUndefined();
  expect(row.decision?.kind).toBe('reject');
  expect(page.total).toBe(total);
  expect(page.batch).toEqual({ count: peers.length, sentence: `将把所列 ${peers.length} 条修改建议写入稿件。另有 1 条已采纳过修正，不能再应用原建议，不在其中。` });
  applyBatch(page.items.flatMap((item) => item.suggestion?.batchAllowed ? [item.suggestion.markId] : []));
  // Nothing eligible is left: the page offers no batch at all, and the blocked row stays to be read and rejected.
  expect(bookRows()).toMatchObject({ total: total - peers.length, batch: { count: 0, sentence: null } });
  store.recordChangeSuggestionDecision({ ...binding(), markId: blocked.markId, disposition: 'rejected', clientDecisionId: randomUUID(), editedText: null, reason: null });
  expect(bookRows().items.some((item) => item.id === card.findingId)).toBe(false);
});

it('follows a mark shared by two reviews and the versions converted from it (#1770)', async () => {
  const first = await review();
  const finding = suggestionsOf(first.reviewRunId)[0]!;
  const second = await review();
  const shared = suggestionsOf(second.reviewRunId).find((entry) => entry.markId === finding.markId)!;
  const firstCard = await undoneRevision(first.reviewRunId, finding);
  const secondCard = { reviewRunId: second.reviewRunId, findingId: shared.findingId };
  // A review after the undo shares the mark too, and has no adoption of its own.
  const third = await review();
  const thirdCard = { reviewRunId: third.reviewRunId, findingId: suggestionsOf(third.reviewRunId).find((entry) => entry.markId === finding.markId)!.findingId };
  expect(store.findingDialogue.inspect(thirdCard).adoption).toBeNull();
  for (const card of [firstCard, secondCard, thirdCard]) {
    expect(flags(card, finding.markId, finding.blockId)).toEqual([true, true, true]);
    expect(standingBatchSuggestions(suggestionsOf(card.reviewRunId), false).some((entry) => entry.markId === finding.markId)).toBe(false);
  }
  expect(bookRows().items.filter((item) => item.originalApplyBlockedByRevision)).toHaveLength(1);
  // 转为批注 and back makes a new mark with the same lineage: the 批注 has no Apply, the new 修改建议 is refused like the first.
  const convert = (markId: string, targetKind: 'annotation' | 'change-suggestion') => store.updateEditorialMark({ ...binding(), markId, action: 'convert', targetKind,
    body: null, highlightColor: null, status: null, proposedText: targetKind === 'annotation' ? null : '合成另案', rationale: null }).markId;
  const annotation = convert(finding.markId, 'annotation');
  expect(anchorOf(annotation, finding.blockId)!.originalApplyBlockedByRevision).toBeUndefined();
  const converted = convert(annotation, 'change-suggestion');
  expect(anchorOf(converted, finding.blockId)!.originalApplyBlockedByRevision).toBe(true);
  expect(store.getEditorialMarkCard(book.manuscriptId, book.branchId, converted).originalApplyBlockedByRevision).toBe(true);
  expect(refusal(() => apply(converted))).toBe('REVIEW_FINDING_ALREADY_ADOPTED');
});

type ProposalBatch = Parameters<EditorialStore['batchProposalDecisionDraft']>[0];
const proposalOf = (reviewRunId: string) => {
  const input = { manuscriptId: book.manuscriptId, branchId: book.branchId, resultId: reviewRunId };
  const scope = (confirmDigest: string | null, over: Partial<ProposalBatch> = {}) => store.batchProposalDecisionDraft({ ...input, scope: 'filter', markIds: [],
    chapterBlockId: null, changeType: null, review: 'all', disposition: 'accepted', confirmDigest, ...over });
  const read = () => store.inspectProposalWorkspace(input);
  return { read, preview: () => scope(null), accept: (over?: Partial<ProposalBatch>) => scope(scope(null, over).scopeDigest, over),
    draft: (markId: string, disposition: 'accepted' | 'rejected') => store.saveProposalDecisionDraft({ ...input, markIds: [markId], atomicGroupId: null, disposition,
      expectedScopeDigest: read().scopeDigest }),
    record: () => store.recordProposalDecision({ ...input, expectedScopeDigest: read().scopeDigest, clientDecisionId: randomUUID() }) };
};
/** What 应用已采纳修改 sends: the accepted items of the standing decision that are still the item's own decision. */
const readyOf = (work: ReturnType<EditorialStore['inspectProposalWorkspace']>): string[] => (work.decision?.items ?? []).filter((entry) => entry.disposition === 'accepted'
  && work.items.some((item) => item.markId === entry.markId && item.decisionId === entry.decisionId && item.disposition === 'accepted')).map((entry) => entry.markId);

it('keeps a draft accepted before the 修正 out of the 提案 decision, so its peers still apply (#1770)', async () => {
  const run = await review();
  const [blocked, ...peers] = eligibleOf(run.reviewRunId) as [Finding, ...Finding[]];
  const proposal = proposalOf(run.reviewRunId);
  proposal.accept();
  await undoneRevision(run.reviewRunId, blocked);
  const itemOf = () => proposal.read().items.find((entry) => entry.markId === blocked.markId)!;
  expect(itemOf()).toMatchObject({ originalApplyBlockedByRevision: true, draft: null });
  expect(proposal.preview().excluded).toContainEqual({ markId: blocked.markId, reason: 'other-version' });
  expect(refusal(() => proposal.draft(blocked.markId, 'accepted'))).toBe('REVIEW_FINDING_ALREADY_ADOPTED');
  const decided = proposal.record();
  expect(readyOf(decided).sort()).toEqual(peers.map((peer) => peer.markId).sort());
  expect(decided.decision!.unresolved).toContain(blocked.markId);
  expect(applyBatch(readyOf(decided)).application.changeCount).toBe(peers.length);
  // Nothing but the held item is left to accept: no draft is saved and no decision recorded. It can still be rejected.
  const left = proposal.accept({ scope: 'selection', markIds: [blocked.markId] });
  expect(left).toMatchObject({ included: [], excluded: [{ markId: blocked.markId, reason: 'other-version' }] });
  expect(refusal(proposal.record)).toBe('PROPOSAL_EMPTY');
  proposal.draft(blocked.markId, 'rejected');
  expect(itemOf().draft).toBe('rejected');
});

it('leaves an older accepted 提案 decision on the undone 修正 behind, and refuses it whole if it is still sent (#1770)', async () => {
  const run = await review();
  const [blocked, ...peers] = eligibleOf(run.reviewRunId) as [Finding, ...Finding[]];
  const proposal = proposalOf(run.reviewRunId);
  proposal.accept();
  const older = readyOf(proposal.record());
  expect(older).toContain(blocked.markId);
  store.recordChangeSuggestionDecision({ ...binding(), markId: blocked.markId, disposition: 'withdrawn', clientDecisionId: randomUUID(), editedText: null, reason: null });
  await undoneRevision(run.reviewRunId, blocked);
  const work = proposal.read();
  // The record keeps naming it; the item itself says it is open, undecided and held.
  expect(work.decision!.items.some((entry) => entry.markId === blocked.markId && entry.disposition === 'accepted')).toBe(true);
  expect(work.items.find((entry) => entry.markId === blocked.markId)).toMatchObject({ disposition: null, originalApplyBlockedByRevision: true });
  const before = manuscript();
  expect(refusal(() => applyBatch(older))).toBe('REVIEW_FINDING_ALREADY_ADOPTED');
  expect(manuscript() === before).toBe(true);
  expect(readyOf(work).sort()).toEqual(peers.map((peer) => peer.markId).sort());
  expect(applyBatch(readyOf(work)).application.changeCount).toBe(peers.length);
});

function reading<T>(body: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
  try { return body(db); } finally { db.close(); }
}
const learnedOf = (card: Card) => reading((db) => readLearningMaterialEvent(db, canonicalRecord({ kind: 'review-finding', ...card }).digest)?.version ?? null);
/** What a finding may have gained: its turns, versions and adoption, and the learning material kept for it. */
const kept = (card: Card): string => canonicalRecord([learnedOf(card), ...['dialogue_turns', 'revisions', 'adoptions'].map((table) => reading((db) =>
  db.prepare(`SELECT * FROM review_finding_${table} WHERE review_run_id = ? AND finding_id = ?`).all(card.reviewRunId, card.findingId)))]).digest;

/** Every stored row, so that a refusal is seen to leave no decision, learning material or anything else behind. */
const everyRow = (): string => reading((db) => canonicalRecord(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL%' ORDER BY name").all()
  .map(({ name }) => [String(name), db.prepare(`SELECT * FROM "${String(name)}"`).all().map((row) => Object.values(row).map(String))])).digest);

it('records no edited acceptance on an undone 修正, and leaves its replay, rejection and withdrawal alone (#1770)', async () => {
  const run = await review();
  const [blocked, control] = eligibleOf(run.reviewRunId) as [Finding, Finding];
  const decision = (markId: string, disposition: 'accepted-with-edit' | 'rejected' | 'withdrawn') => ({ ...binding(), markId, disposition,
    clientDecisionId: randomUUID(), editedText: disposition === 'accepted-with-edit' ? '合成改定' : null, reason: null });
  const earlier = decision(blocked.markId, 'accepted-with-edit');
  store.recordChangeSuggestionDecision(earlier);
  store.recordChangeSuggestionDecision(decision(blocked.markId, 'withdrawn'));
  const card = await undoneRevision(run.reviewRunId, blocked);
  const before = everyRow();
  expect(refusal(() => store.recordChangeSuggestionDecision(decision(blocked.markId, 'accepted-with-edit')))).toBe('REVIEW_FINDING_ALREADY_ADOPTED');
  // The command recorded before the 修正 still answers, and writes nothing again.
  expect(store.recordChangeSuggestionDecision(earlier).card?.markId).toBe(blocked.markId);
  expect(everyRow() === before).toBe(true);
  // An ordinary suggestion takes the same decision, and the held one can still be rejected and that withdrawn.
  store.recordChangeSuggestionDecision(decision(control.markId, 'accepted-with-edit'));
  expect(everyRow() === before).toBe(false);
  store.recordChangeSuggestionDecision(decision(blocked.markId, 'rejected'));
  expect(findingOf(card).status).toBe('handled');
  store.recordChangeSuggestionDecision(decision(blocked.markId, 'withdrawn'));
  expect(findingOf(card)).toMatchObject({ status: 'pending', originalApplyBlockedByRevision: true });
});

it('asks nothing for a later finding on a mark whose 修正 was adopted, and adopts no version of it (#1770)', async () => {
  const first = await review();
  const finding = eligibleOf(first.reviewRunId)[0]!;
  const adoptedCard = await undoneRevision(first.reviewRunId, finding);
  const later = await review();
  const card = { reviewRunId: later.reviewRunId, findingId: suggestionsOf(later.reviewRunId).find((entry) => entry.markId === finding.markId)!.findingId };
  expect(store.findingDialogue.inspect(card)).toMatchObject({ adoption: null, pending: false, stale: false, turns: [] });
  const [records, words] = [kept(card), manuscript()];
  let sends = 0;
  await expect(store.findingDialogue.follow(question(card), answering({ before: () => { sends += 1; } }))).rejects.toMatchObject({ code: 'REVIEW_FINDING_ALREADY_ADOPTED' });
  expect(refusal(() => store.findingDialogue.adopt({ ...card, revisionId: null, clientCommandId: randomUUID() }))).toBe('REVIEW_FINDING_ALREADY_ADOPTED');
  expect(sends).toBe(0);
  expect(kept(card)).toBe(records);
  expect(manuscript() === words).toBe(true);
  // The adopted finding's own record is still read back, page and version alike.
  expect(store.findingDialogue.inspect(adoptedCard)).toMatchObject({ pending: false, turns: [{ outcome: 'revision' }], revisions: [{ replacement: REVISED }] });
});

it('fences a follow-up that a 修正 adopted on the shared mark overtakes, before its send and after its answer (#1770)', async () => {
  const first = await review();
  const second = await review();
  const [early, late] = eligibleOf(first.reviewRunId) as [Finding, Finding];
  const sharing = (finding: Finding): Card => ({ reviewRunId: second.reviewRunId,
    findingId: suggestionsOf(second.reviewRunId).find((entry) => entry.markId === finding.markId)!.findingId });
  const words = manuscript();
  // Overtaken before the request leaves: it is not sent, and no turn of it is recorded.
  await expect(store.findingDialogue.follow(question(sharing(early)), answering({ before: () => undoneRevision(first.reviewRunId, early) })))
    .rejects.toMatchObject({ code: 'REVIEW_FINDING_STALE' });
  expect(store.findingDialogue.inspect(sharing(early))).toMatchObject({ pending: false, turns: [], revisions: [] });
  // Overtaken while the answer is on its way: the send stays on record as uncertain, and the answer gives no version and teaches nothing.
  const asked = question(sharing(late));
  let learned: unknown;
  const answer = await store.findingDialogue.follow(asked, answering({ after: async () => {
    await undoneRevision(first.reviewRunId, late);
    learned = learnedOf(sharing(late));
  } }));
  expect(answer).toMatchObject({ pending: false, turns: [{ outcome: 'outcome-unknown', answer: null }], revisions: [] });
  expect(learnedOf(sharing(late))).toEqual(learned);
  const records = kept(sharing(late));
  await store.findingDialogue.follow(asked, answering({ before: () => { throw new Error('a recorded command was sent again'); } }));
  expect(kept(sharing(late))).toBe(records);
  expect(refusal(() => store.findingDialogue.adopt({ ...sharing(late), revisionId: null, clientCommandId: randomUUID() }))).toBe('REVIEW_FINDING_ALREADY_ADOPTED');
  expect(manuscript() === words).toBe(true);
});

it('holds the next version a conflict saved from an undone 修正, on the finding that reads it (#1770)', async () => {
  const run = await review();
  const finding = eligibleOf(run.reviewRunId)[0]!;
  const card = await undoneRevision(run.reviewRunId, finding);
  const window = store.getManuscriptWindowAt(book.manuscriptId, book.branchId, { kind: 'block', blockId: finding.blockId });
  const at = findingOf(card).fromGrapheme;
  // Words typed inside the suggestion's own range: its version is a conflict until the editor settles it.
  store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId: book.manuscriptId, branchId: book.branchId, baseRevisionId: window.revisionId,
    blockId: finding.blockId, windowStartBlockId: window.blocks[0]!.blockId, baseBlockDigest: window.blocks.find((block) => block.blockId === finding.blockId)!.digest,
    expectedJournalSequence: window.journalSequence, fromGrapheme: at, toGrapheme: at + 1, insertText: '合成冲突' });
  const mark = { manuscriptId: book.manuscriptId, branchId: book.branchId, markId: finding.markId };
  const conflict = store.inspectProposalConflict(mark);
  const { draft } = store.saveProposalConflictDraft({ ...mark, basisDigest: conflict.basisDigest,
    units: conflict.units.map((unit) => unit.kind === 'same' ? { resolution: null, text: null } : { resolution: 'edited', text: '合成新版' }) });
  const { newMarkId } = store.resolveProposalConflict({ ...mark, basisDigest: conflict.basisDigest, outcome: 'new-version', draftOrdinal: draft.ordinal });
  expect(findingOf(card)).toMatchObject({ markId: newMarkId, status: 'pending', anchorState: 'exact' });
  expect(flags(card, newMarkId!, finding.blockId)).toEqual([true, true, true]);
  expect(refusal(() => apply(newMarkId!))).toBe('REVIEW_FINDING_ALREADY_ADOPTED');
});
