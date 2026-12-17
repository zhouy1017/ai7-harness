import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ModelRequestGovernor } from '../../src/service/analysis/execution.js';
import { EditorialContentService } from '../../src/service/editorial-content/service.js';
import { SEARCH_BACKENDS } from '../../src/service/provider/search-backends.js';
import { comprehensiveReviewLaunch } from '../../src/service/review/comprehensive-review.js';
import { parseReadThroughCheckMessage } from '../../src/service/review/read-through-contract.js';
import { pinnedEditorialContent } from '../../src/service/review/read-through-content.js';
import { readThroughReading } from '../../src/service/review/read-through-reading.js';
import { ReviewRunDriver } from '../../src/service/review/review-run-driver.js';
import { EditorialStore } from '../../src/service/store.js';
import type { ReviewLedgerReading } from '../../src/shared/protocol/review-ledger.js';
import type { LocalCheckOptions } from '../../src/shared/protocol/procedures.js';
import type { LaunchPolicyProjection, ReviewRunScopeRequest } from '../../src/shared/protocol.js';
import { capturedOrdinaryExecution, type CapturedOrdinaryAnswer } from '../support/captured-ordinary-transport.js';
import { previewed } from '../support/comprehensive-review.js';
import { CHAPTERS, RETURN_LINE, SPARE_KEY_LINE, answered, called, importReadThroughBook, readThroughAnswer, refOf } from '../support/read-through-book.js';
import { type ServiceTestRoots } from '../support/temp-data-root.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';

// Issue #1884: 按章通读 through the real Task, Run, gate, tool session and Result Set over an authored book. The model is an in-process
// schedule behind the ordinary transport; nothing opens a socket.
const WHOLE: ReviewRunScopeRequest = { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null };
let roots: ServiceTestRoots, governor: ModelRequestGovernor;
beforeEach(async () => { roots = await createSeededServiceTestRoots('ai7-read-through-'); governor = new ModelRequestGovernor(); });
afterEach(async () => { governor.close(); await governor.whenIdle(); await roots.dispose(); });

type Controls = Parameters<typeof capturedOrdinaryExecution>[5];
async function open(answer: CapturedOrdinaryAnswer = readThroughAnswer, controls: Controls = {}) {
  const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  const capture = capturedOrdinaryExecution(store, roots.codeRoot, roots.dataRoot, governor, answer, controls);
  const driver = new ReviewRunDriver(store.reviewRunDriveSteps, capture.owner);
  const close = async (): Promise<void> => {
    const stopped = driver.dispose(); await capture.owner.dispose(); await stopped;
    try { capture.assertMatched(); store.markCleanShutdown(); } finally { store.close(); }
  };
  return { store, capture, driver, close, policy: capture.policy };
}
type Session = Awaited<ReturnType<typeof open>>;
function launch(session: Session, bookId: string, options: { planEdits?: unknown; scope?: ReviewRunScopeRequest } = {}): string {
  const input = { bookId, clientCommandId: randomUUID(), categoryIds: ['read-through'], scope: options.scope ?? WHOLE, ...(options.planEdits === undefined ? {} : { planEdits: options.planEdits }) };
  return session.store.launchReviewRun(input as never, session.policy as LaunchPolicyProjection).projection.run!.reviewRunId;
}
function reading(bookId: string, reviewRunId: string): ReviewLedgerReading {
  const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
  try {
    const revision = db.prepare("SELECT json_extract(canonical_json, '$.manuscript.revisionId') id FROM review_runs WHERE review_run_id = ?").get(reviewRunId)!;
    expect(readThroughReading(db, randomUUID(), reviewRunId, String(revision.id)), 'another Book').toBeNull();
    expect(readThroughReading(db, bookId, reviewRunId, randomUUID()), 'another revision').toBeNull();
    return readThroughReading(db, bookId, reviewRunId, String(revision.id))!;
  } finally { db.close(); }
}
const judged = (value: ReviewLedgerReading, claim: string) => value.judgments.find((judgment) => judgment.claim.startsWith(claim))!;
const steps = (session: Session, stage: string) => session.capture.requests.filter((request) => request.stage === stage);

