import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { parseFactualReviewUnitMessageHeader } from '../../src/service/analysis/factual-review-contract.js';
import { parseReviewCategoryUnitMessageHeader, parseReviewCrossChapterMessage, REVIEW_CROSS_CHAPTER_RESULT_SCHEMA } from '../../src/service/review/review-category-contract.js';
import { ReviewLedgerSources } from '../../src/service/review/review-ledger-sources.js';
import { ReviewLedgers } from '../../src/service/review/review-ledger.js';
import { driveLaunchedReviewRun, ReviewRunDriver } from '../../src/service/review/review-run-driver.js';
import { EditorialStore } from '../../src/service/store.js';
import type { SeriesExclusionAction } from '../../src/shared/protocol.js';
import type { ReviewLedgerProjection } from '../../src/shared/protocol/review-ledger.js';
import { comprehensiveOffer, previewed } from '../support/comprehensive-review.js';
import { capturedOrdinaryExecution, type CapturedOrdinaryAnswer } from '../support/captured-ordinary-transport.js';
import { setLibraryDecision } from '../support/library-materials.js';
import { answered, CHAPTERS, importReadThroughBook, readThroughAnswer, windowAnswer } from '../support/read-through-book.js';
import { createResearchRunFixture, ENGLISH, MUSEUM, WIKI } from '../support/research-run-fixture.js';
import { LedgerSession, LOCAL_CHECK, ledgerDatabase } from '../support/review-ledger.js';
import { importSample1Book, pinEditorialWorkspaceProfileRevision2, recordMissingCredentialConnection } from '../support/sample1-baseline.js';
import { J13_EDITOR_WORDS, joinSeries, leaveSeries, makeJ13Series, takeInRevision } from '../support/series-consistency.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';

// What a ledger may still rest on (Issue #1880): the real read-through (#1884) and the real records of 资料库, 书系知识 and 来源与证据,
// each changed through the store as an editor changes it. The model is an in-process schedule; nothing opens a socket.
const WHOLE = { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null } as const;
let roots: ServiceTestRoots, db: DatabaseSync | null, closing: Array<() => Promise<void>>;
beforeEach(async () => { roots = await createSeededServiceTestRoots('ai7-ledger-sources-'); db = null; closing = []; });
afterEach(async () => {
  if (db?.isOpen) db.close();
  for (const close of closing.reverse()) await close();
  await roots.dispose();
});

const ledgersOf = (): ReviewLedgers => new ReviewLedgers(db ??= ledgerDatabase(roots));
const judged = (ledger: ReviewLedgerProjection, claim: string) => ledger.judgments.find((judgment) => judgment.claim.startsWith(claim))!;
const target = (ledger: ReviewLedgerProjection) => ({ bookId: ledger.key.bookId, ledgerId: ledger.key.ledgerId, expectedRevision: ledger.latestRevision });
const causes = (item: { recheck: ReadonlyArray<{ cause: string }> }): string[] => item.recheck.map((entry) => entry.cause);

/** The read-through and 错别字与规范用语 of an authored book, each Task given one 资料库 item. */
async function readBook(withMaterial = true) {
  const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot), governor = new ModelRequestGovernor();
  const answer: CapturedOrdinaryAnswer = (request, message, results) => {
    const header = parseReviewCategoryUnitMessageHeader(message);
    if (header?.categoryId !== 'typos-and-usage') return readThroughAnswer(request, message, results);
    const findings = header.ordinal === 1 ? [{ quote: '闩好', blockOrdinal: 2, severity: 'should', note: '合成问题', replacement: '闩上' }] : [];
    return { kind: 'unit-result', text: JSON.stringify({ schema: 'ai7.editorial-review.unit-result/2', unitOrdinal: header.ordinal, findings }), usage: { inputTokens: 10, outputTokens: 5 } };
  };
  const capture = capturedOrdinaryExecution(store, roots.codeRoot, roots.dataRoot, governor, answer), driver = new ReviewRunDriver(store.reviewRunDriveSteps, capture.owner);
  closing.push(async () => { const stopped = driver.dispose(); await capture.owner.dispose(); await stopped; governor.close(); await governor.whenIdle(); store.close(); });
  const book = await importReadThroughBook(store, roots.inputRoot), path = join(roots.inputRoot, 'material.txt');
  writeFileSync(path, '合成资料说明虚构的背景术语。\n另一段只用于资料库参考边界的测试。');
  const { previewId } = await store.previewLibraryMaterial(path), { materialId } = await store.addLibraryMaterial({ previewId, title: '合成背景资料', kind: 'document' });
  setLibraryDecision(store, { materialId, expectedDecisions: 0, decision: { kind: 'attribution', attribution: { scope: 'book', bookId: book.bookId } } });
  setLibraryDecision(store, { materialId, expectedDecisions: 1, decision: { kind: 'eligibility', choice: 'book', reason: null } });
  store.startMaterialIndexing(); await store.settleMaterialIndexing();
  const launched = store.launchReviewRun({ bookId: book.bookId, clientCommandId: randomUUID(), categoryIds: ['typos-and-usage', 'read-through'], scope: WHOLE, ...(withMaterial ? { materialIds: [materialId] } : {}) }, capture.policy);
  return { store, driver, book, materialId, launched, reviewRunId: launched.projection.run!.reviewRunId };
}