it('reads every chapter as text, then withdraws, downgrades or keeps each judgement from passages it read back', async () => {
  const session = await open();
  try {
    const book = await importReadThroughBook(session.store, roots.inputRoot);
    const reviewRunId = launch(session, book.bookId);
    expect(reading(book.bookId, reviewRunId)).toMatchObject({ state: 'stopped', resume: 'continue-run', blocks: [], judgments: [] });
    await session.driver.drive(reviewRunId);
    const read = reading(book.bookId, reviewRunId);
    // One window a chapter, every paragraph of it, and the whole book by its own manuscript digests.
    expect(steps(session, 'units')).toHaveLength(CHAPTERS.length);
    expect(read.blocks).toHaveLength(CHAPTERS.reduce((sum, chapter) => sum + 1 + chapter.paragraphs.length, 0));
    expect(read.blocks.every((block) => block.basis === 'source-text')).toBe(true);
    expect(judged(read, '她从未出镇')).toMatchObject({ standing: 'withdrawn', findings: [], premises: null,
      counterexample: { anchor: { expectedText: '十二岁那年在省城住过两年' } } });
    expect(judged(read, '钥匙只有一把')).toMatchObject({ standing: 'downgraded', severity: 'should', outwardWording: expect.stringContaining('是否考虑') as string,
      premises: [{ statement: '没有第二把钥匙', anchor: { expectedText: '一直挂在她的颈上' }, source: null }] });
    expect(judged(read, '旧账的十七笔')).toMatchObject({ standing: 'standing', severity: 'should', counterexample: null });
    // Words the manuscript does not hold never become a place, a card or a settled judgement.
    expect(judged(read, '守夜人的证词')).toMatchObject({ standing: 'candidate', primaryAnchors: [], findings: [] });
    expect(read).toMatchObject({ state: 'stopped', resume: 'supplement-run' });
    const run = session.store.inspectReviewWorkspace(book.bookId, reviewRunId).run!;
    expect(run.findings.map((finding) => finding.quote).sort()).toEqual(['上头记着十七笔欠款', '钥匙只有一把'].sort());
    expect(judged(read, '钥匙只有一把').findings).toEqual([{ reviewRunId, findingId: run.findings.find((finding) => finding.quote === '钥匙只有一把')!.findingId }]);
    // What reached the model on the second pass is the passages it asked for; a search hit carries no whole paragraph.
    const sent = session.capture.wireRequests.at(steps(session, 'units').length + 1)!.messages.filter((message) => message.role === 'tool').map((message) => message.content);
    expect(sent.join('')).toContain('"lead"');
    expect(sent.join('')).not.toContain('"text"');
  } finally { await session.close(); }
});

it('keeps a judgement open when the answer names a counterexample nobody read back', async () => {
  const session = await open((request, message, toolResults = []) => {
    const answer = readThroughAnswer(request, message, toolResults);
    // The model skips the read-back and quotes a later chapter from memory; the words are right and still prove nothing.
    if (toolResults.length !== 3 || answer === undefined) return answer;
    const calls = toolResults.map((result) => JSON.parse(result) as Array<{ blockId: string; lead: string }>).flat();
    const back = calls.find((hit) => RETURN_LINE.startsWith(hit.lead.slice(0, 8)))!.blockId;
    return { kind: 'unit-result', usage: { inputTokens: 10, outputTokens: 5 }, text: JSON.stringify({ schema: 'ai7.read-through.check-result/1', added: [],
      judgments: ['J1', 'J2', 'J3'].map((ref) => ({ ref, outcome: 'withdraw', reason: '后文有交代。', checkedBlocks: [back], counter: { statement: '后文', blockId: back, quote: '十二岁那年在省城住过两年' } })) }) };
  });
  try {
    const book = await importReadThroughBook(session.store, roots.inputRoot);
    const reviewRunId = launch(session, book.bookId);
    await session.driver.drive(reviewRunId);
    const read = reading(book.bookId, reviewRunId);
    expect(read.judgments.map((judgment) => judgment.standing)).toEqual(Array(4).fill('candidate'));
    expect(judged(read, '她从未出镇').standingReason).toContain('没有在回读的原文中找到');
    expect(session.store.inspectReviewWorkspace(book.bookId, reviewRunId).run!.findings).toEqual([]);
    expect(read.obligations.filter((obligation) => !obligation.settled)).toHaveLength(4);
  } finally { await session.close(); }
});

it('names the chapter it could not read and never counts a search hit or a synopsis as reading it', async () => {
  const session = await open((request, message, toolResults = []) => request.stage === 'units' && request.unitOrdinal === 3
    ? { kind: 'adapter-failure', code: 'CAPTURED_WINDOW_GAP', message: 'window gap', status: 400 } : readThroughAnswerWithout3(request, message, toolResults));
  try {
    const book = await importReadThroughBook(session.store, roots.inputRoot);
    const reviewRunId = launch(session, book.bookId);
    await session.driver.drive(reviewRunId);
    const read = reading(book.bookId, reviewRunId), blocks = session.store.getManuscriptWindow(book.manuscriptId, book.branchId, null).blocks;
    const unread = blocks.filter((block) => !read.blocks.some((entry) => entry.blockId === block.blockId)).map((block) => block.text);
    expect(unread).toEqual([CHAPTERS[2]!.title, ...CHAPTERS[2]!.paragraphs]);
    expect(read).toMatchObject({ state: 'stopped', resume: 'supplement-run', detail: expect.stringContaining('已通读 4/5 个原文窗口') as string });
    const named = session.capture.wireRequests.map((request) => request.messages.findLast((message) => message.role === 'user')!.content).find((content) => content.includes('check-input/1'))!;
    expect((JSON.parse(named) as { unread: Array<{ title: string }> }).unread.map((entry) => entry.title)).toEqual([CHAPTERS[2]!.title]);
  } finally { await session.close(); }
});
const readThroughAnswerWithout3: CapturedOrdinaryAnswer = (request, message, toolResults = []) => {
  if (toolResults.length !== 6 || request.stage !== 'cross-unit-reduction') return readThroughAnswer(request, message, toolResults);
  return { kind: 'unit-result', usage: { inputTokens: 10, outputTokens: 5 }, text: JSON.stringify({ schema: 'ai7.read-through.check-result/1', judgments: [], added: [] }) };
};

it('continues a stopped read-through without sending a finished window again', async () => {
  let release!: () => void, reached!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; }), arrived = new Promise<void>((resolve) => { reached = resolve; });
  let session = await open(readThroughAnswer, { transportHold: async (request) => { if (request.stage === 'cross-unit-reduction') { reached(); await held; } } });
  const book = await importReadThroughBook(session.store, roots.inputRoot);
  const reviewRunId = launch(session, book.bookId);
  try {
    const driving = session.driver.drive(reviewRunId);
    await arrived;
    const kept = reading(book.bookId, reviewRunId);
    expect(kept).toMatchObject({ state: 'running', resume: 'wait' });
    expect(kept.blocks.length).toBeGreaterThan(0);
    const control = session.store.requestTaskRunControl({ bookId: book.bookId, kind: 'review-run', ref: reviewRunId, action: 'pause' });
    session.capture.owner.pauseRun(control.runRecordId!, control.ledger);
    release(); await driving;
  } finally { release(); await session.close(); }
  session = await open();
  try {
    await session.driver.continue(reviewRunId);
    expect(steps(session, 'units')).toEqual([]);
    expect(judged(reading(book.bookId, reviewRunId), '她从未出镇').standing).toBe('withdrawn');
  } finally { await session.close(); }
});