it('reads the chapters and judgements of the real read-through, before and after it ran', async () => {
  const { driver, book, launched, reviewRunId } = await readBook(false), ledgers = ledgersOf();
  const { ledgerId } = ledgers.open(book.bookId, reviewRunId), read = (revision?: number) => ledgers.read(book.bookId, ledgerId, revision), before = read();
  expect(before.chapters.map((chapter) => [chapter.title, chapter.state])).toEqual(CHAPTERS.map((chapter) => [chapter.title, 'unread']));
  expect(read().gaps.filter((gap) => gap.checkId === 'read-through').map((gap) => gap.resume)).toEqual(Array(CHAPTERS.length + 1).fill('continue-run'));
  await driveLaunchedReviewRun(driver, launched);
  // What was read is in the ledger as soon as the drive ends, without a call from here, and the unread revision stays as it was.
  expect(ledgers.history(book.bookId, ledgerId).map((entry) => [entry.revision, entry.cause])).toEqual([[1, 'opened'], [2, 'facts-refreshed']]);
  expect([read(1).chapters, read(1).judgments]).toEqual([before.chapters, []]);
  const ledger = read(), check = ledger.checks.find((entry) => entry.checkId === 'read-through')!;
  expect(ledger.chapters.map((chapter) => chapter.state)).toEqual(CHAPTERS.map(() => 'read'));
  // Every chapter was read, one judgement is still open: the track is unfinished, and no scan stands for it.
  expect([check.state, check.track, check.reason]).toEqual(['unfinished', 'read-through', expect.stringContaining('守夜人的证词')]);
  expect(ledger.checks.filter((entry) => entry.track === 'scan').some((entry) => entry.checkId === 'read-through')).toBe(false);
  expect(['她从未出镇', '钥匙只有一把', '旧账的十七笔', '守夜人的证词'].map((claim) => [judged(ledger, claim).standing, judged(ledger, claim).delivery.eligible]))
    .toEqual([['withdrawn', false], ['downgraded', true], ['standing', true], ['candidate', false]]);
  const key = judged(ledger, '钥匙只有一把');
  expect([key.primaryAnchors[0]!.text, key.premises![0]!.anchor!.text, key.counterexample!.anchor!.state, key.memberIds.length]).toEqual(['钥匙只有一把', '一直挂在她的颈上', 'verbatim', 1]);
  expect(ledgers.follow(book.bookId, reviewRunId)).toEqual({ ledgerId, revision: 2, outcome: 'unchanged' });
  expect(() => ledgers.refresh(target(before))).toThrow(expect.objectContaining({ code: 'REVIEW_LEDGER_CHANGED' }));
});