it('never resends a window whose result is unknown, and asks for it to be reconciled', async () => {
  const session = await open((request, message, toolResults = []) => request.stage === 'units' && request.unitOrdinal === 4
    ? { kind: 'outcome-unknown', message: 'cut' } as never : readThroughAnswer(request, message, toolResults));
  try {
    const book = await importReadThroughBook(session.store, roots.inputRoot);
    const reviewRunId = launch(session, book.bookId);
    await session.driver.drive(reviewRunId);
    await session.driver.continue(reviewRunId);
    expect(steps(session, 'units').filter((request) => request.unitOrdinal === 4)).toHaveLength(1);
    expect(reading(book.bookId, reviewRunId)).toMatchObject({ state: 'stopped', resume: 'reconcile-first' });
    expect(judged(reading(book.bookId, reviewRunId), '她从未出镇').standing).toBe('withdrawn');
  } finally { await session.close(); }
});

it('sends nothing when the upper bound of a window does not fit the ceiling, and caps the output when it does', async () => {
  const session = await open();
  try {
    const small = await importReadThroughBook(session.store, roots.inputRoot, '合成小额预算');
    const planEdits = (maxTotalTokens: number) => ({ removedSteps: [], disallowedAdaptations: [], runBudgetCeiling: { kind: 'tokens', maxTotalTokens } });
    const refused = launch(session, small.bookId, { planEdits: planEdits(10_000) });
    await session.driver.drive(refused);
    expect(session.capture.requests).toEqual([]);
    expect(reading(small.bookId, refused)).toMatchObject({ state: 'stopped', blocks: [], judgments: [] });
    const ample = await importReadThroughBook(session.store, roots.inputRoot, '合成充足预算');
    const allowed = launch(session, ample.bookId, { planEdits: planEdits(400_000) });
    await session.driver.drive(allowed);
    expect(session.capture.wireRequests.slice(0, CHAPTERS.length).every((request) => request.max_tokens === 16_384)).toBe(true);
    expect(reading(ample.bookId, allowed).blocks).toHaveLength(16);
    // Every window fits here and the check's larger request does not: the book is read, and its judgements stay open by name.
    const between = await importReadThroughBook(session.store, roots.inputRoot, '合成只够通读'), sent = session.capture.requests.length;
    const read = launch(session, between.bookId, { planEdits: planEdits(100_000) });
    await session.driver.drive(read);
    expect(session.capture.requests.slice(sent).map((request) => request.stage)).toEqual(Array(CHAPTERS.length).fill('units'));
    const stopped = reading(between.bookId, read);
    expect(stopped).toMatchObject({ state: 'stopped', resume: 'supplement-run', detail: expect.stringContaining('预算') as string });
    expect([stopped.blocks.length, new Set(stopped.judgments.map((judgment) => judgment.standing))]).toEqual([16, new Set(['candidate'])]);
  } finally { await session.close(); }
});

it('stops before the next request once a frozen source is withdrawn, keeping what it read', async () => {
  let withdrawn = false;
  const session = await open((request, message, toolResults = []) => {
    if (request.stage === 'cross-unit-reduction' && toolResults.length === 0) withdrawn = true;
    return readThroughAnswer(request, message, toolResults);
  }, { materialGuard: () => withdrawn ? { code: 'TASK_MATERIAL_WITHDRAWN', message: '固定来源已停止使用。' } as never : null });
  try {
    const book = await importReadThroughBook(session.store, roots.inputRoot);
    const reviewRunId = launch(session, book.bookId);
    await session.driver.drive(reviewRunId);
    expect(steps(session, 'cross-unit-reduction')).toHaveLength(1);
    const read = reading(book.bookId, reviewRunId);
    expect(read.blocks).toHaveLength(16);
    expect(read.judgments.every((judgment) => judgment.standing === 'candidate')).toBe(true);
    expect(read.state).toBe('stopped');
  } finally { await session.close(); }
});

it('checks an earlier judgement again when the passage that overturned it is rewritten', async () => {
  let session = await open();
  const book = await importReadThroughBook(session.store, roots.inputRoot);
  try {
    const first = launch(session, book.bookId);
    await session.driver.drive(first);
    expect(judged(reading(book.bookId, first), '她从未出镇').standing).toBe('withdrawn');
    const window = session.store.getManuscriptWindow(book.manuscriptId, book.branchId, null), line = window.blocks.find((block) => block.text === RETURN_LINE)!;
    session.store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId: window.manuscriptId, branchId: window.branchId, baseRevisionId: window.revisionId, blockId: line.blockId,
      windowStartBlockId: window.blocks[0]!.blockId, baseBlockDigest: line.digest, expectedJournalSequence: window.journalSequence, fromGrapheme: 0, toGrapheme: [...RETURN_LINE].length, insertText: '她终于承认，自己什么都不记得了。' });
  } finally { await session.close(); }
  session = await open((request, message, toolResults = []) => {
    if (request.stage !== 'cross-unit-reduction' || !message.includes('check-input/1')) return readThroughAnswer(request, message, toolResults);
    if (toolResults.length === 0) return { kind: 'tool-calls', calls: [{ name: 'search_manuscript', arguments: { query: SPARE_KEY_LINE.slice(0, 4), mode: 'exact' } }], usage: { inputTokens: 10, outputTokens: 5 } };
    const hit = (JSON.parse(toolResults[0]!) as Array<{ blockId: string }>)[0]!.blockId;
    if (toolResults.length === 1) return { kind: 'tool-calls', calls: [{ name: 'read_blocks', arguments: { blockId: hit, radius: 1 } }], usage: { inputTokens: 10, outputTokens: 5 } };
    const { candidates } = JSON.parse(message) as { candidates: Array<{ ref: string }> };
    return { kind: 'unit-result', usage: { inputTokens: 10, outputTokens: 5 }, text: JSON.stringify({ schema: 'ai7.read-through.check-result/1', added: [],
      judgments: candidates.map(({ ref }) => ({ ref, outcome: 'keep', reason: '没有再找到交代。', checkedBlocks: [hit] })) }) };
  });
  try {
    const again = launch(session, book.bookId, { scope: { kind: 'changed', fromChapterBlockId: null, toChapterBlockId: null } });
    await session.driver.drive(again);
    // Only the rewritten chapter is read again; the judgement another chapter raised is open to the new text, not inherited.
    expect(steps(session, 'units').map((request) => request.unitOrdinal)).toEqual([5]);
    expect(judged(reading(book.bookId, again), '她从未出镇')).toMatchObject({ standing: 'standing', counterexample: null });
  } finally { await session.close(); }
});

const LOCAL: LocalCheckOptions = { punctuation: 'chinese-prose', numerals: 'off', publication: 'unknown', numeralRules: [], numeralsConfirmed: false,
  excludedRanges: [], doubledEllipsisBlockIds: [], tables: { characters: true, variantWords: true, houseWordList: null, bookTerms: [] } };
function offer(bookId: string) {
  const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
  try { return comprehensiveReviewLaunch(db, bookId, { localCheck: LOCAL }); } finally { db.close(); }
}

it('starts 全面审阅 once through the existing operations: five checks and the read-through in one Run, kept apart', async () => {
  const session = await open();
  try {
    const search = SEARCH_BACKENDS.find((entry) => entry.id === 'search-tinyfish')!;
    session.store.saveSearchBackendCredential(search.id, session.store.getSearchBackendConnections().find((entry) => entry.backendId === search.id)?.credentialReference ?? null, 'ready');
    session.store.selectSearchBackend(search.id);
    const book = await importReadThroughBook(session.store, roots.inputRoot), offered = offer(book.bookId);
    if (offered.state !== 'ready') throw new Error(offered.state);
    const { procedureDefinition, categoryIds, scope, localCheck } = offered.launch;
    const input = previewed(session.store, session.policy, book.bookId, { procedureDefinition, categoryIds, scope, localCheck });
    const { reviewRunId } = session.store.launchReviewRun(input, session.policy).projection.run!;
    await session.driver.drive(reviewRunId);
    const run = session.store.inspectReviewWorkspace(book.bookId, reviewRunId).run!;
    expect(run.categories.map((category) => category.categoryId)).toEqual(['local-text-check', 'typos-and-usage', 'style-and-format', 'plot-consistency', 'factual-review', 'read-through']);
    // The scheduled checks failed here and stay failed: the read-through never stands in for one, and the Run is not complete.
    expect(run.categories.map((category) => category.state)).toEqual(['settled', 'failed', 'failed', 'failed', 'failed', 'settled']);
    expect(run.state).toBe('partial');
    expect(judged(reading(book.bookId, reviewRunId), '她从未出镇').standing).toBe('withdrawn');
    // The same command again starts nothing.
    const before = session.capture.requests.length;
    session.store.launchReviewRun(input, session.policy);
    expect(session.capture.requests).toHaveLength(before);
  } finally { await session.close(); }
});