it('sends back everything a withdrawn 资料库 item was given to, keeps the decision, and lets it stand again once the item is allowed', async () => {
  const { store, driver, book, materialId, launched, reviewRunId } = await readBook(), ledgers = ledgersOf();
  await driveLaunchedReviewRun(driver, launched);
  const { ledgerId } = ledgers.open(book.bookId, reviewRunId), read = (revision?: number) => ledgers.read(book.bookId, ledgerId, revision);
  const before = judged(read(), '旧账的十七笔'), member = read().members.find((entry) => entry.checkId === 'typos-and-usage')!;
  expect([before.delivery.eligible, member.delivery.eligible, member.relies.map((source) => [source.kind, source.id])]).toEqual([true, true, [['library-material', materialId]]]);
  ledgers.decide({ ...target(read()), clientCommandId: randomUUID(), subject: { kind: 'judgment', id: before.judgmentId }, choice: 'accept', note: '照办' });
  setLibraryDecision(store, { materialId, expectedDecisions: 0, decision: { kind: 'not-used' } });
  // Reading asks the owner: nothing has to be refreshed for a withdrawn source to stop counting.
  const after = read(), now = judged(after, '旧账的十七笔');
  expect([now.decision, causes(now), now.delivery.eligible]).toEqual([expect.objectContaining({ choice: 'accept', note: '照办' }), ['source-withdrawn'], false]);
  // One with no card of its own was still written by a Task that had the material.
  expect([judged(after, '守夜人的证词').memberIds, causes(judged(after, '守夜人的证词'))]).toEqual([[], ['source-withdrawn']]);
  expect(now.recheck[0]).toMatchObject({ detail: expect.stringContaining('合成背景资料'), recovery: expect.stringContaining('在资料库恢复允许参考') });
  expect([causes(after.members.find((entry) => entry.memberId === member.memberId)!), after.delivery.disclosures.some((line) => line.includes('需要复核'))]).toEqual([['source-withdrawn'], true]);
  expect(ledgers.follow(book.bookId, reviewRunId)).toMatchObject({ revision: 3, outcome: 'recorded' });
  expect(ledgers.history(book.bookId, ledgerId).at(-1)).toMatchObject({ cause: 'rechecked', changed: { judgments: 0, decisions: 0 } });
  expect(judged(read(2), '旧账的十七笔').recheck).toEqual([]);
  setLibraryDecision(store, { materialId, expectedDecisions: 0, decision: { kind: 'attribution', attribution: { scope: 'book', bookId: book.bookId } } });
  setLibraryDecision(store, { materialId, expectedDecisions: 0, decision: { kind: 'eligibility', choice: 'book', reason: null } });
  const restored = judged(read(), '旧账的十七笔');
  expect([restored.recheck, restored.delivery.eligible, restored.decision!.choice]).toEqual([[], true, 'accept']);
  expect(ledgers.follow(book.bookId, reviewRunId)).toMatchObject({ revision: 4, outcome: 'recorded' });
  expect(judged(read(3), '旧账的十七笔').recheck).toHaveLength(1);
  expect(read().members).toHaveLength(after.members.length);
});

it('sends back a 书系一致性 hit once its knowledge is excluded, revised or no longer this Book’s, and an ended exclusion restores nothing', async () => {
  const session = await LedgerSession.open(roots, 'sample1-series-consistency-authored');
  closing.push(() => session.close());
  const book = await importSample1Book(session.store, roots.codeRoot, '书系依据'); await pinEditorialWorkspaceProfileRevision2(session.store, book.bookId);
  const seriesId = makeJ13Series(session.store, book.bookId), reviewRunId = await session.review(book.bookId, ['series-consistency']);
  const ledgers = ledgersOf(), sources = new ReviewLedgerSources(db!), { ledgerId } = ledgers.open(book.bookId, reviewRunId);
  const hits = () => ledgers.read(book.bookId, ledgerId).members, used = hits()[0]!.relies[0]!;
  expect(hits().every((hit) => hit.relies.length === 1 && hit.recheck.length === 0)).toBe(true);
  const itemId = String(db!.prepare('SELECT item_id FROM series_knowledge_revisions WHERE revision_id = ?').get(used.id)!.item_id);
  const scope = { kind: 'series-scope' as const, id: String(db!.prepare("SELECT json_extract(canonical_json, '$.categories[0].task.taskIntentId') id FROM review_runs WHERE review_run_id = ?").get(reviewRunId)!.id), usedAt: used.usedAt! };
  expect(sources.refusal(book.bookId, scope)).toBeNull();
  leaveSeries(session.store, seriesId, book.bookId);
  for (const source of [used, scope]) expect(sources.refusal(book.bookId, source)!.detail).toContain('已不在书系');
  joinSeries(session.store, seriesId, book.bookId);
  expect(sources.refusal(book.bookId, used)).toBeNull();
  const record = (action: SeriesExclusionAction, exclusionId: string | null) => {
    const asked = { seriesId, action, exclusionId, target: exclusionId === null ? { kind: 'knowledge-item' as const, id: itemId } : null, reason: action === 'add' ? '待核对' : '' };
    session.store.recordSeriesExclusion({ ...asked, previewDigest: session.store.previewSeriesExclusion(asked).previewDigest });
  };
  record('add', null);
  expect(hits().every((hit) => causes(hit).join() === 'source-withdrawn' && !hit.delivery.eligible)).toBe(true);
  expect(sources.refusal(book.bookId, scope)!.detail).toContain('被排除');
  record('end', String(db!.prepare('SELECT exclusion_id FROM series_retrieval_exclusions').get()!.exclusion_id));
  expect(hits()[0]!.recheck[0]).toMatchObject({ cause: 'source-withdrawn', recovery: expect.stringContaining('停止排除不会恢复已有的结果') });
  takeInRevision(session.store, seriesId, itemId, `${J13_EDITOR_WORDS}（第二版）`, 'series-tasks');
  expect(sources.refusal(book.bookId, { kind: 'series-knowledge', id: used.id, usedAt: new Date().toISOString() })!.detail).toContain('已有新的修订');
});