it('starts nothing on a manuscript with a missing chapter, and offers the local check alone when it may start', async () => {
  const session = await open();
  try {
    const broken = await importReadThroughBook(session.store, roots.inputRoot, '合成缺章', [CHAPTERS[0]!, CHAPTERS[3]!]);
    expect(offer(broken.bookId)).toMatchObject({ state: 'blocked', issues: [{ code: 'chapter-missing' }] });
    const whole = await importReadThroughBook(session.store, roots.inputRoot, '合成全本'), offered = offer(whole.bookId);
    if (offered.state !== 'ready') throw new Error(offered.state);
    const local = session.store.createReviewRunPreparationWork(whole.bookId, [...offered.offline.categoryIds], offered.offline.scope, session.policy, null, [], null, null, null, offered.offline.localCheck);
    expect(local.projection!.run!.categories.map((category) => category.categoryId)).toEqual(['local-text-check']);
    expect(session.capture.requests).toEqual([]);
  } finally { await session.close(); }
});

it('keeps a disabled or withdrawn method as a named gap, never as a check without findings', async () => {
  const session = await open();
  const book = await importReadThroughBook(session.store, roots.inputRoot);
  const db = new DatabaseSync(join(roots.dataRoot, 'store', 'ai7.sqlite'));
  try {
    const choose = (groupId: 'K03' | 'K04', action: 'disable' | 'withdraw') => { const service = new EditorialContentService(db); service.choose({ bookId: action === 'withdraw' ? null : book.bookId, groupId, version: 1, ruleId: null, action, reason: '合成选择', expectedSequence: service.inspect(null).sequence }); };
    choose('K03', 'disable');
    const reviewRunId = launch(session, book.bookId);
    const system = () => session.capture.wireRequests[0]!.messages.find((message) => message.role === 'system')!.content;
    await session.driver.drive(reviewRunId);
    expect(system()).toContain('先定原字，再分命题取证');
    expect(system()).not.toContain('核对谁在什么时候知道');
    expect(reading(book.bookId, reviewRunId).obligations.filter((entry) => entry.obligationId.startsWith('content/'))).toMatchObject([{ settled: false, reason: expect.stringContaining('没有检查') as string }]);
    // One pin for both tracks, read by Book, Run and revision together; it names every group that may run, K02 for 轻改 included; K05 needs K03.
    const revisionId = String(db.prepare("SELECT json_extract(canonical_json, '$.manuscript.revisionId') id FROM review_runs WHERE review_run_id = ?").get(reviewRunId)!.id);
    const pin = pinnedEditorialContent(db, book.bookId, reviewRunId, revisionId)!;
    expect(pin.groups.map((group) => group.groupId)).toEqual(['K01', 'K02', 'K04']);
    expect([pinnedEditorialContent(db, randomUUID(), reviewRunId, revisionId), pinnedEditorialContent(db, book.bookId, reviewRunId, randomUUID())]).toEqual([null, null]);
    // Withdrawing a version after the Run changes no record and is still seen by the next read.
    choose('K04', 'withdraw');
    expect(new EditorialContentService(db).checkPin(pin, book.bookId).changes.map((change) => change.code)).toEqual(['WITHDRAWN']);
  } finally { db.close(); await session.close(); }
});

/** One timing judgement with its far premise in the first chapter, and one claim about the real world. */
const timingAnswer: CapturedOrdinaryAnswer = (request, message, toolResults = []) => {
  const input = parseReadThroughCheckMessage(message);
  if (request.stage === 'units') return request.unitOrdinal === null || request.unitOrdinal > 3 ? readThroughAnswer(request, message) : answered({ schema: 'ai7.read-through.window-result/1', unitOrdinal: request.unitOrdinal, ledger: [],
    candidates: request.unitOrdinal === 2 ? [{ claim: '她熟悉老街一事揭示过早。', about: 'reveal', severity: 'must', clauseId: 'read-through/1', block: 3, quote: '她熟门熟路地穿过省城的老街', risk: '读者会以为前后矛盾' }]
      : request.unitOrdinal === 3 ? [{ claim: '年代与史实可能不符。', about: 'fact', severity: 'should', block: 2, quote: '这一年是民国二十年', fact: { context: 'real-world', propositions: [{ statement: '民国二十年即1931年', time: '1931', place: null }] } }] : [] });
  if (input === null) return readThroughAnswer(request, message, toolResults);
  if (toolResults.length === 0) return called(['search_manuscript', { query: '从没有出过青石镇', mode: 'exact' }], ['search_manuscript', { query: '民国二十年', mode: 'exact' }]);
  const [home, year] = toolResults.slice(0, 2).map((result) => (JSON.parse(result) as Array<{ blockId: string }>)[0]!.blockId);
  if (toolResults.length === 2) return called(['read_blocks', { blockId: home, radius: 0 }], ['read_blocks', { blockId: year, radius: 0 }]);
  const explained = ['restricted-viewpoint', 'misdirection', 'delayed-revelation'].map((kind) => ({ kind, result: 'answered', reason: '后文没有这样的安排。' }));
  return answered({ schema: 'ai7.read-through.check-result/1', added: [], judgments: [
    { ref: refOf(input, '她熟悉老街'), outcome: 'keep', reason: '前文写她从没有出镇。', checkedBlocks: [home], premises: [{ statement: '镇上人都说她没有出过镇', blockId: home, quote: '从没有出过青石镇' }], outwardWording: '她怎么会熟悉省城的老街？',
      reveal: { smallestChange: '第一章留一句传闻有误的伏笔。', counterexamples: explained } },
    { ref: refOf(input, '年代与史实'), outcome: 'keep', reason: '没有反例。', checkedBlocks: [year] }] });
};

it('settles a timing judgement under the pinned rule, asks for a recheck when its far premise changes, and leaves a real-world claim to outside evidence', async () => {
  const session = await open(timingAnswer);
  try {
    const book = await importReadThroughBook(session.store, roots.inputRoot);
    const reviewRunId = launch(session, book.bookId);
    await session.driver.drive(reviewRunId);
    const read = reading(book.bookId, reviewRunId);
    expect(judged(read, '她熟悉老街')).toMatchObject({ standing: 'standing', premises: [{ anchor: { expectedText: '从没有出过青石镇' } }] });
    expect(judged(read, '年代与史实')).toMatchObject({ standing: 'candidate', findings: [], standingReason: expect.stringContaining('还没有读到可用的原页') as string });
    expect(session.store.inspectReviewWorkspace(book.bookId, reviewRunId).run!.findings.map((finding) => finding.quote)).toEqual(['她熟门熟路地穿过省城的老街']);
    const window = session.store.getManuscriptWindow(book.manuscriptId, book.branchId, null), line = window.blocks.find((block) => block.text === CHAPTERS[0]!.paragraphs[1])!;
    session.store.flushJournalEdit({ clientEditId: randomUUID(), manuscriptId: window.manuscriptId, branchId: window.branchId, baseRevisionId: window.revisionId, blockId: line.blockId,
      windowStartBlockId: window.blocks[0]!.blockId, baseBlockDigest: line.digest, expectedJournalSequence: window.journalSequence, fromGrapheme: 0, toGrapheme: [...line.text].length, insertText: '镇上人都说她见过世面。' });
    const after = reading(book.bookId, reviewRunId);
    // The judgement and its agreement stay; the changed premise only asks to be looked at again.
    expect(judged(after, '她熟悉老街').standing).toBe('standing');
    expect(after.obligations.filter((entry) => entry.obligationId.startsWith('premise/'))).toMatchObject([{ settled: false, reason: expect.stringContaining('远处前提') as string }]);
  } finally { await session.close(); }
});