it('answers for no source of another Book, an unknown one, or external evidence that was not kept whole or has changed', async () => {
  const governor = new ModelRequestGovernor(), { store, owner, policy } = await createResearchRunFixture(roots, governor), driver = new ReviewRunDriver(store.reviewRunDriveSteps, owner);
  closing.push(async () => { await driver.dispose(); await owner.dispose(); store.close(); governor.close(); await governor.whenIdle(); });
  const book = await importSample1Book(store, roots.codeRoot, '外部依据'); await pinEditorialWorkspaceProfileRevision2(store, book.bookId);
  recordMissingCredentialConnection(store, '外部依据连接');
  const other = await importSample1Book(store, roots.codeRoot, '另一本书');
  let work = store.createReviewRunPreparationWork(book.bookId, ['factual-review'], WHOLE, policy);
  while (!work.done) work = store.advanceReviewRunPreparationWork(work.workId!);
  const run = work.projection!.run!;
  store.authorizeReviewRun(book.bookId, run.reviewRunId, [{ categoryId: 'factual-review', planEnvelopeDigest: run.categories[0]!.planEnvelopeDigest! }]);
  await driver.drive(run.reviewRunId);
  db = ledgerDatabase(roots);
  const sources = new ReviewLedgerSources(db), kept = store.inspectResearchEvidence({ bookId: book.bookId, after: null, staleAfterDays: null }).records;
  const of = (url: string) => ({ kind: 'research-evidence' as const, id: kept.find((record) => record.url === url)!.evidenceId });
  expect([sources.refusal(book.bookId, of(MUSEUM)), sources.refusal(book.bookId, of(ENGLISH))]).toEqual([null, null]);
  expect(sources.refusal(other.bookId, of(MUSEUM))!.detail).toContain('不属于这本书');
  expect(sources.refusal(book.bookId, of(WIKI))!.detail).toContain('没有取回全文');
  expect(sources.refusal(book.bookId, { ...of(MUSEUM), pin: 'f'.repeat(64) })!.detail).toContain('与引用时不同');
  for (const kind of ['library-material', 'series-knowledge', 'series-scope', 'research-evidence'] as const) expect(sources.refusal(book.bookId, { kind, id: randomUUID() }), kind).not.toBeNull();
  expect(sources.refusal(book.bookId, { kind: 'a-newer-kind' as never, id: 'x' })).not.toBeNull();
  // The same address captured again with other words: the earlier conclusion no longer rests on what the source says.
  db.exec('BEGIN');
  db.prepare("INSERT INTO research_evidence_contents(content_sha256, content_text, recorded_at) VALUES (?, '改过的来源', 'now')").run('a'.repeat(64));
  db.prepare(`INSERT INTO research_evidence SELECT ?, book_id, run_record_id, unit_ordinal, finding_id, backend_id, query_class, url, '2999-01-01T00:00:00.000Z', capture_state, ?, page_sha256, snapshot_digest,
    alignment, anchors_json, translation_json, staleness_state, recorded_at, canonical_json, ? FROM research_evidence WHERE evidence_id = ?`).run(randomUUID(), 'a'.repeat(64), 'b'.repeat(64), of(MUSEUM).id);
  expect(sources.refusal(book.bookId, of(MUSEUM))!.detail).toContain('后来的内容已经改变');
  db.exec('ROLLBACK');
});

it('is deliverable from one real 全面审阅 alone, opened and followed by the one call the service makes', async () => {
  const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot), governor = new ModelRequestGovernor(), usage = { inputTokens: 10, outputTokens: 5 };
  const search = store.saveSearchBackendCredential('search-tinyfish', null, 'needs-attention');
  store.saveSearchBackendCredential('search-tinyfish', search.credentialReference, 'ready'); store.selectSearchBackend('search-tinyfish');
  const answer: CapturedOrdinaryAnswer = (request, message, results) => {
    const header = parseReviewCategoryUnitMessageHeader(message), factual = parseFactualReviewUnitMessageHeader(message);
    // Without the judgement the fourth window misquotes, every one it raises is settled by what was read back.
    if (header?.categoryId === 'read-through' && header.ordinal === 4) return answered({ ...JSON.parse((windowAnswer(message) as { text: string }).text) as object, candidates: [] });
    const content = header !== null && header.categoryId !== 'read-through' ? { schema: 'ai7.editorial-review.unit-result/2', unitOrdinal: header.ordinal, findings: [] }
      : factual !== null ? { schema: 'ai7.factual-claim-extraction/1', unitOrdinal: factual.ordinal, assertions: [] }
        : parseReviewCrossChapterMessage(message) !== null ? { schema: REVIEW_CROSS_CHAPTER_RESULT_SCHEMA, findings: [] }
          : request.stage === 'run-report-reflection' ? { schema: 'ai7.analysis.run-report-reflection-result/1', items: [] } : null;
    return content === null ? readThroughAnswer(request, message, results) : { kind: 'unit-result', text: JSON.stringify(content), usage };
  };
  const capture = capturedOrdinaryExecution(store, roots.codeRoot, roots.dataRoot, governor, answer), driver = new ReviewRunDriver(store.reviewRunDriveSteps, capture.owner);
  closing.push(async () => { const stopped = driver.dispose(); await capture.owner.dispose(); await stopped; governor.close(); await governor.whenIdle(); store.close(); });
  const book = await importReadThroughBook(store, roots.inputRoot), ledgers = ledgersOf();
  const launched = store.launchReviewRun(previewed(store, capture.policy, book.bookId, await comprehensiveOffer(store, book.bookId, LOCAL_CHECK)), capture.policy), { reviewRunId } = launched.projection.run!;
  const { ledgerId } = ledgers.follow(book.bookId, reviewRunId)!, read = () => ledgers.read(book.bookId, ledgerId);
  expect(read().checks.filter((check) => check.required).map((check) => check.state)).toEqual([...Array(5).fill('planned'), 'unfinished']);
  await driveLaunchedReviewRun(driver, launched);
  ledgers.follow(book.bookId, reviewRunId);
  const ledger = read();
  expect(ledger.checks.filter((check) => check.required).map((check) => [check.checkId, check.state])).toEqual([['local-text-check', 'done-with-findings'], ['typos-and-usage', 'done-no-findings'],
    ['style-and-format', 'done-no-findings'], ['plot-consistency', 'done-no-findings'], ['factual-review', 'done-no-findings'], ['read-through', 'done-with-findings']]);
  expect([ledger.complete, ledger.delivery.deliverable, ledger.gaps, ledger.contributors.length]).toEqual([true, true, [], 1]);
  // One check run again by itself is a tool of its own: it neither joins a ledger that owes nothing nor opens another.
  const single = store.launchReviewRun({ bookId: book.bookId, clientCommandId: randomUUID(), categoryIds: ['typos-and-usage'], scope: WHOLE }, capture.policy);
  await driveLaunchedReviewRun(driver, single);
  expect([ledgers.follow(book.bookId, single.projection.run!.reviewRunId), read().revision, ledgers.find(book.bookId, ledger.key.manuscriptRevisionId)!.ledgerId]).toEqual([null, 2, ledgerId]);
});
